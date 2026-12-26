import { createHash } from 'node:crypto';
import { matchesWorkerTools, readWorkerAssignment } from '../worker-context.mjs';
import { createPrivatePool, memberState, POOL_ROOT, requirePool as check } from '../private-pool.mjs';
import { assignmentMatchesRun } from '../project-workers.mjs';
import { readFastSessionInfo } from '../research-session-info.mjs';
import { researcherStatus } from '../researcher-host.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const validKey = key => typeof key === 'string' && /^d[a-f0-9]{20}$/.test(key);

export async function confirmAssignment(sdk, meta, { startup = false } = {}) {
  const a = meta.privateAssignment;
  check(validKey(a?.id) && assignmentMatchesRun(meta), 'POOL_ASSIGNMENT_INVALID');
  return createPrivatePool(sdk).transaction(async ({ index }) => {
    const active = index.reservations[a.id], grant = index.grants[a.projectId];
    const member = grant?.members.find(m => m.id === a.person && m.membership === a.membership);
    check(member && active?.person === a.person && active.membership === a.membership
      && active.projectId === a.projectId && active.attempt === a.attempt
      && active.version === a.version && active.sha256 === a.sha256 && active.taskSha === a.taskSha
      && active.kind === a.kind && active.objectiveId === a.objectiveId && active.profileRevision === a.profileRevision
      && active.branchId === a.branchId && active.taskId === a.taskId, 'POOL_ASSIGNMENT_STALE');
    if (startup) check(memberState(index, meta.projectId, member).accepting
      && index.people[a.person].romanName === a.romanName, 'POOL_DECISION_STALE');
    check(!meta.stopRequested && !active.stopping, 'POOL_STOP_REQUESTED');
    return active;
  });
}

// The stored request preserves original whitespace. Workspace TASK.md has
// its own final-newline convention and a separate digest and inode witness.
export async function exactAssignment(store, meta, cwd, guard) {
  const a = meta.privateAssignment, key = a.id;
  check(validKey(key) && assignmentMatchesRun(meta), 'POOL_ASSIGNMENT_INVALID');
  const request = await store.readJson(`${POOL_ROOT}/requests/${a.projectId}/${key}.json`);
  guard();
  check(request.projectId === a.projectId && request.person === a.person && request.key === key
    && typeof request.assignment === 'string' && digest(request.assignment) === a.taskSha
    && request.attempt === a.attempt,
  'POOL_ASSIGNMENT_INVALID');
  const value = await readWorkerAssignment(store, { projectId: a.projectId, workerId: a.person, cwd }, guard);
  guard();
  const task = request.assignment;
  check(value.task === (task.endsWith('\n') ? task : task + '\n') && digest(value.task) === a.sha256
    && value.taskIdentity === a.taskIdentity && value.receiptIdentity === a.receiptIdentity,
  'POOL_ASSIGNMENT_INVALID');
  return { section: 'assignment', task };
}

export async function verifyWorkerSend(sdk, store, meta, entry, snapshot, guard, delivery) {
  const opening = meta.privateAssignment.objectiveId && entry.setupPending === true && entry.modelTurn === 1;
  const steering = delivery === 'steer';
  if (opening) {
    const { binding } = entry;
    check(entry.sendPending && entry.sendState === 'pending' && entry.role === 'worker'
      && binding?.active && binding.runId === meta.runId && binding.objectiveId === meta.privateAssignment.objectiveId
      && binding.projectId === meta.projectId && binding.workerId === meta.workerId && entry.agentId === meta.selections.worker.agentId
      && entry.kind === `math-research:${meta.runId}:${meta.sessions.indexOf(entry)}`
      && ['role', 'sessionId', 'sessionPath', 'agentId', 'cwd', 'assignmentVersion'].every(key => binding[key] === entry[key]),
    'POOL_INSTANCE_UNCONFIRMED');
    let sessionListEvidence = 'skipped';
    try {
      const info = await readFastSessionInfo(sdk, { sessionId: entry.sessionId });
      check(info.lifecycle === 'active' && info.path === entry.sessionPath && info.agentId === entry.agentId
        && info.cwd === entry.cwd && (info.kind === undefined || entry.kind === info.kind), 'POOL_INSTANCE_UNCONFIRMED');
    } catch (error) {
      if (error?.code === 'SESSION_INFO_INVALID' && error?.sessionInfoReason === 'get.missing') {
        sessionListEvidence = 'missing';
      } else {
        throw error;
      }
    }
    guard();
    entry.sessionListEvidence = sessionListEvidence;
  } else {
    let info;
    try {
      info = await readFastSessionInfo(sdk, { sessionId: entry.sessionId });
    } catch (error) {
      guard();
      if (steering) return false;
      throw error;
    }
    if (!(info.lifecycle === 'active' && info.path === entry.sessionPath && info.agentId === entry.agentId
      && info.cwd === entry.cwd && (info.kind === undefined || entry.kind === info.kind))) {
      if (steering) return false;
      check(false, 'POOL_INSTANCE_UNCONFIRMED');
    }
    guard();
  }
  let tools, status, task;
  try {
    [tools, status, task] = await Promise.all([
      sdk.sessions.getToolSelection({ sessionId: entry.sessionId }),
      researcherStatus(sdk, meta.selections.worker, { refinement: !!meta.refinementScope,
        leader: snapshot?.requested?.includes('objective_report') }),
      sdk.tasks.get(meta.taskId),
    ]);
  } catch (error) {
    guard();
    if (steering) return false;
    throw error;
  }
  guard();
  const ready = status.appEnabled && status.resolvedMode === 'full' && !status.disabledTools.length
    && matchesWorkerTools(entry.sessionId, tools, snapshot, !opening && !steering);
  if (steering && !ready) return false;
  check(ready, 'TOOL_SELECTION_UNCONFIRMED');
  check(task?.pluginId === 'hana-math' && task.scope === 'session' && task.delivery === 'next-step'
    && task.taskId === meta.taskId && task.metadata?.researchRunId === meta.runId && ['pending', 'running'].includes(task.status)
    && task.parentSessionId === meta.owner?.sessionId && task.parentSessionPath === meta.owner.sessionPath
    && meta.privateAssignment.actor === meta.owner.sessionId, 'OWNER_UNCONFIRMED');
  await exactAssignment(store, meta, entry.cwd, guard);
  await confirmAssignment(sdk, meta);
  guard();
  return true;
}
