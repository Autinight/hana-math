import test from 'node:test';
import assert from 'node:assert/strict';
import { recordHandoff, boundedSummary } from '../packages/hana-math/research/handoff.mjs';

const fid = '0123456789abcdef';
const args = { status: 'completed', fact_ids: [fid], summary: 'Claim only under $H$.' };
const base = () => ({ r: { meta: { projectId: 'demo', round: 1, verifiedFactIds: [fid] }, assignment: 'Actual task' },
  store: { fileIdentity: async name => { if (!name.endsWith('/facts/' + fid + '.md')) throw Object.assign(new Error(), { code: 'ENOENT' }); } },
  args, entry: {}, live() {}, persist(r, opts) { opts?.commit?.(r.meta); } });

test('B23 missing, revoked, forbidden, pending or unsaved evidence cannot end a turn', async () => {
  for (const change of [
    { args: { ...args, fact_ids: [] } }, { args: { ...args, fact_ids: ['aaaaaaaaaaaaaaaa'] } },
    { store: { fileIdentity() {} } }, { entry: { submitted: true } },
    { persist() { throw new Error('write failed'); } },
  ]) {
    const input = { ...base(), ...change };
    await assert.rejects(recordHandoff(input));
    assert.ok(!input.r.handoffRequested && !input.r.meta.handoff && !input.r.handoffPending);
  }
  const scoped = base();
  scoped.r.meta.refinementScope = { allowedFactIds: [fid], forbiddenFactIds: [fid] };
  await assert.rejects(recordHandoff(scoped), { code: 'HANDOFF_UNVERIFIED_FACTS' });
});

test('B24 identical concurrent requests coalesce and a late conflicting response cannot overwrite the handoff', async () => {
  let writes = 0;
  const input = { ...base(), persist: async (r, opts) => { writes++; opts?.commit?.(r.meta); } };
  const pair = await Promise.all([recordHandoff(input), recordHandoff(input)]);
  assert.deepEqual(pair[0], pair[1]);
  assert.equal(writes, 1);
  await assert.rejects(recordHandoff({ ...input, args: { ...args, status: 'blocked' } }), { code: 'HANDOFF_CONFLICT' });
  const summary = await boundedSummary(input.r, { fileIdentity() {} });
  assert.match(summary, /from this run — none/);
  assert.ok(summary.includes('No longer valid for this summary — ' + fid));
  assert.ok(summary.includes('Fact IDs cited at handoff — ' + fid));
});
