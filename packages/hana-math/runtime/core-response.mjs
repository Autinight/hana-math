import { isProxy } from 'node:util/types';
import { fault, object, member, runtimeOperation } from './core-protocol.mjs';

const TERMINAL = new Set(['exited', 'failed', 'stopped']);
export const finalCleanExit = info => info.state === 'exited' && info.exitCode === 0 && info.signal == null;
export const isRuntimeState = state => STATES.has(state);
export const terminalState = state => TERMINAL.has(state);
const STATES = new Set(['starting', 'ready', 'stopping', ...TERMINAL]);

function exactKeys(value, keys) {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
// Exact refusals may release a settled read. Only two known dashboard replies
// may rearm the existing frame, after the caller independently accepts them.
function classifyFrame(operation, envelope, diagnostic) {
  const hasDiagnostic = Object.hasOwn(envelope, 'diagnostic');
  const keys = ['schemaVersion', 'requestId', 'ok', 'error'];
  if (hasDiagnostic) {
    if (!diagnostic) return null;
    keys.push('diagnostic');
  }
  if (!exactKeys(envelope, keys) || !exactKeys(envelope.error, ['code', 'message'])) return null;
  const code = member(envelope.error, 'code'), message = member(envelope.error, 'message');
  if (typeof code !== 'string' || !code || code.length > 64
    || typeof message !== 'string' || !message || message.length > 4096) return null;
  const dashboard = operation === 'dashboard_factgraph' || operation === 'dashboard_memory';
  if (dashboard && !hasDiagnostic && code === 'busy' && message === 'project is busy') return 'busy';
  if (operation === 'dashboard_factgraph' && message.length <= 256
    && ['size_limit', 'fact_page_changed', 'not_found'].includes(code)) return 'fallback';
  return 'clean';
}

const PHASES = new Set(['validation', 'installation', 'data-root', 'request', 'start', 'watch', 'get', 'result', 'cleanup', 'cleanup-start', 'cleanup-get', 'cleanup-stop', 'cleanup-watch', 'cleanup-reader', 'cleanup-pending', 'cleanup-marker', 'dispose']);
const START_OUTCOMES = new Set(['not-attempted', 'rejected-before-spawn', 'acknowledged', 'unknown']);
const SDK_OPERATIONS = new Set(['runtime.start', 'runtime.get', 'runtime.watch', 'runtime.stop', 'runtime.list', 'tasks.resolveScope']);
const SDK_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const SDK_CAPABILITIES = new Set(['app/runtime.execute', 'app/runtime.network', 'app/runtime.native', 'app/runtime.local-machine', 'app/tasks.manage']);
// Diagnostic codes only. Host 1.5.48-beta RuntimeErrorCode is defined in
// bundle/index.js:171552–171570 and task scope checks at 176740–176755;
// none of these diagnostic identifiers expand the no-spawn proof below.
const SDK_CODES = new Set(['APP_TASK_SCOPE_INVALID', 'APP_CALL_TOKEN_INVALID', 'app_resource_call_token_invalid', 'APP_CAPABILITY_DENIED', 'CAPABILITY_DENIED', 'APP_HOST_ERROR', 'APP_SDK_CONTEXT_REQUIRED', 'APP_SDK_HOST_UNSUPPORTED', 'RPC_TIMEOUT', 'RPC_ABORTED', 'BUS_REQUEST_ABORTED', 'APP_RUNTIME_IPC_TIMEOUT',
  'APP_RUNTIME_CAPABILITY_DENIED', 'APP_RUNTIME_NETWORK_DENIED', 'APP_RUNTIME_NATIVE_DENIED', 'APP_RUNTIME_LOCAL_MACHINE_DENIED',
  'APP_RUNTIME_DISPOSED', 'APP_RUNTIME_SANDBOX_UNAVAILABLE', 'APP_RUNTIME_LOOPBACK_UNSUPPORTED', 'APP_RUNTIME_INVALID_INPUT',
  'APP_RUNTIME_SCOPE_DENIED', 'APP_RUNTIME_CONCURRENCY_LIMIT', 'APP_RUNTIME_NOT_FOUND', 'APP_RUNTIME_NOT_READY',
  'APP_RUNTIME_FETCH_TIMEOUT', 'APP_RUNTIME_FETCH_RESPONSE_TOO_LARGE', 'APP_RUNTIME_SERVICE_STOPPED', 'APP_RUNTIME_SERVICE_UNAVAILABLE',
  'APP_RUNTIME_SERVICE_ID_CONFLICT', 'APP_RUNTIME_SERVICE_OBSERVER_LIMIT']);
const FAILURE_CODES = new Set([...SDK_CODES, 'EACCES', 'EPERM', 'ENOENT', 'EIO', 'EEXIST', 'ENOTDIR', 'ERR_ACCESS_DENIED',
  ...['INVALID_REQUEST', 'UNREGISTERED_OPERATION', 'PATH_INVALID', 'INVALID_RESULT', 'CAPACITY', 'CLEANUP_FAILED', 'CLEANUP_PENDING', 'UNKNOWN_START', 'UNSUPPORTED', 'MISSING', 'DISPOSED', 'CANCELLED', 'TIMEOUT', 'FAILED', 'DENIED', 'REJECTED', 'READ_SLOT_FENCED'].map((code) => `RESEARCH_RUNTIME_${code}`)]);

const enumValue = (set, value) => typeof value === 'string' && set.has(value) ? value : null;
export const runtimeIdValue = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ? value : null;
const ENFORCEMENTS = new Set(['full', 'partial', 'none']);
export function runtimeFields(value, stateKey = 'runtimeState') {
  const exitCode = member(value, 'exitCode'), signal = member(value, 'signal'), backend = member(value, 'backend');
  return { runtimeState: enumValue(STATES, member(value, stateKey)),
    exitCode: Number.isInteger(exitCode) && exitCode >= -2147483648 && exitCode <= 2147483647 ? (exitCode === 0 ? 0 : exitCode) : null,
    signal: typeof signal === 'string' && /^SIG[A-Z0-9]{1,29}$/.test(signal) ? signal : null,
    enforcement: enumValue(ENFORCEMENTS, member(value, 'enforcement')),
    backend: typeof backend === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(backend) ? backend : null };
}
function sdkFields(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const operation = enumValue(SDK_OPERATIONS, member(value, 'operation'));
  return operation ? { code: enumValue(SDK_CODES, member(value, 'code')), operation,
    kind: enumValue(SDK_KINDS, member(value, 'kind')), capability: enumValue(SDK_CAPABILITIES, member(value, 'capability')) } : null;
}
function sdkFailure(error) {
  for (let depth = 0, value = error; depth < 5 && value; depth++, value = member(value, 'cause')) {
    // Persisted DTO.sdk is re-projected through exactly the same scalar enums;
    // do not spread it or follow arbitrary nested causes/details inside it.
    const sdk = sdkFields(value) || sdkFields(member(value, 'sdk'));
    if (sdk) return sdk;
  }
  return null;
}
export function failureSummary(error) {
  const cleanup = member(error, 'cleanup');
  const errors = member(cleanup, 'errors');
  const safeErrors = Array.isArray(errors) ? errors.slice(0, 16).map((entry) => ({ code: enumValue(FAILURE_CODES, member(entry, 'code')),
    phase: enumValue(PHASES, member(entry, 'phase')), sdk: sdkFailure(entry) })) : [];
  const rid = member(error, 'requestId');
  return { code: enumValue(FAILURE_CODES, member(error, 'code')), phase: enumValue(PHASES, member(error, 'phase')),
    requestId: typeof rid === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(rid) ? rid : null,
    runtimeId: runtimeIdValue(member(error, 'runtimeId')), ...runtimeFields(error), operation: runtimeOperation(member(error, 'operation')),
    startOutcome: enumValue(START_OUTCOMES, member(error, 'startOutcome')),
    processTerminalConfirmed: typeof member(error, 'processTerminalConfirmed') === 'boolean' ? member(error, 'processTerminalConfirmed') : null,
    indeterminate: typeof member(error, 'indeterminate') === 'boolean' ? member(error, 'indeterminate') : null,
    sdk: sdkFailure(error) || sdkFailure(member(error, 'startError')), cleanup: { confirmed: typeof member(cleanup, 'confirmed') === 'boolean' ? member(cleanup, 'confirmed') : null,
      errorCodes: [...new Set(safeErrors.flatMap((entry) => [entry.code, entry.sdk?.code]).filter(Boolean))], errors: safeErrors } };
}
// Current-call capabilities only: no Error/DTO own fields or Symbols, no JSON inheritance.

const REJECTION_REASONS = new Map([
  ['fact-page-changed', ['fact-index', null, 'restart-enumeration', 'fact_page_changed']],
  ['invalid-cursor', ['fact-index', null, 'fix-request', 'invalid_cursor']],
  ['fact-page-bytes', ['fact-index', 'bytes', 'report-capacity', 'size_limit']],
  ['response-bytes', ['response', 'bytes', 'reduce-response-scope', 'size_limit']],
  ...[['shared-fact-bytes', 'canonical-fact'], ['shared-glossary-bytes', 'glossary'], ['shared-verification-bytes', 'verification-trace'],
    ['shared-other-file-bytes', 'shared-file'], ['shared-tree-bytes', 'shared-tree'], ['other-file-bytes', 'file']]
    .map(([reason, resource]) => [reason, [resource, 'bytes', 'report-capacity', 'size_limit']]),
  ['shared-tree-files', ['shared-tree', 'files', 'report-capacity', 'size_limit']],
  ['shared-tree-entries', ['shared-tree', 'entries', 'report-capacity', 'size_limit']],
  ['control-bytes', ['control-store', 'bytes', 'report-capacity', 'capacity_exceeded']],
  ['control-entries', ['control-store', 'entries', 'report-capacity', 'capacity_exceeded']],
]);
function checkedDiagnostic(raw, coreCode, operation) {
  if (!raw || typeof raw !== 'object' || isProxy(raw) || Array.isArray(raw)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return null;
  const keys = ['version', 'reason', 'observed', 'observedLowerBound', 'limit', 'reserve'];
  if (Reflect.ownKeys(raw).length !== keys.length) return null;
  const v = {};
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) return null;
    v[key] = d.value;
  }
  const rule = typeof v.reason === 'string' ? REJECTION_REASONS.get(v.reason) : null;
  const number = (value, min) => value === null || Number.isSafeInteger(value) && value >= min;
  if (v.version !== 1 || !rule || coreCode !== rule[3] || !runtimeOperation(operation)
    || !number(v.observed, 0) || !number(v.limit, 1) || !number(v.reserve, 0)
    || (v.observed === null ? v.observedLowerBound !== null : typeof v.observedLowerBound !== 'boolean')) return null;
  if (['fact-page-changed', 'invalid-cursor', 'fact-page-bytes'].includes(v.reason) && operation !== 'fact_list_page') return null;
  if (['fact-page-changed', 'invalid-cursor'].includes(v.reason)
    && [v.observed, v.observedLowerBound, v.limit, v.reserve].some(x => x !== null)) return null;
  const result = { version: 1, origin: 'checked-facade-result', observation: 'at-refusal', reason: v.reason,
    resource: rule[0], unit: rule[1], observed: v.observed, observedLowerBound: v.observedLowerBound,
    limit: v.limit, reserve: v.reserve, suggestedAction: rule[2] };
  return Buffer.byteLength(JSON.stringify(result)) <= 2048 ? Object.freeze(result) : null;
}

// Only the bridge that actually read the response can associate it with the original call.
export function decodeCoreResponse(envelope, requestId, operation, managedFrame) {
  if (envelope?.schemaVersion !== 1 || envelope.requestId !== requestId || typeof envelope.ok !== 'boolean') throw fault('INVALID_RESULT', 'Result identity mismatch');
  if (!envelope.ok) {
    const error = fault('REJECTED', envelope.error?.message || 'Research core rejected request');
    error.coreError = envelope.error;
    if (Object.hasOwn(envelope, 'result')) error.coreResult = envelope.result;
    error.indeterminate = envelope.error?.mutationState === 'indeterminate';
    const diagnostic = checkedDiagnostic(member(envelope, 'diagnostic'), member(envelope.error, 'code'), operation);
    const frame = managedFrame ? classifyFrame(operation, envelope, diagnostic) : null;
    return { error, diagnostic, frame };
  }
  if (!Object.hasOwn(envelope, 'result')) throw fault('INVALID_RESULT', 'Missing result');
  return { result: envelope.result, exact: exactKeys(envelope, ['schemaVersion', 'requestId', 'ok', 'result']) };
}
