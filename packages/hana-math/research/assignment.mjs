import { createHash } from 'node:crypto';
import { readWorkerAssignment } from '../worker-context.mjs';
import { createPrivatePool, POOL_ROOT, requirePool as check } from '../private-pool.mjs';
import { isResearcherId } from '../project-workers.mjs';
import { readResearchSessionInfo } from '../research-session-info.mjs';
import { substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { referenceText } from '../project/roster.mjs';
import { researcherStatus } from '../researcher-host.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const validKey = key => typeof key === 'string' && /^d[a-f0-9]{20}$/.test(key);

export async function confirmAssignment(sdk, meta, { startup = false, allowStop = false } = {}) {
  const a = meta.privateAssignment;
  check(validKey(a?.id) && isResearcherId(a.person) && a.person === meta.workerId && a.projectId === meta.projectId
    && a.attempt === meta.runId && meta.assignmentVersion === a.version && a.version > 0, 'POOL_ASSIGNMENT_INVALID');
  return createPrivatePool(sdk).transaction(async ({ index }) => {
    const active = index.reservations[a.id], grant = index.grants[a.projectId];
    const member = grant?.members.find(m => m.id === a.person && m.membership === a.membership);
    check(member && active?.person === a.person && active.projectId === a.projectId && active.attempt === a.attempt
      && active.version === a.version && active.sha256 === a.sha256 && active.taskSha === a.taskSha
      && active.kind === a.kind && active.profileRevision === a.profileRevision, 'POOL_ASSIGNMENT_STALE');
    if (startup) check(member.accepting && member.revision === a.profileRevision && grant.revision === a.grantRevision
      && index.people[a.person]?.romanName === a.romanName, 'POOL_DECISION_STALE');
    check(allowStop || !active.stopping, 'POOL_STOP_REQUESTED');
    return active;
  });
}

// The stored request preserves original whitespace. Workspace TASK.md has
// its own final-newline convention and a separate digest and inode witness.
export async function exactAssignment(store, meta, cwd, guard) {
  const a = meta.privateAssignment, key = a.taskKey ?? a.id;
  check(validKey(key) && meta.assignmentVersion === a.version && meta.workerId === a.person
    && meta.projectId === a.projectId && meta.runId === a.attempt, 'POOL_ASSIGNMENT_INVALID');
  const base = `context/projects/${a.projectId}/workers/${a.person}`;
  const request = await store.readJson(`${POOL_ROOT}/requests/${a.projectId}/${key}.json`);
  guard();
  check(request.projectId === a.projectId && request.person === a.person && request.key === key
    && typeof request.assignment === 'string' && digest(request.assignment) === a.taskSha
    && (key === a.id ? request.attempt === a.attempt : request.target?.id === a.id && request.target.version === a.version - 1),
  'POOL_ASSIGNMENT_INVALID');
  const value = await readWorkerAssignment(store, { projectId: a.projectId, workerId: a.person, cwd }, guard);
  const [taskFile, receiptFile] = await Promise.all([store.fileIdentity(base + '/TASK.md'), store.fileIdentity(base + '/project-workspace.json')]);
  guard();
  const task = request.assignment;
  check(value.task === (task.endsWith('\n') ? task : task + '\n') && digest(value.task) === a.sha256
    && (value.subgoalId ?? null) === a.subgoalId && taskFile === a.taskIdentity && receiptFile === a.receiptIdentity,
  'POOL_ASSIGNMENT_INVALID');
  return { ...value, task };
}

export async function verifyWorkerSend(sdk, store, meta, entry, snapshot, guard) {
  const [info, tools, status, task] = await Promise.all([
    readResearchSessionInfo(sdk, { sessionId: entry.sessionId }),
    sdk.sessions.getToolSelection({ sessionId: entry.sessionId }),
    researcherStatus(sdk, meta.selections.worker, { refinement: !!meta.refinementScope }),
    sdk.tasks.get(meta.taskId),
  ]);
  guard();
  check(info.lifecycle === 'active' && info.path === entry.sessionPath && info.agentId === entry.agentId
    && info.cwd === entry.cwd && (!info.kind || entry.kind === info.kind), 'POOL_INSTANCE_UNCONFIRMED');
  check(status.appEnabled && status.resolvedMode === 'full' && !status.disabledTools.length
    && tools?.ok !== false && !tools?.error && tools?.sessionId === entry.sessionId && tools.effective === 'current'
    && tools.pendingToolNames === null && Array.isArray(tools.toolNames)
    && snapshot?.resolved?.length === tools.toolNames.length && snapshot.resolved.every(name => tools.toolNames.includes(name)),
  'TOOL_SELECTION_UNCONFIRMED');
  check(task?.pluginId === 'hana-math' && task.scope === 'session' && task.delivery === 'next-step'
    && task.taskId === meta.taskId && task.metadata?.researchRunId === meta.runId && ['pending', 'running'].includes(task.status)
    && task.parentSessionId === meta.owner?.sessionId && task.parentSessionPath === meta.owner.sessionPath
    && meta.privateAssignment.actor === meta.owner.sessionId, 'OWNER_UNCONFIRMED');
  await exactAssignment(store, meta, entry.cwd, guard);
  await confirmAssignment(sdk, meta);
  guard();
}

export function assignmentText(meta, task, refs) {
  const a = meta.privateAssignment, policy = meta.executionPolicy.workerPolicy;
  const template = meta.subgoalId ? templates.R1[0] : templates.R1[0].replace(' Check the objective and dependencies of the bound subgoal.', '');
  return [substitute(template, { romanName: a.romanName,
    subgoalTag: meta.subgoalId ? ' · subgoal ' + meta.subgoalId : '', round: meta.round,
    roundLimit: policy.maxRounds || 'unlimited', timeoutSeconds: policy.roundTimeoutSeconds,
    assignmentVersion: a.version, task }, 'R1'),
  meta.deadlineAt && `Run deadline ${new Date(meta.deadlineAt).toISOString()}.`, referenceText(refs)].filter(Boolean).join('\n\n');
}
