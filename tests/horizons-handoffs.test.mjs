import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonHandoffs } from '../packages/hana-math/horizons/handoffs.mjs';

const sourceProjectId = 'project-source', sourceArtifactId = 'pa-123456abcdef', contentHash = 'c'.repeat(64);
const derivedFrom = { mode: 'derive_new_goal', sourceProjectId, sourceArtifactId, sourceContentHash: contentHash };
const proof = { mode: 'derive_new_goal', sourceProjectId, sourceArtifactId, contentHash };
const projectId = 'project-created', taskId = 'task-1';
const actor = { role: 'director', agentId: 'director', revision: 4, projectIds: [sourceProjectId] };
const user = { role: 'user' };
const problem = '  What changes for four boundaries?\n';
const allow = () => true;
const rejects = (promise, code) => assert.rejects(promise, { code: `HORIZONS_${code}` });

async function setup(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-handoff-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'horizons', 'handoffs.json');
  const archive = createHorizonArchive({ dataDir });
  const { inspirationId } = await archive.write(actor, { action: 'create', kind: 'inspiration', body: 'An observation',
    idempotencyKey: 'note', originProjectId: sourceProjectId });
  const { candidateGoalId } = await archive.write(actor, { action: 'candidate', body: problem, reason: 'test',
    sourceInspirationIds: [inspirationId], idempotencyKey: 'candidate' });
  const context = { sessionPath: '/synthetic/original-conversation' };
  const proposal = { action: 'prepare', candidateGoalId, expectedVersion: 1, workers: 2, mode: 'create', idempotencyKey: 'one' };
  const sources = [{ kind: 'inspiration', id: inspirationId, version: 1, claims: [{ index: 0, status: 'verified' }] }];
  const artifact = { projectId: sourceProjectId, artifactId: sourceArtifactId, contentHash, currentValidity: { status: 'valid' } };
  const calls = { create: [], fork: [], goal: [], get: [], receipt: [] };
  const actual = { projectId, taskId, state: 'ready', startup: { state: 'skipped' }, problem, workers: 2,
    referenceProjectIds: [], startGoal: false, goalState: 'unmanaged' };
  const proofArtifacts = { async get(input, policy) { calls.get.push({ input, policy }); return { artifact }; } };
  const projects = {
    async create(input, ctx, onQueued) {
      calls.create.push({ input, ctx });
      await onQueued({ projectId, taskId });
      return { projectId, taskId, state: 'queued' };
    },
    async forkFromProof(input, ctx) {
      calls.fork.push({ input, ctx });
      Object.assign(actual, { taskId: null, problem: problem.trim(), derivedFrom });
      return { projectId, ...derivedFrom, snapshotCreatedFromBranch: false };
    },
    async horizonReceipt(id, ctx) { calls.receipt.push({ id, ctx }); return actual; },
    async goal(action, input, ctx) {
      calls.goal.push({ action, input, ctx });
      actual.goalState = 'active';
      return { projectId, state: 'active' };
    },
  };
  async function checkSources(reader, entry, guard) {
    assert.equal(entry.candidateGoalId, candidateGoalId);
    await guard();
    await archive.read(reader, { action: 'get', inspirationId });
    return structuredClone(sources);
  }
  const reopen = () => createHorizonHandoffs({ dataDir, archive, projects, proofArtifacts, checkSources });
  const service = reopen();
  const prepare = (extra = {}) => service.run(actor, { ...proposal, ...extra }, context, allow);
  const run = (action, handoffId, guard = allow) => reopen().run(actor, { action, handoffId }, context, guard);
  const decision = async (decision = 'approve') => {
    const { items } = await reopen().pending();
    assert.equal(items.length, 1);
    const [{ handoffId, digest, stage }] = items;
    return { handoffId, digest, stage, decision };
  };
  const decide = async value => service.decide(await decision(value), allow);
  const approved = async extra => {
    const { handoffId } = await prepare(extra);
    await decide();
    return handoffId;
  };
  return { actual, archive, artifact, calls, candidateGoalId, context, file, projects, proposal, sources,
    reopen, service, prepare, run, decision, decide, approved };
}

test('ordinary creation and start have independent local approvals, single flights and durable links', async t => {
  const f = await setup(t);
  const { service, calls, actual, context, candidateGoalId, sources, run, decision, decide } = f;
  const referenceProjectIds = [sourceProjectId];
  const [{ handoffId }, duplicate] = await Promise.all([f.prepare({ referenceProjectIds }), f.prepare({ referenceProjectIds })]);
  assert.equal(duplicate.handoffId, handoffId);
  await rejects(f.prepare({ workers: 3, referenceProjectIds }), 'IDEMPOTENCY_CONFLICT');
  await rejects(run('execute', handoffId), 'APPROVAL_REQUIRED');
  const consent = await decision();
  assert.deepEqual(await service.pending(), { items: [{ handoffId, stage: 'create', digest: consent.digest,
    agentId: actor.agentId, candidateGoalId, version: 1, problem, workers: 2, mode: 'create', referenceProjectIds, sources }] });
  await rejects(service.decide({ ...consent, stage: 'start' }, allow), 'APPROVAL_CONFLICT');
  await rejects(service.decide({ ...consent, digest: 'a'.repeat(64) }, allow), 'APPROVAL_CONFLICT');
  await rejects(service.decide(consent, () => false), 'DENIED');
  await decide();
  await rejects(service.decide(consent, allow), 'APPROVAL_CONFLICT');
  assert.equal(calls.create.length, 0);
  actual.state = 'queued';
  actual.referenceProjectIds = referenceProjectIds;
  const [first, second] = await Promise.allSettled([run('execute', handoffId), run('execute', handoffId)]);
  assert.equal(first.value.state, 'queued');
  assert.equal(first.value.taskId, taskId);
  assert.equal(second.reason.code, 'HORIZONS_IN_PROGRESS');
  assert.deepEqual(calls.create, [{ input: { problem, workers: 2, referenceProjects: [{ projectId: sourceProjectId }], startGoal: false }, ctx: context }]);
  assert.deepEqual(await service.links(user, { candidateGoalId }), { items: [] });
  await rejects(run('request_start', handoffId), 'PROJECT_NOT_IDLE');
  actual.state = 'ready';
  assert.equal((await run('check', handoffId)).state, 'ready');
  assert.equal((await run('execute', handoffId)).state, 'ready');
  assert.equal(calls.create.length, 1);
  const links = { items: [{ projectId, candidateGoalId, state: 'ready', mode: 'create', version: 1 }] };
  assert.deepEqual(await service.links(user, { projectId }), links);
  assert.deepEqual(await service.links(actor, { candidateGoalId }), links);
  assert.deepEqual(await service.links({ ...actor, projectIds: [projectId] }, { projectId }), { items: [] });
  await rejects(run('start', handoffId), 'APPROVAL_REQUIRED');
  await run('request_start', handoffId);
  const start = await decision();
  assert.equal(start.stage, 'start');
  assert.notEqual(start.digest, consent.digest);
  assert.equal((await service.pending()).items[0].projectId, projectId);
  await rejects(service.decide({ ...start, digest: consent.digest }, allow), 'APPROVAL_CONFLICT');
  await rejects(run('start', handoffId), 'APPROVAL_REQUIRED');
  await decide();
  assert.equal(calls.goal.length, 0);
  const starts = await Promise.allSettled([run('start', handoffId), run('start', handoffId)]);
  assert.equal(starts[0].value.state, 'started');
  assert.equal(starts[1].reason.code, 'HORIZONS_IN_PROGRESS');
  await rejects(run('start', handoffId), 'PROJECT_NOT_IDLE');
  assert.deepEqual(calls.goal, [{ action: 'start', input: { projectId, authorized: true }, ctx: context }]);
  assert.equal((await service.links(user, { projectId })).items[0].state, 'started');
  assert.doesNotMatch(await fs.readFile(f.file, 'utf8'), /original-conversation|sessionPath|callToken/);
});

test('strict action boundary, scoped references, session and revision; rejection grants nothing', async t => {
  const f = await setup(t);
  for (const extra of [{ workers: 0 }, { workers: 1.5 }, { workers: 8 }, { mode: 'supersede_goal' }, { startGoal: true },
    { referenceProjectIds: [sourceProjectId, sourceProjectId] }, { sourceProjectId }, { ...proof, referenceProjectIds: [] },
    { ...proof, sourceBranchId: 'rb-x' }, { ...proof, seedRootFactIds: [] }, { ...proof, contentHash: 'bad' },
    { action: 'approve' }, { action: 'resume_setup' }, { decision: 'approve' }]) await rejects(f.prepare(extra), 'INVALID_INPUT');
  await rejects(f.prepare({ referenceProjectIds: ['project-other'] }), 'SOURCE_DENIED');
  await rejects(f.prepare({ ...proof, sourceProjectId: 'project-other' }), 'SOURCE_DENIED');
  await rejects(f.prepare({ expectedVersion: 2 }), 'VERSION_CONFLICT');
  await rejects(f.service.run(user, f.proposal, f.context, allow), 'DENIED');
  await rejects(f.service.run(actor, f.proposal, f.context), 'DENIED');
  await rejects(f.service.links({ role: 'main' }, { projectId }), 'DENIED');
  assert.equal(f.calls.get.length, 0);
  const { handoffId } = await f.prepare();
  const execute = { action: 'execute', handoffId };
  assert.deepEqual(await f.service.pending(actor), await f.service.pending());
  const consent = await f.decision();
  for (const changed of [{ revision: 5 }, { agentId: 'other' }, { projectIds: [] }]) {
    const other = { ...actor, ...changed };
    assert.deepEqual(await f.service.pending(other), { items: [] });
    await rejects(f.service.decide(consent, allow, other), 'DENIED');
    await rejects(f.service.run(other, execute, f.context, allow), 'DENIED');
  }
  await rejects(f.service.run(actor, execute, { sessionPath: 'different' }, allow), 'DENIED');
  await rejects(f.service.run(actor, { ...execute, authorized: true }, f.context, allow), 'INVALID_INPUT');
  await f.service.decide(await f.decision('reject'), allow, actor);
  await rejects(f.run('execute', handoffId), 'APPROVAL_REQUIRED');
  assert.deepEqual(await f.service.pending(), { items: [] });
  assert.equal(f.calls.create.length, 0);
});

test('candidate and evidence changes block execution but do not erase historical version links', async t => {
  const f = await setup(t);
  const { handoffId } = await f.prepare();
  f.sources[0].version++;
  await rejects(f.decide(), 'SOURCE_CHANGED');
  f.sources[0].version--;
  await f.decide();
  f.sources[0].claims[0].status = 'needs_review';
  await rejects(f.run('execute', handoffId), 'SOURCE_CHANGED');
  assert.equal(f.calls.create.length, 0);
  f.sources[0].claims[0].status = 'verified';
  await f.run('execute', handoffId);
  await f.run('request_start', handoffId);
  await f.decide();
  f.actual.goalState = 'paused';
  await rejects(f.run('start', handoffId), 'PROJECT_NOT_IDLE');
  f.actual.goalState = 'unmanaged';
  f.sources[0].version++;
  await rejects(f.run('start', handoffId), 'SOURCE_CHANGED');
  const links = await f.service.links(user, { projectId });
  assert.equal(links.items[0].version, 1);
  f.sources[0].version--;
  await f.archive.write(actor, { action: 'revise_candidate', candidateGoalId: f.candidateGoalId, expectedVersion: 1,
    status: 'withdrawn', body: 'New question', reason: 'withdrawn', idempotencyKey: 'revision' });
  await rejects(f.run('start', handoffId), 'VERSION_CONFLICT');
  await rejects(f.prepare({ expectedVersion: 2, idempotencyKey: 'next' }), 'VERSION_CONFLICT');
  assert.deepEqual(await f.service.links(actor, { projectId }), links);
  const next = { ...actor, agentId: 'replacement', revision: 5 };
  assert.deepEqual(await f.service.links(next, { projectId }), { items: [] });
  assert.deepEqual(await f.service.links({ ...next, projectIds: [sourceProjectId, projectId] }, { projectId }), links);
  assert.deepEqual(await f.service.links({ ...next, projectIds: [projectId] }, { projectId }), { items: [] });
  const read = f.archive.read;
  f.archive.read = async (...args) => {
    const entry = await read(...args);
    entry.history[0].body = 'mismatched historical body';
    return entry;
  };
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  assert.equal(f.calls.goal.length, 0);
});

test('a delayed receipt links the approved historical version, never reauthorizes an outdated start', async t => {
  const f = await setup(t), id = await f.approved();
  f.actual.state = 'preparing';
  assert.equal((await f.run('execute', id)).state, 'queued');
  f.sources[0].claims[0].status = 'needs_review';
  f.actual.state = 'ready';
  await rejects(f.run('request_start', id), 'SOURCE_CHANGED');
  await f.archive.write(actor, { action: 'revise_candidate', candidateGoalId: f.candidateGoalId, expectedVersion: 1,
    status: 'withdrawn', body: 'Withdrawn', reason: 'evidence changed', idempotencyKey: 'withdraw' });
  await rejects(f.run('check', id, () => false), 'DENIED');
  const read = f.archive.read;
  f.archive.read = async (...args) => {
    const entry = await read(...args);
    entry.history[0].body = 'Not the approved question';
    return entry;
  };
  await rejects(f.run('check', id), 'VERSION_CONFLICT');
  f.archive.read = read;
  for (const action of ['check', 'execute']) assert.equal((await f.run(action, id)).state, 'ready');
  assert.deepEqual((await f.service.links(actor, { projectId })).items,
    [{ projectId, candidateGoalId: f.candidateGoalId, state: 'ready', mode: 'create', version: 1 }]);
  await rejects(f.run('request_start', id), 'VERSION_CONFLICT');
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.goal.length, 0);
});

test('failed or cancelled setup is not still queued; manual recovery can only repair the original link', async t => {
  const f = await setup(t), id = await f.approved();
  f.actual.state = 'queued';
  await f.run('execute', id);
  f.actual.state = 'unconfirmed';
  for (const action of ['check', 'execute']) {
    const result = await f.run(action, id);
    assert.equal(result.state, 'setup_unconfirmed');
    assert.equal(result.projectId, projectId);
    assert.equal(result.taskId, taskId);
  }
  await rejects(f.run('request_start', id), 'PROJECT_NOT_IDLE');
  assert.deepEqual(await f.service.links(actor, { projectId }), { items: [] });
  f.actual.state = 'ready';
  f.actual.startGoal = true;
  await rejects(f.run('check', id), 'RECEIPT_MISMATCH');
  f.actual.startGoal = false;
  assert.equal((await f.run('check', id)).state, 'ready');
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.goal.length, 0);
});

test('receipt lost before or after trusted callback: no ordinary retry, repair only against actual task and approved inputs', async t => {
  const f = await setup(t);
  let count = 0;
  f.projects.create = async (_input, _ctx, hook) => {
    if (++count === 2) await hook({ projectId, taskId });
    throw new Error('lost response');
  };
  const unknown = await f.approved();
  await rejects(f.run('execute', unknown), 'CREATE_UNCONFIRMED');
  await rejects(f.run('execute', unknown), 'CREATE_UNCONFIRMED');
  assert.equal((await f.run('check', unknown)).state, 'create_unconfirmed');
  assert.equal(count, 1);
  const known = await f.approved({ idempotencyKey: 'new-approval' });
  await rejects(f.run('execute', known), 'CREATE_UNCONFIRMED');
  const original = structuredClone(f.actual);
  for (const change of [{ projectId: 'project-foreign' }, { taskId: 'task-other' }, { startGoal: true }, { startGoal: null },
    { workers: 3 }, { problem: problem.trim() }, { startup: { state: 'accepted' } }, { referenceProjectIds: [sourceProjectId] }, { derivedFrom }]) {
    Object.assign(f.actual, change);
    await rejects(f.run('check', known), 'RECEIPT_MISMATCH');
    assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
    Object.assign(f.actual, original, { derivedFrom: null });
  }
  assert.equal((await f.run('execute', known)).state, 'ready');
  assert.equal(count, 2);
  assert.equal((await f.service.links(actor, { projectId })).items.length, 1);
});

test('lost link commit leaves only a receipt; creator denial and later reconciliation never reissue creation', async t => {
  const f = await setup(t);
  const id = await f.approved();
  let revoked = false;
  const original = f.projects.horizonReceipt;
  f.projects.horizonReceipt = async (...args) => { revoked = true; return original(...args); };
  await rejects(f.run('execute', id, () => !revoked), 'DENIED');
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  f.projects.horizonReceipt = async () => { throw Object.assign(new Error('denied'), { code: 'PROJECT_OWNER_DENIED' }); };
  await assert.rejects(f.run('execute', id), { code: 'PROJECT_OWNER_DENIED' });
  f.projects.horizonReceipt = original;
  assert.equal((await f.run('check', id)).state, 'ready');
  assert.equal(f.calls.create.length, 1);
  assert.equal((await f.service.links(user, { projectId })).items.length, 1);
});

test('derive refreshes the pinned artifact under provenance policy and only replays a missing response with the same fork key', async t => {
  const f = await setup(t);
  const { handoffId } = await f.prepare(proof);
  assert.deepEqual(f.calls.get[0], { input: { projectId: sourceProjectId, artifactId: sourceArtifactId, refreshValidity: true },
    policy: { requireProvenance: true, allowedProjectIds: actor.projectIds } });
  f.artifact.contentHash = 'a'.repeat(64);
  await rejects(f.decide(), 'EVIDENCE_MISMATCH');
  f.artifact.contentHash = contentHash;
  await f.decide();
  f.artifact.currentValidity.status = 'invalid';
  await rejects(f.run('execute', handoffId), 'EVIDENCE_MISMATCH');
  assert.equal(f.calls.fork.length, 0);
  f.artifact.currentValidity.status = 'valid';
  const fork = f.projects.forkFromProof;
  f.projects.forkFromProof = async (...args) => {
    const receipt = await fork(...args);
    if (f.calls.fork.length === 1) throw new Error('response lost');
    return receipt;
  };
  await rejects(f.run('execute', handoffId), 'CREATE_UNCONFIRMED');
  assert.equal((await f.run('check', handoffId)).state, 'create_unconfirmed');
  assert.equal(f.calls.fork.length, 1);
  assert.equal((await f.run('execute', handoffId)).state, 'ready');
  assert.deepEqual(f.calls.fork[0], f.calls.fork[1]);
  const { idempotencyKey } = f.calls.fork[0].input;
  assert.ok(idempotencyKey);
  assert.deepEqual(f.calls.fork[0].input, { mode: 'derive_new_goal', sourceProjectId, sourceArtifactId,
    newProblem: problem, workers: 2, startGoal: false, idempotencyKey });
  await f.run('execute', handoffId);
  await f.run('request_start', handoffId);
  await f.decide();
  f.actual.derivedFrom = { ...derivedFrom, sourceContentHash: '0'.repeat(64) };
  await rejects(f.run('start', handoffId), 'RECEIPT_MISMATCH');
  f.actual.derivedFrom = derivedFrom;
  f.artifact.currentValidity.sourceAvailable = false;
  await rejects(f.run('start', handoffId), 'EVIDENCE_MISMATCH');
  const reads = f.calls.get.length;
  assert.equal((await f.service.links(actor, { projectId })).items.length, 1);
  assert.equal(f.calls.get.length, reads);
  assert.equal(f.calls.fork.length, 2);
  assert.equal(f.calls.goal.length, 0);
});

test('wrong fork receipt pins the created ID but cannot link, replay or start even if derivedFrom looks correct', async t => {
  const f = await setup(t);
  const fork = f.projects.forkFromProof;
  f.projects.forkFromProof = async (...args) => ({ ...await fork(...args), sourceArtifactId: 'pa-000000000000' });
  const id = await f.approved(proof);
  for (const action of ['execute', 'execute', 'request_start', 'start']) await rejects(f.run(action, id), 'RECEIPT_MISMATCH');
  const result = await f.run('check', id);
  assert.equal(result.state, 'receipt_mismatch');
  assert.equal(result.projectId, projectId);
  assert.equal(f.calls.fork.length, 1);
  assert.equal(f.calls.goal.length, 0);
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  assert.match(await fs.readFile(f.file, 'utf8'), /project-created/);
});

test('an explicit fork denial is not a lost receipt and cannot be replayed', async t => {
  const f = await setup(t);
  const id = await f.approved(proof);
  let attempts = 0;
  f.projects.forkFromProof = async () => {
    attempts++;
    throw Object.assign(new Error('denied'), { code: 'PROJECT_OWNER_DENIED' });
  };
  await rejects(f.run('execute', id), 'CREATE_FAILED');
  await rejects(f.run('execute', id), 'CREATE_FAILED');
  assert.equal((await f.run('check', id)).state, 'create_failed');
  assert.equal(attempts, 1);
});

test('changing grants at the dispatch boundary stops creation; a rejected start is never sent', async t => {
  const f = await setup(t);
  const id = await f.approved();
  await rejects(f.run('execute', id, async () => !(await fs.readFile(f.file, 'utf8')).includes('create_unconfirmed')), 'DENIED');
  assert.equal(f.calls.create.length, 0);
  await rejects(f.run('execute', id), 'CREATE_UNCONFIRMED');
  const next = await f.approved({ idempotencyKey: 'separate-approval' });
  await f.run('execute', next);
  await f.run('request_start', next);
  await f.decide('reject');
  await rejects(f.run('start', next), 'APPROVAL_REQUIRED');
  assert.equal(f.calls.goal.length, 0);
});

test('unconfirmed start is never retried even after restart and corrupt ledger never resets', async t => {
  const f = await setup(t);
  const id = await f.approved();
  await f.run('execute', id);
  await f.run('request_start', id);
  await f.decide();
  let count = 0;
  f.projects.goal = async () => { count++; throw new Error('lost response'); };
  await rejects(f.run('start', id), 'START_UNCONFIRMED');
  assert.equal((await f.run('check', id)).state, 'start_unconfirmed');
  await rejects(f.run('start', id), 'APPROVAL_REQUIRED');
  await rejects(f.run('request_start', id), 'APPROVAL_CONFLICT');
  f.actual.startup.state = 'accepted';
  f.actual.goalState = 'active';
  assert.equal((await f.run('check', id)).state, 'start_unconfirmed');
  await rejects(f.run('start', id), 'PROJECT_NOT_IDLE');
  assert.equal(count, 1);
  const data = (await fs.readFile(f.file, 'utf8')).replace('start_unconfirmed', 'start_approved');
  await fs.writeFile(f.file, data);
  await rejects(f.run('start', id), 'CORRUPT');
  await rejects(f.prepare(), 'CORRUPT');
  assert.equal(await fs.readFile(f.file, 'utf8'), data);
  assert.equal(count, 1);
});
