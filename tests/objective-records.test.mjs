import { proofCoreCaller } from './helpers/proof-core-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { objectiveInput } from '../packages/hana-math/objective-tools.mjs';
import { createObjectiveRecords } from '../packages/hana-math/project/objective-records.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'math-objectives-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createContextStore(dir);
  const projectId = 'project-test';
  const names = ['Iris', 'Rose', 'Sage'];
  const members = names.map((name, i) => ({ id: `person-${String(i).padStart(32, '0')}`, membership: `membership-${i}` }));
  const index = { grants: { [projectId]: { members } }, reservations: {},
    people: Object.fromEntries(members.map(({ id }, i) => [id, { romanName: names[i] }])) };
  const pool = { transaction: async fn => fn({ index }) };
  const records = createObjectiveRecords({ store, pool });
  await records.initialize(projectId);
  const observe = proofCoreCaller(dir, 'control-records').bind(null, projectId);
  const main = (name, args, guard) => records.main(projectId, name, args, guard, observe);
  const worker = (lease, name, args, guard) => records.worker(lease, name, args, guard);
  const create = async title => (await main('objective', { action: 'create', title, statement: `Question ${title}` })).result.objectiveId;
  const a = await create('A'), b = await create('B');
  function joinTeam(i, objectiveId, version = 1) {
    const id = `lease-${i}-${version}`;
    return index.reservations[id] = { projectId, id, objectiveId, kind: 'goal', attempt: `run-${id}`,
      person: members[i].id, membership: members[i].membership, version, romanName: names[i] };
  }
  const iris = joinTeam(0, a), rose = joinTeam(1, a), sage = joinTeam(2, b);
  await records.reserved(projectId, [iris, rose], 'Iris');
  return { projectId, store, pool, records, index, main, worker, iris, rose, sage, joinTeam, a, b };
}

test('Objective revisions preserve notes and exchanges. Only current teammates receive them.', async t => {
  const { projectId, store, pool, main, worker, iris, rose, sage, a } = await fixture(t);
  await main('project_notes', { action: 'write', content: 'Global argument' });
  await worker(iris, 'objective_notes', { action: 'write', content: 'A different lemma' });
  const text = 'First step.\n\n## Second step\nLast step.';
  const saved = await worker(rose, 'objective_memory', { action: 'write', content: text });
  assert.deepEqual(saved.messages.map(m => m.runId), [iris.attempt]);
  assert.ok(saved.messages[0].text.endsWith(text));
  const revised = await main('objective', { action: 'update', objectiveId: a, statement: 'New scope' });
  assert.deepEqual(revised.messages.map(m => m.runId).sort(), [iris.attempt, rose.attempt]);
  assert.ok(revised.messages.every(m => m.text.endsWith('New scope')));
  const restored = createObjectiveRecords({ store, pool });
  const opening = await restored.context(iris);
  assert.equal(opening.leader, 'Iris');
  assert.deepEqual(opening.members, ['Iris', 'Rose']);
  assert.equal(opening.statement, 'New scope');
  assert.equal(opening.notes, 'A different lemma');
  assert.equal((await restored.worker(sage, 'project_notes', { action: 'read' })).result.content, 'Global argument');
  const entry = (await main('objective_memory', { action: 'search', objectiveId: a, query: 'second STEP' })).result.entries[0];
  assert.equal(entry.content, text);
  assert.equal(entry.author, 'Rose');
  await assert.rejects(worker(sage, 'objective_memory', { action: 'read', id: entry.id }), { code: 'OBJECTIVE_MEMORY_NOT_FOUND' });
  assert.throws(() => objectiveInput('worker_objective', { action: 'get', objectiveId: a }), { code: 'RESEARCH_TOOL_INVALID_INPUT' });
  assert.equal((await worker(sage, 'objective', { action: 'get' })).result.objectiveId, sage.objectiveId);
  await assert.rejects(main('objective_notes', { action: 'write', objectiveId: a, content: 'Overwrite' }), { code: 'ROLE_DENIED' });
  await assert.rejects(worker(rose, 'project_notes', { action: 'write', content: 'Overwrite' }), { code: 'ROLE_DENIED' });
  assert.equal((await restored.snapshot(projectId)).objectives.find(o => o.objectiveId === a).memory[0].content, text);
});

test('Leader rights move with the lease. An old assignment never regains write access after A to B to A.', async t => {
  const { records, index, worker, main, iris, rose, a, joinTeam } = await fixture(t);
  const write = { action: 'write', content: 'xx xx' };
  await worker(iris, 'objective_notes', write);
  const change = await main('team', { action: 'set_leader', objectiveId: a, researcher: 'Rose' });
  assert.equal(change.result.leader, 'Rose');
  await assert.rejects(worker(iris, 'objective_notes', write), { code: 'ROLE_DENIED' });
  await assert.rejects(worker(iris, 'objective_report', { text: 'too late' }), { code: 'ROLE_DENIED' });
  assert.match((await worker(rose, 'objective_report', { text: 'New obstacle' })).main, /Report from Rose.*\nA\n\nNew obstacle/s);
  const edit = oldText => worker(rose, 'objective_notes', { action: 'edit', oldText, newText: '' });
  await assert.rejects(edit('x'), { code: 'NOTES_MATCH_NOT_UNIQUE' });
  await assert.rejects(edit('xx'), { code: 'NOTES_MATCH_NOT_UNIQUE' });
  await assert.rejects(edit('absent'), { code: 'NOTES_MATCH_NOT_UNIQUE' });
  await edit(' xx');
  assert.equal((await worker(iris, 'objective_notes', { action: 'read' })).result.content, 'xx');
  delete index.reservations[rose.id];
  assert.match((await records.departed(rose)).main, /no leader.*Iris/);
  const back = joinTeam(1, a, 3);
  await assert.rejects(worker(rose, 'objective_memory', { action: 'write', content: 'stale' }), { code: 'POOL_ASSIGNMENT_STALE' });
  await assert.rejects(worker(back, 'objective_notes', write), { code: 'ROLE_DENIED' });
  assert.equal((await records.context(back)).leader, null);
  assert.equal((await records.context(back)).notes, 'xx');
});

test('A continuation cannot silently splice two versions of notes, or cross a transfer.', async t => {
  const { main, worker, iris, rose, index } = await fixture(t);
  const content = '∑π🟢'.repeat(14000);
  await main('project_notes', { action: 'write', content });
  const read = (member, cursor) => worker(member, 'project_notes', { action: 'read', cursor });
  let page = (await read(iris)).result;
  const cursor = page.nextCursor;
  assert.ok(cursor);
  let text = page.fragment.text;
  while (page.hasMore) {
    page = (await read(iris, page.nextCursor)).result;
    text += page.fragment.text;
  }
  assert.equal(text, content);
  await assert.rejects(read(rose, cursor), { code: 'READ_POSITION_INVALID' });
  await main('project_notes', { action: 'write', content: 'Replacement' });
  await assert.rejects(read(iris, cursor), { code: 'READ_POSITION_INVALID' });
  delete index.reservations[iris.id];
  await assert.rejects(read(iris, cursor), { code: 'POOL_ASSIGNMENT_STALE' });
});
