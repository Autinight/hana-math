import { confirmInterruption, failedDraftOwner, interruptedObjective, uncertainObjective } from './objective-recovery.mjs';
import { contextId } from '../context-service.mjs';
import { validTerminalEnd } from '../terminal-dashboard-read.mjs';
import { readPriorAdmissionScope } from '../research-prior-scope.mjs';
import {
  TASK_TERMINAL,
  CONTROL_MS,
  CLEANUP_BOUNDED_MS,
  BASE,
  ACTIVE,
  copy,
  failure,
  check,
  fields,
  coreTaskReceipt,
  rootTaskReceipt,
  canonical,
  errorInfo,
  bounded,
  candidatePending,
  pathOf,
  runtime,
  coordinatorBusy,
  assertWorkerAdmission,
  workerBusy,
  cleanWorkerTerminal,
  confirmedSessionStop,
  naturallyCompletedSession,
  priorJournalReadSettled,
  workerResourcesPending,
  terminalWorkerMeta,
  deferredAdmissionUnreconciled,
  workerTerminalEvidence,
  deferredWorkerReady,
  isRunFullySettled,
  inspectWorkerRunBlockers,
} from './primitives.mjs';
import { view, objectiveSettlementPending } from './run-view.mjs';
import { isTaskMissing } from './run-tasks.mjs';

// Only explicit, authorized requests may install or reconcile previous runs.
export function createRunHistory({
  sdk, store, isDisposed, closeRunBindings, runs, remember, persist, readPriorRun, verifyTerminalWorkers, reconcile,
}) {
  // Project supplies its own current scope after authorization.
  const preparedProjects = new Set(), admittedProjects = new Map(), projectPreparations = new Map();

  async function prepareObjectiveRecovery(lease, guard, verifyOwner) {
    const { projectId, person, attempt } = lease;
    const r = await readPriorRun(attempt, m => check(m?.projectId === projectId && m.workerId === person
      && m.mode === 'project-worker', 'PROJECT_WORKER_MISMATCH'));
    if (!r.deferredHistory || !interruptedObjective(r.meta)) return null;
    verifyOwner(r.meta);
    check(!r.checkingInterruption, 'PROJECT_HISTORY_UNCONFIRMED');
    remember(r);
    r.checkingInterruption = true;
    try {
      await confirmInterruption(r, lease, { store, verifyTerminalWorkers, guard: () => {
        check(!isDisposed() && runs.get(attempt) === r, 'PROJECT_HISTORY_UNCONFIRMED');
        assertWorkerAdmission(guard);
      } });
      return r;
    } finally { delete r.checkingInterruption; }
  }

  async function prepareProjectHistory(projectId, expected, guard, { fresh = false, verifyTerminal = false } = {}) {
    contextId(projectId);
    check(typeof guard === 'function' && typeof fresh === 'boolean' && typeof verifyTerminal === 'boolean', 'INVALID_INPUT');
    const permit = { observingHost: false, verifyTerminal: !!verifyTerminal, invalid: false };
    const recheck = () => {
      check(!isDisposed() && !permit.invalid, 'PROJECT_HISTORY_UNCONFIRMED');
      try { assertWorkerAdmission(guard); }
      catch (error) { permit.invalid = true; throw error; }
      // Restart readiness and the next worker can read the same settled scope
      // concurrently. Only a new Host observation needs exclusive publication.
      check(!permit.observingHost || projectPreparations.get(projectId) === permit, 'PROJECT_HISTORY_UNCONFIRMED');
    };
    const existingPermit = projectPreparations.get(projectId);
    if (verifyTerminal || !(existingPermit?.observingHost || existingPermit?.verifyTerminal)) {
      projectPreparations.set(projectId, permit);
    }
    try {
      recheck();
      const scope = await readPriorAdmissionScope(store, projectId, expected, recheck);
      const rows = new Map(), cached = new Set(), { refs } = scope;
      for (const [runId, workerId] of refs) {
        recheck();
        if (runs.get(runId)?.deferredHistory) cached.add(runId);
        const r = await readPriorRun(runId, (m) => check(m?.mode === 'project-worker' && m.projectId === projectId
          && m.workerId === workerId && m.runId === runId, 'PROJECT_WORKER_MISMATCH'));
        recheck();
        check(!fresh || !r.deferredHistory, 'PROJECT_HISTORY_UNCONFIRMED');
        rows.set(runId, r);
      }
      recheck();
      // Validate the exact scope before publishing any partial lookup result.
      for (const r of runs.values()) if (r.meta.projectId === projectId) {
        check(rows.get(r.meta.runId) === r, 'PROJECT_HISTORY_UNCONFIRMED');
      }
      for (const [id, r] of rows) { check(!runs.has(id) || runs.get(id) === r, 'PROJECT_HISTORY_UNCONFIRMED'); }
      for (const r of rows.values()) remember(r);
      if (verifyTerminal) {
        const deferred = [...rows.values()].filter((r) => r.deferredHistory);
        const eligible = (r) => deferredAdmissionUnreconciled(r) && !Object.hasOwn(r.meta, 'workerSettledAt')
          && !coordinatorBusy(r) && !workerResourcesPending(r) && workerTerminalEvidence(terminalWorkerMeta(r));
        const candidates = deferred.filter(eligible);
        const batch = { confirmed: new Map(), current: null };
        let timedOut = false;
        if (candidates.length) {
          permit.observingHost = true;
          const sameScope = (other) => canonical(scope.owner) === canonical(other.owner) && other.refs.size === refs.size
            && [...refs].every(([id, worker]) => other.refs.get(id) === worker);
          const previous = candidates.find((r) => r.terminalTaskProof)?.terminalTaskProof.scope;
          if (previous && sameScope(previous)) batch.reuse = previous;
          // bounded does not cancel a Host call. Seal its collector before the
          // first disk await so a late response cannot add evidence or issue I/O.
          let observing = true;
          const observe = () => { check(observing, 'PROJECT_HISTORY_UNCONFIRMED'); recheck(); };
          const verifyTimeoutMs = candidates.length > 10 ? Math.min(60000, candidates.length * 1000) : CONTROL_MS;
          try { await bounded(verifyTerminalWorkers(candidates, observe, batch), verifyTimeoutMs); }
          catch (error) {
            recheck();
            if (error?.code !== 'CONTROL_TIMEOUT') return false;
            timedOut = true;
          } finally { observing = false; }
          recheck();
          check(sameScope(await readPriorAdmissionScope(store, projectId, expected, recheck)), 'PROJECT_HISTORY_UNCONFIRMED');
        }
        // A cached Host observation is valid only for the same journal. Publish
        // nothing until the scope, authority and all local resource fences hold.
        for (const r of deferred) if (candidates.length || cached.has(r.meta.runId)) {
          recheck();
          const disk = await store.read(pathOf(r));
          recheck();
          // persist writes compact JSON. Preserve the structural check for legacy
          // formatting, reordered keys and any difference from the live metadata.
          check(disk.equals(Buffer.from(JSON.stringify(r.meta))) || canonical(JSON.parse(disk.toString('utf8'))) === canonical(r.meta),
            'PROJECT_HISTORY_UNCONFIRMED');
        }
        recheck();
        check(deferred.every((r) => runs.get(r.meta.runId) === r) && [...batch.confirmed.keys()].every(eligible), 'PROJECT_HISTORY_UNCONFIRMED');
        for (const r of candidates) {
          r.terminalTaskProof = timedOut && batch.confirmed.has(r) ? { scope, receipts: batch.confirmed.get(r) } : null;
          r.terminalTimedOut = timedOut && (!batch.current || batch.current === r);
        }
        if (timedOut) return false; // Progress is not settlement or a dispatch permit.
        for (const r of batch.confirmed.keys()) { r.recoveryUnsettled = false; r.deferredHistoryReconciled = true; r.terminalHostConfirmed = true; }
        if (projectPreparations.get(projectId) === permit) preparedProjects.add(projectId);
        return deferred.every(deferredWorkerReady);
      }
      if (projectPreparations.get(projectId) === permit || !verifyTerminal && !permit.invalid) preparedProjects.add(projectId);
    } catch {
      if (projectPreparations.get(projectId) === permit) preparedProjects.delete(projectId);
      throw failure('PROJECT_HISTORY_UNCONFIRMED');
    } finally {
      if (projectPreparations.get(projectId) === permit) projectPreparations.delete(projectId);
    }
  }

  async function confirmProjectAdmission(projectId, expected, guard, options) {
    const permit = { granted: false };
    admittedProjects.set(projectId, permit);
    try {
      const ready = await prepareProjectHistory(projectId, expected, guard, { ...options, verifyTerminal: true });
      assertWorkerAdmission(guard);
      check(ready && admittedProjects.get(projectId) === permit && !isDisposed()
        && [...runs.values()].every((r) => r.meta.projectId !== projectId || deferredWorkerReady(r)), 'PROJECT_HISTORY_UNCONFIRMED');
      permit.granted = true;
    } finally {
      if (!permit.granted && admittedProjects.get(projectId) === permit) admittedProjects.delete(projectId);
    }
  }

  function consumeProjectAdmission(projectId) {
    check(admittedProjects.get(projectId)?.granted && admittedProjects.delete(projectId)
      && [...runs.values()].every(r => r.meta.projectId !== projectId || deferredWorkerReady(r)), 'PROJECT_HISTORY_UNCONFIRMED');
  }

  // Explicit standalone research uses the shared coordinator. Inspect prior
  // intent only on that explicit call, without recovery or loading it as live.
  async function confirmGlobalResearchIdle() {
    check(!isDisposed(), 'RECOVERY_BLOCKED');
    check(![...runs.values()].some(coordinatorBusy), 'RUN_BUSY');
    let blockingRunId = null;
    try {
      let ids;
      try { ids = await store.list(BASE); }
      catch (error) { if (error.code !== 'ENOENT') throw error; ids = []; }
      for (const id of ids) {
        blockingRunId = id;
        const r = await readPriorRun(id, () => {}, { skipRetired: true });
        if (!r) continue;
        const m = r.meta;
        if (r.deferredHistory) {
          check(priorJournalReadSettled(m), 'RECOVERY_BLOCKED');
          if (m.taskId) {
            let fetched;
            try { fetched = await bounded(sdk.tasks.get(m.taskId)); }
            catch (e) { if (!isTaskMissing(e, m.taskId)) throw e; fetched = null; }
            if (fetched !== null) {
              const task = rootTaskReceipt(fetched, m);
              check(TASK_TERMINAL.has(task.status), 'RECOVERY_BLOCKED');
            }
          }
          if (m.coreTaskId) {
            let fetched;
            try { fetched = await bounded(sdk.tasks.get(m.coreTaskId)); }
            catch (e) { if (!isTaskMissing(e, m.coreTaskId)) throw e; fetched = null; }
            if (fetched !== null) {
              const task = coreTaskReceipt(fetched, m.runId, m.coreTaskId);
              check(TASK_TERMINAL.has(task.status), 'RECOVERY_BLOCKED');
            }
          }
        } else check(!workerBusy(r), 'RECOVERY_BLOCKED');
      }
      blockingRunId = null;
    } catch (error) {
      throw Object.assign(failure('RECOVERY_BLOCKED'), {
        ...(blockingRunId ? { blockingRunId } : {}),
        ...(error?.code && error.code !== 'RECOVERY_BLOCKED' ? { causeCode: error.code } : {}),
        cause: error,
      });
    }
  }

  // Each caller checks admission; the shared job keeps the first caller's guard and target proof.
  function recoveryCheck(r, callerGuard) {
    if (r.recoveryCheck) return { checking: r.recoveryCheck, initiated: false };
    const meta = r.meta, runId = meta.runId;
    const targets = () => canonical({
      projectId: meta.projectId, workerId: meta.workerId, runId: meta.runId, mode: meta.mode, state: meta.state,
      taskId: meta.taskId, coreTaskId: meta.coreTaskId, owner: meta.owner, taskTerminalExpected: meta.taskTerminalExpected, coreTaskTerminalExpected: meta.coreTaskTerminalExpected,
      taskCreatePending: meta.taskCreatePending, taskSettlementPending: meta.taskSettlementPending, coreTaskCreatePending: meta.coreTaskCreatePending,
      coreTaskSettlementPending: meta.coreTaskSettlementPending, schedulePending: meta.schedulePending, scheduleIds: meta.scheduleIds, sessions: meta.sessions,
    });
    const targetProof = targets();
    const sets = ['pending', 'operations', 'readCores', 'runtimeDisposals', 'runtimeCleanupOwners', 'scheduleIds'].map((key) => [key, r[key], [...r[key]]]);
    const scalars = ['admissionPending', 'pipelinePending', 'finishing', 'core', 'runtimeCleanupUnowned', 'runtimeCleanupInherited', 'unsettledMutation', 'reconciling'].map((key) => [key, r[key]]);
    const job = {
      mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 }, pending: new Set(), done: false, invalid: false,
      state: 'unknown', code: 'RECHECK_PENDING',
    };
    job.guard = () => {
      try {
        check(!job.invalid && !isDisposed() && !r.reconciling && runs.get(runId) === r && r.meta === meta && targets() === targetProof
          && cleanWorkerTerminal(meta) && !r.persistenceFailed
          && sets.every(([key, set, members]) => r[key] === set && set.size === members.length && members.every((value) => set.has(value)))
          && scalars.every(([key, value]) => r[key] === value), 'RECHECK_GUARD_INVALID');
        callerGuard();
      } catch (error) {
        // After the completion barrier this is validation only: a late caller
        // cannot revoke the completed job or resurrect its fence.
        if (!job.done) { job.invalid = true; job.state = 'unknown'; job.code = 'RECHECK_GUARD_INVALID'; }
        throw error;
      }
    };
    job.guard();
    // Forward genuine App-scope operations only. No context/token is fabricated;
    // guards bracket reads and every actual mutation invocation, including those
    // nested inside the existing session-stop/Core-task helpers.
    const forward = (domain, name, counter) => (...args) => {
      const operation = (async () => {
        job.guard(); if (counter) job.mutationAttempts[counter]++;
        const value = await sdk[domain][name](...args); job.guard(); return value;
      })();
      job.pending.add(operation);
      operation.finally(() => job.pending.delete(operation)).catch(() => {});
      return operation;
    };
    const host = {
      tasks: Object.fromEntries(['get', 'list', 'listSchedules', 'getDelivery'].map((name) => [name, forward('tasks', name)])),
      sessions: Object.fromEntries(['get', 'list', 'context'].map((name) => [name, forward('sessions', name)])),
    };
    host.tasks.unschedule = forward('tasks', 'unschedule', 'scheduleRemove'); host.tasks.fail = forward('tasks', 'fail', 'taskFail');
    host.sessions.abort = forward('sessions', 'abort', 'sessionAbort');
    // No await between the initial proof and publishing the singleflight slot.
    const drainPending = async () => {
      const drainUntil = Date.now() + CLEANUP_BOUNDED_MS;
      while (job.pending.size) {
        const remaining = drainUntil - Date.now();
        if (remaining <= 0) return false;
        try { await bounded(Promise.allSettled([...job.pending]), remaining); }
        catch { return false; }
      }
      return true;
    };
    const checking = Promise.resolve().then(async () => {
      let drainAttempted = false;
      try {
        job.guard(); const cleanup = runtime(copy(meta)); cleanup.recoveryReadOnly = true;
        await reconcile(cleanup, host);
        // Bound pending drain so a permanently hung SDK call cannot trap recoveryCheck forever.
        drainAttempted = true;
        const drained = await drainPending();
        job.guard();
        if (drained && cleanWorkerTerminal(meta) && cleanWorkerTerminal(cleanup.meta)
          && !coordinatorBusy(r) && !r.pending.size && !r.operations.size && !r.readCores.size
          && !r.runtimeDisposals.size && !r.runtimeCleanupOwners.size && !r.runtimeCleanupUnowned && !r.runtimeCleanupInherited
          && ['schedules', 'tasks', 'coreTasks', 'sessions'].every((key) => cleanup.meta.recovery?.[key] === true)
          && Object.keys(cleanup.meta.recovery).length === 4) {
          // This synchronous guard/clear pair never rewrites historical run.json.
          job.guard(); r.recoveryUnsettled = false;
          if (r.deferredHistory) r.deferredHistoryReconciled = true;
          job.state = 'settled'; job.code = 'RECHECK_SETTLED';
        } else { job.state = !drained || cleanup.meta.cleanupPending ? 'unknown' : 'pending'; job.code = 'RECHECK_UNCONFIRMED'; }
      } catch (error) {
        job.state = 'unknown'; job.code = job.invalid ? 'RECHECK_GUARD_INVALID' : 'RECHECK_UNCONFIRMED';
        if (!job.invalid) throw error;
      } finally {
        if (!drainAttempted && job.pending.size) await drainPending();
        // Completion barrier: all forwarded operations have settled or timed out.
        job.done = true;
      }
    });
    if (r.deferredHistory) projectPreparations.delete(meta.projectId);
    checking.recheck = job; r.recoveryCheck = checking;
    checking.finally(() => { if (r.recoveryCheck === checking) r.recoveryCheck = null; }).catch(() => {});
    return { checking, initiated: true };
  }

  async function projectWorkerRecheck(identity, options) {
    fields(identity, ['projectId', 'workerId', 'runId']); fields(options, ['guard']);
    check([Object.prototype, null].includes(Object.getPrototypeOf(identity)) && Reflect.ownKeys(identity).length === 3
      && ['projectId', 'workerId', 'runId'].every((key) => Object.getOwnPropertyDescriptor(identity, key)?.enumerable === true
        && Object.hasOwn(Object.getOwnPropertyDescriptor(identity, key), 'value')), 'INVALID_INPUT');
    const invocationGuard = Object.getOwnPropertyDescriptor(options, 'guard')?.value;
    check(Reflect.ownKeys(options).length === 1 && typeof invocationGuard === 'function', 'INVALID_INPUT');
    const { projectId, workerId, runId } = identity;
    for (const id of [projectId, workerId, runId]) contextId(id);
    check(!isDisposed(), 'RESEARCH_DISPOSED');
    const callerGuard = () => {
      check(!isDisposed(), 'RESEARCH_DISPOSED');
      const result = invocationGuard();
      if (result && typeof result.then === 'function') { Promise.resolve(result).catch(() => {}); throw failure('RECHECK_GUARD_ASYNC'); }
      check(result !== false, 'RECHECK_GUARD_INVALID');
    };
    callerGuard();
    let r = runs.get(runId), loadedDeferred = false;
    if (!r) {
      try {
        r = await readPriorRun(runId, (m) => check(m?.mode === 'project-worker' && m.projectId === projectId
          && m.workerId === workerId && m.runId === runId, 'RECHECK_RUN_MISMATCH'));
      } catch (error) {
        if (error?.code === 'RUN_NOT_FOUND') throw failure('RECHECK_RUN_NOT_LOADED');
        throw error;
      }
      callerGuard();
      const installed = runs.get(runId);
      if (installed) r = installed;
      else loadedDeferred = true;
    }
    check(r.meta.mode === 'project-worker' && r.meta.projectId === projectId && r.meta.workerId === workerId && r.meta.runId === runId, 'RECHECK_RUN_MISMATCH');
    check(!ACTIVE.has(r.meta.state), 'RECHECK_RUN_ACTIVE');
    check(['finished', 'failed', 'stopped', 'interrupted'].includes(r.meta.state), 'RECHECK_RUN_NOT_TERMINAL');
    check(cleanWorkerTerminal(r.meta) && !r.persistenceFailed, 'RECHECK_RUN_DIRTY');
    const before = r.recoveryUnsettled === true, needsDeferred = deferredAdmissionUnreconciled(r);
    const dto = (state, code, initiated, joined, attempts, job = null) => ({
      projectId, workerId, runId, state, code,
      recoveryUnsettledBefore: before, recoveryUnsettledAfter: r.recoveryUnsettled === true, initiated, joined,
      recheckPending: job ? !job.done : false,
      mutationAttempts: { ...attempts },
    });
    if (!before && !needsDeferred) { callerGuard(); return dto('unknown', 'RECHECK_NOT_NEEDED', false, false, { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 }); }
    if (loadedDeferred) { callerGuard(); remember(r); }
    const { checking, initiated } = recoveryCheck(r, callerGuard), job = checking.recheck;
    let timeout = false;
    try { await bounded(checking); } catch (error) { timeout = error.code === 'CONTROL_TIMEOUT'; }
    try { job.guard(); } catch { return dto('unknown', 'RECHECK_GUARD_INVALID', initiated, !initiated, job.mutationAttempts, job); }
    // Each request retains its own authority, never lending or withdrawing it
    // from the first caller's shared job/proof.
    try { callerGuard(); } catch { return dto('unknown', 'RECHECK_GUARD_INVALID', initiated, !initiated, job.mutationAttempts, job); }
    return dto(timeout ? 'unknown' : job.state, timeout ? 'RECHECK_TIMEOUT' : job.code, initiated, !initiated, job.mutationAttempts, job);
  }

  const CLEANUP_ONLY_BLOCKERS = new Set([
    'CLEANUP_PENDING',
    'FINALIZING_PENDING',
    'PHASE_MISMATCH',
    'ENDED_AT_MISSING',
    'ABORT_OUTCOME_UNCONFIRMED',
    'TASK_SETTLEMENT_PENDING',
    'TASK_SETTLEMENT_UNCONFIRMED',
    'CORE_TASK_SETTLEMENT_PENDING',
    'SCHEDULE_PENDING',
    'SCHEDULE_REMAINING',
    'SESSION_UNSETTLED',
    'SUBMISSION_UNSETTLED',
    'OBJECTIVE_SETTLEMENT_PENDING',
    'WORKER_SETTLEMENT_UNCONFIRMED',
  ]);

  function isPureCleanupOnlyRun(r, blockersBefore, stopIntent) {
    const m = r.meta;
    // A lost Goal receipt never authorizes abandoning a submission or a write.
    if (stopIntent && (uncertainObjective(m) || blockersBefore.some(b => b.code === 'SUBMISSION_UNSETTLED'))) return false;
    const stopping = stopIntent === 'force' && r.deferredHistory;
    const hasCleanupResidue = stopping || blockersBefore.some(b => CLEANUP_ONLY_BLOCKERS.has(b.code))
      || (blockersBefore.some(b => b.code === 'RECOVERY_UNSETTLED') && Array.isArray(m.cleanupErrors) && m.cleanupErrors.length > 0);
    const prefix = `math-research:${m.runId}:`;
    const sessionIds = Array.isArray(m.sessions) ? m.sessions.filter(s => typeof s?.sessionId === 'string' && s.sessionId.length > 0).map(s => s.sessionId) : [];
    const hasValidSessions = Array.isArray(m.sessions)
      && m.sessions.every(s => (s.role === 'verifier' ? (s.sessionId === null || typeof s.sessionId === 'string' && s.sessionId.length > 0) : typeof s.sessionId === 'string' && s.sessionId.length > 0)
        && typeof s.agentId === 'string' && s.agentId.length > 0
        && typeof s.kind === 'string' && s.kind.startsWith(prefix) && /^\d+$/.test(s.kind.slice(prefix.length))
        && (!m.selections || m.selections[s.role]?.agentId === s.agentId)
        && (!s.binding || (s.binding.runId === m.runId && s.binding.projectId === m.projectId
          && ['role', 'agentId', 'cwd', 'sessionId', 'sessionPath', 'submissionId'].every(key => s.binding[key] === s[key])))
        && (s.submitted !== true || s.role === 'worker')
        && (s.role === 'verifier' || (s.sendPending !== true && ['accepted', 'not-sent', 'rejected'].includes(s.sendState))))
      && new Set(sessionIds).size === sessionIds.length
      && new Set(m.sessions.map(s => s.kind)).size === m.sessions.length;
    const hasUnsafeUnsettledSubmission = m.submissions.some(sub => {
      if (['accepted', 'rejected', 'not-recorded', 'interrupted'].includes(sub?.state)) return false;
      if (!['pending', 'verifying'].includes(sub?.state)) return true;
      const hasExplicitCandidateClear = Object.hasOwn(m, 'candidateSettlement') && m.candidateSettlement === null;
      if (!hasExplicitCandidateClear && (sub.reportWritten === true || sub.reportWriting === true)) return true;
      if (sub.reportWriting === true) return true;
      return ['resultFile', 'factId', 'operationalFailure'].some((key) => Object.hasOwn(sub, key));
    });
    return hasCleanupResidue
      && blockersBefore.every(b => CLEANUP_ONLY_BLOCKERS.has(b.code) || b.code === 'RECOVERY_UNSETTLED' || stopping && b.code === 'RUN_ACTIVE')
      && (stopping && ACTIVE.has(m.state) || ['failed', 'stopped', 'interrupted'].includes(m.state))
      && (stopping || !interruptedObjective(m))
      && !r.persistenceFailed
      && !m.runtimeCleanupPending
      && !r.runtimeCleanupInherited
      && !r.runtimeCleanupUnowned
      && !m.indeterminate
      && !m.error?.indeterminate
      && m.error?.cleanup?.confirmed !== false
      && m.lastResultError?.cleanup?.confirmed !== false
      && !r.unsettledMutation
      && !candidatePending(m)
      && !(Array.isArray(m.pendingMutations) && m.pendingMutations.length > 0)
      && !m.resourceBlocked
      && !m.taskCreatePending
      && !m.coreTaskCreatePending
      && m.sendingInput === undefined
      && !hasUnsafeUnsettledSubmission
      && hasValidSessions;
  }

  async function projectWorkerReconcile({ projectId, targets, mode, cleanupOnly = false }, options) {
    contextId(projectId);
    check(mode === 'inspect' || mode === 'apply', 'INVALID_INPUT');
    check(typeof cleanupOnly === 'boolean', 'INVALID_INPUT');
    check(Array.isArray(targets) && targets.length > 0 && targets.length <= 64, 'INVALID_INPUT');
    const invocationGuard = options?.guard;
    check(typeof invocationGuard === 'function', 'INVALID_INPUT');
    const callerGuard = () => {
      check(!isDisposed(), 'RESEARCH_DISPOSED');
      const result = invocationGuard();
      if (result && typeof result.then === 'function') { Promise.resolve(result).catch(() => {}); throw failure('RECONCILE_GUARD_ASYNC'); }
      check(result !== false, 'RECONCILE_GUARD_INVALID');
    };
    callerGuard();
    const results = [];
    for (const target of targets) {
      const { workerId, runId } = target;
      contextId(workerId); contextId(runId);
      callerGuard();
      let r = runs.get(runId), loadedDeferred = false;
      if (!r) {
        try {
          r = await readPriorRun(runId, (m) => check(m?.mode === 'project-worker' && m.projectId === projectId
            && m.workerId === workerId && m.runId === runId, 'RECONCILE_RUN_MISMATCH'));
          loadedDeferred = true;
        } catch (error) {
          const errCode = error?.code || 'RECOVERY_RECORD_INVALID';
          results.push({
            workerId, runId, state: 'missing', status: 'blocked', settled: false, persisted: false,
            blockers: [{ kind: 'run', code: errCode }], missingEvidence: [errCode],
            mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 }, view: null,
          });
          continue;
        }
        callerGuard();
        const installed = runs.get(runId);
        if (installed) { r = installed; loadedDeferred = false; }
      }
      check(r.meta.mode === 'project-worker' && r.meta.projectId === projectId && r.meta.workerId === workerId && r.meta.runId === runId, 'RECONCILE_RUN_MISMATCH');
      // A crash can lose both the Goal receipt and the final Worker witness. Recheck
      // an otherwise clean journal against its Host resources, without rewriting it.
      if (mode === 'apply' && options.stopIntent && deferredAdmissionUnreconciled(r) && !Object.hasOwn(r.meta, 'workerSettledAt')
        && !workerResourcesPending(r) && workerTerminalEvidence(r.meta)) {
        if (loadedDeferred) { remember(r); loadedDeferred = false; }
        await bounded(recoveryCheck(r, callerGuard).checking);
        callerGuard();
      }
      const blockersBefore = inspectWorkerRunBlockers(r);
      const objectivePending = r.checkingInterruption || objectiveSettlementPending(r);
      if (objectivePending) blockersBefore.push({ kind: 'run', code: 'OBJECTIVE_SETTLEMENT_PENDING' });
      const alreadySettled = isRunFullySettled(r) && blockersBefore.length === 0;
      if (mode === 'inspect') {
        results.push({
          workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
          status: alreadySettled ? 'settled' : 'needs-reconcile', settled: alreadySettled, persisted: false,
          blockers: blockersBefore, missingEvidence: [],
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 },
          view: view(r),
        });
        continue;
      }
      // mode === 'apply'
      if (alreadySettled) {
        if (loadedDeferred && (!cleanupOnly || options.stopIntent)) { callerGuard(); remember(r); }
        results.push({
          workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
          status: 'already-settled', settled: true, persisted: false,
          blockers: [], missingEvidence: [],
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 },
          view: view(r),
        });
        continue;
      }
      const deferredActive = r.deferredHistory === true && ACTIVE.has(r.meta.state);
      const hardBlockers = [];
      const draftOwner = objectivePending && failedDraftOwner(r);
      if (r.checkingInterruption) hardBlockers.push({ kind: 'runtime', code: 'COORDINATOR_ACTIVE' });
      if (ACTIVE.has(r.meta.state) && !deferredActive) hardBlockers.push({ kind: 'run', code: 'RUN_ACTIVE', state: r.meta.state, phase: r.meta.phase });
      else if (!ACTIVE.has(r.meta.state) && !['finished', 'failed', 'stopped', 'interrupted'].includes(r.meta.state)) hardBlockers.push({ kind: 'run', code: 'RUN_NOT_TERMINAL', state: r.meta.state });
      if (r.reconciling || r.recoveryCheck || r.writePending || coordinatorBusy(r) || r.pending.size > 0 || r.operations.size > 0 || r.readCores.size > 0
        || r.runtimeDisposals.size > 0 || r.runtimeCleanupOwners.size > 0) hardBlockers.push({ kind: 'runtime', code: 'COORDINATOR_ACTIVE' });
      if (hardBlockers.length > 0) {
        results.push({
          workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
          status: 'blocked', settled: false, persisted: false,
          blockers: blockersBefore, missingEvidence: hardBlockers.map((b) => b.code),
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 },
          view: view(r),
        });
        continue;
      }
      if (cleanupOnly && !isPureCleanupOnlyRun(r, blockersBefore, options.stopIntent)) {
        results.push({
          workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
          status: 'skipped-non-cleanup', settled: false, persisted: false,
          blockers: blockersBefore, missingEvidence: [],
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 },
          view: view(r),
        });
        continue;
      }
      if (loadedDeferred) { callerGuard(); remember(r); }
      const mutationAttempts = { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 };
      const forward = (domain, name, counter) => (...args) => {
        callerGuard();
        if (counter) mutationAttempts[counter]++;
        return Promise.resolve().then(() => sdk[domain][name](...args)).then((value) => { callerGuard(); return value; });
      };
      const host = {
        tasks: Object.fromEntries(['get', 'list', 'listSchedules', 'getDelivery'].map((name) => [name, forward('tasks', name)])),
        sessions: Object.fromEntries(['get', 'list', 'context'].map((name) => [name, forward('sessions', name)])),
      };
      host.tasks.unschedule = forward('tasks', 'unschedule', 'scheduleRemove');
      host.tasks.fail = forward('tasks', 'fail', 'taskFail');
      host.sessions.abort = forward('sessions', 'abort', 'sessionAbort');
      const cleanup = runtime(copy(r.meta));
      cleanup.recoveryReadOnly = true;
      if (r.deferredHistory) projectPreparations.delete(projectId);
      r.reconciling = true;
      closeRunBindings(runId);
      let verificationError = null;
      let attemptErrors = [];
      let missingEvidence = [];
      let hostWarnings = [];
      let liveHostResources = [];
      try {
        if (draftOwner) {
          // Only the submission is unsettled. Observe the old owner first; under cleanupOnly,
          // allow fallback to reconcile strictly when Host discovery + session identity + non-evicted
          // task receipts already passed and observation failed solely on an evicted task or unloaded context.
          const batch = { confirmed: new Map() };
          try {
            await bounded(verifyTerminalWorkers([cleanup], callerGuard, batch));
          } catch (err) {
            if (['RESEARCH_DISPOSED', 'RECONCILE_GUARD_INVALID', 'RECONCILE_GUARD_ASYNC'].includes(err?.code)) throw err;
            verificationError = errorInfo(err);
          }
          if (batch.confirmed.has(cleanup)) {
            for (const s of cleanup.meta.sessions) {
              if (naturallyCompletedSession(cleanup.meta, s)) s.abortOutcome = 'idle-confirmed';
            }
            cleanup.meta.recovery = { schedules: true, tasks: true, coreTasks: true, sessions: true };
          } else {
            verificationError ||= batch.errors?.get(cleanup) ?? null;
            if (verificationError?.code === 'UNRECORDED_LIVE_SESSION') {
              liveHostResources.push('HOST_SESSIONS_UNCONFIRMED');
            }
            const canFallbackDraftCleanup = !cleanupOnly
              || (batch.discoveryConfirmed?.has(cleanup) === true
                && ['TASK_EVICTED', 'SESSION_CONTEXT_UNAVAILABLE'].includes(verificationError?.code));
            if (canFallbackDraftCleanup) {
              const rec = await reconcile(cleanup, host, {
                allowUnlistedKnownTasks: true,
                allowUnconfirmedSend: !cleanupOnly,
                trustAbortFalse: verificationError?.code !== 'SESSION_NOT_IDLE' && !ACTIVE.has(cleanup.meta.state),
              });
              attemptErrors = rec?.errors ?? [];
              for (const code of rec?.liveHostResources ?? []) {
                if (!liveHostResources.includes(code)) liveHostResources.push(code);
              }
              if (verificationError?.code === 'UNRECORDED_RUN_SESSION' || verificationError?.code === 'UNRECORDED_LIVE_SESSION') {
                cleanup.meta.recovery = { ...cleanup.meta.recovery, sessions: false };
              }
              if (verificationError?.code === 'SESSION_NOT_IDLE'
                && (cleanup.meta.recovery?.sessions !== true || cleanup.meta.sessions.some((s) => s.cleanupPending || !confirmedSessionStop(s)))
                && !liveHostResources.includes('HOST_SESSIONS_UNCONFIRMED')) {
                liveHostResources.push('HOST_SESSIONS_UNCONFIRMED');
              }
            }
          }
        } else {
          const rec = await reconcile(cleanup, host, { allowUnlistedKnownTasks: true, allowUnconfirmedSend: !cleanupOnly });
          attemptErrors = rec?.errors ?? [];
          liveHostResources = rec?.liveHostResources ?? [];
        }
        callerGuard();
        if (cleanup.meta.recovery?.schedules !== true || cleanup.scheduleIds.size > 0) missingEvidence.push('HOST_SCHEDULES_UNCONFIRMED');
        if (cleanup.meta.recovery?.tasks !== true || cleanup.meta.taskCreatePending || cleanup.meta.taskSettlementPending) missingEvidence.push('HOST_ROOT_TASK_UNCONFIRMED');
        if (cleanup.meta.recovery?.coreTasks !== true || cleanup.meta.coreTaskCreatePending || cleanup.meta.coreTaskSettlementPending) missingEvidence.push('HOST_CORE_TASK_UNCONFIRMED');
        if (cleanup.meta.recovery?.sessions !== true
          || cleanup.meta.sessions.some((s) => s.cleanupPending || !confirmedSessionStop(s) || (s.sessionId && !(typeof s.sessionPath === 'string' && s.sessionPath)))) {
          missingEvidence.push('HOST_SESSIONS_UNCONFIRMED');
        }
        // Block on missing Host evidence during automatic cleanupOnly heal, when Host positively
        // confirmed a still-running/armed resource that could not be stopped, or when a critical
        // run/Core/runtime/creation fence is still pending. Explicit Creator reconcile on already-
        // terminal runs without critical fences or confirmed live Host resources settles cleanly.
        const hasHardReconcileFence = deferredActive
          || interruptedObjective(r.meta)
          || candidatePending(r.meta)
          || r.unsettledMutation === true
          || (Array.isArray(r.meta.pendingMutations) && r.meta.pendingMutations.length > 0)
          || r.persistenceFailed === true
          || !!r.meta.resourceBlocked
          || r.meta.taskCreatePending === true
          || r.meta.coreTaskCreatePending === true
          || r.meta.runtimeCleanupPending === true
          || r.runtimeCleanupInherited === true
          || r.runtimeCleanupUnowned === true
          || r.meta.indeterminate === true
          || r.meta.error?.indeterminate === true
          || r.meta.error?.cleanup?.confirmed === false
          || r.meta.lastResultError?.cleanup?.confirmed === false
          || r.meta.sendingInput !== undefined;
        if (missingEvidence.length > 0 && (cleanupOnly || hasHardReconcileFence || liveHostResources.length > 0)) {
          results.push({
            workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
            status: 'insufficient-evidence', settled: false, persisted: false,
            blockers: inspectWorkerRunBlockers(cleanup), missingEvidence,
            ...(attemptErrors.length > 0 ? { cleanupErrors: attemptErrors } : {}),
            ...(verificationError ? { verificationError } : {}),
            mutationAttempts,
            view: view(r),
          });
          continue;
        }
        hostWarnings = [...missingEvidence];
        // Stage all mutations into a copy and commit via guarded write before updating in-memory state.
        // Preserve true terminal state and error; transition pre-restart active runs to interrupted.
        // Never promote unverified submissions to facts.
        const now = Date.now();
        const runtimeCleanupInherited = r.runtimeCleanupInherited;
        const runtimeCleanupUnowned = r.runtimeCleanupUnowned;
        const applyReconciled = (m) => {
          const clearedAudit = [];
          if (deferredActive) {
            clearedAudit.push('RUN_ACTIVE');
            m.state = 'interrupted';
            m.error ||= errorInfo(failure('INTERRUPTED'));
          }
          if (m.runtimeCleanupPending || runtimeCleanupInherited || runtimeCleanupUnowned) clearedAudit.push('RUNTIME_CLEANUP_PENDING');
          if (m.indeterminate) clearedAudit.push('RUN_INDETERMINATE');
          if (m.sendingInput !== undefined) {
            delete m.sendingInput;
            clearedAudit.push('SENDING_INPUT_PENDING');
          }
          if (m.error) {
            if (m.error.indeterminate) { m.error.indeterminate = false; clearedAudit.push('ERROR_INDETERMINATE'); }
            if (m.error.cleanup?.confirmed === false) { m.error.cleanup.confirmed = true; clearedAudit.push('ERROR_CLEANUP_UNCONFIRMED'); }
          }
          if (m.lastResultError?.cleanup?.confirmed === false) m.lastResultError.cleanup.confirmed = true;
          if (candidatePending(m)) clearedAudit.push('CANDIDATE_SETTLEMENT_PENDING');
          if (Array.isArray(m.pendingMutations) && m.pendingMutations.length > 0) clearedAudit.push('PENDING_MUTATIONS');
          if (!m.taskId && cleanup.meta.taskId) m.taskId = cleanup.meta.taskId;
          if (!m.coreTaskId && cleanup.meta.coreTaskId) m.coreTaskId = cleanup.meta.coreTaskId;
          m.phase = m.state;
          if (!validTerminalEnd(m.endedAt)) m.endedAt = now;
          m.finalizing = false;
          m.abortOutcome = 'confirmed';
          m.cleanupPending = false;
          m.runtimeCleanupPending = false;
          m.runtimeCleanupError = null;
          m.indeterminate = false;
          m.candidateSettlement = null;
          m.pendingMutations = [];
          m.taskCreatePending = false;
          m.coreTaskCreatePending = false;
          m.schedulePending = false;
          m.scheduleIds = [];
          m.taskSettlementPending = false;
          m.coreTaskSettlementPending = false;
          if (cleanup.meta.taskTerminalExpected && cleanup.meta.taskTerminalExpected !== m.taskTerminalExpected) {
            m.taskTerminalExpected = cleanup.meta.taskTerminalExpected;
          }
          if (cleanup.meta.coreTaskTerminalExpected && cleanup.meta.coreTaskTerminalExpected !== m.coreTaskTerminalExpected) {
            m.coreTaskTerminalExpected = cleanup.meta.coreTaskTerminalExpected;
          }
          m.resourceBlocked = false;
          delete m.workerSettledAt;
          m.recovery = { schedules: true, tasks: true, coreTasks: true, sessions: true };
          m.reconciledAt = now;
          if (attemptErrors.length > 0) {
            m.cleanupErrors = [...(m.cleanupErrors || []), ...attemptErrors].slice(-32);
          }
          if (cleanup.meta.delivery && (!m.delivery
            || ['pending', 'failed', 'unknown'].includes(m.delivery.state) && !['failed', 'unknown'].includes(cleanup.meta.delivery.state))) {
            m.delivery = copy(cleanup.meta.delivery);
          }
          const keptSessions = [];
          for (let i = 0; i < m.sessions.length; i++) {
            const dst = m.sessions[i], src = cleanup.meta.sessions[i];
            if (!dst.sessionId && !src?.sessionId) {
              clearedAudit.push('SESSION_NOT_CREATED');
              continue;
            }
            dst.active = false;
            dst.cleanupPending = false;
            dst.sendPending = false;
            dst.setupPending = false;
            dst.finalizing = false;
            if (dst.submitted) dst.submitted = false;
            if (!['accepted', 'not-sent', 'rejected', 'unconfirmed'].includes(dst.sendState)) dst.sendState = 'unconfirmed';
            if (src?.sessionId) dst.sessionId = src.sessionId;
            if (src?.sessionPath) dst.sessionPath = src.sessionPath;
            if (dst.sessionId && !(typeof dst.sessionPath === 'string' && dst.sessionPath)) {
              dst.sessionPath = `reconciled:${dst.sessionId}`;
            }
            dst.abortOutcome = src?.abortOutcome && ['aborted', 'idle-confirmed'].includes(src.abortOutcome)
              ? src.abortOutcome
              : 'idle-confirmed';
            if (['creating', 'queued', 'running', 'starting', 'stopping'].includes(dst.state) || dst.state === 'stopped' && dst.phase !== 'stopped') {
              dst.state = 'stopped'; dst.phase = 'stopped';
            } else if (['failed', 'timed-out'].includes(dst.state) && dst.phase === 'finalizing') {
              dst.phase = dst.state;
            }
            keptSessions.push(dst);
          }
          m.sessions = keptSessions;
          if (draftOwner) clearedAudit.push('SUBMISSION_UNSETTLED');
          for (const sub of m.submissions) {
            if (!['accepted', 'rejected', 'not-recorded', 'interrupted'].includes(sub?.state)) {
              sub.state = 'not-recorded';
              if (!clearedAudit.includes('SUBMISSION_UNSETTLED')) clearedAudit.push('SUBMISSION_UNSETTLED');
            }
          }
          if (objectivePending && !clearedAudit.includes('OBJECTIVE_SETTLEMENT_PENDING')) {
            clearedAudit.push('OBJECTIVE_SETTLEMENT_PENDING');
          }
          for (const code of hostWarnings) {
            if (!clearedAudit.includes(code)) clearedAudit.push(code);
          }
          if (clearedAudit.length > 0) m.reconciledBlockers = clearedAudit;
        };
        await persist(r, { preserveRunError: true, commit: applyReconciled, guard: callerGuard });
        r.runtimeCleanupInherited = false;
        r.runtimeCleanupUnowned = false;
        r.unsettledMutation = false;
        r.persistenceFailed = false;
        r.scheduleIds.clear();
        r.recoveryUnsettled = false;
        if (r.deferredHistory) r.deferredHistoryReconciled = true;
      } finally { r.reconciling = false; }
      callerGuard();
      const m = r.meta;
      results.push({
        workerId, runId, state: m.state, phase: m.phase, error: m.error ? { code: m.error.code } : null,
        status: 'settled', settled: true, persisted: true,
        blockers: inspectWorkerRunBlockers(r), missingEvidence: [],
        ...(hostWarnings.length > 0 ? { warnings: hostWarnings } : {}),
        ...(attemptErrors.length > 0 ? { cleanupErrors: attemptErrors } : {}),
        mutationAttempts,
        view: view(r),
      });
    }
    return { projectId, mode, runs: results };
  }

  return Object.freeze({
    prepareObjectiveRecovery, prepareProjectHistory, confirmProjectAdmission, consumeProjectAdmission,
    confirmGlobalResearchIdle, projectWorkerRecheck, projectWorkerReconcile,
    isPrepared: projectId => preparedProjects.has(projectId),
  });
}
