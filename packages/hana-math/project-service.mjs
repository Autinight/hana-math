import { createPrivateResults } from './project/private-results.mjs';
import { createObjectiveRecords } from './project/objective-records.mjs';
import { createObjectiveTeam } from './project/objective-team.mjs';
import { createPrivateDispatch } from './project/private-dispatch.mjs';
import { createPrivatePool } from './private-pool.mjs';
import { createProjectRoster } from './project/roster.mjs';
// Trusted backend service. Callers must pass the Host-injected tool context,
// never a model argument named context. handles() is routing, not authority.
import { createContextStore } from './context-service.mjs';
import { createProjectMainSession } from './project-main-session.mjs';
import { createMainControlService } from './main-control-service.mjs';
import { createIdempotencyStore } from './idempotency-store.mjs';
import { createProjectLineageService } from './project-lineage-service.mjs';
import { createProjectReferenceReader } from './project-references.mjs';
import {
  BASE,
  PROJECT_CORE_QUEUE_WAIT_MS,
  PROJECT_CONTROL_MS,
  failure,
  check,
  fields,
  code,
  workersOf,
  assertNotSuperseded,
  setupTaskSettled,
  startupSettled,
  boundedFor,
  mathematicalUnsettled,
  resourceUnsettled,
  jobUnsettled,
} from './project/primitives.mjs';
import { createProjectStore } from './project/store.mjs';
import { createResearchLibrary } from './project/library.mjs';
import { createProjectAccess } from './project/access.mjs';
import { createProjectMainHandoff } from './project/main-handoff.mjs';
import { createProjectWorkerControl } from './project/worker-control.mjs';
import { createCoverageTasks } from './project/coverage-tasks.mjs';
import { createProjectRefinementOrchestration } from './project/refinement-orchestration.mjs';
import { createProjectSuccession } from './project/succession.mjs';
import { createProjectWorkspaceDashboard } from './project/workspace-dashboard.mjs';
import { createProjectCoreQueue } from './project/core-queue.mjs';
import { createProjectProofs } from './project/proof-coordination.mjs';
import { createProjectDoctor } from './project/doctor.mjs';
import { createProjectSummary } from './project/summary.mjs';
import { createProjectCompletion } from './project/completion.mjs';
import { createProjectConfiguration } from './project/configuration.mjs';
import { createProjectMainTools } from './project/main-tools.mjs';
import { createGoalRecovery } from './project/goal-recovery.mjs';
import { createProjectSetup, taskReceipt } from './project/setup.mjs';

export async function createProjectService(sdk, { pool = createPrivatePool(sdk), directorAccess, contexts, profiles, research, createCore, literature, createMainSession = createProjectMainSession, summaryWriter, timeouts = {}, onSuccessionPhase = null } = {}) {
  check(contexts?.prepare && contexts?.prepareProjectWorkspace && contexts?.assignWorkerTask && profiles && research?.startWorkerRun
    && research?.projectWorkerStatus && research?.stopProjectWorker && typeof createCore === 'function' && literature?.search
    && typeof createMainSession === 'function', 'PROJECT_DEPENDENCY_MISSING');
  const positiveMs = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback;
  const CONTROL_MS = positiveMs(timeouts.controlMs, PROJECT_CONTROL_MS), CORE_QUEUE_WAIT_MS = positiveMs(timeouts.coreQueueWaitMs, PROJECT_CORE_QUEUE_WAIT_MS);
  const bounded = (promise, ms = CONTROL_MS) => boundedFor(promise, ms);
  const { dataDir } = sdk;
  const store = createContextStore(dataDir);
  const idempotency = createIdempotencyStore({ dataDir });
  const lineages = createProjectLineageService({ dataDir });
  let goals = null, dashboard = null, workerObservation = null, mainHandoff = null;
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
  const projectStore = createProjectStore({ store, dataDir, lineages, peekGoalState });
  const {
    projects, damaged, freshProjects, location, wrap, save,
    migrateMainSessionPath, commitRecoveredSetup, track, targetExclusive, get, coreGate, view,
    resolveProofProjectState, ensureProjectDetails,
  } = projectStore;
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
        throw failure('PROJECT_REFERENCE_UNAVAILABLE');
      }
    },
  });
  const verifyGoalCoverage = input => research.verifyGoalCoverage(input);
  const isArchived = (id, family) => library.isArchived(id, family);
  const {
    proofArtifacts, proofRefinement, withFactMutationLock, setHorizonRevocationNotifier,
    setPaperRevocationNotifier, broadcastFactRevocation, broadcastMainCorrection,
  } = createProjectProofs({
    sdk, store, createCore, resolveProofProjectState, dataDir, isArchived,
    verifyGoalCoverage,
    syncRefinementScope: (...args) => research.syncRefinementScope?.(...args),
  });
  let closing = false, disposed = false, disposal, disposeComplete = false;

  let offWorkerEvents, offPoolSettlement, offRoster;

  function openForBusiness() { check(!closing, 'PROJECT_DISPOSED'); }
  function live(p, publication = false) {
    if (!(publication && dashboard?.isDrainingPublication() === true && !disposed)) openForBusiness();
    check(!p.persistenceFailed, 'PROJECT_PERSISTENCE_FAILED');
  }
  function ready(p, publication = false) { live(p, publication); check(p.meta.state === 'ready' && p.meta.main?.state === 'ready' && p.meta.main.identityConfirmed === true, 'PROJECT_NOT_READY'); }
  const access = createProjectAccess({
    sdk,
    isArchived,
    store,
    dataDir,
    bounded,
    projects,
    get,
    live,
    openForBusiness,
    isDisposeComplete: () => disposeComplete,
    ensureProjectDetails,
    migrateMainSessionPath,
    location,
    view: p => roster.publicProject(p),
    getFollowState: p => dashboard.getFollowState(p),
    peekGoalState,
    originalDashboardRecoveryMain: p => dashboard.originalDashboardRecoveryMain(p),
    taskReceipt,
  });
  const {
    listAgents, ownSessions,
    orderedOperator, readOperatorAnswers, externalCaller, authorizeOperator, operatorRead, operatorSave,
    authorize, boundMain, horizonReceipt,
    handles, paperCreatorGuard, list,
  } = access;
  const library = createResearchLibrary({
    projects, store, location, get, track, proofArtifacts, getGoals: () => goals,
    openForBusiness, authorize, externalCaller, directorAccess,
  });
  const records = createObjectiveRecords({ store, pool });
  const teamStatus = pid => dispatch.teamStatus(get(pid), records.summaries, true);
  async function objectiveContext(pid) {
    const p = get(pid);
    if (p.recoveringSetup) await records.ensureFreeExploration(pid, () => live(p));
    return records.snapshot(pid, { includeMemory: false });
  }
  const roster = createProjectRoster({ sdk, pool, directorAccess, get, projects, isArchived, store, location, objectiveContext, referenceReader, getGoals: () => goals,
    live, openForBusiness, authorizeOperator, reconcileLease: (tx, lease) => dispatch.reconcileLease(tx, lease) });
  const coreQueue = createProjectCoreQueue({
    sdk,
    store,
    createCore,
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
    queueSeedCore,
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
    library,
    objectiveSnapshot: records.snapshot,
    refinementSnapshot: projectId => dispatch.refinementSnapshot(projectId),
    sdk,
    store,
    dataDir,
    research,
    createCore,
    lineages,
    proofArtifacts,
    proofRefinement,
    bounded,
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
    taskReceipt, reconcileSetupTask: (...args) => reconcileSetupTask(...args),
    isClosing: () => closing,
    isDisposed: () => disposed,
    getGoalActions: () => pendingGoalActions(),
    getWorkerObservation: () => workerObservation,
    getGoalDashboard: () => (goals ? goalDashboardView : null),
    isReportsShutdownIdle: () => dashboardShutdownIdle(),
  });
  await dashboard.loadArchive();
  const {
    nextMonitorActivation,
    followConsent,
    revokeWorkspaceGrant,
    publisher,
    dashboardFollow,
    dashboardUnfollow,
    dashboardSnapshot,
    readDashboard,
    dashboardOverview,
    authorizeDashboardView,
    grantWorkspaceDashboard,
    invalidateDashboardProjectAvailability,
    workspaceMonitor,
    workspaceDashboard,
  } = dashboard;
  const workerControl = createProjectWorkerControl({
    research, createCore, bounded, projects, freshProjects, dashboardViewAdmissions,
    get, openForBusiness, live, ready, coreGate, save, view, authorize, boundMain, publisher,
    isClosing: () => closing,
    isDisposeComplete: () => disposeComplete,
    inspectMainHandoff: input => mainHandoff.inspectMainHandoff(input),
  });
  workerObservation = Object.freeze({
    waitingForPublication: workerControl.waitingForPublication,
    historicalRunRefs: workerControl.historicalRunRefs,
  });
  const {
    workerRunsStartedHere,
    control, jobStatus, refreshWorker, historicalRunRefs,
    verificationReads, recheck, status: workerStatus,
    captureWorkerStopScope, observeWorkerStopScope, stopWorkersInternal,
    isAnyWorkerBusy,
  } = workerControl;
  async function registerMainEvent(event) {
    check(await goals.notifyEvent(event.projectId, event, { confirmRegistration: true }), 'MAIN_RESULT_UNCONFIRMED');
  }
  const results = createPrivateResults({
    sdk, pool, store, get, registerMainEvent, live, bounded, freshProjects, profiles, save,
    readProjectWorkerDiagnostic: (id, runId) => research.readProjectWorkerDiagnostic(id, runId),
  });
  const dispatch = createPrivateDispatch({
    recoverResults: results.recover,
    onObjectiveReserved: (pid, leases, leader) => {
      goals.notifyResearchState(pid, leases[0].objectiveId);
      return objectives.reserved(pid, leases, leader);
    },
    onRefinementStopped: exit => {
      const p = projects.get(exit.projectId);
      if (!p || closing) return;
      track(p, proofRefinement.recordWorkerExit(exit))
        .catch(error => sdk.logger?.warn?.('Refinement stop recording failed', { code: code(error) }));
    },
    onSettled: receipt => {
      const p = projects.get(receipt.projectId);
      if (!p || closing) return;
      track(p, results.settle(p, receipt));
      if (receipt.snapshot?.objectiveId) track(p, objectives.departed(receipt)
        .catch(() => { p.unconfirmedResults = true; })
        .finally(() => goals.notifyResearchState(receipt.projectId)));
    },
    pool, store, workerControl, roster, contexts, research, controlMs: CONTROL_MS,
    getGoals: () => goals, ready, track, save, bounded, authorize, coreGate, isClosing: () => closing });

  const objectives = createObjectiveTeam({ records, dispatch, ready, queueCore, registerMainEvent });
  research.connectObjectives?.(objectives);

  async function reconcileRuns(args, ctx) {
    const result = await workerControl.reconcileRuns(args, ctx);
    if (result.mode === 'apply') {
      const settled = new Set(result.runs.filter(run => run.settled).map(run => run.runId));
      if (settled.size) await dispatch.reconcile(result.projectId, settled);
    }
    return result;
  }

  async function stop(args, ctx) {
    const p = get(args.projectId);
    fields(args, ['projectId', 'researcher', 'force'], ['projectId']);
    check(!Object.hasOwn(args, 'force') || typeof args.force === 'boolean', 'PROJECT_INVALID_INPUT');
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    live(p);
    await dispatch.operatorStop(p, args, () => live(p));
    return p.meta.state === 'ready' ? dispatch.status(p, ctx) : roster.status(p);
  }

  async function status(projectId, ctx) {
    const result = await workerStatus(projectId, ctx);
    const p = get(result.projectId);
    if (disposeComplete || p.meta.state !== 'ready') return roster.status(p);
    return objectives.status(p, ctx);
  }

  await projectStore.loadAll();
  await library.load();
  const { summary, summaryStatus, summaryResult, summaryStop, evaluation, invokeEvaluator,
    dispose: disposeReports, dashboardShutdownIdle } = await createProjectSummary({
    reportResult, requireSnapshot, get, sdk, store, summaryWriter, snapshot: records.snapshot, profiles, directorAccess, queueCore,
    teamStatus: dispatch.teamStatus, freshProjects, authorize, projects, live, location, track,
  });
  const {
    create, getStartupKickoff, onStartupKickoffAccepted, reconcileSetupTask, unschedule, settle,
    hasSetupAbortOwner, closeSetupAdmission, closeRegistration,
  } = await createProjectSetup({
    sdk, store, bounded, contexts, createMainSession, profiles, projects, freshProjects, wrap, save, location,
    live, track, openForBusiness, isClosing: () => closing, paperCreatorGuard, externalCaller, orderedOperator,
    readOperatorAnswers, invalidateDashboardProjectAvailability, grantWorkspaceDashboard,
    startFromSetup: (...args) => goals.startFromSetup(...args),
    startupAccepted: (...args) => goals.startupAccepted(...args),
    failSetup: (...args) => goals.failSetup(...args), readRoster: pool.roster, kickoff: roster.kickoff,
    staffing: roster.staffing, initializeObjectives: records.initialize,
    assertObjectiveReferences: referenceReader.assertObjectiveReferences,
    revokeWorkspaceGrant,
  });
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
    closeSetupAdmission();
    await coverageTasks.dispose();
    try {
      await dashboard.drainPublication();
    } catch { /* Timed out or refused publication does not hold shutdown open. */ }
    finally { dashboard.endDrainPublication(); disposed = true; dashboard.closePublisher(); }
    cancelQueuedCalls();
    const errors = []; let mainControlCleanupPending = true, summaryWriterCleanupPending = false;
    try { const outcome = await goals.dispose(); mainControlCleanupPending = outcome.cleanupPending; errors.push(...outcome.errors); }
    catch (error) { errors.push({ code: code(error) }); }
    try {
      const outcome = await bounded(disposeReports()); summaryWriterCleanupPending = outcome.cleanupPending;
      errors.push(...outcome.errors);
    } catch (error) { summaryWriterCleanupPending = true; errors.push({ code: code(error) }); }
    for (const p of projects.values()) {
      p.setupPermit = false; p.nonce = null;
      const ownsSetup = freshProjects.has(p);
      if (ownsSetup && p.meta.state !== 'ready') { p.meta.state = 'unconfirmed'; p.meta.error ||= 'PROJECT_SETUP_INTERRUPTED'; }
      try { if (ownsSetup && p.meta.scheduleId) await bounded(unschedule(p, p.meta.scheduleId)); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      try { if (p.core) await p.core.dispose(); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      for (const worker of workersOf(p.meta)) {
        if (!worker.lastRun || workerRunsStartedHere.get(worker) !== worker.lastRun) continue;
        if (!worker.stopRequested
          && worker.runOwnership?.[worker.lastRun]?.kind === 'goal') continue; // ResearchService records DISPOSED.
        try { await refreshWorker(p, worker, { stop: { force: true } }); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      }
      try { await bounded(Promise.allSettled([...p.jobs, ...(p.readJobs ?? [])])); await p.writes; await p.coreWrites; await p.targetWrites.catch(() => {});
        if (ownsSetup && p.meta.taskSettlement !== 'confirmed') {
          if (p.meta.state === 'ready' && startupSettled(p.meta.startup?.state)) await reconcileSetupTask(p);
          else await settle(p, false);
        }
      } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
    }
    for (const close of [closeRegistration, referenceReader.dispose, proofRefinement.dispose, proofArtifacts.dispose]) {
      try { await close(); }
      catch (error) { errors.push({ code: code(error) }); }
    }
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
    projects,
    freshProjects,
    hasSetupAbortOwner,
    followConsent,
    revokeWorkspaceGrant,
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
    externalCaller,
    ensureProjectDetails,
    taskReceipt, reconcileSetupTask,
    jobStatus,
    historicalRunRefs,
    reconcileCleanupOnlyRuns,
    recoverObjectives: dispatch.recoverObjectives,
    invalidateDashboardProjectAvailability,
    getGoals: () => goals,
  });
  const { inspectMainHandoff, checkRetiredMain, resumeWithNewMain, resumeSetup, acceptMainRebind, recoveryReadiness: checkMainReadiness, requireIdleWorkers } = mainHandoff;
  const coverageTasks = createCoverageTasks({ sdk, bounded, openForBusiness, get, live });
  const refinementOrchestration = createProjectRefinementOrchestration({
    scheduleCoverage: coverageTasks.schedule,
    sdk, pool, dispatch,
    store,
    dataDir,
    profiles,
    literature,
    idempotency,
    proofArtifacts,
    proofRefinement,
    bounded,
    projects,
    get,
    openForBusiness,
    live,
    ready,
    resolveProofProjectState,
    authorize,
    paperCreatorGuard,
    listAgents,
    ownSessions,
    requireIdleWorkers,
    refreshWorker,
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
    initializeObjectives: records.initialize,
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
    queueSeedCore,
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
  async function reconcileCleanupOnlyRuns(p, options) {
    const settled = await workerControl.reconcileCleanupOnlyRuns(p, options);
    if (!options.stopScope) return;
    options.guard();
    const released = !settled.size || await dispatch.reconcile(p.meta.projectId, settled);
    options.guard();
    check(released && options.stopScope.targets.every(({ runId }) => runId === null || settled.has(runId)), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
  }
  const { verifyCompletion, pinCompletion, onComplete } = createProjectCompletion({
    boundMain, dataDir, store, location, queueCore, get, proofArtifacts, withFactMutationLock,
    scheduleCoverage: coverageTasks.schedule, verifyGoalCoverage,
    syncMainGoalCompleteDashboard: dashboard.syncMainGoalCompleteDashboard,
  });
  const { getMainBinding, recoveryReadiness } = createGoalRecovery({
    sdk, profiles, get, ready, live, authorize, save, freshProjects, reconcileCleanupOnlyRuns,
    isActive: id => goals.isActive(id), checkReadiness: checkMainReadiness, readRoster: pool.roster,
    withRecipientTools: results.withRecipientTools, recoverResults: results.recover,
    recoverObjectives: dispatch.recoverObjectives, reconcile: dispatch.reconcile,
    ensureFreeExploration: records.ensureFreeExploration,
  });
  goals = await createMainControlService(sdk, {
    verifyRecipient: results.verifyRecipient, checkOutstanding: results.checkOutstanding, teamStatus,
    includesProject: id => projects.has(id),
    nextMonitorActivation,
    recoveryReadiness, getMainBinding, getStartupKickoff, onStartupKickoffAccepted,
    onDashboardTerminal: publisher.notify,
    captureWorkerStopScope, observeWorkerStopScope,
    getResearchMode: projectId => get(projectId).meta.researchMode ?? 'default',

    authorize: async (ctx, { projectId, action }) => {
      const p = get(projectId);
      const actor = await authorize(p, ctx, false, undefined, { readOnly: action === 'status' });
      if (action !== 'status') assertNotSuperseded(p);
      // Pause clears the Goal's historical flag, not the Project's settlement obligation.
      if (action === 'resume' && !setupTaskSettled(p.meta)) {
        check(actor === 'creator', 'PROJECT_RECOVERY_UNSETTLED');
        await reconcileSetupTask(p, ctx, 'PROJECT_RECOVERY_UNSETTLED');
      }
      return actor;
    },
    inspectMainHandoff,
    checkRetiredMain: async input => {
      const p = get(input.projectId);
      await reconcileCleanupOnlyRuns(p, { stopScope: input.stopScope, guard: () => input.guard(false) });
      return checkRetiredMain(input);
    },
    acceptMainRebind,

    verifyCompletion, pinCompletion, onComplete, coverageTasks,
    stopWorkers: async (_ctx, { projectId, force, scope, main, guard }) => {
      if (!scope) return stopWorkersInternal(projectId, force);
      const p = get(projectId);
      await reconcileCleanupOnlyRuns(p, { stopScope: scope, force, guard: () => {
        guard();
        check(['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(key => p.meta.main?.[key] === main[key]), 'PROJECT_RECOVERY_CHANGED');
      } });
      return { requested: true, cleanupPending: false };
    },
  });
  const { invokeObjective, invoke, goal, pendingGoalActions } = createProjectMainTools({
    boundMain, ready, freshProjects, store, track, queueCore, authorize, withFactMutationLock,
    broadcastMainCorrection, openForBusiness, projects, resumeWithNewMain, peekGoalState,
    invokeGoal: goals.invoke, isActive: goals.isActive, teamStatus: objectives.status,
    invokeTeam: objectives.main, notifyCorrection: objectives.corrected, reconcile: dispatch.reconcile,
    recoverObjectives: dispatch.recoverObjectives, notifyDashboard: publisher.notify,
    readReference: referenceReader.readObjective, syncGoalActiveDashboard: dashboard.syncGoalActiveDashboard,
    searchLiterature: literature.search,
  });
  const { doctor } = createProjectDoctor({
    damaged, get, openForBusiness, bounded, authorize,
    readWorkerDiagnostic: workerControl.readWorkerDiagnostic, goalDiagnostic: goals.diagnostic,
    authorizedNames: pool.authorizedNames,
  });
  const { setResearchMode, attachReference, detachReference } = createProjectConfiguration({
    get, paperCreatorGuard, ready, authorize, track, withFactMutationLock, save,
    assertObjectiveReferences: referenceReader.assertObjectiveReferences,
    notifyResearchModeChanged: goals.notifyResearchModeChanged, notifyDashboard: publisher.notify,
  });
  offRoster = pool?.subscribe?.(event => {
    const p = projects.get(event.projectId);
    if (p && !closing) track(p, roster.update(event)).catch(() => {});
  });
  if (typeof research.subscribeProjectWorkerSettlement === 'function') {
    offPoolSettlement = research.subscribeProjectWorkerSettlement(projectId => {
      const p = projects.get(projectId);
      if (p && !closing) track(p, dispatch.reconcile(projectId)).catch(() => {});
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
    if (!proj || closing) return;
    if (event.kind === 'fact_accepted') track(proj, results.fact(proj, event));
    goals.notifyResearchState(event.projectId, event.resumedObjectiveId);
  });
  dashboard.activateAfterLoad();

  async function authorizeProofSource(projectId, ctx) {
    const p = get(projectId);
    check(await authorize(p, ctx, false, undefined, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
  }

  function canMountPaperSource(projectId) {
    const meta = projects.get(projectId)?.meta;
    return meta?.state === 'ready' && meta.lifecycle !== 'staging';
  }

  return Object.freeze({ create, resumeSetup, authorizeProofSource, canMountPaperSource, invokeObjective, evaluation, invokeEvaluator, privateProjectList: roster.privateProjectList,
    library: library.tool, isArchived,
    privateProjectSettings: roster.privateProjectSettings, staffing: roster.staffing, researcher: roster.researcher,
    authorizeOperator, operatorRead, operatorSave, list, status, ipcUsage, setResearchMode, attachReference, detachReference, stop, result: (args, ctx) => result(args, ctx, null, true), graph, dashboardSnapshot, finalize, summary, summaryStatus, summaryResult, summaryStop,
    dashboardOverview, readDashboard, authorizeDashboardView, dashboardFollow, dashboardUnfollow,
    verificationReads, recheck, reconcileRuns, doctor, invoke, handles, horizonReceipt, setHorizonRevocationNotifier, handlesRefiner, invokeRefiner, goal, workspaceMonitor, workspaceDashboard, proofArtifacts, proofRefinement, refinement, startRefinement, startRefinementFromProposal, manageProofArtifact, decideRefinementReview, setPaperRevocationNotifier, broadcastFactRevocation,
    forkFromProof, rollbackSuccession, lineageInfo, lineages, invalidateProjectSeed, listSeedReviewAlerts, seedStatus,
    dispose });
}
