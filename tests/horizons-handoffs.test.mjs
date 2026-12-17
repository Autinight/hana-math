import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hashRequestPayload as hash } from '../packages/hana-math/idempotency-store.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonHandoffs } from '../packages/hana-math/horizons/handoffs.mjs';

const sourceProjectId = 'project-source', sourceArtifactId = 'pa-123456abcdef', contentHash = 'c'.repeat(64);
const derivedFrom = { mode: 'derive_new_goal', sourceProjectId, sourceArtifactId, sourceContentHash: contentHash };
const proof = { mode: 'derive_new_goal', sourceProjectId, sourceArtifactId, contentHash };
const projectId = 'project-created', taskId = 'task-1';
const actor = { role: 'director', agentId: 'director', revision: 4 };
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
  return { actual, archive, artifact, calls, candidateGoalId, context, file, projects, proposal, sources,
    service, prepare, run };
}

test('ordinary creation and explicit start have independent single flights and durable links', async t => {
  const f = await setup(t);
  const { service, calls, actual, context, candidateGoalId, run } = f;
  const referenceProjectIds = [sourceProjectId];
  const [{ handoffId }, duplicate] = await Promise.all([f.prepare({ referenceProjectIds }), f.prepare({ referenceProjectIds })]);
  assert.equal(duplicate.handoffId, handoffId);
  await rejects(f.prepare({ workers: 3, referenceProjectIds }), 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(duplicate, { handoffId, candidateGoalId, version: 1, mode: 'create', state: 'prepared' });
  assert.deepEqual(await run('check', handoffId), duplicate);
  assert.deepEqual(await service.links(actor, { candidateGoalId }), { items: [duplicate] });
  assert.deepEqual(await service.links(user, { projectId }), { items: [] });
  await rejects(run('start', handoffId), 'PROJECT_NOT_IDLE');
  assert.equal(calls.create.length, 0);
  actual.state = 'queued';
  actual.referenceProjectIds = referenceProjectIds;
  const [first, second] = await Promise.allSettled([run('execute', handoffId), run('execute', handoffId)]);
  assert.equal(first.value.state, 'queued');
  assert.equal(first.value.taskId, taskId);
  assert.equal(second.reason.code, 'HORIZONS_IN_PROGRESS');
  assert.deepEqual(calls.create, [{ input: { problem, workers: 2, referenceProjects: [{ projectId: sourceProjectId }], startGoal: false }, ctx: context }]);
  const queued = { items: [{ ...duplicate, state: 'queued', projectId }] };
  assert.deepEqual(await service.links(user, { candidateGoalId }), queued);
  assert.deepEqual(await service.links(actor, { projectId }), queued);
  assert.deepEqual(await service.links(actor, { projectId: sourceProjectId }), { items: [] });
  await rejects(run('start', handoffId), 'PROJECT_NOT_IDLE');
  actual.state = 'ready';
  assert.equal((await run('check', handoffId)).state, 'ready');
  assert.equal((await run('execute', handoffId)).state, 'ready');
  assert.equal(calls.create.length, 1);
  const links = { items: [{ handoffId, projectId, candidateGoalId, state: 'ready', mode: 'create', version: 1 }] };
  assert.deepEqual(await service.links(user, { projectId }), links);
  assert.deepEqual(await service.links(actor, { candidateGoalId }), links);
  assert.equal(calls.goal.length, 0);
  const starts = await Promise.allSettled([run('start', handoffId), run('start', handoffId)]);
  assert.equal(starts[0].value.state, 'started');
  assert.equal(starts[1].reason.code, 'HORIZONS_IN_PROGRESS');
  await rejects(run('start', handoffId), 'PROJECT_NOT_IDLE');
  assert.deepEqual(calls.goal, [{ action: 'start', input: { projectId, authorized: true }, ctx: context }]);
  assert.equal((await service.links(user, { projectId })).items[0].state, 'started');
  assert.doesNotMatch(await fs.readFile(f.file, 'utf8'), /original-conversation|sessionPath|sessionHash|callToken|projectIds|digest/);
});

test('the current Director can continue a handoff from another native session', async t => {
  const f = await setup(t);
  for (const extra of [{ workers: 0 }, { workers: 1.5 }, { workers: 8 }, { mode: 'supersede_goal' }, { startGoal: true },
    { referenceProjectIds: [sourceProjectId, sourceProjectId] }, { sourceProjectId }, { ...proof, referenceProjectIds: [] },
    { ...proof, sourceBranchId: 'rb-x' }, { ...proof, seedRootFactIds: [] }, { ...proof, contentHash: 'bad' },
    { action: 'approve' }, { action: 'resume_setup' }, { decision: 'approve' }]) await rejects(f.prepare(extra), 'INVALID_INPUT');
  await rejects(f.prepare({ referenceProjectIds: ['invalid'] }), 'INVALID_INPUT');
  await rejects(f.prepare({ expectedVersion: 2 }), 'VERSION_CONFLICT');
  await rejects(f.service.run(user, f.proposal, f.context, allow), 'DENIED');
  await rejects(f.service.run(actor, f.proposal, f.context), 'DENIED');
  await rejects(f.service.links({ role: 'main' }, { projectId }), 'DENIED');
  assert.equal(f.calls.get.length, 0);
  await rejects(f.prepare({ ...proof, sourceProjectId: 'project-other' }), 'EVIDENCE_MISMATCH');
  const { handoffId } = await f.prepare();
  const execute = { action: 'execute', handoffId };
  await rejects(f.service.run({ ...actor, role: 'main' }, execute, f.context, allow), 'DENIED');
  await rejects(f.service.run(actor, execute, {}, allow), 'DENIED');
  await rejects(f.service.run(actor, { ...execute, authorized: true }, f.context, allow), 'INVALID_INPUT');
  await rejects(f.run('request_start', handoffId), 'INVALID_INPUT');
  assert.equal(f.calls.create.length, 0);
  const next = { sessionPath: '/synthetic/next' };
  assert.equal((await f.service.run(actor, f.proposal, next, allow)).handoffId, handoffId);
  assert.equal((await f.service.run(actor, execute, next, allow)).state, 'ready');
  assert.equal(f.calls.create[0].ctx, next);
  assert.equal(f.calls.receipt[0].ctx, next);
  const replacement = { role: 'director', agentId: 'next', revision: 5 };
  const started = await f.service.run(replacement, { action: 'start', handoffId }, f.context, allow);
  assert.equal(started.state, 'started');
  assert.equal(f.calls.goal[0].ctx, f.context);
});

test('a handoff retains distinct authors for the draft, creation and launch across roles', async t => {
  const { prepare, service, context, file } = await setup(t);
  const { handoffId } = await prepare();
  const operator = Object.freeze({ role: 'operator', agentId: 'session-' + 'a'.repeat(24) });
  const replacement = { role: 'director', agentId: operator.agentId, revision: 5 };
  assert.equal((await service.run(operator, { action: 'execute', handoffId }, context, allow)).state, 'ready');
  assert.equal((await service.run(replacement, { action: 'start', handoffId }, context, allow)).state, 'started');
  const [saved] = JSON.parse(await fs.readFile(file, 'utf8')).rows;
  assert.deepEqual(saved.actor, actor);
  assert.deepEqual(saved.executedBy, operator);
  assert.deepEqual(saved.startedBy, replacement);
});

test('legacy ledger keeps historical data, permits explicit handoffs and never retries rejections', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'horizons-legacy-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, 'horizons', 'handoffs.json');
  await fs.mkdir(path.dirname(file));
  const candidateGoalId = 'candidate-' + 'a'.repeat(32), handoffId = 'handoff-' + 'b'.repeat(32);
  const draft = { candidateGoalId, version: 1, mode: 'create', workers: 2, problem, referenceProjectIds: [], sources: [] };
  const legacy = { handoffId, key: hash([actor.agentId, 'old']), actor: { ...actor, projectIds: [sourceProjectId] },
    sessionHash: hash([handoffId, '/synthetic/old']), draft };
  const archive = { async read(reader) {
    assert.deepEqual(reader, actor);
    return { candidateGoalId, version: 1, status: 'open', body: problem };
  } };
  const context = { sessionPath: '/synthetic/new' };
  const calls = [];
  const projects = {
    async create(input, ctx) {
      calls.push('create');
      assert.equal(input.startGoal, false);
      assert.equal(ctx, context);
      return { projectId, taskId };
    },
    async horizonReceipt() {
      return { projectId, taskId, state: 'ready', startup: { state: 'skipped' }, problem, workers: 2,
        referenceProjectIds: [], startGoal: false, goalState: 'unmanaged' };
    },
    async goal(action, input, ctx) {
      calls.push(action);
      assert.deepEqual(input, { projectId, authorized: true });
      assert.equal(ctx, context);
      return { projectId, state: 'active' };
    },
  };
  const service = createHorizonHandoffs({ dataDir, archive, projects, checkSources: async () => [] });
  const run = action => service.run(actor, { action, handoffId }, context, allow);
  for (const state of ['pending_create', 'create_approved', 'create_rejected', 'pending_start', 'start_approved', 'start_rejected']) {
    calls.length = 0;
    const starting = state.includes('start');
    const rows = [{ ...legacy, state, ...(starting && { projectId, taskId }) }];
    await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, rows, checksum: hash(rows) }));
    await run('check');
    const { items } = await service.links(actor, { projectId });
    assert.deepEqual(items.map(item => item.state), starting ? ['ready'] : []);
    assert.deepEqual(calls, []);
    const action = starting ? 'start' : 'execute';
    if (state.endsWith('_rejected')) {
      await rejects(run(action), 'DENIED');
      assert.deepEqual(calls, []);
    } else {
      assert.equal((await run(action)).state, starting ? 'started' : 'ready');
      await run('execute');
      if (starting) await rejects(run('start'), 'PROJECT_NOT_IDLE');
      assert.deepEqual(calls, [starting ? 'start' : 'create']);
    }
    const [saved] = JSON.parse(await fs.readFile(file, 'utf8')).rows;
    assert.deepEqual(saved.actor, legacy.actor);
    assert.equal(saved.sessionHash, legacy.sessionHash);
  }
});

test('candidate and evidence changes block execution but do not erase historical version links', async t => {
  const f = await setup(t);
  const { handoffId } = await f.prepare();
  f.sources[0].version++;
  assert.equal((await f.run('check', handoffId)).state, 'prepared');
  await rejects(f.run('execute', handoffId), 'SOURCE_CHANGED');
  f.sources[0].version--;
  f.sources[0].claims[0].status = 'needs_review';
  await rejects(f.run('execute', handoffId), 'SOURCE_CHANGED');
  assert.equal(f.calls.create.length, 0);
  f.sources[0].claims[0].status = 'verified';
  await f.run('execute', handoffId);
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
  assert.deepEqual(await f.service.links(next, { projectId }), links);
  const read = f.archive.read;
  f.archive.read = async (...args) => {
    const entry = await read(...args);
    entry.history[0].body = 'mismatched historical body';
    return entry;
  };
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  assert.equal(f.calls.goal.length, 0);
});

test('a delayed receipt links the historical version, never authorizes an outdated start', async t => {
  const f = await setup(t), { handoffId: id } = await f.prepare();
  f.actual.state = 'preparing';
  assert.equal((await f.run('execute', id)).state, 'queued');
  f.sources[0].claims[0].status = 'needs_review';
  f.actual.state = 'ready';
  await rejects(f.run('start', id), 'SOURCE_CHANGED');
  await f.archive.write(actor, { action: 'revise_candidate', candidateGoalId: f.candidateGoalId, expectedVersion: 1,
    status: 'withdrawn', body: 'Withdrawn', reason: 'evidence changed', idempotencyKey: 'withdraw' });
  await rejects(f.run('check', id, () => false), 'DENIED');
  const read = f.archive.read;
  f.archive.read = async (...args) => {
    const entry = await read(...args);
    entry.history[0].body = 'Not the original question';
    return entry;
  };
  await rejects(f.run('check', id), 'VERSION_CONFLICT');
  f.archive.read = read;
  for (const action of ['check', 'execute']) assert.equal((await f.run(action, id)).state, 'ready');
  assert.deepEqual((await f.service.links(actor, { projectId })).items,
    [{ handoffId: id, projectId, candidateGoalId: f.candidateGoalId, state: 'ready', mode: 'create', version: 1 }]);
  await rejects(f.run('start', id), 'VERSION_CONFLICT');
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.goal.length, 0);
});

test('confirmed handoffs retain their original configuration but still check live tasks, provenance and start conditions', async t => {
  const f = await setup(t), { handoffId } = await f.prepare();
  await f.run('execute', handoffId);
  for (const change of [{ workers: 3 }, { referenceProjectIds: [sourceProjectId] }]) {
    const original = structuredClone(f.actual);
    Object.assign(f.actual, change);
    for (const action of ['check', 'start']) await rejects(f.run(action, handoffId), 'RECEIPT_MISMATCH');
    Object.assign(f.actual, original);
  }
  assert.deepEqual([f.calls.create.length, f.calls.goal.length], [1, 0]);
  await f.run('start', handoffId);
  assert.equal((await f.run('check', handoffId)).state, 'started');
  const original = structuredClone(f.actual);
  for (const change of [{ taskId: 'task-other' }, { projectId: 'project-other' }, { derivedFrom }, { problem: 'Other' }, { startGoal: true }]) {
    Object.assign(f.actual, change);
    await rejects(f.run('check', handoffId), 'RECEIPT_MISMATCH');
    Object.assign(f.actual, original, { derivedFrom: null });
  }
  f.actual.state = 'unconfirmed';
  await rejects(f.run('check', handoffId), 'PROJECT_NOT_READY');
  assert.deepEqual([f.calls.create.length, f.calls.goal.length], [1, 1]);
});

test('failed or cancelled setup is not still queued; manual recovery can only repair the original link', async t => {
  const f = await setup(t), { handoffId: id } = await f.prepare();
  f.actual.state = 'queued';
  await f.run('execute', id);
  f.actual.state = 'unconfirmed';
  for (const action of ['check', 'execute']) {
    const result = await f.run(action, id);
    assert.equal(result.state, 'setup_unconfirmed');
    assert.equal(result.projectId, projectId);
    assert.equal(result.taskId, taskId);
  }
  await rejects(f.run('start', id), 'PROJECT_NOT_IDLE');
  assert.deepEqual(await f.service.links(actor, { projectId }), { items: [] });
  f.actual.state = 'ready';
  f.actual.startGoal = true;
  await rejects(f.run('check', id), 'RECEIPT_MISMATCH');
  f.actual.startGoal = false;
  assert.equal((await f.run('check', id)).state, 'ready');
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.goal.length, 0);
});

test('receipt lost before or after trusted callback: no ordinary retry, repair only against actual task and prepared inputs', async t => {
  const f = await setup(t);
  let count = 0;
  f.projects.create = async (_input, _ctx, hook) => {
    if (++count === 2) await hook({ projectId, taskId });
    throw new Error('lost response');
  };
  const { handoffId: unknown } = await f.prepare();
  await rejects(f.run('execute', unknown), 'CREATE_UNCONFIRMED');
  await rejects(f.run('execute', unknown), 'CREATE_UNCONFIRMED');
  assert.equal((await f.run('check', unknown)).state, 'create_unconfirmed');
  assert.equal(count, 1);
  const { handoffId: known } = await f.prepare({ idempotencyKey: 'new-handoff' });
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
  const { handoffId: id } = await f.prepare();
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
    policy: { requireProvenance: true } });
  f.artifact.contentHash = 'a'.repeat(64);
  await rejects(f.run('execute', handoffId), 'EVIDENCE_MISMATCH');
  f.artifact.contentHash = contentHash;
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
  f.actual.derivedFrom = { ...derivedFrom, sourceContentHash: '0'.repeat(64) };
  await rejects(f.run('start', handoffId), 'RECEIPT_MISMATCH');
  await rejects(f.run('check', handoffId), 'RECEIPT_MISMATCH');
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
  const { handoffId: id } = await f.prepare(proof);
  for (const action of ['execute', 'execute', 'start']) await rejects(f.run(action, id), 'RECEIPT_MISMATCH');
  const result = await f.run('check', id);
  assert.equal(result.state, 'receipt_mismatch');
  assert.equal(result.projectId, projectId);
  assert.equal(f.calls.fork.length, 1);
  assert.equal(f.calls.goal.length, 0);
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  assert.deepEqual(await f.service.links(actor, { candidateGoalId: f.candidateGoalId }), { items: [] });
  assert.match(await fs.readFile(f.file, 'utf8'), /project-created/);
});

for (const [method, code] of [
  ['forkFromProof', 'PROJECT_OWNER_DENIED'], ['forkFromProof', 'FORK_ARTIFACT_INVALID'],
  ['create', 'POOL_ROSTER_REQUIRED'],
]) test(`explicit handoff denial ${code} cannot be replayed`, async t => {
  const f = await setup(t);
  const { handoffId: id } = await f.prepare(method === 'forkFromProof' ? proof : {});
  let attempts = 0;
  f.projects[method] = async () => {
    attempts++;
    throw Object.assign(new Error('denied'), { code });
  };
  await rejects(f.run('execute', id), 'CREATE_FAILED');
  await rejects(f.run('execute', id), 'CREATE_FAILED');
  assert.equal((await f.run('check', id)).state, 'create_failed');
  assert.equal(attempts, 1);
});

test('a queued task with the wrong problem is never linked, even when both IDs match', async t => {
  const f = await setup(t);
  const create = f.projects.create;
  f.projects.create = async (...args) => { await create(...args); throw new Error('lost return'); };
  const { handoffId } = await f.prepare();
  await rejects(f.run('execute', handoffId), 'CREATE_UNCONFIRMED');
  Object.assign(f.actual, { state: 'queued', problem: 'A different goal' });
  await rejects(f.run('check', handoffId), 'RECEIPT_MISMATCH');
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  f.actual.problem = problem;
  assert.equal((await f.run('check', handoffId)).state, 'queued');
  assert.equal(f.calls.create.length, 1);
});

test('an unknown creation result stays pending and a late task is matched only to its original project', async t => {
  const f = await setup(t);
  let attempts = 0;
  f.projects.create = async () => {
    attempts++;
    throw Object.assign(new Error('no receipt'), { code: 'PROJECT_CREATOR_UNCONFIRMED',
      ...(attempts === 2 && { projectId, taskId: null }) });
  };
  const first = await f.prepare();
  await rejects(f.run('execute', first.handoffId), 'CREATE_UNCONFIRMED');
  assert.equal((await f.run('check', first.handoffId)).state, 'create_unconfirmed');
  await rejects(f.run('execute', first.handoffId), 'CREATE_UNCONFIRMED');
  const { handoffId } = await f.prepare({ idempotencyKey: 'late' });
  await rejects(f.run('execute', handoffId), 'CREATE_UNCONFIRMED');
  f.actual.problem = 'A different project';
  await rejects(f.run('check', handoffId), 'RECEIPT_MISMATCH');
  assert.deepEqual(await f.service.links(user, { projectId }), { items: [] });
  f.actual.problem = problem;
  const ready = await f.run('execute', handoffId);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.taskId, taskId);
  assert.equal(attempts, 2);
});

test('changing grants at the dispatch boundary stops creation and start', async t => {
  const f = await setup(t);
  const { handoffId: id } = await f.prepare();
  await rejects(f.run('execute', id, async () => !(await fs.readFile(f.file, 'utf8')).includes('create_unconfirmed')), 'DENIED');
  assert.equal(f.calls.create.length, 0);
  await rejects(f.run('execute', id), 'CREATE_UNCONFIRMED');
  const { handoffId: next } = await f.prepare({ idempotencyKey: 'separate-handoff' });
  await f.run('execute', next);
  await rejects(f.run('start', next, async () => !(await fs.readFile(f.file, 'utf8')).includes('start_unconfirmed')), 'DENIED');
  await rejects(f.run('start', next), 'START_UNCONFIRMED');
  assert.equal(f.calls.goal.length, 0);
});

test('unconfirmed start is never retried even after restart and corrupt ledger never resets', async t => {
  const f = await setup(t);
  const { handoffId: id } = await f.prepare();
  await f.run('execute', id);
  let count = 0;
  f.projects.goal = async () => { count++; throw new Error('lost response'); };
  await rejects(f.run('start', id), 'START_UNCONFIRMED');
  assert.equal((await f.run('check', id)).state, 'start_unconfirmed');
  await rejects(f.run('start', id), 'START_UNCONFIRMED');
  f.actual.startup.state = 'accepted';
  f.actual.goalState = 'active';
  assert.equal((await f.run('check', id)).state, 'start_unconfirmed');
  await rejects(f.run('start', id), 'PROJECT_NOT_IDLE');
  assert.equal(count, 1);
  const data = (await fs.readFile(f.file, 'utf8')).replace('start_unconfirmed', 'ready');
  await fs.writeFile(f.file, data);
  await rejects(f.run('start', id), 'CORRUPT');
  await rejects(f.prepare(), 'CORRUPT');
  assert.equal(await fs.readFile(f.file, 'utf8'), data);
  assert.equal(count, 1);
});
