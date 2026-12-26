import fs from 'node:fs/promises';
import filesystem, { constants } from 'node:fs';
import path from 'node:path';
import { MANAGED_READ_SLOT_BYTES } from './managed-read-owner.mjs';
import { beforeExchangeCreate, afterExchangeCreate, retireOwnedExchange } from './owned-core-exchange.mjs';
import { openWindowsExclusive } from './python-launch.mjs';
import { LIMIT, fault, bound } from './core-protocol.mjs';
import {
  onWindows,
  samePath,
  privateMode,
  ownedRoot,
  safe,
  scratchFiles,
  localStat,
  ownedMode,
  sameNode,
  sameScratchFile,
  scratchStat,
  writeCoreRequest,
} from './core-files.mjs';

export const CORE_CALLS_MAX_BYTES = 2 * 1024 ** 3;
// At three files per settled call, 16384 directories use 49152 of the 65536
// scanned entries. The byte budget and reservations for unfinished calls still apply.
export const CORE_CALLS_MAX_DIRECTORIES = 16384;
export const CORE_CALL_RESERVATION_BYTES = 2 * LIMIT;
export const CORE_CALLS_MAX_ENTRIES = 65536;

const ipcQueues = new Map();
async function serialIpc(root, operation, { priority = false } = {}) {
  let q = ipcQueues.get(root);
  if (!q || typeof q.enqueue !== 'function') {
    const prior = q;
    const high = [], normal = [];
    let running = false;
    const drain = () => {
      if (running) return;
      const next = high.shift() || normal.shift();
      if (!next) {
        if (ipcQueues.get(root) === q) ipcQueues.delete(root);
        return;
      }
      running = true;
      Promise.resolve(prior).catch(() => {}).then(next.op).then(
        val => { running = false; next.resolve(val); drain(); },
        err => { running = false; next.reject(err); drain(); },
      );
    };
    q = {
      enqueue(op, hi) {
        return new Promise((resolve, reject) => {
          (hi ? high : normal).push({ op, resolve, reject });
          drain();
        });
      },
    };
    ipcQueues.set(root, q);
  }
  return q.enqueue(operation, priority);
}

function retireScratchBody(s) {
  const root = path.dirname(s.directory);
  const remaining = [...scratchFiles];
  const verify = () => {
    if (filesystem.realpathSync(s.dataRoot) !== s.dataRoot) return false;
    for (const [name, before] of s.scratchDirectories) {
      const now = localStat(name);
      // ContextStore may create the research parent with 0755; only the
      // owner can write there. The data root and IPC directories are private.
      const mode = ownedMode(now, 0o700n) || name === path.dirname(root) && ownedMode(now, 0o755n);
      if (!now.isDirectory() || !mode || !sameNode(now, before)) return false;
    }
    const dir = filesystem.opendirSync(s.directory, { bufferSize: 4 });
    try {
      const expected = new Set(remaining);
      for (let i = 0; i <= remaining.length; i++) {
        const entry = dir.readSync();
        if (!entry) return expected.size === 0;
        if (!expected.delete(entry.name) || !sameScratchFile(s.scratchIdentity[entry.name], localStat(path.join(s.directory, entry.name)))) return false;
      }
      return false;
    } finally { dir.closeSync(); }
  };
  // Node has no identity-conditional unlink/rmdir. Mode/identity and the
  // in-process queue are supplemental checks, not whole-root exclusivity.
  // The injected host lifetime must exclude other owners for this whole callback.
  while (remaining.length) {
    if (!verify()) return;
    filesystem.unlinkSync(path.join(s.directory, remaining[0]));
    remaining.shift(); // .complete is intentionally last; partial work is not a release receipt.
  }
  if (verify()) {
    filesystem.rmdirSync(s.directory);
    ipcUsageCache.delete(root);
  }
}
export function retireScratch(s) {
  const root = path.dirname(s.directory);
  if (ipcQueues.has(root)) {
    // Queue deferred reclamation behind active IPC traffic instead of silently leaking directories.
    void serialIpc(root, () => {
      try { s.withScratchLifetime?.(() => retireScratchBody(s), s.scratchTenure); }
      catch { /* Optional transport reclamation cannot change a settled read. */ }
    }).catch(() => {});
    return;
  }
  const lease = Promise.resolve(); ipcQueues.set(root, lease);
  try { retireScratchBody(s); }
  catch { /* Optional transport reclamation cannot change a settled read. */ }
  finally { if (ipcQueues.get(root) === lease) ipcQueues.delete(root); }
}

function ipcCapacity(s, reason, message) {
  const error = fault('CAPACITY', message);
  s.ipcRefusal = { error, reason };
  return error;
}
const REAL_READDIR = fs.readdir;
const REAL_LSTAT = fs.lstat;
const IPC_SCAN_CONCURRENCY = 64;
const IPC_CACHE_MIN_DIRECTORIES = 256;
const IPC_CACHE_TTL_MS = 30000;
const ipcUsageCache = new Map();
const sameRootStamp = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode && a.uid === b.uid;
const canUseIpcCache = () => !onWindows && fs.readdir === REAL_READDIR && fs.lstat === REAL_LSTAT;
function applyUsageDelta(usage, delta, sign = 1) {
  usage.bytes += sign * delta.bytes;
  usage.logicalBytes += sign * delta.logicalBytes;
  usage.directories += sign * delta.directories;
  usage.entries += sign * delta.entries;
}
const ipcRoot = data => path.join(data, 'research', 'core-calls');
const noGuard = () => {};
async function scanExchangeDir(directory, capacity, guard, onEntry) {
  let directories = 1, actual = 0, complete = false, entries = 0;
  const pending = [directory];
  while (pending.length) {
    const parent = pending.pop();
    const children = await fs.readdir(parent);
    guard();
    if (children.length > 1 && children.length <= 16 && onEntry === null) {
      const stats = await Promise.all(children.map(child => fs.lstat(path.join(parent, child))));
      guard();
      for (let i = 0; i < children.length; i++) {
        const child = children[i], info = stats[i];
        entries++;
        if (entries > CORE_CALLS_MAX_ENTRIES) throw capacity('entry-limit', 'Unsafe or excessive managed IPC entries');
        if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) throw capacity('unsafe-entry', 'Unsafe or excessive managed IPC entries');
        if (info.isDirectory()) {
          const target = path.join(parent, child);
          if (onWindows && !samePath(await fs.realpath(target), target)) throw fault('PATH_INVALID', 'Path is not canonical');
          directories++; pending.push(target);
        } else {
          actual += info.size;
          if (parent === directory && child === '.complete') {
            if (info.size !== 0 || !privateMode(info) || onWindows && !samePath(await fs.realpath(path.join(parent, child)), path.join(parent, child)))
              throw capacity('invalid-completion-marker', 'Invalid IPC completion marker');
            complete = true;
          }
        }
        if (directories > CORE_CALLS_MAX_DIRECTORIES) throw capacity('directory-limit', 'Managed IPC storage is full');
        if (actual > CORE_CALLS_MAX_BYTES) throw capacity('byte-limit', 'Managed IPC storage is full');
      }
    } else {
      for (const child of children) {
        guard();
        const target = path.join(parent, child), info = await fs.lstat(target);
        guard();
        entries++;
        if (onEntry) onEntry(1);
        else if (entries > CORE_CALLS_MAX_ENTRIES) throw capacity('entry-limit', 'Unsafe or excessive managed IPC entries');
        if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) throw capacity('unsafe-entry', 'Unsafe or excessive managed IPC entries');
        if (info.isDirectory()) {
          if (onWindows && !samePath(await fs.realpath(target), target)) throw fault('PATH_INVALID', 'Path is not canonical');
          directories++; pending.push(target);
        } else {
          actual += info.size;
          if (parent === directory && child === '.complete') {
            if (info.size !== 0 || !privateMode(info) || onWindows && !samePath(await fs.realpath(target), target))
              throw capacity('invalid-completion-marker', 'Invalid IPC completion marker');
            complete = true;
          }
        }
        if (directories > CORE_CALLS_MAX_DIRECTORIES) throw capacity('directory-limit', 'Managed IPC storage is full');
        if (actual > CORE_CALLS_MAX_BYTES) throw capacity('byte-limit', 'Managed IPC storage is full');
      }
    }
    guard();
  }
  return { bytes: complete ? actual : Math.max(CORE_CALL_RESERVATION_BYTES, actual), logicalBytes: actual, directories, entries };
}
async function ipcUsage(dataRoot, root, capacity, guard = noGuard, dirRecords = null) {
  let bytes = 0, logicalBytes = 0, directories = 0, entries = 0;
  await safe(dataRoot, root); guard();
  const rawEntries = await fs.readdir(root, { withFileTypes: true });
  guard();
  const items = [];
  for (const entry of rawEntries) {
    const name = typeof entry === 'string' ? entry : entry.name;
    // Ignore OS metadata dotfiles (e.g. macOS .DS_Store / AppleDouble) at the root.
    if (name === '.DS_Store' || name.startsWith('._')) continue;
    items.push({ name, entry });
  }
  if (items.length <= 1) {
    for (const { name } of items) {
      guard();
      const directory = path.join(root, name);
      const dirInfo = await fs.lstat(directory); guard();
      if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw fault('PATH_INVALID', 'Unsafe file path');
      if (onWindows && !samePath(await fs.realpath(directory), directory)) throw fault('PATH_INVALID', 'Path is not canonical');
      const rec = await scanExchangeDir(directory, capacity, guard, delta => {
        if ((entries += delta) > CORE_CALLS_MAX_ENTRIES) throw capacity('entry-limit', 'Unsafe or excessive managed IPC entries');
      });
      directories += rec.directories;
      logicalBytes += rec.logicalBytes;
      bytes += rec.bytes;
      if (dirRecords) dirRecords.set(name, rec);
      if (directories > CORE_CALLS_MAX_DIRECTORIES) throw capacity('directory-limit', 'Managed IPC storage is full');
      if (bytes > CORE_CALLS_MAX_BYTES) throw capacity('byte-limit', 'Managed IPC storage is full');
    }
    guard();
    return { bytes, logicalBytes, directories, entries };
  }
  let nextIndex = 0, firstError = null;
  const checkLive = () => { if (firstError) throw firstError; guard(); };
  const workerCount = Math.min(IPC_SCAN_CONCURRENCY, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!firstError) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        checkLive();
        const { name, entry } = items[idx];
        const directory = path.join(root, name);
        if (typeof entry === 'string' || entry.isSymbolicLink() || !entry.isDirectory()) {
          const dirInfo = await fs.lstat(directory);
          checkLive();
          if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw fault('PATH_INVALID', 'Unsafe file path');
        }
        if (onWindows && !samePath(await fs.realpath(directory), directory)) throw fault('PATH_INVALID', 'Path is not canonical');
        const rec = await scanExchangeDir(directory, capacity, checkLive, null);
        checkLive();
        entries += rec.entries;
        directories += rec.directories;
        logicalBytes += rec.logicalBytes;
        bytes += rec.bytes;
        if (dirRecords) dirRecords.set(name, rec);
        if (entries > CORE_CALLS_MAX_ENTRIES) throw capacity('entry-limit', 'Unsafe or excessive managed IPC entries');
        if (directories > CORE_CALLS_MAX_DIRECTORIES) throw capacity('directory-limit', 'Managed IPC storage is full');
        if (bytes > CORE_CALLS_MAX_BYTES) throw capacity('byte-limit', 'Managed IPC storage is full');
      } catch (err) {
        if (!firstError) firstError = err;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (firstError) throw firstError;
  guard();
  return { bytes, logicalBytes, directories, entries };
}
// App-global on-demand observation; trusted dataRoot only. No reservation,
// lock/queue, mutation or exact-call refusal proof belongs to this read.
export async function readManagedIpcUsage(dataRoot, guard = noGuard) {
  guard(); await ownedRoot(dataRoot); guard();
  const root = ipcRoot(dataRoot);
  // Only absence found before traversal is empty. A failed safety check,
  // readdir or descendant stat (including ENOENT) never yields partial counts.
  const exists = async directory => {
    guard();
    let stat;
    try { stat = await fs.lstat(directory); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    guard();
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw fault('PATH_INVALID', 'Unsafe managed IPC directory');
    return !!stat;
  };
  const usage = await exists(path.dirname(root)) && await exists(root)
    ? await ipcUsage(dataRoot, root, (_reason, message) => fault('CAPACITY', message), guard)
    : { bytes: 0, logicalBytes: 0, directories: 0, entries: 0 };
  guard();
  const counts = (used, limit) => ({ used, limit, remaining: limit - used });
  const directories = counts(usage.directories, CORE_CALLS_MAX_DIRECTORIES), entries = counts(usage.entries, CORE_CALLS_MAX_ENTRIES);
  const chargedBytes = counts(usage.bytes, CORE_CALLS_MAX_BYTES);
  const nearLimitThresholds = { directoryRemaining: 1000, entryOrChargedPercent: 80 };
  return { scope: 'app-global-managed-ipc', atomic: false,
    countScope: { directories: 'exchange-directories-and-descendant-directories', entries: 'descendants-of-exchange-directories',
      logicalBytes: 'sum-of-regular-file-lengths', chargedBytes: 'logical-bytes-per-exchange-with-reservation-floor-when-marker-absent',
      attribution: 'none-project-history-read-write-not-classified' },
    directories, entries, logicalBytes: usage.logicalBytes, chargedBytes, incompleteReservationBytes: CORE_CALL_RESERVATION_BYTES,
    totalReservationOverheadBytes: chargedBytes.used - usage.logicalBytes,
    nearLimit: directories.remaining <= nearLimitThresholds.directoryRemaining
      || [entries, chargedBytes].some(v => v.used * 100 >= v.limit * nearLimitThresholds.entryOrChargedPercent), nearLimitThresholds };
}
async function reserveIpc(data, s, frameAdmission) {
  const root = ipcRoot(data);
  return serialIpc(root, async () => {
    if (!frameAdmission || frameAdmission.fresh) for (const directory of [path.dirname(root), root]) {
      await safe(data, path.dirname(directory));
      try { await fs.mkdir(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      await safe(data, directory);
    }
    if (s.cancelled) throw s.cancelled;
    let usage;
    let cached = canUseIpcCache() ? ipcUsageCache.get(root) : null;
    if (cached && (Date.now() - cached.scannedAt) < IPC_CACHE_TTL_MS) {
      await safe(data, root);
      const stamp = await fs.lstat(root, { bigint: true });
      if (sameRootStamp(cached.rootStamp, stamp)) usage = cached.usage;
      else { ipcUsageCache.delete(root); cached = null; }
    } else if (cached) {
      ipcUsageCache.delete(root); cached = null;
    }
    if (!usage) {
      const dirRecords = canUseIpcCache() ? new Map() : null;
      try {
        usage = await ipcUsage(data, root, (reason, message) => ipcCapacity(s, reason, message), noGuard, dirRecords);
      } catch (err) {
        ipcUsageCache.delete(root);
        throw err;
      }
      if (dirRecords && usage.directories >= IPC_CACHE_MIN_DIRECTORIES) {
        const stamp = await fs.lstat(root, { bigint: true });
        cached = { rootStamp: stamp, scannedAt: Date.now(), usage: { ...usage }, dirs: dirRecords };
        ipcUsageCache.set(root, cached);
      }
    }
    const addedDirectories = frameAdmission && !frameAdmission.fresh ? 0 : 1;
    const addedBytes = frameAdmission ? (frameAdmission.fresh ? MANAGED_READ_SLOT_BYTES : 0) : CORE_CALL_RESERVATION_BYTES;
    if (usage.directories + addedDirectories > CORE_CALLS_MAX_DIRECTORIES) throw ipcCapacity(s, 'directory-limit', 'Managed IPC capacity exhausted; retained calls require explicit reconciliation');
    if (usage.bytes + addedBytes > CORE_CALLS_MAX_BYTES) throw ipcCapacity(s, 'byte-limit', 'Managed IPC capacity exhausted; retained calls require explicit reconciliation');
    if (frameAdmission) {
      if (frameAdmission.fresh && usage.entries + 3 > CORE_CALLS_MAX_ENTRIES) throw ipcCapacity(s, 'entry-limit', 'Unsafe or excessive managed IPC entries');
      if (s.cancelled) throw s.cancelled;
      try {
        const out = await frameAdmission.use(root);
        if (cached && frameAdmission.fresh) {
          applyUsageDelta(cached.usage, { bytes: MANAGED_READ_SLOT_BYTES, logicalBytes: MANAGED_READ_SLOT_BYTES, directories: 1, entries: 3 }, 1);
          cached.rootStamp = await fs.lstat(root, { bigint: true });
        }
        return out;
      } catch (err) {
        if (frameAdmission.fresh) ipcUsageCache.delete(root);
        throw err;
      }
    }
    const directory = path.join(root, s.requestId);
    await safe(data, root);
    const fresh = s.freshExchange?.(data) && beforeExchangeCreate(data, root, directory);
    if (fresh) {
      // Pair exclusive mkdir and the first identity snapshot in one turn.
      filesystem.mkdirSync(directory, { mode: 0o700 });
      s.directory = directory;
      s.exchange = afterExchangeCreate(fresh);
    } else {
      await fs.mkdir(directory, { mode: 0o700 });
      s.directory = directory;
    }
    if (cached) {
      const rec = { bytes: CORE_CALL_RESERVATION_BYTES, logicalBytes: 0, directories: 1, entries: 3 };
      cached.dirs.set(s.requestId, rec);
      applyUsageDelta(cached.usage, rec, 1);
      cached.rootStamp = await fs.lstat(root, { bigint: true });
    }
    s.withScratchLifetime?.(tenure => {
      s.scratchDirectories = [data, path.dirname(root), root, directory].map(name => [name, localStat(name)]);
      s.scratchTenure = tenure;
      s.scratchIdentity = Object.create(null);
    });
    await safe(data, directory);
    return directory;
  });
}
export async function settleIpc(s) {
  if (!s.directory) return;
  const root = path.dirname(s.directory);
  await serialIpc(root, async () => {
    const closeMarker = async () => {
      if (!s.markerHandle) return;
      await s.markerHandle.close();
      s.markerHandle = null; // Only a fulfilled close releases this owned handle.
    };
    // A failed or still-pending close must settle before EEXIST can confirm the
    // marker. The serial lock also keeps retries behind timed-out in-flight IO.
    await closeMarker();
    await safe(s.dataRoot, s.directory);
    const marker = path.join(s.directory, '.complete');
    // This empty marker only reduces retained IPC storage reservations. It is
    // not a mathematical fact/transaction receipt: a missing marker retains the
    // reservation conservatively. No file/directory fsync or power-loss guarantee
    // is required here; fact-store durability and mutation fences are unchanged.
    const identity = s.scratchIdentity || s.exchange?.files;
    try {
      s.markerHandle = s.launch.windows
        ? await openWindowsExclusive(marker, created => created ? safe(s.dataRoot, marker, 'file', true) : safe(s.dataRoot, s.directory),
          () => fault('CLEANUP_FAILED', 'Unsafe IPC completion marker'))
        : await fs.open(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      if (identity) identity['.complete'] = await scratchStat(s.markerHandle);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (identity) delete identity['.complete'];
      const info = await fs.lstat(marker);
      if (!info.isFile() || info.nlink !== 1 || info.size !== 0 || !privateMode(info)) throw fault('CLEANUP_FAILED', 'Unsafe IPC completion marker');
      if (s.launch.windows) await safe(s.dataRoot, marker, 'file', true);
    }
    await closeMarker(); // Close failures must never enter the open/EEXIST catch.
    const cached = canUseIpcCache() ? ipcUsageCache.get(root) : null;
    if (cached) {
      const name = path.basename(s.directory);
      const prev = cached.dirs.get(name);
      if (prev) {
        try {
          const next = await scanExchangeDir(s.directory, (_r, m) => fault('CAPACITY', m), noGuard, null);
          applyUsageDelta(cached.usage, prev, -1);
          applyUsageDelta(cached.usage, next, 1);
          cached.dirs.set(name, next);
        } catch { ipcUsageCache.delete(root); }
      } else ipcUsageCache.delete(root);
    }
  }, { priority: true });
}

// Keep scan, capacity accounting, reservation and retirement in one lane per data root.
export async function prepareExchange(s, request, prepareFrame) {
  const data = s.dataRoot;
  if (s.frameProjectId) {
    s.frame = await prepareFrame({ data, projectId: s.frameProjectId, requestId: s.requestId, request,
      reserve: (fresh, use) => reserveIpc(data, s, { fresh, use }), guard: () => { if (s.cancelled) throw s.cancelled; },
      beforeStart: s.viewGuard });
    return { directory: s.frame.directory, args: s.frame.args };
  }
  const directory = await reserveIpc(data, s);
  const requestPath = await writeCoreRequest(data, directory, request, s.launch.windows, s.scratchIdentity || s.exchange?.files);
  const resultPath = path.join(directory, 'result.json');
  return { directory, args: [requestPath, resultPath], resultPath };
}

export async function releaseExchange(exchange, liveExchange, cleanupTimeoutMs, guard, authorize) {
  const deadline = Date.now() + cleanupTimeoutMs;
  let open = true;
  const canRetire = () => open && Date.now() < deadline && liveExchange() && guard?.() === true;
  try {
    const root = path.dirname(exchange.directory);
    await bound(serialIpc(root, async () => {
      // Optional fresh delivery authority, after the queue wait but
      // before unlink. A timed-out authorization cannot retire late.
      if (authorize && (!canRetire() || (await bound(authorize(), Math.max(1, deadline - Date.now()))) !== true)) return;
      if (canRetire()) {
        retireOwnedExchange(exchange);
        const cached = canUseIpcCache() ? ipcUsageCache.get(root) : null;
        if (cached) {
          const name = path.basename(exchange.directory);
          const prev = cached.dirs.get(name);
          if (prev && !filesystem.existsSync(exchange.directory)) {
            applyUsageDelta(cached.usage, prev, -1);
            cached.dirs.delete(name);
            try { cached.rootStamp = filesystem.lstatSync(root, { bigint: true }); }
            catch { ipcUsageCache.delete(root); }
          } else if (!filesystem.existsSync(exchange.directory)) {
            ipcUsageCache.delete(root);
          }
        }
      }
    }, { priority: true }), cleanupTimeoutMs);
  } catch { /* A busy lane or IO failure never changes the completed call. */ }
  finally { open = false; }
}
