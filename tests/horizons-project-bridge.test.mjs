// Real project, archive, handoff and Python Core services; only the Host and verifier report are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonHandoffs } from '../packages/hana-math/horizons/handoffs.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { padStrictNullableFields, validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { checkedSources, registerHorizonTools } from '../packages/hana-math/horizons/tools.mjs';
import { createHorizonReviews } from '../packages/hana-math/horizons/reviews.mjs';
import { defer, fixture, origin } from './helpers/project-service-fixture.mjs';

const exec = promisify(execFile);
const allow = () => true;
const problem = '  What bounds hold for an arbitrary number of boundary components?\n';
const square = 'Every real square is nonnegative.';
const positive = 'Every real square plus one is positive.';

async function dispatch(dataDir, context, operation, args, verification) {
  const request = { schemaVersion: 1, requestId: randomUUID(), context, operation, arguments: args, verification };
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.research import dispatch
print(json.dumps(dispatch(Path(sys.argv[1]), json.loads(sys.argv[2]))))`;
  const { stdout } = await exec(process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12', ['-B', '-c', script, dataDir, JSON.stringify(request)], {
    env: { ...process.env, PYTHONPATH: path.resolve(import.meta.dirname, '../engine/src') }, timeout: 15000,
  });
  const envelope = JSON.parse(stdout);
  if (!envelope.ok) throw Object.assign(new Error(envelope.error.message), { coreError: envelope.error });
  return envelope.result;
}

const grantTeam = (projects, projectId, expectedRevision = 0, capacity = 2) => projects.privateProjectSettings('authorize',
  { projectId, researchers: [], expectedRevision, capacity }, () => {});

async function setup(t) {
  const f = await fixture(t, { recoveryIdle: true, multiWorker: true, createCore: () => ({
    call: (binding, op, args) => dispatch(f.dataDir, binding, op, args),
    dispose: async () => ({ confirmed: true }),
  }) });
  const { dataDir, service: projects } = f;
  const pool = createPrivatePool(f.sdk);
  const { projectId: sourceProjectId, status } = await f.create({ problem: 'Establish elementary bounds.', startGoal: false });
  assert.equal(status.state, 'ready');
  const actor = { role: 'director', agentId: 'ordinary-user-agent', revision: 1 };
  const archive = createHorizonArchive({ dataDir });
  const { inspirationId } = await archive.write(actor, { action: 'create', kind: 'inspiration', body: 'Try a uniform bound.',
    originProjectId: sourceProjectId, idempotencyKey: 'observation' });
  const { candidateGoalId } = await archive.write(actor, { action: 'candidate', body: problem, reason: 'Generalization',
    sourceInspirationIds: [inspirationId], idempotencyKey: 'candidate' });
  const bridge = { archive, projects, proofArtifacts: projects.proofArtifacts, pool };
  const open = (service = projects) => createHorizonHandoffs({ dataDir, ...bridge, projects: service,
    checkSources: (...args) => checkedSources(bridge, ...args) });
  async function prepare(draft) {
    const result = await open().run(actor, { action: 'prepare', candidateGoalId, expectedVersion: 1,
      mode: 'create', researchers: [], capacity: 2, idempotencyKey: 'handoff', ...draft }, origin, allow, pool);
    assert.equal(result.state, 'prepared');
    assert.equal(result.candidateGoalId, candidateGoalId);
    assert.equal(result.version, 1);
    const { rows } = JSON.parse(await fs.readFile(path.join(dataDir, 'horizons', 'handoffs.json'), 'utf8'));
    const { draft: saved } = rows.find(row => row.handoffId === result.handoffId);
    assert.equal(saved.problem, problem);
    assert.equal(saved.sources[0].id, inspirationId);
    if (draft?.mode === 'derive_new_goal') assert.equal(saved.contentHash, draft.contentHash);
    return result;
  }
  const run = (action, handoffId, service) => open(service).run(actor, { action, handoffId }, origin, allow, pool);
  async function links(projectId, state, handoffId, mode = 'create') {
    const unconfirmed = ['create_unconfirmed', 'setup_unconfirmed'].includes(state);
    const items = state ? [{ handoffId, candidateGoalId, version: 1, mode, state, ...(!unconfirmed && { projectId }) }] : [];
    assert.deepEqual(await open().links(actor, { candidateGoalId }), { items });
    assert.deepEqual(await open().links(actor, { projectId }), { items: unconfirmed ? [] : items });
  }
  async function idle(projectId) {
    const receipt = await projects.horizonReceipt(projectId, origin);
    assert.equal(receipt.state, 'ready');
    assert.equal(receipt.workers, undefined);
    assert.equal(receipt.startGoal, false);
    assert.equal(receipt.startup.state, 'skipped');
    assert.equal(receipt.goalState, 'unmanaged');
    assert.deepEqual(await projects.goal('status', { projectId }, origin), {
      projectId, managed: false, state: 'unmanaged', authorized: false, inFlight: false, researchers: null,
    });
    assert.equal(f.calls.sends.length, 0);
    assert.equal(f.calls.starts.length, 0);
    return receipt;
  }
  function worker(projectId, op, args, verification) {
    return dispatch(dataDir, { projectId, role: 'worker', workerId: 'worker-1', author: 'worker-1', runId: 'run-bridge' }, op, args, verification);
  }
  async function submit(statement, proof, predecessors = []) {
    const args = { statement, proof, predecessors, glossary_introduces: {}, intuition: 'Synthetic bound.', external_refs: [] };
    const { candidateDigest, predecessorDigests } = await worker(sourceProjectId, 'prepare_submission', args);
    const result = await worker(sourceProjectId, 'fact_submit', args, {
      candidateDigest, predecessorDigests, verifierSessionId: 'verifier-bridge',
      report: { verdict: 'correct', verification_report: { summary: 'Valid.', critical_errors: [], gaps: [] }, repair_hints: '' },
    });
    assert.equal(result.accepted, true);
    return result.fact_id;
  }
  const extract = async (root, targetStatement) => (await projects.manageProofArtifact({ action: 'extract', projectId: sourceProjectId,
    rootFactIds: [root], artifactKind: 'independent_result', targetStatement, setCanonical: false }, origin)).artifact;
  const base = await submit(square, 'The product of two real numbers of the same sign is nonnegative.');
  return { f, projects, pool, sourceProjectId, base, worker, submit, extract, prepare, run, idle, links };
}

async function finishSetup(f, { projectId, taskId }) {
  const schedule = [...f.schedules.values()].find(s => s.payload.projectId === projectId);
  assert.equal(schedule.handlerKey, 'math-project-setup');
  assert.equal(f.tasks.get(taskId).metadata.projectId, projectId);
  const done = defer();
  f.completions.set(projectId, done);
  const result = await f.handlers.get(schedule.handlerKey).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: schedule.payload });
  assert.equal(result.status, 'started');
  await done.promise;
  assert.equal(f.tasks.get(taskId).status, 'completed');
}

test('17: empty abandonment produces no review; a new result leaves a readable, independent review without publication', async t => {
  const { f, projects, sourceProjectId: projectId, base, submit, extract } = await setup(t);
  const proofRefinement = projects.proofRefinement;
  const open = () => createHorizonReviews({ dataDir: f.dataDir, proofRefinement });
  const actor = { role: 'director', agentId: 'ordinary-user-agent', revision: 1 };
  const { artifactId } = await extract(base, square);
  async function start(name) {
    const { branch } = await proofRefinement.createBranch({ projectId, baseArtifactId: artifactId, name, objective: 'Test the bound.' });
    const { task } = await proofRefinement.createTask({ projectId, branchId: branch.branchId, type: 'replace', objective: 'Try a different bound.' });
    const args = { projectId, taskId: task.taskId };
    await proofRefinement.transitionTask({ ...args, toStatus: 'running' });
    return { branchId: branch.branchId, taskId: task.taskId, abandon: () => proofRefinement.transitionTask({ ...args, toStatus: 'abandoned' }) };
  }
  const empty = await start('Empty');
  assert.equal((await empty.abandon()).discoveryReview, undefined);
  assert.equal((await open().list(actor, { projectId }, allow)).total, 0);
  const attempt = await start('New bound');
  const factId = await submit(positive, 'Add one to a nonnegative real number.', [base]);
  await proofRefinement.recordBranchFact({ projectId, branchId: attempt.branchId, taskId: attempt.taskId, factId });
  const { discoveryReview: review } = await attempt.abandon();
  const ref = { projectId, reviewId: review.reviewId };
  await open().reconcile(allow);
  const { items } = await open().list(actor, { projectId }, allow);
  assert.deepEqual(items.map(r => [r.reviewId, r.newCount, r.importedCount]), [[review.reviewId, 1, 0]]);
  const detail = await open().read(actor, ref, allow);
  assert.equal(detail.evidence, 'historical_snapshot_only');
  assert.equal(detail.alternativeMethods.publishedArtifactId, null);
  assert.deepEqual(detail.contributions.map(c => c.category), ['newlyCreatedResults', 'alternativeMethods']);
  await open().decide(actor, { ...ref, contributionId: detail.contributions[0].contributionId, decision: 'skipped',
    reason: 'No independent contribution.', idempotencyKey: 'skip' }, allow);
  assert.deepEqual((await open().read(actor, ref, allow)).contributions.map(c => c.decision), ['skipped', 'pending']);
  assert.deepEqual((await proofRefinement.getDiscoveryReview(ref)).review, review);
});

test('25: ordinary references are not predecessors; queued setup and a separate explicit start use the creator service', async t => {
  const { f, projects, sourceProjectId, base, worker, prepare, run, idle, links } = await setup(t);
  const { handoffId } = await prepare({ referenceProjectIds: [sourceProjectId] });
  assert.equal((await projects.list(origin)).projects.length, 1);
  const queued = await run('execute', handoffId);
  const { projectId, taskId } = queued;
  assert.equal(queued.state, 'queued');
  assert.equal((await projects.horizonReceipt(projectId, origin)).taskId, taskId);
  await links(projectId, 'queued', handoffId);
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  await finishSetup(f, queued);
  assert.equal((await run('check', handoffId)).state, 'ready');
  await links(projectId, 'ready', handoffId);
  const receipt = await idle(projectId);
  assert.equal(receipt.problem, problem);
  assert.deepEqual(receipt.referenceProjectIds, [sourceProjectId]);
  assert.equal(receipt.derivedFrom, null);
  assert.equal((await projects.seedStatus(projectId, origin)).mode, 'none');
  await assert.rejects(worker(projectId, 'prepare_submission', { statement: positive, proof: 'Add one to a nonnegative real.',
    predecessors: [base], glossary_introduces: {}, intuition: 'Synthetic bound.', external_refs: [] }), err => err.coreError?.code === 'not_found');
  await grantTeam(projects, projectId);
  assert.equal((await run('start', handoffId)).state, 'started');
  assert.equal((await projects.goal('status', { projectId }, origin)).state, 'active');
  await t.waitFor(async () => assert.equal((await projects.horizonReceipt(projectId, origin)).startup.state, 'accepted'));
  assert.deepEqual(await projects.horizonReceipt(projectId, origin), { ...receipt, goalState: 'active', startup: { state: 'accepted' } });
  await links(projectId, 'started', handoffId);
  assert.equal(f.calls.sends.length, 1);
  assert.equal((await run('check', handoffId)).state, 'started');
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  assert.equal(f.calls.sends.length, 1);
});

test('authorized changes to references and team capacity preserve the original receipt and allow one explicit start', async t => {
  const { f, projects, sourceProjectId, prepare, run } = await setup(t);
  const { handoffId } = await prepare();
  const queued = await run('execute', handoffId);
  const { projectId, taskId } = queued;
  await finishSetup(f, queued);
  assert.equal((await run('check', handoffId)).state, 'ready');
  await projects.attachReference({ projectId, referenceProjects: [{ projectId: sourceProjectId }] }, origin);
  assert.equal((await run('check', handoffId)).state, 'ready');
  await grantTeam(projects, projectId, 0, 3);
  assert.equal((await run('execute', handoffId)).state, 'ready');
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_ROSTER_CHANGED' });
  await grantTeam(projects, projectId, 1);
  assert.equal(f.calls.sends.length, 0);
  assert.equal((await run('start', handoffId)).state, 'started');
  assert.equal((await run('check', handoffId)).state, 'started');
  assert.equal(f.calls.sends.length, 1);
  const file = path.join(f.dataDir, 'research/projects', projectId, 'input.json');
  const input = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(input.workers, undefined);
  assert.equal(input.referenceProjects, undefined);
  for (const change of [{ startGoal: true }, { referenceProjects: [{ projectId: sourceProjectId }] }]) {
    await fs.writeFile(file, JSON.stringify({ ...input, ...change }));
    await assert.rejects(run('check', handoffId), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  }
  await fs.writeFile(file, JSON.stringify(input));
  f.tasks.get(taskId).metadata.projectId = sourceProjectId;
  await assert.rejects(run('check', handoffId), { code: 'PROJECT_TASK_UNCONFIRMED' });
  assert.equal((await projects.list(origin)).projects.length, 2);
});

test('an ordinary Goal start before the first check keeps the verified link and never sends a second start', async t => {
  const { f, projects, prepare, run, links } = await setup(t);
  const { handoffId } = await prepare();
  const queued = await run('execute', handoffId);
  const { projectId } = queued;
  await finishSetup(f, queued);
  await links(projectId, 'queued', handoffId);
  await grantTeam(projects, projectId);
  assert.equal((await projects.goal('start', { projectId, authorized: true }, origin)).state, 'active');
  await t.waitFor(async () => assert.equal((await projects.horizonReceipt(projectId, origin)).startup.state, 'accepted'));
  const receipt = await projects.horizonReceipt(projectId, origin);
  assert.equal(receipt.startGoal, false);
  assert.equal(receipt.startup.state, 'accepted');
  assert.equal(receipt.goalState, 'active');
  assert.equal((await run('check', handoffId)).state, 'ready');
  await links(projectId, 'ready', handoffId);
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  assert.equal(f.calls.sends.length, 1);
});

test('27: cancelling a queued setup keeps its identity for checking, never recreates or starts it', async t => {
  const { f, projects, prepare, run, links } = await setup(t);
  const { handoffId } = await prepare();
  const { projectId, taskId } = await run('execute', handoffId);
  await f.sdk.tasks.cancel(taskId, 'Cancelled by fixture');
  assert.equal((await f.handlers.get('math-project-setup').abort(taskId)).status, 'stopping-setup-only');
  for (const action of ['check', 'execute']) {
    const result = await run(action, handoffId);
    assert.equal(result.projectId, projectId);
    assert.equal(result.taskId, taskId);
    assert.equal(result.state, 'setup_unconfirmed');
  }
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  await links(projectId, 'setup_unconfirmed', handoffId);
  assert.equal((await projects.list(origin)).projects.length, 2);
  assert.equal(f.calls.sends.length, 0);
});

test('25–27: evolving branch and lost fork response still mount exactly the pinned immutable closure once', async t => {
  const { projects, sourceProjectId, base, submit, extract, prepare, run, idle, links } = await setup(t);
  const baseline = await extract(base, square);
  const refinement = projects.proofRefinement;
  const { branch } = await refinement.createBranch({ projectId: sourceProjectId, baseArtifactId: baseline.artifactId,
    name: 'Bounds', objective: 'Strengthen the lower bound.' });
  const importFact = factId => refinement.importProjectFacts({ projectId: sourceProjectId, branchId: branch.branchId, factIds: [factId] });
  const root = await submit(positive, 'Adding one to a nonnegative real number gives a positive number.', [base]);
  assert.deepEqual((await importFact(root)).newlyAddedFactIds, [root]);
  const { artifactId: sourceArtifactId, contentHash } = await extract(root, positive);
  const draft = { mode: 'derive_new_goal', sourceProjectId, sourceArtifactId, contentHash };
  await assert.rejects(prepare({ ...draft, mode: 'supersede_goal' }), { code: 'HORIZONS_INVALID_INPUT' });
  await assert.rejects(prepare({ ...draft, contentHash: baseline.contentHash }), { code: 'HORIZONS_EVIDENCE_MISMATCH' });
  const { handoffId } = await prepare(draft);
  const later = await submit('Every real square plus two exceeds one.', 'Add one to the positive quantity in the preceding bound.', [root]);
  assert.deepEqual((await importFact(later)).newlyAddedFactIds, [later]);

  // Lose the response only after the real fork has committed its project and idempotency record.
  let committed;
  await assert.rejects(run('execute', handoffId, { ...projects, async forkFromProof(...args) {
    committed = await projects.forkFromProof(...args);
    throw new Error('Lost fork response');
  } }), { code: 'HORIZONS_CREATE_UNCONFIRMED' });
  assert.equal(committed.snapshotCreatedFromBranch, false);
  const { projectId } = committed;
  assert.equal((await run('check', handoffId)).state, 'create_unconfirmed');
  await links(projectId, 'create_unconfirmed', handoffId, 'derive_new_goal');
  const replay = await run('execute', handoffId);
  assert.equal(replay.projectId, projectId);
  assert.equal(replay.state, 'ready');
  assert.equal((await projects.list(origin)).projects.length, 2);
  const receipt = await idle(projectId);
  assert.equal(receipt.problem, problem.trim());
  const lineage = await projects.lineageInfo(projectId, origin);
  assert.notEqual(lineage.goalLineageId, (await projects.lineageInfo(sourceProjectId, origin)).goalLineageId);
  assert.deepEqual(receipt.derivedFrom, lineage.derivedFrom);
  const seeds = await projects.seedStatus(projectId, origin);
  assert.equal(seeds.mode, 'closure_dag');
  assert.deepEqual(seeds.source, { sourceProjectId, sourceArtifactId, sourceContentHash: contentHash });
  assert.deepEqual(seeds.rootFactIds, [root]);
  assert.deepEqual(seeds.seedFactIds, [base, root].sort());
  assert.deepEqual(seeds.seeds[root].predecessors, [base]);
  await links(projectId, 'ready', handoffId, 'derive_new_goal');
  await grantTeam(projects, projectId);
  assert.equal((await run('start', handoffId)).state, 'started');
  assert.equal((await projects.goal('status', { projectId }, origin)).state, 'active');
  await grantTeam(projects, projectId, 1, 3);
  assert.equal((await run('check', handoffId)).state, 'started');
});

test('26: a real fork from a different artifact retains its ID but is never linked, retried or started', async t => {
  const { projects, sourceProjectId, base, submit, extract, prepare, run, idle, links } = await setup(t);
  const pinned = await extract(base, square);
  const root = await submit(positive, 'Adding one to a nonnegative real number gives a positive number.', [base]);
  const other = await extract(root, positive);
  const { handoffId } = await prepare({ mode: 'derive_new_goal', sourceProjectId, sourceArtifactId: pinned.artifactId, contentHash: pinned.contentHash });
  // Inject a routing error, not a fabricated receipt: the actual project and DAG use the other proof.
  await assert.rejects(run('execute', handoffId, { ...projects, forkFromProof: (input, ctx) =>
    projects.forkFromProof({ ...input, sourceArtifactId: other.artifactId }, ctx) }), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  const { projectId, state } = await run('check', handoffId);
  assert.equal(state, 'receipt_mismatch');
  assert.equal((await projects.seedStatus(projectId, origin)).source.sourceContentHash, other.contentHash);
  for (const action of ['execute', 'start']) await assert.rejects(run(action, handoffId), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  assert.equal((await projects.list(origin)).projects.length, 2);
  await links(projectId, null);
  await idle(projectId);
});

test('27: queued callback survives lost create response; missing startup evidence delays links until reconciled', async t => {
  const { f, projects, prepare, run, idle, links } = await setup(t);
  const { handoffId } = await prepare();
  await assert.rejects(run('execute', handoffId, { ...projects, async create(...args) {
    await projects.create(...args);
    throw new Error('Lost queued response');
  } }), { code: 'HORIZONS_CREATE_UNCONFIRMED' });
  const queued = await run('check', handoffId);
  assert.equal(queued.state, 'queued');
  await finishSetup(f, queued);
  const { projectId } = queued;
  const file = path.join(f.dataDir, 'research/projects', projectId, 'input.json');
  const raw = await fs.readFile(file, 'utf8');
  const { startGoal, ...incomplete } = JSON.parse(raw);
  assert.equal(startGoal, false);
  await fs.writeFile(file, JSON.stringify(incomplete));
  for (const action of ['check', 'execute', 'start']) await assert.rejects(run(action, handoffId), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  await links(projectId, 'setup_unconfirmed', handoffId);
  await fs.writeFile(file, raw);
  assert.equal((await run('check', handoffId)).state, 'ready');
  assert.equal((await run('execute', handoffId)).projectId, projectId);
  await links(projectId, 'ready', handoffId);
  assert.equal((await projects.list(origin)).projects.length, 2);
  assert.equal(f.calls.schedules.filter(s => s.handlerKey === 'math-project-setup').length, 2);
  await idle(projectId);
});

test('T54 a handoff pins a private team without granting or starting it, including after a name change', async t => {
  const f = await fixture(t, { recoveryIdle: true });
  const { sdk, dataDir, service: projects } = f;
  const pool = createPrivatePool(sdk);
  const archive = createHorizonArchive({ dataDir });
  const bridge = { projects, archive, pool, access: createHorizonAccess(sdk), proofArtifacts: projects.proofArtifacts };
  const handoffs = createHorizonHandoffs({ dataDir, ...bridge, checkSources: (...args) => checkedSources(bridge, ...args) });
  const tools = new Map();
  await registerHorizonTools({ tools: { async register(tool) { tools.set(tool.name, tool); } } }, { ...bridge, handoffs });
  const { candidateGoalId } = await archive.write(await projects.authorizeOperator(origin),
    { action: 'candidate', body: problem, reason: 'Bound four components.', idempotencyKey: 'candidate' });
  const tool = tools.get('math_horizons_handoff');
  const run = async (args, code) => {
    const input = padStrictNullableFields(args, tool.parameters);
    assert.equal(validateStrictJsonSchemaValue(input, tool.parameters).ok, true);
    const result = await tool.execute({ ...input, context: origin });
    assert.equal(result.details.error?.code, code, JSON.stringify(result.details));
    assert.doesNotMatch(JSON.stringify(result), /person-|fixture-provider|sessionPath|secret/);
    return result.details;
  };
  const model = { provider: 'fixture-provider', id: 'fixture-model' };
  const admin = { actor: 'operator', guard() {} };
  const create = romanName => pool.saveProfile({ expectedRevision: 0,
    changes: { romanName, displayName: 'secret', cost: 1, model } }, admin);
  const iris = await create('Iris');
  const prepare = { action: 'prepare', candidateGoalId, mode: 'create', expectedVersion: 1,
    researchers: ['Iris'], capacity: 2, idempotencyKey: 'prep' };
  assert.equal(Object.hasOwn(tool.parameters.properties, 'workers'), false);
  await run({ ...prepare, researchers: null }, 'HORIZONS_INVALID_INPUT');
  await run({ ...prepare, capacity: null }, 'HORIZONS_INVALID_INPUT');
  await run({ ...prepare, researchers: ['iris'] }, 'HORIZONS_ROSTER_CHANGED');
  const { handoffId } = await run(prepare);
  assert.equal(f.calls.tasks.length, 0);
  const queued = await run({ action: 'execute', handoffId });
  assert.equal(queued.state, 'queued');
  const { projectId } = queued;
  await finishSetup(f, queued);
  const start = { action: 'start', handoffId };
  assert.equal((await run({ action: 'check', handoffId })).state, 'ready');
  await assert.rejects(pool.roster(projectId), { code: 'POOL_ROSTER_REQUIRED' });
  await run(start, 'HORIZONS_ROSTER_REQUIRED');
  const authorize = (expectedRevision, capacity, researchers) => projects.privateProjectSettings('authorize',
    { projectId, expectedRevision, capacity, researchers }, () => {});
  await authorize(0, 1, ['Iris']);
  await run(start, 'HORIZONS_ROSTER_CHANGED');
  await authorize(1, 2, []);
  await run(start, 'HORIZONS_ROSTER_CHANGED');
  await authorize(2, 2, ['Iris']);
  const list = sdk.models.listAvailable;
  sdk.models.listAvailable = async () => ({ models: [] });
  await run(start, 'HORIZONS_MODEL_NOT_AVAILABLE');
  assert.equal((await run({ action: 'check', handoffId })).state, 'ready');
  sdk.models.listAvailable = list;
  await pool.saveProfile({ profileId: iris.profileId, expectedRevision: 1, changes: { displayName: 'new' } }, admin);
  assert.equal(f.calls.sends.length, 0);
  assert.equal((await run(start)).state, 'started');
  await run(start, 'HORIZONS_PROJECT_NOT_IDLE');
  await t.waitFor(async () => assert.equal((await projects.horizonReceipt(projectId, origin)).startup.state, 'accepted'));
  assert.equal(f.calls.sends.length, 1);
  assert.match(f.calls.sends[0].text, /Iris/);

  const next = await run({ ...prepare, idempotencyKey: 'next' });
  await pool.saveProfile({ profileId: iris.profileId, expectedRevision: 2, changes: { romanName: 'Lina' } }, admin);
  await create('Iris');
  const before = f.calls.tasks.length;
  await run({ action: 'execute', handoffId: next.handoffId }, 'HORIZONS_ROSTER_CHANGED');
  assert.equal(f.calls.tasks.length, before);
  assert.equal((await run({ ...prepare, researchers: [], idempotencyKey: 'alone' })).state, 'prepared');
});

test('T54 a private derivation recovers the pinned project and needs its own matching grant before start', async t => {
  const { f, projects, pool, sourceProjectId, base, extract, prepare, run, idle } = await setup(t);
  const { artifactId: sourceArtifactId, contentHash } = await extract(base, square);
  const team = { researchers: ['Iris'], capacity: 2 };
  await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Iris', displayName: 'Synthetic', cost: 1,
    model: { provider: 'fixture-provider', id: 'fixture-model' } } }, { actor: 'operator', guard() {} });
  const grant = (projectId, expectedRevision, capacity) => projects.privateProjectSettings('authorize',
    { projectId, ...team, expectedRevision, capacity }, () => {});
  await grant(sourceProjectId, 0, 2);
  const { handoffId } = await prepare({ mode: 'derive_new_goal', sourceProjectId, sourceArtifactId, contentHash, ...team });
  let committed;
  await assert.rejects(run('execute', handoffId, { ...projects, async forkFromProof(...args) {
    committed = await projects.forkFromProof(...args);
    throw new Error('Lost fork response');
  } }), { code: 'HORIZONS_CREATE_UNCONFIRMED' });
  assert.equal((await run('check', handoffId)).state, 'create_unconfirmed');
  const { projectId, state } = await run('execute', handoffId);
  assert.equal(state, 'ready');
  assert.equal(projectId, committed.projectId);
  const receipt = await idle(projectId);
  assert.equal(receipt.problem, problem.trim());
  assert.equal(receipt.derivedFrom.sourceContentHash, contentHash);
  assert.deepEqual((await projects.seedStatus(projectId, origin)).seedFactIds, [base]);
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_ROSTER_REQUIRED' });
  await grant(projectId, 0, 1);
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_ROSTER_CHANGED' });
  await grant(projectId, 1, 2);
  assert.equal((await run('start', handoffId)).state, 'started');
  await t.waitFor(async () => assert.equal((await projects.horizonReceipt(projectId, origin)).startup.state, 'accepted'));
  assert.equal(f.calls.sends.length, 1);
  const [{ text }] = f.calls.sends;
  assert.match(text, /This is a new question/);
  assert.ok(text.includes(sourceArtifactId) && text.includes(sourceProjectId));
  assert.match(text, /Iris/);
  assert.doesNotMatch(text, /worker-1|person-|fixture-provider/);
});
