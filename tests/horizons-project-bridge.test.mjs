// Real project, archive, handoff and Python Core services; only the Host and verifier report are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonHandoffs } from '../packages/hana-math/horizons/handoffs.mjs';
import { checkedSources } from '../packages/hana-math/horizons/tools.mjs';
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

async function setup(t) {
  const f = await fixture(t, { multiWorker: true, createCore: () => ({
    call: (binding, op, args) => dispatch(f.dataDir, binding, op, args),
    dispose: async () => ({ confirmed: true }),
  }) });
  const { dataDir, service: projects } = f;
  const { projectId: sourceProjectId, status } = await f.create({ problem: 'Establish elementary bounds.', startGoal: false });
  assert.equal(status.state, 'ready');
  const actor = { role: 'director', agentId: 'ordinary-user-agent', revision: 1, projectIds: [sourceProjectId] };
  const archive = createHorizonArchive({ dataDir });
  const { inspirationId } = await archive.write(actor, { action: 'create', kind: 'inspiration', body: 'Try a uniform bound.',
    originProjectId: sourceProjectId, idempotencyKey: 'observation' });
  const { candidateGoalId } = await archive.write(actor, { action: 'candidate', body: problem, reason: 'Generalization',
    sourceInspirationIds: [inspirationId], idempotencyKey: 'candidate' });
  const bridge = { archive, projects, proofArtifacts: projects.proofArtifacts };
  const open = (service = projects) => createHorizonHandoffs({ dataDir, ...bridge, projects: service,
    checkSources: (...args) => checkedSources(bridge, ...args) });
  const prepare = draft => open().run(actor, { action: 'prepare', candidateGoalId, expectedVersion: 1,
    mode: 'create', workers: 2, idempotencyKey: 'handoff', ...draft }, origin, allow);
  const run = (action, handoffId, service) => open(service).run(actor, { action, handoffId }, origin, allow);
  async function approve(handoffId, stage) {
    const { items } = await open().pending(actor);
    assert.equal(items.length, 1);
    const [item] = items;
    assert.equal(item.handoffId, handoffId);
    assert.equal(item.stage, stage);
    assert.equal(item.problem, problem);
    assert.equal(item.sources[0].id, inspirationId);
    const result = await open().decide({ handoffId, stage, digest: item.digest, decision: 'approve' }, allow, actor);
    assert.equal(result.state, `${stage}_approved`);
    return item;
  }
  async function links(projectId, state, mode = 'create') {
    const items = state ? [{ projectId, candidateGoalId, version: 1, mode, state }] : [];
    assert.deepEqual(await open().links(actor, { candidateGoalId }), { items });
    assert.deepEqual(await open().links(actor, { projectId }), { items });
  }
  async function idle(projectId) {
    const receipt = await projects.horizonReceipt(projectId, origin);
    assert.equal(receipt.state, 'ready');
    assert.equal(receipt.workers, 2);
    assert.equal(receipt.startGoal, false);
    assert.equal(receipt.startup.state, 'skipped');
    assert.equal(receipt.goalState, 'unmanaged');
    assert.deepEqual(await projects.goal('status', { projectId }, origin), { projectId, managed: false });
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
  return { f, projects, sourceProjectId, base, worker, submit, extract, prepare, run, approve, idle, links };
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
  const actor = { role: 'director', agentId: 'ordinary-user-agent', projectIds: [projectId] };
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
  await open().reconcile([projectId], allow);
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

test('25: ordinary references are not predecessors; queued setup and a separate start approval use the creator service', async t => {
  const { f, projects, sourceProjectId, base, worker, prepare, run, approve, idle, links } = await setup(t);
  const { handoffId } = await prepare({ referenceProjectIds: [sourceProjectId] });
  await assert.rejects(run('execute', handoffId), { code: 'HORIZONS_APPROVAL_REQUIRED' });
  const create = await approve(handoffId, 'create');
  assert.equal((await projects.list(origin)).projects.length, 1);
  const queued = await run('execute', handoffId);
  const { projectId, taskId } = queued;
  assert.equal(queued.state, 'queued');
  assert.equal((await projects.horizonReceipt(projectId, origin)).taskId, taskId);
  await links(projectId, null);
  await assert.rejects(run('request_start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  await finishSetup(f, queued);
  assert.equal((await run('check', handoffId)).state, 'ready');
  await links(projectId, 'ready');
  const receipt = await idle(projectId);
  assert.equal(receipt.problem, problem);
  assert.deepEqual(receipt.referenceProjectIds, [sourceProjectId]);
  assert.equal(receipt.derivedFrom, null);
  assert.equal((await projects.seedStatus(projectId, origin)).mode, 'none');
  await assert.rejects(worker(projectId, 'prepare_submission', { statement: positive, proof: 'Add one to a nonnegative real.',
    predecessors: [base], glossary_introduces: {}, intuition: 'Synthetic bound.', external_refs: [] }), err => err.coreError?.code === 'not_found');
  assert.equal((await run('request_start', handoffId)).state, 'pending_start');
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_APPROVAL_REQUIRED' });
  const start = await approve(handoffId, 'start');
  assert.equal(start.projectId, projectId);
  assert.notEqual(start.digest, create.digest);
  await idle(projectId);
  assert.equal((await run('start', handoffId)).state, 'started');
  assert.equal((await projects.goal('status', { projectId }, origin)).state, 'active');
  for (let i = 0; i < 100 && (await projects.status(projectId, origin)).startup.state !== 'accepted'; i++) await wait(10);
  assert.deepEqual(await projects.horizonReceipt(projectId, origin), { ...receipt, goalState: 'active', startup: { state: 'accepted' } });
  await links(projectId, 'started');
  assert.equal(f.calls.sends.length, 1);
  await assert.doesNotReject(async () => {
    assert.equal((await run('check', handoffId)).state, 'started');
  }, 'check must still recognize a separately approved Goal after Main accepts the kickoff');
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  assert.equal(f.calls.sends.length, 1);
});

test('27: cancelling a queued setup keeps its identity for checking, never recreates or starts it', async t => {
  const { f, projects, prepare, approve, run, links } = await setup(t);
  const { handoffId } = await prepare();
  await approve(handoffId, 'create');
  const { projectId, taskId } = await run('execute', handoffId);
  await f.sdk.tasks.cancel(taskId, 'Cancelled by fixture');
  assert.equal((await f.handlers.get('math-project-setup').abort(taskId)).status, 'stopping-setup-only');
  for (const action of ['check', 'execute']) {
    const result = await run(action, handoffId);
    assert.equal(result.projectId, projectId);
    assert.equal(result.taskId, taskId);
    assert.equal(result.state, 'setup_unconfirmed');
  }
  await assert.rejects(run('request_start', handoffId), { code: 'HORIZONS_PROJECT_NOT_IDLE' });
  await links(projectId, null);
  assert.equal((await projects.list(origin)).projects.length, 2);
  assert.equal(f.calls.sends.length, 0);
});

test('25–27: evolving branch and lost fork response still mount exactly the approved immutable closure once', async t => {
  const { projects, sourceProjectId, base, submit, extract, prepare, run, approve, idle, links } = await setup(t);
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
  const approved = await approve(handoffId, 'create');
  assert.equal(approved.contentHash, contentHash);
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
  await links(projectId, null);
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
  await links(projectId, 'ready', 'derive_new_goal');
  await assert.rejects(run('start', handoffId), { code: 'HORIZONS_APPROVAL_REQUIRED' });
});

test('26: a real fork from a different artifact retains its ID but is never linked, retried or started', async t => {
  const { projects, sourceProjectId, base, submit, extract, prepare, run, approve, idle, links } = await setup(t);
  const approved = await extract(base, square);
  const root = await submit(positive, 'Adding one to a nonnegative real number gives a positive number.', [base]);
  const other = await extract(root, positive);
  const { handoffId } = await prepare({ mode: 'derive_new_goal', sourceProjectId, sourceArtifactId: approved.artifactId, contentHash: approved.contentHash });
  await approve(handoffId, 'create');
  // Inject a routing error, not a fabricated receipt: the actual project and DAG use the other proof.
  await assert.rejects(run('execute', handoffId, { ...projects, forkFromProof: (input, ctx) =>
    projects.forkFromProof({ ...input, sourceArtifactId: other.artifactId }, ctx) }), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  const { projectId, state } = await run('check', handoffId);
  assert.equal(state, 'receipt_mismatch');
  assert.equal((await projects.seedStatus(projectId, origin)).source.sourceContentHash, other.contentHash);
  for (const action of ['execute', 'request_start', 'start']) await assert.rejects(run(action, handoffId), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  assert.equal((await projects.list(origin)).projects.length, 2);
  await links(projectId, null);
  await idle(projectId);
});

test('27: queued callback survives lost create response; missing startup authorization blocks links until reconciled', async t => {
  const { f, projects, prepare, run, approve, idle, links } = await setup(t);
  const { handoffId } = await prepare();
  await approve(handoffId, 'create');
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
  for (const action of ['check', 'execute', 'request_start']) await assert.rejects(run(action, handoffId), { code: 'HORIZONS_RECEIPT_MISMATCH' });
  await links(projectId, null);
  await fs.writeFile(file, raw);
  assert.equal((await run('check', handoffId)).state, 'ready');
  assert.equal((await run('execute', handoffId)).projectId, projectId);
  await links(projectId, 'ready');
  assert.equal((await projects.list(origin)).projects.length, 2);
  assert.equal(f.calls.schedules.filter(s => s.handlerKey === 'math-project-setup').length, 2);
  await idle(projectId);
});
