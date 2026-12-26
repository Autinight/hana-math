import { assignmentMatchesRun, hasValidRunIdentity } from '../project-workers.mjs';
import { readResearchExecutionPolicy } from '../worker-policy.mjs';
import { contextId } from '../context-service.mjs';
import { assertResearchOwner } from '../research-bindings.mjs';
import {
  BASE,
  ACTIVE,
  FID,
  copy,
  object,
  failure,
  check,
  encoded,
  errorInfo,
  candidatePending,
  pathOf,
  runtime,
  validateRecoveryRuntime,
  assertWorkerAdmission,
  priorJournalSettled,
  workerSettlementRecorded,
} from './primitives.mjs';
import { view, projectWorkerDiagnosticFromRun } from './run-view.mjs';

export function createResearchRunStore({ store, isDisposed }) {
  const runs = new Map();

  function remember(r) {
    const id = r.meta.runId;
    check(!runs.has(id) || runs.get(id) === r, 'PROJECT_HISTORY_UNCONFIRMED');
    runs.set(id, r);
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

  async function readPriorRun(runId, authorize, { skipRetired = false } = {}) {
    contextId(runId);
    const current = runs.get(runId);
    if (current) { authorize(current.meta); return current; }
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
    prior.unsettledMutation = candidatePending(m);
    prior.recoveryUnsettled = !recorded && (!priorJournalSettled(m) || Object.hasOwn(m, 'workerSettledAt'));
    if (recorded || !prior.recoveryUnsettled && Number.isSafeInteger(m.reconciledAt) && m.reconciledAt > 0
      && ['schedules', 'tasks', 'coreTasks', 'sessions'].every((key) => m.recovery?.[key] === true)) {
      prior.deferredHistoryReconciled = true;
    }
    return prior;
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
    if (r.deferredHistory) remember(r);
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
    contextId(projectId); contextId(workerId); contextId(runId);
    check(typeof guard === 'function', 'INVALID_INPUT');
    assertWorkerAdmission(guard);
    const match = (m) => check(m?.mode === 'project-worker' && m.projectId === projectId
      && m.workerId === workerId && m.runId === runId, 'PROJECT_WORKER_MISMATCH');
    const r = await readPriorRun(runId, match);
    assertWorkerAdmission(guard);
    const installed = runs.get(runId);
    if (installed) match(installed.meta);
    else remember(r);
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

  /** Live-sync updated branch closure facts into any active refinement Worker runs on the same branch. */
  function syncRefinementScope(projectId, branchId, allowedFactIds, forbiddenFactIds = null) {
    if (isDisposed() || typeof projectId !== 'string' || typeof branchId !== 'string' || !Array.isArray(allowedFactIds)) return 0;
    const validAllowed = allowedFactIds.filter((f) => typeof f === 'string' && FID.test(f));
    const validForbidden = Array.isArray(forbiddenFactIds) ? forbiddenFactIds.filter((f) => typeof f === 'string' && FID.test(f)) : null;
    let updated = 0;
    for (const r of runs.values()) {
      const m = r.meta;
      if (r.deferredHistory || m.mode !== 'project-worker' || m.projectId !== projectId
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

  return Object.freeze({
    runs, remember, persist, ensure, assertRound, readPriorRun, owned, status, projectWorker,
    prepareProjectWorkerHistory, projectWorkerStatus, projectWorkerDiagnostic, readProjectWorkerDiagnostic,
    syncRefinementScope,
  });
}
