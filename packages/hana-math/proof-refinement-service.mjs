// Proof Refinement Branch & Task Service (Phase 2A + 2B App-layer L0-L4 context & scope).
// Strictly decoupled from MainControl / original Goal lifecycle:
//   - Never resets, resumes, or mutates original Goal state, beats, or Global Memory.
//   - Entry gate (v2.2): allows refinement on any non-active project (completed / paused / stopped / blocked / unmanaged)
//     whose baseline Proof Artifact has live currentValidity === 'valid'; blocks while original Goal is 'active'.
//   - Enforces full Task state machine, V1 concurrency cap (1 active task/project), pre-start scope conflict detection,
//     explicit transitive fact import from original project, isolated branch local memory, and L0-L4 layered context.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { contextId } from './context-service.mjs';
import { createProjectCoreAccess, PROJECT_CORE_STATE_PERSISTED } from './project-core-access.mjs';
import { ARTIFACT_ID_RE, mintVerifierCoverageAttestation } from './proof-artifact-service.mjs';
import { createIdempotencyStore, hashRequestPayload, normalizeIdempotencyKey } from './idempotency-store.mjs';
import { queryListItems } from './id-resolver.mjs';
import {
  loadRefinementIndex,
  loadRefinementBranch,
  loadRefinementTask,
} from './data-compat.mjs';
import {
  normalizeReplacementMap,
  validateCandidateClosure,
  computeProofDiff,
} from './proof-refinement-diff.mjs';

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
export const MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT = 1;
export const ORIGINAL_PROJECT_READONLY_AUTHORITY = 'original-project-readonly';
export const REFINEMENT_MEMORY_AUTHORITY = 'refinement-branch-non-canonical-memory';

const FACT_ID_RE = /^[a-f0-9]{16}$/;
const MAX_SCOPE_IDS = 128;
const MAX_METHODS = 16;
const MAX_RECORD_BYTES = 16 * 1024 * 1024;
const ALLOWED_TRANSITIONS = Object.freeze({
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

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details && typeof details === 'object') err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

function cleanText(value, maxBytes, code, { required = false, singleLine = false } = {}) {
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

function normalizeFactIdList(raw, fieldName, { required = false } = {}) {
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

function makeBranchId() {
  return `rb-${randomBytes(6).toString('hex')}`;
}

function makeTaskId() {
  return `rt-${randomBytes(6).toString('hex')}`;
}

function makeMemoryId() {
  return `rm-${randomBytes(6).toString('hex')}`;
}

async function ensureSafeDir(dirPath, rootDir) {
  const boundary = path.resolve(rootDir);
  const resolved = path.resolve(dirPath);
  check(resolved === boundary || resolved.startsWith(`${boundary}${path.sep}`),
    'REFINEMENT_UNSAFE_PATH', 'Path escapes data root');
  const rootStat = await fs.lstat(boundary);
  check(!rootStat.isSymbolicLink() && rootStat.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Data root is invalid');
  const rel = path.relative(boundary, resolved);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = boundary;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Unsafe directory component');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      try { await fs.mkdir(cur, { mode: 0o700 }); } catch (mkErr) { if (mkErr?.code !== 'EEXIST') throw mkErr; }
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Unsafe directory component');
    }
  }
  return resolved;
}

async function atomicWriteJson(filePath, rootDir, payload) {
  const target = path.resolve(filePath);
  await ensureSafeDir(path.dirname(target), rootDir);
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  check(bytes.length <= MAX_RECORD_BYTES, 'REFINEMENT_RECORD_TOO_LARGE', 'Record exceeds 16 MiB limit');
  try {
    const existing = await fs.lstat(target);
    check(!existing.isSymbolicLink() && existing.isFile(), 'REFINEMENT_UNSAFE_PATH', 'Target is not a regular file');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const tmp = `${target}.${randomUUID()}.tmp`;
  const handle = await fs.open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

async function safeReadJson(filePath, rootDir) {
  const target = path.resolve(filePath);
  const boundary = path.resolve(rootDir);
  check(target.startsWith(`${boundary}${path.sep}`), 'REFINEMENT_UNSAFE_PATH', 'Path escapes data root');
  const parts = path.relative(boundary, target).split(path.sep).filter(Boolean);
  let cur = boundary;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = await fs.lstat(cur);
    check(!st.isSymbolicLink(), 'REFINEMENT_UNSAFE_PATH', 'Symlink refused');
    if (i < parts.length - 1) check(st.isDirectory(), 'REFINEMENT_UNSAFE_PATH', 'Non-directory parent');
  }
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    check(st.isFile() && st.size <= MAX_RECORD_BYTES, 'REFINEMENT_INVALID_RECORD', 'Invalid refinement file');
    const raw = await handle.readFile();
    return JSON.parse(raw.toString('utf8'));
  } finally {
    await handle.close();
  }
}

function makeEmptyIndex(projectId) {
  return {
    schemaVersion: REFINEMENT_SCHEMA_VERSION,
    projectId,
    branches: {},
    tasks: {},
    activeTaskId: null,
    updatedAt: null,
  };
}

/** Compute transitive predecessors for a set of seed factIds given a factId -> predecessors[] adjacency map. */
function collectAncestors(seedIds, predsByFactId) {
  const visited = new Set();
  const stack = [...seedIds];
  while (stack.length > 0) {
    const id = stack.pop();
    const preds = predsByFactId.get(id) || [];
    for (const p of preds) {
      if (!visited.has(p)) {
        visited.add(p);
        stack.push(p);
      }
    }
  }
  return visited;
}

/**
 * Pure pre-start validator for refinement scope constraints (Start/Target/Preserve/Allow/Forbid/Prefer/Avoid).
 * Detects:
 *   1) Direct conflicts: any fact in Forbid ∩ (Start ∪ Target ∪ Preserve ∪ Allow)
 *   2) Out-of-scope references: any fact in Start/Target/Preserve/Allow outside branch allowedFactIds
 *   3) Transitive conflicts: any fact in Forbid that is a transitive predecessor of Start or Preserve
 *   4) Method conflicts: any method in Prefer ∩ Avoid (case-insensitive)
 */
export function validateScopeConstraints(scope, { allowedFactIds, predsByFactId = new Map() } = {}) {
  const allowedSet = new Set(allowedFactIds || []);
  const start = scope.startFactIds || [];
  const target = scope.targetFactIds || [];
  const preserve = scope.preserveFactIds || [];
  const allow = scope.allowFactIds || [];
  const forbid = scope.forbidFactIds || [];
  const forbidSet = new Set(forbid);

  const positiveGroups = [
    ['startFactIds', start],
    ['targetFactIds', target],
    ['preserveFactIds', preserve],
    ['allowFactIds', allow],
  ];

  // 1) Direct conflicts with Forbid
  for (const [field, ids] of positiveGroups) {
    const overlap = ids.filter((id) => forbidSet.has(id));
    if (overlap.length > 0) {
      throw fail('REFINEMENT_SCOPE_CONFLICT',
        `Scope conflict: ${field} overlaps with forbidFactIds (${overlap.join(', ')})`,
        { field, conflictFactIds: overlap });
    }
  }

  // 2) Out-of-branch-closure facts in positive constraints
  for (const [field, ids] of positiveGroups) {
    const outside = ids.filter((id) => !allowedSet.has(id));
    if (outside.length > 0) {
      throw fail('REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE',
        `Scope ${field} references fact(s) outside branch closure (${outside.join(', ')}). Explicitly import them first via importProjectFacts.`,
        { field, outsideFactIds: outside });
    }
  }

  // 3) Transitive conflict: forbidding a transitive predecessor of Start or Preserve
  if (forbidSet.size > 0 && predsByFactId instanceof Map && predsByFactId.size > 0) {
    const anchored = [...new Set([...start, ...preserve])];
    if (anchored.length > 0) {
      const requiredAncestors = collectAncestors(anchored, predsByFactId);
      const transConflicts = forbid.filter((id) => requiredAncestors.has(id));
      if (transConflicts.length > 0) {
        throw fail('REFINEMENT_SCOPE_TRANSITIVE_CONFLICT',
          `Transitive scope conflict: forbidFactIds (${transConflicts.join(', ')}) are transitive predecessors of startFactIds/preserveFactIds.`,
          { conflictFactIds: transConflicts });
      }
    }
  }

  // 4) Method conflicts
  const avoidLower = new Set((scope.excludedMethods || []).map((m) => m.toLowerCase()));
  const methodOverlap = (scope.preferredMethods || []).filter((m) => avoidLower.has(m.toLowerCase()));
  if (methodOverlap.length > 0) {
    throw fail('REFINEMENT_SCOPE_METHOD_CONFLICT',
      `Method conflict: preferredMethods overlaps with excludedMethods (${methodOverlap.join(', ')})`,
      { conflictMethods: methodOverlap });
  }

  return { ok: true };
}

/** Compute the effective Branch scope (allowedFactIds = baseClosure ∪ importedFactIds ∪ newFactIds). */
export function computeBranchAllowedFactIds(branch) {
  const out = [];
  const seen = new Set();
  for (const list of [branch.baseClosureFactIds, branch.importedFactIds, branch.newFactIds]) {
    for (const id of Array.isArray(list) ? list : []) {
      if (FACT_ID_RE.test(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/**
 * Create the Proof Refinement Branch & Task Service (Phase 2A + 2B App layer).
 *
 * Options:
 * - dataDir: App data root
 * - proofArtifacts: ProofArtifactService instance (for baseline lookup & live currentValidity checks)
 * - callCore: async (projectId, operation, args) => result (for transitive fact import & L4 read-only search)
 * - resolveProjectState: async (projectId) => { state, goalId, title, problemText, ... }
 */
function makeReviewId() {
  return `rev-${randomBytes(6).toString('hex')}`;
}

function makeDiscoveryReviewId() {
  return `dr-${randomBytes(6).toString('hex')}`;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function computeReviewDigest(payload) {
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export function createProofRefinementService({
  sdk = null,
  dataDir = sdk?.dataDir,
  createCore = null,
  proofArtifacts,
  callCore = null,
  withFactMutationLock = null,
  resolveProjectState = null,
  verifyGoalCoverage = null,
  onBranchScopeUpdated = null,
  onFactsRevoked = null,
  onDiscoveryReviewCreated = null,
  internalRevokeAuthority = null,
  author = 'proof-refinement-service',
} = {}) {
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir),
    'REFINEMENT_INVALID_CONFIG', 'Absolute dataDir is required');
  check(proofArtifacts && typeof proofArtifacts.get === 'function',
    'REFINEMENT_INVALID_CONFIG', 'proofArtifacts service is required');

  const rootDir = path.resolve(dataDir);
  const idempotency = createIdempotencyStore({ dataDir: rootDir });
  const projectLocks = new Map();
  const coverageTickets = new Map();
  const ticketKey = (projectId, branchId, taskId) => JSON.stringify([projectId, branchId, taskId]);
  const corePool = new Map();
  const coreQueues = new Map();
  let disposed = false;
  const runWithFactLock = typeof withFactMutationLock === 'function'
    ? (projectId, fn) => withFactMutationLock(projectId, fn)
    : (_projectId, fn) => fn();

  async function invokeCore(projectId, operation, args) {
    if (typeof callCore === 'function') {
      return await callCore(projectId, operation, args);
    }
    check(sdk && typeof createCore === 'function', 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is unavailable');
    const prev = coreQueues.get(projectId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    coreQueues.set(projectId, prev.catch(() => {}).then(() => gate));
    await prev.catch(() => {});
    try {
      let access = corePool.get(projectId);
      if (!access) {
        access = createProjectCoreAccess(sdk, {
          projectId,
          author,
          createCore,
          onState: () => PROJECT_CORE_STATE_PERSISTED,
        });
        corePool.set(projectId, access);
      }
      return await access.call(operation, args);
    } finally {
      release();
    }
  }

  function hasCoreAdapter() {
    return typeof callCore === 'function' || Boolean(sdk && typeof createCore === 'function');
  }

  function emitScopeUpdate(projectId, branchId, allowedFactIds) {
    if (typeof onBranchScopeUpdated !== 'function') return;
    try {
      onBranchScopeUpdated({ projectId, branchId, allowedFactIds: [...allowedFactIds] });
    } catch { /* best-effort live worker sync */ }
  }

  function assertOpen() {
    check(!disposed, 'REFINEMENT_DISPOSED', 'ProofRefinementService has been disposed');
  }

  function withProjectLock(projectId, fn) {
    const prev = projectLocks.get(projectId) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    projectLocks.set(projectId, tail);
    tail.finally(() => {
      if (projectLocks.get(projectId) === tail) projectLocks.delete(projectId);
    });
    return run;
  }

  function projectDir(projectId) {
    return path.join(rootDir, 'proof-refinement', projectId);
  }

  function indexPath(projectId) {
    return path.join(projectDir(projectId), 'index.json');
  }

  function branchPath(projectId, branchId) {
    return path.join(projectDir(projectId), 'branches', `${branchId}.json`);
  }

  function taskPath(projectId, taskId) {
    return path.join(projectDir(projectId), 'tasks', `${taskId}.json`);
  }

  function discoveryReviewPath(projectId, reviewId) {
    return path.join(projectDir(projectId), 'discovery-reviews', `${reviewId}.json`);
  }

  async function saveDiscoveryReview(projectId, review) {
    await atomicWriteJson(discoveryReviewPath(projectId, review.reviewId), rootDir, review);
  }

  async function readDiscoveryReview(projectId, reviewId) {
    check(typeof reviewId === 'string' && DISCOVERY_REVIEW_ID_RE.test(reviewId),
      'REFINEMENT_INVALID_INPUT', 'Invalid discovery reviewId');
    try {
      const rec = await safeReadJson(discoveryReviewPath(projectId, reviewId), rootDir);
      check(isPlainObject(rec) && rec.reviewId === reviewId && rec.projectId === projectId,
        'REFINEMENT_INVALID_RECORD', 'Corrupt discovery review record');
      return rec;
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_DISCOVERY_REVIEW_NOT_FOUND', `Discovery review ${reviewId} not found`);
      throw err;
    }
  }

  function summarizeDiscoveryReview(dr) {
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

  /**
   * Phase 4C: Persist a structured Discovery Review snapshot on refinement completion
   * (merged / saved_alternative / abandoned). Covers exited old facts, newly created facts
   * (strictly excluding pre-existing imported project facts), imported existing facts,
   * and alternative/unmerged methods. Runs 100% standalone offline without any external discovery system.
   */
  async function persistDiscoveryReview({ projectId, branch, task, decision, publishedArtifact = null, idx }) {
    const candidateReview = task.candidateReview || null;
    const diff = candidateReview?.diff || null;
    const structural = diff?.structural || {};
    const nowIso = new Date().toISOString();

    const exitedResults = (structural.removed || []).map((item) => ({
      factId: item.factId,
      statement: item.statement || '',
      wasReplaced: Boolean(item.wasReplaced),
      preservedInHistory: true,
      isRevoked: false,
      candidateForIndependentArchive: true,
    }));

    const newFactIdSet = new Set(branch.newFactIds || []);
    const importedFactIdSet = new Set(branch.importedFactIds || []);
    const newlyCreatedById = new Map();
    const importedExistingById = new Map();
    for (const item of structural.added || []) {
      if (newFactIdSet.has(item.factId)) {
        newlyCreatedById.set(item.factId, {
          factId: item.factId,
          statement: item.statement || '',
          isReplacement: Boolean(item.isReplacement),
          rebuiltDownstream: Boolean(item.rebuiltDownstream),
        });
      } else {
        importedExistingById.set(item.factId, {
          factId: item.factId,
          statement: item.statement || '',
          wasExplicitlyImported: importedFactIdSet.has(item.factId),
          isReplacement: Boolean(item.isReplacement),
        });
      }
    }
    for (const rec of branch.newFactRecords || []) {
      if (rec?.factId && !newlyCreatedById.has(rec.factId)) {
        newlyCreatedById.set(rec.factId, {
          factId: rec.factId,
          statement: rec.statement || '',
          isReplacement: false,
          rebuiltDownstream: false,
        });
      }
    }
    for (const fid of branch.newFactIds || []) {
      if (!newlyCreatedById.has(fid)) {
        newlyCreatedById.set(fid, { factId: fid, statement: '', isReplacement: false, rebuiltDownstream: false });
      }
    }

    const strengthenedResults = (structural.strengthened || []).map((s) => ({
      oldFactId: s.oldFactId,
      newFactId: s.newFactId,
      newStatement: s.newStatement || '',
      note: s.note || '',
    }));

    const alternativeMethods = {
      decision,
      branchName: branch.name,
      branchObjective: branch.objective,
      taskType: task.type,
      taskObjective: task.objective,
      commentary: diff?.commentary || task.handoff || null,
      replacementMap: candidateReview?.replacementMap || [],
      publishedArtifactId: publishedArtifact?.artifactId || null,
      publishedDisplayVersion: publishedArtifact?.displayVersion || null,
      hasUnmergedAlternative: decision === 'saved_alternative' || (decision === 'abandoned' && newlyCreatedById.size > 0),
    };

    const record = {
      schemaVersion: 1,
      reviewId: makeDiscoveryReviewId(),
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      baseArtifactId: branch.baseArtifactId,
      decision,
      exitedResults,
      newlyCreatedResults: [...newlyCreatedById.values()],
      importedExistingResults: [...importedExistingById.values()],
      strengthenedResults,
      alternativeMethods,
      exportStatus: {
        exported: false,
        externalSystem: null,
        externalRef: null,
        exportedAt: null,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await saveDiscoveryReview(projectId, record);
    if (!isPlainObject(idx.discoveryReviews)) idx.discoveryReviews = {};
    idx.discoveryReviews[record.reviewId] = summarizeDiscoveryReview(record);

    if (typeof onDiscoveryReviewCreated === 'function') {
      try {
        await onDiscoveryReviewCreated(structuredClone(record));
      } catch {
        // Loose coupling: external discovery system failure must NEVER disrupt refinement settlement!
      }
    }
    return record;
  }

  async function readIndex(projectId) {
    try {
      const idx = await safeReadJson(indexPath(projectId), rootDir);
      return loadRefinementIndex(idx, { projectId });
    } catch (err) {
      if (err?.code === 'ENOENT') return makeEmptyIndex(projectId);
      throw err;
    }
  }

  async function saveIndex(projectId, idx) {
    idx.updatedAt = new Date().toISOString();
    await atomicWriteJson(indexPath(projectId), rootDir, idx);
  }

  async function readBranch(projectId, branchId) {
    check(typeof branchId === 'string' && BRANCH_ID_RE.test(branchId),
      'REFINEMENT_INVALID_INPUT', 'Invalid branchId');
    try {
      const rec = await safeReadJson(branchPath(projectId, branchId), rootDir);
      return loadRefinementBranch(rec, { projectId, branchId });
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_BRANCH_NOT_FOUND', `Branch ${branchId} not found`);
      throw err;
    }
  }

  async function saveBranch(projectId, branch) {
    branch.updatedAt = new Date().toISOString();
    await atomicWriteJson(branchPath(projectId, branch.branchId), rootDir, branch);
  }

  function releaseWorkerRun(task, runId, workerId) {
    if (!runId) return;
    setRefinementWorkerRuns(task, task.activeWorkerRuns.filter(run => run.runId !== runId || (workerId && run.workerId !== workerId)));
  }

  async function readTask(projectId, taskId) {
    check(typeof taskId === 'string' && TASK_ID_RE.test(taskId),
      'REFINEMENT_INVALID_INPUT', 'Invalid taskId');
    try {
      const rec = await safeReadJson(taskPath(projectId, taskId), rootDir);
      const task = loadRefinementTask(rec, { projectId, taskId });
      const runs = task.activeWorkerRuns ?? (task.activeWorkerRun ? [task.activeWorkerRun] : []);
      check(Array.isArray(runs) && runs.every(r => typeof r?.runId === 'string' && typeof r.workerId === 'string'),
        'REFINEMENT_INVALID_RECORD', 'Invalid task worker runs');
      setRefinementWorkerRuns(task, runs);
      return task;
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_TASK_NOT_FOUND', `Task ${taskId} not found`);
      throw err;
    }
  }

  async function saveTask(projectId, task) {
    task.updatedAt = new Date().toISOString();
    await atomicWriteJson(taskPath(projectId, task.taskId), rootDir, task);
    if (task.status !== 'review_ready') coverageTickets.delete(ticketKey(projectId, task.branchId, task.taskId));
  }

  function summarizeBranch(b) {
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
      baseFactCount: b.baseClosureFactIds.length,
      importedFactCount: b.importedFactIds.length,
      newFactCount: b.newFactIds.length,
      taskCount: b.taskIds.length,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  }

  function summarizeTask(t) {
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

  async function assertProjectNotSuperseded(projectId) {
    if (typeof resolveProjectState !== 'function') return null;
    const projectInfo = await resolveProjectState(projectId);
    if (projectInfo && (projectInfo.isSuperseded === true || projectInfo.lifecycle === 'superseded')) {
      throw fail('PROJECT_SUPERSEDED_READONLY',
        `Project ${projectId} has been superseded and is read-only for refinement writes.`);
    }
    return projectInfo;
  }

  // Plans are content-addressed records, never entries in the branch/task index.
  async function getPlan({ projectId: rawProjectId, planId }) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    check(typeof planId === 'string' && /^rp-[a-f0-9]{64}$/.test(planId), 'REFINEMENT_INVALID_INPUT', 'Invalid planId');
    let plan;
    try {
      plan = await safeReadJson(path.join(projectDir(projectId), 'plans', `${planId}.json`), rootDir);
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('REFINEMENT_PLAN_NOT_FOUND');
      if (err instanceof SyntaxError) throw fail('REFINEMENT_PLAN_CORRUPT');
      throw err;
    }
    check(isPlainObject(plan) && plan.schemaVersion === 1 && plan.projectId === projectId
      && `rp-${hashRequestPayload(plan)}` === planId, 'REFINEMENT_PLAN_CORRUPT');
    return { ...plan, planId };
  }

  async function getPlanBaseline(projectId, baseArtifactId, plan = null) {
    if (plan) check(plan.projectId === projectId && plan.baseArtifactId === baseArtifactId, 'REFINEMENT_PLAN_STALE');
    const baseline = await proofArtifacts.get({ projectId, artifactId: baseArtifactId, refreshValidity: true }, { requireProvenance: true });
    const { artifact } = baseline;
    check(artifact.artifactKind === 'independent_result', 'REFINEMENT_PLAN_REQUIRES_INDEPENDENT_RESULT');
    check(artifact.isFamilyCurrent && artifact.artifactId === baseArtifactId && artifact.projectId === projectId
      && (!plan || (artifact.contentHash === plan.contentHash && artifact.artifactFamilyId === plan.artifactFamilyId)), 'REFINEMENT_PLAN_STALE');
    check(artifact.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    return baseline;
  }

  async function savePlan(input, beforeSave) {
    assertOpen();
    const projectId = contextId(input.projectId);
    const { baseArtifactId, workspaceGeneration, contentHash } = input;
    check(typeof baseArtifactId === 'string' && ARTIFACT_ID_RE.test(baseArtifactId), 'REFINEMENT_INVALID_INPUT');
    check(workspaceGeneration === null || (Number.isSafeInteger(workspaceGeneration) && workspaceGeneration > 0), 'REFINEMENT_INVALID_INPUT');
    const name = cleanText(input.name, 160, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const objective = cleanText(input.objective, 4096, 'REFINEMENT_INVALID_INPUT', { required: true });
    const workerTask = cleanText(input.workerTask ?? objective, 64 * 1024, 'REFINEMENT_INVALID_INPUT', { required: true });
    const task = normalizeTask({ type: input.type, objective, scope: input.constraints, budget: input.taskBudget });
    return runWithFactLock(projectId, async () => {
      await assertProjectNotSuperseded(projectId);
      const { artifact } = await getPlanBaseline(projectId, baseArtifactId);
      check(contentHash == null || contentHash === artifact.contentHash, 'REFINEMENT_PLAN_STALE');
      validateTaskScope(task.scope, artifact, { baseRootFactIds: artifact.rootFactIds, baseClosureFactIds: artifact.proofManifest.closureFactIds });
      const plan = {
        schemaVersion: 1, projectId, workspaceGeneration, baseArtifactId,
        artifactFamilyId: artifact.artifactFamilyId, contentHash: artifact.contentHash,
        name, objective, type: task.type, workerTask, constraints: task.scope, taskBudget: task.budget,
      };
      const planId = `rp-${hashRequestPayload(plan)}`;
      try { return await getPlan({ projectId, planId }); }
      catch (err) { if (err?.code !== 'REFINEMENT_PLAN_NOT_FOUND') throw err; }
      assertOpen();
      beforeSave?.();
      await atomicWriteJson(path.join(projectDir(projectId), 'plans', `${planId}.json`), rootDir, plan);
      return { ...plan, planId };
    });
  }

  /** Assert project Goal is NOT actively running ('active') and baseline Artifact is currently valid. */
  async function assertRefinementEntryGate(projectId, baseArtifactId, plan = null) {
    const projectInfo = await assertProjectNotSuperseded(projectId);
    const { artifact, permissions } = plan ? await getPlanBaseline(projectId, baseArtifactId, plan) : await proofArtifacts.get({
      projectId,
      artifactId: baseArtifactId,
      refreshValidity: true,
    });
    const projectState = projectInfo?.state || permissions?.projectState || 'unknown';
    check(projectState !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE',
      'Cannot start or create refinement while the original Goal is actively running ("active"). Pause, stop, or complete the original Goal first to prevent concurrent research conflicts.');
    check(artifact.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID',
      artifact.currentValidity?.reason || 'Baseline Proof Artifact is currently invalid (contains revoked/missing dependencies) and cannot be refined.',
      { currentValidity: artifact.currentValidity });
    return { artifact, permissions, projectState };
  }

  /** Build factId -> predecessors[] map from baseline artifact + branch imported/new facts. */
  function buildBranchPredsMap(artifact, branch) {
    const map = new Map();
    for (const f of artifact.facts || []) {
      map.set(f.factId, Array.isArray(f.predecessors) ? [...f.predecessors] : []);
    }
    for (const entry of branch.importedFactRecords || []) {
      if (!map.has(entry.factId)) {
        map.set(entry.factId, Array.isArray(entry.predecessors) ? [...entry.predecessors] : []);
      }
    }
    for (const entry of branch.newFactRecords || []) {
      map.set(entry.factId, Array.isArray(entry.predecessors) ? [...entry.predecessors] : []);
    }
    return map;
  }

  /** Build factId -> fact record map for L0-L3 layered context generation. */
  function buildBranchFactsMap(artifact, branch) {
    const map = new Map();
    for (const f of artifact.facts || []) map.set(f.factId, f);
    for (const f of branch.importedFactRecords || []) if (!map.has(f.factId)) map.set(f.factId, f);
    for (const f of branch.newFactRecords || []) map.set(f.factId, f);
    return map;
  }

  /** Create a new isolated Refinement Branch anchored on an immutable valid Proof Artifact. */
  async function createBranch(input = {}, { initialTask = null, beforeCreate = null, plan = null, bindTaskInDigest = true } = {}) {
    assertOpen();
    check(isPlainObject(input), 'REFINEMENT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    await assertProjectNotSuperseded(projectId);
    const baseArtifactId = input.baseArtifactId;
    check(typeof baseArtifactId === 'string' && ARTIFACT_ID_RE.test(baseArtifactId),
      'REFINEMENT_INVALID_INPUT', 'Valid baseArtifactId is required');
    const name = cleanText(input.name, 160, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const objective = cleanText(input.objective, 4096, 'REFINEMENT_INVALID_INPUT', { required: true });
    const createdBy = cleanText(input.createdBy, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
    const orchestratorRole = input.orchestratorRole === 'main'
      ? 'main'
      : input.orchestratorRole === 'refiner'
        ? 'refiner'
        : (createdBy === 'main' ? 'main' : 'refiner');
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    // Serialize the final plan check and the first branch write with revocation, version changes and succession.
    const createLocked = fn => withProjectLock(projectId, plan ? () => runWithFactLock(projectId, fn) : fn);

    return idempotency.execute({
      scope: `refinement:branch:${projectId}`,
      key: idempotencyKey,
      // Ordinary start_refinement pins the task in its outer request; preserve its existing branch digest.
      payload: { projectId, baseArtifactId, name, objective, ...(initialTask && bindTaskInDigest ? { initialTask, createdBy } : {}) },
      reconcile: async () => withProjectLock(projectId, async () => {
        const idx = await readIndex(projectId);
        // Scan BOTH index.json AND actual branches/*.json directory on disk so a SIGKILL
        // between saveBranch() and saveIndex() still adopts the created branch & heals index.json!
        const candidateIds = new Set(Object.keys(idx.branches));
        const branchesDir = path.join(projectDir(projectId), 'branches');
        try {
          const entries = await fs.readdir(branchesDir);
          for (const entry of entries) {
            if (entry.endsWith('.json')) candidateIds.add(entry.slice(0, -5));
          }
        } catch (err) { if (err?.code !== 'ENOENT') throw err; }
        for (const bid of candidateIds) {
          if (!BRANCH_ID_RE.test(bid)) continue;
          let b = null;
          try {
            b = await readBranch(projectId, bid);
          } catch (err) {
            if (err?.code !== 'REFINEMENT_BRANCH_NOT_FOUND') throw err;
            continue;
          }
          if (b.idempotencyKey === idempotencyKey) {
            // R2: Healing write is strictly OUTSIDE read try/catch!
            // If saveIndex() fails (e.g. EIO), abort and propagate instead of falling through to duplicate creation.
            if (!idx.branches[b.branchId]) {
              idx.branches[b.branchId] = summarizeBranch(b);
              await saveIndex(projectId, idx);
            }
            return {
              branch: structuredClone(b),
              projectState: 'reconciled',
              allowedFactIds: computeBranchAllowedFactIds(b),
            };
          }
        }
        return null;
      }),
      run: async () => createLocked(async () => {
        assertOpen();
        const { artifact, projectState } = await assertRefinementEntryGate(projectId, baseArtifactId, plan);
        const idx = await readIndex(projectId);
        const branchId = makeBranchId();
        const now = new Date().toISOString();

        const branch = {
          schemaVersion: REFINEMENT_SCHEMA_VERSION,
          branchId,
          projectId,
          baseArtifactId,
          artifactFamilyId: artifact.artifactFamilyId,
          artifactKind: artifact.artifactKind,
          orchestratorRole,
          leadSession: null,
          name,
          objective,
          baseClosureFactIds: [...artifact.proofManifest.closureFactIds],
          baseRootFactIds: [...artifact.rootFactIds],
          importedFactIds: [],
          importedFactRecords: [],
          importedClosures: [],
          newFactIds: [],
          newFactRecords: [],
          proposedReplacements: [],
          localMemory: [],
          taskIds: [],
          status: 'open',
          ...(idempotencyKey ? { idempotencyKey } : {}),
          createdAt: now,
          updatedAt: now,
          createdBy,
        };

        // A keyed branch receipt cannot be rolled back independently of its task.
        // Validate the proposed task before committing either the authorization or the branch.
        if (initialTask) validateTaskScope(normalizeTask(initialTask).scope, artifact, branch);
        if (beforeCreate) await beforeCreate();
        await saveBranch(projectId, branch);
        idx.branches[branchId] = summarizeBranch(branch);
        await saveIndex(projectId, idx);

        return {
          branch: structuredClone(branch),
          projectState,
          allowedFactIds: computeBranchAllowedFactIds(branch),
        };
      }),
    });
  }

  async function listBranches({ projectId: rawProjectId, baseArtifactId = null, status = null, query = null, fields = null, limit = null, cursor = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    let items = Object.values(idx.branches);
    if (baseArtifactId) items = items.filter((b) => b.baseArtifactId === baseArtifactId);
    if (status) items = items.filter((b) => b.status === status);
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const page = queryListItems(items, {
      query,
      fields,
      limit,
      cursor,
      scope: JSON.stringify(['refinement:branches', projectId, baseArtifactId || '', status || '']),
    });
    return {
      projectId,
      activeTaskId: idx.activeTaskId,
      branches: structuredClone(page.items),
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    };
  }

  async function getBranch({ projectId: rawProjectId, branchId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const branch = await readBranch(projectId, branchId);
    return {
      branch: structuredClone(branch),
      allowedFactIds: computeBranchAllowedFactIds(branch),
    };
  }

  /** Bind a Home-visible Refiner lead session descriptor to an open refinement branch. */
  async function bindLeadSession({ projectId: rawProjectId, branchId, leadSession } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(isPlainObject(leadSession) && typeof leadSession.sessionId === 'string' && leadSession.sessionId.length > 0
      && typeof leadSession.sessionPath === 'string' && leadSession.sessionPath.length > 0,
      'REFINEMENT_INVALID_INPUT', 'Valid leadSession with sessionId and sessionPath is required');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      branch.leadSession = structuredClone(leadSession);
      await saveBranch(projectId, branch);
      idx.branches[branchId] = summarizeBranch(branch);
      await saveIndex(projectId, idx);
      return { branch: structuredClone(branch) };
    });
  }

  /**
   * Explicitly import verified fact(s) from the original Research Project into a Refinement Branch.
   * Automatically pulls their full transitive predecessor closure via Python Core proof_artifact_extract
   * so imported facts are mathematically closed and verified (unverified memory can NEVER be imported).
   */
  async function importProjectFacts(input = {}) {
    assertOpen();
    check(isPlainObject(input), 'REFINEMENT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    await assertProjectNotSuperseded(projectId);
    const branchId = input.branchId;
    const factIds = normalizeFactIdList(input.factIds, 'factIds', { required: true });
    const reason = cleanText(input.reason, 2048, 'REFINEMENT_INVALID_INPUT') || 'Explicit import from original project Fact Graph';
    const actor = cleanText(input.actor ?? input.importedBy, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required to import verified facts');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);

      // Extract full verified transitive closure for requested facts via Python Core.
      // Any missing, revoked, tampered, or cyclic fact is rejected deterministically by Core.
      const extracted = await invokeCore(projectId, 'proof_artifact_extract', {
        rootFactIds: factIds,
        artifactKind: 'independent_result',
        targetStatement: `Explicit branch import into ${branchId}`,
      });
      check(isPlainObject(extracted) && isPlainObject(extracted.proofManifest) && Array.isArray(extracted.facts),
        'REFINEMENT_CORE_INVALID', 'Invalid response from proof_artifact_extract during import');

      const existingAllowed = new Set(computeBranchAllowedFactIds(branch));
      const importedSet = new Set(branch.importedFactIds);
      const recordById = new Map((branch.importedFactRecords || []).map((f) => [f.factId, f]));
      const newlyAddedFactIds = [];

      for (const f of extracted.facts) {
        if (!existingAllowed.has(f.factId)) {
          newlyAddedFactIds.push(f.factId);
          existingAllowed.add(f.factId);
        }
        if (!branch.baseClosureFactIds.includes(f.factId) && !importedSet.has(f.factId)) {
          importedSet.add(f.factId);
          branch.importedFactIds.push(f.factId);
        }
        if (!recordById.has(f.factId)) {
          recordById.set(f.factId, f);
          branch.importedFactRecords.push(f);
        }
      }

      const now = new Date().toISOString();
      branch.importedClosures.push({
        requestedFactIds: factIds,
        closureFactIds: [...extracted.proofManifest.closureFactIds],
        newlyAddedFactIds,
        reason,
        actor,
        importedAt: now,
      });

      await saveBranch(projectId, branch);
      idx.branches[branchId] = summarizeBranch(branch);
      if (newlyAddedFactIds.length > 0) {
        const targetTaskId = (typeof input.taskId === 'string' && Object.hasOwn(idx.tasks, input.taskId))
          ? input.taskId
          : (idx.activeTaskId && idx.tasks[idx.activeTaskId]?.branchId === branchId ? idx.activeTaskId : null);
        if (targetTaskId) {
          const t = await readTask(projectId, targetTaskId);
          t.metrics.importedFactsCount = (t.metrics.importedFactsCount || 0) + newlyAddedFactIds.length;
          await saveTask(projectId, t);
        }
      }
      await saveIndex(projectId, idx);
      const nextAllowed = computeBranchAllowedFactIds(branch);
      emitScopeUpdate(projectId, branchId, nextAllowed);

      return {
        branchId,
        requestedFactIds: factIds,
        importedClosureFactIds: [...extracted.proofManifest.closureFactIds],
        newlyAddedFactIds,
        allowedFactIds: nextAllowed,
      };
    });
  }

  /** Record a newly Verifier-accepted Fact into the Refinement Branch (never mutates baseline Artifact or Canonical Pointer). */
  async function recordBranchFact({ projectId: rawProjectId, branchId, taskId = null, fact = null, factId = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    let resolvedFact = fact;
    if (!resolvedFact && typeof factId === 'string' && FACT_ID_RE.test(factId)) {
      const fetched = await invokeCore(projectId, 'fact_get', { fact_id: factId });
      const md = typeof fetched?.markdown === 'string' ? fetched.markdown : '';
      const stmtMatch = md.match(/##\s+Statement\s*\n([\s\S]*?)(?=\n##\s+|$)/i);
      const proofMatch = md.match(/##\s+Proof\s*\n([\s\S]*?)(?=\n##\s+|$)/i);
      resolvedFact = {
        factId,
        statement: stmtMatch ? stmtMatch[1].trim() : md.slice(0, 512),
        proof: proofMatch ? proofMatch[1].trim() : '',
        predecessors: Array.isArray(fetched?.predecessors) ? [...fetched.predecessors] : [],
        author: 'worker',
      };
    }
    check(isPlainObject(resolvedFact) && typeof resolvedFact.factId === 'string' && FACT_ID_RE.test(resolvedFact.factId),
      'REFINEMENT_INVALID_INPUT', 'Valid verified fact object with factId is required');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      if (!branch.newFactIds.includes(resolvedFact.factId)) {
        branch.newFactIds.push(resolvedFact.factId);
        branch.newFactRecords.push({
          factId: resolvedFact.factId,
          statement: String(resolvedFact.statement || ''),
          proof: String(resolvedFact.proof || ''),
          intuition: String(resolvedFact.intuition || ''),
          predecessors: Array.isArray(resolvedFact.predecessors) ? [...resolvedFact.predecessors] : [],
          author: String(resolvedFact.author || 'worker'),
          sha256: typeof resolvedFact.sha256 === 'string' ? resolvedFact.sha256 : null,
          recordedAt: new Date().toISOString(),
        });
      }
      await saveBranch(projectId, branch);
      idx.branches[branchId] = summarizeBranch(branch);
      if (taskId && Object.hasOwn(idx.tasks, taskId)) {
        const task = await readTask(projectId, taskId);
        task.metrics.newFactsAdded = (task.metrics.newFactsAdded || 0) + 1;
        task.metrics.verificationsRun = (task.metrics.verificationsRun || 0) + 1;
        await saveTask(projectId, task);
      }
      await saveIndex(projectId, idx);
      const nextAllowed = computeBranchAllowedFactIds(branch);
      emitScopeUpdate(projectId, branchId, nextAllowed);
      return {
        branchId,
        factId: resolvedFact.factId,
        newFactIds: [...branch.newFactIds],
        allowedFactIds: nextAllowed,
      };
    });
  }

  /** Append a note to branch-local isolated memory (never writes to original Goal Global Memory). */
  async function appendBranchMemory({ projectId: rawProjectId, branchId, kind = 'note', author = 'main', claim, evidence = '', detail = '' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const cleanClaim = cleanText(claim, 8192, 'REFINEMENT_INVALID_INPUT', { required: true });
    const cleanEvidence = cleanText(evidence || detail, 32768, 'REFINEMENT_INVALID_INPUT') || '';
    const cleanKind = cleanText(kind, 64, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'note';
    const cleanAuthor = cleanText(author, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';
    return withProjectLock(projectId, async () => {
      assertOpen();
      const branch = await readBranch(projectId, branchId);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      const entry = {
        id: makeMemoryId(),
        authority: REFINEMENT_MEMORY_AUTHORITY,
        kind: cleanKind,
        author: cleanAuthor,
        claim: cleanClaim,
        evidence: cleanEvidence,
        createdAt: new Date().toISOString(),
      };
      branch.localMemory.push(entry);
      await saveBranch(projectId, branch);
      return { branchId, entry };
    });
  }

  function normalizeTask(input) {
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

  function validateTaskScope(scope, artifact, branch) {
    if (scope.targetFactIds.length === 0) scope.targetFactIds = [...branch.baseRootFactIds];
    validateScopeConstraints(scope, {
      allowedFactIds: computeBranchAllowedFactIds(branch),
      predsByFactId: buildBranchPredsMap(artifact, branch),
    });
  }

  /** Create a Refinement Task on a Branch with full pre-start scope conflict detection. */
  async function createTask(input = {}) {
    assertOpen();
    check(isPlainObject(input), 'REFINEMENT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    await assertProjectNotSuperseded(projectId);
    const branchId = input.branchId;
    const { type, objective, createdBy, budget, autoReady, idempotencyKey, scope } = normalizeTask(input);
    return idempotency.execute({
      scope: `refinement:task:${projectId}:${branchId}`,
      key: idempotencyKey,
      payload: { projectId, branchId, type, objective, scope, budget, autoReady },
      reconcile: async () => withProjectLock(projectId, async () => {
        const idx = await readIndex(projectId);
        const branch = await readBranch(projectId, branchId);
        // Scan BOTH index.json AND actual tasks/*.json directory on disk so a SIGKILL
        // between saveTask() and saveBranch()/saveIndex() adopts the task & heals branch/index!
        const candidateIds = new Set(Object.keys(idx.tasks));
        const tasksDir = path.join(projectDir(projectId), 'tasks');
        try {
          const entries = await fs.readdir(tasksDir);
          for (const entry of entries) {
            if (entry.endsWith('.json')) candidateIds.add(entry.slice(0, -5));
          }
        } catch (err) { if (err?.code !== 'ENOENT') throw err; }
        for (const tid of candidateIds) {
          if (!TASK_ID_RE.test(tid)) continue;
          let t = null;
          try {
            t = await readTask(projectId, tid);
          } catch (err) {
            if (err?.code !== 'REFINEMENT_TASK_NOT_FOUND') throw err;
            continue;
          }
          if (t.branchId === branchId && t.idempotencyKey === idempotencyKey) {
            // R2: Healing writes are strictly OUTSIDE read try/catch!
            // If saveBranch()/saveIndex() fails (e.g. EIO), abort and propagate instead of duplicating task.
            let healed = false;
            if (!branch.taskIds.includes(t.taskId)) {
              branch.taskIds.push(t.taskId);
              await saveBranch(projectId, branch);
              healed = true;
            }
            if (!idx.tasks[t.taskId] || healed) {
              idx.branches[branchId] = summarizeBranch(branch);
              idx.tasks[t.taskId] = summarizeTask(t);
              await saveIndex(projectId, idx);
            }
            return {
              task: structuredClone(t),
              effectiveScope: buildEffectiveCoreScope(branch, t),
            };
          }
        }
        return null;
      }),
      run: async () => withProjectLock(projectId, async () => {
        assertOpen();
        const idx = await readIndex(projectId);
        const branch = await readBranch(projectId, branchId);
        check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
        check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
          `Refinement branch ${branchId} is frozen due to reported original-proof error (${branch.errorFreeze?.status}); resolve review before creating new tasks.`,
          { errorFreeze: branch.errorFreeze });
        const { artifact } = await assertRefinementEntryGate(projectId, branch.baseArtifactId);

        validateTaskScope(scope, artifact, branch);

        const taskId = makeTaskId();
        const now = new Date().toISOString();
        const initialStatus = autoReady ? 'ready' : 'draft';
        const task = {
          schemaVersion: REFINEMENT_SCHEMA_VERSION,
          taskId,
          branchId,
          projectId,
          baseArtifactId: branch.baseArtifactId,
          type,
          objective,
          scope,
          budget,
          status: initialStatus,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          statusHistory: [
            { from: null, to: 'draft', reason: 'Task created', actor: createdBy, at: now },
            ...(autoReady ? [{ from: 'draft', to: 'ready', reason: 'Scope validated', actor: createdBy, at: now }] : []),
          ],
          metrics: {
            factsRead: 0,
            newFactsAdded: 0,
            verificationsRun: 0,
            importedFactsCount: branch.importedFactIds.length,
            startedAt: null,
            finishedAt: null,
            elapsedMs: 0,
          },
          result: null,
          handoff: null,
          activeWorkerRuns: [],
          activeWorkerRun: null,
          createdAt: now,
          updatedAt: now,
          createdBy,
        };

        await saveTask(projectId, task);
        branch.taskIds.push(taskId);
        await saveBranch(projectId, branch);
        idx.branches[branchId] = summarizeBranch(branch);
        idx.tasks[taskId] = summarizeTask(task);
        await saveIndex(projectId, idx);

        return {
          task: structuredClone(task),
          effectiveScope: buildEffectiveCoreScope(branch, task),
        };
      }),
    });
  }

  function buildEffectiveCoreScope(branch, task) {
    const allowedFactIds = computeBranchAllowedFactIds(branch);
    const forbiddenFactIds = task?.scope?.forbidFactIds ? [...task.scope.forbidFactIds] : [];
    const forbiddenSet = new Set(forbiddenFactIds);
    // Allowed for reading/citation excludes forbidden facts at submission boundary
    return {
      branchId: branch.branchId,
      taskId: task?.taskId ?? null,
      allowedFactIds,
      permittedPremiseFactIds: allowedFactIds.filter((id) => !forbiddenSet.has(id)),
      forbiddenFactIds,
      startFactIds: task?.scope?.startFactIds ? [...task.scope.startFactIds] : [],
      targetFactIds: task?.scope?.targetFactIds ? [...task.scope.targetFactIds] : [...branch.baseRootFactIds],
      preserveFactIds: task?.scope?.preserveFactIds ? [...task.scope.preserveFactIds] : [],
    };
  }

  /** Transition a Refinement Task cleanly through the validated state machine. */
  async function transitionTask({ projectId: rawProjectId, taskId, toStatus, reason = null, actor = 'user', result = undefined, handoff = undefined } = {}, failedWake = null) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(REFINEMENT_TASK_STATUSES.includes(toStatus), 'REFINEMENT_INVALID_INPUT', `Invalid target status: ${String(toStatus)}`);
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT');
    const cleanHandoff = handoff === undefined ? undefined : cleanText(handoff, 32768, 'REFINEMENT_INVALID_INPUT');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const task = await readTask(projectId, taskId);
      const branch = await readBranch(projectId, task.branchId);
      const fromStatus = task.status;
      const snapshot = () => ({
        task: structuredClone(task),
        branchStatus: branch.status,
        activeTaskId: idx.activeTaskId,
        effectiveScope: buildEffectiveCoreScope(branch, task),
      });

      if (failedWake) {
        // L1 reads update telemetry even when worker admission is later denied.
        const progress = t => canonicalJson({ ...t, updatedAt: undefined, metrics: { ...t.metrics, factsRead: undefined } });
        // Only a current wake may register a deferred pause on a pending worker start.
        if (fromStatus !== 'running' || idx.activeTaskId !== taskId
          || progress(task) !== progress(failedWake.task) || failedWake.workerBusy()) return snapshot();
      }

      const allowedNext = ALLOWED_TRANSITIONS[fromStatus];
      check(allowedNext && allowedNext.has(toStatus), 'REFINEMENT_INVALID_TRANSITION',
        `Cannot transition refinement task ${taskId} from "${fromStatus}" to "${toStatus}"`,
        { from: fromStatus, to: toStatus });

      // Both 'merged' and 'saved_alternative' publish a Proof Artifact and require explicit user confirmation
      // via applyUserDecision({ decision, confirmed: true, expectedReviewId }) — never allow raw transition bypasses!
      check(toStatus !== 'merged' && toStatus !== 'saved_alternative', 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL',
        `Direct transition to "${toStatus}" is blocked; publish via applyUserDecision with confirmed: true and expectedReviewId.`);

      // Entering active execution ('running' or 'validating') enforces entry gate + V1 concurrency cap + scope validation!
      if (ACTIVE_REFINEMENT_STATUSES.has(toStatus)) {
        check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
          `Refinement branch ${branch.branchId} is frozen due to reported original-proof error (${branch.errorFreeze?.status}); resolve review before running tasks.`,
          { errorFreeze: branch.errorFreeze });
        const { artifact } = await assertRefinementEntryGate(projectId, branch.baseArtifactId);
        const otherActive = Object.values(idx.tasks).filter(
          (t) => t.taskId !== taskId && ACTIVE_REFINEMENT_STATUSES.has(t.status),
        );
        check(otherActive.length < MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT, 'REFINEMENT_CONCURRENCY_LIMIT',
          `Project ${projectId} already has an active refinement task (${otherActive[0]?.taskId}); V1 allows at most ${MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT} concurrent running task per project.`,
          { activeTaskId: otherActive[0]?.taskId });
        validateScopeConstraints(task.scope, {
          allowedFactIds: computeBranchAllowedFactIds(branch),
          predsByFactId: buildBranchPredsMap(artifact, branch),
        });
      }

      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      task.status = toStatus;
      task.statusHistory.push({
        from: fromStatus,
        to: toStatus,
        reason: cleanReason || `Transition ${fromStatus} -> ${toStatus}`,
        actor: cleanActor,
        at: nowIso,
      });

      if (toStatus === 'running' && !task.metrics.startedAt) {
        task.metrics.startedAt = nowMs;
      }
      if (TERMINAL_REFINEMENT_STATUSES.has(toStatus) || toStatus === 'review_ready' || toStatus === 'failed') {
        task.metrics.finishedAt = nowMs;
        if (task.metrics.startedAt) {
          task.metrics.elapsedMs = Math.max(0, nowMs - task.metrics.startedAt);
        }
      }
      if (result !== undefined) {
        check(result === null || isPlainObject(result), 'REFINEMENT_INVALID_INPUT', 'result must be an object or null');
        task.result = result === null ? null : structuredClone(result);
      }
      if (cleanHandoff !== undefined) {
        task.handoff = cleanHandoff;
      }

      if (ACTIVE_REFINEMENT_STATUSES.has(toStatus)) {
        idx.activeTaskId = taskId;
      } else if (idx.activeTaskId === taskId) {
        idx.activeTaskId = null;
      }

      if (toStatus === 'merged') branch.status = 'merged';
      else if (toStatus === 'abandoned' && branch.status === 'open') {
        // Branch stays open if other non-abandoned tasks remain, else mark abandoned
        const otherLive = branch.taskIds.some((tid) => tid !== taskId && !TERMINAL_REFINEMENT_STATUSES.has(idx.tasks[tid]?.status));
        if (!otherLive) branch.status = 'abandoned';
      }

      let discoveryReview = null;
      if (toStatus === 'abandoned' && (task.candidateReview || (branch.newFactIds && branch.newFactIds.length > 0))) {
        discoveryReview = await persistDiscoveryReview({
          projectId,
          branch,
          task,
          decision: 'abandoned',
          publishedArtifact: null,
          idx,
        });
      }

      await saveTask(projectId, task);
      await saveBranch(projectId, branch);
      idx.branches[branch.branchId] = summarizeBranch(branch);
      idx.tasks[taskId] = summarizeTask(task);
      await saveIndex(projectId, idx);

      return {
        ...snapshot(),
        ...(discoveryReview ? { discoveryReview: structuredClone(discoveryReview) } : {}),
      };
    });
  }

  async function listTasks({ projectId: rawProjectId, branchId = null, status = null, query = null, fields = null, limit = null, cursor = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    let items = Object.values(idx.tasks);
    if (branchId) items = items.filter((t) => t.branchId === branchId);
    if (status) items = items.filter((t) => t.status === status);
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const page = queryListItems(items, {
      query,
      fields,
      limit,
      cursor,
      scope: JSON.stringify(['refinement:tasks', projectId, branchId || '', status || '']),
    });
    return {
      projectId,
      activeTaskId: idx.activeTaskId,
      tasks: structuredClone(page.items),
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    };
  }

  async function getTask({ projectId: rawProjectId, taskId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const task = await readTask(projectId, taskId);
    const branch = await readBranch(projectId, task.branchId);
    return {
      task: structuredClone(task),
      branch: summarizeBranch(branch),
      effectiveScope: buildEffectiveCoreScope(branch, task),
    };
  }

  /**
   * Read layered local context (L0-L4) for a Refinement Branch/Task without loading full project noise.
   * - L0: Objective, original problem assumptions, target statement, scope constraints
   * - L1: Direct predecessors of targetFactIds & downstream interface (statements + IDs only, no proof bodies)
   * - L2: Full proof bodies of local subgraph (Start..Target + newly added branch facts)
   * - L3: Extended closure facts + branch-local isolated memory + prior handoffs
   * - L4: On-demand read-only search in original Research Project (facts or non-canonical memory)
   */
  async function readContextLayer({ projectId: rawProjectId, branchId, taskId = null, level = 'L0', query = null, limit = 10, searchKind = 'facts' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const normLevel = String(level || 'L0').toUpperCase();
    check(['L0', 'L1', 'L2', 'L3', 'L4'].includes(normLevel),
      'REFINEMENT_INVALID_INPUT', 'level must be L0, L1, L2, L3, or L4');

    const branch = await readBranch(projectId, branchId);
    const task = taskId ? await readTask(projectId, taskId) : null;
    if (task) check(task.branchId === branchId, 'REFINEMENT_INVALID_INPUT', 'taskId does not belong to branchId');

    const { artifact } = await proofArtifacts.get({
      projectId,
      artifactId: branch.baseArtifactId,
      refreshValidity: false,
    });
    const factsById = buildBranchFactsMap(artifact, branch);
    const predsByFactId = buildBranchPredsMap(artifact, branch);
    const targetIds = task?.scope?.targetFactIds?.length ? task.scope.targetFactIds : branch.baseRootFactIds;
    const startIds = task?.scope?.startFactIds || [];
    const forbidSet = new Set(task?.scope?.forbidFactIds || []);

    const recordReadCount = async (count) => {
      if (!task || count <= 0) return;
      if (typeof resolveProjectState === 'function') {
        const info = await resolveProjectState(projectId).catch(() => null);
        if (info?.isSuperseded === true) return;
      }
      await withProjectLock(projectId, async () => {
        const fresh = await readTask(projectId, task.taskId);
        fresh.metrics.factsRead = (fresh.metrics.factsRead || 0) + count;
        await saveTask(projectId, fresh);
      }).catch(() => {});
    };

    if (normLevel === 'L0') {
      return {
        level: 'L0',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        baseArtifactId: branch.baseArtifactId,
        targetStatement: artifact.targetStatement,
        objective: task?.objective || branch.objective,
        taskType: task?.type || null,
        problemText: artifact.problemText || null,
        definitions: artifact.definitions || {},
        scope: task?.scope || {
          startFactIds: [],
          targetFactIds: [...branch.baseRootFactIds],
          preserveFactIds: [],
          allowFactIds: [],
          forbidFactIds: [],
          preferredMethods: [],
          excludedMethods: [],
        },
        closureStats: {
          baseFactCount: branch.baseClosureFactIds.length,
          importedFactCount: branch.importedFactIds.length,
          newFactCount: branch.newFactIds.length,
          maxDepth: artifact.proofManifest?.maxDepth ?? 0,
        },
      };
    }

    if (normLevel === 'L1') {
      const targetFacts = [];
      const directPredIds = new Set();
      const downstreamInterface = [];
      const targetSet = new Set(targetIds);

      for (const tid of targetIds) {
        const f = factsById.get(tid);
        if (f) {
          targetFacts.push({ factId: f.factId, statement: f.statement, predecessors: f.predecessors || [], depth: f.depth ?? 0 });
          for (const p of f.predecessors || []) directPredIds.add(p);
        }
      }
      // Find any closure facts that directly cite any targetFactId (downstream interface!)
      for (const f of factsById.values()) {
        if (targetSet.has(f.factId)) continue;
        const usedTargets = (f.predecessors || []).filter((p) => targetSet.has(p));
        if (usedTargets.length > 0) {
          downstreamInterface.push({
            factId: f.factId,
            statement: f.statement,
            usesTargetFactIds: usedTargets,
          });
        }
      }
      const directPredecessors = [...directPredIds].map((pid) => {
        const f = factsById.get(pid);
        return f ? { factId: f.factId, statement: f.statement, predecessors: f.predecessors || [], forbidden: forbidSet.has(pid) } : { factId: pid, missing: true };
      });
      await recordReadCount(targetFacts.length + directPredecessors.length + downstreamInterface.length);
      return {
        level: 'L1',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        targetFacts,
        directPredecessors,
        downstreamInterface,
      };
    }

    if (normLevel === 'L2') {
      // Local subgraph between Start (if specified) and Target, plus branch new facts.
      const targetAncestors = collectAncestors(targetIds, predsByFactId);
      const startAncestors = startIds.length ? collectAncestors(startIds, predsByFactId) : new Set();
      const localIds = new Set([...targetIds, ...startIds, ...branch.newFactIds]);
      for (const id of targetAncestors) {
        if (startIds.length === 0 || !startAncestors.has(id)) localIds.add(id);
      }
      const localFacts = [...localIds]
        .filter((id) => factsById.has(id))
        .map((id) => {
          const f = factsById.get(id);
          return {
            factId: f.factId,
            statement: f.statement,
            proof: f.proof || '',
            predecessors: f.predecessors || [],
            forbidden: forbidSet.has(id),
            isNewInBranch: branch.newFactIds.includes(id),
          };
        });
      await recordReadCount(localFacts.length);
      return {
        level: 'L2',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        facts: localFacts,
      };
    }

    if (normLevel === 'L3') {
      const allClosureFacts = [...factsById.values()].map((f) => ({
        factId: f.factId,
        statement: f.statement,
        proof: f.proof || '',
        predecessors: f.predecessors || [],
        depth: f.depth ?? 0,
        forbidden: forbidSet.has(f.factId),
        origin: branch.newFactIds.includes(f.factId)
          ? 'branch-new'
          : branch.importedFactIds.includes(f.factId)
            ? 'imported'
            : 'baseline-closure',
      }));
      const priorHandoffs = [];
      for (const tid of branch.taskIds) {
        try {
          const t = await readTask(projectId, tid);
          if (t.handoff) priorHandoffs.push({ taskId: t.taskId, status: t.status, handoff: t.handoff, updatedAt: t.updatedAt });
        } catch { /* ignore unreadable task */ }
      }
      await recordReadCount(allClosureFacts.length);
      return {
        level: 'L3',
        projectId,
        branchId,
        taskId: task?.taskId ?? null,
        facts: allClosureFacts,
        localMemory: structuredClone(branch.localMemory || []),
        importedClosures: structuredClone(branch.importedClosures || []),
        priorHandoffs,
      };
    }

    // L4: On-demand read-only lookup into the original Research Project (facts or non-canonical memory).
    const cleanQuery = cleanText(query, 512, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const boundedLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 50 ? limit : 10;
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is unavailable for L4 lookup');
    check(['facts', 'memory'].includes(searchKind), 'REFINEMENT_INVALID_INPUT', 'searchKind must be "facts" or "memory"');

    if (searchKind === 'facts') {
      const raw = await invokeCore(projectId, 'fact_search', { query: cleanQuery, limit: boundedLimit });
      const allowedSet = new Set(computeBranchAllowedFactIds(branch));
      const results = (Array.isArray(raw?.results) ? raw.results : Array.isArray(raw) ? raw : []).map((item) => ({
        ...item,
        inBranchScope: allowedSet.has(item.fact_id || item.factId),
      }));
      return {
        level: 'L4',
        authority: ORIGINAL_PROJECT_READONLY_AUTHORITY,
        warning: 'Read-only original project search. Facts with inBranchScope=false MUST be explicitly imported via importProjectFacts before citing as predecessors.',
        projectId,
        branchId,
        searchKind: 'facts',
        query: cleanQuery,
        results,
      };
    }

    const rawMem = await invokeCore(projectId, 'gm_search', { query: cleanQuery, limit_per_kind: Math.min(boundedLimit, 10) });
    return {
      level: 'L4',
      authority: 'original-project-non-canonical-memory',
      warning: 'Non-canonical original project research memory. NEVER cite unverified memory entries as mathematical premises.',
      projectId,
      branchId,
      searchKind: 'memory',
      query: cleanQuery,
      results: rawMem,
    };
  }

  /** Attach a launched Worker run to a running Refinement Task (for stop/status tracking). */
  async function attachWorkerRun({ projectId: rawProjectId, taskId, workerId, runId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(typeof workerId === 'string' && workerId.trim().length > 0, 'REFINEMENT_INVALID_INPUT', 'workerId required');
    check(typeof runId === 'string' && runId.trim().length > 0, 'REFINEMENT_INVALID_INPUT', 'runId required');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const task = await readTask(projectId, taskId);
      const ref = { workerId: workerId.trim(), runId: runId.trim() };
      const existing = task.activeWorkerRuns.find(run => run.runId === ref.runId);
      check(!existing || existing.workerId === ref.workerId, 'REFINEMENT_WORKER_MISMATCH');
      if (existing || task.lastWorkerExit?.runId === ref.runId) return { task: structuredClone(task) };
      setRefinementWorkerRuns(task, [...task.activeWorkerRuns, { ...ref, startedAt: new Date().toISOString() }]);
      task.metrics.workerRuns = (task.metrics.workerRuns || 0) + 1;
      await saveTask(projectId, task);
      return { task: structuredClone(task) };
    });
  }

  /** Record a Worker handoff on a Refinement Task without touching the original Goal. */
  async function recordTaskHandoff({ projectId: rawProjectId, taskId, handoff, settled = false } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(isPlainObject(handoff), 'REFINEMENT_INVALID_INPUT', 'handoff must be an object');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const task = await readTask(projectId, taskId);
      const summary = typeof handoff.summary === 'string' ? handoff.summary.trim() : '';
      const status = typeof handoff.status === 'string' ? handoff.status.trim() : 'completed';
      const factIds = Array.isArray(handoff.factIds) ? handoff.factIds.filter((f) => typeof f === 'string' && FACT_ID_RE.test(f)) : [];
      task.lastWorkerHandoff = {
        status,
        factIds,
        summary,
        runId: typeof handoff.runId === 'string' ? handoff.runId : null,
        workerId: typeof handoff.workerId === 'string' ? handoff.workerId : null,
        at: new Date().toISOString(),
      };
      if (summary) task.handoff = summary;
      if (settled) releaseWorkerRun(task, handoff.runId, handoff.workerId);
      await saveTask(projectId, task);
      return { task: structuredClone(task) };
    });
  }

  /** Record a Worker run exit on a Refinement Task without touching the original Goal. */
  async function recordWorkerExit({ projectId: rawProjectId, taskId, state, runId = null, workerId = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    return withProjectLock(projectId, async () => {
      assertOpen();
      const task = await readTask(projectId, taskId);
      task.lastWorkerExit = {
        state: typeof state === 'string' ? state : 'unknown',
        runId: typeof runId === 'string' ? runId : null,
        workerId: typeof workerId === 'string' ? workerId : null,
        at: new Date().toISOString(),
      };
      releaseWorkerRun(task, runId, workerId);
      await saveTask(projectId, task);
      return { task: structuredClone(task) };
    });
  }

  function mapCoreExtractError(err, { forMerge = false } = {}) {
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

  function buildImportedEdges(branch) {
    const edges = [];
    for (const f of branch.importedFactRecords || []) {
      for (const p of f.predecessors || []) {
        edges.push({ from: f.factId, to: p });
      }
    }
    for (const f of branch.newFactRecords || []) {
      for (const p of f.predecessors || []) {
        edges.push({ from: f.factId, to: p });
      }
    }
    return edges;
  }

  /**
   * Lineage-aware baseline conflict detection (Phase 3A):
   * - goal_proof: checks project Canonical Pointer (when canonical is goal_proof) and fam-goal-proof current head.
   * - independent_result: checks ONLY its own artifactFamilyId current head (never falsely collides with goal_proof or sibling families!).
   */
  async function checkLineageBaseline(projectId, baseArtifact) {
    const listed = await proofArtifacts.list({ projectId, refreshValidity: false });
    const family = listed.families?.[baseArtifact.artifactFamilyId] || null;
    const familyHeadId = family?.currentArtifactId ?? null;
    const canonicalId = listed.canonicalArtifactId ?? null;

    if (baseArtifact.artifactKind === 'goal_proof') {
      const canonicalSummary = canonicalId ? (listed.artifacts || []).find((a) => a.artifactId === canonicalId) : null;
      const goalCanonicalMoved = Boolean(canonicalSummary && canonicalSummary.artifactKind === 'goal_proof' && canonicalId !== baseArtifact.artifactId);
      const goalFamilyMoved = Boolean(familyHeadId && familyHeadId !== baseArtifact.artifactId);
      if (goalCanonicalMoved || goalFamilyMoved) {
        throw fail(
          'REFINEMENT_BASELINE_CONFLICT',
          `Goal proof baseline ${baseArtifact.artifactId} is behind current head (${goalCanonicalMoved ? canonicalId : familyHeadId}). Recheck diff or save as an alternative instead of silent overwrite.`,
          {
            artifactKind: 'goal_proof',
            artifactFamilyId: baseArtifact.artifactFamilyId,
            baseArtifactId: baseArtifact.artifactId,
            currentHeadId: goalCanonicalMoved ? canonicalId : familyHeadId,
            canonicalArtifactId: canonicalId,
            suggestedActions: ['recheck', 'save_alternative'],
          },
        );
      }
      return {
        artifactFamilyId: baseArtifact.artifactFamilyId,
        expectedFamilyHeadId: familyHeadId,
        expectedCanonicalArtifactId: canonicalId,
      };
    }

    // independent_result: compare strictly against its OWN artifactFamilyId current head
    if (familyHeadId && familyHeadId !== baseArtifact.artifactId) {
      throw fail(
        'REFINEMENT_BASELINE_CONFLICT',
        `Independent result family ${baseArtifact.artifactFamilyId} head moved to ${familyHeadId} (branch based on ${baseArtifact.artifactId}). Recheck diff or save as an alternative.`,
        {
          artifactKind: 'independent_result',
          artifactFamilyId: baseArtifact.artifactFamilyId,
          baseArtifactId: baseArtifact.artifactId,
          currentHeadId: familyHeadId,
          canonicalArtifactId: canonicalId,
          suggestedActions: ['recheck', 'save_alternative'],
        },
      );
    }
    return {
      artifactFamilyId: baseArtifact.artifactFamilyId,
      expectedFamilyHeadId: familyHeadId,
      expectedCanonicalArtifactId: undefined,
    };
  }

  /**
   * Phase 3A: Report a potential substantive mathematical error in the original proof.
   * Immediately freezes merge operations on this branch and any other open branches
   * whose baseline closure depends on any suspect fact, until independent review resolves it.
   */
  async function reportOriginalProofError({ projectId: rawProjectId, branchId, factIds, reason, evidence = '', actor = 'main' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const suspectFactIds = normalizeFactIdList(factIds, 'factIds', { required: true });
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT', { required: true });
    const cleanEvidence = cleanText(evidence, 16384, 'REFINEMENT_INVALID_INPUT') || '';
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const primaryBranch = await readBranch(projectId, branchId);
      const now = new Date().toISOString();
      const freezeRecord = {
        frozen: true,
        status: 'pending_review',
        suspectFactIds,
        reason: cleanReason,
        evidence: cleanEvidence,
        reportedBy: cleanActor,
        reportedAt: now,
        resolution: null,
      };

      const frozenBranchIds = [];
      const suspectSet = new Set(suspectFactIds);
      for (const bid of Object.keys(idx.branches)) {
        const b = bid === branchId ? primaryBranch : await readBranch(projectId, bid);
        const affected = bid === branchId || (b.status === 'open' && computeBranchAllowedFactIds(b).some((fid) => suspectSet.has(fid)));
        if (affected) {
          b.errorFreeze = structuredClone(freezeRecord);
          await saveBranch(projectId, b);
          idx.branches[bid] = summarizeBranch(b);
          frozenBranchIds.push(bid);
        }
      }
      await saveIndex(projectId, idx);
      return {
        projectId,
        branchId,
        frozenBranchIds,
        errorFreeze: structuredClone(freezeRecord),
      };
    });
  }

  /**
   * Phase 3A: Resolve an active original-proof error freeze after independent mathematical review.
   * - outcome: 'no_error' -> clears freeze and resumes refinement.
   * - outcome: 'confirmed_error' (requires confirmRevoke: true) -> revokes suspect facts via Core fact_revoke
   *   and refreshes live validity across project Proof Artifacts (never hides mathematical invalidity).
   */
  async function resolveOriginalProofError({ projectId: rawProjectId, branchId, outcome, reason = null, confirmRevoke = false, actor = 'user' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(['no_error', 'confirmed_error'].includes(outcome),
      'REFINEMENT_INVALID_INPUT', 'outcome must be "no_error" or "confirmed_error"');
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT') || (outcome === 'no_error' ? 'Independent review found no error' : 'Independent review confirmed mathematical error');
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      check(branch.errorFreeze?.frozen === true && branch.errorFreeze?.status === 'pending_review',
        'REFINEMENT_NOT_FROZEN', `Branch ${branchId} does not have a pending original-proof error freeze`);

      const suspectFactIds = [...(branch.errorFreeze.suspectFactIds || [])];
      const now = new Date().toISOString();

      if (outcome === 'no_error') {
        const suspectSet = new Set(suspectFactIds);
        const unfrozenBranchIds = [];
        for (const bid of Object.keys(idx.branches)) {
          const b = bid === branchId ? branch : await readBranch(projectId, bid);
          if (b.errorFreeze?.frozen && (bid === branchId || (b.errorFreeze.suspectFactIds || []).some((f) => suspectSet.has(f)))) {
            b.errorFreeze = {
              ...b.errorFreeze,
              frozen: false,
              status: 'cleared',
              resolution: { outcome: 'no_error', reason: cleanReason, actor: cleanActor, resolvedAt: now },
            };
            await saveBranch(projectId, b);
            idx.branches[bid] = summarizeBranch(b);
            unfrozenBranchIds.push(bid);
          }
        }
        await saveIndex(projectId, idx);
        return { projectId, branchId, outcome: 'no_error', unfrozenBranchIds, errorFreeze: structuredClone(branch.errorFreeze) };
      }

      // confirmed_error -> require explicit confirmation and execute Core fact_revoke
      check(confirmRevoke === true, 'REFINEMENT_CONFIRMATION_REQUIRED',
        'confirmRevoke: true is required to revoke confirmed erroneous facts');
      check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required for fact_revoke');

      const revokedSet = new Set();
      await runWithFactLock(projectId, async () => {
        for (const fid of suspectFactIds) {
          try {
            const res = await invokeCore(projectId, 'fact_revoke', { fact_id: fid, reason: cleanReason });
            for (const r of res?.revoked || [fid]) revokedSet.add(r);
          } catch (err) {
            const code = err?.coreError?.code || err?.coreCode || err?.cause?.coreError?.code || err?.code;
            if (code === 'revoked') {
              revokedSet.add(fid);
            } else {
              throw err;
            }
          }
        }
      });
      const revokedFactIds = [...revokedSet];

      // Mark ONLY branches actually affected by the confirmed revocation (never terminate unrelated pending_review branches!)
      for (const bid of Object.keys(idx.branches)) {
        const b = bid === branchId ? branch : await readBranch(projectId, bid);
        const overlapsRevoked = bid === branchId
          || computeBranchAllowedFactIds(b).some((f) => revokedSet.has(f))
          || (b.errorFreeze?.suspectFactIds || []).some((f) => revokedSet.has(f));
        if (overlapsRevoked) {
          b.errorFreeze = {
            ...(b.errorFreeze || { suspectFactIds }),
            frozen: true,
            status: 'revoked',
            resolution: { outcome: 'confirmed_error', reason: cleanReason, actor: cleanActor, revokedFactIds, resolvedAt: now },
          };
          await saveBranch(projectId, b);
          idx.branches[bid] = summarizeBranch(b);
        }
      }
      await saveIndex(projectId, idx);

      // Re-evaluate live validity across project Proof Artifacts so invalidation propagates immediately
      const refreshed = await proofArtifacts.list({ projectId, refreshValidity: true });
      const affectedArtifacts = (refreshed.artifacts || [])
        .filter((a) => a.currentValidity?.status === 'invalid')
        .map((a) => ({
          artifactId: a.artifactId,
          artifactFamilyId: a.artifactFamilyId,
          artifactKind: a.artifactKind,
          isCanonical: a.isCanonical,
          revokedFactIds: a.currentValidity?.revokedFactIds || [],
        }));

      // Phase 4C: Broadcast revocation downstream (e.g. bound Paper Studio papers) without blocking error resolution!
      let downstreamBroadcast = null;
      if (typeof onFactsRevoked === 'function') {
        try {
          downstreamBroadcast = await onFactsRevoked({
            projectId,
            revokedFactIds,
            reason: cleanReason,
            actor: cleanActor,
            affectedArtifacts,
          });
        } catch {
          downstreamBroadcast = null;
        }
      }

      return {
        projectId,
        branchId,
        outcome: 'confirmed_error',
        revokedFactIds,
        affectedArtifacts,
        ...(downstreamBroadcast ? { downstreamBroadcast } : {}),
        errorFreeze: structuredClone(branch.errorFreeze),
      };
    });
  }

  /**
   * Phase 3A + 3B: Validate candidate proof closure Cl_{V1}(R_{V1}), run all 6 pre-merge
   * mathematical safety checks, compute deterministic Proof Diff & natural Prune Preview,
   * and transition the Refinement Task to review_ready for explicit user decision.
   */
  async function prepareCandidateReview({
    projectId: rawProjectId,
    branchId,
    taskId,
    candidateRootFactIds,
    targetStatement = null,
    replacementMap = [],
    commentary = null,
    title = null,
    description = null,
    concludingFactId = null,
    scheduleCoverage = null,
    actor = 'main',
  } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const rootFactIds = normalizeFactIdList(candidateRootFactIds, 'candidateRootFactIds', { required: true });
    const normalizedReplacements = normalizeReplacementMap(replacementMap);
    const cleanCommentary = cleanText(commentary, 16384, 'REFINEMENT_INVALID_INPUT');
    const cleanTitle = cleanText(title, 200, 'REFINEMENT_INVALID_INPUT', { singleLine: true });
    const cleanDesc = cleanText(description, 4096, 'REFINEMENT_INVALID_INPUT');
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required to validate candidate closure');

    const key = ticketKey(projectId, branchId, taskId);
    async function prepareLocked(verified = null) {
      assertOpen();
      const idx = await readIndex(projectId);
      const branch = await readBranch(projectId, branchId);
      const task = await readTask(projectId, taskId);
      check(task.branchId === branchId, 'REFINEMENT_INVALID_INPUT', 'taskId does not belong to branchId');
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
        `Refinement branch ${branchId} is frozen due to reported original-proof error (${branch.errorFreeze?.status}); resolve review before preparing merge.`,
        { errorFreeze: branch.errorFreeze });
      check(['ready', 'running', 'paused', 'validating', 'review_ready'].includes(task.status),
        'REFINEMENT_INVALID_TRANSITION', `Cannot prepare candidate review from task status "${task.status}"`);

      // 1. Entry gate & baseline validity check
      const { artifact: baseArtifact } = await assertRefinementEntryGate(projectId, branch.baseArtifactId);

      // 2. Lineage-aware baseline conflict check (goal_proof vs independent_result families)
      const lineage = await checkLineageBaseline(projectId, baseArtifact);

      // 3. Deterministic Core closure extraction for Cl_{V1}(R_{V1})
      const effectiveTargetStatement = cleanText(targetStatement, 32768, 'REFINEMENT_INVALID_INPUT')
        || baseArtifact.targetStatement;
      let candidateExtracted;
      try {
        candidateExtracted = await invokeCore(projectId, 'proof_artifact_extract', {
          rootFactIds,
          artifactKind: baseArtifact.artifactKind,
          targetStatement: effectiveTargetStatement,
        });
      } catch (err) {
        throw mapCoreExtractError(err);
      }

      // 4. Full Phase 3A safety validation (scope, transitive Forbid, Preserve, replacementMap, full union-graph cycles)
      const validation = validateCandidateClosure({
        baseArtifact,
        candidateExtracted,
        allowedFactIds: computeBranchAllowedFactIds(branch),
        importedEdges: buildImportedEdges(branch),
        scope: task.scope,
        replacementMap: normalizedReplacements,
      });

      // 4b. Wave 1B: Shared Merge Preflight BEFORE entering review_ready (same Goal coverage gate as final merge!).
      // Final merge inside applyUserDecision('merge_promote') STILL re-runs the full check under lock — never weakened!
      let mergePreflight = null;
      if (typeof proofArtifacts.preflightMergeCoverage === 'function') {
        mergePreflight = await proofArtifacts.preflightMergeCoverage({
          projectId,
          baseArtifactId: baseArtifact.artifactId,
          rootFactIds,
          closureFactIds: candidateExtracted.proofManifest?.closureFactIds || [],
          facts: candidateExtracted.facts || [],
          targetStatement: effectiveTargetStatement,
          concludingFactId,
          verifierCoverageAttestation: verified?.attestation,
          allowVerification: !verified && typeof verifyGoalCoverage === 'function',
        });
      }
      const needsVerification = mergePreflight?.needsVerification;
      let coverageVerification;
      if (needsVerification || verified) {
        const stamp = computeReviewDigest({ task, branch, lineage, baseContentHash: baseArtifact.contentHash,
          candidateContentHash: candidateExtracted.contentHash, effectiveTargetStatement, rootFactIds,
          concludingFactId: mergePreflight.concludingFactId, normalizedReplacements, cleanTitle, cleanDesc, cleanCommentary });
        if (needsVerification) return { stamp, baseArtifact, candidateExtracted, needsVerification };
        check(verified.stamp === stamp && mergePreflight.coverageEvidence?.basis === 'verifier_coverage_attestation',
          'REFINEMENT_REVIEW_STALE', 'Task, branch, review or proof changed during coverage verification. Refresh and resubmit.');
        coverageVerification = { ...verified.attestation, summary: verified.summary };
      }

      // 5. Phase 3B deterministic Proof Diff & Natural Prune Preview
      const diff = computeProofDiff({
        baseArtifact,
        candidateExtracted,
        replacementMap: validation.replacementMap,
        scope: task.scope,
        commentary: cleanCommentary,
      });

      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const reviewId = makeReviewId();
      const resolvedTitle = cleanTitle || baseArtifact.title;
      const resolvedDesc = cleanDesc || `Refined via branch "${branch.name}" (${task.type}): ${task.objective}`;
      const resolvedConcluding = mergePreflight?.concludingFactId
        ?? concludingFactId
        ?? (rootFactIds.length === 1 ? rootFactIds[0] : null);
      const reviewDigest = computeReviewDigest({
        baseArtifactId: baseArtifact.artifactId,
        baseArtifactKind: baseArtifact.artifactKind,
        baseContentHash: baseArtifact.contentHash ?? null,
        candidateRootFactIds: [...rootFactIds],
        candidateContentHash: candidateExtracted.contentHash,
        targetStatement: effectiveTargetStatement,
        title: resolvedTitle,
        description: resolvedDesc,
        concludingFactId: resolvedConcluding,
        replacementMap: validation.replacementMap,
        prunedFactIds: diff.prunePreview?.prunedFactIds || [],
        commentary: diff.commentary ?? null,
        coverageVerification,
      });
      const reviewSnapshot = {
        reviewId,
        reviewDigest,
        preparedAt: nowIso,
        preparedBy: cleanActor,
        baseArtifactId: baseArtifact.artifactId,
        baseArtifactKind: baseArtifact.artifactKind,
        baseArtifactFamilyId: baseArtifact.artifactFamilyId,
        candidateRootFactIds: [...rootFactIds],
        targetStatement: effectiveTargetStatement,
        title: resolvedTitle,
        description: resolvedDesc,
        concludingFactId: resolvedConcluding,
        hasVerifierCoverageAttestation: Boolean(verified),
        ...(verified ? { coverageVerification } : {}),
        replacementMap: validation.replacementMap,
        warnings: validation.warnings,
        candidateContentHash: candidateExtracted.contentHash,
        diff,
      };

      // Walk task state cleanly to review_ready
      const prevStatus = task.status;
      if (prevStatus !== 'review_ready') {
        if (prevStatus !== 'validating') {
          task.statusHistory.push({
            from: prevStatus,
            to: 'validating',
            reason: 'Validating candidate closure Cl_{V1}(R_{V1})',
            actor: cleanActor,
            at: nowIso,
          });
        }
        task.status = 'review_ready';
        task.statusHistory.push({
          from: 'validating',
          to: 'review_ready',
          reason: `Candidate closure validated (${diff.metrics.candidateFactCount} facts, delta ${diff.metrics.factDelta >= 0 ? '+' : ''}${diff.metrics.factDelta})`,
          actor: cleanActor,
          at: nowIso,
        });
      }
      if (!task.metrics.startedAt) task.metrics.startedAt = nowMs;
      task.metrics.finishedAt = nowMs;
      task.metrics.elapsedMs = Math.max(0, nowMs - task.metrics.startedAt);
      task.candidateReview = reviewSnapshot;

      if (idx.activeTaskId === taskId) idx.activeTaskId = null;

      if (verified) await verified.assertActive?.();
      assertOpen();
      await saveTask(projectId, task);
      coverageTickets.delete(key);
      if (verified) {
        if (coverageTickets.size >= 256) coverageTickets.delete(coverageTickets.keys().next().value);
        coverageTickets.set(key, { reviewId, reviewDigest, attestation: verified.attestation });
      }
      idx.tasks[taskId] = summarizeTask(task);
      await saveIndex(projectId, idx);

      return {
        reviewId,
        reviewDigest,
        task: structuredClone(task),
        branch: summarizeBranch(branch),
        validation,
        diff: structuredClone(diff),
        prunePreview: structuredClone(diff.prunePreview),
        candidateReview: structuredClone(reviewSnapshot),
      };
    }

    const first = await withProjectLock(projectId, prepareLocked);
    if (!first.needsVerification) return first;
    const run = async ({ assertActive, signal } = {}) => {
      const result = await verifyGoalCoverage({ projectId, baseArtifact: first.baseArtifact,
        candidateExtracted: first.candidateExtracted, ...first.needsVerification, signal });
      check(result?.verdict === 'correct' && typeof result.summary === 'string' && result.summary.trim(),
        'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier did not establish coverage. Check the concluding fact and resubmit.');
      const attestation = mintVerifierCoverageAttestation({ ...first.needsVerification, verifierSessionId: result.verifierSessionId });
      return withProjectLock(projectId, () => prepareLocked({ stamp: first.stamp, attestation, summary: result.summary, assertActive }));
    };
    return scheduleCoverage ? scheduleCoverage(run, first.stamp) : run();
  }

  /**
   * Phase 3C: Apply explicit user decision on a Refinement Task.
   * Decisions: 'merge_promote' | 'save_alternative' | 'continue' | 'pause' | 'abandon'.
   *
   * Safety guarantees:
   * - 'merge_promote' and 'save_alternative' require confirmed: true (USER-ONLY).
   * - 'merge_promote' RE-VERIFIES live Core closure validity, non-frozen branch, scope invariants,
   *   and unchanged lineage baseline UNDER LOCK immediately before atomic Proof Artifact publication
   *   (preventing revoke-vs-merge race conditions!).
   * - 'save_alternative' creates a non-canonical Artifact without moving Canonical Pointer or
   *   original family head.
   */
  async function applyUserDecision({
    projectId: rawProjectId,
    taskId,
    decision,
    confirmed = false,
    expectedReviewId = null,
    expectedReviewDigest = null,
    promoteCanonical = null,
    reason = null,
    actor = 'user',
  } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const VALID_DECISIONS = ['merge_promote', 'save_alternative', 'continue', 'pause', 'abandon'];
    check(VALID_DECISIONS.includes(decision),
      'REFINEMENT_INVALID_INPUT', `decision must be one of ${VALID_DECISIONS.join(', ')}`);
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT');

    if (decision === 'continue') {
      return await transitionTask({ projectId, taskId, toStatus: 'running', reason: cleanReason || 'User continued refinement', actor: cleanActor });
    }
    if (decision === 'pause') {
      return await transitionTask({ projectId, taskId, toStatus: 'paused', reason: cleanReason || 'User paused refinement', actor: cleanActor });
    }
    if (decision === 'abandon') {
      // transitionTask('abandoned') atomically persists Discovery Review whenever candidateReview or newFactIds exist.
      return await transitionTask({ projectId, taskId, toStatus: 'abandoned', reason: cleanReason || 'User abandoned refinement', actor: cleanActor });
    }

    // merge_promote & save_alternative strictly require explicit user confirmation AND exact review snapshot binding (Blocker 03 fix)
    check(confirmed === true, 'REFINEMENT_CONFIRMATION_REQUIRED',
      `Explicit user confirmation (confirmed: true) is required for "${decision}"`);
    check(typeof expectedReviewId === 'string' && REVIEW_ID_RE.test(expectedReviewId),
      'REFINEMENT_REVIEW_BINDING_REQUIRED',
      `User confirmation for "${decision}" must bind to the exact reviewed candidate snapshot via expectedReviewId.`);
    if (expectedReviewDigest !== null && expectedReviewDigest !== undefined) {
      check(typeof expectedReviewDigest === 'string' && /^[a-f0-9]{64}$/.test(expectedReviewDigest),
        'REFINEMENT_INVALID_INPUT', 'expectedReviewDigest must be a 64-hex SHA-256 string');
    }
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required for live pre-merge re-verification');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const task = await readTask(projectId, taskId);
      const branch = await readBranch(projectId, task.branchId);
      check(task.status === 'review_ready' && isPlainObject(task.candidateReview),
        'REFINEMENT_REVIEW_REQUIRED', `Task ${taskId} must be in review_ready state with a prepared candidateReview before "${decision}"`);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branch.branchId} is ${branch.status}`);
      check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
        `Cannot apply "${decision}" while branch ${branch.branchId} is frozen due to original-proof error (${branch.errorFreeze?.status})`);

      const review = task.candidateReview;
      check(review.reviewId === expectedReviewId,
        'REFINEMENT_REVIEW_STALE',
        `Candidate review changed before confirmation (confirmed ${expectedReviewId}, current ${review.reviewId || 'none'}). Refresh and re-review the new candidate before confirming.`,
        { expectedReviewId, currentReviewId: review.reviewId ?? null, currentReviewDigest: review.reviewDigest ?? null });
      if (expectedReviewDigest !== null && expectedReviewDigest !== undefined) {
        check(review.reviewDigest === expectedReviewDigest,
          'REFINEMENT_REVIEW_STALE',
          'Candidate review content digest changed before confirmation. Refresh and re-review before confirming.',
          { expectedReviewId, expectedReviewDigest, currentReviewDigest: review.reviewDigest ?? null });
      }

      // LIVE RE-VERIFICATION UNDER LOCK (never trust earlier review_ready report blindly!)
      let baseArtifact;
      try {
        ({ artifact: baseArtifact } = await assertRefinementEntryGate(projectId, branch.baseArtifactId));
      } catch (err) {
        if (err?.code === 'REFINEMENT_BASELINE_INVALID' && String(err?.message || '').toLowerCase().includes('revoked')) {
          throw fail('REFINEMENT_MERGE_BLOCKED_REVOKED',
            `Merge blocked: baseline proof became invalid due to revoked dependency (${err.message})`);
        }
        throw err;
      }
      let liveExtracted;
      try {
        liveExtracted = await invokeCore(projectId, 'proof_artifact_extract', {
          rootFactIds: review.candidateRootFactIds,
          artifactKind: baseArtifact.artifactKind,
          targetStatement: review.targetStatement,
        });
      } catch (err) {
        throw mapCoreExtractError(err, { forMerge: true });
      }
      check(liveExtracted?.currentValidity?.status === 'valid',
        'REFINEMENT_MERGE_BLOCKED_REVOKED',
        'Candidate proof is no longer valid (a required fact was revoked or modified after review_ready); merge blocked.');
      check(liveExtracted.contentHash === review.candidateContentHash,
        'REFINEMENT_REVIEW_STALE',
        'Candidate proof content hash changed after review_ready; refresh and re-review before confirming.');

      const liveValidation = validateCandidateClosure({
        baseArtifact,
        candidateExtracted: liveExtracted,
        allowedFactIds: computeBranchAllowedFactIds(branch),
        importedEdges: buildImportedEdges(branch),
        scope: task.scope,
        replacementMap: review.replacementMap || [],
      });

      // B1 cryptographic binding: recompute reviewDigest LIVE from actual persisted review
      // fields + freshly extracted Core closure/diff so ANY disk tampering (e.g., swapping
      // concludingFactId A -> B or swapping candidateRootFactIds/candidateContentHash while
      // leaving reviewId/reviewDigest untouched) is deterministically rejected under lock!
      const liveDiff = computeProofDiff({
        baseArtifact,
        candidateExtracted: liveExtracted,
        replacementMap: liveValidation.replacementMap,
        scope: task.scope,
        commentary: review.diff?.commentary ?? null,
      });
      const liveReviewDigest = computeReviewDigest({
        baseArtifactId: baseArtifact.artifactId,
        baseArtifactKind: baseArtifact.artifactKind,
        baseContentHash: baseArtifact.contentHash ?? null,
        candidateRootFactIds: [...(review.candidateRootFactIds || [])],
        candidateContentHash: liveExtracted.contentHash,
        targetStatement: review.targetStatement,
        title: review.title,
        description: review.description,
        concludingFactId: review.concludingFactId ?? null,
        replacementMap: liveValidation.replacementMap,
        prunedFactIds: liveDiff.prunePreview?.prunedFactIds || [],
        commentary: liveDiff.commentary ?? null,
        coverageVerification: review.coverageVerification,
      });
      check(liveReviewDigest === review.reviewDigest,
        'REFINEMENT_REVIEW_STALE',
        'Candidate review payload no longer matches its recorded reviewDigest (tampering or drift detected); re-run prepare_review and re-confirm.',
        { expectedReviewId, recordedReviewDigest: review.reviewDigest ?? null, liveReviewDigest });
      if (expectedReviewDigest !== null && expectedReviewDigest !== undefined) {
        check(liveReviewDigest === expectedReviewDigest,
          'REFINEMENT_REVIEW_STALE',
          'Candidate review payload no longer matches the user-confirmed expectedReviewDigest; refresh and re-review before confirming.',
          { expectedReviewId, expectedReviewDigest, liveReviewDigest });
      }
      // R3: Verify persisted diff prune/metrics metadata matches lock-recomputed liveDiff,
      // and ALWAYS persist liveDiff metadata into published artifacts, task results, and discovery reviews!
      if (isPlainObject(review.diff)) {
        const persistedPruned = review.diff?.prunePreview?.prunedFactIds ?? [];
        const livePruned = liveDiff.prunePreview?.prunedFactIds ?? [];
        check(canonicalJson(persistedPruned) === canonicalJson(livePruned),
          'REFINEMENT_REVIEW_STALE',
          'Candidate review prunedFactIds metadata does not match live closure diff; re-run prepare_review before confirming.',
          { expectedReviewId });
        if (review.diff.metrics !== undefined) {
          check(canonicalJson(review.diff.metrics) === canonicalJson(liveDiff.metrics),
            'REFINEMENT_REVIEW_STALE',
            'Candidate review diff metrics do not match live closure diff; re-run prepare_review before confirming.',
            { expectedReviewId });
        }
      }
      task.candidateReview = {
        ...review,
        diff: structuredClone(liveDiff),
      };

      const livePrunedFactIds = [...(liveDiff.prunePreview?.prunedFactIds || [])];
      const liveDiffMetrics = liveDiff.metrics ? structuredClone(liveDiff.metrics) : null;
      const nowIso = new Date().toISOString();

      if (decision === 'save_alternative') {
        // Save as non-canonical independent alternative in a fresh alternative lineage (zero change to Canonical or base family head!)
        const saved = await proofArtifacts.extract({
          projectId,
          rootFactIds: review.candidateRootFactIds,
          artifactKind: 'independent_result',
          targetStatement: review.targetStatement,
          title: `${review.title} (Alternative)`,
          description: cleanReason || review.description,
          parentArtifactIds: [branch.baseArtifactId],
          replacementMap: liveValidation.replacementMap,
          refinementMetadata: {
            branchId: branch.branchId,
            taskId: task.taskId,
            baseArtifactId: branch.baseArtifactId,
            decision: 'save_alternative',
            prunedFactIds: livePrunedFactIds,
            metrics: liveDiffMetrics,
          },
          setCanonical: false,
          revokedErrorCode: 'REFINEMENT_MERGE_BLOCKED_REVOKED',
          createdBy: cleanActor,
        });

        task.status = 'saved_alternative';
        task.statusHistory.push({
          from: 'review_ready',
          to: 'saved_alternative',
          reason: cleanReason || `Saved non-canonical alternative ${saved.artifact.artifactId}`,
          actor: cleanActor,
          at: nowIso,
        });
        task.result = {
          decision: 'save_alternative',
          alternativeArtifactId: saved.artifact.artifactId,
          artifactFamilyId: saved.artifact.artifactFamilyId,
          displayVersion: saved.artifact.displayVersion,
          contentHash: saved.artifact.contentHash,
          canonicalArtifactId: saved.canonicalArtifactId,
        };
        if (idx.activeTaskId === taskId) idx.activeTaskId = null;

        const discoveryReview = await persistDiscoveryReview({
          projectId,
          branch,
          task,
          decision: 'saved_alternative',
          publishedArtifact: saved.artifact,
          idx,
        });

        await saveTask(projectId, task);
        idx.tasks[taskId] = summarizeTask(task);
        await saveIndex(projectId, idx);

        return {
          decision: 'save_alternative',
          artifact: saved.artifact,
          canonicalArtifactId: saved.canonicalArtifactId,
          task: structuredClone(task),
          branch: summarizeBranch(branch),
          discoveryReview: structuredClone(discoveryReview),
        };
      }

      // decision === 'merge_promote'
      // Re-check lineage baseline conflict LIVE right before atomic Artifact publication!
      const lineage = await checkLineageBaseline(projectId, baseArtifact);
      const listedBefore = await proofArtifacts.list({ projectId, refreshValidity: false });
      const baseWasCanonical = listedBefore.canonicalArtifactId === branch.baseArtifactId;
      const shouldPromoteCanonical = typeof promoteCanonical === 'boolean' ? promoteCanonical : baseWasCanonical;

      // Determine merged artifactKind: if base was goal_proof and we have coverage evidence / verifier attestation,
      // keep goal_proof; otherwise fall back cleanly to independent_result when base was independent_result.
      const mergedKind = baseArtifact.artifactKind;
      let verifierCoverageAttestation = null;
      if (review.coverageVerification || review.hasVerifierCoverageAttestation) {
        const ticket = coverageTickets.get(ticketKey(projectId, branch.branchId, taskId));
        check(ticket?.reviewId === review.reviewId && ticket.reviewDigest === liveReviewDigest,
          'REFINEMENT_COVERAGE_EXPIRED', 'Coverage credential expired. Resubmit this candidate with submit_refinement_review; no need to rerun refinement.');
        verifierCoverageAttestation = ticket.attestation;
      }
      const published = await proofArtifacts.extract({
        projectId,
        rootFactIds: review.candidateRootFactIds,
        artifactKind: mergedKind,
        artifactFamilyId: mergedKind === 'independent_result' ? baseArtifact.artifactFamilyId : null,
        targetStatement: review.targetStatement,
        title: review.title,
        description: cleanReason || review.description,
        parentArtifactIds: [branch.baseArtifactId],
        concludingFactId: review.concludingFactId,
        verifierCoverageAttestation,
        ...(verifierCoverageAttestation ? { expectedContentHash: review.candidateContentHash } : {}),
        replacementMap: liveValidation.replacementMap,
        refinementMetadata: {
          branchId: branch.branchId,
          taskId: task.taskId,
          baseArtifactId: branch.baseArtifactId,
          decision: 'merge_promote',
          prunedFactIds: livePrunedFactIds,
          metrics: liveDiffMetrics,
        },
        expectedFamilyHeadId: lineage.expectedFamilyHeadId,
        ...(shouldPromoteCanonical && mergedKind === 'goal_proof'
          ? { expectedCanonicalArtifactId: lineage.expectedCanonicalArtifactId }
          : {}),
        setCanonical: shouldPromoteCanonical,
        revokedErrorCode: 'REFINEMENT_MERGE_BLOCKED_REVOKED',
        createdBy: cleanActor,
      });

      // Only transition branch & task to 'merged' AFTER atomic Proof Artifact publication succeeded!
      task.status = 'merged';
      task.statusHistory.push({
        from: 'review_ready',
        to: 'merged',
        reason: cleanReason || `Merged as ${published.artifact.displayVersion} (${published.artifact.artifactId})`,
        actor: cleanActor,
        at: nowIso,
      });
      task.result = {
        decision: 'merge_promote',
        mergedArtifactId: published.artifact.artifactId,
        artifactFamilyId: published.artifact.artifactFamilyId,
        displayVersion: published.artifact.displayVersion,
        contentHash: published.artifact.contentHash,
        promotedCanonical: published.artifact.isCanonical,
        canonicalArtifactId: published.canonicalArtifactId,
        prunedFactIds: livePrunedFactIds,
      };
      branch.status = 'merged';
      branch.mergedArtifactId = published.artifact.artifactId;
      if (idx.activeTaskId === taskId) idx.activeTaskId = null;

      const discoveryReview = await persistDiscoveryReview({
        projectId,
        branch,
        task,
        decision: 'merged',
        publishedArtifact: published.artifact,
        idx,
      });

      await saveTask(projectId, task);
      await saveBranch(projectId, branch);
      idx.branches[branch.branchId] = summarizeBranch(branch);
      idx.tasks[taskId] = summarizeTask(task);
      await saveIndex(projectId, idx);

      return {
        decision: 'merge_promote',
        artifact: published.artifact,
        canonicalArtifactId: published.canonicalArtifactId,
        task: structuredClone(task),
        branch: summarizeBranch(branch),
        discoveryReview: structuredClone(discoveryReview),
      };
    });
  }

  async function isFactPhysicallyRevokedOnDisk(projectId, fid) {
    if (typeof fid !== 'string' || !FACT_ID_RE.test(fid)) return false;
    const fgRoot = path.join(rootDir, 'context', 'projects', projectId, 'shared', 'fact_graph');
    const factPath = path.join(fgRoot, 'facts', `${fid}.md`);
    const revokedPath = path.join(fgRoot, '_revoked', `${fid}.md`);
    try {
      const factExists = await fs.lstat(factPath).then((st) => !st.isSymbolicLink() && st.isFile(), () => false);
      if (factExists) return false;
      const revExists = await fs.lstat(revokedPath).then((st) => !st.isSymbolicLink() && st.isFile(), () => false);
      return revExists;
    } catch {
      return false;
    }
  }

  /**
   * Phase 4C: Mark any open refinement branches impacted by external `fact_revoke` as revoked-frozen
   * so stale branches cannot be merged after upstream facts are invalidated.
   *
   * Phase 3A (P3-2): Direct calls on a `superseded` project are rejected with `PROJECT_SUPERSEDED_READONLY`.
   * Only the internal formal-`fact_revoke` broadcast holding the unforgeable `internalRevokeAuthority`
   * (and backed by physically revoked `_revoked/<fid>.md` files on disk) may update superseded branches.
   */
  async function markRevokedFactsImpact(
    { projectId: rawProjectId, revokedFactIds = [], reason = '', actor = 'system' } = {},
    internalGrant = null,
  ) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const isAuthorizedFormalBroadcast = internalRevokeAuthority !== null && internalGrant === internalRevokeAuthority;
    if (!isAuthorizedFormalBroadcast) {
      await assertProjectNotSuperseded(projectId);
    }
    let revList = Array.isArray(revokedFactIds) ? [...new Set(revokedFactIds.filter(Boolean))] : [];
    if (isAuthorizedFormalBroadcast && typeof resolveProjectState === 'function') {
      const info = await resolveProjectState(projectId).catch(() => null);
      if (info?.isSuperseded === true) {
        const verified = [];
        for (const fid of revList) {
          if (await isFactPhysicallyRevokedOnDisk(projectId, fid)) verified.push(fid);
        }
        revList = verified;
      }
    }
    const revSet = new Set(revList);
    if (revSet.size === 0) return { projectId, affectedBranches: [] };
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT') || 'Referenced fact was revoked';
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'system';

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const affectedBranches = [];
      const nowIso = new Date().toISOString();
      for (const bid of Object.keys(idx.branches)) {
        const b = await readBranch(projectId, bid);
        const hit = computeBranchAllowedFactIds(b).filter((fid) => revSet.has(fid));
        if (hit.length > 0) {
          b.errorFreeze = {
            ...(b.errorFreeze || { suspectFactIds: hit, reportedBy: cleanActor, reportedAt: nowIso }),
            frozen: true,
            status: 'revoked',
            suspectFactIds: [...new Set([...(b.errorFreeze?.suspectFactIds || []), ...hit])],
            reason: cleanReason,
            resolution: {
              outcome: 'confirmed_error',
              reason: cleanReason,
              actor: cleanActor,
              revokedFactIds: [...revSet],
              resolvedAt: nowIso,
            },
          };
          await saveBranch(projectId, b);
          idx.branches[bid] = summarizeBranch(b);
          affectedBranches.push({ branchId: bid, status: b.status, revokedFactIds: hit });
        }
      }
      if (affectedBranches.length > 0) {
        await saveIndex(projectId, idx);
      }
      return { projectId, affectedBranches };
    });
  }

  /** Phase 4C: List persisted Discovery Review snapshots (loose-coupled interface for future Math Career System). */
  async function listDiscoveryReviews({ projectId: rawProjectId, pendingOnly = false } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    const summaries = Object.values(idx.discoveryReviews || {});
    const reviews = [];
    for (const s of summaries) {
      if (pendingOnly && s.exported) continue;
      try {
        reviews.push(await readDiscoveryReview(projectId, s.reviewId));
      } catch { /* ignore unreadable review */ }
    }
    reviews.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { projectId, count: reviews.length, reviews };
  }

  async function getDiscoveryReview({ projectId: rawProjectId, reviewId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const review = await readDiscoveryReview(projectId, reviewId);
    return { projectId, review: structuredClone(review) };
  }

  async function markDiscoveryReviewExported({ projectId: rawProjectId, reviewId, externalSystem, externalRef = null } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    const cleanSys = cleanText(externalSystem, 128, 'REFINEMENT_INVALID_INPUT', { required: true, singleLine: true });
    const cleanRef = cleanText(externalRef, 256, 'REFINEMENT_INVALID_INPUT', { singleLine: true });
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      const review = await readDiscoveryReview(projectId, reviewId);
      const nowIso = new Date().toISOString();
      review.exportStatus = {
        exported: true,
        externalSystem: cleanSys,
        externalRef: cleanRef,
        exportedAt: nowIso,
      };
      review.updatedAt = nowIso;
      await saveDiscoveryReview(projectId, review);
      if (!isPlainObject(idx.discoveryReviews)) idx.discoveryReviews = {};
      idx.discoveryReviews[review.reviewId] = summarizeDiscoveryReview(review);
      await saveIndex(projectId, idx);
      return { projectId, review: structuredClone(review) };
    });
  }

  /** Return complete refinement overview for Dashboard Refinement Graph & Review UI. */
  async function getProjectRefinementOverview({ projectId: rawProjectId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    const projectInfo = typeof resolveProjectState === 'function'
      ? await resolveProjectState(projectId)
      : null;
    const branches = [];
    for (const bid of Object.keys(idx.branches)) {
      try {
        const b = await readBranch(projectId, bid);
        branches.push({
          ...summarizeBranch(b),
          baseClosureFactIds: [...(b.baseClosureFactIds || [])],
          importedFactIds: [...(b.importedFactIds || [])],
          newFactIds: [...(b.newFactIds || [])],
          errorFreeze: b.errorFreeze ? structuredClone(b.errorFreeze) : null,
          mergedArtifactId: b.mergedArtifactId || null,
        });
      } catch { /* ignore unreadable branch */ }
    }
    branches.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));

    const tasks = [];
    for (const tid of Object.keys(idx.tasks)) {
      try {
        const t = await readTask(projectId, tid);
        tasks.push(structuredClone(t));
      } catch { /* ignore unreadable task */ }
    }
    tasks.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));

    const discoveryReviews = Object.values(idx.discoveryReviews || {})
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    return {
      projectId,
      projectState: projectInfo?.state || 'unmanaged',
      isSuperseded: projectInfo?.isSuperseded === true,
      canRefine: projectInfo?.state !== 'active' && projectInfo?.isSuperseded !== true,
      activeTaskId: idx.activeTaskId,
      branches,
      tasks,
      discoveryReviews,
    };
  }

  /** Roll back a freshly created empty branch (0 tasks, 0 new facts) when a compound workflow (e.g. proposal authorization) fails mid-flight. */
  async function rollbackEmptyBranch({ projectId: rawProjectId, branchId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await assertProjectNotSuperseded(projectId);
    check(typeof branchId === 'string' && BRANCH_ID_RE.test(branchId),
      'REFINEMENT_INVALID_INPUT', 'Invalid branchId');
    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      if (!Object.hasOwn(idx.branches, branchId)) return { rolledBack: false, branchId };
      const branch = await readBranch(projectId, branchId);
      check(
        branch.status === 'open'
        && (!branch.taskIds || branch.taskIds.length === 0)
        && (!branch.newFactIds || branch.newFactIds.length === 0),
        'REFINEMENT_BRANCH_NOT_EMPTY',
        `Branch ${branchId} already has tasks or verified facts and cannot be rolled back`,
      );
      await fs.unlink(branchPath(projectId, branchId)).catch((err) => {
        if (err?.code !== 'ENOENT') throw err;
      });
      delete idx.branches[branchId];
      await saveIndex(projectId, idx);
      return { rolledBack: true, branchId };
    });
  }

  async function dispose() {
    disposed = true;
    coverageTickets.clear();
    const accesses = [...corePool.values()];
    corePool.clear();
    coreQueues.clear();
    await Promise.allSettled(accesses.map((a) => a.dispose()));
  }

  return Object.freeze({
    savePlan,
    getPlan,
    getPlanBaseline,
    createBranch,
    bindLeadSession,
    rollbackEmptyBranch,
    listBranches,
    getBranch,
    importProjectFacts,
    recordBranchFact,
    appendBranchMemory,
    createTask,
    transitionTask,
    listTasks,
    getTask,
    readContextLayer,
    attachWorkerRun,
    recordTaskHandoff,
    recordWorkerExit,
    reportOriginalProofError,
    resolveOriginalProofError,
    prepareCandidateReview,
    applyUserDecision,
    markRevokedFactsImpact,
    listDiscoveryReviews,
    getDiscoveryReview,
    markDiscoveryReviewExported,
    getProjectRefinementOverview,
    validateScopeConstraints,
    computeBranchAllowedFactIds,
    dispose,
  });
}
