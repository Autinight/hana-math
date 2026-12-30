import { randomUUID } from 'node:crypto';
import { isResearcherId, isResearcherName } from '../project-workers.mjs';

export const LIMIT = 1 << 20;

export const PROJECT_FACT_DIGEST_BATCH = 'fact_digest_batch';
export const PROJECT_CORE_OPERATIONS = Object.freeze([
  'fact_search', 'fact_list', 'fact_list_page', 'fact_get',
  'objective_fact_get', 'objective_fact_search', 'objective_fact_graph', 'objective_fact_prune', 'objective_fact_revoke',
  'objective_memory_search', 'objective_fact_history',
  'seed_mount_closure', 'seed_invalidate', 'seed_status',
  'graph_neighbors',
  'proof_artifact_extract', 'proof_artifact_check_validity', 'proof_fact_evidence',
]);
const OPS = new Set([
  ...PROJECT_CORE_OPERATIONS, 'prepare_submission', 'fact_submit', PROJECT_FACT_DIGEST_BATCH,
  'dashboard_factgraph', 'dashboard_memory',
]);

// Only Creator finalize mints these inputs; copying/JSON cannot recreate the brand.
const factDigestBatchInputs = new WeakMap();
export function projectFactDigestBatchArguments(projectId, factIds) {
  const ids = [...factIds];
  if (ids.length < 2 || ids.length > 64 || ids.some(id => typeof id !== 'string' || id.length !== 16 || !/^[a-f0-9]{16}$/.test(id))
    || new Set(ids).size !== ids.length) throw fault('INVALID_REQUEST', 'Invalid finalize fact selection');
  const args = Object.freeze({ fact_ids: Object.freeze(ids) });
  factDigestBatchInputs.set(args, projectId);
  return args;
}
export function isProjectFactDigestBatchArguments(projectId, args) {
  return factDigestBatchInputs.has(args) && factDigestBatchInputs.get(args) === projectId;
}

const CONTROL_ID = /^control-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function fault(code, message, cause) { return Object.assign(new Error(message, { cause }), { code: `RESEARCH_RUNTIME_${code}` }); }
function plain(value, depth = 0, budget = { nodes: 0, bytes: 0 }) {
  if (++budget.nodes > 16384 || depth > 16) throw fault('INVALID_REQUEST', 'JSON structure limit exceeded');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') { budget.bytes += Buffer.byteLength(value); if (budget.bytes > LIMIT) throw fault('INVALID_REQUEST', 'JSON size limit exceeded'); return; }
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (!value || typeof value !== 'object' || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw fault('INVALID_REQUEST', 'Plain JSON required');
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') continue;
    if (Array.isArray(value) && (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) throw fault('INVALID_REQUEST', 'JSON array indices required');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor.enumerable || !('value' in descriptor)) throw fault('INVALID_REQUEST', 'Plain JSON properties required');
    plain(key, depth + 1, budget); plain(descriptor.value, depth + 1, budget);
  }
  if (Array.isArray(value) && Object.keys(value).length !== value.length) throw fault('INVALID_REQUEST', 'Dense JSON arrays required');
}
export const object = (v) => v && typeof v === 'object' && !Array.isArray(v);

export const member = (value, key) => {
  if (!value || !['object', 'function'].includes(typeof value)) return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
};

export async function bound(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fault('CLEANUP_FAILED', 'Cleanup deadline exceeded')), ms); })]); }
  finally { clearTimeout(timer); }
}

export const runtimeOperation = operation => OPS.has(operation) ? operation : null;

// These brands can only be carried by the original options object.
const projectScratchOptions = new WeakSet();
const dashboardOptions = new WeakSet(), dashboardMemoryOptions = new WeakSet(), dashboardViewOptions = new WeakMap();
const projectExchangeCalls = new WeakSet(), workerExchangeCalls = new WeakSet();
const refinementScopeOptions = new WeakMap();
const workerExchangeOps = new Set(['fact_submit', 'fact_search', 'prepare_submission', 'fact_get', 'objective_memory_search']);
// The graph operation is shared with Main's switch_proof write. Only these
// Worker actions may acquire an exchange for read retirement.
export function isObjectiveWorkerRead(op, args) {
  if (op === 'objective_fact_graph') return ['map', 'dependencies', 'dependents', 'closure', 'frontier', 'diff'].includes(args.action);
  return (op === 'objective_fact_get' || op === 'objective_fact_search') && !Object.hasOwn(args, 'action');
}
export function projectExchangeOptions(signal, refinementScope = null) {
  const options = Object.freeze({ signal });
  projectExchangeCalls.add(options);
  if (refinementScope) refinementScopeOptions.set(options, structuredClone(refinementScope));
  return options;
}
export function workerExchangeOptions(signal, refinementScope = null) {
  const options = Object.freeze({ signal });
  workerExchangeCalls.add(options);
  if (refinementScope) refinementScopeOptions.set(options, structuredClone(refinementScope));
  return options;
}
export function scopedCallOptions(signal, refinementScope = null) {
  const options = Object.freeze({ signal });
  if (refinementScope) refinementScopeOptions.set(options, structuredClone(refinementScope));
  return options;
}

const dashboardKinds = new Set(['conclusion', 'example', 'counterexample', 'proof_attempt', 'direction',
  'obstacle', 'dead_end', 'verification', 'elaboration', 'master_guidance']);
function validDashboardMemoryKeys(args, keys) {
  if ((args.view === 'overview' || args.view === 'channels') && keys.length === 1 && keys[0] === 'view') return true;
  return args.view === 'channel' && keys.length === 2 && keys.includes('view') && keys.includes('kind') && dashboardKinds.has(args.kind);
}
export function validProjectDashboardMemorySelection(args) {
  return validDashboardMemoryKeys(args, Reflect.ownKeys(args));
}
// Terminal is an internal view argument, never a member of a public selection.
// Callers here have already validated the argument object as plain JSON.
const FACT_ID = /^[0-9a-f]{16}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
export function validProjectDashboardReadArguments(operation, args, allowTerminal) {
  let keys = Reflect.ownKeys(args);
  if (keys.includes('terminal')) {
    if (!allowTerminal || args.terminal !== true) return false;
    keys = keys.filter(key => key !== 'terminal');
  }
  if (operation === 'dashboard_factgraph') {
    if (keys.length === 0) return true;
    if (args.mode === 'index') {
      if (!keys.every(k => ['mode', 'offset', 'limit', 'asOf'].includes(k))) return false;
      const offset = args.offset ?? 0, limit = args.limit ?? 512;
      return Number.isSafeInteger(offset) && offset >= 0 && offset < 4096
        && Number.isSafeInteger(limit) && limit >= 1 && limit <= 1024
        && (args.asOf === undefined || typeof args.asOf === 'string' && SHA256_HEX.test(args.asOf));
    }
    if (args.mode === 'fact') {
      return keys.every(k => ['mode', 'factId', 'asOf'].includes(k))
        && typeof args.factId === 'string' && FACT_ID.test(args.factId)
        && (args.asOf === undefined || typeof args.asOf === 'string' && SHA256_HEX.test(args.asOf));
    }
    return false;
  }
  return operation === 'dashboard_memory' && validDashboardMemoryKeys(args, keys);
}
// Only internal ProjectCoreAccess mints this; a model argument or a copy of
// the options object cannot authorize the dashboard operation.
export function projectDashboardFactgraphOptions(signal) {
  const options = Object.freeze({ signal });
  dashboardOptions.add(options);
  return options;
}
// The graph brand cannot be replayed as authority for shared memory.
export function projectDashboardMemoryOptions(signal) {
  const options = Object.freeze({ signal });
  dashboardMemoryOptions.add(options);
  return options;
}
export function projectDashboardViewOptions(operation, signal, guard) {
  if (!['dashboard_factgraph', 'dashboard_memory'].includes(operation) || typeof guard !== 'function') throw fault('INVALID_REQUEST', 'Invalid dashboard view options');
  const options = Object.freeze({ signal });
  dashboardViewOptions.set(options, { operation, guard });
  return options;
}
export function projectReadScratchOptions(signal) {
  const options = { signal };
  projectScratchOptions.add(options);
  return options;
}

// Serialize once before the first await. Only the validated request determines transport eligibility.
export function encodeCoreRequest(binding, operation, args, verification, options, taskId, prepareDashboardRead) {
  const requestId = randomUUID();
  let request, view, projectRead;
  let validationCode = 'INVALID_REQUEST';
  try {
    plain(binding); plain(args);
    const hasWorkerId = object(binding) && Object.hasOwn(binding, 'workerId');
    const bindingKeys = hasWorkerId ? 'author,projectId,role,runId,workerId' : 'author,projectId,role,runId';
    if (!object(binding) || Object.keys(binding).sort().join(',') !== bindingKeys || !['projectId', 'runId'].every((k) => typeof binding[k] === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(binding[k])) || typeof binding.author !== 'string' || !(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(binding.author)
      || binding.role === 'worker' && isResearcherId(binding.workerId) && isResearcherName(binding.author)) || !['main', 'worker', 'verifier'].includes(binding.role)
      || typeof operation !== 'string' || operation.length > 64 || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(operation)
      || !object(args)) throw fault('INVALID_REQUEST', 'Invalid binding, operation or arguments');
    if (hasWorkerId && (binding.role !== 'worker' || typeof binding.workerId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(binding.workerId))) throw fault('INVALID_REQUEST', 'Invalid workerId or non-worker binding');
    if (!object(options) || Object.keys(options).some((k) => k !== 'signal') || (options.signal !== undefined && !(options.signal instanceof AbortSignal))) throw fault('INVALID_REQUEST', 'Invalid host options');
    view = dashboardViewOptions.get(options);
    if (view && (view.operation !== operation || !prepareDashboardRead)) throw fault('INVALID_REQUEST', 'Dashboard view requires a managed read owner');
    const dashboard = operation === 'dashboard_factgraph' || operation === 'dashboard_memory';
    const finalizeDigests = operation === PROJECT_FACT_DIGEST_BATCH;
    if (finalizeDigests && (!isProjectFactDigestBatchArguments(binding.projectId, args) || !projectExchangeCalls.has(options)
      || taskId === undefined || binding.role !== 'main' || !CONTROL_ID.test(binding.runId)))
      throw fault('INVALID_REQUEST', 'Invalid internal finalize digest read');
    if (operation === 'proof_fact_evidence' && (!projectExchangeCalls.has(options) || refinementScopeOptions.has(options)
      || taskId === undefined || binding.role !== 'main' || !CONTROL_ID.test(binding.runId)
      || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'factId') || typeof args.factId !== 'string' || !/^[a-f0-9]{16}$/.test(args.factId)))
      throw fault('INVALID_REQUEST', 'Invalid internal fact evidence read');
    projectRead = dashboard || finalizeDigests || (['fact_get', 'fact_list_page'].includes(operation) && taskId !== undefined && binding.role === 'main'
      && (projectScratchOptions.has(options) || CONTROL_ID.test(binding.runId)));
    if (dashboard) {
      const admitted = view || (operation === 'dashboard_factgraph' ? dashboardOptions.has(options) : dashboardMemoryOptions.has(options));
      if (!admitted || !validProjectDashboardReadArguments(operation, args, !!view) || taskId === undefined
        || binding.role !== 'main' || !CONTROL_ID.test(binding.runId))
        throw fault('INVALID_REQUEST', 'Invalid internal dashboard operation');
    } else if (Object.hasOwn(args, 'terminal')) {
      throw fault('INVALID_REQUEST', 'Terminal witness requires an internal dashboard view');
    }
    if (verification !== undefined) {
      plain(verification);
      if (operation !== 'fact_submit' || !object(verification) || Object.keys(verification).sort().join(',') !== 'candidateDigest,predecessorDigests,report,verifierSessionId' || typeof verification.candidateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(verification.candidateDigest) || !object(verification.predecessorDigests) || !Object.entries(verification.predecessorDigests).every(([k, v]) => /^[a-f0-9]{16}$/.test(k) && typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) || typeof verification.verifierSessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(verification.verifierSessionId) || !object(verification.report)) throw fault('INVALID_REQUEST', 'Invalid internal verification');
    }
    const refinementScope = refinementScopeOptions.get(options) ?? null;
    if (refinementScope !== null) plain(refinementScope);
    request = JSON.stringify({
      schemaVersion: 1,
      requestId,
      operation,
      context: binding,
      arguments: args,
      ...(verification === undefined ? {} : { verification }),
      ...(refinementScope === null ? {} : { refinementScope }),
    });
    if (Buffer.byteLength(request) > LIMIT) throw fault('INVALID_REQUEST', 'Request exceeds 1 MiB');
    if (!OPS.has(operation)) {
      validationCode = 'UNREGISTERED_OPERATION';
      throw fault(validationCode, 'Unregistered research runtime operation');
    }
  } catch (cause) {
    const e = fault(validationCode, cause.message, cause);
    Object.assign(e, { requestId, operation: OPS.has(operation) ? operation : null, phase: 'validation', startOutcome: 'not-attempted',
      processTerminalConfirmed: false, runtimeId: null, indeterminate: false, cleanup: { confirmed: true, errors: [] } });
    throw e;
  }
  const scratch = projectScratchOptions.has(options) && taskId !== undefined && binding.role === 'main'
    && ['fact_list_page', 'fact_get'].includes(operation);
  const dashboardExchange = operation === 'dashboard_factgraph' && dashboardOptions.has(options) && Object.keys(args).length === 0
    || operation === 'dashboard_memory' && dashboardMemoryOptions.has(options) && args.view === 'overview';
  const exchange = taskId !== undefined && (
    (projectExchangeCalls.has(options) || dashboardExchange) && binding.role === 'main' && CONTROL_ID.test(binding.runId)
    || workerExchangeCalls.has(options) && binding.role === 'worker' && binding.workerId
      && (workerExchangeOps.has(operation) || isObjectiveWorkerRead(operation, args))
  );
  return { requestId, request, projectRead, view, scratch, exchange };
}
