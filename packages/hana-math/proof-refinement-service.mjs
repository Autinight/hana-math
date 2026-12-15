// Proof Refinement Branch & Task Service (Phase 2A + 2B App-layer L0-L4 context & scope).
// Strictly decoupled from MainControl / original Goal lifecycle:
//   - Never resets, resumes, or mutates original Goal state, beats, or Global Memory.
//   - Entry gate (v2.2): allows refinement on any non-active project (completed / paused / stopped / blocked / unmanaged)
//     whose baseline Proof Artifact has live currentValidity === 'valid'; blocks while original Goal is 'active'.
//   - Enforces full Task state machine, V1 concurrency cap (1 active task/project), pre-start scope conflict detection,
//     explicit transitive fact import from original project, isolated branch local memory, and L0-L4 layered context.
import path from 'node:path';
import { createProjectCoreAccess, PROJECT_CORE_STATE_PERSISTED } from './project-core-access.mjs';
import { createIdempotencyStore } from './idempotency-store.mjs';
import {
  REFINEMENT_SCHEMA_VERSION,
  BRANCH_ID_RE,
  TASK_ID_RE,
  REVIEW_ID_RE,
  DISCOVERY_REVIEW_ID_RE,
  REFINEMENT_TASK_TYPES,
  REFINEMENT_TASK_STATUSES,
  ACTIVE_REFINEMENT_STATUSES,
  TERMINAL_REFINEMENT_STATUSES,
  MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT,
  ORIGINAL_PROJECT_READONLY_AUTHORITY,
  REFINEMENT_MEMORY_AUTHORITY,
  setRefinementWorkerRuns,
  check,
} from './refinement/primitives.mjs';
import {
  validateScopeConstraints,
  computeBranchAllowedFactIds,
  createRefinementScope,
} from './refinement/scope.mjs';
import { createRefinementStore } from './refinement/store.mjs';
import { createRefinementReview } from './refinement/review.mjs';
import { createRefinementPublishCoordinator } from './refinement/publish-coordinator.mjs';
import { createRefinementDecisions } from './refinement/decisions.mjs';

export {
  REFINEMENT_SCHEMA_VERSION,
  BRANCH_ID_RE,
  TASK_ID_RE,
  REVIEW_ID_RE,
  DISCOVERY_REVIEW_ID_RE,
  REFINEMENT_TASK_TYPES,
  REFINEMENT_TASK_STATUSES,
  ACTIVE_REFINEMENT_STATUSES,
  TERMINAL_REFINEMENT_STATUSES,
  MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT,
  ORIGINAL_PROJECT_READONLY_AUTHORITY,
  REFINEMENT_MEMORY_AUTHORITY,
  setRefinementWorkerRuns,
  validateScopeConstraints,
  computeBranchAllowedFactIds,
};

/**
 * Create the Proof Refinement Branch & Task Service (Phase 2A + 2B App layer).
 *
 * Options:
 * - dataDir: App data root
 * - proofArtifacts: ProofArtifactService instance (for baseline lookup & live currentValidity checks)
 * - callCore: async (projectId, operation, args) => result (for transitive fact import & L4 read-only search)
 * - resolveProjectState: async (projectId) => { state, goalId, title, problemText, ... }
 */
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

  const store = createRefinementStore({
    rootDir,
    idempotency,
    proofArtifacts,
    resolveProjectState,
    assertOpen,
    withProjectLock,
    runWithFactLock,
    onTaskSaved: (projectId, task) => {
      if (task.status !== 'review_ready') coverageTickets.delete(ticketKey(projectId, task.branchId, task.taskId));
    },
    onDiscoveryReviewCreated,
  });

  const scope = createRefinementScope({
    assertOpen,
    withProjectLock,
    assertProjectNotSuperseded: store.assertProjectNotSuperseded,
    readIndex: store.readIndex,
    readBranch: store.readBranch,
    saveBranch: store.saveBranch,
    readTask: store.readTask,
    saveTask: store.saveTask,
    saveIndex: store.saveIndex,
    proofArtifacts,
    invokeCore,
    hasCoreAdapter,
    resolveProjectState,
    emitScopeUpdate,
  });

  const review = createRefinementReview({
    store,
    proofArtifacts,
    invokeCore,
    hasCoreAdapter,
    verifyGoalCoverage,
    assertOpen,
    withProjectLock,
    coverageTickets,
    ticketKey,
  });

  const publishCoordinator = createRefinementPublishCoordinator({
    proofArtifacts,
    store,
  });

  const decisions = createRefinementDecisions({
    rootDir,
    store,
    review,
    publishCoordinator,
    proofArtifacts,
    invokeCore,
    hasCoreAdapter,
    runWithFactLock,
    assertOpen,
    withProjectLock,
    resolveProjectState,
    coverageTickets,
    ticketKey,
    onFactsRevoked,
    internalRevokeAuthority,
  });

  async function dispose() {
    disposed = true;
    coverageTickets.clear();
    const accesses = [...corePool.values()];
    corePool.clear();
    coreQueues.clear();
    await Promise.allSettled(accesses.map((a) => a.dispose()));
  }

  return Object.freeze({
    savePlan: store.savePlan,
    getPlan: store.getPlan,
    getPlanBaseline: store.getPlanBaseline,
    createBranch: store.createBranch,
    bindLeadSession: store.bindLeadSession,
    rollbackEmptyBranch: store.rollbackEmptyBranch,
    listBranches: store.listBranches,
    getBranch: store.getBranch,
    importProjectFacts: scope.importProjectFacts,
    recordBranchFact: scope.recordBranchFact,
    appendBranchMemory: store.appendBranchMemory,
    createTask: store.createTask,
    transitionTask: decisions.transitionTask,
    listTasks: store.listTasks,
    getTask: store.getTask,
    readContextLayer: scope.readContextLayer,
    attachWorkerRun: store.attachWorkerRun,
    recordTaskHandoff: store.recordTaskHandoff,
    recordWorkerExit: store.recordWorkerExit,
    reportOriginalProofError: decisions.reportOriginalProofError,
    resolveOriginalProofError: decisions.resolveOriginalProofError,
    prepareCandidateReview: review.prepareCandidateReview,
    applyUserDecision: decisions.applyUserDecision,
    markRevokedFactsImpact: decisions.markRevokedFactsImpact,
    listDiscoveryReviews: store.listDiscoveryReviews,
    getDiscoveryReview: store.getDiscoveryReview,
    markDiscoveryReviewExported: store.markDiscoveryReviewExported,
    getProjectRefinementOverview: store.getProjectRefinementOverview,
    validateScopeConstraints,
    computeBranchAllowedFactIds,
    dispose,
  });
}
