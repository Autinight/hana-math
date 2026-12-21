import { objectiveProjects } from './helpers/horizons-projects.mjs';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonReviews } from '../packages/hana-math/horizons/reviews.mjs';

const projectId = 'project-old', other = 'project-other';
const reviewId = 'dr-0123456789ab', second = 'dr-0123456789ac';
const ref = { projectId, reviewId };
const director = { role: 'director', agentId: 'director', revision: 1 };
const main = { role: 'main', agentId: 'main', projectId };
const guard = async () => true;
const rejects = (promise, code) => assert.rejects(promise, { code: `HORIZONS_${code}` });
const old = 'a'.repeat(16), added = 'b'.repeat(16), imported = 'c'.repeat(16);
const inspirationId = `inspiration-${'d'.repeat(32)}`;
const skip = contributionId => ({ ...ref, contributionId, decision: 'skipped', reason: '已有出处', idempotencyKey: 'skip' });
const record = contributionId => ({ ...ref, contributionId, decision: 'recorded', inspirationId, reason: '可复用', idempotencyKey: 'save' });

function source(overrides = {}) {
  const createdAt = '2026-11-10T14:00:00.000Z';
  return { ...ref, schemaVersion: 1, branchId: 'branch-a', taskId: 'task-a', baseArtifactId: 'pa-0123456789ab',
    decision: 'abandoned', createdAt, updatedAt: createdAt,
    exitedResults: [{ factId: old, statement: '旧引理', wasReplaced: true, preservedInHistory: true, isRevoked: false, candidateForIndependentArchive: true }],
    newlyCreatedResults: [{ factId: added, statement: '新引理', isReplacement: true, rebuiltDownstream: false }],
    importedExistingResults: [{ factId: imported, statement: '原项目已有', wasExplicitlyImported: true, isReplacement: false }],
    strengthenedResults: [{ oldFactId: old, newFactId: added, newStatement: '新引理', note: '弱化假设' }],
    alternativeMethods: { decision: 'abandoned', branchName: '替代路线', branchObjective: '简化', taskType: 'simplify',
      taskObjective: '替换', commentary: '未合并的方法', publishedArtifactId: null, publishedDisplayVersion: null,
      replacementMap: [{ oldFactId: old, newFactId: added, relation: 'stronger' }], hasUnmergedAlternative: true },
    exportStatus: { exported: true, externalSystem: 'elsewhere', externalRef: 'private', exportedAt: createdAt }, ...overrides };
}

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-reviews-'));
  await objectiveProjects(dataDir, projectId, other);
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'horizons', 'reviews.json');
  const calls = [], rows = [source()];
  const service = {
    async listDiscoveryReviews(input) {
      calls.push({ list: input });
      const reviews = rows.filter(row => row.projectId === input.projectId && !row.omitted && !(input.pendingOnly && row.exportStatus.exported));
      return { projectId: input.projectId, reviews: structuredClone(reviews), count: reviews.length };
    },
    async getDiscoveryReview(input) {
      calls.push({ get: input });
      const row = rows.find(r => r.projectId === input.projectId && r.reviewId === input.reviewId);
      if (!row || row.broken) throw new Error('unreadable private path');
      return { projectId: input.projectId, review: structuredClone(row) };
    },
    async markDiscoveryReviewExported(input) { calls.push({ write: input }); throw new Error('superseded'); },
  };
  t.after(() => assert.equal(calls.some(call => call.write), false));
  const reopen = () => createHorizonReviews({ dataDir, proofRefinement: service });
  return { dataDir, file, calls, rows, service, reopen, ...reopen() };
}

test('historical DTOs split five categories; IDs follow semantic identities, not positions, text or export flags', async t => {
  const { list, read, decide, rows, file, calls } = await fixture(t);
  const view = await read(director, ref, guard);
  const { contributions, ...original } = view;
  const { branchId, taskId, exportStatus, schemaVersion, updatedAt, ...fields } = source();
  assert.deepEqual(original, { ...fields, evidence: 'historical_snapshot_only' });
  assert.deepEqual(contributions.map(c => c.category), ['exitedResults', 'newlyCreatedResults', 'importedExistingResults', 'strengthenedResults', 'alternativeMethods']);
  assert.ok(contributions.every(c => c.index === 0 && c.decision === 'pending'));
  assert.equal(new Set(contributions.map(c => c.contributionId)).size, 5);
  const [exit, created, existing, stronger, method] = contributions;
  assert.equal(existing.factId, imported);
  assert.equal(exit.factId, stronger.oldFactId);
  assert.equal(created.factId, stronger.newFactId);
  await decide(director, record(created.contributionId), guard);
  const row = rows[0];
  row.newlyCreatedResults.unshift({ factId: 'f'.repeat(16) }, { factId: imported });
  row.newlyCreatedResults.push({ factId: added, statement: '另一摘要' });
  row.importedExistingResults.push({ factId: imported });
  row.strengthenedResults.unshift({ oldFactId: imported, newFactId: added });
  row.exportStatus.exported = false;
  const page = await list(director, { projectId }, guard);
  assert.equal(page.evidence, 'readable_snapshots_only');
  assert.equal(page.total, 1);
  const { contributions: parts, ...item } = page.items[0];
  assert.deepEqual(item, { reviewId, decision: row.decision, createdAt: row.createdAt, baseArtifactId: row.baseArtifactId, newCount: 2, importedCount: 1 });
  assert.equal(parts.length, 7);
  assert.deepEqual(parts.find(p => p.contributionId === created.contributionId), { ...created, index: 2, decision: 'recorded' });
  assert.deepEqual(parts.find(p => p.contributionId === stronger.contributionId), { ...stronger, index: 1 });
  assert.ok(parts.some(p => p.contributionId === method.contributionId));
  assert.ok(!parts.some(p => p.factId === imported && p.category === 'newlyCreatedResults'));
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /旧引理|未合并的方法|private|另一摘要/);
  assert.deepEqual(calls.at(-1), { list: { projectId } });
  row.alternativeMethods = { decision: 'merged', hasUnmergedAlternative: false, replacementMap: [] };
  assert.ok(!(await read(director, ref, guard)).contributions.some(p => p.category === 'alternativeMethods'));
});

test('Main reads only its raw project snapshots, independent of Director decisions, retained rows or a corrupt ledger', async t => {
  const { read, list, decide, calls, file, rows, dataDir } = await fixture(t);
  const raw = await read(main, ref, guard), page = await list(main, { projectId }, guard);
  assert.deepEqual(await fs.readdir(dataDir), ['research']);
  assert.ok(raw.contributions.every(part => !('decision' in part)));
  rows.push(source({ reviewId: second }));
  await list(director, { projectId }, guard);
  const input = record(raw.contributions[1].contributionId);
  await decide(director, input, guard);
  rows[1].omitted = rows[1].broken = true;
  assert.equal((await list(director, { projectId }, guard)).retained.length, 1);
  const saved = await read(director, ref, guard);
  assert.equal(saved.contributions[1].inspirationId, inspirationId);
  assert.equal(saved.contributions[1].reason, input.reason);
  calls.length = 0;
  assert.deepEqual(await read(main, ref, guard), raw);
  assert.deepEqual(await list(main, { projectId }, guard), page);
  assert.deepEqual(calls, [{ get: ref }, { list: { projectId } }]);
  await fs.writeFile(file, '{broken');
  await rejects(list(director, { projectId }, guard), 'CORRUPT');
  assert.deepEqual(await read(main, ref, guard), raw);
  assert.deepEqual(await list(main, { projectId }, guard), page);
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
});

test('roles, project and dr-* IDs and decision payloads are checked before source access', async t => {
  const { list, read, decide, reconcile, calls, dataDir } = await fixture(t);
  const input = skip(`hc-${'0'.repeat(64)}`);
  await rejects(list({ role: 'user', agentId: 'user' }, ref, guard), 'DENIED');
  await rejects(read({ ...director, agentId: '  ' }, ref, guard), 'DENIED');
  await rejects(read({ ...main, projectIds: [other] }, { ...ref, projectId: other }, guard), 'SOURCE_DENIED');
  await rejects(list(director, { projectId: '../other' }, guard), 'INVALID_INPUT');
  await rejects(decide(main, input, guard), 'DENIED');
  await rejects(decide(director, { ...input, projectId: '' }, guard), 'INVALID_INPUT');
  await rejects(read(director, { ...ref, reviewId: 'rev-0123456789ab' }, guard), 'INVALID_INPUT');
  for (const page of [{ offset: -1 }, { limit: 101 }, { limit: 0 }, { offset: 1.5 }]) {
    await rejects(list(main, { projectId, ...page }, guard), 'INVALID_INPUT');
  }
  for (const patch of [{ decision: 'recorded' }, { inspirationId }, { decision: 'merged' }, { idempotencyKey: '' },
    { contributionId: '__proto__' }, { reason: '  ' }, { decision: 'recorded', inspirationId: 'not-an-id' }]) {
    await rejects(decide(director, { ...input, ...patch }, guard), 'INVALID_INPUT');
  }
  await rejects(reconcile(() => false), 'DENIED');
  await rejects(read(main, ref, () => false), 'DENIED');
  assert.deepEqual(calls, []);
  await rejects(decide(director, input, guard), 'INVALID_INPUT');
  assert.deepEqual(await fs.readdir(dataDir), ['research']);
});

test('concurrent instances serialize independent decisions with list and reconcile; retries replay only identical receipts', async t => {
  const { reopen, read, list, decide, reconcile, rows } = await fixture(t);
  const { contributions } = await read(director, ref, guard);
  const first = record(contributions[1].contributionId), next = skip(contributions[2].contributionId);
  const [receipt, retry, another, same] = await Promise.all([
    decide(director, first, guard), reopen().decide(director, first, guard), reopen().decide(director, next, guard),
    decide(director, { ...first, idempotencyKey: 'alias' }, guard), list(director, { projectId }, guard), reconcile(guard),
  ]);
  assert.deepEqual(receipt, retry);
  assert.deepEqual(same, receipt);
  assert.equal(receipt.agentId, director.agentId);
  assert.equal(another.decision, 'skipped');
  await rejects(decide(director, { ...next, idempotencyKey: first.idempotencyKey }, guard), 'IDEMPOTENCY_CONFLICT');
  await rejects(decide(director, { ...skip(first.contributionId), idempotencyKey: 'overwrite' }, guard), 'CONTRIBUTION_CONFLICT');
  await rejects(reopen().decide(main, first, guard), 'DENIED');
  await rejects(reopen().decide(director, first, () => false), 'DENIED');
  rows[0].broken = true;
  assert.deepEqual(await reopen().decide(director, first, guard), receipt);
  rows[0].broken = false;
  const current = await reopen().read(director, ref, guard);
  assert.deepEqual(current.contributions.map(p => p.decision), ['pending', 'recorded', 'skipped', 'pending', 'pending']);
});

test('startup only checks ledger projects; new projects enter on demand and old missing reviews recover once', async t => {
  const { calls, rows, reconcile, reopen, file } = await fixture(t);
  const empty = { readable: 0, retained: [], unavailableProjectIds: [] };
  assert.deepEqual(await reconcile(guard), empty);
  assert.deepEqual(calls, []);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await reopen().read(director, ref, guard);
  rows[0].omitted = rows[0].broken = true;
  rows.push(source({ projectId: other }));
  calls.length = 0;
  const retained = [{ ...ref, status: 'needs_review' }];
  assert.deepEqual(await reopen().reconcile(guard), { ...empty, retained });
  assert.deepEqual(calls, [{ list: { projectId } }, { get: ref }]);
  assert.deepEqual((await reopen().list(director, { projectId: other }, guard)).items.map(r => r.reviewId), [reviewId]);
  assert.deepEqual(await reopen().reconcile(guard), { ...empty, retained, readable: 1 });
  rows[0].broken = false;
  rows.push(source({ projectId: other }));
  assert.deepEqual(await reopen().reconcile(guard), { ...empty, readable: 2 });
  assert.deepEqual((await reopen().list(director, { projectId }, guard)).retained, []);
});

test('restarts recover exported and omitted reviews and retain unreadable known IDs with decisions', async t => {
  const { calls, rows, reopen, file, service } = await fixture(t);
  assert.equal((await reopen().list(director, { projectId }, guard)).total, 1);
  rows[0].omitted = true;
  rows.push(source({ reviewId: second, createdAt: '2026-11-11T14:00:00.000Z' }));
  calls.length = 0;
  const page = await reopen().list(director, { projectId, offset: 1, limit: 1 }, guard);
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map(i => i.reviewId), [reviewId]);
  assert.deepEqual(calls, [{ list: { projectId } }, { get: ref }]);
  const input = skip(page.items[0].contributions[0].contributionId);
  await reopen().decide(director, input, guard);
  await rejects(reopen().decide(director, { ...input, reviewId: second, idempotencyKey: 'wrong-review' }, guard), 'INVALID_INPUT');
  rows[0].broken = true;
  calls.length = 0;
  const retained = [{ ...ref, status: 'needs_review' }];
  assert.deepEqual(await reopen().reconcile(guard), { readable: 1, retained, unavailableProjectIds: [] });
  assert.deepEqual(calls, [{ list: { projectId } }, { get: ref }]);
  assert.match(await fs.readFile(file, 'utf8'), /needs_review/);
  const partial = await reopen().list(director, { projectId }, guard);
  assert.deepEqual(partial.retained, retained);
  assert.equal(partial.total, 1);
  assert.equal(partial.items[0].reviewId, second);
  await rejects(reopen().read(director, ref, guard), 'UNAVAILABLE');
  service.listDiscoveryReviews = async () => { throw new Error('private'); };
  assert.deepEqual(await reopen().reconcile(guard), { readable: 1, retained, unavailableProjectIds: [projectId] });
  rows[0].broken = false;
  const recovered = await reopen().list(director, { projectId }, guard);
  assert.deepEqual(recovered.retained, []);
  assert.equal(recovered.unavailable, true);
  assert.equal(recovered.items[1].contributions[0].decision, 'skipped');
});

test('only observed IDs are retained; bad rows and project outages do not stop the next known source', async t => {
  const { file, dataDir, read, reconcile, rows, service, reopen } = await fixture(t);
  await rejects(read(director, { ...ref, reviewId: second }, guard), 'UNAVAILABLE');
  assert.deepEqual(await fs.readdir(dataDir), ['research']);
  rows[0].strengthenedResults = [{ oldFactId: old }];
  rows.push(source({ projectId: other }));
  const retained = [{ ...ref, status: 'needs_review' }];
  assert.deepEqual((await reopen().list(director, { projectId }, guard)).retained, retained);
  await read(director, { ...ref, projectId: other }, guard);
  assert.deepEqual(await reconcile(guard), { readable: 1, retained, unavailableProjectIds: [] });
  const list = service.listDiscoveryReviews;
  service.listDiscoveryReviews = input => {
    if (input.projectId === projectId) throw new Error('offline');
    return list(input);
  };
  assert.deepEqual(await reopen().reconcile(guard), { readable: 1, retained, unavailableProjectIds: [projectId] });
  const tampered = (await fs.readFile(file, 'utf8')).replace('needs_review', 'readable');
  await fs.writeFile(file, tampered);
  await rejects(reopen().reconcile(guard), 'CORRUPT');
  assert.equal(await fs.readFile(file, 'utf8'), tampered);
});

test('mismatched IDs never return another snapshot; revocation before rename or delivery fails closed', async t => {
  const { file, read, decide, list, service, reopen } = await fixture(t);
  const row = await read(director, ref, guard);
  const before = await fs.readFile(file, 'utf8');
  const input = record(row.contributions[0].contributionId);
  const atCommit = async () => !(await fs.readdir(path.dirname(file))).some(name => name.endsWith('.tmp'));
  await rejects(decide(director, input, atCommit), 'DENIED');
  assert.equal(await fs.readFile(file, 'utf8'), before);
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['reviews.json']);
  assert.equal((await reopen().read(director, ref, guard)).contributions[0].decision, 'pending');
  let granted = true;
  service.getDiscoveryReview = async () => { granted = false; return { review: source() }; };
  await rejects(read(main, ref, () => granted), 'DENIED');
  service.getDiscoveryReview = async () => ({ review: source({ reviewId: second }) });
  service.listDiscoveryReviews = async () => ({ reviews: [source({ projectId: other })] });
  await rejects(read(director, ref, guard), 'UNAVAILABLE');
  await rejects(decide(director, input, guard), 'UNAVAILABLE');
  assert.deepEqual((await list(main, { projectId }, guard)).items, []);
  assert.deepEqual((await list(director, { projectId }, guard)).retained, [{ ...ref, status: 'needs_review' }]);
});
