import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHorizonSources } from '../packages/hana-math/horizons/sources.mjs';

const original = 'project-old', active = 'project-current', child = 'project-child', pending = 'project-staged';
const factId = '1234567890abcdef', artifactId = 'pa-0123456789ab', reviewId = 'dr-abcdef012345';
const contentHash = 'd'.repeat(64), memoryId = 'abcde12345678901';
const actor = { role: 'director', agentId: 'fixture', revision: 1 };
const guard = async () => true;
const shared = id => `context/projects/${id}/shared`;
const facts = id => `${shared(id)}/fact_graph/facts`;
const meta = id => `research/projects/${id}/project.json`;
const markdown = (text, id = factId) => `---\nfact_id: ${id}\npredecessors: []\n---\n\n## statement\n${text}\n\n## proof\nSECRET proof\n`;

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-sources-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const dataDir = path.join(root, 'data');
  const file = name => path.join(dataDir, name);
  async function write(name, value) {
    await fs.mkdir(path.dirname(file(name)), { recursive: true });
    await fs.writeFile(file(name), typeof value === 'string' ? value : JSON.stringify(value));
  }
  async function project(projectId, extra = {}) {
    await write(meta(projectId), { projectId, schemaVersion: 2, collaboration: 'objective', researchers: [], ...extra });
    await fs.mkdir(file(facts(projectId)), { recursive: true });
  }
  const services = new Proxy({}, { get() { assert.fail('No live project, validity or unbounded review reads'); } });
  const sources = createHorizonSources({ dataDir, proofArtifacts: services, proofRefinement: services });
  return { ...sources, root, file, write, project };
}

test('a pre-Objective private pool cannot supply a source or an active navigation target', async t => {
  const { project, write, locate, search } = await fixture(t);
  await project(original);
  await project(active, { collaboration: undefined, schemaVersion: 2 });
  await write('research/lineages/' + original + '.json', pointer());
  await write(facts(active) + '/' + factId + '.md', markdown('Retired result'));
  assert.equal(await locate(actor, active), null);
  assert.equal((await locate(actor, original)).activeProjectId, undefined);
  assert.deepEqual((await search(actor, { query: 'Retired' }, guard)).items, []);
});

function pointer() {
  return { schemaVersion: 1, goalLineageId: original, activeProjectId: active, activeWorkspaceGeneration: 2,
    generations: [{ projectId: original, workspaceGeneration: 1, status: 'superseded', supersededByProjectId: active },
      { projectId: active, workspaceGeneration: 2, status: 'active', supersedesProjectId: original }],
    staging: [{ projectId: pending, workspaceGeneration: 3 }] };
}

test('locate preserves Objective generation and excludes retired children across succession and rollback, keeps cross-project navigation and skips staging', async t => {
  const { project, write, locate, file, search } = await fixture(t);
  await project(original);
  const before = await fs.readFile(file(meta(original)));
  assert.deepEqual(await locate(actor, original), { projectId: original, workspaceGeneration: 1, lifecycle: 'active', activeProjectId: original });
  await project(child, { parentProjectId: original, depth: 1, archived: true });
  await project(active, { goalLineageId: original, workspaceGeneration: 2, supersedesProjectId: original });
  await project(pending, { goalLineageId: original });
  await write(`research/lineages/${original}.json`, pointer());
  const old = { projectId: original, workspaceGeneration: 1, lifecycle: 'superseded' };
  assert.deepEqual(await locate(actor, original), { ...old, activeProjectId: active });
  assert.deepEqual(await locate({ role: 'user' }, active), { projectId: active, lifecycle: 'active', workspaceGeneration: 2, activeProjectId: active });
  await write(`${facts(child)}/${factId}.md`, markdown('Trace retired'));
  await write(`${facts(active)}/${factId}.md`, markdown(`Trace in ${original}`));
  const filtered = await search(actor, { projectIds: [active, child], query: 'Trace' }, guard);
  assert.deepEqual(filtered.items.map(item => item.projectId), [active]);
  assert.equal(filtered.items[0].summary, `Trace in ${original}`);
  assert.equal(await locate(actor, child), null);
  assert.equal(await locate(actor, pending), null);
  await write(`${facts(pending)}/${factId}.md`, markdown('Hidden'));
  assert.deepEqual((await search(actor, { projectIds: [pending], query: 'Hidden' }, guard)).items, []);
  await project(pending, { lifecycle: 'staging' });
  assert.equal(await locate(actor, pending), null);
  await write(`research/lineages/${original}.json`, { ...pointer(), activeProjectId: original, activeWorkspaceGeneration: 1,
    generations: [{ projectId: original, workspaceGeneration: 1, status: 'active' }, { projectId: active, workspaceGeneration: 2, status: 'rolled_back' }] });
  assert.deepEqual(await locate(actor, active), { projectId: active, lifecycle: 'archived', workspaceGeneration: 2, activeProjectId: original });
  assert.equal(await locate(actor, child), null);
  assert.deepEqual(await fs.readFile(file(meta(original))), before);
});

test('search returns filtered, paginated statement leads, pinned versions, reviews and shared claims only', async t => {
  const { project, write, file, search } = await fixture(t);
  const projectIds = [original, active];
  await project(original);
  await project(active);
  await project(child);
  await write(`${facts(original)}/${factId}.md`, markdown('Trace\nEstimate'));
  await write(`${facts(active)}/${factId}.md`, markdown('Trace in a different project'));
  await write(`${facts(child)}/${factId}.md`, markdown('Trace outside filter'));
  const pruned = `${shared(original)}/fact_graph/_pruned/${memoryId}.md`;
  await write(pruned, markdown('Trace old method', memoryId));
  const revokedOnlyId = 'fedcba9876543210';
  await write(`${shared(original)}/fact_graph/_revoked/${revokedOnlyId}.md`, markdown('Trace SECRET', revokedOnlyId));
  const summary = { projectId: original, artifactId, contentHash, artifactKind: 'goal_proof', targetStatement: 'Trace identity',
    validationSnapshot: { status: 'valid', details: 'SECRET' } };
  await write(`proof-artifacts/${original}/index.json`, { projectId: original, artifacts: { [artifactId]: summary } });
  const review = { projectId: original, reviewId, decision: 'abandoned', exitedResults: [{ factId, statement: 'Trace formula', isRevoked: false }] };
  await write(`proof-refinement/${original}/index.json`, { projectId: original, discoveryReviews: { [reviewId]: { projectId: original, reviewId } } });
  await write(`proof-refinement/${original}/discovery-reviews/${reviewId}.json`, review);
  const memory = { id: memoryId, claim: 'Trace direction', kind: 'direction', evidence: 'SECRET', author: 'SECRET' };
  await write(`${shared(original)}/global_memory/direction.jsonl`, [memory, { ...memory, claim: 'Trace SECRET', private: true }].map(v => JSON.stringify(v)).join('\n'));
  await write(`${shared(original)}/global_memory/private.jsonl`, { ...memory, claim: 'Trace SECRET' });
  await write(`context/projects/${original}/main/local_memory/notes.jsonl`, { ...memory, claim: 'Trace SECRET' });
  const before = await fs.readdir(file(''), { recursive: true });
  const page = await search(actor, { query: ' TRace ', limit: 3, projectIds }, guard);
  assert.equal(page.partial, false);
  assert.equal(page.total, 6);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 3);
  const rest = await search(actor, { query: 'trace', offset: page.nextOffset, projectIds }, guard);
  assert.equal(rest.hasMore, false);
  assert.equal(rest.nextOffset, null);
  const items = [...page.items, ...rest.items];
  assert.deepEqual(items.map(row => row.kind), ['fact', 'pruned_fact', 'artifact', 'review', 'global_memory', 'fact']);
  assert.ok(items.every(row => row.evidence === 'lead_only_not_proof' && row.summary.length <= 240));
  assert.deepEqual(items.map(row => row.projectId), [...Array(5).fill(original), active]);
  assert.equal(items[0].factId, factId);
  assert.equal(items[1].factId, memoryId);
  assert.equal(items[2].artifactId, artifactId);
  assert.equal(items[2].contentHash, contentHash);
  assert.equal(items[3].reviewId, reviewId);
  assert.equal(items[4].memoryId, memoryId);
  assert.doesNotMatch(JSON.stringify(items), /SECRET|[vV]alid|isRevoked/);
  assert.equal((await search(actor, { query: 'SECRET' }, guard)).total, 0);
  assert.deepEqual((await search(actor, { query: factId, projectIds: [active, active] }, guard)).items, [items[5]]);
  assert.equal((await search(actor, { query: 'fact', projectIds: [active] }, guard)).total, 0);
  assert.equal((await search(actor, { query: 'trace\n   estimate' }, guard)).total, 1);
  assert.deepEqual((await fs.readdir(file(''), { recursive: true })).sort(), before.sort());
  assert.equal(await fs.readFile(file(pruned), 'utf8'), markdown('Trace old method', memoryId));
});

test('project IDs are validated before I/O, user/Main cannot search, final guard failures suppress all results', async t => {
  const { project, write, search, locate } = await fixture(t);
  await project(original);
  await write(`${facts(original)}/${factId}.md`, markdown('Trace'));
  const query = 'Trace';
  for (const role of ['user', 'main', 'worker']) {
    await assert.rejects(search({ ...actor, role }, { query }, guard), { code: 'HORIZONS_DENIED' });
  }
  assert.equal(await locate(actor, child), null);
  await assert.rejects(locate({ ...actor, role: 'main' }, original), { code: 'HORIZONS_DENIED' });
  await assert.rejects(locate(actor, '../other'), { code: 'HORIZONS_INVALID_INPUT' });
  await assert.rejects(locate({ role: 'user' }, '../other'), { code: 'HORIZONS_INVALID_INPUT' });
  let calls = 0;
  for (const bad of [{ query: ' ' }, { query: 'x'.repeat(257) }, { query, projectIds: ['../other'] },
    { query, projectIds: [null] }, { query, offset: -1 }, { query, limit: 101 }, { query, limit: 1.5 }]) {
    await assert.rejects(search(actor, bad, () => ++calls), { code: 'HORIZONS_INVALID_INPUT' });
  }
  assert.equal(calls, 0);
  await assert.rejects(search(actor, { query, projectIds: [original] }, async () => ++calls === 1), { code: 'HORIZONS_ACCESS_DENIED' });
  assert.equal(calls, 2);
  await assert.rejects(search(actor, { query }, () => { throw new Error('SECRET'); }), { code: 'HORIZONS_ACCESS_DENIED' });
});

test('unsafe paths, malformed records and vanished reviews produce no leaking or false total', async t => {
  const { project, file, root, write, search, locate } = await fixture(t);
  await project(original);
  await project(child);
  await project(active);
  const outside = path.join(root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, `${factId}.md`), markdown('Trace SECRET'));
  await fs.symlink(outside, file(`${shared(original)}/fact_graph/_pruned`), 'dir');
  await fs.symlink(path.join(outside, `${factId}.md`), file(`${facts(original)}/${factId}.md`));
  await fs.link(path.join(outside, `${factId}.md`), file(`${facts(child)}/${factId}.md`));
  await write(`${facts(original)}/${memoryId}.md`, markdown('Trace SECRET wrong identity'));
  await write(`proof-refinement/${original}/index.json`, { projectId: original, discoveryReviews: { [reviewId]: { projectId: original, reviewId } } });
  await write(`proof-artifacts/${original}/index.json`, { projectId: child, artifacts: {} });
  await write(`${shared(original)}/global_memory/example.jsonl`, '{');
  await write(`${facts(active)}/${factId}.md`, markdown('Trace safe'));
  const result = await search(actor, { query: 'trace' }, guard);
  assert.equal(result.partial, true);
  assert.equal(result.unreadable, true);
  assert.equal(Object.hasOwn(result, 'total'), false);
  assert.deepEqual(result.items.map(x => x.summary), ['Trace safe']);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|outside|\.md/);
  await fs.symlink(outside, file('research/lineages'), 'dir');
  await fs.writeFile(path.join(outside, `${original}.json`), JSON.stringify(pointer()));
  assert.equal(await locate(actor, original), null);
  const linked = path.join(root, 'linked');
  await fs.symlink(file(''), linked, 'dir');
  assert.equal(await createHorizonSources({ dataDir: linked }).locate(actor, original), null);
});

test('unfiltered searches discover the ninth and newly created projects, without a saved list', async t => {
  const { project, write, search, file } = await fixture(t);
  const ids = Array.from({ length: 9 }, (_, i) => `project-fixture-${i}`);
  const find = (offset = 0) => search(actor, { query: 'trace', offset, limit: 1 }, guard);
  assert.equal((await find()).total, 0);
  for (const id of ids) await project(id);
  await write(`${facts(ids[8])}/${factId}.md`, markdown('Trace ninth'));
  const first = await find();
  assert.equal(first.partial, false);
  assert.equal(first.total, 1);
  assert.equal(first.items[0].projectId, ids[8]);
  assert.deepEqual((await search(actor, { query: 'Trace', projectIds: ids }, guard)).items, first.items);
  await project(original);
  await write(`${facts(original)}/${factId}.md`, markdown('Trace new'));
  const page = await find();
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  assert.equal((await find(page.nextOffset)).items[0].projectId, original);
  assert.deepEqual((await fs.readdir(file(''))).sort(), ['context', 'research']);
});

test('discovery rejects unsafe project paths, mismatched projects and invalid parents', async t => {
  const { project, write, file, locate, search } = await fixture(t);
  await project(original, { projectId: active });
  await project(child, { parentProjectId: '../other', depth: 1 });
  await project(pending, { depth: 1 });
  await project('not-a-project', { projectId: active });
  await fs.symlink(file('research/projects/not-a-project'), file(`research/projects/${active}`), 'dir');
  for (const id of [original, child, pending, active, 'not-a-project']) {
    await write(`${facts(id)}/${factId}.md`, markdown('Trace SECRET'));
  }
  assert.equal(await locate(actor, child), null);
  assert.equal(await locate(actor, pending), null);
  const page = await search(actor, { query: 'trace' }, guard);
  assert.deepEqual(page.items, []);
  assert.equal(page.unreadable, true);
  assert.equal(page.partial, true);
  assert.equal(Object.hasOwn(page, 'total'), false);
});

test('directory caps report partial coverage; oversized inputs do not swallow healthy leads', async t => {
  const { project, write, search } = await fixture(t);
  await project(original);
  await project(child);
  await write(`${facts(child)}/${factId}.md`, markdown('Trace narrow'));
  for (let i = 0; i < 129; i++) await write(`${facts(child)}/ignored-${i}`, '');
  const selected = await search(actor, { query: factId, projectIds: [child] }, guard);
  assert.equal(selected.partial, true);
  assert.equal(selected.items[0].factId, factId);
  await write(`${facts(original)}/${memoryId}.md`, 'x'.repeat(2 * 1024 * 1024 + 1));
  await write(`${facts(original)}/${factId}.md`, markdown('x'.repeat(500) + 'Trace estimate'));
  const result = await search(actor, { query: 'trace', projectIds: [original] }, guard);
  assert.equal(result.unreadable, true);
  assert.match(result.items[0].summary, /Trace estimate/);
  assert.ok(result.items[0].summary.length <= 240);
});

test('Wave 5A: _revoked shadows residual active and pruned copies in Horizons source search', async t => {
  const { project, write, search } = await fixture(t);
  await project(original);
  const liveId = '1111111111111111';
  const revActiveId = '2222222222222222';
  const revPrunedId = '3333333333333333';
  await write(`${facts(original)}/${liveId}.md`, markdown('Trace live lemma', liveId));
  await write(`${facts(original)}/${revActiveId}.md`, markdown('Trace shadowed active', revActiveId));
  await write(`${shared(original)}/fact_graph/_revoked/${revActiveId}.md`, markdown('Trace shadowed active', revActiveId));
  await write(`${shared(original)}/fact_graph/_pruned/${revPrunedId}.md`, markdown('Trace shadowed pruned', revPrunedId));
  await write(`${shared(original)}/fact_graph/_revoked/${revPrunedId}.md`, markdown('Trace shadowed pruned', revPrunedId));

  const res = await search(actor, { query: 'Trace', projectIds: [original] }, guard);
  assert.deepEqual(res.items.map(item => item.factId), [liveId]);
  assert.equal((await search(actor, { query: revActiveId, projectIds: [original] }, guard)).items.length, 0);
  assert.equal((await search(actor, { query: revPrunedId, projectIds: [original] }, guard)).items.length, 0);
});

test('B15 active and pruned discovery match later hypotheses but never the proof', async t => {
  const { project, write, search } = await fixture(t);
  await project(original);
  const claim = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.';
  await write(`${facts(original)}/${factId}.md`, markdown(claim));
  await write(`${shared(original)}/fact_graph/_pruned/${memoryId}.md`, markdown(claim, memoryId));
  const find = query => search(actor, { projectIds: [original], query }, guard);
  const matches = await find('free boundary');
  assert.equal(matches.total, 2);
  assert.deepEqual(new Set(matches.items.map(row => row.factId)), new Set([factId, memoryId]));
  assert.equal((await find('SECRET proof')).total, 0);
});
