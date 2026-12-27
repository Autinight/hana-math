import { runResearcherName } from '../project-workers.mjs';
import { submissionProjection } from '../submission-diagnostics.mjs';
import { workerFailures } from './worker-failures.mjs';
import { interruptedObjective, uncertainObjective } from './objective-recovery.mjs';
import { researchSessionDiagnostics } from '../research-sessions.mjs';
import { contextId } from '../context-service.mjs';
import { resourceBlockedFlag } from '../worker-stop-reconciliation.mjs';
import {
  taskIdValid,
  ACTIVE,
  copy,
  object,
  check,
  resultCleanupInfo,
  errorInfo,
  candidatePending,
  candidateProjection,
  coordinatorBusy,
  diagnosticCode,
  workerSubmissions,
  objectiveWorkEnded,
  deferredAdmissionUnreconciled,
  workerSettlementPending,
  isRunFullySettled,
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

export function objectiveSessionFailure(m, entry, snapshot = entry) {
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

function recoveryWarnings(r) {
  return r.terminalTimedOut && deferredAdmissionUnreconciled(r)
    ? [{ runId: r.meta.runId, error: { code: 'CONTROL_TIMEOUT' } }] : [];
}

export function view(r) {
  const diagnostics = submissionProjection(r.meta.submissionDiagnostics, r.meta.executionPolicy);
  if (r.persistenceFailed) diagnostics.recordingComplete = false;
  return copy({
    runId: r.meta.runId, projectId: r.meta.projectId, taskId: r.meta.taskId,
    ...(r.meta.privateAssignment && { researcher: runResearcherName(r.meta) }),
    ...(r.meta.privateAssignment?.objectiveId && { objectiveWorkEnded: objectiveWorkEnded(r) }),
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
    recoveryWarnings: recoveryWarnings(r),
    theoremEstablished: false,
  });
}

export function objectiveSettlementPending(r) {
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
export function projectWorkerDiagnosticFromRun(projectId, runId, r) {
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
  // A Worker can resume after a completed Verifier. Never look past a
  // newer Worker or an unsuccessful Verifier (also SESSION_NOT_COMPLETED in 2.0.2).
  const sessionFailure = m.state === 'failed'
    && objectiveSessionFailure(m, m.sessions.findLast(s => s.role === 'worker' || s.state !== 'completed'));
  return {
    projectId, runId, workerId: m.workerId, mode: m.mode, state: m.state,
    workerToolFailures: workerFailures(m),
    ...(m.privateAssignment && { researcher: runResearcherName(m), assignmentVersion: m.assignmentVersion,
      firstRequest: m.sessions.some(e => e.role === 'worker' && e.sendState === 'accepted'),
      verifying: m.phase === 'verifying' || candidatePending(m),
      ...(m.privateAssignment.objectiveId && { objectiveId: m.privateAssignment.objectiveId,
        objectiveRecoveryPending: interruptedObjective(m), objectiveWorkEnded: objectiveWorkEnded(r),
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
    recoveryWarnings: recoveryWarnings(r),
  };
}
