import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHorizonSources } from '../packages/hana-math/horizons/sources.mjs';

const original = 'project-old', active = 'project-current', child = 'project-child', pending = 'project-staged';
const factId = '1234567890abcdef', artifactId = 'pa-0123456789ab', reviewId = 'dr-abcdef012345';
const contentHash = 'd'.repeat(64), memoryId = 'abcde12345678901';
const director = (...projectIds) => ({ role: 'director', agentId: 'fixture', revision: 1, projectIds });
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
    await write(meta(projectId), { projectId, ...extra });
    await fs.mkdir(file(facts(projectId)), { recursive: true });
  }
  const services = new Proxy({}, { get() { assert.fail('No live project, validity or unbounded review reads'); } });
  const sources = createHorizonSources({ dataDir, proofArtifacts: services, proofRefinement: services });
  return { ...sources, root, file, write, project };
}

function pointer() {
  return { schemaVersion: 1, goalLineageId: original, activeProjectId: active, activeWorkspaceGeneration: 2,
    generations: [{ projectId: original, workspaceGeneration: 1, status: 'superseded', supersededByProjectId: active },
      { projectId: active, workspaceGeneration: 2, status: 'active', supersedesProjectId: original }],
    staging: [{ projectId: pending, workspaceGeneration: 3 }] };
}

test('locate preserves legacy and child identities across succession and rollback, scopes navigation and skips staging', async t => {
  const { project, write, locate, file, search } = await fixture(t);
  const all = director(original, child, active, pending);
  await project(original);
  const before = await fs.readFile(file(meta(original)));
  assert.deepEqual(await locate(all, original), { projectId: original, workspaceGeneration: 1, lifecycle: 'active', activeProjectId: original });
  await project(child, { parentProjectId: original, depth: 1, archived: true });
  await project(active, { goalLineageId: original, workspaceGeneration: 2, supersedesProjectId: original });
  await project(pending, { goalLineageId: original });
  await write(`research/lineages/${original}.json`, pointer());
  const old = { projectId: original, workspaceGeneration: 1, lifecycle: 'superseded' };
  assert.deepEqual(await locate(director(original), original), old);
  assert.deepEqual(await locate(all, original), { ...old, activeProjectId: active });
  assert.deepEqual(await locate({ role: 'user' }, active), { projectId: active, lifecycle: 'active', workspaceGeneration: 2, activeProjectId: active });
  assert.deepEqual(await locate(director(child), child), { projectId: child, lifecycle: 'archived', workspaceGeneration: null });
  await write(`${facts(child)}/${factId}.md`, markdown(`Trace in ${original}`));
  assert.deepEqual((await search(director(child), { query: 'Trace' }, guard)).items, []);
  assert.equal((await search(all, { projectIds: [child], query: 'Trace' }, guard)).items[0].projectId, child);
  assert.deepEqual(await locate(director(child, original), child), { projectId: child, lifecycle: 'archived', workspaceGeneration: 1, parentProjectId: original });
  assert.deepEqual(await locate(all, child), { projectId: child, lifecycle: 'archived', workspaceGeneration: 1, parentProjectId: original, activeProjectId: active });
  assert.equal(await locate(all, pending), null);
  await write(`${facts(pending)}/${factId}.md`, markdown('Hidden'));
  assert.deepEqual((await search(all, { projectIds: [pending], query: 'Hidden' }, guard)).items, []);
  await project(pending, { lifecycle: 'staging' });
  assert.equal(await locate(all, pending), null);
  await write(`research/lineages/${original}.json`, { ...pointer(), activeProjectId: original, activeWorkspaceGeneration: 1,
    generations: [{ projectId: original, workspaceGeneration: 1, status: 'active' }, { projectId: active, workspaceGeneration: 2, status: 'rolled_back' }] });
  assert.deepEqual(await locate(all, active), { projectId: active, lifecycle: 'archived', workspaceGeneration: 2, activeProjectId: original });
  assert.equal((await locate(all, child)).activeProjectId, original);
  assert.deepEqual(await fs.readFile(file(meta(original))), before);
});

test('search returns scoped, paginated statement leads, pinned versions, reviews and shared claims only', async t => {
  const { project, write, file, search } = await fixture(t);
  const actor = director(original, active);
  await project(original);
  await project(active);
  await project(child);
  await write(`${facts(original)}/${factId}.md`, markdown('Trace\nEstimate'));
  await write(`${facts(active)}/${factId}.md`, markdown('Trace in a different project'));
  await write(`${facts(child)}/${factId}.md`, markdown('Trace SECRET outside grant'));
  const pruned = `${shared(original)}/fact_graph/_pruned/${memoryId}.md`;
  await write(pruned, markdown('Trace old method', memoryId));
  await write(`${shared(original)}/fact_graph/_revoked/${factId}.md`, markdown('Trace SECRET'));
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
  const page = await search(actor, { query: ' TRace ', limit: 3 }, guard);
  assert.equal(page.partial, false);
  assert.equal(page.total, 6);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 3);
  const rest = await search(actor, { query: 'trace', offset: page.nextOffset }, guard);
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

test('scope is validated before I/O, user/Main cannot search, final guard failures suppress all results', async t => {
  const { project, write, search, locate } = await fixture(t);
  const actor = director(original);
  await project(original);
  await write(`${facts(original)}/${factId}.md`, markdown('Trace'));
  const query = 'Trace';
  for (const role of ['user', 'main', 'worker']) {
    await assert.rejects(search({ ...actor, role }, { query }, guard), { code: 'HORIZONS_DENIED' });
  }
  await assert.rejects(locate(actor, child), { code: 'HORIZONS_SOURCE_DENIED' });
  await assert.rejects(locate({ role: 'user' }, '../other'), { code: 'HORIZONS_INVALID_INPUT' });
  let calls = 0;
  await assert.rejects(search(actor, { query, projectIds: [original, child] }, () => ++calls), { code: 'HORIZONS_SOURCE_DENIED' });
  assert.equal(calls, 0);
  for (const bad of [{ query: ' ' }, { query: 'x'.repeat(257) }, { query, projectIds: ['../other'] },
    { query, projectIds: Array(9).fill(original) }, { query, offset: -1 }, { query, limit: 101 }, { query, limit: 1.5 }]) {
    await assert.rejects(search(actor, bad, guard), { code: 'HORIZONS_INVALID_INPUT' });
  }
  await assert.rejects(search(actor, { query }, async () => ++calls === 1), { code: 'HORIZONS_ACCESS_DENIED' });
  assert.equal(calls, 2);
  await assert.rejects(search(actor, { query }, () => { throw new Error('SECRET'); }), { code: 'HORIZONS_ACCESS_DENIED' });
});

test('unsafe paths, malformed records and vanished reviews produce no leaking or false total', async t => {
  const { project, file, root, write, search, locate } = await fixture(t);
  const actor = director(original, child, active);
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

test('project and directory caps report partial coverage; oversized inputs do not swallow healthy leads', async t => {
  const { project, write, search } = await fixture(t);
  const ids = Array.from({ length: 9 }, (_, i) => `project-fixture-${i}`);
  for (const id of ids) await project(id);
  const actor = director(...ids);
  await write(`${facts(ids[8])}/${factId}.md`, markdown('Trace narrow'));
  const scoped = await search(actor, { query: 'trace' }, guard);
  assert.equal(scoped.partial, true);
  assert.equal(scoped.unreadable, false);
  assert.deepEqual(scoped.items, []);
  for (let i = 0; i < 129; i++) await write(`${facts(ids[8])}/ignored-${i}`, '');
  const selected = await search(actor, { query: factId, projectIds: [ids[8]] }, guard);
  assert.equal(selected.partial, true);
  assert.equal(selected.items[0].factId, factId);
  await write(`${facts(ids[0])}/${memoryId}.md`, 'x'.repeat(2 * 1024 * 1024 + 1));
  await write(`${facts(ids[0])}/${factId}.md`, markdown('x'.repeat(500) + 'Trace estimate'));
  const result = await search(actor, { query: 'trace', projectIds: [ids[0]] }, guard);
  assert.equal(result.unreadable, true);
  assert.match(result.items[0].summary, /Trace estimate/);
  assert.ok(result.items[0].summary.length <= 240);
});
