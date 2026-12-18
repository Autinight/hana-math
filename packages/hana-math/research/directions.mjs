import { check, copy, candidatePending, failure } from './primitives.mjs';
import { message, referenceText, substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';

const staleAdmission = new Set([
  'INVALID_ID', 'RUN_NOT_FOUND', 'PROJECT_WORKER_MISMATCH',
  'PROJECT_DISPOSED', 'PROJECT_PERSISTENCE_FAILED', 'PROJECT_NOT_READY', 'PROJECT_SUPERSEDED_READONLY',
  'RUN_INACTIVE', 'DEADLINE_EXCEEDED', 'ROUND_DEADLINE_EXCEEDED',
  'RESEARCH_RESOURCE_BLOCKED', 'RESEARCH_PERSISTENCE_FAILED', 'RUNTIME_CLEANUP_PENDING',
]);

export function createDirections({ projectWorker, persist, ensure, coreCall }) {
  const eligible = (r, input) => {
    const m = r.meta;
    check(!m.stopRequested && m.state !== 'stopped', 'POOL_STOP_REQUESTED');
    check(m.privateAssignment?.kind === 'goal' && !m.refinementScope && m.privateAssignment.attempt === input.runId
      && m.workerId === input.workerId && m.assignmentVersion === input.version
      && r.acceptingDirections && !r.handoffPending && !r.handoffRequested && !m.finalizing && !m.verifiedFactIds?.length,
    'POOL_DECISION_STALE');
    ensure(r);
  };
  function steerProjectWorker(input, { assertCurrent, switchTask, confirm, matchesSubgoal }) {
    let r;
    try {
      r = projectWorker(input.projectId, input.runId);
      assertCurrent();
      eligible(r, input);
    } catch (error) {
      if (staleAdmission.has(error?.code)) throw failure('POOL_DECISION_STALE');
      throw error;
    }
    check(!r.direction, 'POOL_GUIDANCE_PENDING');
    r.direction = { input: copy(input), assertCurrent, switchTask, confirm, matchesSubgoal };
    return { state: input.reassign ? 'pending' : 'accepted' };
  }
  function detach(r) {
    r.acceptingDirections = false;
    const direction = r.direction;
    delete r.direction;
    return direction;
  }
  async function take(r, binding) {
    const direction = detach(r);
    if (!direction) return null;
    if (r.handoffRequested || r.handoffPending || r.meta.stopRequested) {
      await direction.confirm('undelivered', r.meta.stopRequested ? 'POOL_STOP_REQUESTED' : 'POOL_DECISION_STALE');
      return null;
    }
    check(!r.current && !r.roundSubmission && !r.operations.size && !r.unsettledMutation
      && !candidatePending(r.meta) && !r.meta.pendingMutations.length, 'POOL_ASSIGNMENT_STALE');
    try { direction.assertCurrent(); }
    catch { await direction.confirm('undelivered'); return null; }
    if (direction.input.reassign) {
      const { subgoalId } = direction.input;
      if (!subgoalId) return direction;
      const { subgoal } = await coreCall(r, binding, 'subgoal_get', { subgoalId });
      if (direction.matchesSubgoal(subgoal)) return direction;
      await direction.confirm('undelivered');
      return null;
    }
    const text = message('R2', { assignmentVersion: direction.input.version, guidance: direction.input.guidance });
    return { ...direction, text };
  }

  async function replace(r, direction, refs, guard) {
    const { input, switchTask } = direction;
    const current = r.meta.privateAssignment;
    const active = () => {
      ensure(r); guard(); direction.assertCurrent();
      check(current === r.meta.privateAssignment && current.version === input.version && !r.current && !r.meta.stopRequested
        && !r.handoffRequested && !r.handoffPending && !candidatePending(r.meta) && !r.operations.size, 'POOL_DECISION_STALE');
      return true;
    };
    active();
    const next = await switchTask(active);
    check(next.taskKey === input.key && next.attempt === current.attempt && next.person === current.person && next.version === current.version + 1,
      'POOL_ASSIGNMENT_STALE');
    const apply = meta => {
      meta.privateAssignment = copy({ ...current, ...next });
      meta.assignmentVersion = next.version;
      if (next.subgoalId) meta.subgoalId = next.subgoalId; else delete meta.subgoalId;
      meta.taskPreview = next.title;
      delete meta.displayTitle;
    };
    await persist(r, { commit: apply });
    r.roundFeedback = null;
    ensure(r);
    const subgoal = next.subgoalId ? 'Bound subgoal {{subgoalId}}' : 'No subgoal is bound.';
    const prompt = substitute(templates.R2[1].replace('Bound subgoal {{subgoalId}}', subgoal), {
      newVersion: next.version, oldVersion: input.version, newTask: input.task, subgoalId: next.subgoalId,
    }, 'R2');
    return [prompt, next.subgoalId && 'Check the new subgoal’s objective and dependencies.', referenceText(refs)]
      .filter(Boolean).join('\n\n');
  }
  return { steerProjectWorker, take, replace, detach };
}
