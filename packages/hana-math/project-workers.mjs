export const isResearcherId = id => typeof id === 'string' && /^person-[0-9a-f]{32}$/.test(id);
export const isResearcherName = name => typeof name === 'string'
  && /^[\p{Script=Latin} '’-]{1,32}$/u.test(name) && /\p{Script=Latin}/u.test(name);

export function assignmentMatchesRun(run) {
  const a = run.privateAssignment;
  return isResearcherId(a?.person) && a.person === run.workerId
    && typeof a.projectId === 'string' && a.projectId === run.projectId
    && typeof a.attempt === 'string' && a.attempt === run.runId
    && a.version === run.assignmentVersion && Number.isSafeInteger(a.version) && a.version > 0;
}

export function isPrivateWorkerRun(run) {
  if (run?.schemaVersion !== 2 || run.mode !== 'project-worker' || !assignmentMatchesRun(run)) return false;
  const a = run.privateAssignment, scope = run.refinementScope;
  if (a.kind === 'goal') return scope === undefined && typeof a.objectiveId === 'string' && !!a.objectiveId.trim();
  return a.kind === 'refinement' && a.objectiveId === undefined
    && typeof scope?.branchId === 'string' && scope.branchId === a.branchId
    && typeof scope.taskId === 'string' && scope.taskId === a.taskId;
}

export function hasValidRunIdentity(run) {
  // Timed research journals have no project-worker identity, even after workspace creation.
  return isPrivateWorkerRun(run) || run?.schemaVersion === 1 && !Object.hasOwn(run, 'mode')
    && !Object.hasOwn(run, 'workerId') && !Object.hasOwn(run, 'privateAssignment')
    && !Object.hasOwn(run, 'assignmentVersion') && !Object.hasOwn(run, 'refinementScope');
}

export function runResearcherName(run) {
  const name = run.privateAssignment?.romanName, worker = run.selections?.worker;
  return isPrivateWorkerRun(run) && isResearcherName(name) && worker?.source === 'private-pool'
    && worker.romanName === name ? name : null;
}
