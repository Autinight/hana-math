import { contextId } from '../context-service.mjs';
import { RUN_RESOURCE_FLAGS, runSettlementState } from '../worker-stop-reconciliation.mjs';
import { isResearcherId } from '../project-workers.mjs';
import {
  object,
  failure,
  check,
  fields,
  code,
  workersOf,
  startupSettled,
  workerRecordValid,
  invocation,
  coreUnsettled,
} from './primitives.mjs';

export function createProjectDoctor({
  damaged, get, openForBusiness, bounded, authorize, readWorkerDiagnostic, goalDiagnostic, authorizedNames,
}) {
  async function doctorOnce(args, ctx) {
    fields(args, ['projectId']); const projectId = contextId(args.projectId); invocation(ctx);
    if (damaged.has(projectId)) return { projectId, state: 'invalid', error: { code: 'PROJECT_RECORD_INVALID' } };
    const p = get(projectId), main = p.meta.main, core = p.core;
    const keys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed'];
    const identity = Object.fromEntries(keys.map(key => [key, main?.[key]]));
    const memory = () => JSON.stringify({ meta: p.meta, records: [...p.records], persistenceFailed: p.persistenceFailed,
      coreBlocked: p.coreBlocked, control: p.control, coreBusy: p.coreBusy, jobs: p.jobs.size,
      coreWaiting: p.coreWaiting.size, coreQueue: p.coreQueue.length, coreDraining: p.coreDraining });
    const before = memory(), writes = [p.writes, p.coreWrites, p.targetWrites];
    const guard = () => {
      openForBusiness(); check(get(projectId) === p && p.meta.main === main && p.core === core
        && keys.every(key => main?.[key] === identity[key]), 'PROJECT_MAIN_DENIED');
      check(memory() === before && writes[0] === p.writes && writes[1] === p.coreWrites && writes[2] === p.targetWrites, 'PROJECT_DOCTOR_CHANGED');
    };
    guard(); const actor = await bounded(authorize(p, ctx, false, guard, { readOnly: true })); guard();
    const own = (value, key) => value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
    const flag = value => typeof value === 'boolean' ? value : 'unknown';
    const uint = value => Number.isSafeInteger(value) && value >= 0;
    const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : null;
    const errorCode = value => safeCode(typeof value === 'string' ? value : own(value, 'code'));
    const clear = value => value === 'unknown' ? 'unknown' : !value;
    const all = values => values.includes(false) ? false : values.every(value => value === true) ? true : 'unknown';
    const issues = new Set(), runs = [], owners = new Map();
    let runReferenceState = true;
    const workerCandidates = workersOf(p.meta);
    const workers = workerCandidates.filter(worker => object(worker) && isResearcherId(worker.workerId) && workerRecordValid(worker, worker.workerId));
    const workerRecordsKnown = workers.length === workerCandidates.length;
    if (!workerRecordsKnown) runReferenceState = 'unknown';
    const addRun = (runId, workerId) => {
      if (runId === null || runId === undefined) return;
      if (typeof runId !== 'string' || !/^run-[a-z0-9][a-z0-9-]{0,59}$/.test(runId) || !isResearcherId(workerId)) { runReferenceState = 'unknown'; issues.add('PROJECT_DOCTOR_RUN_REFERENCE_INVALID'); return; }
      if (!owners.has(runId)) owners.set(runId, new Set()); owners.get(runId).add(workerId);
    };
    if (!workerRecordsKnown) issues.add('PROJECT_DOCTOR_PROJECT_UNKNOWN');
    for (const worker of workers) {
      for (const runId of worker.runs) addRun(runId, worker.workerId);
      addRun(worker.lastRun, worker.workerId); addRun(worker.start.runId, worker.workerId);
    }
    const history = p.meta.assignmentHistory?.assignments;
    if (Array.isArray(history)) for (const assignment of history) addRun(own(assignment, 'lastRun'), own(assignment, 'workerId'));
    else if (p.meta.assignmentHistory !== undefined) { runReferenceState = 'unknown'; issues.add('PROJECT_DOCTOR_HISTORY_UNKNOWN'); }
    const runFlags = RUN_RESOURCE_FLAGS;
    for (const [runId, workerIds] of [...owners].sort(([a], [b]) => a.localeCompare(b))) {
      const workerId = workerIds.size === 1 ? [...workerIds][0] : null;
      const row = { runId, workerId, state: 'unknown', error: null,
        ...Object.fromEntries(runFlags.map(key => [key, 'unknown'])), pendingMutationCount: 'unknown', unsettledMutation: 'unknown', recoveryWarnings: [] };
      let status, reason = workerId ? null : 'PROJECT_DOCTOR_RUN_OWNER_AMBIGUOUS';
      if (workerId) try { status = await readWorkerDiagnostic(projectId, runId); }
      catch (error) { reason = ['RUN_NOT_FOUND', 'RUN_INVALID', 'RUN_RECORD_INVALID'].includes(errorCode(error)) ? errorCode(error) : 'PROJECT_DOCTOR_RUN_UNAVAILABLE'; }
      guard();
      const state = own(status, 'state');
      if (!reason && ['missing', 'unknown'].includes(state)) { row.state = state; reason = state === 'missing' ? 'RUN_NOT_FOUND' : 'PROJECT_DOCTOR_RUN_UNKNOWN'; }
      if (!reason && (!['queued', 'running', 'finished', 'failed', 'stopped', 'interrupted'].includes(state)
        || own(status, 'projectId') !== projectId || own(status, 'runId') !== runId || own(status, 'workerId') !== workerId
        || own(status, 'mode') !== 'project-worker')) reason = 'PROJECT_DOCTOR_RUN_STATUS_INVALID';
      if (reason) { runReferenceState = 'unknown'; row.error = { code: reason }; issues.add(reason); }
      else {
        row.state = state; const failure = errorCode(own(status, 'error')); row.error = failure ? { code: failure } : null;
        if (actor === 'creator') row.researcher = own(status, 'researcher') ?? null;
        if (actor === 'creator' && own(status, 'lastResponseFailure')) row.lastResponseFailure = status.lastResponseFailure;
        if (actor === 'creator' && own(status, 'sessionFailure')) row.sessionFailure = status.sessionFailure;
        const failures = own(status, 'workerToolFailures');
        if (actor === 'creator' && Array.isArray(failures) && failures.length) row.workerToolFailures = failures;
        for (const key of runFlags) row[key] = flag(own(status, key));
        const count = own(status, 'pendingMutationCount'), pending = own(status, 'pendingMutations');
        row.pendingMutationCount = uint(count) ? count : Array.isArray(pending) ? pending.length : 'unknown';
        row.unsettledMutation = flag(own(status, 'unsettledMutation'));
        if (typeof row.pendingMutationCount === 'number' && row.pendingMutationCount > 0 || own(status, 'candidateSettlement') != null) row.unsettledMutation = true;
        const warnings = own(status, 'recoveryWarnings');
        if (Array.isArray(warnings)) for (const warning of warnings) if (own(warning, 'runId') === runId) {
          row.recoveryWarnings.push({ code: errorCode(own(warning, 'error')) ?? 'RESEARCH_RECOVERY_UNKNOWN' });
        }
        for (const key of [...runFlags, 'unsettledMutation']) if (row[key] !== false) issues.add(row[key] === true ? 'PROJECT_DOCTOR_UNSETTLED' : 'PROJECT_DOCTOR_UNKNOWN');
        if (row.pendingMutationCount !== 0) issues.add(row.pendingMutationCount === 'unknown' ? 'PROJECT_DOCTOR_UNKNOWN' : 'PROJECT_DOCTOR_UNSETTLED');
      }
      runs.push(row);
    }
    let corePending = false;
    try { if (core) corePending = flag(core.snapshot()?.pending); } catch { corePending = 'unknown'; }
    const coreClear = all([!p.coreBlocked, ![...p.records.values()].some(coreUnsettled), clear(corePending), !p.coreBusy, !p.coreDraining, p.coreQueue.length === 0, p.coreWaiting.size === 0]);
    if (coreClear !== true) issues.add(coreClear === false ? 'PROJECT_CORE_UNSETTLED' : 'PROJECT_DOCTOR_UNKNOWN');
    const goalMemory = goalDiagnostic(projectId), goalBefore = JSON.stringify(goalMemory);
    const goal = goalMemory === null ? null : { state: goalMemory.state, generation: goalMemory.generation ?? 'unknown',
      cleanupPending: flag(goalMemory.cleanupPending), sendState: goalMemory.sendState ?? 'unknown' };
    const runSettled = row => { const state = runSettlementState(row); return state === 'settled' ? true : state === 'pending' ? false : 'unknown'; };
    const runsSettled = all([runReferenceState, ...runs.map(runSettled)]);
    const workerClear = all([workerRecordsKnown ? true : 'unknown', ...workers.map(worker => {
      const assignment = ['unassigned', 'assigned'].includes(worker.assignment.state) ? true : worker.assignment.state === 'pending' ? false : 'unknown';
      const start = ['idle', 'settled'].includes(worker.start.state) ? true : worker.start.state === 'started'
        ? runSettled(runs.find(row => row.runId === worker.start.runId && row.workerId === worker.workerId))
        : worker.start.state === 'pending' ? false : 'unknown';
      for (const value of [assignment, start]) if (value !== true)
        issues.add(value === false ? 'PROJECT_DOCTOR_WORKER_UNSETTLED' : 'PROJECT_DOCTOR_WORKER_UNKNOWN');
      return all([assignment, start]);
    })]);
    const scalar = (value, allowed) => allowed.includes(value) ? value : 'unknown';
    const projectView = {
      taskCreation: scalar(p.meta.taskCreation, ['not-attempted', 'pending', 'confirmed']),
      taskSettlement: scalar(p.meta.taskSettlement, ['not-sent', 'pending', 'confirmed']),
      startup: { state: scalar(p.meta.startup?.state, ['not-sent', 'pending', 'accepted', 'rejected', 'skipped']) },
      scheduleCleanup: p.meta.scheduleCleanup == null ? null : {
        state: scalar(p.meta.scheduleCleanup.state, ['pending', 'confirmed', 'failed']), removed: flag(p.meta.scheduleCleanup.removed) },
      schedulePending: p.meta.scheduleId != null, jobsPending: p.jobs.size > 0, controlPending: flag(p.control),
    };
    const settledScalar = (value, expected) => value === 'unknown' ? 'unknown' : value === expected;
    const projectConditions = [
      settledScalar(projectView.taskCreation, 'confirmed'),
      settledScalar(projectView.taskSettlement, 'confirmed'),
      projectView.startup.state === 'unknown' ? 'unknown' : startupSettled(projectView.startup.state),
      all([!projectView.schedulePending, projectView.scheduleCleanup === null ? true
        : all([settledScalar(projectView.scheduleCleanup.state, 'confirmed'), projectView.scheduleCleanup.removed])]),
    ];
    for (const value of projectConditions) if (value !== true)
      issues.add(value === false ? 'PROJECT_DOCTOR_PROJECT_UNSETTLED' : 'PROJECT_DOCTOR_PROJECT_UNKNOWN');
    const projectClear = all([['ready', 'queued', 'unconfirmed'].includes(p.meta.state) ? p.meta.state === 'ready' : 'unknown',
      clear(flag(p.persistenceFailed)), !projectView.jobsPending, clear(projectView.controlPending), coreClear, ...projectConditions]);
    const goalSendClear = !goal ? true : goal.sendState === 'unknown' ? 'unknown'
      : ['none', 'accepted', 'rejected'].includes(goal.sendState);
    const goalClear = !goal ? true : all([clear(goal.cleanupPending), goalSendClear]);
    const goalReady = !goal || goal.state === 'active';
    if (goalClear === false && goal?.state !== 'invalid') issues.add('PROJECT_DOCTOR_GOAL_UNSETTLED');
    if (projectClear !== true) issues.add(projectClear === false ? 'PROJECT_DOCTOR_PROJECT_UNSETTLED' : 'PROJECT_DOCTOR_PROJECT_UNKNOWN');
    if (goal?.state === 'invalid') issues.add('MAIN_CONTROL_RECORD_INVALID');
    const blockingIssues = new Set(['PROJECT_DOCTOR_UNSETTLED', 'PROJECT_CORE_UNSETTLED',
      'MAIN_CONTROL_RECORD_INVALID', 'PROJECT_DOCTOR_PROJECT_UNSETTLED', 'PROJECT_DOCTOR_GOAL_UNSETTLED', 'PROJECT_DOCTOR_WORKER_UNSETTLED']);
    const issueHealth = all([...issues].map(code => blockingIssues.has(code) ? false : 'unknown'));
    const projectError = errorCode(p.meta.error);
    const result = { projectId, state: scalar(p.meta.state, ['queued', 'ready', 'unconfirmed']),
      error: projectError ? { code: projectError } : null, persistenceFailed: flag(p.persistenceFailed),
      ready: all([projectClear, workerClear, runsSettled, goalClear, goalReady, issueHealth]) };
    check(await bounded(authorize(p, ctx, false, guard, { readOnly: true })) === actor, 'PROJECT_OWNER_DENIED'); guard();
    check(JSON.stringify(goalDiagnostic(projectId)) === goalBefore, 'PROJECT_DOCTOR_CHANGED');
    const visible = actor === 'creator' ? null : await authorizedNames(projectId);
    guard();
    return { ...result, issues: [...issues], goal,
      runs: runs.filter(x => visible ? visible.has(x.workerId) : x.workerId)
        .map(({ workerId, ...other }) => visible ? { researcher: visible.get(workerId), ...other } : other) };
  }
  async function doctor(args, ctx) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await doctorOnce(args, ctx); }
      catch (cause) {
        if (cause?.code !== 'PROJECT_DOCTOR_CHANGED' || attempt === 2) throw cause;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  }
  return { doctor };
}
