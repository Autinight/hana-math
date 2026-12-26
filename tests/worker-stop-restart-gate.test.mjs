// Software-only Project/Host/Research fixtures. No research, model or network calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { RUN_RESOURCE_FLAGS, runSettlementState } from '../packages/hana-math/worker-stop-reconciliation.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';

const MAIN_CONTROL = 'math-project-main-control';
const turn = () => new Promise(setImmediate);
const clean = () => ({ state: 'stopped', ...Object.fromEntries(RUN_RESOURCE_FLAGS.map(key => [key, false])), pendingMutationCount: 0, unsettledMutation: false });
const status = (f, p) => f.service.goal('status', { projectId: p.projectId }, origin);
const goalFile = (f, p) => path.join(f.dataDir, 'research/main-controls', `${p.projectId}.json`);
const savedGoal = async (f, p) => JSON.parse(await fs.readFile(goalFile(f, p)));
async function sent(f, p) {
  for (let i = 0; i < 2000; i++) {
    const goal = await status(f, p);
    if (goal.state === 'active' && !goal.sendInFlight && goal.lastSend?.state === 'accepted') return goal;
    await turn();
  }
  assert.fail('Software Goal fixture did not finish its send');
}
async function restartFixture(t, behavior = {}) {
  const f = await fixture(t, { recoveryIdle: true, ...behavior }), p = await f.create({ problem: 'opaque restart gate', startGoal: false });
  const pool = createPrivatePool(f.sdk);
  await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Iris', displayName: 'Iris', cost: 1,
    model: { provider: 'fixture-provider', id: 'fixture-model' } } }, { actor: 'operator', guard() {} });
  await f.service.privateProjectSettings('authorize', { projectId: p.projectId, researchers: ['Iris'], capacity: 1, expectedRevision: 0 }, () => {});
  await f.service.goal('start', { projectId: p.projectId, authorized: true }, origin);
  await sent(f, p);
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Restart', statement: 'Check A.' }, p.context);
  const [run] = (await f.service.invokeObjective('team', { action: 'assign', researchers: ['Iris'], objectiveId }, p.context)).researchers;
  assert.equal(run.state, 'started');
  f.jobs.get(run.runId).cleanupPending = true;
  const receipt = await f.service.goal('stop', { projectId: p.projectId }, origin);
  const stopped = await savedGoal(f, p);
  assert.deepEqual(receipt.workerStop, stopped.workerStop);
  assert.equal(stopped.workerStop.cleanupPending, true);
  assert.equal((await status(f, p)).remaining, 0);
  Object.assign(f.jobs.get(run.runId), clean());
  await f.service.goal('resume', { projectId: p.projectId }, origin); const active = await sent(f, p);
  assert.equal(active.workerStopReconciliation.state, 'settled');
  assert.equal(active.capacity, 1); assert.equal(active.remaining, 1);
  f.research.projectWorkerReconcile = async ({ projectId, targets, cleanupOnly }, { guard }) => {
    guard();
    assert.equal(cleanupOnly, true);
    const view = await f.research.projectWorkerStatus(projectId, run.runId);
    assert.deepEqual(targets, [{ workerId: view.workerId, runId: run.runId }]);
    assert.equal(runSettlementState(view), 'settled');
    return { runs: [{ ...targets[0], view, settled: true, status: 'already-settled', persisted: false }] };
  };
  return { f, p, stopped, active };
}
async function publicRejected(f, p) {
  await assert.rejects(status(f, p), { code: 'PROJECT_DISPOSED' });
  await assert.rejects(f.service.invokeObjective('goal', { action: 'status' }, p.context), { code: 'PROJECT_DISPOSED' });
  await assert.rejects(f.service.doctor({ projectId: p.projectId }, p.context), { code: 'PROJECT_DISPOSED' });
}

test('workerStop dispose never probes restart eligibility and only explicit resume can send after reopen', async t => {
  const entered = defer(), release = defer();
  const { f, p, stopped, active } = await restartFixture(t, { disposeHandler: async key => {
    if (key === MAIN_CONTROL) { entered.resolve(); await release.promise; }
  } });
  const diagnostic = t.mock.method(f.research, 'projectWorkerDiagnostic');
  const closing = f.service.dispose();
  try {
    await entered.promise;
    await publicRejected(f, p);
    assert.equal(diagnostic.mock.callCount(), 0);
  } finally { release.resolve(); }
  const outcome = await closing;
  assert.equal(outcome.cleanupPending, false);
  await publicRejected(f, p);
  assert.equal(diagnostic.mock.callCount(), 0);
  diagnostic.mock.restore();
  const saved = await savedGoal(f, p);
  assert.equal(Object.hasOwn(saved, 'restartAuthorization'), false);
  assert.equal(Object.hasOwn(saved, 'restartIntent'), false);
  assert.deepEqual(saved.workerStop, stopped.workerStop); assert.deepEqual(saved.workerStopScope, stopped.workerStopScope);
  assert.equal(saved.nextControlAt, active.nextControlAt);
  assert.equal(saved.nextAuditAt, active.nextAuditAt);
  const counts = { sends: f.calls.sends.length, starts: f.calls.starts.length, stops: f.calls.stops.length, sessions: f.calls.sessions.length };
  await f.open();
  const blocked = await status(f, p);
  assert.equal(blocked.state, 'blocked'); assert.equal(blocked.generation, saved.generation);
  assert.equal(blocked.capacity, active.capacity); assert.equal(blocked.remaining, active.remaining);
  assert.deepEqual(await savedGoal(f, p), saved);
  assert.equal(f.calls.sends.length, counts.sends);
  await f.service.goal('resume', { projectId: p.projectId }, origin);
  const current = await sent(f, p);
  assert.equal(current.generation, saved.generation + 1);
  assert.equal(current.capacity, active.capacity); assert.equal(current.remaining, active.remaining);
  assert.deepEqual(current.workerStop, stopped.workerStop);
  assert.deepEqual((await savedGoal(f, p)).workerStopScope, stopped.workerStopScope);
  assert.equal(current.nextControlAt, active.nextControlAt);
  assert.equal(current.nextAuditAt, active.nextAuditAt);
  assert.equal(f.calls.sends.length, counts.sends + 1); assert.equal(f.calls.starts.length, counts.starts);
  assert.equal(f.calls.stops.length, counts.stops); assert.equal(f.calls.sessions.length, counts.sessions);
});

test('workerStop dispose reports MainControl unregister failure without reopening reads', async t => {
  const { f, p } = await restartFixture(t, { disposeHandler: async key => {
    if (key === MAIN_CONTROL) throw Object.assign(new Error('opaque unregister fixture'), { code: 'APP_HOST_ERROR' });
  } });
  const diagnostic = t.mock.method(f.research, 'projectWorkerDiagnostic');
  const outcome = await f.service.dispose();
  assert.equal(outcome.cleanupPending, true);
  assert.equal(outcome.mainControlCleanupPending, true);
  assert.ok(outcome.errors.some(error => error.code === 'APP_HOST_ERROR'));
  assert.equal(Object.hasOwn(await savedGoal(f, p), 'restartIntent'), false);
  await publicRejected(f, p);
  assert.equal(diagnostic.mock.callCount(), 0);
});

for (const gate of ['missing-scope', 'null-scope', 'incomplete-scope', 'generation-mismatch', 'missing-run', 'wrong-owner']) test(`workerStop restart real Project ${gate} cannot prove settlement on resume`, async t => {
  const { f, p, stopped } = await restartFixture(t);
  await f.service.dispose();
  if (['missing-scope', 'null-scope', 'incomplete-scope', 'generation-mismatch'].includes(gate)) {
    const meta = await savedGoal(f, p);
    if (gate === 'missing-scope') delete meta.workerStopScope;
    if (gate === 'null-scope') meta.workerStopScope = null;
    if (gate === 'incomplete-scope') meta.workerStopScope.targets[0].complete = false;
    if (gate === 'generation-mismatch') meta.workerStopScope.generation++;
    await fs.writeFile(goalFile(f, p), JSON.stringify(meta));
  } else {
    const original = f.research.projectWorkerDiagnostic;
    f.research.projectWorkerDiagnostic = (...args) => ({ ...original(...args), ...(gate === 'missing-run' ? { state: 'missing' } : { workerId: 'person-' + 'b'.repeat(32) }) });
  }
  const saved = await savedGoal(f, p);
  assert.equal(Object.hasOwn(saved, 'restartIntent'), false);
  assert.deepEqual(saved.workerStop, stopped.workerStop);
  const counts = { sends: f.calls.sends.length, starts: f.calls.starts.length, stops: f.calls.stops.length, sessions: f.calls.sessions.length };
  await f.open();
  assert.equal((await status(f, p)).state, 'blocked');
  const code = gate === 'missing-run' ? 'PROJECT_WORKER_UNSETTLED' : 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED';
  await assert.rejects(f.service.goal('resume', { projectId: p.projectId }, origin), { code });
  assert.deepEqual(await savedGoal(f, p), saved);
  assert.equal(f.calls.sends.length, counts.sends); assert.equal(f.calls.stops.length, counts.stops);
  assert.equal(f.calls.starts.length, counts.starts); assert.equal(f.calls.sessions.length, counts.sessions);
});
