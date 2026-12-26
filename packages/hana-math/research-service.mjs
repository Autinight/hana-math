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
  failure,
  check,
  errorInfo,
  bounded,
  clearRuntimeCleanup,
  disposeCore,
  workerBusy,
} from './research/primitives.mjs';
import { createResearchRunStore } from './research/run-store.mjs';
import { createRunControl } from './research/run-control.mjs';
import { createRunTasks } from './research/run-tasks.mjs';
import { createRunHistory } from './research/run-history.mjs';
import { createRunMonitor } from './research/run-monitor.mjs';
import { view } from './research/run-view.mjs';
import { createResearchInvocation } from './research/run-invocation.mjs';
import { createResearchRuntime } from './research/run-runtime.mjs';
import { createResearchVerification } from './research/verification.mjs';
import { createResearchRunExecution } from './research/run-execution.mjs';

export async function createResearchService(sdk, { contexts, profiles, createCore, sessions, literature, bindings: suppliedBindings, retainVerifierSessions } = {}) {
  check(contexts?.prepare && contexts?.prepareResearchWorkspace && profiles?.getRoleModel && typeof createCore === 'function' && sessions?.start && literature?.search, 'DEPENDENCY_MISSING');
  for (const key of ['registerHandler', 'create', 'schedule', 'unschedule', 'get', 'list', 'listSchedules', 'complete', 'fail', 'getDelivery']) check(typeof sdk.tasks?.[key] === 'function', 'TASK_CAPABILITY_MISSING');
  const store = createContextStore(sdk.dataDir);
  const referenceReader = createProjectReferenceReader({ sdk, store, createCore });
  const sessionCleanup = createSessionCleanup(sdk, { retainVerifierSessions });
  const coverageShutdown = new AbortController();
  let disposed = false;
  let bindings, objectives;
  const isDisposed = () => disposed;
  const journal = createResearchRunStore({ store, isDisposed });
  const { runs, remember, readPriorRun, owned, projectWorker, persist, ensure, assertRound } = journal;
  const { unschedule, delivery, settleCoreTask, verifyTerminalWorkers, reconcile } = createRunTasks({ sdk, persist });
  const history = createRunHistory({
    sdk, store, isDisposed, closeRunBindings: id => bindings.closeRun(id),
    runs, remember, persist, readPriorRun, verifyTerminalWorkers, reconcile,
  });
  const { prepareObjectiveRecovery, consumeProjectAdmission, confirmGlobalResearchIdle, isPrepared } = history;
  const monitor = createRunMonitor({ runs, projectWorker, isDisposed, isPrepared });
  const { notifyIfSettled, notifyWorkerEvent, inGracefulRound, beginSharedWrite, cleanGracefulStop } = monitor;

  bindings = suppliedBindings || createResearchBindings(sdk, {
    isRunActive: (id) => !disposed && ACTIVE.has(runs.get(id)?.meta.state) && !runs.get(id)?.meta.finalizing,
    onLocatorChanged: async (binding) => {
      const r = runs.get(binding.runId); check(r && ACTIVE.has(r.meta.state), 'RUN_INACTIVE');
      const entry = r.meta.sessions.find((s) => s.sessionId === binding.sessionId); check(entry, 'CALLER_UNBOUND');
      entry.sessionPath = binding.sessionPath;
      await persist(r);
    },
  });

  const {
    step, createCoreTask, terminate, phase, coreCall, modelFailureProof, confirmedModelFailure,
    closeRoundAdmission, openRound, closeRound, awaitModel, round, workspace, toolScope, roleToolStatus,
    workerToolStillEnabled, assertInvocation, authorizedInvocation, assertProjectNotSupersededOnDisk,
  } = createResearchRuntime({
    sdk, store, contexts, profiles, sessions, bindings, sessionCleanup, runs, persist, ensure, assertRound,
    unschedule, delivery, settleCoreTask, notifyWorkerEvent, beginSharedWrite, notifyIfSettled, cleanGracefulStop,
  });
  const verification = createResearchVerification({
    sdk, store, contexts, profiles, sessions, bindings, sessionCleanup, isDisposed,
    coverageShutdownSignal: coverageShutdown.signal,
    runs, persist, ensure, assertRound, readPriorRun, notifyWorkerEvent,
    terminate, phase, coreCall, round, workspace, workerToolStillEnabled, assertInvocation, authorizedInvocation,
  });
  const { operationalFailure, verifySubmission, tryHandleCoverageReport, handleFactSubmit,
    handleVerificationReport, readReview } = verification;
  const objectiveContext = (assignment, options) => objectives.context(assignment, options);
  const { pipeline, deliverObjective } = createResearchRunExecution({
    sdk, store, contexts, profiles, createCore, sessionCleanup, getObjectiveMounted: referenceReader.getObjectiveMounted,
    objectiveContext, verified: (assignment, review) => objectives.verified(assignment, review),
    runs, persist, ensure, assertRound, notifyWorkerEvent, step, createCoreTask, terminate, phase,
    modelFailureProof, confirmedModelFailure, closeRoundAdmission, openRound, closeRound,
    awaitModel, round, workspace, roleToolStatus, operationalFailure, verifySubmission,
  });
  const control = createRunControl({
    sdk, store, contexts, profiles, createCore, isDisposed, objectiveContext, pipeline,
    runs, remember, readPriorRun, persist, ensure, owned, projectWorker,
    prepareObjectiveRecovery, consumeProjectAdmission, confirmGlobalResearchIdle,
    notifyIfSettled, inGracefulRound, unschedule, step, terminate, roleToolStatus, assertProjectNotSupersededOnDisk,
  });
  const invoke = createResearchInvocation({
    sdk, store, bindings, literature, readReference: referenceReader.readObjective,
    workerObjective: (...args) => objectives.worker(...args),
    runs, persist, notifyWorkerEvent, step, coreCall, terminate, toolScope,
    workerToolStillEnabled, assertInvocation, assertProjectNotSupersededOnDisk,
    tryHandleCoverageReport, handleFactSubmit, handleVerificationReport, readReview,
  });

  const registration = await bounded(sdk.tasks.registerHandler(HANDLER, {
    run: control.launch,
    abort: async (taskId) => {
      const r = [...runs.values()].find((item) => item.meta.taskId === taskId && !item.deferredHistory);
      const isActive = !!(r && ACTIVE.has(r.meta.state) && !r.finishing);
      if (isActive) void terminate(r, 'stopped', failure('ROOT_TASK_CANCELLED'));
      return { status: isActive ? 'stopping' : 'ignored' };
    },
  }));
  if (registration?.ready) await bounded(registration.ready);

  async function closeHandler() {
    if (typeof registration?.disposeAsync === 'function') await bounded(registration.disposeAsync());
    else if (typeof registration === 'function') await bounded(Promise.resolve().then(registration));
    else if (typeof registration?.dispose === 'function') await bounded(registration.dispose());
  }

  async function dispose() {
    coverageShutdown.abort();
    disposed = true;
    monitor.clearOnDispose();
    const stopped = await Promise.allSettled([...runs.values()].map(async (r) => {
      const activeAtDispose = !r.deferredHistory && ACTIVE.has(r.meta.state); let runtimeChanged = false;
      if (activeAtDispose) await terminate(r, 'stopped', failure('DISPOSED'));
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
      catch (e) { r.meta.cleanupPending = true; r.meta.cleanupErrors.push(errorInfo(e)); await persist(r); }
      runtimeChanged = clearRuntimeCleanup(r) || runtimeChanged;
      if (runtimeChanged) await persist(r, { preserveRunError: true });
    }));
    let sessionsPending = false;
    if (typeof sessions.dispose === 'function') {
      try { sessionsPending = (await bounded(sessions.dispose()))?.cleanupPending === true; }
      catch (e) {
        sessionsPending = true;
        for (const r of runs.values()) if (!r.deferredHistory) {
          r.meta.cleanupPending = true;
          r.meta.cleanupErrors.push(errorInfo(e));
          void persist(r); // Joined below through r.writes.
        }
      }
    }
    // A failed run write must not prevent unrelated Host resources from closing.
    const closed = await Promise.allSettled([
      ...[...runs.values()].map(r => bounded(r.writes)),
      closeHandler(), sessionCleanup.drain(1000), referenceReader.dispose(),
    ]);
    const failureResult = [...stopped, ...closed].find(result => result.status === 'rejected');
    if (failureResult) throw failureResult.reason;
    return {
      cleanupPending: sessionsPending || [...runs.values()].some(r => r.meta.cleanupPending),
      runs: [...runs.values()].map(view),
    };
  }

  return Object.freeze({
    run: control.run,
    status: journal.status,
    setupStatus: control.setupStatus,
    setToolMode: control.setToolMode,
    result: control.result,
    stop: control.stop,
    invoke,
    dispose,
    verifyGoalCoverage: verification.verifyGoalCoverage,
    handlesSession: (sessionPath, options) => (!options?.objective && verification.hasCoverageSession(sessionPath))
      || bindings.hasActivePath(sessionPath, options),
    confirmProjectAdmission: history.confirmProjectAdmission,
    prepareProjectHistory: history.prepareProjectHistory,
    prepareProjectWorkerHistory: journal.prepareProjectWorkerHistory,
    isWorkerAdmissionRejection: control.isWorkerAdmissionRejection,
    startWorkerRun: control.startWorkerRun,
    connectObjectives: service => { objectives = service; },
    recoverObjective: control.recoverObjective,
    deliverObjective,
    prepareResearcher: options => prepareResearcher(sdk, options),
    syncRefinementScope: journal.syncRefinementScope,
    projectWorkerStatus: journal.projectWorkerStatus,
    projectWorkerDiagnostic: journal.projectWorkerDiagnostic,
    readProjectWorkerDiagnostic: journal.readProjectWorkerDiagnostic,
    projectWorkerMonitor: monitor.projectWorkerMonitor,
    projectDashboardWriteState: monitor.projectDashboardWriteState,
    projectDashboardHistorySeal: monitor.projectDashboardHistorySeal,
    projectVerificationReads: verification.projectVerificationReads,
    projectWorkerRecheck: history.projectWorkerRecheck,
    projectWorkerReconcile: history.projectWorkerReconcile,
    stopProjectWorker: control.stopProjectWorker,
    recordSubmissionInputRejection: verification.recordSubmissionInputRejection,
    // Synchronous refusal-only shutdown witness; includes non-Project research.
    dashboardShutdownIdle: () => !disposed && !control.isConfiguring()
      && [...runs.values()].every((r) => !workerBusy(r) && !r.recoveryCheck && !r.persistenceFailed && !r.unsettledMutation
        && !r.pending.size && !r.operations.size),
    subscribeProjectDashboardTerminal: monitor.subscribeProjectDashboardTerminal,
    subscribeProjectWorkerSettlement: monitor.subscribeProjectWorkerSettlement,
    subscribeProjectWorkerEvents: monitor.subscribeProjectWorkerEvents,
  });
}
