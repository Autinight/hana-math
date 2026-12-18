import { createDirections } from './directions.mjs';
import { workerCall, recordWorkerFailure } from './worker-failures.mjs';
import { localMemoryActions, subgoalReadActions } from '../tool-contracts.mjs';
import { exactAssignment, confirmAssignment, assignmentText } from './assignment.mjs';
import { readPages } from '../read-pages.mjs';
import { MATERIAL_READ, readMaterial } from '../material-read.mjs';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { recordHandoff, boundedSummary } from './handoff.mjs';
import { withReview } from '../verification-report.mjs';
import { line, message, referenceText, substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { normalizeWorkerDispatch, validateWorkerSelection, workerDisplayTitle, DEFAULT_WORKER_DISPLAY_TITLE } from '../worker-selection.mjs';
import { isResearcherId, normalizeWorkerLabel } from '../project-workers.mjs';
import { extractSnippet } from '../session-naming.mjs';
import { ROLE_TOOL_MODES } from '../profile-service.mjs';
import { MAX_TIMER_SECONDS, normalizeResearchWorkerPolicy, readResearchExecutionPolicy } from '../worker-policy.mjs';
import { runtimeFailureInfo, projectWorkerResultOptions, takeSettledCoreExchange } from '../runtime/research-runtime.mjs';
import { offerReadDelivery } from '../runtime/settled-read-delivery.mjs';
import { researchSdkErrorInfo } from '../research-sessions.mjs';
import { contextId } from '../context-service.mjs';
import { assertResearchOwner, researchOperations, researchToolName } from '../research-bindings.mjs';
import { validTerminalEnd } from '../terminal-dashboard-read.mjs';
import { factPageOptions, validateFactPage, isCanonicalFact, factGetRequest } from '../fact-page.mjs';
import { WORKER_CONTEXT_TOOL, WORKER_CONTEXT_CORE, validWorkerContextInput, workerContextToolEnabled, readWorkerAssignment, checkedWorkerContextResult } from '../worker-context.mjs';
import { REFERENCE_READ_TOOL } from '../project-references.mjs';
import {
  HANDLER,
  TASK_TERMINAL,
  taskIdValid,
  BASE,
  ACTIVE,
  ROLES,
  SETUP_CAPABILITIES,
  SHARED_MUTATIONS,
  WORKER_OBSERVATIONS,
  FID,
  SUBGOAL_ID,
  SESSION_ERROR_OPERATIONS,
  copy,
  object,
  failure,
  check,
  fields,
  text,
  taskReceipt,
  coreTaskReceipt,
  rootTaskReceipt,
  encoded,
  canonical,
  matchesId,
  workerObservationMatches,
  checkedWorkerLookup,
  errorInfo,
  runtimeUnconfirmed,
  taskFailure,
  bounded,
  stampWorkerGmAddArgs,
  candidatePending,
  workerKey,
  pathOf,
  runtime,
  coordinatorBusy,
  markRuntimeCleanup,
  clearRuntimeCleanup,
  disposeCore,
  deadline,
  signal,
  tracked,
  submissionHistory,
  diagnosticCode,
  sessionSummary,
  modelFailureIdentity,
  candidateOwner,
  candidateFencesClear,
  assertWorkerAdmission,
  workerBusy,
  cleanWorkerTerminal,
  priorJournalSettled,
  priorJournalReadSettled,
  workerSettlementPending,
  deferredWorkerReady,
} from './primitives.mjs';

export function createResearchRunExecution({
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
  isDisposed,
  runStore,
  runRuntime,
  verification,
}) {
  const {
    runs,
    nonces,
    recoveryErrors,
    unconfirmedWorkers,
    admittedProjects,
    isDataRootFailed,
    getActive,
    setActive,
    persist,
    ensure,
    assertRound,
    view,
    releaseCoordinator,
    unschedule,
    confirmGlobalResearchIdle,
    owned,
    projectWorker,
    inGracefulRound,
    recoveryCheck,
  } = runStore;

  const {
    step,
    createCoreTask,
    terminate,
    phase,
    coreCall,
    modelFailureProof,
    confirmedModelFailure,
    closeRoundAdmission,
    openRound,
    closeRound,
    awaitModel,
    round,
    workspace,
    roleToolStatus,
    workerToolStillEnabled,
    assertInvocation,
    assertProjectNotSupersededOnDisk,
  } = runRuntime;

  const {
    beginSubmissionAttempt,
    operationalFailure,
    verifySubmission,
    tryHandleCoverageReport,
    handleFactSubmit,
    handleVerificationReport,
    readReview,
    handleSubmissionAttemptError,
  } = verification;

  let configuring = false;
  const workerAdmissionRejections = new WeakSet();

  // Runs in the existing pipeline, never in r.operations: verifier round waits
  // for authorized tool operations and must not wait for its own controller.
  const directions = createDirections({ projectWorker, persist, ensure, coreCall });
  async function controlledWorkerRound(r, worker, prompt, onAssignmentStarted) {
    const scopeOwner = candidateOwner(r, null);
    let modelTurn = 0, sending;
    const onTurnStarted = async turn => {
      if (turn !== modelTurn + 1) return;
      if (turn === 1) return onAssignmentStarted?.();
      if (!sending) return;
      const instruction = sending;
      sending = null;
      await instruction.confirm('delivered');
    };
    const { handle, entry } = await openRound(r, 'worker', worker, prompt, undefined, true, null, onTurnStarted);
    assertRound(scopeOwner);
    if (r.meta.privateAssignment) r.acceptingDirections = true;
    try {
      while (true) {
        ensure(r);
        let abort; const currentSignal = signal(r);
        const interrupted = new Promise((_, reject) => {
          abort = () => reject(failure('RUN_INACTIVE'));
          currentSignal.addEventListener('abort', abort, { once: true }); if (currentSignal.aborted) abort();
        });
        const turn = Promise.race([handle.nextTurn(), interrupted]);
        let result, review = null;
        try {
          // The Host owns agent_end. A durable submission can start review before that event,
          // but the same Worker session cannot resume or complete until it arrives.
          if (r.meta.privateAssignment) {
            const ready = Promise.withResolvers();
            r.submissionReady = ready.resolve;
            if (r.roundSubmission) ready.resolve();
            result = await awaitModel(r, Promise.race([turn, ready.promise]));
          } else result = await awaitModel(r, turn);
          while (r.operations.size) {
            if (r.meta.privateAssignment && r.roundSubmission) {
              await awaitModel(r, Promise.race([Promise.allSettled(r.operations), interrupted]));
            } else await bounded(Promise.all(r.operations));
          }
          if (r.current === entry) r.current = null;
          ensure(r);
          if (r.meta.privateAssignment && r.roundSubmission) {
            candidateFencesClear(r);
            review = await verifySubmission(r, r.roundSubmission);
          }
          result ??= await awaitModel(r, turn);
        } finally {
          delete r.submissionReady;
          currentSignal.removeEventListener('abort', abort);
        }
        Object.assign(entry, sessionSummary(result));
        confirmedModelFailure(r, result, entry, handle, modelTurn + 1);
        check(result.sessionId === entry.sessionId && result.state === 'running' && result.turnEnded === true && result.modelTurn === modelTurn + 1
          && !result.finalizing && !result.cleanupPending && !result.sendPending && !result.setupPending && !result.updateFailed, 'SESSION_NOT_COMPLETED');
        await onTurnStarted(result.modelTurn);
        modelTurn = result.modelTurn;
        if (r.meta.privateAssignment) {
          if (review) {
            assertRound(scopeOwner); candidateFencesClear(r);
            check(!candidatePending(r.meta) && !r.unsettledMutation && !r.meta.pendingMutations.length && entry.active,
              'WORKER_RESUME_UNCONFIRMED');
            r.roundSubmission = null; entry.submitted = false;
            await persist(r);
          }
          const direction = review?.accepted ? null : await directions.take(r, entry.binding);
          const resume = !review?.accepted && !direction?.input.reassign && (review || direction);
          if (resume && !r.meta.stopRequested && !r.handoffRequested) {
            await phase(r, 'working'); assertRound(scopeOwner);
          }
          if (!resume || r.meta.stopRequested || r.handoffRequested) {
            const completed = await step(r, () => handle.complete());
            check(completed.sessionId === entry.sessionId && completed.modelTurn === modelTurn && completed.state === 'completed'
              && completed.roundEnded !== false && !completed.finalizing && !completed.cleanupPending && !completed.sendPending
              && !completed.setupPending && !completed.updateFailed, 'SESSION_NOT_COMPLETED');
            if (direction?.input.reassign && !r.meta.stopRequested && !r.handoffRequested) {
              return { replace: direction, previous: review };
            }
            if (direction) await direction.confirm('undelivered');
            return r.roundFeedback;
          }
          r.current = entry;
          r.acceptingDirections = true;
          sending = direction;
          const resumed = await step(r, () => handle.resume(withReview('', review, { meta: r.meta, advice: direction?.text })));
          check(resumed?.accepted === true && resumed.sessionId === entry.sessionId && resumed.modelTurn === modelTurn + 1,
            'SESSION_RESUME_INVALID');
          continue;
        }
        if (!r.roundSubmission) {
          const completed = await step(r, () => handle.complete());
          check(completed.sessionId === entry.sessionId && completed.modelTurn === modelTurn && completed.state === 'completed' && completed.roundEnded !== false && !completed.finalizing
            && !completed.cleanupPending && !completed.sendPending && !completed.setupPending && !completed.updateFailed, 'SESSION_NOT_COMPLETED');
          return r.roundFeedback;
        }
        const feedback = await verifySubmission(r, r.roundSubmission);
        assertRound(scopeOwner); candidateFencesClear(r);
        check(!candidatePending(r.meta) && !r.unsettledMutation && r.meta.pendingMutations.length === 0 && entry.active, 'WORKER_RESUME_UNCONFIRMED');
        r.roundFeedback = feedback; r.roundSubmission = null; entry.submitted = false;
        // If a graceful stop was requested before or during verification, stop cleanly
        // right after verifier feedback settles instead of resuming the worker for more turns.
        if (r.meta.stopRequested) {
          const completed = await step(r, () => handle.complete());
          check(completed.sessionId === entry.sessionId && completed.modelTurn === modelTurn && completed.state === 'completed' && completed.roundEnded !== false && !completed.finalizing
            && !completed.cleanupPending && !completed.sendPending && !completed.setupPending && !completed.updateFailed, 'SESSION_NOT_COMPLETED');
          return r.roundFeedback;
        }
        // Verification/Core persistence are confirmed before reopening this same
        // binding and slot. Unknown writes retain the original pending state.
        await phase(r, 'working'); assertRound(scopeOwner);
        const resumed = await step(r, () => {
          assertRound(scopeOwner); candidateFencesClear(r);
          r.current = entry;
          return handle.resume(withReview('', feedback, { meta: r.meta }));
        });
        check(resumed?.accepted === true && resumed.sessionId === entry.sessionId && resumed.modelTurn === modelTurn + 1, 'SESSION_RESUME_INVALID');
      }
    } finally {
      const queued = directions.detach(r);
      await Promise.all([
        closeRound(r, entry),
        queued?.confirm('undelivered'),
        sending?.confirm(['not-sent', 'rejected'].includes(entry.sendState) ? 'undelivered' : 'unconfirmed'),
      ]);
    }
  }

  async function researchRound(r, work) {
    ensure(r);
    const scope = {
      controller: new AbortController(), firstEntry: r.meta.sessions.length, firstHandle: r.handles.length,
      deadlineAt: Date.now() + r.meta.executionPolicy.workerPolicy.roundTimeoutSeconds * 1000, expired: false,
    };
    r.roundScope = scope; r.meta.roundDeadlineAt = scope.deadlineAt;
    let abort, timer, caught, result, graceful = null;
    const interrupted = new Promise((_, reject) => {
      abort = () => reject(failure(r.controller.signal.aborted ? 'RUN_INACTIVE' : 'ROUND_DEADLINE_EXCEEDED'));
      scope.controller.signal.addEventListener('abort', abort, { once: true });
    });
    timer = setTimeout(() => {
      scope.expired = true; closeRoundAdmission(r, scope); scope.controller.abort();
    }, Math.max(1, scope.deadlineAt - Date.now()));
    // Track the controller's work separately from authorized tool operations.
    // Termination must drain it too, but verifier/tool drains must not await self.
    const job = tracked(r, Promise.resolve().then(async () => { await persist(r); ensure(r); return work(); }));
    scope.job = job;
    try {
      result = await Promise.race([job, interrupted]);
      if (r.gracefulRound?.scope === scope && !scope.expired && !scope.controller.signal.aborted
        && !r.controller.signal.aborted && Date.now() < deadline(r)) graceful = r.gracefulRound;
    } catch (error) { caught = error; }
    finally {
      clearTimeout(timer); closeRoundAdmission(r, scope); scope.controller.abort();
      scope.controller.signal.removeEventListener('abort', abort);
    }
    try {
      for (const { handle, entry } of r.handles.slice(scope.firstHandle)) {
        const snapshot = await bounded(Promise.resolve().then(() => handle.stop()));
        Object.assign(entry, sessionSummary(snapshot));
        // Do not promote a tolerated cancellation/diagnostic to a clean dashboard boundary.
        if (snapshot.state !== 'completed' || snapshot.error || snapshot.sdkError || snapshot.errors?.length) graceful = null;
        check(!snapshot.finalizing && !snapshot.cleanupPending && !snapshot.sendPending && !snapshot.setupPending && !snapshot.updateFailed
          && (snapshot.state === 'completed' || ['aborted', 'idle-confirmed'].includes(snapshot.abortOutcome)), 'ROUND_CLEANUP_UNCONFIRMED');
        // A deadline race must not hide a late setup/identity/permission failure
        // retained by the helper, even when its primary state became stopped.
        const normalEmpty = snapshot.error === 'FINAL_ASSISTANT_MISSING' && snapshot.modelStopReason === 'stop'
          && snapshot.sendState === 'accepted' && snapshot.failurePhase === 'awaiting-agent-end' && !snapshot.sdkError;
        const proof = modelFailureProof(r, scope, job, caught);
        const recoverableRound = Boolean(caught) && (scope.expired && ['RUN_INACTIVE', 'ROUND_DEADLINE_EXCEEDED'].includes(caught.code)
          || operationalFailure(r, scope, job, caught));
        const workerTurnError = entry.role === 'worker' && snapshot.error === 'MODEL_TURN_FAILED' && snapshot.modelStopReason === 'error'
          && snapshot.turnEnded === true && snapshot.sendState === 'accepted' && snapshot.failurePhase === 'awaiting-agent-end'
          && !snapshot.sdkError && modelFailureIdentity(entry, snapshot);
        const provenWorker = (proof?.workerError && proof.entry === entry && proof.handle === handle
          && snapshot.modelTurn === proof.modelTurn && snapshot.error === proof.sessionError
          || recoverableRound) && workerTurnError;
        for (const issue of [...(snapshot.error ? [{ operation: 'execution', code: snapshot.error, sdkError: snapshot.sdkError }] : []), ...(snapshot.errors || [])]) {
          if (issue.sdkError || !(provenWorker && issue.operation === 'execution' && issue.code === (proof?.sessionError ?? 'MODEL_TURN_FAILED')
            || normalEmpty && issue.code === 'FINAL_ASSISTANT_MISSING'
            || ['EXPLICIT_STOP', 'DEADLINE_EXCEEDED', 'STOPPED', 'RUN_INACTIVE', 'ROUND_DEADLINE_EXCEEDED', 'CALLER_UNBOUND'].includes(issue.code))) {
            const err = failure(diagnosticCode(issue.code, 'ROUND_SESSION_FAILURE'));
            const sdkError = researchSdkErrorInfo(issue.sdkError);
            if (sdkError) err.sdkError = sdkError;
            if (typeof issue.operation === 'string' && SESSION_ERROR_OPERATIONS.has(issue.operation)) err.sessionOperation = issue.operation;
            throw err;
          }
        }
        if (proof?.entry === entry && proof.handle === handle && (!proof.workerError || provenWorker)) proof.cleaned = true;
      }
      const jobs = [job, ...r.operations, ...r.pending], settled = await bounded(Promise.allSettled(jobs));
      for (const [index, outcome] of settled.entries()) {
        if (outcome.status === 'rejected') graceful = null;
        if (outcome.status === 'rejected' && !['RUN_INACTIVE', 'ROUND_DEADLINE_EXCEEDED', 'CALLER_UNBOUND'].includes(outcome.reason?.code)
          && !(jobs[index] === job && (modelFailureProof(r, scope, job, outcome.reason)?.cleaned
            || operationalFailure(r, scope, job, outcome.reason)))) throw outcome.reason;
      }
      check(!candidatePending(r.meta) && !r.persistenceFailed && !r.unsettledMutation && !r.meta.indeterminate && !r.meta.runtimeCleanupPending
        && !r.meta.pendingMutations.length && !r.operations.size && !r.pending.size, 'ROUND_UNSETTLED');
      sessionCleanup.retireEntries(r.handles.slice(scope.firstHandle).map((item) => item.entry));
    } catch (error) {
      r.meta.cleanupErrors.push(errorInfo(error));
      if (r.unsettledMutation) error.indeterminate = true;
      // Keep all continuations fenced before detaching an unclean round scope.
      void terminate(r, 'failed', error); throw error;
    } finally {
      if (r.roundScope === scope) r.roundScope = null;
      r.meta.roundDeadlineAt = null; await persist(r);
    }
    // Never convert force-stop, total deadline, persistence or uncertain writes
    // into a successful timeout recovery on an already terminated run.
    ensure(r);
    let code = 0;
    if (caught) {
      if (scope.expired && ['RUN_INACTIVE', 'ROUND_DEADLINE_EXCEEDED'].includes(caught.code)) code = 124;
      else if (modelFailureProof(r, scope, job, caught)?.cleaned || operationalFailure(r, scope, job, caught)) code = 1;
      else throw caught;
    }
    for (const sub of r.meta.submissions) {
      if (sub.submissionId === r.roundSubmission && ['pending', 'verifying'].includes(sub.state)) sub.state = 'interrupted';
    }
    r.meta.consecutiveFailures = code === 1 ? r.meta.consecutiveFailures + 1 : 0;
    check(Number.isSafeInteger(r.meta.consecutiveFailures), 'ROUND_FAILURE_COUNTER_EXHAUSTED');
    r.meta.lastRoundOutcome = { round: r.meta.round, code, ...(caught ? { error: errorInfo(caught) } : {}) };
    await persist(r); ensure(r);
    if (graceful && r.gracefulRound === graceful && r.meta.stopRequested === true && code === 0 && !caught
      && r.meta.round === graceful.round && !r.meta.error) graceful.normalBoundary = true;
    return result;
  }

  async function researchDelay(r, seconds) {
    if (!seconds || r.meta.stopRequested) return;
    await phase(r, 'between-rounds');
    await new Promise((resolve) => {
      const timer = setTimeout(done, seconds * 1000);
      function done() { clearTimeout(timer); r.controller.signal.removeEventListener('abort', done); if (r.wakeDelay === done) r.wakeDelay = null; resolve(); }
      r.wakeDelay = done; r.controller.signal.addEventListener('abort', done, { once: true });
      if (r.meta.stopRequested || r.controller.signal.aborted) done();
    });
    ensure(r);
  }

  async function workerAssignment(r, worker) {
    if (r.meta.privateAssignment) {
      const value = await step(r, () => exactAssignment(store, r.meta, worker.cwd, () => ensure(r)));
      return value.task;
    }
    if (r.meta.refinementScope) return r.refinementTask;
    const task = await step(r, () => store.read(`${worker.relative}/TASK.md`));
    check(task.toString('utf8').trim().length > 0, 'MAIN_ASSIGNMENT_MISSING');
    return task.toString('utf8');
  }

  async function researchTurns(r, worker) {
    const policy = r.meta.executionPolicy.workerPolicy;
    let feedback = null, change, confirming = null;
    async function confirmChange(direction, state, { track = false } = {}) {
      if (change !== direction) return;
      if (confirming) {
        await confirming.catch(() => {});
        if (change !== direction) return;
      }
      const raw = Promise.resolve().then(() => direction.confirm(state));
      const job = track ? tracked(r, raw) : raw;
      confirming = job;
      try {
        const result = await job;
        if (change === direction) change = null;
        return result;
      } finally {
        if (confirming === job) confirming = null;
      }
    }
    try {
      for (let n = 1; !policy.maxRounds || n <= policy.maxRounds; n++) {
        ensure(r); if (r.meta.stopRequested || r.handoffRequested) return;
        check(Number.isSafeInteger(n), 'ROUND_COUNTER_EXHAUSTED');
        r.meta.round = n; r.roundSubmission = null; r.roundFeedback = null;
        const result = await researchRound(r, async () => {
          await phase(r, 'working');
          const brief = await workerAssignment(r, worker);
          if (r.meta.privateAssignment && !r.meta.refinementScope) {
            const refs = await referenceReader.getMounted(r.meta.projectId);
            let prompt = withReview(assignmentText(r.meta, brief, refs), feedback, { meta: r.meta, recovery: true });
            while (true) {
              const pending = change?.input.key === r.meta.privateAssignment.taskKey ? change : null;
              const result = await controlledWorkerRound(r, worker, prompt, pending && (() => confirmChange(pending, 'delivered', { track: true })));
              if (!result?.replace) return result;
              change = result.replace;
              const owner = candidateOwner(r, null);
              try {
                const next = await directions.replace(r, change, await referenceReader.getMounted(r.meta.projectId), () => assertRound(owner));
                feedback = null;
                await phase(r, 'working');
                prompt = withReview(next, result.previous, { meta: r.meta });
              } catch (error) {
                if (r.meta.privateAssignment.taskKey !== result.replace.input.key) await confirmChange(result.replace, 'undelivered');
                throw error;
              }
            }
          }
          const prefix = await projectWorkerOpening(r, brief, policy.maxRounds || 'unlimited', `${policy.roundTimeoutSeconds} s per round`);
          return controlledWorkerRound(r, worker, withReview(prefix, feedback, { meta: r.meta, recovery: true }));
        });
        feedback = result ?? r.roundFeedback ?? feedback;
        if (r.meta.stopRequested || r.handoffRequested || r.meta.privateAssignment && r.meta.verifiedFactIds.length) return;
        check(!policy.maxConsecutiveFailures || r.meta.consecutiveFailures < policy.maxConsecutiveFailures, 'CONSECUTIVE_ROUND_FAILURES');
        if (!policy.maxRounds || n < policy.maxRounds) await researchDelay(r, policy.roundDelaySeconds);
      }
    } finally {
      if (change) {
        const possiblySent = r.meta.sessions.some(entry => entry.role === 'worker' && entry.assignmentVersion === change.input.version + 1
          && !['not-sent', 'rejected'].includes(entry.sendState));
        await confirmChange(change, possiblySent ? 'unconfirmed' : 'undelivered');
      }
    }
  }

  async function projectWorkerOpening(r, brief, limit, timeLimit) {
    const slot = r.meta.workerId;
    if (r.meta.refinementScope) {
      const { branchId, taskId } = r.meta.refinementScope;
      const head = substitute(templates.Q3[0].split('\n')[0], { branchId, taskId, round: r.meta.round,
        roundLimit: limit, timeLimit }, 'Q3');
      return [head, r.meta.privateAssignment && line('privateFactRun'), brief].filter(Boolean).join('\n\n');
    }
    const refs = await referenceReader.getMounted(r.meta.projectId, { allowUnregistered: true });
    const header = line('legacy', { slot, round: r.meta.round, roundLimit: limit, timeLimit });
    return [header, r.meta.subgoalId && `Bound subgoal ${r.meta.subgoalId}`, referenceText(refs)].filter(Boolean).join('\n');
  }

  async function workerTurns(r, worker) {
    if (r.meta.executionPolicy) return researchTurns(r, worker);
    let feedback = null;
    for (let n = 1; n <= 3; n++) {
      r.meta.round = n; r.roundSubmission = null; r.roundFeedback = null;
      await phase(r, 'working');
      const brief = await workerAssignment(r, worker);
      const prefix = r.meta.mode === 'project-worker'
        ? await projectWorkerOpening(r, brief, 3, `deadline ${new Date(r.meta.deadlineAt).toISOString()}`)
        : message('B2', { turn: n, deadline: new Date(r.meta.deadlineAt).toISOString() });
      const prompt = withReview(prefix, feedback, { meta: r.meta, recovery: true });
      if (r.meta.mode === 'project-worker') {
        feedback = await controlledWorkerRound(r, worker, prompt) ?? feedback;
        if (r.handoffRequested || r.meta.privateAssignment && r.meta.verifiedFactIds.length) return;
        continue;
      }
      await round(r, 'worker', worker, prompt);
      if (r.handoffRequested) return;
      if (!r.roundSubmission) { feedback = r.roundFeedback ?? feedback; continue; }
      feedback = await verifySubmission(r, r.roundSubmission);
    }
  }

  async function pipeline(r) {
    try {
      await phase(r, 'setup'); r.meta.state = 'running';
      const root = rootTaskReceipt(await step(r, () => sdk.tasks.get(r.meta.taskId)), r.meta);
      check(!TASK_TERMINAL.has(root.status), 'ROOT_TASK_INACTIVE');
      const roles = r.meta.mode === 'project-worker' ? ['worker', 'verifier'] : ROLES;
      await step(r, () => (typeof profiles.syncRolePrompts === 'function' ? profiles.syncRolePrompts({ roles }).catch(() => null) : Promise.resolve(null)));
      const selections = {};
      for (const role of roles) {
        const selected = r.meta.mode === 'project-worker' && role === 'worker' && r.meta.selections?.worker
          ? copy(r.meta.selections.worker) : await step(r, () => profiles.getRoleModel(role));
        check(selected?.role === role && selected.source === (r.meta.privateAssignment && role === 'worker' ? 'private-pool' : 'saved-role') && typeof selected.agentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(selected.agentId) && object(selected.model) && typeof selected.model.id === 'string' && typeof selected.model.provider === 'string', 'SAVED_ROLE_INVALID');
        selections[role] = selected;
      }
      const catalog = await step(r, () => sdk.models.listAvailable());
      check(object(catalog) && catalog.ok !== false && !catalog.error && Array.isArray(catalog.models), 'MODEL_CATALOG_INVALID');
      check(roles.every((role) => catalog.models.some((m) => m?.id === selections[role].model.id && m.provider === selections[role].model.provider)), 'MODEL_NOT_AVAILABLE');
      r.meta.selections = selections; await persist(r);
      for (const role of roles) {
        const status = await step(r, () => roleToolStatus(r, role));
        check(status.resolvedMode === 'full', 'ROLE_TOOLS_REQUIRE_FULL');
        check(status.appEnabled && status.disabledTools.length === 0, 'ROLE_TOOLS_DISABLED');
      }
      if (r.meta.mode === 'project-worker') {
        const worker = await workspace(r, 'worker');
        await createCoreTask(r);
        r.core = createCore({ taskId: r.meta.coreTaskId }); check(r.core?.call && r.core?.dispose, 'CORE_INVALID');
        await workerTurns(r, worker);
        await terminate(r, r.meta.stopRequested ? 'stopped' : 'finished');
        return;
      }
      const input = await step(r, () => store.readJson(pathOf(r, 'input.json')));
      const prepared = await step(r, () => contexts.prepare({ problem: input.problem, operatorProfile: input.operatorProfile ?? line('noPreferences'), workerTask: input.workerTask ?? line('planningTask') }));
      check(prepared?.state === 'ready', 'PROJECT_NOT_READY');
      check(prepared.reused !== true && ![...runs.values()].some((other) => other !== r && other.meta.projectId === prepared.projectId), 'PROJECT_NOT_FRESH');
      r.meta.projectId = contextId(prepared.projectId); await persist(r);
      await createCoreTask(r);
      r.core = createCore({ taskId: r.meta.coreTaskId }); check(r.core?.call && r.core?.dispose, 'CORE_INVALID');
      const main = await workspace(r, 'main'), worker = await workspace(r, 'worker');
      await phase(r, 'planning');
      await round(r, 'main', main, message('B1', { deadline: new Date(r.meta.deadlineAt).toISOString() }));
      await r.assignmentPromise; ensure(r);
      check(r.meta.assignmentFile === `${worker.relative}/TASK.md`, 'MAIN_ASSIGNMENT_MISSING');
      await workerTurns(r, worker);
      await phase(r, 'summarizing');
      const summary = await round(r, 'main', main, await boundedSummary(r, store));
      r.meta.summaryFile = pathOf(r, 'summary.txt'); await store.write(r.meta.summaryFile, summary.finalText);
      await terminate(r, 'finished');
    } catch (e) { if (r.unsettledMutation) e.indeterminate = true; await terminate(r, r.controller.signal.aborted && r.meta.state === 'stopped' ? 'stopped' : 'failed', e); }
  }

  async function launch(context) {
    const id = context?.input?.runId, nonce = context?.input?.nonce;
    const r = runs.get(id), permit = nonces.get(id);
    if (isDisposed() || context?.kind !== 'schedule' || !r || !permit || permit !== nonce || r.promise || !ACTIVE.has(r.meta.state) || r.meta.deadlineAt !== null && Date.now() >= r.meta.deadlineAt) return { status: 'ignored' };
    nonces.delete(id);
    if (typeof context.scheduleId === 'string') r.scheduleIds.add(context.scheduleId);
    // This continuation inherits the formal App-scope handler, not a tool call token.
    r.pipelinePending = true;
    r.promise = Promise.resolve().then(async () => { for (const sid of [...r.scheduleIds]) await unschedule(r, sid); ensure(r); await pipeline(r); })
      .catch((e) => terminate(r, 'failed', e)).finally(() => { r.pipelinePending = false; releaseCoordinator(r); });
    r.promise.catch(() => {});
    return { status: 'started', runId: id };
  }

  async function run(input, context) {
    encoded(input); fields(input, ['problem', 'operatorProfile', 'workerTask', 'timeoutSeconds'], ['problem']); text(input.problem);
    for (const key of ['operatorProfile', 'workerTask']) if (input[key] !== undefined) text(input[key]);
    check(typeof context?.callToken === 'string' && context.callToken && typeof context.sessionPath === 'string' && context.sessionPath, 'CALLER_UNBOUND');
    if (deferHistoricalWork) await confirmGlobalResearchIdle();
    return startAdmitted(admit(input, context), context);
  }

  function isWorkerAdmissionRejection(error) { return !!error && typeof error === 'object' && workerAdmissionRejections.has(error); }

  async function workerDispatchSelection(raw) {
    const dispatch = normalizeWorkerDispatch(raw);
    const saved = await bounded(profiles.getRoleModel('worker'));
    check(saved?.role === 'worker' && saved.source === 'saved-role' && typeof saved.agentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(saved.agentId), 'SAVED_ROLE_INVALID');
    const catalog = await bounded(sdk.models.listAvailable());
    check(object(catalog) && catalog.ok !== false && !catalog.error && Array.isArray(catalog.models), 'MODEL_CATALOG_INVALID');
    const chosen = validateWorkerSelection({
      model: dispatch.model ?? saved.model,
      ...(Object.hasOwn(dispatch, 'thinkingLevel') ? { thinkingLevel: dispatch.thinkingLevel } : {}),
    }, catalog.models);
    if (Object.hasOwn(dispatch, 'thinkingLevel')) {
      check(typeof sdk.capabilities?.get === 'function', 'CAPABILITY_STATUS_UNAVAILABLE');
      let response; try { response = await bounded(sdk.capabilities.get({})); }
      catch { throw failure('CAPABILITY_STATUS_UNAVAILABLE'); }
      check(response && response.ok !== false && !response.error && Array.isArray(response.capabilities), 'CAPABILITY_STATUS_INVALID');
      const matches = response.capabilities.filter((row) => row?.capability === 'app/session.thinking-level');
      check(matches.length === 1 && ['always', 'session', 'denied', 'not_asked'].includes(matches[0].status)
        && ['hard', 'advisory'].includes(matches[0].enforcement), 'CAPABILITY_STATUS_INVALID');
      check(['always', 'session'].includes(matches[0].status), 'THINKING_LEVEL_NOT_GRANTED');
    }
    return {
      dispatch,
      selection: {
        ...copy(saved), model: chosen.model,
        ...(Object.hasOwn(chosen, 'thinkingLevel') ? { thinkingLevel: chosen.thinkingLevel } : {}),
      },
    };
  }

  async function validateWorkerDispatch(input) { return (await workerDispatchSelection(input)).dispatch; }

  async function workerAdmission(input, options) {
    fields(options, ['assertAdmission', 'assertDispatch', 'displayTitle', 'subgoalId', 'taskPreview', 'workerLabel', 'refinementScope', 'refinementTask', 'privateAssignment'], []);
    check(options.assertAdmission === undefined || typeof options.assertAdmission === 'function', 'INVALID_ADMISSION_GUARD');
    check(options.assertDispatch === undefined || typeof options.assertDispatch === 'function', 'INVALID_ADMISSION_GUARD');
    const hasDisplayTitle = Object.hasOwn(options, 'displayTitle');
    check(!hasDisplayTitle || typeof options.displayTitle === 'string', 'INVALID_INPUT');
    const displayTitle = hasDisplayTitle ? workerDisplayTitle(options.displayTitle) : undefined;
    const hasSubgoalId = Object.hasOwn(options, 'subgoalId') && options.subgoalId !== undefined;
    check(!hasSubgoalId || typeof options.subgoalId === 'string' && SUBGOAL_ID.test(options.subgoalId), 'INVALID_INPUT');
    const subgoalId = hasSubgoalId ? options.subgoalId : undefined;
    const hasTaskPreview = Object.hasOwn(options, 'taskPreview') && options.taskPreview !== undefined;
    check(!hasTaskPreview || typeof options.taskPreview === 'string', 'INVALID_INPUT');
    const taskPreview = hasTaskPreview ? extractSnippet(options.taskPreview, 36) || undefined : undefined;
    let workerLabel;
    if (Object.hasOwn(options, 'workerLabel') && options.workerLabel !== undefined) {
      try { workerLabel = normalizeWorkerLabel(options.workerLabel) || undefined; }
      catch { throw failure('INVALID_INPUT'); }
    }
    let refinementScope;
    if (Object.hasOwn(options, 'refinementScope') && options.refinementScope !== undefined && options.refinementScope !== null) {
      const rs = copy(options.refinementScope);
      check(object(rs) && typeof rs.branchId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rs.branchId)
        && Array.isArray(rs.allowedFactIds) && rs.allowedFactIds.every((f) => typeof f === 'string' && FID.test(f))
        && (rs.forbiddenFactIds === undefined || Array.isArray(rs.forbiddenFactIds) && rs.forbiddenFactIds.every((f) => typeof f === 'string' && FID.test(f)))
        && typeof rs.taskId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rs.taskId),
        'INVALID_INPUT');
      refinementScope = {
        branchId: rs.branchId,
        taskId: rs.taskId,
        allowedFactIds: [...new Set(rs.allowedFactIds)],
        forbiddenFactIds: [...new Set(rs.forbiddenFactIds ?? [])],
      };
    }
    encoded(input); fields(input, ['projectId', 'workerId', 'timeoutSeconds', 'workerPolicy', 'model', 'thinkingLevel'], ['projectId', 'workerId']);
    if (Object.hasOwn(input, 'workerPolicy')) normalizeResearchWorkerPolicy(input.workerPolicy);
    contextId(input.projectId); contextId(input.workerId);
    await assertProjectNotSupersededOnDisk(input.projectId);
    check(typeof contexts.prepareProjectWorkspace === 'function', 'DEPENDENCY_MISSING');
    const explicit = Object.hasOwn(input, 'model') || Object.hasOwn(input, 'thinkingLevel');
    let selected, privateAssignment;
    if (options.privateAssignment || isResearcherId(input.workerId)) {
      const a = options.privateAssignment;
      check(a && isResearcherId(input.workerId) && !explicit && a.selection?.source === 'private-pool'
        && a.selection.role === 'worker' && a.selection.romanName === a.romanName && /^run-[a-f0-9-]{36}$/.test(a.attempt)
        && a.kind === (refinementScope ? 'refinement' : 'goal') && a.subgoalId === (subgoalId ?? null), 'POOL_ASSIGNMENT_INVALID');
      const { selection, ...rest } = copy(a);
      privateAssignment = rest;
      const expected = { ...input, runId: a.attempt, privateAssignment, assignmentVersion: a.version };
      await confirmAssignment(sdk, expected, { startup: true });
      await exactAssignment(store, expected, store.absolute(`context/projects/${input.projectId}/workers/${input.workerId}`),
        () => assertWorkerAdmission(options.assertAdmission));
      selected = { selection };
    } else if (explicit) {
      selected = await workerDispatchSelection(Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]])));
    }
    const runInput = copy(input);
    if (refinementScope) runInput.workerTask = text(options.refinementTask);
    return { runInput, workerSelection: selected?.selection, displayTitle, subgoalId, taskPreview, workerLabel, refinementScope,
      privateAssignment, assertAdmission: options.assertAdmission };
  }

  async function startWorkerRun(input, context, options = {}) {
    let admitted;
    try {
      const { runInput, ...worker } = await workerAdmission(input, options);
      assertWorkerAdmission(options.assertDispatch);
      admitted = admit(runInput, context, worker);
    } catch (error) {
      if (error && typeof error === 'object') workerAdmissionRejections.add(error);
      throw error;
    }
    return startAdmitted(admitted, context);
  }

  async function checkWorkerRunRef(base, projectId, workerId) {
    let ref;
    try { ref = await store.readJson(`${base}/run-ref.json`); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    check(object(ref) && Object.keys(ref).length === 4 && ref.schemaVersion === 1
      && ref.projectId === projectId && ref.workerId === workerId, 'WORKER_RUN_REF_INVALID');
    contextId(ref.runId);
    // Read the authoritative record even if a cached runtime is available. An
    // unreadable/missing journal is not evidence that its worker is idle.
    const meta = await store.readJson(`${BASE}/${ref.runId}/run.json`), previous = runs.get(ref.runId);
    check(meta?.runId === ref.runId && meta.mode === 'project-worker'
      && meta.projectId === projectId && meta.workerId === workerId && previous
      && canonical(meta) === canonical(previous.meta), 'WORKER_RUN_REF_INVALID');
    check(cleanWorkerTerminal(meta) && !workerBusy(previous) && !workerSettlementPending(previous), 'WORKER_BUSY');
  }

  function admit(input, context, worker) {
    const projectWorker = !!worker;
    const { assertAdmission, workerSelection, displayTitle, subgoalId, taskPreview, workerLabel, refinementScope, privateAssignment } = worker ?? {};
    const configured = projectWorker && Object.hasOwn(input, 'workerPolicy');
    const timeout = configured && !Object.hasOwn(input, 'timeoutSeconds') ? null : configured ? input.timeoutSeconds : input.timeoutSeconds ?? 900;
    const maxTimeout = projectWorker ? MAX_TIMER_SECONDS : 900;
    check(configured && timeout === null && !Object.hasOwn(input, 'timeoutSeconds') || Number.isInteger(timeout) && timeout >= 60 && timeout <= maxTimeout, 'INVALID_TIMEOUT');
    const executionPolicy = configured ? readResearchExecutionPolicy({
      mode: 'research-rounds',
      workerPolicy: normalizeResearchWorkerPolicy(input.workerPolicy), totalTimeoutSeconds: timeout,
    }) : undefined;
    check(typeof context?.callToken === 'string' && context.callToken && typeof context.sessionPath === 'string' && context.sessionPath, 'CALLER_UNBOUND');
    assertWorkerAdmission(assertAdmission);
    if (isDisposed() || isDataRootFailed()) throw Object.assign(failure('RECOVERY_BLOCKED'), { recoveryErrors: copy(recoveryErrors) });
    check(!configuring, 'CONFIGURATION_BUSY');
    const currentActive = getActive();
    if (currentActive) releaseCoordinator(currentActive);
    if (projectWorker) {
      check(!deferHistoricalWork || admittedProjects.get(input.projectId)?.granted && admittedProjects.delete(input.projectId)
        && [...runs.values()].every((r) => r.meta.projectId !== input.projectId || deferredWorkerReady(r)), 'PROJECT_HISTORY_UNCONFIRMED');
      check(!unconfirmedWorkers.has(workerKey(input.projectId, input.workerId)), 'WORKER_BUSY');
      check(![...runs.values()].some((r) => r.meta.mode !== 'project-worker' && r.meta.projectId === input.projectId), 'LEGACY_PROJECT_FORBIDDEN');
      check(![...runs.values()].some((r) => r.meta.mode !== 'project-worker' && coordinatorBusy(r)), 'RUN_BUSY');
      check(![...runs.values()].some((r) => r.meta.mode === 'project-worker' && r.meta.projectId === input.projectId
        && r.meta.workerId === input.workerId && (workerBusy(r) || workerSettlementPending(r))), 'WORKER_BUSY');
    } else check(!getActive() && ![...runs.values()].some(coordinatorBusy), 'RUN_BUSY');
    const runId = privateAssignment?.attempt ?? `run-${randomUUID()}`;
    check(!runs.has(runId), 'RUN_BUSY');
    const resolvedTaskPreview = taskPreview || (!projectWorker ? (extractSnippet(input.workerTask || input.problem, 36) || undefined) : undefined);
    const r = runtime({
      schemaVersion: privateAssignment ? 2 : 1, runId,
      ...(privateAssignment && { privateAssignment, assignmentVersion: privateAssignment.version }),
      ...(projectWorker ? { mode: 'project-worker', workerId: input.workerId, ...(workerLabel ? { workerLabel } : {}), workerFeedbackMode: 'same-session', ...(subgoalId ? { subgoalId } : {}), ...(refinementScope ? { refinementScope: copy(refinementScope) } : {}) } : {}),
      ...(displayTitle ? { displayTitle } : {}),
      ...(resolvedTaskPreview ? { taskPreview: resolvedTaskPreview } : {}),
      projectId: projectWorker ? input.projectId : null, taskId: null, owner: null, state: 'queued', phase: 'queued', round: 0, createdAt: Date.now(), deadlineAt: timeout === null ? null : Date.now() + timeout * 1000,
      ...(configured ? { executionPolicy, roundDeadlineAt: null, consecutiveFailures: 0, lastRoundOutcome: null, stopRequested: false } : {}),
      finalizing: false, cleanupPending: false, indeterminate: false, abortOutcome: 'not-requested', cleanupErrors: [], error: null, taskCreatePending: false, schedulePending: false,
      ...(workerSelection ? { selections: { worker: copy(workerSelection) } } : {}),
      scheduleIds: [], sessions: [], submissions: [], candidateSettlement: null, submissionDiagnostics: submissionHistory(), verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
    });
    if (refinementScope) r.refinementTask = input.workerTask;
    r.assertAdmission = assertAdmission; // Process-local trusted callback; never part of input/meta or recovery.
    r.admissionPending = true; if (!projectWorker) setActive(r); runs.set(runId, r);
    return { r, input, timeout };
  }

  async function startAdmitted({ r, input, timeout }, context) {
    const { runId, displayTitle, privateAssignment } = r.meta;
    const projectWorker = r.meta.mode === 'project-worker';
    if (timeout !== null) r.timer = setTimeout(() => { void terminate(r, 'failed', failure('DEADLINE_EXCEEDED')); }, timeout * 1000);
    try {
      await store.mkdir(`${BASE}/${runId}`, true); await store.write(pathOf(r, 'input.json'), encoded(input)); await persist(r);
      if (projectWorker) {
        const base = `context/projects/${input.projectId}/workers/${input.workerId}`;
        // ProjectService prepares and assigns this logical worker first. Never
        // bootstrap a legacy run workspace or rewrite its task during admission.
        const receipt = await step(r, () => store.readJson(`${base}/project-workspace.json`));
        check(receipt?.scope === 'logical-worker' && receipt.state === 'ready' && receipt.projectId === input.projectId
          && receipt.workerId === input.workerId && receipt.role === 'worker' && receipt.verificationId === null
          && !Object.hasOwn(receipt, 'runId') && receipt.cwd === store.absolute(base), 'WORKSPACE_MISMATCH');
        await step(r, () => checkWorkerRunRef(base, input.projectId, input.workerId));
        assertWorkerAdmission(r.assertAdmission);
        await step(r, () => store.write(`${base}/run-ref.json`, encoded({
          schemaVersion: 1, projectId: input.projectId, workerId: input.workerId, runId,
        }), true));
      }
      r.meta.taskCreatePending = true; await persist(r);
      const taskPromise = tracked(r, Promise.resolve().then(() => {
        try { assertWorkerAdmission(r.assertAdmission); }
        catch (error) { r.meta.taskCreatePending = false; throw error; } // No SDK request was issued.
        const label = projectWorker ? `${privateAssignment?.romanName ?? input.workerId} · ${displayTitle ?? DEFAULT_WORKER_DISPLAY_TITLE}` : 'Math bounded research';
        return sdk.tasks.create({ scope: 'session', callToken: context.callToken, handlerKey: HANDLER, label, delivery: 'next-step', metadata: { researchRunId: runId } });
      }).then(async (task) => {
        check(task?.pluginId === 'hana-math' && task.scope === 'session' && task.delivery === 'next-step' && typeof task.taskId === 'string' && typeof task.parentSessionId === 'string' && task.parentSessionId && task.parentSessionPath === context.sessionPath && (!privateAssignment || task.parentSessionId === privateAssignment.actor), 'OWNER_UNCONFIRMED');
        r.meta.taskId = task.taskId; r.meta.owner = { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath }; r.meta.taskCreatePending = false; await persist(r);
        if (!ACTIVE.has(r.meta.state)) { taskReceipt(await bounded(sdk.tasks.fail(task.taskId, taskFailure(r.meta, 'LATE_TASK_CREATE'))), task.taskId, 'failed'); await persist(r); }
        return task;
      }));
      await bounded(taskPromise); ensure(r);
      const nonce = randomBytes(24).toString('hex'); nonces.set(runId, nonce);
      r.meta.schedulePending = true; await persist(r);
      const scheduling = tracked(r, Promise.resolve().then(() => {
        try { assertWorkerAdmission(r.assertAdmission); }
        catch (error) { r.meta.schedulePending = false; throw error; } // No SDK request was issued.
        return sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt: Date.now(), payload: { runId, nonce }, label: 'Math research once' });
      }).then(async (schedule) => {
        check(typeof schedule?.scheduleId === 'string' && schedule.scope === 'app' && schedule.handlerKey === HANDLER && schedule.pluginId === 'hana-math', 'SCHEDULE_UNCONFIRMED');
        r.meta.schedulePending = false; r.scheduleIds.add(schedule.scheduleId); r.meta.scheduleIds = [...r.scheduleIds];
        if (r.promise || !ACTIVE.has(r.meta.state)) await unschedule(r, schedule.scheduleId); else await persist(r);
        return schedule;
      }));
      await bounded(scheduling); return view(r);
    } catch (e) { void terminate(r, 'failed', e); throw Object.assign(e, { runId, taskId: r.meta.taskId }); }
    finally { r.admissionPending = false; releaseCoordinator(r); }
  }

  async function stopRun(r) {
    try { await bounded(terminate(r, 'stopped', failure('EXPLICIT_STOP'))); }
    catch (e) { if (e.code !== 'CONTROL_TIMEOUT') throw e; }
    // A slow cleanup continues in its tracked promise; never claim confirmed abort.
    return view(r);
  }

  async function stopProjectWorker(projectId, runId, options = {}) {
    fields(options, ['force'], []); if (Object.hasOwn(options, 'force')) check(typeof options.force === 'boolean', 'INVALID_INPUT');
    const r = projectWorker(projectId, runId);
    check(!r.deferredHistory, 'PROJECT_HISTORY_UNCONFIRMED');
    if (options.force && coordinatorBusy(r)) r.gracefulRound = null;
    if (r.meta.executionPolicy && !options.force && ACTIVE.has(r.meta.state) && !r.meta.finalizing) {
      const scope = r.roundScope;
      if (r.meta.stopRequested !== true && inGracefulRound(r, scope)) {
        r.gracefulRound = { scope, round: r.meta.round, normalBoundary: false };
      }
      r.meta.stopRequested = true; r.wakeDelay?.();
      await bounded(persist(r));
      if (!r.roundScope) void terminate(r, 'stopped', failure('EXPLICIT_STOP'));
      return view(r);
    }
    if (r.recoveryUnsettled && !ACTIVE.has(r.meta.state)) {
      const { checking } = recoveryCheck(r);
      try { await bounded(checking); } catch (error) { if (error.code !== 'CONTROL_TIMEOUT') throw error; }
      return view(r);
    }
    return stopRun(r);
  }

  async function setupStatus(runId, context) {
    const r = await owned(runId, context);
    const roles = [];
    for (const role of ROLES) {
      try { roles.push(await bounded(roleToolStatus(r, role))); }
      catch (error) { roles.push({ role, error: errorInfo(error) }); }
    }
    let rows = [], capabilityError = null;
    try {
      check(typeof sdk.capabilities?.get === 'function', 'CAPABILITY_STATUS_UNAVAILABLE');
      const value = await bounded(sdk.capabilities.get({}));
      check(value && !value.error && value.ok !== false && Array.isArray(value.capabilities), 'CAPABILITY_STATUS_INVALID');
      rows = value.capabilities;
    } catch (error) { capabilityError = errorInfo(error); }
    const capabilities = SETUP_CAPABILITIES.map((capability) => {
      const matches = rows.filter((row) => row?.capability === capability);
      const row = matches.length === 1 ? matches[0] : null;
      const valid = row && ['always', 'session', 'denied', 'not_asked'].includes(row.status) && ['hard', 'advisory'].includes(row.enforcement);
      return { capability, status: valid ? row.status : 'unknown', enforcement: valid ? row.enforcement : 'unknown' };
    });
    return { runId, roles, capabilities, capabilityError, sessionEffect: 'new-session-required' };
  }

  async function setToolMode(runId, role, toolMode, context) {
    const r = await owned(runId, context);
    check(ROLES.includes(role) && ROLE_TOOL_MODES.includes(toolMode), 'INVALID_INPUT');
    if (deferHistoricalWork) await confirmGlobalResearchIdle();
    check(!isDisposed() && !configuring, 'CONFIGURATION_BUSY');
    check(!getActive() && !recoveryErrors.length && ![...runs.values()].some((item) => ACTIVE.has(item.meta.state)
      || candidatePending(item.meta) || item.meta.finalizing || item.meta.cleanupPending || item.meta.runtimeCleanupPending || item.meta.indeterminate || item.meta.pendingMutations.length
      || item.meta.taskSettlementPending || item.meta.taskCreatePending || item.meta.coreTaskCreatePending || item.meta.coreTaskSettlementPending || item.meta.schedulePending
      || item.readCores.size || item.operations.size || item.pending.size), 'RESEARCH_UNSETTLED');
    configuring = true;
    let saved = null, attempted = false;
    try {
      const before = await roleToolStatus(r, role);
      check(typeof profiles.setRoleToolMode === 'function', 'ROLE_TOOL_MODE_UNAVAILABLE');
      // Keep the mutex until the actual host write settles, not merely a timeout.
      attempted = true;
      saved = await profiles.setRoleToolMode(role, before.agentId, toolMode);
      const latest = await roleToolStatus(r, role);
      check(latest.resolvedMode === toolMode, 'SAVE_NOT_CONFIRMED');
      return { runId, role, ...saved, status: latest };
    } catch (error) {
      return {
        runId, role, error: errorInfo(error), saved: false,
        applied: saved?.changed || Array.isArray(error?.applied) && error.applied.includes('tool_call_mode') ? ['tool_call_mode'] : [],
        writeState: saved?.saved ? 'confirmed' : ['not-attempted', 'confirmed', 'unconfirmed'].includes(error?.writeState) ? error.writeState : attempted ? 'unconfirmed' : 'not-attempted',
        sessionEffect: 'new-session-required',
      };
    } finally { configuring = false; }
  }

  async function stop(runId, context) {
    // Close admission for a live run without yielding to a tool continuation.
    let r = runs.get(runId);
    if (r) { assertResearchOwner(r.meta, context); check(!r.meta.privateAssignment, 'OWNER_DENIED'); }
    else r = await owned(runId, context);
    check(!r.deferredHistory, 'PROJECT_HISTORY_UNCONFIRMED');
    return r.meta.executionPolicy ? stopProjectWorker(r.meta.projectId, runId) : stopRun(r);
  }

  async function result(runId, factId, context, options = {}, bindProjectDelivery) {
    const r = await owned(runId, context); check(!isDisposed(), 'DISPOSED'); check(!configuring, 'CONFIGURATION_BUSY');
    check(!r.deferredHistory || priorJournalReadSettled(r.meta), 'RUN_UNSETTLED');
    const naturalHistoryRead = r.deferredHistory && !priorJournalSettled(r.meta);
    check(!candidatePending(r.meta) && !r.meta.runtimeCleanupPending, 'RUN_UNSETTLED');
    const list = factId === undefined || factId === null;
    options = factPageOptions(options, { factId: list ? undefined : factId, projectId: r.meta.projectId ?? undefined, code: 'INVALID_INPUT' });
    if (list && !r.meta.projectId) {
      check(!Object.hasOwn(options, 'cursor'), 'FACT_PAGE_UNPREPARED');
      return { runId, projectId: null, facts: [], page: null };
    }
    check(list || typeof factId === 'string' && FID.test(factId) && r.meta.projectId, 'INVALID_FACT_ID');
    check(!r.meta.finalizing && !r.meta.cleanupPending && !r.meta.runtimeCleanupPending && !r.meta.indeterminate, 'RUN_UNSETTLED');
    const meta = r.meta, owner = meta.owner, projectId = meta.projectId, workerId = meta.workerId;
    const { taskId, coreTaskId, endedAt } = meta, sessionId = owner?.sessionId, callerPath = context.sessionPath, token = context.callToken;
    const runSettled = () => !isDisposed() && !configuring && !r.persistenceFailed && runs.get(runId) === r && r.meta === meta
      && meta.mode === 'project-worker' && meta.runId === runId && meta.projectId === projectId && meta.workerId === workerId
      && meta.owner === owner && owner?.sessionId === sessionId && owner?.sessionPath === callerPath
      && context.sessionPath === callerPath && context.callToken === token && meta.taskId === taskId && meta.coreTaskId === coreTaskId && meta.endedAt === endedAt
      && taskIdValid(taskId) && taskIdValid(coreTaskId) && taskId !== coreTaskId && validTerminalEnd(endedAt)
      && meta.state === 'finished' && meta.phase === 'finished' && meta.abortOutcome === 'confirmed'
      && meta.taskTerminalExpected === 'completed' && meta.coreTaskTerminalExpected === 'completed' && meta.taskSettlementPending === false
      && !coordinatorBusy(r) && cleanWorkerTerminal(meta) && (r.recovered ? priorJournalReadSettled(meta) : r.coreDisposed);
    let deliveryObj;
    if (typeof bindProjectDelivery === 'function' && runSettled()) {
      try { deliveryObj = bindProjectDelivery({ projectId, workerId, runId, sessionId }, context); } catch { /* Optional; leave the normal read alone. */ }
    }
    const operation = list ? 'fact_list_page' : 'fact_get';
    const binding = { projectId, runId, role: 'main', author: meta.selections?.main?.agentId || 'research-result' };
    const core = createCore(); r.readCores.add(core);
    let attempt;
    const reading = Promise.resolve().then(() => {
      // Same taskless read as before. A finished task is a business witness,
      // not a runtime grant; never pass its ID back to the Host.
      attempt = deliveryObj ? core.call(binding, operation, list ? options : { fact_id: factId }, undefined, projectWorkerResultOptions(binding, operation))
        : core.call(binding, operation, list ? options : { fact_id: factId });
      return attempt;
    });
    r.operations.add(reading);
    const offer = (out, raw) => {
      if (!deliveryObj || !runSettled()) return;
      const retire = takeSettledCoreExchange(core, attempt, operation, raw);
      if (!retire) return;
      const expected = JSON.stringify(out);
      const bytes = list ? null : Buffer.from(out.fact.markdown, 'utf8');
      const sha256 = bytes && createHash('sha256').update(bytes).digest('hex');
      offerReadDelivery(out, context, 'worker_result', {
        retire,
        matches: (evidence) => JSON.stringify(evidence.value) === expected && (list || evidence.attachment?.sessionId === sessionId
          && evidence.attachment?.sha256 === sha256 && evidence.attachment.bytes === bytes.length),
        async reauthorize() {
          if (!runSettled()) return null;
          const projectGuard = await deliveryObj.reauthorize();
          return () => runSettled() && projectGuard() === true;
        },
      });
    };
    let value, primary = null, primaryInfo = null, cleanupError = null, output;
    try {
      value = await reading;
      encoded(value);
      if (list) {
        output = { runId, projectId: r.meta.projectId, ...validateFactPage(value, r.meta.projectId, options) };
      } else {
        check(isCanonicalFact(value) && value.fact_id === factId && typeof value.markdown === 'string', 'FACT_RESULT_INVALID');
        output = { runId, projectId: r.meta.projectId, fact: { fact_id: value.fact_id, markdown: value.markdown, predecessors: value.predecessors } };
      }
    } catch (error) {
      primary = error; primaryInfo = errorInfo(error); // Freeze before dispose may restamp the same runtime Error.
      if (!naturalHistoryRead && runtimeUnconfirmed(error)) {
        markRuntimeCleanup(r, error, core);
        try { await persist(r, { preserveRunError: true }); } catch { /* Preserve the read's primary; still dispose its owned handle. */ }
      }
    } finally {
      r.operations.delete(reading);
      try { await disposeCore(r, core); }
      catch (error) {
        cleanupError = error;
        if (!naturalHistoryRead) {
          r.meta.cleanupPending = true; r.meta.abortOutcome = 'unconfirmed'; r.meta.cleanupErrors.push(errorInfo(error));
        }
      }
    }
    clearRuntimeCleanup(r);
    // A successful historical Worker read leaves its journal and diagnostics
    // intact. New uncertainty still uses the existing fence.
    if (r.deferredHistory && meta.mode === 'project-worker' && !primary && !cleanupError) { offer(output, value); return output; }
    const cleanup = { confirmed: !cleanupError, error: cleanupError ? errorInfo(cleanupError) : null };
    r.meta.lastResultError = primary || cleanupError ? { primary: primaryInfo, cleanup } : null;
    try { await persist(r, { preserveRunError: true }); }
    catch (error) { if (!primary && !cleanupError) throw error; }
    if (primary) {
      // Keep the original exception (including internal Core receipt data), but
      // expose only the frozen primary and the independent final dispose result.
      try { primary.runtime = primaryInfo.runtime; primary.resultCleanup = cleanup; } catch { /* immutable Error */ }
      throw primary;
    }
    if (cleanupError) { try { cleanupError.resultCleanup = cleanup; } catch { /* immutable Error */ } throw cleanupError; }
    offer(output, value);
    return output;
  }

  async function invoke(tool, args, hostContext) {
    const name = Object.hasOwn(researchOperations, tool) ? researchOperations[tool] : tool;
    const coverageAttempt = tryHandleCoverageReport(tool, args, hostContext);
    if (coverageAttempt.handled) return coverageAttempt.promise;
    const binding = await bindings.authorize(name, hostContext);
    const r = runs.get(binding.runId);
    const privateWorker = binding.role === 'worker' && r?.meta.privateAssignment;
    if (privateWorker && r.roundSubmission && binding.assignmentVersion === r.meta.assignmentVersion) {
      const code = name === 'math_worker_handoff' ? 'HANDOFF_SUBMISSION_PENDING' : 'SUBMISSION_ALREADY_PENDING';
      recordWorkerFailure(r.meta, workerCall(r, binding, tool, args), code);
      throw failure(code);
    }
    const entry = assertInvocation(r, binding);
    check(tool === researchToolName(name, { timed: r.meta.mode !== 'project-worker', refinement: binding.refinement }), 'ROLE_DENIED');
    const invocationLive = () => assertInvocation(r, binding, entry);
    async function currentAssignment() {
      if (privateWorker) await step(r, () => confirmAssignment(sdk, r.meta));
      invocationLive();
    }
    async function releaseAfterAuthority(retire, delivered = () => true) {
      invocationLive();
      check(await workerToolStillEnabled(r, name), 'ROLE_DENIED');
      invocationLive();
      const current = await bindings.authorize(name, hostContext); // Fresh Host session and role ownership.
      const currentLive = () => { invocationLive(); assertInvocation(r, current, entry); return true; };
      currentLive();
      await retire(() => currentLive() && delivered());
      currentLive();
    }
    async function observe(operation, input) {
      let retire;
      const value = await coreCall(r, binding, operation, input, undefined, { guard: invocationLive, offerRetirement: (release) => { retire = release; } });
      // Searches/private notes are transient observations. Restart reconciliation
      // uses run metadata and Host receipts, never these IPC responses; canonical
      // knowledge and private notes live separately. No duplicate prose/audit.
      if (retire) {
        check(workerObservationMatches(operation, input, value), 'CORE_RESULT_INVALID');
        await releaseAfterAuthority(retire);
      }
      if (privateWorker) await currentAssignment();
      return value;
    }
    const call = workerCall(r, binding, tool, args);
    let attempt, submissionStage = 'input', prepareBusyError;
    const job = (async () => {
      if (privateWorker) await currentAssignment();
      if (SHARED_MUTATIONS.has(name) && name !== 'fact_revoke') {
        await assertProjectNotSupersededOnDisk(r.meta.projectId);
        invocationLive();
      }
      if (name === 'fact_submit' && binding.role === 'worker') attempt = beginSubmissionAttempt(r, binding, 'backend');
      encoded(args); check(object(args), 'INVALID_INPUT');
      if (name === MATERIAL_READ) {
        const predecessors = r.handles.find(item => item.entry === entry)?.predecessors;
        const planning = binding.role === 'main' && r.meta.phase === 'planning';
        return readMaterial(store, { ...binding, predecessors, planning }, args, currentAssignment);
      }
      if (name === WORKER_CONTEXT_TOOL) {
        check(binding.role === 'worker', 'ROLE_DENIED');
        check(validWorkerContextInput(args), 'INVALID_INPUT');
        const taskId = r.meta.coreTaskId, core = r.core;
        const live = () => {
          invocationLive();
          check(taskIdValid(taskId) && r.meta.coreTaskId === taskId && core && r.core === core && !r.coreDisposed, 'CORE_TASK_RECEIPT_MISMATCH');
          return true;
        };
        const authorizeRead = async () => {
          live();
          assertInvocation(r, await bindings.authorize(name, hostContext), entry);
          await currentAssignment();
          const [enabled, capabilities, selected, task] = await Promise.all([
            workerToolStillEnabled(r, name),
            bounded(sdk.capabilities.get({ sessionId: binding.sessionId })),
            bounded(sdk.sessions.getToolSelection({ sessionId: binding.sessionId })),
            bounded(sdk.tasks.get(taskId)),
          ]);
          const bound = r.handles.find((item) => item.entry === entry)?.handle.snapshot();
          check(enabled && workerContextToolEnabled(tool, binding.sessionId, capabilities, selected, bound), 'ROLE_DENIED');
          coreTaskReceipt(task, binding.runId, taskId, true);
          live();
        };
        await authorizeRead();
        const { cursor, ...selection } = args;
        let retire, value;
        if (args.section === 'review') {
          const load = () => step(r, () => readReview(r, binding, args.submissionId));
          const value = await load();
          return readPages([name, binding.projectId, binding.workerId, binding.runId, binding.assignmentVersion,
            r.meta.refinementScope?.branchId, args.submissionId], args, () => value, async () => {
            await authorizeRead();
            check((await load()).review === value.review, 'WORKER_REVIEW_INTEGRITY');
            live();
          });
        }
        if (args.section === 'assignment') {
          value = r.meta.privateAssignment ? await step(r, () => exactAssignment(store, r.meta, binding.cwd, live))
            : r.meta.refinementScope
            ? { section: 'assignment', task: r.refinementTask }
            : await step(r, () => readWorkerAssignment(store, binding, live));
        } else {
          value = await coreCall(r, binding, WORKER_CONTEXT_CORE, selection, undefined, { guard: live, offerRetirement: (release) => { retire = release; } });
        }
        checkedWorkerContextResult(selection, value);
        const page = await readPages([name, binding.projectId, binding.workerId, binding.runId, binding.subgoalId,
          r.meta.assignmentVersion, r.meta.refinementScope?.branchId], args, () => value, authorizeRead);
        if (retire) {
          await retire(live);
          await authorizeRead();
        }
        live();
        return page;
      }
      if (name === 'math_assign') {
        check(binding.role === 'main' && r.meta.phase === 'planning', 'PHASE_DENIED'); fields(args, ['task']); text(args.task);
        if (r.assignment !== undefined) { check(r.assignment === args.task, 'ASSIGNMENT_CONFLICT'); return r.assignmentPromise; }
        r.assignment = args.task;
        r.assignmentPromise = (async () => {
          const res = await contexts.assignResearchTask({ projectId: r.meta.projectId, runId: r.meta.runId, task: args.task });
          ensure(r);
          const taskFile = `context/projects/${r.meta.projectId}/research/${r.meta.runId}/worker/TASK.md`;
          check(res?.state === 'ready' && res.projectId === r.meta.projectId && res.runId === r.meta.runId
            && res.taskFile === taskFile && /^[a-f0-9]{64}$/.test(res.sha256 || ''), 'WORKSPACE_MISMATCH');
          r.meta.assignmentFile = taskFile; await persist(r); ensure(r); return { assigned: true };
        })();
        return r.assignmentPromise;
      }
      if (name === 'search_arxiv_theorems') { fields(args, ['query', 'num_results'], ['query']); text(args.query, 16384); return literature.search(args.query, args.num_results ?? 10, { signal: signal(r) }); }
      if (name === REFERENCE_READ_TOOL) {
        check(binding.role === 'worker' || binding.role === 'main', 'ROLE_DENIED');
        return referenceReader.read(binding.projectId, args, {
          subject: [binding.role, binding.workerId, binding.sessionId, binding.runId],
          recheck: async () => {
            assertInvocation(r, await bindings.authorize(name, hostContext), entry);
            await currentAssignment();
          },
        });
      }
      if (name === 'fact_get') {
        check(binding.role === 'worker' || binding.role === 'main', 'ROLE_DENIED');
        const request = factGetRequest(args);
        if (binding.role === 'main') {
          let value;
          try { value = await coreCall(r, binding, name, request.args); }
          catch (error) {
            if (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === name) {
              const code = error.coreError?.code;
              if (code === 'not_found' || code === 'revoked') throw Object.assign(failure(code === 'revoked' ? 'FACT_REVOKED' : 'FACT_NOT_FOUND'), { cause: error, runtime: runtimeFailureInfo(error) });
            }
            throw error;
          }
          assertInvocation(r, await bindings.authorize(name, hostContext, { confirmLifecycle: true }), entry);
          return checkedWorkerLookup(value, binding.projectId, request);
        }
        const taskId = r.meta.coreTaskId, core = r.core;
        const lookupLive = () => {
          invocationLive();
          check(taskIdValid(taskId) && r.meta.coreTaskId === taskId && core && r.core === core && !r.coreDisposed, 'CORE_TASK_RECEIPT_MISMATCH');
          return true;
        };
        const reauthorize = async () => {
          lookupLive();
          check(typeof sdk.capabilities?.get === 'function' && typeof sdk.sessions?.getToolSelection === 'function', 'ROLE_DENIED');
          const [enabled, capabilities, selected, task] = await Promise.all([
            workerToolStillEnabled(r, name),
            bounded(sdk.capabilities.get({ sessionId: binding.sessionId })),
            bounded(sdk.sessions.getToolSelection({ sessionId: binding.sessionId })),
            bounded(sdk.tasks.get(taskId)),
          ]);
          const bound = r.handles.find((item) => item.entry === entry)?.handle.snapshot();
          check(enabled && workerContextToolEnabled(tool, binding.sessionId, capabilities, selected, bound), 'ROLE_DENIED');
          coreTaskReceipt(task, binding.runId, taskId, true);
          assertInvocation(r, await bindings.authorize(name, hostContext, { confirmLifecycle: true }), entry);
          if (privateWorker) await currentAssignment();
          lookupLive();
        };
        await reauthorize();
        let value, retire;
        try {
          value = await coreCall(r, binding, name, request.args, undefined, { guard: lookupLive, offerRetirement: (release) => { retire = release; } });
        } catch (error) {
          if (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === name) {
            const code = error.coreError?.code;
            if (code === 'not_found' || code === 'revoked') throw Object.assign(failure(code === 'revoked' ? 'FACT_REVOKED' : 'FACT_NOT_FOUND'), { cause: error, runtime: runtimeFailureInfo(error) });
          }
          throw error; // Preserve actual Core and transport limits and diagnostics.
        }
        // Delivery authority and validation are required even when the bridge has
        // no owned exchange to retire (legacy runs, other platforms, or no proof).
        await reauthorize();
        const checked = checkedWorkerLookup(value, binding.projectId, request);
        if (retire) {
          // Refresh again AFTER waiting for the IPC lane, before any unlink.
          // A denial discovered there must both suppress delivery and retain IPC.
          let refreshed = false, denial;
          await retire(lookupLive, async () => {
            try { await reauthorize(); refreshed = true; return true; }
            catch (error) { denial = error; return false; }
          });
          if (denial) throw denial;
          if (!refreshed) await reauthorize(); // No lane evidence (e.g. timeout); no cleanup.
        }
        lookupLive();
        return checked;
      }
      if (name === 'math_local_memory') {
        check(binding.role === 'worker', 'ROLE_DENIED');
        check(localMemoryActions.includes(args.action), 'INVALID_INPUT');
        if (args.action === 'append') {
          fields(args, ['action', 'text'], ['action', 'text']);
          text(args.text, 256 * 1024);
          return coreCall(r, binding, 'local_memory_append', { text: args.text });
        }
        if (args.action === 'search') {
          fields(args, ['action', 'query', 'limit'], ['action', 'query']);
          text(args.query, 4096);
          const payload = { query: args.query };
          if (args.limit !== undefined && args.limit !== null) {
            check(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 50, 'INVALID_INPUT');
            payload.limit = args.limit;
          }
          return observe('local_memory_search', payload);
        }
        fields(args, ['action', 'limit', 'offset', 'cursor'], ['action']);
        const payload = {};
        if (args.cursor != null) {
          check(typeof args.cursor === 'string' && args.limit == null && args.offset == null, 'INVALID_INPUT');
          payload.cursor = args.cursor;
        }
        if (args.limit !== undefined && args.limit !== null) {
          check(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 100, 'INVALID_INPUT');
          payload.limit = args.limit;
        }
        if (args.offset !== undefined && args.offset !== null) {
          check(Number.isInteger(args.offset) && args.offset >= 0 && args.offset <= Number.MAX_SAFE_INTEGER, 'INVALID_INPUT');
          payload.offset = args.offset;
        }
        return observe('local_memory_read', payload);
      }
      if (name === 'math_worker_handoff') {
        check(binding.role === 'worker', 'ROLE_DENIED');
        return recordHandoff({ r, entry, args, store, persist, live: currentAssignment });
      }
      if (name === 'fact_submit') {
        check(!r.handoffPending && !r.handoffRequested, 'HANDOFF_CONFLICT');
        return handleFactSubmit({
          r, binding, entry, args, hostContext, invocationLive, releaseAfterAuthority, attempt,
          setSubmissionStage: (stage) => { submissionStage = stage; },
          setPrepareBusyError: (err) => { prepareBusyError = err; },
        });
      }
      if (name === 'math_verification_report') {
        return handleVerificationReport({ r, binding, entry, args });
      }
      if (name === 'math_subgoal_read') {
        check(binding.role === 'main' || binding.role === 'worker', 'ROLE_DENIED');
        check(subgoalReadActions.includes(args.action), 'INVALID_INPUT');
        const { action, ...rest } = args;
        const op = `subgoal_${action}`;
        try { return await (binding.role === 'worker' ? observe(op, rest) : coreCall(r, binding, op, rest)); }
        catch (error) {
          if (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === op) {
            const coreCode = error.coreError?.code;
            const mapped = coreCode === 'not_found' ? 'SUBGOAL_NOT_FOUND'
              : (coreCode === 'size_limit' && action === 'get') ? 'SUBGOAL_TEXT_LIMIT' : null;
            if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: runtimeFailureInfo(error) });
          }
          throw error;
        }
      }
      if (name === 'math_subgoal') {
        check(binding.role === 'main', 'ROLE_DENIED');
        if (typeof args.action === 'string' && ['delegate', 'subproject_status', 'subproject_message', 'subproject_extend', 'subproject_resume', 'subproject_merge', 'subproject_abort'].includes(args.action)) {
          throw failure('SUBPROJECT_REQUIRES_PERSISTENT_PROJECT');
        }
        check(typeof args.action === 'string' && ['create', 'update', 'solve', 'abandon', 'reopen', 'list', 'get'].includes(args.action), 'INVALID_INPUT');
        const { action, ...rest } = args;
        const op = `subgoal_${action}`;
        try { return await coreCall(r, binding, op, rest); }
        catch (error) {
          if (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === op) {
            const coreCode = error.coreError?.code;
            const mapped = coreCode === 'not_found' ? 'SUBGOAL_NOT_FOUND'
              : coreCode === 'conflict' ? 'SUBGOAL_CONFLICT'
              : coreCode === 'cycle_detected' ? 'SUBGOAL_CYCLE_DETECTED'
              : coreCode === 'invalid_state' ? 'SUBGOAL_INVALID_STATE'
              : coreCode === 'revoked' ? 'FACT_REVOKED'
              : (coreCode === 'size_limit' && action === 'get') ? 'SUBGOAL_TEXT_LIMIT' : null;
            if (mapped) throw Object.assign(failure(mapped), { cause: error, runtime: runtimeFailureInfo(error) });
          }
          throw error;
        }
      }
      if (name === 'fact_closure' || name === 'fact_diff') {
        check(binding.role === 'worker' && binding.workerId && r.meta.mode === 'project-worker'
          && !binding.refinement && !r.meta.refinementScope, 'TOOL_NOT_ALLOWED');
        return observe(name, args);
      }
      if (name === 'graph_neighbors') {
        check(binding.role === 'main' || binding.role === 'worker', 'ROLE_DENIED');
        try { return await (binding.role === 'worker' ? observe('graph_neighbors', args) : coreCall(r, binding, 'graph_neighbors', args)); }
        catch (error) {
          if (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === 'graph_neighbors') {
            const coreCode = error.coreError?.code;
            if (coreCode === 'not_found') throw Object.assign(failure('GRAPH_ANCHOR_NOT_FOUND'), { cause: error, runtime: runtimeFailureInfo(error) });
            if (coreCode === 'revoked') throw Object.assign(failure('FACT_REVOKED'), { cause: error, runtime: runtimeFailureInfo(error) });
          }
          throw error;
        }
      }
      check(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_revoke', 'fact_graph_map'].includes(name), 'TOOL_NOT_ALLOWED');
      if (name === 'gm_get') {
        try { return await observe('gm_get', args); }
        catch (error) {
          if (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === 'gm_get') {
            const code = error.coreError?.code;
            if (code === 'not_found') throw Object.assign(failure('GM_NOT_FOUND'), { cause: error, runtime: runtimeFailureInfo(error) });
            if (code === 'size_limit') throw Object.assign(failure('GM_GET_TEXT_LIMIT'), { cause: error, runtime: runtimeFailureInfo(error) });
          }
          throw error;
        }
      }
      if (WORKER_OBSERVATIONS.has(name)) return observe(name, args);
      let callArgs = args;
      if (name === 'gm_add' && binding.role === 'worker') {
        let currentSubgoalId = null;
        if (r.meta.privateAssignment) currentSubgoalId = binding.subgoalId ?? null;
        else if (Object.hasOwn(binding, 'workerId')) {
          try {
            const receipt = await store.readJson(`context/projects/${binding.projectId}/workers/${binding.workerId}/project-workspace.json`);
            if (object(receipt) && receipt.schemaVersion === 1 && receipt.scope === 'logical-worker'
              && receipt.projectId === binding.projectId && receipt.workerId === binding.workerId) {
              currentSubgoalId = typeof receipt.subgoalId === 'string' && SUBGOAL_ID.test(receipt.subgoalId) ? receipt.subgoalId : null;
            } else if (typeof binding.subgoalId === 'string' && SUBGOAL_ID.test(binding.subgoalId)) {
              currentSubgoalId = binding.subgoalId;
            }
          } catch {
            if (typeof binding.subgoalId === 'string' && SUBGOAL_ID.test(binding.subgoalId)) currentSubgoalId = binding.subgoalId;
          }
        } else if (typeof binding.subgoalId === 'string' && SUBGOAL_ID.test(binding.subgoalId)) {
          currentSubgoalId = binding.subgoalId;
        }
        invocationLive();
        callArgs = stampWorkerGmAddArgs(args, currentSubgoalId);
      }
      const value = await coreCall(r, binding, name, callArgs);
      if (name === 'fact_revoke') {
        check(Array.isArray(value.revoked), 'REVOCATION_INVALID'); r.meta.verifiedFactIds = r.meta.verifiedFactIds.filter((id) => !value.revoked.includes(id)); await persist(r);
      }
      return value;
    })().catch((error) => handleSubmissionAttemptError({
      r, binding, entry, hostContext, attempt, submissionStage, prepareBusyError, error,
    }));
    r.operations.add(job);
    try { return await job; }
    catch (e) {
      recordWorkerFailure(r.meta, call, e?.code);
      if (r.persistenceFailed || /^(EIO|EACCES|EPERM|ENOSPC|SYMLINK_REFUSED|UNSAFE_PATH|INVALID_FILE)$/.test(e.code || '')) void terminate(r, 'failed', e);
      throw e;
    } finally { r.operations.delete(job); }
  }

  return Object.freeze({
    launch,
    steerProjectWorker: directions.steerProjectWorker,
    run,
    isWorkerAdmissionRejection,
    validateWorkerDispatch,
    startWorkerRun,
    stopProjectWorker,
    setupStatus,
    setToolMode,
    stop,
    result,
    invoke,
    isConfiguring: () => configuring,
  });
}
