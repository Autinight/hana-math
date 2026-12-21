import { randomUUID } from 'node:crypto';
import { objectiveEvent } from '../objective-tools.mjs';
import { readPages } from '../read-pages.mjs';
import { assertNotSuperseded, check, text } from './primitives.mjs';

export function createObjectiveTeam({ records, dispatch, research, ready, queueCore, getGoals }) {
  records.connectTeam(dispatch.liveTeam);
  async function notify(lease, text, eventId = randomUUID()) {
    const { projectId, objectiveId, attempt: runId } = lease;
    const registered = await getGoals().notifyEvent(projectId, {
      kind: 'objective_message', projectId, objectiveId, runId, eventId, text,
    }, { confirmRegistration: true });
    check(registered, 'MAIN_RESULT_UNCONFIRMED');
    return { registered: true };
  }
  async function publish(pid, { result, messages = [] }, deliver = dispatch.deliverObjective) {
    if (!messages.length) return result ?? { queued: 0 };
    const sent = await Promise.allSettled(messages.map(({ runId, text }) => deliver(pid, runId, text)));
    const unconfirmed = sent.filter(s => s.status !== 'fulfilled' || s.value !== true);
    return { ...result, queued: sent.length - unconfirmed.length,
      ...(unconfirmed.length && { unconfirmed: unconfirmed.length }) };
  }
  const rosterUpdate = (pid, runId, text) => dispatch.deliverObjective(pid, runId, text, { roster: true });
  async function teamUpdate(lease, effects, eventId) {
    const result = await publish(lease.projectId, effects, rosterUpdate);
    if (!effects.main) return result;
    try { await notify(lease, effects.main, eventId); }
    catch { return { ...result, mainUnconfirmed: true }; }
    return result;
  }
  async function reserved(pid, leases, leader) {
    // Concurrent joiners get the current roster in their opening message.
    // Do not make two batches wait on each other's startup.
    return teamUpdate(leases[0], await records.reserved(pid, leases, leader), 'joined-' + leases[0].id);
  }
  async function launched(p, event) {
    const { projectId, runId, workerId, assignmentVersion, researcher, state } = event;
    const lease = (await records.assignments(projectId)).find(a => a.attempt === runId && a.person === workerId && a.version === assignmentVersion);
    if (!lease || state === 'not-started') return; // Settled failures are reported with the released balance.
    const team = await dispatch.teamStatus(p);
    const goal = getGoals().peekState(projectId);
    if (goal.state !== 'active' || goal.goalId !== event.goalId || goal.generation !== event.generation) return;
    const result = objectiveEvent('assignment', { researcher, outcome: state, objectiveTitle: lease.title });
    return notify(lease, result + '\n' + objectiveEvent('capacity', team), 'launch-' + runId);
  }
  async function departed(receipt) {
    const lease = receipt.snapshot;
    const effects = await records.departed({ ...lease, romanName: lease.romanName ?? receipt.romanName });
    const { result } = receipt;
    if (result.state === 'not-started' || result.outcome === 'failed') {
      effects.main += '\n' + objectiveEvent('assignment', { researcher: lease.romanName,
        outcome: result.outcome ?? result.state, objectiveTitle: lease.title });
    }
    effects.main += '\n' + objectiveEvent('capacity', result);
    const outcome = await teamUpdate(lease, effects, 'left-' + lease.id);
    check(!outcome?.mainUnconfirmed, 'MAIN_RESULT_UNCONFIRMED');
  }
  async function worker(lease, name, args, guard, observe, onCommitted) {
    const effects = await records.worker(lease, name, args, guard, observe);
    await onCommitted?.();
    if (effects.main) return notify(lease, effects.main);
    return publish(lease.projectId, effects);
  }
  async function verified(lease, review) {
    const text = objectiveEvent(review.alternative ? 'alternativeProof' : 'verifiedFact', { ...review, author: lease.romanName });
    const others = (await records.assignments(lease.projectId)).filter(a => a.objectiveId === lease.objectiveId && a.id !== lease.id);
    return publish(lease.projectId, { messages: others.map(a => ({ runId: a.attempt, text })) });
  }
  async function corrected(pid, { revokedFactIds, invalidProofs }, reason) {
    const lost = new Set(revokedFactIds);
    const notices = [...revokedFactIds.map(factId => objectiveEvent('premiseLost', { factId, reason })),
      ...invalidProofs.filter(ref => !lost.has(ref.factId)).map(ref => objectiveEvent('proofRevoked', ref))];
    const team = await records.assignments(pid);
    return publish(pid, { messages: team.map(member => ({ runId: member.attempt, text: notices.join('\n') })) });
  }
  async function standby(lease, reason) {
    const current = await records.context(lease);
    return notify(lease, objectiveEvent('standby', { ...current, researcher: lease.romanName, reason }));
  }
  const status = (p, ctx, options) => dispatch.status(p, ctx, records.summaries, options);
  async function main(p, ctx, name, args, readOnly) {
    const { projectId: pid, main: actor } = p.meta;
    const guard = () => {
      ready(p); if (!readOnly) assertNotSuperseded(p);
      check(actor === p.meta.main && !p.rebindingMain, 'PROJECT_MAIN_DENIED');
    };
    guard();
    if (name !== 'team' || args.action === 'set_leader') {
      const effects = await records.main(pid, name, args, guard, (op, input) => queueCore(p, op, input, ctx, true));
      if (name === 'team') return teamUpdate({ projectId: pid, objectiveId: args.objectiveId }, effects);
      return publish(pid, effects);
    }
    const { action, objectiveId, researcher, guidance } = args;
    if (action === 'status') return readPages([name, pid, actor.sessionId], args, async () => {
      const { researchers, capacity, remaining, revision, inFlight, outstanding, unconfirmedResults } = await status(p, ctx);
      return { researchers, capacity, remaining, revision, inFlight, ...(outstanding && { outstanding }), ...(unconfirmedResults && { unconfirmedResults }) };
    }, guard);
    const row = objectiveId && await records.load(pid, objectiveId);
    guard();
    if (action === 'assign') return dispatch.assignObjective(p, ctx, { ...args, title: row.title, statement: row.statement });
    const all = await records.assignments(pid);
    guard();
    if (action === 'disband') {
      const team = all.filter(a => a.objectiveId === objectiveId);
      return team.length ? dispatch.withdrawObjective(p, ctx, team) : { objectiveId, researchers: [] };
    }
    const member = all.find(a => a.romanName === researcher);
    check(member, 'OBJECTIVE_MEMBER_REQUIRED');
    if (action === 'guide') {
      text(guidance);
      const queued = await dispatch.deliverObjective(pid, member.attempt, objectiveEvent('guidance', { guidance }));
      return { researcher, objectiveId: member.objectiveId, queued };
    }
    if (action === 'withdraw') return dispatch.withdrawObjective(p, ctx, [member]);
    check(action === 'transfer' && member.objectiveId !== objectiveId, 'OBJECTIVE_TRANSFER_INVALID');
    return dispatch.transferObjective(p, ctx, member, { objectiveId, title: row.title, statement: row.statement,
      researchers: [researcher], ...(guidance !== undefined && { individualGuidance: { [researcher]: guidance } }) },
      () => records.load(pid, objectiveId));
  }
  return { main, worker, status, context: records.context, verified, corrected, standby, reserved, launched, departed };
}
