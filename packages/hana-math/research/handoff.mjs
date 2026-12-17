import { check, fields, text, matchesId, FID, copy } from './primitives.mjs';
import { message } from '../messages.mjs';

async function present(store, file) {
  try { await store.fileIdentity(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function activeFact(store, meta, id) {
  const prefix = `context/projects/${meta.projectId}/shared/fact_graph`;
  if (meta.refinementScope && (meta.refinementScope.forbiddenFactIds?.includes(id) ||
      !meta.refinementScope.allowedFactIds?.includes(id))) return false;
  if (!await present(store, `${prefix}/facts/${id}.md`)) return false;
  return !await present(store, `${prefix}/_revoked/${id}.md`);
}

function receipt(meta, handoff) {
  return {
    ok: true, handoffRecorded: true, status: handoff.status,
    subgoalId: handoff.subgoalId, factIds: [...handoff.factIds],
    nextAction: meta.mode !== 'project-worker'
      ? 'Handoff recorded for the final summary. End this turn now. No further Worker turn is planned.'
      : meta.refinementScope ? 'Handoff recorded for the branch coordinator. End this turn now.'
        : 'Handoff recorded for Main. End this turn now.',
  };
}

export async function recordHandoff({ r, entry, args, store, persist, live }) {
  fields(args, ['status', 'summary', 'fact_ids'], ['status', 'summary']);
  check(['completed', 'blocked', 'needs_split'].includes(args.status), 'INVALID_INPUT');
  text(args.summary, 256 * 1024);
  check(args.fact_ids == null || Array.isArray(args.fact_ids), 'INVALID_INPUT');
  const factIds = [...(args.fact_ids ?? [])];
  check(factIds.length <= 32 && new Set(factIds).size === factIds.length && factIds.every(id => matchesId(FID, id)), 'INVALID_INPUT');
  if (args.status === 'completed') check(factIds.length > 0, 'HANDOFF_UNVERIFIED_FACTS');

  const { meta } = r;
  const same = h => h.status === args.status && h.summary === args.summary && JSON.stringify(h.factIds) === JSON.stringify(factIds);
  if (r.handoffPending) {
    check(same(r.handoffPending.handoff), 'HANDOFF_CONFLICT');
    return copy(await r.handoffPending.promise);
  }
  if (r.handoffRequested) {
    check(same(meta.handoff), 'HANDOFF_CONFLICT');
    return receipt(meta, meta.handoff);
  }
  check(!entry.submitted && !r.roundSubmission && !meta.candidateSettlement, 'HANDOFF_SUBMISSION_PENDING');
  const handoff = { status: args.status, summary: args.summary, factIds, ...(meta.privateAssignment && { assignmentVersion: entry.assignmentVersion }), subgoalId: meta.subgoalId ?? null, round: meta.round, at: Date.now() };
  // Claim the same turn as fact_submit before validation yields. Publish the stop
  // flag only after a durable record. All retries share this commit.
  const promise = Promise.resolve().then(async () => {
    for (const id of factIds) check(await activeFact(store, meta, id), 'HANDOFF_UNVERIFIED_FACTS');
    await live();
    if (meta.privateAssignment) {
      check(!meta.stopRequested, 'POOL_STOP_REQUESTED');
      check(handoff.assignmentVersion === meta.assignmentVersion, 'POOL_ASSIGNMENT_STALE');
    }
    meta.handoff = handoff;
    try { await persist(r); }
    catch (error) { delete meta.handoff; throw error; }
    r.handoffRequested = true;
    return receipt(meta, handoff);
  });
  r.handoffPending = { promise, handoff };
  try { return await promise; }
  finally { delete r.handoffPending; }
}

export async function boundedSummary(r, store) {
  const { handoff, verifiedFactIds } = r.meta;
  const invalid = [];
  for (const id of new Set([...(handoff?.factIds ?? []), ...verifiedFactIds])) {
    const prefix = `context/projects/${r.meta.projectId}/shared/fact_graph`;
    if (await present(store, `${prefix}/_revoked/${id}.md`) ||
        await present(store, `${prefix}/_pruned/${id}.md`) ||
        (handoff?.factIds.includes(id) && !await activeFact(store, r.meta, id))) invalid.push(id);
  }
  const handoffBlock = handoff ? message('B3', {
    status: handoff.status, handoffFactIdsOrNone: handoff.factIds.join(', ') || 'none', summary: handoff.summary,
  }, 1) : message('B3', {}, 2);
  return message('B3', {
    assignment: r.assignment, runFactIdsOrNone: verifiedFactIds.filter(id => !invalid.includes(id)).join(', ') || 'none',
    handoffBlock: handoffBlock + (invalid.length ? `\nNo longer valid for this summary — ${invalid.join(', ')}.` : ''),
  });
}
