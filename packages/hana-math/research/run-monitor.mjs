import { createHash } from 'node:crypto';
import { contextId } from '../context-service.mjs';
import {
  MAX_DASHBOARD_HISTORY,
  MAX_DASHBOARD_SCAN,
  dashboardWriteNonce,
  copy,
  check,
  candidatePending,
  candidateProjection,
  coordinatorBusy,
  deadline,
  workerBusy,
  cleanWorkerTerminal,
  dashboardRecoveryUnsettled,
} from './primitives.mjs';

export function createRunMonitor({ runs, projectWorker, isDisposed, isPrepared }) {
  const projectDashboardWrites = new Map();
  const dashboardTerminalObservers = new Set(), workerSettlementObservers = new Set(), workerEventObservers = new Set();

  // Start before the durable intent. An unresolved write cannot establish a
  // clean dashboard boundary even after the last concurrent writer returns.
  function beginSharedWrite(projectId) {
    let writes = projectDashboardWrites.get(projectId);
    if (!writes) projectDashboardWrites.set(projectId, writes = { pending: 0, endedAt: 0, unconfirmed: false });
    writes.pending++;
    return unconfirmed => {
      writes.endedAt = Math.max(writes.endedAt, Date.now());
      if (unconfirmed) writes.unconfirmed = true;
      writes.pending--;
    };
  }

  function projectDashboardHistorySeal(projectId, expectedRunIds) {
    // Even empty history needs a prepared project and its exact run membership.
    if (!Array.isArray(expectedRunIds) || runs.size > MAX_DASHBOARD_SCAN) return null;
    const writes = projectDashboardWriteState(projectId);
    if (!writes || writes.pending) return null;
    const rows = [];
    for (const r of runs.values()) {
      const m = r.meta;
      if (m.projectId !== projectId) continue;
      if (m.mode !== 'project-worker' || rows.length >= MAX_DASHBOARD_HISTORY || !cleanWorkerTerminal(m)
        || coordinatorBusy(r) || r.persistenceFailed || dashboardRecoveryUnsettled(r) || r.recoveryCheck || r.unsettledMutation) return null;
      const nonce = Object.hasOwn(m, 'dashboardSharedWriteNonce') ? m.dashboardSharedWriteNonce : null;
      if (nonce !== null && (typeof nonce !== 'string' || !dashboardWriteNonce.test(nonce))) return null;
      rows.push([m.runId, nonce]);
    }
    rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    if (expectedRunIds.length !== rows.length) return null;
    const expected = new Set(expectedRunIds);
    if (!rows.every(([id]) => expected.has(id))) return null;
    return createHash('sha256').update(JSON.stringify(['dashboard-worker-history-v1', projectId, rows])).digest('hex');
  }

  function projectDashboardWriteState(projectId) {
    if (isDisposed() || !isPrepared(projectId)) return null;
    try { contextId(projectId); } catch { return null; }
    const writes = projectDashboardWrites.get(projectId);
    if (writes?.unconfirmed) return null;
    // A restored uncertain writer has no in-process completion witness.
    for (const r of runs.values()) {
      const m = r.meta;
      if (r.deferredHistory && m.mode === 'project-worker' && m.projectId === projectId
        && (dashboardRecoveryUnsettled(r) || candidatePending(m) || m.indeterminate || m.pendingMutations.length)) return null;
    }
    return Object.freeze({ pending: (writes?.pending ?? 0) > 0, endedAt: writes?.endedAt ?? 0 });
  }

  function notifyWorkerEvent(event) {
    if (isDisposed() || !event || typeof event.projectId !== 'string') return;
    notify(workerEventObservers, copy(event));
  }

  function subscribe(observers, fn) {
    check(typeof fn === 'function', 'INVALID_OBSERVER');
    const subscription = { fn };
    if (!isDisposed()) observers.add(subscription);
    return () => { observers.delete(subscription); };
  }

  function notify(observers, payload) {
    // Snapshot subscriptions on the edge, with no replay; unsubscribe/dispose
    // still wins before dispatch. Neither throws nor async observers join cleanup.
    for (const subscription of observers) setImmediate(() => {
      if (!observers.has(subscription)) return;
      const { fn } = subscription;
      try { Promise.resolve(fn(payload)).catch(() => {}); } catch { /* advisory */ }
    });
  }

  function notifyIfSettled(r) {
    if (coordinatorBusy(r)) return;
    const m = r.meta;
    if (isDisposed() || r.deferredHistory || m.mode !== 'project-worker' || !cleanWorkerTerminal(m)) return;
    // The last of finishing, pipelinePending and admissionPending can own this
    // edge. A finished root-task receipt alone cannot notify while any is held.
    if (r.monitorEndedAt !== undefined && !r.dashboardTerminalNotified
      && projectWorkerMonitor(m.projectId, m.workerId, m.runId).terminal) {
      r.dashboardTerminalNotified = true;
      notify(dashboardTerminalObservers, m.projectId);
    }
    // Keep the finished-run event distinct. Settlement wakes Goal cleanup and
    // also lets Project check the narrow graceful-round monitor receipt.
    if (!r.workerSettlementNotified && !workerBusy(r) && !r.persistenceFailed && !r.unsettledMutation) {
      r.workerSettlementNotified = true;
      notify(workerSettlementObservers, m.projectId);
    }
    if (m.refinementScope && !r.workerExitNotified && !m.stopRequested
      && ['finished', 'failed'].includes(m.state) && !workerBusy(r)) {
      r.workerExitNotified = true;
      notifyWorkerEvent({
        kind: 'worker_exited', state: m.state, at: Date.now(),
        projectId: m.projectId, workerId: m.workerId, runId: m.runId,
        refinementBranchId: m.refinementScope.branchId, refinementTaskId: m.refinementScope.taskId,
      });
    }
  }

  function inGracefulRound(r, scope) {
    const m = r.meta;
    if (isDisposed() || r.deferredHistory || r.recoveryUnsettled || r.recoveryCheck || r.persistenceFailed || r.finishing
      || !r.pipelinePending || m.state !== 'running' || !['working', 'verifying', 'submitting'].includes(m.phase)
      || m.error || m.resourceBlocked || m.cleanupPending !== false || m.runtimeCleanupPending !== false
      || m.indeterminate !== false || m.finalizing !== false || !scope || r.roundScope !== scope
      || scope.monitorWorking !== true || scope.expired || scope.controller.signal.aborted
      || r.controller.signal.aborted || Date.now() >= deadline(r)) return false;
    if (!r.unsettledMutation && !candidatePending(m)) return true;
    // Submission intentionally fences mutations until readback. An intent
    // still owned by this live round isn't unknown, but never relax it here.
    const owner = r.candidateOwner;
    return m.phase === 'submitting' && r.unsettledMutation === true && owner?.r === r && owner.scope === scope
      && owner.controller === r.controller && owner.roundController === scope.controller && owner.job === scope.job
      && owner.round === m.round && owner.marker === m.candidateSettlement
      && candidateProjection(m)?.valid === true;
  }

  function cleanGracefulStop(r) {
    const m = r.meta;
    return !isDisposed() && !r.deferredHistory && !r.persistenceFailed && !r.unsettledMutation && r.coreDisposed && cleanWorkerTerminal(m)
      && m.state === 'stopped' && m.phase === 'stopped' && m.stopRequested === true && !m.error && !m.cleanupErrors.length
      && m.abortOutcome === 'confirmed' && m.taskSettlementPending === false && ['canceled', 'failed'].includes(m.taskTerminalExpected)
      && ['canceled', 'failed'].includes(m.coreTaskTerminalExpected) && m.lastRoundOutcome?.round === r.gracefulRound?.round
      && m.lastRoundOutcome?.code === 0 && !m.lastRoundOutcome.error;
  }

  // A scalar monitor observation, not a run read or a recovery command.
  function projectWorkerMonitor(projectId, workerId, runId) {
    const unknown = { state: 'unknown' };
    if (isDisposed()) return unknown;
    contextId(workerId);
    const r = projectWorker(projectId, runId), m = r.meta;
    if (m.workerId !== workerId || m.runId !== runId || r.persistenceFailed || dashboardRecoveryUnsettled(r) || r.recoveryCheck) return unknown;
    if (cleanWorkerTerminal(m) && !coordinatorBusy(r)) {
      const gracefulRound = r.gracefulRoundEndedAt !== undefined && cleanGracefulStop(r);
      if (r.deferredHistory || !gracefulRound && (m.state !== 'finished' || m.stopRequested === true)) return { state: 'idle' };
      const startedAt = r.monitorStartedAt, endedAt = gracefulRound ? r.gracefulRoundEndedAt : r.monitorEndedAt;
      return !m.error && !r.unsettledMutation && Number.isSafeInteger(startedAt) && startedAt > 0
        && Number.isSafeInteger(endedAt) && endedAt >= startedAt && endedAt === m.endedAt
        ? { state: 'idle', terminal: { runId, startedAt, endedAt }, ...(gracefulRound ? { gracefulRound: true } : {}) }
        : { state: 'idle', snapshotUnconfirmed: true };
    }
    if (m.stopRequested === true && r.gracefulRound?.round === m.round && inGracefulRound(r, r.gracefulRound?.scope))
      return { state: 'active', gracefulRound: true };
    if (r.deferredHistory || r.controller.signal.aborted || r.unsettledMutation || m.resourceBlocked
      || m.cleanupPending !== false || m.runtimeCleanupPending !== false || m.indeterminate !== false || m.finalizing !== false) return unknown;
    if (m.stopRequested === true) return { state: 'idle', snapshotUnconfirmed: true };
    if (m.state === 'queued' || m.state === 'running' && m.phase === 'setup') return { state: 'idle', snapshotUnconfirmed: true };
    if (m.state !== 'running' || !r.pipelinePending || m.error
      || !['working', 'verifying', 'submitting', 'between-rounds', 'standby', 'retrying'].includes(m.phase)) return unknown;
    return { state: 'active' };
  }

  function clearOnDispose() {
    dashboardTerminalObservers.clear();
    workerSettlementObservers.clear();
    workerEventObservers.clear();
  }

  return Object.freeze({
    beginSharedWrite, projectDashboardHistorySeal, projectDashboardWriteState,
    inGracefulRound, cleanGracefulStop, projectWorkerMonitor, notifyWorkerEvent, notifyIfSettled, clearOnDispose,
    subscribeProjectDashboardTerminal: fn => subscribe(dashboardTerminalObservers, fn),
    subscribeProjectWorkerSettlement: fn => subscribe(workerSettlementObservers, fn),
    subscribeProjectWorkerEvents: fn => subscribe(workerEventObservers, fn),
  });
}
