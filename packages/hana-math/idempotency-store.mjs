// Crash-safe file-backed idempotency store (Wave 1C — P0).
// Distinguishes "post-hoc dedupe record" from "crash-safe at-most-once side effects":
//   1. Persists an atomic `in_progress` intent on disk BEFORE executing any side effect.
//   2. On concurrent retry or post-crash restart with an existing `in_progress` intent,
//      reconciles against actual live runtime / disk state FIRST; if the side effect already
//      happened before the crash, adopts and completes the intent WITHOUT re-executing.
//   3. Rejects same-key / different-payload reuse with IDEMPOTENCY_KEY_CONFLICT.
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

export function normalizeIdempotencyKey(raw) {
  if (raw === undefined || raw === null) return null;
  check(typeof raw === 'string' && IDEMPOTENCY_KEY_RE.test(raw.trim()),
    'IDEMPOTENCY_INVALID_KEY',
    'idempotencyKey must be 1..128 chars matching /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/');
  return raw.trim();
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

export function hashRequestPayload(payload) {
  return createHash('sha256').update(canonicalStringify(payload)).digest('hex');
}

async function atomicWriteJson(filePath, obj) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, filePath);
}

export function createIdempotencyStore({ dataDir } = {}) {
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir),
    'IDEMPOTENCY_INVALID_CONFIG', 'Absolute dataDir is required for IdempotencyStore');
  const rootDir = path.join(dataDir, 'idempotency');
  const locks = new Map();

  function withKeyLock(lockId, fn) {
    const prev = locks.get(lockId) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    locks.set(lockId, tail);
    tail.finally(() => {
      if (locks.get(lockId) === tail) locks.delete(lockId);
    });
    return run;
  }

  function recordPath(scope, key) {
    const scopeHash = createHash('sha256').update(String(scope)).digest('hex').slice(0, 24);
    const keyHash = createHash('sha256').update(String(key)).digest('hex').slice(0, 32);
    return path.join(rootDir, scopeHash, `${keyHash}.json`);
  }

  async function readRecord(filePath) {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }

  /**
   * Execute a write operation with crash-safe idempotency when `key` is supplied.
   * When `key` is null/undefined, executes `run()` directly with zero overhead.
   *
   * @param {object} opts
   * @param {string} opts.scope Logical namespace (e.g. `refinement:branch:<projectId>`)
   * @param {string|null} opts.key Optional caller idempotencyKey
   * @param {unknown} opts.payload Canonical request parameters used to detect key reuse conflicts
   * @param {(intent: object) => Promise<object|null>} [opts.reconcile] Inspect live/disk state for an existing `in_progress` intent; return adopted result if side effect already happened, or null if confirmed absent
   * @param {(intent: object) => Promise<object>} opts.run Execute the actual side-effecting operation
   */
  async function execute({ scope, key, payload, metadata = null, reconcile = null, run }) {
    const cleanKey = normalizeIdempotencyKey(key);
    if (!cleanKey) {
      return await run(null);
    }
    const requestDigest = hashRequestPayload(payload);
    const filePath = recordPath(scope, cleanKey);
    const lockId = `${scope}::${cleanKey}`;

    return withKeyLock(lockId, async () => {
      const existing = await readRecord(filePath);
      if (existing) {
        check(existing.requestDigest === requestDigest, 'IDEMPOTENCY_KEY_CONFLICT',
          `Idempotency key "${cleanKey}" was already used for a different request payload in scope "${scope}".`,
          { scope, idempotencyKey: cleanKey });
        if (existing.status === 'completed' && existing.result !== undefined) {
          return { ...structuredClone(existing.result), idempotentReplay: true };
        }
        if (existing.status === 'in_progress') {
          if (typeof reconcile === 'function') {
            const adopted = await reconcile(existing);
            if (adopted !== null && adopted !== undefined) {
              const settled = {
                ...existing,
                status: 'completed',
                result: structuredClone(adopted),
                recoveredAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              };
              await atomicWriteJson(filePath, settled);
              return { ...structuredClone(adopted), idempotentReplay: true, recoveredFromCrash: true };
            }
          } else {
            throw fail('IDEMPOTENCY_IN_PROGRESS',
              `Operation with idempotencyKey "${cleanKey}" is still in_progress and has no reconciler to verify prior outcome.`,
              { scope, idempotencyKey: cleanKey });
          }
        }
      }

      // Persist intent atomically BEFORE executing any side effect!
      const now = new Date().toISOString();
      const intent = {
        schemaVersion: 1,
        scope,
        key: cleanKey,
        requestDigest,
        status: 'in_progress',
        ...(metadata && typeof metadata === 'object' ? { metadata: structuredClone(metadata) } : {}),
        createdAt: now,
        updatedAt: now,
      };
      await atomicWriteJson(filePath, intent);

      try {
        const result = await run(intent);
        const completed = {
          ...intent,
          status: 'completed',
          result: structuredClone(result),
          completedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await atomicWriteJson(filePath, completed);
        return result;
      } catch (err) {
        if (err && typeof err === 'object' && err.simulateProcessCrash === true) {
          // Deterministic fault-injection fidelity: behave identically to SIGKILL
          // (leave `in_progress` intent on disk untouched for post-restart reconciliation).
          throw err;
        }
        // Keep `in_progress` if a side effect may have occurred! Only clear the intent if reconciler confirms absence.
        let confirmedAbsent = false;
        let adopted = null;
        if (typeof reconcile === 'function') {
          try {
            adopted = await reconcile(intent);
            confirmedAbsent = adopted === null || adopted === undefined;
          } catch {
            confirmedAbsent = false;
          }
        }
        if (adopted !== null && adopted !== undefined) {
          // Side effect actually succeeded before failure; persist completed intent before surfacing original error.
          const settled = {
            ...intent,
            status: 'completed',
            result: structuredClone(adopted),
            recoveredAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          await atomicWriteJson(filePath, settled).catch(() => {});
          throw err;
        }
        if (confirmedAbsent) {
          await fs.unlink(filePath).catch((unlinkErr) => {
            if (unlinkErr?.code !== 'ENOENT') console.warn?.(`[hana-math:idempotency] unlink failed: ${unlinkErr?.code || unlinkErr?.message}`);
          });
        }
        throw err;
      }
    });
  }

  return Object.freeze({
    execute,
    readIntent: async (scope, key) => readRecord(recordPath(scope, normalizeIdempotencyKey(key))),
  });
}
