import path from 'node:path';
import { matchesPythonRuntime, insideRoot } from './python-launch.mjs';
import { LIMIT, PROJECT_FACT_DIGEST_BATCH, fault, bound } from './core-protocol.mjs';
import { ownedRoot, json, installCore } from './core-files.mjs';
import { finalCleanExit, isRuntimeState, terminalState, runtimeIdValue, runtimeFields, decodeCoreResponse } from './core-response.mjs';
import { settleIpc, prepareExchange } from './core-ipc.mjs';

export const DEFAULT_MAX_CONCURRENT_RUNTIMES = 3;
const DEFAULT_CONCURRENCY_RETRY_DELAYS_MS = Object.freeze([100, 250, 500, 1000]);

const runtimeGates = new WeakMap();
function runtimeGateFor(sdk, limit) {
  const key = sdk?.runtime && typeof sdk.runtime === 'object' ? sdk.runtime : null;
  if (!key) return { active: 0, limit, waiters: [] };
  let gate = runtimeGates.get(key);
  if (!gate) { gate = { active: 0, limit, waiters: [] }; runtimeGates.set(key, gate); }
  return gate;
}
function acquireRuntimeSlot(gate, interrupted) {
  const makeRelease = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      gate.active = Math.max(0, gate.active - 1);
      while (gate.waiters.length && gate.active < gate.limit) {
        const next = gate.waiters.shift();
        if (next.cancelled || next.settled) continue;
        gate.active += 1;
        next.grant();
      }
    };
  };
  if (gate.active < gate.limit) {
    gate.active += 1;
    return Promise.resolve(makeRelease());
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      cancelled: false,
      settled: false,
      grant() {
        waiter.settled = true;
        resolve(makeRelease());
      },
    };
    gate.waiters.push(waiter);
    interrupted.catch((err) => {
      if (waiter.settled || waiter.cancelled) return;
      waiter.cancelled = true;
      const idx = gate.waiters.indexOf(waiter);
      if (idx >= 0) gate.waiters.splice(idx, 1);
      reject(err);
    });
  });
}

export function createCoreProcesses(sdk, {
  packageRoot, platform, arch, timeoutMs, cleanupTimeoutMs, taskId,
  maxConcurrentRuntimes, concurrencyRetryDelaysMs, recordSettlement,
}) {
  const runtimeLimit = Number.isSafeInteger(maxConcurrentRuntimes) && maxConcurrentRuntimes > 0 ? maxConcurrentRuntimes : DEFAULT_MAX_CONCURRENT_RUNTIMES;
  const retryDelaysMs = Array.isArray(concurrencyRetryDelaysMs) ? concurrencyRetryDelaysMs.filter((n) => Number.isSafeInteger(n) && n >= 0) : DEFAULT_CONCURRENCY_RETRY_DELAYS_MS;
  const runtimeGate = runtimeGateFor(sdk, runtimeLimit);

  if (taskId !== undefined && (typeof taskId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(taskId))) throw fault('INVALID_REQUEST', 'Invalid trusted task ID');
  if (![timeoutMs, cleanupTimeoutMs].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647)) throw new TypeError('Invalid timeout');
  let disposed = false;
  const owned = new Set();
  function stamp(s, error, phase = s.phase) {
    error.phase ??= phase;
    if (s.startError) error.startError = s.startError; // Internal receipt, never copied wholesale to the DTO.
    Object.assign(error, { requestId: s.requestId, runtimeId: s.id || null, ...runtimeFields(s.info, 'state'), operation: s.operation, startOutcome: s.startOutcome,
      processTerminalConfirmed: s.terminal === true, cleanup: s.cleanup || { confirmed: false, errors: [] } });
    return error;
  }
  function status(s, info) {
    if (!info || !runtimeIdValue(info.runtimeId) || (s.id && s.id !== info.runtimeId) || !isRuntimeState(info.state)
      || !matchesPythonRuntime(info, s.launch)) throw fault('INVALID_RESULT', 'Invalid managed runtime status');
    s.id = info.runtimeId;
    // Host get/stop/watch can race. A previously observed terminal receipt is
    // never downgraded by an older ready/stopping receipt for the same ID.
    if (!s.terminal) { s.info = { ...info }; s.terminal = terminalState(info.state); }
    if (s.error) stamp(s, s.error);
    return s.info;
  }
  function lateCleanup(s) {
    if (!s.cancelled && !s.error) return;
    const current = s.cleanupJob;
    Promise.resolve(current).catch(() => {}).then(() => {
      if (owned.has(s) && !s.cleanup?.confirmed) return cleanup(s);
    }).catch(() => {});
  }
  function rpc(s, method) {
    if (s.rpc[method]) return s.rpc[method];
    const promise = Promise.resolve().then(() => sdk.runtime[method](s.id)).then((info) => {
      const current = status(s, info);
      // A latched terminal start/watch status can mask a stale GET. Require
      // the final GET itself to confirm a clean exit before reusing/retiring.
      if ((s.frame || s.exchange) && method === 'get' && s.phase === 'get')
        s.finalGetExited = finalCleanExit(info);
      return current;
    });
    s.rpc[method] = promise; s.pendingRpc.add(promise);
    promise.finally(() => {
      if (s.rpc[method] === promise) s.rpc[method] = null;
      s.pendingRpc.delete(promise);
      if (s.terminal && s.cleanup && !s.cleanupJob) lateCleanup(s);
    }).catch(() => {});
    return promise;
  }
  function acquireWatch(s) {
    if (s.watch && !s.watch.closed) return Promise.resolve(s.watch);
    if (s.watchRequest) return s.watchRequest;
    s.watchPending = true;
    let receivedBody = false;
    const promise = Promise.resolve().then(() => sdk.runtime.watch(s.id)).then((response) => {
      const watch = { body: response?.body, reader: null, decoder: new TextDecoder('utf-8', { fatal: true }), pending: '', total: 0, eof: false };
      if (watch.body) { receivedBody = true; s.readers.add(watch); s.watch = watch; }
      try {
        if (!watch.body?.getReader) throw fault('INVALID_RESULT', 'Invalid watch response');
        watch.reader = watch.body.getReader();
        if (!response.ok) throw fault('INVALID_RESULT', 'Invalid watch response');
        return watch;
      } catch (e) { watch.broken = true; throw e; }
    });
    s.watchRequest = promise; s.pendingRpc.add(promise);
    promise.finally(() => {
      s.watchPending = false; if (s.watchRequest === promise) s.watchRequest = null; s.pendingRpc.delete(promise);
      if (s.cleanup && (receivedBody || !s.cleanupJob && s.terminal)) lateCleanup(s);
    }).catch(() => {});
    return promise;
  }
  function readWatch(s, watch) {
    if (watch.readPromise) return watch.readPromise;
    const promise = Promise.resolve().then(() => watch.reader.read()).then(({ done, value }) => {
      if (value) {
        watch.total += value.byteLength;
        if (watch.total > LIMIT) throw fault('INVALID_RESULT', 'Watch limit exceeded');
        watch.pending += watch.decoder.decode(value, { stream: true });
      }
      if (done) { watch.eof = true; watch.pending += watch.decoder.decode(); }
      const consume = (line) => {
        if (!line.trim()) return;
        const event = JSON.parse(line);
        if (event.type !== 'log') { if (typeof event.type !== 'string') throw fault('INVALID_RESULT', 'Invalid event'); status(s, event.runtime); }
      };
      let index;
      while (!s.terminal && (index = watch.pending.indexOf('\n')) >= 0) { consume(watch.pending.slice(0, index)); watch.pending = watch.pending.slice(index + 1); }
      if (done && !s.terminal) { consume(watch.pending); watch.pending = ''; }
    }).catch((e) => { watch.broken = true; throw e; });
    watch.readPromise = promise;
    promise.finally(() => { if (watch.readPromise === promise) watch.readPromise = null; }).catch(() => {});
    return promise;
  }
  async function cancelWatch(s, watch, within) {
    if (!watch.cancelled) {
      await within('cleanup-reader', () => {
        if (watch.cancelled) return;
        if (!watch.cancelPromise) {
          const target = watch.reader || watch.body;
          const pending = Promise.resolve().then(() => target.cancel()).then(() => { watch.cancelled = true; });
          watch.cancelPromise = pending;
          pending.finally(() => { if (watch.cancelPromise === pending) watch.cancelPromise = null; }).catch(() => {});
        }
        return watch.cancelPromise;
      });
    }
    const reading = watch.readPromise;
    if (reading) await within('cleanup-reader', () => reading.catch(() => {}));
    // A failed cancel keeps the reader and its lock for a later explicit retry.
    if (watch.reader) await within('cleanup-reader', () => watch.reader.releaseLock());
    watch.closed = true; s.readers.delete(watch); if (s.watch === watch) s.watch = null;
  }
  function cleanup(s) {
    if (s.cleanupJob) return s.cleanupJob;
    const deadline = Date.now() + cleanupTimeoutMs;
    const errors = [], attemptedReaders = new Set();
    const within = async (phase, action) => {
      try {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw fault('CLEANUP_FAILED', 'Cleanup deadline exceeded');
        return await bound(Promise.resolve().then(action), remaining);
      } catch (cause) { throw Object.assign(fault('CLEANUP_FAILED', 'Managed cleanup operation failed', cause), { phase }); }
    };
    const job = (async () => {
      try {
        if (s.preparing) await within('cleanup-start', () => s.prepared);
        if (s.startPending) await within('cleanup-start', () => s.startPromise.catch(() => {}));
        if (s.id && !s.terminal) {
          await within('cleanup-get', () => rpc(s, 'get'));
          if (!s.terminal) await within('cleanup-stop', () => rpc(s, 'stop'));
          if (!s.terminal) {
            if (s.watch && (s.watch.eof || s.watch.broken)) { attemptedReaders.add(s.watch); await cancelWatch(s, s.watch, within); }
            const watch = await within('cleanup-watch', () => acquireWatch(s));
            while (!s.terminal && !watch.eof) await within('cleanup-watch', () => readWatch(s, watch));
            if (!s.terminal) await within('cleanup-get', () => rpc(s, 'get'));
            if (!s.terminal) throw Object.assign(fault('CLEANUP_PENDING', 'Runtime exit remains unconfirmed'), { phase: 'cleanup-watch' });
          }
        }
      } catch (e) { errors.push(e); }
      // A late watch response owns a stream even after the process is terminal.
      const opening = s.watchRequest;
      if (s.watchPending && opening) { try { await within('cleanup-watch', () => opening.catch(() => {})); } catch (e) { errors.push(e); } }
      for (const watch of s.readers) {
        if (attemptedReaders.has(watch)) continue;
        attemptedReaders.add(watch);
        try { await cancelWatch(s, watch, within); } catch (e) { errors.push(e); }
      }
      if (s.pendingRpc.size) { try { await within('cleanup-pending', () => Promise.allSettled([...s.pendingRpc])); } catch (e) { errors.push(e); } }
      const processSettled = s.terminal || ['not-attempted', 'rejected-before-spawn'].includes(s.startOutcome);
      if (processSettled) releaseSlot(s);
      if (!processSettled && !s.id) errors.push(Object.assign(fault('UNKNOWN_START', 'No confirmed runtime identity or pre-spawn rejection'), { phase: 'cleanup-start' }));
      const settled = !s.preparing && !s.startPending && !s.watchPending && !s.pendingRpc.size && !s.readers.size && processSettled;
      if (!settled && !errors.length) errors.push(Object.assign(fault('CLEANUP_PENDING', 'Owned work remains unsettled'), { phase: 'cleanup-pending' }));
      if (settled && !errors.length) {
        try {
          if (s.frame && ['not-attempted', 'rejected-before-spawn'].includes(s.startOutcome))
            await within('cleanup-pending', () => s.frame.abandonBeforeStart());
          else await within('cleanup-marker', () => settleIpc(s));
        } catch (e) { errors.push(e); }
      }
      s.cleanup = { confirmed: settled && !errors.length, errors: errors.slice(0, 16) };
      if (s.cleanup.confirmed) owned.delete(s);
      if (s.error) {
        if (!s.cleanup.confirmed) s.error.indeterminate = true;
        else if (['not-attempted', 'rejected-before-spawn'].includes(s.startOutcome)) s.error.indeterminate = false;
        stamp(s, s.error);
      }
      return s.cleanup;
    })();
    s.cleanupJob = job;
    job.finally(() => { if (s.cleanupJob === job) s.cleanupJob = null; }).catch(() => {});
    return job;
  }

  function releaseSlot(s) {
    s.releaseSlot?.();
    s.releaseSlot = null;
  }

  async function run(s, race, { launch, executable, entry }, { directory, args }) {
    s.phase = 'start'; s.startPending = true;
    s.startPromise = Promise.resolve().then(async () => {
      const isPreSpawnRejection = (e) =>
        (e?.code === 'APP_CAPABILITY_DENIED' && e.capability === 'app/runtime.execute' && e.operation === 'runtime.start')
        || (e?.code === 'APP_RUNTIME_CONCURRENCY_LIMIT' && (!e.operation || e.operation === 'runtime.start'));
      let info;
      // Only verified pre-spawn Host rejections prove no process was spawned.
      // Only the trusted constructor can bind an App task. No ambient token or
      // extra roots are supplied; Host still validates the task and its scope.
      const maxAttempts = 1 + retryDelaysMs.length;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (s.cancelled) throw s.cancelled;
        s.viewGuard?.();
        s.startOutcome = 'unknown';
        try {
          info = await sdk.runtime.start({ runtime: 'command', command: executable, args: ['-I', '-S', '-B', entry, ...args], cwd: directory,
            profile: launch.profile, network: launch.network, ...(taskId === undefined ? {} : { taskId }) });
          break;
        } catch (e) {
          s.startError = e;
          if (isPreSpawnRejection(e)) s.startOutcome = 'rejected-before-spawn';
          if (e?.code === 'APP_RUNTIME_CONCURRENCY_LIMIT' && (!e.operation || e.operation === 'runtime.start')
            && attempt < retryDelaysMs.length && !s.cancelled) {
            const delayMs = retryDelaysMs[attempt];
            let retryTimer;
            try {
              await Promise.race([
                new Promise((resolve) => { retryTimer = setTimeout(resolve, delayMs); retryTimer.unref?.(); }),
                s.interrupted,
              ]);
            } finally { clearTimeout(retryTimer); }
            continue;
          }
          throw e;
        }
      }
      const acknowledged = status(s, info); s.startOutcome = 'acknowledged'; return acknowledged;
    });
    s.startPromise.finally(() => { s.startPending = false; if (s.error) stamp(s, s.error); if (s.cleanup) lateCleanup(s); }).catch(() => {});
    await race(s.startPromise);
    if (!s.terminal) {
      s.phase = 'watch';
      const watch = await race(acquireWatch(s));
      while (!s.terminal && !watch.eof) await race(readWatch(s, watch));
    }
    s.phase = 'get';
    const final = await race(rpc(s, 'get'));
    if (s.terminal) releaseSlot(s);
    if (final.state !== 'exited' || final.exitCode !== 0 || final.signal) throw fault('FAILED', 'Research process did not exit successfully');
  }

  async function execute(s, request, signal, prepareFrame) {
    let reject, preparedResolve;
    const prepared = new Promise((resolve) => { preparedResolve = resolve; });
    Object.assign(s, { phase: 'validation', startOutcome: 'not-attempted', terminal: false, markerHandle: null,
      prepared, preparedResolve, rpc: {}, pendingRpc: new Set(), readers: new Set(), interrupted: new Promise((_, no) => { reject = no; }) });

    s.interrupted.catch(() => {});
    s.cancel = (e) => { if (!s.cancelled) { s.cancelled = e; reject(e); } };
    owned.add(s);

    const race = (p) => Promise.race([p, s.interrupted]);
    const abort = () => s.cancel(fault('CANCELLED', 'Host cancelled research call'));
    let timer, response;
    s.preparing = true;
    try {
      if (disposed) throw fault('DISPOSED', 'Bridge disposed');
      if (signal) { if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true }); }
      timer = setTimeout(() => s.cancel(fault('TIMEOUT', 'Research deadline exceeded')), timeoutMs);
      s.phase = 'installation';
      // Do not let this one-shot exchange opt into the Windows native profile.
      if (s.operation === PROJECT_FACT_DIGEST_BATCH && platform === 'win32') throw fault('UNSUPPORTED', 'Windows project digest reads are unavailable');
      const installation = await race(installCore(sdk, packageRoot, platform, arch, !!s.frameProjectId, s.projectRead));
      const { launch } = installation;
      s.launch = launch;
      s.phase = 'data-root';
      const data = await race(ownedRoot(sdk.dataDir));
      s.dataRoot = data;
      const rel = path.relative(packageRoot, data), inverse = path.relative(data, packageRoot);
      if (!rel || (launch.windows ? insideRoot(packageRoot, data) || insideRoot(data, packageRoot) : !rel.startsWith('..') || !inverse.startsWith('..')))
        throw fault('PATH_INVALID', 'Install/data overlap');
      // Bound simultaneous Host managed runtimes across the whole App below Hana's
      // per-App hard cap (4), preventing APP_RUNTIME_CONCURRENCY_LIMIT storms under
      // multi-worker + dashboard load. Queued cancellation stays clean (not-attempted).
      s.releaseSlot = await acquireRuntimeSlot(runtimeGate, s.interrupted);
      if (s.cancelled) throw s.cancelled;
      // Serialize scan + reservation + directory creation across bridge instances.
      // Do not race this allocation against cancellation: cleanup must see any
      // directory it creates before deciding that no process could write there.
      s.phase = 'request';
      const exchange = await prepareExchange(s, request, prepareFrame);
      if (s.cancelled) throw s.cancelled;
      s.preparing = false; s.preparedResolve();
      await run(s, race, installation, exchange);
      s.phase = 'result';
      let envelope;
      if (s.frame) {
        const reading = s.frame.takePublished(); s.pendingRpc.add(reading);
        reading.finally(() => { s.pendingRpc.delete(reading); if (s.cleanup) lateCleanup(s); }).catch(() => {});
        envelope = await race(reading);
      } else {
        const identity = s.scratchIdentity || s.exchange?.files;
        envelope = await race(json(s.dataRoot, exchange.resultPath, LIMIT, true,
          identity && (stat => { identity['result.json'] = stat; }), launch.windows));
      }
      response = decodeCoreResponse(envelope, s.requestId, s.operation, s.frame && s.finalGetExited);
      if (response.error) throw response.error;
      if (s.cancelled) throw s.cancelled;
      return response.result;
    } catch (cause) {
      const e = cause?.code?.startsWith('RESEARCH_RUNTIME_') ? cause : fault(/DENIED|PERMISSION|NOT_GRANTED|EACCES|EPERM/.test(cause?.code || '') ? 'DENIED' : 'FAILED', cause?.message || String(cause), cause);
      e.indeterminate ??= ['acknowledged', 'unknown'].includes(s.startOutcome);
      s.error = stamp(s, e); throw e;
    } finally {
      s.preparing = false; s.preparedResolve();
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      const result = await cleanup(s);
      releaseSlot(s);
      recordSettlement(s, signal, response, result);
      if (!s.error && !result.confirmed) {
        const e = fault('CLEANUP_FAILED', 'Cannot confirm runtime cleanup', result.errors[0]); e.indeterminate = true;
        s.error = stamp(s, e, result.errors[0]?.phase || 'cleanup'); throw e;
      }
    }
  }

  async function dispose() {
    disposed = true;
    const states = [...owned];
    const failures = await Promise.all(states.map(async (s) => {
      s.cancel(fault('DISPOSED', 'Bridge disposed'));
      const result = await cleanup(s);
      if (result.confirmed) return null;
      const primary = s.error || s.cancelled;
      primary.indeterminate ??= true; s.error = stamp(s, primary);
      return { requestId: s.requestId, primary: s.error, cleanup: result };
    }));
    if (failures.some(Boolean)) {
      const entries = failures.filter(Boolean);
      throw Object.assign(fault('CLEANUP_FAILED', 'Disposal could not confirm cleanup'), { phase: 'dispose', indeterminate: true,
        cleanup: { confirmed: false, errors: entries.flatMap((entry) => entry.cleanup.errors).slice(0, 16) }, errors: entries });
    }
  }

  return { execute, dispose };
}
