import { verifyWorkerSend } from './assignment.mjs';
import { researcherStatus } from '../researcher-host.mjs';
import { randomUUID } from 'node:crypto';
import { formatWorkerSessionTitle, formatVerifierSessionTitle, shortProjectTag, sanitizeSessionTitle } from '../session-naming.mjs';
import { workerExchangeOptions, scopedCallOptions, takeSettledCoreExchange } from '../runtime/research-runtime.mjs';
import { researchAppToolNames, researchToolName, researchToolNames, researchOperations } from '../research-bindings.mjs';
import { MATERIAL_READ } from '../material-read.mjs';
import { isProjectSuperseded } from '../project/primitives.mjs';
import {
  CORE_TASK_KIND,
  TASK_TERMINAL,
  CONTROL_MS,
  WORKER_READ_CALL_MS,
  WORKER_READ_ONLY_OPS,
  ACTIVE,
  SHARED_MUTATIONS,
  MUTATIONS,
  FID,
  SUBGOAL_ID,
  copy,
  object,
  failure,
  check,
  text,
  coreTaskReceipt,
  rootTaskReceipt,
  encoded,
  canonical,
  matchesId,
  errorInfo,
  runtimeUnconfirmed,
  taskFailure,
  bounded,
  coreBinding,
  pathOf,
  markRuntimeCleanup,
  clearRuntimeCleanup,
  disposeCore,
  deadline,
  signal,
  tracked,
  latchCapacity,
  sessionSummary,
  modelFailureIdentity,
  candidateOwner,
  assertWorkerAdmission,
  workerResourcesPending,
  terminalWorkerMeta,
  workerTerminalEvidence,
} from './primitives.mjs';

export function createResearchRuntime({
  sdk,
  store,
  contexts,
  profiles,
  sessions,
  bindings,
  sessionCleanup,
  runStore,
}) {
  const {
    runs,
    nonces,
    projectDashboardWrites,
    persist,
    ensure,
    assertRound,
    view,
    releaseCoordinator,
    unschedule,
    delivery,
    settleCoreTask,
    reconcile,
    cleanGracefulStop,
  } = runStore;

  const modelFailures = new WeakMap();
  const entryScopes = new WeakMap();

  async function step(r, fn) {
    ensure(r);
    const job = tracked(r, Promise.resolve().then(() => { ensure(r); return fn(); }));
    let abort; const currentSignal = signal(r);
    try {
      const result = await Promise.race([bounded(job, Math.max(1, Math.min(CONTROL_MS, deadline(r) - Date.now()))), new Promise((_, reject) => {
        abort = () => reject(failure(r.controller.signal.aborted ? 'RUN_INACTIVE' : 'ROUND_DEADLINE_EXCEEDED'));
        currentSignal.addEventListener('abort', abort, { once: true }); if (currentSignal.aborted) abort();
      })]);
      ensure(r); return result;
    } finally { currentSignal.removeEventListener('abort', abort); }
  }

  async function createCoreTask(r) {
    check(!r.meta.coreTaskId && !r.meta.coreTaskCreatePending && !r.meta.coreTaskSettlementPending, 'CORE_TASK_ALREADY_REQUESTED');
    const root = rootTaskReceipt(await step(r, () => sdk.tasks.get(r.meta.taskId)), r.meta);
    check(!TASK_TERMINAL.has(root.status), 'ROOT_TASK_INACTIVE');
    r.meta.coreTaskCreatePending = true; r.meta.coreTaskSettlementPending = true; await persist(r);
    let invoked = false;
    const creating = tracked(r, Promise.resolve().then(() => {
      ensure(r); assertWorkerAdmission(r.assertAdmission); invoked = true;
      return sdk.tasks.create({
        scope: 'app', delivery: 'none', label: 'Math Core execution',
        metadata: { researchRunId: r.meta.runId, researchTaskKind: CORE_TASK_KIND },
      });
    }).then(async (task) => {
      coreTaskReceipt(task, r.meta.runId, task?.taskId, true);
      check(!r.meta.coreTaskId && task.taskId !== r.meta.taskId, 'CORE_TASK_ALREADY_REQUESTED');
      r.meta.coreTaskId = task.taskId; r.meta.coreTaskCreatePending = false; await persist(r);
      return task;
    }).catch(async (error) => {
      // Only our own pre-invocation cancellation proves that no create was sent.
      if (!invoked) { r.meta.coreTaskCreatePending = false; r.meta.coreTaskSettlementPending = false; await persist(r); }
      throw error;
    }));
    creating.finally(() => {
      if (!ACTIVE.has(r.meta.state)) {
        // Do not deadlock the termination that may itself be waiting for creating.
        void Promise.resolve(r.finishing).then(() => terminate(r, r.meta.state)).catch(() => {});
      }
    }).catch(() => {});
    await step(r, () => creating);
    coreTaskReceipt(await step(r, () => sdk.tasks.get(r.meta.coreTaskId)), r.meta.runId, r.meta.coreTaskId, true);
  }

  async function terminate(r, state, cause) {
    if (cause) {
      r.meta.indeterminate ||= cause.indeterminate === true;
      if (runtimeUnconfirmed(cause)) markRuntimeCleanup(r, cause, r.core);
    }
    if (r.finishing) {
      if (cause) { r.meta.error ||= errorInfo(cause); void persist(r).catch(() => {}); }
      return r.finishing;
    }
    if (!ACTIVE.has(r.meta.state) && !r.meta.cleanupPending && !r.meta.runtimeCleanupPending && !r.meta.taskSettlementPending && !r.meta.coreTaskCreatePending && !r.meta.coreTaskSettlementPending) return;
    const graceful = state === 'stopped' && !cause && r.meta.stopRequested === true && !r.controller.signal.aborted
      && r.gracefulRound?.normalBoundary === true ? r.gracefulRound : null;
    r.meta.state = state; r.meta.phase = 'finalizing'; r.meta.finalizing = true;
    delete r.refinementTask;
    if (cause) r.meta.error ||= errorInfo(cause);
    r.controller.abort(); r.roundScope?.controller.abort(); r.wakeDelay?.(); clearTimeout(r.timer); nonces.delete(r.meta.runId); bindings.closeRun(r.meta.runId);
    r.finishing = (async () => {
      const errors = [];
      let coreSettledHere;
      try { await persist(r); } catch (e) { errors.push(errorInfo(e)); }
      if (r.recovered) { await reconcile(r); if (r.meta.cleanupPending) errors.push(errorInfo(failure('RECOVERY_CLEANUP_PENDING'))); }
      await Promise.all(r.handles.map(async ({ handle, entry }) => {
        try {
          const snapshot = await bounded(Promise.resolve().then(() => handle.stop()));
          Object.assign(entry, sessionSummary(snapshot));
          if (snapshot.finalizing || snapshot.cleanupPending || snapshot.sendPending || snapshot.setupPending) errors.push(errorInfo(failure('SESSION_CLEANUP_PENDING')));
        } catch (e) { errors.push(errorInfo(e)); }
      }));
      // Includes tools that were already authorized before cancellation. Never retry writes.
      try { await bounded(Promise.allSettled([...r.operations, ...r.pending])); } catch (e) { errors.push(errorInfo(e)); }
      if (r.core) { try { await disposeCore(r, r.core); } catch (e) { errors.push(errorInfo(e)); r.meta.indeterminate ||= e.indeterminate === true; } }
      for (const core of [...r.readCores]) {
        try { await disposeCore(r, core); } catch (e) { errors.push(errorInfo(e)); }
      }
      clearRuntimeCleanup(r);
      const coreClean = !errors.length && !r.meta.indeterminate && !r.meta.runtimeCleanupPending;
      const coreOutcome = state === 'finished' && coreClean ? 'completed'
        : state === 'stopped' && coreClean ? 'canceled' : 'failed';
      try { coreSettledHere = await settleCoreTask(r, coreOutcome); }
      catch (e) { r.meta.coreTaskSettlementPending = true; errors.push(errorInfo(e)); }
      for (const id of [...r.scheduleIds]) { try { await unschedule(r, id); } catch (e) { errors.push(errorInfo(e)); } }
      if (r.meta.sessions.some((s) => s.state === 'creating' && !r.handles.some((h) => h.entry === s))) errors.push(errorInfo(failure('SESSION_CREATE_UNCONFIRMED')));
      if (r.meta.taskCreatePending || r.meta.coreTaskCreatePending || r.meta.schedulePending || r.pending.size || r.operations.size) errors.push(errorInfo(failure('LATE_OPERATION_PENDING')));
      if (r.meta.pendingMutations.length) r.meta.indeterminate = true;
      r.meta.cleanupErrors = [...r.meta.cleanupErrors, ...errors].slice(-32);
      r.meta.cleanupPending = r.meta.runtimeCleanupPending || errors.length > 0 || r.meta.coreTaskCreatePending || r.meta.coreTaskSettlementPending || r.scheduleIds.size > 0 || r.meta.sessions.some((s) => s.cleanupPending);
      r.meta.abortOutcome = r.meta.cleanupPending ? 'unconfirmed' : 'confirmed';
      r.meta.finalizing = false; r.meta.phase = state; r.meta.endedAt = Date.now();
      try {
        await persist(r);
        if (r.meta.taskId) {
          const task = rootTaskReceipt(await bounded(sdk.tasks.get(r.meta.taskId)), r.meta);
          let settledHere;
          if (!['completed', 'failed', 'canceled', 'aborted'].includes(task.status)) {
            const expected = state === 'finished' && !r.meta.cleanupPending
              ? 'completed'
              : state === 'stopped' && !r.meta.cleanupPending && typeof sdk.tasks.cancel === 'function'
                ? 'canceled'
                : 'failed';
            r.meta.taskTerminalExpected = expected; await persist(r);
            const receipt = rootTaskReceipt(await bounded(expected === 'completed'
              ? sdk.tasks.complete(r.meta.taskId, r.meta.privateAssignment
                ? { state: 'finished', assignmentVersion: r.meta.assignmentVersion, handoffRecorded: !!r.meta.handoff,
                  settlement: 'pending' } : view(r))
              : expected === 'canceled'
                ? sdk.tasks.cancel(r.meta.taskId, taskFailure(r.meta, 'STOPPED'))
                : sdk.tasks.fail(r.meta.taskId, taskFailure(r.meta, state.toUpperCase()))), r.meta);
            check(expected === 'canceled' ? ['canceled', 'aborted'].includes(receipt.status) : receipt.status === expected, 'TASK_RECEIPT_MISMATCH');
            settledHere = receipt.status;
          }
          if (r.meta.taskTerminalExpected && !['canceled', 'aborted'].includes(task.status) && ['completed', 'failed'].includes(task.status)) check(task.status === r.meta.taskTerminalExpected, 'TASK_RECEIPT_MISMATCH');
          r.meta.taskSettlementPending = false;
          await delivery(r);
          // The final write owns this receipt, not the earlier terminal intent.
          // The coordinator remains busy until both terminate and pipeline unwind.
          const original = r.meta.submissions;
          if (!r.recovered && settledHere && coreSettledHere && r.coreDisposed && !workerResourcesPending(r)) {
            const terminal = terminalWorkerMeta(r);
            if (workerTerminalEvidence(terminal)) {
              r.meta.submissions = terminal.submissions;
              r.meta.workerSettledAt = Date.now();
            }
          }
          try { await persist(r); }
          catch (error) { r.meta.submissions = original; delete r.meta.workerSettledAt; throw error; }
          if (settledHere === 'completed' && r.monitorStartedAt !== undefined) r.monitorEndedAt = r.meta.endedAt;
          const rootStopSettled = r.meta.taskTerminalExpected === 'canceled' ? ['canceled', 'aborted'].includes(settledHere) : settledHere === 'failed';
          const coreStopSettled = r.meta.coreTaskTerminalExpected === 'canceled' ? ['canceled', 'aborted'].includes(coreSettledHere) : coreSettledHere === 'failed';
          if (graceful && r.gracefulRound === graceful && rootStopSettled && coreStopSettled
            && cleanGracefulStop(r)) r.gracefulRoundEndedAt = r.meta.endedAt;
        }
      } catch (e) { r.meta.taskSettlementPending = true; r.meta.cleanupPending = true; r.meta.cleanupErrors.push(errorInfo(e)); r.meta.cleanupErrors = r.meta.cleanupErrors.slice(-32); r.meta.delivery = { state: 'failed', delivered: false, error: errorInfo(e) }; await persist(r).catch(() => { r.meta.cleanupPending = true; }); }
      sessionCleanup.retireEntries(r.meta.sessions);
      releaseCoordinator(r);
    })();
    const finishing = r.finishing;
    finishing.finally(() => { if (r.finishing === finishing) r.finishing = null; releaseCoordinator(r); }).catch(() => {});
    return finishing;
  }

  async function phase(r, value) {
    ensure(r); r.meta.phase = value; await persist(r); ensure(r);
    // Record in the coordinator, not on the first viewer poll or from restored metadata.
    if (value === 'working' && r.meta.mode === 'project-worker' && !r.recovered && r.pipelinePending
      && r.meta.stopRequested !== true && !r.meta.error) {
      r.monitorStartedAt ??= Date.now();
      if (r.roundScope) r.roundScope.monitorWorking = true;
    }
  }

  async function coreCall(r, binding, operation, args = {}, verification, { guard = () => {}, offerRetirement } = {}) {
    ensure(r); guard();
    let writes, marker, value, caught, bridge, attempt, settledMutation = false;
    // gm_add publishes the canonical entry before journaling success. All
    // other covered calls need the caller's independent delivery/settlement.
    const context = coreBinding(binding);
    const enroll = r.meta.mode === 'project-worker' && context.role === 'worker' && !r.recoveryReadOnly
      && context.runId === r.meta.runId && context.projectId === r.meta.projectId && context.workerId === r.meta.workerId
      && (r.meta.privateAssignment ? context.author === r.meta.privateAssignment.romanName
        : context.author === r.meta.workerId || context.author === r.meta.selections?.worker?.agentId)
      && (operation === 'gm_add' || offerRetirement);
    if (r.meta.mode === 'project-worker' && SHARED_MUTATIONS.has(operation)) {
      // Fence before the first await, including the durable intent write.
      const projectId = r.meta.projectId;
      writes = projectDashboardWrites.get(projectId);
      if (!writes) projectDashboardWrites.set(projectId, writes = { pending: 0, endedAt: 0, unconfirmed: false });
      writes.pending++;
    }
    try {
      if (MUTATIONS.has(operation)) {
        const callTag = `mutation-${randomUUID()}`;
        marker = { callTag, operation, requestFile: pathOf(r, `mutations/${callTag}/request.json`), receiptFile: pathOf(r, `mutations/${callTag}/receipt.json`), createdAt: Date.now() };
        r.meta.pendingMutations.push(marker);
        // Commit the new nonce with the existing intent, before a shared write
        // can be issued. Never undo it, even on rejection or failed readback.
        if (writes) r.meta.dashboardSharedWriteNonce = callTag;
        r.meta.mutationReceipts = pathOf(r, 'mutations');
        // Durable intent precedes every possible Core write, including trace-only rejection.
        await persist(r); guard();
        await store.write(marker.requestFile, encoded({ binding: context, operation, arguments: args, ...(verification === undefined ? {} : { verification }) }));
        ensure(r); guard();
      }
      const readOnlyCall = !marker && binding.role === 'worker' && WORKER_READ_ONLY_OPS.has(operation);
      let readTimer = null, readController = null, onRunAbort = null;
      let callSignal = signal(r);
      if (readOnlyCall) {
        readController = new AbortController();
        const parentSignal = callSignal;
        onRunAbort = () => readController.abort();
        if (parentSignal.aborted) readController.abort();
        else parentSignal.addEventListener('abort', onRunAbort, { once: true });
        readTimer = setTimeout(() => readController.abort(), WORKER_READ_CALL_MS);
        readTimer.unref?.();
        callSignal = readController.signal;
      }
      try {
        guard();
        bridge = r.core;
        const activeRefScope = r.meta.refinementScope && binding.role === 'worker'
          ? {
            branchId: r.meta.refinementScope.branchId,
            allowedFactIds: [...r.meta.refinementScope.allowedFactIds],
            forbiddenFactIds: [...(r.meta.refinementScope.forbiddenFactIds ?? [])],
          }
          : null;
        const callOpts = enroll
          ? workerExchangeOptions(callSignal, activeRefScope)
          : (activeRefScope ? scopedCallOptions(callSignal, activeRefScope) : { signal: callSignal });
        attempt = bridge.call(context, operation, args, verification, callOpts);
        value = await attempt;
        if (marker && value?.write_error) throw Object.assign(failure('FACT_WRITE_FAILED'), { indeterminate: true, coreResult: value });
      } catch (e) { caught = e; latchCapacity(r, e); }
      finally {
        if (readTimer) clearTimeout(readTimer);
        if (onRunAbort) signal(r).removeEventListener('abort', onRunAbort);
      }
      if (marker) {
        if (caught && !(caught.indeterminate === false && caught.cleanup?.confirmed !== false)) caught.indeterminate = true;
        const receipt = {
          callTag: marker.callTag, operation, endedAt: Date.now(),
          ...(caught ? {
            ok: false, error: errorInfo(caught),
            ...(caught.coreError === undefined ? {} : { coreError: caught.coreError }),
            ...(caught.coreResult === undefined ? {} : { coreResult: caught.coreResult }),
          } : { ok: true, result: value }),
        };
        await store.write(marker.receiptFile, encoded(receipt));
        if (!caught || caught.indeterminate === false && caught.cleanup?.confirmed !== false) {
          await persist(r, {
            commit: meta => {
              meta.pendingMutations = meta.pendingMutations.filter((m) => m.callTag !== marker.callTag);
            },
          });
          settledMutation = !caught;
        } else caught.indeterminate = true;
      }
      if (caught) throw caught;
    } catch (e) {
      if (marker && r.meta.pendingMutations.some((m) => m.callTag === marker.callTag)) e.indeterminate = true;
      if (runtimeUnconfirmed(e)) markRuntimeCleanup(r, e, r.core);
      const readOnlyClean = !marker && binding.role === 'worker' && WORKER_READ_ONLY_OPS.has(operation)
        && e.cleanup?.confirmed === true && !r.meta.runtimeCleanupPending && !runtimeUnconfirmed(e)
        && e.coreError?.mutationState !== 'indeterminate';
      if ((!readOnlyClean && e.indeterminate) || e.cleanup?.confirmed === false || r.meta.runtimeCleanupPending) {
        r.meta.indeterminate = true; r.meta.error ||= errorInfo(e);
        void terminate(r, 'failed', e);
      } else if (r.meta.resourceBlocked) {
        await persist(r).catch(() => {});
        // Never await termination from inside an authorized operation: its
        // cleanup drains that same operation. The latch already closes admission.
        void terminate(r, 'failed', e);
      }
      throw e;
    } finally {
      if (writes) {
        writes.endedAt = Math.max(writes.endedAt, Date.now());
        if (marker && r.meta.pendingMutations.some((m) => m.callTag === marker.callTag)) writes.unconfirmed = true;
        writes.pending--;
      }
    }
    ensure(r);
    // Only the successful branch above writes a success receipt and clears
    // this call's intent in the durable run packet. No restart mints evidence.
    if (enroll && (marker ? settledMutation && !r.meta.pendingMutations.includes(marker) : true)) {
      const retire = takeSettledCoreExchange(bridge, attempt, operation, value);
      if (retire) {
        const release = (checkDelivery, authorize) => retire(() => { ensure(r); return r.core === bridge && checkDelivery(); }, authorize);
        if (operation === 'gm_add') {
          if (object(value) && matchesId(FID, value.id) && value.kind === args.kind) await release(() => true);
        } else if (operation !== 'fact_submit' || value?.accepted === true) offerRetirement?.(release);
      }
    }
    return value;
  }

  function modelFailureProof(r, scope, job, error) {
    const proof = error && modelFailures.get(error), owner = proof && entryScopes.get(proof.entry);
    return proof && proof.r === r && proof.scope === scope && proof.job === job && scope.job === job
      && proof.round === r.meta.round && owner?.r === r && owner.scope === scope && owner.job === job && owner.round === proof.round
      && r.meta.sessions.includes(proof.entry) && r.handles.some((item) => item.entry === proof.entry && item.handle === proof.handle) ? proof : null;
  }

  function confirmedModelFailure(r, result, entry, handle, modelTurn) {
    const cleanEnding = r.meta.executionPolicy && result.state === 'failed' && result.sendState === 'accepted'
      && result.failurePhase === 'awaiting-agent-end' && !result.sdkError
      && !result.cleanupPending && !result.finalizing && !result.sendPending && !result.setupPending && !result.updateFailed;
    // Preserve normal empty-answer handling. Only controlled workers can prove
    // an error ending; verifier/legacy callers cannot mint that provenance.
    const empty = result.error === 'FINAL_ASSISTANT_MISSING' && result.modelStopReason === 'stop';
    const workerError = modelTurn !== undefined && entry.role === 'worker' && result.error === 'MODEL_TURN_FAILED'
      && result.modelStopReason === 'error' && result.turnEnded === true && result.modelTurn === modelTurn
      && modelFailureIdentity(entry, result);
    if (!cleanEnding) return;
    if (empty) {
      const error = failure('CONFIRMED_MODEL_ROUND_FAILURE'), scope = r.roundScope;
      modelFailures.set(error, {
        r, scope, entry, handle, round: r.meta.round, job: scope.job,
        sessionError: result.error, modelTurn: result.modelTurn, workerError: false, cleaned: false,
      });
      throw error;
    }
    if (workerError) {
      const error = failure(result.error), scope = r.roundScope;
      modelFailures.set(error, {
        r, scope, entry, handle, round: r.meta.round, job: scope.job,
        sessionError: result.error, modelTurn: result.modelTurn, workerError: true, cleaned: false,
      });
      throw error;
    }
  }

  function closeRoundAdmission(r, scope) {
    for (const entry of r.meta.sessions.slice(scope.firstEntry)) {
      entry.active = false; if (entry.sessionId) bindings.close(entry.sessionId);
      if (r.current === entry) r.current = null;
    }
  }

  async function openRound(r, role, workspaceObj, prompt, submissionId, controlled = false, sessionTitle = null, onTurnStarted = undefined) {
    ensure(r);
    const selection = r.meta.selections[role];
    const privateWorker = role === 'worker' && r.meta.privateAssignment;
    const entry = {
      role, agentId: selection.agentId, model: copy(selection.model),
      ...(Object.hasOwn(selection, 'thinkingLevel') ? { thinkingLevel: selection.thinkingLevel } : {}),
      cwd: workspaceObj.cwd, kind: `math-research:${r.meta.runId}:${r.meta.sessions.length}`,
      state: 'creating', sendState: 'not-sent', sendPending: false, sessionId: null, sessionPath: null, active: true,
      ...(submissionId ? { submissionId } : {}),
      ...(privateWorker && { assignmentVersion: r.meta.assignmentVersion }),
    };
    entryScopes.set(entry, candidateOwner(r, null));
    r.meta.sessions.push(entry); r.current = entry; await persist(r); ensure(r);
    if (role === 'worker' && r.assertAdmission) {
      try { assertWorkerAdmission(r.assertAdmission); }
      catch (error) {
        // This invocation was never issued; do not leave a phantom unknown
        // session for termination/recovery to reconcile. SDK failures below
        // still retain their creating entry and original uncertainty.
        r.meta.sessions = r.meta.sessions.filter((item) => item !== entry);
        entry.active = false; if (r.current === entry) r.current = null;
        throw error;
      }
      // Final handoff linearization: no await between this guard and start().
      // Initialization is now issued work; later rounds are not ticket-controlled.
      r.assertAdmission = undefined;
    }
    const resolvedTitle = sessionTitle || (privateWorker
      ? sanitizeSessionTitle([privateWorker.romanName, shortProjectTag(r.meta.projectId), r.meta.displayTitle].filter(Boolean).join(' · '))
      : role === 'verifier'
      ? formatVerifierSessionTitle({ projectId: r.meta.projectId, workerId: r.meta.workerId, submissionId })
      : formatWorkerSessionTitle({
        projectId: r.meta.projectId, workerId: r.meta.workerId, workerLabel: r.meta.workerLabel, subgoalId: r.meta.subgoalId,
        displayTitle: r.meta.displayTitle, task: r.meta.taskPreview, role, phase: r.meta.phase,
      }));
    // Fresh mathematical rounds share this worker-only guidance; same-session feedback uses resume().
    const handle = sessions.start({
      role, selection: copy(selection), cwd: workspaceObj.cwd,
      toolNames: researchToolNames(role, toolScope(r, r.meta.phase === 'planning')),
      prompt,
      ...(privateWorker && { onTurnStarted, beforeSend: async tools => {
        const guard = () => {
          ensure(r);
          check(entry.active && r.current === entry && r.meta.assignmentVersion === entry.assignmentVersion
            && !r.meta.stopRequested, 'POOL_ASSIGNMENT_STALE');
        };
        guard();
        await verifyWorkerSend(sdk, store, r.meta, entry, tools, guard);
      } }),
      deadlineAt: deadline(r), kind: entry.kind, ...(resolvedTitle ? { title: resolvedTitle } : {}),
      ...(controlled ? { turnMode: 'controlled', allowEmptyTurn: () => Boolean(r.roundSubmission) } : {}),
      onBound: async (actual) => {
        check(actual.role === role && actual.agentId === selection.agentId && actual.cwd === workspaceObj.cwd && typeof actual.sessionId === 'string' && typeof actual.sessionPath === 'string', 'SESSION_BINDING_MISMATCH');
        check(canonical(actual.model) === canonical(selection.model), 'SESSION_MODEL_MISMATCH');
        if (Object.hasOwn(selection, 'thinkingLevel')) {
          check(actual.thinkingLevel === selection.thinkingLevel, 'SESSION_THINKING_LEVEL_MISMATCH');
        }
        if (Object.hasOwn(actual, 'reportedThinkingLevel')) entry.reportedThinkingLevel = actual.reportedThinkingLevel;
        entry.sessionId = actual.sessionId; entry.sessionPath = actual.sessionPath;
        if (!ACTIVE.has(r.meta.state) || r.meta.finalizing || r.current !== entry) { entry.active = false; await persist(r); throw failure('RUN_INACTIVE'); }
        const isProjectWorker = r.meta.mode === 'project-worker' && role === 'worker';
        const binding = bindings.register({
          runId: r.meta.runId, projectId: r.meta.projectId, role,
          ...(isProjectWorker ? { workerId: r.meta.workerId, ...(typeof r.meta.subgoalId === 'string' && SUBGOAL_ID.test(r.meta.subgoalId) ? { subgoalId: r.meta.subgoalId } : {}) } : {}),
          ...(r.meta.refinementScope && role === 'worker' ? { refinement: true } : {}),
          agentId: selection.agentId,
          author: isProjectWorker ? r.meta.workerId : selection.agentId,
          ...(privateWorker && { romanName: privateWorker.romanName, assignmentVersion: r.meta.assignmentVersion }),
          sessionId: actual.sessionId, sessionPath: actual.sessionPath, cwd: workspaceObj.cwd,
          ...(submissionId ? { submissionId } : {}),
        });
        entry.binding = binding;
        try { await persist(r); ensure(r); } catch (e) { bindings.close(actual.sessionId); entry.active = false; throw e; }
      },
      onUpdate: async (snapshot) => {
        Object.assign(entry, sessionSummary(snapshot));
        if (!['preparing', 'running'].includes(snapshot.state)) { entry.active = false; if (entry.sessionId) bindings.close(entry.sessionId); }
        await persist(r);
      },
    });
    check(handle?.done && typeof handle.stop === 'function' && typeof handle.snapshot === 'function', 'SESSION_HANDLE_INVALID');
    r.handles.push({ handle, entry, predecessors: workspaceObj.predecessors });
    if (controlled) {
      check(['nextTurn', 'resume', 'complete'].every((key) => typeof handle[key] === 'function'), 'SESSION_HANDLE_INVALID');
      // nextTurn carries failures to the controller; done settles only on close.
      Promise.resolve(handle.done).catch(() => {});
    }
    return { handle, entry };
  }

  async function closeRound(r, entry) {
    entry.active = false; if (entry.sessionId) bindings.close(entry.sessionId);
    if (r.current === entry) r.current = null; await persist(r);
  }

  async function awaitModel(r, promise) {
    const scope = r.roundScope;
    try { return await bounded(promise, Math.max(1, deadline(r) - Date.now())); }
    catch (error) {
      // The model wait and round timer can expire in the same event-loop turn.
      // Only this long model wait is translated; ten-second control failures are not.
      if (scope && error.code === 'CONTROL_TIMEOUT' && Date.now() >= scope.deadlineAt) {
        scope.expired = true; closeRoundAdmission(r, scope); scope.controller.abort();
        throw failure('ROUND_DEADLINE_EXCEEDED');
      }
      throw error;
    }
  }

  async function round(r, role, workspaceObj, prompt, submissionId, sessionTitle = null) {
    const { handle, entry } = await openRound(r, role, workspaceObj, prompt, submissionId, false, sessionTitle);
    let result;
    try {
      result = await awaitModel(r, handle.done);
      Object.assign(entry, sessionSummary(result));
      await bounded(Promise.all([...r.operations]));
      ensure(r);
      confirmedModelFailure(r, result, entry, handle);
      check(result.state === 'completed' && !result.finalizing && !result.cleanupPending && !result.sendPending && !result.updateFailed && result.roundEnded !== false, 'SESSION_NOT_COMPLETED');
      // A syntactically complete report can still be a truncated/interrupted turn.
      if (role === 'verifier') {
        check(result.modelStopReason === 'stop', 'VERIFIER_NOT_NORMALLY_COMPLETED');
        // Receipts can rename App tools and reorder them. Only the assigned
        // reader takes a path and returns a file in this session.
        const tools = result.toolSelection;
        if (tools?.resolved && !tools.resolved.includes(MATERIAL_READ)) {
          entry.reviewToolAliases = tools.resolved.filter(name => !tools.requested.includes(name));
        }
      }
      text(result.finalText, 512 * 1024);
      return { ...result, sessionId: entry.sessionId };
    } finally { await closeRound(r, entry); }
  }

  async function workspace(r, role, verificationId) {
    const logicalWorker = r.meta.mode === 'project-worker' && role === 'worker';
    const result = await step(r, () => (logicalWorker
      ? contexts.prepareProjectWorkspace({ projectId: r.meta.projectId, role, workerId: r.meta.workerId })
      : contexts.prepareResearchWorkspace({ projectId: r.meta.projectId, runId: r.meta.runId, role, ...(verificationId ? { verificationId } : {}) })));
    const expected = logicalWorker ? `context/projects/${r.meta.projectId}/workers/${r.meta.workerId}`
      : `context/projects/${r.meta.projectId}/research/${r.meta.runId}/${role === 'verifier' ? `verifiers/${verificationId}` : role}`;
    if (logicalWorker) check(result?.scope === 'logical-worker' && result.workerId === r.meta.workerId
      && result.localMemory === store.absolute(`${expected}/local_memory`), 'WORKSPACE_MISMATCH');
    check(result?.state === 'ready' && result.cwd === store.absolute(expected) && result.projectId === r.meta.projectId && result.role === role, 'WORKSPACE_MISMATCH');
    return { ...result, relative: expected };
  }

  function toolScope(r, assign = true) {
    return { assign, timed: r.meta.mode !== 'project-worker', refinement: !!r.meta.refinementScope };
  }

  async function roleToolStatus(r, role) {
    const expected = r.meta.selections?.[role]?.agentId;
    check(typeof expected === 'string' && expected, 'ROLE_SELECTION_MISSING');
    check(typeof profiles.getRoleToolStatus === 'function', 'ROLE_TOOL_STATUS_UNAVAILABLE');
    const scope = toolScope(r);
    const selected = researchAppToolNames(role, scope);
    const additionalAppTools = selected.filter(name => Object.hasOwn(researchOperations, name));
    const status = role === 'worker' && r.meta.privateAssignment
      ? await researcherStatus(sdk, r.meta.selections.worker, scope)
      : await profiles.getRoleToolStatus(role, { additionalAppTools });
    check(status?.role === role && status.agentId === expected, 'ROLE_SELECTION_CONFLICT');
    check(Array.isArray(status.disabledTools), 'ROLE_TOOL_STATUS_UNAVAILABLE');
    return { ...status, disabledTools: status.disabledTools.filter(name => selected.includes(name)) };
  }

  async function workerToolStillEnabled(r, name) {
    const status = await bounded(roleToolStatus(r, 'worker'));
    return status.appEnabled === true && status.resolvedMode === 'full' && Array.isArray(status.disabledTools)
      && !status.disabledTools.includes(researchToolName(name, toolScope(r)));
  }

  function assertInvocation(r, binding, entry = r?.current) {
    check(r && runs.get(binding.runId) === r, 'RUN_NOT_FOUND'); ensure(r);
    check(r.current === entry, 'CALLER_UNBOUND');
    const expectedAuthor = r.meta.mode === 'project-worker' && binding.role === 'worker' ? r.meta.workerId : binding.agentId;
    check(binding.projectId === r.meta.projectId && binding.agentId === r.meta.selections?.[binding.role]?.agentId && (binding.author === expectedAuthor || binding.author === binding.agentId) && r.current?.active && r.current.sessionId === binding.sessionId && r.current.role === binding.role && r.current.cwd === binding.cwd, 'CALLER_UNBOUND');
    if (r.meta.privateAssignment && binding.role === 'worker') check(entry.assignmentVersion === r.meta.assignmentVersion
      && binding.assignmentVersion === entry.assignmentVersion && binding.romanName === r.meta.privateAssignment.romanName, 'POOL_ASSIGNMENT_STALE');
    if (r.meta.mode === 'project-worker') check(binding.role === 'worker'
      ? binding.workerId === r.meta.workerId && binding.cwd === store.absolute(`context/projects/${r.meta.projectId}/workers/${r.meta.workerId}`)
      : binding.role === 'verifier' && !Object.hasOwn(binding, 'workerId'), 'CALLER_UNBOUND');
    const expected = binding.role === 'worker' ? 'working' : binding.role === 'verifier' ? 'verifying' : null;
    check(expected ? r.meta.phase === expected : ['planning', 'summarizing'].includes(r.meta.phase), 'PHASE_DENIED');
    if (entryScopes.has(entry)) assertRound(entryScopes.get(entry));
    return entry;
  }

  async function authorizedInvocation(name, hostContext) {
    const binding = await bindings.authorize(name, hostContext), r = runs.get(binding.runId);
    return { r, binding, entry: assertInvocation(r, binding) };
  }

  async function assertProjectNotSupersededOnDisk(projectId) {
    if (typeof projectId !== 'string' || !projectId) return;
    let meta = null;
    try {
      meta = await store.readJson(`research/projects/${projectId}/project.json`);
    } catch {
      return;
    }
    if (object(meta) && isProjectSuperseded(meta)) {
      throw failure('PROJECT_SUPERSEDED_READONLY');
    }
  }

  return Object.freeze({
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
    authorizedInvocation,
    assertProjectNotSupersededOnDisk,
  });
}
