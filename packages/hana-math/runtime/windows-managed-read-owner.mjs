// Windows reusable read slot. NOT wired by the current bridge/Host.
// The trusted provider must hold one non-replaceable App-data tenure, exclude
// other owners/writers/reparse changes during each callback, and prevent stale
// launches outside the exact reserved invocation. It must not invoke a callback
// after returning or after losing the tenure. This is not an fs-stat substitute.
import fs from 'node:fs/promises';
import { constants as C } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const FRAME = 1 << 20, HEAD = 69, CONTROL = 101;
const FILES = ['state.frame', 'request.frame', 'result.frame'];
const SIZES = [CONTROL, FRAME, FRAME];
export const WINDOWS_MANAGED_READ_SLOT_BYTES = CONTROL + 2 * FRAME;
const OPS = { fact: new Set(['fact_get','fact_list_page']), dashboard: new Set(['dashboard_factgraph','dashboard_memory']) };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const hash = b => createHash('sha256').update(b).digest();
const identity = s => `${s.dev}:${s.ino}`;
const error = (code = 'READ_SLOT_FENCED') => Object.assign(new Error('Windows managed read slot is not safe to use'), { code: `RESEARCH_RUNTIME_${code}` });
const need = (ok, code) => { if (!ok) throw error(code); };
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const decode = b => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b));
const zero = Buffer.alloc(CONTROL), zeros = Buffer.alloc(FRAME), zeroHash = hash(zeros);

function state(phase, generation, nonce, body) {
  const buf = Buffer.alloc(CONTROL);
  buf.write('HMRFRM01'); buf[8] = phase;
  buf.writeBigUInt64BE(BigInt(generation), 9);
  Buffer.from(nonce.replaceAll('-', ''), 'hex').copy(buf, 17);
  buf.writeUInt32BE(body.length, 33); hash(body).copy(buf, 37);
  hash(buf.subarray(0, HEAD)).copy(buf, HEAD);
  return buf;
}
function slotName(lane, projectId) {
  const b = hash(`hana-math-win-read-slot\0${lane}\0${projectId}`).subarray(0, 16);
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = b.toString('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
async function read(fd, length) {
  const bytes = Buffer.alloc(length);
  for (let i = 0; i < length;) {
    const { bytesRead } = await fd.read(bytes, i, length - i, i);
    need(bytesRead > 0); i += bytesRead;
  }
  return bytes;
}
async function write(fd, bytes) {
  need((await fd.write(bytes, 0, bytes.length, 0)).bytesWritten === bytes.length);
  if (!process.permission) await fd.sync();
  need((await read(fd, bytes.length)).equals(bytes));
}
const lstat = p => fs.lstat(p, { bigint: true });
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.ino > 0n && a.mode === b.mode;
async function checkPaths(s, initialized = true) {
  need(await fs.realpath(s.directory) === s.directory);
  for (const [p, first] of s.dirs) {
    const now = await lstat(p); need(now.isDirectory() && same(now, first));
  }
  const names = await fs.readdir(s.directory);
  need(names.length === s.files.length && s.files.every(f => names.includes(path.basename(f.path))));
  for (const f of s.files) for (const now of [await f.fd.stat({ bigint: true }), await lstat(f.path)]) {
    need(now.isFile() && now.nlink === 1n && same(now, f.first) && (!initialized || now.size === BigInt(f.size)));
  }
}
const close = s => s.closed ??= Promise.allSettled(s.files.map(f => f.fd.close())).then(result => need(result.every(x => x.status === 'fulfilled')));

// A real provider is required. No default/local mock or optional fallback.
// withHostSlotLease({ data }, async tenure => ...) returns the callback result;
// tenure is an opaque stable Symbol. Losing or changing it permanently fences.
// This module performs no Windows native loading or child creation.
export function createWindowsManagedReadOwner(sdk, { withHostSlotLease } = {}) {
  const slots = new Map();
  let disposed = false, disposal;
  async function prepare(lane, { data, projectId, requestId, request, reserve, guard, beforeStart }) {
    need(typeof withHostSlotLease === 'function', 'UNSUPPORTED');
    need(!disposed && path.isAbsolute(data) && path.resolve(data) === data && sdk.dataDir === data
      && typeof projectId === 'string' && ID.test(projectId) && typeof requestId === 'string' && UUID.test(requestId)
      && typeof request === 'string' && Buffer.byteLength(request) <= FRAME, 'INVALID_REQUEST');
    const payload = Buffer.from(request);
    let document;
    try { document = decode(payload); } catch { throw error('INVALID_REQUEST'); }
    need(object(document) && Object.keys(document).sort().join(',') === 'arguments,context,operation,requestId,schemaVersion'
      && document.schemaVersion === 1 && document.requestId === requestId && OPS[lane].has(document.operation)
      && object(document.arguments) && object(document.context) && document.context.role === 'main'
      && document.context.projectId === projectId, 'INVALID_REQUEST');
    const key = `${lane}:${projectId}`;
    let s = slots.get(key);
    const fresh = !s;
    if (!s) { s = { data, generation: 0, phase: 'fresh', files: [], prior: [zero, zeroHash, zeroHash] }; slots.set(key, s); }
    need(s.data === data && ['fresh','accepted'].includes(s.phase) && s.generation < Number.MAX_SAFE_INTEGER);
    s.phase = 'preparing';
    const generation = s.generation + 1;
    const live = phase => { need(!disposed && s.phase === phase && data === sdk.dataDir); guard(); beforeStart?.(); };
    const leased = async (phase, work) => {
      let entered = false, active = true, finished = false, pending;
      try {
        const value = await withHostSlotLease({ data }, tenure => {
          need(active && !entered && typeof tenure === 'symbol' && (s.tenure === undefined || tenure === s.tenure));
          entered = true; s.tenure = tenure; live(phase);
          pending = Promise.resolve().then(() => { need(active); return work(); }).then(result => {
            finished = true;
            return result;
          });
          return pending;
        });
        need(entered && finished && pending); need(await pending === value); live(phase); return value;
      } finally { active = false; await pending?.catch(() => {}); }
    };
    const prepared = state(1, generation, requestId, payload);
    const requestBlock = Buffer.alloc(FRAME); payload.copy(requestBlock);
    const reqHash = hash(requestBlock);
    let reserved = false;
    const activity = Promise.resolve().then(() => reserve(fresh, root => leased('preparing', async () => {
      need(!reserved); reserved = true;
      need(root === path.join(data, 'research', 'core-calls'));
      if (fresh) {
        const id = slotName(lane, projectId); need(id !== requestId);
        s.directory = path.join(root, id);
        s.dirs = await Promise.all([data, path.dirname(root), root].map(async p => [p, await lstat(p)]));
        live('preparing'); s.creationAttempted = true;
        await fs.mkdir(s.directory, { mode: 0o700 }); // EEXIST: never adopt, delete, or allocate a replacement.
        s.dirs.push([s.directory, await lstat(s.directory)]);
        for (let i = 0; i < FILES.length; i++) {
          await checkPaths(s, false); live('preparing');
          const p = path.join(s.directory, FILES[i]);
          const fd = await fs.open(p, C.O_RDWR | C.O_CREAT | C.O_EXCL, 0o600);
          const f = { path: p, fd, size: SIZES[i] }; s.files.push(f);
          f.first = await fd.stat({ bigint: true });
          await checkPaths(s, false); live('preparing');
          await write(fd, i ? zeros : zero);
        }
      }
      const [control, req, result] = s.files.map(f => f.fd);
      await checkPaths(s); live('preparing');
      const [priorState, priorReq, priorResult] = s.prior;
      need((await read(control, CONTROL)).equals(priorState) && hash(await read(req, FRAME)).equals(priorReq)
        && hash(await read(result, FRAME)).equals(priorResult));
      await checkPaths(s); live('preparing');
      // Parent owns the PREPARED transition. No child may be launched until
      // this returns. Old children cannot match nonce+generation in PREPARED.
      await write(req, requestBlock);
      await checkPaths(s); live('preparing');
      need((await read(control, CONTROL)).equals(priorState));
      await write(control, prepared);
      await checkPaths(s); live('preparing');
    })));
    s.activity = activity;
    try { await activity; need(reserved && s.files.length === FILES.length); live('preparing'); s.generation = generation; s.phase = 'launched'; }
    catch (e) {
      s.phase = 'fenced';
      if (fresh && !s.creationAttempted) slots.delete(key);
      else await close(s).catch(() => {});
      throw e;
    } finally { if (s.activity === activity) s.activity = null; }
    return Object.freeze({ directory: s.directory,
      args: Object.freeze([String(generation), requestId, ...s.dirs.map(([,st]) => identity(st)), ...s.files.map(f => identity(f.first))]),
      async takePublished(info, expectedRuntimeId) {
        need(s.generation === generation && s.phase === 'launched');
        s.phase = 'reading';
        const reading = leased('reading', async () => {
          // Bridge must pass the direct, uncached Host GET of this exact SDK
          // invocation (not start/watch, cleanup receipt or a disk marker).
          need(typeof expectedRuntimeId === 'string' && expectedRuntimeId.length > 0 && info?.runtimeId === expectedRuntimeId
            && info.runtime === 'command' && info.state === 'exited' && info.exitCode === 0 && info.signal == null, 'INVALID_RESULT');
          const [control, req, result] = s.files.map(f => f.fd);
          await checkPaths(s); live('reading');
          const complete = await read(control, CONTROL), block = await read(result, FRAME);
          const length = complete.readUInt32BE(33);
          need(length > 0 && length <= FRAME && !block.subarray(length).some(x => x !== 0));
          const body = block.subarray(0, length);
          need(complete.equals(state(3, generation, requestId, body))
            && hash(await read(req, FRAME)).equals(reqHash) && (await read(control, CONTROL)).equals(complete));
          const envelope = decode(body);
          need(object(envelope) && envelope.schemaVersion === 1 && envelope.requestId === requestId
            && typeof envelope.ok === 'boolean' && (!envelope.ok || Object.hasOwn(envelope, 'result')));
          await checkPaths(s); live('reading');
          return { envelope, prior: [complete, reqHash, hash(block)] };
        });
        s.activity = reading;
        try {
          const { envelope, prior } = await reading; live('reading');
          s.prior = prior; s.phase = envelope.ok ? 'awaiting-accept' : 'fenced'; return envelope;
        } catch (e) { s.phase = 'fenced'; await close(s).catch(() => {}); throw e; }
        finally { if (s.activity === reading) s.activity = null; }
      },
      accept() {
        // Trusted project/task/audit layer calls this only after settlement;
        // this transition is single-use and no disk evidence can invoke it.
        if (s.generation !== generation || s.phase !== 'awaiting-accept') return false;
        try { live('awaiting-accept'); s.phase = 'accepted'; return true; }
        catch { s.phase = 'fenced'; return false; }
      },
      fence() { if (s.generation === generation && s.phase !== 'accepted') s.phase = 'fenced'; },
      async abandonBeforeStart() {
        if (s.generation === generation && ['launched','fenced'].includes(s.phase)) {
          s.phase = 'fenced'; await close(s);
        }
      },
    });
  }
  return Object.freeze({ prepareFact: options => prepare('fact', options), prepareDashboard: options => prepare('dashboard', options),
    dispose() {
      disposed = true;
      return disposal ??= Promise.allSettled([...slots.values()].map(async s => {
        await s.activity?.catch(() => {}); s.phase = 'fenced'; await close(s);
      })).then(results => need(results.every(result => result.status === 'fulfilled')));
    },
  });
}
