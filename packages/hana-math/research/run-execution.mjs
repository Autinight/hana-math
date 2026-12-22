import { createObjectiveInbox } from './objective-inbox.mjs';
import { objectiveEvent } from '../objective-tools.mjs';
import { workerCall, recordWorkerFailure } from './worker-failures.mjs';
import { exactAssignment, confirmAssignment } from './assignment.mjs';
import { readPages } from '../read-pages.mjs';
import { objectiveReadMatches } from './read-result.mjs';
import { MATERIAL_READ, readMaterial } from '../material-read.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { boundedSummary } from './handoff.mjs';
import { withReview } from '../verification-report.mjs';
import { line, message, referenceText, substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { workerDisplayTitle, DEFAULT_WORKER_DISPLAY_TITLE } from '../worker-selection.mjs';
import { isResearcherId } from '../project-workers.mjs';
import { extractSnippet } from '../session-naming.mjs';
import { ROLE_TOOL_MODES } from '../profile-service.mjs';
import { MAX_TIMER_SECONDS, normalizeResearchWorkerPolicy, readResearchExecutionPolicy } from '../worker-policy.mjs';
import { runtimeFailureInfo, isObjectiveWorkerRead } from '../runtime/research-runtime.mjs';
import { researchSdkErrorInfo } from '../research-sessions.mjs';
import { contextId } from '../context-service.mjs';
import { assertResearchOwner, researchOperations, researchAppToolNames, researchToolNames } from '../research-bindings.mjs';
import { factPageOptions, validateFactPage, isCanonicalFact } from '../fact-page.mjs';
import { workerContextToolEnabled } from '../worker-context.mjs';
import { REFERENCE_READ_TOOL } from '../project-references.mjs';
import {
  HANDLER,
  TASK_TERMINAL,
  taskIdValid,
  BASE,
  ACTIVE,
  ROLES,
  SETUP_CAPABILITIES,
  FID,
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
  workerObservationMatches,
  checkedWorkerLookup,
  errorInfo,
  runtimeUnconfirmed,
  taskFailure,
  bounded,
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
  liveTeamWrites,
  assertWorkerAdmission,
  workerBusy,
  cleanWorkerTerminal,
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
    objectiveSessionFailure,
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
    toolScope,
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
  let objectives;
  const inbox = createObjectiveInbox({ runs, store, persist });
  const workerAdmissionRejections = new WeakSet();

  async function broadcastVerified(r, review, modelTurn) {
    const sub = r.meta.submissions.find(s => s.submissionId === review.submissionId);
    let result;
    try { result = await objectives.verified(r.meta.privateAssignment, review); }
    catch { result = { unconfirmed: true }; }
    if (!result?.unconfirmed) return;
    sub.broadcastUnconfirmed = result.unconfirmed;
    r.meta.lastResponseFailure = { source: 'registration', modelTurn, code: 'OBJECTIVE_BROADCAST_UNCONFIRMED', at: Date.now() };
    await persist(r);
  }

  // The controller owns every Worker send. A review never waits for the end of
  // the submitting turn, and a send receipt is not itself a new model turn.
  async function objectiveWorkerRound(r, worker, prompt, onAssignmentStarted) {
    const assignment = r.meta.privateAssignment, scope = candidateOwner(r, null);
    const submitted = [], replies = [], reviewing = new Set();
    let started = 0, modelTurn = 0, deferredTurn = 0, failures = 0, ended, turnError, reviewError;
    const wake = () => r.wakeDelay?.();
    const onStart = async turn => {
      if (turn === 1) await onAssignmentStarted?.();
      started = turn;
      wake();
    };
    const { handle, entry, operations } = await openRound(r, 'worker', worker, prompt, undefined, true, null, onStart);
    // Do not create a Verifier under the submitting model's Host call token.
    r.submissionReady = id => { r.progressTurn = entry.modelTurn; submitted.push(id); wake(); };
    function watchTurn() {
      ended = null;
      const turn = ++modelTurn;
      void awaitModel(r, handle.nextTurn()).then(async result => {
        await bounded(Promise.allSettled(operations));
        ensure(r);
        Object.assign(entry, sessionSummary(result));
        if (result.state === 'failed' && result.modelTurn === turn) {
          const matches = entry.binding ? modelFailureIdentity(entry, result)
            : result.bound === false && result.role === 'worker' && result.kind === entry.kind
              && result.agentId === entry.agentId && result.cwd === entry.cwd;
          const cause = matches && objectiveSessionFailure(r.meta, entry, result);
          if (cause) throw failure(cause.code);
        }
        const stopped = r.meta.stopRequested && result.state === 'stopped'
          && ['HOST_TURN_ABORTED', 'EXPLICIT_STOP'].includes(result.error);
        check(result.sessionId === entry.sessionId && result.modelTurn === turn && (stopped || result.state === 'running' && result.turnEnded === true)
          && !result.finalizing && !result.cleanupPending && !result.sendPending && !result.setupPending && !result.updateFailed, 'SESSION_NOT_COMPLETED');
        if (!stopped && started !== turn) await onStart(turn);
        ended = result;
      }).catch(error => { turnError = error; }).finally(wake);
    }
    watchTurn();
    async function send(text) {
      let invoked = false;
      try {
        assertRound(scope);
        if (r.meta.stopRequested) return false;
        if (!ended) return await step(r, () => { invoked = true; return handle.steer(text); });
        const current = await objectives.context(assignment);
        if (r.meta.stopRequested) return false;
        r.leader = !!current.leaderDuty;
        if (r.meta.phase !== 'working' && !reviewing.size && !candidatePending(r.meta)) await phase(r, 'working');
        const tools = researchToolNames('worker', { objective: true, leader: r.leader });
        if (r.meta.stopRequested) return false;
        const sent = await step(r, () => { invoked = true; return handle.resume(text, tools); });
        check(sent?.accepted === true && sent.sessionId === entry.sessionId && sent.modelTurn === modelTurn + 1, 'SESSION_RESUME_INVALID');
        watchTurn();
        return true;
      } catch (error) {
        if (!invoked && error && typeof error === 'object') { try { error.notSent = true; } catch { /* immutable */ } }
        throw error;
      }
    }
    try {
      while (true) {
        assertRound(scope);
        if (turnError) throw turnError;
        if (reviewError) {
          // Do not retry or release an indeterminate registration.
          if (r.meta.candidateSettlement?.submissionId === reviewError.id && entry.active && !r.meta.stopRequested) {
            try { check(await send(reviewError.id + '\n\n' + objectiveEvent('registrationUnconfirmed')), 'WORKER_DELIVERY_UNCONFIRMED'); }
            catch (error) {
              r.meta.lastResponseFailure = { source: 'registration', modelTurn,
                code: diagnosticCode(error.code, 'WORKER_DELIVERY_UNCONFIRMED'), at: Date.now() };
            }
          }
          throw reviewError.error;
        }
        for (const id of submitted.splice(0)) {
          const job = tracked(r, verifySubmission(r, id));
          reviewing.add(job);
          job.then(review => replies.push(review), error => { reviewError ??= { id, error }; })
            .finally(() => { reviewing.delete(job); wake(); });
        }
        const review = replies[0];
        const busyInput = started === modelTurn && deferredTurn !== modelTurn && !r.meta.stopRequested && (review || r.meta.inbox.length);
        if (!ended && !busyInput || !review && reviewing.size && (r.meta.stopRequested || !r.meta.inbox.length)) {
          await new Promise(resolve => { r.wakeDelay = resolve; });
          delete r.wakeDelay;
          continue;
        }
        if (review) {
          replies.shift();
          const code = review.registrationFailed ?? review.interrupted;
          if (code) r.meta.lastResponseFailure = { source: review.registrationFailed ? 'registration' : 'verifier', modelTurn, code, at: Date.now() };
          failures = 0;
          if (!candidatePending(r.meta) && !r.meta.stopRequested) r.meta.phase = reviewing.size ? 'verifying' : 'working';
          entry.submitted = !!(reviewing.size || replies.length || r.meta.submissions.some(s => s.state === 'pending'));
        } else if (ended) {
          if (r.meta.stopRequested) {
            if (ended.state === 'stopped') return;
            const completed = await step(r, () => handle.complete());
            check(completed.sessionId === entry.sessionId && completed.modelTurn === modelTurn && completed.state === 'completed'
              && !completed.cleanupPending && !completed.updateFailed, 'SESSION_NOT_COMPLETED');
            return;
          }
          if (ended.turnFailure) {
            r.meta.lastResponseFailure = { source: 'worker', modelTurn, code: ended.turnFailure, at: Date.now() };
            await persist(r);
            if (++failures >= 5) throw failure('CONSECUTIVE_RESPONSE_FAILURES');
            if (!r.meta.standbyReason && !r.meta.inbox.length) await researchDelay(r, failures);
          } else failures = 0;
          if (r.meta.standbyReason && !r.meta.inbox.length) {
            await phase(r, 'standby');
            runStore.notifyWorkerEvent({ projectId: r.meta.projectId, kind: 'research_state_changed' });
          }
        }
        try {
          if (r.meta.stopRequested) { await persist(r); continue; }
          const input = review
            ? await inbox.feedback(r, review.accepted ? review.text : review.submissionId + '\n\n' + review.text)
            : await inbox.next(r);
          if (!input) continue;
          if (r.meta.stopRequested) { await input.cancel?.(); continue; }
          let sentOk;
          try { sentOk = await send(input.text); }
          catch (error) {
            if (error?.notSent === true || ['not-sent', 'rejected'].includes(entry.sendState)) {
              await input.cancel?.().catch(() => {});
            }
            throw error;
          }
          if (!sentOk) {
            // No send was invoked. Leave the queue intact and keep admitting reviews.
            deferredTurn = modelTurn;
            if (review) replies.unshift(review);
            await input.cancel?.();
            continue;
          }
          await input.accepted?.();
          if (review) runStore.notifyWorkerEvent({ projectId: r.meta.projectId, kind: 'research_state_changed' });
        } finally {
          if (review?.accepted && replies[0] !== review) await broadcastVerified(r, review, modelTurn);
        }
      }
    } finally {
      delete r.submissionReady;
      delete r.wakeDelay;
      await closeRound(r, entry);
    }
  }

  async function controlledWorkerRound(r, worker, prompt) {
    const scopeOwner = candidateOwner(r, null);
    let modelTurn = 0;
    const { handle, entry } = await openRound(r, 'worker', worker, prompt, undefined, true);
    assertRound(scopeOwner);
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
          const ready = Promise.withResolvers();
          r.submissionReady = () => ready.resolve();
          if (r.roundSubmission) ready.resolve();
          result = await awaitModel(r, Promise.race([turn, ready.promise]));
          while (r.operations.size) {
            if (r.roundSubmission) {
              await awaitModel(r, Promise.race([Promise.allSettled(r.operations), interrupted]));
            } else await bounded(Promise.all(r.operations));
          }
          if (r.current === entry) r.current = null;
          ensure(r);
          if (r.roundSubmission) {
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
        modelTurn = result.modelTurn;
        if (review) {
          assertRound(scopeOwner); candidateFencesClear(r);
          check(!candidatePending(r.meta) && !r.unsettledMutation && entry.active,
            'WORKER_RESUME_UNCONFIRMED');
          r.roundFeedback = review; r.roundSubmission = null; entry.submitted = false;
          await persist(r);
        }
        if (!review || review.accepted || r.meta.stopRequested) {
          const completed = await step(r, () => handle.complete());
          check(completed.sessionId === entry.sessionId && completed.modelTurn === modelTurn && completed.state === 'completed' && completed.roundEnded !== false && !completed.finalizing
            && !completed.cleanupPending && !completed.sendPending && !completed.setupPending && !completed.updateFailed, 'SESSION_NOT_COMPLETED');
          return r.roundFeedback;
        }
        // Do not resume the branch until verification and persistence have settled.
        await phase(r, 'working'); assertRound(scopeOwner);
        const resumed = await step(r, () => {
          assertRound(scopeOwner); candidateFencesClear(r);
          r.current = entry;
          return handle.resume(withReview('', review, { meta: r.meta }));
        });
        check(resumed?.accepted === true && resumed.sessionId === entry.sessionId && resumed.modelTurn === modelTurn + 1, 'SESSION_RESUME_INVALID');
      }
    } finally {
      await closeRound(r, entry);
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
    await phase(r, r.meta.privateAssignment?.objectiveId ? 'retrying' : 'between-rounds');
    await new Promise((resolve) => {
      const timer = setTimeout(done, seconds * 1000);
      function done() { clearTimeout(timer); r.controller.signal.removeEventListener('abort', done); if (r.wakeDelay === done) r.wakeDelay = null; resolve(); }
      r.wakeDelay = done; r.controller.signal.addEventListener('abort', done, { once: true });
      if (r.meta.stopRequested || r.controller.signal.aborted) done();
    });
    ensure(r);
  }

  async function refinementTurns(r, worker) {
    const policy = r.meta.executionPolicy.workerPolicy;
    const limit = policy.maxRounds;
    const timeLimit = `${policy.roundTimeoutSeconds} s per round`;
    const { branchId, taskId } = r.meta.refinementScope;
    let feedback = null;
    for (let n = 1; !limit || n <= limit; n++) {
      ensure(r); if (r.meta.stopRequested) return;
      check(Number.isSafeInteger(n), 'ROUND_COUNTER_EXHAUSTED');
      r.meta.round = n; r.roundSubmission = null; r.roundFeedback = null;
      const work = async () => {
        await phase(r, 'working');
        const brief = (await step(r, () => exactAssignment(store, r.meta, worker.cwd, () => ensure(r)))).task;
        const head = substitute(templates.Q3[0].split('\n')[0], { branchId, taskId, round: n,
          roundLimit: limit || 'unlimited', timeLimit }, 'Q3');
        const prefix = [head, line('privateFactRun'), brief].filter(Boolean).join('\n\n');
        return controlledWorkerRound(r, worker, withReview(prefix, feedback, { meta: r.meta, recovery: true }));
      };
      const result = await researchRound(r, work);
      feedback = result ?? r.roundFeedback ?? feedback;
      if (r.meta.stopRequested || r.meta.verifiedFactIds.length) return;
      check(!policy.maxConsecutiveFailures || r.meta.consecutiveFailures < policy.maxConsecutiveFailures, 'CONSECUTIVE_ROUND_FAILURES');
      if (!limit || n < limit) await researchDelay(r, policy.roundDelaySeconds);
    }
  }

  async function workerTurns(r, worker) {
    const assignment = r.meta.privateAssignment;
    if (assignment?.objectiveId) {
      if (r.meta.stopRequested) return;
      r.meta.round = 1; // Single assignment scope for the submission journal.
      // Rebuilding an idle controller must not invent a model turn. Resolve
      // membership and tools after the wake, not from the pre-shutdown session.
      if (r.meta.replacesRunId && r.meta.standbyReason && !r.meta.inbox.length) {
        await phase(r, 'standby');
        await inbox.wait(r);
        ensure(r);
        if (r.meta.stopRequested) return;
      }
      await phase(r, 'working');
      const [current, refs] = await Promise.all([objectives.context(assignment), referenceReader.getObjectiveMounted(r.meta.projectId)]);
      r.leader = !!current.leaderDuty;
      const notes = r.meta.replacesRunId ? objectiveEvent('workerRestored', {
        onOrOff: r.meta.standbyReason ? 'off' : 'on', notesOrLocator: current.notes || 'none', pendingReviewOrNewMessages: '',
      }) : current.notes;
      const opening = objectiveEvent('workerStart', { ...current, researcher: assignment.romanName,
        members: current.members.join(', '), leaderOrNone: current.leader ?? 'None', leaderDuty: current.leaderDuty ?? '',
        guidanceBlock: assignment.guidance ? objectiveEvent('guidance', assignment) : '', objectiveNotesOrLocator: notes,
        materialAndReferenceLocators: ['Materials: PROBLEM.md, OPERATOR.md, skills', referenceText(refs)].filter(Boolean).join('\n') });
      if (r.meta.inbox.length) {
        const input = await inbox.next(r, opening);
        if (!input) return;
        if (r.meta.stopRequested) { await input.cancel?.(); return; }
        let confirmed;
        try {
          return await objectiveWorkerRound(r, worker, input.text, () => confirmed ??= input.accepted());
        } catch (error) {
          const workerEntry = r.meta.sessions.findLast(s => s.role === 'worker');
          if (!confirmed && (!workerEntry || ['not-sent', 'rejected'].includes(workerEntry.sendState) || error?.notSent === true)) {
            await input.cancel?.().catch(() => {});
          }
          throw error;
        }
      }
      return objectiveWorkerRound(r, worker, opening);
    }
    if (r.meta.refinementScope) return refinementTurns(r, worker);
    let feedback = null;
    for (let n = 1; n <= 3; n++) {
      r.meta.round = n; r.roundSubmission = null; r.roundFeedback = null;
      await phase(r, 'working');
      const task = await step(r, () => store.read(`${worker.relative}/TASK.md`));
      check(task.toString('utf8').trim().length > 0, 'MAIN_ASSIGNMENT_MISSING');
      const prefix = message('B2', { turn: n, deadline: new Date(r.meta.deadlineAt).toISOString(), assignment: task.toString('utf8') });
      const prompt = withReview(prefix, feedback, { meta: r.meta, recovery: true });
      await round(r, 'worker', worker, prompt);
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
        const selected = r.meta.mode === 'project-worker' && role === 'worker'
          ? copy(r.meta.selections?.worker) : await step(r, () => profiles.getRoleModel(role));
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
      const plan = await round(r, 'main', main, message('B1', { deadline: new Date(r.meta.deadlineAt).toISOString() }));
      r.assignment = plan.finalText;
      const assigned = await step(r, () => contexts.assignResearchTask({ projectId: r.meta.projectId, runId: r.meta.runId, task: r.assignment }));
      check(assigned.state === 'ready' && assigned.taskFile === `${worker.relative}/TASK.md`, 'WORKSPACE_MISMATCH');
      r.meta.assignmentFile = assigned.taskFile; await persist(r);
      await workerTurns(r, worker);
      await phase(r, 'summarizing');
      const summary = await round(r, 'main', main, await boundedSummary(r));
      r.meta.summaryFile = pathOf(r, 'summary.txt'); await store.write(r.meta.summaryFile, summary.finalText);
      await terminate(r, 'finished');
    } catch (e) { if (r.unsettledMutation) e.indeterminate = true; await terminate(r, r.controller.signal.aborted && r.meta.state === 'stopped' ? 'stopped' : 'failed', e); }
  }

  async function launch(context) {
    const id = context?.input?.runId, nonce = context?.input?.nonce;
    const r = runs.get(id), permit = nonces.get(id);
    if (isDisposed() || context?.kind !== 'schedule' || !r || !permit || permit.nonce !== nonce || r.promise || !ACTIVE.has(r.meta.state) || r.meta.deadlineAt !== null && Date.now() >= r.meta.deadlineAt) return { status: 'ignored' };
    nonces.delete(id);
    if (typeof context.scheduleId === 'string' && context.scheduleId) {
      permit.dispatchedId = context.scheduleId;
      r.scheduleIds.add(context.scheduleId);
    }
    // This continuation inherits the formal App-scope handler, not a tool call token.
    r.pipelinePending = true;
    r.promise = Promise.resolve().then(async () => {
      if (!r.scheduleIds.size) await permit.receipt;
      ensure(r);
      for (const sid of [...r.scheduleIds]) await tracked(r, unschedule(r, sid));
      ensure(r);
      check(!r.meta.cleanupPending && !r.scheduleIds.size, 'SCHEDULE_CLEANUP_UNCONFIRMED');
      await pipeline(r);
    })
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

  async function workerAdmission(input, options) {
    fields(options, ['assertAdmission', 'assertDispatch', 'displayTitle', 'taskPreview', 'refinementScope', 'privateAssignment'], []);
    check(options.assertAdmission === undefined || typeof options.assertAdmission === 'function', 'INVALID_ADMISSION_GUARD');
    check(options.assertDispatch === undefined || typeof options.assertDispatch === 'function', 'INVALID_ADMISSION_GUARD');
    const hasDisplayTitle = Object.hasOwn(options, 'displayTitle');
    check(!hasDisplayTitle || typeof options.displayTitle === 'string', 'INVALID_INPUT');
    const displayTitle = hasDisplayTitle ? workerDisplayTitle(options.displayTitle) : undefined;
    const hasTaskPreview = Object.hasOwn(options, 'taskPreview') && options.taskPreview !== undefined;
    check(!hasTaskPreview || typeof options.taskPreview === 'string', 'INVALID_INPUT');
    const taskPreview = hasTaskPreview ? extractSnippet(options.taskPreview, 36) || undefined : undefined;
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
    encoded(input);
    fields(input, refinementScope ? ['projectId', 'workerId', 'timeoutSeconds', 'workerPolicy'] : ['projectId', 'workerId'],
      refinementScope ? ['projectId', 'workerId', 'workerPolicy'] : ['projectId', 'workerId']);
    contextId(input.projectId); contextId(input.workerId);
    const a = options.privateAssignment;
    check(a && isResearcherId(input.workerId) && a.selection?.source === 'private-pool'
      && a.selection.role === 'worker' && a.selection.romanName === a.romanName && /^run-[a-f0-9-]{36}$/.test(a.attempt)
      && (refinementScope ? a.kind === 'refinement' && a.objectiveId === undefined
        && a.branchId === refinementScope.branchId && a.taskId === refinementScope.taskId
        : a.kind === 'goal' && typeof a.objectiveId === 'string' && a.objectiveId.trim()), 'POOL_ASSIGNMENT_INVALID');
    const runInput = copy(input);
    const { selection: workerSelection, ...privateAssignment } = copy(a);
    const expected = { ...runInput, runId: privateAssignment.attempt, privateAssignment, assignmentVersion: privateAssignment.version };
    await assertProjectNotSupersededOnDisk(runInput.projectId);
    check(typeof contexts.prepareProjectWorkspace === 'function', 'DEPENDENCY_MISSING');
    await confirmAssignment(sdk, expected, { startup: true });
    await exactAssignment(store, expected, store.absolute(`context/projects/${runInput.projectId}/workers/${runInput.workerId}`),
      () => assertWorkerAdmission(options.assertAdmission));
    return { runInput, workerSelection, displayTitle, taskPreview, refinementScope,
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

  // Trusted Project hook. The first pass can corroborate an interrupted run
  // for Goal readiness without a token. Only a fresh call by the bound Main
  // may exercise the returned one-shot continuation and create a session task.
  async function recoverObjective(lease, { guard, actor, main, goalId, generation }) {
    check(typeof guard === 'function' && !lease.stopping && lease.state === 'started', 'POOL_DECISION_STALE');
    assertWorkerAdmission(guard);
    const prior = await runStore.prepareObjectiveRecovery(lease, guard, m => {
      const a = m.privateAssignment;
      check(a.actor === actor && m.owner?.sessionId === actor && a.goalId === goalId && a.generation === generation,
        'POOL_DECISION_STALE');
    });
    if (!prior) return null;
    const m = prior.meta, a = m.privateAssignment;
    await confirmAssignment(sdk, m, { startup: true });
    await exactAssignment(store, m, store.absolute(`context/projects/${m.projectId}/workers/${m.workerId}`), guard);
    await objectives.context(a);
    const messages = [];
    for (const id of m.inbox) messages.push([id, await store.read(pathOf(prior, `inbox/${id}.txt`))]);
    assertWorkerAdmission(guard);
    let claimed = false;
    return async (attempt, selection, ctx, assertAdmission) => {
      check(!claimed && attempt !== m.runId && ctx?.sessionPath === main.sessionPath && typeof assertAdmission === 'function', 'POOL_DECISION_STALE');
      claimed = true;
      const { runInput, ...worker } = await workerAdmission({ projectId: m.projectId, workerId: m.workerId }, {
        privateAssignment: { ...a, attempt, selection, actor: main.sessionId, generation: main.generation },
        assertAdmission, ...(m.displayTitle && { displayTitle: m.displayTitle }),
      });
      const admitted = admit(runInput, ctx, worker);
      Object.assign(admitted.r.meta, { replacesRunId: m.runId, standbyReason: m.standbyReason, inbox: [...m.inbox] });
      return startAdmitted(admitted, ctx, messages);
    };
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
    const meta = await store.readJson(`${BASE}/${ref.runId}/run.json`);
    check(meta?.runId === ref.runId && meta.mode === 'project-worker'
      && meta.projectId === projectId && meta.workerId === workerId, 'WORKER_RUN_REF_INVALID');
    let previous = runs.get(ref.runId);
    if (!previous && deferHistoricalWork) {
      previous = await runStore.readPriorRun(ref.runId, (m) => check(m?.runId === ref.runId && m.mode === 'project-worker'
        && m.projectId === projectId && m.workerId === workerId, 'WORKER_RUN_REF_INVALID'));
    }
    check(previous && canonical(meta) === canonical(previous.meta), 'WORKER_RUN_REF_INVALID');
    check(cleanWorkerTerminal(meta) && !workerBusy(previous) && !workerSettlementPending(previous), 'WORKER_BUSY');
  }

  function admit(input, context, worker) {
    const projectWorker = !!worker;
    const { assertAdmission, workerSelection, displayTitle, taskPreview, refinementScope, privateAssignment } = worker ?? {};
    const timeout = input.timeoutSeconds ?? (projectWorker ? null : 900);
    const maxTimeout = projectWorker ? MAX_TIMER_SECONDS : 900;
    check(projectWorker && timeout === null && !Object.hasOwn(input, 'timeoutSeconds') || Number.isInteger(timeout) && timeout >= 60 && timeout <= maxTimeout, 'INVALID_TIMEOUT');
    const executionPolicy = refinementScope ? readResearchExecutionPolicy({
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
      ...(privateAssignment?.objectiveId && { standbyReason: null, stopRequested: false, inbox: [] }),
      ...(projectWorker ? { mode: 'project-worker', workerId: input.workerId, ...(refinementScope ? { refinementScope: copy(refinementScope) } : {}) } : {}),
      ...(displayTitle ? { displayTitle } : {}),
      ...(resolvedTaskPreview ? { taskPreview: resolvedTaskPreview } : {}),
      projectId: projectWorker ? input.projectId : null, taskId: null, owner: null, state: 'queued', phase: 'queued', round: 0, createdAt: Date.now(), deadlineAt: timeout === null ? null : Date.now() + timeout * 1000,
      ...(refinementScope ? { executionPolicy, roundDeadlineAt: null, consecutiveFailures: 0, lastRoundOutcome: null, stopRequested: false } : {}),
      finalizing: false, cleanupPending: false, indeterminate: false, abortOutcome: 'not-requested', cleanupErrors: [], error: null, taskCreatePending: false, schedulePending: false,
      ...(workerSelection ? { selections: { worker: copy(workerSelection) } } : {}),
      scheduleIds: [], sessions: [], submissions: [], candidateSettlement: null, submissionDiagnostics: submissionHistory(), verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
    });
    r.assertAdmission = assertAdmission; // Process-local trusted callback; never part of input/meta or recovery.
    r.admissionPending = true; if (!projectWorker) setActive(r); runs.set(runId, r);
    return { r, input, timeout };
  }

  async function startAdmitted({ r, input, timeout }, context, messages = []) {
    const { runId, displayTitle, privateAssignment } = r.meta;
    const projectWorker = r.meta.mode === 'project-worker';
    if (timeout !== null) r.timer = setTimeout(() => { void terminate(r, 'failed', failure('DEADLINE_EXCEEDED')); }, timeout * 1000);
    try {
      await store.mkdir(`${BASE}/${runId}`, true); await store.write(pathOf(r, 'input.json'), encoded(input));
      for (const [id, bytes] of messages) await store.write(pathOf(r, `inbox/${id}.txt`), bytes);
      await persist(r);
      if (projectWorker) {
        const base = `context/projects/${input.projectId}/workers/${input.workerId}`;
        // ProjectService prepares and assigns this logical worker first. Never
        // bootstrap a timed workspace or rewrite its task during admission.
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
        const label = projectWorker ? `${privateAssignment.romanName} · ${displayTitle ?? DEFAULT_WORKER_DISPLAY_TITLE}` : 'Math bounded research';
        return sdk.tasks.create({ scope: 'session', callToken: context.callToken, handlerKey: HANDLER, label, delivery: 'next-step', metadata: { researchRunId: runId } });
      }).then(async (task) => {
        check(task?.pluginId === 'hana-math' && task.scope === 'session' && task.delivery === 'next-step' && typeof task.taskId === 'string' && typeof task.parentSessionId === 'string' && task.parentSessionId && task.parentSessionPath === context.sessionPath && (!privateAssignment || task.parentSessionId === privateAssignment.actor), 'OWNER_UNCONFIRMED');
        r.meta.taskId = task.taskId; r.meta.owner = { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath }; r.meta.taskCreatePending = false; await persist(r);
        if (!ACTIVE.has(r.meta.state)) { taskReceipt(await bounded(sdk.tasks.fail(task.taskId, taskFailure(r.meta, 'LATE_TASK_CREATE'))), task.taskId, 'failed'); await persist(r); }
        return task;
      }));
      await bounded(taskPromise); ensure(r);
      const permit = { nonce: randomBytes(24).toString('hex') }; nonces.set(runId, permit);
      r.meta.schedulePending = true; await persist(r);
      const scheduling = tracked(r, Promise.resolve().then(() => {
        try { assertWorkerAdmission(r.assertAdmission); }
        catch (error) { r.meta.schedulePending = false; throw error; } // No SDK request was issued.
        return sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt: Date.now(), payload: { runId, nonce: permit.nonce }, label: 'Math research once' });
      }).then(async (schedule) => {
        check(typeof schedule?.scheduleId === 'string' && schedule.scheduleId && schedule.scope === 'app' && schedule.handlerKey === HANDLER && schedule.pluginId === 'hana-math', 'SCHEDULE_UNCONFIRMED');
        r.meta.schedulePending = false;
        // An early dispatch owns this ID even after its removal has completed.
        if (permit.dispatchedId === schedule.scheduleId) return persist(r);
        if (!ACTIVE.has(r.meta.state)) return unschedule(r, schedule.scheduleId);
        r.scheduleIds.add(schedule.scheduleId); r.meta.scheduleIds = [...r.scheduleIds];
        check(!permit.dispatchedId, 'SCHEDULE_UNCONFIRMED');
        await persist(r);
      }));
      permit.receipt = bounded(scheduling);
      await permit.receipt; return view(r);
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
    if (r.meta.privateAssignment?.objectiveId && !options.force && ACTIVE.has(r.meta.state) && !r.meta.finalizing) {
      r.meta.stopRequested = true;
      r.wakeDelay?.();
      await bounded(persist(r));
      if (!r.pipelinePending) await stopRun(r);
      return view(r);
    }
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
    return stopRun(r);
  }

  async function result(runId, factId, context, options = {}) {
    const r = await owned(runId, context); check(!isDisposed(), 'DISPOSED'); check(!configuring, 'CONFIGURATION_BUSY');
    check(!r.deferredHistory || priorJournalReadSettled(r.meta), 'RUN_UNSETTLED');
    check(!candidatePending(r.meta) && !r.meta.runtimeCleanupPending, 'RUN_UNSETTLED');
    const list = factId === undefined || factId === null;
    options = factPageOptions(options, { factId: list ? undefined : factId, projectId: r.meta.projectId ?? undefined, code: 'INVALID_INPUT' });
    if (list && !r.meta.projectId) {
      check(!Object.hasOwn(options, 'cursor'), 'FACT_PAGE_UNPREPARED');
      return { runId, projectId: null, facts: [], page: null };
    }
    check(list || typeof factId === 'string' && FID.test(factId) && r.meta.projectId, 'INVALID_FACT_ID');
    check(!r.meta.finalizing && !r.meta.cleanupPending && !r.meta.runtimeCleanupPending && !r.meta.indeterminate, 'RUN_UNSETTLED');
    const operation = list ? 'fact_list_page' : 'fact_get';
    const binding = { projectId: r.meta.projectId, runId, role: 'main', author: r.meta.selections?.main?.agentId || 'research-result' };
    const core = createCore(); r.readCores.add(core);
    const reading = Promise.resolve().then(() => core.call(binding, operation, list ? options : { fact_id: factId }));
    r.operations.add(reading);
    let value, primary = null, primaryInfo = null, cleanupError = null, output;
    const alreadyTerminal = !ACTIVE.has(r.meta.state);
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
      if (!alreadyTerminal && runtimeUnconfirmed(error)) {
        markRuntimeCleanup(r, error, core);
        try { await persist(r, { preserveRunError: true }); } catch { /* Preserve the read's primary; still dispose its owned handle. */ }
      }
    } finally {
      r.operations.delete(reading);
      try { await disposeCore(r, core, { recordOnRun: !alreadyTerminal }); }
      catch (error) {
        cleanupError = error;
        if (!alreadyTerminal) {
          r.meta.cleanupPending = true; r.meta.abortOutcome = 'unconfirmed'; r.meta.cleanupErrors.push(errorInfo(error));
        }
      }
    }
    clearRuntimeCleanup(r);
    const cleanup = { confirmed: !cleanupError, error: cleanupError ? errorInfo(cleanupError) : null };
    if (!alreadyTerminal) {
      r.meta.lastResultError = primary || cleanupError ? { primary: primaryInfo, cleanup } : null;
      try { await persist(r, { preserveRunError: true }); }
      catch (error) { if (!primary && !cleanupError) throw error; }
    }
    if (primary) {
      // Keep the original exception (including internal Core receipt data), but
      // expose only the frozen primary and the independent final dispose result.
      try { primary.runtime = primaryInfo.runtime; primary.resultCleanup = cleanup; } catch { /* immutable Error */ }
      throw primary;
    }
    if (cleanupError) { try { cleanupError.resultCleanup = cleanup; } catch { /* immutable Error */ } throw cleanupError; }
    return output;
  }

  async function invoke(tool, args, hostContext) {
    const name = researchOperations[tool] ?? tool;
    const coverageAttempt = tryHandleCoverageReport(tool, args, hostContext);
    if (coverageAttempt.handled) return coverageAttempt.promise;
    const binding = await bindings.authorize(name, hostContext);
    const r = runs.get(binding.runId);
    check(r, 'ROLE_DENIED');
    const scope = toolScope(r);
    // Live leader lease is enforced authoritatively in objective-records.mjs; do not reject mid-turn promotion on stale r.leader.
    const allowedTools = researchAppToolNames(binding.role, binding.objectiveId && binding.role === 'worker' ? { ...scope, leader: true } : scope);
    check(allowedTools.includes(tool), 'ROLE_DENIED');
    const privateWorker = binding.role === 'worker' && r.meta.privateAssignment;
    if (privateWorker && !binding.objectiveId && name === 'fact_submit' && r.roundSubmission && binding.assignmentVersion === r.meta.assignmentVersion) {
      const code = 'SUBMISSION_ALREADY_PENDING';
      recordWorkerFailure(r.meta, workerCall(r, binding, tool, args), code);
      throw failure(code);
    }
    const entry = assertInvocation(r, binding);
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
      if (name === 'fact_submit') {
        await assertProjectNotSupersededOnDisk(r.meta.projectId);
        invocationLive();
      }
      if (name === 'fact_submit' && binding.role === 'worker') attempt = beginSubmissionAttempt(r, binding, 'backend');
      encoded(args); check(object(args), 'INVALID_INPUT');
      if (binding.objectiveId && binding.role === 'worker') {
        if (name === 'research_mode') {
          const reason = args.action === 'standby' ? args.reason : null;
          const changed = r.meta.standbyReason !== reason;
          await persist(r, { commit: m => { m.standbyReason = reason; } });
          if (changed && reason) await objectives.standby(privateWorker, reason);
          if (changed) r.progressTurn = entry.modelTurn;
          return { autonomous: !reason };
        }
        if (['objective', 'project_notes', 'objective_notes', 'objective_report', 'objective_memory'].includes(name)) {
          const guard = () => { invocationLive(); check(!r.meta.stopRequested, 'POOL_STOP_REQUESTED'); };
          const perform = () => objectives.worker(privateWorker, name, args, guard, observe);
          if (name === 'objective_report' || !['write', 'edit'].includes(args.action)) {
            const result = await perform();
            if (name === 'objective_report') r.progressTurn = entry.modelTurn;
            return result;
          }
          // Team writes bypass Core. Keep a durable fence only across the disk write itself;
          // once records.worker() commits, clear() runs via onCommitted before publish() broadcast.
          const marker = { callTag: `mutation-${randomUUID()}`, operation: name, createdAt: Date.now() };
          let cleared = false;
          const clear = async () => {
            if (cleared) return;
            cleared = true;
            await persist(r, { commit: m => {
              m.pendingMutations = m.pendingMutations.filter(item => item.callTag !== marker.callTag);
            } });
          };
          liveTeamWrites.add(marker);
          try {
            await persist(r, { commit: m => m.pendingMutations.push(marker) });
            const result = await objectives.worker(privateWorker, name, args, guard, observe, clear).catch(async error => {
              // Only proven pre-write validation/auth refusals may clear the write fence.
              // Any OS/storage/uncertain error keeps pendingMutations intact.
              if (!cleared && ['ROLE_DENIED', 'PROJECT_INVALID_INPUT', 'POOL_ASSIGNMENT_STALE', 'POOL_ASSIGNMENT_INVALID',
                'POOL_STOP_REQUESTED', 'NOTES_MATCH_NOT_UNIQUE', 'OBJECTIVE_MEMBER_REQUIRED', 'OBJECTIVE_LEADER_REQUIRED',
                'MAIN_RESULT_UNCONFIRMED', 'OBJECTIVE_NOT_FOUND', 'OBJECTIVE_RECORD_INVALID', 'RUN_INACTIVE',
                'CALLER_UNBOUND', 'PHASE_DENIED', 'STOPPED', 'INVALID_INPUT', 'INVALID_FILE'].includes(error?.code)) {
                await clear().catch(() => {});
              }
              throw error;
            });
            await clear();
            r.progressTurn = entry.modelTurn;
            return result;
          } finally { liveTeamWrites.delete(marker); }
        }
      }
      if (name === MATERIAL_READ) {
        if (binding.role === 'worker' && args.path.startsWith('reviews/')) {
          const match = /^reviews\/(submission-[a-f0-9-]{36})\.md$/.exec(args.path);
          check(match, 'WORKER_REVIEW_UNAVAILABLE');
          return readPages([name, binding.runId, binding.sessionId, match[1]], args, async () => {
            const review = await readReview(r, binding, match[1]);
            return { path: args.path, content: review.review };
          }, currentAssignment);
        }
        const predecessors = r.handles.find(item => item.entry === entry)?.predecessors;
        const planning = binding.role === 'main' && r.meta.phase === 'planning';
        return readMaterial(store, { ...binding, predecessors, planning }, args, currentAssignment);
      }
      if (name === 'search_arxiv_theorems') { fields(args, ['query', 'num_results'], ['query']); text(args.query, 16384); return literature.search(args.query, args.num_results ?? 10, { signal: signal(r) }); }
      if (name === REFERENCE_READ_TOOL) {
        check(binding.role === 'worker' || binding.role === 'main', 'ROLE_DENIED');
        return referenceReader.readObjective(binding.projectId, args, {
          subject: [binding.role, binding.workerId, binding.sessionId, binding.runId],
          recheck: async () => {
            assertInvocation(r, await bindings.authorize(name, hostContext), entry);
            await currentAssignment();
          },
        });
      }
      if (name === 'fact_get' && binding.role === 'verifier') {
        const { projectId, sessionId, submissionId, objectiveId } = binding;
        const review = r.handles.find(item => item.entry === entry);
        const sub = r.meta.submissions.find(item => item.submissionId === submissionId);
        check(review?.readStatement && objectiveId && objectiveId === r.meta.privateAssignment?.objectiveId, 'ROLE_DENIED');
        fields(args, ['factId', 'section', 'proofId', 'cursor'], ['factId']);
        const { factId, section = 'statement', cursor } = args;
        check(typeof factId === 'string' && FID.test(factId), 'VERIFIER_FACT_ID_INVALID');
        check(!Object.hasOwn(args, 'proofId') && section === 'statement', 'VERIFIER_STATEMENT_ONLY');
        const live = () => {
          invocationLive();
          const snapshot = review.handle.snapshot();
          check(snapshot.sessionId === sessionId && snapshot.state === 'running' && !snapshot.roundEnded
            && submissionId === entry.submissionId
            && sub?.state === 'verifying' && sub.assignmentVersion === r.meta.assignmentVersion, 'SUBMISSION_NOT_ACTIVE');
        };
        live();
        return readPages([name, binding.role, projectId, binding.runId, sessionId, submissionId], { factId, section, cursor },
          () => review.readStatement(factId), async () => {
            assertInvocation(r, await bindings.authorize(name, hostContext, { confirmLifecycle: true }), entry);
            live();
          });
      }
      const objectiveRead = binding.objectiveId && binding.role === 'worker' && ['fact_get', 'fact_search', 'fact_graph'].includes(name);
      if (name === 'fact_get' || objectiveRead) {
        check(binding.role === 'worker' || binding.role === 'main', 'ROLE_DENIED');
        const operation = objectiveRead ? 'objective_' + name : name;
        if (objectiveRead) check(isObjectiveWorkerRead(operation, args), 'ROLE_DENIED');
        const request = objectiveRead ? { args } : { args: { fact_id: args.factId }, selection: args };
        async function lookup(options) {
          try { return await coreCall(r, binding, operation, request.args, undefined, options); }
          catch (error) {
            const code = error?.coreError?.code;
            if (error?.code !== 'RESEARCH_RUNTIME_REJECTED' || error.operation !== operation
              || (code !== 'not_found' && code !== 'revoked')) throw error;
            throw Object.assign(failure(code === 'revoked' ? 'FACT_REVOKED' : 'FACT_NOT_FOUND'),
              { cause: error, runtime: runtimeFailureInfo(error) });
          }
        }
        if (binding.role === 'main') {
          const value = await lookup();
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
          check(typeof sdk.capabilities?.get === 'function' && typeof sdk.sessions?.tools === 'function', 'ROLE_DENIED');
          const [enabled, capabilities, activeTools, task] = await Promise.all([
            workerToolStillEnabled(r, name),
            bounded(sdk.capabilities.get({ sessionId: binding.sessionId })),
            bounded(sdk.sessions.tools({ sessionId: binding.sessionId })),
            bounded(sdk.tasks.get(taskId)),
          ]);
          const bound = r.handles.find((item) => item.entry === entry)?.handle.snapshot();
          check(enabled && workerContextToolEnabled(tool, binding.sessionId, capabilities, activeTools, bound), 'ROLE_DENIED');
          coreTaskReceipt(task, binding.runId, taskId, true);
          assertInvocation(r, await bindings.authorize(name, hostContext, { confirmLifecycle: true }), entry);
          if (privateWorker) await currentAssignment();
          lookupLive();
        };
        await reauthorize();
        let retire;
        const value = await lookup({ guard: lookupLive, offerRetirement: release => { retire = release; } });
        // Delivery authority and validation are required even when the bridge has
        // no owned exchange to retire (timed runs, other platforms, or no proof).
        await reauthorize();
        if (objectiveRead) check(objectiveReadMatches(operation, args, value), 'CORE_RESULT_INVALID');
        const checked = objectiveRead ? value : await checkedWorkerLookup(value, binding.projectId, request);
        if (retire) {
          // reauthorize() already confirmed delivery authority immediately above; keep only a
          // synchronous live check inside the IPC lane to avoid 9 extra Host RPCs while holding serialIpc.
          await retire(lookupLive, () => { lookupLive(); return true; });
        }
        lookupLive();
        return checked;
      }
      if (name === 'fact_submit') {
        if (!binding.objectiveId) {
          const { title, ...submission } = args;
          args = submission;
        }
        return handleFactSubmit({
          r, binding, entry, args, hostContext, invocationLive, releaseAfterAuthority, attempt,
          setSubmissionStage: (stage) => { submissionStage = stage; },
          setPrepareBusyError: (err) => { prepareBusyError = err; },
        });
      }
      if (name === 'math_verification_report') {
        return handleVerificationReport({ r, binding, entry, args });
      }
      check(name === 'fact_search', 'TOOL_NOT_ALLOWED');
      return binding.role === 'worker' ? observe(name, args) : coreCall(r, binding, name, args);
    })().catch((error) => handleSubmissionAttemptError({
      r, binding, entry, hostContext, attempt, submissionStage, prepareBusyError, error,
    }));
    const local = binding.objectiveId ? r.handles.findLast(item => item.entry === entry)?.operations : null;
    local?.add(job);
    r.operations.add(job);
    try { return await job; }
    catch (e) {
      recordWorkerFailure(r.meta, call, e?.code);
      if (r.persistenceFailed || /^(EIO|EACCES|EPERM|ENOSPC|SYMLINK_REFUSED|UNSAFE_PATH|INVALID_FILE)$/.test(e.code || '')) void terminate(r, 'failed', e);
      throw e;
    } finally { local?.delete(job); r.operations.delete(job); }
  }

  return Object.freeze({
    launch,
    connectObjectives: service => { objectives = service; },
    recoverObjective,
    deliverObjective: async (projectId, runId, text, options) => !runs.get(runId)?.recovered && inbox.deliver(projectId, runId, text, options),
    run,
    isWorkerAdmissionRejection,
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
