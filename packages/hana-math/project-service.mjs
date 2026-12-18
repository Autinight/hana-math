import { createPrivateResults } from './project/private-results.mjs';
import { createPrivateDispatch } from './project/private-dispatch.mjs';
import { createPrivatePool } from './private-pool.mjs';
import { createProjectRoster } from './project/roster.mjs';
// Trusted backend service. Callers must pass the Host-injected tool context,
// never a model argument named context. handles() is routing, not authority.
import { randomUUID, randomBytes } from 'node:crypto';
import { createContextStore, contextId } from './context-service.mjs';
import { normalizeProjectCoreArguments } from './project-core-access.mjs';
import { createProjectMainSession } from './project-main-session.mjs';
import * as projectMainSession from './project-main-session.mjs';
import { createMainControlService } from './main-control-service.mjs';
import { normalizeResearchWorkerPolicy } from './worker-policy.mjs';
import { EXPLORE_TOOL, EXPLORE_APP_READ_TOOLS, EXPLORE_SUBGOAL_READ_ACTIONS, createExplorerService } from './explorer-service.mjs';
import { createResearchSessions } from './research-sessions.mjs';
import { MATERIAL_READ, readMaterial } from './material-read.mjs';
import { factGetRequest, factGetResult } from './fact-page.mjs';
import { runtimeFailureInfo } from './runtime/research-runtime.mjs';
import { DEFAULT_LANGUAGE, LANGUAGE } from './human-summary.mjs';
import { createProjectReportService } from './project-report-service.mjs';
import { RUN_RESOURCE_FLAGS, runSettlementState } from './worker-stop-reconciliation.mjs';
import { DEFAULT_PROJECT_WORKERS, PROJECT_WORKER_IDS, isProjectWorkerCount, isProjectWorkerId, isResearcherId, normalizeWorkerLabelsInput } from './project-workers.mjs';
import { extractCanonicalStatement } from './paper-studio/paper-source-reader.mjs';
import { formatResearchNarrative, RESEARCH_NARRATIVE_FILENAME } from './paper-studio/project-read-query.mjs';
import { createIdempotencyStore } from './idempotency-store.mjs';
import { createProjectLineageService } from './project-lineage-service.mjs';
import { evaluateSeedInvalidationImpact } from './seed-provenance.mjs';
import {
  REFERENCE_READ_TOOL,
  normalizeReferenceProjects,
  mergeReferenceProjects,
  detachReferenceProjects,
  createProjectReferenceReader,
} from './project-references.mjs';
import { line } from './messages.mjs';
import { renderOperatorProfile } from './operator-interview.mjs';
import { mapSubprojectCoreError } from './subproject-helpers.mjs';
import { extractProjectTitle, formatMainSessionTitle } from './session-naming.mjs';
import { readLocalSubgoalsSync, countLocalVerifiedFactsSync, formatSubgoalReviewSummary } from './subgoal-telemetry.mjs';
import { createProofArtifactService } from './proof-artifact-service.mjs';
import { createProofRefinementService } from './proof-refinement-service.mjs';
import { legacySubgoalTool,
  APP, BASE, HANDLER, WORKER, TASK_ID, PROJECT_CORE_QUEUE_WAIT_MS, PROJECT_CONTROL_MS,
  SUBGOAL_ID, MAIN_TOOLS,
  object, copy, failure, check, fields, text, json, code, factPageChanged,
  workersOf, assertNotSuperseded, isSubproject,
  setupTaskSettled, startupSettled, workerRecordValid, validResearchMode,
  invocation, boundedFor, mathematicalUnsettled, resourceUnsettled, coreUnsettled,
  jobUnsettled, setupKickoff,
} from './project/primitives.mjs';
import { createProjectStore } from './project/store.mjs';
import { createProjectAccess } from './project/access.mjs';
import { createProjectMainHandoff } from './project/main-handoff.mjs';
import { createProjectWorkerSlots } from './project/worker-slots.mjs';
import { createProjectSubprojects } from './project/subprojects.mjs';
import { createProjectRefinementOrchestration } from './project/refinement-orchestration.mjs';
import { createProjectSuccession } from './project/succession.mjs';
import { createProjectWorkspaceDashboard } from './project/workspace-dashboard.mjs';
import { createProjectCoreQueue } from './project/core-queue.mjs';

export async function createProjectService(sdk, { pool = createPrivatePool(sdk), directorAccess, contexts, profiles, research, createCore, literature, createMainSession = createProjectMainSession, summaryWriter, explorerSessions = null, deferHistoricalWork = false, timeouts = {}, onAfterRefinementWorkerLaunch = null, onSuccessionPhase = null } = {}) {
  check(contexts?.prepare && contexts?.prepareProjectWorkspace && contexts?.assignWorkerTask && profiles && research?.startWorkerRun
    && research?.projectWorkerStatus && research?.stopProjectWorker && typeof createCore === 'function' && literature?.search
    && typeof createMainSession === 'function', 'PROJECT_DEPENDENCY_MISSING');
  const positiveMs = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
  const CONTROL_MS = positiveMs(timeouts.controlMs, PROJECT_CONTROL_MS), CORE_QUEUE_WAIT_MS = positiveMs(timeouts.coreQueueWaitMs, PROJECT_CORE_QUEUE_WAIT_MS);
  const bounded = (promise, ms = CONTROL_MS) => boundedFor(promise, ms);
  const { dataDir } = sdk;
  const store = createContextStore(dataDir);
  const replyRetirements = new Set();
  const idempotency = createIdempotencyStore({ dataDir });
  const lineages = createProjectLineageService({ dataDir });
  let goals = null, reports = null, dashboard = null, workerSlots = null, workerObservation = null, mainHandoff = null, refinementOrchestration = null;
  const peekGoalState = id => goals?.peekState(id) ?? null;
  const goalDashboardView = Object.freeze({
    peekState: peekGoalState,
    status: (args, ctx) => goals.status(args, ctx),
    monitorLifecycle: id => goals.monitorLifecycle(id),
    diagnostic: id => goals.diagnostic(id),
    dashboardCompletionSeal: id => goals.dashboardCompletionSeal(id),
    prepareProject: id => goals.prepareProject(id),
    refreshDashboardTerminal: id => goals.refreshDashboardTerminal(id),
  });
  const projectStore = createProjectStore({ store, dataDir, deferHistoricalWork, lineages, peekGoalState });
  const {
    projects, damaged, freshProjects, location, subprojectsOf, wrap, save,
    migrateMainSessionPath, commitRecoveredSetup, track, targetExclusive, get, coreGate, assignmentProjection, view,
    resolveProofProjectState, assertReferenceProjectsExist, ensureProjectDetails,
  } = projectStore;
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
  const EXPLORER_READ_TOOL_SET = new Set(EXPLORE_APP_READ_TOOLS);
  let closing = false, disposed = false, disposal, disposeComplete = false, disposeScopeObservation = false;
  let goalActions = 0;
  let offWorkerEvents, offPoolSettlement, offRoster;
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
    if (!(publication && dashboard?.isDrainingPublication() === true && !disposed)) openForBusiness();
    check(!p.persistenceFailed, 'PROJECT_PERSISTENCE_FAILED');
  }
  function ready(p, publication = false) { live(p, publication); check(p.meta.state === 'ready' && p.meta.main?.state === 'ready' && p.meta.main.identityConfirmed === true, 'PROJECT_NOT_READY'); }
  const access = createProjectAccess({
    sdk,
    store,
    dataDir,
    bounded,
    projects,
    damaged,
    get,
    live,
    ready,
    openForBusiness,
    isDisposeComplete: () => disposeComplete,
    ensureProjectDetails,
    migrateMainSessionPath,
    location,
    view: p => p.meta.schemaVersion === 2 ? roster.publicProject(p) : view(p),
    getFollowState: p => dashboard.getFollowState(p),
    peekGoalState,
    originalDashboardRecoveryMain: p => dashboard.originalDashboardRecoveryMain(p),
    taskReceipt: (p, task) => taskReceipt(p, task),
  });
  const {
    listAgents, ownSessions,
    orderedOperator, readOperatorAnswers, authorizeOperator, operatorRead, operatorSave,
    authorize, boundMain, horizonMain, horizonReceipt, horizonTarget,
    boundProjectId, handles, authorizeRecoveryActor, paperCreatorGuard, projectWorkerResultGuard, list,
  } = access;
  const roster = createProjectRoster({ sdk, pool, directorAccess, get, projects, store, location, getGoals: () => goals,
    live, openForBusiness, authorizeOperator, reconcileLease: (tx, lease) => dispatch.reconcileLease(tx, lease) });
  const coreQueue = createProjectCoreQueue({
    sdk,
    store,
    createCore,
    explorerService,
    coreQueueWaitMs: CORE_QUEUE_WAIT_MS,
    projects,
    get,
    location,
    live,
    ready,
    coreGate,
    track,
    targetExclusive,
    authorize,
    paperCreatorGuard,
    isClosing: () => closing,
  });
  const {
    dashboardAdmissions,
    dashboardMemoryAdmissions,
    dashboardViewAdmissions,
    workspaceCoreWrites,
    ipcUsage,
    queueSubprojectCore,
    queueExplorerReadCore,
    queueRefinerReadCore,
    queueCore,
    result,
    graph,
    finalize,
    reportResult,
    requireSnapshot,
    cancelQueuedCalls,
  } = coreQueue;
  dashboard = createProjectWorkspaceDashboard({
    sdk, pool,
    store,
    dataDir,
    research,
    createCore,
    lineages,
    proofArtifacts,
    proofRefinement,
    bounded,
    deferHistoricalWork,
    projects,
    damaged,
    freshProjects,
    get,
    location,
    openForBusiness,
    live,
    ready,
    save,
    track,
    ensureProjectDetails,
    authorize,
    paperCreatorGuard,
    listAgents,
    ownSessions,
    hasPendingOperatorWork: () => access.hasPendingOperatorWork(),
    dashboardAdmissions,
    dashboardMemoryAdmissions,
    dashboardViewAdmissions,
    workspaceCoreWrites,
    queueCore,
    taskReceipt: (p, task) => taskReceipt(p, task),
    isClosing: () => closing,
    isDisposed: () => disposed,
    getGoalActions: () => goalActions,
    getWorkerObservation: () => workerObservation,
    getGoalDashboard: () => (goals ? goalDashboardView : null),
    isReportsShutdownIdle: () => reports?.dashboardShutdownIdle() === true,
  });
  await dashboard.loadArchive();
  const {
    nextMonitorActivation,
    followConsent,
    dashboardSetupProofs,
    workspaceDashboardGrants,
    dashboardSubprojectScopes,
    publisher,
    dashboardFollow,
    dashboardUnfollow,
    dashboardSnapshot,
    readDashboard,
    dashboardOverview,
    authorizeDashboardView,
    admissionCanFollow,
    dashboardFollowPermits,
    grantWorkspaceDashboard,
    lookupWorkspaceGrant,
    renewFollowAfterStart,
    invalidateDashboardProjectAvailability,
    workspaceMonitor,
    workspaceDashboard,
  } = dashboard;
  workerSlots = createProjectWorkerSlots({
    sdk,
    store,
    contexts,
    profiles,
    research,
    createCore,
    idempotency,
    bounded,
    deferHistoricalWork,
    projects,
    freshProjects,
    dashboardViewAdmissions,
    get,
    openForBusiness,
    live,
    ready,
    coreGate,
    save,
    track,
    view,
    assignmentProjection,
    authorize,
    boundMain,
    authorizeRecoveryActor,
    queueCore,
    nextMonitorActivation,
    isClosing: () => closing,
    isDisposeComplete: () => disposeComplete,
    isDisposeScopeObservation: () => disposeScopeObservation,
    getGoals: () => goals,
    publisher,
    inspectMainHandoff: input => mainHandoff.inspectMainHandoff(input),
    admissionCanFollow,
    dashboardFollowPermits,
    lookupWorkspaceGrant,
    renewFollowAfterStart,
  });
  workerObservation = Object.freeze({
    monitorWorkerStarts: workerSlots.monitorWorkerStarts,
    waitingForPublication: workerSlots.waitingForPublication,
    workerRunsStartedHere: workerSlots.workerRunsStartedHere,
    historicalRunRefs: workerSlots.historicalRunRefs,
  });
  const {
    workerRunsStartedHere, workerStopVersion,
    control, jobStatus, refreshWorker, historicalRunRefs, prepareWorkerAdmission,
    assign, setMaxRounds, configureWorkers, start,
    verificationReads, recheck, status: workerStatus,
    captureWorkerStopScope, observeWorkerStopScope, deliverWorkerStop, stop: legacyStop, stopWorkersInternal,
    workerModels, isAnyWorkerBusy,
  } = workerSlots;
  const results = createPrivateResults({ sdk, pool, store, research, get, getGoals: () => goals, live, bounded, freshProjects });
  const dispatch = createPrivateDispatch({
    recoverResults: results.recover,
    onSettled: receipt => {
      const p = projects.get(receipt.projectId);
      if (p && !closing) track(p, results.settle(p, receipt));
    },
    mainSessions: sdk.sessions, projects, pool, store, slots: workerSlots, roster, contexts, research, boundMain,
    getGoals: () => goals, ready, track, save, bounded, authorize, queueCore, coreGate, isClosing: () => closing });

  async function reconcileRuns(args, ctx) {
    const result = await workerSlots.reconcileRuns(args, ctx);
    if (result.mode === 'apply' && get(result.projectId).meta.schemaVersion === 2) {
      const settled = new Set(result.runs.filter(run => run.settled).map(run => run.runId));
      if (settled.size) await dispatch.reconcile(result.projectId, settled);
    }
    return result;
  }

  async function stop(args, ctx) {
    const p = get(args.projectId);
    if (p.meta.schemaVersion !== 2) return legacyStop(args, ctx);
    fields(args, ['projectId', 'researcher', 'force'], ['projectId']);
    check(!Object.hasOwn(args, 'force') || typeof args.force === 'boolean', 'PROJECT_INVALID_INPUT');
    check(await authorize(p, ctx) === 'creator', 'POOL_LEGACY_DENIED');
    live(p);
    await dispatch.operatorStop(p, args, () => live(p));
    return p.meta.state === 'ready' ? dispatch.status(p, ctx) : roster.status(p);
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
  async function status(projectId, ctx) {
    const result = await workerStatus(projectId, ctx);
    const p = get(result.projectId);
    if (p.meta.schemaVersion !== 2) return result;
    if (disposeComplete || p.meta.state !== 'ready') return roster.status(p);
    return dispatch.status(p, ctx);
  }
  async function setup(p) {
    try {
      live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED'); p.setupPermit = true;
      const root = taskReceipt(p, await bounded(sdk.tasks.get(p.meta.taskId)));
      check(['pending', 'running'].includes(root.status), 'PROJECT_TASK_INACTIVE');
      await withSetupPermit(p, () => { p.meta.state = 'preparing'; return save(p); });
      const input = await store.readJson(location(p, 'input.json'));
      const prepared = await withSetupPermit(p, () => bounded(contexts.prepare({ projectId: p.meta.projectId, problem: input.problem,
        operatorProfile: input.operatorProfile ?? line('noPreferences'), workerTask: line('unassigned') })));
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
      if (p.meta.schemaVersion === 2 && input.startGoal !== false) await pool.roster(p.meta.projectId, { validate: true });
      const createMain = () => createMainSession(setupSdk, { profiles, cwd, kind,
        privatePool: p.meta.schemaVersion === 2, child: !!p.meta.parentProjectId, ...(mainTitle ? { title: mainTitle } : {}), includeGoalTools: true, onState: async state => {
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
          const kickoff = p.meta.schemaVersion === 2 ? await roster.kickoff(p, goalInfo) : setupKickoff(p.meta, binding, goalInfo);
          const sending = track(p, withSetupPermit(p, () => {
            closeSetupAbort(p); // Startup is being dispatched and cannot be unsent.
            return sdk.sessions.send({ sessionId: binding.sessionId, text: kickoff });
          }));
          const sent = await bounded(sending);
          check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath
            && (!sent.sessionId || sent.sessionId === binding.sessionId)
            && (!sent.sessionRef || sent.sessionRef.sessionId === binding.sessionId && sent.sessionRef.sessionPath === binding.sessionPath), 'PROJECT_STARTUP_UNCONFIRMED');
          if (binding.privatePool) await goals.startupAccepted(p.meta.projectId, goalInfo);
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
    fields(input, ['problem', 'title', 'operatorProfile', 'workerPolicy', 'workers', 'workerLabels', 'researchMode', 'startGoal', 'referenceProjects', 'researchers', 'capacity'], ['problem']); text(input.problem); if (input.operatorProfile !== undefined) text(input.operatorProfile);
    const { researchMode = 'default', researchers, capacity, ...setupInput } = input;
    const privateProject = pool !== null;
    const hasRoster = researchers !== undefined || capacity !== undefined;
    if (privateProject) {
      check(!['workers', 'workerLabels'].some(key => Object.hasOwn(input, key)), 'POOL_LEGACY_DENIED');
      check(input.startGoal === false || hasRoster, 'POOL_ROSTER_REQUIRED');
      if (hasRoster) {
        check(Array.isArray(researchers), 'POOL_ROSTER_REQUIRED');
        check(Number.isSafeInteger(capacity) && capacity > 0, 'POOL_INVALID_CAPACITY');
      }
    } else check(!hasRoster, 'POOL_ACCESS_DENIED');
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
    const p = wrap({ schemaVersion: privateProject ? 2 : 1, projectId, ...(projectTitle ? { title: projectTitle } : {}), revision: 0, state: 'queued', creator: null, taskId: null, taskCreation: 'not-attempted',
      taskSettlement: 'pending', main: null, startup: { state: 'not-sent' }, error: null, workerPolicy, researchMode,
      ...(referenceProjects.length ? { referenceProjects } : {}),
      assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
      ...(privateProject ? { researchers: [] } :
        { worker: blank(WORKER), ...(workers > 1 ? { extraWorkers: PROJECT_WORKER_IDS.slice(1, workers).map(blank) } : {}) }) });
    projects.set(projectId, p);
    try {
      if (hasRoster) await roster.staffing('initial', { projectId, researchers, capacity, expectedRevision: 0 }, ctx);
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
        const answers = await readOperatorAnswers();
        if (privateProject && answers) delete answers.workerRoster;
        const profile = renderOperatorProfile(answers);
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
      if (privateProject && !freshProjects.has(p)) { projects.delete(projectId); throw error; }
      if (!p.setup) { closeSetupAbort(p); p.meta.state = 'unconfirmed'; }
      await save(p).catch(() => {});
      if (!p.setup) await settle(p, false).catch(() => {});
      throw Object.assign(error, { projectId, taskId: p.meta.taskId });
    }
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
      if (currentRequested && (currentRequested.includes('read')
        || (!currentRequested.includes(REFERENCE_READ_TOOL) && !currentResolved?.includes(REFERENCE_READ_TOOL)))) {
        try {
          const nextRequested = [...new Set([...currentRequested.map(n => n === 'read' ? MATERIAL_READ : n), REFERENCE_READ_TOOL])];
          const receipt = await bounded(sdk.sessions.setActiveTools({ sessionId: main.sessionId, toolNames: nextRequested }));
          if (receipt?.sessionId === main.sessionId && receipt.ok !== false && receipt.effective === 'current'
            && receipt.pendingToolNames === null && Array.isArray(receipt.toolNames) && !receipt.toolNames.includes('read')) {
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
    guard(); const actor = await bounded(authorize(p, ctx, false, guard, { readOnly: true })); guard();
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
    const validOwner = p.meta.schemaVersion === 2 ? isResearcherId : isProjectWorkerId;
    const workers = workerCandidates.filter(worker => object(worker) && validOwner(worker.workerId) && workerRecordValid(worker, worker.workerId));
    const workerRecordsKnown = (p.meta.schemaVersion === 2 || workers.length > 0) && workers.length === workerCandidates.length
      && (!Object.hasOwn(p.meta, 'extraWorkers') || Array.isArray(p.meta.extraWorkers));
    if (!workerRecordsKnown) runReferenceState = 'unknown';
    const issue = (code, runId, field, workerId) => issues.push({ code, ...(runId ? { runId } : {}), ...(field ? { field } : {}), ...(workerId ? { workerId } : {}) });
    const addRun = (runId, workerId) => {
      if (runId === null || runId === undefined) return;
      if (typeof runId !== 'string' || !/^run-[a-z0-9][a-z0-9-]{0,59}$/.test(runId) || !validOwner(workerId)) { runReferenceState = 'unknown'; issue('PROJECT_DOCTOR_RUN_REFERENCE_INVALID', null, 'runs'); return; }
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
      if (workerId) try { status = await workerSlots.readWorkerDiagnostic(projectId, runId); }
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
        if (p.meta.schemaVersion === 2 && actor === 'creator') row.researcher = own(status, 'researcher') ?? null;
        const failures = own(status, 'workerToolFailures');
        if (actor === 'creator' && Array.isArray(failures) && failures.length) row.workerToolFailures = failures;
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
    const goalStatus = goalMemory === null ? null : { state: goalMemory.state, generation: goalMemory.generation ?? 'unknown',
      cleanupPending: flag(goalMemory.cleanupPending), sendState: goalMemory.sendState ?? 'unknown',
      restartAuthorization: ['none', 'preserve-budget'].includes(goalMemory.restartAuthorization) ? goalMemory.restartAuthorization : 'unknown' };
    const goal = goalStatus && { ...goalStatus,
      waitReason: goalMemory.waitReason ?? null, error: goalMemory.error ?? null, budgetExhausted: flag(goalMemory.budgetExhausted),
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
    const goalSendClear = !goal ? true : goal.sendState === 'unknown' ? 'unknown'
      : ['none', 'accepted', 'rejected'].includes(goal.sendState);
    const readiness = goal?.restartAuthorization !== 'preserve-budget' ? [] : [
      ['restartAuthorization', true, 'persisted'], ['priorActive', goalMemory.priorActive, 'doctor-observed'],
      ['noPendingOrUnknownSend', goalSendClear, 'doctor-observed'],
      ['noPendingCleanupOrIndeterminateMutation', all([!p.persistenceFailed, !p.jobs.size, clear(goal.cleanupPending), coreClear, mutationsClear]), 'doctor-observed'],
      ['allRunsSettled', runsSettled, 'doctor-observed'], ['mainHostIdentityAndIdleAndTools', 'unknown', 'unknown'],
      ['noWorkersOrCoreUnsettled', all([workerClear, coreClear, runsSettled]), 'doctor-observed'],
      ['explicitDispatchStillAvailable', !workerRecordsKnown || workers.some(worker => Object.hasOwn(worker.assignment, 'dispatch')) ? 'unknown' : true, 'persisted'],
      ['budgetNotExhausted', clear(goal.budgetExhausted), 'persisted'],
    ].map(([condition, value, source]) => ({ condition, value, source: value === 'unknown' ? 'unknown' : source }));
    const projectError = errorCode(p.meta.error);
    const goalClear = !goal ? true : all([clear(goal.cleanupPending), goalSendClear]);
    const goalReady = !goal || goal.state === 'active' || goal.restartAuthorization === 'preserve-budget';
    for (const item of readiness) if (item.value !== true) issue(item.value === false ? 'PROJECT_DOCTOR_READINESS_BLOCKED' : 'PROJECT_DOCTOR_READINESS_UNKNOWN', null, item.condition);
    if (goalClear === false && goal?.state !== 'invalid') issue('PROJECT_DOCTOR_GOAL_UNSETTLED', null, 'goal');
    if (projectClear !== true) issue(projectClear === false ? 'PROJECT_DOCTOR_PROJECT_UNSETTLED' : 'PROJECT_DOCTOR_PROJECT_UNKNOWN', null, 'project');
    if (goal?.state === 'invalid') issue('MAIN_CONTROL_RECORD_INVALID', null, 'goal');
    const blockingIssues = new Set(['PROJECT_DOCTOR_UNSETTLED', 'PROJECT_CORE_UNSETTLED', 'PROJECT_DOCTOR_READINESS_BLOCKED',
      'MAIN_CONTROL_RECORD_INVALID', 'PROJECT_DOCTOR_PROJECT_UNSETTLED', 'PROJECT_DOCTOR_GOAL_UNSETTLED', 'PROJECT_DOCTOR_WORKER_UNSETTLED']);
    const issueHealth = all(issues.map(item => blockingIssues.has(item.code) ? false : 'unknown'));
    const result = { projectId, state: ['queued', 'ready', 'unconfirmed'].includes(p.meta.state) ? p.meta.state : 'unknown',
      error: projectError ? { code: projectError } : null, persistenceFailed: flag(p.persistenceFailed), project: projectView, core: coreView, goal, runs, issues, readiness,
      ready: all([projectClear, coreClear, workerClear, runsSettled, goalClear, goalReady, issueHealth, ...readiness.map(item => item.value)]) };
    check(await bounded(authorize(p, ctx, false, guard, { readOnly: true })) === actor, 'PROJECT_OWNER_DENIED'); guard();
    check(JSON.stringify(goals.diagnostic(projectId)) === goalBefore, 'PROJECT_DOCTOR_CHANGED');
    if (p.meta.schemaVersion === 2) {
      const visible = actor === 'creator' ? null : await pool.authorizedNames(projectId);
      guard();
      return { projectId, state: result.state, error: result.error, ready: result.ready, persistenceFailed: result.persistenceFailed,
        issues: [...new Set(issues.map(i => i.code))], readiness, goal: goalStatus,
        runs: runs.filter(x => visible ? visible.has(x.workerId) : x.workerId)
          .map(({ workerId, ...other }) => visible ? { researcher: visible.get(workerId), ...other } : other) };
    }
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
  const subprojects = createProjectSubprojects({
    sdk, pool, roster, goalReply,
    store,
    contexts,
    profiles,
    createMainSession,
    bounded,
    deferHistoricalWork,
    projects,
    freshProjects,
    subprojectsOf,
    wrap,
    location,
    save,
    track,
    get,
    ready,
    authorize,
    ensureProjectDetails,
    queueCore,
    queueSubprojectCore,
    runGoalAction: action => runGoalAction(action),
    getGoals: () => goals,
  });
  const {
    getSubprojectSummary,
    withSubprojectActivation,
    delegateSubgoal,
    subprojectStatus,
    subprojectMessage,
    subprojectExtend,
    subprojectResume,
    subprojectMerge,
    subprojectAbort,
    subprojectProvenance,
  } = subprojects;

  function handlesExplorer(ctx) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath || !explorerService) return false;
    return explorerService.resolveSession(ctx.sessionPath) !== null;
  }

  async function invokeExplorer(name, args, ctx) {
    invocation(ctx);
    openForBusiness();
    check(EXPLORER_READ_TOOL_SET.has(name), 'EXPLORER_TOOL_DENIED');
    const binding = explorerService?.resolveSession(ctx.sessionPath);
    check(binding !== null && binding !== undefined, 'EXPLORER_SESSION_INACTIVE');
    check(binding.tools.includes(name), 'EXPLORER_TOOL_DENIED');
    const p = projects.get(binding.projectId);
    check(p !== undefined, 'PROJECT_NOT_FOUND');
    live(p); ready(p); assertNotSuperseded(p);
    if (name === MATERIAL_READ || name === REFERENCE_READ_TOOL) {
      const recheck = () => {
        live(p); ready(p); assertNotSuperseded(p);
        check(explorerService.resolveSession(ctx.sessionPath)?.sessionId === binding.sessionId, 'EXPLORER_SESSION_INACTIVE');
      };
      if (name === MATERIAL_READ) return readMaterial(store, { ...binding, role: 'explorer', cwd: p.meta.main.cwd }, args, recheck);
      return referenceReader.read(p.meta.projectId, args, { subject: ['explorer', ctx.sessionPath], recheck });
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
    if (name !== 'search_arxiv_theorems' && name !== 'math_subgoal' && name !== 'math_subgoal_read' && name !== REFERENCE_READ_TOOL && name !== MATERIAL_READ && name !== EXPLORE_TOOL) args = normalizeProjectCoreArguments(name, lookup?.args ?? args);
    const p = await boundMain(ctx); ready(p);
    if (name === MATERIAL_READ || name === REFERENCE_READ_TOOL) {
      const recheck = async () => { check(await boundMain(ctx) === p, 'PROJECT_TOOL_DENIED'); ready(p); };
      if (name === MATERIAL_READ) return readMaterial(store, { ...p.meta.main, projectId: p.meta.projectId, role: 'main' }, args, recheck);
      return referenceReader.read(p.meta.projectId, args, { subject: ['main', p.meta.main.sessionId], recheck });
    }
    if (name === EXPLORE_TOOL) {
      assertNotSuperseded(p);
      check(explorerService !== null, 'EXPLORER_UNAVAILABLE');
      return explorerService.invoke({
        projectId: p.meta.projectId,
        cwd: p.meta.main.cwd,
        mainAgentId: p.meta.main.agentId,
        allowOverrides: p.meta.schemaVersion !== 2,
        beforeTurn: async () => {
          check(await boundMain(ctx) === p, 'PROJECT_TOOL_DENIED');
          ready(p);
          assertNotSuperseded(p);
          return p.meta.referenceProjects;
        },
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
      if (action === 'delegate' || action.startsWith('subproject_')) check(!p.meta.parentProjectId, 'SUBPROJECT_DEPTH_EXCEEDED');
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
  await projectStore.loadAll();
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
  function dispose() {
    if (disposal) return disposal;
    // Close external admission in this same turn. Only an existing private
    // publisher read may keep its dependencies while the drain is bounded.
    closing = true;
    disposal = disposeInternal();
    return disposal;
  }
  async function disposeInternal() {
    dashboard.unsubscribeDashboardEvents(); offWorkerEvents?.(); offPoolSettlement?.(); offRoster?.();
    setupAbortOwners.clear();
    await refinementOrchestration?.disposeCoverageJobs();
    try {
      await dashboard.drainPublication();
    } catch { /* Timed out or refused publication does not hold shutdown open. */ }
    finally { dashboard.endDrainPublication(); disposed = true; dashboard.closePublisher(); }
    cancelQueuedCalls();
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
  mainHandoff = createProjectMainHandoff({
    sdk, roster, pool,
    store,
    profiles,
    research,
    createMainSession,
    bounded,
    deferHistoricalWork,
    projects,
    freshProjects,
    replyRetirements,
    setupAbortOwners,
    followConsent,
    workspaceDashboardGrants,
    dashboardSubprojectScopes,
    get,
    live,
    ready,
    coreGate,
    location,
    save,
    commitRecoveredSetup,
    track,
    control,
    authorize,
    ownSessions,
    ensureProjectDetails,
    taskReceipt,
    jobStatus,
    historicalRunRefs,
    invalidateDashboardProjectAvailability,
    getGoals: () => goals,
  });
  const { inspectMainHandoff, checkRetiredMain, resumeWithNewMain, resumeSetup, acceptMainRebind, recoveryReadiness, requireIdleWorkers } = mainHandoff;
  refinementOrchestration = createProjectRefinementOrchestration({
    sdk, pool, dispatch,
    store,
    dataDir,
    profiles,
    research,
    literature,
    idempotency,
    proofArtifacts,
    proofRefinement,
    bounded,
    deferHistoricalWork,
    onAfterRefinementWorkerLaunch,
    projects,
    get,
    openForBusiness,
    live,
    ready,
    save,
    track,
    resolveProofProjectState,
    authorize,
    paperCreatorGuard,
    listAgents,
    ownSessions,
    requireIdleWorkers,
    control,
    jobStatus,
    refreshWorker,
    prepareWorkerAdmission,
    deliverWorkerStop,
    workerRunsStartedHere,
    workerStopVersion,
    queueRefinerReadCore,
    getGoals: () => goals,
  });
  const {
    handlesRefiner,
    invokeRefiner,
    handleRefinementWorkerEvent,
    refinement,
    startRefinement,
    startRefinementFromProposal,
    decideRefinementReview,
  } = refinementOrchestration;
  const succession = createProjectSuccession({
    sdk,
    privateProject: pool !== null,
    store,
    dataDir,
    contexts,
    profiles,
    createMainSession,
    idempotency,
    lineages,
    proofArtifacts,
    proofRefinement,
    bounded,
    onSuccessionPhase,
    projects,
    freshProjects,
    get,
    wrap,
    location,
    openForBusiness,
    live,
    ready,
    save,
    track,
    resolveProofProjectState,
    authorize,
    isAnyWorkerBusy,
    queueSubprojectCore,
    withFactMutationLock,
    invalidateDashboardProjectAvailability,
    getGoals: () => goals,
  });
  const {
    forkFromProof,
    rollbackSuccession,
    lineageInfo,
    invalidateProjectSeed,
    listSeedReviewAlerts,
    seedStatus,
    manageProofArtifact,
  } = succession;
  goals = await createMainControlService(sdk, {
    verifyRecipient: results.verifyRecipient, checkOutstanding: results.checkOutstanding,
    deferHistoricalWork, nextMonitorActivation,
    recoveryReadiness: async input => {
      const readiness = await recoveryReadiness(input);
      if (readiness?.ready && input.main?.privatePool) {
        await dispatch.reconcile(input.projectId);
        await results.recover(input.projectId);
      }
      return readiness;
    }, onDashboardTerminal: id => publisher?.notify(id),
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
      return formatSubgoalReviewSummary({ subgoals, workers, totalVerifiedFacts, subgoalTool: legacySubgoalTool(p.meta) });
    },
    getSubprojectSummary,
    getStartupKickoff: (projectId, mainBinding) => {
      const p = projects.get(projectId);
      if (!p || p.meta.startup?.state !== 'skipped') return null;
      return p.meta.schemaVersion === 2 ? roster.kickoff(p, null)
        : setupKickoff(p.meta, mainBinding || p.meta.main, null, { prefixOnly: true });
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
    inspectMainHandoff, checkRetiredMain, acceptMainRebind,
    getMainBinding: async (ctx, { projectId, parentAuthorized = false }) => {
      const p = get(projectId);
      if (parentAuthorized) {
        check(isSubproject(p.meta), 'PROJECT_OWNER_DENIED');
        if (p.detailsDeferred) await ensureProjectDetails(p);
      } else await authorize(p, ctx);
      ready(p);
      check(p.meta.lifecycle !== 'staging', 'PROJECT_NOT_READY');
      if (p.meta.schemaVersion === 2) {
        check(p.meta.main?.privatePool === true, 'PROJECT_MAIN_UNCONFIRMED');
        if (p.meta.startup?.state === 'skipped') await pool.roster(projectId, { validate: true });
      }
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
      if (ctx === null || projects.get(projectId)?.meta.schemaVersion === 2) return stopWorkersInternal(projectId, force);
      const state = await stop({ projectId, force }, ctx), workers = state.workers;
      return { requested: workers.every(worker => worker.stopRequested === true), cleanupPending: Boolean(state.persistenceFailed || state.coreUnsettled
        || workers.some(worker => worker.statusError || ['pending', 'unknown'].includes(worker.start.state) || worker.lastRun && (!worker.status || jobUnsettled(worker.status)))) };
    },
  });
  offRoster = pool?.subscribe?.(event => {
    const p = projects.get(event.projectId);
    if (p && !closing) track(p, roster.update(event)).catch(() => {});
  });
  if (pool && typeof research.subscribeProjectWorkerSettlement === 'function') {
    offPoolSettlement = research.subscribeProjectWorkerSettlement(projectId => {
      const p = projects.get(projectId);
      if (p?.meta.schemaVersion === 2 && !closing) track(p, dispatch.reconcile(projectId)).catch(() => {});
    });
  }
  const refinementEventQueues = new Map();
  if (typeof research.subscribeProjectWorkerEvents === 'function') offWorkerEvents = research.subscribeProjectWorkerEvents(event => {
    const proj = projects.get(event?.projectId);
    if (event?.refinementBranchId) {
      // Proof Refinement worker events are strictly isolated from original Goal beats & state.
      if (closing) return;
      const prev = refinementEventQueues.get(event.projectId) ?? Promise.resolve();
      const next = prev.then(() => !closing && handleRefinementWorkerEvent(event)).catch(() => {});
      const tail = next.finally(() => { if (refinementEventQueues.get(event.projectId) === tail) refinementEventQueues.delete(event.projectId); });
      refinementEventQueues.set(event.projectId, tail);
      if (proj) track(proj, tail);
      return;
    }
    if (proj?.meta.schemaVersion === 2) {
      if (event.kind === 'fact_accepted' && !closing) track(proj, results.fact(proj, event));
      return;
    }
    const workerRec = proj ? workersOf(proj.meta).find(w => w.workerId === event.workerId) : null;
    const workerLabel = event.workerLabel || (typeof workerRec?.label === 'string' && workerRec.label ? workerRec.label : null);
    goals.notifyEvent?.(event.projectId, workerLabel ? { ...event, workerLabel } : event);
  });
  dashboard.activateAfterLoad();
  async function runGoalAction(action) {
    openForBusiness(); goalActions++;
    try { return await action(); } finally { goalActions--; }
  }
  async function invokeProjectGoal(action, args, ctx) {
    const p = projects.get(args?.projectId);
    if (p?.meta.schemaVersion === 2) check(!['wait', 'continue_work'].includes(action), 'PROJECT_TOOL_DENIED');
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
  function goalReply(result) {
    if (!result?.main?.privatePool) return result;
    const keys = ['projectId', 'managed', 'state', 'goalId', 'generation', 'nextControlAt', 'nextAuditAt',
      'lastAuditAt', 'due', 'ack', 'completion', 'completionSemantics', 'error', 'continuationBudget',
      'workerCleanupKnown', 'goalCleanupPending', 'sendInFlight', 'persistenceFailed', 'researchMode', 'researchModeGuidance'];
    const view = Object.fromEntries(keys.filter(k => Object.hasOwn(result, k)).map(k => [k, result[k]]));
    const { workerStop, workerStopReconciliation } = result;
    if (workerStop) view.workerStop = { state: workerStop.state, cleanupPending: workerStop.cleanupPending,
      ...(Number.isSafeInteger(workerStop.generation) && { generation: workerStop.generation }) };
    if (workerStopReconciliation) {
      const { targets, ...summary } = workerStopReconciliation;
      view.workerStopReconciliation = { ...summary, targets: targets?.map(({ runId, complete, state, reasons }) =>
        ({ runId, complete, state, reasons })) ?? null };
    }
    if (result.send) view.lastSend = { state: result.send.state, generation: result.send.generation, at: result.send.at };
    return view;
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
      await dashboard.syncGoalActiveDashboard(projects.get(result.projectId), result, ctx, action);
    }
    if (action === 'stop' && args?.projectId) {
      await explorerService?.stopProject(args.projectId).catch(() => {});
    }
    return goalReply(result);
  }
  async function checkMainMode(ctx, team, projectId, tool) {
    const p = await boundMain(ctx, { readOnly: true });
    const privatePool = p.meta.schemaVersion === 2;
    check((projectId === undefined || projectId === p.meta.projectId)
      && (!privatePool || p.meta.main?.privatePool === true), 'PROJECT_MAIN_DENIED');
    if (tool === 'math_child_subgoal') check(!!p.meta.parentProjectId, 'PROJECT_MAIN_DENIED');
    else check(privatePool === team && !(tool === 'math_team_subgoal' && p.meta.parentProjectId), 'PROJECT_MAIN_DENIED');
    return privatePool;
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
      dashboard.syncMainGoalResumeDashboard(p, result);
    } else if (action === 'complete' && result?.state === 'completed') {
      dashboard.syncMainGoalCompleteDashboard(p, result);
    }
    return goalReply(result);
  }


  async function authorizeProofSource(projectId, ctx) {
    const p = get(projectId);
    check(await authorize(p, ctx, false, undefined, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
  }

  return Object.freeze({ create, resumeSetup, checkMainMode, authorizeProofSource, teamCommand: dispatch.command, privateProjectList: roster.privateProjectList,
    privateProjectSettings: roster.privateProjectSettings, staffing: roster.staffing, researcher: roster.researcher,
    authorizeOperator, operatorRead, operatorSave, list, status, ipcUsage, setMaxRounds, setResearchMode, configureWorkers, attachReference, detachReference, assign, start, stop, result: (args, ctx) => result(args, ctx, null, true), graph, dashboardSnapshot, workerModels, finalize, summary, summaryStatus, summaryResult, summaryStop,
    dashboardOverview, readDashboard: (args, ctx) => readDashboard(args, ctx), authorizeDashboardView, dashboardFollow, dashboardUnfollow,
    projectWorkerResultGuard,
    verificationReads, recheck, reconcileRuns, doctor, invoke, handles, boundProjectId, horizonMain, horizonTarget, horizonReceipt, setHorizonRevocationNotifier, handlesExplorer, invokeExplorer, handlesRefiner, invokeRefiner, goal, mainGoal, workspaceMonitor, workspaceDashboard, subprojectProvenance, proofArtifacts, proofRefinement, refinement, startRefinement, startRefinementFromProposal, manageProofArtifact, decideRefinementReview, setPaperRevocationNotifier, broadcastFactRevocation,
    forkFromProof, rollbackSuccession, lineageInfo, lineages, invalidateProjectSeed, listSeedReviewAlerts, seedStatus,
    activateRestarts: () => runGoalAction(() => goals.activateRestarts()), dispose });
}
