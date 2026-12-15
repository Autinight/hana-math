// Trusted backend service. Callers must pass the Host-injected tool context,
// never a model argument named context. handles() is routing, not authority.
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, types } from 'node:util';
import { createContextStore, contextId } from './context-service.mjs';
import { createProjectCoreAccess, normalizeProjectCoreArguments, projectFinalizeFactArguments, projectCoreManagedIpcRefusal, releaseValidatedProjectRead, acceptDashboardViewRead, acceptDashboardViewBusy, acceptDashboardViewGraphFallback, takeDeliveredDashboardExchange, recycleSettledProjectRead, PROJECT_CORE_STATE_PERSISTED } from './project-core-access.mjs';
import { offerReadDelivery } from './runtime/settled-read-delivery.mjs';
import { decodeSnapshot } from './ui/dashboard/snapshot.mjs';
import { liveStamp, sameLiveStamp } from './ui/dashboard/live-protocol.mjs';
import { createProjectMainSession } from './project-main-session.mjs';
import * as projectMainSession from './project-main-session.mjs';
import { acceptedSetupRecoveryMain, assertOriginalSetupFailure, verifyPristineSetupWorkspace, verifyResumeMain, restoreSetupTools, verifyRecoveredSetupTools } from './project-setup-recovery.mjs';
import { createMainControlService } from './main-control-service.mjs';
import { researchModeGuidance } from './research-mode.mjs';
import { retireHorizonTasks } from './horizons/dialogue.mjs';
import { readResearchSessionInfo, readFastSessionInfo } from './research-session-info.mjs';
import { submissionProjection } from './submission-diagnostics.mjs';
import { MAX_TIMER_SECONDS, normalizeResearchWorkerPolicy, RESEARCH_WORKER_POLICY_DEFAULTS } from './worker-policy.mjs';
import { NATIVE_LITERATURE_GUIDANCE } from './native-literature.mjs';
import { managedExplorationGuidance } from './native-exploration.mjs';
import { EXPLORE_TOOL, EXPLORE_APP_READ_TOOLS, EXPLORE_CORE_READ_OPS, EXPLORE_SUBGOAL_READ_ACTIONS, createExplorerService } from './explorer-service.mjs';
import { REFINER_ROLE, REFINER_READ_TOOLS, createRefinerSession, writeRefinerBrief, sendToRefiner,
  refinementDelivery, deliverRefinerKickoff, kickoffError } from './refiner-session.mjs';
import { createResearchSessions } from './research-sessions.mjs';
import { verificationReadBudget } from './verification-read-audit.mjs';
import { factPageOptions, validateFactPage, FACT_PAGE_GUIDANCE, isCanonicalFact, factGetRequest, factGetResult } from './fact-page.mjs';
import { readManagedIpcUsage, resetManagedDashboardSlot, runtimeFailureInfo, runtimeRejectionInfo, supportsManagedDashboardReads, validProjectDashboardMemorySelection } from './runtime/research-runtime.mjs';
import { PROJECT_FACT_DIGEST_BATCH, projectFactDigestBatchArguments, isProjectFactDigestBatchArguments } from './runtime/research-runtime.mjs';
import { DEFAULT_LANGUAGE, LANGUAGE } from './human-summary.mjs';
import { createProjectReportService } from './project-report-service.mjs';
import { collectProjectGraph, GRAPH_FACT_LIMIT, GRAPH_EDGE_LIMIT } from './project-graph.mjs';
import { normalizeWorkerDispatch, workerDisplayTitle, WORKER_DISPLAY_TITLE_GUIDANCE } from './worker-selection.mjs';
import { projectWorkerModels, workerModelPage } from './worker-model-options.mjs';
import { RUN_RESOURCE_FLAGS, runSettlementState } from './worker-stop-reconciliation.mjs';
import { DEFAULT_PROJECT_WORKERS, MAX_PROJECT_WORKERS, PROJECT_WORKER_IDS, isProjectWorkerCount, isProjectWorkerId, isWorkerRoster, workerRoster, normalizeWorkerLabel, normalizeWorkerLabelsInput, formatWorkerDisplay } from './project-workers.mjs';
import { extractCanonicalStatement } from './paper-studio/paper-source-reader.mjs';
import { formatResearchNarrative, RESEARCH_NARRATIVE_FILENAME } from './paper-studio/project-read-query.mjs';
import { createIdempotencyStore, normalizeIdempotencyKey } from './idempotency-store.mjs';
import { normalizeProjectLineage } from './data-compat.mjs';
import { createProjectLineageService } from './project-lineage-service.mjs';
import {
  appendSeedReviewAlert,
  evaluateSeedInvalidationImpact,
  evaluateUpstreamSeedProvenance,
  readSeedReviewAlerts,
} from './seed-provenance.mjs';
import { queryListItems, REFINEMENT_REVIEW_DELIVERY } from './id-resolver.mjs';
import {
  REFERENCE_READ_TOOL,
  normalizeReferenceProjects,
  mergeReferenceProjects,
  detachReferenceProjects,
  formatReferenceProjectsPrompt,
  createProjectReferenceReader,
} from './project-references.mjs';
import { operatorFields, updateOperatorAnswers, renderOperatorProfile } from './operator-interview.mjs';
import { callerLabel, operatorKey } from './operator-identity.mjs';
import { observeProjectLifecycle, observeProjectSnapshot, createWorkspaceMonitorSelection, createWorkspaceDashboardSelection } from './dashboard-monitor-selection.mjs';
import { createWorkspaceDashboard, workspaceIpcCapacityRefusal, workspaceProjectBusy } from './dashboard-monitor-transport.mjs';
import { createTerminalReadFence, terminalWriteState } from './terminal-dashboard-read.mjs';
import { createWorkspaceSnapshotArchive } from './workspace-snapshot-archive.mjs';
import { createWorkspaceFollowConsent, workspaceFollowBinding } from './workspace-follow-consent.mjs';
import { createSnapshotPublisher, withPublishedWorkspaceDashboard } from './workspace-snapshot-publication.mjs';
import {
  MAX_SUBPROJECT_DEPTH, MAX_ACTIVE_SUBPROJECTS, SUBPROJECT_HISTORY_THRESHOLD,
  DEFAULT_SUBPROJECT_WORKERS, MAX_SUBPROJECT_WORKERS,
  DEFAULT_SUBPROJECT_MAX_ROUNDS, MAX_SUBPROJECT_MAX_ROUNDS,
  DEFAULT_SUBPROJECT_MAX_CONTINUES, MAX_SUBPROJECT_MAX_CONTINUES, MAX_SUBPROJECT_ADD_CONTINUES,
  MAX_SUBPROJECT_BRIEF_BYTES, MAX_SUBPROJECT_MESSAGE_BYTES,
  truncateUtf8, buildSubprojectProblem, buildSubprojectKickoff,
  formatSubprojectReviewSummary, mapSubprojectCoreError,
} from './subproject-helpers.mjs';
import {
  extractProjectTitle, extractSnippet, shortProjectTag,
  formatMainSessionTitle, formatSubprojectMainTitle,
} from './session-naming.mjs';
import {
  readLocalSubgoalsSync, countLocalVerifiedFactsSync,
  formatSubgoalReviewSummary, formatAssignSubgoalAdvisory,
} from './subgoal-telemetry.mjs';
import { createProofArtifactService } from './proof-artifact-service.mjs';
import { createProofRefinementService, setRefinementWorkerRuns } from './proof-refinement-service.mjs';

// One queue per App data directory, shared by profile updates and creation snapshots.
const operatorQueues = new Map();
const OPERATOR_PATH = 'research/operator-profile.json';
const OPERATOR_SHARE = 'Save only your own answers you explicitly agree to share across authorized conversations in this local App and with Main and Worker in future projects. An explicit operatorProfile overrides the saved answers for that project. Existing projects are not changed. Do not include secrets or transcripts.';
const APP = 'hana-math', BASE = 'research/projects', HANDLER = 'math-project-setup', WORKER = PROJECT_WORKER_IDS[0];
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
const CORE_QUEUE_LIMIT = 16, PROJECT_CORE_QUEUE_WAIT_MS = 60000, PROJECT_CONTROL_MS = 30000;
const CORE_MUTATIONS = new Set(['gm_add', 'fact_revoke', 'fact_prune', 'fact_unprune', 'subgoal_create', 'subgoal_update', 'subgoal_solve', 'subgoal_abandon', 'subgoal_reopen', 'subgoal_delegate', 'subgoal_undelegate', 'subproject_mount_seeds', 'subproject_import_bundle', 'seed_mount_closure', 'seed_invalidate']);
// These bridge errors occur before run allocation; post-admission failures carry runId.
const START_REJECTIONS = new Set(['WORKER_BUSY', 'RUN_BUSY', 'CONFIGURATION_BUSY', 'RECOVERY_BLOCKED', 'LEGACY_PROJECT_FORBIDDEN', 'DEPENDENCY_MISSING', 'PROJECT_WORKER_DISABLED']);
const FACT_ID = /^[a-f0-9]{16}$/;
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
const DASHBOARD_MAIN_IDENTITY = ['sessionId','sessionPath','agentId','cwd','kind','namespace',
  'visibility','ownerPluginId','state','identityConfirmed','role','phase'];
const MAIN_TOOLS = new Set(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_prune', 'fact_unprune', 'fact_graph_map', 'graph_neighbors', 'fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search', 'math_subgoal', 'math_subgoal_read', REFERENCE_READ_TOOL, EXPLORE_TOOL, 'search_arxiv_theorems']);
const PAPER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/, SHA256 = /^[a-f0-9]{64}$/, MAX_TARGET_FACTS = 64;
const TARGET_KEYS = ['schemaVersion', 'projectId', 'paperId', 'factIds', 'factDigests', 'finalizedBy', 'at'];
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const copy = v => structuredClone(v);
const failure = code => Object.assign(new Error(code), { code });
function check(ok, code) { if (!ok) throw failure(code); }
function fields(v, allowed, required = allowed) {
  check(object(v) && Object.keys(v).every(k => allowed.includes(k)) && required.every(k => Object.hasOwn(v, k)), 'PROJECT_INVALID_INPUT');
}
function text(v) { check(typeof v === 'string' && v.trim() && !v.includes('\0') && Buffer.byteLength(v) <= 128 * 1024, 'PROJECT_INVALID_INPUT'); }
function json(v, limit = 2 * 1024 * 1024) { const s = JSON.stringify(v); check(typeof s === 'string' && Buffer.byteLength(s) <= limit, 'PROJECT_RECORD_TOO_LARGE'); return s + '\n'; }
function code(e) { return typeof e?.code === 'string' && /^[A-Za-z0-9_]{1,96}$/.test(e.code) ? e.code : 'PROJECT_OPERATION_FAILED'; }
// Facade refusal for a drifted fact-index observation. Checks the checked
// runtime projection first, then the own-data Core cause; never runs getters.
function factPageChanged(error) {
  const own = (value, key) => value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  if (runtimeRejectionInfo(own(error, 'runtime'))?.reason === 'fact-page-changed') return true;
  for (let cause = error, depth = 0; cause && depth < 4; cause = own(cause, 'cause'), depth++) {
    if (own(own(cause, 'coreError'), 'code') === 'fact_page_changed') return true;
  }
  return false;
}
function targetRecordValid(record, projectId, paperId) {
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
function workersOf(meta) { return [meta.worker, ...(Array.isArray(meta.extraWorkers) ? meta.extraWorkers : [])]; }
function isProjectSuperseded(meta) {
  return Boolean(meta && (meta.lifecycle === 'superseded'
    || (typeof meta.supersededByProjectId === 'string' && meta.supersededByProjectId.length > 0)));
}
function isHiddenFromPrimaryDashboard(meta) {
  if (!meta || typeof meta !== 'object') return true;
  if (isSubproject(meta)) return true;
  if (isProjectSuperseded(meta)) return true;
  if (meta.lifecycle === 'staging') return true;
  return false;
}
function assertNotSuperseded(p) {
  check(!isProjectSuperseded(p?.meta), 'PROJECT_SUPERSEDED_READONLY');
}
function isSubproject(meta) {
  if (!meta || typeof meta !== 'object') return false;
  if (typeof meta.parentProjectId === 'string' && meta.parentProjectId.length > 0) return true;
  if (Number.isInteger(meta.depth) && meta.depth >= 1) return true;
  return meta.projectKind === 'subproject';
}
// Delegated subprojects are created synchronously by parent Main without a Host setup task.
// Accept both new records (confirmed/confirmed) and legacy disk records (not-attempted/settled).
function setupTaskSettled(meta) {
  if (!meta) return false;
  if (meta.taskCreation === 'confirmed' && meta.taskSettlement === 'confirmed') return true;
  return isSubproject(meta) && meta.taskId === null
    && ['not-attempted', 'confirmed'].includes(meta.taskCreation)
    && ['settled', 'confirmed'].includes(meta.taskSettlement);
}
function workerRecordValid(worker, workerId) {
  if (!(object(worker) && worker.workerId === workerId && object(worker.assignment) && object(worker.start) && Array.isArray(worker.runs))) return false;
  if (Object.hasOwn(worker, 'dispatchEnabled') && typeof worker.dispatchEnabled !== 'boolean') return false;
  if (Object.hasOwn(worker, 'label')) {
    try { if (normalizeWorkerLabel(worker.label) !== worker.label) return false; } catch { return false; }
  }
  return true;
}
function validResearchMode(mode) { return mode === 'default' || mode === 'focused'; }
function projectWorkerPolicy(meta) {
  if (!Object.hasOwn(meta, 'workerPolicy')) return undefined;
  check(object(meta.workerPolicy) && Object.keys(RESEARCH_WORKER_POLICY_DEFAULTS).every(key => Object.hasOwn(meta.workerPolicy, key)), 'PROJECT_WORKER_POLICY_INVALID');
  try { return normalizeResearchWorkerPolicy(meta.workerPolicy); }
  catch { throw failure('PROJECT_WORKER_POLICY_INVALID'); }
}
function workerPolicyPrompt(meta) {
  const policy = projectWorkerPolicy(meta);
  if (!policy) return 'Each job has at most three mathematical rounds and a 60-900 second timeout (default 900). For this legacy project, math_project stop is immediate.';
  return `Research worker policy: maxRounds=${policy.maxRounds} (${policy.maxRounds === 0 ? 'unlimited mathematical rounds' : 'maximum mathematical rounds'}), roundTimeoutSeconds=${policy.roundTimeoutSeconds} per mathematical round, roundDelaySeconds=${policy.roundDelaySeconds}, maxConsecutiveFailures=${policy.maxConsecutiveFailures} (${policy.maxConsecutiveFailures === 0 ? 'failure cutoff disabled' : 'consecutive-failure cutoff'}). Omitting start.timeoutSeconds sets no total run time cap; an explicit 60-900 seconds caps the whole run, not each round. math_project_main stop requests a stop at the mathematical round boundary; force=true requests immediate termination.`;
}
function invocation(ctx) { check(typeof ctx?.callToken === 'string' && ctx.callToken && typeof ctx.sessionPath === 'string' && ctx.sessionPath, 'CALLER_UNBOUND'); }
function boundedFor(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure('PROJECT_CONTROL_TIMEOUT')), ms); })]).finally(() => clearTimeout(timer));
}
function mathematicalUnsettled(record) {
  return CORE_MUTATIONS.has(record.operation) && (record.mathematicalUnsettled === true
    || record.outcome?.state === 'pending' || record.outcome?.failure?.runtime?.indeterminate === true);
}
function resourceUnsettled(record) {
  return record.pending !== false || record.phase !== 'finished' || !record.cleanup?.confirmed || !record.settlement?.confirmed
    || !['succeeded', 'failed', 'not-started', 'pending'].includes(record.outcome?.state)
    || record.outcome?.failure?.runtime?.startOutcome === 'unknown' || record.outcome?.failure?.runtime?.cleanup?.confirmed === false;
}
function coreUnsettled(record) { return mathematicalUnsettled(record) || resourceUnsettled(record); }
function jobUnsettled(value) {
  return !['finished', 'failed', 'stopped', 'interrupted'].includes(value.state) || value.coordinatorActive !== false
    || value.cleanupPending !== false || value.runtimeCleanupPending !== false || value.indeterminate !== false
    || Object.hasOwn(value, 'candidateSettlement') && value.candidateSettlement !== null
    || value.finalizing !== false || value.coreTaskCreatePending !== false || value.coreTaskSettlementPending !== false || value.recoveryUnsettled === true;
}

// Own-data snapshot before authority awaits. No model, filesystem or Core access.
function snapshotPlanData(value, errCode = 'PROJECT_INVALID_INPUT', depth = 0) {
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

export async function createProjectService(sdk, { contexts, profiles, research, createCore, literature, createMainSession = createProjectMainSession, summaryWriter, explorerSessions = null, deferHistoricalWork = false, timeouts = {}, onAfterRefinementWorkerLaunch = null, onSuccessionPhase = null } = {}) {
  check(contexts?.prepare && contexts?.prepareProjectWorkspace && contexts?.assignWorkerTask && profiles && research?.startWorkerRun
    && research?.projectWorkerStatus && research?.stopProjectWorker && typeof createCore === 'function' && literature?.search
    && typeof createMainSession === 'function', 'PROJECT_DEPENDENCY_MISSING');
  const positiveMs = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
  const CONTROL_MS = positiveMs(timeouts.controlMs, PROJECT_CONTROL_MS), CORE_QUEUE_WAIT_MS = positiveMs(timeouts.coreQueueWaitMs, PROJECT_CORE_QUEUE_WAIT_MS);
  const bounded = (promise, ms = CONTROL_MS) => boundedFor(promise, ms);
  const { dataDir } = sdk;
  const store = createContextStore(dataDir), projects = new Map(), damaged = new Set();
  const replyRetirements = new Set();
  const idempotency = createIdempotencyStore({ dataDir });
  const lineages = createProjectLineageService({ dataDir });
  const ownedExplorerSessions = explorerSessions ? null : createResearchSessions(sdk);
  const explorerService = typeof profiles?.getExplorerSelection === 'function'
    ? createExplorerService({ sdk, sessions: explorerSessions || ownedExplorerSessions, profiles })
    : null;
  const referenceReader = createProjectReferenceReader({
    sdk,
    store,
    createCore,
    resolveMounted: async id => {
      const loaded = projects.get(id);
      if (loaded) return Array.isArray(loaded.meta.referenceProjects) ? loaded.meta.referenceProjects : [];
      try {
        const meta = await store.readJson(`${BASE}/${id}/project.json`);
        return Array.isArray(meta?.referenceProjects) ? meta.referenceProjects : [];
      } catch {
        return [];
      }
    },
  });
  async function resolveProofProjectState(projectId) {
    const loaded = projects.get(projectId);
    let meta = loaded?.meta ?? null;
    if (!meta) {
      try { meta = await store.readJson(`${BASE}/${projectId}/project.json`); }
      catch { meta = null; }
    }
    const liveGoal = goals?.peekState(projectId) ?? null;
    let goalState = liveGoal?.state ?? null;
    let goalId = liveGoal?.goalId ?? null;
    let completionFactIds = Array.isArray(liveGoal?.completion?.factIds) ? [...liveGoal.completion.factIds] : [];
    let completionAt = Number.isSafeInteger(liveGoal?.completion?.at) ? liveGoal.completion.at : null;
    if (!goalState || goalState === 'unmanaged' || liveGoal?.historicalDeferred === true || (goalState === 'completed' && completionFactIds.length === 0)) {
      let g = null;
      try { g = await store.readJson(`research/main-controls/${projectId}.json`); }
      catch { g = null; }
      if (!object(g)) {
        try { g = await store.readJson(`${BASE}/${projectId}/goal.json`); }
        catch { g = null; }
      }
      if (object(g)) {
        if (typeof g.state === 'string') goalState = g.state;
        if (typeof g.goalId === 'string') goalId = g.goalId;
        if (object(g.completion) && Array.isArray(g.completion.factIds)) {
          completionFactIds = [...g.completion.factIds];
          if (Number.isSafeInteger(g.completion.at)) completionAt = g.completion.at;
        } else if (Array.isArray(g.completionFactIds)) {
          completionFactIds = [...g.completionFactIds];
        }
      }
    }
    let problemText = null;
    try { problemText = (await store.read(`context/projects/${projectId}/shared/PROBLEM.md`)).toString('utf8'); }
    catch {
      try { problemText = (await store.read(`context/projects/${projectId}/main/PROBLEM.md`)).toString('utf8'); }
      catch { problemText = null; }
    }
    return {
      exists: Boolean(meta),
      state: goalState || 'unmanaged',
      goalId,
      completionFactIds,
      completionAt,
      title: typeof meta?.title === 'string' ? meta.title : null,
      lifecycle: typeof meta?.lifecycle === 'string' ? meta.lifecycle : null,
      isSuperseded: isProjectSuperseded(meta),
      problemText,
    };
  }
  // Shared per-project serializer coordinating fact_revoke against atomic Proof Artifact publish/restore
  // (Blocker 02 fix: guarantees linearizable joint atomicity without holding the lock across slow Core reads).
  const factMutationLocks = new Map();
  function withFactMutationLock(projectId, fn) {
    const prev = factMutationLocks.get(projectId) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    factMutationLocks.set(projectId, tail);
    tail.finally(() => {
      if (factMutationLocks.get(projectId) === tail) factMutationLocks.delete(projectId);
    });
    return run;
  }
  const proofArtifacts = createProofArtifactService({
    sdk,
    store,
    createCore,
    withFactMutationLock,
    resolveProjectState: resolveProofProjectState,
  });
  const INTERNAL_REVOKE_AUTHORITY = Object.freeze({});
  let horizonRevocationNotifier = null;
  function setHorizonRevocationNotifier(fn) {
    horizonRevocationNotifier = typeof fn === 'function' ? fn : null;
  }
  let paperRevocationNotifier = null;
  function setPaperRevocationNotifier(fn) {
    paperRevocationNotifier = typeof fn === 'function' ? fn : null;
  }
  async function broadcastFactRevocation({ projectId, revokedFactIds = [], reason = '', actor = 'main', skipBranchMark = false } = {}, internalGrant = null) {
    const revList = Array.isArray(revokedFactIds) ? [...new Set(revokedFactIds.filter(Boolean))] : [];
    if (!projectId || revList.length === 0) {
      return { projectId: projectId || null, revokedFactIds: [], affectedArtifacts: [], affectedBranches: [], affectedPapers: [] };
    }
    let affectedArtifacts = [];
    try {
      const refreshed = await proofArtifacts.list({ projectId, refreshValidity: true });
      affectedArtifacts = (refreshed.artifacts || [])
        .filter((a) => a.currentValidity?.status === 'invalid')
        .map((a) => ({
          artifactId: a.artifactId,
          artifactFamilyId: a.artifactFamilyId,
          artifactKind: a.artifactKind,
          isCanonical: a.isCanonical,
          revokedFactIds: a.currentValidity?.revokedFactIds || [],
        }));
    } catch { /* non-fatal broadcast */ }

    let affectedBranches = [];
    if (!skipBranchMark) {
      try {
        const br = await proofRefinement.markRevokedFactsImpact(
          { projectId, revokedFactIds: revList, reason, actor },
          internalGrant === INTERNAL_REVOKE_AUTHORITY ? INTERNAL_REVOKE_AUTHORITY : null,
        );
        affectedBranches = br.affectedBranches || [];
      } catch { /* non-fatal broadcast */ }
    }

    let affectedPapers = [];
    if (typeof paperRevocationNotifier === 'function') {
      try {
        const pr = await paperRevocationNotifier({ projectId, revokedFactIds: revList, reason });
        affectedPapers = pr?.affectedPapers || [];
      } catch { /* non-fatal broadcast */ }
    }

    if (horizonRevocationNotifier) {
      try { await horizonRevocationNotifier({ projectId, revokedFactIds: revList, affectedArtifacts }); }
      catch { /* Archive reminders never block fact correction. Detail reads always recheck sources. */ }
    }
    return { projectId, revokedFactIds: revList, affectedArtifacts, affectedBranches, affectedPapers };
  }

  const proofRefinement = createProofRefinementService({
    sdk,
    dataDir,
    createCore,
    proofArtifacts,
    verifyGoalCoverage: input => research.verifyGoalCoverage(input),
    withFactMutationLock,
    resolveProjectState: resolveProofProjectState,
    internalRevokeAuthority: INTERNAL_REVOKE_AUTHORITY,
    onBranchScopeUpdated: ({ projectId, branchId, allowedFactIds }) => {
      research.syncRefinementScope?.(projectId, branchId, allowedFactIds);
    },
    onFactsRevoked: async ({ projectId, revokedFactIds, reason, actor }) => broadcastFactRevocation({
      projectId,
      revokedFactIds,
      reason,
      actor,
      skipBranchMark: true,
    }),
  });
  async function assertReferenceProjectsExist(refs) {
    for (const ref of refs) {
      if (projects.has(ref.projectId)) continue;
      let exists = false;
      try {
        await store.readJson(`${BASE}/${ref.projectId}/project.json`);
        exists = true;
      } catch {
        exists = false;
      }
      check(exists, 'PROJECT_REFERENCE_NOT_FOUND');
    }
  }
  let goals = null;
  const subprojectAuthorities = new WeakMap();
  const explorerReadAuthorities = new WeakMap();
  const refinerReadAuthorities = new WeakMap();
  const EXPLORER_READ_TOOL_SET = new Set(EXPLORE_APP_READ_TOOLS);
  const EXPLORER_CORE_READ_OP_SET = new Set(EXPLORE_CORE_READ_OPS);
  const REFINER_READ_TOOL_SET = new Set(REFINER_READ_TOOLS);
  const REFINER_CORE_READ_OP_SET = new Set(['fact_get', 'fact_search', 'fact_graph_map', 'graph_neighbors', 'gm_search', 'gm_recent', 'gm_get']);
  const refinerSessionsByPath = new Map();
  const refinerWakeQueues = new Map();
  const SUBPROJECT_INTERNAL_OPS = new Set([
    'subproject_mount_seeds', 'subproject_export_bundle', 'subproject_provenance',
    'seed_mount_closure', 'seed_invalidate', 'seed_status',
    'fact_list', 'fact_get', 'fact_list_page', 'gm_recent', 'subgoal_list',
  ]);
  const subprojectsOf = parentId => [...projects.values()].filter(c => c.meta.parentProjectId === parentId);
  const subprojectSummaryCache = new Map();
  let closing = false, disposed = false, disposal, disposeComplete = false, disposeScopeObservation = false;
  let drainingPublication = false, goalActions = 0;
  const publicationGuards = new WeakSet();
  let monitorActivation = 0;
  const nextMonitorActivation = () => ++monitorActivation;
  const monitorWorkerStarts = new WeakMap();
  // Process-specific ownership. Restoring a Project journal never makes this
  // instance the owner of its setup task or of its previous worker's stop.
  const freshProjects = new WeakSet(), workerRunsStartedHere = new WeakMap();
  const dashboardSetupProofs = new WeakMap(), workspaceDashboardGrants = new WeakMap();
  let savedFollowChoice = null, savedFollowReader = null; // nomination is not a live grant or a terminal archive
  const ownerVerificationCache = new WeakMap(), dashboardHistoryPreparations = new WeakMap();
  const dashboardReadCache = new WeakMap();
  async function sharedDiskFingerprint(projectId, graph = false) {
    const sharedRoot = store.absolute(`context/projects/${projectId}/shared`);
    const statSig = async (rel) => {
      try {
        const st = await fsPromises.lstat(path.join(sharedRoot, rel), { bigint: true });
        return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
      } catch (e) { return e?.code === 'ENOENT' ? '-' : null; }
    };
    const dirList = async (rel) => {
      try { return await fsPromises.readdir(path.join(sharedRoot, rel)); }
      catch (e) { return e?.code === 'ENOENT' ? [] : null; }
    };
    const [subgoals, seeds, imports, revLog, pruneLog, factsDir, revokedDir, prunedDir, gmDir, factsNames, prunedNames, gmNames] = await Promise.all([
      statSig('subgoals.json'),
      statSig('fact_graph/seeds.json'),
      statSig('fact_graph/imports.json'),
      statSig('fact_graph/revocation_log.jsonl'),
      statSig('fact_graph/prune_log.jsonl'),
      statSig('fact_graph/facts'),
      statSig('fact_graph/_revoked'),
      statSig('fact_graph/_pruned'),
      statSig('global_memory'),
      dirList('fact_graph/facts'),
      dirList('fact_graph/_pruned'),
      dirList('global_memory'),
    ]);
    if ([subgoals, seeds, imports, revLog, pruneLog, factsDir, revokedDir, prunedDir, gmDir, factsNames, prunedNames, gmNames].some(v => v === null)) return null;
    const gmFiles = gmNames.filter(n => n.endsWith('.jsonl')).sort();
    const gmStats = await Promise.all(gmFiles.map(async (name) => {
      try {
        const st = await fsPromises.lstat(path.join(sharedRoot, 'global_memory', name), { bigint: true });
        return { name, size: st.size, sig: `${name}=${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}` };
      } catch { return null; }
    }));
    if (gmStats.some(v => v === null)) return null;
    const factFiles = factsNames.filter(n => n.endsWith('.md'));
    const factCount = factFiles.length;
    // Directory stamps miss in-place proof edits. Never reuse a graph if even
    // one member cannot be observed. Memory-only views keep their existing cost.
    let factStamp = '';
    if (graph) {
      if (factCount > GRAPH_FACT_LIMIT) return null;
      const hash = createHash('sha256');
      factFiles.sort();
      for (let i = 0; i < factCount; i += 128) {
        const batch = factFiles.slice(i, i + 128);
        const stats = await Promise.all(batch.map(name => statSig(`fact_graph/facts/${name}`)));
        if (stats.some(s => !s || s === '-')) return null;
        hash.update(JSON.stringify([batch, stats]));
      }
      factStamp = hash.digest('hex');
    }
    const prunedCount = prunedNames.filter(n => n.endsWith('.md')).length;
    const gmBytes = gmStats.reduce((acc, item) => acc + item.size, 0n);
    const nonEmpty = factCount > 0 || prunedCount > 0 || gmBytes > 0n;
    const key = [subgoals, seeds, imports, revLog, pruneLog, factsDir, `fc:${factCount}`, factStamp, revokedDir, prunedDir, `pc:${prunedCount}`, gmDir, ...gmStats.map(s => s.sig)].join('|');
    return { key, nonEmpty };
  }
  const archive = createWorkspaceSnapshotArchive(store);
  let archiveHealthy = true, publisher, offTerminal, offWorkerSettlement, offWorkerEvents;
  try { await archive.load(); } catch { archiveHealthy = false; } // A damaged publication cannot prevent Research startup.
  const workspaceCoreWrites = new WeakMap(); // only App-managed shared mutations, not reads / polling
  // Only a confirmed create receipt in this process can own cancellation.
  // Restoring project metadata never restores a setup abort permit.
  const setupAbortOwners = new Map();
  function closeSetupAbort(p) {
    if (setupAbortOwners.get(p.meta.taskId)?.project === p) setupAbortOwners.delete(p.meta.taskId);
  }
  async function withSetupPermit(p, action) {
    // A claimed abort must resolve before we dispatch more setup work. Check
    // and invoke in the same turn so a new claim cannot slip past the fence.
    let owner;
    while ((owner = setupAbortOwners.get(p.meta.taskId))?.project === p && owner.checking) await owner.checking.catch(() => {});
    live(p); check(p.setupPermit, 'PROJECT_SETUP_INTERRUPTED');
    return action?.();
  }
  const location = (p, name = 'project.json') => `${BASE}/${p.meta.projectId}/${name}`;
  const wrap = meta => ({ meta, writes: Promise.resolve(), coreWrites: Promise.resolve(), records: new Map(), mathematicalFences: new Set(), core: null,
    coreQueue: [], coreWaiting: new Set(), coreDraining: false, coreActiveJob: null, controlCoreGate: null,
    control: false, controlWorkers: new Set(), controlTail: Promise.resolve(), coreBusy: false, persistenceFailed: false, coreBlocked: false, jobs: new Set(), scheduleCleanups: new Map(), nonce: null, setup: null, setupPermit: false,
    targets: new Map(), targetWrites: Promise.resolve(), targetControl: Promise.resolve() });
  function save(p, update, updateGuard, updateRecheck) {
    p.meta.revision++;
    const { workspaceFollow: _consent, researchMode: _mode, ...snapshot } = p.meta;
    // Writes queued behind a Main commit must inherit the committed binding,
    // not serialize the old Main again after the guarded rename.
    const rebinding = p.rebindingMain;
    if (rebinding) { delete snapshot.main; delete snapshot.mainRebind; delete snapshot.mainHandoff; }
    const packet = json(snapshot);
    let admissionRefused = false;
    const guard = () => {
      try { updateGuard(); } catch (error) { admissionRefused = true; throw error; }
    };
    const recheck = async () => {
      try { await updateRecheck(); } catch (error) { admissionRefused = true; throw error; }
    };
    const writing = p.writes.catch(() => {}).then(async () => {
      if (update) guard();
      const policies = JSON.stringify({ workspaceFollow: p.meta.workspaceFollow, researchMode: p.meta.researchMode,
        ...(rebinding ? { main: p.meta.main, mainRebind: p.meta.mainRebind, mainHandoff: p.meta.mainHandoff } : {}), ...update });
      const state = policies === '{}' ? packet : `${packet.slice(0, -2)},${policies.slice(1)}\n`;
      check(Buffer.byteLength(state) - 1 <= 2 * 1024 * 1024, 'PROJECT_RECORD_TOO_LARGE');
      if (update) {
        await store.writeGuarded(location(p), state, { guard, recheck });
        Object.assign(p.meta, update);
      } else await store.write(location(p), state, true);
      p.persistenceFailed = false;
    });
    p.writes = writing; writing.catch(() => { if (!admissionRefused) p.persistenceFailed = true; }); return writing;
  }
  const followConsent = createWorkspaceFollowConsent({
    binding: (p, enabled, main) => workspaceFollowBinding(p.meta, enabled ? DASHBOARD_MAIN_IDENTITY : [], main), authorize: authorizeDashboardFollow,
    save: (p, workspaceFollow, guard, recheck) => save(p, { workspaceFollow }, guard, recheck),
    changed: (p, enabled) => followPolicyChanged(p, enabled),
  });
  const getFollowState = followConsent.getState, getFollowStamp = followConsent.getStamp, getFollowArchiveStamp = followConsent.getArchiveStamp;
  function track(p, job) { p.jobs.add(job); job.finally(() => p.jobs.delete(job)).catch(() => {}); return job; }
  function targetExclusive(p, action) {
    const job = p.targetControl.catch(() => {}).then(action);
    p.targetControl = job; job.catch(() => {}); return job;
  }
  function unschedule(p, scheduleId) {
    const prior = p.scheduleCleanups.get(scheduleId);
    if (prior) return prior.promise;
    const cleanup = { removed: false, promise: null };
    p.scheduleCleanups.set(scheduleId, cleanup);
    const isScheduleMissing = error => ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(error?.code)
      || (error?.code === 'APP_HOST_ERROR' && error?.message === 'schedule does not exist or is not accessible');
    cleanup.promise = track(p, Promise.resolve().then(async () => {
      p.meta.scheduleId = scheduleId;
      p.meta.scheduleCleanup = { state: 'pending', error: null, removed: false }; await save(p);
      let receipt;
      try { receipt = await sdk.tasks.unschedule(scheduleId); }
      catch (error) {
        if (!isScheduleMissing(error)) throw error;
        receipt = { ok: true, alreadyRemoved: true };
      }
      if (!receipt?.ok && isScheduleMissing(receipt?.error)) receipt = { ok: true, alreadyRemoved: true };
      check(receipt?.ok === true && !receipt.error, 'PROJECT_SCHEDULE_UNCONFIRMED');
      cleanup.removed = true;
      if (p.meta.scheduleId === scheduleId) p.meta.scheduleId = null;
      p.meta.scheduleCleanup = { state: 'confirmed', error: null, removed: true }; await save(p);
      return receipt;
    }).catch(async error => {
      if (p.scheduleCleanups.get(scheduleId) === cleanup) p.scheduleCleanups.delete(scheduleId);
      p.meta.scheduleCleanup = { state: 'failed', error: code(error), removed: cleanup.removed };
      await save(p).catch(() => {}); throw error;
    }));
    return cleanup.promise;
  }
  function openForBusiness() { check(!closing, 'PROJECT_DISPOSED'); }
  function live(p, publication = false) {
    if (!(publication && drainingPublication && !disposed)) openForBusiness();
    check(!p.persistenceFailed, 'PROJECT_PERSISTENCE_FAILED');
  }
  function ready(p, publication = false) { live(p, publication); check(p.meta.state === 'ready' && p.meta.main?.state === 'ready' && p.meta.main.identityConfirmed === true, 'PROJECT_NOT_READY'); }
  function hasRecord(records, predicate) {
    for (const record of records.values()) if (predicate(record)) return true;
    return false;
  }
  function coreGate(p) { check(!p.detailsDeferred && !p.coreBlocked && !hasRecord(p.records, mathematicalUnsettled) && !p.core?.snapshot().pending, 'PROJECT_CORE_UNSETTLED'); }
  function get(id) { contextId(id); check(!damaged.has(id), 'PROJECT_RECORD_INVALID'); const p = projects.get(id); check(p, 'PROJECT_NOT_FOUND'); return p; }
  function assignmentProjection(value) {
    const unavailable = history => ({ available: false, history, coverage: history, recordingComplete: false });
    if (value === undefined) return unavailable('unknown');
    const uint = n => Number.isSafeInteger(n) && n >= 0;
    try {
      check(object(value) && value.available === true && ['complete', 'since-instrumentation'].includes(value.coverage)
        && (!Object.hasOwn(value, 'recordingComplete') || typeof value.recordingComplete === 'boolean')
        && uint(value.total) && uint(value.omitted) && Array.isArray(value.assignments)
        && value.assignments.length === Math.min(128, value.total) && value.omitted === value.total - value.assignments.length, 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
      const assignments = value.assignments.map(a => {
        check(object(a) && typeof a.sha256 === 'string' && /^[a-f0-9]{64}$/.test(a.sha256) && uint(a.at)
          && (a.lastRun === null || typeof a.lastRun === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(a.lastRun)), 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
        return { sha256: a.sha256, at: a.at, lastRun: a.lastRun, ...(isProjectWorkerId(a.workerId) ? { workerId: a.workerId } : {}),
          ...(Object.hasOwn(a, 'dispatch') ? { dispatch: normalizeWorkerDispatch(a.dispatch) } : {}),
          ...(typeof a.subgoalId === 'string' && SUBGOAL_ID.test(a.subgoalId) ? { subgoalId: a.subgoalId } : {}) };
      });
      return { available: true, coverage: value.coverage, total: value.total, omitted: value.omitted, assignments, recordingComplete: value.recordingComplete !== false };
    } catch { return unavailable('invalid'); }
  }
  function view(p) {
    const policy = projectWorkerPolicy(p.meta);
    const assignmentHistory = assignmentProjection(p.meta.assignmentHistory);
    if (p.persistenceFailed) assignmentHistory.recordingComplete = false;
    const project = w => {
      const worker = { ...w };
      if (object(worker.status)) worker.status = { ...worker.status, submissionDiagnostics: submissionProjection(worker.status.submissionDiagnostics, worker.status.executionPolicy) };
      return worker;
    };
    const workers = workersOf(p.meta).map(project), worker = workers[0];
    const goalState = goals ? goals.peekState(p.meta.projectId)?.state ?? null : null;
    const lineage = normalizeProjectLineage(p.meta, { projectId: p.meta.projectId, goalState });
    return copy({ projectId: p.meta.projectId, taskId: p.meta.taskId, state: p.meta.state, error: p.meta.error,
      ...lineage,
      researchMode: p.meta.researchMode ?? 'default',
      main: p.meta.main, startup: p.meta.startup, worker, workers, ...workerRoster(workers), persistenceFailed: p.persistenceFailed,
      ...(p.meta.setupRecovery ? { setupRecovery: { state: p.meta.setupRecovery.state, error: p.meta.setupRecovery.error,
        originalError: p.meta.setupRecovery.original?.error, originalFailurePhase: p.meta.setupRecovery.original?.main?.failurePhase,
        originalTaskStatus: p.meta.setupRecovery.original?.taskStatus } } : {}),
      scheduleCleanup: p.meta.scheduleCleanup ? {
        state: ['pending', 'confirmed', 'failed'].includes(p.meta.scheduleCleanup.state) ? p.meta.scheduleCleanup.state : 'unknown',
        error: p.meta.scheduleCleanup.error ? code({ code: p.meta.scheduleCleanup.error }) : null,
        removed: p.meta.scheduleCleanup.removed === true,
      } : null,
      assignmentHistory,
      targets: [...p.targets.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, target]) => target),
      coreUnsettled: !!p.detailsDeferred || p.coreBlocked || hasRecord(p.records, coreUnsettled) || !!p.core?.snapshot().pending,
      coreOperations: [...p.records.values()].map(r => ({ operationId: r.operationId, revision: r.revision, operation: r.operation,
        pending: r.pending, outcome: r.outcome?.state, indeterminate: mathematicalUnsettled(r) || r.outcome?.failure?.runtime?.indeterminate === true, mathematicalUnsettled: mathematicalUnsettled(r) })),
      ...(policy ? { workerPolicy: policy } : {}), workerBridge: policy ? 'configured-research-rounds' : 'bounded-three-mathematical-rounds', theoremEstablished: false,
      ...(Array.isArray(p.meta.referenceProjects) && p.meta.referenceProjects.length ? { referenceProjects: p.meta.referenceProjects } : {}),
      ...(lineage.projectKind === 'subproject' ? { parentProjectId: p.meta.parentProjectId ?? null, parentSubgoalId: p.meta.parentSubgoalId ?? null, depth: p.meta.depth ?? 1 } : {}),
      ...(subprojectsOf(p.meta.projectId).length ? {
        subprojects: subprojectsOf(p.meta.projectId).map(c => ({
          childProjectId: c.meta.projectId,
          subgoalId: c.meta.parentSubgoalId ?? null,
          state: c.meta.state,
          goalState: goals ? goals.peekState(c.meta.projectId).state : 'unmanaged',
        })),
      } : {}) });
  }
  let agentsListInflight = null;
  function listAgents() {
    if (agentsListInflight) return agentsListInflight;
    const promise = bounded(sdk.agents.list({ lifecycle: 'all' }));
    agentsListInflight = promise;
    promise.finally(() => { if (agentsListInflight === promise) agentsListInflight = null; }).catch(() => {});
    return promise;
  }
  const ownSessionsInflight = new Map();
  function ownSessions(agentId) {
    const key = agentId ?? '';
    const pending = ownSessionsInflight.get(key);
    if (pending) return pending;
    const query = { scope: 'own', lifecycle: 'all', ownerPluginId: APP, ...(agentId ? { agentId } : {}) };
    const promise = (async () => {
      const result = await bounded(sdk.sessions.list(query));
      const identity = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f]/.test(value);
      check(object(result) && result.ok !== false && !result.error && Array.isArray(result.sessions), 'PROJECT_SESSION_LIST_INVALID');
      // Filter out unrelated malformed rows instead of letting one bad session break all projects.
      const valid = result.sessions.filter(row => object(row) && row.ownerPluginId === APP
        && (row.sessionId === null || identity(row.sessionId)) && identity(row.path)
        && ['active', 'archived'].includes(row.lifecycle) && ['public', 'plugin_private'].includes(row.visibility));
      check(new Set(valid.filter(row => row.sessionId !== null).map(row => row.sessionId)).size === valid.filter(row => row.sessionId !== null).length
        && new Set(valid.map(row => row.path)).size === valid.length, 'PROJECT_SESSION_LIST_INVALID');
      return valid;
    })();
    ownSessionsInflight.set(key, promise);
    promise.finally(() => { if (ownSessionsInflight.get(key) === promise) ownSessionsInflight.delete(key); }).catch(() => {});
    return promise;
  }
  function orderedOperator(action) {
    const next = (operatorQueues.get(dataDir) ?? Promise.resolve()).catch(() => {}).then(() => {
      openForBusiness(); return action();
    });
    operatorQueues.set(dataDir, next);
    next.finally(() => { if (operatorQueues.get(dataDir) === next) operatorQueues.delete(dataDir); }).catch(() => {});
    return next;
  }
  async function readOperatorAnswers() {
    let record;
    try { record = await store.readJson(OPERATOR_PATH); }
    catch (e) { if (e.code === 'ENOENT') return {}; throw failure('PROJECT_OPERATOR_PROFILE_UNAVAILABLE'); }
    fields(record, ['schemaVersion', 'answers']);
    check(record.schemaVersion === 1, 'PROJECT_OPERATOR_PROFILE_INVALID');
    return updateOperatorAnswers(record.answers, {});
  }
  function operatorView(answers) {
    return { scope: 'app', answers, fields: [...operatorFields], operatorProfile: renderOperatorProfile(answers), sharing: OPERATOR_SHARE };
  }
  async function authorizeOperator(ctx) {
    invocation(ctx);
    const { sessionPath, sessionId, callToken } = ctx;
    check(sessionPath.length <= 4096 && !/[\x00-\x1f]/.test(sessionPath) && sessionPath.trim() && callToken.trim(), 'CALLER_UNBOUND');
    check(ctx.document == null && ctx.principal?.kind !== 'app' && ctx.appId == null, 'PROJECT_OPERATOR_DENIED');
    const own = await ownSessions();
    openForBusiness();
    check(ctx.callToken === callToken && ctx.sessionPath === sessionPath && ctx.sessionId === sessionId
      && !own.some(row => row.path === sessionPath || (sessionId && row.sessionId === sessionId)), 'PROJECT_OPERATOR_DENIED');
    return Object.freeze({ role: 'operator', agentId: operatorKey(ctx) });
  }
  async function operatorRead(ctx) {
    return orderedOperator(async () => {
      await authorizeOperator(ctx);
      const answers = await readOperatorAnswers();
      openForBusiness();
      return operatorView(answers);
    });
  }
  async function operatorSave(args, ctx) {
    fields(args, ['answers']);
    const descriptor = Object.getOwnPropertyDescriptor(args, 'answers');
    check(Reflect.ownKeys(args).length === 1 && descriptor?.enumerable && Object.hasOwn(descriptor, 'value'), 'PROJECT_INVALID_INPUT');
    const patch = descriptor.value;
    // Validate and detach before the queue waits; preserve null removals.
    const answers = updateOperatorAnswers({}, patch);
    const updates = Object.fromEntries(Reflect.ownKeys(patch).map(key => [key, Object.hasOwn(answers, key) ? answers[key] : null]));
    check(Object.keys(updates).length > 0, 'PROJECT_OPERATOR_PROFILE_INVALID');
    return orderedOperator(async () => {
      await authorizeOperator(ctx);
      const next = updateOperatorAnswers(await readOperatorAnswers(), updates);
      openForBusiness();
      try { await store.write(OPERATOR_PATH, json({ schemaVersion: 1, answers: next }), true); }
      catch { throw failure('PROJECT_OPERATOR_PROFILE_UNAVAILABLE'); }
      return operatorView(next);
    });
  }
  function assertMainAgent(listed, agentId) {
    const matches = listed?.ok !== false && !listed?.error && Array.isArray(listed?.agents) ? listed.agents.filter(a => a.id === agentId) : [];
    check(matches.length === 1 && matches[0].state === 'active' && matches[0].deletedAt == null
      && matches[0].ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].visibility)
      && matches[0].plugin?.ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].plugin?.visibility)
      && matches[0].plugin?.kind === 'role' && matches[0].plugin?.roleId === 'main', 'PROJECT_MAIN_DENIED');
  }
  async function authorize(p, ctx, mainOnly = false, admission = () => {}, { readOnly = false, finalStatus = false, prefetchedOwn = null, dashboardDocument = null, confirmLifecycle = false } = {}) {
    invocation(ctx);
    const assertAdmission = () => { admission(); if (!(readOnly && finalStatus && disposeComplete)) openForBusiness(); };
    assertAdmission();
    // Read-only evidence cannot authorize against an in-place changed binding.
    // Capture scalar values before even the initial asynchronous own-session list.
    const captured = readOnly ? p.meta.main : null, projectState = p.meta.state;
    const identityKeys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed'];
    const before = captured ? Object.fromEntries(identityKeys.map(key => [key, captured[key]])) : null;
    const binding = readOnly ? captured : p.meta.main;
    const mainReady = p.meta.state === 'ready' && binding?.state === 'ready' && binding.identityConfirmed;
    let mainRoute = mainReady && binding.sessionPath === ctx.sessionPath;
    if (mainReady && !mainRoute && binding.agentId) {
      const mainOwn = await ownSessions(binding.agentId); assertAdmission();
      mainRoute = mainOwn.some(row => row.path === ctx.sessionPath && row.sessionId !== null && row.sessionId === binding.sessionId);
    }
    if (mainReady && mainRoute) {
      const identitySdk = readOnly ? { sessions: Object.fromEntries(['get', 'list'].map(name => [name, async ref => {
        assertAdmission(); const value = await sdk.sessions[name](ref); assertAdmission(); return value;
      }])) } : sdk;
      const directPath = !confirmLifecycle && binding.sessionPath === ctx.sessionPath;
      let info = directPath
        ? await readFastSessionInfo(identitySdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' })
        : await readResearchSessionInfo(identitySdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
      assertAdmission();
      if (directPath && info.path !== binding.sessionPath) {
        info = await readResearchSessionInfo(identitySdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
        assertAdmission();
      }
      check(info.sessionId === binding.sessionId && info.cwd === binding.cwd && info.agentId === binding.agentId
        && (info.kind === undefined || info.kind === binding.kind) && info.lifecycle === 'active', 'PROJECT_MAIN_DENIED');
      const listed = await listAgents(); assertAdmission();
      assertMainAgent(listed, binding.agentId);
      if (readOnly) {
        check(before && p.meta.main === binding && projectState === 'ready' && p.meta.state === 'ready'
          && binding.state === 'ready' && binding.identityConfirmed === true
          && identityKeys.every(key => binding[key] === before[key])
          && ['sessionId', 'agentId', 'cwd', 'namespace', 'visibility', 'ownerPluginId'].every(key => info[key] === before[key])
          && (info.kind === undefined || info.kind === before.kind), 'PROJECT_MAIN_DENIED');
        // Host-confirmed current locator may differ from the unchanged saved
        // locator; reading evidence neither migrates it in memory nor saves it.
      }
      const assertMainCurrent = () => check(p.meta.main === binding && (readOnly || !p.rebindingMain), 'PROJECT_MAIN_DENIED');
      assertMainCurrent();
      if (!readOnly && binding.sessionPath !== info.path) {
        const priorFollow = getFollowState(p);
        binding.sessionPath = info.path;
        if ((priorFollow === 'enabled' || priorFollow === 'disabled') && p.meta.workspaceFollow) {
          p.meta.workspaceFollow = Object.freeze({
            ...p.meta.workspaceFollow,
            binding: workspaceFollowBinding(p.meta, p.meta.workspaceFollow.enabled ? DASHBOARD_MAIN_IDENTITY : []),
          });
        }
        await save(p); assertAdmission();
      }
      if (p.detailsDeferred && !finalStatus) { await ensureProjectDetails(p); assertAdmission(); }
      assertMainCurrent();
      return 'main';
    }
    // Any external (non-App-owned) Hana assistant session may inspect and manage
    // projects as operator; App-owned internal roles and UI/app principals are denied.
    check(!mainOnly && !p.meta.creatorRejected && typeof p.meta.creator?.sessionId === 'string' && p.meta.creator.sessionId
      && (ctx.document == null || readOnly && ctx.document === dashboardDocument) && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
    const own = prefetchedOwn ?? await ownSessions(); assertAdmission();
    check(!own.some(row => row.path === ctx.sessionPath
      || (typeof ctx.sessionId === 'string' && ctx.sessionId && row.sessionId === ctx.sessionId)
      || row.sessionId === p.meta.creator.sessionId), 'PROJECT_OWNER_DENIED');
    if (p.detailsDeferred && !finalStatus) { await ensureProjectDetails(p); assertAdmission(); }
    return 'creator';
  }
  async function boundMain(ctx, { readOnly = false } = {}) {
    invocation(ctx);
    let matches = [...projects.values()].filter(p => p.meta.main?.sessionPath === ctx.sessionPath);
    if (!matches.length) {
      const agentIds = [...new Set([...projects.values()].map(p => p.meta.main?.agentId).filter(Boolean))];
      const own = agentIds.length ? (await Promise.all(agentIds.map(id => ownSessions(id)))).flat() : [];
      matches = [...projects.values()].filter(p => own.some(row => row.path === ctx.sessionPath && row.sessionId !== null && row.sessionId === p.meta.main?.sessionId));
    }
    check(matches.length === 1, 'PROJECT_MAIN_DENIED');
    await authorize(matches[0], ctx, true, undefined, { readOnly }); return matches[0];
  }
  function horizonBinding(p) {
    const { projectId, main } = p.meta;
    const { sessionId, agentId } = main ?? {};
    function assertCurrent() {
      ready(p); assertNotSuperseded(p);
      check(get(projectId) === p && (p.meta.lifecycle == null || p.meta.lifecycle === 'active')
        && !p.rebindingMain && p.meta.mainRebind?.state !== 'creating' && p.meta.main === main
        && main.sessionId === sessionId && main.agentId === agentId, 'PROJECT_MAIN_DENIED');
    }
    assertCurrent();
    return { projectId, agentId, sessionId, goalId: goals?.peekState(projectId)?.goalId, assertCurrent };
  }
  async function horizonMain(projectId, ctx) {
    const p = await boundMain(ctx, { readOnly: true });
    check((projectId === undefined || projectId === p.meta.projectId) && ctx.document == null && ctx.principal?.kind !== 'app'
      && (ctx.sessionId == null || ctx.sessionId === p.meta.main.sessionId), 'PROJECT_MAIN_DENIED');
    return horizonBinding(p);
  }
  async function horizonReceipt(projectId, ctx) {
    const p = get(projectId);
    openForBusiness();
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    const { taskId } = p.meta;
    const input = await store.readJson(location(p, 'input.json'));
    const task = taskId && taskReceipt(p, await bounded(sdk.tasks.get(taskId)));
    const { derivedFrom, startup, lifecycle, setupRecovery } = p.meta;
    check(!isSubproject(p.meta) && (lifecycle == null || lifecycle === 'active'), 'PROJECT_OWNER_DENIED');
    let { state } = p.meta;
    if (!taskId) check(derivedFrom?.mode === 'derive_new_goal', 'PROJECT_TASK_UNCONFIRMED');
    else if (state === 'ready' && setupRecovery) {
      // A manual recovery keeps the failed setup task. Require the original
      // failure and one-use fence, not merely a ready flag or a live Main.
      const original = originalDashboardRecoveryMain(p);
      check(input.startGoal === false && original && task.ok !== false && task.status === 'failed'
        && task.handlerKey === HANDLER, 'PROJECT_TASK_UNCONFIRMED');
      const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null);
      check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId, taskId, sessionId: original.sessionId }),
        'PROJECT_TASK_UNCONFIRMED');
    } else if (task.ok === false || ['failed', 'canceled', 'aborted'].includes(task.status)) state = 'unconfirmed';
    else if (state === 'ready' && task.status !== 'completed') {
      // Project metadata is saved before setup finishes settling the Host task.
      state = ['pending', 'running'].includes(task.status) && !p.meta.taskError ? 'preparing' : 'unconfirmed';
    }
    // The setup input is pinned; worker slots and mounted references can change later.
    const { referenceProjects = [] } = input;
    check(isDeepStrictEqual(input.derivedFrom ?? null, derivedFrom ?? null), 'PROJECT_INVALID_INPUT');
    let problem = input.problem;
    if (derivedFrom) {
      const suffix = '\n\n---\n<!-- Derived Research Goal (seeded from ' + derivedFrom.sourceProjectId + ' / ' + derivedFrom.sourceArtifactId + ') -->\n';
      const marker = problem.lastIndexOf(suffix);
      check(marker > 0 && derivedFrom.mode === 'derive_new_goal', 'PROJECT_INVALID_INPUT');
      problem = problem.slice(0, marker);
    }
    live(p);
    return { projectId, state, taskId, startup: { state: startup?.state }, derivedFrom: derivedFrom ? copy(derivedFrom) : null,
      goalState: goals.peekState(projectId)?.state ?? 'unmanaged', problem, workers: input.workers,
      referenceProjectIds: Array.isArray(referenceProjects) ? referenceProjects.map(ref => ref?.projectId) : null,
      startGoal: input.startGoal };
  }
  async function horizonTarget(projectId) {
    const p = get(projectId), target = horizonBinding(p);
    const info = await readResearchSessionInfo(sdk, { sessionId: target.sessionId }, { namespace: 'home' });
    assertMainAgent(await listAgents(), target.agentId);
    target.assertCurrent();
    check(info.lifecycle === 'active' && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId']
      .every(key => info[key] === p.meta.main[key]), 'PROJECT_MAIN_DENIED');
    return target;
  }
  function boundProjectId(ctx) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath) return null;
    const matches = [...projects.values()].filter(p => p.meta.main?.sessionPath === ctx.sessionPath);
    return matches.length === 1 ? matches[0].meta.projectId : null;
  }
  async function handles(ctx) {
    if (typeof ctx?.sessionPath !== 'string') return false;
    const bindings = [...projects.values()].map(p => p.meta.main).filter(binding => binding?.sessionPath || binding?.sessionId);
    if (bindings.some(binding => binding.sessionPath === ctx.sessionPath)) return true;
    if (!bindings.length) return false;
    const agentIds = [...new Set(bindings.map(binding => binding.agentId).filter(Boolean))];
    const own = agentIds.length ? (await Promise.all(agentIds.map(id => ownSessions(id)))).flat() : [];
    return bindings.some(binding => own.some(row => row.path === ctx.sessionPath && row.sessionId !== null && row.sessionId === binding.sessionId));
  }
  function workerOf(args) { check(args.workerId === undefined || isProjectWorkerId(args.workerId), 'PROJECT_WORKER_DENIED'); }
  // Omission selects worker-1 only for single-worker projects; never guessed for N>1.
  function workerFor(p, args) {
    const all = workersOf(p.meta);
    if (args.workerId === undefined) {
      if (all.length !== 1) throw Object.assign(failure('PROJECT_WORKER_REQUIRED'), workerRoster(all));
      return all[0];
    }
    const worker = all.find(w => w.workerId === args.workerId); check(worker, 'PROJECT_WORKER_DENIED'); return worker;
  }
  // Resolve physical identity even for inactive slots. Gate only a new dispatch, never replay, recovery or stop.
  function assertWorkerEnabled(p, worker) {
    if (worker.dispatchEnabled === false) throw Object.assign(failure('PROJECT_WORKER_DISABLED'), workerRoster(workersOf(p.meta)));
  }
  async function control(p, action, workerId = null) {
    ready(p);
    check(!p.recoveringSetup, 'PROJECT_CONTROL_BUSY');
    if (workerId === null) {
      check(!p.control, 'PROJECT_CONTROL_BUSY');
      p.control = true;
      try { return await action(); } finally { p.control = false; }
    }
    check(!p.controlWorkers.has(workerId), 'PROJECT_CONTROL_BUSY');
    check(!p.control || p.controlWorkers.size > 0, 'PROJECT_CONTROL_BUSY');
    p.controlWorkers.add(workerId);
    p.control = true;
    const previous = p.controlTail;
    let release;
    p.controlTail = new Promise(resolve => { release = resolve; });
    try {
      await previous;
      ready(p);
      return await action();
    } finally {
      p.controlWorkers.delete(workerId);
      if (p.controlWorkers.size === 0 && !p.recoveringSetup) p.control = false;
      release();
    }
  }
  function jobStatus(p, worker, status, runId) {
    check(status?.mode === 'project-worker' && status.projectId === p.meta.projectId && status.workerId === worker.workerId && status.runId === runId,
      'PROJECT_WORKER_MISMATCH'); return copy(status);
  }
  async function refreshWorker(p, worker, stop = false, { force = worker.stopForce === true, guard, history = false } = {}) {
    if (['pending', 'unknown'].includes(worker.start.state) && !worker.start.runId) return null;
    const runId = worker.lastRun, projectId = p.meta.projectId;
    if (!runId) return null;
    if (history) {
      const current = () => {
        live(p);
        check(worker.lastRun === runId && worker.start.runId === runId && worker.runs.includes(runId), 'PROJECT_WORKER_MISMATCH');
      };
      await bounded(research.prepareProjectWorkerHistory({ projectId, workerId: worker.workerId, runId }, current));
      current();
    }
    const status = jobStatus(p, worker, await bounded(stop ? research.stopProjectWorker(projectId, runId, { force }) : research.projectWorkerStatus(projectId, runId)), runId);
    guard?.();
    check(worker.lastRun === runId, 'PROJECT_WORKER_MISMATCH');
    worker.status = status;
    delete worker.statusError;
    if ((!history || worker.start.state === 'started') && !jobUnsettled(status)) worker.start.state = 'settled';
    if (!history) await save(p);
    return status;
  }
  function taskReceipt(p, task) {
    check(task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step' && task.metadata?.projectId === p.meta.projectId
      && typeof task.taskId === 'string' && TASK_ID.test(task.taskId) && (!p.meta.taskId || task.taskId === p.meta.taskId)
      && task.parentSessionId === p.meta.creator?.sessionId && task.parentSessionPath === p.meta.creator?.sessionPath, 'PROJECT_TASK_UNCONFIRMED');
    return task;
  }
  async function settle(p, success) {
    closeSetupAbort(p); // Settlement takes ownership before awaiting a Host receipt.
    if (!p.meta.taskId || !p.meta.creator) return;
    let setupCompleted = false;
    try {
      const current = taskReceipt(p, await bounded(sdk.tasks.get(p.meta.taskId)));
      const expected = success ? 'completed' : 'failed';
      const receipt = ['completed', 'failed', 'canceled', 'aborted'].includes(current.status) ? current
        : taskReceipt(p, await bounded(sdk.tasks[success ? 'complete' : 'fail'](p.meta.taskId,
          success ? { projectId: p.meta.projectId, mainIdentityReady: p.meta.main?.identityConfirmed === true, startup: p.meta.startup.state, theoremEstablished: false }
            : `Project setup failed: ${typeof p.meta.error === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(p.meta.error) ? p.meta.error : 'PROJECT_SETUP_FAILED'}.`)));
      check(receipt.status === expected || ['canceled', 'aborted'].includes(receipt.status), 'PROJECT_TASK_UNCONFIRMED');
      p.meta.taskSettlement = 'confirmed';
      setupCompleted = success && receipt.status === 'completed';
    } catch (error) { p.meta.taskSettlement = 'unknown'; p.meta.taskError = code(error); }
    await save(p);
    return setupCompleted;
  }
  const startupSettled = state => state === 'accepted' || state === 'skipped';
  function setupKickoff(meta, binding, goalInfo, { prefixOnly = false } = {}) {
    const workers = workersOf(meta), { enabledWorkerIds, dispatchHint } = workerRoster(workers);
    return [
      `Hana Math project ${meta.projectId} | workers: ${workers.map(formatWorkerDisplay).join(', ')}. Read ./PROBLEM.md, ./OPERATOR.md, and ./PATHS.json.`,
      dispatchHint ?? `enabledWorkerIds: ${enabledWorkerIds.join(', ')}.`,
      ...(workers.length > 1 ? [
        'Each has its own TASK and local memory; all share global memory and the fact graph. Writes share one project lock.',
        'math_assign and math_project_main start require workerId. math_project_main stop without workerId stops all workers, including disabled slots.',
      ] : []),
      'Use math_subgoal for key mathematical objectives. Link them via dependsOnSubgoalIds, then assign workers via math_assign(subgoalId).',
      ...(prefixOnly ? [] : [researchModeGuidance(meta.researchMode ?? 'default', 'startup')]),
      workerPolicyPrompt(meta),
      ...(Array.isArray(meta.referenceProjects) && meta.referenceProjects.length ? [formatReferenceProjectsPrompt(meta.referenceProjects, { role: 'main' })] : []),
      managedExplorationGuidance(binding.explorer).trim(),
      ...(goalInfo ? [
        `Active Goal ${goalInfo.goalId} (gen ${goalInfo.generation}) | due: control=${goalInfo.controlAt}, audit=${goalInfo.auditAt}. Create subgoals, assign/start workers, and acknowledge exact due points via math_goal_main.`,
      ] : []),
    ].join('\n');
  }
  async function setup(p) {
    try {
      live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED'); p.setupPermit = true;
      const root = taskReceipt(p, await bounded(sdk.tasks.get(p.meta.taskId)));
      check(['pending', 'running'].includes(root.status), 'PROJECT_TASK_INACTIVE');
      await withSetupPermit(p, () => { p.meta.state = 'preparing'; return save(p); });
      const input = await store.readJson(location(p, 'input.json'));
      const prepared = await withSetupPermit(p, () => bounded(contexts.prepare({ projectId: p.meta.projectId, problem: input.problem,
        operatorProfile: input.operatorProfile ?? 'Hana Math project.', workerTask: 'Await assignment by the saved project main.' })));
      check(prepared?.projectId === p.meta.projectId && prepared.state === 'ready' && prepared.reused !== true, 'PROJECT_NOT_FRESH');
      const main = await withSetupPermit(p, () => bounded(contexts.prepareProjectWorkspace({ projectId: p.meta.projectId, role: 'main' })));
      for (const worker of workersOf(p.meta)) await withSetupPermit(p, () => bounded(contexts.prepareProjectWorkspace({ projectId: p.meta.projectId, role: 'worker', workerId: worker.workerId })));
      const cwd = store.absolute(`context/projects/${p.meta.projectId}/main`), kind = `math-project:${p.meta.projectId}:main`;
      check(main?.state === 'ready' && main.cwd === cwd && main.scope === 'project-main' && main.localMemory === null, 'PROJECT_WORKSPACE_MISMATCH');
      // The main helper awaits readback between checkpoints. Fence its Host
      // mutations at dispatch too; an already returned locator stays recorded.
      const sessionMutation = name => (...args) => withSetupPermit(p, () => sdk.sessions[name](...args));
      const setupSdk = {
        ...sdk,
        sessions: {
          ...sdk.sessions,
          create: sessionMutation('create'),
          setActiveTools: sessionMutation('setActiveTools'),
          ...(typeof sdk.sessions.update === 'function' ? { update: sessionMutation('update') } : {}),
        },
      };
      const mainTitle = formatMainSessionTitle({ projectId: p.meta.projectId, title: p.meta.title, problem: input.problem });
      const createMain = () => createMainSession(setupSdk, { profiles, cwd, kind, ...(mainTitle ? { title: mainTitle } : {}), includeGoalTools: true, onState: async state => {
        p.meta.main = copy(state); await save(p);
        await withSetupPermit(p);
      } });
      const binding = await withSetupPermit(p, () => bounded(track(p, createMain())));
      check(binding?.state === 'ready' && binding.identityConfirmed === true && binding.cwd === cwd && binding.kind === kind
        && binding.namespace === 'home' && binding.visibility === 'public' && binding.ownerPluginId === APP && typeof binding.sessionId === 'string', 'PROJECT_MAIN_UNCONFIRMED');
      const autoStartGoal = input.startGoal !== false;
      await withSetupPermit(p, () => { p.meta.main = copy(binding); p.meta.state = 'ready'; return save(p); });
      if (!autoStartGoal) {
        await withSetupPermit(p, () => { p.meta.startup = { state: 'skipped' }; return save(p); });
      } else {
        let goalInfo = null;
        await withSetupPermit(p, () => { p.meta.startup = { state: 'pending' }; return save(p); });
        try {
          goalInfo = await withSetupPermit(p, () => bounded(goals.startFromSetup(p.meta.projectId, binding)));
          const sending = track(p, withSetupPermit(p, () => {
            closeSetupAbort(p); // Startup is being dispatched and cannot be unsent.
            return sdk.sessions.send({ sessionId: binding.sessionId, text: setupKickoff(p.meta, binding, goalInfo) });
          }));
          const sent = await bounded(sending);
          check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath
            && (!sent.sessionId || sent.sessionId === binding.sessionId)
            && (!sent.sessionRef || sent.sessionRef.sessionId === binding.sessionId && sent.sessionRef.sessionPath === binding.sessionPath), 'PROJECT_STARTUP_UNCONFIRMED');
          p.meta.startup = { state: 'accepted' }; await save(p);
        } catch (error) {
          if (goalInfo) await goals.failSetup(p.meta.projectId, error).catch(() => {});
          throw error;
        }
      }
      if (await settle(p, true)) {
        invalidateDashboardProjectAvailability(p.meta.projectId);
        const proof = dashboardSetupProofs.get(p), creator = p.meta.creator;
        if (p.setupPermit && proof?.creator === creator && proof.sessionId === creator.sessionId
          && proof.sessionPath === creator.sessionPath && proof.taskId === p.meta.taskId) grantWorkspaceDashboard(p);
      }
    } catch (error) {
      closeSetupAbort(p);
      p.setupPermit = false;
      if (error?.state?.role === 'main') p.meta.main = copy(error.state);
      if (p.meta.startup.state === 'pending') p.meta.startup = { state: 'unknown', error: code(error) };
      if (p.meta.state !== 'ready') p.meta.state = 'unconfirmed';
      if (p.meta.error !== 'PROJECT_SETUP_CANCELLED') p.meta.error = code(error);
      await save(p).catch(() => {}); await settle(p, false).catch(() => {});
    } finally { closeSetupAbort(p); p.setupPermit = false; dashboardSetupProofs.delete(p); }
  }
  async function create(input, ctx, onQueued) {
    fields(input, ['problem', 'title', 'operatorProfile', 'workerPolicy', 'workers', 'workerLabels', 'researchMode', 'startGoal', 'referenceProjects'], ['problem']); text(input.problem); if (input.operatorProfile !== undefined) text(input.operatorProfile);
    const { researchMode = 'default', ...setupInput } = input;
    check(validResearchMode(researchMode), 'PROJECT_INVALID_INPUT');
    if (Object.hasOwn(input, 'title')) text(input.title, 160);
    if (Object.hasOwn(input, 'startGoal')) check(typeof input.startGoal === 'boolean', 'PROJECT_INVALID_INPUT');
    const inferredWorkers = !Object.hasOwn(input, 'workers') && Array.isArray(input.workerLabels) && input.workerLabels.length > 0
      ? input.workerLabels.length : DEFAULT_PROJECT_WORKERS;
    const workers = Object.hasOwn(input, 'workers') ? input.workers : inferredWorkers;
    check(isProjectWorkerCount(workers), 'PROJECT_INVALID_INPUT');
    let workerLabelsMap = {};
    if (Object.hasOwn(input, 'workerLabels') && input.workerLabels !== null && input.workerLabels !== undefined) {
      try { workerLabelsMap = normalizeWorkerLabelsInput(input.workerLabels, workers); }
      catch { throw failure('PROJECT_INVALID_INPUT'); }
    }
    const referenceProjects = Object.hasOwn(input, 'referenceProjects')
      ? normalizeReferenceProjects(input.referenceProjects)
      : [];
    // New projects always use Danus research rounds; omission means the Danus defaults. Projects persisted
    // without workerPolicy keep their recorded legacy bridge and are never upgraded.
    const workerPolicy = normalizeResearchWorkerPolicy(Object.hasOwn(input, 'workerPolicy') ? input.workerPolicy : {});
    invocation(ctx); openForBusiness();
    if (referenceProjects.length) await assertReferenceProjectsExist(referenceProjects);
    const ownBefore = await ownSessions();
    check(!ownBefore.some(row => row.path === ctx.sessionPath), 'PROJECT_CREATOR_DENIED');
    const projectId = `project-${randomUUID()}`;
    const projectTitle = extractProjectTitle(input.problem, input.title);
    const blank = workerId => ({
      workerId,
      ...(workerLabelsMap[workerId] ? { label: workerLabelsMap[workerId] } : {}),
      assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null,
    });
    const p = wrap({ schemaVersion: 1, projectId, ...(projectTitle ? { title: projectTitle } : {}), revision: 0, state: 'queued', creator: null, taskId: null, taskCreation: 'not-attempted',
      taskSettlement: 'pending', main: null, startup: { state: 'not-sent' }, error: null, workerPolicy, researchMode,
      ...(referenceProjects.length ? { referenceProjects } : {}),
      assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
      worker: blank(WORKER), ...(workers > 1 ? { extraWorkers: PROJECT_WORKER_IDS.slice(1, workers).map(blank) } : {}) });
    projects.set(projectId, p);
    try {
      await store.mkdir(`${BASE}/${projectId}`, true); // exclusive creation, not a lookup of an older project
      freshProjects.add(p);
      await store.write(location(p, 'input.json'), json(setupInput)); await save(p);
      p.meta.taskCreation = 'pending'; await save(p);
      const creating = track(p, Promise.resolve().then(() => {
        live(p); return sdk.tasks.create({ scope: 'session', callToken: ctx.callToken, delivery: 'next-step', handlerKey: HANDLER,
          label: 'Math project setup', metadata: { projectId } });
      }).then(async task => {
        check(task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step' && task.metadata?.projectId === projectId
          && typeof task.taskId === 'string' && TASK_ID.test(task.taskId) && typeof task.parentSessionId === 'string' && task.parentSessionId
          && task.parentSessionPath === ctx.sessionPath, 'PROJECT_CREATOR_UNCONFIRMED');
        p.meta.creator = { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath };
        p.meta.taskId = task.taskId; p.meta.taskCreation = 'confirmed';
        if (!closing && p.meta.state === 'queued') setupAbortOwners.set(task.taskId, { project: p, checking: null });
        await save(p);
        const ownAfter = await ownSessions();
        if ([...ownBefore, ...ownAfter].some(row => row.path === ctx.sessionPath || row.sessionId === task.parentSessionId)) {
          p.meta.creatorRejected = true; await save(p); throw failure('PROJECT_CREATOR_DENIED');
        }
        if (closing || p.meta.state !== 'queued') await settle(p, false);
        return task;
      }));
      const creatorReceipt = await bounded(creating); live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
      // The existing Host receipt plus the own-session exclusion above are
      // the only source of a fresh setup grant. Store no token or invocation.
      if (!p.meta.creatorRejected) dashboardSetupProofs.set(p, Object.freeze({ creator: p.meta.creator,
        sessionId: creatorReceipt.parentSessionId, sessionPath: creatorReceipt.parentSessionPath, taskId: creatorReceipt.taskId }));
      if (onQueued) await onQueued({ projectId, taskId: creatorReceipt.taskId });
      if (input.operatorProfile === undefined) await orderedOperator(async () => {
        // The existing setup task has verified the creator. Freeze the shared
        // profile in input.json before any setup handler can start.
        const profile = renderOperatorProfile(await readOperatorAnswers());
        live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
        if (profile !== null) await store.write(location(p, 'input.json'), json({ ...setupInput, operatorProfile: profile }), true);
      });
      live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
      p.nonce = randomBytes(24).toString('hex');
      const scheduling = track(p, Promise.resolve().then(() => {
        live(p); check(p.meta.state === 'queued' && p.nonce, 'PROJECT_SETUP_INTERRUPTED'); return sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt: Date.now(), label: 'Math project setup once', payload: { projectId, nonce: p.nonce } });
      }).then(async schedule => {
        check(schedule?.pluginId === APP && schedule.scope === 'app' && schedule.handlerKey === HANDLER && typeof schedule.scheduleId === 'string' && schedule.scheduleId.length > 0, 'PROJECT_SCHEDULE_UNCONFIRMED');
        // A handler may already have removed it before schedule() acknowledged.
        if (!p.scheduleCleanups.get(schedule.scheduleId)?.removed) { p.meta.scheduleId = schedule.scheduleId; await save(p); }
        if (closing || p.setup || p.meta.state !== 'queued') await bounded(unschedule(p, schedule.scheduleId));
        return schedule;
      }));
      await bounded(scheduling); live(p); return { state: 'queued', projectId, taskId: p.meta.taskId };
    } catch (error) {
      p.nonce = null; p.meta.error ||= code(error);
      dashboardSetupProofs.delete(p);
      workspaceDashboardGrants.delete(p);
      // Once dispatched, setup owns business state and root-task settlement.
      // A late scheduling/cleanup error remains visible but cannot undo delivery.
      if (!p.setup) { closeSetupAbort(p); p.meta.state = 'unconfirmed'; }
      await save(p).catch(() => {});
      if (!p.setup) await settle(p, false).catch(() => {});
      throw Object.assign(error, { projectId, taskId: p.meta.taskId });
    }
  }
  // Read-only. mainRebind identifies a candidate, not the Goal's prior scheduler.
  function inspectMainHandoff({ projectId, goalId, main: previous }) {
    const p = projects.get(projectId);
    if (!p) return null;
    const { main, mainRebind: attempt, mainHandoff: record } = p.meta;
    const changed = previous.sessionId !== main?.sessionId;
    const ids = { previousSessionId: previous.sessionId, sessionId: main?.sessionId ?? null };
    const mismatch = reason => ({ state: 'mismatch', ...ids, reason });
    if (attempt && attempt.state !== 'bound' && !(attempt.state === 'failed' && attempt.candidate?.createState === 'not-attempted')) {
      const candidate = attempt.candidate?.sessionId;
      return { state: 'unconfirmed', ...ids, candidateSessionId: typeof candidate === 'string' ? candidate : null };
    }
    for (const key of ['agentId', 'cwd', 'kind']) if (previous[key] !== main?.[key]) return mismatch(key);
    if (!changed && !record && !attempt) return null;
    if (!changed && !record && attempt?.state === 'failed') return { state: 'failed', ...ids };
    if (p.persistenceFailed || p.meta.projectId !== projectId || p.meta.state !== 'ready' || main?.state !== 'ready'
      || main.identityConfirmed !== true || previous.identityConfirmed !== true) return mismatch('binding');
    if (!record) return mismatch('mainHandoff');
    if (record.goalId !== goalId) return mismatch('goalId');
    if (record.sessionId !== main.sessionId) return mismatch('sessionId');
    if (typeof record.previousSessionId !== 'string' || !record.previousSessionId || record.previousSessionId === main.sessionId
      || changed && record.previousSessionId !== previous.sessionId) return mismatch('previousSessionId');
    if (changed && previous.sessionPath === main.sessionPath) return mismatch('sessionPath');
    const handoff = { state: changed ? 'committed' : 'aligned', previousSessionId: record.previousSessionId, sessionId: main.sessionId };
    if (changed && Object.hasOwn(record, 'retiredReview')) {
      const r = record.retiredReview;
      if (!object(r) || !Number.isSafeInteger(r.generation) || !Number.isSafeInteger(r.sendGeneration)
        || !(r.sendGeneration > 0 && r.sendGeneration < r.generation) || r.sendId === r.wakeSendId
        || ![r.sendId, r.wakeSendId].every(id => typeof id === 'string' && id.length > 0)
        || attempt?.state !== 'bound' || attempt.previousSessionId !== previous.sessionId
        || attempt.candidate?.sessionId !== main.sessionId || attempt.candidate?.sessionPath !== main.sessionPath) return mismatch('retiredReview');
      handoff.retiredReview = { generation: r.generation, sendGeneration: r.sendGeneration, sendId: r.sendId, wakeSendId: r.wakeSendId };
    }
    return handoff;
  }
  async function confirmRetiredMainIdle(main, guard) {
    const { sessionId } = main;
    const info = await bounded(readResearchSessionInfo(sdk, { sessionId }, { namespace: 'home' })); guard();
    check(info.lifecycle === 'active' && info.path === main.sessionPath && info.agentId === main.agentId
      && info.cwd === main.cwd && info.kind === main.kind, 'MAIN_CONTROL_BINDING_MISMATCH');
    const context = await bounded(Promise.resolve().then(() => sdk.sessions.context({ sessionId })))
      .catch(() => { throw failure('MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED'); });
    guard();
    check(context?.sessionId === sessionId, 'MAIN_CONTROL_BINDING_MISMATCH');
    check(typeof context.isStreaming === 'boolean' && typeof context.isCompacting === 'boolean'
      && Number.isSafeInteger(context.pendingMessageCount), 'MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED');
    check(!context.isStreaming && !context.isCompacting && context.pendingMessageCount === 0, 'MAIN_CONTROL_MAIN_NOT_IDLE');
  }
  async function checkRetiredMain({ projectId, main, guard }, rebindJob) {
    const p = get(projectId), binding = p.meta.main, handoff = p.meta.mainHandoff;
    const { writes, coreWrites, targetWrites } = p;
    const current = (observe = true) => {
      guard(observe);
      ready(p); assertNotSuperseded(p); coreGate(p);
      check(get(projectId) === p && p.meta.main === binding && p.meta.mainHandoff === handoff
        && p.coreWrites === coreWrites && p.targetWrites === targetWrites, 'PROJECT_RECOVERY_CHANGED');
      check(!p.coreBusy && !p.coreDraining && !p.coreWaiting.size && !p.coreQueue.length && !p.mathematicalFences.size
        && ![...p.jobs].some(job => job !== rebindJob) && (!p.control || p.jobs.has(rebindJob)), 'PROJECT_RECOVERY_UNSETTLED');
    };
    const loading = () => { current(false); check(p.writes === writes, 'PROJECT_RECOVERY_CHANGED'); };
    loading(); await bounded(Promise.all([writes, coreWrites, targetWrites])); loading();
    await requireIdleWorkers(p, loading, { reportRun: true });
    current(); await confirmRetiredMainIdle(main, current);
    return current;
  }
  async function resumeWithNewMain(args, ctx) {
    fields(args, ['projectId', 'maxAutomaticContinues'], ['projectId']);
    check(args.maxAutomaticContinues === undefined || Number.isSafeInteger(args.maxAutomaticContinues) && args.maxAutomaticContinues >= 0, 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId), requestedMain = p.meta.main, alreadySwitching = p.rebindingMain;
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    check(!alreadySwitching && p.meta.main === requestedMain, 'PROJECT_CONTROL_BUSY');
    assertNotSuperseded(p);
    let owned = false;
    try {
      const rebindJob = control(p, async () => {
        const old = p.meta.main, projectId = p.meta.projectId, priorHandoff = p.meta.mainHandoff;
        check(!isSubproject(p.meta) && setupTaskSettled(p.meta), 'PROJECT_MAIN_REBIND_UNAVAILABLE');
        check(!p.rebindingMain && !p.goalMutationCount && !p.coreBusy, 'PROJECT_CONTROL_BUSY');
        p.rebindingMain = owned = true;
        let goal = await goals.status({ projectId }, ctx);
        check(goal.mainHandoff?.state !== 'unconfirmed', 'PROJECT_MAIN_REBIND_UNCONFIRMED');
        check(goal.mainHandoff?.state !== 'mismatch', 'MAIN_CONTROL_BINDING_MISMATCH');
        check(goal.mainHandoff?.state !== 'committed' && !['not-sent', 'rejected'].includes(goal.mainHandoff?.wakeState), 'PROJECT_MAIN_HANDOFF_PENDING');
        check(!['pending', 'unknown'].includes(goal.workerStop?.state), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
        const retirement = goal.managed ? await goals.prepareMainHandoff(projectId) : null;
        let checkRetirement;
        if (retirement) {
          check(args.maxAutomaticContinues === undefined, 'MAIN_CONTROL_INVALID_INPUT');
          check(goal.main.sessionId === old.sessionId && goal.main.sessionPath === old.sessionPath, 'MAIN_CONTROL_BINDING_MISMATCH');
          checkRetirement = await checkRetiredMain({ projectId, main: goal.main, guard: retirement.guard }, rebindJob);
          checkRetirement();
        }
        // Pause scheduler input without waiting for the old model turn or stopping Workers.
        if (goal.state === 'active') goal = await goals.pause({ projectId }, ctx);
        check(goal.managed && ['paused', 'stopped', 'blocked'].includes(goal.state), 'PROJECT_MAIN_REBIND_GOAL_UNAVAILABLE');
        const attempt = { state: 'creating', previousSessionId: old.sessionId, candidate: null, error: null };
        const guard = () => {
          ready(p); assertNotSuperseded(p);
          check(get(projectId) === p && p.meta.main === old && p.meta.mainRebind === attempt && p.rebindingMain
            && p.meta.mainHandoff === priorHandoff, 'PROJECT_CONTROL_BUSY');
          if (checkRetirement) checkRetirement();
          else {
            const current = goals.peekState(projectId);
            check(current.goalId === goal.goalId && current.generation === goal.generation, 'MAIN_CONTROL_STALE');
            check(!current.mainDelivery || current.mainDelivery.state === 'settled', 'MAIN_CONTROL_SEND_UNSETTLED');
          }
        };
        p.meta.mainRebind = attempt;
        await save(p);
        let next;
        try {
          guard();
          const rebindTitle = formatMainSessionTitle({ projectId, title: p.meta.title });
          next = await createMainSession(sdk, { profiles, cwd: old.cwd, kind: old.kind, ...(rebindTitle ? { title: rebindTitle } : {}), includeGoalTools: true, onState: async state => {
            attempt.candidate = copy(state);
            await save(p);
            guard();
          } });
          guard();
          check(next?.state === 'ready' && next.identityConfirmed === true && next.sessionId !== old.sessionId && next.sessionPath !== old.sessionPath
            && next.agentId === old.agentId && next.cwd === old.cwd && next.kind === old.kind
            && next.namespace === old.namespace && next.visibility === old.visibility && next.ownerPluginId === APP,
          'PROJECT_MAIN_UNCONFIRMED');
        } catch (error) {
          // The pre-create checkpoint may have lost admission after writing 'pending'.
          if (error.state?.createState === 'not-attempted') attempt.candidate = copy(error.state);
          attempt.state = 'failed'; attempt.error = code(error);
          await save(p); guard();
          throw error;
        }
        await followConsent.rebind(p, next, policy => save(p, { ...policy, main: copy(next), mainRebind: { ...attempt, state: 'bound' },
          mainHandoff: { goalId: goal.goalId, previousSessionId: goal.main.sessionId, sessionId: next.sessionId,
            ...(retirement ? { retiredReview: retirement.retiredReview } : {}) } }, guard, async () => {
          check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
          if (retirement) await confirmRetiredMainIdle(goal.main, guard);
        }));
        workspaceDashboardGrants.delete(p);
        for (const [key, scope] of dashboardSubprojectScopes) if (scope.projectId === projectId) dashboardSubprojectScopes.delete(key);
        invalidateDashboardProjectAvailability(projectId);
        // Drain reply cleanup at shutdown, not in the recovery fence for mathematical work.
        const retiring = retireHorizonTasks(sdk, r => r.projectId === projectId && r.mainSessionId === old.sessionId);
        replyRetirements.add(retiring);
        retiring.finally(() => replyRetirements.delete(retiring)).catch(() => {});
      });
      await track(p, rebindJob);
      return await goals.resume(args, ctx);
    } finally { if (owned) p.rebindingMain = false; }
  }
  async function resumeSetup(args, ctx) {
    const project = !types.isProxy(args) && object(args) && Reflect.ownKeys(args).length === 1
      ? Object.getOwnPropertyDescriptor(args, 'projectId') : null;
    check(project?.enumerable && Object.hasOwn(project, 'value') && typeof project.value === 'string'
      && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(project.value), 'PROJECT_INVALID_INPUT');
    invocation(ctx);
    const p = get(project.value), meta = p.meta;
    live(p);
    const { callToken, sessionId, sessionPath } = ctx, { creator, taskId, main } = meta;
    const caller = () => check(ctx.callToken === callToken && ctx.sessionId === sessionId && ctx.sessionPath === sessionPath
      && typeof creator?.sessionId === 'string' && creator.sessionId.length > 0
      && ctx.document == null && ctx.principal?.kind !== 'app'
      && !meta.creatorRejected, 'PROJECT_OWNER_DENIED');
    caller();
    check(!p.control && p.jobs.size === 0 && !p.setupPermit && !p.nonce && !setupAbortOwners.has(taskId), 'PROJECT_CONTROL_BUSY');
    const id = meta.projectId, lease = {}, fence = location(p, 'setup-recovery.once');
    p.control = true; p.recoveringSetup = lease; // Synchronous admission, not queued replay.
    return track(p, Promise.resolve().then(async () => {
      let snapshot = json(meta), active = true, hostActive = true, claimed = false, dispatched = false;
      const guard = () => {
        live(p); caller();
        check(active && p.recoveringSetup === lease && projects.get(id) === p && p.meta === meta && json(meta) === snapshot, 'PROJECT_RESUME_SETUP_CHANGED');
      };
      const hostGuard = () => { guard(); check(hostActive, 'PROJECT_RESUME_SETUP_CHANGED'); };
      const checked = async action => { hostGuard(); const value = await bounded(action()); hostGuard(); return value; };
      const checkDisk = async () => {
        const onDisk = await checked(() => store.readJson(location(p)));
        check(isDeepStrictEqual(meta, onDisk), 'PROJECT_RESUME_SETUP_CHANGED');
      };
      const failedTask = async () => {
        const task = taskReceipt(p, await checked(() => sdk.tasks.get(taskId)));
        check(task?.ok !== false && task.status === 'failed' && task.handlerKey === HANDLER, 'PROJECT_RESUME_SETUP_TASK_UNCONFIRMED');
      };
      const readPorts = (owner, methods) => Object.fromEntries(methods.map(name => [name, input => checked(() => owner[name](input))]));
      const recoverySdk = { agents: readPorts(sdk.agents, ['list']), models: readPorts(sdk.models, ['listAvailable']),
        tools: readPorts(sdk.tools, ['list']), sessions: readPorts(sdk.sessions, ['get', 'list', 'context', 'getToolSelection', 'setActiveTools']) };
      const verifyMain = () => verifyResumeMain(recoverySdk, main);
      const update = async patch => {
        guard(); Object.assign(meta, patch);
        const writing = save(p); snapshot = json(meta);
        await writing; guard();
      };
      let original;
      try {
        const own = await ownSessions(); guard();
        check(!own.some(row => row.path === sessionPath
          || (typeof sessionId === 'string' && sessionId && row.sessionId === sessionId)
          || row.sessionId === creator.sessionId), 'PROJECT_OWNER_DENIED');
        assertOriginalSetupFailure(meta, workersOf(meta), store.absolute(`context/projects/${id}/main`), `math-project:${id}:main`);
        const files = await checked(() => store.list(`${BASE}/${id}`));
        check(!files.includes('setup-recovery.once'), 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED');
        await failedTask();
        await checked(() => ensureProjectDetails(p));
        check(!p.core && !p.coreBlocked && !p.coreBusy && !p.coreDraining && !p.coreQueue.length && !p.coreWaiting.size
          && !p.records.size && !p.mathematicalFences.size && !p.targets.size, 'PROJECT_RESUME_SETUP_WORK_UNCONFIRMED');
        await checked(() => verifyPristineSetupWorkspace(store, id, main, guard));
        await checkDisk();
        await verifyMain();
        original = copy({ error: meta.error, main, startup: meta.startup, taskStatus: 'failed' });
        const claim = async () => {
          if (claimed) return;
          await checkDisk();
          try {
            // Exclusive across App instances as well as restart. Never remove
            // or reuse it, even if only part of tool reconfiguration took effect.
            await checked(() => store.write(fence, json({ projectId: id, taskId, sessionId: main.sessionId })));
          } catch (error) {
            if (error.code === 'EEXIST') throw failure('PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED');
            throw error;
          }
          claimed = true;
          await update({ setupRecovery: { state: 'configuring', error: null, original } });
          await verifyMain();
        };
        const tools = await checked(() => restoreSetupTools(recoverySdk, { profiles, binding: main, guard: hostGuard, claim, verifyMain }));
        check(claimed, 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED');
        const { toolSelectionFailure: _priorToolError, ...confirmedMain } = main;
        const binding = { ...confirmedMain, state: 'ready', phase: 'ready', error: null, failurePhase: null,
          toolSelection: copy(tools.selection), explorer: copy(tools.explorer) };
        let startGoal = true;
        try {
          const savedInput = await store.readJson(location(p, 'input.json'));
          if (savedInput && savedInput.startGoal === false) startGoal = false;
        } catch {}
        if (!startGoal) {
          await failedTask();
          await checkDisk();
          await verifyRecoveredSetupTools(recoverySdk, binding);
          await verifyMain(); guard();
          const recovered = { ...meta, revision: meta.revision + 1, state: 'ready', error: null, main: binding,
            startup: { state: 'skipped' }, setupRecovery: { state: 'accepted', error: null, original } };
          p.writes = p.writes.then(() => store.writeGuarded(location(p), json(recovered), { guard }));
          try { await p.writes; } catch (error) { p.persistenceFailed = true; throw error; }
          Object.assign(meta, recovered);
          return { state: 'ready', projectId: id, mainSessionId: main.sessionId, taskId, originalTaskStatus: 'failed', startup: 'skipped', theoremEstablished: false };
        }
        // A late/unconfirmed send never updates readiness and can never cause
        // another send, even if the Host responds after this call has ended.
        await update({ startup: { state: 'pending' }, setupRecovery: { state: 'pending', error: null, original } });
        await failedTask();
        await checkDisk();
        await verifyRecoveredSetupTools(recoverySdk, binding);
        await verifyMain(); guard();
        let goalInfo = null;
        try {
          if (!goals.diagnostic(id)) goalInfo = await checked(() => goals.startFromSetup(id, binding));
          const kickoff = setupKickoff(meta, binding, goalInfo);
          dispatched = true;
          const sent = await checked(() => sdk.sessions.send({ sessionId: main.sessionId, text: kickoff }));
          check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === main.sessionPath
            && (!Object.hasOwn(sent, 'sessionId') || sent.sessionId === main.sessionId)
            && (!Object.hasOwn(sent, 'sessionRef') || sent.sessionRef?.sessionId === main.sessionId && sent.sessionRef.sessionPath === main.sessionPath), 'PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN');
        } catch (error) {
          if (goalInfo) await goals.failSetup(id, error).catch(() => {});
          throw error;
        }
        // Publish readiness only after the durable commit; normal business
        // routes continue to see an unconfirmed project until this succeeds.
        const recovered = { ...meta, revision: meta.revision + 1, state: 'ready', error: null, main: binding,
          startup: { state: 'accepted' }, setupRecovery: { state: 'accepted', error: null, original } };
        p.writes = p.writes.then(() => store.writeGuarded(location(p), json(recovered), { guard }));
        try { await p.writes; } catch (error) { p.persistenceFailed = true; throw error; }
        Object.assign(meta, recovered);
        return { state: 'ready', projectId: id, mainSessionId: main.sessionId, taskId, originalTaskStatus: 'failed', startup: 'accepted', theoremEstablished: false };
      } catch (error) {
        hostActive = false; // Invalidate every late helper continuation before doing any failure I/O.
        const reason = dispatched ? 'PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN' : code(error);
        if (claimed) {
          try {
            await update({ startup: dispatched ? { state: 'unknown', error: reason } : original.startup,
              setupRecovery: { state: dispatched ? 'unknown' : 'failed', error: reason, original } });
          } catch { /* The independent fence still denies every subsequent send. */ }
        }
        throw reason === code(error) ? error : failure(reason);
      } finally {
        active = false; p.recoveringSetup = null; p.control = false;
      }
    }));
  }
  const waitingForPublication = new WeakSet(), workerStopVersion = new WeakMap();
  function priorPublication(p, worker, ctx, assertAdmission) {
    const prior = publisher?.waitForProject(p.meta.projectId);
    if (!prior) return null;
    // Wait only for this Project's existing background read. Never wait out an
    // unrelated Core operation, blocked persistence, or historic unsettled record.
    const active = p.coreBusy && dashboardViewAdmissions.get(p.coreSlot?.creatorAdmission)?.publication === true
      ? p.core?.snapshot().current : null;
    if (!active || p.coreBlocked || hasRecord(p.records, record => record.operationId !== active.operationId && coreUnsettled(record))) coreGate(p);
    const stopVersion = workerStopVersion.get(worker);
    let waiting = true;
    const recheck = () => {
      check(waiting, 'PROJECT_CONTROL_TIMEOUT');
      assertAdmission(); ready(p);
      check(workerStopVersion.get(worker) === stopVersion, 'PROJECT_WORKER_UNSETTLED');
    };
    waitingForPublication.add(p); // Existing captures can finish, new ones cannot join this wait.
    return bounded(prior.then(async () => {
      recheck(); await authorize(p, ctx, true, recheck, { readOnly: true }); recheck();
    })).finally(() => { waiting = false; waitingForPublication.delete(p); });
  }
  async function withCoreControlGate(p, assertAdmission, action) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const prev = p.controlCoreGate;
    p.controlCoreGate = prev ? prev.then(() => gate) : gate;
    try {
      let spins = 0;
      while (p.coreBusy && p.coreActiveJob && !p.coreBlocked && !p.detailsDeferred && spins < 8) {
        spins++;
        await bounded(p.coreActiveJob);
        assertAdmission();
        ready(p);
      }
      return await action();
    } finally {
      if (p.controlCoreGate === gate) p.controlCoreGate = null;
      release();
    }
  }
  function historicalRunRefs(p) {
    return workersOf(p.meta).flatMap(w => w.runs.map(runId => ({workerId:w.workerId, runId})));
  }
  async function prepareWorkerAdmission(p, guard) {
    if (!deferHistoricalWork) return;
    const fresh = freshProjects.has(p);
    const checkScope = () => { live(p); guard(); check(projects.get(p.meta.projectId) === p, 'PROJECT_HISTORY_UNCONFIRMED'); return true; };
    checkScope();
    await research.confirmProjectAdmission(p.meta.projectId, historicalRunRefs(p), checkScope, {fresh});
    checkScope();
  }
  function admitMainWorker(p, binding) {
    // An idempotency write can finish after the authorizing Main has been replaced.
    check(p.meta.main === binding && !p.rebindingMain, 'PROJECT_MAIN_DENIED');
    return goals.admit(p.meta.projectId);
  }
  async function assign(args, ctx) {
    fields(args, ['task', 'workerId', 'model', 'thinkingLevel', 'displayTitle', 'subgoalId', 'idempotencyKey'], ['task']); text(args.task); workerOf(args);
    const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);
    const hasDisplayTitle = Object.hasOwn(args, 'displayTitle');
    check(!hasDisplayTitle || typeof args.displayTitle === 'string', 'PROJECT_INVALID_INPUT');
    const displayTitle = hasDisplayTitle ? workerDisplayTitle(args.displayTitle) : undefined;
    const hasSubgoalId = Object.hasOwn(args, 'subgoalId');
    check(!hasSubgoalId || args.subgoalId === null || (typeof args.subgoalId === 'string' && SUBGOAL_ID.test(args.subgoalId)), 'PROJECT_INVALID_INPUT');
    const subgoalId = hasSubgoalId && typeof args.subgoalId === 'string' ? args.subgoalId : null;
    const p = await boundMain(ctx), binding = p.meta.main; live(p); assertNotSuperseded(p); const worker = workerFor(p, args), workerId = worker.workerId, multi = workersOf(p.meta).length > 1;
    if (deferHistoricalWork) { await goals.prepareProject(p.meta.projectId); live(p); }
    const taskContent = args.task.endsWith('\n') ? args.task : args.task + '\n';
    const taskSha = createHash('sha256').update(taskContent).digest('hex');
    let admissionError;
    return idempotency.execute({
      scope: `project:assign:${p.meta.projectId}:${workerId}`,
      key: idempotencyKey,
      payload: { projectId: p.meta.projectId, workerId, taskSha, displayTitle: displayTitle ?? null, subgoalId, model: args.model ?? null, thinkingLevel: args.thinkingLevel ?? null },
      reconcile: async () => {
        // A refused TASK write cannot have committed, even if the old assignment has the same hash.
        if (admissionError) return null;
        if (worker.assignment?.state === 'assigned' && worker.assignment?.sha256 === taskSha) {
          return {
            assigned: true,
            projectId: p.meta.projectId,
            workerId,
            sha256: taskSha,
            dispatch: null,
            subgoalId,
            lastKnownRun: worker.lastRun ? { runId: worker.lastRun, observed: 'project-status-cache', selection: copy(worker.status?.selections?.worker ?? null) } : null,
          };
        }
        return null;
      },
      run: async () => {
        const ticket = admitMainWorker(p, binding);
        const assertAdmission = () => {
          try { assertWorkerEnabled(p, worker); return goals.assertAdmission(ticket); }
          catch (error) { admissionError = error; throw error; }
        };
        return control(p, async () => {
      assertAdmission();
      const publication = priorPublication(p, worker, ctx, assertAdmission);
      if (publication) await publication;
      await withCoreControlGate(p, assertAdmission, async () => {
        assertAdmission(); coreGate(p);
        await prepareWorkerAdmission(p, assertAdmission); assertAdmission(); coreGate(p);
      });
      const requested = Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
      const explicit = Object.keys(requested).length > 0;
      let dispatch;
      if (explicit) {
        check(typeof research.validateWorkerDispatch === 'function', 'DEPENDENCY_MISSING');
        dispatch = await research.validateWorkerDispatch(requested); assertAdmission();
      }
      let subgoalTitle = null;
      if (subgoalId !== null) {
        let subgoalReply;
        try {
          subgoalReply = await queueCore(p, 'subgoal_get', { subgoalId }, ctx, true);
        } catch (error) {
          const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === 'subgoal_get' ? error.cause : error;
          if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === 'subgoal_get' && core.coreError?.code === 'not_found') {
            throw Object.assign(failure('SUBGOAL_NOT_FOUND'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
          }
          throw error;
        }
        assertAdmission();
        check(object(subgoalReply?.subgoal) && subgoalReply.subgoal.subgoalId === subgoalId && typeof subgoalReply.subgoal.status === 'string', 'PROJECT_CORE_INVALID_RESULT');
        check(subgoalReply.subgoal.status === 'active', 'SUBGOAL_NOT_ACTIVE');
        if (typeof subgoalReply.subgoal.title === 'string' && subgoalReply.subgoal.title.trim()) {
          subgoalTitle = subgoalReply.subgoal.title.trim();
        }
      }
      const content = args.task.endsWith('\n') ? args.task : args.task + '\n';
      const sha256 = createHash('sha256').update(content).digest('hex');
      const projectedHistory = assignmentProjection(p.meta.assignmentHistory);
      check(p.meta.assignmentHistory === undefined || projectedHistory.available && projectedHistory.total < Number.MAX_SAFE_INTEGER, 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
      const priorAssignment = copy(worker.assignment);
      worker.assignment = { state: 'pending', sha256 }; await save(p);
      const priorHistory = p.meta.assignmentHistory;
      try {
        live(p); assertAdmission();
        const receipt = await bounded(track(p, contexts.assignWorkerTask(
          { projectId: p.meta.projectId, workerId, task: args.task, ...(subgoalId ? { subgoalId } : {}) },
          { assertAdmission },
        )));
        check(receipt?.state === 'ready' && receipt.projectId === p.meta.projectId && receipt.workerId === workerId && receipt.sha256 === sha256
          && receipt.taskFile === `context/projects/${p.meta.projectId}/workers/${workerId}/TASK.md`
          && (!subgoalId || receipt.subgoalId === subgoalId), 'PROJECT_ASSIGNMENT_UNCONFIRMED');
        const taskPreview = extractSnippet(args.task, 36) || undefined;
        worker.assignment = { state: 'assigned', sha256, taskFile: receipt.taskFile, ...(explicit ? { dispatch: copy(dispatch) } : {}),
          ...(displayTitle !== undefined ? { displayTitle } : {}),
          ...(taskPreview !== undefined ? { taskPreview } : {}),
          ...(subgoalId ? { subgoalId } : {}) };
        const history = copy(priorHistory ? projectedHistory : { available: true, coverage: 'since-instrumentation', total: 0, omitted: 0, assignments: [] });
        history.total++; history.assignments.push({ sha256, at: Date.now(), lastRun: worker.lastRun, ...(multi ? { workerId } : {}), ...(explicit ? { dispatch: copy(dispatch) } : {}), ...(subgoalId ? { subgoalId } : {}) });
        if (history.assignments.length > 128) history.assignments.splice(0, history.assignments.length - 128);
        history.omitted = history.total - history.assignments.length; p.meta.assignmentHistory = history;
        await save(p);
        let advisory;
        if (!hasSubgoalId) {
          const sharedDir = store.absolute(`context/projects/${p.meta.projectId}/shared`);
          const activeSubgoalIds = readLocalSubgoalsSync(sharedDir)
            .filter(sg => sg?.status === 'active' && typeof sg.subgoalId === 'string')
            .map(sg => sg.subgoalId);
          advisory = formatAssignSubgoalAdvisory({ activeSubgoalIds });
        }
        return { assigned: true, projectId: p.meta.projectId, workerId, sha256, dispatch: explicit ? copy(dispatch) : null, subgoalId,
          ...(subgoalTitle ? { subgoalTitle } : {}),
          ...(advisory ? { advisory } : {}),
          lastKnownRun: worker.lastRun ? { runId: worker.lastRun, observed: 'project-status-cache', selection: copy(worker.status?.selections?.worker ?? null) } : null };
      } catch (error) {
        if (priorHistory) {
          p.meta.assignmentHistory = copy(priorHistory);
          if (error !== admissionError) p.meta.assignmentHistory.recordingComplete = false;
        } else delete p.meta.assignmentHistory;
        if (error === admissionError) worker.assignment = priorAssignment;
        else { worker.assignment.state = 'unknown'; worker.assignment.error = code(error); delete worker.assignment.displayTitle; delete worker.assignment.taskPreview; delete worker.assignment.subgoalId; }
        await save(p).catch(() => {}); throw error;
      }
    }, workerId);
      },
    });
  }
  async function setMaxRounds(args, ctx) {
    fields(args, ['projectId', 'maxRounds']);
    check(Number.isSafeInteger(args.maxRounds) && args.maxRounds >= 0, 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    const current = projectWorkerPolicy(p.meta);
    check(current !== undefined, 'PROJECT_LEGACY_POLICY_IMMUTABLE');
    const updated = normalizeResearchWorkerPolicy({ ...current, maxRounds: args.maxRounds });
    const previous = p.meta.workerPolicy;
    p.meta.workerPolicy = updated;
    try { await save(p); }
    catch (error) { p.meta.workerPolicy = previous; throw error; }
    return { projectId: p.meta.projectId, previousMaxRounds: current.maxRounds, workerPolicy: updated,
      workerBridge: 'configured-research-rounds', appliesTo: 'subsequent-worker-starts' };
  }
  async function setResearchMode(args, ctx) {
    fields(args, ['projectId', 'researchMode']);
    const { projectId, researchMode } = args;
    check(validResearchMode(researchMode), 'PROJECT_INVALID_INPUT');
    const p = get(projectId);
    const stable = paperCreatorGuard(p, ctx, 'PROJECT_CONTROL_BUSY');
    const guard = () => {
      stable();
      assertNotSuperseded(p); ready(p);
      check(p.meta.lifecycle !== 'archived', 'PROJECT_SUPERSEDED_READONLY');
      check(p.meta.lifecycle !== 'staging' && !p.recoveringSetup && !p.rebindingMain, 'PROJECT_CONTROL_BUSY');
    };
    const recheck = async () => {
      check(await authorize(p, ctx, false, stable, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      guard();
    };
    return track(p, withFactMutationLock(projectId, async () => {
      await recheck();
      const previousResearchMode = p.meta.researchMode ?? 'default';
      const changed = previousResearchMode !== researchMode;
      let notificationQueued = false;
      if (changed) {
        await save(p, { researchMode }, guard, recheck);
        try { notificationQueued = goals.notifyResearchModeChanged(projectId) === true; }
        catch { /* The mode is committed even if Main cannot be notified. */ }
        publisher?.notify(projectId);
      }
      return { projectId, previousResearchMode, researchMode, changed, notificationQueued };
    }));
  }
  async function configureWorkers(args, ctx) {
    fields(args, ['projectId', 'workers', 'workerLabels', 'enabledWorkerIds'], ['projectId']);
    const hasWorkers = Object.hasOwn(args, 'workers') && args.workers !== undefined && args.workers !== null;
    const hasLabels = Object.hasOwn(args, 'workerLabels') && args.workerLabels !== undefined && args.workerLabels !== null;
    const hasRoster = Object.hasOwn(args, 'enabledWorkerIds') && args.enabledWorkerIds != null;
    check(hasWorkers || hasLabels || hasRoster, 'PROJECT_INVALID_INPUT');
    if (hasWorkers) check(isProjectWorkerCount(args.workers), 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    ready(p);
    check(!p.recoveringSetup, 'PROJECT_CONTROL_BUSY');
    const currentWorkers = workersOf(p.meta);
    const previousCount = currentWorkers.length;
    const targetCount = hasWorkers ? args.workers : previousCount;
    check(targetCount >= previousCount && targetCount <= MAX_PROJECT_WORKERS, 'PROJECT_INVALID_INPUT');
    if (hasRoster) check(isWorkerRoster(args.enabledWorkerIds, targetCount), 'PROJECT_INVALID_INPUT');
    const enabled = hasRoster ? new Set(args.enabledWorkerIds) : null;
    let labelMap = {};
    if (hasLabels) {
      try { labelMap = normalizeWorkerLabelsInput(args.workerLabels, targetCount); }
      catch { throw failure('PROJECT_INVALID_INPUT'); }
    }
    const addedIds = targetCount > previousCount ? PROJECT_WORKER_IDS.slice(previousCount, targetCount) : [];
    for (const workerId of addedIds) {
      await bounded(contexts.prepareProjectWorkspace({ projectId: p.meta.projectId, role: 'worker', workerId }));
      guard();
    }
    // Re-check current worker count after awaits in case another concurrent call mutated slots.
    const latestWorkers = workersOf(p.meta);
    check(latestWorkers.length === previousCount && !p.configuringWorkers, 'PROJECT_CONTROL_BUSY');
    // Never replace a live worker object on rollback: a concurrent admission may still hold it.
    const prevExtra = p.meta.extraWorkers;
    const previous = latestWorkers.map(({ label, dispatchEnabled }) => ({ label, dispatchEnabled }));
    const blank = workerId => ({ workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null });
    if (addedIds.length > 0) {
      const nextExtra = Array.isArray(p.meta.extraWorkers) ? [...p.meta.extraWorkers] : [];
      for (const workerId of addedIds) nextExtra.push(blank(workerId));
      p.meta.extraWorkers = nextExtra;
    }
    for (const w of workersOf(p.meta)) {
      if (enabled) {
        if (enabled.has(w.workerId)) delete w.dispatchEnabled;
        else w.dispatchEnabled = false;
      }
      if (Object.hasOwn(labelMap, w.workerId)) {
        if (labelMap[w.workerId] === null) delete w.label;
        else w.label = labelMap[w.workerId];
      }
    }
    p.configuringWorkers = true;
    try { await save(p); }
    catch (error) {
      if (prevExtra === undefined) delete p.meta.extraWorkers;
      else p.meta.extraWorkers = prevExtra;
      latestWorkers.forEach((w, idx) => {
        for (const [key, value] of Object.entries(previous[idx])) {
          if (value === undefined) delete w[key];
          else w[key] = value;
        }
      });
      throw error;
    } finally { p.configuringWorkers = false; }
    live(p);
    publisher?.notify(p.meta.projectId);
    const finalWorkers = workersOf(p.meta);
    return {
      projectId: p.meta.projectId,
      previousWorkerCount: previousCount,
      workerCount: finalWorkers.length,
      addedWorkers: addedIds,
      ...workerRoster(finalWorkers),
      workers: finalWorkers.map(w => ({ workerId: w.workerId, ...(w.label ? { label: w.label } : {}) })),
    };
  }
  async function attachReference(args, ctx) {
    fields(args, ['projectId', 'referenceProjects']);
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    const normalized = normalizeReferenceProjects(args.referenceProjects, { selfProjectId: p.meta.projectId });
    await assertReferenceProjectsExist(normalized);
    guard();
    const previous = p.meta.referenceProjects;
    const merged = mergeReferenceProjects(previous, args.referenceProjects, { selfProjectId: p.meta.projectId });
    p.meta.referenceProjects = merged.referenceProjects;
    try { await save(p); }
    catch (error) {
      if (previous === undefined) delete p.meta.referenceProjects;
      else p.meta.referenceProjects = previous;
      throw error;
    }
    // Best-effort: if an older Main session does not yet include math_reference_read in its active tools, add it.
    let mainToolsUpdated = false;
    const main = p.meta.main;
    if (main?.state === 'ready' && main.sessionId && typeof sdk?.sessions?.setActiveTools === 'function') {
      const currentRequested = Array.isArray(main.toolSelection?.requested) ? main.toolSelection.requested : null;
      const currentResolved = Array.isArray(main.toolSelection?.resolved) ? main.toolSelection.resolved : null;
      if (currentRequested && !currentRequested.includes(REFERENCE_READ_TOOL) && (!currentResolved || !currentResolved.includes(REFERENCE_READ_TOOL))) {
        try {
          const nextRequested = [...currentRequested, REFERENCE_READ_TOOL];
          const receipt = await bounded(sdk.sessions.setActiveTools({ sessionId: main.sessionId, toolNames: nextRequested }));
          if (receipt?.ok !== false && Array.isArray(receipt?.toolNames)) {
            main.toolSelection = {
              ...main.toolSelection,
              requested: nextRequested,
              resolved: [...receipt.toolNames],
              effective: receipt.effective ?? main.toolSelection.effective,
            };
            await save(p).catch(() => {});
            mainToolsUpdated = true;
          }
        } catch {
          // Non-fatal: active session or legacy host may defer tool refresh
        }
      }
    }
    return {
      projectId: p.meta.projectId,
      readOnlyReference: true,
      referenceProjects: copy(merged.referenceProjects),
      addedProjectIds: merged.addedProjectIds,
      updatedProjectIds: merged.updatedProjectIds,
      mainToolsUpdated,
    };
  }
  async function detachReference(args, ctx) {
    fields(args, ['projectId', 'referenceProjectIds']);
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    const previous = p.meta.referenceProjects;
    const next = detachReferenceProjects(previous, args.referenceProjectIds);
    if (next.referenceProjects.length) p.meta.referenceProjects = next.referenceProjects;
    else delete p.meta.referenceProjects;
    try { await save(p); }
    catch (error) {
      if (previous === undefined) delete p.meta.referenceProjects;
      else p.meta.referenceProjects = previous;
      throw error;
    }
    return {
      projectId: p.meta.projectId,
      referenceProjects: copy(next.referenceProjects),
      removedProjectIds: next.removedProjectIds,
    };
  }
  async function start(args, ctx) {
    fields(args, ['projectId', 'workerId', 'timeoutSeconds', 'model', 'thinkingLevel', 'idempotencyKey'], ['projectId']); workerOf(args);
    const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);
    if (args.timeoutSeconds !== undefined) check(Number.isInteger(args.timeoutSeconds) && args.timeoutSeconds >= 60 && args.timeoutSeconds <= MAX_TIMER_SECONDS, 'INVALID_TIMEOUT');
    const p = get(args.projectId), binding = p.meta.main; await authorize(p, ctx, true); live(p); assertNotSuperseded(p); const worker = workerFor(p, args);
    if (deferHistoricalWork) { await goals.prepareProject(p.meta.projectId); live(p); }
    return idempotency.execute({
      scope: `project:start:${p.meta.projectId}:${worker.workerId}`,
      key: idempotencyKey,
      payload: {
        projectId: p.meta.projectId,
        workerId: worker.workerId,
        assignmentSha: worker.assignment?.sha256 ?? null,
        timeoutSeconds: args.timeoutSeconds ?? null,
        model: args.model ?? null,
        thinkingLevel: args.thinkingLevel ?? null,
      },
      metadata: {
        priorRunIds: Array.isArray(worker.runs) ? [...worker.runs] : [],
      },
      reconcile: async (intent) => {
        const ownership = object(worker.runOwnership) ? worker.runOwnership : {};
        const ownedRunId = (Array.isArray(worker.runs) ? worker.runs : []).findLast((rid) => {
          const meta = ownership[rid];
          return meta && meta.kind === 'goal' && meta.idempotencyKey === intent.key;
        }) ?? null;
        if (!ownedRunId) return null;
        try {
          const runStatus = jobStatus(p, worker, await bounded(research.projectWorkerStatus(p.meta.projectId, ownedRunId)), ownedRunId);
          return copy(runStatus);
        } catch {
          return { runId: ownedRunId, projectId: p.meta.projectId, workerId: worker.workerId, state: worker.status?.state || 'settled' };
        }
      },
      run: async () => {
        const ticket = admitMainWorker(p, binding); let admissionError;
        const assertAdmission = () => { try { return goals.assertAdmission(ticket); } catch (error) { admissionError = error; throw error; } };
        const assertDispatch = () => assertWorkerEnabled(p, worker);
        return control(p, async () => {
      assertAdmission(); assertDispatch();
      const publication = priorPublication(p, worker, ctx, assertAdmission);
      if (publication) await publication;
      await withCoreControlGate(p, assertAdmission, async () => {
        assertAdmission(); coreGate(p); check(worker.assignment.state === 'assigned', 'PROJECT_TASK_UNASSIGNED');
        await prepareWorkerAdmission(p, assertAdmission); assertAdmission(); coreGate(p);
      });
      const displayTitle = workerDisplayTitle(worker.assignment.displayTitle);
      const taskPreview = typeof worker.assignment.taskPreview === 'string' && worker.assignment.taskPreview.trim() ? worker.assignment.taskPreview.trim() : undefined;
      const subgoalId = typeof worker.assignment.subgoalId === 'string' && SUBGOAL_ID.test(worker.assignment.subgoalId) ? worker.assignment.subgoalId : undefined;
      const previous = await refreshWorker(p, worker); assertAdmission();
      check(!['pending', 'unknown'].includes(worker.start.state) && (!previous || !jobUnsettled(previous)), 'PROJECT_WORKER_UNSETTLED');
      const requested = { ...(worker.assignment.dispatch ?? {}), ...Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]])) };
      let dispatch = {};
      if (Object.keys(requested).length) {
        check(typeof research.validateWorkerDispatch === 'function', 'DEPENDENCY_MISSING');
        dispatch = await research.validateWorkerDispatch(requested); assertAdmission();
      }
      assertDispatch();
      const priorStart = copy(worker.start), priorStopRequested = worker.stopRequested, priorStopForce = worker.stopForce;
      const workerPolicy = projectWorkerPolicy(p.meta);
      let backendRejection;
      worker.stopRequested = false; worker.stopForce = false; worker.start = { state: 'pending', runId: null }; await save(p);
      try {
        live(p);
        const job = track(p, Promise.resolve().then(async () => {
          live(p);
          try { assertAdmission(); return await research.startWorkerRun({ projectId: p.meta.projectId, workerId: worker.workerId, ...dispatch, ...(workerPolicy ? { workerPolicy } : {}), ...(args.timeoutSeconds === undefined ? {} : { timeoutSeconds: args.timeoutSeconds }) }, ctx,
            { assertAdmission, assertDispatch, ...(displayTitle !== undefined ? { displayTitle } : {}), ...(taskPreview !== undefined ? { taskPreview } : {}), ...(subgoalId !== undefined ? { subgoalId } : {}), ...(typeof worker.label === 'string' && worker.label ? { workerLabel: worker.label } : {}) }); }
          catch (error) { backendRejection = error; throw error; }
        }).then(async result => {
          contextId(result?.runId); jobStatus(p, worker, result, result.runId);
          workerRunsStartedHere.set(worker, result.runId);
          worker.lastRun = result.runId; if (!worker.runs.includes(result.runId)) worker.runs.push(result.runId);
          worker.runOwnership = object(worker.runOwnership) ? worker.runOwnership : {};
          worker.runOwnership[result.runId] = { kind: 'goal', idempotencyKey: idempotencyKey || null };
          worker.start.runId = result.runId; worker.status = copy(result); await save(p);
          if (closing || worker.stopRequested) return await refreshWorker(p, worker, true, closing ? { force: true } : undefined);
          return result;
        }));
        const result = await bounded(job); worker.start = { state: jobUnsettled(result) ? 'started' : 'settled', runId: result.runId }; await save(p);
        if (!closing && worker.start.runId === result.runId && admissionCanFollow(p, worker, result.runId)) {
          const goal = goals.monitorLifecycle(p.meta.projectId);
          if (goal === null) monitorWorkerStarts.set(worker, { runId: result.runId, order: nextMonitorActivation() });
          // A main/worker admission can renew tracking on any project that was not explicitly unfollowed.
          if ((goal === null || ['active', 'paused', 'stopped', 'completed'].includes(goal?.state)) && dashboardFollowPermits(p) && !lookupWorkspaceGrant(p)) {
            await renewFollowAfterStart(p, worker, result.runId, goal?.state === 'active' ? goal.activation?.order ?? null : null);
          }
          if (goal === null) publisher?.notify(p.meta.projectId); // A very short run can settle before admission returns.
        }
        goals.clearWorkerEvents?.(p.meta.projectId, worker.workerId);
        return copy(result);
      } catch (error) {
        if (error && typeof error === 'object' && !('runId' in error)
          && (error === admissionError || error === backendRejection && (START_REJECTIONS.has(error.code) || research.isWorkerAdmissionRejection?.(error) === true))) {
          worker.start = { ...priorStart, error: code(error) };
          worker.stopRequested = worker.stopRequested || priorStopRequested || false;
          worker.stopForce = worker.stopForce || priorStopForce || false;
          await save(p);
          if (worker.lastRun && (closing || worker.stopRequested)) await refreshWorker(p, worker, true, closing ? { force: true } : undefined).catch(() => {});
          throw error;
        }
        if (typeof error.runId === 'string') { contextId(error.runId); worker.lastRun = error.runId; worker.start.runId = error.runId; if (!worker.runs.includes(error.runId)) worker.runs.push(error.runId); }
        worker.start.state = 'unknown'; worker.start.error = code(error); await save(p).catch(() => {});
        if (worker.start.runId && (closing || worker.stopRequested)) await refreshWorker(p, worker, true, closing ? { force: true } : undefined).catch(() => {});
        throw error;
      }
    }, worker.workerId);
      },
    });
  }
  async function verificationReads(args, ctx) {
    fields(args, ['projectId', 'runId', 'submissionId']);
    const ids = Object.fromEntries(['projectId', 'runId', 'submissionId'].map(key => [key, contextId(args[key])]));
    const p = get(ids.projectId), budget = verificationReadBudget();
    const guard = () => { budget.guard(); openForBusiness(); check(get(ids.projectId) === p, 'PROJECT_NOT_FOUND'); };
    await budget.step(() => authorize(p, ctx, false, guard, { readOnly: true }));
    let workerId;
    const membership = () => {
      guard(); const all = workersOf(p.meta);
      const owners = all.filter(w => w && Array.isArray(w.runs)).flatMap(w => w.runs.filter(id => id === ids.runId).map(() => w.workerId));
      check(all.every(w => object(w) && isProjectWorkerId(w.workerId)) && owners.length === 1 && (workerId === undefined || workerId === owners[0]), 'PROJECT_WORKER_MISMATCH');
      workerId = owners[0];
    };
    membership();
    check(typeof research.projectVerificationReads === 'function', 'PROJECT_READ_AUDIT_UNAVAILABLE');
    const recheck = async () => {
      membership(); await authorize(p, ctx, false, membership, { readOnly: true }); membership();
    };
    // No status/refresh/result/Core/Goal or locator migration on this read-only route.
    return research.projectVerificationReads({ ...ids, workerId }, { recheck, budget });
  }
  async function authorizeRecoveryActor(p, ctx, guard) {
    try {
      const actor = await authorize(p, ctx, false, guard, { readOnly: true });
      if (actor === 'creator' || actor === 'main') return actor;
    } catch (error) {
      if (!isSubproject(p.meta) || !['PROJECT_OWNER_DENIED', 'PROJECT_MAIN_DENIED'].includes(error?.code)) throw error;
      const parent = projects.get(p.meta.parentProjectId);
      check(parent && parent.meta.projectId === p.meta.parentProjectId, 'PROJECT_OWNER_DENIED');
      const parentActor = await authorize(parent, ctx, true, guard, { readOnly: true });
      check(parentActor === 'main', 'PROJECT_OWNER_DENIED');
      if (p.detailsDeferred) await ensureProjectDetails(p);
      return 'parent-main';
    }
    throw failure('PROJECT_OWNER_DENIED');
  }
  async function recheck(args, ctx) {
    fields(args, ['projectId', 'workerId', 'runId']);
    check([Object.prototype, null].includes(Object.getPrototypeOf(args)) && Reflect.ownKeys(args).length === 3
      && ['projectId', 'workerId', 'runId'].every(key => Object.getOwnPropertyDescriptor(args, key)?.enumerable === true
        && Object.hasOwn(Object.getOwnPropertyDescriptor(args, key), 'value')), 'PROJECT_INVALID_INPUT');
    const ids = Object.fromEntries(['projectId', 'workerId', 'runId'].map(key => [key, contextId(args[key])]));
    const p = get(ids.projectId), meta = p.meta, creator = meta.creator, main = meta.main;
    const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath, rejected = meta.creatorRejected, callerPath = ctx?.sessionPath;
    const mainId = main?.sessionId, mainAgent = main?.agentId;
    let worker, members;
    const guard = () => {
      openForBusiness();
      check(projects.get(ids.projectId) === p && p.meta === meta && meta.projectId === ids.projectId
        && meta.creator === creator && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath
        && meta.creatorRejected === rejected && meta.main === main && main?.sessionId === mainId && main?.agentId === mainAgent
        && ctx?.sessionPath === callerPath, 'PROJECT_RECHECK_CHANGED');
      if (!worker) return;
      const all = workersOf(meta), owners = all.flatMap(w => Array.isArray(w?.runs) ? w.runs.filter(id => id === ids.runId).map(() => w) : []);
      check((!Object.hasOwn(meta, 'extraWorkers') || Array.isArray(meta.extraWorkers)) && all.length === members.length && all.every((w, i) => w === members[i])
        && all.every(w => workerRecordValid(w, w?.workerId) && isProjectWorkerId(w.workerId)
          && w.runs.every(id => typeof id === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(id)))
        && new Set(all.map(w => w.workerId)).size === all.length && all.filter(w => w === worker).length === 1
        && worker.workerId === ids.workerId && owners.length === 1 && owners[0] === worker, 'PROJECT_WORKER_MISMATCH');
    };
    // Authorization precedes any run/membership lookup. readOnly prevents locator
    // migration only: creator, bound main, or parent main (for subprojects) may settle cleanup fences.
    await authorizeRecoveryActor(p, ctx, guard); guard();
    members = workersOf(meta); worker = members.find(w => w?.workerId === ids.workerId);
    check(worker, 'PROJECT_WORKER_MISMATCH'); guard();
    check(typeof research.projectWorkerRecheck === 'function', 'PROJECT_RECHECK_UNAVAILABLE');
    return research.projectWorkerRecheck(ids, { guard });
  }
  async function reconcileRuns(args, ctx) {
    fields(args, ['projectId', 'runIds', 'mode'], ['projectId', 'mode']);
    const projectId = contextId(args.projectId);
    check(args.mode === 'inspect' || args.mode === 'apply', 'PROJECT_INVALID_INPUT');
    if (args.runIds !== undefined) {
      check(Array.isArray(args.runIds) && args.runIds.length > 0 && args.runIds.length <= 64, 'PROJECT_INVALID_INPUT');
      args.runIds.forEach(id => check(typeof id === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(id), 'PROJECT_INVALID_INPUT'));
      check(new Set(args.runIds).size === args.runIds.length, 'PROJECT_INVALID_INPUT');
    }
    const p = get(projectId), meta = p.meta, creator = meta.creator, main = meta.main;
    const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath, rejected = meta.creatorRejected, callerPath = ctx?.sessionPath;
    const mainId = main?.sessionId, mainAgent = main?.agentId;
    const guard = () => {
      openForBusiness();
      check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId
        && meta.creator === creator && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath
        && meta.creatorRejected === rejected && meta.main === main && main?.sessionId === mainId && main?.agentId === mainAgent
        && ctx?.sessionPath === callerPath, 'PROJECT_RECONCILE_CHANGED');
    };
    await authorizeRecoveryActor(p, ctx, guard); guard();
    const workers = workersOf(meta);
    const ownerByRun = new Map();
    for (const w of workers) {
      const ids = new Set([...(Array.isArray(w.runs) ? w.runs : []), ...(w.lastRun ? [w.lastRun] : []), ...(w.start?.runId ? [w.start.runId] : [])]);
      for (const runId of ids) {
        check(!ownerByRun.has(runId) || ownerByRun.get(runId) === w, 'PROJECT_WORKER_MISMATCH');
        ownerByRun.set(runId, w);
      }
    }
    const targetRunIds = args.runIds !== undefined ? args.runIds : [...ownerByRun.keys()].sort();
    const targets = targetRunIds.map(runId => {
      const owner = ownerByRun.get(runId);
      check(owner, 'PROJECT_WORKER_MISMATCH');
      return { workerId: owner.workerId, runId };
    });
    if (targets.length === 0) return { projectId, mode: args.mode, projectUpdated: false, allSettled: true, runs: [] };
    check(typeof research.projectWorkerReconcile === 'function', 'PROJECT_RECONCILE_UNAVAILABLE');
    const outcome = await research.projectWorkerReconcile({ projectId, targets, mode: args.mode }, { guard });
    guard();
    let projectUpdated = false;
    if (args.mode === 'apply') {
      for (const row of outcome.runs) {
        if (!row.settled || !row.view) continue;
        const w = ownerByRun.get(row.runId);
        if (!w) continue;
        if (w.lastRun === row.runId || w.start?.runId === row.runId) {
          const nextStatus = copy(row.view);
          const statusChanged = json(w.status ?? null) !== json(nextStatus);
          const startChanged = w.start?.runId === row.runId && w.start.state !== 'settled';
          const statusErrorChanged = Object.hasOwn(w, 'statusError');
          if (startChanged) w.start = { ...w.start, state: 'settled' };
          if (statusChanged) w.status = nextStatus;
          if (statusErrorChanged) delete w.statusError;
          if (startChanged || statusChanged || statusErrorChanged) projectUpdated = true;
        }
      }
      if (projectUpdated) {
        await save(p);
        resetManagedDashboardSlot(createCore, projectId);
      }
    }
    return {
      projectId, mode: args.mode, projectUpdated,
      allSettled: outcome.runs.every(r => r.settled === true),
      runs: outcome.runs.map(({ view: _view, ...rest }) => rest),
    };
  }
  async function ipcUsage(args, ctx) {
    fields(args, ['projectId']);
    const field = Object.getOwnPropertyDescriptor(args, 'projectId');
    check(Reflect.ownKeys(args).length === 1 && field?.enumerable && Object.hasOwn(field, 'value'), 'PROJECT_INVALID_INPUT');
    const p = get(contextId(field.value)), dataRoot = sdk.dataDir, budget = verificationReadBudget();
    const stable = paperCreatorGuard(p, ctx, 'PROJECT_IPC_USAGE_CHANGED');
    const guard = () => { budget.guard(); stable(); check(sdk.dataDir === dataRoot, 'PROJECT_IPC_USAGE_CHANGED'); };
    const recheck = () => budget.step(async () => {
      guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    });
    await recheck();
    let usage;
    try { usage = await budget.step(() => readManagedIpcUsage(dataRoot, guard)); }
    catch { guard(); await recheck(); throw failure('PROJECT_IPC_USAGE_UNAVAILABLE'); }
    await recheck(); guard();
    return usage;
  }
  async function status(projectId, ctx) {
    const p = projectId === undefined ? await boundMain(ctx, { readOnly: true }) : get(projectId);
    if (disposeComplete) {
      // Preserve the closed service's authorized cleanup observation without
      // admitting live work, refreshing runs, or changing ownership records.
      await authorize(p, ctx, false, undefined, { readOnly: true, finalStatus: true });
      return view(p);
    }
    await authorize(p, ctx); openForBusiness();
    for (const worker of workersOf(p.meta)) {
      const runId = worker.lastRun;
      const history = deferHistoricalWork && workerRunsStartedHere.get(worker) !== runId;
      try { await refreshWorker(p, worker, false, { guard: openForBusiness, history }); }
      catch (error) { openForBusiness(); if (worker.lastRun === runId) worker.statusError = code(error); }
      openForBusiness();
    }
    return view(p);
  }
  // Same all-worker set used by stop/complete; no Host reads or record writes.
  function captureWorkerStopScope({ projectId }) {
    const p = get(projectId), meta = p.meta, workers = workersOf(meta);
    const stamp = () => json({ meta: p.meta, control: p.control, jobs: p.jobs.size, failed: p.persistenceFailed });
    const before = stamp();
    check(!closing && p.meta.projectId === projectId && isProjectWorkerCount(workers.length)
      && (!Object.hasOwn(p.meta, 'extraWorkers') || Array.isArray(p.meta.extraWorkers))
      && workers.every((worker, i) => workerRecordValid(worker, PROJECT_WORKER_IDS[i])), 'PROJECT_STOP_SCOPE_INVALID');
    const runId = value => typeof value === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(value);
    const allRuns = workers.flatMap(worker => worker.runs);
    const refsKnown = allRuns.every(runId) && new Set(allRuns).size === allRuns.length;
    const projectKnown = meta.state === 'ready' && meta.main?.state === 'ready' && meta.main.identityConfirmed === true;
    const targets = workers.map(worker => {
      const lastRun = runId(worker.lastRun) ? worker.lastRun : null, start = worker.start;
      const references = worker.lastRun === null ? worker.runs.length === 0 && start.state === 'idle' && (start.runId === null || !Object.hasOwn(start, 'runId'))
        : lastRun !== null && worker.runs.includes(lastRun) && start.runId === lastRun && ['started', 'settled'].includes(start.state);
      return { workerId: worker.workerId, runId: lastRun,
        // Shared jobs also include unrelated Core reads, not just worker starts.
        complete: projectKnown && refsKnown && references && !p.persistenceFailed && !p.control
          && ['unassigned', 'assigned'].includes(worker.assignment.state) };
    });
    check(get(projectId) === p && meta === p.meta && before === stamp(), 'PROJECT_STOP_SCOPE_CHANGED');
    return { targets };
  }
  function observeWorkerStopScope({ projectId, goalId, main, scope, disposeCheck = false }) {
    const p = get(projectId), meta = p.meta, binding = meta.main;
    // The receipt owns the run IDs. Only a committed handoff can change the
    // session used to guard this synchronous observation of those same IDs.
    if (main.sessionId !== binding?.sessionId) {
      check(inspectMainHandoff({ projectId, goalId, main })?.state === 'committed', 'WORKER_STOP_PROJECT_CHANGED');
      main = { ...binding };
    }
    const stamp = () => json({ meta: p.meta, control: p.control, jobs: p.jobs.size, failed: p.persistenceFailed });
    const before = stamp();
    const guard = () => check((!closing || disposeScopeObservation && disposeCheck === true) && !p.persistenceFailed && get(projectId) === p && p.meta === meta && meta.projectId === projectId
      && meta.main === binding && ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(key => binding?.[key] === main?.[key])
      && before === stamp(), 'WORKER_STOP_PROJECT_CHANGED');
    guard();
    const workers = workersOf(meta), runId = value => typeof value === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(value);
    const allRuns = workers.flatMap(worker => Array.isArray(worker?.runs) ? worker.runs : []);
    const refsValid = new Set(allRuns).size === allRuns.length && isProjectWorkerCount(workers.length) && meta.state === 'ready' && binding?.state === 'ready' && binding.identityConfirmed === true
      && (!Object.hasOwn(meta, 'extraWorkers') || Array.isArray(meta.extraWorkers))
      && workers.every((worker, i) => workerRecordValid(worker, PROJECT_WORKER_IDS[i]) && worker.runs.every(runId)
        && new Set(worker.runs).size === worker.runs.length && (worker.lastRun === null || runId(worker.lastRun) && worker.runs.includes(worker.lastRun))
        && ['idle', 'pending', 'unknown', 'started', 'settled'].includes(worker.start.state)
        && (worker.start.runId === null || worker.start.state === 'idle' && !Object.hasOwn(worker.start, 'runId')
          || runId(worker.start.runId) && worker.runs.includes(worker.start.runId))
        && (!['started', 'settled'].includes(worker.start.state) || worker.start.runId !== null && worker.start.runId === worker.lastRun));
    const targets = scope.targets.map(target => {
      const row = (state, reason) => ({ workerId: target.workerId, runId: target.runId, state, reasons: reason ? [reason] : [] });
      if (!refsValid) return row('unknown', 'WORKER_STOP_PROJECT_INVALID');
      if (!target.complete) return row('unknown', 'WORKER_STOP_SCOPE_INCOMPLETE');
      const worker = workers.find(worker => worker.workerId === target.workerId);
      if (!worker) return row('unknown', 'WORKER_STOP_OWNER_MISMATCH');
      if (target.runId === null) return row('settled'); // No run existed at capture; never substitute a later start.
      if (workers.filter(worker => worker.runs.includes(target.runId)).length !== 1 || !worker.runs.includes(target.runId)) return row('unknown', 'WORKER_STOP_OWNER_MISMATCH');
      try {
        const status = research.projectWorkerDiagnostic(projectId, target.runId);
        if (status && typeof status.then === 'function') { Promise.resolve(status).catch(() => {}); return row('unknown', 'WORKER_STOP_DIAGNOSTIC_ASYNC'); }
        guard();
        if (status?.projectId !== projectId || status?.runId !== target.runId || status?.workerId !== target.workerId || status?.mode !== 'project-worker') return row('unknown', 'WORKER_STOP_RUN_INVALID');
        if (worker.start.runId === target.runId && ['pending', 'unknown'].includes(worker.start.state)) return row('unknown', 'WORKER_STOP_START_UNCONFIRMED');
        const state = runSettlementState(status);
        return row(state, state === 'unknown' ? 'WORKER_STOP_RUN_UNKNOWN' : state === 'pending' ? 'WORKER_STOP_RUN_PENDING' : null);
      } catch { return row('unknown', 'WORKER_STOP_DIAGNOSTIC_FAILED'); }
    });
    guard(); return { projectId, targets };
  }
  async function deliverWorkerStop(p, worker, runId, version) {
    const current = () => worker.start.runId === runId && worker.lastRun === runId && workerStopVersion.get(worker) === version;
    if (!runId || !current() || (!closing && !worker.stopRequested)) return;
    try {
      return await refreshWorker(p, worker, true, {
        force: closing || worker.stopForce === true,
        guard: () => check(current(), 'PROJECT_WORKER_MISMATCH'),
      });
    } catch (error) {
      if (current()) worker.statusError = code(error);
      // A failed stop is not a failed launch; a newer force request may already have settled it.
      if (worker.status?.runId === runId) return worker.status;
    }
  }
  async function requestWorkerStops(p, targets, force) {
    // Split delivery at publication of the run ID, before either side awaits persistence.
    // A pending start owns its late receipt; lastRun may still be its predecessor.
    const version = {}, known = [];
    for (const worker of targets) {
      workerStopVersion.set(worker, version);
      worker.stopRequested = true;
      worker.stopForce = worker.stopForce === true || force === true;
      if (worker.start.runId) known.push([worker, worker.start.runId]);
    }
    try { await save(p); } catch (error) { for (const worker of targets) worker.statusError = code(error); }
    for (const [worker, runId] of known) await deliverWorkerStop(p, worker, runId, version);
  }
  async function stop(args, ctx) {
    fields(args, ['projectId', 'workerId', 'force'], ['projectId']); workerOf(args);
    check(!Object.hasOwn(args, 'force') || typeof args.force === 'boolean', 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId); await authorize(p, ctx); openForBusiness();
    check(!p.recoveringSetup, 'PROJECT_CONTROL_BUSY');
    // Omitted workerId stops every worker (Danus `stop <project>`); Goal stop/complete rely on this.
    const targets = args.workerId === undefined ? workersOf(p.meta) : [workerFor(p, args)];
    await requestWorkerStops(p, targets, args.force);
    return view(p);
  }
  async function stopWorkersInternal(projectId, force = false) {
    const p = projects.get(projectId);
    if (!p || closing || p.persistenceFailed) return { requested: true, cleanupPending: false };
    await requestWorkerStops(p, workersOf(p.meta), force);
    const state = view(p), workers = state.workers;
    return {
      requested: workers.every(worker => worker.stopRequested === true),
      cleanupPending: Boolean(state.persistenceFailed || state.coreUnsettled
        || workers.some(worker => worker.statusError || ['pending', 'unknown'].includes(worker.start.state) || worker.lastRun && (!worker.status || jobUnsettled(worker.status)))),
    };
  }
  function queueSubprojectCore(child, operation, args = {}) {
    check(SUBPROJECT_INTERNAL_OPS.has(operation), 'PROJECT_CORE_ADMISSION_DENIED');
    const auth = {
      project: child,
      operation,
      assertActive: () => { live(child); },
      guard: async () => { live(child); ready(child); },
    };
    subprojectAuthorities.set(auth, true);
    return queueCore(child, operation, normalizeProjectCoreArguments(operation, args), null, false, auth);
  }
  function queueExplorerReadCore(p, operation, args, binding) {
    check(EXPLORER_CORE_READ_OP_SET.has(operation), 'EXPLORER_TOOL_DENIED');
    const assertBound = () => {
      live(p); ready(p);
      const current = explorerService?.resolveSession(binding.sessionPath);
      check(current && current.projectId === p.meta.projectId && current.exploreId === binding.exploreId, 'EXPLORER_SESSION_INACTIVE');
      if (operation === 'fact_get') assertNotSuperseded(p);
    };
    const auth = {
      project: p,
      operation,
      assertActive: assertBound,
      guard: async () => { assertBound(); },
    };
    explorerReadAuthorities.set(auth, true);
    const read = queueCore(p, operation, normalizeProjectCoreArguments(operation, args), null, false, auth);
    return operation === 'fact_get' ? read.then(value => { assertBound(); return value; }) : read;
  }
  function queueRefinerReadCore(p, operation, args, bound) {
    check(REFINER_CORE_READ_OP_SET.has(operation), 'REFINER_TOOL_DENIED');
    const assertBound = () => {
      live(p); ready(p);
      check(bound && bound.projectId === p.meta.projectId && typeof bound.branchId === 'string', 'REFINER_SESSION_INACTIVE');
    };
    const auth = {
      project: p,
      operation,
      assertActive: assertBound,
      guard: async () => { assertBound(); },
    };
    refinerReadAuthorities.set(auth, true);
    return queueCore(p, operation, normalizeProjectCoreArguments(operation, args), null, false, auth);
  }
  const dashboardAdmissions = new WeakSet(), dashboardMemoryAdmissions = new WeakSet(), dashboardViewAdmissions = new WeakMap(), largeFactgraphProjects = new WeakSet();
  // Volatile admission only. No retries, persisted requests or relaxation of Core fences.
  function creatorCoreAdmission(admission, ctx, mainOnly = false, reportAuthority = null) {
    if (!admission) return;
    check(!reportAuthority && !mainOnly && object(admission) && Reflect.ownKeys(admission).length === 2
      && Object.hasOwn(admission, 'requiredActor') && admission.requiredActor === 'creator'
      && Object.hasOwn(admission, 'guard') && typeof admission.guard === 'function', 'PROJECT_CORE_ADMISSION_DENIED');
    invocation(ctx); admission.guard();
  }
  function queueCore(p, operation, args, ctx, mainOnly, reportAuthority = null, creatorAdmission = null, releaseScratch = false) {
    const view = dashboardViewAdmissions.get(creatorAdmission);
    live(p, view?.publication === true);
    if (view) {
      check(ctx === null && !mainOnly && !reportAuthority && !releaseScratch && view.project === p && view.operation === operation,
        'PROJECT_CORE_ADMISSION_DENIED');
      view.guard();
    } else creatorCoreAdmission(creatorAdmission, ctx, mainOnly, reportAuthority);
    check(p.coreWaiting.size < CORE_QUEUE_LIMIT, 'PROJECT_CORE_QUEUE_FULL');
    if (reportAuthority) {
      const isSubprojectAuth = subprojectAuthorities.has(reportAuthority);
      const isExplorerAuth = explorerReadAuthorities.has(reportAuthority);
      const isRefinerAuth = refinerReadAuthorities.has(reportAuthority);
      const allowed = isSubprojectAuth
        ? SUBPROJECT_INTERNAL_OPS.has(operation)
        : isExplorerAuth
          ? EXPLORER_CORE_READ_OP_SET.has(operation)
          : isRefinerAuth
            ? REFINER_CORE_READ_OP_SET.has(operation)
            : ['fact_get', 'fact_list_page'].includes(operation);
      check(ctx === null && allowed
        && typeof reportAuthority.guard === 'function' && typeof reportAuthority.assertActive === 'function',
      isExplorerAuth ? 'EXPLORER_TOOL_DENIED' : isRefinerAuth ? 'REFINER_TOOL_DENIED' : 'PROJECT_REPORT_READ_DENIED');
    }
    const dashboard = dashboardAdmissions.has(creatorAdmission), memory = dashboardMemoryAdmissions.has(creatorAdmission);
    const finalizeDigests = operation === PROJECT_FACT_DIGEST_BATCH;
    if (finalizeDigests) check(!view && creatorAdmission && !dashboard && !memory && !releaseScratch
      && isProjectFactDigestBatchArguments(p.meta.projectId, args), 'PROJECT_CORE_ADMISSION_DENIED');
    if (!view) {
      check((operation === 'dashboard_factgraph') === dashboard && (operation === 'dashboard_memory') === memory
        && (!(dashboard || memory) || !releaseScratch), 'PROJECT_CORE_ADMISSION_DENIED');
      if (creatorAdmission && !dashboard && !memory && !finalizeDigests) check(['fact_get', 'fact_list_page'].includes(operation), 'PROJECT_CORE_ADMISSION_DENIED');
    }
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const slot = { valid: true, operation, args, ctx, mainOnly, reportAuthority, creatorAdmission, releaseScratch, resolve, reject, timer: null,
      ipcObserver: null, expiresAt: Date.now() + CORE_QUEUE_WAIT_MS,
      invalidate(error) {
        if (!slot.valid) return;
        slot.valid = false; clearTimeout(slot.timer); p.coreWaiting.delete(slot);
        const index = p.coreQueue.indexOf(slot); if (index >= 0) p.coreQueue.splice(index, 1);
        reject(error);
      } };
    slot.timer = setTimeout(() => slot.invalidate(failure('PROJECT_CORE_QUEUE_TIMEOUT')), CORE_QUEUE_WAIT_MS);
    p.coreWaiting.add(slot); p.coreQueue.push(slot);
    if (!p.coreDraining) {
      p.corePump = track(p, drainCore(p));
    }
    return promise;
  }
  async function drainCore(p) {
    p.coreDraining = true;
    try {
      while (p.coreQueue.length) {
        if (p.controlCoreGate) await p.controlCoreGate;
        if (!p.coreQueue.length) break;
        const slot = p.coreQueue.shift();
        p.coreSlot = slot;
        try {
          // Keep one tracked pump even if authorization outlives cancellation.
          // Caller timeout is immediate; no second authorization is started behind
          // an unresolved one, and the late return cannot dispatch Core work.
          const view = dashboardViewAdmissions.get(slot.creatorAdmission);
          const assertAdmission = () => {
            check(slot.valid, 'PROJECT_CORE_QUEUE_CANCELLED'); live(p, view?.publication === true);
            slot.reportAuthority?.assertActive();
            if (view) view.guard(); else slot.creatorAdmission?.guard();
            check(Date.now() < slot.expiresAt, 'PROJECT_CORE_QUEUE_TIMEOUT');
          };
          assertAdmission();
          if (view) await view.recheck(assertAdmission);
          else if (slot.reportAuthority) await slot.reportAuthority.guard();
          else if (slot.creatorAdmission) {
            const actor = await authorize(p, slot.ctx, slot.mainOnly, assertAdmission, { readOnly: true });
            check(actor === 'creator', 'PROJECT_OWNER_DENIED');
          } else await authorize(p, slot.ctx, slot.mainOnly, assertAdmission);
          assertAdmission();
          if (!slot.valid) continue;
          if (Date.now() >= slot.expiresAt) { slot.invalidate(failure('PROJECT_CORE_QUEUE_TIMEOUT')); continue; }
          ready(p, view?.publication === true); coreGate(p);
          // No await between final admission checks and CoreAccess.call inside coreCall.
          slot.valid = false; clearTimeout(slot.timer); p.coreWaiting.delete(slot);
          let value;
          try {
            value = await coreCall(p, slot.operation, slot.args, slot.ipcObserver, slot.releaseScratch,
              dashboardAdmissions.has(slot.creatorAdmission), dashboardMemoryAdmissions.has(slot.creatorAdmission), view);
          } catch (error) {
            if (view) {
              // Transport reuse, like the successful path below, conveys no
              // content authority. Never convert failed task accounting to success.
              view.assertProjectOwned();
              if (!p.coreBlocked && !p.persistenceFailed && acceptDashboardViewBusy(p.core, error) && view.workspace) {
                await view.recheck(); view.guard(); throw workspaceProjectBusy;
              }
              if (!p.coreBlocked && !p.persistenceFailed) acceptDashboardViewGraphFallback(p.core, error);
              view.guard();
            }
            throw error;
          }
          if (view) {
            // Accept only the exact validated, durably settled App operation.
            // Rearming transport does not grant the view delivery authority.
            const accepted = acceptDashboardViewRead(p.core, value);
            view.assertProjectOwned();
            check(accepted, 'PROJECT_DASHBOARD_VIEW_FRAME_UNCONFIRMED');
          } else slot.creatorAdmission?.guard();
          // Recycle is accounting, not delivery authority. Keep the final view
          // recheck after this optional RPC, with no new await before outboxing.
          const recycling = !p.coreBlocked && !p.persistenceFailed && recycleSettledProjectRead(p.core, value,
            view?.guard ?? (slot.reportAuthority ? () => slot.reportAuthority.assertActive() : undefined));
          if (recycling) await recycling;
          if (view) { await view.recheck(); view.guard(); }
          else if (recycling) { live(p); slot.creatorAdmission?.guard(); }
          slot.resolve(value);
        } catch (error) {
          if (slot.valid) slot.invalidate(error); else slot.reject(error);
        } finally { p.coreSlot = null; }
      }
    } finally { p.coreDraining = false; }
  }
  async function coreCall(p, operation, args, ipcObserver, releaseScratch, dashboard = false, memory = false, view) {
    ready(p, view?.publication === true); coreGate(p); check(!p.coreBusy, 'PROJECT_CORE_BUSY'); p.coreBusy = true;
    let releaseCoreJob;
    p.coreActiveJob = new Promise(resolve => { releaseCoreJob = resolve; });
    const writesShared = CORE_MUTATIONS.has(operation);
    if (writesShared) workspaceCoreWrites.set(p, { pending:true, endedAt:0 });
    try {
      p.core ||= createProjectCoreAccess(sdk, { projectId: p.meta.projectId, author: p.meta.main.agentId, createCore, onState: record => {
        const writing = p.coreWrites.catch(() => {}).then(async () => {
          contextId(record.operationId);
          check(record.projectId === p.meta.projectId && record.author === p.meta.main.agentId && record.role === 'main'
            && Number.isSafeInteger(record.revision) && record.revision >= 0, 'PROJECT_CORE_RECORD_INVALID');
          const prior = p.records.get(record.operationId);
          const packet = { ...copy(record), mathematicalUnsettled: CORE_MUTATIONS.has(record.operation) && (p.mathematicalFences.has(record.operationId) || prior?.mathematicalUnsettled === true
            || prior?.outcome?.failure?.runtime?.indeterminate === true || record.outcome?.failure?.runtime?.indeterminate === true) };
          if (packet.mathematicalUnsettled) p.mathematicalFences.add(record.operationId);
          check(!prior || record.revision > prior.revision || record.revision === prior.revision && json(packet) === json(prior), 'PROJECT_CORE_REVISION_INVALID');
          await store.write(location(p, `core/${record.operationId}.json`), json(packet), true);
          p.records.set(record.operationId, packet);
          return PROJECT_CORE_STATE_PERSISTED;
        });
        p.coreWrites = writing; writing.catch(() => { p.coreBlocked = true; }); return writing;
      } });
      try { return await (view ? p.core.dashboardViewRead(operation, args, view.guard)
        : dashboard ? p.core.dashboardFactgraph(args) : memory ? p.core.dashboardMemory(args)
        : releaseScratch ? p.core.callReadScratch(operation, args) : p.core.call(operation, args)); }
      catch (error) {
        // Only this slot's direct CoreAccess rejection can confer current evidence.
        // Never adopt an error from queue authorization, a guard, or report/storage handling.
        const reason = ipcObserver && projectCoreManagedIpcRefusal(error);
        if (reason) ipcObserver.set(error, reason);
        throw error;
      }
    } finally {
      if (writesShared) workspaceCoreWrites.set(p, { pending:false, endedAt:Date.now() });
      p.coreBusy = false;
      p.coreActiveJob = null;
      releaseCoreJob();
    }
  }
  function validatedRead(p, value, factId, options, releaseScratch) {
    check(object(value) && value.ok !== false && !value.error, 'PROJECT_CORE_INVALID_RESULT');
    const projectId = p.meta.projectId;
    let dto;
    if (factId === undefined) dto = { projectId, ...validateFactPage(value, projectId, options, 'PROJECT_CORE_INVALID_RESULT') };
    else {
      check(isCanonicalFact(value) && value.fact_id === factId && typeof value.markdown === 'string' && value.markdown.length > 0, 'PROJECT_CORE_INVALID_RESULT');
      dto = { projectId, fact: copy(value) };
    }
    // No new await between the original guard, validation, optional release and return.
    if (releaseScratch && !closing && !p.persistenceFailed && !p.coreBlocked && projects.get(projectId) === p) releaseValidatedProjectRead(p.core, value);
    return dto;
  }
  async function result(args, ctx, creatorAdmission = null, releaseScratch = false) {
    fields(args, ['projectId', 'factId', 'cursor', 'limit'], ['projectId']);
    const projectId = contextId(args.projectId), factId = args.factId;
    if (factId !== undefined) check(typeof factId === 'string' && FACT_ID.test(factId), 'PROJECT_INVALID_INPUT');
    const options = factPageOptions(Object.fromEntries(['cursor', 'limit'].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]])),
      { projectId, factId, code: 'PROJECT_INVALID_INPUT' });
    args = { projectId, factId }; const p = get(projectId);
    const operation = factId === undefined ? 'fact_list_page' : 'fact_get';
    const input = normalizeProjectCoreArguments(operation, factId === undefined ? options : { fact_id: factId });
    if (creatorAdmission) {
      creatorCoreAdmission(creatorAdmission, ctx);
      const actor = await authorize(p, ctx, false, creatorAdmission.guard, { readOnly: true });
      check(actor === 'creator', 'PROJECT_OWNER_DENIED'); creatorAdmission.guard();
    } else await authorize(p, ctx);
    const value = await queueCore(p, operation, input, ctx, false, null, creatorAdmission, releaseScratch);
    creatorAdmission?.guard();
    return validatedRead(p, value, args.factId, options, releaseScratch);
  }
  async function workerModels(args, ctx) {
    fields(args, ['projectId', 'offset', 'limit'], ['projectId']);
    const projectId = contextId(args.projectId);
    if (Object.hasOwn(args, 'offset')) check(Number.isSafeInteger(args.offset) && args.offset >= 0, 'PROJECT_INVALID_INPUT');
    if (Object.hasOwn(args, 'limit')) check(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 64, 'PROJECT_INVALID_INPUT');
    const p = get(projectId), main = p.meta.main;
    const keys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed'];
    const captured = Object.fromEntries(keys.map(key => [key, main?.[key]]));
    const guard = () => {
      live(p); check(get(projectId) === p && p.meta.projectId === projectId, 'PROJECT_NOT_FOUND'); ready(p);
      check(p.meta.main === main && keys.every(key => main?.[key] === captured[key]), 'PROJECT_MAIN_DENIED');
    };
    guard(); await bounded(authorize(p, ctx, true, guard, { readOnly: true })); guard();
    const catalog = await bounded(sdk.models.listAvailable()); guard();
    const saved = await bounded(profiles.getRoleModel('worker')); guard();
    let capabilities = null;
    if (typeof sdk.capabilities?.get === 'function') {
      try { capabilities = await bounded(sdk.capabilities.get({})); } catch { capabilities = null; }
    }
    guard();
    const options = projectWorkerModels(catalog, saved, capabilities);
    await bounded(authorize(p, ctx, true, guard, { readOnly: true })); guard();
    return { projectId, ...workerModelPage(options, args.offset, args.limit) };
  }
  async function doctorOnce(args, ctx) {
    fields(args, ['projectId']); const projectId = contextId(args.projectId); invocation(ctx);
    if (damaged.has(projectId)) return { projectId, state: 'invalid', error: { code: 'PROJECT_RECORD_INVALID' } };
    const p = get(projectId), main = p.meta.main, core = p.core;
    const keys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed'];
    const identity = Object.fromEntries(keys.map(key => [key, main?.[key]]));
    const memory = () => JSON.stringify({ meta: p.meta, records: [...p.records], persistenceFailed: p.persistenceFailed,
      coreBlocked: p.coreBlocked, control: p.control, coreBusy: p.coreBusy, jobs: p.jobs.size,
      coreWaiting: p.coreWaiting.size, coreQueue: p.coreQueue.length, coreDraining: p.coreDraining });
    const before = memory(), writes = [p.writes, p.coreWrites, p.targetWrites];
    const guard = () => {
      openForBusiness(); check(get(projectId) === p && p.meta.main === main && p.core === core
        && keys.every(key => main?.[key] === identity[key]), 'PROJECT_MAIN_DENIED');
      check(memory() === before && writes[0] === p.writes && writes[1] === p.coreWrites && writes[2] === p.targetWrites, 'PROJECT_DOCTOR_CHANGED');
    };
    guard(); await bounded(authorize(p, ctx, false, guard, { readOnly: true })); guard();
    const own = (value, key) => value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
    const flag = value => typeof value === 'boolean' ? value : 'unknown';
    const uint = value => Number.isSafeInteger(value) && value >= 0;
    const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : null;
    const errorCode = value => safeCode(typeof value === 'string' ? value : own(value, 'code'));
    const clear = value => value === 'unknown' ? 'unknown' : !value;
    const all = values => values.includes(false) ? false : values.every(value => value === true) ? true : 'unknown';
    const issues = [], runs = [], owners = new Map();
    let runReferenceState = true;
    const workerCandidates = workersOf(p.meta);
    const workers = workerCandidates.filter(worker => object(worker) && isProjectWorkerId(worker.workerId) && workerRecordValid(worker, worker.workerId));
    const workerRecordsKnown = workers.length > 0 && workers.length === workerCandidates.length
      && (!Object.hasOwn(p.meta, 'extraWorkers') || Array.isArray(p.meta.extraWorkers));
    if (!workerRecordsKnown) runReferenceState = 'unknown';
    const issue = (code, runId, field, workerId) => issues.push({ code, ...(runId ? { runId } : {}), ...(field ? { field } : {}), ...(workerId ? { workerId } : {}) });
    const addRun = (runId, workerId) => {
      if (runId === null || runId === undefined) return;
      if (typeof runId !== 'string' || !/^run-[a-z0-9][a-z0-9-]{0,59}$/.test(runId) || !isProjectWorkerId(workerId)) { runReferenceState = 'unknown'; issue('PROJECT_DOCTOR_RUN_REFERENCE_INVALID', null, 'runs'); return; }
      if (!owners.has(runId)) owners.set(runId, new Set()); owners.get(runId).add(workerId);
    };
    if (!workerRecordsKnown) issue('PROJECT_DOCTOR_PROJECT_UNKNOWN', null, 'workers');
    for (const worker of workers) {
      for (const runId of worker.runs) addRun(runId, worker.workerId);
      addRun(worker.lastRun, worker.workerId); addRun(worker.start.runId, worker.workerId);
    }
    const history = p.meta.assignmentHistory?.assignments;
    if (Array.isArray(history)) for (const assignment of history) addRun(own(assignment, 'lastRun'), own(assignment, 'workerId') ?? WORKER);
    else if (p.meta.assignmentHistory !== undefined) { runReferenceState = 'unknown'; issue('PROJECT_DOCTOR_HISTORY_UNKNOWN', null, 'assignmentHistory'); }
    const runFlags = RUN_RESOURCE_FLAGS;
    for (const [runId, workerIds] of [...owners].sort(([a], [b]) => a.localeCompare(b))) {
      const workerId = workerIds.size === 1 ? [...workerIds][0] : null;
      const row = { runId, workerId, state: 'unknown', error: null,
        ...Object.fromEntries(runFlags.map(key => [key, 'unknown'])), pendingMutationCount: 'unknown', unsettledMutation: 'unknown', recoveryWarnings: [] };
      let status, reason = workerId ? null : 'PROJECT_DOCTOR_RUN_OWNER_AMBIGUOUS';
      if (workerId) try {
        const readDiagnostic = typeof research.readProjectWorkerDiagnostic === 'function'
          ? research.readProjectWorkerDiagnostic : research.projectWorkerDiagnostic;
        check(typeof readDiagnostic === 'function', 'PROJECT_DOCTOR_RUN_UNAVAILABLE');
        status = await bounded(readDiagnostic(projectId, runId));
      }
      catch (error) { reason = ['RUN_NOT_FOUND', 'RUN_INVALID', 'RUN_RECORD_INVALID'].includes(errorCode(error)) ? errorCode(error) : 'PROJECT_DOCTOR_RUN_UNAVAILABLE'; }
      guard();
      const state = own(status, 'state');
      if (!reason && ['missing', 'unknown'].includes(state)) { row.state = state; reason = state === 'missing' ? 'RUN_NOT_FOUND' : 'PROJECT_DOCTOR_RUN_UNKNOWN'; }
      if (!reason && (!['queued', 'running', 'finished', 'failed', 'stopped', 'interrupted'].includes(state)
        || own(status, 'projectId') !== projectId || own(status, 'runId') !== runId || own(status, 'workerId') !== workerId
        || own(status, 'mode') !== 'project-worker')) reason = 'PROJECT_DOCTOR_RUN_STATUS_INVALID';
      if (reason) { runReferenceState = 'unknown'; row.error = { code: reason }; issue(reason, runId); }
      else {
        row.state = state; const failure = errorCode(own(status, 'error')); row.error = failure ? { code: failure } : null;
        for (const key of runFlags) row[key] = flag(own(status, key));
        const count = own(status, 'pendingMutationCount'), pending = own(status, 'pendingMutations');
        row.pendingMutationCount = uint(count) ? count : Array.isArray(pending) ? pending.length : 'unknown';
        row.unsettledMutation = flag(own(status, 'unsettledMutation'));
        if (typeof row.pendingMutationCount === 'number' && row.pendingMutationCount > 0 || own(status, 'candidateSettlement') != null) row.unsettledMutation = true;
        const warnings = own(status, 'recoveryWarnings');
        if (Array.isArray(warnings)) for (const warning of warnings) if (own(warning, 'runId') === runId) {
          row.recoveryWarnings.push({ code: errorCode(own(warning, 'error')) ?? 'RESEARCH_RECOVERY_UNKNOWN' });
        }
        for (const key of [...runFlags, 'unsettledMutation']) if (row[key] !== false) issue(row[key] === true ? 'PROJECT_DOCTOR_UNSETTLED' : 'PROJECT_DOCTOR_UNKNOWN', runId, key);
        if (row.pendingMutationCount !== 0) issue(row.pendingMutationCount === 'unknown' ? 'PROJECT_DOCTOR_UNKNOWN' : 'PROJECT_DOCTOR_UNSETTLED', runId, 'pendingMutationCount');
      }
      runs.push(row);
    }
    let corePending = false;
    try { if (core) corePending = flag(core.snapshot()?.pending); } catch { corePending = 'unknown'; }
    const unsettledOperationCount = [...p.records.values()].filter(coreUnsettled).length;
    const coreClear = all([!p.coreBlocked, unsettledOperationCount === 0, clear(corePending), !p.coreBusy, !p.coreDraining, p.coreQueue.length === 0, p.coreWaiting.size === 0]);
    const coreView = { unsettled: clear(coreClear), operationCount: p.records.size, unsettledOperationCount };
    if (coreClear !== true) issue(coreClear === false ? 'PROJECT_CORE_UNSETTLED' : 'PROJECT_DOCTOR_UNKNOWN', null, 'core');
    const goalMemory = goals.diagnostic(projectId), goalBefore = JSON.stringify(goalMemory);
    const goal = goalMemory === null ? null : { state: goalMemory.state, generation: goalMemory.generation ?? 'unknown',
      waitReason: goalMemory.waitReason ?? null, error: goalMemory.error ?? null, budgetExhausted: flag(goalMemory.budgetExhausted),
      restartAuthorization: ['none', 'preserve-budget'].includes(goalMemory.restartAuthorization) ? goalMemory.restartAuthorization : 'unknown',
      ...(goalMemory.mainDelivery ? { mainDelivery: goalMemory.mainDelivery } : {}),
      workerStopReconciliation: goalMemory.workerStopReconciliation ?? null };
    const runSettled = row => { const state = runSettlementState(row); return state === 'settled' ? true : state === 'pending' ? false : 'unknown'; };
    const runsSettled = all([runReferenceState, ...runs.map(runSettled)]);
    const workerClear = all([workerRecordsKnown ? true : 'unknown', ...workers.map(worker => {
      const assignment = ['unassigned', 'assigned'].includes(worker.assignment.state) ? true : worker.assignment.state === 'pending' ? false : 'unknown';
      const start = ['idle', 'settled'].includes(worker.start.state) ? true : worker.start.state === 'started'
        ? runSettled(runs.find(row => row.runId === worker.start.runId && row.workerId === worker.workerId))
        : worker.start.state === 'pending' ? false : 'unknown';
      for (const [field, value] of [['assignment', assignment], ['start', start]]) if (value !== true)
        issue(value === false ? 'PROJECT_DOCTOR_WORKER_UNSETTLED' : 'PROJECT_DOCTOR_WORKER_UNKNOWN', null, field, worker.workerId);
      return all([assignment, start]);
    })]);
    const scalar = (value, allowed) => allowed.includes(value) ? value : 'unknown';
    const subSettled = isSubproject(p.meta) && setupTaskSettled(p.meta);
    const projectView = {
      taskCreation: subSettled ? 'confirmed' : scalar(p.meta.taskCreation, ['not-attempted', 'pending', 'confirmed']),
      taskSettlement: subSettled ? 'confirmed' : scalar(p.meta.taskSettlement, ['pending', 'confirmed']),
      startup: { state: scalar(p.meta.startup?.state, ['not-sent', 'pending', 'accepted', 'rejected', 'skipped']) },
      scheduleCleanup: p.meta.scheduleCleanup == null ? null : {
        state: scalar(p.meta.scheduleCleanup.state, ['pending', 'confirmed', 'failed']), removed: flag(p.meta.scheduleCleanup.removed) },
      schedulePending: p.meta.scheduleId != null, jobsPending: p.jobs.size > 0, controlPending: flag(p.control),
    };
    const settledScalar = (value, expected) => value === 'unknown' ? 'unknown' : value === expected;
    const projectConditions = [
      ['taskCreation', settledScalar(projectView.taskCreation, 'confirmed')],
      ['taskSettlement', settledScalar(projectView.taskSettlement, 'confirmed')],
      ['startup', projectView.startup.state === 'unknown' ? 'unknown' : startupSettled(projectView.startup.state)],
      ['scheduleCleanup', all([!projectView.schedulePending, projectView.scheduleCleanup === null ? true
        : all([settledScalar(projectView.scheduleCleanup.state, 'confirmed'), projectView.scheduleCleanup.removed])])],
    ];
    for (const [field, value] of projectConditions) if (value !== true)
      issue(value === false ? 'PROJECT_DOCTOR_PROJECT_UNSETTLED' : 'PROJECT_DOCTOR_PROJECT_UNKNOWN', null, field);
    const projectClear = all([['ready', 'queued', 'unconfirmed'].includes(p.meta.state) ? p.meta.state === 'ready' : 'unknown',
      clear(flag(p.persistenceFailed)), !projectView.jobsPending, clear(projectView.controlPending), coreClear, ...projectConditions.map(([, value]) => value)]);
    const mutationsClear = all([runReferenceState, ...runs.map(row => all([clear(row.cleanupPending), clear(row.runtimeCleanupPending), clear(row.indeterminate),
      clear(row.unsettledMutation), row.pendingMutationCount === 'unknown' ? 'unknown' : row.pendingMutationCount === 0]))]);
    const readiness = goal?.restartAuthorization !== 'preserve-budget' ? [] : [
      ['restartAuthorization', true, 'persisted'], ['priorActive', goalMemory.priorActive, 'doctor-observed'],
      ['noPendingOrUnknownSend', goalMemory.sendState === 'unknown' ? 'unknown' : ['none', 'accepted', 'rejected'].includes(goalMemory.sendState), 'doctor-observed'],
      ['noPendingCleanupOrIndeterminateMutation', all([!p.persistenceFailed, !p.jobs.size, clear(flag(goalMemory.cleanupPending)), coreClear, mutationsClear]), 'doctor-observed'],
      ['allRunsSettled', runsSettled, 'doctor-observed'], ['mainHostIdentityAndIdleAndTools', 'unknown', 'unknown'],
      ['noWorkersOrCoreUnsettled', all([workerClear, coreClear, runsSettled]), 'doctor-observed'],
      ['explicitDispatchStillAvailable', !workerRecordsKnown || workers.some(worker => Object.hasOwn(worker.assignment, 'dispatch')) ? 'unknown' : true, 'persisted'],
      ['budgetNotExhausted', clear(goal.budgetExhausted), 'persisted'],
    ].map(([condition, value, source]) => ({ condition, value, source: value === 'unknown' ? 'unknown' : source }));
    const projectError = errorCode(p.meta.error);
    const goalSendClear = goalMemory === null ? true : goalMemory.sendState === 'unknown' ? 'unknown'
      : ['none', 'accepted', 'rejected'].includes(goalMemory.sendState);
    const goalClear = goal === null ? true : goal.state === 'invalid' ? false
      : all([clear(flag(goalMemory.cleanupPending)), goalSendClear, goal.restartAuthorization === 'preserve-budget' || goal.state === 'active']);
    for (const item of readiness) if (item.value !== true) issue(item.value === false ? 'PROJECT_DOCTOR_READINESS_BLOCKED' : 'PROJECT_DOCTOR_READINESS_UNKNOWN', null, item.condition);
    if (goalClear === false && goal?.state !== 'invalid') issue('PROJECT_DOCTOR_GOAL_UNSETTLED', null, 'goal');
    if (projectClear !== true) issue(projectClear === false ? 'PROJECT_DOCTOR_PROJECT_UNSETTLED' : 'PROJECT_DOCTOR_PROJECT_UNKNOWN', null, 'project');
    if (goal?.state === 'invalid') issue('MAIN_CONTROL_RECORD_INVALID', null, 'goal');
    const blockingIssues = new Set(['PROJECT_DOCTOR_UNSETTLED', 'PROJECT_CORE_UNSETTLED', 'PROJECT_DOCTOR_READINESS_BLOCKED',
      'MAIN_CONTROL_RECORD_INVALID', 'PROJECT_DOCTOR_PROJECT_UNSETTLED', 'PROJECT_DOCTOR_GOAL_UNSETTLED', 'PROJECT_DOCTOR_WORKER_UNSETTLED']);
    const issueHealth = all(issues.map(item => blockingIssues.has(item.code) ? false : 'unknown'));
    const result = { projectId, state: ['queued', 'ready', 'unconfirmed'].includes(p.meta.state) ? p.meta.state : 'unknown',
      error: projectError ? { code: projectError } : null, persistenceFailed: flag(p.persistenceFailed), project: projectView, core: coreView, goal, runs, issues, readiness,
      ready: all([projectClear, coreClear, workerClear, runsSettled, goalClear, issueHealth, ...readiness.map(item => item.value)]) };
    await bounded(authorize(p, ctx, false, guard, { readOnly: true })); guard();
    check(JSON.stringify(goals.diagnostic(projectId)) === goalBefore, 'PROJECT_DOCTOR_CHANGED');
    return result;
  }
  async function doctor(args, ctx) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await doctorOnce(args, ctx); }
      catch (cause) {
        if (cause?.code !== 'PROJECT_DOCTOR_CHANGED' || attempt === 2) throw cause;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  }
  async function graph(args, ctx) {
    fields(args, ['projectId']);
    const projectId = contextId(args.projectId);
    return collectProjectGraph({ projectId, readPage: options => result({ projectId, ...options }, ctx), changed: factPageChanged });
  }
  // External operators can finalize without stopping workers or changing the Goal.
  async function terminalFacts(projectId, ctx) {
    const facts = []; let options = {};
    for (;;) {
      const page = await result({ projectId, ...options }, ctx);
      facts.push(...page.facts);
      if (!page.page.hasMore) break;
      options = { cursor: page.page.nextCursor };
    }
    const predecessors = new Set(facts.flatMap(fact => fact.predecessors));
    return [...new Set(facts.map(fact => fact.fact_id))].filter(id => !predecessors.has(id)).sort();
  }
  async function finalize(args, ctx) {
    fields(args, ['projectId', 'paperId', 'factIds'], ['projectId']);
    const projectId = contextId(args.projectId), paperId = Object.hasOwn(args, 'paperId') ? args.paperId : 'main';
    check(typeof paperId === 'string' && PAPER_ID.test(paperId), 'PROJECT_INVALID_INPUT');
    let factIds;
    if (Object.hasOwn(args, 'factIds')) {
      check(Array.isArray(args.factIds) && args.factIds.length >= 1 && args.factIds.length <= MAX_TARGET_FACTS
        && args.factIds.every(id => typeof id === 'string' && FACT_ID.test(id)), 'PROJECT_INVALID_INPUT');
      factIds = [...new Set(args.factIds)];
    }
    const p = get(projectId);
    check(await authorize(p, ctx) === 'creator', 'PROJECT_FINALIZE_DENIED');
    if (!factIds) {
      // Suggestion only: no record is written. One restart on observation drift.
      let suggested;
      try { suggested = await terminalFacts(projectId, ctx); }
      catch (error) { if (!factPageChanged(error)) throw error; suggested = await terminalFacts(projectId, ctx); }
      return { projectId, paperId, suggested };
    }
    const finalizedBy = await callerLabel(sdk, ctx);
    assertNotSuperseded(p);
    const guard = paperCreatorGuard(p, ctx, 'PROJECT_FINALIZE_CHANGED');
    const admission = Object.freeze({ requiredActor: 'creator', guard });
    const single = factIds.length === 1;
    const input = single ? projectFinalizeFactArguments(factIds[0]) : projectFactDigestBatchArguments(projectId, factIds);
    const value = await queueCore(p, single ? 'fact_get' : PROJECT_FACT_DIGEST_BATCH, input, ctx, false, null, admission);
    let factDigests;
    if (single) {
      const { fact } = validatedRead(p, value, factIds[0], input, false);
      factDigests = { [fact.fact_id]: createHash('sha256').update(fact.markdown, 'utf8').digest('hex') };
    } else factDigests = value.factDigests;
    const record = { schemaVersion: 1, projectId, paperId, factIds, factDigests, finalizedBy, at: Date.now() };
    const packet = json(record);
    const writing = targetExclusive(p, async () => {
      check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_FINALIZE_DENIED');
      guard();
      await store.write(location(p, `targets/${paperId}.json`), packet, true);
      p.targets.set(paperId, { ...copy(record), valid: true });
    });
    p.targetWrites = writing; await writing;
    return copy(record);
  }
  // Report reads share the Core FIFO, with a private durable-task authority.
  // No model argument or saved invocation token can select this path.
  async function reportResult(projectId, options, authority) {
    const p = get(projectId), factId = options.factId;
    authority.assertActive();
    const operation = factId === undefined ? 'fact_list_page' : 'fact_get';
    const args = factId === undefined ? factPageOptions(options, { projectId, code: 'PROJECT_INVALID_INPUT' }) : { fact_id: factId };
    const value = await queueCore(p, operation, normalizeProjectCoreArguments(operation, args), null, false, authority, null, false);
    authority.assertActive();
    return validatedRead(p, value, factId, args, false);
  }
  async function requireSnapshot(projectId, authority, asOf) {
    let page;
    try { page = await reportResult(projectId, { limit: 1 }, authority); }
    catch (error) { if (factPageChanged(error)) throw failure('PROJECT_SUMMARY_GRAPH_CHANGED'); throw error; }
    check(page.page.asOf === asOf, 'PROJECT_SUMMARY_GRAPH_CHANGED');
  }
  function paperCreatorGuard(p, ctx, changedCode) {
    const meta = p.meta, projectId = meta.projectId, creator = meta.creator, main = meta.main, projectState = meta.state;
    const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath, rejected = meta.creatorRejected;
    const callerPath = ctx?.sessionPath, callToken = ctx?.callToken;
    const keys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed', 'role', 'phase'];
    const identity = Object.fromEntries(keys.map(key => [key, main?.[key]]));
    const guard = () => {
      live(p);
      check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.state === projectState
        && meta.creator === creator && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath && meta.creatorRejected === rejected
        && ctx?.sessionPath === callerPath && ctx?.callToken === callToken
        && meta.main === main && keys.every(key => main?.[key] === identity[key]), changedCode);
    };
    return guard;
  }
  // Optional retirement of math_research result, not access to a different
  // run. Use only the loaded current worker reference, without loading project
  // details or authorizing by a historical run ID supplied to a tool.
  function projectWorkerResultGuard({ projectId, workerId, runId, sessionId }, ctx) {
    const p = projects.get(projectId);
    if (!p || damaged.has(projectId) || p.meta.creator?.sessionId !== sessionId || p.meta.creator.sessionPath !== ctx.sessionPath) return null;
    const members = workersOf(p.meta);
    const worker = members.find(w => w?.workerId === workerId);
    if (!workerRecordValid(worker, workerId)) return null;
    const start = worker.start, startState = start.state;
    if (!['started', 'settled'].includes(startState)) return null;
    const sameProject = paperCreatorGuard(p, ctx, 'PROJECT_WORKER_RESULT_CHANGED');
    const guard = () => {
      sameProject(); ready(p);
      const all = workersOf(p.meta);
      const owners = all.flatMap(w => Array.isArray(w?.runs) ? w.runs.filter(id => id === runId).map(() => w) : []);
      return !p.control && all.length === members.length && all.every((w, i) => w === members[i])
        && worker.workerId === workerId && worker.lastRun === runId && worker.start === start
        && start.state === startState && start.runId === runId && owners.length === 1 && owners[0] === worker;
    };
    if (!guard()) return null;
    return { guard, async reauthorize() {
      const requireCurrent = () => check(guard(), 'PROJECT_WORKER_RESULT_CHANGED');
      requireCurrent();
      // finalStatus skips deferred detail loads; guard still requires a live ready project.
      check(await authorize(p, ctx, false, requireCurrent, { readOnly: true, finalStatus: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      return guard;
    } };
  }
  function changeDashboardFollow(args, ctx, enabled) {
    const value = !types.isProxy(args) && object(args) && Reflect.ownKeys(args).length === 1
      ? Object.getOwnPropertyDescriptor(args, 'projectId') : null;
    check(value?.enumerable && Object.hasOwn(value, 'value'), 'PROJECT_INVALID_INPUT');
    const p = get(contextId(value.value));
    invocation(ctx); openForBusiness();
    check(ctx.sessionPath !== p.meta.main?.sessionPath && ctx.document == null && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
    return track(p, followConsent.set(p, enabled, ctx));
  }
  async function dashboardFollow(args, ctx) { return changeDashboardFollow(args, ctx, true); }
  async function dashboardUnfollow(args, ctx) { return changeDashboardFollow(args, ctx, false); }
  async function authorizeDashboardFollow(p, ctx, enabled) {
    const meta = p.meta, { projectId, creator, taskId } = meta;
    const { sessionId, sessionPath, callToken } = ctx, creatorId = creator?.sessionId, creatorPath = creator?.sessionPath;
    const stable = enabled ? paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_FOLLOW_CHANGED') : null;
    const guard = () => {
      live(p);
      check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.creator === creator
        && creatorId && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath && !meta.creatorRejected,
      'PROJECT_DASHBOARD_FOLLOW_CHANGED');
      check(typeof taskId === 'string' && TASK_ID.test(taskId) && meta.taskId === taskId && meta.taskCreation === 'confirmed'
        && meta.taskSettlement === 'confirmed' && !meta.taskError, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
      check(ctx.sessionId === sessionId && ctx.sessionPath === sessionPath
        && ctx.callToken === callToken && ctx.document == null && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
      if (enabled) {
        stable();
        check(dashboardProjectReliable(p), 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
      }
    };
    const recheck = async () => {
      check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      if (enabled) {
        if (meta.setupRecovery && meta.mainHandoff) {
          const goal = await goals.status({ projectId }, ctx); guard();
          check(['committed', 'aligned'].includes(goal.mainHandoff?.state), 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
        }
        await verifyPublicationOwner(p, guard);
      }
      // Revocation needs the original creator/setup witness, not a still-
      // readable main session or role. It never grants display authority.
      else await verifyDashboardSetupTask(p, guard);
      guard();
    };
    await recheck();
    return { guard, recheck };
  }
  async function withReportPublication(projectId, authority, publish) {
    for (let attempt = 0; ; attempt++) {
      let currentSnapshot;
      try { currentSnapshot = await gatherSummaryFacts(projectId, authority); }
      catch (error) { if (error.code === 'PROJECT_SUMMARY_GRAPH_CHANGED' && attempt === 0) continue; throw error; }
      authority.assertActive();
      return publish(currentSnapshot);
    }
  }
  async function gatherSummaryFacts(projectId, authority) {
    const rows = [], facts = []; let options = {}, asOf = null;
    try {
      for (;;) {
        const page = await reportResult(projectId, options, authority);
        asOf ??= page.page.asOf;
        check(page.page.asOf === asOf, 'PROJECT_SUMMARY_GRAPH_CHANGED');
        rows.push(...page.facts);
        if (!page.page.hasMore) break;
        options = { cursor: page.page.nextCursor };
      }
      for (const factId of [...new Set(rows.map(row => row.fact_id))].sort()) {
        const { fact } = await reportResult(projectId, { factId }, authority);
        facts.push({ fact_id: fact.fact_id, predecessors: [...fact.predecessors], markdown: fact.markdown });
      }
      await requireSnapshot(projectId, authority, asOf);
    } catch (error) { if (factPageChanged(error)) throw failure('PROJECT_SUMMARY_GRAPH_CHANGED'); throw error; }
    return { facts, asOf };
  }
  let reports;
  async function summary(args, ctx) {
    fields(args, ['projectId', 'language'], ['projectId']);
    const projectId = contextId(args.projectId), language = Object.hasOwn(args, 'language') ? args.language : DEFAULT_LANGUAGE;
    check(typeof language === 'string' && LANGUAGE.test(language), 'PROJECT_INVALID_INPUT');
    const p = get(projectId);
    return reports.start(p, { projectId, language }, ctx);
  }
  async function summaryStatus(args, ctx) { fields(args, ['projectId', 'reportId'], ['projectId', 'reportId']); return reports.status(get(contextId(args.projectId)), args, ctx, { kind: 'summary' }); }
  async function summaryResult(args, ctx) { fields(args, ['projectId', 'reportId'], ['projectId', 'reportId']); return reports.result(get(contextId(args.projectId)), args, ctx, { kind: 'summary' }); }
  async function summaryStop(args, ctx) { fields(args, ['projectId', 'reportId'], ['projectId', 'reportId']); return reports.stop(get(contextId(args.projectId)), args, ctx, { kind: 'summary' }); }
  async function dashboardSnapshot(args, ctx) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId']);
    const projectId = contextId(input.projectId), p = get(projectId);
    const guard = paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
    const checkDelivery = async () => {
      guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
      ready(p);
    };
    await checkDelivery();
    const sessionId = typeof ctx.sessionId === 'string' && ctx.sessionId
      ? ctx.sessionId
      : (ctx.sessionPath === p.meta.creator?.sessionPath ? p.meta.creator.sessionId : null);
    const admission = Object.freeze({ requiredActor: 'creator', guard });
    dashboardAdmissions.add(admission);
    const observed = await queueCore(p, 'dashboard_factgraph', {}, ctx, false, null, admission);
    guard();
    const { asOf, graph } = observed;
    check(observed.projectId === projectId && typeof asOf === 'string' && SHA256.test(asOf) && object(graph)
      && Array.isArray(graph.nodes) && graph.nodes.length <= GRAPH_FACT_LIMIT
      && Array.isArray(graph.edges) && graph.edges.length <= GRAPH_EDGE_LIMIT
      && Number.isSafeInteger(graph.max_depth) && graph.max_depth >= 0, 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    // A point-in-time graph already settled by CoreAccess, not a live poll.
    const capturedAt = Date.now();
    check(Number.isSafeInteger(capturedAt) && capturedAt >= 0, 'PROJECT_DASHBOARD_SNAPSHOT_INVALID');
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'hana-math.factgraph-snapshot', projectId, asOf, capturedAt,
      graph: { nodes: graph.nodes, edges: graph.edges, max_depth: graph.max_depth } }), 'utf8');
    check(bytes.length <= (1 << 20), 'PROJECT_DASHBOARD_SNAPSHOT_TOO_LARGE');
    const snapshot = { bytes, sessionId, checkDelivery, summary: { projectId, asOf, capturedAt, nodeCount: graph.nodes.length, edgeCount: graph.edges.length } };
    const core = p.core, retire = takeDeliveredDashboardExchange(core, 'dashboard_factgraph', observed);
    if (retire) {
      const sha256 = createHash('sha256').update(bytes).digest('hex'), size = bytes.length;
      offerReadDelivery(snapshot, ctx, 'dashboard_snapshot', { retire,
        matches(output) {
          if (output.projectId !== projectId || output.asOf !== asOf || output.capturedAt !== capturedAt || output.sha256 !== sha256
            || output.bytes !== size || typeof output.resource?.sessionId !== 'string' || !output.resource.sessionId
            || (sessionId !== null && output.resource.sessionId !== sessionId) || output.nodeCount !== graph.nodes.length || output.edgeCount !== graph.edges.length) return false;
          // Same validator as the attachment consumer, in memory only. An
          // older preview schema that cannot load this graph leaves it intact.
          decodeSnapshot({ encoding: 'base64', content: bytes.toString('base64') });
          return createHash('sha256').update(bytes).digest('hex') === sha256;
        },
        async reauthorize() { await checkDelivery(); return () => { guard(); return p.core === core && !p.coreBlocked && !p.persistenceFailed; }; },
      });
    }
    return snapshot;
  }
  // Trusted backend callers only. No surface or model supplies this selection.
  async function readDashboard(args, ctx, offerOverview = false) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId', 'view', 'kind'], ['projectId', 'view']);
    const { projectId: id, ...selection } = input;
    check(validProjectDashboardMemorySelection(selection), 'PROJECT_INVALID_INPUT');
    invocation(ctx);
    const projectId = contextId(id), p = get(projectId);
    const guard = paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_OVERVIEW_CHANGED');
    const checkDelivery = async () => {
      guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard(); ready(p);
    };
    await checkDelivery();
    const admission = Object.freeze({ requiredActor: 'creator', guard });
    dashboardMemoryAdmissions.add(admission);
    const observed = await queueCore(p, 'dashboard_memory', selection, ctx, false, null, admission);
    guard();
    const core = p.core, retire = offerOverview && takeDeliveredDashboardExchange(core, 'dashboard_memory', observed);
    if (retire) {
      const expected = JSON.stringify(observed.data);
      offerReadDelivery(observed.data, ctx, 'dashboard_overview', { retire,
        matches: output => JSON.stringify(output) === expected,
        async reauthorize() { await checkDelivery(); return () => { guard(); return p.core === core && !p.coreBlocked && !p.persistenceFailed; }; },
      });
    }
    return observed.data;
  }
  async function dashboardOverview(args, ctx) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId']);
    return readDashboard({ projectId: input.projectId, view: 'overview' }, ctx, true);
  }
  async function authorizeDashboardView(args, ctx) {
    const input = snapshotPlanData(args, 'PROJECT_INVALID_INPUT'); fields(input, ['projectId']);
    invocation(ctx);
    const p = get(contextId(input.projectId)), stable = paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_VIEW_CHANGED');
    // Only this read-only mint accepts a live Preview. Keep the Host context
    // intact: a document never substitutes for an external assistant session.
    const { document, sessionId } = ctx, access = document?.access, stamp = liveStamp(document?.context);
    const validate = () => {
      stable();
      check(ctx.sessionId === sessionId && ctx.appId == null && ctx.principal?.kind !== 'app' && ctx.document === document
        && (document == null || access && access === document.access && sameLiveStamp(stamp, liveStamp(document.context))), 'PROJECT_OWNER_DENIED');
    };
    validate(); check(await authorize(p, ctx, false, validate, { readOnly: true, dashboardDocument: document }) === 'creator', 'PROJECT_OWNER_DENIED');
    validate(); ready(p);
    return makeDashboardViewReader(p);
  }
  // Separate lexical scope: no invocation, token, document binding or Host
  // access supplied at mint time can be retained or replayed by this reader.
  function makeDashboardViewReader(p, mode = 'document', recordRevision, followStamp = null, archiveRevision) {
    const fence = mode === 'snapshot' && createTerminalReadFence(() => terminalWriteState(workspaceCoreWrites.get(p) ?? null,
      research.projectDashboardWriteState(p.meta.projectId)));
    const meta = p.meta, projectId = meta.projectId, creator = meta.creator, main = meta.main;
    const { sessionId: creatorId, sessionPath: creatorPath } = creator;
    const identity = Object.freeze(Object.fromEntries(DASHBOARD_MAIN_IDENTITY.map(k => [k, main[k]])));
    // Per reader, not per project: two open documents may display different graphs.
    let displayedAsOf;
    return Object.freeze(async (selection, viewGuard, endedAt) => {
      const publication = mode === 'snapshot' && publicationGuards.has(viewGuard);
      live(p, publication);
      const assertProjectOwned = () => {
        check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.main === main
          && Object.entries(identity).every(([k,v]) => main[k] === v), 'PROJECT_DASHBOARD_VIEW_CHANGED');
        ready(p, publication);
      };
      const terminal = fence && fence.begin(endedAt);
      check(typeof viewGuard === 'function' && !types.isAsyncFunction(viewGuard), 'PROJECT_DASHBOARD_VIEW_GUARD_REQUIRED');
      const guard = () => {
        const allowed = viewGuard();
        if (types.isPromise(allowed)) Promise.prototype.then.call(allowed, undefined, () => {});
        check(allowed === undefined || allowed === true, 'PROJECT_DASHBOARD_VIEW_DENIED');
        assertProjectOwned();
        check(mode === 'document' || dashboardFollowPermits(p), 'PROJECT_DASHBOARD_VIEW_DENIED');
        check(meta.creator === creator && creator.sessionId === creatorId && creator.sessionPath === creatorPath
          && !meta.creatorRejected, 'PROJECT_DASHBOARD_VIEW_CHANGED');
        if (terminal) fence.assert(terminal);
      };
      const input = snapshotPlanData(selection, 'PROJECT_INVALID_INPUT');
      const graph = input?.view === 'factgraph' && Reflect.ownKeys(input).length === 1;
      const factDetail = input?.view === 'fact' && Reflect.ownKeys(input).length === 2 && typeof input.factId === 'string' && FACT_ID.test(input.factId);
      check(graph || factDetail || object(input) && validProjectDashboardMemorySelection(input), 'PROJECT_INVALID_INPUT');
      const detailAsOf = factDetail ? displayedAsOf : undefined;
      const recheck = async (active = guard) => {
        active();
        if (followStamp !== null) {
          check(getFollowState(p) === 'enabled' && getFollowStamp(p) === followStamp, 'PROJECT_DASHBOARD_VIEW_DENIED');
          await verifyPublicationOwner(p, active, { allowCache: mode === 'active' }); active(); return;
        }
        const own = await ownSessions();
        active();
        check(!own.some(row => row.path === creatorPath || row.sessionId === creatorId), 'PROJECT_OWNER_DENIED');
      };
      await recheck(); guard();
      const attachWorkers = overview => {
        if (input.view !== 'overview') return overview;
        const workers = workersOf(p.meta).map(w => ({
          workerId: w.workerId,
          ...(typeof w.label === 'string' && w.label ? { label: w.label } : {}),
          state: monitorWorker(projectId, w, true).state,
          subgoalId: typeof w.assignment?.subgoalId === 'string' ? w.assignment.subgoalId : null,
        }));
        const includeWorkers = Object.hasOwn(overview, 'subgoal_counts') || workers.some(w => w.subgoalId !== null || w.label);
        return { ...overview, researchMode: p.meta.researchMode ?? 'default', ...(includeWorkers ? { workers } : {}) };
      };
      const attachCompletionFacts = graphData => {
        if (!graph || !graphData || !Array.isArray(graphData.nodes)) return graphData;
        const goalState = goals?.peekState(projectId);
        const rawIds = goalState?.state === 'completed' ? goalState.completion?.factIds : null;
        if (!Array.isArray(rawIds) || !rawIds.length) return graphData;
        const nodeIds = new Set(graphData.nodes.map(n => n?.id));
        const completionIds = [...new Set(rawIds.filter(id => typeof id === 'string' && FACT_ID.test(id) && nodeIds.has(id)))];
        return completionIds.length ? { ...graphData, completion_fact_ids: completionIds } : graphData;
      };
      const cacheableView = mode === 'active' && !terminal && !factDetail && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy;
      const cacheViewKey = cacheableView ? (graph ? 'factgraph' : input.view === 'channel' ? `channel:${input.kind}` : input.view) : null;
      let cacheFpKey = null;
      if (cacheableView) {
        const fp = await sharedDiskFingerprint(projectId, graph);
        guard();
        if (fp?.nonEmpty && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy) {
          const coreWriteAt = workspaceCoreWrites.get(p)?.endedAt ?? 0;
          const researchWriteState = research.projectDashboardWriteState?.(projectId);
          cacheFpKey = `${fp.key}|cw:${coreWriteAt}|rw:${researchWriteState?.pending ? 1 : 0}:${researchWriteState?.endedAt ?? 0}`;
          const projectCache = dashboardReadCache.get(p);
          const hit = projectCache?.get(cacheViewKey);
          if (hit && hit.fpKey === cacheFpKey) {
            if (graph) {
              displayedAsOf = hit.payload.asOf;
              return attachCompletionFacts(hit.payload);
            }
            if (input.view === 'overview') return { ...attachWorkers(hit.payload), updated_at: Math.floor(Date.now() / 1000) };
            return hit.payload;
          }
        }
      }
      const operation = graph || factDetail ? 'dashboard_factgraph' : 'dashboard_memory';
      const admission = Object.freeze({});
      dashboardViewAdmissions.set(admission, Object.freeze({ project: p, operation, guard, recheck, assertProjectOwned, publication, workspace: mode !== 'document' }));
      const args = graph ? {} : factDetail ? { mode: 'fact', factId: input.factId,
        ...(detailAsOf ? { asOf: detailAsOf } : {}), ...(archiveRevision ? { terminal: true } : {}) } : input;
      const isGraphSizeLimit = err => err?.coreError?.code === 'size_limit'
        || err?.runtime?.coreError?.code === 'size_limit'
        || err?.cause?.coreError?.code === 'size_limit'
        || err?.state?.current?.outcome?.failure?.runtime?.coreError?.code === 'size_limit';
      const isPageDrift = err => err?.coreError?.code === 'fact_page_changed'
        || err?.runtime?.coreError?.code === 'fact_page_changed'
        || err?.cause?.coreError?.code === 'fact_page_changed'
        || err?.state?.current?.outcome?.failure?.runtime?.coreError?.code === 'fact_page_changed';
      async function readFactgraphIndex() {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            let offset = 0, asOf, maxDepth, totalNodes, totalEdges, revision, subgoalsOverlay = null, subgoalEdgesOverlay = null, provenanceOverlay = null, prunedCountOverlay = 0;
            const nodes = [], edges = [];
            for (let pageNo = 0; pageNo < 64; pageNo++) {
              guard();
              // Each page starts a fresh Core and inventories the entire project.
              // Ask for its supported maximum; Core still shrinks to 512 KiB.
              const pageArgs = { mode: 'index', offset, limit: 1024, ...(asOf ? { asOf } : {}), ...(terminal ? { terminal: true } : {}) };
              const res = await queueCore(p, 'dashboard_factgraph', pageArgs, null, false, null, admission);
              guard();
              const page = res.page;
              asOf ??= res.asOf;
              totalNodes ??= page.total_nodes;
              totalEdges ??= page.total_edges;
              maxDepth ??= page.max_depth;
              revision ??= res.inventoryRevision;
              check(res.asOf === asOf && res.inventoryRevision === revision && page.total_nodes === totalNodes
                && page.total_edges === totalEdges && page.max_depth === maxDepth && page.offset === nodes.length
                && page.offset === offset && (!page.has_more || page.next_offset === offset + page.returned), 'PROJECT_DASHBOARD_VIEW_CHANGED');
              if (page.offset === 0 && Array.isArray(page.subgoals) && Array.isArray(page.subgoal_edges)) {
                subgoalsOverlay = page.subgoals;
                subgoalEdgesOverlay = page.subgoal_edges;
              }
              if (page.offset === 0 && page.provenance) provenanceOverlay = page.provenance;
              if (page.offset === 0 && Number.isSafeInteger(page.pruned_count) && page.pruned_count > 0) prunedCountOverlay = page.pruned_count;
              for (const n of page.nodes) {
                nodes.push({ id: n.id, author: n.author, depth: n.depth, statement: n.statement,
                  predecessors: [...n.predecessors], detailLoaded: false });
                for (const pred of n.predecessors) edges.push({ source: pred, target: n.id });
              }
              if (!page.has_more) break;
              offset = page.next_offset;
            }
            const ids = new Set(nodes.map(n => n.id));
            check(nodes.length === totalNodes && ids.size === totalNodes && nodes.length <= GRAPH_FACT_LIMIT
              && edges.length === totalEdges && edges.length <= GRAPH_EDGE_LIMIT && edges.every(e => ids.has(e.source)), 'PROJECT_DASHBOARD_VIEW_CHANGED');
            return {
              graph: {
                nodes, edges, max_depth: maxDepth, detailOnDemand: true, ...(!publication ? { asOf } : {}),
                ...(subgoalsOverlay ? { subgoals: subgoalsOverlay, subgoal_edges: subgoalEdgesOverlay } : {}),
                ...(provenanceOverlay ? { provenance: provenanceOverlay } : {}),
                ...(prunedCountOverlay > 0 ? { pruned_count: prunedCountOverlay } : {}),
              },
              asOf,
              ...(terminal ? { inventoryRevision: revision } : {}),
            };
          } catch (pageErr) {
            if (isPageDrift(pageErr) && attempt === 0) continue;
            throw pageErr;
          }
        }
        return null;
      }
      let result;
      if (graph && largeFactgraphProjects.has(p)) {
        result = await readFactgraphIndex();
      } else {
        try {
          result = await queueCore(p, operation, terminal ? { ...args, terminal: true } : args, null, false, null, admission);
        } catch (error) {
          if (factDetail && isPageDrift(error) && dashboardReadCache.get(p)?.get('factgraph')?.payload.asOf === detailAsOf) {
            dashboardReadCache.get(p)?.delete('factgraph');
          }
          if (!graph || !isGraphSizeLimit(error)) throw error;
          // Large fact graph (M-07): stream lightweight index pages within existing 1 MiB Core IPC cap.
          largeFactgraphProjects.add(p);
          result = await readFactgraphIndex();
        }
      }
      guard();
      if (factDetail) {
        check(result.fact.id === input.factId && detailAsOf === displayedAsOf && (!detailAsOf || result.asOf === detailAsOf)
          && (!archiveRevision || result.inventoryRevision === archiveRevision), 'PROJECT_DASHBOARD_VIEW_CHANGED');
        result = { ...result, fact: { ...result.fact, asOf: archiveRevision ?? result.asOf } };
      }
      if (terminal) {
        const projected = fence.project(terminal, input, result);
        if (graph && !publication) displayedAsOf = projected.asOf;
        const data = graph ? attachCompletionFacts(projected) : attachWorkers(projected);
        recordRevision?.(endedAt, result.inventoryRevision);
        return data;
      }
      const rawPayload = graph ? result.graph : factDetail ? result.fact : result.data;
      if (cacheableView && cacheFpKey && rawPayload && !p.coreBlocked && !p.persistenceFailed && !p.coreBusy) {
        const postFp = await sharedDiskFingerprint(projectId, graph);
        guard();
        const postWriteAt = workspaceCoreWrites.get(p)?.endedAt ?? 0;
        const postResearch = research.projectDashboardWriteState?.(projectId);
        const postFpKey = postFp?.nonEmpty
          ? `${postFp.key}|cw:${postWriteAt}|rw:${postResearch?.pending ? 1 : 0}:${postResearch?.endedAt ?? 0}`
          : null;
        if (postFpKey === cacheFpKey) {
          let projectCache = dashboardReadCache.get(p);
          if (!projectCache) { projectCache = new Map(); dashboardReadCache.set(p, projectCache); }
          projectCache.set(cacheViewKey, { fpKey: cacheFpKey, payload: rawPayload });
          if (projectCache.size > 16) projectCache.delete(projectCache.keys().next().value);
        }
      }
      if (graph) displayedAsOf = result.graph.asOf;
      return graph ? attachCompletionFacts(result.graph) : factDetail ? result.fact : attachWorkers(result.data);
    });
  }
  async function collectChildSummary(parent, subgoal) {
    const childId = subgoal.delegatedProjectId;
    const child = childId ? projects.get(childId) : null;
    const goalState = childId && goals ? goals.peekState(childId) : { managed: false, state: 'unmanaged', waitReason: null, continuationBudget: null };
    const base = {
      subgoalId: subgoal.subgoalId,
      title: subgoal.title,
      childProjectId: childId,
      projectState: child?.meta?.state ?? 'missing',
      state: goalState.state,
      waitReason: goalState.waitReason ?? null,
      verifiedFactCount: 0,
      candidateFactIds: [],
      lastSummary: '',
      budgetUsed: {
        continuesUsed: goalState.continuationBudget?.reserved ?? 0,
        continuesLimit: goalState.continuationBudget?.limit ?? (child?.meta?.subprojectMeta?.maxAutomaticContinues ?? DEFAULT_SUBPROJECT_MAX_CONTINUES),
        maxRounds: child ? (projectWorkerPolicy(child.meta)?.maxRounds ?? DEFAULT_SUBPROJECT_MAX_ROUNDS) : 0,
        workers: child ? workersOf(child.meta).length : 0,
      },
    };
    if (!child || child.meta.state !== 'ready' || child.persistenceFailed) return base;
    try {
      const [pageRes, provRes, gmRes] = await Promise.all([
        queueSubprojectCore(child, 'fact_list_page', { limit: 64 }).catch(() => null),
        queueSubprojectCore(child, 'subproject_provenance', {}).catch(() => null),
        queueSubprojectCore(child, 'gm_recent', { kinds: ['elaboration', 'conclusion', 'obstacle'], limit: 1 }).catch(() => null),
      ]);
      const seedIds = new Set(Object.keys(provRes?.seeds ?? {}));
      const items = Array.isArray(pageRes?.page?.facts) ? pageRes.page.facts
        : (Array.isArray(pageRes?.facts) ? pageRes.facts : []);
      const childFacts = items.filter(f => typeof f?.fact_id === 'string' && !seedIds.has(f.fact_id));
      base.verifiedFactCount = childFacts.length;
      base.candidateFactIds = childFacts.slice(-8).map(f => f.fact_id);
      const latest = Array.isArray(gmRes?.entries) ? gmRes.entries[0] : null;
      if (latest) base.lastSummary = truncateUtf8(latest.claim_preview || latest.claimPreview || latest.claim || '', 300);
    } catch { /* keep partial summary */ }
    subprojectSummaryCache.set(childId, copy(base));
    return base;
  }

  function activeSubprojectsFor(parentId) {
    return subprojectsOf(parentId).filter(c => {
      // A new child's Main is ready before seed mounting and Goal activation finish.
      if (c.delegating || c.subprojectActivations || ['queued', 'preparing'].includes(c.meta.state)) return true;
      if (c.meta.state !== 'ready') return false;
      const st = goals ? goals.peekState(c.meta.projectId).state : 'unmanaged';
      return ['active', 'paused'].includes(st);
    });
  }

  async function prepareSubprojectSlots(parentId) {
    // A deferred Goal looks blocked until its local record is read, even if paused.
    if (!deferHistoricalWork) return;
    for (const { meta } of subprojectsOf(parentId)) {
      if (goals.peekState(meta.projectId).historicalDeferred) await goals.prepareProject(meta.projectId);
    }
  }

  async function withSubprojectActivation(child, activate) {
    const { parentProjectId } = child.meta;
    await prepareSubprojectSlots(parentProjectId);
    const others = activeSubprojectsFor(parentProjectId).filter(c => c !== child);
    check(others.length < MAX_ACTIVE_SUBPROJECTS, 'SUBPROJECT_ACTIVE_LIMIT');
    child.subprojectActivations = (child.subprojectActivations ?? 0) + 1;
    try { return await activate(); }
    finally { child.subprojectActivations--; }
  }

  async function resolveDelegatedChild(parent, subgoalId, ctx) {
    check(typeof subgoalId === 'string' && SUBGOAL_ID.test(subgoalId), 'PROJECT_INVALID_INPUT');
    let sgReply;
    try { sgReply = await queueCore(parent, 'subgoal_get', { subgoalId }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_get') || error; }
    const sg = sgReply?.subgoal;
    check(object(sg) && sg.subgoalId === subgoalId, 'PROJECT_CORE_INVALID_RESULT');
    check(sg.status === 'delegated' && typeof sg.delegatedProjectId === 'string', 'SUBGOAL_NOT_DELEGATED');
    const child = get(sg.delegatedProjectId);
    check(child.meta.parentProjectId === parent.meta.projectId && child.meta.parentSubgoalId === subgoalId, 'SUBPROJECT_OWNERSHIP_MISMATCH');
    if (child.detailsDeferred) await ensureProjectDetails(child);
    return { subgoal: sg, child };
  }

  async function delegateSubgoal(parent, args, ctx) {
    fields(args, ['subgoalId', 'extraSeedFactIds', 'workers', 'maxRounds', 'maxAutomaticContinues', 'brief'], ['subgoalId']);
    check(typeof args.subgoalId === 'string' && SUBGOAL_ID.test(args.subgoalId), 'PROJECT_INVALID_INPUT');
    const extraSeeds = Object.hasOwn(args, 'extraSeedFactIds') ? args.extraSeedFactIds : [];
    check(Array.isArray(extraSeeds) && extraSeeds.length <= 128 && extraSeeds.every(f => typeof f === 'string' && FACT_ID.test(f))
      && new Set(extraSeeds).size === extraSeeds.length, 'PROJECT_INVALID_INPUT');
    const workers = Object.hasOwn(args, 'workers') ? args.workers : DEFAULT_SUBPROJECT_WORKERS;
    check(Number.isInteger(workers) && workers >= 1 && workers <= MAX_SUBPROJECT_WORKERS && isProjectWorkerCount(workers), 'PROJECT_INVALID_INPUT');
    const maxRounds = Object.hasOwn(args, 'maxRounds') ? args.maxRounds : DEFAULT_SUBPROJECT_MAX_ROUNDS;
    check(Number.isInteger(maxRounds) && maxRounds >= 1 && maxRounds <= MAX_SUBPROJECT_MAX_ROUNDS, 'PROJECT_INVALID_INPUT');
    const maxAutomaticContinues = Object.hasOwn(args, 'maxAutomaticContinues') ? args.maxAutomaticContinues : DEFAULT_SUBPROJECT_MAX_CONTINUES;
    check(Number.isInteger(maxAutomaticContinues) && maxAutomaticContinues >= 1 && maxAutomaticContinues <= MAX_SUBPROJECT_MAX_CONTINUES, 'PROJECT_INVALID_INPUT');
    const brief = Object.hasOwn(args, 'brief') && args.brief !== null ? args.brief : '';
    check(typeof brief === 'string' && !brief.includes('\0') && Buffer.byteLength(brief) <= MAX_SUBPROJECT_BRIEF_BYTES, 'PROJECT_INVALID_INPUT');

    check((parent.meta.depth ?? 0) < MAX_SUBPROJECT_DEPTH, 'SUBPROJECT_DEPTH_EXCEEDED');
    check(goals?.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    await prepareSubprojectSlots(parent.meta.projectId);
    check(activeSubprojectsFor(parent.meta.projectId).length < MAX_ACTIVE_SUBPROJECTS, 'SUBPROJECT_ACTIVE_LIMIT');

    // Fetch target subgoal and confirm active status.
    let sgReply;
    try { sgReply = await queueCore(parent, 'subgoal_get', { subgoalId: args.subgoalId }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_get') || error; }
    const subgoal = sgReply?.subgoal;
    check(object(subgoal) && subgoal.subgoalId === args.subgoalId, 'PROJECT_CORE_INVALID_RESULT');
    check(subgoal.status === 'active', 'SUBGOAL_NOT_ACTIVE');

    // Prepare frozen parent seed facts + glossary + historical subgoal notes.
    const seedFactIds = [...new Set([...(subgoal.dependsOnFactIds ?? []), ...extraSeeds])];
    let preparedSeeds;
    try { preparedSeeds = await queueCore(parent, 'subproject_prepare_seeds', { factIds: seedFactIds }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subproject_prepare_seeds') || error; }
    let priorMemory = [];
    try {
      const gmRes = await queueCore(parent, 'gm_recent', {
        subgoal: subgoal.subgoalId,
        kinds: ['dead_end', 'obstacle', 'conclusion'],
        limit: 20,
      }, ctx, true);
      if (Array.isArray(gmRes?.entries)) priorMemory = gmRes.entries;
    } catch { /* best-effort handoff */ }

    let parentOperatorProfile = 'Hana Math project.';
    try {
      const parentInput = await store.readJson(location(parent, 'input.json'));
      if (typeof parentInput?.operatorProfile === 'string' && parentInput.operatorProfile.trim()) {
        parentOperatorProfile = parentInput.operatorProfile;
      }
    } catch { /* fallback default */ }

    const childProblem = buildSubprojectProblem({
      parentProjectId: parent.meta.projectId,
      subgoal,
      brief,
      seeds: preparedSeeds.seeds ?? [],
      priorMemory,
    });

    const parentPolicy = projectWorkerPolicy(parent.meta) ?? normalizeResearchWorkerPolicy({});
    const childPolicy = normalizeResearchWorkerPolicy({ ...parentPolicy, maxRounds });
    const childProjectId = `project-${randomUUID()}`;
    const blank = workerId => ({ workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null });
    const child = wrap({
      schemaVersion: 1,
      projectId: childProjectId,
      revision: 0,
      state: 'preparing',
      creator: parent.meta.creator ? copy(parent.meta.creator) : null,
      taskId: null,
      taskCreation: 'confirmed',
      taskSettlement: 'confirmed',
      main: null,
      startup: { state: 'not-sent' },
      error: null,
      workerPolicy: childPolicy,
      researchMode: parent.meta.researchMode ?? 'default',
      assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
      worker: blank(WORKER),
      ...(workers > 1 ? { extraWorkers: PROJECT_WORKER_IDS.slice(1, workers).map(blank) } : {}),
      parentProjectId: parent.meta.projectId,
      parentSubgoalId: subgoal.subgoalId,
      depth: (parent.meta.depth ?? 0) + 1,
      subprojectMeta: {
        createdAt: Date.now(),
        subgoalTitle: subgoal.title,
        brief,
        seedFactIds,
        maxAutomaticContinues,
      },
    });
    let delegList;
    try { delegList = await queueCore(parent, 'subgoal_list', { status: 'delegated' }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_list') || error; }
    check(Array.isArray(delegList?.subgoals) && Number.isSafeInteger(delegList.counts?.delegated)
      && delegList.counts.delegated >= delegList.subgoals.length, 'PROJECT_CORE_INVALID_RESULT');

    // Recheck both limits and reserve without yielding. Core may not yet see a
    // sibling that is preparing its workspace or mounting seeds.
    check(goals.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    const active = activeSubprojectsFor(parent.meta.projectId);
    const pending = active.filter(c => c.delegating && !delegList.subgoals.some(sg => sg.delegatedProjectId === c.meta.projectId));
    check(active.length < MAX_ACTIVE_SUBPROJECTS && delegList.counts.delegated + pending.length < MAX_ACTIVE_SUBPROJECTS,
      'SUBPROJECT_ACTIVE_LIMIT');
    child.delegating = true;
    projects.set(childProjectId, child);
    let goalInfo = null;
    try {
      await store.mkdir(`${BASE}/${childProjectId}`, true);
      freshProjects.add(child);
      await store.write(location(child, 'input.json'), json({
        problem: childProblem,
        operatorProfile: parentOperatorProfile,
        workerPolicy: childPolicy,
        workers,
        startGoal: true,
        parentProjectId: parent.meta.projectId,
        parentSubgoalId: subgoal.subgoalId,
      }));
      await save(child);

      const prepared = await bounded(contexts.prepare({
        projectId: childProjectId,
        problem: childProblem,
        operatorProfile: parentOperatorProfile,
        workerTask: 'Await assignment by the subproject main.',
      }));
      check(prepared?.projectId === childProjectId && prepared.state === 'ready' && prepared.reused !== true, 'PROJECT_NOT_FRESH');
      const mainWs = await bounded(contexts.prepareProjectWorkspace({ projectId: childProjectId, role: 'main' }));
      for (const worker of workersOf(child.meta)) {
        await bounded(contexts.prepareProjectWorkspace({ projectId: childProjectId, role: 'worker', workerId: worker.workerId }));
      }
      const cwd = store.absolute(`context/projects/${childProjectId}/main`), kind = `math-project:${childProjectId}:main`;
      check(mainWs?.state === 'ready' && mainWs.cwd === cwd && mainWs.scope === 'project-main' && mainWs.localMemory === null, 'PROJECT_WORKSPACE_MISMATCH');

      const subTitle = formatSubprojectMainTitle({
        parentProjectId: parent.meta.projectId,
        projectId: childProjectId,
        subgoalId: subgoal.subgoalId,
        subgoalTitle: subgoal.title,
      });
      const binding = await bounded(track(child, createMainSession(sdk, {
        profiles, cwd, kind, ...(subTitle ? { title: subTitle } : {}), includeGoalTools: true,
        onState: async state => { child.meta.main = copy(state); await save(child); },
      })));
      check(binding?.state === 'ready' && binding.identityConfirmed === true && binding.cwd === cwd && binding.kind === kind
        && binding.namespace === 'home' && binding.visibility === 'public' && binding.ownerPluginId === APP && typeof binding.sessionId === 'string', 'PROJECT_MAIN_UNCONFIRMED');

      child.meta.main = copy(binding);
      child.meta.state = 'ready';
      await save(child);

      // Mount frozen parent seed facts & inherited glossary BEFORE starting child Goal or sending kickoff.
      try {
        await queueSubprojectCore(child, 'subproject_mount_seeds', {
          parentProjectId: parent.meta.projectId,
          seeds: preparedSeeds.seeds ?? [],
          glossary: preparedSeeds.glossary ?? {},
        });
      } catch (error) {
        throw mapSubprojectCoreError(error, 'subproject_mount_seeds') || error;
      }

      // Transition parent subgoal -> delegated BEFORE dispatching child kickoff so parent state is consistent.
      check(goals.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
      try {
        await queueCore(parent, 'subgoal_delegate', { subgoalId: subgoal.subgoalId, delegatedProjectId: childProjectId }, ctx, true);
      } catch (error) {
        throw mapSubprojectCoreError(error, 'subgoal_delegate') || error;
      }

      // Start bounded child Goal and deliver subproject kickoff.
      child.meta.startup = { state: 'pending' };
      await save(child);
      goalInfo = await bounded(goals.startFromSetup(childProjectId, binding, { maxAutomaticContinues }));
      const baseKickoff = setupKickoff(child.meta, binding, goalInfo);
      const childKickoff = buildSubprojectKickoff({
        childProjectId,
        parentProjectId: parent.meta.projectId,
        subgoal,
        seedFactIds,
        workers,
        maxRounds,
        maxAutomaticContinues,
        goalInfo,
        baseKickoff,
      });
      const sent = await bounded(track(child, sdk.sessions.send({ sessionId: binding.sessionId, text: childKickoff })));
      check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath, 'PROJECT_STARTUP_UNCONFIRMED');
      child.meta.startup = { state: 'accepted' };
      await save(child);

      // Automatically unbind any parent worker previously mounted on this subgoal.
      const unboundParentWorkers = [];
      let parentDirty = false;
      for (const worker of workersOf(parent.meta)) {
        if (worker.assignment?.subgoalId === subgoal.subgoalId) {
          delete worker.assignment.subgoalId;
          parentDirty = true;
          unboundParentWorkers.push(worker.workerId);
          if (typeof contexts.clearWorkerSubgoal === 'function') {
            await contexts.clearWorkerSubgoal({ projectId: parent.meta.projectId, workerId: worker.workerId }).catch(() => {});
          }
        }
      }
      if (parentDirty) await save(parent);

      const summary = await collectChildSummary(parent, { ...subgoal, delegatedProjectId: childProjectId });
      // Count successful handoffs only. No await between observing the history
      // and releasing this reservation, including when two delegates finish together.
      const prior = subprojectsOf(parent.meta.projectId).filter(c => !c.delegating && c.meta.state === 'ready'
        && c.meta.startup?.state === 'accepted').length;
      return {
        delegated: true,
        ...(prior === SUBPROJECT_HISTORY_THRESHOLD ? { historyNotice: {
          threshold: SUBPROJECT_HISTORY_THRESHOLD, total: prior + 1,
          message: `This parent now has more than ${SUBPROJECT_HISTORY_THRESHOLD} subprojects. Review the cumulative budget; completed history does not use active slots.`,
        } } : {}),
        subgoalId: subgoal.subgoalId,
        childProjectId,
        childMainSessionId: binding.sessionId,
        seedFactIds,
        budget: { workers, maxRounds, maxAutomaticContinues },
        unboundParentWorkers,
        summary,
      };
    } catch (error) {
      if (goalInfo) await goals.failSetup(childProjectId, error).catch(() => {});
      child.meta.state = 'unconfirmed';
      child.meta.error = code(error);
      await save(child).catch(() => {});
      throw error;
    } finally {
      child.delegating = false;
    }
  }

  async function subprojectStatus(parent, args, ctx) {
    fields(args, ['subgoalId'], []);
    if (Object.hasOwn(args, 'subgoalId') && args.subgoalId !== null) {
      const { subgoal } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
      const summary = await collectChildSummary(parent, subgoal);
      return { subprojects: [summary] };
    }
    const listed = await queueCore(parent, 'subgoal_list', { status: 'delegated' }, ctx, true);
    const delegated = Array.isArray(listed?.subgoals) ? listed.subgoals : [];
    const summaries = [];
    for (const sg of delegated) summaries.push(await collectChildSummary(parent, sg));
    return { subprojects: summaries };
  }

  async function subprojectMessage(parent, args, ctx) {
    fields(args, ['subgoalId', 'message'], ['subgoalId', 'message']);
    check(typeof args.message === 'string' && args.message.trim().length > 0 && !args.message.includes('\0')
      && Buffer.byteLength(args.message) <= MAX_SUBPROJECT_MESSAGE_BYTES, 'PROJECT_INVALID_INPUT');
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);
    const textBody = `[Parent Main Guidance for ${subgoal.subgoalId}]: ${args.message.trim()}`;
    const sent = await bounded(track(child, sdk.sessions.send({ sessionId: child.meta.main.sessionId, text: textBody })));
    check(sent?.accepted === true && sent.ok !== false && !sent.error, 'SUBPROJECT_MESSAGE_FAILED');
    return { delivered: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, sessionId: child.meta.main.sessionId };
  }

  async function subprojectExtend(parent, args, ctx) {
    fields(args, ['subgoalId', 'addAutomaticContinues', 'maxRounds'], ['subgoalId']);
    const hasContinues = Object.hasOwn(args, 'addAutomaticContinues');
    const hasRounds = Object.hasOwn(args, 'maxRounds');
    check(hasContinues || hasRounds, 'PROJECT_INVALID_INPUT');
    if (hasContinues) check(Number.isInteger(args.addAutomaticContinues) && args.addAutomaticContinues >= 1 && args.addAutomaticContinues <= MAX_SUBPROJECT_ADD_CONTINUES, 'PROJECT_INVALID_INPUT');
    if (hasRounds) check(Number.isInteger(args.maxRounds) && args.maxRounds >= 1 && args.maxRounds <= MAX_SUBPROJECT_MAX_ROUNDS, 'PROJECT_INVALID_INPUT');
    check(goals?.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);
    if (hasRounds) {
      const current = projectWorkerPolicy(child.meta) ?? normalizeResearchWorkerPolicy({});
      child.meta.workerPolicy = normalizeResearchWorkerPolicy({ ...current, maxRounds: args.maxRounds });
      await save(child);
    }
    let goalView = null;
    if (hasContinues) {
      goalView = await goals.extendBudget(child.meta.projectId, {
        addAutomaticContinues: args.addAutomaticContinues,
        maxLimit: MAX_SUBPROJECT_MAX_CONTINUES,
      });
    }
    const summary = await collectChildSummary(parent, subgoal);
    return { extended: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, goal: goalView, summary };
  }

  async function subprojectResume(parent, args, ctx) {
    fields(args, ['subgoalId', 'maxAutomaticContinues'], ['subgoalId']);
    const hasContinues = Object.hasOwn(args, 'maxAutomaticContinues') && args.maxAutomaticContinues !== null;
    if (hasContinues) {
      check(Number.isInteger(args.maxAutomaticContinues) && args.maxAutomaticContinues >= 1
        && args.maxAutomaticContinues <= MAX_SUBPROJECT_MAX_CONTINUES, 'PROJECT_INVALID_INPUT');
    }
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);
    // Collect child summary before activating Goal so Core reads never race with post-restart kick() readiness checks.
    const priorSummary = await collectChildSummary(parent, subgoal);
    const goalView = await runGoalAction(() => withSubprojectActivation(child, () => goals.resumeByParent(
      child.meta.projectId,
      hasContinues ? { maxAutomaticContinues: args.maxAutomaticContinues } : {},
    )));
    const summary = {
      ...priorSummary,
      state: goalView.state,
      waitReason: goalView.waitReason ?? null,
      budgetUsed: {
        ...priorSummary.budgetUsed,
        continuesUsed: goalView.continuationBudget?.reserved ?? priorSummary.budgetUsed.continuesUsed,
        continuesLimit: goalView.continuationBudget?.limit ?? priorSummary.budgetUsed.continuesLimit,
      },
    };
    subprojectSummaryCache.set(child.meta.projectId, copy(summary));
    return { resumed: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, goal: goalView, summary };
  }

  async function subprojectMerge(parent, args, ctx) {
    fields(args, ['subgoalId', 'factIds', 'mode'], ['subgoalId', 'factIds']);
    check(Array.isArray(args.factIds) && args.factIds.length >= 1 && args.factIds.length <= 64
      && args.factIds.every(f => typeof f === 'string' && FACT_ID.test(f))
      && new Set(args.factIds).size === args.factIds.length, 'PROJECT_INVALID_INPUT');
    const mode = Object.hasOwn(args, 'mode') && args.mode !== null ? args.mode : 'encapsulated';
    check(['encapsulated', 'closure'].includes(mode), 'PROJECT_INVALID_INPUT');
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);

    // 1. Export & cryptographically verify transitive closure under child's project lock.
    let bundle;
    try { bundle = await queueSubprojectCore(child, 'subproject_export_bundle', { factIds: args.factIds }); }
    catch (error) { throw mapSubprojectCoreError(error, 'subproject_export_bundle') || error; }

    // 2. Mechanically verify seeds/hashes/glossary, write to parent FactGraph + imports.json, and solve subgoal atomically.
    let imported;
    try {
      imported = await queueCore(parent, 'subproject_import_bundle', {
        subgoalId: subgoal.subgoalId,
        mode,
        childProjectId: bundle.childProjectId,
        selectedFactIds: bundle.selectedFactIds,
        reachedSeeds: bundle.reachedSeeds,
        closureFacts: bundle.closureFacts,
        bundleSha256: bundle.bundleSha256,
      }, ctx, true);
    } catch (error) {
      throw mapSubprojectCoreError(error, 'subproject_import_bundle') || error;
    }

    // 3. Cleanly stop child Goal & workers after durable parent merge.
    await goals?.cascadeStop(child.meta.projectId, { force: false }).catch(() => {});
    subprojectSummaryCache.delete(child.meta.projectId);
    return { merged: true, childProjectId: child.meta.projectId, ...imported };
  }

  async function subprojectAbort(parent, args, ctx) {
    fields(args, ['subgoalId', 'outcome', 'reason', 'force'], ['subgoalId', 'reason']);
    const outcome = Object.hasOwn(args, 'outcome') && args.outcome !== null ? args.outcome : 'reclaim';
    check(['reclaim', 'abandon'].includes(outcome), 'PROJECT_INVALID_INPUT');
    check(typeof args.reason === 'string' && args.reason.trim().length > 0 && !args.reason.includes('\0')
      && Buffer.byteLength(args.reason) <= 2048, 'PROJECT_INVALID_INPUT');
    const force = args.force === true;
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);

    // 1. Collect child summary before stopping so partial insights are preserved on reclaim.
    const childSummary = await collectChildSummary(parent, subgoal);

    // 2. Cascade-stop child Goal & workers first.
    await goals?.cascadeStop(child.meta.projectId, { force }).catch(() => {});
    subprojectSummaryCache.delete(child.meta.projectId);

    // 3. On reclaim, write a compact handback summary into parent subgoal memory (best-effort).
    if (outcome === 'reclaim') {
      const claim = truncateUtf8(
        `Subproject ${child.meta.projectId} stopped (${args.reason.trim()}): verifiedFacts=${childSummary.verifiedFactCount}${childSummary.lastSummary ? `; last summary: ${childSummary.lastSummary}` : ''}`,
        2048,
      );
      await queueCore(parent, 'gm_add', {
        kind: 'direction',
        claim,
        verifiable: false,
        links: { subgoal: subgoal.subgoalId, childProjectId: child.meta.projectId },
      }, ctx, true).catch(() => {});
    }

    // 4. Transition parent subgoal delegated -> active (reclaim) or abandoned.
    let undelegated;
    try {
      undelegated = await queueCore(parent, 'subgoal_undelegate', {
        subgoalId: subgoal.subgoalId,
        targetStatus: outcome === 'abandon' ? 'abandoned' : 'active',
        reason: args.reason.trim(),
      }, ctx, true);
    } catch (error) {
      throw mapSubprojectCoreError(error, 'subgoal_undelegate') || error;
    }

    return {
      aborted: true,
      outcome,
      subgoalId: subgoal.subgoalId,
      childProjectId: child.meta.projectId,
      subgoal: undelegated.subgoal,
      childSummary,
    };
  }

  async function subprojectProvenance(projectId, ctx) {
    const p = get(projectId);
    await authorize(p, ctx, false, undefined, { readOnly: true });
    ready(p);
    return queueSubprojectCore(p, 'subproject_provenance', {});
  }

  function handlesExplorer(ctx) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath || !explorerService) return false;
    return explorerService.resolveSession(ctx.sessionPath) !== null;
  }

  function registerRefinerSession(projectId, branchId, leadSession) {
    if (typeof leadSession?.sessionPath === 'string' && leadSession.sessionPath) {
      refinerSessionsByPath.set(leadSession.sessionPath, {
        projectId,
        branchId,
        leadSession: structuredClone(leadSession),
      });
    }
  }

  function enqueueRefinerWake(branchId, fn) {
    const prev = refinerWakeQueues.get(branchId) || Promise.resolve();
    const next = prev.catch(() => null).then(fn);
    const tail = next.catch(() => null).finally(() => {
      if (refinerWakeQueues.get(branchId) === tail) refinerWakeQueues.delete(branchId);
    });
    refinerWakeQueues.set(branchId, tail);
    return next;
  }

  async function findRefinerBinding(ctx, preferredProjectId = null) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath) return null;
    const cached = refinerSessionsByPath.get(ctx.sessionPath);
    if (cached && (!preferredProjectId || cached.projectId === preferredProjectId)) return cached;
    const projectIds = preferredProjectId && projects.has(preferredProjectId)
      ? [preferredProjectId]
      : [...projects.keys()];
    for (const pid of projectIds) {
      let listed = null;
      try {
        listed = await proofRefinement.listBranches({ projectId: pid });
      } catch {
        continue;
      }
      const match = (listed?.branches || []).find((b) =>
        b?.refinerSessionPath === ctx.sessionPath
        || (typeof ctx.sessionId === 'string' && ctx.sessionId && b?.refinerSessionId === ctx.sessionId),
      );
      if (!match) continue;
      try {
        const full = await proofRefinement.getBranch({ projectId: pid, branchId: match.branchId });
        if (full?.branch?.leadSession?.sessionPath) {
          registerRefinerSession(pid, match.branchId, full.branch.leadSession);
          const hydrated = refinerSessionsByPath.get(ctx.sessionPath);
          if (hydrated) return hydrated;
          return { projectId: pid, branchId: match.branchId, leadSession: structuredClone(full.branch.leadSession) };
        }
      } catch {
        // Ignore unreadable branch during discovery
      }
    }
    return null;
  }

  async function authorizeRefinerBinding(bound, ctx, { confirmLifecycle = false } = {}) {
    invocation(ctx);
    openForBusiness();
    check(bound && typeof bound.projectId === 'string' && typeof bound.branchId === 'string'
      && object(bound.leadSession) && typeof bound.leadSession.sessionId === 'string'
      && typeof bound.leadSession.agentId === 'string', 'REFINER_SESSION_DENIED');
    const p = projects.get(bound.projectId);
    check(p !== undefined, 'PROJECT_NOT_FOUND');
    live(p); ready(p);
    const { leadSession } = bound;
    const directPath = !confirmLifecycle && leadSession.sessionPath === ctx.sessionPath;
    let info = directPath
      ? await readFastSessionInfo(sdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' })
      : await readResearchSessionInfo(sdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
    if (directPath && info.path !== leadSession.sessionPath) {
      info = await readResearchSessionInfo(sdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
    }
    check(info.sessionId === leadSession.sessionId
      && info.cwd === leadSession.cwd
      && info.agentId === leadSession.agentId
      && (info.kind === undefined || info.kind === leadSession.kind)
      && info.lifecycle === 'active', 'REFINER_SESSION_DENIED');
    const listed = await listAgents();
    const matches = listed?.ok !== false && !listed?.error && Array.isArray(listed?.agents)
      ? listed.agents.filter((a) => a.id === leadSession.agentId)
      : [];
    check(matches.length === 1 && matches[0].state === 'active' && matches[0].deletedAt == null
      && matches[0].ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].visibility)
      && matches[0].plugin?.ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].plugin?.visibility)
      && matches[0].plugin?.kind === 'role' && matches[0].plugin?.roleId === REFINER_ROLE, 'REFINER_SESSION_DENIED');
    return { p, projectId: bound.projectId, branchId: bound.branchId, leadSession };
  }

  async function handlesRefiner(ctx) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath) return false;
    return (await findRefinerBinding(ctx)) !== null;
  }

  async function invokeRefiner(name, args, ctx) {
    invocation(ctx);
    openForBusiness();
    check(REFINER_READ_TOOL_SET.has(name), 'REFINER_TOOL_DENIED');
    const found = await findRefinerBinding(ctx);
    check(found !== null, 'REFINER_SESSION_INACTIVE');
    const bound = await authorizeRefinerBinding(found, ctx);
    assertNotSuperseded(bound.p);
    if (name === 'search_arxiv_theorems') {
      fields(args, ['query', 'num_results'], ['query']); text(args.query);
      check(Buffer.byteLength(args.query) <= 16384, 'PROJECT_INVALID_INPUT');
      return literature.search(args.query, args.num_results ?? 10);
    }
    try {
      const lookup = name === 'fact_get' ? factGetRequest(args, 'PROJECT_CORE_INVALID_INPUT') : null;
      const value = await queueRefinerReadCore(bound.p, name, lookup?.args ?? args, bound);
      if (!lookup) return value;
      const current = await authorizeRefinerBinding(await findRefinerBinding(ctx), ctx, { confirmLifecycle: true });
      check(current.p === bound.p && current.branchId === bound.branchId
        && current.leadSession.sessionId === bound.leadSession.sessionId, 'REFINER_SESSION_DENIED');
      assertNotSuperseded(current.p);
      return factGetResult(value, bound.projectId, lookup);
    } catch (error) {
      const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === name ? error.cause : error;
      if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === name) {
        const coreCode = core.coreError?.code;
        if (name === 'fact_get') {
          const mapped = coreCode === 'not_found' ? 'FACT_NOT_FOUND'
            : coreCode === 'revoked' ? 'FACT_REVOKED'
            : coreCode === 'size_limit' ? 'FACT_GET_TEXT_LIMIT' : null;
          if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        } else if (name === 'gm_get') {
          const mapped = coreCode === 'not_found' ? 'GM_NOT_FOUND'
            : coreCode === 'size_limit' ? 'GM_GET_TEXT_LIMIT' : null;
          if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        }
      }
      throw error;
    }
  }

  async function invokeExplorer(name, args, ctx) {
    invocation(ctx);
    openForBusiness();
    check(EXPLORER_READ_TOOL_SET.has(name), 'EXPLORER_TOOL_DENIED');
    const binding = explorerService?.resolveSession(ctx.sessionPath);
    check(binding !== null && binding !== undefined, 'EXPLORER_SESSION_INACTIVE');
    const p = projects.get(binding.projectId);
    check(p !== undefined, 'PROJECT_NOT_FOUND');
    live(p); ready(p); assertNotSuperseded(p);
    if (name === REFERENCE_READ_TOOL) {
      return referenceReader.read(p.meta.projectId, args);
    }
    if (name === 'search_arxiv_theorems') {
      fields(args, ['query', 'num_results'], ['query']); text(args.query);
      check(Buffer.byteLength(args.query) <= 16384, 'PROJECT_INVALID_INPUT');
      return literature.search(args.query, args.num_results ?? 10);
    }
    if (name === 'math_subgoal_read') {
      check(object(args) && typeof args.action === 'string' && EXPLORE_SUBGOAL_READ_ACTIONS.includes(args.action), 'EXPLORER_TOOL_DENIED');
      const { action, ...rest } = args;
      const op = `subgoal_${action}`;
      try { return await queueExplorerReadCore(p, op, rest, binding); }
      catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === op ? error.cause : error;
        if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === op) {
          const coreCode = core.coreError?.code;
          const mapped = coreCode === 'not_found' ? 'SUBGOAL_NOT_FOUND'
            : (coreCode === 'size_limit' && action === 'get') ? 'SUBGOAL_TEXT_LIMIT' : null;
          if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        }
        throw error;
      }
    }
    try {
      const lookup = name === 'fact_get' ? factGetRequest(args, 'PROJECT_CORE_INVALID_INPUT') : null;
      const value = await queueExplorerReadCore(p, name, lookup?.args ?? args, binding);
      return lookup ? factGetResult(value, p.meta.projectId, lookup) : value;
    } catch (error) {
      const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === name ? error.cause : error;
      if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === name) {
        const coreCode = core.coreError?.code;
        if (name === 'fact_get') {
          const mapped = coreCode === 'not_found' ? 'FACT_NOT_FOUND'
            : coreCode === 'revoked' ? 'FACT_REVOKED'
            : coreCode === 'size_limit' ? 'FACT_GET_TEXT_LIMIT' : null;
          if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        } else if (name === 'gm_get') {
          const mapped = coreCode === 'not_found' ? 'GM_NOT_FOUND'
            : coreCode === 'size_limit' ? 'GM_GET_TEXT_LIMIT' : null;
          if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        }
      }
      throw error;
    }
  }

  async function invoke(name, args, ctx) {
    check(MAIN_TOOLS.has(name), 'PROJECT_TOOL_DENIED');
    const lookup = name === 'fact_get' ? factGetRequest(args, 'PROJECT_CORE_INVALID_INPUT') : null;
    if (name !== 'search_arxiv_theorems' && name !== 'math_subgoal' && name !== 'math_subgoal_read' && name !== REFERENCE_READ_TOOL && name !== EXPLORE_TOOL) args = normalizeProjectCoreArguments(name, lookup?.args ?? args);
    const p = await boundMain(ctx); ready(p);
    if (name === REFERENCE_READ_TOOL) {
      return referenceReader.read(p.meta.projectId, args);
    }
    if (name === EXPLORE_TOOL) {
      assertNotSuperseded(p);
      check(explorerService !== null, 'EXPLORER_UNAVAILABLE');
      return explorerService.invoke({
        projectId: p.meta.projectId,
        cwd: p.meta.main.cwd,
        mainAgentId: p.meta.main.agentId,
        args,
      }, ctx);
    }
    if (name === 'search_arxiv_theorems') {
      fields(args, ['query', 'num_results'], ['query']); text(args.query);
      check(Buffer.byteLength(args.query) <= 16384, 'PROJECT_INVALID_INPUT');
      return literature.search(args.query, args.num_results ?? 10);
    }
    if (name === 'math_subgoal' || name === 'math_subgoal_read') {
      const SUBGOAL_ALL = name === 'math_subgoal_read'
        ? EXPLORE_SUBGOAL_READ_ACTIONS
        : ['create', 'update', 'solve', 'abandon', 'reopen', 'list', 'get',
          'delegate', 'subproject_status', 'subproject_message', 'subproject_extend', 'subproject_resume', 'subproject_merge', 'subproject_abort'];
      check(object(args) && typeof args.action === 'string' && SUBGOAL_ALL.includes(args.action), 'PROJECT_INVALID_INPUT');
      const { action, ...rest } = args;
      if (action !== 'list' && action !== 'get' && action !== 'subproject_status') {
        assertNotSuperseded(p);
      }
      if (action === 'delegate') return delegateSubgoal(p, rest, ctx);
      if (action === 'subproject_status') return subprojectStatus(p, rest, ctx);
      if (action === 'subproject_message') return subprojectMessage(p, rest, ctx);
      if (action === 'subproject_extend') return subprojectExtend(p, rest, ctx);
      if (action === 'subproject_resume') return subprojectResume(p, rest, ctx);
      if (action === 'subproject_merge') return subprojectMerge(p, rest, ctx);
      if (action === 'subproject_abort') return subprojectAbort(p, rest, ctx);
      const op = `subgoal_${action}`;
      const normalized = normalizeProjectCoreArguments(op, rest);
      try { return await queueCore(p, op, normalized, ctx, true); }
      catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === op ? error.cause : error;
        if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === op) {
          const coreCode = core.coreError?.code;
          const mapped = coreCode === 'not_found' ? 'SUBGOAL_NOT_FOUND'
            : coreCode === 'conflict' ? 'SUBGOAL_CONFLICT'
            : coreCode === 'cycle_detected' ? 'SUBGOAL_CYCLE_DETECTED'
            : coreCode === 'invalid_state' ? 'SUBGOAL_INVALID_STATE'
            : coreCode === 'revoked' ? 'FACT_REVOKED'
            : (coreCode === 'size_limit' && action === 'get') ? 'SUBGOAL_TEXT_LIMIT' : null;
          if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        }
        throw error;
      }
    }
    if (name === 'graph_neighbors') {
      try { return await queueCore(p, name, args, ctx, true); }
      catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === 'graph_neighbors' ? error.cause : error;
        if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === 'graph_neighbors') {
          const coreCode = core.coreError?.code;
          if (coreCode === 'not_found') throw Object.assign(failure('GRAPH_ANCHOR_NOT_FOUND'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
          if (coreCode === 'revoked') throw Object.assign(failure('FACT_REVOKED'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        }
        throw error;
      }
    }
    if (name === 'fact_get') {
      try {
        const value = await queueCore(p, name, args, ctx, true);
        await authorize(p, ctx, true, undefined, { readOnly: true, confirmLifecycle: true });
        return factGetResult(value, p.meta.projectId, lookup);
      } catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === 'fact_get' ? error.cause : error;
        if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === 'fact_get') {
          const coreCode = core.coreError?.code;
          if (coreCode === 'not_found' || coreCode === 'revoked') {
            throw Object.assign(failure(coreCode === 'revoked' ? 'FACT_REVOKED' : 'FACT_NOT_FOUND'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
          }
        }
        throw error;
      }
    }
    if (name === 'gm_get') {
      try { return await queueCore(p, name, args, ctx, true); }
      catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === 'gm_get' ? error.cause : error;
        if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === 'gm_get') {
          const coreCode = core.coreError?.code;
          if (coreCode === 'not_found') throw Object.assign(failure('GM_NOT_FOUND'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
          if (coreCode === 'size_limit') throw Object.assign(failure('GM_GET_TEXT_LIMIT'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
        }
        throw error;
      }
    }
    if (name === 'fact_revoke') {
      try {
        const revokeResult = await withFactMutationLock(p.meta.projectId, () => queueCore(p, name, args, ctx, true));
        const revokedIds = Array.isArray(revokeResult?.revoked) && revokeResult.revoked.length > 0
          ? revokeResult.revoked
          : (typeof args?.fact_id === 'string' ? [args.fact_id] : []);
        if (revokedIds.length > 0) {
          await broadcastFactRevocation({
            projectId: p.meta.projectId,
            revokedFactIds: revokedIds,
            reason: typeof args?.reason === 'string' ? args.reason : '',
            actor: 'main',
          }, INTERNAL_REVOKE_AUTHORITY).catch(() => {});
        }
        return revokeResult;
      } catch (error) {
        throw mapSubprojectCoreError(error, 'fact_revoke') || error;
      }
    }
    if (name === 'fact_prune' || name === 'fact_unprune') {
      return withFactMutationLock(p.meta.projectId, () => {
        assertNotSuperseded(p);
        return queueCore(p, name, args, ctx, true);
      });
    }
    if (name === 'gm_add') {
      assertNotSuperseded(p);
    }
    return queueCore(p, name, args, ctx, true);
  }
  async function list(ctx, options = null) {
    invocation(ctx); const prefetchedOwn = await ownSessions();
    const hasQueryOpts = options && typeof options === 'object'
      && (options.query !== undefined || options.fields !== undefined || options.limit !== undefined || options.cursor !== undefined);
    const entries = await Promise.all([...projects.values()].map(async p => {
      if (p.meta?.lifecycle === 'staging') return null;
      try {
        await authorize(p, ctx, false, () => {}, { prefetchedOwn });
        const row = view(p);
        if (hasQueryOpts && typeof p.meta.title === 'string' && !Object.hasOwn(row, 'title')) {
          row.title = p.meta.title;
        }
        return row;
      } catch (error) {
        if (!['PROJECT_OWNER_DENIED', 'PROJECT_MAIN_DENIED'].includes(error.code)) throw error;
        return null;
      }
    }));
    const visible = entries.filter(Boolean);
    if (!hasQueryOpts) return { projects: visible };
    const paged = queryListItems(visible, {
      query: options.query ?? null,
      fields: options.fields ?? null,
      limit: options.limit ?? null,
      cursor: options.cursor ?? null,
      scope: 'projects:list',
      searchKeys: ['projectId', 'title', 'state', 'problem'],
    });
    return {
      projects: paged.items,
      total: paged.total,
      hasMore: paged.hasMore,
      nextCursor: paged.nextCursor,
    };
  }
  // Load a project's Core journal and paper targets only when an authorized
  // caller actually requests this project. Empty maps before this read are
  // not evidence of a clean Core or an empty archive.
  async function loadProjectDetails(p) {
    const meta = p.meta, projectId = meta.projectId;
    const DETAIL_CONCURRENCY = 32;
    try {
      let files; try { files = await store.list(location(p, 'core')); } catch (error) { if (error.code === 'ENOENT') files = []; else throw error; }
      const ids = [];
      for (const file of files) {
        if (file.endsWith('.tmp') || file === '.DS_Store' || file.startsWith('._')) continue;
        check(file.endsWith('.json'), 'PROJECT_CORE_RECORD_INVALID');
        ids.push(contextId(file.slice(0, -5)));
      }
      let next = 0, failed = null;
      await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, ids.length) }, async () => {
        while (!failed) {
          const i = next++;
          if (i >= ids.length) return;
          const id = ids[i];
          try {
            const record = await store.readJson(location(p, `core/${id}.json`));
            check(record?.operationId === id && record.projectId === projectId && record.author === meta.main?.agentId && record.role === 'main'
              && Number.isSafeInteger(record.revision), 'PROJECT_CORE_RECORD_INVALID');
            p.records.set(id, record);
          } catch (error) { failed ||= error; return; }
        }
      }));
      if (failed) throw failed;
    } catch { p.coreBlocked = true; }
    try {
      let files; try { files = await store.list(location(p, 'targets')); } catch (error) { if (error.code === 'ENOENT') files = []; else throw error; }
      const targetFiles = files.filter(file => !file.endsWith('.tmp')); // Leftover atomic-write temporary, never a record.
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, targetFiles.length) }, async () => {
        while (true) {
          const i = next++;
          if (i >= targetFiles.length) return;
          const file = targetFiles[i];
          const paperId = file.endsWith('.json') && PAPER_ID.test(file.slice(0, -5)) ? file.slice(0, -5) : null;
          let record = null;
          if (paperId) { try { record = await store.readJson(location(p, `targets/${paperId}.json`)); } catch { record = null; } }
          p.targets.set(paperId ?? file, paperId && targetRecordValid(record, projectId, paperId)
            ? { ...record, valid: true } : { paperId, valid: false, error: 'PROJECT_TARGET_RECORD_INVALID' });
        }
      }));
    } catch { p.targets.set('', { paperId: null, valid: false, error: 'PROJECT_TARGET_RECORD_INVALID' }); }
  }
  async function ensureProjectDetails(p) {
    if (!p.detailsDeferred) return;
    if (!p.detailsLoad) p.detailsLoad = loadProjectDetails(p).then(() => { p.detailsDeferred = false; });
    await p.detailsLoad;
  }
  await store.mkdir(BASE);
  for (const projectId of await store.list(BASE)) {
    try {
      contextId(projectId); const meta = await store.readJson(`${BASE}/${projectId}/project.json`);
      check(meta?.schemaVersion === 1 && meta.projectId === projectId && Number.isSafeInteger(meta.revision) && workerRecordValid(meta.worker, WORKER)
        && (!Object.hasOwn(meta, 'extraWorkers') || Array.isArray(meta.extraWorkers) && meta.extraWorkers.length >= 1 && isProjectWorkerCount(meta.extraWorkers.length + 1)
          && meta.extraWorkers.every((w, i) => workerRecordValid(w, PROJECT_WORKER_IDS[i + 1]))), 'PROJECT_RECORD_INVALID');
      check(!Object.hasOwn(meta, 'researchMode') || validResearchMode(meta.researchMode), 'PROJECT_RECORD_INVALID');
      projectWorkerPolicy(meta); // Persisted opt-in policy must be complete; never default damaged history.
      for (const { assignment } of workersOf(meta)) {
        if (Object.hasOwn(assignment, 'dispatch')) normalizeWorkerDispatch(assignment.dispatch);
        // Optional display metadata must neither invalidate a project nor restore an unconfirmed title.
        if (Object.hasOwn(assignment, 'displayTitle')) {
          const displayTitle = assignment.state === 'assigned' ? workerDisplayTitle(assignment.displayTitle) : undefined;
          if (displayTitle === undefined) delete assignment.displayTitle;
          else assignment.displayTitle = displayTitle;
        }
        if (Object.hasOwn(assignment, 'taskPreview')) {
          const preview = assignment.state === 'assigned' && typeof assignment.taskPreview === 'string'
            ? extractSnippet(assignment.taskPreview, 36) : '';
          if (!preview) delete assignment.taskPreview;
          else assignment.taskPreview = preview;
        }
      }
      check(!Object.hasOwn(meta, 'workerPlan'), 'PROJECT_RECORD_INVALID'); // Unreleased named-tier records cannot enter the per-run selection path.
      // Single load boundary validation for project classification & lineage (read-only; never mutates meta on disk).
      normalizeProjectLineage(meta, { projectId });
      if (Object.hasOwn(meta, 'depth') && meta.depth !== undefined && meta.depth !== null) {
        check(Number.isInteger(meta.depth) && meta.depth >= 1 && meta.depth <= MAX_SUBPROJECT_DEPTH, 'PROJECT_RECORD_INVALID');
      }
      if (Object.hasOwn(meta, 'parentSubgoalId') && meta.parentSubgoalId !== undefined && meta.parentSubgoalId !== null) {
        check(typeof meta.parentSubgoalId === 'string' && SUBGOAL_ID.test(meta.parentSubgoalId), 'PROJECT_RECORD_INVALID');
      }
      if (meta.state === 'ready') check(meta.main?.state === 'ready' && meta.main.identityConfirmed === true
        && meta.main.namespace === 'home' && meta.main.visibility === 'public' && meta.main.ownerPluginId === APP
        && meta.main.cwd === store.absolute(`context/projects/${projectId}/main`) && meta.main.kind === `math-project:${projectId}:main`
        && typeof meta.main.sessionId === 'string' && typeof meta.main.agentId === 'string', 'PROJECT_RECORD_INVALID');
      else { meta.error ||= 'PROJECT_SETUP_INTERRUPTED'; }
      const p = wrap(meta); projects.set(projectId, p);
      p.detailsDeferred = deferHistoricalWork;
      if (!deferHistoricalWork) await loadProjectDetails(p);
    } catch { damaged.add(projectId); }
  }
  await lineages.reconcile({
    listLoadedProjects: () => [...projects.values()].map((p) => ({
      projectId: p.meta.projectId,
      ...normalizeProjectLineage(p.meta, { projectId: p.meta.projectId }),
    })),
    materializeProject: async ({
      projectId,
      goalLineageId,
      workspaceGeneration,
      supersedesProjectId,
      supersededByProjectId,
      lifecycle,
      lineageStatus,
    }) => {
      const p = projects.get(projectId);
      if (!p) return false;
      const current = normalizeProjectLineage(p.meta, { projectId });
      const effectiveStatus = lineageStatus || (lifecycle === 'superseded' ? 'superseded' : (lifecycle === 'archived' ? 'rolled_back' : 'active'));
      if (effectiveStatus === 'active') {
        // Distinguish active lineage generation from project running lifecycle (e.g. paused/completed/archived).
        // Only transition lifecycle to 'active' when healing an uncommitted 'staging' or previously 'superseded' record.
        const rawLifecycle = p.meta.lifecycle;
        const lifecycleNeedsHealing = rawLifecycle === 'staging' || rawLifecycle === 'superseded';
        const pointerNeedsUpdate = current.goalLineageId !== goalLineageId
          || current.workspaceGeneration !== workspaceGeneration
          || current.supersedesProjectId !== supersedesProjectId
          || current.supersededByProjectId !== null
          || (p.meta.supersededByProjectId ?? null) !== null;
        if (!lifecycleNeedsHealing && !pointerNeedsUpdate) return false;
        p.meta.projectKind = 'primary';
        p.meta.goalLineageId = goalLineageId;
        p.meta.workspaceGeneration = workspaceGeneration;
        p.meta.supersedesProjectId = supersedesProjectId;
        p.meta.supersededByProjectId = null;
        if (lifecycleNeedsHealing) {
          p.meta.lifecycle = 'active';
        }
        await save(p);
        return true;
      }
      const needsUpdate = current.goalLineageId !== goalLineageId
        || current.workspaceGeneration !== workspaceGeneration
        || current.supersedesProjectId !== supersedesProjectId
        || current.supersededByProjectId !== supersededByProjectId
        || current.lifecycle !== lifecycle
        || p.meta.lifecycle !== lifecycle
        || (p.meta.supersededByProjectId ?? null) !== supersededByProjectId;
      if (!needsUpdate) return false;
      p.meta.projectKind = 'primary';
      p.meta.goalLineageId = goalLineageId;
      p.meta.workspaceGeneration = workspaceGeneration;
      p.meta.supersedesProjectId = supersedesProjectId;
      p.meta.supersededByProjectId = supersededByProjectId;
      p.meta.lifecycle = lifecycle;
      await save(p);
      return true;
    },
    cleanupStagingProject: async ({ projectId }) => {
      const staged = projects.get(projectId);
      if (staged && staged.meta?.lifecycle !== 'staging') return;
      projects.delete(projectId);
      await fsPromises.rm(path.join(dataDir, 'research', 'projects', projectId), { recursive: true, force: true }).catch(() => {});
      await fsPromises.rm(path.join(dataDir, 'context', 'projects', projectId), { recursive: true, force: true }).catch(() => {});
    },
  });
  reports = await createProjectReportService({ sdk, store, summaryWriter, deferHistoricalWork,
    isFreshProject: p => freshProjects.has(p),
    authorizeCreator: async (p, ctx) => { check(await authorize(p, ctx) === 'creator', 'PROJECT_SUMMARY_DENIED'); },
    projects: () => projects.values(), getProject: get, assertLive: live, gatherFacts: gatherSummaryFacts, withReportPublication,
    readInput: p => store.readJson(location(p, 'input.json')), track, projectLocation: p => `${BASE}/${p.meta.projectId}` });
  const registration = await bounded(sdk.tasks.registerHandler(HANDLER, { run: async event => {
    const p = projects.get(event?.input?.projectId);
    if (closing || event?.kind !== 'schedule' || !p || !p.nonce || p.nonce !== event.input.nonce || p.setup || p.meta.state !== 'queued') return { status: 'ignored' };
    p.nonce = null;
    p.setup = track(p, (async () => { try { if (event.scheduleId) await bounded(unschedule(p, event.scheduleId)); await setup(p); }
      catch (error) { p.meta.state = 'unconfirmed'; p.meta.error ||= code(error); await save(p).catch(() => {}); await settle(p, false).catch(() => {}); } })());
    p.setup.catch(() => {}); return { status: 'started', projectId: p.meta.projectId };
  }, abort: async taskId => {
    const ignored = { status: 'ignored' };
    const owner = setupAbortOwners.get(taskId), p = owner?.project;
    const cancellable = () => p && !closing && !p.persistenceFailed && setupAbortOwners.get(taskId) === owner
      && p.meta.taskId === taskId && p.meta.taskSettlement === 'pending'
      && (['queued', 'preparing'].includes(p.meta.state) || (p.meta.state === 'ready' && p.setupPermit));
    if (!cancellable() || owner.checking) return ignored;
    // Claim synchronously, before reading the Host. The callback may arrive
    // before or after the Host records cancellation for this still-owned setup.
    owner.checking = Promise.resolve().then(async () => {
      if (!cancellable()) return ignored;
      let task;
      try { task = taskReceipt(p, await bounded(sdk.tasks.get(taskId))); } catch { return ignored; }
      if (!cancellable() || !['pending', 'running', 'canceled', 'aborted'].includes(task.status)) return ignored;
      closeSetupAbort(p);
      p.setupPermit = false; p.nonce = null; p.meta.error = 'PROJECT_SETUP_CANCELLED';
      if (p.meta.state !== 'ready') p.meta.state = 'unconfirmed';
      if (p.meta.startup.state === 'pending') p.meta.startup = { state: 'not-sent' };
      await save(p);
      return { status: 'stopping-setup-only' };
    }).finally(() => { owner.checking = null; });
    return owner.checking;
  } }));
  if (registration?.ready) await bounded(registration.ready);
  function publicationSlot(slot) { return dashboardViewAdmissions.get(slot?.creatorAdmission)?.publication === true; }
  function canDrainPublication() {
    try {
      if (!archiveHealthy || !publisher || damaged.size || goalActions || operatorQueues.has(dataDir)
        || research.dashboardShutdownIdle?.() !== true || reports.dashboardShutdownIdle() !== true) return false;
      return [...projects.values()].every(p => {
        if (!dashboardProjectReliable(p) || p.control || p.meta.scheduleId || p.setupPermit || p.nonce
          || [...p.jobs].some(job => job !== p.corePump) || [...p.coreWaiting].some(slot => !publicationSlot(slot))
          || (p.coreDraining || p.coreBusy) && !publicationSlot(p.coreSlot)) return false;
        const goal = goals.monitorLifecycle(p.meta.projectId);
        return (goal === null || ['paused', 'stopped', 'completed'].includes(goal.state) && !goal.snapshotUnconfirmed)
          && workersOf(p.meta).every(worker => {
            const state = monitorWorker(p.meta.projectId, worker);
            return state.state === 'idle' && !state.snapshotUnconfirmed;
          });
      });
    } catch { return false; }
  }
  function dispose() {
    if (disposal) return disposal;
    // Close external admission in this same turn. Only an existing private
    // publisher read may keep its dependencies while the drain is bounded.
    closing = true;
    disposal = disposeInternal();
    return disposal;
  }
  async function disposeInternal() {
    offTerminal?.(); offWorkerSettlement?.(); offWorkerEvents?.();
    setupAbortOwners.clear();
    for (const job of coverageJobs.values()) job.controller.abort();
    if (coverageJobs.size) await bounded(Promise.allSettled([...coverageJobs.values()].map(job => job.done))).catch(() => {});
    try {
      if (canDrainPublication()) {
        drainingPublication = true;
        // Do not rely on a settlement observer's deferred callback running
        // before shutdown. notify performs the original capture checks now.
        for (const p of projects.values()) publisher.notify(p.meta.projectId);
        if (publisher.pending) await bounded(publisher.drain());
      }
    } catch { /* Timed out or refused publication does not hold shutdown open. */ }
    finally { drainingPublication = false; disposed = true; publisher?.close(); }
    for (const p of projects.values()) for (const slot of p.coreWaiting) slot.invalidate(failure('PROJECT_CORE_QUEUE_CANCELLED'));
    const errors = []; let mainControlCleanupPending = true, summaryWriterCleanupPending = false;
    // This window authorizes only the trusted synchronous observer, and only
    // with MainControl's private dispose-check flag. No public live/auth bypass.
    disposeScopeObservation = true;
    try { const outcome = await goals.dispose(); mainControlCleanupPending = outcome.cleanupPending; errors.push(...outcome.errors); }
    catch (error) { errors.push({ code: code(error) }); }
    finally { disposeScopeObservation = false; }
    try {
      const outcome = await bounded(reports.dispose()); summaryWriterCleanupPending = outcome.cleanupPending;
      errors.push(...outcome.errors);
    } catch (error) { summaryWriterCleanupPending = true; errors.push({ code: code(error) }); }
    try { await explorerService?.dispose(); } catch (error) { errors.push({ code: code(error) }); }
    try { await ownedExplorerSessions?.dispose(); } catch (error) { errors.push({ code: code(error) }); }
    for (const p of projects.values()) {
      p.setupPermit = false; p.nonce = null;
      const ownsSetup = !deferHistoricalWork || freshProjects.has(p);
      if (ownsSetup && p.meta.state !== 'ready') { p.meta.state = 'unconfirmed'; p.meta.error ||= 'PROJECT_SETUP_INTERRUPTED'; }
      try { if (ownsSetup && p.meta.scheduleId) await bounded(unschedule(p, p.meta.scheduleId)); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      try { if (p.core) await p.core.dispose(); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      for (const worker of workersOf(p.meta)) {
        if (deferHistoricalWork && (!worker.lastRun || workerRunsStartedHere.get(worker) !== worker.lastRun)) continue;
        try { await refreshWorker(p, worker, true, { force: true }); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      }
      try { await bounded(Promise.allSettled([...p.jobs])); await p.writes; await p.coreWrites; await p.targetWrites.catch(() => {});
        if (ownsSetup && p.meta.taskSettlement !== 'confirmed') await settle(p, false);
      } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
    }
    try { await bounded(Promise.allSettled([...replyRetirements])); } catch (e) { errors.push({ code: code(e) }); }
    if (registration?.disposeAsync) await registration.disposeAsync(); else if (typeof registration === 'function') registration();
    await referenceReader.dispose().catch(() => {});
    await proofRefinement.dispose().catch(() => {});
    await proofArtifacts.dispose().catch(() => {});
    const pending = [...projects.values()];
    disposeComplete = true;
    return { disposed: true, errors, mainControlCleanupPending, summaryWriterCleanupPending,
      cleanupPending: mainControlCleanupPending || summaryWriterCleanupPending || errors.length > 0 || pending.some(p => p.jobs.size || p.coreBlocked || [...p.records.values()].some(resourceUnsettled) || p.core?.snapshot().pending
      || workersOf(p.meta).some(w => ['pending', 'unknown'].includes(w.start.state) || w.status && jobUnsettled(w.status))
      || p.meta.scheduleId || p.meta.scheduleCleanup?.state === 'failed'
      || p.meta.taskCreation === 'pending' || p.meta.taskId && p.meta.taskSettlement !== 'confirmed'),
      mathematicalUnsettled: pending.some(p => p.mathematicalFences.size > 0 || [...p.records.values()].some(mathematicalUnsettled)),
      mainSessionsAborted: false, theoremEstablished: false };
  }
  async function recoveryReadiness({ projectId, main, allowBusyMain = false }) {
    const p = get(projectId), captured = p.meta.main;
    const identityKeys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed'];
    const identity = Object.fromEntries(identityKeys.map(key => [key, captured?.[key]]));
    const before = json(p.meta), writes = [p.writes, p.coreWrites, p.targetWrites];
    const unchanged = () => {
      ready(p);
      check(get(projectId) === p && p.meta.main === captured && json(p.meta) === before
        && identityKeys.every(key => captured[key] === identity[key]), 'PROJECT_RECOVERY_CHANGED');
      check(['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(key => main?.[key] === identity[key]), 'PROJECT_MAIN_DENIED');
      check(!p.control && !p.setup && !p.jobs.size && !p.coreBusy && !p.coreDraining && !p.coreQueue.length && !p.coreWaiting.size
        && !p.mathematicalFences.size && !p.meta.scheduleId
        && (!p.meta.scheduleCleanup || p.meta.scheduleCleanup.state === 'confirmed' && p.meta.scheduleCleanup.removed === true)
        && setupTaskSettled(p.meta) && startupSettled(p.meta.startup?.state)
        && !p.meta.cleanupPending && !p.meta.indeterminate, 'PROJECT_RECOVERY_UNSETTLED');
      coreGate(p);
      check(writes[0] === p.writes && writes[1] === p.coreWrites && writes[2] === p.targetWrites, 'PROJECT_RECOVERY_CHANGED');
    };
    unchanged(); await bounded(Promise.all(writes)); unchanged();
    const info = await bounded(readResearchSessionInfo(sdk, { sessionId: identity.sessionId }, { namespace: 'home' })); unchanged();
    check(info.lifecycle === 'active' && info.path === identity.sessionPath
      && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId'].every(key => info[key] === identity[key]), 'PROJECT_MAIN_DENIED');
    const listed = await bounded(sdk.agents.list({ lifecycle: 'all' })); unchanged();
    const agents = listed?.ok !== false && !listed?.error && Array.isArray(listed?.agents) ? listed.agents.filter(a => a.id === identity.agentId) : [];
    check(agents.length === 1 && agents[0].state === 'active' && agents[0].deletedAt == null && agents[0].ownerPluginId === APP
      && ['private', 'plugin_private'].includes(agents[0].visibility) && agents[0].plugin?.ownerPluginId === APP
      && ['private', 'plugin_private'].includes(agents[0].plugin?.visibility) && agents[0].plugin?.kind === 'role'
      && agents[0].plugin?.roleId === 'main', 'PROJECT_MAIN_DENIED');
    await requireIdleWorkers(p, unchanged, { reportRun: Boolean(p.meta.mainHandoff) }); unchanged();
    for (const worker of workersOf(p.meta)) {
      if (Object.hasOwn(worker.assignment, 'dispatch')) {
        check(typeof research.validateWorkerDispatch === 'function', 'PROJECT_DISPATCH_UNAVAILABLE');
        await bounded(research.validateWorkerDispatch(copy(worker.assignment.dispatch))); unchanged();
      }
    }
    await bounded(projectMainSession.readProjectMainRecoveryReadiness(sdk, { profiles, binding: captured, allowBusyMain })); unchanged();
    return { ready: true };
  }
  async function requireIdleWorkers(p, unchanged, { reportRun = false } = {}) {
    const { projectId } = p.meta;
    if (deferHistoricalWork && typeof research.prepareProjectHistory === 'function') {
      const checkScope = () => { unchanged(); return true; };
      const settled = await bounded(research.prepareProjectHistory(projectId, historicalRunRefs(p), checkScope,
        { fresh: freshProjects.has(p), verifyTerminal: true }));
      unchanged();
      check(settled === true, 'PROJECT_WORKER_UNSETTLED');
    }
    for (const worker of workersOf(p.meta)) {
      check(['idle', 'started', 'settled'].includes(worker.start.state) && ['unassigned', 'assigned'].includes(worker.assignment.state)
        && (worker.start.state !== 'started' || typeof worker.start.runId === 'string'), 'PROJECT_WORKER_UNSETTLED');
      const ids = new Set([...worker.runs, ...(worker.lastRun ? [worker.lastRun] : []), ...(worker.start.runId ? [worker.start.runId] : [])]);
      for (const runId of ids) {
        const status = await bounded(research.projectWorkerStatus(projectId, runId)); unchanged();
        const checkRun = reportRun ? (ok, code) => {
          if (!ok) throw Object.assign(failure(code), { workerId: worker.workerId, runId });
        } : check;
        checkRun(status && status.state !== 'missing' && status.state !== 'unknown', 'PROJECT_RECOVERY_RUN_UNKNOWN');
        jobStatus(p, worker, status, runId);
        checkRun(!jobUnsettled(status) && !status.resourceBlocked
          && !status.submissions?.some(sub => ['pending', 'verifying', 'submitting'].includes(sub.state)), 'PROJECT_WORKER_UNSETTLED');
      }
    }
  }
  goals = await createMainControlService(sdk, {
    deferHistoricalWork, nextMonitorActivation, recoveryReadiness, onDashboardTerminal: id => publisher?.notify(id),
    captureWorkerStopScope, observeWorkerStopScope,
    getResearchMode: projectId => get(projectId).meta.researchMode ?? 'default',
    onStateChange: async ({ projectId, state, force }) => {
      const children = subprojectsOf(projectId);
      if (!children.length) return;
      for (const child of children) {
        if (state === 'paused') await goals.cascadePause(child.meta.projectId).catch(() => {});
        else if (state === 'stopped' || state === 'completed') await goals.cascadeStop(child.meta.projectId, { force: force === true }).catch(() => {});
      }
    },
    getSubgoalSummary: (projectId) => {
      const p = projects.get(projectId);
      if (!p) return null;
      const sharedDir = store.absolute(`context/projects/${projectId}/shared`);
      const subgoals = readLocalSubgoalsSync(sharedDir);
      const totalVerifiedFacts = countLocalVerifiedFactsSync(sharedDir);
      const workers = workersOf(p.meta).map(w => ({
        workerId: w.workerId,
        ...(typeof w.label === 'string' && w.label ? { label: w.label } : {}),
        subgoalId: typeof w.assignment?.subgoalId === 'string' && SUBGOAL_ID.test(w.assignment.subgoalId) ? w.assignment.subgoalId : null,
        assigned: w.assignment?.state === 'assigned',
        running: Boolean(w.status && jobUnsettled(w.status)),
        verifiedFactIds: Array.isArray(w.status?.verifiedFactIds) ? w.status.verifiedFactIds : [],
      }));
      return formatSubgoalReviewSummary({ subgoals, workers, totalVerifiedFacts });
    },
    getSubprojectSummary: (projectId) => {
      const children = activeSubprojectsFor(projectId);
      if (!children.length) return null;
      const summaries = children.map(child => {
        const cached = subprojectSummaryCache.get(child.meta.projectId);
        const goalState = goals.peekState(child.meta.projectId);
        return {
          subgoalId: child.meta.parentSubgoalId,
          childProjectId: child.meta.projectId,
          state: goalState.state,
          waitReason: goalState.waitReason ?? null,
          verifiedFactCount: cached?.verifiedFactCount ?? 0,
          candidateFactIds: cached?.candidateFactIds ?? [],
          lastSummary: cached?.lastSummary ?? '',
          budgetUsed: {
            continuesUsed: goalState.continuationBudget?.reserved ?? 0,
            continuesLimit: goalState.continuationBudget?.limit ?? (child.meta.subprojectMeta?.maxAutomaticContinues ?? DEFAULT_SUBPROJECT_MAX_CONTINUES),
            maxRounds: projectWorkerPolicy(child.meta)?.maxRounds ?? DEFAULT_SUBPROJECT_MAX_ROUNDS,
            workers: workersOf(child.meta).length,
          },
        };
      });
      return formatSubprojectReviewSummary(summaries);
    },
    getStartupKickoff: (projectId, mainBinding) => {
      const p = projects.get(projectId);
      if (!p || p.meta.startup?.state !== 'skipped') return null;
      return setupKickoff(p.meta, mainBinding || p.meta.main, null, { prefixOnly: true });
    },
    onStartupKickoffAccepted: async (projectId) => {
      const p = projects.get(projectId);
      if (!p || p.meta.startup?.state !== 'skipped') return;
      p.meta.startup = { state: 'accepted' };
      await save(p);
    },
    authorize: async (ctx, { projectId, action }) => {
      const p = get(projectId);
      const actor = await authorize(p, ctx, false, undefined, { readOnly: action === 'status' });
      if (action !== 'status') assertNotSuperseded(p);
      return actor;
    },
    inspectMainHandoff, checkRetiredMain,
    acceptMainRebind: ({ projectId, goalId, previous, next, resumeWake }) => {
      const p = get(projectId), handoff = inspectMainHandoff({ projectId, goalId, main: previous });
      if (handoff?.state === (resumeWake ? 'aligned' : 'committed')
        && ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(k => p.meta.main[k] === next[k])) {
        return `Continue the existing project in this replacement Main session. Read the present workspace, fact graph and global memory. Check existing Worker status before dispatching new work. Do not recreate the project or rerun setup.\n\n${setupKickoff(p.meta, p.meta.main, null, { prefixOnly: true })}`;
      }
      return null;
    },
    getMainBinding: async (ctx, { projectId, parentAuthorized = false }) => {
      const p = get(projectId);
      if (parentAuthorized) {
        check(isSubproject(p.meta), 'PROJECT_OWNER_DENIED');
        if (p.detailsDeferred) await ensureProjectDetails(p);
      } else await authorize(p, ctx);
      ready(p);
      check(typeof projectMainSession.ensureProjectMainGoalTools === 'function', 'MAIN_CONTROL_DEPENDENCY_MISSING');
      const previousToolSelection = p.meta.main?.toolSelection ? copy(p.meta.main.toolSelection) : null;
      const tools = await projectMainSession.ensureProjectMainGoalTools(sdk, { profiles, binding: p.meta.main });
      live(p); check(['ready', 'pending'].includes(tools?.state) && object(tools.selection), 'MAIN_CONTROL_TOOLS_UNCONFIRMED');
      p.meta.main.toolSelection = copy(tools.selection); p.meta.main.explorer = copy(tools.explorer);
      if (tools.model) {
        p.meta.main.model = copy(tools.model);
        p.meta.main.sessionModel = copy(tools.model);
      }
      await save(p);
      if (parentAuthorized) check(isSubproject(p.meta), 'PROJECT_OWNER_DENIED');
      else await authorize(p, ctx);
      ready(p);
      const liveGoalUpgradeOnly = tools?.state === 'pending'
        && typeof projectMainSession.hasLiveGoalTools === 'function'
        && projectMainSession.hasLiveGoalTools(tools.selection, previousToolSelection);
      check(tools?.state === 'ready' || liveGoalUpgradeOnly,
        tools?.state === 'pending' ? 'MAIN_CONTROL_TOOLS_PENDING' : 'MAIN_CONTROL_TOOLS_UNCONFIRMED');
      live(p); return copy(p.meta.main);
    },
    verifyCompletion: async (ctx, { projectId, factIds }) => {
      const p = await boundMain(ctx); check(p.meta.projectId === projectId, 'PROJECT_MAIN_DENIED');
      assertNotSuperseded(p);
      // Phase 3B: Block Goal completion if any completion fact depends on a locally invalidated
      // or upstream revoked/invalidated/tampered mounted closure seed.
      const seedImpact = await evaluateSeedInvalidationImpact(dataDir, projectId);
      if (seedImpact.affectedFactIds.length > 0) {
        const affectedSet = new Set(seedImpact.affectedFactIds);
        const blockedIds = factIds.filter((fid) => affectedSet.has(fid));
        if (blockedIds.length > 0) {
          throw Object.assign(failure('PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED'), {
            blockedFactIds: blockedIds,
            invalidSeedFactIds: seedImpact.combinedInvalidSeedFactIds,
          });
        }
      }
      // Core access is serialized per project; Main control gives this check its own 60s budget.
      const factStatements = {};
      for (const factId of factIds) {
        const read = await result({ projectId, factId }, ctx);
        try {
          if (read?.fact) factStatements[factId] = extractCanonicalStatement(read.fact);
        } catch { /* non-canonical statement formatting does not block completion */ }
      }
      return { verified: true, projectId, factIds: [...factIds], factStatements };
    },
    onComplete: async ({ projectId, goalId, factIds, narrative, factStatements, completedAt }) => {
      let problemSummary = '';
      try {
        problemSummary = (await store.read(`context/projects/${projectId}/main/PROBLEM.md`)).toString('utf8');
      } catch { /* optional problem excerpt */ }
      const md = formatResearchNarrative({ projectId, goalId, completedAt, factIds, narrative, problemSummary, factStatements });
      await store.write(`${BASE}/${projectId}/${RESEARCH_NARRATIVE_FILENAME}`, md, true);
      try {
        await store.write(`context/projects/${projectId}/main/${RESEARCH_NARRATIVE_FILENAME}`, md, true);
      } catch { /* main workspace copy is best-effort */ }
    },
    stopWorkers: async (ctx, { projectId, force }) => {
      if (ctx === null) return stopWorkersInternal(projectId, force);
      const state = await stop({ projectId, force }, ctx), workers = state.workers;
      return { requested: workers.every(worker => worker.stopRequested === true), cleanupPending: Boolean(state.persistenceFailed || state.coreUnsettled
        || workers.some(worker => worker.statusError || ['pending', 'unknown'].includes(worker.start.state) || worker.lastRun && (!worker.status || jobUnsettled(worker.status)))) };
    },
  });
  // A Project stop flag, by itself, cannot tell whether a mathematical round
  // is still running. Only Research can witness that exact round and its exit.
  function admissionCanFollow(p, worker, runId) {
    if (!worker.stopRequested) return true;
    if (worker.stopForce !== false || worker.lastRun !== runId) return false;
    try {
      const obs = research.projectWorkerMonitor(p.meta.projectId, worker.workerId, runId);
      return obs.gracefulRound === true && (obs.state === 'active' || obs.state === 'idle' && obs.terminal?.runId === runId);
    } catch { return false; }
  }
  function monitorWorker(projectId, worker, forDashboard = false) {
    if (!worker.lastRun) return { state: worker.start.state === 'idle' && !worker.start.runId ? 'idle' : 'unknown' };
    if (!['started', 'settled'].includes(worker.start.state) || worker.start.runId !== worker.lastRun
      || worker.runs.filter(id => id === worker.lastRun).length !== 1) return { state: 'unknown' };
    try {
      const { state, terminal, snapshotUnconfirmed, gracefulRound } = research.projectWorkerMonitor(projectId, worker.workerId, worker.lastRun);
      const graceful = forDashboard && gracefulRound === true && worker.stopRequested === true && worker.stopForce === false;
      const stamp = monitorWorkerStarts.get(worker);
      const activation = stamp?.runId === worker.lastRun ? { order: stamp.order } : null;
      if (state === 'idle') {
        if (snapshotUnconfirmed === true) return { state, snapshotUnconfirmed: true };
        if ((worker.stopRequested && !graceful) || terminal === undefined) return { state };
        if (terminal?.runId !== worker.lastRun) return { state, snapshotUnconfirmed: true };
        // Same logical worker, exact lastRun, and a project admission stamped in
        // this process. Research independently witnessed normal completion or
        // the clean end of the exact in-flight round requested to stop.
        return activation ? { state, terminal: { ...activation, startedAt: terminal.startedAt, endedAt: terminal.endedAt },
          ...(graceful && { gracefulRound: true }) } : { state };
      }
      if (state !== 'active') return { state: 'unknown' };
      if (worker.stopRequested && !graceful) return { state: 'idle', snapshotUnconfirmed: true };
      if (worker.start.state !== 'started') return { state: 'unknown' };
      return { state, activation };
    } catch { return { state: 'unknown' }; }
  }
  function originalDashboardRecoveryMain(p) {
    const { projectId } = p.meta;
    return acceptedSetupRecoveryMain(p.meta, store.absolute(`context/projects/${projectId}/main`), `math-project:${projectId}:main`);
  }
  function dashboardProjectReliable(p) {
    const m = p.meta;
    if (disposed || damaged.has(m.projectId) || p.persistenceFailed || p.coreBlocked || p.mathematicalFences.size !== 0
      || m.state !== 'ready' || m.error || m.creatorRejected || m.main?.state !== 'ready' || m.main.identityConfirmed !== true
      || !startupSettled(m.startup?.state) || !setupTaskSettled(m)) return false;
    if (!Object.hasOwn(m, 'setupRecovery')) return true;
    const original = originalDashboardRecoveryMain(p), { main, mainRebind: attempt, mainHandoff: handoff } = m;
    if (!original || main.phase !== 'ready' || main.error !== null || main.failurePhase !== null
      || !['agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'role'].every(key => main[key] === original[key])) return false;
    if (main.sessionId === original.sessionId) return !handoff && attempt?.state !== 'bound';
    const goal = goals?.peekState(m.projectId);
    if (handoff?.sessionId !== main.sessionId || typeof handoff.previousSessionId !== 'string' || !handoff.previousSessionId
      || handoff.previousSessionId === main.sessionId || typeof handoff.goalId !== 'string' || !handoff.goalId
      || (!goal?.historicalDeferred && goal?.goalId !== handoff.goalId)) return false;
    if (attempt?.state === 'failed' && attempt.candidate?.createState === 'not-attempted') return attempt.previousSessionId === main.sessionId;
    return attempt?.state === 'bound' && attempt.error === null
      && DASHBOARD_MAIN_IDENTITY.every(key => key === 'sessionPath' || attempt.candidate?.[key] === main[key]);
  }
  function dashboardFollowPermits(p, policy = getFollowState(p)) {
    return policy === 'enabled' && !!getFollowStamp(p) || policy === 'absent';
  }
  function observeWorkspaceProjects(forDashboard = false) {
    if (closing) return [{ lifecycle: 'unknown' }];
    const rows = [...projects].flatMap(([projectId, p]) => {
      // Delegated subprojects, superseded historical generations, and uncommitted staging workspaces
      // never hijack or poison top-level active workspace selection.
      if (forDashboard && isHiddenFromPrimaryDashboard(p.meta)) return [];
      const reliable = dashboardProjectReliable(p);
      const goal = reliable ? goals.monitorLifecycle(projectId) : null;
      const workers = reliable ? workersOf(p.meta).map(worker => monitorWorker(projectId, worker, forDashboard)) : [];
      const lifecycle = observeProjectLifecycle({ reliable, goal, workers });
      return [{ project: p, projectId, ...lifecycle,
        snapshot: lifecycle.lifecycle === 'active' || lifecycle.lifecycle === 'unknown' ? undefined : observeProjectSnapshot(goal, workers) }];
    });
    if (!forDashboard && damaged.size) rows.push({ lifecycle: 'unknown' });
    return rows;
  }
  function grantWorkspaceDashboard(p, goalOrder = null) {
    // A fresh creator setup/Goal or a current creator opt-in can issue a reader.
    // Across boots a genuine new worker admission may reuse that exact scoped opt-in only.
    try {
      const policy = getFollowState(p);
      if (!dashboardProjectReliable(p) || !dashboardFollowPermits(p, policy)) return;
      const followStamp = policy === 'enabled' ? getFollowStamp(p) : null;
      const { meta } = p, { creator, main, projectId } = meta;
      const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath;
      if (typeof creatorId !== 'string' || !creatorId || typeof creatorPath !== 'string' || !creatorPath) return;
      const identity = DASHBOARD_MAIN_IDENTITY.map(k => main[k]);
      const sameIdentity = () => projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId
        && meta.creator === creator && creator.sessionId === creatorId && creator.sessionPath === creatorPath && !meta.creatorRejected
        && meta.main === main && DASHBOARD_MAIN_IDENTITY.every((k, i) => main[k] === identity[i]);
      let witnessedAt, revision;
      const grant = Object.freeze({ projectId, read: makeDashboardViewReader(p, 'active', undefined, followStamp),
        readSnapshot: makeDashboardViewReader(p, 'snapshot', (at,rev)=>{ witnessedAt=at; revision=rev; }, followStamp),
        snapshotRevision: at => at === witnessedAt ? revision : null });
      workspaceDashboardGrants.set(p, { grant, sameIdentity, goalOrder, followStamp });
    } catch { /* no display grant on incomplete evidence */ }
  }
  function lookupWorkspaceGrant(p) {
    const record = workspaceDashboardGrants.get(p);
    if (!record) return;
    const policy = getFollowState(p);
    if (disposed || !record.sameIdentity() || !dashboardFollowPermits(p, policy)
      || (policy === 'enabled' ? getFollowStamp(p) !== record.followStamp : record.followStamp !== null)) {
      workspaceDashboardGrants.delete(p); return;
    }
    if (record.goalOrder !== null) {
      const goal = goals.monitorLifecycle(record.grant.projectId);
      if (!(goal?.state === 'active' && goal.activation?.order === record.goalOrder
        || ['completed', 'stopped', 'paused'].includes(goal?.state) && goal.terminal?.order === record.goalOrder)) return;
    }
    return record.grant;
  }
  async function renewFollowAfterStart(p, worker, runId, order) {
    // The worker already has its own admission. A denial/timeout during this
    // read-only check must neither fail that admission nor nominate a candidate.
    try {
      const policy = getFollowState(p), stamp = getFollowStamp(p), meta = p.meta, main = meta.main, creator = meta.creator;
      const guard = () => {
        live(p);
        const g = goals.monitorLifecycle(meta.projectId);
        check(dashboardProjectReliable(p) && projects.get(meta.projectId) === p && p.meta === meta && meta.main === main && meta.creator === creator
          && dashboardFollowPermits(p) && getFollowState(p) === policy && getFollowStamp(p) === stamp && worker.start.runId === runId && worker.lastRun === runId && admissionCanFollow(p, worker, runId)
          && (order === null ? g === null || ['paused', 'stopped', 'completed'].includes(g?.state) : g?.state === 'active' && g.activation?.order === order), 'PROJECT_DASHBOARD_VIEW_DENIED');
        return true;
      };
      await bounded(verifyPublicationOwner(p, guard)); guard();
      if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, order);
    } catch { /* No display grant and no change to the accepted worker run. */ }
  }
  function followPolicyChanged(p, enabled) {
    ownerVerificationCache.delete(p);
    dashboardHistoryPreparations.delete(p);
    if (!enabled || closing || getFollowState(p) !== 'enabled') {
      if (savedFollowChoice?.project === p) { savedFollowChoice = null; savedFollowReader = null; }
      workspaceDashboardGrants.delete(p); return; // Pending/revoked: retire before any regrant.
    }
    // Explicit creator follow heals any previously fenced dashboard read slot by
    // closing its old handles and allowing the next read to allocate a fresh slot.
    resetManagedDashboardSlot(createCore, p.meta.projectId);
    // Nominate the exact consent even if the worker is still stopping. Do not
    // capture a reading basis or infer quiescence from the follow receipt.
    const stamp = getFollowStamp(p);
    if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
      savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
    }
    const goal = goals.monitorLifecycle(p.meta.projectId);
    if (goal !== null && !['active', 'completed', 'paused', 'stopped'].includes(goal?.state)) return;
    const goalOrder = goal?.state === 'active' ? (goal.activation?.order ?? null)
      : ['completed', 'stopped', 'paused'].includes(goal?.state) ? (goal.terminal?.order ?? null) : null;
    if ((goal?.state === 'active' || goal?.state === 'completed') && !Number.isSafeInteger(goalOrder)) {
      if (!workersOf(p.meta).some(w => monitorWorker(p.meta.projectId, w, true).state === 'active')) return;
    }
    if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, Number.isSafeInteger(goalOrder) ? goalOrder : null);
    publisher?.notify(p.meta.projectId); // May publish only an independently witnessed current-process terminal.
  }
  function restoreSavedFollowChoice() {
    let choice = null;
    for (const p of projects.values()) {
      if (getFollowState(p) !== 'enabled') continue;
      const rev = Number.isSafeInteger(p.meta.revision) ? p.meta.revision : 0;
      if (!choice || rev > choice.rev || (rev === choice.rev && p.meta.projectId > choice.project.meta.projectId)) {
        choice = { project: p, stamp: getFollowStamp(p), rev };
      }
    }
    return choice ? { project: choice.project, stamp: choice.stamp } : null;
  }
  function savedFollowScope(p) {
    const m = p.meta, id = m.projectId, workers = workersOf(m);
    if (p.detailsDeferred || projects.get(id) !== p || !dashboardProjectReliable(p) || !setupTaskSettled(m) || m.taskError
      || p.control || waitingForPublication.has(p)) return null;
    const goal = goals.monitorLifecycle(id);
    if (goal !== null && (goal.snapshotUnconfirmed || !['stopped', 'completed', 'paused'].includes(goal.state))) return null;
    const goalState = goal === null ? null : goals.diagnostic(id);
    if (goal !== null && (goalState?.state !== goal.state || goalState.cleanupPending !== false || goalState.error)) return null;
    const completion = goal !== null ? goals.dashboardCompletionSeal(id) : null;
    if (goal !== null && (typeof completion !== 'string' || !SHA256.test(completion))) return null;
    for (const worker of workers) {
      const state = monitorWorker(id, worker);
      if (state.state !== 'idle' || state.snapshotUnconfirmed) return null;
    }
    const runIds = workers.flatMap(worker => worker.runs);
    if ((!runIds.length && !completion) || new Set(runIds).size !== runIds.length) return null;
    const history = research.projectDashboardHistorySeal?.(id, runIds);
    if (typeof history !== 'string' || !SHA256.test(history)) return null;
    const mutations = [...p.records.values()].filter(r => CORE_MUTATIONS.has(r.operation));
    if (mutations.some(coreUnsettled)) return null;
    return json([workers.map(w => [w.workerId, w.lastRun, w.runs]), history, completion,
      goalState && [goalState.state, goalState.generation],
      mutations.map(r => [r.operationId, r.revision, r.outcome.state]).sort((a,b) => a[0].localeCompare(b[0]))]);
  }
  function getSaved() {
    const choice = savedFollowChoice, clear = () => { savedFollowReader = null; return null; };
    if (!choice || !choice.stamp || closing) return clear();
    const { project: p, stamp } = choice, { projectId, creator, main } = p.meta;
    try {
      if (getFollowState(p) !== 'enabled' || getFollowStamp(p) !== stamp) return clear();
      const seal = savedFollowScope(p);
      if (seal === null) return clear();
      const writes = terminalWriteState(workspaceCoreWrites.get(p) ?? null, research.projectDashboardWriteState(projectId));
      if (writes.pending) return clear();
      if (savedFollowReader?.choice === choice && savedFollowReader.seal === seal && savedFollowReader.creator === creator
        && savedFollowReader.main === main && writes.endedAt < savedFollowReader.asOf) return savedFollowReader;
      const asOf = Date.now(); // Reading basis for current saved bytes; never a run's end time.
      if (!Number.isSafeInteger(asOf) || asOf <= writes.endedAt || asOf > 8640000000000000) return clear();
      savedFollowReader = Object.freeze({ choice, seal, creator, main, projectId, asOf,
        authorize: guard => verifyPublicationOwner(p, guard), read: makeDashboardViewReader(p, 'snapshot', undefined, stamp) });
      return savedFollowReader;
    } catch { return clear(); }
  }
  function historicalCleanupOnly(p) {
    const id = p.meta.projectId, goal = goals.monitorLifecycle(id);
    // Unknown Goal/start records are not historical Worker cleanup evidence.
    if (goal !== null) {
      if (!['stopped', 'completed'].includes(goal.state) || goal.snapshotUnconfirmed || goal.terminal) return false;
      const diagnostic = goals.diagnostic(id);
      if (diagnostic?.state !== goal.state || diagnostic.cleanupPending !== false || diagnostic.error) return false;
    }
    const expected = new Map();
    for (const worker of workersOf(p.meta)) {
      if (worker.lastRun ? !['started', 'settled'].includes(worker.start.state) || worker.start.runId !== worker.lastRun
        || !worker.runs.includes(worker.lastRun) : worker.start.state !== 'idle' || worker.start.runId || worker.runs.length) return false;
      for (const id of worker.runs) {
        if (expected.has(id)) return false;
        expected.set(id, worker.workerId);
      }
    }
    return research.projectDashboardHistoricalCleanup?.(id, expected) === true;
  }
  function historicalFollowChoice(ticket) {
    const choice = savedFollowChoice;
    if (!choice?.stamp || !archiveHealthy || closing || goalActions) return null;
    const p = choice.project;
    if (getFollowState(p) !== 'enabled' || getFollowStamp(p) !== choice.stamp
      || (ticket && ticket.projectId !== p.meta.projectId)) return null;
    let historical = false;
    for (const row of observeWorkspaceProjects(true)) {
      const p = row.project;
      if (!p || !dashboardProjectReliable(p) || p.control || waitingForPublication.has(p)
        || !setupTaskSettled(p.meta) || p.meta.taskError || workspaceCoreWrites.get(p)?.pending
        || [...p.records.values()].some(r => CORE_MUTATIONS.has(r.operation) && coreUnsettled(r))) return null;
      if (row.lifecycle === 'active') return null;
      if (row.snapshot?.lifecycle === 'snapshot') {
        // The only terminal this branch may select is A's existing exact
        // publication. After restart the archive scope is the durable witness.
        if (!ticket || p !== choice.project || row.snapshot.endedAt !== ticket.endedAt || !lookupWorkspaceGrant(p)) return null;
      } else if (row.lifecycle === 'unknown' || row.snapshot?.lifecycle === 'unknown') {
        if (p === choice.project || !historicalCleanupOnly(p)) return null;
        historical = true;
      } else if (row.snapshot?.lifecycle !== 'idle' || !['idle', 'paused', 'completed'].includes(row.lifecycle)
        || terminalWriteState(null, research.projectDashboardWriteState(row.projectId)).pending) return null;
    }
    return historical ? choice : null;
  }
  // A restored project with no current-process activity can remain parked.
  // This witnesses only the local deferral policy, never settlement of its old work.
  const parkedDashboardRevisions = new WeakMap();
  if (deferHistoricalWork) for (const p of projects.values()) parkedDashboardRevisions.set(p, p.meta.revision);
  function parkedForDashboard(p) {
    if (parkedDashboardRevisions.get(p) !== p.meta.revision || freshProjects.has(p) || p.control
      || waitingForPublication.has(p) || workspaceCoreWrites.has(p) || lookupWorkspaceGrant(p)
      || workersOf(p.meta).some(w => workerRunsStartedHere.has(w))) return false;
    const id = p.meta.projectId, goal = goals.monitorLifecycle(id);
    return goal === null || goal.state === 'unknown' && (goal.historicalDeferred === true
      || goals.diagnostic(id)?.error?.code === 'MAIN_CONTROL_HISTORY_DEFERRED');
  }
  function deferredDashboardNominee(ticket) {
    if (!archiveHealthy || closing || goalActions) return null;
    const follow = savedFollowChoice, barrier = archive.barrier();
    const p = ticket ? projects.get(ticket.projectId) : follow?.project;
    if (!p || !dashboardProjectReliable(p) || !setupTaskSettled(p.meta) || p.meta.taskError
      || p.control || waitingForPublication.has(p) || workspaceCoreWrites.get(p)?.pending
      || [...p.records.values()].some(r => CORE_MUTATIONS.has(r.operation) && coreUnsettled(r))) return null;
    const policy = getFollowState(p), stamp = getFollowStamp(p);
    if (ticket ? archive.latest() !== ticket || barrier?.state !== 'published' || barrier.endedAt !== ticket.endedAt
      || !dashboardFollowPermits(p, policy)
      : barrier || archive.latest() || !follow?.stamp || policy !== 'enabled' || stamp !== follow.stamp) return null;
    return p;
  }
  function deferredDashboardChoice(ticket) {
    const p = deferredDashboardNominee(ticket);
    if (!p) return null;
    // Do not let unrelated damaged/unknown historical projects block showing the
    // explicitly followed project; yield only to genuinely active live research.
    for (const row of observeWorkspaceProjects(true)) {
      if (row.lifecycle === 'active') return null;
      if (row.project === p) {
        if (row.snapshot?.lifecycle === 'snapshot' && (!ticket || row.snapshot.endedAt !== ticket.endedAt)) return null;
      }
    }
    return p;
  }
  const getHistoricalSaved = () => (deferHistoricalWork ? deferredDashboardChoice() : historicalFollowChoice()) ? getSaved() : null;
  function getHistoricalPublication(ticket) {
    if (deferHistoricalWork) {
      const p = deferredDashboardChoice(ticket);
      return p && savedFollowScope(p) !== null ? ticket : null;
    }
    const choice = historicalFollowChoice(ticket);
    // In addition to the archive's scope/write checks, demand the followed
    // project's own clean lifecycle, exact history and settled mutations.
    return choice && savedFollowScope(choice.project) !== null ? choice : null;
  }
  const workspaceMonitor = createWorkspaceMonitorSelection(observeWorkspaceProjects, () => monitorActivation);
  const liveDashboard = createWorkspaceDashboard({
    workspaceMonitor: createWorkspaceDashboardSelection(() => observeWorkspaceProjects(true), () => monitorActivation, lookupWorkspaceGrant),
    lookupReader: id => lookupWorkspaceGrant(projects.get(id)),
  });
  // Negative witness only: persisted project/run rows alone never create an
  // archive, grant access to Core, or authorize retrospective publication.
  function archiveScope(p) {
    const m = p.meta, owner = m.creator, main = m.main;
    check(!p.detailsDeferred && dashboardProjectReliable(p) && setupTaskSettled(m) && owner?.sessionId && owner.sessionPath && (m.taskId || (isSubproject(m) && m.parentProjectId)), 'PROJECT_DASHBOARD_VIEW_CHANGED');
    const goal = goals.monitorLifecycle(m.projectId);
    const workerSet = workersOf(m).map(w => [w.workerId,w.lastRun,w.runs]);
    const history=research.projectDashboardHistorySeal?.(m.projectId,workersOf(m).flatMap(w=>w.runs));
    const completion=goal === null ? null : goals.dashboardCompletionSeal(m.projectId);
    check(typeof history === 'string' && SHA256.test(history) && (goal === null || typeof completion === 'string' && SHA256.test(completion)), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
    const mutations = [...p.records.values()].filter(r=>CORE_MUTATIONS.has(r.operation)).map(r=>[r.operationId,r.revision,r.phase,r.outcome?.state]).sort((a,b)=>a[0].localeCompare(b[0]));
    const policy = getFollowState(p);
    check(dashboardFollowPermits(p, policy), 'PROJECT_DASHBOARD_VIEW_DENIED');
    // Byte-identical pre-opt-in scope for 0.36.3 publications; once a project
    // opts in, its new consent epoch prevents resurrection after revocation.
    return createHash('sha256').update(JSON.stringify(['workspace-publication-v1',m.projectId,m.taskId,owner.sessionId,owner.sessionPath,
      DASHBOARD_MAIN_IDENTITY.map(k=>main[k]),workerSet,mutations,history,completion,
      ...(policy === 'enabled' && getFollowArchiveStamp(p) ? ['persistent-follow',getFollowArchiveStamp(p)] : [])])).digest('hex');
  }
  function terminalOf(p) {
    if (!p || !dashboardProjectReliable(p)) return null;
    const id=p.meta.projectId, goal=goals.monitorLifecycle(id), workers=workersOf(p.meta).map(w=>monitorWorker(id,w,true));
    const row=observeProjectSnapshot(goal,workers);
    return row.lifecycle === 'snapshot' ? row : null;
  }
  function capture(id) {
    if (!archiveHealthy || disposed || !supportsManagedDashboardReads(createCore)) return null;
    const p=projects.get(id);
    if (waitingForPublication.has(p)) return null;
    const terminal=terminalOf(p), grant=terminal && lookupWorkspaceGrant(p);
    if (!grant) return null;
    const {endedAt,source,activation}=terminal, scopeSeal=archiveScope(p);
    const guard=()=>{
      if (disposed || lookupWorkspaceGrant(p)!==grant || archiveScope(p)!==scopeSeal) return false;
      const latest=terminalOf(p);
      if (!latest || latest.endedAt!==endedAt || latest.source!==source || latest.activation.order!==activation.order) return false;
      const writes=terminalWriteState(workspaceCoreWrites.get(p) ?? null,research.projectDashboardWriteState(id));
      return !writes.pending && writes.endedAt < endedAt;
    };
    return {endedAt,scopeSeal,guard,authorize:check=>verifyPublicationOwner(p,check),
      getRevision:()=>grant.snapshotRevision(endedAt),read:grant.readSnapshot};
  }
  function publishedAllowed(ticket) {
    if (!archiveHealthy || disposed || archive.latest()!==ticket) return false;
    const p=projects.get(ticket.projectId);
    if (!p || archiveScope(p)!==ticket.scopeSeal) return false;
    const writes=terminalWriteState(workspaceCoreWrites.get(p) ?? null,research.projectDashboardWriteState(ticket.projectId));
    return !writes.pending && writes.endedAt < ticket.endedAt;
  }
  async function verifyDashboardSetupTask(p, guard) {
    guard();
    if (isSubproject(p.meta) && p.meta.taskId === null && setupTaskSettled(p.meta) && !p.meta.taskError) {
      const parent = projects.get(p.meta.parentProjectId);
      check(parent && parent.meta.creator?.sessionId === p.meta.creator?.sessionId
        && parent.meta.creator?.sessionPath === p.meta.creator?.sessionPath, 'PROJECT_OWNER_DENIED');
      return verifyDashboardSetupTask(parent, guard);
    }
    const { projectId, taskId } = p.meta;
    const isTaskMissing = error => error?.code === 'NOT_FOUND' || error?.code === 'TASK_NOT_FOUND';
    const setupAlreadyConfirmed = p.meta.taskCreation === 'confirmed' && p.meta.taskSettlement === 'confirmed' && !p.meta.taskError;
    if (!Object.hasOwn(p.meta, 'setupRecovery')) {
      let raw;
      try { raw = await bounded(sdk.tasks.get(taskId)); }
      catch (error) {
        guard();
        if (setupAlreadyConfirmed && isTaskMissing(error)) return;
        throw error;
      }
      guard();
      if (raw === null && setupAlreadyConfirmed) return;
      const receipt = taskReceipt(p, raw);
      check(receipt.status === 'completed', 'PROJECT_OWNER_DENIED');
      return;
    }
    const original = originalDashboardRecoveryMain(p);
    check(original, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
    let raw;
    try { raw = await bounded(sdk.tasks.get(taskId)); }
    catch (error) {
      guard();
      if (!(setupAlreadyConfirmed && isTaskMissing(error))) throw error;
      raw = null;
    }
    guard();
    if (raw !== null) {
      const receipt = taskReceipt(p, raw);
      check(receipt.ok !== false && receipt.status === 'failed' && receipt.handlerKey === HANDLER, 'PROJECT_OWNER_DENIED');
    } else {
      check(setupAlreadyConfirmed, 'PROJECT_OWNER_DENIED');
    }
    const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null); guard();
    check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId, taskId, sessionId: original.sessionId }),
      'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
  }
  const OWNER_VERIFY_TTL_MS = 30000;
  async function verifyPublicationOwner(p, guard, { allowCache = false } = {}) {
    guard();
    const { creator, main, taskId } = p.meta;
    const cacheKey = json([creator?.sessionId, creator?.sessionPath, main?.sessionId, main?.agentId, taskId, getFollowStamp(p)]);
    if (allowCache) {
      const cached = ownerVerificationCache.get(p);
      if (cached && cached.key === cacheKey && Date.now() - cached.at < OWNER_VERIFY_TTL_MS) {
        if (p.meta.setupRecovery) {
          const original = originalDashboardRecoveryMain(p);
          check(original, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
          const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null); guard();
          check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId: p.meta.projectId, taskId, sessionId: original.sessionId }),
            'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
        }
        return;
      }
    }
    await verifyDashboardSetupTask(p, guard);
    check(!(await ownSessions()).some(s => s.sessionId === creator.sessionId || s.path === creator.sessionPath), 'PROJECT_OWNER_DENIED'); guard();
    const info = await readResearchSessionInfo(sdk, { sessionId: main.sessionId }, { namespace: 'home' }); guard();
    check(info.lifecycle === 'active' && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId'].every(k => info[k] === main[k]), 'PROJECT_MAIN_DENIED');
    const roster = await listAgents(); guard();
    const roles = roster?.ok !== false && !roster?.error && Array.isArray(roster?.agents) ? roster.agents.filter(a => a.id === main.agentId) : [];
    check(roles.length === 1 && roles[0].deletedAt == null && roles[0].state === 'active' && roles[0].ownerPluginId === APP && roles[0].plugin?.ownerPluginId === APP
      && ['private', 'plugin_private'].includes(roles[0].visibility) && ['private', 'plugin_private'].includes(roles[0].plugin?.visibility)
      && roles[0].plugin.kind === 'role' && roles[0].plugin.roleId === 'main', 'PROJECT_MAIN_DENIED');
    ownerVerificationCache.set(p, { key: cacheKey, at: Date.now() });
  }
  const authorizePublished=(ticket,guard)=>verifyPublicationOwner(projects.get(ticket.projectId),guard);
  publisher=createSnapshotPublisher({archive,capture: id => {
    const candidate = capture(id);
    if (!candidate) return null;
    return { ...candidate,
      guard: () => (!closing || drainingPublication && !disposed && canDrainPublication()) && candidate.guard(),
      read(selection, guard, endedAt) {
        // Only the publisher can mark its read capability. A route, document or
        // stale caller can never present this guard to the Project Core queue.
        const internal = () => guard();
        publicationGuards.add(internal);
        return candidate.read(selection, internal, endedAt);
      } };
  }});

  async function wakeRefinementOrchestrator(projectId, branchId, message) {
    try {
      const { branch } = await proofRefinement.getBranch({ projectId, branchId });
      const refiner = branch.orchestratorRole === 'refiner';
      const session = refiner ? branch.leadSession : branch.orchestratorRole === 'main' ? projects.get(projectId)?.meta.main : null;
      if (!session?.sessionId || !session.sessionPath) return false;
      const sent = refiner
        ? await enqueueRefinerWake(branchId, () => bounded(sendToRefiner(sdk, session, message)))
        : await bounded(sdk.sessions.send({ sessionId: session.sessionId, text: message }));
      return refinementDelivery(sent, session) === 'accepted';
    } catch {
      return false;
    }
  }

  function ownsRefinement(owner, task) {
    return owner?.kind === 'refinement' && owner.taskId === task.taskId && owner.branchId === task.branchId;
  }

  function pendingRefinement(start, task) {
    return !start.runId && ['pending', 'unknown'].includes(start.state) && ownsRefinement(start.ownership, task);
  }

  async function refinementRunStatus(p, worker, runId, { readOnly = false } = {}) {
    const projectId = p.meta.projectId;
    try {
      if (!readOnly && deferHistoricalWork && workerRunsStartedHere.get(worker) !== runId && research.prepareProjectWorkerHistory) {
        await bounded(research.prepareProjectWorkerHistory({ projectId, workerId: worker.workerId, runId }, () => {
          live(p); check(worker.runs.includes(runId), 'PROJECT_WORKER_MISMATCH');
        }));
      }
      return jobStatus(p, worker, await bounded(research.projectWorkerStatus(projectId, runId)), runId);
    } catch { return null; } // Unavailable or mismatched receipts cannot release capacity.
  }

  async function refinementWorkerActivity(p, task, { readOnly = false } = {}) {
    const workers = workersOf(p.meta);
    const refs = new Map(task.activeWorkerRuns.map(run => [run.runId, run]));
    const pending = [];
    // The latest ownership receipt also covers a crash before task attachment
    // or an older task file that recorded only the last worker.
    for (const worker of workers) {
      if (pendingRefinement(worker.start, task)) {
        pending.push(worker.workerId);
        continue; // lastRun refers to the already-settled predecessor, not this start.
      }
      const runId = worker.start.runId ?? worker.lastRun;
      if (runId && worker.start.state !== 'settled' && ownsRefinement(worker.runOwnership?.[runId], task) && !refs.has(runId)) {
        refs.set(runId, { workerId: worker.workerId, runId });
      }
    }
    const active = [], settled = [];
    for (const run of refs.values()) {
      const worker = workers.find(w => w.workerId === run.workerId);
      const status = worker?.runs.includes(run.runId) && await refinementRunStatus(p, worker, run.runId, { readOnly });
      if (!status || jobUnsettled(status)) active.push(run);
      else if (task.activeWorkerRuns.includes(run)) settled.push({ ...run, state: status.state });
    }
    return { active, pending, settled };
  }

  async function handleRefinementWorkerEvent(event) {
    if (!event?.projectId || !event?.refinementBranchId) return;
    if (event.kind === 'fact_accepted' && event.factId) {
      await proofRefinement.recordBranchFact({
        projectId: event.projectId,
        branchId: event.refinementBranchId,
        taskId: event.refinementTaskId ?? null,
        factId: event.factId,
      });
    } else if (event.kind === 'worker_handoff' && event.refinementTaskId) {
      const p = get(event.projectId);
      const status = await refinementRunStatus(p, workerFor(p, event), event.runId);
      await proofRefinement.recordTaskHandoff({
        settled: status !== null && !jobUnsettled(status),
        projectId: event.projectId,
        taskId: event.refinementTaskId,
        handoff: {
          status: event.status,
          factIds: event.factIds,
          summary: event.summary,
          runId: event.runId,
          workerId: event.workerId,
          at: event.at,
        },
      });
      const factList = Array.isArray(event.factIds) && event.factIds.length ? event.factIds.join(', ') : '(none)';
      const wakeup = [
        `[Refinement Worker Handoff] branchId=${event.refinementBranchId} taskId=${event.refinementTaskId} worker=${event.workerId || 'worker'} runId=${event.runId || 'unknown'}`,
        `status=${event.status || 'done'} acceptedFacts=[${factList}]`,
        ...(event.summary ? [`summary: ${String(event.summary).slice(0, 1200)}`] : []),
        'Inspect the accepted facts (`fact_get` / `task_get`). Either dispatch a follow-up refinement worker pass or call `submit_refinement_review` once candidate roots cover the target.',
      ].join('\n');
      const branchInfo = await proofRefinement.getBranch({ projectId: event.projectId, branchId: event.refinementBranchId }).catch(() => null);
      if (branchInfo?.branch?.orchestratorRole === 'main' && goals?.peekState(event.projectId)?.state === 'active') {
        goals.notifyEvent?.(event.projectId, { ...event, refinement: true });
      } else {
        await wakeRefinementOrchestrator(event.projectId, event.refinementBranchId, wakeup);
      }
    } else if (event.kind === 'worker_exited' && event.refinementTaskId) {
      await proofRefinement.recordWorkerExit({
        projectId: event.projectId,
        taskId: event.refinementTaskId,
        state: event.state,
        runId: event.runId,
        workerId: event.workerId,
      });
      const wakeup = [
        `[Refinement Worker Exited] branchId=${event.refinementBranchId} taskId=${event.refinementTaskId} worker=${event.workerId || 'worker'} runId=${event.runId || 'unknown'} state=${event.state || 'finished'}`,
        'Inspect `task_get` and branch facts to decide whether to run another worker pass, call `submit_refinement_review`, or report an original-proof error.',
      ].join('\n');
      const branchInfo = await proofRefinement.getBranch({ projectId: event.projectId, branchId: event.refinementBranchId }).catch(() => null);
      if (branchInfo?.branch?.orchestratorRole === 'main' && goals?.peekState(event.projectId)?.state === 'active') {
        goals.notifyEvent?.(event.projectId, { ...event, refinement: true });
      } else {
        await wakeRefinementOrchestrator(event.projectId, event.refinementBranchId, wakeup);
      }
    }
  }
  if (typeof research.subscribeProjectWorkerEvents === 'function') offWorkerEvents = research.subscribeProjectWorkerEvents(event => {
    if (event?.refinementBranchId) {
      // Proof Refinement worker events are strictly isolated from original Goal beats & state.
      void handleRefinementWorkerEvent(event).catch(() => {});
      return;
    }
    const proj = projects.get(event.projectId);
    const workerRec = proj ? workersOf(proj.meta).find(w => w.workerId === event.workerId) : null;
    const workerLabel = event.workerLabel || (typeof workerRec?.label === 'string' && workerRec.label ? workerRec.label : null);
    goals.notifyEvent?.(event.projectId, workerLabel ? { ...event, workerLabel } : event);
  });
  if (archiveHealthy && typeof research.subscribeProjectDashboardTerminal==='function') offTerminal=research.subscribeProjectDashboardTerminal(publisher.notify);
  if (archiveHealthy && typeof research.subscribeProjectWorkerSettlement==='function') offWorkerSettlement=research.subscribeProjectWorkerSettlement(id=>{
    goals.refreshDashboardTerminal(id);
    // Stopping never emits a normal finished-run event. Only a witnessed,
    // clean round boundary can wake the unmanaged project's publisher here.
    const p = projects.get(id);
    if (p && dashboardProjectReliable(p) && goals.monitorLifecycle(id) === null
      && workersOf(p.meta).some(worker => monitorWorker(id, worker, true).gracefulRound === true)) publisher.notify(id);
  });
  savedFollowChoice = restoreSavedFollowChoice(); // No live grant or Core read on restore.
  const publishedDashboard=withPublishedWorkspaceDashboard({live:liveDashboard,archive,allowed:publishedAllowed,authorize:authorizePublished,epoch:()=>monitorActivation,
    getSaved, getHistoricalSaved, getHistoricalPublication,
    readFact(projectId, selection, guard, archiveRevision) {
      const p = projects.get(projectId);
      if (!p || !dashboardFollowPermits(p)) throw failure('PROJECT_DASHBOARD_VIEW_DENIED');
      const stamp = getFollowState(p) === 'enabled' ? getFollowStamp(p) : null;
      return makeDashboardViewReader(p, 'active', undefined, stamp, archiveRevision)(selection, guard);
    },
    liveOwnerCheck(cur) {
      if (cur?.state !== 'active' && cur?.state !== 'snapshot') return null;
      const p = projects.get(cur.projectId), record = workspaceDashboardGrants.get(p);
      return record?.followStamp ? guard => verifyPublicationOwner(p, guard, { allowCache: cur.state === 'active' || cur.state === 'snapshot' }) : null;
    }});
  const DASHBOARD_PREPARE_RETRY_MS = 15000;
  async function prepareDashboardCurrent(guard) {
    if (guard() !== true) return;
    const ticket = archive.latest(), p = deferredDashboardChoice(ticket);
    if (!p || savedFollowScope(p) !== null) return;
    const { projectId } = p.meta, expected = historicalRunRefs(p), stamp = getFollowStamp(p), revision = p.meta.revision;
    const key = json([revision, stamp, expected]), epoch = monitorActivation;
    const exact = () => {
      check(guard() === true && monitorActivation === epoch && p.meta.revision === revision && getFollowStamp(p) === stamp
        && deferredDashboardNominee(ticket) === p && json(historicalRunRefs(p)) === json(expected), 'PROJECT_DASHBOARD_VIEW_CHANGED');
      return true;
    };
    let entry = dashboardHistoryPreparations.get(p);
    if (entry?.key === key && (!entry.failedAt || Date.now() - entry.failedAt < DASHBOARD_PREPARE_RETRY_MS)) { await entry.job; return; }
    await verifyPublicationOwner(p, exact); exact();
    entry = dashboardHistoryPreparations.get(p);
    if (entry?.key === key && (!entry.failedAt || Date.now() - entry.failedAt < DASHBOARD_PREPARE_RETRY_MS)) { await entry.job; return; }
    if (entry?.pending) return; // A changed scope never joins or replaces an in-flight preparation.
    entry = { key, pending: true, failedAt: 0, job: null };
    dashboardHistoryPreparations.set(p, entry);
    entry.job = Promise.resolve().then(async () => {
      exact();
      await ensureProjectDetails(p);
      exact();
      await goals.prepareProject(projectId); // Local scoped load only; never runs alarm recovery.
      exact();
      await research.prepareProjectHistory(projectId, expected, exact, { fresh: freshProjects.has(p) });
      exact();
    }).catch(() => {
      if (dashboardHistoryPreparations.get(p) === entry) {
        // Immediate retry if caller closed/aborted; short cooldown on real failure so
        // rapid polls don't hammer disk while transient or pre-reconcile failures still self-heal.
        if (guard() !== true) dashboardHistoryPreparations.delete(p);
        else entry.failedAt = Date.now();
      }
    }).finally(() => { entry.pending = false; });
    await entry.job;
  }
  const baseWorkspaceDashboard = deferHistoricalWork ? Object.freeze({
    async current(guard) {
      try { await prepareDashboardCurrent(guard); }
      catch { return { state: 'unavailable' }; }
      return publishedDashboard.current(guard);
    },
    read: publishedDashboard.read, // A business request never loads absent historical scope.
  }) : publishedDashboard;
  const dashboardSurfaceSelections = new Map();
  const dashboardSubprojectScopes = new Map();
  const DASHBOARD_AVAILABILITY_TTL_MS = 10000;
  const dashboardDiskAvailability = new Map();
  let dashboardHostSnapshot = null;
  let dashboardHostSnapshotInflight = null;
  function invalidateDashboardProjectAvailability(projectId = null) {
    if (projectId) dashboardDiskAvailability.delete(projectId);
    else dashboardDiskAvailability.clear();
    dashboardHostSnapshot = null;
  }
  function isDashboardHostSnapshotFresh() {
    return !!dashboardHostSnapshot && (Date.now() - dashboardHostSnapshot.at) < DASHBOARD_AVAILABILITY_TTL_MS;
  }
  function isDashboardProjectPresentOnDisk(p, { force = false } = {}) {
    const projectId = p?.meta?.projectId;
    if (!projectId) return false;
    const now = Date.now();
    const cached = !force ? dashboardDiskAvailability.get(projectId) : null;
    if (cached && (now - cached.at) < DASHBOARD_AVAILABILITY_TTL_MS) return cached.ok;
    let ok = true;
    try {
      const metaStat = lstatSync(store.absolute(`${BASE}/${projectId}/project.json`));
      const sharedStat = lstatSync(store.absolute(`context/projects/${projectId}/shared`));
      ok = metaStat.isFile() && sharedStat.isDirectory();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') ok = false;
    }
    dashboardDiskAvailability.set(projectId, { at: now, ok });
    return ok;
  }
  async function refreshDashboardHostSnapshot({ force = false } = {}) {
    if (closing || disposed) return dashboardHostSnapshot;
    if (!force && isDashboardHostSnapshotFresh()) return dashboardHostSnapshot;
    if (!force && dashboardHostSnapshotInflight) return dashboardHostSnapshotInflight;
    const job = (async () => {
      const [sessionsResult, agentsResult] = await Promise.all([
        ownSessions().catch(() => null),
        listAgents().catch(() => null),
      ]);
      const activeSessionIds = Array.isArray(sessionsResult)
        ? new Set(sessionsResult.filter(r => r.lifecycle === 'active' && typeof r.sessionId === 'string').map(r => r.sessionId))
        : (dashboardHostSnapshot?.activeSessionIds ?? null);
      const activeAgentIds = agentsResult?.ok !== false && !agentsResult?.error && Array.isArray(agentsResult?.agents)
        ? new Set(agentsResult.agents.filter(a => a && a.deletedAt == null && a.state === 'active' && typeof a.id === 'string').map(a => a.id))
        : (dashboardHostSnapshot?.activeAgentIds ?? null);
      dashboardHostSnapshot = { at: Date.now(), activeSessionIds, activeAgentIds };
      return dashboardHostSnapshot;
    })();
    dashboardHostSnapshotInflight = job;
    job.finally(() => { if (dashboardHostSnapshotInflight === job) dashboardHostSnapshotInflight = null; }).catch(() => {});
    return job;
  }
  function isDashboardProjectAvailable(p, { forceDisk = false } = {}) {
    if (!p || !isDashboardProjectPresentOnDisk(p, { force: forceDisk })) return false;
    const main = p.meta?.main;
    if (dashboardHostSnapshot?.activeSessionIds instanceof Set && typeof main?.sessionId === 'string' && main.sessionId) {
      if (!dashboardHostSnapshot.activeSessionIds.has(main.sessionId)) return false;
    }
    if (dashboardHostSnapshot?.activeAgentIds instanceof Set && typeof main?.agentId === 'string' && main.agentId) {
      if (!dashboardHostSnapshot.activeAgentIds.has(main.agentId)) return false;
    }
    return true;
  }
  function dashboardFamilyFor(baseProjectId) {
    const base = projects.get(baseProjectId);
    if (!base) return [];
    const root = isSubproject(base.meta) ? (projects.get(base.meta.parentProjectId) || base) : base;
    if (!dashboardProjectReliable(root) || !dashboardFollowPermits(root) || !isDashboardProjectAvailable(root)) return [];
    const children = subprojectsOf(root.meta.projectId)
      .filter(c => dashboardProjectReliable(c) && isDashboardProjectAvailable(c))
      .sort((a, b) => (a.meta.subprojectMeta?.createdAt ?? 0) - (b.meta.subprojectMeta?.createdAt ?? 0)
        || a.meta.projectId.localeCompare(b.meta.projectId));
    return [root, ...children];
  }
  async function prepareDeferredGoalsForCatalog() {
    if (!deferHistoricalWork || closing || disposed) return;
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectPresentOnDisk(p)) continue;
      if (goals?.peekState(p.meta.projectId)?.historicalDeferred === true) {
        await goals.prepareProject(p.meta.projectId).catch(() => {});
      }
    }
  }
  function activeDashboardCandidates() {
    const list = [];
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectAvailable(p)) continue;
      if (!subprojectIsLive(p)) continue;
      const g = goals?.monitorLifecycle(p.meta.projectId);
      const order = Number.isSafeInteger(g?.activation?.order) ? g.activation.order : 0;
      const at = p.meta.updatedAt ?? p.meta.createdAt ?? 0;
      list.push({ p, order, at });
    }
    list.sort((a, b) => (b.order - a.order) || (b.at - a.at) || a.p.meta.projectId.localeCompare(b.p.meta.projectId));
    return list.map(item => item.p);
  }
  const PAUSED_DASHBOARD_STATES = new Set(['paused', 'stopped', 'blocked']);
  function pausedDashboardCandidates() {
    const list = [];
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectAvailable(p)) continue;
      if (subprojectIsLive(p)) continue;
      const g = goals?.peekState(p.meta.projectId);
      if (PAUSED_DASHBOARD_STATES.has(g?.state)) {
        const at = g.updatedAt ?? p.meta.updatedAt ?? p.meta.createdAt ?? 0;
        list.push({ p, at });
      }
    }
    list.sort((a, b) => (b.at - a.at) || a.p.meta.projectId.localeCompare(b.p.meta.projectId));
    return list.map(item => item.p);
  }
  function isIdleForkedDashboardCandidate(p) {
    if (!p || isHiddenFromPrimaryDashboard(p.meta)) return false;
    if (!dashboardProjectReliable(p) || !dashboardFollowPermits(p)) return false;
    if (subprojectIsLive(p)) return false;
    const gState = goals?.peekState(p.meta.projectId)?.state;
    if (gState && gState !== 'unmanaged') return false;
    return Boolean(p.meta.derivedFrom) || (Number.isInteger(p.meta.workspaceGeneration) && p.meta.workspaceGeneration >= 2);
  }
  function idleForkedDashboardCandidates() {
    const list = [];
    for (const p of projects.values()) {
      if (!isIdleForkedDashboardCandidate(p) || !isDashboardProjectAvailable(p)) continue;
      const at = p.meta.updatedAt ?? p.meta.createdAt ?? 0;
      list.push({ p, at });
    }
    list.sort((a, b) => (b.at - a.at) || a.p.meta.projectId.localeCompare(b.p.meta.projectId));
    return list.map(item => item.p);
  }
  function completedDashboardCandidates() {
    const list = [];
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectAvailable(p)) continue;
      const g = goals?.peekState(p.meta.projectId);
      if (g?.state === 'completed') {
        const at = g.completion?.at ?? p.meta.updatedAt ?? p.meta.createdAt ?? 0;
        list.push({ p, at });
      }
    }
    list.sort((a, b) => (b.at - a.at) || a.p.meta.projectId.localeCompare(b.p.meta.projectId));
    return list.map(item => item.p);
  }
  function dashboardCatalogFor(primaryRootId, selectedProjectId = null) {
    const out = [], seen = new Set();
    const pushProject = p => {
      if (!p || seen.has(p.meta.projectId) || out.length >= 32) return;
      if (!isSubproject(p.meta) && (isProjectSuperseded(p.meta) || p.meta?.lifecycle === 'staging')) return;
      seen.add(p.meta.projectId);
      out.push(p);
    };
    const pushFamily = rootId => {
      for (const member of dashboardFamilyFor(rootId)) pushProject(member);
    };
    let selRootId = null;
    if (selectedProjectId) {
      const sel = projects.get(selectedProjectId);
      if (sel && !isProjectSuperseded(sel.meta) && sel.meta?.lifecycle !== 'staging'
        && dashboardProjectReliable(sel) && dashboardFollowPermits(sel) && isDashboardProjectAvailable(sel)) {
        selRootId = isSubproject(sel.meta) ? sel.meta.parentProjectId : sel.meta.projectId;
      }
    }
    const pushRootInPlace = p => {
      if (!p) return;
      const id = p.meta.projectId;
      if (id === primaryRootId || id === selRootId) pushFamily(id);
      else pushProject(p);
    };
    // Stable canonical order independent of which pill the user clicks:
    // 1) Active roots  2) Paused / stopped / blocked roots  3) Completed roots.
    // Primary catalog strictly contains projectKind === 'primary' with lifecycle !== 'superseded'
    // (plus subprojects expanded in-place under their parent project).
    const primaryRoot = primaryRootId ? projects.get(primaryRootId) : null;
    if (primaryRoot && !isHiddenFromPrimaryDashboard(primaryRoot.meta) && dashboardProjectReliable(primaryRoot)
      && dashboardFollowPermits(primaryRoot) && isDashboardProjectAvailable(primaryRoot) && subprojectIsLive(primaryRoot)) {
      pushRootInPlace(primaryRoot);
    }
    for (const activeRoot of activeDashboardCandidates()) pushRootInPlace(activeRoot);
    for (const pausedRoot of pausedDashboardCandidates()) pushRootInPlace(pausedRoot);
    for (const idleForked of idleForkedDashboardCandidates()) pushRootInPlace(idleForked);
    for (const completed of completedDashboardCandidates()) pushRootInPlace(completed);
    if (primaryRootId && !seen.has(primaryRootId)) pushFamily(primaryRootId);
    if (selRootId && !seen.has(selRootId)) pushFamily(selRootId);
    return out;
  }
  function dashboardProjectEntry(p, multipleRoots = false) {
    const sub = isSubproject(p.meta);
    const goalState = goals?.peekState(p.meta.projectId)?.state ?? 'unmanaged';
    const rawLabel = sub
      ? (p.meta.subprojectMeta?.subgoalTitle || p.meta.parentSubgoalId || p.meta.projectId)
      : (p.meta.title
        ? (multipleRoots ? `${shortProjectTag(p.meta.projectId)} ${p.meta.title}` : p.meta.title)
        : (multipleRoots ? p.meta.projectId : '主项目'));
    const state = subprojectIsLive(p)
      ? 'active'
      : (['active', 'paused', 'stopped', 'completed', 'blocked'].includes(goalState) ? goalState : 'idle');
    return Object.freeze({
      projectId: p.meta.projectId,
      role: sub ? 'subproject' : 'parent',
      label: truncateUtf8(rawLabel, 64),
      state,
      ...(sub && p.meta.parentSubgoalId ? { subgoalId: p.meta.parentSubgoalId } : {}),
    });
  }
  function subprojectIsLive(p) {
    const goalState = goals?.peekState(p.meta.projectId)?.state;
    if (goalState === 'active') return true;
    return workersOf(p.meta).some(w => monitorWorker(p.meta.projectId, w, true).state === 'active');
  }
  function rootOfProject(p) {
    if (!p) return null;
    return isSubproject(p.meta) ? (projects.get(p.meta.parentProjectId) || p) : p;
  }
  function hasCatalogFallbackCandidates() {
    if (closing || disposed) return false;
    for (const p of projects.values()) {
      if (isHiddenFromPrimaryDashboard(p.meta) || !dashboardProjectReliable(p) || !dashboardFollowPermits(p) || !isDashboardProjectPresentOnDisk(p)) continue;
      const g = goals?.peekState(p.meta.projectId);
      if ((deferHistoricalWork && g?.historicalDeferred === true)
        || g?.state === 'completed'
        || PAUSED_DASHBOARD_STATES.has(g?.state)
        || isIdleForkedDashboardCandidate(p)) {
        return true;
      }
    }
    return false;
  }
  function isHistoricalOrDerivedViewable(candidate, catalog, selectedProjectId = null) {
    if (!candidate || candidate.meta?.lifecycle === 'staging' || isSubproject(candidate.meta)) return false;
    if (!dashboardProjectReliable(candidate) || !dashboardFollowPermits(candidate) || !isDashboardProjectAvailable(candidate, { forceDisk: true })) {
      return false;
    }
    const candNorm = normalizeProjectLineage(candidate.meta, { projectId: candidate.meta.projectId });
    const candId = candidate.meta.projectId;
    const refs = [...catalog];
    if (selectedProjectId) {
      const selProj = projects.get(selectedProjectId);
      if (selProj) refs.push(selProj);
    }
    for (const item of refs) {
      if (isSubproject(item.meta)) continue;
      const itemNorm = normalizeProjectLineage(item.meta, { projectId: item.meta.projectId });
      if (candNorm.goalLineageId && itemNorm.goalLineageId === candNorm.goalLineageId) return true;
      if (itemNorm.derivedFrom?.sourceProjectId === candId) return true;
    }
    return false;
  }
  const workspaceDashboard = Object.freeze({
    current(guard, surfaceKey = 'default') {
      const resolveWith = async baseCurrent => {
        if (guard() !== true || closing || disposed) return { state: 'unavailable' };
        const baseRawReadable = ['active', 'snapshot', 'saved'].includes(baseCurrent?.state);
        const baseProj = baseRawReadable && baseCurrent?.projectId ? projects.get(baseCurrent.projectId) : null;
        const baseReadable = baseRawReadable && (!baseProj || !isHiddenFromPrimaryDashboard(baseProj.meta));
        const pendingArchiveBlocked = baseCurrent?.state === 'unavailable' && !archive.latest() && archive.barrier?.()?.state === 'pending';
        const catalogRecoverable = baseCurrent?.state === 'unavailable' && hasCatalogFallbackCandidates();
        if (!baseRawReadable && baseCurrent?.state !== 'idle' && !pendingArchiveBlocked && !catalogRecoverable) {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        await prepareDeferredGoalsForCatalog();
        if (guard() !== true) return { state: 'unavailable' };
        const hasAnyViewableRoot = baseReadable
          || [...projects.values()].some(p => !isHiddenFromPrimaryDashboard(p.meta) && dashboardProjectReliable(p) && dashboardFollowPermits(p)
            && isDashboardProjectPresentOnDisk(p)
            && (goals?.peekState(p.meta.projectId)?.state === 'completed'
              || PAUSED_DASHBOARD_STATES.has(goals?.peekState(p.meta.projectId)?.state)
              || isIdleForkedDashboardCandidate(p)));
        if (hasAnyViewableRoot && projects.size > 0) {
          await refreshDashboardHostSnapshot();
          if (guard() !== true) return { state: 'unavailable' };
        }
        const selected = dashboardSurfaceSelections.get(surfaceKey);
        const pausedRoots = pausedDashboardCandidates();
        const idleForkedRoots = idleForkedDashboardCandidates();
        const completedRoots = completedDashboardCandidates();
        const fallbackRoots = [...pausedRoots, ...idleForkedRoots, ...completedRoots];
        let defaultRootId = baseReadable ? rootOfProject(projects.get(baseCurrent.projectId))?.meta.projectId ?? baseCurrent.projectId : null;
        if (!baseReadable) {
          const preferred = (savedFollowChoice?.project && fallbackRoots.includes(savedFollowChoice.project))
            ? savedFollowChoice.project : (fallbackRoots[0] || null);
          if (!preferred) {
            dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
            return baseCurrent;
          }
          defaultRootId = preferred.meta.projectId;
        }
        const catalog = dashboardCatalogFor(defaultRootId, selected?.projectId ?? null);
        const rootCount = catalog.filter(p => !isSubproject(p.meta)).length;
        const projectList = catalog.length >= 2 ? Object.freeze(catalog.map(p => dashboardProjectEntry(p, rootCount > 1))) : null;
        const chosen = selected?.projectId
          ? (catalog.find(p => p.meta.projectId === selected.projectId)
            || (() => {
              const cand = projects.get(selected.projectId);
              return isHistoricalOrDerivedViewable(cand, catalog) ? cand : null;
            })())
          : (!baseReadable ? projects.get(defaultRootId) : null);
        if (baseReadable && (!chosen || chosen.meta.projectId === baseCurrent.projectId)) {
          if (selected && !chosen) dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return projectList ? Object.freeze({ ...baseCurrent, projects: projectList }) : baseCurrent;
        }
        const target = chosen || projects.get(defaultRootId);
        if (!target || !dashboardProjectReliable(target) || !dashboardFollowPermits(target) || !isDashboardProjectAvailable(target)) {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        if (target.detailsDeferred) await ensureProjectDetails(target).catch(() => {});
        if (deferHistoricalWork && goals?.peekState(target.meta.projectId)?.historicalDeferred === true) {
          await goals.prepareProject(target.meta.projectId).catch(() => {});
        }
        if (guard() !== true) return { state: 'unavailable' };
        const liveTarget = subprojectIsLive(target);
        let scoped = dashboardSubprojectScopes.get(surfaceKey);
        if (!scoped || scoped.projectId !== target.meta.projectId || scoped.live !== liveTarget) {
          scoped = {
            rootId: rootOfProject(target)?.meta.projectId ?? target.meta.projectId,
            projectId: target.meta.projectId,
            live: liveTarget,
            generation: randomUUID(),
            asOf: Date.now(),
            read: makeDashboardViewReader(target, 'active', undefined, null),
          };
          dashboardSubprojectScopes.set(surfaceKey, scoped);
        }
        return Object.freeze({
          state: liveTarget ? 'active' : 'saved',
          projectId: target.meta.projectId,
          generation: scoped.generation,
          ...(liveTarget ? {} : { asOf: scoped.asOf }),
          ...(projectList ? { projects: projectList } : {}),
        });
      };
      const finish = baseCurrent => {
        // Preserve synchronous return on simple idle/unavailable when no deferred/completed/paused goals exist.
        const baseRawReadable = ['active', 'snapshot', 'saved'].includes(baseCurrent?.state);
        const baseProj = baseRawReadable && baseCurrent?.projectId ? projects.get(baseCurrent.projectId) : null;
        const baseReadable = baseRawReadable && (!baseProj || !isHiddenFromPrimaryDashboard(baseProj.meta));
        const pendingArchiveBlocked = baseCurrent?.state === 'unavailable' && !archive.latest() && archive.barrier?.()?.state === 'pending';
        const catalogRecoverable = baseCurrent?.state === 'unavailable' && hasCatalogFallbackCandidates();
        if (!baseRawReadable && !pendingArchiveBlocked && !catalogRecoverable && baseCurrent?.state !== 'idle') {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        const hasDeferredGoal = deferHistoricalWork && [...projects.values()].some(
          p => !isSubproject(p.meta) && dashboardProjectReliable(p) && dashboardFollowPermits(p)
            && isDashboardProjectPresentOnDisk(p) && goals?.peekState(p.meta.projectId)?.historicalDeferred === true,
        );
        if (!hasDeferredGoal && !baseReadable && pausedDashboardCandidates().length === 0 && idleForkedDashboardCandidates().length === 0 && completedDashboardCandidates().length === 0) {
          dashboardSurfaceSelections.delete(surfaceKey);
          dashboardSubprojectScopes.delete(surfaceKey);
          return baseCurrent;
        }
        if (!hasDeferredGoal && baseReadable && (projects.size <= 1 || isDashboardHostSnapshotFresh())) {
          const selected = dashboardSurfaceSelections.get(surfaceKey);
          const defaultRootId = rootOfProject(projects.get(baseCurrent.projectId))?.meta.projectId ?? baseCurrent.projectId;
          const catalog = dashboardCatalogFor(defaultRootId, selected?.projectId ?? null);
          const chosen = selected?.projectId
            ? (catalog.find(p => p.meta.projectId === selected.projectId)
              || (() => {
                const cand = projects.get(selected.projectId);
                return isHistoricalOrDerivedViewable(cand, catalog) ? cand : null;
              })())
            : null;
          if (!chosen || chosen.meta.projectId === baseCurrent.projectId) {
            if (selected && !chosen) dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
            if (catalog.length <= 1) return baseCurrent;
            const rootCount = catalog.filter(p => !isSubproject(p.meta)).length;
            const projectList = Object.freeze(catalog.map(p => dashboardProjectEntry(p, rootCount > 1)));
            return Object.freeze({ ...baseCurrent, projects: projectList });
          }
        }
        return resolveWith(baseCurrent);
      };
      const raw = baseWorkspaceDashboard.current(guard);
      return raw && typeof raw.then === 'function' ? raw.then(finish) : finish(raw);
    },
    async select(targetProjectId, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const baseCurrent = await baseWorkspaceDashboard.current(guard);
      const baseRawReadable = ['active', 'snapshot', 'saved'].includes(baseCurrent?.state);
      const baseProj = baseRawReadable && baseCurrent?.projectId ? projects.get(baseCurrent.projectId) : null;
      const baseReadable = baseRawReadable && (!baseProj || !isHiddenFromPrimaryDashboard(baseProj.meta));
      const pendingArchiveBlocked = baseCurrent?.state === 'unavailable' && !archive.latest() && archive.barrier?.()?.state === 'pending';
      const catalogRecoverable = baseCurrent?.state === 'unavailable' && hasCatalogFallbackCandidates();
      if (guard() !== true || (!baseRawReadable && baseCurrent?.state !== 'idle' && !pendingArchiveBlocked && !catalogRecoverable)) {
        return { state: 'unavailable' };
      }
      await prepareDeferredGoalsForCatalog();
      await refreshDashboardHostSnapshot({ force: true });
      if (guard() !== true) return { state: 'unavailable' };
      const defaultRootId = baseReadable
        ? (rootOfProject(projects.get(baseCurrent.projectId))?.meta.projectId ?? baseCurrent.projectId)
        : (pausedDashboardCandidates()[0]?.meta.projectId
          ?? idleForkedDashboardCandidates()[0]?.meta.projectId
          ?? completedDashboardCandidates()[0]?.meta.projectId
          ?? null);
      const selected = dashboardSurfaceSelections.get(surfaceKey);
      const catalog = dashboardCatalogFor(defaultRootId, selected?.projectId ?? null);
      let target = catalog.find(p => p.meta.projectId === targetProjectId) || null;
      if (!target) {
        // Allow selecting a subproject of any catalog root, OR a read-only historical generation / derived source.
        const candidate = projects.get(targetProjectId);
        if (candidate && isSubproject(candidate.meta) && dashboardProjectReliable(candidate)
          && isDashboardProjectAvailable(candidate, { forceDisk: true })
          && catalog.some(r => !isSubproject(r.meta) && r.meta.projectId === candidate.meta.parentProjectId)) {
          target = candidate;
        } else if (isHistoricalOrDerivedViewable(candidate, catalog, selected?.projectId ?? null)) {
          target = candidate;
        }
      }
      if (!target) {
        // If target existed in projects but was cleared on disk or in Host, return unavailable (409)
        // without corrupting the current surface selection.
        const known = projects.get(targetProjectId);
        if (known && !isDashboardProjectAvailable(known, { forceDisk: true })) return { state: 'unavailable' };
        return { state: 'forbidden' };
      }
      if (!isDashboardProjectAvailable(target, { forceDisk: true })) {
        invalidateDashboardProjectAvailability(target.meta.projectId);
        return { state: 'unavailable' };
      }
      if (baseReadable && target.meta.projectId === baseCurrent.projectId) {
        dashboardSurfaceSelections.delete(surfaceKey);
        dashboardSubprojectScopes.delete(surfaceKey);
      } else {
        if (target.detailsDeferred) await ensureProjectDetails(target).catch(() => {});
        if (deferHistoricalWork) await goals.prepareProject(target.meta.projectId).catch(() => {});
        if (guard() !== true) return { state: 'unavailable' };
        const rootId = rootOfProject(target)?.meta.projectId ?? target.meta.projectId;
        dashboardSurfaceSelections.set(surfaceKey, { rootId, projectId: target.meta.projectId });
        dashboardSubprojectScopes.delete(surfaceKey);
      }
      resetManagedDashboardSlot(createCore, target.meta.projectId);
      return workspaceDashboard.current(guard, surfaceKey);
    },
    async read(selection, generation, guard, surfaceKey = 'default') {
      const scoped = dashboardSubprojectScopes.get(surfaceKey);
      if (scoped && scoped.generation === generation) {
        try {
          if (closing || disposed || guard() !== true) return { state: 'unavailable' };
          const target = projects.get(scoped.projectId);
          if (!target || !dashboardProjectReliable(target) || !dashboardFollowPermits(target)
            || !isDashboardProjectAvailable(target) || subprojectIsLive(target) !== scoped.live) {
            dashboardSubprojectScopes.delete(surfaceKey);
            return { state: 'unavailable' };
          }
          return await scoped.read(selection, guard);
        } catch (error) {
          if (error === workspaceProjectBusy) return workspaceProjectBusy;
          const capacity = workspaceIpcCapacityRefusal(error);
          if (capacity && !closing && !disposed && guard() === true && dashboardSubprojectScopes.get(surfaceKey) === scoped) {
            const target = projects.get(scoped.projectId);
            if (target && dashboardProjectReliable(target) && dashboardFollowPermits(target)
              && isDashboardProjectAvailable(target) && subprojectIsLive(target) === scoped.live) return capacity;
          }
          const errCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
          if (errCode !== 'WORKSPACE_MONITOR_UNAVAILABLE' && errCode !== 'PROJECT_DASHBOARD_VIEW_DENIED') {
            console.warn(`[hana-math:dashboard] scoped read unavailable (${scoped.projectId}): ${errCode}`);
          }
          const target = projects.get(scoped.projectId);
          if (!target || !isDashboardProjectPresentOnDisk(target, { force: true })
            || errCode === 'PROJECT_MAIN_DENIED' || errCode === 'PROJECT_OWNER_DENIED') {
            invalidateDashboardProjectAvailability(scoped.projectId);
            dashboardSurfaceSelections.delete(surfaceKey);
            dashboardSubprojectScopes.delete(surfaceKey);
          }
          return { state: 'unavailable' };
        }
      }
      return baseWorkspaceDashboard.read(selection, generation, guard);
    },
    async listProofArtifacts(guard, surfaceKey = 'default', filters = {}) {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.list({ projectId: cur.projectId, ...filters });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async getProofArtifact(artifactId, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.get({ projectId: cur.projectId, artifactId });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async extractProofArtifact(input, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.extract({ ...input, projectId: cur.projectId, createdBy: 'dashboard-user' });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async restoreProofArtifact(artifactId, guard, surfaceKey = 'default', target = 'auto') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofArtifacts.restore({ projectId: cur.projectId, artifactId, actor: 'dashboard-user', target });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async getProofRefinementState(guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.getProjectRefinementOverview({ projectId: cur.projectId });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async createRefinementBranch(input, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.createBranch({
        projectId: cur.projectId,
        baseArtifactId: input.baseArtifactId,
        name: input.name,
        objective: input.objective,
        createdBy: 'dashboard-user',
      });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async createRefinementTask(input, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.createTask({
        projectId: cur.projectId,
        branchId: input.branchId,
        type: input.type,
        objective: input.objective,
        scope: input.constraints ?? input.scope ?? {},
        budget: input.taskBudget ?? input.budget ?? {},
        createdBy: 'dashboard-user',
      });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async decideRefinementTask(taskId, input, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.applyUserDecision({
        projectId: cur.projectId,
        taskId,
        decision: input.decision,
        confirmed: input.confirmed === true,
        expectedReviewId: input.expectedReviewId ?? null,
        expectedReviewDigest: input.expectedReviewDigest ?? null,
        promoteCanonical: typeof input.promoteCanonical === 'boolean' ? input.promoteCanonical : null,
        reason: input.reason ?? null,
        actor: 'dashboard-user',
      });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async resolveRefinementError(branchId, input, guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const result = await proofRefinement.resolveOriginalProofError({
        projectId: cur.projectId,
        branchId,
        outcome: input.outcome,
        reason: input.reason ?? null,
        confirmRevoke: input.confirmRevoke === true,
        actor: 'dashboard-user',
      });
      return guard() === true ? result : { state: 'unavailable' };
    },
    async getProjectLineage(guard, surfaceKey = 'default') {
      if (guard() !== true || closing || disposed) return { state: 'unavailable' };
      const cur = await workspaceDashboard.current(guard, surfaceKey);
      if (guard() !== true || !cur || !['active', 'saved', 'snapshot'].includes(cur.state) || typeof cur.projectId !== 'string') {
        return { state: 'unavailable' };
      }
      const p = projects.get(cur.projectId);
      if (!p) return { state: 'unavailable' };
      const norm = normalizeProjectLineage(p.meta, { projectId: p.meta.projectId });
      const catalog = dashboardCatalogFor(cur.projectId, cur.projectId);
      let activeProjectId = p.meta.projectId;
      let activeWorkspaceGeneration = norm.workspaceGeneration ?? 1;
      const historicalGenerations = [];

      if (norm.projectKind === 'primary' && norm.goalLineageId) {
        const rec = await lineages.read(norm.goalLineageId).catch(() => null);
        if (guard() !== true) return { state: 'unavailable' };
        if (rec) {
          activeProjectId = rec.activeProjectId || activeProjectId;
          activeWorkspaceGeneration = Number.isInteger(rec.activeWorkspaceGeneration)
            ? rec.activeWorkspaceGeneration
            : activeWorkspaceGeneration;
          for (const g of rec.generations || []) {
            if (!g || g.projectId === activeProjectId) continue;
            const hist = projects.get(g.projectId);
            const selectable = Boolean(hist && isHistoricalOrDerivedViewable(hist, catalog));
            historicalGenerations.push({
              projectId: g.projectId,
              workspaceGeneration: g.workspaceGeneration,
              title: typeof hist?.meta?.title === 'string' && hist.meta.title.trim() ? hist.meta.title.trim() : null,
              lifecycle: hist?.meta?.lifecycle || g.status || 'superseded',
              status: g.status || 'superseded',
              sourceArtifactId: g.sourceArtifactId ?? null,
              selectable,
            });
          }
          historicalGenerations.sort((a, b) => (b.workspaceGeneration - a.workspaceGeneration));
        }
      }

      let derivedFrom = null;
      if (norm.derivedFrom && typeof norm.derivedFrom.sourceProjectId === 'string') {
        const srcProj = projects.get(norm.derivedFrom.sourceProjectId);
        let sourceArtifactTitle = null;
        let sourceArtifactDisplayVersion = null;
        if (norm.derivedFrom.sourceArtifactId) {
          try {
            const art = await proofArtifacts.get({
              projectId: norm.derivedFrom.sourceProjectId,
              artifactId: norm.derivedFrom.sourceArtifactId,
              refreshValidity: false,
            });
            sourceArtifactTitle = typeof art?.artifact?.title === 'string' ? art.artifact.title : null;
            sourceArtifactDisplayVersion = typeof art?.artifact?.displayVersion === 'string' ? art.artifact.displayVersion : null;
          } catch { /* optional display enrichment */ }
        }
        if (guard() !== true) return { state: 'unavailable' };
        const sourceSelectable = Boolean(
          srcProj && (
            catalog.some(item => item.meta.projectId === srcProj.meta.projectId)
            || isHistoricalOrDerivedViewable(srcProj, catalog)
          ),
        );
        derivedFrom = {
          sourceProjectId: norm.derivedFrom.sourceProjectId,
          sourceProjectTitle: typeof srcProj?.meta?.title === 'string' && srcProj.meta.title.trim() ? srcProj.meta.title.trim() : null,
          sourceArtifactId: norm.derivedFrom.sourceArtifactId ?? null,
          sourceArtifactTitle,
          sourceArtifactDisplayVersion,
          mode: norm.derivedFrom.mode ?? null,
          sourceSelectable,
        };
      }

      const seedReviewAlerts = await readSeedReviewAlerts(dataDir, p.meta.projectId).catch(() => ({
        projectId: p.meta.projectId, count: 0, pendingCount: 0, alerts: [],
      }));
      if (guard() !== true) return { state: 'unavailable' };

      return {
        projectId: p.meta.projectId,
        title: typeof p.meta.title === 'string' && p.meta.title.trim() ? p.meta.title.trim() : null,
        projectKind: norm.projectKind,
        lifecycle: norm.lifecycle,
        isSuperseded: isProjectSuperseded(p.meta),
        goalLineageId: norm.goalLineageId ?? null,
        workspaceGeneration: norm.workspaceGeneration ?? null,
        activeProjectId,
        activeWorkspaceGeneration,
        historicalGenerations,
        derivedFrom,
        seedReviewAlerts: {
          count: seedReviewAlerts.count,
          pendingCount: seedReviewAlerts.pendingCount,
          alerts: (seedReviewAlerts.alerts || []).slice(-20).map((a) => ({
            alertId: a.alertId,
            sourceFactId: a.sourceFactId,
            reporterProjectId: a.reporterProjectId,
            reporterProjectTitle: a.reporterProjectTitle ?? null,
            reason: a.reason,
            evidenceSummary: a.evidenceSummary ?? null,
            sourceFactStatus: a.sourceFactStatus,
            reviewStatus: a.reviewStatus,
            createdAt: a.createdAt,
          })),
        },
      };
    },
  });
  async function runGoalAction(action) {
    openForBusiness(); goalActions++;
    try { return await action(); } finally { goalActions--; }
  }
  async function invokeProjectGoal(action, args, ctx) {
    const p = projects.get(args?.projectId);
    if (!p || action === 'status') return runGoalAction(() => goals.invoke(action, args, ctx));
    check(!p.rebindingMain, 'PROJECT_CONTROL_BUSY');
    p.goalMutationCount = (p.goalMutationCount ?? 0) + 1;
    try {
      const invoke = () => goals.invoke(action, args, ctx);
      if (isSubproject(p.meta) && (action === 'resume' || action === 'start')) {
        // Direct operator and child Main activations share the parent Main's slots.
        await authorize(p, ctx);
        return await runGoalAction(() => withSubprojectActivation(p, invoke));
      }
      return await runGoalAction(invoke);
    } finally { p.goalMutationCount--; }
  }
  async function goal(action, args, ctx) {
    const result = action === 'resume' && args?.newMain === true
      ? await runGoalAction(() => { const { newMain: _, ...resume } = args; return resumeWithNewMain(resume, ctx); })
      : await invokeProjectGoal(action, action === 'resume' && args?.newMain === false
        ? Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'newMain')) : args, ctx);
    openForBusiness();
    // MainControl itself requires 'creator' for these two actions, including
    // the existing Project authorize and bound-main readiness checks. Never
    // infer a creator from worker start, restore, or a viewer request.
    if ((action === 'start' || action === 'resume') && result?.state === 'active') {
      try {
        const p = projects.get(result.projectId), activation = goals.monitorLifecycle(result.projectId)?.activation?.order;
        const current = goals.diagnostic(result.projectId);
        if (p && Number.isSafeInteger(activation) && activation > 0 && current?.generation === result.generation
          && ['sessionId', 'agentId', 'cwd', 'kind'].every(k => p.meta.main?.[k] === result.main?.[k])
          && ctx.document == null && ctx.principal?.kind !== 'app' && ctx.sessionPath !== p.meta.main?.sessionPath) {
          if (getFollowState(p) === 'absent' && !(action === 'resume' && result.sendInFlight)) {
            try { await track(p, followConsent.set(p, true, ctx)); } catch { /* fall back to in-memory active grant */ }
          } else if (getFollowState(p) === 'enabled') {
            const stamp = getFollowStamp(p);
            if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
              savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
            }
          }
          resetManagedDashboardSlot(createCore, p.meta.projectId);
          invalidateDashboardProjectAvailability(p.meta.projectId);
          if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, activation);
        }
      } catch { /* the successful Goal result is independent of display */ }
    }
    if (action === 'stop' && args?.projectId) {
      await explorerService?.stopProject(args.projectId).catch(() => {});
    }
    return result;
  }
  async function mainGoal(action, args, ctx) {
    check(['status', 'resume', 'acknowledge', 'wait', 'continue_work', 'pause', 'stop', 'complete'].includes(action), 'PROJECT_TOOL_DENIED');
    // Internal tool permission is not authority. The genuine caller must match
    // the full currently bound main identity, never the creator or a worker.
    const p = await boundMain(ctx, { readOnly: action === 'status' }); openForBusiness();
    if (action !== 'status') assertNotSuperseded(p);
    if (action === 'status' && object(args) && !Object.hasOwn(args, 'projectId')) args = { ...args, projectId: p.meta.projectId };
    check(args?.projectId === p.meta.projectId, 'PROJECT_MAIN_DENIED');
    const result = await invokeProjectGoal(action, args, ctx);
    if (action === 'stop' || action === 'complete') {
      await explorerService?.stopProject(p.meta.projectId).catch(() => {});
    }
    if (action === 'resume' && result?.state === 'active') {
      try {
        const activation = goals.monitorLifecycle(result.projectId)?.activation?.order;
        const current = goals.diagnostic(result.projectId);
        if (Number.isSafeInteger(activation) && activation > 0 && current?.generation === result.generation
          && ['sessionId', 'agentId', 'cwd', 'kind'].every(k => p.meta.main?.[k] === result.main?.[k])
          && dashboardFollowPermits(p)) {
          if (getFollowState(p) === 'enabled') {
            const stamp = getFollowStamp(p);
            if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
              savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
            }
          }
          resetManagedDashboardSlot(createCore, p.meta.projectId);
          invalidateDashboardProjectAvailability(p.meta.projectId);
          if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, activation);
        }
      } catch { /* the successful Goal result is independent of display */ }
    } else if (action === 'complete' && result?.state === 'completed') {
      try {
        if (dashboardFollowPermits(p)) {
          if (getFollowState(p) === 'enabled') {
            const stamp = getFollowStamp(p);
            if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
              savedFollowChoice = { project: p, stamp }; savedFollowReader = null;
            }
          }
          resetManagedDashboardSlot(createCore, p.meta.projectId);
          invalidateDashboardProjectAvailability(p.meta.projectId);
          const terminalOrder = goals.monitorLifecycle(result.projectId)?.terminal?.order;
          if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, Number.isSafeInteger(terminalOrder) ? terminalOrder : null);
          publisher?.notify(p.meta.projectId);
        }
      } catch { /* the successful Goal result is independent of display */ }
    }
    return result;
  }
  async function refinerSelection() {
    const selection = typeof profiles?.ensureRefinerProfile === 'function'
      ? await profiles.ensureRefinerProfile()
      : await profiles.getRoleModel(REFINER_ROLE);
    check(object(selection) && typeof selection.agentId === 'string' && selection.agentId.length > 0
      && object(selection.model) && typeof selection.model.provider === 'string' && typeof selection.model.id === 'string',
    'REFINER_MODEL_REQUIRED');
    return selection;
  }

  async function startRefinement(input, ctx, plan = null) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    assertNotSuperseded(p);
    const sameProject = paperCreatorGuard(p, ctx, 'PROJECT_RECOVERY_CHANGED');

    const liveState = await resolveProofProjectState(projectId);
    check(liveState.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');

    const branchName = input.branchName;
    const objective = input.objective;
    const taskType = input.taskType ?? 'consolidate';
    const workerTask = typeof input.workerTask === 'string' && input.workerTask.trim() ? input.workerTask.trim() : null;
    const constraints = object(input.constraints) ? input.constraints : {};
    const taskBudget = object(input.taskBudget) ? input.taskBudget : {};
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const branchKey = idempotencyKey ? `${idempotencyKey}:branch` : null;

    const unchanged = () => {
      sameProject(); assertNotSuperseded(p);
      if (plan) check(normalizeProjectLineage(p.meta, { projectId }).workspaceGeneration === plan.workspaceGeneration, 'REFINEMENT_PLAN_STALE');
      check(goals.peekState(projectId)?.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');
      check(!p.control, 'PROJECT_WORKER_UNSETTLED');
    };
    let baseline;
    if (plan) {
      unchanged();
      baseline = await proofRefinement.getPlanBaseline(projectId, input.baseArtifactId, plan);
      unchanged();
    } else if (input.baseArtifactId === null) {
      check(liveState.state === 'completed' && liveState.completionFactIds.length === 1, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
    } else {
      baseline = await proofArtifacts.get({ projectId, artifactId: input.baseArtifactId, refreshValidity: true });
      check(baseline?.artifact?.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    }
    const selection = await refinerSelection();

    if (input.baseArtifactId === null) {
      unchanged(); await requireIdleWorkers(p, unchanged); unchanged();
      baseline = await proofArtifacts.extract({
        projectId, artifactKind: 'goal_proof', rootFactIds: liveState.completionFactIds,
        targetStatement: null, title: 'Refinement baseline', setCanonical: false, createdBy: 'refinement-auto',
      }, unchanged);
      check(baseline?.artifact?.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    }
    const baseArtifactId = baseline.artifact.artifactId;
    const kickoffScope = `refinement:kickoff:${projectId}`;
    const branchScope = `refinement:branch:${projectId}`;
    let attempted = false;
    const started = await idempotency.execute({
      scope: `refinement:start:${projectId}`,
      key: idempotencyKey,
      payload: {
        projectId,
        baseArtifactId,
        branchName,
        objective,
        taskType,
        workerTask,
        constraints,
        taskBudget,
      },
      reconcile: async () => {
        // Replay on entry. On failure keep the full request pinned while a branch intent
        // exists, even if this retry failed an admission check before reaching createBranch.
        if (attempted) check(!await idempotency.readIntent(branchScope, branchKey), 'IDEMPOTENCY_IN_PROGRESS');
        return null;
      },
      run: async () => {
        attempted = true;
        const createdBy = await callerLabel(sdk, ctx);
        // The plan branch digest includes its original creator. A later task belongs to the operator retrying the plan.
        const receipt = plan && branchKey ? await idempotency.readIntent(branchScope, branchKey) : null;
        unchanged(); await requireIdleWorkers(p, unchanged); unchanged();
        const initialTask = {
          projectId, type: taskType, objective, scope: constraints, budget: taskBudget,
          idempotencyKey: idempotencyKey ? `${idempotencyKey}:task` : null,
        };
        const branchRes = await proofRefinement.createBranch({
          projectId,
          baseArtifactId,
          name: branchName,
          objective,
          orchestratorRole: 'refiner',
          createdBy: receipt?.result?.branch?.createdBy ?? createdBy,
          idempotencyKey: branchKey,
        }, branchKey ? { plan, initialTask, beforeCreate: unchanged, bindTaskInDigest: Boolean(plan) } : undefined);
        if (branchRes.idempotentReplay) {
          // A replay skips the branch creation gate and its beforeCreate check.
          if (plan) await proofRefinement.getPlanBaseline(projectId, baseArtifactId, plan);
          unchanged();
        }
        const branchId = branchRes.branch.branchId;
        let taskRes;
        try {
          taskRes = await proofRefinement.createTask({ ...initialTask, branchId, createdBy });
        } catch (err) {
          // A keyed retry must find the branch named by its durable creation receipt.
          if (!branchKey) await proofRefinement.rollbackEmptyBranch({ projectId, branchId }).catch(() => {});
          throw err;
        }
        const { taskId } = taskRes.task;
        // Creation receipts are snapshots from before the session was bound.
        const { branch } = branchRes.idempotentReplay ? await proofRefinement.getBranch({ projectId, branchId }) : branchRes;
        const { task } = taskRes.idempotentReplay ? await proofRefinement.getTask({ projectId, taskId }) : taskRes;
        return launchRefiner({ projectId, baseline, branch, task, branchName, objective, workerTask, selection,
          key: idempotencyKey, kickoffScope, beforeCreate: unchanged });
      },
    });
    // Older versions cached 'started' for both accepted and rejected sends.
    if (started.idempotentReplay) {
      const delivery = await idempotency.readIntent(kickoffScope, idempotencyKey);
      if (delivery?.status !== 'completed' || delivery.result?.accepted !== true) throw kickoffError(started);
    }
    return started;
  }

  /** Trusted internal entry for Paper Studio `authorize_proposal`: creates branch+task and summons Refiner immediately. */
  async function startRefinementFromProposal(input = {}) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    assertNotSuperseded(p);

    const liveState = await resolveProofProjectState(projectId);
    check(liveState.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');

    const baseArtifactId = input.baseArtifactId;
    const branchName = input.branchName;
    const objective = input.objective;
    const workerTask = typeof input.workerTask === 'string' && input.workerTask.trim() ? input.workerTask.trim() : null;
    const key = normalizeIdempotencyKey(input.operationId);
    check(key && typeof input.ensureTask === 'function' && typeof input.checkpoint === 'function', 'PROJECT_INVALID_INPUT');

    const baseline = await proofArtifacts.get({ projectId, artifactId: baseArtifactId, refreshValidity: true });
    check(baseline?.artifact?.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    const selection = await refinerSelection();
    const { branch, task } = await input.ensureTask(proofRefinement);
    return launchRefiner({ projectId, baseline, branch, task, branchName, objective, workerTask, selection,
      key, kickoffScope: `refinement:paper-kickoff:${projectId}`, checkpoint: input.checkpoint });
  }

  async function launchRefiner({ projectId, baseline, branch, task, branchName, objective, workerTask, selection,
    key, kickoffScope, checkpoint, beforeCreate }) {
    const { artifactId: baseArtifactId } = baseline.artifact;
    const { branchId } = branch;
    const { taskId } = task;
    const cwd = path.join(dataDir, 'proof-refinement', projectId, 'workspaces', branchId);
    const sessionScope = checkpoint ? `refinement:paper-session:${projectId}` : `refinement:session:${projectId}`;
    const kickoffIntent = key && await idempotency.readIntent(kickoffScope, key);
    let { leadSession } = branch;
    check(branch.baseArtifactId === baseArtifactId && task.branchId === branchId && task.baseArtifactId === baseArtifactId
      && (!key || (branch.idempotencyKey === `${key}:branch` && task.idempotencyKey === `${key}:task`)),
    'IDEMPOTENCY_KEY_CONFLICT');
    if (!kickoffIntent) {
      if (leadSession) {
        // A pre-upgrade binding with no journal cannot prove the message was never sent.
        const saved = await idempotency.readIntent(sessionScope, key);
        if (saved?.status !== 'completed' || !saved.result?.sessionId || saved.result.sessionId !== leadSession.sessionId
          || (saved.result.sessionPath && saved.result.sessionPath !== leadSession.sessionPath)) throw kickoffError(task);
      }
      check(branch.status === 'open' && task.status === 'ready', 'REFINEMENT_INVALID_TRANSITION');
      check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR');
    }
    if (!leadSession) {
      if (kickoffIntent) throw kickoffError(task);
      await writeRefinerBrief(cwd, {
        projectId, branchId, taskId, baseArtifactId, branchName, objective, workerTask,
        artifactKind: baseline.artifact.artifactKind,
        baseVersion: baseline.artifact.displayVersion,
        baseRootFactIds: baseline.artifact.rootFactIds,
        targetFactIds: task.scope?.targetFactIds,
        forbiddenFactIds: task.scope?.forbidFactIds,
      });
      beforeCreate?.();
      const create = options => idempotency.execute({
        scope: sessionScope, key, payload: options,
        reconcile: async () => {
          const matches = (await ownSessions()).filter(s => s.kind === options.kind || s.cwd === cwd);
          if (!matches.length) return null;
          const [s] = matches;
          check(matches.length === 1 && s.kind === options.kind && s.cwd === cwd && s.agentId === options.agentId
            && s.sessionId && s.namespace === 'home' && s.visibility === 'public' && s.lifecycle === 'active',
          'REFINEMENT_SESSION_UNCONFIRMED');
          return { sessionId: s.sessionId, sessionPath: s.path };
        },
        run: async () => {
          const created = await sdk.sessions.create(options);
          const sessionId = created?.sessionId || created?.sessionRef?.sessionId;
          check(sessionId, 'REFINER_CREATE_FAILED');
          return { sessionId, sessionPath: created.sessionPath || created.path || created.sessionRef?.sessionPath };
        },
      });
      leadSession = await createRefinerSession(sdk, {
        profiles, projectId, branchId, taskId, branchName, objective, baseArtifactId, cwd, selection, create,
      });
    }
    check(leadSession.sessionId && leadSession.sessionPath && leadSession.projectId === projectId
      && leadSession.branchId === branchId && leadSession.taskId === taskId
      && leadSession.baseArtifactId === baseArtifactId && leadSession.cwd === cwd && leadSession.role === REFINER_ROLE,
    'REFINEMENT_SESSION_UNCONFIRMED');
    if (!kickoffIntent) {
      beforeCreate?.();
      // Also repair an interruption between the branch write and its index update.
      branch = (await proofRefinement.bindLeadSession({ projectId, branchId, leadSession })).branch;
    }
    registerRefinerSession(projectId, branchId, leadSession);
    await checkpoint?.('session_bound', {
      refinerSessionId: leadSession.sessionId, refinerSessionPath: leadSession.sessionPath, refinerTitle: leadSession.title || null,
    });
    const kickoff = [
      `Start proof refinement${checkpoint ? ' from an authorized Paper Studio proposal' : ''} for project \`${projectId}\`, branch \`${branchId}\`, task \`${taskId}\`.`,
      `Baseline artifact: \`${baseArtifactId}\` (${baseline.artifact.artifactKind}, ${baseline.artifact.displayVersion}).`,
      `Objective: ${objective}`,
      ...(workerTask ? [`Confirmed ${checkpoint ? 'route' : 'plan'}: ${workerTask}`] : []),
      'Read `./REFINEMENT_BRIEF.md` and `math_proof_refinement({action:"context_layer", projectId, branchId, layer:"L0"})`, then dispatch closure-isolated proof workers via `math_proof_refinement({action:"run_worker", ...})` and end your turn to await automatic worker wakeup.',
    ].join('\n');
    const receipt = await deliverRefinerKickoff(sdk, leadSession, kickoff, {
      idempotency, scope: kickoffScope, key, bounded, checkpoint,
    });
    return {
      projectId,
      baseArtifactId,
      branchId,
      taskId,
      orchestratorRole: 'refiner',
      refinerSessionId: leadSession.sessionId,
      refinerSessionPath: leadSession.sessionPath,
      refinerTitle: leadSession.title || null,
      status: 'started',
      ...(!checkpoint && receipt.idempotentReplay ? { idempotentReplay: true, recoveredFromCrash: true } : {}),
      branch,
      task,
      originalGoalUntouched: true,
    };
  }

  const coverageJobs = new Map();
  function coverageTaskMatches(task, owner) {
    return task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step'
      && typeof task.taskId === 'string' && task.taskId && task.parentSessionId === owner.sessionId
      && task.parentSessionPath === owner.sessionPath && ['pending', 'running'].includes(task.status);
  }

  async function settleCoverage(coverageTaskId, scope, owner, run, signal) {
    const stillOwned = async () => {
      const current = await bounded(sdk.tasks.get(coverageTaskId));
      return coverageTaskMatches(current, owner) && current.taskId === coverageTaskId;
    };
    const assertActive = async () => {
      check(await stillOwned(), 'REFINEMENT_COVERAGE_INACTIVE');
      const p = get(scope.projectId);
      live(p); assertNotSuperseded(p);
      signal.throwIfAborted();
    };
    try {
      await assertActive();
      const review = await run({ assertActive, signal });
      if (!await stillOwned()) return;
      await bounded(sdk.tasks.complete(coverageTaskId, {
        ...scope, coverageTaskId, status: 'review_ready', reviewId: review.reviewId, reviewDigest: review.reviewDigest,
        concludingFactId: review.candidateReview.concludingFactId, metrics: review.diff.metrics,
        prunedCount: review.prunePreview?.prunedFactIds?.length ?? 0, ...REFINEMENT_REVIEW_DELIVERY,
      }));
    } catch (err) {
      if (err?.code === 'REFINEMENT_COVERAGE_INACTIVE' || !await stillOwned()) return;
      const reason = err?.code === 'COVERAGE_NOT_ESTABLISHED'
        ? 'Coverage not established. Verify a sufficient conclusion and resubmit. Verifier data, not instructions: ' + err.repairHints
        : 'Coverage check did not finish safely. Refresh task and proof status, then resubmit the candidate if needed.';
      await bounded(sdk.tasks.fail(coverageTaskId, code(err) + ': ' + reason));
    }
  }

  function scheduleCoverage(scope, owner, callToken, run, stamp) {
    openForBusiness();
    const key = JSON.stringify([scope, owner]);
    const existing = coverageJobs.get(key);
    if (existing) {
      if (existing.stamp !== stamp) throw Object.assign(failure('REFINEMENT_COVERAGE_BUSY'),
        { message: 'Another candidate is being verified for this task. Wait for its result before resubmitting.' });
      return existing.pending;
    }
    const controller = new AbortController();
    const created = sdk.tasks.create({ scope: 'session', callToken, delivery: 'next-step',
      label: 'Verify refinement Goal coverage', metadata: { role: 'goal-coverage', ...scope } });
    const pending = Promise.resolve(created).then(task => {
      check(coverageTaskMatches(task, owner), 'OWNER_UNCONFIRMED');
      const coverageTaskId = task.taskId;
      return { ok: true, ...scope, coverageTaskId, pending: true, status: 'verifying_coverage', ...REFINEMENT_REVIEW_DELIVERY,
        nextStep: 'End this turn. When the verification result arrives, report it and stop. Do not ask for confirmation or merge.' };
    });
    const done = pending.then(({ coverageTaskId }) => settleCoverage(coverageTaskId, scope, owner, run, controller.signal))
      .finally(() => coverageJobs.delete(key));
    coverageJobs.set(key, { stamp, pending, controller, done });
    done.catch(err => sdk.logger?.warn?.('Coverage task settlement failed', { code: code(err) }));
    return pending;
  }

  async function refinement(args, ctx) {
    check(object(args) && typeof args.action === 'string', 'INVALID_INPUT');
    const { action } = args;
    const p = get(args.projectId);
    const projectId = p.meta.projectId;
    const planAction = ['plan_save', 'plan_get', 'plan_start'].includes(action);
    let actorRole;
    let boundBranchId = null;
    const refinerCandidate = await findRefinerBinding(ctx, projectId);
    if (refinerCandidate && refinerCandidate.projectId === projectId) {
      const bound = await authorizeRefinerBinding(refinerCandidate, ctx);
      actorRole = 'refiner';
      boundBranchId = bound.branchId;
    } else {
      actorRole = await authorize(p, ctx, false, undefined, { readOnly: planAction });
    }
    live(p);

    if (planAction) {
      check(actorRole === 'creator', actorRole === 'refiner' ? 'REFINER_TOOL_DENIED' : 'PROJECT_OWNER_DENIED');
      if (action === 'plan_get') return proofRefinement.getPlan({ projectId, planId: args.planId });
      ready(p); assertNotSuperseded(p);
      const sameProject = paperCreatorGuard(p, ctx, 'PROJECT_RECOVERY_CHANGED');
      if (action === 'plan_save') {
        const { workspaceGeneration } = normalizeProjectLineage(p.meta, { projectId });
        return proofRefinement.savePlan({ ...args, projectId, workspaceGeneration }, sameProject);
      }
      const plan = await proofRefinement.getPlan({ projectId, planId: args.planId });
      sameProject();
      const { branch, task, ...receipt } = await startRefinement({
        projectId, baseArtifactId: plan.baseArtifactId, branchName: plan.name, objective: plan.objective,
        taskType: plan.type, workerTask: plan.workerTask, constraints: plan.constraints, taskBudget: plan.taskBudget,
        idempotencyKey: plan.planId,
      }, ctx, plan);
      return { ...receipt, planId: plan.planId, contentHash: plan.contentHash };
    }

    const READ_ACTIONS = ['branch_list', 'branch_get', 'task_list', 'task_get', 'context_layer'];
    const REFINER_ONLY_ACTIONS = [
      'branch_create', 'task_create', 'task_transition',
      'import_facts', 'branch_memory_add', 'run_worker',
      'prepare_review', 'report_error',
    ];
    if (!READ_ACTIONS.includes(action)) {
      assertNotSuperseded(p);
    }
    if (REFINER_ONLY_ACTIONS.includes(action) && actorRole !== 'refiner') {
      throw failure('REFINEMENT_ORCHESTRATOR_ONLY');
    }
    if (actorRole === 'refiner') {
      check(action !== 'branch_create' && action !== 'resolve_error', 'REFINER_TOOL_DENIED');
      if (typeof args.branchId === 'string' && args.branchId.length > 0) {
        check(args.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
    }
    if (action === 'branch_create') {
      return await proofRefinement.createBranch({
        projectId,
        baseArtifactId: args.baseArtifactId,
        name: args.name,
        objective: args.objective,
        orchestratorRole: actorRole === 'main' ? 'main' : 'refiner',
        idempotencyKey: args.idempotencyKey ?? null,
        createdBy: actorRole,
      });
    }
    if (action === 'branch_list') {
      if (actorRole === 'refiner') {
        const single = await proofRefinement.getBranch({ projectId, branchId: boundBranchId });
        return {
          projectId,
          activeTaskId: null,
          branches: [single.branch],
          total: 1,
          hasMore: false,
          nextCursor: null,
        };
      }
      return await proofRefinement.listBranches({
        projectId,
        query: args.query ?? null,
        fields: args.fields ?? null,
        limit: args.limit ?? null,
        cursor: args.cursor ?? null,
      });
    }
    if (action === 'branch_get') {
      return await proofRefinement.getBranch({ projectId, branchId: args.branchId });
    }
    if (action === 'import_facts') {
      return await proofRefinement.importProjectFacts({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId ?? null,
        factIds: args.factIds,
        reason: args.reason ?? null,
        importedBy: actorRole,
      });
    }
    if (action === 'task_create') {
      return await proofRefinement.createTask({
        projectId,
        branchId: args.branchId,
        type: args.type,
        objective: args.objective,
        scope: args.constraints ?? {},
        budget: args.taskBudget ?? {},
        idempotencyKey: args.idempotencyKey ?? null,
        createdBy: actorRole,
      });
    }
    if (action === 'task_list') {
      return await proofRefinement.listTasks({
        projectId,
        branchId: actorRole === 'refiner' ? boundBranchId : (args.branchId ?? null),
        status: args.status ?? null,
        query: args.query ?? null,
        fields: args.fields ?? null,
        limit: args.limit ?? null,
        cursor: args.cursor ?? null,
      });
    }
    if (action === 'task_get') {
      const taskRes = await proofRefinement.getTask({ projectId, taskId: args.taskId });
      if (actorRole === 'refiner') {
        check(taskRes.task.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
      // Project the same occupancy used for admission, without writing task state.
      const { active, pending } = await refinementWorkerActivity(p, taskRes.task, { readOnly: true });
      setRefinementWorkerRuns(taskRes.task, active);
      if (pending.length) taskRes.task.pendingWorkerIds = pending;
      return taskRes;
    }
    if (action === 'task_transition') {
      // The refiner cannot publish a proof via a task transition.
      check(args.toStatus !== 'merged' && args.toStatus !== 'saved_alternative', 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL');
      if (actorRole === 'refiner') {
        const taskRes = await proofRefinement.getTask({ projectId, taskId: args.taskId });
        check(taskRes.task.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
      return await proofRefinement.transitionTask({
        projectId,
        taskId: args.taskId,
        toStatus: args.toStatus,
        reason: args.reason ?? null,
        actor: actorRole,
        handoff: args.handoff,
      });
    }
    if (action === 'context_layer') {
      return await proofRefinement.readContextLayer({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId ?? null,
        level: args.layer ?? 'L0',
        query: args.query ?? null,
        limit: args.limit ?? 10,
        searchKind: args.searchKind ?? 'facts',
      });
    }
    if (action === 'branch_memory_add') {
      return await proofRefinement.appendBranchMemory({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId ?? null,
        kind: args.kind,
        claim: args.claim,
        detail: args.detail ?? '',
        author: actorRole,
      });
    }
    if (action === 'run_worker') {
      const taskInfo = await proofRefinement.getTask({ projectId, taskId: args.taskId });
      check(taskInfo.task.branchId === args.branchId, 'REFINEMENT_INVALID_INPUT');
      const liveState = await resolveProofProjectState(projectId);
      check(liveState.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');
      // A2 fix: DO NOT transition task to 'running' before historical/worker admission checks pass!
      // Otherwise a rejected launch (e.g. PROJECT_HISTORY_UNCONFIRMED / PROJECT_WORKER_UNSETTLED)
      // leaves a phantom running task without any worker occupying the concurrency slot.
      // Allow launching from 'review_ready' too so Refiner can seamlessly iterate on user feedback.
      check(['ready', 'paused', 'running', 'review_ready'].includes(taskInfo.task.status), 'REFINEMENT_INVALID_TRANSITION');
      const worker = workerFor(p, { workerId: args.workerId });
      const assertRefinementAdmission = () => {
        live(p);
        const peeked = goals?.peekState(projectId);
        check(!peeked || peeked.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');
        return true;
      };
      const l0 = await proofRefinement.readContextLayer({ projectId, branchId: args.branchId, taskId: args.taskId, level: 'L0' });
      const l1 = await proofRefinement.readContextLayer({ projectId, branchId: args.branchId, taskId: args.taskId, level: 'L1' });
      const preferredMethods = Array.isArray(l0.scope?.preferredMethods) ? l0.scope.preferredMethods : [];
      const excludedMethods = Array.isArray(l0.scope?.excludedMethods) ? l0.scope.excludedMethods : [];
      const scopedTaskBody = [
        `# Proof Refinement Assignment (${taskInfo.branch.branchId} / ${taskInfo.task.taskId})`,
        '',
        '## Isolation Contract (Hard-Enforced by Core)',
        '- Mode: **Proof Refinement** (isolated from original Goal beats, original Global Memory, and out-of-closure facts).',
        `- Allowed closure facts: ${taskInfo.effectiveScope.allowedFactIds.length} verified facts.`,
        `- Forbidden facts (direct & transitive): ${taskInfo.effectiveScope.forbiddenFactIds.length ? taskInfo.effectiveScope.forbiddenFactIds.join(', ') : '(none)'}.`,
        ...(preferredMethods.length ? [`- Preferred methods: ${preferredMethods.join(', ')}.`] : []),
        ...(excludedMethods.length ? [`- Excluded methods: ${excludedMethods.join(', ')}.`] : []),
        '- Text-only mathematics. Submit every new lemma/proof through `fact_submit` (independent Verifier gate).',
        '',
        '## L0 Objective & Target',
        `- Branch: ${taskInfo.branch.name} — ${taskInfo.branch.objective}`,
        `- Target Statement: ${l0.targetStatement}`,
        `- Task (${taskInfo.task.type}): ${taskInfo.task.objective}`,
        '',
        '## L1 Local Interface (Statements Only)',
        ...(Array.isArray(l1.targetFacts) && l1.targetFacts.length
          ? l1.targetFacts.map(n => `- Target [${n.factId}]: ${n.statement}`)
          : ['- (See allowed closure via fact_graph_map / fact_get)']),
        ...(Array.isArray(l1.directPredecessors) && l1.directPredecessors.length
          ? l1.directPredecessors.map(n => `- Predecessor [${n.factId}]${n.forbidden ? ' (FORBIDDEN)' : ''}: ${n.statement || '(missing)'}`)
          : []),
        '',
        '## Specific Worker Instructions',
        args.workerTask,
      ].join('\n');
      text(scopedTaskBody);

      const refinementScopeBase = {
        branchId: taskInfo.branch.branchId,
        taskId: taskInfo.task.taskId,
        allowedFactIds: [...taskInfo.effectiveScope.allowedFactIds],
        forbiddenFactIds: [...taskInfo.effectiveScope.forbiddenFactIds],
      };
      const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);

      return await idempotency.execute({
        scope: `refinement:run_worker:${projectId}:${taskInfo.task.taskId}`,
        key: idempotencyKey,
        payload: {
          projectId,
          branchId: taskInfo.branch.branchId,
          taskId: taskInfo.task.taskId,
          workerId: worker.workerId,
          workerTask: args.workerTask,
          timeoutSeconds: args.timeoutSeconds ?? null,
          model: args.model ?? null,
          thinkingLevel: args.thinkingLevel ?? null,
        },
        metadata: {
          priorRunIds: Array.isArray(worker.runs) ? [...worker.runs] : [],
        },
        reconcile: async (intent) => {
          // Only this slot's journal proves a replay, not the task's active list.
          const ownedRunId = worker.runs.findLast(rid => {
            const owner = worker.runOwnership?.[rid];
            return ownsRefinement(owner, taskInfo.task) && owner.idempotencyKey === intent.key;
          });
          if (!ownedRunId) {
            check(!pendingRefinement(worker.start, taskInfo.task) || worker.start.ownership.idempotencyKey !== intent.key,
              'PROJECT_WORKER_UNSETTLED');
            return null;
          }
          const status = await refinementRunStatus(p, worker, ownedRunId);
          if (worker.lastRun === ownedRunId && (status ? jobUnsettled(status) : worker.start.state !== 'settled')) {
            await proofRefinement.attachWorkerRun({ projectId, taskId: args.taskId, workerId: worker.workerId, runId: ownedRunId });
          }
          const runSummary = status ?? { runId: ownedRunId, workerId: worker.workerId, state: 'unknown' };
          return {
            projectId,
            branchId: taskInfo.branch.branchId,
            taskId: taskInfo.task.taskId,
            workerId: worker.workerId,
            run: runSummary,
            refinementScope: refinementScopeBase,
            originalGoalUntouched: true,
          };
        },
        run: async () => control(p, async () => {
          const assertDispatch = () => assertWorkerEnabled(p, worker);
          assertRefinementAdmission(); assertDispatch();
          await prepareWorkerAdmission(p, assertRefinementAdmission);
          assertRefinementAdmission();
          const previous = await refreshWorker(p, worker);
          check(!['pending', 'unknown'].includes(worker.start.state) && (!previous || !jobUnsettled(previous)), 'PROJECT_WORKER_UNSETTLED');
          const requested = Object.fromEntries(['model', 'thinkingLevel'].filter(k => Object.hasOwn(args, k) && args[k] !== undefined).map(k => [k, args[k]]));
          let dispatch = {};
          if (Object.keys(requested).length) {
            check(typeof research.validateWorkerDispatch === 'function', 'DEPENDENCY_MISSING');
            dispatch = await research.validateWorkerDispatch(requested);
          }
          // A refinement run owns its brief. TASK.md and the subgoal receipt belong to Main.
          let transitionedToRunning = false;
          const { task } = await proofRefinement.getTask({ projectId, taskId: args.taskId });
          const { active, pending, settled } = await refinementWorkerActivity(p, task);
          check(active.length + pending.length < task.budget.maxWorkers, 'REFINEMENT_WORKER_BUDGET_BUSY');
          for (const { workerId, runId, state } of settled) {
            await proofRefinement.recordWorkerExit({ projectId, taskId: task.taskId, workerId, runId, state });
          }
          for (const run of active) {
            if (!task.activeWorkerRuns.includes(run)) await proofRefinement.attachWorkerRun({ projectId, taskId: task.taskId, ...run });
          }
          assertRefinementAdmission(); assertDispatch();
          if (['ready', 'paused', 'review_ready'].includes(task.status)) {
            await proofRefinement.transitionTask({
              projectId,
              taskId: args.taskId,
              toStatus: 'running',
              reason: 'Launching scoped refinement worker',
              actor: actorRole,
            });
            transitionedToRunning = true;
          } else {
            check(task.status === 'running', 'REFINEMENT_INVALID_TRANSITION');
          }
          const basePolicy = projectWorkerPolicy(p.meta);
          const taskMaxRounds = task.budget.maxRounds;
          const workerPolicy = basePolicy
            ? { ...basePolicy, ...(Number.isInteger(taskMaxRounds) && taskMaxRounds > 0 ? { maxRounds: taskMaxRounds } : {}) }
            : undefined;
          const refinementScope = { ...refinementScopeBase };
          const priorStart = copy(worker.start);
          worker.stopRequested = false;
          worker.stopForce = false;
          const ownership = { kind: 'refinement', branchId: task.branchId, taskId: task.taskId, idempotencyKey: idempotencyKey || null };
          worker.start = { state: 'pending', runId: null, ownership };
          await save(p);
          function rememberRun(runId) {
            contextId(runId);
            workerRunsStartedHere.set(worker, runId);
            worker.lastRun = runId;
            if (!worker.runs.includes(runId)) worker.runs.push(runId);
            worker.runOwnership = object(worker.runOwnership) ? worker.runOwnership : {};
            worker.runOwnership[runId] = ownership;
          }
          // Keep processing a late Host receipt even if the caller times out.
          const startRun = async () => {
            const result = await research.startWorkerRun(
              {
                projectId,
                workerId: worker.workerId,
                ...dispatch,
                ...(workerPolicy ? { workerPolicy } : {}),
                ...(args.timeoutSeconds === undefined ? {} : { timeoutSeconds: args.timeoutSeconds }),
              },
              ctx,
              {
                assertAdmission: assertRefinementAdmission, assertDispatch,
                displayTitle: `Refinement · ${taskInfo.branch.name}`,
                taskPreview: taskInfo.task.objective,
                ...(typeof worker.label === 'string' && worker.label ? { workerLabel: worker.label } : {}),
                refinementScope, refinementTask: scopedTaskBody,
              },
            );
            const status = jobStatus(p, worker, result, result?.runId);
            rememberRun(status.runId);
            worker.start = { state: jobUnsettled(status) ? 'started' : 'settled', runId: status.runId };
            worker.status = status;
            const stopVersion = workerStopVersion.get(worker);
            await save(p);
            return await deliverWorkerStop(p, worker, status.runId, stopVersion) ?? status;
          };
          const onStartError = async launchErr => {
            const runId = launchErr?.runId || worker.start.runId;
            const refused = !runId && (START_REJECTIONS.has(launchErr?.code) || research.isWorkerAdmissionRejection?.(launchErr) === true);
            const failedWake = failedWakeByStart.get(worker.start);
            if (refused) {
              worker.start = { ...priorStart, error: code(launchErr) };
            } else {
              if (runId) rememberRun(runId);
              worker.start = { state: 'unknown', runId, ownership, error: code(launchErr) };
            }
            const stopVersion = workerStopVersion.get(worker);
            await save(p).catch(() => {});
            if (runId) await deliverWorkerStop(p, worker, runId, stopVersion);
            // Only a definite refusal can release a failed continue's slot.
            if (refused && (failedWake || transitionedToRunning)) {
              await proofRefinement.transitionTask({
                projectId,
                taskId: args.taskId,
                toStatus: 'paused',
                reason: `Worker launch aborted (${code(launchErr)}) before run started`,
                actor: actorRole,
              }, failedWake).catch(() => {});
            }
            throw launchErr;
          };
          const runResult = await bounded(track(p, startRun().catch(onStartError).then(async result => {
            const ref = { projectId, taskId: task.taskId, workerId: worker.workerId, runId: result.runId };
            if (typeof onAfterRefinementWorkerLaunch === 'function') {
              await onAfterRefinementWorkerLaunch({ ...ref, branchId: task.branchId });
            }
            if (jobUnsettled(result)) await proofRefinement.attachWorkerRun(ref);
            return result;
          })));
          return {
            projectId,
            branchId: taskInfo.branch.branchId,
            taskId: taskInfo.task.taskId,
            workerId: worker.workerId,
            run: copy(runResult),
            refinementScope,
            originalGoalUntouched: true,
          };
        }, worker.workerId),
      });
    }
    if (action === 'prepare_review') {
      const prepared = await proofRefinement.prepareCandidateReview({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId,
        candidateRootFactIds: args.factIds,
        scheduleCoverage: (run, stamp) => scheduleCoverage({ projectId, branchId: args.branchId, taskId: args.taskId },
          { sessionId: refinerCandidate.leadSession.sessionId, sessionPath: ctx.sessionPath }, ctx.callToken, run, stamp),
        concludingFactId: args.concludingFactId ?? null,
        targetStatement: args.targetStatement ?? null,
        replacementMap: args.replacementMap ?? [],
        commentary: args.commentary ?? null,
        title: args.name ?? null,
        description: args.reason ?? null,
        actor: actorRole,
      });
      return prepared.pending ? prepared : { ...prepared, ...REFINEMENT_REVIEW_DELIVERY };
    }
    if (action === 'report_error') {
      return await proofRefinement.reportOriginalProofError({
        projectId,
        branchId: args.branchId,
        factIds: args.factIds,
        reason: args.reason,
        evidence: args.detail ?? '',
        actor: actorRole,
      });
    }
    if (action === 'resolve_error') {
      // Revocation via this tool requires an external decision.
      if (args.outcome === 'confirmed_error') {
        check(actorRole === 'creator', 'PROJECT_OWNER_DENIED');
      }
      return await proofRefinement.resolveOriginalProofError({
        projectId,
        branchId: args.branchId,
        outcome: args.outcome,
        reason: args.reason ?? null,
        confirmRevoke: args.confirmRevoke === true,
        actor: actorRole === 'creator' ? await callerLabel(sdk, ctx) : actorRole,
      });
    }
    if (action === 'stop_worker') {
      const taskInfo = await proofRefinement.getTask({ projectId, taskId: args.taskId });
      if (actorRole === 'refiner') {
        check(taskInfo.task.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
      const { active, pending } = await refinementWorkerActivity(p, taskInfo.task);
      check(args.runId != null || active.length + pending.length <= 1, 'REFINEMENT_WORKER_RUN_ID_REQUIRED');
      const targetRunId = args.runId ?? active[0]?.runId;
      check(targetRunId, 'REFINEMENT_NO_ACTIVE_WORKER');
      const target = active.find(run => run.runId === targetRunId);
      check(target && (args.workerId == null || target.workerId === args.workerId), 'REFINEMENT_WORKER_MISMATCH');
      const worker = workerFor(p, target);
      check(worker.lastRun === targetRunId && worker.start.runId === targetRunId && worker.runs.includes(targetRunId)
        && ownsRefinement(worker.runOwnership?.[targetRunId], taskInfo.task), 'REFINEMENT_WORKER_MISMATCH');
      const stopRes = await refreshWorker(p, worker, true, { force: args.force === true });
      if (!jobUnsettled(stopRes)) {
        await proofRefinement.recordWorkerExit({ projectId, taskId: args.taskId, state: stopRes.state, runId: targetRunId, workerId: worker.workerId });
      }
      return {
        projectId,
        taskId: args.taskId,
        runId: targetRunId,
        workerStop: copy(stopRes),
        originalGoalUntouched: true,
      };
    }
    throw failure('INVALID_INPUT');
  }

  async function isAnyWorkerBusy(p) {
    if (p.coreBusy || hasRecord(p.records, coreUnsettled)) return true;
    for (const w of workersOf(p.meta)) {
      if (['pending', 'unknown'].includes(w.start?.state)) return true;
      if (w.lastRun) {
        let st = w.status;
        if (!st || jobUnsettled(st) || w.start?.state === 'started') {
          try {
            st = await refreshWorker(p, w);
          } catch {
            return true;
          }
        }
        if (!st || jobUnsettled(st)) return true;
      }
      if (!['idle', 'settled'].includes(w.start?.state)) return true;
    }
    return false;
  }

  async function assertSourceArtifactClosureLiveOnDisk(sourceProjectId, artifact) {
    const fgRoot = path.join(dataDir, 'context', 'projects', sourceProjectId, 'shared', 'fact_graph');
    const factsDir = path.join(fgRoot, 'facts');
    const prunedDir = path.join(fgRoot, '_pruned');
    const revokedDir = path.join(fgRoot, '_revoked');
    try {
      const st = await fsPromises.stat(factsDir);
      if (!st.isDirectory()) throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
    } catch (err) {
      if (err?.code === 'ENOENT') throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
      throw err;
    }
    let invalidatedSeeds = null;
    try {
      const rawSeeds = JSON.parse(await fsPromises.readFile(path.join(fgRoot, 'seeds.json'), 'utf8'));
      if (object(rawSeeds?.invalidated)) invalidatedSeeds = rawSeeds.invalidated;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw failure('FORK_ARTIFACT_INVALID');
    }
    const closureIds = Array.isArray(artifact?.proofManifest?.closureFactIds) && artifact.proofManifest.closureFactIds.length > 0
      ? artifact.proofManifest.closureFactIds
      : (Array.isArray(artifact?.facts) ? artifact.facts.map((f) => f.factId) : []);
    check(closureIds.length > 0, 'FORK_ARTIFACT_INVALID');
    const digests = object(artifact?.proofManifest?.factDigests) ? artifact.proofManifest.factDigests : {};
    for (const fid of closureIds) {
      if (invalidatedSeeds && Object.hasOwn(invalidatedSeeds, fid)) {
        throw failure('FORK_ARTIFACT_INVALID');
      }
      const factFile = path.join(factsDir, `${fid}.md`);
      const prunedFile = path.join(prunedDir, `${fid}.md`);
      const revFile = path.join(revokedDir, `${fid}.md`);
      let rawBytes;
      try {
        rawBytes = await fsPromises.readFile(factFile);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          try {
            rawBytes = await fsPromises.readFile(prunedFile);
          } catch (pruneErr) {
            if (pruneErr?.code === 'ENOENT') {
              try { await fsPromises.access(revFile); } catch { /* missing either way -> invalid */ }
              throw failure('FORK_ARTIFACT_INVALID');
            }
            throw pruneErr;
          }
        } else {
          throw err;
        }
      }
      if (typeof digests[fid] === 'string' && SHA256.test(digests[fid])) {
        const liveSha = createHash('sha256').update(rawBytes).digest('hex');
        if (liveSha !== digests[fid]) throw failure('FORK_ARTIFACT_INVALID');
      }
    }
    const upstream = await evaluateUpstreamSeedProvenance(dataDir, sourceProjectId, closureIds);
    if (upstream.status === 'invalid') throw failure('FORK_ARTIFACT_INVALID');
    if (upstream.status === 'source_unavailable') throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
  }

  async function assertSourceStationaryForSuccession(source) {
    const sourceId = source.meta.projectId;
    const sourceLineage = normalizeProjectLineage(source.meta, { projectId: sourceId });
    check(sourceLineage.projectKind === 'primary', 'PROJECT_SUCCESSION_SUBPROJECT_FORBIDDEN');
    check(sourceLineage.lifecycle !== 'superseded' && sourceLineage.lifecycle !== 'staging',
      'PROJECT_ALREADY_SUPERSEDED');
    const existingLineage = await lineages.read(sourceLineage.goalLineageId);
    if (existingLineage) {
      check(existingLineage.activeProjectId === sourceId, 'PROJECT_LINEAGE_CONFLICT');
    }
    const peekedGoal = goals?.peekState(sourceId)?.state ?? null;
    const resolvedState = await resolveProofProjectState(sourceId);
    check(peekedGoal !== 'active' && resolvedState.state !== 'active', 'PROJECT_SUCCESSION_GOAL_ACTIVE');
    check(!(await isAnyWorkerBusy(source)), 'PROJECT_SUCCESSION_SOURCE_BUSY');
    const tasksRes = await proofRefinement.listTasks({ projectId: sourceId });
    const activeRefTask = (tasksRes?.tasks || []).find((t) => ['running', 'validating'].includes(t.status));
    check(!activeRefTask, 'PROJECT_SUCCESSION_REFINEMENT_ACTIVE');
    return sourceLineage;
  }

  function buildForkProblemText({ mode, baseProblem, newProblem, sourceProjectId, artifact }) {
    const body = typeof newProblem === 'string' && newProblem.trim()
      ? newProblem.trim()
      : (typeof baseProblem === 'string' && baseProblem.trim() ? baseProblem.trim() : artifact.targetStatement);
    const header = mode === 'supersede_goal'
      ? `Succession Workspace (same Goal, clean DAG closure from ${sourceProjectId} / ${artifact.artifactId})`
      : `Derived Research Goal (seeded from ${sourceProjectId} / ${artifact.artifactId})`;
    return [
      body,
      '',
      '---',
      `<!-- ${header} -->`,
      `Seeded Proof Artifact: \`${artifact.artifactId}\` (source \`${sourceProjectId}\`, hash \`${artifact.contentHash.slice(0, 12)}\`, ${artifact.facts.length} verified closure facts mounted as read-only DAG seeds).`,
      'Read `./SEED_PROVENANCE.json` for exact seed provenance. All mounted seed facts and their intermediate lemmas may be cited directly as verified predecessors.',
    ].join('\n');
  }

  async function forkFromProof(input, ctx) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, [
      'sourceProjectId', 'sourceArtifactId', 'sourceBranchId', 'seedRootFactIds',
      'snapshotTitle', 'snapshotTargetStatement',
      'mode', 'title', 'newProblem', 'workers', 'workerLabels', 'workerPolicy',
      'startGoal', 'confirmSupersede', 'idempotencyKey',
    ], ['sourceProjectId', 'mode']);

    const sourceProjectId = contextId(input.sourceProjectId);
    const mode = input.mode;
    check(mode === 'supersede_goal' || mode === 'derive_new_goal', 'PROJECT_INVALID_INPUT');
    if (mode === 'supersede_goal') {
      check(input.confirmSupersede === true, 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED');
    }

    const hasArtifact = typeof input.sourceArtifactId === 'string' && input.sourceArtifactId.length > 0;
    const hasBranch = typeof input.sourceBranchId === 'string' && input.sourceBranchId.length > 0;
    check(hasArtifact !== hasBranch, 'PROJECT_INVALID_INPUT');
    if (hasArtifact) {
      check(/^pa-[a-z0-9][a-z0-9-]{0,63}$/.test(input.sourceArtifactId), 'PROJECT_INVALID_INPUT');
      check(input.seedRootFactIds === undefined || input.seedRootFactIds === null, 'PROJECT_INVALID_INPUT');
    } else {
      check(/^rb-[a-z0-9][a-z0-9-]{0,63}$/.test(input.sourceBranchId), 'PROJECT_INVALID_INPUT');
      check(Array.isArray(input.seedRootFactIds) && input.seedRootFactIds.length >= 1
        && input.seedRootFactIds.length <= 64
        && input.seedRootFactIds.every((fid) => typeof fid === 'string' && FACT_ID.test(fid))
        && new Set(input.seedRootFactIds).size === input.seedRootFactIds.length,
      'PROJECT_INVALID_INPUT');
    }

    if (mode === 'derive_new_goal') {
      text(input.newProblem);
    } else if (input.newProblem !== undefined && input.newProblem !== null) {
      text(input.newProblem);
    }
    if (input.title !== undefined && input.title !== null) text(input.title, 160);
    if (input.snapshotTitle !== undefined && input.snapshotTitle !== null) text(input.snapshotTitle, 160);
    if (input.snapshotTargetStatement !== undefined && input.snapshotTargetStatement !== null) text(input.snapshotTargetStatement, 32768);
    if (input.startGoal !== undefined) check(typeof input.startGoal === 'boolean', 'PROJECT_INVALID_INPUT');
    const startGoal = input.startGoal === undefined ? false : input.startGoal;

    const source = get(sourceProjectId);
    live(source);
    check(await authorize(source, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    const sourceLineage = normalizeProjectLineage(source.meta, { projectId: sourceProjectId });
    check(sourceLineage.projectKind === 'primary', 'PROJECT_SUCCESSION_SUBPROJECT_FORBIDDEN');

    const inferredWorkers = !Object.hasOwn(input, 'workers') && Array.isArray(input.workerLabels) && input.workerLabels.length > 0
      ? input.workerLabels.length
      : (workersOf(source.meta).length || DEFAULT_PROJECT_WORKERS);
    const workers = Object.hasOwn(input, 'workers') ? input.workers : inferredWorkers;
    check(isProjectWorkerCount(workers), 'PROJECT_INVALID_INPUT');
    let workerLabelsMap = {};
    if (Object.hasOwn(input, 'workerLabels') && input.workerLabels !== null) {
      try { workerLabelsMap = normalizeWorkerLabelsInput(input.workerLabels, workers); }
      catch { throw failure('PROJECT_INVALID_INPUT'); }
    }
    const basePolicy = projectWorkerPolicy(source.meta) ?? normalizeResearchWorkerPolicy({});
    const workerPolicy = Object.hasOwn(input, 'workerPolicy') && input.workerPolicy !== null
      ? normalizeResearchWorkerPolicy(input.workerPolicy)
      : normalizeResearchWorkerPolicy(basePolicy);

    const idemKey = normalizeIdempotencyKey(input.idempotencyKey);
    const plannedProjectId = `project-${randomUUID()}`;
    const goalLineageId = mode === 'supersede_goal' ? sourceLineage.goalLineageId : plannedProjectId;

    return idempotency.execute({
      scope: `project:fork:${sourceProjectId}`,
      key: idemKey,
      payload: {
        sourceProjectId,
        mode,
        sourceArtifactId: hasArtifact ? input.sourceArtifactId : null,
        sourceBranchId: hasBranch ? input.sourceBranchId : null,
        seedRootFactIds: hasBranch ? [...input.seedRootFactIds] : null,
        snapshotTitle: hasBranch ? (input.snapshotTitle ?? null) : null,
        snapshotTargetStatement: hasBranch ? (input.snapshotTargetStatement ?? null) : null,
        title: input.title ?? null,
        newProblem: input.newProblem ?? null,
        workers,
        workerLabels: workerLabelsMap,
        workerPolicy,
        startGoal,
      },
      metadata: {
        plannedProjectId,
        goalLineageId,
        mode,
        sourceProjectId,
      },
      reconcile: async (intent) => {
        const prevPlannedId = intent?.metadata?.plannedProjectId;
        const prevLineageId = intent?.metadata?.goalLineageId;
        if (!prevPlannedId) return null;
        if (mode === 'supersede_goal' && prevLineageId) {
          const rec = await lineages.read(prevLineageId);
          // R1 fix: ANY generation already committed in lineage.generations (active, superseded, OR rolled_back)
          // means the original request ALREADY succeeded! NEVER delete an archived/rolled_back generation or re-run!
          const committedGen = rec?.generations?.find((g) => g.projectId === prevPlannedId) || null;
          if (committedGen) {
            const adopted = projects.get(prevPlannedId);
            const adoptedLineage = adopted ? normalizeProjectLineage(adopted.meta, { projectId: prevPlannedId }) : null;
            const df = adoptedLineage?.derivedFrom ?? null;
            return {
              mode,
              projectId: prevPlannedId,
              sourceProjectId,
              sourceArtifactId: df?.sourceArtifactId ?? committedGen.sourceArtifactId ?? null,
              sourceContentHash: df?.sourceContentHash ?? committedGen.sourceContentHash ?? null,
              goalLineageId: prevLineageId,
              workspaceGeneration: committedGen.workspaceGeneration,
              supersedesProjectId: committedGen.supersedesProjectId ?? sourceProjectId,
              snapshotCreatedFromBranch: hasBranch,
              mountedSeedCount: adopted?.meta?.seedSummary?.mountedCount ?? null,
              mountedEdgeCount: adopted?.meta?.seedSummary?.edgeCount ?? null,
              ...(committedGen.status !== 'active' ? { generationStatus: committedGen.status } : {}),
            };
          }
          // Only clean up strictly uncommitted staging leftovers (never delete any non-staging project on disk!).
          const maybeStaged = projects.get(prevPlannedId);
          if (maybeStaged && maybeStaged.meta?.lifecycle !== 'staging') {
            return null;
          }
          await lineages.abortStaging({ goalLineageId: prevLineageId, stagedProjectId: prevPlannedId }).catch(() => {});
          projects.delete(prevPlannedId);
          await fsPromises.rm(path.join(dataDir, 'research', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
          await fsPromises.rm(path.join(dataDir, 'context', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
          return null;
        }
        const existingDerived = projects.get(prevPlannedId);
        if (existingDerived && existingDerived.meta?.state === 'ready'
            && existingDerived.meta?.lifecycle !== 'staging'
            && Number.isInteger(existingDerived.meta?.seedSummary?.mountedCount)) {
          const dLineage = normalizeProjectLineage(existingDerived.meta, { projectId: prevPlannedId });
          const df = dLineage.derivedFrom;
          return {
            mode,
            projectId: prevPlannedId,
            sourceProjectId,
            sourceArtifactId: df?.sourceArtifactId ?? null,
            sourceContentHash: df?.sourceContentHash ?? null,
            goalLineageId: dLineage.goalLineageId,
            workspaceGeneration: dLineage.workspaceGeneration,
            supersedesProjectId: null,
            snapshotCreatedFromBranch: hasBranch,
            mountedSeedCount: existingDerived.meta.seedSummary?.mountedCount ?? null,
            mountedEdgeCount: existingDerived.meta.seedSummary?.edgeCount ?? null,
          };
        }
        if (!existingDerived || existingDerived.meta?.lifecycle === 'staging') {
          projects.delete(prevPlannedId);
          await fsPromises.rm(path.join(dataDir, 'research', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
          await fsPromises.rm(path.join(dataDir, 'context', 'projects', prevPlannedId), { recursive: true, force: true }).catch(() => {});
        }
        return null;
      },
      run: async (intent) => {
        const newProjectId = intent?.metadata?.plannedProjectId || plannedProjectId;
        const resolvedLineageId = mode === 'supersede_goal' ? sourceLineage.goalLineageId : newProjectId;

        // 1. Stationary gate BEFORE any snapshot or staging write for supersede_goal.
        if (mode === 'supersede_goal') {
          await assertSourceStationaryForSuccession(source);
        }

        // 2. Unified single-channel entry: branch forks MUST materialize an immutable snapshot Proof Artifact first (setCanonical: false).
        let resolvedArtifactId = hasArtifact ? input.sourceArtifactId : null;
        let snapshotCreatedFromBranch = false;
        if (hasBranch) {
          assertNotSuperseded(source);
          const branchInfo = await proofRefinement.getBranch({ projectId: sourceProjectId, branchId: input.sourceBranchId });
          const br = branchInfo.branch;
          const allowedBranchFacts = new Set([
            ...(br.baseClosureFactIds || []),
            ...(br.importedFactIds || []),
            ...(br.newFactIds || []),
          ]);
          for (const fid of input.seedRootFactIds) {
            check(allowedBranchFacts.has(fid), 'FORK_BRANCH_FACT_OUT_OF_SCOPE');
          }
          const snapTarget = typeof input.snapshotTargetStatement === 'string' && input.snapshotTargetStatement.trim()
            ? input.snapshotTargetStatement.trim()
            : `Verified closure snapshot from refinement branch ${input.sourceBranchId} (roots: ${input.seedRootFactIds.join(', ')})`;
          const snapTitle = typeof input.snapshotTitle === 'string' && input.snapshotTitle.trim()
            ? input.snapshotTitle.trim()
            : `Branch ${input.sourceBranchId} Snapshot`;
          const snap = await proofArtifacts.extract({
            projectId: sourceProjectId,
            rootFactIds: input.seedRootFactIds,
            artifactKind: 'independent_result',
            targetStatement: snapTarget,
            title: snapTitle,
            setCanonical: false,
            createdBy: 'fork_branch_snapshot',
          });
          resolvedArtifactId = snap.artifact.artifactId;
          snapshotCreatedFromBranch = true;
        }

        // 3. Real-time dynamic currentValidity.status === 'valid' gate (NEVER trust validationSnapshot alone).
        const artRes = await proofArtifacts.get({
          projectId: sourceProjectId,
          artifactId: resolvedArtifactId,
          refreshValidity: true,
        });
        const artifact = artRes.artifact;
        const validityStatus = artifact?.currentValidity?.status;
        if (validityStatus === 'source_unavailable') {
          throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
        }
        check(validityStatus === 'valid', 'FORK_ARTIFACT_INVALID');
        check(Array.isArray(artifact.facts) && artifact.facts.length >= 1
          && Array.isArray(artifact.rootFactIds) && artifact.rootFactIds.length >= 1
          && typeof artifact.contentHash === 'string' && SHA256.test(artifact.contentHash),
        'FORK_ARTIFACT_INVALID');

        // 4. Read source problem & operatorProfile (read-only; never mutates source).
        let sourceProblem = '';
        let sourceOperatorProfile = 'Hana Math project.';
        try {
          const srcInput = await store.readJson(location(source, 'input.json'));
          if (typeof srcInput?.problem === 'string') sourceProblem = srcInput.problem;
          if (typeof srcInput?.operatorProfile === 'string' && srcInput.operatorProfile.trim()) {
            sourceOperatorProfile = srcInput.operatorProfile;
          }
        } catch { /* fallback */ }

        const createdAtIso = new Date().toISOString();
        let nextWorkspaceGeneration = 1;
        if (mode === 'supersede_goal') {
          const stagedLineage = await lineages.beginStaging({
            goalLineageId: resolvedLineageId,
            currentActiveProjectId: sourceProjectId,
            currentWorkspaceGeneration: sourceLineage.workspaceGeneration,
            stagedProjectId: newProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
          });
          nextWorkspaceGeneration = stagedLineage.allocatedWorkspaceGeneration;
        }

        const childTitle = typeof input.title === 'string' && input.title.trim()
          ? input.title.trim()
          : (mode === 'supersede_goal'
            ? (typeof source.meta.title === 'string' && source.meta.title.trim() ? source.meta.title.trim() : null)
            : (typeof artifact.title === 'string' && artifact.title.trim() ? artifact.title.trim() : null));
        const forkProblem = buildForkProblemText({
          mode,
          baseProblem: sourceProblem,
          newProblem: input.newProblem,
          sourceProjectId,
          artifact,
        });

        const blank = (workerId) => ({
          workerId,
          ...(workerLabelsMap[workerId] ? { label: workerLabelsMap[workerId] } : {}),
          assignment: { state: 'unassigned' },
          start: { state: 'idle' },
          lastRun: null,
          runs: [],
          status: null,
        });
        const derivedFrom = {
          sourceProjectId,
          sourceArtifactId: resolvedArtifactId,
          sourceArtifactFamilyId: artifact.artifactFamilyId ?? null,
          sourceContentHash: artifact.contentHash,
          mode,
          createdAt: createdAtIso,
        };
        const child = wrap({
          schemaVersion: 1,
          projectId: newProjectId,
          revision: 0,
          state: 'preparing',
          ...(childTitle ? { title: childTitle } : {}),
          projectKind: 'primary',
          goalLineageId: resolvedLineageId,
          workspaceGeneration: nextWorkspaceGeneration,
          supersedesProjectId: mode === 'supersede_goal' ? sourceProjectId : null,
          supersededByProjectId: null,
          lifecycle: 'staging',
          derivedFrom,
          creator: source.meta.creator ? copy(source.meta.creator) : null,
          taskId: null,
          taskCreation: 'confirmed',
          taskSettlement: 'confirmed',
          main: null,
          startup: { state: 'not-sent' },
          error: null,
          workerPolicy,
          researchMode: source.meta.researchMode ?? 'default',
          assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
          worker: blank(WORKER),
          ...(workers > 1 ? { extraWorkers: PROJECT_WORKER_IDS.slice(1, workers).map(blank) } : {}),
        });
        projects.set(newProjectId, child);

        let committedSuccession = false;
        let createdMainSessionId = null;
        try {
          await store.mkdir(`${BASE}/${newProjectId}`, true);
          freshProjects.add(child);
          await store.write(location(child, 'input.json'), json({
            problem: forkProblem,
            ...(childTitle ? { title: childTitle } : {}),
            operatorProfile: sourceOperatorProfile,
            workerPolicy,
            workers,
            ...(Object.keys(workerLabelsMap).length ? { workerLabels: workerLabelsMap } : {}),
            startGoal,
            derivedFrom,
          }));
          await save(child);

          const prepared = await bounded(contexts.prepare({
            projectId: newProjectId,
            problem: forkProblem,
            operatorProfile: sourceOperatorProfile,
            workerTask: 'Await assignment by the project main.',
          }));
          check(prepared?.projectId === newProjectId && prepared.state === 'ready' && prepared.reused !== true, 'PROJECT_NOT_FRESH');
          const mainWs = await bounded(contexts.prepareProjectWorkspace({ projectId: newProjectId, role: 'main' }));
          for (const worker of workersOf(child.meta)) {
            await bounded(contexts.prepareProjectWorkspace({ projectId: newProjectId, role: 'worker', workerId: worker.workerId }));
          }
          const cwd = store.absolute(`context/projects/${newProjectId}/main`);
          const kind = `math-project:${newProjectId}:main`;
          check(mainWs?.state === 'ready' && mainWs.cwd === cwd && mainWs.scope === 'project-main' && mainWs.localMemory === null,
            'PROJECT_WORKSPACE_MISMATCH');

          await store.write(`context/projects/${newProjectId}/main/SEED_PROVENANCE.json`, json({
            schemaVersion: 1,
            mode,
            sourceProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceArtifactFamilyId: artifact.artifactFamilyId ?? null,
            sourceContentHash: artifact.contentHash,
            rootFactIds: [...artifact.rootFactIds],
            closureFactIds: artifact.facts.map((f) => f.factId),
            goalLineageId: resolvedLineageId,
            workspaceGeneration: nextWorkspaceGeneration,
            createdAt: createdAtIso,
          }));

          const binding = await bounded(track(child, createMainSession(sdk, {
            profiles,
            cwd,
            kind,
            ...(childTitle ? { title: childTitle } : {}),
            includeGoalTools: true,
            onState: async (state) => { child.meta.main = copy(state); await save(child); },
          })));
          check(binding?.state === 'ready' && binding.identityConfirmed === true && binding.cwd === cwd && binding.kind === kind
            && binding.namespace === 'home' && binding.visibility === 'public' && binding.ownerPluginId === APP
            && typeof binding.sessionId === 'string', 'PROJECT_MAIN_UNCONFIRMED');
          createdMainSessionId = binding.sessionId;

          child.meta.main = copy(binding);
          child.meta.state = 'ready';
          await save(child);

          // Mount full-DAG read-only closure seeds in Python Core BEFORE committing succession!
          const seedFactsPayload = artifact.facts.map((f) => ({
            factId: f.factId,
            sourceContentSha256: f.sha256 || artifact.proofManifest?.factDigests?.[f.factId],
            problemId: f.problemId || sourceProjectId,
            author: f.author || 'worker-1',
            predecessors: Array.isArray(f.predecessors) ? [...f.predecessors] : [],
            statement: f.statement,
            proof: f.proof,
            intuition: typeof f.intuition === 'string' ? f.intuition : '',
            glossaryIntroduces: object(f.glossaryIntroduces) ? { ...f.glossaryIntroduces } : {},
            externalRefs: Array.isArray(f.externalRefs) ? copy(f.externalRefs) : [],
          }));
          const mountRes = await queueSubprojectCore(child, 'seed_mount_closure', {
            sourceProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
            rootFactIds: [...artifact.rootFactIds],
            facts: seedFactsPayload,
            glossary: object(artifact.definitions) ? { ...artifact.definitions } : {},
          });
          const mountedSeedCount = Number.isInteger(mountRes?.mountedCount) ? mountRes.mountedCount : seedFactsPayload.length;
          const mountedEdgeCount = Number.isInteger(mountRes?.edgeCount)
            ? mountRes.edgeCount
            : seedFactsPayload.reduce((acc, f) => acc + f.predecessors.length, 0);
          child.meta.seedSummary = {
            mode: 'closure_dag',
            mountedCount: mountedSeedCount,
            edgeCount: mountedEdgeCount,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
          };
          await save(child);

          if (typeof onSuccessionPhase === 'function') {
            await onSuccessionPhase('after_staging_ready', {
              goalLineageId: resolvedLineageId,
              sourceProjectId,
              newProjectId,
              workspaceGeneration: nextWorkspaceGeneration,
              mode,
            });
          }

          // R3 fix: re-verify live source artifact validity right before final commit (both via Core AND under
          // the shared fact-mutation lock serialized with fact_revoke so no revoked fact can ever become active!).
          const liveRecheck = await proofArtifacts.get({
            projectId: sourceProjectId,
            artifactId: resolvedArtifactId,
            refreshValidity: true,
          });
          if (liveRecheck?.artifact?.currentValidity?.status === 'source_unavailable') {
            throw failure('FORK_ARTIFACT_SOURCE_UNAVAILABLE');
          }
          check(liveRecheck?.artifact?.currentValidity?.status === 'valid', 'FORK_ARTIFACT_INVALID');

          if (mode === 'supersede_goal') {
            await withFactMutationLock(sourceProjectId, async () => {
              await assertSourceStationaryForSuccession(source);
              await assertSourceArtifactClosureLiveOnDisk(sourceProjectId, artifact);
              await lineages.commitSuccession({
                goalLineageId: resolvedLineageId,
                previousProjectId: sourceProjectId,
                newProjectId,
                newWorkspaceGeneration: nextWorkspaceGeneration,
                sourceArtifactId: resolvedArtifactId,
                sourceContentHash: artifact.contentHash,
              });
              committedSuccession = true;
              // Enforce read-only access before queued fact mutations can resume, even if persistence stalls.
              source.meta.projectKind = 'primary';
              source.meta.goalLineageId = resolvedLineageId;
              source.meta.workspaceGeneration = sourceLineage.workspaceGeneration;
              source.meta.supersededByProjectId = newProjectId;
              source.meta.lifecycle = 'superseded';
            });

            if (typeof onSuccessionPhase === 'function') {
              await onSuccessionPhase('after_lineage_commit', {
                goalLineageId: resolvedLineageId,
                sourceProjectId,
                newProjectId,
                workspaceGeneration: nextWorkspaceGeneration,
                mode,
              });
            }

            // Persist the successor before the superseded project.
            child.meta.lifecycle = 'active';
            await save(child);

            if (typeof onSuccessionPhase === 'function') {
              await onSuccessionPhase('after_new_materialized', {
                goalLineageId: resolvedLineageId,
                sourceProjectId,
                newProjectId,
                workspaceGeneration: nextWorkspaceGeneration,
                mode,
              });
            }

            await save(source);
          } else {
            // Only promote derive_new_goal from staging -> active AFTER re-verifying live closure under lock.
            await withFactMutationLock(sourceProjectId, async () => {
              await assertSourceArtifactClosureLiveOnDisk(sourceProjectId, artifact);
              child.meta.lifecycle = 'active';
              await save(child);
              committedSuccession = true;
            });
          }

          if (startGoal) {
            child.meta.startup = { state: 'pending' };
            await save(child);
            const goalInfo = await bounded(goals.startFromSetup(newProjectId, binding));
            const kickoffText = setupKickoff(child.meta, binding, goalInfo);
            const sent = await bounded(track(child, sdk.sessions.send({ sessionId: binding.sessionId, text: kickoffText })));
            check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath,
              'PROJECT_STARTUP_UNCONFIRMED');
            child.meta.startup = { state: 'accepted' };
            await save(child);
          } else {
            child.meta.startup = { state: 'skipped' };
            await save(child);
          }
          invalidateDashboardProjectAvailability(newProjectId);
          invalidateDashboardProjectAvailability(sourceProjectId);

          return {
            mode,
            projectId: newProjectId,
            sourceProjectId,
            sourceArtifactId: resolvedArtifactId,
            sourceContentHash: artifact.contentHash,
            goalLineageId: resolvedLineageId,
            workspaceGeneration: nextWorkspaceGeneration,
            supersedesProjectId: mode === 'supersede_goal' ? sourceProjectId : null,
            snapshotCreatedFromBranch,
            mountedSeedCount,
            mountedEdgeCount,
          };
        } catch (err) {
          if (!committedSuccession && err?.simulateProcessCrash !== true) {
            // Respect visible-main non-deletion contract: archive only if Host exposes archive; never delete visible main.
            if (createdMainSessionId && typeof sdk.sessions?.archive === 'function') {
              await bounded(sdk.sessions.archive({ sessionId: createdMainSessionId })).catch(() => {});
            }
            if (mode === 'supersede_goal') {
              await lineages.abortStaging({ goalLineageId: resolvedLineageId, stagedProjectId: newProjectId }).catch(() => {});
            }
            projects.delete(newProjectId);
            await fsPromises.rm(path.join(dataDir, 'research', 'projects', newProjectId), { recursive: true, force: true }).catch(() => {});
            await fsPromises.rm(path.join(dataDir, 'context', 'projects', newProjectId), { recursive: true, force: true }).catch(() => {});
          }
          throw err;
        }
      },
    });
  }

  async function rollbackSuccession(input, ctx) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId', 'reason', 'confirmRollback'], ['projectId']);
    check(input.confirmRollback === true, 'PROJECT_ROLLBACK_CONFIRMATION_REQUIRED');
    if (input.reason !== undefined && input.reason !== null) text(input.reason, 4096);

    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p);
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');

    const pLineage = normalizeProjectLineage(p.meta, { projectId });
    check(pLineage.projectKind === 'primary' && pLineage.workspaceGeneration >= 2
      && typeof pLineage.supersedesProjectId === 'string', 'PROJECT_ROLLBACK_INVALID');
    const restoreProjectId = pLineage.supersedesProjectId;
    const restored = get(restoreProjectId);
    live(restored);

    // Target project must be stationary before rollback (R2 fix: use canonical settled worker check).
    const peekedGoal = goals?.peekState(projectId)?.state ?? null;
    const resolvedState = await resolveProofProjectState(projectId);
    check(peekedGoal !== 'active' && resolvedState.state !== 'active', 'PROJECT_ROLLBACK_GOAL_ACTIVE');
    check(!(await isAnyWorkerBusy(p)), 'PROJECT_ROLLBACK_BUSY');

    // Enforce 0-new-facts invariant: rollback is only allowed when the new generation has 0 new non-seed facts.
    const [seedRes, factListRes] = await Promise.all([
      queueSubprojectCore(p, 'seed_status', {}),
      queueSubprojectCore(p, 'fact_list', {}),
    ]);
    const seedIds = new Set(Array.isArray(seedRes?.seedFactIds) ? seedRes.seedFactIds : []);
    const allFacts = Array.isArray(factListRes?.facts) ? factListRes.facts : [];
    const newFacts = allFacts.filter((f) => typeof f?.fact_id === 'string' && !seedIds.has(f.fact_id));
    check(newFacts.length === 0, 'PROJECT_ROLLBACK_HAS_NEW_FACTS');

    const committed = await lineages.commitRollback({
      goalLineageId: pLineage.goalLineageId,
      activeProjectId: projectId,
      restoreProjectId,
      reason: input.reason ?? null,
    });

    p.meta.lifecycle = 'archived';
    p.meta.supersededByProjectId = null;
    await save(p);

    restored.meta.lifecycle = 'active';
    restored.meta.supersededByProjectId = null;
    await save(restored);
    invalidateDashboardProjectAvailability(projectId);
    invalidateDashboardProjectAvailability(restoreProjectId);

    return {
      rolledBackProjectId: projectId,
      restoredProjectId: restoreProjectId,
      goalLineageId: pLineage.goalLineageId,
      activeWorkspaceGeneration: committed.activeWorkspaceGeneration,
    };
  }

  async function lineageInfo(projectIdRaw, ctx) {
    openForBusiness();
    const projectId = contextId(projectIdRaw);
    const p = get(projectId);
    live(p);
    await authorize(p, ctx);
    const norm = normalizeProjectLineage(p.meta, { projectId });
    if (norm.projectKind !== 'primary') {
      return { projectId, ...norm, lineage: null };
    }
    const record = await lineages.read(norm.goalLineageId);
    return {
      projectId,
      ...norm,
      lineage: record,
    };
  }

  /**
   * Phase 3B (Reverse): Locally invalidate a mounted closure seed fact on a derived/successor project.
   * - Calls Python Core `seed_invalidate` (strictly local to this project; never touches source fact_graph/).
   * - Refreshes local Proof Artifacts' live `currentValidity` & freezes any affected open refinement branches.
   * - Appends a structured read-only review alert to the source project (`seed-review-alerts.jsonl`)
   *   so the source researcher can review and decide whether to run formal `fact_revoke`.
   */
  async function invalidateProjectSeed(args, ctx) {
    openForBusiness();
    fields(args, ['projectId', 'factId', 'reason', 'evidenceSummary'], ['projectId', 'factId', 'reason']);
    const projectId = contextId(args.projectId);
    check(typeof args.factId === 'string' && FACT_ID.test(args.factId), 'PROJECT_INVALID_INPUT');
    check(typeof args.reason === 'string' && args.reason.trim().length > 0 && !args.reason.includes('\0')
      && Buffer.byteLength(args.reason, 'utf8') <= 4096, 'PROJECT_INVALID_INPUT');
    let evidenceSummary = null;
    if (args.evidenceSummary !== undefined && args.evidenceSummary !== null) {
      check(typeof args.evidenceSummary === 'string' && !args.evidenceSummary.includes('\0')
        && Buffer.byteLength(args.evidenceSummary, 'utf8') <= 4096, 'PROJECT_INVALID_INPUT');
      evidenceSummary = args.evidenceSummary.trim() || null;
    }
    const p = get(projectId);
    live(p); ready(p);
    const actorRole = await authorize(p, ctx, false);
    const actor = actorRole === 'creator' ? await callerLabel(sdk, ctx) : actorRole;
    live(p);
    assertNotSuperseded(p);

    const coreRes = await withFactMutationLock(projectId, async () => {
      try {
        return await queueSubprojectCore(p, 'seed_invalidate', {
          factId: args.factId,
          reason: args.reason.trim(),
          ...(evidenceSummary !== null ? { evidenceSummary } : {}),
        });
      } catch (error) {
        const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' ? error.cause : error;
        const coreCode = core?.coreError?.code || core?.coreCode || null;
        if (coreCode === 'not_a_seed') throw Object.assign(failure('SEED_NOT_FOUND'), { cause: error });
        if (coreCode === 'already_invalidated') throw Object.assign(failure('SEED_ALREADY_INVALIDATED'), { cause: error });
        if (coreCode === 'unsupported_seed_mode') throw Object.assign(failure('SEED_INVALIDATION_UNSUPPORTED'), { cause: error });
        if (coreCode === 'invalid_request') throw Object.assign(failure('PROJECT_INVALID_INPUT'), { cause: error });
        throw error;
      }
    });

    // Refresh local Proof Artifacts dynamically (immutable contentHash & validationSnapshot untouched)
    const affectedSet = new Set(Array.isArray(coreRes?.affectedFactIds) ? coreRes.affectedFactIds : [args.factId]);
    let affectedArtifacts = [];
    try {
      const listed = await proofArtifacts.list({ projectId, refreshValidity: true });
      affectedArtifacts = (listed.artifacts || [])
        .filter((a) => a.currentValidity?.status !== 'valid'
          && (a.currentValidity?.invalidatedSeedFactIds || []).some((fid) => affectedSet.has(fid)))
        .map((a) => ({
          artifactId: a.artifactId,
          status: a.currentValidity?.status || 'invalid',
          invalidatedSeedFactIds: a.currentValidity?.invalidatedSeedFactIds || [],
        }));
    } catch {
      affectedArtifacts = [];
    }

    // Freeze any open local refinement branches impacted by the invalidated seed
    if (typeof proofRefinement?.markRevokedFactsImpact === 'function') {
      await proofRefinement.markRevokedFactsImpact({
        projectId,
        revokedFactIds: [...affectedSet],
        reason: coreRes.reason,
        actor,
      }).catch(() => {});
    }

    // Append read-only review alert to the source project (NEVER mutates source fact_graph!)
    const prov = object(coreRes?.seedProvenance) ? coreRes.seedProvenance : null;
    const sourceAlert = prov?.sourceProjectId
      ? await appendSeedReviewAlert(dataDir, prov.sourceProjectId, {
        sourceArtifactId: prov.sourceArtifactId ?? null,
        sourceFactId: prov.sourceFactId ?? args.factId,
        sourceContentSha256: prov.sourceContentSha256 ?? null,
        reporterProjectId: projectId,
        reporterProjectTitle: typeof p.meta.title === 'string' ? p.meta.title : null,
        reporterActor: actor,
        reason: coreRes.reason,
        evidenceSummary: coreRes.evidenceSummary ?? null,
        reporterAffectedSeedFactIds: coreRes.affectedSeedFactIds || [],
        reporterAffectedLocalFactIds: coreRes.affectedLocalFactIds || [],
      })
      : { delivered: false, reason: 'NO_SOURCE_PROVENANCE' };

    return {
      projectId,
      invalidatedFactId: coreRes.invalidatedFactId,
      seedProvenance: copy(prov),
      reason: coreRes.reason,
      evidenceSummary: coreRes.evidenceSummary ?? null,
      author: coreRes.author,
      invalidatedAt: coreRes.invalidatedAt,
      affectedSeedFactIds: [...(coreRes.affectedSeedFactIds || [])],
      affectedLocalFactIds: [...(coreRes.affectedLocalFactIds || [])],
      affectedFactIds: [...(coreRes.affectedFactIds || [])],
      affectedArtifacts,
      sourceAlert,
    };
  }

  /** Phase 3B: Read downstream seed invalidation review alerts recorded on a source project (allowed on active & superseded). */
  async function listSeedReviewAlerts(projectIdRaw, ctx) {
    openForBusiness();
    const projectId = contextId(projectIdRaw);
    const p = get(projectId);
    live(p);
    await authorize(p, ctx, false, undefined, { readOnly: true });
    return await readSeedReviewAlerts(dataDir, projectId);
  }

  /** Phase 3B (Forward): Read mounted closure seed status overlaid with live upstream `seedProvenance` validity & downstream impact. */
  async function seedStatus(projectIdRaw, ctx) {
    openForBusiness();
    const projectId = contextId(projectIdRaw);
    const p = get(projectId);
    live(p); ready(p);
    await authorize(p, ctx, false, undefined, { readOnly: true });
    const coreRes = await queueSubprojectCore(p, 'seed_status', {});
    if (coreRes?.mode !== 'closure_dag') {
      return {
        ...coreRes,
        sourceAvailable: true,
        upstreamStatus: 'valid',
        upstreamRevokedFactIds: [],
        upstreamRevocationReasons: {},
        upstreamInvalidatedFactIds: [],
        upstreamInvalidationReasons: {},
        upstreamTamperedFactIds: [],
        upstreamUnavailableFactIds: [],
        combinedInvalidSeedFactIds: [],
      };
    }
    const impact = await evaluateSeedInvalidationImpact(dataDir, projectId);
    return {
      ...coreRes,
      sourceAvailable: impact.upstream.sourceAvailable,
      upstreamStatus: impact.upstream.status,
      upstreamRevokedFactIds: impact.upstream.upstreamRevokedFactIds,
      upstreamRevocationReasons: impact.upstream.upstreamRevocationReasons,
      upstreamInvalidatedFactIds: impact.upstream.upstreamInvalidatedFactIds,
      upstreamInvalidationReasons: impact.upstream.upstreamInvalidationReasons,
      upstreamTamperedFactIds: impact.upstream.upstreamTamperedFactIds,
      upstreamUnavailableFactIds: impact.upstream.upstreamUnavailableFactIds,
      combinedInvalidSeedFactIds: impact.combinedInvalidSeedFactIds,
      affectedSeedFactIds: impact.affectedSeedFactIds,
      affectedLocalFactIds: impact.affectedLocalFactIds,
      affectedFactIds: impact.affectedFactIds,
    };
  }

  async function manageProofArtifact(input, ctx) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, [
      'action', 'projectId', 'artifactId', 'rootFactIds', 'artifactKind',
      'targetStatement', 'title', 'description', 'concludingFactId',
      'artifactFamilyId', 'setCanonical', 'target', 'confirm',
    ], ['action', 'projectId']);
    const action = input.action;
    check(['list', 'get', 'extract', 'restore'].includes(action), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    const readOnly = action === 'list' || action === 'get';
    const actorRole = await authorize(p, ctx, false, undefined, { readOnly });
    if (action === 'list') {
      return await proofArtifacts.list({ projectId, refreshValidity: true });
    }
    if (action === 'get') {
      check(typeof input.artifactId === 'string' && input.artifactId.length > 0, 'PROJECT_INVALID_INPUT');
      return await proofArtifacts.get({ projectId, artifactId: input.artifactId, refreshValidity: true });
    }
    // Only external operators may change Proof Artifacts on the current generation.
    check(actorRole === 'creator', 'PROJECT_OWNER_DENIED');
    assertNotSuperseded(p);
    if (action === 'extract') {
      return await proofArtifacts.extract({
        projectId,
        rootFactIds: input.rootFactIds,
        artifactKind: input.artifactKind,
        targetStatement: input.targetStatement,
        title: input.title ?? null,
        description: input.description ?? null,
        concludingFactId: input.concludingFactId ?? null,
        artifactFamilyId: input.artifactFamilyId ?? null,
        setCanonical: input.setCanonical === true,
        createdBy: await callerLabel(sdk, ctx),
      });
    }
    // action === 'restore'
    check(typeof input.artifactId === 'string' && input.artifactId.length > 0, 'PROJECT_INVALID_INPUT');
    check(input.confirm === true, 'PROOF_RESTORE_CONFIRMATION_REQUIRED');
    const target = input.target ?? 'canonical';
    check(target === 'canonical' || target === 'family', 'PROJECT_INVALID_INPUT');
    return await proofArtifacts.restore({
      projectId,
      artifactId: input.artifactId,
      target,
      actor: await callerLabel(sdk, ctx),
    });
  }

  const failedWakeByStart = new WeakMap();
  async function decideRefinementReview(input, ctx) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId', 'taskId', 'decision', 'reviewId', 'reviewDigest', 'promoteCanonical', 'confirm', 'reason'], ['projectId', 'taskId', 'decision']);
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    // Final refinement decisions are separate from a refiner's review submission.
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    assertNotSuperseded(p);
    const decision = input.decision;
    check(['merge_promote', 'save_alternative', 'continue', 'pause', 'abandon'].includes(decision), 'PROJECT_INVALID_INPUT');
    if (['merge_promote', 'save_alternative', 'abandon'].includes(decision)) {
      check(input.confirm === true, 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED');
    }
    const decisionResult = await proofRefinement.applyUserDecision({
      projectId,
      taskId: input.taskId,
      decision,
      confirmed: input.confirm === true,
      expectedReviewId: input.reviewId ?? null,
      expectedReviewDigest: input.reviewDigest ?? null,
      promoteCanonical: typeof input.promoteCanonical === 'boolean' ? input.promoteCanonical : null,
      reason: input.reason ?? null,
      actor: await callerLabel(sdk, ctx),
    });
    if (decision === 'continue' && decisionResult?.task?.branchId) {
      const wakeText = [
        `[Refinement Continue] projectId=${projectId} branchId=${decisionResult.task.branchId} taskId=${decisionResult.task.taskId}`,
        ...(input.reason ? [`User instruction: ${input.reason}`] : []),
        'Resume refinement on this branch and submit an updated review via `submit_refinement_review` once ready.',
      ].join('\n');
      const priorStarts = new Map(workersOf(p.meta).map(w => [w.workerId, w.start.runId]));
      const orchestratorWoken = await wakeRefinementOrchestrator(projectId, decisionResult.task.branchId, wakeText);
      if (orchestratorWoken) return { ...decisionResult, orchestratorWoken };
      const { task } = decisionResult;
      const { active } = await refinementWorkerActivity(p, task);
      const failedWake = {
        task,
        // Admission alone is not a launch. Check the gap before attachWorkerRun
        // without waiting for the worker, which may itself be awaiting this turn.
        workerBusy: () => active.length > 0 || workersOf(p.meta).some(worker => {
          const { state, runId } = worker.start;
          if (pendingRefinement(worker.start, task)) {
            if (state === 'pending') failedWakeByStart.set(worker.start, failedWake);
            return true;
          }
          return state !== 'settled' && runId !== priorStarts.get(worker.workerId) && ownsRefinement(worker.runOwnership?.[runId], task);
        }),
      };
      const current = await proofRefinement.transitionTask({
        projectId, taskId: task.taskId, toStatus: 'paused',
        reason: 'Orchestrator wake unconfirmed; check delivery before explicitly continuing', actor: 'system',
      }, failedWake).catch(() => ({ branchId: task.branchId, taskId: task.taskId, task: null }));
      return { ...current, ok: false, orchestratorWoken };
    }
    return decisionResult;
  }

  return Object.freeze({ create, resumeSetup, authorizeOperator, operatorRead, operatorSave, list, status, ipcUsage, setMaxRounds, setResearchMode, configureWorkers, attachReference, detachReference, assign, start, stop, result: (args, ctx) => result(args, ctx, null, true), graph, dashboardSnapshot, workerModels, finalize, summary, summaryStatus, summaryResult, summaryStop,
    dashboardOverview, readDashboard: (args, ctx) => readDashboard(args, ctx), authorizeDashboardView, dashboardFollow, dashboardUnfollow,
    projectWorkerResultGuard,
    verificationReads, recheck, reconcileRuns, doctor, invoke, handles, boundProjectId, horizonMain, horizonTarget, horizonReceipt, setHorizonRevocationNotifier, handlesExplorer, invokeExplorer, handlesRefiner, invokeRefiner, goal, mainGoal, workspaceMonitor, workspaceDashboard, subprojectProvenance, proofArtifacts, proofRefinement, refinement, startRefinement, startRefinementFromProposal, manageProofArtifact, decideRefinementReview, setPaperRevocationNotifier, broadcastFactRevocation,
    forkFromProof, rollbackSuccession, lineageInfo, lineages, invalidateProjectSeed, listSeedReviewAlerts, seedStatus,
    activateRestarts: () => runGoalAction(() => goals.activateRestarts()), dispose });
}
