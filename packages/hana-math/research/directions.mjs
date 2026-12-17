// A Worker accepts an instruction only for a live attempt. Eligibility to
// switch is checked again after the current tool batch and candidate seal.
import { check, copy, candidatePending } from './primitives.mjs';
import { substitute, message } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { referenceText } from '../project/roster.mjs';

export function createDirections({ projectWorker, persist, ensure, coreCall }) {
  const eligible = (r, input) => {
    ensure(r);
    const m = r.meta;
    check(m.privateAssignment?.kind === 'goal' && !m.refinementScope && m.privateAssignment.attempt === input.runId
      && m.workerId === input.workerId && m.assignmentVersion === input.version
      && r.acceptingDirections && !r.handoffPending && !r.handoffRequested && !m.stopRequested && !m.finalizing,
    'POOL_DECISION_STALE');
  };
  async function steerProjectWorker(input, { assertCurrent, switchTask, confirm, matchesSubgoal }) {
    const r = projectWorker(input.projectId, input.runId);
    assertCurrent();
    eligible(r, input);
    check(!r.direction, 'POOL_DECISION_STALE');
    const direction = { input: copy(input), assertCurrent, switchTask, confirm, matchesSubgoal };
    r.direction = direction;
    r.meta.pendingDirection = { decision: input.decision, version: input.version, type: input.reassign ? 'reassign' : 'advice' };
    direction.saved = persist(r);
    try { await direction.saved; }
    catch (error) { if (r.direction === direction) delete r.direction; throw error; }
    return { state: input.reassign ? 'pending' : 'accepted' };
  }
  async function take(r, binding) {
    r.acceptingDirections = false;
    const direction = r.direction;
    if (!direction) return null;
    delete r.direction;
    await direction.saved; ensure(r);
    delete r.meta.pendingDirection;
    if (r.handoffRequested || r.handoffPending || r.meta.stopRequested) {
      await direction.confirm('undelivered');
      await persist(r);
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
    active();
    check(next.attempt === current.attempt && next.person === current.person && next.version === current.version + 1,
      'POOL_ASSIGNMENT_STALE');
    r.meta.privateAssignment = { ...current, ...next };
    r.meta.assignmentVersion = next.version;
    if (next.subgoalId) r.meta.subgoalId = next.subgoalId; else delete r.meta.subgoalId;
    r.meta.taskPreview = next.title;
    delete r.meta.displayTitle;
    r.roundFeedback = null;
    await persist(r);
    ensure(r);
    const subgoal = next.subgoalId ? 'Bound subgoal {{subgoalId}}' : 'No subgoal is bound.';
    const prompt = substitute(templates.R2[1].replace('Bound subgoal {{subgoalId}}', subgoal), {
      newVersion: next.version, oldVersion: input.version, newTask: input.task, subgoalId: next.subgoalId,
    }, 'R2');
    return [prompt, next.subgoalId && 'Check the new subgoal’s objective and dependencies.', referenceText(refs)]
      .filter(Boolean).join('\n\n');
  }
  return { steerProjectWorker, take, replace };
}
