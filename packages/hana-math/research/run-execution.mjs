import { objectiveSessionFailure } from './run-view.mjs';
import { createObjectiveInbox } from './objective-inbox.mjs';
import { objectiveEvent } from '../objective-tools.mjs';
import { exactAssignment } from './assignment.mjs';
import { boundedSummary } from './handoff.mjs';
import { withReview } from '../verification-report.mjs';
import { line, message, referenceText, substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { researchSdkErrorInfo } from '../research-sessions.mjs';
import { contextId } from '../context-service.mjs';
import { researchToolNames } from '../research-bindings.mjs';
import { readWorkerAssignment } from '../worker-context.mjs';
import {
  TASK_TERMINAL,
  ROLES,
  SESSION_ERROR_OPERATIONS,
  copy,
  object,
  failure,
  check,
  text,
  rootTaskReceipt,
  errorInfo,
  bounded,
  candidatePending,
  pathOf,
  deadline,
  signal,
  tracked,
  diagnosticCode,
  sessionSummary,
  modelFailureIdentity,
  candidateOwner,
  candidateFencesClear,
} from './primitives.mjs';

export function createResearchRunExecution({
  sdk, store, contexts, profiles, createCore, sessionCleanup, getObjectiveMounted, objectiveContext, verified,
  runs, persist, ensure, assertRound, notifyWorkerEvent, step, createCoreTask, terminate, phase,
  modelFailureProof, confirmedModelFailure, closeRoundAdmission, openRound, closeRound,
  awaitModel, round, workspace, roleToolStatus, operationalFailure, verifySubmission,
}) {
  const inbox = createObjectiveInbox({ runs, store, persist });

  async function broadcastVerified(r, review, modelTurn) {
    const sub = r.meta.submissions.find(s => s.submissionId === review.submissionId);
    let result;
    try { result = await verified(r.meta.privateAssignment, review); }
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
        // A review may be ready at the same time as a failed Worker turn.
        // Record the turn before deciding which input to deliver next.
        if (result.turnFailure) r.meta.lastResponseFailure = { source: 'worker', modelTurn: turn, code: result.turnFailure, at: Date.now() };
        ended = result;
      }).catch(error => { turnError = error; }).finally(wake);
    }
    watchTurn();
    async function send(text) {
      let invoked = false;
      try {
        assertRound(scope);
        if (r.meta.stopRequested) return false;
        const { leaderDuty } = await objectiveContext(assignment, { includeNotes: false });
        const leader = !!leaderDuty;
        if (r.meta.stopRequested) return false;
        if (!ended) {
          // Steering keeps the running turn's tools. Leave a role change queued for resume.
          if (leader !== r.leader) return false;
          return await step(r, () => { invoked = true; return handle.steer(text); });
        }
        r.leader = leader;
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
        const waitForTurn = !ended && !busyInput && !r.withdrawRequested;
        const waitForReview = !review && reviewing.size && (r.meta.stopRequested || !r.meta.inbox.length);
        if (waitForTurn || waitForReview) {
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
        } else if (r.withdrawRequested && !ended) {
          // A tool already in flight may still submit work for review.
          // Once it drains, withdrawal need not wait for another model token.
          if (!operations.size) return;
          await Promise.allSettled(operations);
          continue;
        } else if (ended) {
          if (r.meta.stopRequested) {
            if (ended.state === 'stopped') return;
            const completed = await step(r, () => handle.complete());
            check(completed.sessionId === entry.sessionId && completed.modelTurn === modelTurn && completed.state === 'completed'
              && !completed.cleanupPending && !completed.updateFailed, 'SESSION_NOT_COMPLETED');
            return;
          }
          if (ended.turnFailure) {
            await persist(r);
            if (++failures >= 5) throw failure('CONSECUTIVE_RESPONSE_FAILURES');
            if (!r.meta.standbyReason && !r.meta.inbox.length) await researchDelay(r, failures);
          } else failures = 0;
          if (r.meta.standbyReason && !r.meta.inbox.length) {
            await phase(r, 'standby');
            notifyWorkerEvent({ projectId: r.meta.projectId, kind: 'research_state_changed' });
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
          if (review) notifyWorkerEvent({ projectId: r.meta.projectId, kind: 'research_state_changed' });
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
      // Later messages may announce a new role. Let the controller select tools for those.
      const queued = r.meta.inbox.slice();
      const [current, refs] = await Promise.all([objectiveContext(assignment), getObjectiveMounted(r.meta.projectId)]);
      r.leader = !!current.leaderDuty;
      const notes = r.meta.replacesRunId ? objectiveEvent('workerRestored', {
        onOrOff: r.meta.standbyReason ? 'off' : 'on', notesOrLocator: current.notes || 'none', pendingReviewOrNewMessages: '',
      }) : current.notes;
      const opening = objectiveEvent('workerStart', { ...current, researcher: assignment.romanName,
        members: current.members.join(', '), leaderOrNone: current.leader ?? 'None', leaderDuty: current.leaderDuty ?? '',
        guidanceBlock: assignment.guidance ? objectiveEvent('guidance', assignment) : '', objectiveNotesOrLocator: notes,
        materialAndReferenceLocators: ['Materials: PROBLEM.md, OPERATOR.md, skills', referenceText(refs)].filter(Boolean).join('\n') });
      if (queued.length) {
        const input = await inbox.next(r, opening, queued);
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
      const { task } = await step(r, () => readWorkerAssignment(store, worker, () => ensure(r)));
      const prefix = message('B2', { turn: n, deadline: new Date(r.meta.deadlineAt).toISOString(), assignment: task });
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

  return Object.freeze({
    pipeline,
    deliverObjective: async (projectId, runId, text, options) => !runs.get(runId)?.deferredHistory && inbox.deliver(projectId, runId, text, options),
  });
}
