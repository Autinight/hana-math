import { createHash, randomBytes } from 'node:crypto';
import { normalizeIdempotencyKey } from '../idempotency-store.mjs';

export const REFINEMENT_SCHEMA_VERSION = 1;
export const BRANCH_ID_RE = /^rb-[a-f0-9]{12}$/;
export const TASK_ID_RE = /^rt-[a-f0-9]{12}$/;
export const REVIEW_ID_RE = /^rev-[a-f0-9]{12}$/;
export const DISCOVERY_REVIEW_ID_RE = /^dr-[a-f0-9]{12}$/;
export const REFINEMENT_TASK_TYPES = Object.freeze(['replace', 'bypass', 'consolidate', 'rebuild']);
export const REFINEMENT_TASK_STATUSES = Object.freeze([
  'draft', 'ready', 'running', 'paused', 'blocked', 'failed',
  'validating', 'review_ready', 'merged', 'saved_alternative', 'abandoned',
]);
export const ACTIVE_REFINEMENT_STATUSES = Object.freeze(new Set(['running', 'validating']));
export const TERMINAL_REFINEMENT_STATUSES = Object.freeze(new Set(['merged', 'saved_alternative', 'abandoned']));
export const REFINER_TASK_STATUSES = Object.freeze(REFINEMENT_TASK_STATUSES.filter(status => !TERMINAL_REFINEMENT_STATUSES.has(status)));
export const MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT = 1;
export const ORIGINAL_PROJECT_READONLY_AUTHORITY = 'original-project-readonly';
export const REFINEMENT_MEMORY_AUTHORITY = 'refinement-branch-non-canonical-memory';

export const FACT_ID_RE = /^[a-f0-9]{16}$/;
const MAX_SCOPE_IDS = 128;
const MAX_METHODS = 16;
export const MAX_RECORD_BYTES = 16 * 1024 * 1024;
export const ALLOWED_TRANSITIONS = Object.freeze({
  draft: new Set(['ready', 'abandoned']),
  ready: new Set(['running', 'abandoned']),
  running: new Set(['paused', 'validating', 'blocked', 'failed', 'abandoned']),
  paused: new Set(['running', 'abandoned']),
  blocked: new Set(['running', 'abandoned']),
  failed: new Set(['ready', 'running', 'abandoned']),
  validating: new Set(['review_ready', 'running', 'failed', 'blocked', 'abandoned']),
  review_ready: new Set(['running', 'paused', 'merged', 'saved_alternative', 'abandoned']),
  merged: new Set(),
  saved_alternative: new Set(),
  abandoned: new Set(),
});

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

export function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details && typeof details === 'object') err.details = details;
  return err;
}

export function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

export function checkRefinerTransition(status) {
  check(!TERMINAL_REFINEMENT_STATUSES.has(status),
    status === 'abandoned' ? 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED' : 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL');
}

export function cleanText(value, maxBytes, code, { required = false, singleLine = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw fail(code, 'Required text field is missing');
    return null;
  }
  check(typeof value === 'string' && !value.includes('\0'), code, 'Text must be a UTF-8 string without NUL bytes');
  if (singleLine) check(!/[\x00-\x1f\x7f]/.test(value), code, 'Text must be single-line');
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw fail(code, 'Required text field cannot be blank');
    return null;
  }
  check(Buffer.byteLength(trimmed, 'utf8') <= maxBytes, code, `Text exceeds ${maxBytes} bytes`);
  return trimmed;
}

export function normalizeFactIdList(raw, fieldName, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) throw fail('REFINEMENT_INVALID_INPUT', `${fieldName} is required`);
    return [];
  }
  check(Array.isArray(raw) && raw.length <= MAX_SCOPE_IDS,
    'REFINEMENT_INVALID_INPUT', `${fieldName} must be an array of <= ${MAX_SCOPE_IDS} fact IDs`);
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    check(typeof id === 'string' && FACT_ID_RE.test(id),
      'REFINEMENT_INVALID_INPUT', `Invalid factId in ${fieldName}: ${String(id)}`);
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  if (required) check(out.length > 0, 'REFINEMENT_INVALID_INPUT', `${fieldName} must contain at least 1 factId`);
  return out;
}

function normalizeMethodList(raw, fieldName) {
  if (raw === undefined || raw === null) return [];
  check(Array.isArray(raw) && raw.length <= MAX_METHODS,
    'REFINEMENT_INVALID_INPUT', `${fieldName} must be an array of <= ${MAX_METHODS} strings`);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const clean = cleanText(item, 256, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function setRefinementWorkerRuns(task, runs) {
  task.activeWorkerRuns = runs;
  // Legacy readers can only represent exactly one active run.
  task.activeWorkerRun = runs.length === 1 ? runs[0] : null;
}

export function releaseWorkerRun(task, runId, workerId) {
  if (!runId) return;
  setRefinementWorkerRuns(task, task.activeWorkerRuns.filter((run) => run.runId !== runId || (workerId && run.workerId !== workerId)));
}

function normalizeBudget(raw) {
  if (raw === undefined || raw === null) {
    return { maxRounds: 6, maxWorkers: 2, maxFacts: null, timeoutSeconds: 900 };
  }
  check(isPlainObject(raw), 'REFINEMENT_INVALID_INPUT', 'budget must be an object');
  const maxRounds = raw.maxRounds === undefined || raw.maxRounds === null ? 6 : raw.maxRounds;
  const maxWorkers = raw.maxWorkers === undefined || raw.maxWorkers === null ? 2 : raw.maxWorkers;
  const maxFacts = raw.maxFacts === undefined || raw.maxFacts === null ? null : raw.maxFacts;
  const derivedTimeout = raw.timeoutSeconds !== undefined && raw.timeoutSeconds !== null
    ? raw.timeoutSeconds
    : (Number.isSafeInteger(raw.maxWallTimeMs) ? Math.round(raw.maxWallTimeMs / 1000) : 900);
  check(Number.isSafeInteger(maxRounds) && maxRounds >= 1 && maxRounds <= 64,
    'REFINEMENT_INVALID_INPUT', 'budget.maxRounds must be an integer 1..64');
  check(Number.isSafeInteger(maxWorkers) && maxWorkers >= 1 && maxWorkers <= 4,
    'REFINEMENT_INVALID_INPUT', 'budget.maxWorkers must be an integer 1..4');
  check(maxFacts === null || (Number.isSafeInteger(maxFacts) && maxFacts >= 1 && maxFacts <= 512),
    'REFINEMENT_INVALID_INPUT', 'budget.maxFacts must be null or an integer 1..512');
  check(Number.isSafeInteger(derivedTimeout) && derivedTimeout >= 60 && derivedTimeout <= 7200,
    'REFINEMENT_INVALID_INPUT', 'budget.timeoutSeconds must be an integer 60..7200');
  return { maxRounds, maxWorkers, maxFacts, timeoutSeconds: derivedTimeout };
}

export function normalizeTask(input) {
  const type = input.type;
  check(REFINEMENT_TASK_TYPES.includes(type),
    'REFINEMENT_INVALID_INPUT', `type must be one of ${REFINEMENT_TASK_TYPES.join(', ')}`);
  const objective = cleanText(input.objective, 8192, 'REFINEMENT_INVALID_INPUT', { required: true });
  const createdBy = cleanText(input.createdBy, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
  const budget = normalizeBudget(input.budget);
  const autoReady = input.autoReady !== false;
  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);

  const rawScope = isPlainObject(input.scope) ? input.scope : input;
  const scope = {
    startFactIds: normalizeFactIdList(rawScope.startFactIds ?? rawScope.sourceFactIds, 'startFactIds'),
    targetFactIds: normalizeFactIdList(rawScope.targetFactIds, 'targetFactIds'),
    preserveFactIds: normalizeFactIdList(rawScope.preserveFactIds ?? rawScope.requiredFactIds, 'preserveFactIds'),
    allowFactIds: normalizeFactIdList(rawScope.allowFactIds, 'allowFactIds'),
    forbidFactIds: normalizeFactIdList(rawScope.forbidFactIds ?? rawScope.forbiddenFactIds, 'forbidFactIds'),
    preferredMethods: normalizeMethodList(rawScope.preferredMethods ?? rawScope.preferMethods, 'preferredMethods'),
    excludedMethods: normalizeMethodList(rawScope.excludedMethods ?? rawScope.avoidMethods, 'excludedMethods'),
  };

  return { type, objective, createdBy, budget, autoReady, idempotencyKey, scope };
}

export function makeBranchId() {
  return `rb-${randomBytes(6).toString('hex')}`;
}

export function makeTaskId() {
  return `rt-${randomBytes(6).toString('hex')}`;
}

export function makeMemoryId() {
  return `rm-${randomBytes(6).toString('hex')}`;
}

export function makeReviewId() {
  return `rev-${randomBytes(6).toString('hex')}`;
}

export function makeDiscoveryReviewId() {
  return `dr-${randomBytes(6).toString('hex')}`;
}

export function makeEmptyIndex(projectId) {
  return {
    schemaVersion: REFINEMENT_SCHEMA_VERSION,
    projectId,
    branches: {},
    tasks: {},
    activeTaskId: null,
    updatedAt: null,
  };
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function computeReviewDigest(payload) {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export function summarizeBranch(b) {
  return {
    branchId: b.branchId,
    projectId: b.projectId,
    baseArtifactId: b.baseArtifactId,
    artifactFamilyId: b.artifactFamilyId,
    artifactKind: b.artifactKind,
    orchestratorRole: b.orchestratorRole === 'main' ? 'main' : 'refiner',
    refinerSessionId: b.leadSession?.sessionId ?? null,
    refinerSessionPath: b.leadSession?.sessionPath ?? null,
    name: b.name,
    objective: b.objective,
    status: b.status,
    frozen: Boolean(b.errorFreeze?.frozen),
    baseFactCount: b.baseClosureFactIds.length,
    importedFactCount: b.importedFactIds.length,
    newFactCount: b.newFactIds.length,
    taskCount: b.taskIds.length,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

export function summarizeTask(t) {
  return {
    taskId: t.taskId,
    branchId: t.branchId,
    projectId: t.projectId,
    baseArtifactId: t.baseArtifactId,
    type: t.type,
    objective: t.objective,
    status: t.status,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

export function summarizeDiscoveryReview(dr) {
  return {
    reviewId: dr.reviewId,
    projectId: dr.projectId,
    branchId: dr.branchId,
    taskId: dr.taskId,
    baseArtifactId: dr.baseArtifactId,
    decision: dr.decision,
    exitedCount: Array.isArray(dr.exitedResults) ? dr.exitedResults.length : 0,
    newlyCreatedCount: Array.isArray(dr.newlyCreatedResults) ? dr.newlyCreatedResults.length : 0,
    importedCount: Array.isArray(dr.importedExistingResults) ? dr.importedExistingResults.length : 0,
    hasUnmergedAlternative: Boolean(dr.alternativeMethods?.hasUnmergedAlternative),
    exported: Boolean(dr.exportStatus?.exported),
    createdAt: dr.createdAt,
  };
}

export function mapCoreExtractError(err, { forMerge = false } = {}) {
  const coreCode = err?.coreError?.code
    || err?.coreCode
    || err?.runtime?.coreCode
    || err?.details?.coreCode
    || err?.cause?.coreError?.code
    || err?.cause?.coreCode
    || err?.cause?.runtime?.coreCode
    || err?.code;
  const msg = err?.coreError?.message
    || err?.cause?.coreError?.message
    || err?.message
    || 'Core closure extraction failed';
  if (coreCode === 'fact_revoked' || coreCode === 'revoked' || coreCode === 'PROOF_FACT_REVOKED') {
    return fail(forMerge ? 'REFINEMENT_MERGE_BLOCKED_REVOKED' : 'PROOF_FACT_REVOKED', msg, { coreCode });
  }
  if (coreCode === 'fact_pruned' || coreCode === 'PROOF_FACT_PRUNED') {
    const coreDetails = err?.coreError?.details || err?.cause?.coreError?.details || err?.details || null;
    const prunedFactIds = Array.isArray(coreDetails?.prunedFactIds) ? coreDetails.prunedFactIds : [];
    return fail('PROOF_FACT_PRUNED', msg, { coreCode, prunedFactIds, recoveryAction: 'objective_fact_prune.restore' });
  }
  if (coreCode === 'fact_missing' || coreCode === 'not_found' || coreCode === 'PROOF_FACT_MISSING') {
    return fail('PROOF_FACT_MISSING', msg, { coreCode });
  }
  if (coreCode === 'fact_tampered' || coreCode === 'PROOF_FACT_TAMPERED') {
    return fail('PROOF_FACT_TAMPERED', msg, { coreCode });
  }
  if (coreCode === 'dependency_cycle' || coreCode === 'PROOF_DEPENDENCY_CYCLE') {
    return fail('REFINEMENT_DEPENDENCY_CYCLE', msg, { coreCode });
  }
  if (typeof err?.code === 'string' && (err.code.startsWith('REFINEMENT_') || err.code.startsWith('PROOF_'))) {
    return err;
  }
  return fail('REFINEMENT_CORE_ERROR', msg, { coreCode });
}
