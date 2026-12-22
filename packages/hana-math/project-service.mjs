import { createPrivateResults } from './project/private-results.mjs';
import { createObjectiveRecords } from './project/objective-records.mjs';
import { createObjectiveTeam } from './project/objective-team.mjs';
import { validateMainTool } from './objective-tools.mjs';
import { createPrivateDispatch } from './project/private-dispatch.mjs';
import { createPrivatePool } from './private-pool.mjs';
import { createProjectRoster } from './project/roster.mjs';
// Trusted backend service. Callers must pass the Host-injected tool context,
// never a model argument named context. handles() is routing, not authority.
import { randomUUID, randomBytes } from 'node:crypto';
import { createContextStore, contextId } from './context-service.mjs';
import { normalizeProjectCoreArguments } from './project-core-access.mjs';
import { createProjectMainSession, ensureProjectMainGoalTools, needsMainToolUpgrade, upgradeProjectMainTools } from './project-main-session.mjs';
import { createMainControlService } from './main-control-service.mjs';
import { MATERIAL_READ, readMaterial } from './material-read.mjs';
import { DEFAULT_LANGUAGE, LANGUAGE } from './human-summary.mjs';
import { createProjectReportService } from './project-report-service.mjs';
import { RUN_RESOURCE_FLAGS, runSettlementState } from './worker-stop-reconciliation.mjs';
import { isResearcherId } from './project-workers.mjs';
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
import { extractProjectTitle, formatMainSessionTitle } from './session-naming.mjs';
import { createProofArtifactService, completionTarget, readClosureFacts } from './proof-artifact-service.mjs';
import { createProofRefinementService } from './proof-refinement-service.mjs';
import {
  APP, BASE, HANDLER, TASK_ID, PROJECT_CORE_QUEUE_WAIT_MS, PROJECT_CONTROL_MS,
  object, copy, failure, check, fields, text, json, code, factPageChanged,
  workersOf, assertNotSuperseded, isProjectSuperseded,
  startupSettled, workerRecordValid, validResearchMode,
  invocation, boundedFor, mathematicalUnsettled, resourceUnsettled, coreUnsettled,
  jobUnsettled,
} from './project/primitives.mjs';
import { createProjectStore } from './project/store.mjs';
import { createProjectAccess } from './project/access.mjs';
import { createProjectMainHandoff } from './project/main-handoff.mjs';
import { createProjectWorkerControl } from './project/worker-control.mjs';
import { createProjectRefinementOrchestration } from './project/refinement-orchestration.mjs';
import { createProjectSuccession, originalProblem } from './project/succession.mjs';
import { createProjectWorkspaceDashboard } from './project/workspace-dashboard.mjs';
import { createProjectCoreQueue } from './project/core-queue.mjs';

export async function createProjectService(sdk, { pool = createPrivatePool(sdk), directorAccess, contexts, profiles, research, createCore, literature, createMainSession = createProjectMainSession, summaryWriter, deferHistoricalWork = false, timeouts = {}, onSuccessionPhase = null } = {}) {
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
  let goals = null, reports = null, dashboard = null, workerObservation = null, mainHandoff = null, refinementOrchestration = null;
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
    resolveProjectState: async projectId => {
      const info = await resolveProofProjectState(projectId);
      if (info.state === 'completed') {
        try { info.problemText = originalProblem(await store.readJson(`${BASE}/${projectId}/input.json`)); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          info.problemText = null; // Historical artifacts are readable, but cannot certify a missing goal.
        }
      }
      return info;
    },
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
  async function broadcastFactRevocation({ projectId, revokedFactIds = [], invalidProofs = [], reason = '', actor = 'main', skipBranchMark = false } = {}, internalGrant = null) {
    const revList = Array.isArray(revokedFactIds) ? [...new Set(revokedFactIds.filter(Boolean))] : [];
    if (!projectId || !revList.length && !invalidProofs.length) {
      return { projectId: projectId || null, revokedFactIds: [], affectedArtifacts: [], affectedBranches: [], affectedPapers: [] };
    }
    let affectedArtifacts = [];
    try {
      const refreshed = await proofArtifacts.list({ projectId, refreshValidity: true });
      affectedArtifacts = (refreshed.artifacts || [])
        .filter(({ currentValidity: v }) => v?.status === 'invalid' && (v.revokedFactIds?.some(id => revList.includes(id))
          || invalidProofs.some(({ factId, proofId }) => v.revokedProofs?.[factId] === proofId)))
        .map((a) => ({
          artifactId: a.artifactId,
          artifactFamilyId: a.artifactFamilyId,
          artifactKind: a.artifactKind,
          isCanonical: a.isCanonical,
          revokedFactIds: a.currentValidity.revokedFactIds,
          revokedProofs: a.currentValidity.revokedProofs,
        }));
    } catch { /* non-fatal broadcast */ }

    let affectedBranches = [];
    if (!skipBranchMark) {
      try {
        const br = await proofRefinement.markRevokedFactsImpact(
          { projectId, revokedFactIds: revList, affectedArtifacts, reason, actor },
          internalGrant === INTERNAL_REVOKE_AUTHORITY ? INTERNAL_REVOKE_AUTHORITY : null,
        );
        affectedBranches = br.affectedBranches || [];
      } catch { /* non-fatal broadcast */ }
    }

    let affectedPapers = [];
    if (typeof paperRevocationNotifier === 'function') {
      try {
        const pr = await paperRevocationNotifier({ projectId, revokedFactIds: revList, invalidProofs, reason });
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
    onFactsRevoked: async ({ projectId, revokedFactIds, invalidProofs = [], reason, actor }) => broadcastFactRevocation({
      projectId,
      revokedFactIds,
      invalidProofs,
      reason,
      actor,
      skipBranchMark: true,
    }),
  });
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
    get,
    live,
    ready,
    openForBusiness,
    isDisposeComplete: () => disposeComplete,
    ensureProjectDetails,
    migrateMainSessionPath,
    location,
    view: p => roster.publicProject(p),
    getFollowState: p => dashboard.getFollowState(p),
    peekGoalState,
    originalDashboardRecoveryMain: p => dashboard.originalDashboardRecoveryMain(p),
    taskReceipt: (p, task) => taskReceipt(p, task),
  });
  const {
    listAgents, ownSessions,
    orderedOperator, readOperatorAnswers, externalCaller, authorizeOperator, operatorRead, operatorSave,
    authorize, boundMain, horizonReceipt,
    handles, paperCreatorGuard, list,
  } = access;
  const records = createObjectiveRecords({ store, pool });
  const teamStatus = pid => dispatch.teamStatus(get(pid), records.summaries);
  async function objectiveContext(pid) {
    const p = get(pid);
    if (p.recoveringSetup) await records.ensureFreeExploration(pid, () => live(p));
    return records.snapshot(pid, { includeMemory: false });
  }
  const roster = createProjectRoster({ sdk, pool, directorAccess, get, projects, store, location, objectiveContext, referenceReader, getGoals: () => goals,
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
    objectiveSnapshot: records.snapshot,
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
    research, createCore, bounded, deferHistoricalWork, projects, freshProjects, dashboardViewAdmissions,
    get, openForBusiness, live, ready, coreGate, save, view, authorize, boundMain, publisher,
    isClosing: () => closing,
    isDisposeComplete: () => disposeComplete,
    isDisposeScopeObservation: () => disposeScopeObservation,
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
  const results = createPrivateResults({ sdk, pool, store, research, get, getGoals: () => goals, live, bounded, freshProjects });
  const dispatch = createPrivateDispatch({
    recoverResults: results.recover,
    onObjectiveReserved: (pid, ...args) => {
      goals.notifyResearchState(pid, true);
      return objectives.reserved(pid, ...args);
    },
    onSettled: receipt => {
      const p = projects.get(receipt.projectId);
      if (!p || closing) return;
      track(p, results.settle(p, receipt));
      if (receipt.snapshot?.objectiveId) track(p, objectives.departed(receipt)
        .catch(() => { p.unconfirmedResults = true; })
        .finally(() => goals.notifyResearchState(receipt.projectId)));
    },
    pool, store, workerControl, roster, contexts, research,
    getGoals: () => goals, ready, track, save, bounded, authorize, coreGate, isClosing: () => closing });

  const objectives = createObjectiveTeam({ records, dispatch, research, ready, queueCore, getGoals: () => goals });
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
    if (disposeComplete || p.meta.state !== 'ready') return roster.status(p);
    return objectives.status(p, ctx);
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
      if (input.startGoal !== false) await pool.roster(p.meta.projectId, { validate: true });
      const createMain = () => createMainSession(setupSdk, { profiles, cwd, kind,
        privatePool: true, ...(mainTitle ? { title: mainTitle } : {}), onState: async state => {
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
          const kickoff = await roster.kickoff(p, goalInfo);
          const sending = track(p, withSetupPermit(p, () => {
            closeSetupAbort(p); // Startup is being dispatched and cannot be unsent.
            return sdk.sessions.send({ sessionId: binding.sessionId, text: kickoff });
          }));
          const sent = await bounded(sending);
          check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath
            && (!sent.sessionId || sent.sessionId === binding.sessionId)
            && (!sent.sessionRef || sent.sessionRef.sessionId === binding.sessionId && sent.sessionRef.sessionPath === binding.sessionPath), 'PROJECT_STARTUP_UNCONFIRMED');
          await goals.startupAccepted(p.meta.projectId, goalInfo);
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
    fields(input, ['problem', 'title', 'operatorProfile', 'researchMode', 'startGoal', 'referenceProjects', 'researchers', 'capacity'], ['problem']); text(input.problem); if (input.operatorProfile !== undefined) text(input.operatorProfile);
    const { researchMode = 'default', researchers, capacity, ...setupInput } = input;
    const hasRoster = researchers !== undefined || capacity !== undefined;
    check(input.startGoal === false || hasRoster, 'POOL_ROSTER_REQUIRED');
    if (hasRoster) {
      check(Array.isArray(researchers), 'POOL_ROSTER_REQUIRED');
      check(Number.isSafeInteger(capacity) && capacity > 0, 'POOL_INVALID_CAPACITY');
    }
    check(validResearchMode(researchMode), 'PROJECT_INVALID_INPUT');
    if (Object.hasOwn(input, 'title')) text(input.title, 160);
    if (Object.hasOwn(input, 'startGoal')) check(typeof input.startGoal === 'boolean', 'PROJECT_INVALID_INPUT');
    const referenceProjects = Object.hasOwn(input, 'referenceProjects')
      ? normalizeReferenceProjects(input.referenceProjects)
      : [];
    invocation(ctx); openForBusiness();
    await referenceReader.assertObjectiveReferences(referenceProjects);
    const caller = await externalCaller(ctx, 'PROJECT_CREATOR_DENIED');
    openForBusiness();
    const { callToken, sessionPath } = ctx;
    const projectId = `project-${randomUUID()}`;
    const projectTitle = extractProjectTitle(input.problem, input.title);
    const p = wrap({ schemaVersion: 2, projectId, ...(projectTitle ? { title: projectTitle } : {}), revision: 0, state: 'queued', creator: null, taskId: null, taskCreation: 'not-attempted',
      taskSettlement: 'pending', main: null, startup: { state: 'not-sent' }, error: null, researchMode,
      collaboration: 'objective',
      ...(referenceProjects.length ? { referenceProjects } : {}),
      assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
      researchers: [] });
    projects.set(projectId, p);
    try {
      if (hasRoster) await roster.staffing('initial', { projectId, researchers, capacity, expectedRevision: 0 }, ctx);
      await store.mkdir(`${BASE}/${projectId}`, true); // exclusive creation, not a lookup of an older project
      await records.initialize(projectId);
      freshProjects.add(p);
      await store.write(location(p, 'input.json'), json(setupInput)); await save(p);
      p.meta.taskCreation = 'pending'; await save(p);
      const creating = track(p, Promise.resolve().then(() => {
        live(p); check(caller.isCurrent(), 'PROJECT_CREATOR_DENIED');
        return sdk.tasks.create({ scope: 'session', callToken, delivery: 'next-step', handlerKey: HANDLER,
          label: 'Math project setup', metadata: { projectId } });
      }).then(async task => {
        check(task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step' && task.metadata?.projectId === projectId
          && typeof task.taskId === 'string' && TASK_ID.test(task.taskId) && typeof task.parentSessionId === 'string' && task.parentSessionId
          && task.parentSessionPath === sessionPath, 'PROJECT_CREATOR_UNCONFIRMED');
        p.meta.creator = { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath };
        p.meta.taskId = task.taskId; p.meta.taskCreation = 'confirmed';
        if (!caller.isCurrent() || task.parentSessionId !== caller.sessionId) p.meta.creatorRejected = true;
        if (!closing && p.meta.state === 'queued') setupAbortOwners.set(task.taskId, { project: p, checking: null });
        await save(p);
        if (closing || p.meta.state !== 'queued') await settle(p, false);
        check(!p.meta.creatorRejected, 'PROJECT_CREATOR_DENIED');
        return task;
      }));
      const creatorReceipt = await bounded(creating); live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
      if (!p.meta.creatorRejected) dashboardSetupProofs.set(p, Object.freeze({ creator: p.meta.creator,
        sessionId: creatorReceipt.parentSessionId, sessionPath: creatorReceipt.parentSessionPath, taskId: creatorReceipt.taskId }));
      if (onQueued) await onQueued({ projectId, taskId: creatorReceipt.taskId });
      if (input.operatorProfile === undefined) await orderedOperator(async () => {
        // The existing setup task has verified the creator. Freeze the shared
        // profile in input.json before any setup handler can start.
        const answers = await readOperatorAnswers();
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
      if (!freshProjects.has(p)) { projects.delete(projectId); throw error; }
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
    await referenceReader.assertObjectiveReferences(normalized);
    guard();
    const now = Date.now();
    let merged;
    await save(p, meta => {
      const next = mergeReferenceProjects(meta.referenceProjects, args.referenceProjects, { selfProjectId: meta.projectId, now });
      meta.referenceProjects = next.referenceProjects;
      if (meta === p.meta) merged = next;
    });
    return {
      projectId: p.meta.projectId,
      readOnlyReference: true,
      referenceProjects: copy(merged.referenceProjects),
      addedProjectIds: merged.addedProjectIds,
      updatedProjectIds: merged.updatedProjectIds,
    };
  }
  async function detachReference(args, ctx) {
    fields(args, ['projectId', 'referenceProjectIds']);
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    detachReferenceProjects([], args.referenceProjectIds);
    let next;
    await save(p, meta => {
      const res = detachReferenceProjects(meta.referenceProjects, args.referenceProjectIds);
      if (res.referenceProjects.length) meta.referenceProjects = res.referenceProjects;
      else delete meta.referenceProjects;
      if (meta === p.meta) next = res;
    });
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
    const workers = workerCandidates.filter(worker => object(worker) && isResearcherId(worker.workerId) && workerRecordValid(worker, worker.workerId));
    const workerRecordsKnown = workers.length === workerCandidates.length;
    if (!workerRecordsKnown) runReferenceState = 'unknown';
    const issue = (code, runId, field, workerId) => issues.push({ code, ...(runId ? { runId } : {}), ...(field ? { field } : {}), ...(workerId ? { workerId } : {}) });
    const addRun = (runId, workerId) => {
      if (runId === null || runId === undefined) return;
      if (typeof runId !== 'string' || !/^run-[a-z0-9][a-z0-9-]{0,59}$/.test(runId) || !isResearcherId(workerId)) { runReferenceState = 'unknown'; issue('PROJECT_DOCTOR_RUN_REFERENCE_INVALID', null, 'runs'); return; }
      if (!owners.has(runId)) owners.set(runId, new Set()); owners.get(runId).add(workerId);
    };
    if (!workerRecordsKnown) issue('PROJECT_DOCTOR_PROJECT_UNKNOWN', null, 'workers');
    for (const worker of workers) {
      for (const runId of worker.runs) addRun(runId, worker.workerId);
      addRun(worker.lastRun, worker.workerId); addRun(worker.start.runId, worker.workerId);
    }
    const history = p.meta.assignmentHistory?.assignments;
    if (Array.isArray(history)) for (const assignment of history) addRun(own(assignment, 'lastRun'), own(assignment, 'workerId'));
    else if (p.meta.assignmentHistory !== undefined) { runReferenceState = 'unknown'; issue('PROJECT_DOCTOR_HISTORY_UNKNOWN', null, 'assignmentHistory'); }
    const runFlags = RUN_RESOURCE_FLAGS;
    for (const [runId, workerIds] of [...owners].sort(([a], [b]) => a.localeCompare(b))) {
      const workerId = workerIds.size === 1 ? [...workerIds][0] : null;
      const row = { runId, workerId, state: 'unknown', error: null,
        ...Object.fromEntries(runFlags.map(key => [key, 'unknown'])), pendingMutationCount: 'unknown', unsettledMutation: 'unknown', recoveryWarnings: [] };
      let status, reason = workerId ? null : 'PROJECT_DOCTOR_RUN_OWNER_AMBIGUOUS';
      if (workerId) try { status = await workerControl.readWorkerDiagnostic(projectId, runId); }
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
        if (actor === 'creator') row.researcher = own(status, 'researcher') ?? null;
        if (actor === 'creator' && own(status, 'lastResponseFailure')) row.lastResponseFailure = status.lastResponseFailure;
        if (actor === 'creator' && own(status, 'sessionFailure')) row.sessionFailure = status.sessionFailure;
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
      waitReason: goalMemory.waitReason ?? null, error: goalMemory.error ?? null,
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
    const projectView = {
      taskCreation: scalar(p.meta.taskCreation, ['not-attempted', 'pending', 'confirmed']),
      taskSettlement: scalar(p.meta.taskSettlement, ['pending', 'confirmed']),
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
    const visible = actor === 'creator' ? null : await pool.authorizedNames(projectId);
    guard();
    return { projectId, state: result.state, error: result.error, ready: result.ready, persistenceFailed: result.persistenceFailed,
      issues: [...new Set(issues.map(i => i.code))], readiness, goal: goalStatus,
      runs: runs.filter(x => visible ? visible.has(x.workerId) : x.workerId)
        .map(({ workerId, ...other }) => visible ? { researcher: visible.get(workerId), ...other } : other) };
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
  // Called inside withRecipientTools so a recipient cannot observe a Host
  // upgrade before its matching project receipt is durable.
  async function upgradeMainTools(p, recipient) {
    const projectId = p.meta.projectId, main = p.meta.main;
    const { sessionId, agentId } = main ?? {};
    const guard = () => {
      ready(p); assertNotSuperseded(p);
      check(get(projectId) === p && p.meta.collaboration === 'objective' && main?.privatePool === true
        && (p.meta.lifecycle == null || p.meta.lifecycle === 'active')
        && !p.rebindingMain && p.meta.mainRebind?.state !== 'creating' && p.meta.main === main
        && main.sessionId === sessionId && main.agentId === agentId
        && sessionId === recipient.sessionId && agentId === recipient.agentId, 'PROJECT_MAIN_DENIED');
    };
    guard();
    const { selection } = await upgradeProjectMainTools(sdk, { profiles, binding: p.meta.main, guard });
    guard();
    if (selection) await save(p, meta => { meta.main.toolSelection = selection; }, guard, guard);
  }

  async function invokeObjective(name, args, ctx) {
    validateMainTool(name, args);
    const readOnly = name === 'fact_get' || name === 'fact_search' || name === MATERIAL_READ || name === REFERENCE_READ_TOOL
      || name === 'fact_graph' && args.action !== 'switch_proof'
      || name === 'fact_prune' && ['preview', 'search'].includes(args.action)
      || name === 'fact_revoke' && args.action === 'preview'
      || ['goal', 'team'].includes(name) && args.action === 'status'
      || name === 'objective' && ['list', 'get'].includes(args.action)
      || ['project_notes', 'objective_notes', 'objective_memory'].includes(name) && ['read', 'search'].includes(args.action);
    const p = await boundMain(ctx, { readOnly });
    ready(p);
    // A superseded generation remains evidence. Only formal corrections may change it.
    if (!readOnly && name !== 'fact_revoke') assertNotSuperseded(p);
    check(p.meta.collaboration === 'objective' && p.meta.main.privatePool, 'PROJECT_MAIN_DENIED');
    const projectId = p.meta.projectId;
    // A restarted session task requires this Main's fresh authority. Never start
    // a replacement just to stop, release, or inspect a stopped team.
    if (!isProjectSuperseded(p.meta) && !freshProjects.has(p) && goals.isActive(projectId) && name !== 'goal'
      && !(name === 'team' && ['withdraw', 'disband'].includes(args.action))) {
      await dispatch.recoverObjectives(p, ctx, { requireAll: !readOnly });
    }
    if (name === 'goal') {
      const { action, ...payload } = args;
      check(['status', 'resume', 'stop', 'complete'].includes(action), 'PROJECT_TOOL_DENIED');
      if (action === 'complete') {
        const { goalId, generation } = goals.peekState(projectId);
        Object.assign(payload, { goalId, generation });
      }
      const result = await invokeProjectGoal(action, { ...payload, projectId }, ctx);
      if (action === 'resume' && result?.state === 'active') dashboard.syncMainGoalResumeDashboard(p, result);
      if (action === 'complete' && result?.state === 'completed') dashboard.syncMainGoalCompleteDashboard(p, result);
      return goalReply(result);
    }
    if (name === MATERIAL_READ || name === REFERENCE_READ_TOOL) {
      const actor = p.meta.main;
      const recheck = async () => {
        check(await boundMain(ctx, { readOnly: true }) === p && p.meta.main === actor, 'PROJECT_MAIN_DENIED');
        ready(p);
      };
      if (name === MATERIAL_READ) return readMaterial(store, { ...actor, projectId, role: 'main' }, args, recheck);
      return referenceReader.readObjective(projectId, args, { subject: ['main', actor.sessionId], recheck });
    }
    if (!name.startsWith('fact_')) return track(p, objectives.main(p, ctx, name, args, readOnly), { readOnly });
    const operation = 'objective_' + name;
    const input = normalizeProjectCoreArguments(operation, args);
    const call = () => queueCore(p, operation, input, ctx, true);
    if (readOnly) {
      const result = await call();
      await authorize(p, ctx, true, undefined, { readOnly: true, confirmLifecycle: true });
      return result;
    }
    const result = await withFactMutationLock(projectId, call);
    publisher?.notify(projectId);
    if (name !== 'fact_revoke') return result;
    await broadcastFactRevocation({ projectId, revokedFactIds: result.revokedFactIds, invalidProofs: result.invalidProofs,
      reason: input.reason, actor: 'main' }, INTERNAL_REVOKE_AUTHORITY);
    // Both kinds of loss remove a premise, but only an explicitly rejected statement is revoked.
    const lost = [...result.revokedFactIds, ...result.unprovedFactIds];
    // A notification failure cannot turn a successful correction into a retry.
    const notices = await objectives.corrected(projectId, { revokedFactIds: lost, invalidProofs: result.invalidProofs },
      input.reason).catch(() => ({ unconfirmed: true }));
    return { ...result, notices };
  }

  async function invoke(name, args, ctx) {
    check(name === 'search_arxiv_theorems', 'PROJECT_TOOL_DENIED');
    ready(await boundMain(ctx));
    fields(args, ['query', 'num_results'], ['query']);
    text(args.query);
    check(Buffer.byteLength(args.query) <= 16384, 'PROJECT_INVALID_INPUT');
    return literature.search(args.query, args.num_results ?? 10);
  }

  await projectStore.loadAll();
  reports = await createProjectReportService({ sdk, store, summaryWriter, deferHistoricalWork,
    objectiveSnapshot: async pid => {
      const p = get(pid);
      const snapshot = await records.snapshot(pid);
      const { researchers } = await dispatch.teamStatus(p);
      return { ...snapshot, researchers: researchers ?? [] };
    },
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
    for (const p of projects.values()) {
      p.setupPermit = false; p.nonce = null;
      const ownsSetup = !deferHistoricalWork || freshProjects.has(p);
      if (ownsSetup && p.meta.state !== 'ready') { p.meta.state = 'unconfirmed'; p.meta.error ||= 'PROJECT_SETUP_INTERRUPTED'; }
      try { if (ownsSetup && p.meta.scheduleId) await bounded(unschedule(p, p.meta.scheduleId)); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      try { if (p.core) await p.core.dispose(); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      for (const worker of workersOf(p.meta)) {
        if (deferHistoricalWork && (!worker.lastRun || workerRunsStartedHere.get(worker) !== worker.lastRun)) continue;
        if (!worker.stopRequested
          && worker.runOwnership?.[worker.lastRun]?.kind === 'goal') continue; // ResearchService records DISPOSED.
        try { await refreshWorker(p, worker, true, { force: true }); } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
      }
      try { await bounded(Promise.allSettled([...p.jobs, ...(p.readJobs ?? [])])); await p.writes; await p.coreWrites; await p.targetWrites.catch(() => {});
        if (ownsSetup && p.meta.taskSettlement !== 'confirmed') await settle(p, false);
      } catch (e) { errors.push({ projectId: p.meta.projectId, code: code(e) }); }
    }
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
    setupAbortOwners,
    followConsent,
    workspaceDashboardGrants,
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
    taskReceipt,
    jobStatus,
    historicalRunRefs,
    reconcileCleanupOnlyRuns: workerControl.reconcileCleanupOnlyRuns,
    recoverObjectives: dispatch.recoverObjectives,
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
    jobStatus,
    refreshWorker,
    workerRunsStartedHere,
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
  goals = await createMainControlService(sdk, {
    verifyRecipient: results.verifyRecipient, checkOutstanding: results.checkOutstanding, teamStatus,
    includesProject: id => projects.has(id),
    deferHistoricalWork, nextMonitorActivation,
    recoveryReadiness: async (input, options) => {
      const p = get(input.projectId);
      // Before the wake, Main delivery rechecks readiness after activation.
      // Only the pre-activation pass may prepare interrupted work or change tools.
      const preparing = !freshProjects.has(p) && !goals.isActive(input.projectId);
      if (preparing) await dispatch.recoverObjectives(p, undefined, { requireAll: false, allowRebinding: true });
      // Auto-heal pure Host cleanup residue only on explicit creator-authorized pre-activation resume.
      if (options?.creatorAuthorized === true && !goals.isActive(input.projectId)) {
        await workerControl.reconcileCleanupOnlyRuns(p, {
          guard: () => {
            options?.guard?.(false);
            check(p.meta.main?.sessionId === input.main?.sessionId && !goals.isActive(input.projectId), 'PROJECT_RECOVERY_CHANGED');
          },
        });
      }
      const readiness = await results.withRecipientTools(p, async () => {
        const result = await recoveryReadiness(input);
        if (result.ready && preparing && needsMainToolUpgrade(p.meta.main)) await upgradeMainTools(p, input.main);
        return result;
      });
      if (readiness?.ready) {
        await dispatch.reconcile(input.projectId);
        await results.recover(input.projectId);
        if (preparing) await records.ensureFreeExploration(input.projectId, () => ready(p));
      }
      return readiness;
    }, onDashboardTerminal: id => publisher?.notify(id),
    captureWorkerStopScope, observeWorkerStopScope,
    getResearchMode: projectId => get(projectId).meta.researchMode ?? 'default',
    getStartupKickoff: projectId => {
      const p = projects.get(projectId);
      if (!p || p.meta.startup?.state !== 'skipped') return null;
      return roster.kickoff(p, null);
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
    inspectMainHandoff,
    checkRetiredMain: async input => {
      const p = get(input.projectId);
      await workerControl.reconcileCleanupOnlyRuns(p, { guard: () => input.guard?.(false) });
      return checkRetiredMain(input);
    },
    acceptMainRebind,
    getMainBinding: async (ctx, { projectId }) => {
      const p = get(projectId);
      await authorize(p, ctx);
      ready(p);
      check(p.meta.lifecycle !== 'staging', 'PROJECT_NOT_READY');
      check(p.meta.main?.privatePool === true, 'PROJECT_MAIN_UNCONFIRMED');
      if (p.meta.startup?.state === 'skipped') await pool.roster(projectId, { validate: true });
      const tools = await results.withRecipientTools(p, async () => {
        const binding = p.meta.main;
        const result = await ensureProjectMainGoalTools(sdk, { profiles, binding });
        if (needsMainToolUpgrade(binding)) await upgradeMainTools(p, binding);
        return result;
      });
      live(p); check(tools?.state === 'ready' && object(tools.selection), 'MAIN_CONTROL_TOOLS_UNCONFIRMED');
      if (tools.resynced) p.meta.main.toolSelection = copy(tools.selection);
      if (tools.model) {
        p.meta.main.model = copy(tools.model);
        p.meta.main.sessionModel = copy(tools.model);
      }
      await save(p);
      await authorize(p, ctx);
      ready(p);
      await records.ensureFreeExploration(projectId, () => ready(p));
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
      const problem = originalProblem(await store.readJson(location(p, 'input.json')));
      const read = (_, operation, args) => queueCore(p, operation, args, ctx, true);
      const closure = await read(projectId, 'proof_artifact_extract', {
        rootFactIds: factIds, artifactKind: 'independent_result', targetStatement: problem,
      });
      check(Array.isArray(closure?.facts) && object(closure.proofManifest?.factDigests), 'MAIN_CONTROL_COMPLETION_UNVERIFIED');
      const facts = await readClosureFacts(projectId, closure, read);
      const factStatements = Object.fromEntries(facts.filter(f => factIds.includes(f.factId)).map(f => [f.factId, f.statement]));
      check(factIds.every(id => typeof factStatements[id] === 'string'), 'MAIN_CONTROL_COMPLETION_UNVERIFIED');
      return { verified: true, projectId, factIds, factStatements, problemSummary: problem, pin: {
        projectId, rootFactIds: factIds, expectedFactDigests: closure.proofManifest.factDigests,
        createdBy: 'main', ...completionTarget(problem, factIds, factStatements),
      } };
    },
    pinCompletion: async input => {
      const { artifact } = await proofArtifacts.extract(input, () => assertNotSuperseded(get(input.projectId)));
      const { artifactId, artifactKind, coversOriginalGoal } = artifact;
      return { artifactId, artifactKind, coversOriginalGoal,
        ...(!coversOriginalGoal && { missingEvidence: 'No verified concluding statement matches the original goal. Separate coverage evidence is required.' }) };
    },
    onComplete: async ({ projectId, goalId, factIds, narrative, factStatements, problemSummary, completedAt }) => {
      const md = formatResearchNarrative({ projectId, goalId, completedAt, factIds, narrative, problemSummary, factStatements });
      await store.write(`${BASE}/${projectId}/${RESEARCH_NARRATIVE_FILENAME}`, md, true);
      try {
        await store.write(`context/projects/${projectId}/main/${RESEARCH_NARRATIVE_FILENAME}`, md, true);
      } catch { /* main workspace copy is best-effort */ }
    },
    stopWorkers: (_ctx, { projectId, force }) => stopWorkersInternal(projectId, force),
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
    if (event.kind === 'objective_launch') {
      track(proj, objectives.launched(proj, event)).catch(() => { proj.unconfirmedResults = true; });
    }
    goals.notifyResearchState(event.projectId, event.kind === 'objective_launch' && event.state === 'started');
  });
  dashboard.activateAfterLoad();
  async function runGoalAction(action) {
    openForBusiness(); goalActions++;
    try { return await action(); } finally { goalActions--; }
  }
  async function invokeProjectGoal(action, args, ctx) {
    const p = projects.get(args?.projectId);
    if (!p || action === 'status') return runGoalAction(async () => {
      const goal = await goals.invoke(action, args, ctx);
      if (!p || p.meta.state !== 'ready') return goal;
      const { authorized, capacity, remaining, researchers, inFlight } = await objectives.status(p, ctx, { includeHistory: false });
      return { ...goal, researchers, inFlight, ...(authorized === false ? { authorized } : { capacity, remaining }) };
    });
    check(!p.rebindingMain, 'PROJECT_CONTROL_BUSY');
    p.goalMutationCount = (p.goalMutationCount ?? 0) + 1;
    try {
      return await runGoalAction(() => goals.invoke(action, args, ctx));
    } finally { p.goalMutationCount--; }
  }
  function goalReply(result) {
    if (!result) return result;
    const keys = ['projectId', 'managed', 'state', 'goalId', 'generation', 'nextControlAt', 'nextAuditAt',
      'lastAuditAt', 'authorized', 'capacity', 'remaining', 'researchers', 'inFlight', 'completion', 'completionSemantics', 'error',
      'workerCleanupKnown', 'goalCleanupPending', 'sendInFlight', 'persistenceFailed', 'researchMode', 'researchModeGuidance'];
    const view = Object.fromEntries(keys.filter(k => Object.hasOwn(result, k)).map(k => [k, result[k]]));
    if (result.mainHandoff) {
      const { state, wakeState } = result.mainHandoff;
      view.mainHandoff = { state, ...(wakeState && { wakeState }) };
    }
    if (result.mainDelivery) view.mainDelivery = result.mainDelivery;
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
    if ((action === 'start' || action === 'resume') && result?.state === 'active') {
      await dispatch.reconcile(result.projectId).catch(() => {});
      await dashboard.syncGoalActiveDashboard(projects.get(result.projectId), result, ctx, action);
    }
    return goalReply(result);
  }
  async function authorizeProofSource(projectId, ctx) {
    const p = get(projectId);
    check(await authorize(p, ctx, false, undefined, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
  }

  function canMountPaperSource(projectId) {
    const meta = projects.get(projectId)?.meta;
    return meta?.state === 'ready' && meta.lifecycle !== 'staging';
  }

  return Object.freeze({ create, resumeSetup, authorizeProofSource, canMountPaperSource, invokeObjective, privateProjectList: roster.privateProjectList,
    privateProjectSettings: roster.privateProjectSettings, staffing: roster.staffing, researcher: roster.researcher,
    authorizeOperator, operatorRead, operatorSave, list, status, ipcUsage, setResearchMode, attachReference, detachReference, stop, result: (args, ctx) => result(args, ctx, null, true), graph, dashboardSnapshot, finalize, summary, summaryStatus, summaryResult, summaryStop,
    dashboardOverview, readDashboard: (args, ctx) => readDashboard(args, ctx), authorizeDashboardView, dashboardFollow, dashboardUnfollow,
    verificationReads, recheck, reconcileRuns, doctor, invoke, handles, horizonReceipt, setHorizonRevocationNotifier, handlesRefiner, invokeRefiner, goal, workspaceMonitor, workspaceDashboard, proofArtifacts, proofRefinement, refinement, startRefinement, startRefinementFromProposal, manageProofArtifact, decideRefinementReview, setPaperRevocationNotifier, broadcastFactRevocation,
    forkFromProof, rollbackSuccession, lineageInfo, lineages, invalidateProjectSeed, listSeedReviewAlerts, seedStatus,
    activateRestarts: () => runGoalAction(() => goals.activateRestarts()), dispose });
}
