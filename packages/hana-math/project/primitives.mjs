import { types } from 'node:util';
import { normalizeResearchWorkerPolicy, RESEARCH_WORKER_POLICY_DEFAULTS } from '../worker-policy.mjs';
import { researchModeGuidance } from '../research-mode.mjs';
import { runtimeRejectionInfo } from '../runtime/research-runtime.mjs';
import { PROJECT_WORKER_IDS, isProjectWorkerId, workerRoster, formatWorkerDisplay, normalizeWorkerLabel } from '../project-workers.mjs';
import { referenceText } from '../messages.mjs';
import { MAIN_TOOLS } from '../tool-normalizer.mjs';
export { MAIN_TOOLS };

export const APP = 'hana-math';
export const BASE = 'research/projects';
export const HANDLER = 'math-project-setup';
export const WORKER = PROJECT_WORKER_IDS[0];
export const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
export const CORE_QUEUE_LIMIT = 16;
export const PROJECT_CORE_QUEUE_WAIT_MS = 60000;
export const PROJECT_CONTROL_MS = 30000;
export const CORE_MUTATIONS = new Set([
  'gm_add', 'fact_revoke', 'fact_prune', 'fact_unprune',
  'subgoal_create', 'subgoal_update', 'subgoal_solve', 'subgoal_abandon', 'subgoal_reopen',
  'subgoal_delegate', 'subgoal_undelegate',
  'subproject_mount_seeds', 'subproject_import_bundle', 'seed_mount_closure', 'seed_invalidate',
]);
// These bridge errors occur before run allocation; post-admission failures carry runId.
export const START_REJECTIONS = new Set([
  'WORKER_BUSY', 'RUN_BUSY', 'CONFIGURATION_BUSY', 'RECOVERY_BLOCKED',
  'LEGACY_PROJECT_FORBIDDEN', 'DEPENDENCY_MISSING', 'PROJECT_WORKER_DISABLED',
]);
export const FACT_ID = /^[a-f0-9]{16}$/;
export const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
const MAIN_IDENTITY = [
  'sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace',
  'visibility', 'ownerPluginId', 'state', 'identityConfirmed',
];
export const DASHBOARD_MAIN_IDENTITY = [...MAIN_IDENTITY, 'role', 'phase'];
export const mainIdentity = main => Object.fromEntries(MAIN_IDENTITY.map(key => [key, main?.[key]]));
export const sameMain = (main, expected) => !!main && MAIN_IDENTITY.every(key => main[key] === expected[key]);
export const PAPER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SHA256 = /^[a-f0-9]{64}$/;
export const MAX_TARGET_FACTS = 64;
const TARGET_KEYS = ['schemaVersion', 'projectId', 'paperId', 'factIds', 'factDigests', 'finalizedBy', 'at'];

export const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
export const copy = v => structuredClone(v);
export const failure = code => Object.assign(new Error(code), { code });
export function check(ok, code) { if (!ok) throw failure(code); }
export function fields(v, allowed, required = allowed) {
  check(object(v) && Object.keys(v).every(k => allowed.includes(k)) && required.every(k => Object.hasOwn(v, k)), 'PROJECT_INVALID_INPUT');
}
export function text(v) { check(typeof v === 'string' && v.trim() && !v.includes('\0') && Buffer.byteLength(v) <= 128 * 1024, 'PROJECT_INVALID_INPUT'); }
export function json(v, limit = 2 * 1024 * 1024) {
  const s = JSON.stringify(v);
  check(typeof s === 'string' && Buffer.byteLength(s) <= limit, 'PROJECT_RECORD_TOO_LARGE');
  return s + '\n';
}
export function code(e) { return typeof e?.code === 'string' && /^[A-Za-z0-9_]{1,96}$/.test(e.code) ? e.code : 'PROJECT_OPERATION_FAILED'; }

// Facade refusal for a drifted fact-index observation. Checks the checked
// runtime projection first, then the own-data Core cause; never runs getters.
export function factPageChanged(error) {
  const own = (value, key) => value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  if (runtimeRejectionInfo(own(error, 'runtime'))?.reason === 'fact-page-changed') return true;
  for (let cause = error, depth = 0; cause && depth < 4; cause = own(cause, 'cause'), depth++) {
    if (own(own(cause, 'coreError'), 'code') === 'fact_page_changed') return true;
  }
  return false;
}

export function targetRecordValid(record, projectId, paperId) {
  if (!object(record) || Object.keys(record).length !== TARGET_KEYS.length || !TARGET_KEYS.every(key => Object.hasOwn(record, key))) return false;
  const ids = record.factIds;
  return record.schemaVersion === 1 && record.projectId === projectId && record.paperId === paperId
    && typeof record.finalizedBy === 'string' && /^(?:creator|operator:(?:session-[a-f0-9]{24}|unknown)|director:[A-Za-z0-9][A-Za-z0-9_-]{0,63})$/.test(record.finalizedBy)
    && Number.isSafeInteger(record.at) && record.at >= 0
    && Array.isArray(ids) && ids.length >= 1 && ids.length <= MAX_TARGET_FACTS && ids.every(id => typeof id === 'string' && FACT_ID.test(id)) && new Set(ids).size === ids.length
    && object(record.factDigests) && Object.keys(record.factDigests).length === ids.length
    && ids.every(id => Object.hasOwn(record.factDigests, id) && typeof record.factDigests[id] === 'string' && SHA256.test(record.factDigests[id]));
}

// meta.worker is worker-1; meta.extraWorkers (absent for N=1) holds worker-2..N with the same shape.
export function workersOf(meta) {
  if (meta.schemaVersion === 2) return meta.researchers;
  return [meta.worker, ...(Array.isArray(meta.extraWorkers) ? meta.extraWorkers : [])];
}
export function isProjectSuperseded(meta) {
  return Boolean(meta && (meta.lifecycle === 'superseded'
    || (typeof meta.supersededByProjectId === 'string' && meta.supersededByProjectId.length > 0)));
}
export function isHiddenFromPrimaryDashboard(meta) {
  if (!meta || typeof meta !== 'object') return true;
  if (isSubproject(meta)) return true;
  if (isProjectSuperseded(meta)) return true;
  if (meta.lifecycle === 'staging') return true;
  return false;
}
export function assertNotSuperseded(p) {
  check(!isProjectSuperseded(p?.meta), 'PROJECT_SUPERSEDED_READONLY');
}
export function isSubproject(meta) {
  if (!meta || typeof meta !== 'object') return false;
  if (typeof meta.parentProjectId === 'string' && meta.parentProjectId.length > 0) return true;
  if (Number.isInteger(meta.depth) && meta.depth >= 1) return true;
  return meta.projectKind === 'subproject';
}
// Delegated subprojects are created synchronously by parent Main without a Host setup task.
// Accept both new records (confirmed/confirmed) and legacy disk records (not-attempted/settled).
export function setupTaskSettled(meta) {
  if (!meta) return false;
  if (meta.taskCreation === 'confirmed' && meta.taskSettlement === 'confirmed') return true;
  return isSubproject(meta) && meta.taskId === null
    && ['not-attempted', 'confirmed'].includes(meta.taskCreation)
    && ['settled', 'confirmed'].includes(meta.taskSettlement);
}
export function startupSettled(state) { return state === 'accepted' || state === 'skipped'; }
export function workerRecordValid(worker, workerId) {
  if (!(object(worker) && worker.workerId === workerId && object(worker.assignment) && object(worker.start) && Array.isArray(worker.runs))) return false;
  if (Object.hasOwn(worker, 'dispatchEnabled') && typeof worker.dispatchEnabled !== 'boolean') return false;
  if (Object.hasOwn(worker, 'label')) {
    try { if (normalizeWorkerLabel(worker.label) !== worker.label) return false; } catch { return false; }
  }
  return true;
}
export function validResearchMode(mode) { return mode === 'default' || mode === 'focused'; }
export function projectWorkerPolicy(meta) {
  if (!Object.hasOwn(meta, 'workerPolicy')) return undefined;
  check(object(meta.workerPolicy) && Object.keys(RESEARCH_WORKER_POLICY_DEFAULTS).every(key => Object.hasOwn(meta.workerPolicy, key)), 'PROJECT_WORKER_POLICY_INVALID');
  try { return normalizeResearchWorkerPolicy(meta.workerPolicy); }
  catch { throw failure('PROJECT_WORKER_POLICY_INVALID'); }
}
export function workerPolicyPrompt(meta) {
  const policy = projectWorkerPolicy(meta);
  if (!policy) return 'Each job has at most three mathematical rounds and a 60-900 second timeout (default 900). For this legacy project, math_project_main stop is immediate.';
  return `Research worker policy: maxRounds=${policy.maxRounds} (${policy.maxRounds === 0 ? 'unlimited mathematical rounds' : 'maximum mathematical rounds'}), roundTimeoutSeconds=${policy.roundTimeoutSeconds} per mathematical round, roundDelaySeconds=${policy.roundDelaySeconds}, maxConsecutiveFailures=${policy.maxConsecutiveFailures} (${policy.maxConsecutiveFailures === 0 ? 'failure cutoff disabled' : 'consecutive-failure cutoff'}). Omitting start.timeoutSeconds sets no total run time cap; an explicit 60-900 seconds caps the whole run, not each round. math_project_main stop requests a stop at the mathematical round boundary; force=true requests immediate termination.`;
}
export function invocation(ctx) { check(typeof ctx?.callToken === 'string' && ctx.callToken && typeof ctx.sessionPath === 'string' && ctx.sessionPath, 'CALLER_UNBOUND'); }
export function boundedFor(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure('PROJECT_CONTROL_TIMEOUT')), ms); })]).finally(() => clearTimeout(timer));
}
export function mathematicalUnsettled(record) {
  return CORE_MUTATIONS.has(record.operation) && (record.mathematicalUnsettled === true
    || record.outcome?.state === 'pending' || record.outcome?.failure?.runtime?.indeterminate === true);
}
export function resourceUnsettled(record) {
  return record.pending !== false || record.phase !== 'finished' || !record.cleanup?.confirmed || !record.settlement?.confirmed
    || !['succeeded', 'failed', 'not-started', 'pending'].includes(record.outcome?.state)
    || record.outcome?.failure?.runtime?.startOutcome === 'unknown' || record.outcome?.failure?.runtime?.cleanup?.confirmed === false;
}
export function coreUnsettled(record) { return mathematicalUnsettled(record) || resourceUnsettled(record); }
export function jobUnsettled(value) {
  return !['finished', 'failed', 'stopped', 'interrupted'].includes(value.state) || value.coordinatorActive !== false
    || value.cleanupPending !== false || value.runtimeCleanupPending !== false || value.indeterminate !== false
    || Object.hasOwn(value, 'candidateSettlement') && value.candidateSettlement !== null
    || value.finalizing !== false || value.coreTaskCreatePending !== false || value.coreTaskSettlementPending !== false || value.recoveryUnsettled === true;
}

// Own-data snapshot before authority awaits. No model, filesystem or Core access.
export function snapshotPlanData(value, errCode = 'PROJECT_INVALID_INPUT', depth = 0) {
  if (typeof value === 'string' || typeof value === 'boolean' || value === null || Number.isSafeInteger(value)) return value;
  if (!value || typeof value !== 'object' || types.isProxy(value) || depth > 10
    || (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) throw failure(errCode);
  const array = Array.isArray(value), keys = Reflect.ownKeys(value).filter(key => !(array && key === 'length'));
  if (keys.length > 2048 || array && keys.length !== value.length) throw failure(errCode);
  const entries = keys.map((key, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')
      || array && key !== String(index)) throw failure(errCode);
    return [key, snapshotPlanData(descriptor.value, errCode, depth + 1)];
  });
  return array ? entries.map(([, item]) => item) : Object.fromEntries(entries);
}

export function workerOf(args) { check(args.workerId === undefined || isProjectWorkerId(args.workerId), 'PROJECT_WORKER_DENIED'); }
// Omission selects worker-1 only for single-worker projects; never guessed for N>1.
export function workerFor(p, args) {
  const all = workersOf(p.meta);
  if (args.workerId === undefined) {
    if (all.length !== 1) throw Object.assign(failure('PROJECT_WORKER_REQUIRED'), workerRoster(all));
    return all[0];
  }
  const worker = all.find(w => w.workerId === args.workerId);
  check(worker, 'PROJECT_WORKER_DENIED');
  return worker;
}
// Resolve physical identity even for inactive slots. Gate only a new dispatch, never replay, recovery or stop.
export function assertWorkerEnabled(p, worker) {
  if (worker.dispatchEnabled === false) throw Object.assign(failure('PROJECT_WORKER_DISABLED'), workerRoster(workersOf(p.meta)));
}
export function hasRecord(records, predicate) {
  for (const record of records.values()) if (predicate(record)) return true;
  return false;
}

export const legacySubgoalTool = meta => meta.parentProjectId ? 'math_child_subgoal' : 'math_subgoal';

export function setupKickoff(meta, binding, goalInfo, { prefixOnly = false } = {}) {
  const workers = workersOf(meta), { enabledWorkerIds, dispatchHint } = workerRoster(workers);
  return [
    `Hana Math project ${meta.projectId} | workers: ${workers.map(formatWorkerDisplay).join(', ')}. Read ./PROBLEM.md, ./OPERATOR.md, and ./PATHS.json.`,
    dispatchHint ?? `enabledWorkerIds: ${enabledWorkerIds.join(', ')}.`,
    ...(workers.length > 1 ? [
      'Each has its own TASK and local memory; all share global memory and the fact graph. Writes share one project lock.',
      'math_assign and math_project_main start require workerId. math_project_main stop without workerId stops all workers, including disabled slots.',
    ] : []),
    `Use ${legacySubgoalTool(meta)} for key mathematical objectives. Link them via dependsOnSubgoalIds, then assign workers via math_assign(subgoalId).`,
    ...(prefixOnly ? [] : [researchModeGuidance(meta.researchMode ?? 'default', 'startup')]),
    workerPolicyPrompt(meta),
    ...(Array.isArray(meta.referenceProjects) && meta.referenceProjects.length ? [referenceText(meta.referenceProjects)] : []),
    ...(binding.explorer?.state === 'unavailable' ? ['Explorer is unavailable for this request. You can continue the research without a consultation.'] : []),
    ...(goalInfo ? [
      `Active Goal ${goalInfo.goalId} (gen ${goalInfo.generation}) | due: control=${goalInfo.controlAt}, audit=${goalInfo.auditAt}. Create subgoals, assign/start workers, and acknowledge exact due points via math_goal_main.`,
    ] : []),
  ].join('\n');
}
