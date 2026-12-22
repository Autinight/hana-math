import { createHash } from 'node:crypto';
import { assignmentMatchesRun, hasValidRunIdentity, runResearcherName } from '../project-workers.mjs';
import { readResearchExecutionPolicy } from '../worker-policy.mjs';
import { submissionProjection } from '../submission-diagnostics.mjs';
import { workerFailures } from './worker-failures.mjs';
import { confirmInterruption, failedDraftOwner, interruptedObjective, uncertainObjective } from './objective-recovery.mjs';
import { confirmResearchSessionStop, verifyResearchSessionIdle, researchSessionDiagnostics } from '../research-sessions.mjs';
import { contextId } from '../context-service.mjs';
import { assertResearchOwner } from '../research-bindings.mjs';
import { resourceBlockedFlag } from '../worker-stop-reconciliation.mjs';
import { validTerminalEnd } from '../terminal-dashboard-read.mjs';
import { readPriorAdmissionScope } from '../research-prior-scope.mjs';
import {
  HANDLER,
  ROLES,
  CORE_TASK_KIND,
  TASK_TERMINAL,
  CONTROL_MS,
  CLEANUP_BOUNDED_MS,
  taskIdValid,
  BASE,
  MAX_DASHBOARD_HISTORY,
  MAX_DASHBOARD_SCAN,
  dashboardWriteNonce,
  ACTIVE,
  FID,
  copy,
  object,
  failure,
  check,
  fields,
  coreTaskReceipt,
  rootTaskReceipt,
  encoded,
  canonical,
  resultCleanupInfo,
  errorInfo,
  taskFailure,
  bounded,
  ok,
  candidatePending,
  candidateProjection,
  workerKey,
  pathOf,
  runtime,
  coordinatorBusy,
  deadline,
  diagnosticCode,
  validateRecoveryRuntime,
  assertWorkerAdmission,
  workerBusy,
  cleanWorkerTerminal,
  confirmedSessionStop,
  naturallyCompletedSession,
  priorJournalSettled,
  priorJournalReadSettled,
  workerResourcesPending,
  terminalWorkerMeta,
  workerSubmissions,
  deferredAdmissionUnreconciled,
  workerSettlementPending,
  workerTerminalEvidence,
  workerSettlementRecorded,
  dashboardRecoveryUnsettled,
  deferredWorkerReady,
  isRunFullySettled,
  inspectWorkerRunBlockers,
} from './primitives.mjs';

// A Host code can look like an internal control signal. Only promote known
// session failures, never an arbitrary code from the SDK or a saved journal.
const sessionFailures = {
  'model-catalog': ['MODEL_CATALOG_INVALID', 'INVALID_MODEL_CATALOG', 'MODEL_NOT_AVAILABLE', 'INVALID_THINKING_LEVEL'],
  'tool-catalog': ['TOOL_NOT_AVAILABLE'],
  'session-create': ['SESSION_BINDING_MISMATCH', 'SESSION_MODEL_MISMATCH', 'SESSION_THINKING_LEVEL_MISMATCH', 'SESSION_KIND_MISMATCH'],
  binding: ['BINDING_FAILED', 'BINDING_INVALID', 'BINDING_CONFLICT'],
  'tool-selection': ['TOOL_SELECTION_UNCONFIRMED'],
  subscribe: ['SUBSCRIPTION_INVALID'],
  send: ['TOOL_SELECTION_UNCONFIRMED', 'POOL_INSTANCE_UNCONFIRMED', 'POOL_HOST_UNCONFIRMED', 'POOL_ASSIGNMENT_INVALID',
    'POOL_ASSIGNMENT_STALE', 'SESSION_INFO_INVALID', 'OWNER_UNCONFIRMED', 'SEND_NOT_ACCEPTED', 'SESSION_SEND_COMPLETION_FAILED'],
  'awaiting-agent-end': ['SESSION_SEND_COMPLETION_FAILED', 'FINAL_ASSISTANT_MISSING', 'MODEL_TURN_FAILED'],
};
const hostFailures = new Set(['APP_HOST_ERROR', 'HOST_OPERATION_FAILED', 'APP_CAPABILITY_DENIED', 'APP_SDK_HOST_UNSUPPORTED', 'RPC_TIMEOUT']);

function objectiveSessionFailure(m, entry, snapshot = entry) {
  if (!m.privateAssignment?.objectiveId || entry?.role !== 'worker' || snapshot.state !== 'failed'
    || entry.kind !== `math-research:${m.runId}:${m.sessions.indexOf(entry)}` || entry.assignmentVersion !== m.assignmentVersion
    || !entry.agentId || entry.agentId !== m.selections?.worker?.agentId) return null;
  const { error: code, failurePhase, sendState, sessionInfoReason } = researchSessionDiagnostics(snapshot);
  if (!sendState || !Object.hasOwn(sessionFailures, failurePhase)
    || !(sessionFailures[failurePhase].includes(code) || hostFailures.has(code))) return null;
  const binding = entry.binding;
  if (binding) {
    if (binding.runId !== m.runId || binding.objectiveId !== m.privateAssignment.objectiveId
      || !['role', 'agentId', 'sessionId', 'sessionPath', 'assignmentVersion'].every(key => binding[key] === entry[key])) return null;
  } else if (!['model-catalog', 'tool-catalog', 'session-create', 'binding'].includes(failurePhase)) return null;
  return { code, failurePhase, sendState, ...(sessionInfoReason && { sessionInfoReason }) };
}

export function createResearchRunStore({
  sdk,
  store,
  deferHistoricalWork,
  onRecoveryProgress,
  isDisposed,
  closeRunBindings,
}) {
  const runs = new Map(), nonces = new Map(), recoveryErrors = [], unconfirmedWorkers = new Set();
  const projectDashboardWrites = new Map();
  // Project supplies its own current scope after authorization.
  const preparedProjects = new Set(), admittedProjects = new Map(), projectPreparations = new Map();
  let dashboardHistoryLoaded = false, dashboardHistoryUnattributed = false;
  let active = null, dataRootFailed = false;
  const dashboardTerminalObservers = new Set(), workerSettlementObservers = new Set(), workerEventObservers = new Set();

  function projectDashboardHistorySeal(projectId, expectedRunIds) {
    // Negative witness only. Empty history is valid only after recovery has
    // enumerated the journals. Project may also check its exact run membership.
    if (!(deferHistoricalWork ? preparedProjects.has(projectId) && expectedRunIds !== undefined : dashboardHistoryLoaded)
      || dashboardHistoryUnattributed || runs.size > MAX_DASHBOARD_SCAN
      || unconfirmedWorkers.size > MAX_DASHBOARD_SCAN) return null;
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
    if (expectedRunIds !== undefined) {
      if (!Array.isArray(expectedRunIds) || expectedRunIds.length !== rows.length) return null;
      const expected = new Set(expectedRunIds);
      if (!rows.every(([id]) => expected.has(id))) return null;
    }
    return createHash('sha256').update(JSON.stringify(['dashboard-worker-history-v1', projectId, rows])).digest('hex');
  }

  // Narrow observation for a different, explicitly followed project. This is
  // not a clean-history/idle receipt for this project and grants no reads of it.
  function projectDashboardHistoricalCleanup(projectId, expected) {
    if (isDisposed() || dataRootFailed || !dashboardHistoryLoaded || dashboardHistoryUnattributed
      || runs.size > MAX_DASHBOARD_SCAN || unconfirmedWorkers.size > MAX_DASHBOARD_SCAN
      || !(expected instanceof Map) || !expected.size || expected.size > MAX_DASHBOARD_HISTORY) return false;
    const writes = projectDashboardWrites.get(projectId);
    if (writes?.pending || writes?.unconfirmed) return false;
    for (const key of unconfirmedWorkers) if (key.startsWith(`${projectId}/`)) return false;
    let count = 0, cleanupUnknown = false;
    for (const r of runs.values()) {
      const m = r.meta;
      if (m.projectId !== projectId) continue;
      if (m.mode !== 'project-worker' || expected.get(m.runId) !== m.workerId || !r.dashboardRecoveredTerminal
        || !cleanWorkerTerminal(m) || coordinatorBusy(r) || r.recoveryCheck || r.persistenceFailed || r.unsettledMutation
        || r.pending.size || r.operations.size || r.readCores.size || r.runtimeDisposals.size || r.runtimeCleanupOwners.size) return false;
      count++;
      cleanupUnknown ||= r.recoveryUnsettled === true;
    }
    return count === expected.size && cleanupUnknown;
  }

  function projectDashboardWriteState(projectId) {
    if (isDisposed() || dataRootFailed || deferHistoricalWork && !preparedProjects.has(projectId)) return null;
    try { contextId(projectId); } catch { return null; }
    const writes = projectDashboardWrites.get(projectId);
    if (writes?.unconfirmed) return null;
    for (const key of unconfirmedWorkers) if (key.startsWith(`${projectId}/`)) return null;
    // A restored uncertain writer has no in-process completion witness.
    for (const r of runs.values()) {
      const m = r.meta;
      if (r.recovered && m.mode === 'project-worker' && m.projectId === projectId
        && (dashboardRecoveryUnsettled(r) || candidatePending(m) || m.indeterminate || m.pendingMutations.length)) return null;
    }
    return Object.freeze({ pending: (writes?.pending ?? 0) > 0, endedAt: writes?.endedAt ?? 0 });
  }

  function notifyWorkerEvent(event) {
    if (isDisposed() || !event || typeof event.projectId !== 'string') return;
    const payload = copy(event);
    for (const subscription of workerEventObservers) setImmediate(() => {
      if (!workerEventObservers.has(subscription)) return;
      const { fn } = subscription;
      try { Promise.resolve(fn(payload)).catch(() => {}); } catch { /* advisory */ }
    });
  }

  function subscribe(observers, fn) {
    check(typeof fn === 'function', 'INVALID_OBSERVER');
    const subscription = { fn };
    if (!isDisposed()) observers.add(subscription);
    return () => { observers.delete(subscription); };
  }

  function notifyProject(observers, projectId) {
    // Snapshot subscriptions on the edge, with no replay; unsubscribe/dispose
    // still wins before dispatch. Neither throws nor async observers join cleanup.
    for (const subscription of observers) setImmediate(() => {
      if (!observers.has(subscription)) return;
      const { fn } = subscription;
      try { Promise.resolve(fn(projectId)).catch(() => {}); } catch { /* advisory */ }
    });
  }

  function releaseCoordinator(r) {
    if (coordinatorBusy(r)) return;
    if (active === r) active = null;
    const m = r.meta;
    if (isDisposed() || r.recovered || m.mode !== 'project-worker' || !cleanWorkerTerminal(m)) return;
    // The last of finishing, pipelinePending and admissionPending can own this
    // edge. A finished root-task receipt alone cannot notify while any is held.
    if (r.monitorEndedAt !== undefined && !r.dashboardTerminalNotified
      && projectWorkerMonitor(m.projectId, m.workerId, m.runId).terminal) {
      r.dashboardTerminalNotified = true;
      notifyProject(dashboardTerminalObservers, m.projectId);
    }
    // Keep the finished-run event distinct. Settlement wakes Goal cleanup and
    // also lets Project check the narrow graceful-round monitor receipt.
    if (!r.workerSettlementNotified && !workerBusy(r) && !r.persistenceFailed && !r.unsettledMutation) {
      r.workerSettlementNotified = true;
      notifyProject(workerSettlementObservers, m.projectId);
    }
    if (m.refinementScope && !r.workerEventTerminalNotified && !workerBusy(r)) {
      const event = { projectId: m.projectId, workerId: m.workerId, runId: m.runId,
        refinementBranchId: m.refinementScope.branchId, refinementTaskId: m.refinementScope.taskId };
      if (m.handoff) {
        r.workerEventTerminalNotified = true;
        notifyWorkerEvent({
          ...event, kind: 'worker_handoff', status: m.handoff.status,
          factIds: Array.isArray(m.handoff.factIds) ? [...m.handoff.factIds] : [],
          summary: m.handoff.summary,
          at: m.handoff.at ?? Date.now(),
        });
      } else if (!m.stopRequested && ['finished', 'failed'].includes(m.state)) {
        r.workerEventTerminalNotified = true;
        notifyWorkerEvent({ ...event, kind: 'worker_exited', state: m.state, at: Date.now() });
      }
    }
  }

  function persist(r, { preserveRunError = false, commit = null, guard = null } = {}) {
    if (r.recoveryReadOnly) return Promise.resolve(); // Cleanup of historical terminal runs must not rewrite their evidence.
    if (commit !== null) check(typeof commit === 'function', 'INVALID_INPUT');
    if (guard !== null) check(typeof guard === 'function', 'INVALID_INPUT');
    let admissionRefused = false;
    const checkedGuard = guard ? () => {
      try { guard(); } catch (err) { admissionRefused = true; throw err; }
    } : null;
    let job;
    job = r.writes.catch(() => {}).then(async () => {
      try {
        if (checkedGuard) checkedGuard();
        let payload = r.meta;
        if (commit) {
          payload = copy(r.meta);
          commit(payload);
        }
        if (checkedGuard) {
          await store.writeGuarded(pathOf(r), encoded(payload), { guard: checkedGuard, recheck: async () => { checkedGuard(); } });
        } else {
          await store.write(pathOf(r), encoded(payload), true);
        }
        if (commit) commit(r.meta);
      } finally {
        if (r.writePending === job) r.writePending = null;
      }
    });
    r.writePending = job;
    r.writes = job;
    job.catch((e) => {
      if (admissionRefused) return;
      r.persistenceFailed = true;
      r.meta.cleanupPending = true;
      if (r.meta.submissionDiagnostics) r.meta.submissionDiagnostics.recordingComplete = false;
      if (!preserveRunError) r.meta.error ||= errorInfo(e);
    });
    return job;
  }

  function ensure(r) {
    check(!r.meta.resourceBlocked, 'RESEARCH_RESOURCE_BLOCKED');
    check(!r.persistenceFailed, 'RESEARCH_PERSISTENCE_FAILED');
    check(!r.meta.runtimeCleanupPending, 'RUNTIME_CLEANUP_PENDING');
    check(!isDisposed() && !r.deferredHistory && ACTIVE.has(r.meta.state) && !r.meta.finalizing && !r.controller.signal.aborted, 'RUN_INACTIVE');
    check(r.meta.deadlineAt === null || Date.now() < r.meta.deadlineAt, 'DEADLINE_EXCEEDED');
    check(!r.roundScope || !r.roundScope.controller.signal.aborted && Date.now() < r.roundScope.deadlineAt, 'ROUND_DEADLINE_EXCEEDED');
  }

  function assertRound(owner) {
    const { r } = owner;
    ensure(r);
    check(!owner.controller.signal.aborted, 'RUN_INACTIVE');
    check(owner.runDeadline === null || Date.now() < owner.runDeadline, 'DEADLINE_EXCEEDED');
    check(!owner.scope || !owner.roundController.signal.aborted && Date.now() < owner.roundDeadline, 'ROUND_DEADLINE_EXCEEDED');
    check(runs.get(r.meta.runId) === r && r.controller === owner.controller && (r.roundScope ?? null) === owner.scope
      && (!owner.scope || owner.scope.controller === owner.roundController) && r.meta.round === owner.round, 'CANDIDATE_SCOPE_CHANGED');
  }

  function view(r) {
    const diagnostics = submissionProjection(r.meta.submissionDiagnostics, r.meta.executionPolicy);
    if (r.persistenceFailed) diagnostics.recordingComplete = false;
    return copy({
      runId: r.meta.runId, projectId: r.meta.projectId, taskId: r.meta.taskId,
      ...(r.meta.privateAssignment && { researcher: runResearcherName(r.meta) }),
      ...(r.meta.mode === 'project-worker' ? { mode: r.meta.mode, workerId: r.meta.workerId, executionBridge: r.meta.privateAssignment?.objectiveId ? 'continuous-objective' : 'configured-mathematical-rounds-same-session-feedback', recoveryUnsettled: recoveryPending(r) } : {}),
      ...(r.meta.executionPolicy ? { executionPolicy: r.meta.executionPolicy, roundDeadlineAt: r.meta.roundDeadlineAt,
        consecutiveFailures: r.meta.consecutiveFailures, lastRoundOutcome: r.meta.lastRoundOutcome,
        stopRequested: r.meta.stopRequested === true, stopping: r.meta.stopRequested === true && ACTIVE.has(r.meta.state) } : {}),
      coreTaskId: taskIdValid(r.meta.coreTaskId) ? r.meta.coreTaskId : null, coreTaskCreatePending: r.meta.coreTaskCreatePending === true,
      coreTaskSettlementPending: r.meta.coreTaskSettlementPending === true, state: r.meta.state, phase: r.meta.phase,
      round: r.meta.round, deadlineAt: r.meta.deadlineAt, finalizing: r.meta.finalizing, cleanupPending: r.meta.cleanupPending || r.meta.runtimeCleanupPending,
      runtimeCleanupPending: r.meta.runtimeCleanupPending, runtimeCleanupError: r.meta.runtimeCleanupError ? errorInfo(r.meta.runtimeCleanupError) : null,
      indeterminate: r.meta.indeterminate, abortOutcome: r.meta.runtimeCleanupPending ? 'unconfirmed' : r.meta.abortOutcome, verifiedFactIds: r.meta.verifiedFactIds,
      ...(r.meta.handoff ? { handoff: r.meta.handoff } : {}),
      submissionDiagnostics: diagnostics,
      ...(Object.hasOwn(r.meta, 'candidateSettlement') ? { candidateSettlement: candidateProjection(r.meta) } : {}),
      ...(r.meta.resourceBlocked ? { resourceBlocked: {
        code: diagnosticCode(r.meta.resourceBlocked.code, 'RESEARCH_RESOURCE_BLOCKED'),
        coreCode: r.meta.resourceBlocked.coreCode === 'capacity_exceeded' ? 'capacity_exceeded' : null,
      } } : {}),
      submissions: workerSubmissions(r).map(({ submissionId, state, factId, operationalFailure: issue }) => ({ submissionId, state, ...(factId ? { factId } : {}),
        ...(state === 'not-recorded' && issue?.kind === 'operational_failure' && issue.code === 'CANDIDATE_CORE_BUSY' && ['correct', 'wrong'].includes(issue.verification_verdict)
          ? { operationalFailure: { kind: issue.kind, code: issue.code, verification_verdict: issue.verification_verdict } } : {}) })),
      delivery: r.meta.delivery && { ...r.meta.delivery, ...(object(r.meta.delivery.error) ? { error: errorInfo(r.meta.delivery.error) } : {}) },
      error: r.meta.error ? errorInfo(r.meta.error) : null,
      lastResultError: r.meta.lastResultError ? { primary: r.meta.lastResultError.primary ? errorInfo(r.meta.lastResultError.primary) : null,
        cleanup: resultCleanupInfo(r.meta.lastResultError.cleanup) } : null,
      cleanupErrors: r.meta.cleanupErrors.slice(-32).map(errorInfo), summaryFile: r.meta.summaryFile || null,
      selections: r.meta.selections || null,
      sessions: r.meta.sessions.map((entry) => ({
        role: entry.role, sessionId: entry.sessionId, state: entry.state,
        agentId: entry.agentId, ...(entry.model ? { model: copy(entry.model) } : {}),
        ...(Object.hasOwn(entry, 'thinkingLevel') ? { thinkingLevel: entry.thinkingLevel } : {}),
        ...(Object.hasOwn(entry, 'reportedThinkingLevel') ? { reportedThinkingLevel: entry.reportedThinkingLevel } : {}),
        cleanupPending: !!entry.cleanupPending, abortOutcome: entry.abortOutcome || null, ...researchSessionDiagnostics(entry),
      })),
      coordinatorActive: coordinatorBusy(r),
      recoveryWarnings: recoveryErrors.slice(-64).map(({ runId, error }) => ({ runId, error: errorInfo(error) })),
      theoremEstablished: false,
    });
  }

  const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isMissingResourceMessage = (message, noun, id) => {
    if (typeof message !== 'string') return false;
    const trimmed = message.trim();
    const verb = '(?:not[\\s_-]?found|does not exist|was deleted|is deleted|deleted)';
    const exactId = typeof id === 'string' && id.length > 0 ? `(?:\\s+${escapeRegex(id)})?` : '';
    return new RegExp(`^(?:${noun}${exactId}\\s+${verb}(?:$|[\\s:.,;!?])|(?:no such|unknown)\\s+${noun}(?:$|[\\s:.,;!?]))`, 'i').test(trimmed);
  };
  const isScheduleMissing = (e, scheduleId = null) => ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(e?.code)
    || (e?.code === 'APP_HOST_ERROR' && isMissingResourceMessage(e?.message, 'schedule', scheduleId));
  const isTaskMissing = (e, taskId = null) => e?.code === 'NOT_FOUND' || e?.code === 'TASK_NOT_FOUND'
    || (e?.code === 'APP_HOST_ERROR' && isMissingResourceMessage(e?.message, 'task', taskId));

  async function unschedule(r, id, host = sdk) {
    if (!id) return;
    // A control timeout does not cancel the Host request. Terminal cleanup must join it.
    const removals = r.scheduleRemovals ??= new Map();
    if (removals.has(id)) return bounded(removals.get(id));
    r.scheduleIds.add(id); r.meta.scheduleIds = [...r.scheduleIds];
    const removal = Promise.resolve().then(() => host.tasks.unschedule(id)).then(
      (receipt) => {
        check((receipt?.ok === true && !receipt.error) || isScheduleMissing(receipt?.error, id), 'HOST_OPERATION_FAILED');
        r.scheduleIds.delete(id); r.meta.scheduleIds = [...r.scheduleIds];
        return persist(r);
      },
      (err) => {
        if (!isScheduleMissing(err, id)) throw err;
        r.scheduleIds.delete(id); r.meta.scheduleIds = [...r.scheduleIds];
        return persist(r);
      },
    ).finally(() => removals.delete(id));
    removals.set(id, removal);
    try { await bounded(removal); }
    catch (e) {
      if (!r.scheduleIds.has(id)) throw e; // The Host confirmed removal; only the journal write failed.
      r.meta.cleanupPending = true; r.meta.cleanupErrors.push(errorInfo(e)); await persist(r);
    }
  }

  async function delivery(r, host = sdk) {
    if (!r.meta.taskId) return;
    try { r.meta.delivery = copy(await bounded(host.tasks.getDelivery(r.meta.taskId))); }
    catch (e) { r.meta.delivery = { state: 'unknown', delivered: false, error: errorInfo(e) }; }
  }

  async function settleCoreTask(r, outcome = 'failed', host = sdk, { allowFailedReconcile = false } = {}) {
    const meta = r.meta;
    if (!meta.coreTaskId) {
      check(!meta.coreTaskCreatePending && !meta.coreTaskSettlementPending, 'CORE_TASK_CREATE_UNCONFIRMED'); return;
    }
    const mode = outcome === true ? 'completed' : outcome === false ? 'failed' : outcome;
    const task = coreTaskReceipt(await bounded(host.tasks.get(meta.coreTaskId)), meta.runId, meta.coreTaskId);
    let settledHere;
    if (!TASK_TERMINAL.has(task.status)) {
      const expected = mode === 'completed'
        ? 'completed'
        : mode === 'canceled' && typeof host.tasks?.cancel === 'function'
          ? 'canceled'
          : 'failed';
      meta.coreTaskSettlementPending = true; meta.coreTaskTerminalExpected = expected; await persist(r);
      const receipt = coreTaskReceipt(await bounded(expected === 'completed'
        ? host.tasks.complete(meta.coreTaskId, { runId: meta.runId, state: 'finished' })
        : expected === 'canceled'
          ? host.tasks.cancel(meta.coreTaskId, taskFailure(meta, 'STOPPED'))
          : host.tasks.fail(meta.coreTaskId, taskFailure(meta, 'CORE_EXECUTION_ENDED'))), meta.runId, meta.coreTaskId);
      check(expected === 'canceled' ? ['canceled', 'aborted'].includes(receipt.status) : receipt.status === expected, 'CORE_TASK_RECEIPT_MISMATCH');
      settledHere = receipt.status;
    } else {
      if (allowFailedReconcile && meta.coreTaskSettlementPending && task.status === 'failed') {
        meta.coreTaskTerminalExpected = 'failed';
      } else if (meta.coreTaskTerminalExpected && !['canceled', 'aborted'].includes(task.status)) {
        check(task.status === meta.coreTaskTerminalExpected, 'CORE_TASK_RECEIPT_MISMATCH');
      }
      if (!meta.coreTaskTerminalExpected) meta.coreTaskTerminalExpected = task.status === 'aborted' ? 'canceled' : task.status;
      settledHere = task.status;
    }
    // This settles only the authorization record, never runtime or math evidence.
    meta.coreTaskSettlementPending = false; await persist(r);
    return settledHere;
  }

  async function researchRoles(host, read = fn => bounded(fn())) {
    const { agents } = ok(await read(() => host.agents.list({ lifecycle: 'all' })));
    check(Array.isArray(agents), 'SESSION_RECONCILIATION_FAILED');
    return agents.filter(agent => agent.ownerPluginId === 'hana-math' && ['plugin_private', 'private'].includes(agent.visibility)
      && agent.plugin?.ownerPluginId === 'hana-math' && agent.plugin.kind === 'role' && ROLES.includes(agent.plugin.roleId));
  }

  async function listAgentSessions(host, agentIds, keep, read = fn => bounded(fn())) {
    const rows = [];
    for (const agentId of new Set(agentIds)) {
      check(typeof agentId === 'string' && agentId.trim(), 'SESSION_RECONCILIATION_FAILED');
      const { sessions } = ok(await read(() => host.sessions.list({ scope: 'own', lifecycle: 'all', ownerPluginId: 'hana-math', agentId })));
      check(Array.isArray(sessions), 'SESSION_RECONCILIATION_FAILED');
      for (const session of sessions) {
        check(session?.agentId === agentId, 'SESSION_RECONCILIATION_FAILED');
        if (keep(session)) rows.push(session);
      }
    }
    return rows;
  }

  async function reconcile(r, host = sdk, {
    allowUnlistedKnownTasks = false,
    allowUnconfirmedSend = allowUnlistedKnownTasks,
    allowEvictedSettledTasks = allowUnlistedKnownTasks,
    allowMissingSession = allowUnlistedKnownTasks || allowEvictedSettledTasks,
  } = {}) {
    const meta = r.meta, errors = [];
    const attempt = async (fn) => { try { await fn(); return true; } catch (e) { errors.push(errorInfo(e)); return false; } };
    const schedulesKnown = await attempt(async () => {
      const scheduled = await bounded(host.tasks.listSchedules()); check(Array.isArray(scheduled), 'SCHEDULE_RECONCILIATION_FAILED');
      const liveIds = new Set();
      for (const item of scheduled) {
        if (item?.scheduleId) liveIds.add(item.scheduleId);
        if (item.pluginId === 'hana-math' && item.handlerKey === HANDLER && item.scope === 'app' && item.payload?.runId === meta.runId) r.scheduleIds.add(item.scheduleId);
      }
      // Drop one-shot schedules that already fired or disappeared on Host.
      for (const sid of [...r.scheduleIds]) if (!liveIds.has(sid)) r.scheduleIds.delete(sid);
      meta.scheduleIds = [...r.scheduleIds];
      meta.schedulePending = false;
    });
    for (const sid of [...r.scheduleIds]) await attempt(() => unschedule(r, sid, host));
    const priorRootSettledMeta = allowEvictedSettledTasks && !meta.finalizing && validTerminalEnd(meta.endedAt)
      && meta.taskCreatePending === false && meta.taskSettlementPending === false && ['completed', 'canceled', 'failed'].includes(meta.taskTerminalExpected);
    const priorCoreSettledMeta = allowEvictedSettledTasks && !meta.finalizing && validTerminalEnd(meta.endedAt)
      && meta.coreTaskCreatePending === false && meta.coreTaskSettlementPending === false && ['completed', 'canceled', 'failed'].includes(meta.coreTaskTerminalExpected);
    const taskIds = new Set(meta.taskId ? [meta.taskId] : []), coreTaskIds = new Set(meta.coreTaskId ? [meta.coreTaskId] : []);
    let listedTaskIds = new Set();
    const tasksKnown = await attempt(async () => {
      const tasks = await bounded(host.tasks.list()); check(Array.isArray(tasks), 'TASK_RECONCILIATION_FAILED');
      const matching = tasks.filter((t) => t?.pluginId === 'hana-math' && t.metadata?.researchRunId === meta.runId);
      check(new Set(matching.map((task) => task.taskId)).size === matching.length, 'TASK_RECONCILIATION_CONFLICT');
      listedTaskIds = new Set(matching.map((task) => task.taskId));
      for (const task of matching) {
        if (task.metadata.researchTaskKind === CORE_TASK_KIND) {
          coreTaskReceipt(task, meta.runId); check(task.taskId !== meta.taskId, 'CORE_TASK_RECEIPT_MISMATCH'); coreTaskIds.add(task.taskId);
        } else {
          rootTaskReceipt(task, meta); check(task.taskId !== meta.coreTaskId, 'ROOT_TASK_RECEIPT_MISMATCH'); taskIds.add(task.taskId);
        }
      }
      if (!allowUnlistedKnownTasks) {
        check([...taskIds, ...coreTaskIds].every((id) => listedTaskIds.has(id)
          || (id === meta.taskId && priorRootSettledMeta)
          || (id === meta.coreTaskId && priorCoreSettledMeta)), 'TASK_RECONCILIATION_MISSING');
      }
      check(taskIds.size <= 1 && coreTaskIds.size <= 1, 'TASK_RECONCILIATION_CONFLICT');
      // Listing is discovery for controlled shutdown, never a create receipt or owner binding.
    });
    let available = [];
    const sessionsKnown = await attempt(async () => {
      const missing = meta.sessions.filter(entry => !entry.sessionId);
      const kinds = new Set(missing.map(entry => entry.kind));
      available = await listAgentSessions(host, missing.map(entry => entry.agentId), session => kinds.has(session.kind));
    });
    for (const entry of meta.sessions) {
      entry.active = false;
      entry.cleanupPending = !await attempt(async () => {
        const ids = entry.sessionId ? [entry.sessionId] : available.filter((s) => s.ownerPluginId === 'hana-math' && s.visibility === 'plugin_private' && (!Object.hasOwn(s, 'namespace') || s.namespace === 'app')
          && s.agentId === entry.agentId && s.cwd === entry.cwd && s.kind === entry.kind).map((s) => s.sessionId);
        if (ids.length === 0 && allowUnlistedKnownTasks && sessionsKnown && !entry.sessionId) {
          entry.abortOutcome = 'idle-confirmed';
          return;
        }
        check(ids.length > 0, 'SESSION_CREATE_UNCONFIRMED');
        for (const sessionId of ids) {
          const receipt = await confirmResearchSessionStop(host, { ...entry, sessionId }, {
            allowUnconfirmedSend,
            allowMissingSession,
          });
          entry.sessionId = sessionId;
          if (receipt.sessionPath) entry.sessionPath = receipt.sessionPath;
          entry.abortOutcome = receipt.abortOutcome;
          check(['aborted', 'idle-confirmed'].includes(receipt.abortOutcome), 'ABORT_UNCONFIRMED');
        }
      });
    }
    const priorRootTaskSettled = tasksKnown && priorRootSettledMeta;
    const priorCoreTaskSettled = tasksKnown && priorCoreSettledMeta;
    let settled = tasksKnown, coreSettled = tasksKnown;
    for (const taskId of taskIds) {
      const confirmed = await attempt(async () => {
        let fetched;
        try { fetched = await bounded(host.tasks.get(taskId)); }
        catch (e) {
          if ((allowUnlistedKnownTasks || priorRootTaskSettled) && taskId === meta.taskId && !listedTaskIds.has(taskId) && isTaskMissing(e, taskId)) {
            meta.taskTerminalExpected ||= 'failed';
            return;
          }
          throw e;
        }
        if (fetched === null) {
          if ((allowUnlistedKnownTasks || priorRootTaskSettled) && taskId === meta.taskId && !listedTaskIds.has(taskId)) {
            meta.taskTerminalExpected ||= 'failed';
            return;
          }
          throw failure('TASK_RECONCILIATION_MISSING');
        }
        const task = rootTaskReceipt(fetched, { ...meta, taskId });
        if (!TASK_TERMINAL.has(task.status)) {
          meta.taskTerminalExpected = 'failed'; await persist(r);
          const receipt = rootTaskReceipt(await bounded(host.tasks.fail(taskId, taskFailure(meta, 'INTERRUPTED'))), { ...meta, taskId });
          check(receipt.status === 'failed', 'TASK_RECEIPT_MISMATCH');
        } else if (allowUnlistedKnownTasks && meta.taskSettlementPending && task.status === 'failed') {
          meta.taskTerminalExpected = 'failed';
        } else if (meta.taskTerminalExpected && !['aborted', 'canceled'].includes(task.status)) check(task.status === meta.taskTerminalExpected, 'TASK_RECEIPT_MISMATCH');
      });
      settled = settled && confirmed;
    }
    for (const taskId of coreTaskIds) {
      const confirmed = await attempt(async () => {
        if (taskId === meta.coreTaskId) {
          if ((allowUnlistedKnownTasks || priorCoreTaskSettled) && !listedTaskIds.has(taskId)) {
            let fetched;
            try { fetched = await bounded(host.tasks.get(taskId)); }
            catch (e) {
              if ((allowUnlistedKnownTasks || priorCoreTaskSettled) && isTaskMissing(e, taskId)) {
                meta.coreTaskSettlementPending = false;
                meta.coreTaskTerminalExpected ||= 'failed';
                return;
              }
              throw e;
            }
            if (fetched === null) {
              if (allowUnlistedKnownTasks || priorCoreTaskSettled) {
                meta.coreTaskSettlementPending = false;
                meta.coreTaskTerminalExpected ||= 'failed';
                return;
              }
              throw failure('CORE_TASK_RECONCILIATION_MISSING');
            }
          }
          return settleCoreTask(r, false, host, { allowFailedReconcile: allowUnlistedKnownTasks });
        }
        const task = coreTaskReceipt(await bounded(host.tasks.get(taskId)), meta.runId, taskId);
        if (!TASK_TERMINAL.has(task.status)) {
          const receipt = coreTaskReceipt(await bounded(host.tasks.fail(taskId, taskFailure(meta, 'INTERRUPTED'))), meta.runId, taskId);
          check(receipt.status === 'failed', 'CORE_TASK_RECEIPT_MISMATCH');
        }
      });
      coreSettled = coreSettled && confirmed;
    }
    if (meta.taskCreatePending) {
      if (allowUnlistedKnownTasks && tasksKnown && settled) meta.taskCreatePending = false;
      else { errors.push(errorInfo(failure('TASK_CREATE_UNCONFIRMED'))); settled = false; }
    }
    if (meta.coreTaskCreatePending) {
      if (allowUnlistedKnownTasks && tasksKnown && coreSettled) meta.coreTaskCreatePending = false;
      else { errors.push(errorInfo(failure('CORE_TASK_CREATE_UNCONFIRMED'))); coreSettled = false; }
    }
    if (allowUnlistedKnownTasks && tasksKnown) {
      if (settled && !meta.taskId && taskIds.size === 1) meta.taskId = [...taskIds][0];
      if (coreSettled && !meta.coreTaskId && coreTaskIds.size === 1) meta.coreTaskId = [...coreTaskIds][0];
    }
    meta.taskSettlementPending = !settled || taskIds.size > 0 && !meta.taskId;
    meta.coreTaskSettlementPending = !coreSettled || coreTaskIds.size > 0 && !meta.coreTaskId;
    meta.recovery = {
      schedules: schedulesKnown && r.scheduleIds.size === 0, tasks: !meta.taskSettlementPending,
      coreTasks: !meta.coreTaskSettlementPending, sessions: sessionsKnown && meta.sessions.every((s) => !s.cleanupPending),
    };
    meta.cleanupErrors = [...meta.cleanupErrors || [], ...errors].slice(-32);
    meta.cleanupPending = meta.runtimeCleanupPending || errors.length > 0 || !Object.values(meta.recovery).every(Boolean);
    if (settled) await delivery(r, host);
    else meta.delivery = { state: 'failed', delivered: false, error: errors.at(-1) || { code: 'TASK_UNCONFIRMED' } };
  }

  async function damagedRecord(id, cause, host) {
    const record = { runId: id, error: errorInfo(cause), at: Date.now(), cleanupErrors: [], sessions: [] };
    recoveryErrors.push(record);
    const attempt = async (fn) => { try { await fn(); } catch (e) { record.cleanupErrors.push(errorInfo(e)); } };
    // The damaged bytes are evidence: do not rewrite/delete the original run directory.
    // With no trustworthy journal, reconcile only host-owned, exact run-kind/cwd/role matches.
    if (typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
      await attempt(async () => {
        const items = await bounded(host.tasks.listSchedules()); check(Array.isArray(items), 'SCHEDULE_RECONCILIATION_FAILED');
        for (const item of items) if (item.pluginId === 'hana-math' && item.scope === 'app' && item.handlerKey === HANDLER && item.payload?.runId === id) {
          await attempt(async () => ok(await bounded(host.tasks.unschedule(item.scheduleId))));
        }
      });
      await attempt(async () => {
        const roles = await researchRoles(host);
        const kind = new RegExp(`^math-research:${id}:[0-9]+$`);
        const sessions = await listAgentSessions(host, roles.map(agent => agent.id), s => typeof s.kind === 'string' && kind.test(s.kind));
        const prefix = store.absolute('context/projects') + '/';
        for (const session of sessions) {
          if (session.ownerPluginId !== 'hana-math' || session.visibility !== 'plugin_private' || (Object.hasOwn(session, 'namespace') && session.namespace !== 'app')
            || typeof session.cwd !== 'string' || !session.cwd.startsWith(prefix)) continue;
          const parts = session.cwd.slice(prefix.length).split('/');
          if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(parts[0])) continue;
          const logicalWorker = parts.length === 3 && parts[1] === 'workers' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(parts[2]);
          if (!logicalWorker && (parts[1] !== 'research' || parts[2] !== id)) continue;
          const role = logicalWorker ? 'worker' : parts.length === 4 && ['main', 'worker'].includes(parts[3]) ? parts[3]
            : parts.length === 5 && parts[3] === 'verifiers' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(parts[4]) ? 'verifier' : null;
          if (!role || !roles.some(agent => agent.id === session.agentId && agent.plugin.roleId === role)) continue;
          if (logicalWorker) unconfirmedWorkers.add(workerKey(parts[0], parts[2]));
          await attempt(async () => {
            const receipt = await confirmResearchSessionStop(host, { ...session, sendState: 'unconfirmed', sendPending: false }, {
              allowUnconfirmedSend: true, allowMissingSession: true,
            });
            record.sessions.push({ sessionId: session.sessionId, abortOutcome: receipt.abortOutcome });
          });
        }
      });
      await attempt(async () => {
        const tasks = await bounded(host.tasks.list()); check(Array.isArray(tasks), 'TASK_RECONCILIATION_FAILED');
        const matching = tasks.filter((task) => task?.pluginId === 'hana-math' && task.metadata?.researchRunId === id);
        check(new Set(matching.map((task) => task.taskId)).size === matching.length, 'TASK_RECONCILIATION_CONFLICT');
        for (const task of matching) await attempt(async () => {
          const core = task.metadata.researchTaskKind === CORE_TASK_KIND;
          const verify = (value) => (core ? coreTaskReceipt(value, id, task.taskId)
            : rootTaskReceipt(value, { runId: id, taskId: task.taskId, owner: { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath } }));
          verify(task);
          const current = verify(await bounded(host.tasks.get(task.taskId)));
          if (!TASK_TERMINAL.has(current.status)) {
            const receipt = verify(await bounded(host.tasks.fail(task.taskId, taskFailure({ runId: id }, 'RECOVERY_RECORD_INVALID'))));
            check(receipt.status === 'failed', 'TASK_RECEIPT_MISMATCH');
          }
        });
      });
    }
    await attempt(() => store.write('research/recovery-errors.json', encoded({ errors: recoveryErrors.slice(-64), blocked: dataRootFailed }), true));
  }

  // A retired slot or pre-Objective assignment is not a corrupt active run.
  // Never infer retirement from a failed validation or an unreadable journal.
  function retiredWorker(meta, id) {
    if (meta?.mode !== 'project-worker' || meta.runId !== id || typeof meta.projectId !== 'string') return false;
    if (meta.schemaVersion === 1) return /^worker-[1-7]$/.test(meta.workerId)
      && !Object.hasOwn(meta, 'privateAssignment');
    const assignment = meta.privateAssignment;
    return meta.schemaVersion === 2 && assignmentMatchesRun(meta) && assignment.kind === 'goal'
      && Object.hasOwn(assignment, 'subgoalId') && !Object.hasOwn(assignment, 'objectiveId');
  }

  function validateRecoveryRecord(meta, id) {
    check(object(meta) && meta.runId === id && ['queued', 'running', 'finished', 'failed', 'stopped', 'interrupted'].includes(meta.state)
      && typeof meta.finalizing === 'boolean' && typeof meta.cleanupPending === 'boolean' && typeof meta.indeterminate === 'boolean'
      && Array.isArray(meta.cleanupErrors) && Array.isArray(meta.sessions) && meta.sessions.every(object) && Array.isArray(meta.submissions)
      && Array.isArray(meta.verifiedFactIds) && meta.verifiedFactIds.every((fid) => typeof fid === 'string' && FID.test(fid)), 'RECOVERY_RECORD_INVALID');
    check(hasValidRunIdentity(meta), 'RECOVERY_RECORD_INVALID');
    if (meta.mode !== undefined) {
      check(meta.mode === 'project-worker', 'RECOVERY_RECORD_INVALID'); contextId(meta.projectId); contextId(meta.workerId);
      check(meta.sessions.every((entry) => (entry.role === 'worker'
        ? entry.cwd === store.absolute(`context/projects/${meta.projectId}/workers/${meta.workerId}`)
          && (!entry.binding || entry.binding.workerId === meta.workerId)
        : entry.role === 'verifier' && typeof entry.submissionId === 'string'
          && /^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.submissionId)
          && entry.cwd === store.absolute(`context/projects/${meta.projectId}/research/${id}/verifiers/${entry.submissionId}`)
          && (!entry.binding || (!Object.hasOwn(entry.binding, 'workerId') && !Object.hasOwn(entry.binding, 'subgoalId'))))), 'RECOVERY_RECORD_INVALID');
    }
    if (Object.hasOwn(meta, 'refinementScope')) {
      const rs = meta.refinementScope;
      check(meta.mode === 'project-worker' && object(rs)
        && typeof rs.branchId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rs.branchId)
        && Array.isArray(rs.allowedFactIds) && rs.allowedFactIds.every((fid) => typeof fid === 'string' && FID.test(fid))
        && Array.isArray(rs.forbiddenFactIds) && rs.forbiddenFactIds.every((fid) => typeof fid === 'string' && FID.test(fid))
        && (rs.taskId === undefined || rs.taskId === null || typeof rs.taskId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rs.taskId)),
        'RECOVERY_RECORD_INVALID');
    }
    if (Object.hasOwn(meta, 'executionPolicy')) {
      readResearchExecutionPolicy(meta.executionPolicy);
      check(meta.mode === 'project-worker' && (meta.executionPolicy.totalTimeoutSeconds === null
        ? meta.deadlineAt === null : Number.isSafeInteger(meta.deadlineAt) && meta.deadlineAt >= 0), 'RECOVERY_RECORD_INVALID');
    }
  }

  async function recover() {
    const start = performance.now();
    const counters = { reconciledRuns: 0, listQueries: 0, getQueries: 0, deliveryQueries: 0, historicalSessionAbortAttempts: 0 };
    const observing = typeof onRecoveryProgress === 'function';
    function reportProgress() {
      if (!observing) return;
      const snapshot = Object.freeze({ ...counters, elapsedMs: performance.now() - start });
      try { Promise.resolve(onRecoveryProgress(snapshot)).catch(() => {}); } catch { /* Observers cannot block recovery. */ }
    }
    // Count calls at dispatch, not at receipt. Forward synchronously with the
    // original SDK receiver and use fresh queries in their original order.
    const observe = (domain, methods) => Object.fromEntries(Object.entries(methods).map(([key, counter]) => [key, (...args) => {
      const receiver = sdk[domain], method = receiver?.[key];
      if (counter && typeof method === 'function') counters[counter]++;
      return Reflect.apply(method, receiver, args);
    }]));
    const host = observing ? {
      agents: observe('agents', { list: 'listQueries' }),
      sessions: observe('sessions', {
        list: 'listQueries',
        get: 'getQueries',
        context: 'getQueries',
        abort: 'historicalSessionAbortAttempts',
        ...(typeof sdk.sessions?.archive === 'function' ? { archive: null } : {}),
      }),
      tasks: observe('tasks', { list: 'listQueries', listSchedules: 'listQueries', get: 'getQueries', getDelivery: 'deliveryQueries', unschedule: null, fail: null, complete: null }),
    } : sdk;
    reportProgress();
    let ids;
    try { await store.mkdir(BASE); ids = await store.list(BASE); }
    catch (e) { dataRootFailed = true; await damagedRecord(null, e, host); reportProgress(); return; }
    for (const id of ids) {
      let recoveringWorker;
      try {
        contextId(id); const meta = await store.readJson(`${BASE}/${id}/run.json`);
        if (retiredWorker(meta, id)) continue;
        if (meta?.mode === 'project-worker') recoveringWorker = workerKey(meta.projectId, meta.workerId);
        validateRecoveryRecord(meta, id);
        const recorded = workerSettlementRecorded(meta);
        const r = runtime(meta); runs.set(id, r);
        validateRecoveryRuntime(meta);
        if (meta.pendingMutations.length) meta.indeterminate = true;
        // Preserve pending/malformed candidate evidence without replay or retrofitting legacy records.
        r.unsettledMutation = candidatePending(meta);
        r.recovered = true; closeRunBindings(id); nonces.delete(id);
        if (interruptedObjective(meta)) {
          // Do not kill a possibly live owner or release its points during the
          // eager scan. Use the same project-scoped proof as deferred startup.
          r.deferredHistory = true;
          r.recoveryUnsettled = !recorded && !priorJournalSettled(meta);
          if (!r.recoveryUnsettled) r.deferredHistoryReconciled = true;
          continue;
        }
        if (!ACTIVE.has(meta.state)) {
          // Only a validated, already-ended journal may prove that the blocker
          // was historical. Recovery converting active work to interrupted is
          // not this witness, and persisted write/cleanup uncertainty stays fenced.
          r.dashboardRecoveredTerminal = meta.mode === 'project-worker' && validTerminalEnd(meta.endedAt) && cleanWorkerTerminal(meta);
          if (recorded) continue;
          // Run host cleanup through the existing identity checks, but retain the
          // terminal project's exact persisted uncertainty and business state.
          const cleanup = runtime(copy(meta)); cleanup.recoveryReadOnly = true;
          await reconcile(cleanup, host, { allowEvictedSettledTasks: true });
          if (cleanup.meta.cleanupPending) { r.recoveryUnsettled = true; recoveryErrors.push({ runId: id, error: errorInfo(failure('RECOVERY_CLEANUP_PENDING')) }); }
          continue;
        }
        meta.state = 'interrupted'; meta.phase = 'recovering'; meta.finalizing = true; closeRunBindings(id);
        await persist(r); // Never lose the mutation fence even if a later cleanup lookup fails.
        await reconcile(r, host);
        meta.finalizing = false; meta.phase = 'interrupted';
        if (!validTerminalEnd(meta.endedAt)) meta.endedAt = Date.now();
        meta.abortOutcome = meta.cleanupPending ? 'unconfirmed' : 'confirmed';
        if (!meta.cleanupPending) meta.reconciledAt = Date.now();
        await persist(r);
        if (meta.cleanupPending || meta.runtimeCleanupPending || meta.indeterminate) recoveryErrors.push({ runId: id, error: errorInfo(failure('RECOVERY_CLEANUP_PENDING')) });
      } catch (e) {
        if (recoveringWorker) unconfirmedWorkers.add(recoveringWorker);
        else dashboardHistoryUnattributed = true;
        runs.delete(id); await damagedRecord(id, e, host);
      } finally { counters.reconciledRuns++; reportProgress(); }
    }
    dashboardHistoryLoaded = true;
    if (ids.length === 0) reportProgress();
  }

  async function readPriorRun(runId, authorize, { skipRetired = false } = {}) {
    contextId(runId);
    const current = runs.get(runId);
    if (current) { authorize(current.meta); return current; }
    check(deferHistoricalWork, 'RUN_NOT_FOUND');
    check(!isDisposed(), 'RESEARCH_DISPOSED');
    let m;
    try { m = await store.readJson(`${BASE}/${runId}/run.json`); }
    catch (error) { if (error.code === 'ENOENT') throw failure('RUN_NOT_FOUND'); throw failure('RECOVERY_RECORD_INVALID'); }
    if (retiredWorker(m, runId)) {
      if (skipRetired) return null;
      throw failure('RUN_NOT_FOUND');
    }
    authorize(m); check(!isDisposed(), 'RESEARCH_DISPOSED');
    validateRecoveryRecord(m, runId);
    // No nonce, binding, controller admission or Host mutation is restored.
    const recorded = workerSettlementRecorded(m);
    const prior = runtime(m); validateRecoveryRuntime(m);
    prior.deferredHistory = true;
    prior.recovered = true;
    prior.unsettledMutation = candidatePending(m);
    prior.recoveryUnsettled = !recorded && (!priorJournalSettled(m) || Object.hasOwn(m, 'workerSettledAt'));
    if (recorded || !prior.recoveryUnsettled && Number.isSafeInteger(m.reconciledAt) && m.reconciledAt > 0
      && ['schedules', 'tasks', 'coreTasks', 'sessions'].every((key) => m.recovery?.[key] === true)) {
      prior.deferredHistoryReconciled = true;
    }
    return prior;
  }

  // Discovery and live session checks belong to this attempt only. A complete
  // earlier observation can save task gets only with fresh matching Host rows.
  async function verifyTerminalWorkers(candidates, guard, batch) {
    const read = async (fn) => {
      guard();
      try { return await fn(); } finally { guard(); }
    };
    const schedules = await read(() => sdk.tasks.listSchedules());
    const tasks = await read(() => sdk.tasks.list());
    check(Array.isArray(schedules) && Array.isArray(tasks), 'PROJECT_HISTORY_UNCONFIRMED');
    // Legacy journals can omit selections or even all sessions. Include retired
    // roles for unrecorded children, and keep duplicate IDs regardless of kind.
    const agentIds = (await researchRoles(sdk, read)).map(agent => agent.id);
    const runIds = new Set(candidates.map(r => r.meta.runId)), sessionIds = new Set();
    for (const { meta } of candidates) {
      for (const entry of meta.sessions) { agentIds.push(entry.agentId); sessionIds.add(entry.sessionId); }
      for (const role of ['worker', 'verifier']) if (meta.selections?.[role]) agentIds.push(meta.selections[role].agentId);
    }
    const sessionRun = s => /^math-research:([^:]+):/.exec(s.kind)?.[1];
    const sessions = await listAgentSessions(sdk, agentIds, s => sessionIds.has(s.sessionId) || runIds.has(sessionRun(s)), read);
    const scheduled = new Set(schedules.filter((s) => s.pluginId === 'hana-math').map((s) => s.payload?.runId));
    const taskRows = Map.groupBy(tasks, (t) => t.taskId);
    const runTasks = Map.groupBy(tasks.filter((t) => t.pluginId === 'hana-math'), (t) => t.metadata?.researchRunId);
    const sessionRows = Map.groupBy(sessions, (s) => s.sessionId);
    const runSessions = Map.groupBy(sessions, sessionRun);
    const revision = (t) => JSON.stringify([t.taskId, t.status, t.delivery, t.createdAt, t.updatedAt, t.completedAt]);
    for (const r of candidates) {
      guard();
      batch.current = r;
      const m = r.meta;
      const ids = new Set(m.sessions.map((s) => s.sessionId));
      if (scheduled.has(m.runId) || runTasks.get(m.runId)?.some((t) => t.taskId !== m.taskId && t.taskId !== m.coreTaskId)
        || runSessions.get(m.runId)?.some((s) => !ids.has(s.sessionId))) continue;
      try {
        const prior = batch.reuse && r.terminalTaskProof?.scope === batch.reuse ? r.terminalTaskProof.receipts : null;
        const receipts = new Map();
        for (const id of [m.taskId, m.coreTaskId]) {
          const rows = taskRows.get(id) ?? [];
          check(rows.length <= 1, 'TASK_RECONCILIATION_CONFLICT');
          const expected = id === m.taskId ? m.taskTerminalExpected : m.coreTaskTerminalExpected;
          const validate = (task) => {
            if (id === m.taskId) rootTaskReceipt(task, m); else coreTaskReceipt(task, m.runId, id);
            check(task.status === expected || expected === 'canceled' && task.status === 'aborted', 'TASK_RECEIPT_MISMATCH');
          };
          if (rows.length) validate(rows[0]);
          if (prior && rows.length && prior.get(id) === revision(rows[0])) receipts.set(id, prior.get(id));
          else {
            const task = await read(() => sdk.tasks.get(id));
            validate(task); receipts.set(id, revision(task));
          }
        }
        for (const entry of m.sessions) {
          const rows = sessionRows.get(entry.sessionId) ?? [];
          check(rows.length <= 1 && rows[0]?.active !== true, 'SESSION_RECONCILIATION_FAILED');
          await verifyResearchSessionIdle({
            sessions: {
              get: async (ref) => {
                const result = await read(() => sdk.sessions.get(ref));
                check(result?.session?.active !== true, 'SESSION_NOT_IDLE');
                return result;
              },
              list: () => ({ sessions: rows }),
              context: (ref) => read(() => sdk.sessions.context(ref)),
            },
          }, entry, { unlisted: rows.length === 0 });
        }
        guard(); batch.confirmed.set(r, receipts);
      } catch (err) {
        (batch.errors ??= new Map()).set(r, errorInfo(err));
        guard();
      } // Unproven resources stay fenced; never attempt cleanup.
    }
  }

  async function prepareObjectiveRecovery(lease, guard, verifyOwner) {
    const { projectId, person, attempt } = lease;
    const r = await readPriorRun(attempt, m => check(m?.projectId === projectId && m.workerId === person
      && m.mode === 'project-worker', 'PROJECT_WORKER_MISMATCH'));
    if (!r.recovered || !interruptedObjective(r.meta)) return null;
    verifyOwner(r.meta);
    check(!runs.has(attempt) || runs.get(attempt) === r, 'PROJECT_HISTORY_UNCONFIRMED');
    check(!r.checkingInterruption, 'PROJECT_HISTORY_UNCONFIRMED');
    runs.set(attempt, r);
    r.checkingInterruption = true;
    try {
      await confirmInterruption(r, lease, { store, verifyTerminalWorkers, guard: () => {
        check(!isDisposed() && !dataRootFailed && runs.get(attempt) === r, 'PROJECT_HISTORY_UNCONFIRMED');
        assertWorkerAdmission(guard);
      } });
      return r;
    } finally { delete r.checkingInterruption; }
  }

  async function prepareProjectHistory(projectId, expected, guard, { fresh = false, verifyTerminal = false } = {}) {
    if (!deferHistoricalWork) return verifyTerminal ? true : undefined;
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
        check(!fresh || !r.recovered, 'PROJECT_HISTORY_UNCONFIRMED');
        rows.set(runId, r);
      }
      recheck();
      // Validate the exact scope before publishing any partial lookup result.
      for (const r of runs.values()) if (r.meta.projectId === projectId) {
        check(rows.get(r.meta.runId) === r, 'PROJECT_HISTORY_UNCONFIRMED');
      }
      for (const [id, r] of rows) { check(!runs.has(id) || runs.get(id) === r, 'PROJECT_HISTORY_UNCONFIRMED'); }
      for (const [id, r] of rows) runs.set(id, r);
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
    if (!deferHistoricalWork) return;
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

  // Explicit standalone research uses the shared coordinator. Inspect prior
  // intent only on that explicit call, without recovery or loading it as live.
  async function confirmGlobalResearchIdle() {
    check(!isDisposed() && !dataRootFailed, 'RECOVERY_BLOCKED');
    check(!active && ![...runs.values()].some(coordinatorBusy), 'RUN_BUSY');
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
        if (r.recovered) {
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

  async function owned(runId, context) {
    check(typeof context?.callToken === 'string' && context.callToken && typeof context.sessionPath === 'string' && context.sessionPath, 'CALLER_UNBOUND');
    const r = await readPriorRun(runId, (m) => {
      assertResearchOwner(m, context);
      check(!m.privateAssignment, 'OWNER_DENIED');
    });
    check(!r.meta.privateAssignment, 'OWNER_DENIED');
    const installed = runs.get(runId);
    if (installed) { assertResearchOwner(installed.meta, context); return installed; }
    if (r.deferredHistory) runs.set(runId, r);
    return r;
  }

  async function status(runId, context) { return view(await owned(runId, context)); }

  function projectWorker(projectId, runId) {
    contextId(projectId); contextId(runId);
    const r = runs.get(runId); check(r, 'RUN_NOT_FOUND');
    check(r.meta.mode === 'project-worker' && r.meta.projectId === projectId, 'PROJECT_WORKER_MISMATCH');
    return r;
  }

  async function projectWorkerStatus(projectId, runId) { return view(projectWorker(projectId, runId)); }

  // For a Project operation that has already authenticated the caller and
  // checked one exact worker/run reference. This is not a project-wide seal.
  async function prepareProjectWorkerHistory({ projectId, workerId, runId }, guard) {
    if (!deferHistoricalWork) return;
    contextId(projectId); contextId(workerId); contextId(runId);
    check(typeof guard === 'function', 'INVALID_INPUT');
    assertWorkerAdmission(guard);
    const match = (m) => check(m?.mode === 'project-worker' && m.projectId === projectId
      && m.workerId === workerId && m.runId === runId, 'PROJECT_WORKER_MISMATCH');
    const r = await readPriorRun(runId, match);
    assertWorkerAdmission(guard);
    const installed = runs.get(runId);
    if (installed) match(installed.meta);
    else runs.set(runId, r);
  }

  function inGracefulRound(r, scope) {
    const m = r.meta;
    if (isDisposed() || r.recovered || r.recoveryUnsettled || r.recoveryCheck || r.persistenceFailed || r.finishing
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
    return !isDisposed() && !r.recovered && !r.persistenceFailed && !r.unsettledMutation && r.coreDisposed && cleanWorkerTerminal(m)
      && m.state === 'stopped' && m.phase === 'stopped' && m.stopRequested === true && !m.error && !m.cleanupErrors.length
      && m.abortOutcome === 'confirmed' && m.taskSettlementPending === false && ['canceled', 'failed'].includes(m.taskTerminalExpected)
      && ['canceled', 'failed'].includes(m.coreTaskTerminalExpected) && m.lastRoundOutcome?.round === r.gracefulRound?.round
      && m.lastRoundOutcome?.code === 0 && !m.lastRoundOutcome.error;
  }

  // A scalar monitor observation, not a run read or a recovery command.
  function projectWorkerMonitor(projectId, workerId, runId) {
    const unknown = { state: 'unknown' };
    if (isDisposed() || dataRootFailed || unconfirmedWorkers.has(workerKey(projectId, workerId))) return unknown;
    const r = projectWorker(projectId, runId), m = r.meta;
    if (m.workerId !== workerId || m.runId !== runId || r.persistenceFailed || dashboardRecoveryUnsettled(r) || r.recoveryCheck) return unknown;
    if (cleanWorkerTerminal(m) && !coordinatorBusy(r)) {
      const gracefulRound = r.gracefulRoundEndedAt !== undefined && cleanGracefulStop(r);
      if (r.recovered || !gracefulRound && (m.state !== 'finished' || m.stopRequested === true)) return { state: 'idle' };
      const startedAt = r.monitorStartedAt, endedAt = gracefulRound ? r.gracefulRoundEndedAt : r.monitorEndedAt;
      return !m.error && !r.unsettledMutation && Number.isSafeInteger(startedAt) && startedAt > 0
        && Number.isSafeInteger(endedAt) && endedAt >= startedAt && endedAt === m.endedAt
        ? { state: 'idle', terminal: { runId, startedAt, endedAt }, ...(gracefulRound ? { gracefulRound: true } : {}) }
        : { state: 'idle', snapshotUnconfirmed: true };
    }
    if (m.stopRequested === true && r.gracefulRound?.round === m.round && inGracefulRound(r, r.gracefulRound?.scope))
      return { state: 'active', gracefulRound: true };
    if (r.recovered || r.controller.signal.aborted || r.unsettledMutation || m.resourceBlocked
      || m.cleanupPending !== false || m.runtimeCleanupPending !== false || m.indeterminate !== false || m.finalizing !== false) return unknown;
    if (m.stopRequested === true) return { state: 'idle', snapshotUnconfirmed: true };
    if (m.state === 'queued' || m.state === 'running' && m.phase === 'setup') return { state: 'idle', snapshotUnconfirmed: true };
    if (m.state !== 'running' || !r.pipelinePending || m.error
      || !['working', 'verifying', 'submitting', 'between-rounds', 'standby', 'retrying'].includes(m.phase)) return unknown;
    return { state: 'active' };
  }

  function objectiveSettlementPending(r) {
    const m = r.meta;
    if (!m.privateAssignment?.objectiveId || !uncertainObjective(m)) return false;
    if (!isRunFullySettled(r)) return true;
    if (m.state === 'stopped' && (m.stopRequested || m.error?.code === 'EXPLICIT_STOP')) return false;
    if (m.state !== 'failed') return true;
    // A stopped worker need not receive feedback for an already settled submission.
    if (!m.sendingInput) return !m.stopRequested;
    const worker = m.sessions.findLast(s => s.role === 'worker');
    // A busy preflight runs before sessions.send. The accepted receipt belongs
    // to the running prompt, not the blocked input. Never infer this on a lost receipt.
    const blockedSteer = m.error?.code === 'TOOL_SELECTION_UNCONFIRMED'
      && worker?.state === 'stopped' && worker.sendState === 'accepted';
    if (!blockedSteer && !['not-sent', 'rejected'].includes(worker?.sendState)) return true;
    const { sendingInput, ...rest } = m;
    return uncertainObjective(rest);
  }

  function recoveryPending(r) {
    return workerSettlementPending(r) || !ACTIVE.has(r.meta.state) && objectiveSettlementPending(r);
  }

  // Trusted backend only. Read the current generation's memory; never recover,
  // reconcile, authorize, or expose candidate/model/session contents here.
  function projectWorkerDiagnosticFromRun(projectId, runId, r) {
    const m = r.meta;
    contextId(m.workerId);
    check(m.runId === runId && m.projectId === projectId && m.mode === 'project-worker', 'PROJECT_WORKER_MISMATCH');
    const own = (value, key) => (value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined);
    const safeReason = (value) => {
      const code = own(value, 'code');
      return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'RESEARCH_RECOVERY_UNKNOWN';
    };
    const flag = (value) => (typeof value === 'boolean' ? value : 'unknown');
    const pendingMutationCount = Array.isArray(m.pendingMutations) ? m.pendingMutations.length : 'unknown';
    const warnings = recoveryErrors.filter((warning) => warning.runId === runId);
    // A Worker can resume after a completed Verifier. Never look past a
    // newer Worker or an unsuccessful Verifier (also SESSION_NOT_COMPLETED in 2.0.2).
    const sessionFailure = m.state === 'failed'
      && objectiveSessionFailure(m, m.sessions.findLast(s => s.role === 'worker' || s.state !== 'completed'));
    if (r.terminalTimedOut && deferredAdmissionUnreconciled(r)) warnings.push({ runId, error: { code: 'CONTROL_TIMEOUT' } });
    return {
      projectId, runId, workerId: m.workerId, mode: m.mode, state: m.state,
      workerToolFailures: workerFailures(m),
      ...(m.privateAssignment && { researcher: runResearcherName(m), assignmentVersion: m.assignmentVersion, handoffRecorded: !!m.handoff,
        firstRequest: m.sessions.some(e => e.role === 'worker' && e.sendState === 'accepted'),
        verifying: m.phase === 'verifying' || candidatePending(m),
        ...(m.privateAssignment.objectiveId && { objectiveId: m.privateAssignment.objectiveId,
          objectiveRecoveryPending: interruptedObjective(m),
          ...(sessionFailure && (m.error?.code === sessionFailure.code || m.error?.code === 'SESSION_NOT_COMPLETED') && { sessionFailure }),
          ...(m.lastResponseFailure && { lastResponseFailure: {
            source: ['worker', 'verifier', 'registration'].includes(m.lastResponseFailure.source) ? m.lastResponseFailure.source : 'unknown',
            code: safeReason(m.lastResponseFailure), modelTurn: Number.isSafeInteger(m.lastResponseFailure.modelTurn) ? m.lastResponseFailure.modelTurn : null,
          } }),
          phase: m.phase, standby: !!m.standbyReason, standbyReason: m.standbyReason, queuedMessages: m.inbox.length }),
        factRegistered: Array.isArray(m.verifiedFactIds) && m.verifiedFactIds.length > 0 }),
      error: m.error ? { code: safeReason(m.error) } : null,
      cleanupPending: m.cleanupPending === true || m.runtimeCleanupPending === true ? true
        : m.cleanupPending === false && m.runtimeCleanupPending === false ? false : 'unknown',
      runtimeCleanupPending: flag(m.runtimeCleanupPending), indeterminate: flag(m.indeterminate),
      resourceBlocked: resourceBlockedFlag(own(m, 'resourceBlocked')),
      taskCreatePending: flag(own(m, 'taskCreatePending')), schedulePending: flag(own(m, 'schedulePending')),
      // Existing cleanWorkerTerminal legacy contract permits only this absence.
      taskSettlementPending: own(m, 'taskSettlementPending') === undefined ? false : flag(own(m, 'taskSettlementPending')),
      coreTaskCreatePending: flag(m.coreTaskCreatePending), coreTaskSettlementPending: flag(m.coreTaskSettlementPending),
      coordinatorActive: coordinatorBusy(r), finalizing: flag(m.finalizing), recoveryUnsettled: recoveryPending(r),
      pendingMutationCount,
      unsettledMutation: r.unsettledMutation === true || candidatePending(m) || typeof pendingMutationCount === 'number' && pendingMutationCount > 0
        ? true : pendingMutationCount === 'unknown' ? 'unknown' : false,
      recoveryWarnings: warnings.slice(-64).map((warning) => ({ runId, error: { code: safeReason(warning.error) } })),
    };
  }

  function projectWorkerDiagnostic(projectId, runId) {
    return projectWorkerDiagnosticFromRun(projectId, runId, projectWorker(projectId, runId));
  }

  async function readProjectWorkerDiagnostic(projectId, runId) {
    contextId(projectId); contextId(runId);
    const current = runs.get(runId);
    if (current) {
      check(current.meta.mode === 'project-worker' && current.meta.projectId === projectId, 'PROJECT_WORKER_MISMATCH');
      return projectWorkerDiagnosticFromRun(projectId, runId, current);
    }
    const prior = await readPriorRun(runId, (m) => check(m?.mode === 'project-worker' && m.projectId === projectId && m.runId === runId, 'PROJECT_WORKER_MISMATCH'));
    return projectWorkerDiagnosticFromRun(projectId, runId, prior);
  }

  // One cleanup job shared with legacy stop. Admission belongs to each entry;
  // the first caller's guard and immutable target proof belong to the job.
  function recoveryCheck(r, firstGuard = () => {}, strict = false) {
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
        check(!job.invalid && (!strict || !isDisposed()) && !r.reconciling && runs.get(runId) === r && r.meta === meta && targets() === targetProof
          && (!strict || cleanWorkerTerminal(meta) && !r.persistenceFailed)
          && sets.every(([key, set, members]) => r[key] === set && set.size === members.length && members.every((value) => set.has(value)))
          && scalars.every(([key, value]) => r[key] === value), 'RECHECK_GUARD_INVALID');
        const result = firstGuard();
        if (result && typeof result.then === 'function') { Promise.resolve(result).catch(() => {}); throw failure('RECHECK_GUARD_ASYNC'); }
        check(result !== false, 'RECHECK_GUARD_INVALID');
      } catch (error) {
        // After the completion barrier this is validation only: a late caller
        // cannot revoke the completed job or resurrect its fence/warnings.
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
    if (typeof sdk.sessions?.archive === 'function') host.sessions.archive = forward('sessions', 'archive');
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
        await reconcile(cleanup, host, { allowEvictedSettledTasks: true });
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
          for (let i = recoveryErrors.length - 1; i >= 0; i--) if (recoveryErrors[i].runId === runId
            && recoveryErrors[i].error?.code === 'RECOVERY_CLEANUP_PENDING') recoveryErrors.splice(i, 1);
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
    if (!r && deferHistoricalWork) {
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
    check(r, 'RECHECK_RUN_NOT_LOADED');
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
    if (loadedDeferred) { callerGuard(); runs.set(runId, r); }
    const { checking, initiated } = recoveryCheck(r, callerGuard, true), job = checking.recheck;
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
    'WORKER_SETTLEMENT_UNCONFIRMED',
  ]);

  function isPureCleanupOnlyRun(r, blockersBefore) {
    const m = r.meta;
    const hasCleanupResidue = blockersBefore.some(b => CLEANUP_ONLY_BLOCKERS.has(b.code))
      || (blockersBefore.some(b => b.code === 'RECOVERY_UNSETTLED') && Array.isArray(m.cleanupErrors) && m.cleanupErrors.length > 0);
    const prefix = `math-research:${m.runId}:`;
    const hasValidSessions = Array.isArray(m.sessions)
      && m.sessions.every(s => typeof s.sessionId === 'string' && s.sessionId.length > 0
        && typeof s.agentId === 'string' && s.agentId.length > 0
        && typeof s.kind === 'string' && s.kind.startsWith(prefix) && /^\d+$/.test(s.kind.slice(prefix.length))
        && (!m.selections || m.selections[s.role]?.agentId === s.agentId)
        && (!s.binding || (s.binding.runId === m.runId && s.binding.projectId === m.projectId
          && ['role', 'agentId', 'cwd', 'sessionId', 'sessionPath', 'submissionId'].every(key => s.binding[key] === s[key])))
        && s.submitted !== true && s.sendPending !== true
        && ['accepted', 'not-sent', 'rejected'].includes(s.sendState))
      && new Set(m.sessions.map(s => s.sessionId)).size === m.sessions.length
      && new Set(m.sessions.map(s => s.kind)).size === m.sessions.length;
    return hasCleanupResidue
      && blockersBefore.every(b => CLEANUP_ONLY_BLOCKERS.has(b.code) || b.code === 'RECOVERY_UNSETTLED')
      && !ACTIVE.has(m.state)
      && ['failed', 'stopped', 'interrupted'].includes(m.state)
      && !interruptedObjective(m)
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
      && !m.submissions.some(sub => !['accepted', 'rejected', 'not-recorded', 'interrupted'].includes(sub?.state))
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
      if (!r && deferHistoricalWork) {
        try {
          r = await readPriorRun(runId, (m) => check(m?.mode === 'project-worker' && m.projectId === projectId
            && m.workerId === workerId && m.runId === runId, 'RECONCILE_RUN_MISMATCH'));
          loadedDeferred = true;
        } catch (error) {
          const errCode = error?.code === 'RUN_NOT_FOUND' ? 'RUN_NOT_FOUND' : error?.code || 'RECOVERY_RECORD_INVALID';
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
      if (!r) {
        results.push({
          workerId, runId, state: 'missing', status: 'blocked', settled: false, persisted: false,
          blockers: [{ kind: 'run', code: 'RUN_NOT_FOUND' }], missingEvidence: ['RUN_NOT_FOUND'],
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 }, view: null,
        });
        continue;
      }
      check(r.meta.mode === 'project-worker' && r.meta.projectId === projectId && r.meta.workerId === workerId && r.meta.runId === runId, 'RECONCILE_RUN_MISMATCH');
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
        if (loadedDeferred && !cleanupOnly) { callerGuard(); runs.set(runId, r); }
        results.push({
          workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
          status: 'already-settled', settled: true, persisted: false,
          blockers: [], missingEvidence: [],
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 },
          view: view(r),
        });
        continue;
      }
      const deferredActive = r.deferredHistory === true && r.recovered === true && ACTIVE.has(r.meta.state);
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
      if (cleanupOnly && !isPureCleanupOnlyRun(r, blockersBefore)) {
        results.push({
          workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
          status: 'skipped-non-cleanup', settled: false, persisted: false,
          blockers: blockersBefore, missingEvidence: [],
          mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 },
          view: view(r),
        });
        continue;
      }
      if (loadedDeferred) { callerGuard(); runs.set(runId, r); }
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
      if (typeof sdk.sessions?.archive === 'function') host.sessions.archive = forward('sessions', 'archive');
      const cleanup = runtime(copy(r.meta));
      cleanup.recoveryReadOnly = true;
      if (r.deferredHistory) projectPreparations.delete(projectId);
      r.reconciling = true;
      let verificationError = null;
      let missingEvidence = [];
      try {
        if (draftOwner) {
          // Only the submission is unsettled. Observe the old owner; do not abort
          // a session or fail a task to manufacture evidence for closing a draft.
          const batch = { confirmed: new Map() };
          await bounded(verifyTerminalWorkers([cleanup], callerGuard, batch));
          if (batch.confirmed.has(cleanup)) {
            for (const s of cleanup.meta.sessions) {
              if (naturallyCompletedSession(s) && (!s.abortOutcome || s.abortOutcome === 'not-requested')) {
                s.abortOutcome = 'idle-confirmed';
              }
            }
            cleanup.meta.recovery = { schedules: true, tasks: true, coreTasks: true, sessions: true };
          } else {
            cleanup.meta.recovery = null;
            verificationError = batch.errors?.get(cleanup) ?? null;
          }
        } else await reconcile(cleanup, host, { allowUnlistedKnownTasks: true, allowUnconfirmedSend: !cleanupOnly });
        callerGuard();
        if (cleanup.meta.recovery?.schedules !== true || cleanup.scheduleIds.size > 0) missingEvidence.push('HOST_SCHEDULES_UNCONFIRMED');
        if (cleanup.meta.recovery?.tasks !== true || cleanup.meta.taskCreatePending || cleanup.meta.taskSettlementPending) missingEvidence.push('HOST_ROOT_TASK_UNCONFIRMED');
        if (cleanup.meta.recovery?.coreTasks !== true || cleanup.meta.coreTaskCreatePending || cleanup.meta.coreTaskSettlementPending) missingEvidence.push('HOST_CORE_TASK_UNCONFIRMED');
        if (cleanup.meta.recovery?.sessions !== true
          || cleanup.meta.sessions.some((s) => s.cleanupPending || !confirmedSessionStop(s) || (s.sessionId && !(typeof s.sessionPath === 'string' && s.sessionPath)))) {
          missingEvidence.push('HOST_SESSIONS_UNCONFIRMED');
        }
        if (missingEvidence.length > 0) {
          results.push({
            workerId, runId, state: r.meta.state, phase: r.meta.phase, error: r.meta.error ? { code: r.meta.error.code } : null,
            status: 'insufficient-evidence', settled: false, persisted: false,
            blockers: inspectWorkerRunBlockers(cleanup), missingEvidence,
            ...(verificationError ? { verificationError } : {}),
            mutationAttempts,
            view: view(r),
          });
          continue;
        }
        // All Host tasks, schedules, core tasks, and sessions are confirmed terminal/stopped.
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
          m.recovery = copy(cleanup.meta.recovery);
          m.reconciledAt = now;
          if (cleanup.meta.delivery && (!m.delivery
            || ['pending', 'failed', 'unknown'].includes(m.delivery.state) && !['failed', 'unknown'].includes(cleanup.meta.delivery.state))) {
            m.delivery = copy(cleanup.meta.delivery);
          }
          const keptSessions = [];
          for (let i = 0; i < m.sessions.length; i++) {
            const dst = m.sessions[i], src = cleanup.meta.sessions[i];
            if (!dst.sessionId && !src?.sessionId && src?.abortOutcome === 'idle-confirmed') {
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
            if (src?.abortOutcome) dst.abortOutcome = src.abortOutcome;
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
        for (let i = recoveryErrors.length - 1; i >= 0; i--) {
          if (recoveryErrors[i].runId === runId && recoveryErrors[i].error?.code === 'RECOVERY_CLEANUP_PENDING') recoveryErrors.splice(i, 1);
        }
      } finally { r.reconciling = false; }
      callerGuard();
      const m = r.meta;
      results.push({
        workerId, runId, state: m.state, phase: m.phase, error: m.error ? { code: m.error.code } : null,
        status: 'settled', settled: true, persisted: true,
        blockers: inspectWorkerRunBlockers(r), missingEvidence: [],
        mutationAttempts,
        view: view(r),
      });
    }
    return { projectId, mode, runs: results };
  }

  /** Live-sync updated branch closure facts into any active refinement Worker runs on the same branch. */
  function syncRefinementScope(projectId, branchId, allowedFactIds, forbiddenFactIds = null) {
    if (isDisposed() || typeof projectId !== 'string' || typeof branchId !== 'string' || !Array.isArray(allowedFactIds)) return 0;
    const validAllowed = allowedFactIds.filter((f) => typeof f === 'string' && FID.test(f));
    const validForbidden = Array.isArray(forbiddenFactIds) ? forbiddenFactIds.filter((f) => typeof f === 'string' && FID.test(f)) : null;
    let updated = 0;
    for (const r of runs.values()) {
      const m = r.meta;
      if (r.recovered || m.mode !== 'project-worker' || m.projectId !== projectId
        || m.refinementScope?.branchId !== branchId || !ACTIVE.has(m.state)) continue;
      const mergedAllowed = [...new Set([...m.refinementScope.allowedFactIds, ...validAllowed])];
      const nextForbidden = validForbidden !== null ? [...new Set(validForbidden)] : m.refinementScope.forbiddenFactIds;
      const changed = mergedAllowed.length !== m.refinementScope.allowedFactIds.length
        || mergedAllowed.some((id, idx) => m.refinementScope.allowedFactIds[idx] !== id)
        || (validForbidden !== null && (nextForbidden.length !== m.refinementScope.forbiddenFactIds.length
          || nextForbidden.some((id, idx) => m.refinementScope.forbiddenFactIds[idx] !== id)));
      if (!changed) continue;
      m.refinementScope.allowedFactIds = mergedAllowed;
      if (validForbidden !== null) m.refinementScope.forbiddenFactIds = nextForbidden;
      updated += 1;
      void persist(r).catch(() => {});
    }
    return updated;
  }

  function clearOnDispose() {
    nonces.clear();
    dashboardTerminalObservers.clear();
    workerSettlementObservers.clear();
    workerEventObservers.clear();
  }

  return Object.freeze({
    runs,
    nonces,
    recoveryErrors,
    unconfirmedWorkers,
    projectDashboardWrites,
    admittedProjects,
    isDataRootFailed: () => dataRootFailed,
    getActive: () => active,
    setActive: (r) => { active = r; },
    clearOnDispose,
    notifyWorkerEvent,
    subscribeProjectDashboardTerminal: (fn) => subscribe(dashboardTerminalObservers, fn),
    subscribeProjectWorkerSettlement: (fn) => subscribe(workerSettlementObservers, fn),
    subscribeProjectWorkerEvents: (fn) => subscribe(workerEventObservers, fn),
    releaseCoordinator,
    persist,
    ensure,
    assertRound,
    view,
    unschedule,
    delivery,
    settleCoreTask,
    reconcile,
    recover,
    readPriorRun,
    prepareObjectiveRecovery,
    prepareProjectHistory,
    confirmProjectAdmission,
    confirmGlobalResearchIdle,
    owned,
    status,
    projectWorker,
    projectWorkerStatus,
    prepareProjectWorkerHistory,
    inGracefulRound,
    cleanGracefulStop,
    projectWorkerMonitor,
    objectiveSessionFailure,
    projectWorkerDiagnostic,
    readProjectWorkerDiagnostic,
    recoveryCheck,
    projectWorkerRecheck,
    projectWorkerReconcile,
    projectDashboardHistorySeal,
    projectDashboardHistoricalCleanup,
    projectDashboardWriteState,
    syncRefinementScope,
  });
}
