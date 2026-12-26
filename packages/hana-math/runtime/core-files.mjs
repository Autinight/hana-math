import fs from 'node:fs/promises';
import filesystem, { constants } from 'node:fs';
import path from 'node:path';
import {
  PYTHON_VERSION,
  pythonLaunch,
  windowsAbsolute,
  sameWindowsPath,
  withWindowsFile,
  openWindowsExclusive,
} from './python-launch.mjs';
import { LIMIT, fault } from './core-protocol.mjs';

export const onWindows = process.platform === 'win32';
export const samePath = onWindows ? sameWindowsPath : (a, b) => a === b;
// Windows Node mode bits cannot attest POSIX 0600. The Host owns the ACL;
// retain regular/single-link and canonical path checks instead of inferring it.
export const privateMode = stat => onWindows || (stat.mode & 0o777) === 0o600;

function canonicalPath(target) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || path.resolve(target) !== target || target.includes('\0')
    || onWindows && !windowsAbsolute(target)) throw fault('PATH_INVALID', 'Canonical absolute path required');
}
export async function ownedRoot(root) {
  canonicalPath(root);
  // The host grants these roots, not their ancestors. realpath equality rejects
  // ancestor aliases without explicitly lstat'ing paths outside the grant.
  const stat = await fs.lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await fs.realpath(root), root)) throw fault('PATH_INVALID', 'Unsafe owned root');
  return root;
}
export async function safe(root, target, kind = 'directory', singleLink = false) {
  canonicalPath(root); canonicalPath(target);
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw fault('PATH_INVALID', 'Path escaped its owned root');
  await ownedRoot(root);
  if (!relative) {
    if (kind !== 'directory') throw fault('PATH_INVALID', 'Expected a file below its owned root');
    return root;
  }
  let current = root;
  const parts = relative.split(path.sep);
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || (i < parts.length - 1 || kind === 'directory' ? !stat.isDirectory() : !stat.isFile() || singleLink && stat.nlink !== 1)) throw fault('PATH_INVALID', 'Unsafe file path');
  }
  if (onWindows && !samePath(await fs.realpath(target), target)) throw fault('PATH_INVALID', 'Path is not canonical');
  return target;
}
export async function json(root, file, max = LIMIT, owned = false, observeFile, windows = false) {
  const checkPath = () => safe(root, file, 'file', windows);
  const read = async (handle) => {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > max || (owned && (stat.nlink !== 1 || !privateMode(stat)))) throw fault('INVALID_RESULT', 'Unsafe JSON file');
    const before = observeFile && await scratchStat(handle);
    const buffer = Buffer.alloc(max + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > max) throw fault('INVALID_RESULT', 'JSON limit exceeded');
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)));
    if (before?.size === BigInt(bytesRead) && sameScratchFile(before, await scratchStat(handle))) observeFile(before);
    return value;
  };
  if (windows) return withWindowsFile(file, checkPath, () => fault('INVALID_RESULT', 'Unsafe JSON file identity'), read);
  await checkPath();
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { return await read(handle); } finally { await handle.close(); }
}

export const scratchFiles = Object.freeze(['request.json', 'result.json', '.complete']);
export const localStat = file => filesystem.lstatSync(file, { bigint: true });
export const ownedMode = (stat, mode) => typeof process.geteuid === 'function' && stat.uid === BigInt(process.geteuid()) && (stat.mode & 0o7777n) === mode;
export const sameNode = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode;
export const scratchFile = s => !!s && s.isFile() && s.nlink === 1n && ownedMode(s, 0o600n);
export const sameScratchFile = (a, b) => scratchFile(a) && scratchFile(b) && sameNode(a, b)
  && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
export async function scratchStat(handle) { try { return await handle.stat({ bigint: true }); } catch { return null; } }

export async function installCore(sdk, packageRoot, platform, arch, frame, projectRead) {
  const launch = pythonLaunch(platform, arch, fault);
  for (const key of ['start', 'get', 'watch', 'stop']) if (typeof sdk?.runtime?.[key] !== 'function') throw fault('MISSING', `Missing runtime.${key}`);
  await ownedRoot(packageRoot);
  const meta = await json(packageRoot, path.join(packageRoot, 'dependencies/runtime.json'), 16384, false, undefined, launch.windows);
  if (meta?.schemaVersion !== 1 || meta.platform !== platform || meta.arch !== arch || meta.pythonVersion !== PYTHON_VERSION
    || meta.executable !== launch.executable) throw fault('UNSUPPORTED', 'Invalid packaged Python metadata');
  // The current frame owner uses Darwin's lock and file-identity contract.
  // Do not switch a branded frame operation to the ordinary JSON transport.
  if (projectRead && launch.windows) throw fault('UNSUPPORTED', 'Windows managed project read ownership is not available');
  const candidate = path.join(packageRoot, launch.executable);
  const [executable, entry] = await Promise.all([
    (async () => {
      const resolved = launch.windows ? await safe(packageRoot, candidate, 'file', true) : await fs.realpath(candidate);
      const relative = path.relative(packageRoot, resolved);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !(await fs.stat(resolved)).isFile()) throw fault('PATH_INVALID', 'Python escaped installation');
      if (!launch.windows) await fs.access(resolved, constants.X_OK);
      return resolved;
    })(),
    safe(packageRoot, path.join(packageRoot, frame ? 'runtime/research_read_frame.py' : 'runtime/research_entry.py'), 'file', launch.windows),
    ...(frame ? [safe(packageRoot, path.join(packageRoot, 'runtime/research_entry.py'), 'file', launch.windows)] : []),
    safe(packageRoot, path.join(packageRoot, 'engine/src/hana_math_engine/research.py'), 'file', launch.windows),
  ]);
  return { executable, entry, launch };
}

export async function writeCoreRequest(data, directory, request, windows, identity) {
  const requestPath = path.join(directory, 'request.json');
  const handle = windows
    ? await openWindowsExclusive(requestPath, created => created ? safe(data, requestPath, 'file', true) : safe(data, directory),
      () => fault('PATH_INVALID', 'Unsafe request file identity'))
    : await fs.open(requestPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(request);
    if (identity) {
      const stat = await scratchStat(handle);
      if (stat?.size === BigInt(Buffer.byteLength(request))) identity['request.json'] = stat;
    }
  } finally { await handle.close(); }
  return requestPath;
}
