// Trusted Host bridge and single-use evidence. Only this module has the original call promise.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isProxy } from 'node:util/types';
import { createManagedReadOwner, managedReadOwnerFor, managedDashboardReadOwnerFor } from './managed-read-owner.mjs';
import { exchangeFiles } from './owned-core-exchange.mjs';
import { encodeCoreRequest, object, member } from './core-protocol.mjs';
import { scratchFiles, scratchFile } from './core-files.mjs';
import { releaseExchange, retireScratch } from './core-ipc.mjs';
import { finalCleanExit, failureSummary } from './core-response.mjs';
import { createCoreProcesses } from './core-process.mjs';

export {
  PROJECT_FACT_DIGEST_BATCH,
  PROJECT_CORE_OPERATIONS,
  projectFactDigestBatchArguments,
  isProjectFactDigestBatchArguments,
  isObjectiveWorkerRead,
  projectExchangeOptions,
  workerExchangeOptions,
  scopedCallOptions,
  validProjectDashboardMemorySelection,
  validProjectDashboardReadArguments,
  projectDashboardFactgraphOptions,
  projectDashboardMemoryOptions,
  projectDashboardViewOptions,
  projectReadScratchOptions,
} from './core-protocol.mjs';
export {
  CORE_CALLS_MAX_BYTES,
  CORE_CALLS_MAX_DIRECTORIES,
  CORE_CALL_RESERVATION_BYTES,
  CORE_CALLS_MAX_ENTRIES,
  readManagedIpcUsage,
} from './core-ipc.mjs';
export { DEFAULT_MAX_CONCURRENT_RUNTIMES } from './core-process.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const completedReadScratch = new WeakMap();
const completedFrames = new WeakMap();
const completedExchanges = new WeakMap();
const checkedRejections = new WeakMap();
const ipcRefusals = new WeakMap();

// Settlement must present the original bridge, promise, operation and raw value.
// A copied value, a wrapper promise, or a restarted App cannot take the proof.
export function takeSettledCoreExchange(bridge, attempt, operation, value) {
  const proof = completedExchanges.get(attempt);
  if (!proof || proof.bridge !== bridge || proof.operation !== operation || proof.value !== value) return null;
  completedExchanges.delete(attempt);
  let release = proof.release;
  return (guard, authorize) => {
    const once = release; release = null;
    return once?.(guard, authorize);
  };
}

export function takeProjectReadScratch(bridge, attempt, operation, value) {
  const proof = completedReadScratch.get(attempt);
  if (!proof || proof.s.invocation.bridge !== bridge || proof.s.operation !== operation || proof.value !== value) return null;
  completedReadScratch.delete(attempt);
  if (proof.releaseFrame) return proof.releaseFrame;
  if (!proof.s.withScratchLifetime(() => true, proof.s.scratchTenure)) return null;
  let state = proof.s;
  return () => {
    const owned = state; state = null;
    if (owned) owned.withScratchLifetime(() => retireScratch(owned), owned.scratchTenure);
  };
}
// Only the trusted caller may take this after settling and persisting the
// failed task. Cleanup of the settled call (abort/dispose) is not a revocation.
function takeFrame(kind, bridge, attempt, operation, error) {
  const proof = completedFrames.get(attempt);
  if (!proof || proof.kind !== kind || proof.bridge !== bridge || proof.operation !== operation || proof.error !== error) return null;
  completedFrames.delete(attempt);
  let accept = proof.accept;
  return () => {
    const rearm = accept; accept = null;
    return rearm?.() ?? false;
  };
}

export function takeDashboardBusyFrame(bridge, attempt, operation, error) {
  return takeFrame('busy', bridge, attempt, operation, error);
}
export function takeDashboardGraphFallbackFrame(bridge, attempt, operation, error) {
  return takeFrame('fallback', bridge, attempt, operation, error);
}

// Read-only; does not follow cause/runtime or accept a thenable/derived promise in place of the original call.
export function runtimeManagedIpcRefusal(bridge, promise, error, operation) {
  const proof = ipcRefusals.get(promise);
  return proof && proof.bridge === bridge && proof.error === error && proof.operation === operation
    && member(error, 'code') === 'RESEARCH_RUNTIME_CAPACITY' && member(error, 'requestId') === proof.requestId
    && member(error, 'operation') === operation ? proof.reason : null;
}

function rejectionSource(source) {
  if (!source || isProxy(source)) return null;
  const stored = checkedRejections.get(source);
  return stored && member(source, 'code') === 'RESEARCH_RUNTIME_REJECTED'
    && member(source, 'requestId') === stored.requestId && member(source, 'operation') === stored.operation ? stored : null;
}
/** Read-only, fresh scalar projection; no traversal, adoption or grant API. */
export function runtimeRejectionInfo(source) {
  const stored = rejectionSource(source);
  return stored ? { ...stored.value } : null;
}

/** Pure, bounded public projection. Never returns message/stack/cause/details,
 * paths, argv, or coreError/coreResult. Internal errors retain their full causes. */
export function runtimeFailureInfo(error) {
  const requests = member(error, 'requests');
  const failures = Array.isArray(requests) ? requests : member(error, 'errors');
  const result = { ...failureSummary(error), requests: Array.isArray(failures) ? failures.slice(0, 32)
    .filter((entry) => member(entry, 'primary')).map((entry) => ({ primary: failureSummary(member(entry, 'primary')) })) : [] };
  const source = rejectionSource(error);
  if (source && result.code === 'RESEARCH_RUNTIME_REJECTED' && result.requestId === source.requestId && result.operation === source.operation)
    checkedRejections.set(result, source);
  return result;
}
export function runtimeDiagnostics(error) {
  let stored;
  try { stored = error && Object.getOwnPropertyDescriptor(error, 'runtime')?.value; } catch { /* Not a DTO holder. */ }
  const saved = runtimeFailureInfo(stored);
  if (saved.code?.startsWith('RESEARCH_RUNTIME_')) return saved;
  const value = runtimeFailureInfo(error);
  return value.code?.startsWith('RESEARCH_RUNTIME_') ? value : null;
}

const managedDashboardFactories = new WeakMap();
export const supportsManagedDashboardReads = createCore => managedDashboardFactories.has(createCore);
export const resetManagedDashboardSlot = (createCore, projectId) => managedDashboardFactories.get(createCore)?.resetDashboardSlot?.(projectId) ?? false;

// Composition used by the App entry and the isolated end-to-end fixture.
// The host supplies one dedicated child per App instance. No startup IO.
export function createAppResearchCore(sdk, { packageRoot = ROOT, timeoutMs, cleanupTimeoutMs, maxConcurrentRuntimes, concurrencyRetryDelaysMs } = {}) {
  const owner = createManagedReadOwner(sdk), dataDir = sdk.dataDir;
  let closed = false;
  // Only this composition can enroll a new exchange. Never infer whole-root
  // exclusivity, re-adopt a previous instance's ID, or enable an untested OS.
  const supported = process.platform === 'darwin' && process.arch === 'arm64';
  const ownsNewExchange = supported ? data => !closed && data === dataDir && sdk.dataDir === dataDir : null;
  const createCore = ({ taskId } = {}) => buildResearchRuntime(sdk, { packageRoot, timeoutMs, cleanupTimeoutMs, taskId,
    managedReadOwner: owner, maxConcurrentRuntimes, concurrencyRetryDelaysMs }, ownsNewExchange);
  if (supported) managedDashboardFactories.set(createCore, owner);
  return Object.freeze({ createCore, dispose: () => { closed = true; return owner.dispose(); } });
}
export function createResearchRuntime(sdk, options) { return buildResearchRuntime(sdk, options); }

function buildResearchRuntime(sdk, {
  packageRoot = ROOT, platform = process.platform, arch = process.arch, timeoutMs = 60000, cleanupTimeoutMs = 12000,
  taskId, withExclusiveReadScratch, managedReadOwner, maxConcurrentRuntimes, concurrencyRetryDelaysMs,
} = {}, ownsNewExchange) {
  const prepareRead = managedReadOwner === undefined ? null : managedReadOwnerFor(managedReadOwner, sdk);
  const prepareDashboardRead = managedReadOwner === undefined ? null : managedDashboardReadOwnerFor(managedReadOwner, sdk);
  // Internal construction dependency, deliberately absent at the production entry.
  // A trusted host must already own this exact SDK/root for the entire synchronous
  // callback, and supply a fresh symbol for each distinct tenure. Neither the
  // directory's permissions nor the result of calling the provider grants access.
  function inScratchLifetime(data, action, expected) {
    let open = true, used = false, result;
    try {
      if (data !== sdk.dataDir) return;
      withExclusiveReadScratch(sdk, data, tenure => {
        if (!open || used || typeof tenure !== 'symbol' || (expected !== undefined && tenure !== expected)) return;
        used = true;
        result = action(tenure);
      });
      return result;
    } catch { /* Optional evidence or reclamation cannot fail the read. */ }
    finally { open = false; }
  }

  const { execute, dispose } = createCoreProcesses(sdk, {
    packageRoot, platform, arch, timeoutMs, cleanupTimeoutMs, taskId,
    maxConcurrentRuntimes, concurrencyRetryDelaysMs, recordSettlement,
  });

  function recordSettlement(s, signal, response, result) {
    const { promise, bridge } = s.invocation;
    const { requestId, operation } = s;
    if (s.ipcRefusal) ipcRefusals.set(promise, { bridge, requestId, operation, ...s.ipcRefusal });
    if (response?.diagnostic && !s.cancelled) {
      checkedRejections.set(response.error, { requestId, operation, value: response.diagnostic });
    }
    const settled = !s.cancelled && !signal?.aborted && s.startOutcome === 'acknowledged' && s.terminal && result.confirmed;
    const value = response?.result;
    if (s.frame) {
      const kind = settled && response?.error === s.error && response?.frame;
      if (settled && object(value) && !s.error) {
        completedReadScratch.set(promise, { s, value, releaseFrame: s.frame.accept });
      } else if (kind === 'busy' || kind === 'fallback') {
        completedFrames.set(promise, { kind, bridge, operation, error: s.error, accept: s.frame.accept });
      } else if (result.confirmed && (s.terminal || ['not-attempted', 'rejected-before-spawn'].includes(s.startOutcome))
        && s.error?.code !== 'RESEARCH_RUNTIME_READ_SLOT_FENCED'
        && (s.cancelled || signal?.aborted || s.error?.code === 'RESEARCH_RUNTIME_TIMEOUT'
          || kind === 'clean'
          || ['WORKSPACE_MONITOR_UNAVAILABLE', 'PROJECT_DASHBOARD_VIEW_DENIED', 'PROJECT_DASHBOARD_VIEW_CHANGED',
            'PROJECT_DASHBOARD_SNAPSHOT_CHANGED', 'DASHBOARD_VIEW_EXPIRED', 'DASHBOARD_VIEW_REPLACED',
            'DASHBOARD_VIEW_HOST_DENIED', 'PROJECT_OWNER_DENIED', 'PROJECT_MAIN_DENIED'].includes(s.error?.cause?.code))) {
        s.frame.retire?.();
      } else s.frame.fence();
      return;
    }
    if (!settled || s.error || !object(value)) return;
    if (s.scratchDirectories && s.scratchIdentity['.complete']?.size === 0n
      && scratchFiles.every(name => scratchFile(s.scratchIdentity[name])) && s.withScratchLifetime(() => true, s.scratchTenure)) {
      completedReadScratch.set(promise, { s, value });
    }
    const exchange = s.exchange;
    if (!exchange || !response.exact || !s.finalGetExited || !finalCleanExit(s.info)) return;
    const live = () => s.freshExchange(s.dataRoot) && !s.cancelled && !signal?.aborted;
    if (live() && !s.startPending && !s.watchPending && !s.pendingRpc.size && !s.readers.size
      && !s.markerHandle && exchange.files['.complete']?.size === 0n && exchangeFiles.every(name => scratchFile(exchange.files[name]))) {
      completedExchanges.set(promise, { bridge, operation, value,
        release: (guard, authorize) => releaseExchange(exchange, live, cleanupTimeoutMs, guard, authorize) });
    }
  }

  function call(binding, operation, args = {}, verification, options = {}) {
    const invocation = { bridge, promise: null };
    // Local IPC admission is reached only after async installation/data-root checks.
    invocation.promise = callInternal(invocation, binding, operation, args, verification, options);
    return invocation.promise;
  }
  async function callInternal(invocation, binding, operation, args, verification, options) {
    const { requestId, request, projectRead, view, scratch, exchange } =
      encodeCoreRequest(binding, operation, args, verification, options, taskId, prepareDashboardRead);
    const callState = { invocation, requestId, operation, projectRead };
    if (view) {
      callState.frameProjectId = binding.projectId;
      callState.viewGuard = view.guard;
    } else if (scratch && typeof withExclusiveReadScratch === 'function') {
      callState.withScratchLifetime = (action, expected) => inScratchLifetime(callState.dataRoot, action, expected);
    } else if (scratch && prepareRead) {
      callState.frameProjectId = binding.projectId;
    } else if (exchange && ownsNewExchange) {
      callState.freshExchange = ownsNewExchange;
    }
    return execute(callState, request, options.signal, view ? prepareDashboardRead : prepareRead);
  }
  const bridge = Object.freeze({ call, dispose });
  return bridge;
}
