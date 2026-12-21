import { ACTIVE, assertWorkerAdmission, bounded, canonical, check, cleanWorkerTerminal, coordinatorBusy, copy, encoded, errorInfo,
  failure, pathOf, priorJournalReadSettled, priorJournalSettled, reconciledSessionStop, runtime, unregisteredTail, workerResourcesPending } from './primitives.mjs';

// A Host shutdown ends an attempt, not the Objective reservation. An explicit
// withdrawal/Goal stop is different, even when shutdown races the last write.
export function interruptedObjective(m) {
  return !!m.privateAssignment?.objectiveId && !m.stopRequested && (ACTIVE.has(m.state)
    || m.state === 'interrupted' || m.state === 'stopped' && m.error?.code === 'DISPOSED');
}

export function uncertainObjective(m) {
  return m.sendingInput !== undefined || m.candidateSettlement !== null || m.pendingMutations.length > 0
    || m.indeterminate || m.runtimeCleanupPending || m.error?.indeterminate || m.error?.cleanup?.confirmed === false
    || m.submissions.some(sub => !['accepted', 'rejected', 'not-recorded', 'interrupted'].includes(sub?.state))
    || m.sessions.some(s => s.submitted || s.sendPending || s.sendState === 'unconfirmed' && !reconciledSessionStop(m, s));
}

// Explicit reconciliation only. A failure between saving the draft and opening
// its review leaves two linked marks. Neither is a reason to replay the proof.
export function failedDraftOwner(r) {
  const m = r.meta;
  if (m.state !== 'failed' || !m.privateAssignment?.objectiveId || m.candidateSettlement !== null
    || !priorJournalReadSettled(m) || workerResourcesPending(r) || r.checkingInterruption) return null;
  const sub = unregisteredTail(r);
  if (sub?.state !== 'pending' || sub.assignmentVersion !== m.assignmentVersion
    || sub.reportFile || sub.reportWriting || sub.reportWritten
    || m.sessions.some(s => s.role === 'verifier' && s.submissionId === sub.submissionId)) return null;
  const owner = m.sessions.find(s => s.sessionId === sub.workerSessionId);
  if (owner?.role !== 'worker' || owner.submitted !== true || owner.agentId !== sub.workerAgentId) return null;
  const rest = { ...m, submissions: m.submissions.slice(0, -1),
    sessions: m.sessions.map(s => s === owner ? { ...s, submitted: false } : s) };
  return uncertainObjective(rest) ? null : owner;
}

export async function confirmInterruption(r, lease, { store, guard, verifyTerminalWorkers }) {
  const m = r.meta, a = m.privateAssignment;
  const recheck = () => {
    assertWorkerAdmission(guard);
    check(r.meta === m && !r.reconciling && !coordinatorBusy(r) && !workerResourcesPending(r)
      && !uncertainObjective(m), 'PROJECT_HISTORY_UNCONFIRMED');
  };
  recheck();
  check(a.kind === 'goal' && !m.refinementScope && m.stopRequested === false && !a.stopping
    && ['id', 'person', 'attempt', 'projectId', 'objectiveId', 'version', 'membership', 'cost', 'root', 'taskSha',
      'sha256', 'profileRevision', 'romanName', 'guidance'].every(k => a[k] === lease[k])
    && m.owner?.sessionId === a.actor && m.owner.sessionPath && m.taskId && m.coreTaskId
    && (m.state === 'running' || cleanWorkerTerminal(m))
    && !m.resourceBlocked && !m.finalizing && !m.cleanupPending && !m.cleanupErrors.length
    && !m.taskCreatePending && !m.schedulePending && !m.coreTaskCreatePending && !m.taskSettlementPending
    && (!m.reconciledBlockers || m.reconciledBlockers.every(k => k === 'RUN_ACTIVE'))
    && (m.standbyReason === null || typeof m.standbyReason === 'string' && m.standbyReason.trim())
    && Array.isArray(m.inbox) && new Set(m.inbox).size === m.inbox.length
    && m.inbox.every(id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    && (m.sessions.some(s => s.role === 'worker') || m.replacesRunId && m.standbyReason)
    && m.sessions.every((s, i) => s.sessionId && s.sessionPath && !s.cleanupPending && !s.setupPending && !s.finalizing
      && s.sendPending === false && s.sendState === 'accepted' && s.kind === `math-research:${m.runId}:${i}`), 'PROJECT_HISTORY_UNCONFIRMED');
  // Observation only: never turn a live, missing, or cancelled root into a
  // failed task in order to obtain a restart permit.
  const proof = copy(m);
  if (m.state !== 'stopped') {
    check(['setup', 'working', 'retrying', 'queued', 'standby', 'interrupted'].includes(m.phase)
      && (!m.error || m.error.code === 'INTERRUPTED'), 'PROJECT_HISTORY_UNCONFIRMED');
    proof.taskTerminalExpected = proof.coreTaskTerminalExpected = 'failed';
  } else check(['canceled', 'aborted', 'failed'].includes(m.taskTerminalExpected)
    && ['canceled', 'aborted', 'failed'].includes(m.coreTaskTerminalExpected), 'PROJECT_HISTORY_UNCONFIRMED');
  const candidate = runtime(proof), batch = { confirmed: new Map() };
  await bounded(verifyTerminalWorkers([candidate], recheck, batch));
  check(batch.confirmed.has(candidate) && canonical(await store.readJson(pathOf(r))) === canonical(m), 'PROJECT_HISTORY_UNCONFIRMED');
  recheck();
  if (ACTIVE.has(m.state)) {
    const at = Date.now();
    Object.assign(proof, { state: 'interrupted', phase: 'interrupted', endedAt: at, reconciledAt: at,
      error: errorInfo(failure('INTERRUPTED')), abortOutcome: 'confirmed', taskSettlementPending: false,
      coreTaskSettlementPending: false, recovery: { schedules: true, tasks: true, coreTasks: true, sessions: true } });
    for (const entry of proof.sessions) Object.assign(entry, { active: false, cleanupPending: false, abortOutcome: 'idle-confirmed' });
    check(priorJournalSettled(proof), 'PROJECT_HISTORY_UNCONFIRMED');
    await store.writeGuarded(pathOf(r), encoded(proof), { guard: recheck });
    Object.assign(m, proof);
  }
  recheck();
  r.recoveryUnsettled = false;
  r.deferredHistoryReconciled = true;
}
