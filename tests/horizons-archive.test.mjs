import { objectiveProjects } from './helpers/horizons-projects.mjs';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { hashRequestPayload } from '../packages/hana-math/idempotency-store.mjs';

const user = { role: 'user' };
const director = { role: 'director', agentId: 'director' };
const main = projectId => ({ role: 'main', agentId: 'main', projectId });
const a = 'project-a', b = 'project-b';
const create = (key, body, args = {}) => ({ action: 'create', idempotencyKey: key, kind: 'inspiration', body, ...args });
const nominate = (body, source) => ({ action: 'nominate', idempotencyKey: 'nom', body, source });
const proof = projectId => ({ projectId, artifactId: 'pa-0123456789ab', contentHash: 'a'.repeat(64), factId: '0123456789abcdef' });
const rejects = (promise, code) => assert.rejects(promise, { code: `HORIZONS_${code}` });

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-test-'));
  await objectiveProjects(dataDir, a, b, 'project-c');
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const reopen = () => createHorizonArchive({ dataDir });
  const { read, write } = reopen();
  const get = (id, actor = user) => read(actor, { action: 'get', ...id });
  const search = (actor = user, args = {}) => read(actor, { action: 'search', ...args });
  return { dataDir, reopen, write, get, search };
}

test('retired project dependencies leave the active archive without changing saved history or independent entries', async t => {
  const { dataDir, reopen, write, get, search } = await fixture(t);
  const { inspirationId } = await write(director, create('i', 'Independent idea'));
  const { aspirationId } = await write(director, create('a', 'Independent ambition', { kind: 'aspiration' }));
  const scoped = create('old', 'Old lead', { originProjectId: a, shared: true });
  const old = await write(director, scoped);
  const claim = await write(director, create('e', 'Old proof', { claims: [{ statement: 'Old proof', proofs: [proof(a)] }] }));
  await write(director, { action: 'link', inspirationId: old.inspirationId, aspirationId, idempotencyKey: 'link' });
  const { candidateGoalId } = await write(director, { action: 'candidate', body: 'Old plan', reason: 'Old source',
    sourceInspirationIds: [old.inspirationId, inspirationId], idempotencyKey: 'candidate' });
  const { nominationId } = await write(main(a), nominate('Old nomination', 'old'));
  const file = path.join(dataDir, 'horizons', 'archive.json');
  const before = await fs.readFile(file, 'utf8');
  await fs.writeFile(path.join(dataDir, 'research/projects', a, 'project.json'), JSON.stringify({ projectId: a, schemaVersion: 2 }));
  assert.equal((await search()).total, 2);
  assert.equal((await search(main(b))).total, 0);
  assert.deepEqual((await get({ aspirationId })).related, []);
  assert.deepEqual((await get({ inspirationId })).related, []);
  for (const id of [{ inspirationId: old.inspirationId }, { inspirationId: claim.inspirationId }, { candidateGoalId }, { nominationId }]) {
    await rejects(get(id), 'NOT_FOUND');
  }
  await rejects(write(director, scoped), 'NOT_FOUND');
  await rejects(write(director, { action: 'candidate', sourceInspirationIds: [old.inspirationId], body: 'New', reason: 'test', idempotencyKey: 'new' }), 'NOT_FOUND');
  assert.doesNotMatch(JSON.stringify(await reopen().backup()), /Old lead|Old plan|Old proof|Old nomination/);
  assert.equal(await fs.readFile(file, 'utf8'), before);
  await write(director, create('current', 'Current lead', { originProjectId: b }));
  assert.equal((await search()).total, 3);
  const saved = JSON.parse(await fs.readFile(file, 'utf8')).state;
  assert.deepEqual(saved.records[old.inspirationId], JSON.parse(before).state.records[old.inspirationId]);
  assert.deepEqual(saved.links, JSON.parse(before).state.links);
});

test('empty reads are lazy; role, action, field, key and ID checks precede persistence', async t => {
  const { dataDir, get, write, search } = await fixture(t);
  assert.deepEqual(await search(), { items: [], total: 0 });
  await rejects(write(user, create('x', 'idea')), 'DENIED');
  await rejects(write(main(a), create('x', 'idea')), 'DENIED');
  await rejects(write(director, nominate('proposal', 'ref')), 'DENIED');
  await rejects(write(main(a), { ...nominate('proposal', 'ref'), originProjectId: b }), 'INVALID_INPUT');
  await rejects(search({ role: 'director' }), 'DENIED');
  await rejects(search({ role: 'worker' }), 'DENIED');
  await rejects(get({}, main(a)), 'DENIED');
  await rejects(get({ inspirationId: '__proto__' }), 'INVALID_INPUT');
  await rejects(get({}), 'INVALID_INPUT');
  for (const args of [{ offset: -1 }, { limit: 101 }, { query: {} }, { kind: 'constructor' }]) {
    await rejects(search(user, args), 'INVALID_INPUT');
  }
  const { idempotencyKey, ...missingKey } = create('missing', 'idea');
  await rejects(write(director, missingKey), 'INVALID_INPUT');
  for (const args of [
    { action: 'constructor' }, { idempotencyKey: '../file' }, { idempotencyKey: '__proto__' }, { idempotencyKey: {} },
    { ['__proto__']: true }, { shared: 'yes' }, { body: '  ' }, { source: {} }, { projectIds: [a] }, { verified: true },
    { reviewId: 'dr-123456789abc' }, { originProjectId: a, reviewId: 'rev-123456789abc' },
    { originProjectId: a, reviewId: 'dr-../../' },
  ]) await rejects(write(director, create('key', 'idea', args)), 'INVALID_INPUT');
  assert.deepEqual(await fs.readdir(dataDir), ['research']);
});

test('concurrent revisions keep exact Markdown versions, attribution and bounded conflict details', async t => {
  const { write, get, reopen, search } = await fixture(t);
  const original = '  **观察**  \r\n\r\n$$\\Theta(r)$$\n';
  const { inspirationId } = await write(director, create('one', original, { source: '出处一' }));
  const update = { action: 'revise', inspirationId, body: '\n  $x$\n', source: '出处二', expectedVersion: 1, reason: '补正', idempotencyKey: 'edit' };
  const [first, second] = await Promise.allSettled([
    write(director, update), reopen().write(director, { ...update, idempotencyKey: 'race', body: 'lost' }),
  ]);
  assert.deepEqual(first.value, { inspirationId, version: 2 });
  assert.equal(second.reason.code, 'HORIZONS_VERSION_CONFLICT');
  assert.deepEqual(second.reason.details, { kind: 'inspiration', expectedVersion: 1, currentVersion: 2, changedFields: ['body', 'source'] });
  const saved = await get({ inspirationId });
  assert.equal(saved.body, update.body);
  assert.equal(saved.source, '出处二');
  assert.equal(saved.reason, '补正');
  assert.equal(saved.history.length, 1);
  const [old] = saved.history;
  assert.equal(old.version, 1);
  assert.equal(old.body, original);
  assert.equal(old.source, '出处一');
  assert.deepEqual(old.actor, { role: 'director', agentId: 'director' });
  assert.ok(Date.parse(old.updatedAt));
  assert.equal((await search(user, { query: '观察' })).total, 0);
  assert.deepEqual(await reopen().write(director, update), first.value);
});

test('claims require distinct verbatim statements and exact bounded proof references, never verification fields', async t => {
  const { dataDir, write, get } = await fixture(t);
  const statement = '  $x$\r\n';
  const body = `before ${statement}after`;
  const claim = { statement, proofs: [proof(a)] };
  for (const claims of [null, {}, [null], Array(1), [claim, claim], Array(9).fill(claim),
    [{ ...claim, status: 'verified' }], [{ ...claim, verification: {} }], [{ ...claim, extra: true }],
    ...['', ' ', '$x$\n', 'X', 'x'.repeat(65537), 1].map(statement => [{ ...claim, statement }]),
    ...[null, Array(1), [null], Array(5).fill(proof(a)), [{}], [{ projectId: a, factId: proof(a).factId, contentHash: proof(a).contentHash }], [{ projectId: a, factId: proof(a).factId, artifactId: proof(a).artifactId }]].map(proofs => [{ statement, proofs }]),
    ...[{ projectId: 'project-A' }, { projectId: 'project--x' }, { projectId: `project-${'a'.repeat(61)}` },
      { artifactId: 'pa-0123456789aB' }, { artifactId: 'pa-0123456789a' }, { artifactId: ['pa-0123456789ab'] },
      { contentHash: 'a'.repeat(63) }, { contentHash: 'A'.repeat(64) }, { factId: 'a'.repeat(17) },
      { factId: 'B'.repeat(16) }, { factId: 1234567890123456 }, { currentValidity: 'valid' }, { status: 'verified' },
    ].map(fields => [{ statement, proofs: [{ ...proof(a), ...fields }] }]),
  ]) await rejects(write(director, create('bad', body, { claims })), 'INVALID_INPUT');
  assert.deepEqual(await fs.readdir(dataDir), ['research']);
  const claims = Array.from('12345678', statement => ({ statement, proofs: Array.from('abcd', n => ({ ...proof(a), factId: n.repeat(16) })) }));
  const { inspirationId } = await write(director, create('max', '12345678', { claims }));
  assert.deepEqual((await get({ inspirationId })).claims, claims);
  const long = 'y'.repeat(65536);
  const { aspirationId } = await write(director, create('long', long, { kind: 'aspiration', claims: [{ statement: long, proofs: [proof(b)] }] }));
  assert.equal((await get({ aspirationId })).claims[0].statement, long);
});

test('claim references are pinned per version; revisions accumulate source IDs for history, candidates and retries', async t => {
  const { write, get, reopen, search } = await fixture(t);
  const statement = '  $x$\r\n';
  const body = `before ${statement}after`;
  const claims = [{ statement, proofs: [proof(a)] }];
  const first = create('pinned', body, { kind: 'aspiration', shared: true, claims });
  const { aspirationId } = await write(director, first);
  const saved = await get({ aspirationId }, director);
  assert.deepEqual(saved.claims, claims);
  assert.deepEqual(saved.projectIds, [a]);
  assert.ok(!Object.hasOwn(saved, 'verification'));
  const shared = await search(main(a));
  assert.ok(!Object.hasOwn(shared.items[0], 'claims'));
  assert.deepEqual(await search(main(b)), shared);
  for (const query of Object.values(proof(a))) assert.equal((await search(main(b), { query })).total, 0);
  const { candidateGoalId } = await write(director, { action: 'candidate', body: 'Try?', reason: 'why', sourceAspirationIds: [aspirationId], idempotencyKey: 'try' });
  const revise = { action: 'revise', aspirationId, expectedVersion: 1, body, shared: true, reason: 'pin', idempotencyKey: 'pin' };
  const updated = [{ statement, proofs: [proof(a), proof(b)] }];
  await rejects(write(director, { ...revise, claims, body: 'other' }), 'INVALID_INPUT');
  const request = { ...revise, claims: structuredClone(updated) };
  const writing = write(director, request);
  request.claims[0].proofs[1].projectId = 'project-c';
  request.claims[0].status = 'verified';
  const receipt = await writing;
  assert.deepEqual(await reopen().write(director, { ...revise, claims: updated }), receipt);
  await rejects(write(director, { ...revise, claims }), 'IDEMPOTENCY_CONFLICT');
  await assert.rejects(write(director, { ...revise, idempotencyKey: 'conflict' }), {
    code: 'HORIZONS_VERSION_CONFLICT', details: { kind: 'aspiration', expectedVersion: 1, currentVersion: 2, changedFields: ['claims'] },
  });
  await write(director, { ...revise, expectedVersion: 2, claims: updated, idempotencyKey: 'repeat', body: `${body}!` });
  await assert.rejects(write(director, { ...revise, expectedVersion: 2, idempotencyKey: 'stale' }), {
    code: 'HORIZONS_VERSION_CONFLICT', details: { kind: 'aspiration', expectedVersion: 2, currentVersion: 3, changedFields: ['body'] },
  });
  await write(director, { ...revise, expectedVersion: 3, idempotencyKey: 'omit' });
  assert.ok(!Object.hasOwn(await get({ aspirationId }), 'claims'));
  await write(director, { ...revise, expectedVersion: 4, claims: [], idempotencyKey: 'empty' });
  const latest = await get({ aspirationId });
  assert.deepEqual(latest.claims, []);
  assert.deepEqual(latest.history.map(v => v.claims), [claims, updated, updated, undefined]);
  assert.deepEqual(latest.projectIds, [a, b]);
  assert.deepEqual((await get({ candidateGoalId })).projectIds, [a, b]);
  assert.deepEqual(await get({ aspirationId }, director), latest);
  assert.deepEqual((await get({ candidateGoalId }, director)).projectIds, [a, b]);
  assert.equal((await write(director, first)).aspirationId, aspirationId);
  for (const project of [a, b, 'project-c']) {
    const result = await search(main(project));
    assert.deepEqual(result.items.map(item => [item.aspirationId, item.version]), [[aspirationId, 5]]);
  }
});

test('oversized default merges keep the nomination pending and the entire archive restorable', async t => {
  const { write, get, reopen } = await fixture(t);
  const { inspirationId } = await write(director, create('long', '甲'.repeat(40000)));
  const { nominationId } = await write(main(a), nominate('乙'.repeat(30000), 'source'));
  const merge = { action: 'review', decision: 'Merged', nominationId, inspirationId, expectedVersion: 1,
    expectedInspirationVersion: 1, reason: 'combine', idempotencyKey: 'merge' };
  await rejects(write(director, merge), 'INVALID_INPUT');
  assert.equal((await get({ nominationId })).status, 'Pending');
  assert.equal((await get({ inspirationId })).version, 1);
  await reopen().backup();
  await write(director, { ...merge, body: '甲乙' });
  assert.equal((await get({ inspirationId })).version, 2);
  await reopen().backup();
});

test('merging a nomination retains prior claims and their sources only as history', async t => {
  const { write, get } = await fixture(t);
  const claims = [{ statement: 'idea', proofs: [proof(b)] }];
  const { inspirationId } = await write(director, create('pinned', 'idea', { originProjectId: a, claims }));
  const { nominationId } = await write(main(a), nominate('extra', 'source'));
  const merge = { action: 'review', decision: 'Merged', nominationId, inspirationId, expectedVersion: 1,
    expectedInspirationVersion: 1, reason: 'combine', idempotencyKey: 'merge' };
  await rejects(write(director, { ...merge, claims }), 'INVALID_INPUT');
  await write(director, merge);
  const latest = await get({ inspirationId });
  assert.ok(!Object.hasOwn(latest, 'claims'));
  assert.deepEqual(latest.history[0].claims, claims);
  assert.deepEqual(latest.projectIds, [a, b]);
  assert.equal((await get({ nominationId }, director)).inspirationId, inspirationId);
});

test('a single many-to-many link is visible from either end, spans projects and unlinks independently', async t => {
  const { write, get, search } = await fixture(t);
  const { inspirationId } = await write(director, create('i', 'private', { originProjectId: a }));
  const { aspirationId } = await write(director, create('one', 'Open A', { kind: 'aspiration' }));
  const other = await write(director, create('two', 'Open B', { kind: 'aspiration' }));
  const link = { action: 'link', inspirationId, aspirationId, note: 'sensitive', idempotencyKey: 'link' };
  await write(director, link);
  await write(director, { ...link, idempotencyKey: 'again' });
  await write(director, { ...link, aspirationId: other.aspirationId, idempotencyKey: 'second' });
  assert.equal((await get({ inspirationId })).related.length, 2);
  const reverse = (await get({ aspirationId })).related;
  assert.equal(reverse.length, 1);
  assert.equal(reverse[0].inspirationId, inspirationId);
  assert.equal(reverse[0].note, 'sensitive');
  assert.deepEqual((await get({ aspirationId }, director)).related, reverse);
  await rejects(get({ inspirationId, aspirationId }), 'INVALID_INPUT');
  const page = await search(director, { query: 'open', kind: 'aspiration', offset: 1, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 1);
  await write(director, { ...link, action: 'unlink', idempotencyKey: 'remove' });
  assert.deepEqual((await get({ aspirationId })).related, []);
  const saved = await get({ inspirationId });
  assert.equal(saved.body, 'private');
  assert.deepEqual(saved.related.map(row => row.aspirationId), [other.aspirationId]);
});

test('Main in any project can search only the explicitly shared current excerpt, never the source or history', async t => {
  const { write, get, search } = await fixture(t);
  const reviewId = 'dr-0123456789ab';
  const { inspirationId } = await write(director, create('from-review', 'old private', { originProjectId: a, reviewId, source: 'private-citation' }));
  const first = await get({ inspirationId }, director);
  assert.equal(first.reviewId, reviewId);
  assert.deepEqual(first.projectIds, [a]);
  assert.equal(first.shared, false);
  assert.equal((await search(main(a))).total, 0);
  const body = `summary ${'x'.repeat(400)} hidden-tail`;
  const revise = { action: 'revise', inspirationId, expectedVersion: 1, body, reason: 'edit', idempotencyKey: 'share' };
  await write(director, { ...revise, shared: true });
  const { items, total } = await search(main(a), { query: 'Summary' });
  assert.equal(total, 1);
  assert.equal(items[0].inspirationId, inspirationId);
  assert.deepEqual(Object.keys(items[0]).sort(), ['body', 'inspirationId', 'kind', 'shared', 'updatedAt', 'version']);
  assert.doesNotMatch(items[0].body, /hidden-tail/);
  assert.equal((await search(director, { query: 'hidden-tail' })).total, 1);
  for (const project of [a, b]) {
    assert.deepEqual(await search(main(project), { query: 'summary' }), { items, total });
    for (const query of ['hidden-tail', 'old private', 'private-citation', a, reviewId]) {
      assert.equal((await search(main(project), { query })).total, 0);
    }
    await rejects(get({ inspirationId }, main(project)), 'DENIED');
    await rejects(search(main(project), { originProjectId: a }), 'DENIED');
    await rejects(search(main(project), { relatedTo: inspirationId }), 'DENIED');
  }
  await write(director, { ...revise, expectedVersion: 2, body: 'new private', idempotencyKey: 'next' });
  assert.equal((await search(main(a))).total, 0);
  assert.equal((await search(main(b))).total, 0);
  await write(director, create('open', 'open to all', { kind: 'aspiration', shared: true }));
  assert.equal((await search(main(b))).items[0].body, 'open to all');
});

test('nomination retries keep the original Goal after restart and restore without relaxing guards or input checks', async t => {
  const { write, reopen } = await fixture(t);
  const request = { ...nominate('original', 'reference'), originGoalId: 'goal-first', factIds: [proof(a).factId] };
  const receipt = await write(main(a), request);
  const backup = await reopen().backup();
  const key = hashRequestPayload(['main', main(a).agentId, a, request.idempotencyKey]);
  const { originGoalId, ...retry } = request;
  assert.equal(backup.state.receipts[key].hash, hashRequestPayload(retry));
  const restored = (await fixture(t)).reopen();
  await restored.restore(backup, () => true);
  for (const archive of [reopen(), restored]) {
    assert.deepEqual(await archive.write(main(a), retry), receipt);
    assert.deepEqual(await archive.write(main(a), { ...retry, originGoalId: 'goal-next' }), receipt);
    await rejects(archive.write(main(a), retry, () => false), 'DENIED');
    await rejects(archive.write(main(a), { ...retry, body: 'different' }), 'IDEMPOTENCY_CONFLICT');
    const saved = await archive.read(user, { action: 'get', nominationId: receipt.nominationId });
    assert.equal(saved.originGoalId, originGoalId);
    assert.equal(saved.version, 1);
  }
});

test('pending nominations survive restart, allow reconsideration and incorporate the original only once', async t => {
  const { write, reopen, get, search } = await fixture(t);
  const request = nominate('original', 'citation');
  const { nominationId } = await write(main(a), request);
  const replay = await reopen().write(main(a), { source: request.source, ...request });
  assert.deepEqual(replay, { nominationId, version: 1 });
  assert.equal((await search(director, { kind: 'nomination' })).items[0].status, 'Pending');
  await rejects(write(main(a), { ...request, source: 'changed' }), 'IDEMPOTENCY_CONFLICT');
  assert.equal((await get({ nominationId }, director)).originProjectId, a);
  const review = { action: 'review', nominationId, expectedVersion: 1, decision: 'Deferred', reason: 'later', idempotencyKey: 'defer' };
  await write(director, review);
  await write(director, { ...review, expectedVersion: 2, decision: 'Declined', idempotencyKey: 'decline' });
  const accept = { ...review, decision: 'Accepted', expectedVersion: 3, body: 'curated', idempotencyKey: 'accept', reason: 'useful' };
  const receipt = await write(director, accept);
  assert.deepEqual(await reopen().write(director, accept), receipt);
  await rejects(write(director, { ...accept, expectedVersion: 4, idempotencyKey: 'duplicate' }), 'ALREADY_REVIEWED');
  const nomination = await get({ nominationId });
  assert.equal(nomination.body, 'original');
  assert.equal(nomination.originProjectId, a);
  assert.equal(nomination.inspirationId, receipt.inspirationId);
  assert.deepEqual(nomination.history.map(v => v.status), ['Pending', 'Deferred', 'Declined']);
  const idea = await get({ inspirationId: receipt.inspirationId });
  assert.equal(idea.body, 'curated');
  assert.equal(idea.nominationId, nominationId);
  assert.equal(idea.reason, 'useful');
  assert.equal(idea.source, 'citation');
  assert.equal(idea.shared, false);
  assert.equal((await search(user, { kind: 'inspiration' })).total, 1);
});

test('merge rechecks both versions and keeps cross-project sources private even when a later summary is shared', async t => {
  const { get, search, write, dataDir } = await fixture(t);
  const { nominationId: original } = await write(main(a), nominate('secret A', 'ref A'));
  const { inspirationId } = await write(director, { action: 'review', nominationId: original, expectedVersion: 1,
    decision: 'Accepted', reason: 'keep', idempotencyKey: 'keep-a' });
  await write(director, { action: 'revise', inspirationId, expectedVersion: 1, body: 'A excerpt', reason: 'edit', shared: true, idempotencyKey: 'public' });
  const { aspirationId } = await write(director, create('linked', 'direction', { kind: 'aspiration' }));
  await write(director, { action: 'link', inspirationId, aspirationId, note: 'secret note', idempotencyKey: 'link' });
  const candidate = { action: 'candidate', body: 'Question?', reason: 'why', idempotencyKey: 'candidate', sourceInspirationIds: [inspirationId] };
  const { candidateGoalId } = await write(director, candidate);
  const question = await get({ candidateGoalId }, director);
  assert.deepEqual(question.sourceAspirationIds, []);
  assert.deepEqual(question.projectIds, [a]);
  const { nominationId } = await write(main(b), nominate('secret B', 'ref B'));
  const merge = { action: 'review', decision: 'Merged', nominationId, inspirationId, reason: 'secret A and B',
    expectedVersion: 1, expectedInspirationVersion: 2, idempotencyKey: 'merge' };
  await rejects(write(director, { ...merge, expectedInspirationVersion: 1 }), 'VERSION_CONFLICT');
  await rejects(write(director, { ...merge, expectedVersion: 2 }), 'VERSION_CONFLICT');
  await rejects(write(director, merge, async () => false), 'DENIED');
  assert.equal((await get({ inspirationId })).version, 2);
  assert.equal((await get({ nominationId })).status, 'Pending');
  const receipt = await write(director, merge);
  assert.deepEqual(await write(director, merge), receipt);
  const saved = await get({ inspirationId });
  assert.equal(saved.version, 3);
  assert.equal(saved.body, 'A excerpt\n\nsecret B');
  assert.deepEqual(saved.history.map(v => v.body), ['secret A', 'A excerpt']);
  assert.equal(saved.history[0].nominationId, original);
  assert.equal(saved.nominationId, nominationId);
  assert.equal(saved.shared, false);
  for (const project of [a, b]) assert.equal((await search(main(project))).total, 0);
  assert.deepEqual((await get({ candidateGoalId })).projectIds, [a, b]);
  assert.deepEqual((await get({ aspirationId }, director)).related.map(item => item.note), ['secret note']);
  assert.equal((await get({ nominationId }, director)).inspirationId, inspirationId);
  assert.deepEqual((await get({ candidateGoalId }, director)).projectIds, [a, b]);
  assert.equal((await write(director, candidate)).candidateGoalId, candidateGoalId);
  await write(director, { action: 'revise', inspirationId, expectedVersion: 3, body: 'two sources', reason: 'revise', shared: true, idempotencyKey: 'revise' });
  assert.equal((await get({ inspirationId })).nominationId, nominationId);
  const result = await search(main('project-c'));
  assert.deepEqual(result.items.map(item => item.body), ['two sources']);
  assert.deepEqual(Object.keys(result.items[0]).sort(), ['body', 'inspirationId', 'kind', 'shared', 'updatedAt', 'version']);
  for (const query of ['secret', 'A excerpt', 'ref B', original, nominationId]) {
    assert.equal((await search(main('project-c'), { query })).total, 0);
  }
  await write(director, { action: 'candidate', body: 'Independent?', reason: 'why', idempotencyKey: 'solo' });
  assert.equal((await search(director, { kind: 'candidate' })).total, 2);
  assert.deepEqual((await fs.readdir(dataDir)).sort(), ['horizons', 'research']);
});

test('candidate provenance is the union of its selected inspirations and aspirations, not linked neighbors', async t => {
  const { write, get } = await fixture(t);
  const { inspirationId } = await write(director, create('i', 'A', { originProjectId: a }));
  const { aspirationId } = await write(director, create('direction', 'B', { kind: 'aspiration', originProjectId: b }));
  const candidate = { action: 'candidate', idempotencyKey: 'joint', body: 'A + B?', reason: 'compare',
    sourceInspirationIds: [inspirationId], sourceAspirationIds: [aspirationId] };
  await rejects(write(director, { ...candidate, sourceInspirationIds: [aspirationId] }), 'INVALID_INPUT');
  const { candidateGoalId } = await write(director, candidate);
  const saved = await get({ candidateGoalId });
  assert.deepEqual(saved.projectIds, [a, b]);
  assert.deepEqual(saved.sourceInspirationIds, [inspirationId]);
  assert.deepEqual(saved.sourceAspirationIds, [aspirationId]);
  assert.deepEqual(await get({ candidateGoalId }, director), saved);
});

test('candidate revisions preserve motivation, sources, and current summaries on both source records', async t => {
  const { write, get, reopen, search } = await fixture(t);
  const { inspirationId } = await write(director, create('i', 'I', { originProjectId: a }));
  const { aspirationId } = await write(director, create('a', 'A', { kind: 'aspiration', originProjectId: b }));
  const createQuestion = { action: 'candidate', idempotencyKey: 'question', body: 'Q?', reason: 'original motivation',
    sourceInspirationIds: [inspirationId], sourceAspirationIds: [aspirationId] };
  await rejects(write(director, { ...createQuestion, status: 'open' }), 'INVALID_INPUT');
  const { candidateGoalId } = await write(director, createQuestion);
  const initial = await get({ candidateGoalId });
  assert.equal(initial.status, 'open');
  assert.equal(initial.motivation, createQuestion.reason);
  const revise = { action: 'revise_candidate', candidateGoalId, body: 'Revised?', reason: 'later', status: 'deferred', expectedVersion: 1, idempotencyKey: 'later' };
  for (const field of Object.keys(revise)) {
    const incomplete = { ...revise };
    delete incomplete[field];
    await rejects(write(director, incomplete), 'INVALID_INPUT');
  }
  for (const extra of [{ status: 'accepted' }, { status: 'Deferred' }, { sourceInspirationIds: [] }, { sourceAspirationIds: [aspirationId] },
    { motivation: 'override' }, { shared: true }, { claims: [] }, { projectId: a }, { body: ' ' }, { reason: ' ' }]) {
    await rejects(write(director, { ...revise, ...extra }), 'INVALID_INPUT');
  }
  await rejects(write(main(a), revise), 'DENIED');
  await rejects(write(user, revise), 'DENIED');
  const receipt = await write(director, revise);
  assert.deepEqual(receipt, { candidateGoalId, version: 2 });
  assert.deepEqual(await reopen().write(director, revise), receipt);
  await rejects(write(director, { ...revise, status: 'withdrawn' }), 'IDEMPOTENCY_CONFLICT');
  await assert.rejects(write(director, { ...revise, idempotencyKey: 'stale' }), {
    code: 'HORIZONS_VERSION_CONFLICT', details: { kind: 'candidate', expectedVersion: 1, currentVersion: 2, changedFields: ['body', 'status'] },
  });
  await write(director, { ...revise, expectedVersion: 2, status: 'open', idempotencyKey: 'rewrite', reason: 'retry' });
  await write(director, { ...revise, expectedVersion: 3, status: 'withdrawn', idempotencyKey: 'stop', reason: 'blocked' });
  const latest = await get({ candidateGoalId });
  assert.equal(latest.reason, 'blocked');
  assert.equal(latest.status, 'withdrawn');
  assert.equal(latest.motivation, createQuestion.reason);
  assert.deepEqual(latest.history.map(v => [v.status, v.reason]), [['open', createQuestion.reason], ['deferred', 'later'], ['open', 'retry']]);
  assert.deepEqual(latest.sourceInspirationIds, [inspirationId]);
  assert.deepEqual(latest.sourceAspirationIds, [aspirationId]);
  assert.deepEqual(latest.projectIds, [a, b]);
  const summary = { kind: 'candidate', candidateGoalId, body: revise.body, version: 4, updatedAt: latest.updatedAt, shared: false, status: 'withdrawn' };
  assert.deepEqual((await search(director, { kind: 'candidate' })).items, [summary]);
  assert.deepEqual((await get({ inspirationId }, director)).related, [summary]);
  assert.deepEqual((await get({ aspirationId })).related, [summary]);
});

test('a linked archive directory cannot import or overwrite another archive', async t => {
  const local = await fixture(t), other = await fixture(t);
  await other.write(director, create('private', 'outside'));
  const dir = path.join(other.dataDir, 'horizons');
  await fs.symlink(dir, path.join(local.dataDir, 'horizons'), 'junction');
  await rejects(local.search(), 'IO');
  await rejects(local.write(director, create('second', 'do not write')), 'IO');
  assert.deepEqual((await other.search()).items.map(row => row.body), ['outside']);
});

test('guard failure leaves the prior snapshot intact; same-key concurrent retries commit once per actor', async t => {
  const { write, reopen, search, dataDir } = await fixture(t);
  const first = create('one', 'saved');
  await write(director, first);
  const second = create('two', 'pending');
  let during;
  await rejects(write(director, second, async () => {
    during = await search();
    throw new Error('revoked');
  }), 'DENIED');
  assert.equal(during.total, 1);
  assert.equal((await search()).total, 1);
  const [one, two] = await Promise.all([write(director, second), reopen().write(director, second)]);
  assert.deepEqual(one, two);
  await rejects(write(director, second, () => false), 'DENIED');
  const independent = await write({ ...director, agentId: 'another' }, second);
  assert.notEqual(independent.inspirationId, one.inspirationId);
  assert.equal((await search()).total, 3);
  assert.equal((await fs.readdir(path.join(dataDir, 'horizons'))).length, 1);
});

test('corrupt, truncated or unknown snapshots block reads and writes without overwriting bytes', async t => {
  const { dataDir, write, search } = await fixture(t);
  await write(director, create('one', 'untouched'));
  const dir = path.join(dataDir, 'horizons');
  const [filename] = await fs.readdir(dir);
  const file = path.join(dir, filename);
  const good = await fs.readFile(file, 'utf8');
  for (const corrupted of ['{', '{}', JSON.stringify({ ...JSON.parse(good), schemaVersion: 99 }), good.replace('untouched', 'changed')]) {
    await fs.writeFile(file, corrupted);
    await rejects(search(), 'CORRUPT');
    await rejects(write(director, create('other', 'new')), 'CORRUPT');
    assert.equal(await fs.readFile(file, 'utf8'), corrupted);
  }
});
