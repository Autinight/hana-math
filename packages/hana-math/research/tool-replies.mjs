import lines from '../lines.generated.mjs';
import { isProxy } from 'node:util/types';
import { runtimeDiagnostics, runtimeRejectionInfo } from '../runtime/research-runtime.mjs';
import { validateFactPage, MODEL_TOOL_TEXT_BYTES } from '../fact-page.mjs';
import { classifyToolError } from '../error-catalog.mjs';
import {
  plain,
  check,
  safeCode,
  string,
  id,
  predecessors,
  jsonValue,
  pageOptions,
  failed,
  TOTAL,
  validationHint,
} from './tool-values.mjs';
import { exampleForTool } from './tool-declarations.mjs';

const resumeSetupMessages = Object.freeze({
  PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED: 'Setup recovery or kickoff was already attempted. No kickoff will be sent again.',
  PROJECT_RESUME_SETUP_NOT_ELIGIBLE: 'The recorded setup failure is not an isolated, pre-kickoff Main tool-selection failure.',
  PROJECT_RESUME_SETUP_TASK_UNCONFIRMED: 'Could not verify that the original setup task failed and its cleanup settled for this project.',
  PROJECT_RESUME_SETUP_MAIN_MISMATCH: 'The original Main session, workspace, saved role or model could not be verified.',
  PROJECT_RESUME_SETUP_MAIN_HISTORY_UNCONFIRMED: 'The Host did not confirm that the original Main has no prior messages.',
  PROJECT_RESUME_SETUP_MAIN_NOT_IDLE: 'The Host did not confirm that the original Main is idle.',
  PROJECT_RESUME_SETUP_WORK_UNCONFIRMED: 'The original project could not be proven free of prior work or worker start attempts.',
  PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED: 'The original project workspace or material could not be verified without rebuilding it.',
  PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED: 'The Host did not confirm current tools on the original Main; no kickoff was sent.',
  PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN: 'Kickoff may have been delivered, but its acceptance or settlement could not be confirmed. It will not be retried.',
  PROJECT_RESUME_SETUP_CHANGED: 'The project changed during recovery; no further recovery operation was made.',
});
const refusalMessages = {
  'restart-enumeration': 'The fact-index observation changed. Discard all accumulated pages and restart from the first page; never mix snapshots. This diagnostic does not establish write settlement or cleanup.',
  'fix-request': 'The fact-page cursor is invalid. Correct the request or restart from the first page using the returned cursor unchanged. This is not an empty graph or a successful request.',
  'reduce-response-scope': 'The facade response exceeded its limit. Use bounded listing pages or reduce a search limit where appropriate; fact_search is not complete enumeration. Do not truncate complete proofs or omit mathematically required data. Report the failure if a full fact cannot be delivered; no automatic retry or cleanup was performed.',
  'report-capacity': 'The indicated file or storage resource exceeded a capacity check. Report the affected category; the request did not complete and this is not an empty graph. Measurements describe the refusal, not current free space or write/cleanup certainty. Do not automatically retry, revoke facts, delete history or unknown records, reset the project, or omit mathematically required data.',
};
const factGetMessages = Object.freeze({
  FACT_NOT_FOUND: 'The requested Fact or proof was not found among active results in this project.',
  FACT_REVOKED: 'The requested Fact or proof was revoked and cannot be used as evidence.',
  READ_POSITION_INVALID: 'The version or reading position changed. Discard earlier parts and restart the read.',
  PROJECT_NOT_READY: 'The project or its materials are not ready. Check setup status before proceeding.',
  OBJECTIVE_NOT_FOUND: 'Check the objective ID against the current project.',
  OBJECTIVE_MEMBER_REQUIRED: 'Choose a current member of this objective.',
  OBJECTIVE_TRANSFER_INVALID: 'A transfer requires a different objective.',
  OBJECTIVE_MEMORY_NOT_FOUND: 'Check the message ID in this objective.',
  NOTES_MATCH_NOT_UNIQUE: 'Read the latest notes and choose a passage that occurs exactly once.',
  POOL_ASSIGNMENT_STALE: 'The assignment has changed. Do not retry the old assignment.',
  PROJECT_RECORD_INVALID: lines.invalidProject,
  PROJECT_OWNER_DENIED: 'This action requires an authorized external session.',
  PROJECT_MAIN_DENIED: 'This action requires the project’s bound Main session.',
  PROJECT_CONTROL_BUSY: 'Another project control operation is currently in progress for this project/worker; retry after it completes.',
  PROJECT_CORE_UNSETTLED: 'A prior Core operation is still pending. Check project status if the blocker persists.',
  PROJECT_DOCTOR_CHANGED: 'Project state changed concurrently while doctor was reading; retry doctor alone after in-flight calls settle.',
  RECHECK_NOT_NEEDED: 'No active recovery fence exists for this worker run. No action is needed.',
});
const HOST_ERROR_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const HOST_ERROR_OP_RE = /^(?:session|sessions|agent|agents|role|roles|model|models|tool|tools|task|tasks|bus|runtime|resources|storage|documents)[:.][A-Za-z][A-Za-z0-9_.-]{0,48}$/;
function hostErrorDiagnostics(cause) {
  if (cause === null || typeof cause !== 'object' || isProxy(cause)) return null;
  const op = Object.getOwnPropertyDescriptor(cause, 'operation')?.value;
  const kind = Object.getOwnPropertyDescriptor(cause, 'kind')?.value;
  const hostOperation = typeof op === 'string' && HOST_ERROR_OP_RE.test(op) ? op : null;
  const hostKind = typeof kind === 'string' && HOST_ERROR_KINDS.has(kind) ? kind : null;
  if (!hostOperation && !hostKind) return null;
  return { ...(hostOperation ? { hostOperation } : {}), ...(hostKind ? { hostKind } : {}) };
}
export function toolError(cause, toolName = null, action = null, rawArgs = null) {
  const runtime = runtimeDiagnostics(cause), code = safeCode(cause);
  const host = runtime ? null : hostErrorDiagnostics(cause);
  const hint = code === 'RESEARCH_TOOL_INVALID_INPUT' ? validationHint(cause) : null;
  const example = code === 'RESEARCH_TOOL_INVALID_INPUT' && toolName
    ? exampleForTool(toolName, action)
    : null;
  const classified = classifyToolError(code, { cause, args: rawArgs, toolName, action });
  const error = {
    code,
    category: classified.category,
    retryable: classified.retryable,
    message: hint
      ? hint
      : code === 'SUBMISSION_CORE_BUSY'
      ? 'This preparation did not execute in Core and did not register a candidate. The same worker, if still active, may explicitly retry its submission. No automatic replay was performed.'
      : code === 'CALLER_UNBOUND' && !classified.message
      ? 'This tool requires an authorized bound session (e.g. a bound project Main, Worker, or Verifier session).'
      : Object.hasOwn(factGetMessages, code) ? factGetMessages[code]
      : Object.hasOwn(resumeSetupMessages, code) ? resumeSetupMessages[code]
      : classified.message
      ? classified.message
      : host?.hostOperation
        ? `The research tool request failed during Host operation ${host.hostOperation}; no identity, model or permission fallback was used.`
        : 'The research tool request did not complete; no identity, model or permission fallback was used.',
    ...(classified.recovery ? { recovery: classified.recovery } : {}),
    ...(classified.details ? { details: classified.details } : {}),
    ...(runtime ? { runtime } : {}),
    ...(host || {}),
    ...(example ? { example } : {}),
  };
  // Project wrappers carry the original in-memory runtime DTO, not a branded
  // replacement Error. Never promote a nested/late rejection over another code.
  const primaryCode = cause && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : null;
  const rejection = primaryCode === 'RESEARCH_RUNTIME_REJECTED' && error.code === primaryCode ? runtimeRejectionInfo(runtime) : null;
  if (rejection) {
    error.rejection = rejection;
    error.message = refusalMessages[rejection.suggestedAction] + (runtime?.indeterminate === true
      ? ' runtime.indeterminate is true: a mutation may already have taken effect; reconcile state before any retry.' : '');
  }
  if (cause?.resultCleanup) {
    const cleanup = cause.resultCleanup, secondary = cleanup.error;
    const diagnostic = secondary ? runtimeDiagnostics(secondary) : null;
    error.resultCleanup = { confirmed: typeof cleanup.confirmed === 'boolean' ? cleanup.confirmed : null,
      error: secondary ? { code: safeCode(secondary), ...(diagnostic ? { runtime: diagnostic } : {}) } : null };
  }
  return error;
}
export function refinementReceipt(input, value) {
  if (Buffer.byteLength(JSON.stringify(value)) <= MODEL_TOOL_TEXT_BYTES) return value;
  const { projectId, branchId, taskId } = input;
  if (input.action === 'plan_save') {
    const { planId, contentHash, baseArtifactId } = value;
    return { projectId, planId, contentHash, baseArtifactId, read: { action: 'plan_get', projectId, planId } };
  }
  if (value.task?.taskId) {
    const { taskId, branchId, status } = value.task;
    return { projectId, branchId, taskId, status, read: { action: 'task_get', projectId, taskId } };
  }
  return { projectId, branchId, taskId, action: input.action, read: { action: 'branch_get', projectId, branchId } };
}

export function serviceResult(value) {
  value = jsonValue(value, { maxText: TOTAL, maxTotal: 2 * TOTAL, maxItems: 16384, maxDepth: 16,
    limitCode: 'RESEARCH_TOOL_RESULT_LIMIT', invalidCode: 'RESEARCH_RESULT_INVALID' });
  check(plain(value), 'RESEARCH_RESULT_INVALID');
  return value;
}

export const dispatchFailures = { refused: 'POOL_INSUFFICIENT_CAPACITY', 'not-started': 'POOL_NOT_STARTED', undelivered: 'POOL_STEER_UNDELIVERED' };
export function reply(value, isError = false) { return { content: [{ type: 'text', text: JSON.stringify(value) }], details: value, isError }; }
export function reportReadReply(input, value) {
  const isResult = input.action === 'summary_result';
  if (!isResult && input.action !== 'summary_status') return null;
  const matchingIdentity = value.projectId === input.projectId && value.reportId === input.reportId
    && (value.kind === 'summary' || !Object.hasOwn(value, 'kind'));
  if (Object.hasOwn(value, 'readError') || isResult && value.status === 'delivery-failed') {
    check(matchingIdentity, 'RESEARCH_RESULT_INVALID');
    return reply(value, true);
  }
  if (!['failed', 'stopped', 'interrupted'].includes(value.state)) return null;
  const { state, error, status, ...operation } = value;
  const matchingReport = matchingIdentity && (value.taskId === null || typeof value.taskId === 'string' && value.taskId.length > 0)
    && typeof value.cleanupPending === 'boolean' && ['pending', 'unknown', 'confirmed'].includes(value.taskSettlement)
    && (error === null || typeof error === 'string' && /^[A-Z0-9_]{1,96}$/.test(error));
  const historicalRead = !isResult && status === undefined && value.saved !== false;
  // Only the report's historical state/error/status are exempt; any other
  // current-operation error signal retains the generic failure behavior.
  if (matchingReport && historicalRead && !failed(operation)) return reply(value);
  if (failed(value)) return reply(value, true);
  check(false, 'RESEARCH_RESULT_INVALID');
}
export function factResult(value, input, projectScoped = false) {
  check(plain(value) && (projectScoped ? value.projectId === input.projectId && !Object.hasOwn(value, 'runId') : value.runId === input.runId), 'FACT_RESULT_INVALID');
  if (projectScoped) id(value.projectId);
  if (!input.factId) {
    if (value.projectId === null) {
      check(!projectScoped && Array.isArray(value.facts) && value.facts.length === 0 && value.page === null && !Object.hasOwn(input, 'cursor'), 'FACT_RESULT_INVALID');
    } else {
      id(value.projectId);
      validateFactPage({ facts: value.facts, page: value.page }, value.projectId, pageOptions(input));
    }
    return;
  }
  id(value.projectId);
  const fact = value.fact;
  check(plain(fact) && fact.fact_id === input.factId, 'FACT_RESULT_INVALID'); predecessors(fact.predecessors);
  string(fact.markdown, TOTAL, true);
  check(fact.markdown.startsWith(`---\nfact_id: ${fact.fact_id}\n`), 'FACT_HEADER_MISMATCH');
  const lines = fact.markdown.split('\n'); const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  check(end > 1 && lines[end] === '---', 'FACT_HEADER_MISMATCH'); const header = lines.slice(1, end);
  check(header.filter((line) => line.startsWith('fact_id:')).length === 1
    && header.filter((line) => line.startsWith('predecessors:')).length === 1
    && header.filter((line) => /^predecessors:\s*\[.*\]\s*$/.test(line.trim())).length === 1
    && header.includes(`predecessors: [${fact.predecessors.join(', ')}]`), 'FACT_HEADER_MISMATCH');
}

export function errorReply(cause, name, original, action, args) {
  const err = toolError(cause, original, action, args);
  if (err.code === 'APP_HOST_ERROR' || err.hostOperation || err.code === 'RESEARCH_RUNTIME_REJECTED') {
    const rawMsg = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'message')?.value : null;
    const innerCause = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'cause')?.value : null;
    const coreErr = cause && typeof cause === 'object' && !isProxy(cause)
      ? (Object.getOwnPropertyDescriptor(cause, 'coreError')?.value
        || (innerCause && typeof innerCause === 'object' && !isProxy(innerCause) ? Object.getOwnPropertyDescriptor(innerCause, 'coreError')?.value : null)
        || null)
      : null;
    const rawCoreMsg = err.code === 'app_resource_call_token_invalid' ? null
      : coreErr && typeof coreErr === 'object' ? coreErr.message : rawMsg;
    const summary = typeof rawCoreMsg === 'string' ? rawCoreMsg.replace(/\/[^\s"'`]+/g, '<path>').slice(0, 160) : null;
    console.warn('[hana-math] tool error:', JSON.stringify({
      tool: name, action, code: err.code,
      operation: err.hostOperation ?? err.runtime?.operation ?? null,
      kind: err.hostKind ?? null,
      coreCode: typeof coreErr?.code === 'string' ? coreErr.code : null,
      summary,
    }));
  }
  return reply({ error: err }, true);
}
