// Bounded, host-authorized orchestration. Mathematics is text-only; no execution fallback.
export { submissionProjection } from './submission-diagnostics.mjs';
import { createContextStore } from './context-service.mjs';
import { prepareResearcher } from './researcher-host.mjs';
import { createResearchBindings } from './research-bindings.mjs';
import { createProjectReferenceReader } from './project-references.mjs';
import { createSessionCleanup } from './session-cleanup.mjs';
import {
  HANDLER,
  ACTIVE,
  copy,
  failure,
  check,
  errorInfo,
  bounded,
  clearRuntimeCleanup,
  disposeCore,
  workerBusy,
} from './research/primitives.mjs';
import { createResearchRunStore } from './research/run-store.mjs';
import { createResearchRuntime } from './research/run-runtime.mjs';
import { createResearchVerification } from './research/verification.mjs';
import { createResearchRunExecution } from './research/run-execution.mjs';

export async function createResearchService(sdk, { contexts, profiles, createCore, sessions, literature, bindings: suppliedBindings, onRecoveryProgress, deferHistoricalWork = false, retainVerifierSessions } = {}) {
  check(contexts?.prepare && contexts?.prepareResearchWorkspace && profiles?.getRoleModel && typeof createCore === 'function' && sessions?.start && literature?.search, 'DEPENDENCY_MISSING');
  for (const key of ['registerHandler', 'create', 'schedule', 'unschedule', 'get', 'list', 'listSchedules', 'complete', 'fail', 'getDelivery']) check(typeof sdk.tasks?.[key] === 'function', 'TASK_CAPABILITY_MISSING');
  const store = createContextStore(sdk.dataDir);
  const referenceReader = createProjectReferenceReader({ sdk, store, createCore });
  const sessionCleanup = createSessionCleanup(sdk, { retainVerifierSessions });
  const coverageShutdown = new AbortController();
  let disposed = false;
  let registration;
  let bindings;

  const runStore = createResearchRunStore({
    sdk,
    store,
    deferHistoricalWork,
    onRecoveryProgress,
    isDisposed: () => disposed,
    closeRunBindings: (id) => bindings.closeRun(id),
  });

  bindings = suppliedBindings || createResearchBindings(sdk, {
    isRunActive: (id) => !disposed && ACTIVE.has(runStore.runs.get(id)?.meta.state) && !runStore.runs.get(id)?.meta.finalizing,
    onLocatorChanged: async (binding) => {
      const r = runStore.runs.get(binding.runId); check(r && ACTIVE.has(r.meta.state), 'RUN_INACTIVE');
      const entry = r.meta.sessions.find((s) => s.sessionId === binding.sessionId); check(entry, 'CALLER_UNBOUND');
      entry.sessionPath = binding.sessionPath;
      await runStore.persist(r);
    },
  });

  const runRuntime = createResearchRuntime({
    sdk,
    store,
    contexts,
    profiles,
    sessions,
    bindings,
    sessionCleanup,
    runStore,
  });

  const verification = createResearchVerification({
    sdk,
    store,
    contexts,
    profiles,
    sessions,
    bindings,
    sessionCleanup,
    deferHistoricalWork,
    isDisposed: () => disposed,
    coverageShutdownSignal: coverageShutdown.signal,
    runStore,
    runRuntime,
  });

  const execution = createResearchRunExecution({
    sdk,
    store,
    contexts,
    profiles,
    createCore,
    literature,
    bindings,
    referenceReader,
    sessionCleanup,
    deferHistoricalWork,
    isDisposed: () => disposed,
    runStore,
    runRuntime,
    verification,
  });

  if (!deferHistoricalWork) await runStore.recover();
  registration = await bounded(sdk.tasks.registerHandler(HANDLER, {
    run: execution.launch,
    abort: async (taskId) => {
      const r = [...runStore.runs.values()].find((item) => item.meta.taskId === taskId && !item.deferredHistory);
      const isActive = !!(r && ACTIVE.has(r.meta.state) && !r.finishing);
      if (isActive) void runRuntime.terminate(r, 'stopped', failure('ROOT_TASK_CANCELLED'));
      return { status: isActive ? 'stopping' : 'ignored' };
    },
  }));
  if (registration?.ready) await bounded(registration.ready);

  async function dispose() {
    coverageShutdown.abort();
    disposed = true;
    runStore.clearOnDispose();
    await Promise.all([...runStore.runs.values()].map(async (r) => {
      const activeAtDispose = !r.deferredHistory && ACTIVE.has(r.meta.state); let runtimeChanged = false;
      if (activeAtDispose) await runRuntime.terminate(r, 'stopped', failure('DISPOSED'));
      else if (r.finishing) await r.finishing;
      if (!activeAtDispose && r.core && !r.coreDisposed) {
        runtimeChanged = true;
        try { await disposeCore(r, r.core); }
        catch (e) { r.meta.cleanupPending = true; r.meta.abortOutcome = 'unconfirmed'; r.meta.cleanupErrors.push(errorInfo(e)); }
      }
      for (const core of [...r.readCores]) {
        runtimeChanged = true;
        try { await disposeCore(r, core); }
        catch (e) { r.meta.cleanupPending = true; r.meta.abortOutcome = 'unconfirmed'; r.meta.cleanupErrors.push(errorInfo(e)); }
      }
      try { await bounded(Promise.allSettled([r.promise, r.writes, ...r.pending, ...r.operations].filter(Boolean))); }
      catch (e) { r.meta.cleanupPending = true; r.meta.cleanupErrors.push(errorInfo(e)); await runStore.persist(r); }
      runtimeChanged = clearRuntimeCleanup(r) || runtimeChanged;
      if (runtimeChanged) await runStore.persist(r, { preserveRunError: true });
      await bounded(r.writes);
    }));
    if (typeof sessions.dispose === 'function') {
      try { await bounded(sessions.dispose()); }
      catch (e) { for (const r of runStore.runs.values()) if (!r.deferredHistory) { r.meta.cleanupPending = true; r.meta.cleanupErrors.push(errorInfo(e)); await runStore.persist(r); } }
    }
    await Promise.all([...runStore.runs.values()].map((r) => bounded(r.writes)));
    if (typeof registration?.disposeAsync === 'function') await bounded(registration.disposeAsync());
    else if (typeof registration === 'function') await bounded(Promise.resolve().then(registration));
    else if (typeof registration?.dispose === 'function') await bounded(registration.dispose());
    await sessionCleanup.drain(1000);
    await referenceReader.dispose().catch(() => {});
    return {
      cleanupPending: runStore.recoveryErrors.length > 0 || [...runStore.runs.values()].some((r) => r.meta.cleanupPending),
      recoveryErrors: copy(runStore.recoveryErrors),
      runs: [...runStore.runs.values()].map(runStore.view),
    };
  }

  return Object.freeze({
    run: execution.run,
    status: runStore.status,
    setupStatus: execution.setupStatus,
    setToolMode: execution.setToolMode,
    result: execution.result,
    stop: execution.stop,
    invoke: execution.invoke,
    dispose,
    verifyGoalCoverage: verification.verifyGoalCoverage,
    handlesSession: (sessionPath, options) => (!options?.objective && verification.hasCoverageSession(sessionPath))
      || bindings.hasActivePath(sessionPath, options),
    confirmProjectAdmission: runStore.confirmProjectAdmission,
    prepareProjectHistory: runStore.prepareProjectHistory,
    prepareProjectWorkerHistory: runStore.prepareProjectWorkerHistory,
    isWorkerAdmissionRejection: execution.isWorkerAdmissionRejection,
    startWorkerRun: execution.startWorkerRun,
    connectObjectives: execution.connectObjectives,
    recoverObjective: execution.recoverObjective,
    deliverObjective: execution.deliverObjective,
    prepareResearcher: options => prepareResearcher(sdk, options),
    syncRefinementScope: runStore.syncRefinementScope,
    projectWorkerStatus: runStore.projectWorkerStatus,
    projectWorkerDiagnostic: runStore.projectWorkerDiagnostic,
    readProjectWorkerDiagnostic: runStore.readProjectWorkerDiagnostic,
    projectWorkerMonitor: runStore.projectWorkerMonitor,
    projectDashboardWriteState: runStore.projectDashboardWriteState,
    projectDashboardHistorySeal: runStore.projectDashboardHistorySeal,
    projectDashboardHistoricalCleanup: runStore.projectDashboardHistoricalCleanup,
    projectVerificationReads: verification.projectVerificationReads,
    projectWorkerRecheck: runStore.projectWorkerRecheck,
    projectWorkerReconcile: runStore.projectWorkerReconcile,
    stopProjectWorker: execution.stopProjectWorker,
    recordSubmissionInputRejection: verification.recordSubmissionInputRejection,
    // Synchronous refusal-only shutdown witness; includes non-Project research.
    dashboardShutdownIdle: () => !disposed && !runStore.isDataRootFailed() && !execution.isConfiguring() && runStore.unconfirmedWorkers.size === 0
      && [...runStore.runs.values()].every((r) => !workerBusy(r) && !r.recoveryCheck && !r.persistenceFailed && !r.unsettledMutation
        && !r.pending.size && !r.operations.size),
    subscribeProjectDashboardTerminal: runStore.subscribeProjectDashboardTerminal,
    subscribeProjectWorkerSettlement: runStore.subscribeProjectWorkerSettlement,
    subscribeProjectWorkerEvents: runStore.subscribeProjectWorkerEvents,
  });
}
