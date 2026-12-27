// Project authorization/membership fixtures only; Research cleanup is tested separately.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { fixture, origin, APP } from './helpers/project-service-fixture.mjs';

async function assigned(t) {
  const f = await fixture(t, { recoveryIdle: true });
  f.research.deliverObjective = async (id, runId) => f.jobs.get(runId)?.projectId === id;
  const pool = createPrivatePool(f.sdk);
  const researchers = ['Iris', 'Rowan'];
  for (const romanName of researchers) {
    await pool.saveProfile({ expectedRevision: 0, changes: { romanName, displayName: 'Same', cost: 1,
      model: { provider: 'fixture-provider', id: 'fixture-model' } } }, { actor: 'operator', guard() {} });
  }
  const { projectId, context } = await f.create({ problem: 'Test A.', startGoal: false });
  await f.service.privateProjectSettings('authorize', { projectId, researchers, capacity: 2, expectedRevision: 0 }, () => {});
  await f.service.goal('start', { projectId, authorized: true }, origin);
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Test A', statement: 'Check A.' }, context);
  const assign = researchers => f.service.invokeObjective('team', { action: 'assign', researchers, objectiveId }, context);
  const team = await assign(researchers);
  const [runId, other] = researchers.map(name => team.researchers.find(m => m.researcher === name).runId);
  const args = { projectId, runId, researcher: 'Iris' };
  const identity = { projectId, workerId: f.jobs.get(runId).workerId, runId };
  return { f, p: { projectId, context }, args, other, identity, assign };
}
function counts(f) { return Object.fromEntries(['tasks', 'schedules', 'unschedules', 'sessions', 'sends', 'starts', 'stops', 'core', 'factories'].map(k => [k, f.calls[k].length])); }

for (const caller of ['worker', 'verifier']) test(`recheck denies App-owned ${caller} for existing and nonexistent run before Research`, async t => {
  const { f, p, args } = await assigned(t);
  const ctx = { callToken: 'genuine-fixture', sessionPath: '/fixture/' + caller };
  f.host.set(ctx.sessionPath, { sessionId: caller, path: ctx.sessionPath, ownerPluginId: APP,
    namespace: 'app', visibility: 'plugin_private', lifecycle: 'active' });
  const before = counts(f), file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), bytes = await fs.readFile(file);
  for (const runId of [args.runId, 'run-does-not-exist']) await assert.rejects(f.service.recheck({ ...args, runId }, ctx), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(f.calls.rechecks, undefined); assert.deepEqual(counts(f), before); assert.deepEqual(await fs.readFile(file), bytes);
});

test('recheck allows another external Hana assistant to inspect existing runs', async t => {
  const { f, args, identity } = await assigned(t);
  const ctx = { callToken: 'genuine-fixture', sessionPath: '/fixture/other-assistant.jsonl' };
  const result = await f.service.recheck(args, ctx);
  assert.equal(result.code, 'RECHECK_NOT_NEEDED');
  assert.deepEqual(f.calls.rechecks, [identity]);
});

for (const caller of ['main', 'moved-main']) test(`recheck denies bound ${caller} without migrating project locator`, async t => {
  const { f, p, args } = await assigned(t); let ctx = p.context;
  if (caller === 'moved-main') {
    const row = f.host.get(ctx.sessionPath); f.host.delete(ctx.sessionPath);
    ctx = { ...ctx, sessionPath: '/fixture/moved-main.jsonl' }; f.host.set(ctx.sessionPath, { ...row, path: ctx.sessionPath });
  }
  const before = counts(f), file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), bytes = await fs.readFile(file);
  await assert.rejects(f.service.recheck(args, ctx), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(f.calls.rechecks, undefined);
  assert.deepEqual(counts(f), before); assert.deepEqual(await fs.readFile(file), bytes);
});

test('recheck creator uses exact historical membership, not lastRun, with no Project writes or unrelated controls', async t => {
  const { f, p, args, identity, assign } = await assigned(t);
  await f.service.stop({ projectId: p.projectId, researcher: args.researcher, force: true }, origin);
  const [newer] = (await assign(['Iris'])).researchers;
  assert.equal(newer.state, 'started', JSON.stringify(newer)); assert.notEqual(newer.runId, args.runId);
  const before = counts(f), file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), bytes = await fs.readFile(file);
  const result = await f.service.recheck(args, origin);
  assert.equal(result.code, 'RECHECK_NOT_NEEDED'); assert.deepEqual(f.calls.rechecks, [identity]);
  assert.deepEqual(counts(f), before); assert.deepEqual(await fs.readFile(file), bytes);
});

test('recheck cannot target a different researcher', async t => {
  const { f, args } = await assigned(t);
  await assert.rejects(f.service.recheck({ ...args, researcher: 'Rowan' }, origin), { code: 'PROJECT_WORKER_MISMATCH' });
  assert.equal(f.calls.rechecks, undefined);
});

test('only an operator can reconcile the selected Objective run and release its capacity', async t => {
  const { f, p, args, identity, other } = await assigned(t);
  const { projectId, runId } = args;
  const input = { projectId, runIds: [runId], mode: 'inspect' };
  const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const before = await fs.readFile(file);
  const modes = [];
  f.research.projectWorkerReconcile = async ({ targets, mode }, { guard }) => {
    guard(); modes.push(mode);
    assert.deepEqual(targets, [{ workerId: identity.workerId, runId }]);
    if (mode === 'apply') Object.assign(f.jobs.get(runId), { state: 'stopped', coordinatorActive: false });
    return { runs: [{ ...targets[0], settled: mode === 'apply', view: f.research.projectWorkerDiagnostic(projectId, runId) }] };
  };
  await assert.rejects(f.service.reconcileRuns(input, p.context), { code: 'PROJECT_OWNER_DENIED' });
  await assert.rejects(f.service.reconcileRuns({ ...input, runIds: ['run-unknown'] }, origin), { code: 'PROJECT_WORKER_MISMATCH' });
  const inspection = await f.service.reconcileRuns(input, origin);
  assert.equal(inspection.allSettled, false);
  assert.deepEqual(await fs.readFile(file), before);
  const applied = await f.service.reconcileRuns({ ...input, mode: 'apply' }, origin);
  assert.deepEqual(modes, ['inspect', 'apply']);
  assert.deepEqual(applied.runs, [{ runId, researcher: 'Iris', settled: true }]);
  assert.equal(applied.projectUpdated, true);
  assert.equal(JSON.parse(await fs.readFile(file)).researchers.find(w => w.lastRun === runId).start.state, 'settled');
  assert.equal(f.jobs.get(other).state, 'running');
  assert.equal((await f.service.status(projectId, origin)).remaining, 1);
});

test('private recovery and a directed operator stop use the authorized owner of this run', async t => {
  const { f, p: { projectId, context }, args, other } = await assigned(t);
  const { runId } = args;
  await assert.rejects(f.service.recheck({ ...args, researcher: 'Rowan' }, origin), { code: 'PROJECT_WORKER_MISMATCH' });
  await assert.rejects(f.service.recheck(args, context), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(f.calls.rechecks, undefined);
  await f.service.stop({ projectId, researcher: 'Iris', force: true }, origin);
  assert.deepEqual(f.calls.stops.map(row => row.runId), [runId]);
  assert.notEqual(f.jobs.get(other).state, 'stopped');
  await f.service.verificationReads({ projectId, runId, submissionId: 'submission-1' }, origin);
  assert.equal(f.calls.readAudits[0].workerId, f.jobs.get(runId).workerId);
  const recovery = await f.service.recheck(args, origin);
  assert.equal(recovery.researcher, 'Iris');
  assert.equal(f.calls.rechecks[0].workerId, f.jobs.get(runId).workerId);
  assert.doesNotMatch(JSON.stringify(recovery), /person-|workerId|Same/);
});
