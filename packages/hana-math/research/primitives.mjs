import { isProxy } from 'node:util/types';
import { runtimeDiagnostics } from '../runtime/research-runtime.mjs';
import { researchSessionDiagnostics, researchSdkErrorInfo } from '../research-sessions.mjs';
import { AppSdkError } from '../sdk/app-contract/sdk-error.js';
import { contextId } from '../context-service.mjs';
import { resourceBlockedFlag } from '../worker-stop-reconciliation.mjs';
import { VERIFICATION_REASONS } from '../verification-report.mjs';
import { validTerminalEnd } from '../terminal-dashboard-read.mjs';
import { isCanonicalFact, MODEL_TOOL_TEXT_BYTES, factGetResult } from '../fact-page.mjs';
import { WORKER_CONTEXT_CORE } from '../worker-context.mjs';

export const HANDLER = 'math-research-once';
export const CORE_TASK_KIND = 'core-execution';
export const TASK_TERMINAL = new Set(['completed', 'failed', 'canceled', 'aborted']);
const TASK_STATES = new Set(['pending', 'running', 'paused', 'blocked', 'recovering', ...TASK_TERMINAL]);
export const taskIdValid = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id);
export const BASE = 'research/runs';
export const MAX_DASHBOARD_HISTORY = 4096;
export const MAX_DASHBOARD_SCAN = 16384;
export const dashboardWriteNonce = /^mutation-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const CONTROL_MS = 10000;
export const WORKER_READ_CALL_MS = 25000;
export const WORKER_READ_ONLY_OPS = new Set([
  'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get',
  'fact_graph_map', 'graph_neighbors', 'local_memory_read', 'local_memory_search', WORKER_CONTEXT_CORE,
]);
const MAX_JSON = 1 << 20;
export const ACTIVE = new Set(['queued', 'running']);
export const ROLES = ['main', 'worker', 'verifier'];
export const SETUP_CAPABILITIES = [
  'app/agents.read', 'app/agents.manage', 'app/resources.read', 'app/resources.write',
  'app/runtime.execute', 'app/tools.expose-to-model', 'app/tasks.manage',
  'app/session.start-turn', 'app/session.switch-model', 'app/session.tools.configure', 'app/session.stage-file',
];
export const SHARED_MUTATIONS = new Set([
  'gm_add', 'fact_submit', 'fact_revoke',
  'subgoal_create', 'subgoal_update', 'subgoal_solve', 'subgoal_abandon', 'subgoal_reopen',
]);
export const MUTATIONS = new Set([...SHARED_MUTATIONS, 'local_memory_append']);
export const WORKER_OBSERVATIONS = new Set([
  'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_graph_map',
  'graph_neighbors', 'subgoal_list', 'subgoal_get', 'local_memory_read', 'local_memory_search',
]);
export const WORKER_SKILL_READ_GUIDANCE = 'To use a skill listed for this round, pass only the exact <location> from its entry as the `path` argument to native `read`; if the skill is unlisted or the read fails, skip it and continue your research.';
const SEARCH_KINDS = [
  'conclusion', 'example', 'counterexample', 'proof_attempt',
  'dead_end', 'direction', 'obstacle', 'master_guidance', 'elaboration',
];
export const FID = /^[a-f0-9]{16}$/;
export const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
export const SHA = /^[a-f0-9]{64}$/;
export const SESSION_ERROR_OPERATIONS = new Set(['execution', 'operation', 'onUpdate', 'abort', 'unsubscribe', 'send-receipt', 'dispose']);
export const mapping = 'Hana Math bounded-run adapter. Mathematics is text-only; never run computation or scripts.';
export const verifierReportPath = (r, submissionId) => `context/projects/${r.meta.projectId}/research/${r.meta.runId}/verifiers/${submissionId}/results/${submissionId}/verification.json`;

export const copy = (x) => JSON.parse(JSON.stringify(x));
export const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x) && [null, Object.prototype].includes(Object.getPrototypeOf(x));
export const failure = (code, message = code) => Object.assign(new Error(message), { code });
export function check(value, code) { if (!value) throw failure(code); }
export function fields(value, allowed, required = allowed) {
  check(object(value) && Object.keys(value).every((k) => allowed.includes(k)) && required.every((k) => Object.hasOwn(value, k)), 'INVALID_INPUT');
}
export function text(value, max = 128 * 1024, nonempty = true) {
  check(typeof value === 'string' && (!nonempty || value.trim()) && !value.includes('\0') && Buffer.byteLength(value) <= max, 'INVALID_TEXT');
  return value;
}

export function taskReceipt(value, taskId, status) {
  check(value && value.ok !== false && value.taskId === taskId && value.pluginId === 'hana-math'
    && (!status || value.status === status), 'TASK_RECEIPT_MISMATCH');
  return value;
}

export function coreTaskReceipt(task, runId, taskId = task?.taskId, requireActive = false) {
  taskReceipt(task, taskId);
  check(taskIdValid(taskId) && task.scope === 'app' && task.delivery === 'none'
    && task.parentSessionId === null && task.parentSessionPath === null && task.handlerKey === null
    && task.metadata?.researchRunId === runId && task.metadata?.researchTaskKind === CORE_TASK_KIND
    && TASK_STATES.has(task.status) && (!requireActive || !TASK_TERMINAL.has(task.status)), 'CORE_TASK_RECEIPT_MISMATCH');
  return task;
}

export function rootTaskReceipt(task, meta) {
  taskReceipt(task, meta.taskId || task?.taskId);
  check(taskIdValid(task.taskId) && task.scope === 'session' && ['next-step', 'next-turn'].includes(task.delivery)
    && typeof task.parentSessionId === 'string' && task.parentSessionId && typeof task.parentSessionPath === 'string' && task.parentSessionPath
    && task.metadata?.researchRunId === meta.runId && task.metadata?.researchTaskKind === undefined
    && TASK_STATES.has(task.status)
    && (!meta.owner || task.parentSessionId === meta.owner.sessionId && task.parentSessionPath === meta.owner.sessionPath), 'ROOT_TASK_RECEIPT_MISMATCH');
  return task;
}

export function encoded(value) {
  let nodes = 0;
  function visit(v, depth) {
    check(++nodes <= 16384 && depth <= 16, 'JSON_LIMIT');
    if (v === null || typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) return;
    check(object(v) || Array.isArray(v), 'PLAIN_JSON_REQUIRED');
    for (const key of Reflect.ownKeys(v)) {
      if (Array.isArray(v) && key === 'length') continue;
      const d = Object.getOwnPropertyDescriptor(v, key);
      check(typeof key === 'string' && d.enumerable && Object.hasOwn(d, 'value'), 'PLAIN_JSON_REQUIRED');
      if (Array.isArray(v)) check(/^(0|[1-9][0-9]*)$/.test(key) && Number(key) < v.length, 'PLAIN_JSON_REQUIRED');
      visit(d.value, depth + 1);
    }
    if (Array.isArray(v)) check(Object.keys(v).length === v.length, 'PLAIN_JSON_REQUIRED');
  }
  visit(value, 0);
  const bytes = JSON.stringify(value);
  check(Buffer.byteLength(bytes) <= MAX_JSON, 'JSON_LIMIT');
  return bytes;
}

export function canonical(v) {
  return JSON.stringify(v, (_, x) => (object(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
}

const exactKeys = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
export const matchesId = (re, value) => typeof value === 'string' && re.exec(value)?.[0] === value;
const positiveScore = (value) => Number.isFinite(value) && value > 0;
const gmSummaryMatches = (entry, expectedKind = null) => exactKeys(entry, ['id', 'kind', 'author', 'timestamp_utc', 'status', 'fact_id', 'links', 'claim_preview'])
  && matchesId(FID, entry.id)
  && (expectedKind !== null ? entry.kind === expectedKind : SEARCH_KINDS.includes(entry.kind))
  && typeof entry.author === 'string' && typeof entry.timestamp_utc === 'string' && typeof entry.status === 'string'
  && (entry.fact_id === null || matchesId(FID, entry.fact_id))
  && object(entry.links) && typeof entry.claim_preview === 'string';

// Pure eligibility checks on the exact trusted Core result, not on a tool DTO.
export function workerObservationMatches(operation, args, value) {
  if (operation === 'local_memory_read') {
    // Python deliberately preserves arbitrary upstream note.record objects.
    return exactKeys(value, ['entries', 'total', 'offset', 'limit', 'returned', 'has_more'])
      && Array.isArray(value.entries) && value.entries.every(object)
      && Number.isInteger(value.total) && value.total >= 0
      && Number.isInteger(value.offset) && value.offset >= 0
      && Number.isInteger(value.limit) && value.limit >= 1
      && Number.isInteger(value.returned) && value.returned === value.entries.length && value.returned <= value.limit
      && typeof value.has_more === 'boolean';
  }
  if (operation === 'local_memory_search') {
    return typeof args.query === 'string' && value?.query === args.query
      && exactKeys(value, ['query', 'count', 'results']) && Array.isArray(value.results)
      && value.count === value.results.length && value.count <= (args.limit ?? 10)
      && value.results.every((row) => exactKeys(row, ['score', 'timestamp_utc', 'entry'])
        && positiveScore(row.score) && typeof row.timestamp_utc === 'string' && object(row.entry));
  }
  if (operation === 'gm_recent') {
    if (!exactKeys(value, ['entries', 'total', 'returned', 'has_more', 'next_before_id'])) return false;
    if (!Array.isArray(value.entries) || value.returned !== value.entries.length || value.returned > (args.limit ?? 20)) return false;
    if (!Number.isInteger(value.total) || value.total < 0 || typeof value.has_more !== 'boolean') return false;
    if (value.next_before_id !== null && !matchesId(FID, value.next_before_id)) return false;
    return value.entries.every((entry) => gmSummaryMatches(entry));
  }
  if (operation === 'gm_get') {
    if (!exactKeys(value, ['entry']) || !object(value.entry)) return false;
    const e = value.entry;
    return exactKeys(e, ['id', 'kind', 'author', 'timestamp_utc', 'claim', 'evidence', 'verifiable', 'status', 'fact_id', 'links', 'glossary'])
      && matchesId(FID, e.id) && e.id === args.id && SEARCH_KINDS.includes(e.kind)
      && typeof e.author === 'string' && typeof e.timestamp_utc === 'string'
      && typeof e.claim === 'string' && typeof e.evidence === 'string'
      && typeof e.verifiable === 'boolean' && typeof e.status === 'string'
      && (e.fact_id === null || matchesId(FID, e.fact_id)) && object(e.links) && object(e.glossary);
  }
  if (operation === 'fact_graph_map') {
    if (!exactKeys(value, ['facts', 'activeSubgoals', 'abandonedSubgoals', 'delegatedSubgoals', 'solvedSubgoals', 'counts', 'truncated', 'omitted'])) return false;
    const countKeys = ['facts', 'activeSubgoals', 'abandonedSubgoals', 'delegatedSubgoals', 'solvedSubgoals'];
    return countKeys.every((k) => Array.isArray(value[k]) && value[k].every(object))
      && exactKeys(value.counts, countKeys) && countKeys.every((k) => Number.isInteger(value.counts[k]) && value.counts[k] >= 0)
      && exactKeys(value.omitted, countKeys) && countKeys.every((k) => Number.isInteger(value.omitted[k]) && value.omitted[k] >= 0)
      && typeof value.truncated === 'boolean';
  }
  if (operation === 'graph_neighbors') {
    if (!exactKeys(value, ['anchor', 'depth', 'facts', 'subgoals', 'memories', 'edges', 'counts', 'truncated'])) return false;
    const countKeys = ['facts', 'subgoals', 'memories', 'edges'];
    return exactKeys(value.anchor, ['kind', 'id', 'node'])
      && ['subgoal', 'fact'].includes(value.anchor.kind) && value.anchor.id === args.anchorId && object(value.anchor.node)
      && Number.isInteger(value.depth) && [1, 2].includes(value.depth) && value.depth === (args.depth ?? 1)
      && countKeys.every((k) => Array.isArray(value[k]) && value[k].every(object))
      && exactKeys(value.counts, countKeys) && countKeys.every((k) => Number.isInteger(value.counts[k]) && value.counts[k] >= 0)
      && typeof value.truncated === 'boolean';
  }
  if (operation === 'subgoal_list') {
    if (!exactKeys(value, ['subgoals', 'counts', 'truncated'])) return false;
    const countKeys = ['active', 'solved', 'abandoned', 'delegated', 'total'];
    return Array.isArray(value.subgoals) && value.subgoals.every(object)
      && exactKeys(value.counts, countKeys) && countKeys.every((k) => Number.isInteger(value.counts[k]) && value.counts[k] >= 0)
      && typeof value.truncated === 'boolean';
  }
  if (operation === 'subgoal_get') {
    return exactKeys(value, ['subgoal']) && object(value.subgoal)
      && typeof value.subgoal.subgoalId === 'string' && value.subgoal.subgoalId === args.subgoalId;
  }
  if (typeof args.query !== 'string' || value?.query !== args.query) return false;
  if (operation === 'fact_search') return exactKeys(value, ['query', 'results']) && Array.isArray(value.results)
    && value.results.length <= (args.limit ?? 10) && value.results.every((row) => exactKeys(row, ['fact_id', 'score', 'statement'])
      && matchesId(FID, row.fact_id) && positiveScore(row.score) && typeof row.statement === 'string');
  if (operation !== 'gm_search' || !exactKeys(value, ['query', 'results_by_kind'])) return false;
  if (args.kinds != null && !Array.isArray(args.kinds)) return false;
  const kinds = [...new Set(args.kinds?.length ? args.kinds : SEARCH_KINDS)]; // Core treats [] / null as all kinds.
  return kinds.every((kind) => SEARCH_KINDS.includes(kind)) && exactKeys(value.results_by_kind, kinds)
    && kinds.every((kind) => {
      const group = value.results_by_kind[kind];
      return exactKeys(group, ['count', 'results']) && Array.isArray(group.results) && group.count === group.results.length
        && group.count <= (args.limit_per_kind ?? 10) && group.results.every((row) => exactKeys(row, ['score', 'entry'])
          && positiveScore(row.score) && gmSummaryMatches(row.entry, kind));
    });
}

export function passedPreparationMatches(args, value) {
  return exactKeys(value, ['candidateDigest', 'predecessorDigests', 'precheck']) && matchesId(SHA, value.candidateDigest)
    && (args.predecessors == null || Array.isArray(args.predecessors))
    && exactKeys(value.predecessorDigests, [...new Set(args.predecessors ?? [])])
    && Object.values(value.predecessorDigests).every((digest) => matchesId(SHA, digest))
    && exactKeys(value.precheck, ['passed', 'status', 'detail']) && value.precheck.passed === true
    && value.precheck.status === null && value.precheck.detail === null;
}

export function canonicalLookupMatches(value, factId) {
  return exactKeys(value, ['fact_id', 'markdown', 'predecessors']) && isCanonicalFact(value) && value.fact_id === factId
    && typeof value.markdown === 'string' && value.markdown.startsWith(`---\nfact_id: ${factId}\n`) && value.markdown.includes('\n---\n');
}

export function checkedWorkerLookup(value, projectId, request) {
  check(canonicalLookupMatches(value, request.args.fact_id), 'CORE_RESULT_INVALID');
  const { markdown, predecessors } = value;
  const headerEnd = markdown.indexOf('\n---\n');
  const header = markdown.slice(4, headerEnd).split('\n');
  const body = markdown.slice(headerEnd + 5);
  const statementHeader = '\n## statement\n', proofHeader = '\n## proof\n';
  const proofAt = body.indexOf(proofHeader, statementHeader.length - 1);
  const proof = proofAt < 0 ? '' : body.slice(proofAt + proofHeader.length).trim();
  check(markdown.isWellFormed() && !markdown.includes('\0') && markdown.endsWith('\n')
    && predecessors.length <= 128 && new Set(predecessors).size === predecessors.length
    && header.filter((line) => line.trimStart().startsWith('fact_id:')).length === 1
    && header.filter((line) => line.trimStart().startsWith('predecessors:')).length === 1
    && header.includes(`predecessors: [${predecessors.join(', ')}]`)
    && body.startsWith(statementHeader) && proofAt > statementHeader.length && body.slice(statementHeader.length, proofAt).trim()
    && proof && !/^## intuition(?:\r?\n|$)/.test(proof), 'CORE_RESULT_INVALID');
  const json = encoded(value);
  if (request.cursor == null) check(Buffer.byteLength(json) <= MODEL_TOOL_TEXT_BYTES, 'FACT_GET_TEXT_LIMIT');
  return factGetResult(value, projectId, request);
}

export function report(value) {
  encoded(value); fields(value, ['verification_report', 'verdict', 'repair_hints']);
  const body = value.verification_report; fields(body, ['summary', 'critical_errors', 'gaps']);
  text(body.summary, 256 * 1024, false); text(value.repair_hints, 256 * 1024, false);
  for (const key of ['critical_errors', 'gaps']) {
    check(Array.isArray(body[key]) && body[key].length <= 128, 'INVALID_REPORT');
    for (const issue of body[key]) {
      fields(issue, ['location', 'issue', 'reason'], ['location', 'issue']);
      text(issue.location, 4096); text(issue.issue, 256 * 1024);
      check(!Object.hasOwn(issue, 'reason') || VERIFICATION_REASONS.includes(issue.reason), 'INVALID_REPORT');
    }
  }
  const issues = body.critical_errors.length + body.gaps.length;
  check(value.verdict === 'correct' && !issues && value.repair_hints.trim() === '' || value.verdict === 'wrong' && issues > 0 && value.repair_hints.trim(), 'REPORT_CONTRADICTION');
  return value;
}

function errorFields(error, fallback) {
  const sdkError = researchSdkErrorInfo(error instanceof AppSdkError ? error : error?.sdkError);
  return { code: researchSdkErrorInfo(error)?.code || fallback, ...(sdkError ? { sdkError } : {}) };
}

export function resultCleanupInfo(value) {
  return {
    confirmed: typeof value?.confirmed === 'boolean' ? value.confirmed : null,
    error: value?.error ? errorInfo(value.error) : null,
  };
}

export function errorInfo(error) {
  const value = { ...errorFields(error, 'RESEARCH_FAILED'), indeterminate: error?.indeterminate === true };
  value.message = value.code;
  if (typeof error?.sessionOperation === 'string' && SESSION_ERROR_OPERATIONS.has(error.sessionOperation)) value.sessionOperation = error.sessionOperation;
  const runtimeInfo = runtimeDiagnostics(error); if (runtimeInfo) value.runtime = runtimeInfo;
  if (typeof error?.requestId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(error.requestId)) value.requestId = error.requestId;
  if (error?.cleanup) value.cleanup = { confirmed: error.cleanup.confirmed === true, errors: (Array.isArray(error.cleanup.errors) ? error.cleanup.errors : []).slice(0, 16).map((e) => errorFields(e, 'CLEANUP_FAILED')) };
  return value;
}

export function runtimeUnconfirmed(error) {
  const value = runtimeDiagnostics(error);
  return value?.cleanup.confirmed === false || value?.requests.some((entry) => entry.primary.cleanup.confirmed === false) || false;
}

function initializeRuntimeCleanup(meta) {
  if (Object.hasOwn(meta, 'runtimeCleanupPending') || Object.hasOwn(meta, 'runtimeCleanupError')) {
    check(typeof meta.runtimeCleanupPending === 'boolean' && (meta.runtimeCleanupPending
      ? object(meta.runtimeCleanupError) && canonical(meta.runtimeCleanupError) === canonical(errorInfo(meta.runtimeCleanupError))
      : meta.runtimeCleanupError === null), 'RECOVERY_RECORD_INVALID');
    return;
  }
  // Legacy display diagnostics are consulted once, before any replacement or
  // truncation. A failed read's primary is NOT evidence against its final dispose.
  const source = [meta.error, ...(meta.cleanupErrors || [])].find(runtimeUnconfirmed)
    || (meta.lastResultError?.cleanup?.confirmed === false
      ? meta.lastResultError.cleanup.error || failure('RUNTIME_CLEANUP_PENDING') : null);
  meta.runtimeCleanupPending = !!source;
  meta.runtimeCleanupError = source ? errorInfo(source) : null;
}

export function taskFailure(meta, fallback) {
  const entries = Array.isArray(meta.sessions) ? meta.sessions : [];
  const child = entries.findLast((entry) => ROLES.includes(entry.role) && researchSessionDiagnostics(entry).error);
  // No inferred role/child cause when the run failed before a child or the old
  // record lacks evidence. The App task remains an App task, not an Agent task.
  const role = child?.role || 'unknown', code = researchSessionDiagnostics(child).error || 'unknown';
  const runId = typeof meta.runId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(meta.runId) ? meta.runId : 'unknown';
  const root = researchSdkErrorInfo(meta.error)?.code || researchSdkErrorInfo({ code: fallback })?.code || 'RESEARCH_FAILED';
  return `Hana Math: ${root}; role=${role}; child=${code}; runId=${runId}`;
}

export async function bounded(promise, ms = CONTROL_MS) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure('CONTROL_TIMEOUT')), ms); })]); }
  finally { clearTimeout(timer); }
}

export function ok(value) { check(value && value.ok !== false && !value.error, 'HOST_OPERATION_FAILED'); return value; }
export const coreBinding = (b) => ({
  projectId: b.projectId, runId: b.runId, role: b.role, author: b.author,
  ...(b.role === 'worker' && b.workerId !== undefined ? { workerId: b.workerId } : {}),
});

export function stampWorkerGmAddArgs(args, subgoalId) {
  if (!subgoalId || !object(args)) return args;
  const links = args.links;
  if (links !== undefined && links !== null && !object(links)) return args;
  if (object(links) && Object.hasOwn(links, 'subgoal')) {
    if (links.subgoal === null) return args;
    if (typeof links.subgoal === 'string' && SUBGOAL_ID.test(links.subgoal.trim())) {
      const trimmed = links.subgoal.trim();
      return trimmed === links.subgoal ? args : { ...args, links: { ...links, subgoal: trimmed } };
    }
  }
  return { ...args, links: { ...(object(links) ? links : {}), subgoal: subgoalId } };
}

export function candidatePending(meta) { return Object.hasOwn(meta, 'candidateSettlement') && meta.candidateSettlement !== null; }

export function candidateProjection(meta) {
  if (!candidatePending(meta)) return null;
  try {
    const marker = meta.candidateSettlement;
    fields(marker, ['schemaVersion', 'submissionId', 'stage', 'round', 'factId', 'resultFile', 'readbackRetry'], ['schemaVersion', 'submissionId', 'stage', 'round']);
    contextId(marker.submissionId); check(marker.schemaVersion === 1 && Number.isSafeInteger(marker.round) && marker.round > 0 && marker.round === meta.round
      && ['submitting', 'canonical-readback'].includes(marker.stage), 'CANDIDATE_SETTLEMENT_INVALID');
    const subs = meta.submissions.filter((sub) => sub.submissionId === marker.submissionId);
    check(subs.length === 1 && subs[0].state === 'verifying', 'CANDIDATE_SETTLEMENT_INVALID');
    if (marker.stage === 'submitting') check(!['factId', 'resultFile', 'readbackRetry'].some((key) => Object.hasOwn(marker, key)), 'CANDIDATE_SETTLEMENT_INVALID');
    else {
      check(typeof marker.factId === 'string' && FID.test(marker.factId) && marker.resultFile === `research/runs/${meta.runId}/submissions/${marker.submissionId}/result.json`
        && subs[0].resultFile === marker.resultFile, 'CANDIDATE_SETTLEMENT_INVALID');
      if (Object.hasOwn(marker, 'readbackRetry')) {
        fields(marker.readbackRetry, ['reserved', 'code', 'requestId']);
        check(marker.readbackRetry.reserved === true && marker.readbackRetry.code === 'RESEARCH_RUNTIME_REJECTED'
          && typeof marker.readbackRetry.requestId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(marker.readbackRetry.requestId), 'CANDIDATE_SETTLEMENT_INVALID');
      }
    }
    return {
      pending: true, valid: true, submissionId: marker.submissionId, stage: marker.stage, round: marker.round,
      ...(marker.stage === 'canonical-readback' ? { factId: marker.factId, readbackRetryReserved: marker.readbackRetry?.reserved === true } : {}),
    };
  } catch { return { pending: true, valid: false }; }
}

// Current-call raw Runtime evidence only. Public projections/history cannot grant retry.
export function confirmedCoreBusy(error, operation) {
  const own = (value, key) => {
    if (!value || typeof value !== 'object' || isProxy(value)) return undefined;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field && Object.hasOwn(field, 'value') ? field.value : undefined;
  };
  const dataRecord = (value, keys) => value && typeof value === 'object' && !isProxy(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) || {}, 'value'));
  try {
    if (!error || isProxy(error) || Object.getPrototypeOf(error) !== Error.prototype
      || own(error, 'code') !== 'RESEARCH_RUNTIME_REJECTED' || own(error, 'operation') !== operation
      || own(error, 'phase') !== 'result' || own(error, 'startOutcome') !== 'acknowledged'
      || own(error, 'processTerminalConfirmed') !== true || own(error, 'indeterminate') !== false
      || own(error, 'runtimeState') !== 'exited' || own(error, 'exitCode') !== 0 || own(error, 'signal') !== null
      || typeof own(error, 'requestId') !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(own(error, 'requestId'))
      || typeof own(error, 'runtimeId') !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(own(error, 'runtimeId'))
      || ['coreResult', 'mutationState', 'startError', 'runtime', 'requests', 'errors', 'sdk'].some((key) => Object.hasOwn(error, key))
      || Object.hasOwn(error, 'cause') && (!Object.hasOwn(Object.getOwnPropertyDescriptor(error, 'cause'), 'value') || own(error, 'cause') !== undefined)) return false;
    const allowed = ['stack', 'message', 'cause', 'code', 'coreError', 'operation', 'requestId', 'runtimeId', 'phase', 'runtimeState', 'exitCode', 'signal', 'enforcement', 'backend', 'startOutcome', 'processTerminalConfirmed', 'indeterminate', 'cleanup'];
    if (!Reflect.ownKeys(error).every((key) => allowed.includes(key) && (key === 'stack' || Object.hasOwn(Object.getOwnPropertyDescriptor(error, key), 'value')))) return false;
    if (Object.hasOwn(error, 'enforcement') && ![null, 'full', 'partial', 'none'].includes(own(error, 'enforcement'))) return false;
    if (Object.hasOwn(error, 'backend') && own(error, 'backend') !== null
      && (typeof own(error, 'backend') !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(own(error, 'backend')))) return false;
    const core = own(error, 'coreError'), cleanup = own(error, 'cleanup'), errors = own(cleanup, 'errors');
    return !!(dataRecord(core, ['code', 'message']) && own(core, 'code') === 'busy'
      && typeof own(core, 'message') === 'string' && own(core, 'message').length <= 4096
      && dataRecord(cleanup, ['confirmed', 'errors']) && own(cleanup, 'confirmed') === true
      && Array.isArray(errors) && !isProxy(errors) && Object.getPrototypeOf(errors) === Array.prototype
      && errors.length === 0 && Reflect.ownKeys(errors).length === 1);
  } catch { return false; }
}

export const workerKey = (projectId, workerId) => `${contextId(projectId)}/${contextId(workerId)}`;
export const pathOf = (r, name = 'run.json') => `${BASE}/${r.meta.runId}/${name}`;

export function runtime(meta) {
  initializeRuntimeCleanup(meta);
  meta.pendingMutations ??= [];
  meta.coreTaskId ??= null;
  meta.coreTaskCreatePending ??= false;
  meta.coreTaskSettlementPending ??= meta.coreTaskId !== null || meta.coreTaskCreatePending === true;
  return {
    meta,
    runtimeCleanupInherited: meta.runtimeCleanupPending,
    runtimeCleanupUnowned: false,
    runtimeCleanupOwners: new Set(),
    runtimeDisposals: new Set(),
    coreDisposed: false,
    writes: Promise.resolve(),
    handles: [],
    readCores: new Set(),
    operations: new Set(),
    pending: new Set(),
    controller: new AbortController(),
    scheduleIds: new Set(meta.scheduleIds || []),
    current: null,
    core: null,
    finishing: null,
    promise: null,
    reportWritten: false,
  };
}

export function coordinatorBusy(r) {
  return !!(r.admissionPending || r.pipelinePending || r.finishing
    || !r.recovered && (ACTIVE.has(r.meta.state) || r.meta.finalizing));
}

export function markRuntimeCleanup(r, error, core) {
  r.meta.runtimeCleanupPending = true;
  r.meta.runtimeCleanupError ||= errorInfo(error);
  if (core) {
    r.runtimeCleanupOwners.add(core);
    if (core === r.core) r.coreDisposed = false;
    else r.readCores.add(core);
  } else r.runtimeCleanupUnowned = true;
}

export function clearRuntimeCleanup(r) {
  if (!r.meta.runtimeCleanupPending || r.runtimeCleanupInherited || r.runtimeCleanupUnowned
    || r.runtimeCleanupOwners.size || r.runtimeDisposals.size || r.readCores.size
    || r.operations.size || r.pending.size) return false;
  // Only this generation's original handles can discharge this latch. Nothing
  // here changes mathematical uncertainty, mutation markers or other fences.
  r.meta.runtimeCleanupPending = false;
  r.meta.runtimeCleanupError = null;
  return true;
}

export async function disposeCore(r, core) {
  const job = Promise.resolve().then(() => core.dispose());
  r.runtimeDisposals.add(job);
  job.finally(() => r.runtimeDisposals.delete(job)).catch(() => {});
  try {
    await bounded(job);
    r.runtimeCleanupOwners.delete(core);
    r.readCores.delete(core);
    if (core === r.core) r.coreDisposed = true;
  } catch (error) { markRuntimeCleanup(r, error, core); throw error; }
}

export const deadline = (r) => Math.min(r.meta.deadlineAt ?? Infinity, r.roundScope?.deadlineAt ?? Infinity);
export const signal = (r) => r.roundScope?.controller.signal ?? r.controller.signal;
export function tracked(r, promise) {
  r.pending.add(promise);
  promise.finally(() => r.pending.delete(promise)).catch(() => {});
  return promise;
}

export function submissionHistory(coverage = 'complete') {
  return {
    available: true, coverage: 'authorized-app-callbacks', history: coverage,
    hostPreCallbackRejectionsCovered: false, zeroAttemptsProvesNoModelCall: false,
    recordingComplete: true, total: 0, omitted: 0, attempts: [],
  };
}

export function diagnosticCode(value, fallback) {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,95}$/.test(value) ? value : fallback;
}

export function precheckDiagnostic(precheck) {
  const detail = typeof precheck.detail === 'string' ? precheck.detail : '';
  const match = /^\[(P1|P3|P5) on (proof|statement)\]/.exec(detail);
  const vacuous = /^vacuous (proof|statement):/.exec(detail);
  return {
    rule: match?.[1] || (vacuous ? 'vacuous' : 'unknown'),
    target: match?.[2] || vacuous?.[1] || 'unknown',
    status: Number.isInteger(precheck.status) && precheck.status >= 100 && precheck.status <= 599 ? precheck.status : 'unknown',
  };
}

export function latchCapacity(r, error) {
  if (error?.code !== 'RESEARCH_RUNTIME_CAPACITY'
    && !(error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.coreError?.code === 'capacity_exceeded')) return false;
  r.meta.resourceBlocked ||= { code: error.code, coreCode: error.coreError?.code === 'capacity_exceeded' ? 'capacity_exceeded' : null };
  r.meta.error ||= errorInfo(error);
  return true;
}

export function sessionSummary(snapshot) {
  const summary = Object.fromEntries(
    ['state', 'cleanupPending', 'abortOutcome', 'finalizing', 'sendPending', 'setupPending', 'modelTurn', 'turnEnded']
      .filter((key) => snapshot[key] !== undefined)
      .map((key) => [key, snapshot[key]]),
  );
  for (const [key, value] of Object.entries(researchSessionDiagnostics(snapshot))) {
    // Identity remains the saved selection/binding, never a diagnostic update.
    if (key !== 'agentId' && Object.hasOwn(snapshot, key)) summary[key] = value;
  }
  return summary;
}

export function modelFailureIdentity(entry, result) {
  const binding = entry.binding;
  return !!(binding && binding.role === 'worker' && result.bound === true && result.role === 'worker'
    && result.sessionId === entry.sessionId && result.sessionPath === entry.sessionPath
    && result.agentId === entry.agentId && result.cwd === entry.cwd && result.kind === entry.kind
    && binding.sessionId === entry.sessionId && binding.sessionPath === entry.sessionPath
    && binding.agentId === entry.agentId && binding.cwd === entry.cwd);
}

export function candidateOwner(r, sub) {
  return {
    r, sub, round: r.meta.round, scope: r.roundScope ?? null, roundController: r.roundScope?.controller,
    controller: r.controller, runDeadline: r.meta.deadlineAt, roundDeadline: r.roundScope?.deadlineAt,
    job: r.roundScope?.job, marker: null,
  };
}

export function candidateFencesClear(r) {
  check(!r.persistenceFailed && !r.meta.indeterminate && !r.meta.cleanupPending && !r.meta.runtimeCleanupPending
    && !r.meta.resourceBlocked && !r.recoveryUnsettled && r.meta.pendingMutations.length === 0, 'CANDIDATE_OTHER_FENCE');
}

export function validateRecoveryRuntime(meta) {
  check(Array.isArray(meta.pendingMutations) && (meta.coreTaskId === null || taskIdValid(meta.coreTaskId) && meta.coreTaskId !== meta.taskId)
    && typeof meta.coreTaskCreatePending === 'boolean' && typeof meta.coreTaskSettlementPending === 'boolean', 'RECOVERY_RECORD_INVALID');
}

export function assertWorkerAdmission(guard) {
  if (!guard) return;
  const result = guard();
  if (result && typeof result.then === 'function') {
    Promise.resolve(result).catch(() => {});
    throw failure('WORKER_ADMISSION_GUARD_ASYNC');
  }
  check(result !== false, 'WORKER_ADMISSION_DENIED');
}

export function workerBusy(r) {
  return candidatePending(r.meta) || coordinatorBusy(r) || r.recoveryUnsettled || r.meta.resourceBlocked || r.meta.cleanupPending || r.meta.runtimeCleanupPending || r.meta.indeterminate
    || r.meta.finalizing || r.meta.taskCreatePending || r.meta.taskSettlementPending || r.meta.schedulePending
    || r.meta.coreTaskCreatePending || r.meta.coreTaskSettlementPending || r.meta.pendingMutations?.length;
}

export function cleanWorkerTerminal(meta) {
  return !candidatePending(meta) && !meta.resourceBlocked && ['finished', 'failed', 'stopped', 'interrupted'].includes(meta.state)
    && ['finalizing', 'cleanupPending', 'runtimeCleanupPending', 'indeterminate', 'taskCreatePending', 'schedulePending',
      'coreTaskCreatePending', 'coreTaskSettlementPending'].every((key) => meta[key] === false)
    && (meta.taskSettlementPending === undefined || meta.taskSettlementPending === false)
    && Array.isArray(meta.pendingMutations) && meta.pendingMutations.length === 0;
}

export function confirmedSessionStop(s) { return ['aborted', 'idle-confirmed'].includes(s.abortOutcome); }

function reconciledSessionStop(m, s) {
  return Number.isSafeInteger(m.reconciledAt) && m.reconciledAt > 0
    && m.recovery?.sessions === true && confirmedSessionStop(s);
}

function priorJournalTerminal(m, sessionSettled) {
  return validTerminalEnd(m.endedAt) && m.phase === m.state && cleanWorkerTerminal(m)
    && m.abortOutcome === 'confirmed' && m.taskSettlementPending === false
    && Array.isArray(m.scheduleIds) && m.scheduleIds.length === 0
    && m.sessions.every((s) => typeof s.sessionId === 'string' && s.sessionId && typeof s.sessionPath === 'string' && s.sessionPath
      && s.active === false && s.cleanupPending === false && s.sendPending === false && !s.setupPending && !s.finalizing
      && (['accepted', 'not-sent', 'rejected'].includes(s.sendState) || s.sendState === 'unconfirmed' && reconciledSessionStop(m, s))
      && sessionSettled(s));
}

export function priorJournalSettled(m) {
  return priorJournalTerminal(m, confirmedSessionStop);
}

function naturallyCompletedSession(s) {
  if (s.abortOutcome !== 'not-requested' || s.state !== 'completed' || s.phase !== 'completed' || s.sendState !== 'accepted'
    || s.setupPending !== false || s.finalizing !== false || s.modelStopReason !== 'stop'
    || s.error !== null || s.failurePhase !== null || s.sdkError !== null) return false;
  // Project workers use controlled turns even on the legacy execution policy.
  if (s.role === 'worker') return Number.isSafeInteger(s.modelTurn) && s.modelTurn > 0 && s.turnEnded === true;
  return s.role === 'verifier' && !Object.hasOwn(s, 'modelTurn') && !Object.hasOwn(s, 'turnEnded');
}

export function priorJournalReadSettled(m) {
  return priorJournalTerminal(m, (s) => confirmedSessionStop(s) || m.mode === 'project-worker' && naturallyCompletedSession(s));
}

export function workerResourcesPending(r) {
  return !!(r.persistenceFailed || r.writePending || r.unsettledMutation || r.recoveryCheck || r.reconciling
    || r.pending.size || r.operations.size || r.readCores.size || r.runtimeDisposals.size || r.runtimeCleanupOwners.size
    || r.runtimeCleanupInherited || r.runtimeCleanupUnowned || r.scheduleIds.size || r.core && !r.coreDisposed);
}

function submissionSettled(sub) {
  return ['accepted', 'rejected', 'not-recorded', 'interrupted'].includes(sub?.state);
}

// Project a single registered tail only. verifySubmission persists its fence
// before fact_submit; closeCandidate clears it atomically with a terminal state.
export function terminalWorkerMeta(r) {
  const m = r.meta, sub = m.submissions.at(-1);
  if (m.mode !== 'project-worker' || m.state !== 'stopped' || m.error?.code !== 'EXPLICIT_STOP'
    || m.error.indeterminate !== false || m.error.cleanup?.confirmed === false || !cleanWorkerTerminal(m)
    || !['pending', 'verifying'].includes(sub?.state) || r.candidateOwner || r.unsettledMutation) return m;
  const id = sub.submissionId;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)
    || !r.deferredHistory && r.roundSubmission !== id
    || sub.candidateFile !== pathOf(r, `submissions/${id}/candidate.json`)
    || m.sessions.findLast((s) => s.role === 'worker')?.sessionId !== sub.workerSessionId
    || m.submissions.some((s) => s !== sub && s?.submissionId === id)
    || ['resultFile', 'factId', 'operationalFailure'].some((key) => Object.hasOwn(sub, key))) return m;
  const verifier = m.sessions.at(-1);
  if (sub.reportWriting && sub.reportWritten !== true
    || sub.state === 'verifying' && (sub.reportFile !== verifierReportPath(r, id)
      || r.deferredHistory && (verifier?.role !== 'verifier' || verifier.submissionId !== id))) return m;
  const legacyPreSubmit = !sub.reportWritten && !sub.reportWriting
    && (sub.state === 'pending' || verifier?.state === 'stopped');
  if (!Object.hasOwn(m, 'candidateSettlement') && !legacyPreSubmit) return m;
  return { ...m, submissions: m.submissions.with(-1, { ...sub, state: 'interrupted' }) };
}

export function workerSubmissions(r) {
  // Never replace the raw deferred journal used by admission and run-ref checks.
  return r.terminalHostConfirmed ? terminalWorkerMeta(r).submissions : r.meta.submissions;
}

export function deferredAdmissionUnreconciled(r) {
  if (!r.deferredHistory || r.deferredHistoryReconciled === true) return false;
  // A queued stop can predate Core/session creation. A completed Worker
  // cannot use an empty session list as proof that it never ran.
  return r.recoveryUnsettled === true || r.meta.sessions.length > 0 || r.meta.coreTaskId !== null
    || !['stopped', 'failed'].includes(r.meta.state) || r.meta.submissions.length > 0 || r.meta.verifiedFactIds.length > 0
    || !taskIdValid(r.meta.taskId) || !['failed', 'canceled'].includes(r.meta.taskTerminalExpected);
}

export function workerSettlementPending(r) {
  return r.recoveryUnsettled === true || deferredAdmissionUnreconciled(r) || !coordinatorBusy(r)
    && (workerResourcesPending(r) || !workerSubmissions(r).every(submissionSettled));
}

export function workerTerminalEvidence(m) {
  if (m.mode !== 'project-worker' || !priorJournalReadSettled(m) || !m.submissions.every(submissionSettled)
    || m.error?.indeterminate || m.lastResultError?.cleanup?.confirmed === false
    || resourceBlockedFlag(m.resourceBlocked) !== false || m.recovery || m.reconciledAt !== undefined
    || !taskIdValid(m.taskId) || !taskIdValid(m.coreTaskId) || m.taskId === m.coreTaskId
    || typeof m.owner?.sessionId !== 'string' || !m.owner.sessionId || typeof m.owner.sessionPath !== 'string' || !m.owner.sessionPath) return false;
  // The admission guard can revoke the ticket after Core creation but before
  // sessions.start. Neither a completed run nor any submission fits that case.
  if (m.sessions.length ? !m.sessions.some((s) => s.role === 'worker')
    : !['stopped', 'failed'].includes(m.state) || m.submissions.length || m.verifiedFactIds.length) return false;
  // researchRound also records a pre-handoff guard rejection in cleanupErrors.
  if (m.cleanupErrors.length && !(m.state === 'failed' && !m.sessions.length && m.cleanupErrors.length === 1
    && ['GOAL_TICKET_INVALID', 'MAIN_CONTROL_WORK_DENIED', 'MAIN_CONTROL_DISPOSED', 'WORKER_ADMISSION_DENIED'].includes(m.error?.code)
    && m.error.indeterminate === false && canonical(m.cleanupErrors[0]) === canonical(m.error))) return false;
  const expected = m.state === 'finished' ? ['completed'] : m.state === 'stopped' ? ['canceled', 'failed'] : m.state === 'failed' ? ['failed'] : [];
  const prefix = `math-research:${m.runId}:`;
  return expected.includes(m.taskTerminalExpected) && expected.includes(m.coreTaskTerminalExpected)
    && new Set(m.sessions.map((s) => s.sessionId)).size === m.sessions.length
    && new Set(m.sessions.map((s) => s.sessionPath)).size === m.sessions.length
    && new Set(m.sessions.map((s) => s.kind)).size === m.sessions.length
    && m.sessions.every((s) => typeof s.agentId === 'string' && s.agentId && typeof s.kind === 'string'
      && s.kind.startsWith(prefix) && /^\d+$/.test(s.kind.slice(prefix.length))
      && (!m.selections || m.selections[s.role]?.agentId === s.agentId)
      && (!s.binding || s.binding.runId === m.runId && s.binding.projectId === m.projectId
        && ['role', 'agentId', 'cwd', 'sessionId', 'sessionPath', 'submissionId'].every((key) => s.binding[key] === s[key]))
      && s.setupPending === false && s.finalizing === false && s.phase === s.state
      && ['completed', 'stopped', 'failed', 'timed-out'].includes(s.state));
}

export function workerSettlementRecorded(m) {
  return validTerminalEnd(m.workerSettledAt) && m.workerSettledAt >= m.endedAt && m.workerSettledAt <= Date.now()
    && workerTerminalEvidence(m);
}

export function dashboardRecoveryUnsettled(r) {
  // The persisted completion witness is for reads only. Preserve the actual
  // recovery fence for diagnostic status and every admission path.
  return r.recoveryUnsettled && !(r.deferredHistory && priorJournalReadSettled(r.meta));
}

export function deferredWorkerReady(r) {
  return !r.deferredHistory || !workerBusy(r) && !workerSettlementPending(r);
}

export function isRunFullySettled(r) {
  const m = r.meta;
  return !workerBusy(r) && !workerSettlementPending(r)
    && (workerSettlementRecorded(m) || priorJournalSettled(m) || r.deferredHistoryReconciled === true && priorJournalReadSettled(m));
}

export function inspectWorkerRunBlockers(r) {
  const m = r.meta, blockers = [];
  const push = (kind, code, detail = {}) => blockers.push({ kind, code, ...detail });
  if (ACTIVE.has(m.state)) push('run', 'RUN_ACTIVE', { state: m.state, phase: m.phase, ...(r.deferredHistory ? { deferredHistory: true } : {}) });
  else if (!['finished', 'failed', 'stopped', 'interrupted'].includes(m.state)) push('run', 'RUN_NOT_TERMINAL', { state: m.state });
  if (coordinatorBusy(r) || workerResourcesPending(r)) push('runtime', 'COORDINATOR_ACTIVE');
  if (r.persistenceFailed) push('runtime', 'PERSISTENCE_FAILED');
  if (m.finalizing === true) push('run', 'FINALIZING_PENDING', { phase: m.phase });
  if (!ACTIVE.has(m.state) && m.phase !== m.state) push('run', 'PHASE_MISMATCH', { state: m.state, phase: m.phase });
  if (!ACTIVE.has(m.state) && !validTerminalEnd(m.endedAt)) push('run', 'ENDED_AT_MISSING');
  if (!ACTIVE.has(m.state) && m.abortOutcome !== 'confirmed') push('run', 'ABORT_OUTCOME_UNCONFIRMED', { abortOutcome: m.abortOutcome ?? null });
  if (m.cleanupPending === true) push('run', 'CLEANUP_PENDING');
  if (m.runtimeCleanupPending === true) push('runtime', 'RUNTIME_CLEANUP_PENDING', { errorCode: m.runtimeCleanupError?.code ?? null });
  if (m.indeterminate === true) push('mutation', 'RUN_INDETERMINATE');
  if (m.resourceBlocked) push('runtime', 'RESOURCE_BLOCKED', { errorCode: m.resourceBlocked?.code ?? null });
  if (m.taskCreatePending === true) push('task', 'TASK_CREATE_PENDING', { taskId: m.taskId ?? null });
  if (m.taskSettlementPending === true) push('task', 'TASK_SETTLEMENT_PENDING', { taskId: m.taskId ?? null });
  else if (!ACTIVE.has(m.state) && m.taskSettlementPending !== false) push('task', 'TASK_SETTLEMENT_UNCONFIRMED', { taskId: m.taskId ?? null });
  if (m.coreTaskCreatePending === true) push('core-task', 'CORE_TASK_CREATE_PENDING', { coreTaskId: m.coreTaskId ?? null });
  if (m.coreTaskSettlementPending === true) push('core-task', 'CORE_TASK_SETTLEMENT_PENDING', { coreTaskId: m.coreTaskId ?? null });
  if (m.schedulePending === true) push('schedule', 'SCHEDULE_PENDING');
  if (Array.isArray(m.scheduleIds) && m.scheduleIds.length > 0) {
    for (const scheduleId of m.scheduleIds) push('schedule', 'SCHEDULE_REMAINING', { scheduleId });
  }
  if (Array.isArray(m.sessions)) {
    for (const s of m.sessions) {
      const stopConfirmed = confirmedSessionStop(s);
      const naturalComplete = m.mode === 'project-worker' && naturallyCompletedSession(s);
      const sessionIssues = [];
      if (typeof s.sessionId !== 'string' || !s.sessionId || typeof s.sessionPath !== 'string' || !s.sessionPath) sessionIssues.push('identityMissing');
      if (s.active === true) sessionIssues.push('active');
      if (s.cleanupPending === true) sessionIssues.push('cleanupPending');
      if (s.sendPending === true) sessionIssues.push('sendPending');
      if (!['accepted', 'not-sent', 'rejected'].includes(s.sendState)
        && !(s.sendState === 'unconfirmed' && reconciledSessionStop(m, s))) sessionIssues.push('sendUnconfirmed');
      if (s.setupPending === true) sessionIssues.push('setupPending');
      if (s.finalizing === true) sessionIssues.push('finalizing');
      if (!stopConfirmed && !naturalComplete) sessionIssues.push('stopUnconfirmed');
      if (sessionIssues.length > 0) {
        push('session', 'SESSION_UNSETTLED', {
          role: s.role ?? null, sessionId: s.sessionId ?? null, state: s.state ?? null,
          phase: s.phase ?? null, abortOutcome: s.abortOutcome ?? null, issues: sessionIssues,
        });
      }
    }
  }
  if (Array.isArray(m.submissions)) {
    for (const sub of workerSubmissions(r)) {
      if (!submissionSettled(sub)) {
        push('submission', 'SUBMISSION_UNSETTLED', { submissionId: sub.submissionId ?? null, state: sub.state });
      }
    }
  }
  if (candidatePending(m)) {
    push('mutation', 'CANDIDATE_SETTLEMENT_PENDING', {
      submissionId: m.candidateSettlement?.submissionId ?? null, stage: m.candidateSettlement?.stage ?? null,
    });
  }
  if (Array.isArray(m.pendingMutations) && m.pendingMutations.length > 0) {
    push('mutation', 'PENDING_MUTATIONS', { count: m.pendingMutations.length });
  }
  if (r.recoveryUnsettled === true || deferredAdmissionUnreconciled(r)) {
    push('recovery', 'RECOVERY_UNSETTLED', { deferredHistory: r.deferredHistory === true });
  }
  if (!blockers.length && !isRunFullySettled(r)) push('run', 'WORKER_SETTLEMENT_UNCONFIRMED');
  return blockers;
}
