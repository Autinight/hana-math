import { randomUUID } from 'node:crypto';
import { objectiveEvent } from '../objective-tools.mjs';
import { readPages } from '../read-pages.mjs';
import { assertNotSuperseded, check, text } from './primitives.mjs';

export function createObjectiveTeam({ records, dispatch, ready, queueCore, registerMainEvent }) {
  records.connectTeam(dispatch.liveTeam);
  async function notify(lease, text, eventId = randomUUID()) {
    const { projectId, objectiveId, attempt: runId } = lease;
    await registerMainEvent({
      kind: 'objective_message', projectId, objectiveId, runId, eventId, text,
    });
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
  async function reserved(pid, leases, leader) {
    // Concurrent joiners get the current roster in their opening message.
    // Do not make two batches wait on each other's startup.
    return publish(pid, await records.reserved(pid, leases, leader), rosterUpdate);
  }
  async function departed(receipt) {
    const lease = receipt.snapshot;
    const effects = await records.departed(receipt);
    await publish(lease.projectId, effects, rosterUpdate);
    if (effects.main) await notify(lease, effects.main, 'left-' + lease.id);
  }
  async function worker(lease, name, args, guard, observe, onCommitted) {
    const effects = await records.worker(lease, name, args, guard, observe);
    await onCommitted?.();
    if (effects.main) return notify(lease, effects.main);
    return publish(lease.projectId, effects);
  }
  async function corrected(pid, { revokedFactIds, unprovedFactIds, invalidProofs }, reason) {
    const lost = new Set([...revokedFactIds, ...unprovedFactIds]);
    const notices = [...lost].map(factId => objectiveEvent('premiseLost', { factId, reason }));
    for (const ref of invalidProofs) {
      if (!lost.has(ref.factId)) notices.push(objectiveEvent('proofRevoked', ref));
    }
    const team = await records.assignments(pid);
    return publish(pid, { messages: team.map(member => ({ runId: member.attempt, text: notices.join('\n') })) });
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
      return publish(pid, effects, name === 'team' ? rosterUpdate : undefined);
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
  return { main, worker, status, context: records.context, corrected, reserved, departed };
}
