// Software-only fixtures. No research, Host runtime, model or network calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { RUN_RESOURCE_FLAGS, runSettlementState } from '../packages/hana-math/worker-stop-reconciliation.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
const turn = () => new Promise(setImmediate);
const clean = () => ({ state: 'stopped', ...Object.fromEntries(RUN_RESOURCE_FLAGS.map(key => [key, false])), pendingMutationCount: 0, unsettledMutation: false });
const goalStatus = (f, p, ctx = origin) => f.service.goal('status', { projectId: p.projectId }, ctx);
async function startGoal(f, p) {
  const result = await f.service.goal('start', { projectId: p.projectId, authorized: true }, origin);
  for (let i = 0; i < 6; i++) await turn(); return result;
}
const goalFile = (f, p) => path.join(f.dataDir, 'research/main-controls', p.projectId + '.json');
const scopeOf = async (f, p) => JSON.parse(await fs.readFile(goalFile(f, p))).workerStopScope;
async function settleRun(f, p, run) {
  Object.assign(f.jobs.get(run.runId), clean());
  // The software Worker has no settlement callback. Drain the lease before observing Goal.
  const team = await f.service.invokeObjective('team', { action: 'status' }, p.context);
  assert.equal(team.remaining, 2);
}
async function assigned(t, behavior = {}) {
  const f = await fixture(t, { recoveryIdle: true, ...behavior }), p = await f.create({ problem: 'opaque worker stop', startGoal: false });
  const pool = createPrivatePool(f.sdk), researchers = ['Iris', 'Rowan'], ids = {};
  for (const romanName of researchers) {
    const row = await pool.saveProfile({ expectedRevision: 0, changes: { romanName, displayName: romanName, cost: 1,
      model: { provider: 'fixture-provider', id: 'fixture-model' } } }, { actor: 'operator', guard() {} });
    ids[romanName] = row.profileId;
  }
  await f.service.privateProjectSettings('authorize', { projectId: p.projectId, researchers, capacity: 2, expectedRevision: 0 }, () => {});
  await startGoal(f, p);
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Stop', statement: 'Check A.' }, p.context);
  const start = async (name = 'Iris') => {
    const team = await f.service.invokeObjective('team', { action: 'assign', researchers: [name], objectiveId }, p.context);
    return team.researchers[0];
  };
  const stop = f.research.stopProjectWorker;
  f.research.stopProjectWorker = async (projectId, runId, options) => {
    if (options.force) return stop(projectId, runId, options);
    f.calls.stops.push({ projectId, runId, options });
    const job = f.jobs.get(runId);
    job.stopRequested = true;
    return structuredClone(job);
  };
  return { f, p, ids, start };
}

test('Goal doctor reports pending cleanup and sends separately from a quiet pause', async t => {
  const { f, p: { projectId } } = await assigned(t);
  const entered = defer(), gate = defer();
  f.behavior.onUnschedule = entered.resolve;
  f.behavior.unscheduleGate = gate;
  const paused = f.service.goal('pause', { projectId }, origin);
  const doctor = () => f.service.doctor({ projectId }, origin);
  const blocked = report => report.issues.includes('PROJECT_DOCTOR_GOAL_UNSETTLED');
  try {
    await entered.promise;
    assert.equal(blocked(await doctor()), true);
  } finally { gate.resolve(); }
  await paused;
  const quiet = await doctor();
  assert.equal(quiet.goal.state, 'paused');
  assert.equal(blocked(quiet), false);
  assert.equal(quiet.ready, false);
  const sending = defer(), sent = defer(), send = f.sdk.sessions.send;
  f.sdk.sessions.send = async input => { sending.resolve(); await sent.promise; return send(input); };
  const resumed = f.service.goal('resume', { projectId }, origin);
  try {
    await sending.promise;
    assert.equal(blocked(await doctor()), true);
  } finally { sent.resolve(); }
  await resumed;
});

test('workerStop old scope stays bound after resume and a new active run; a second stop captures only the new target', async t => {
  const { f, p, start } = await assigned(t), first = await start();
  await f.service.goal('stop', { projectId: p.projectId }, origin);
  Object.assign(f.jobs.get(first.runId), clean());
  await f.service.goal('resume', { projectId: p.projectId }, origin);
  const entered = defer(), release = defer(); t.after(() => release.resolve());
  f.behavior.onAdmission = () => entered.resolve(); f.behavior.startGate = release;
  const starting = start(); await entered.promise;
  assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'settled', 'A new pending start must not contaminate the old run scope');
  release.resolve(); const second = await starting, historical = await goalStatus(f, p);
  assert.equal(historical.workerStopReconciliation.state, 'settled');
  assert.equal(historical.workerStopReconciliation.targets[0].runId, first.runId); assert.equal(f.jobs.get(second.runId).state, 'running');
  const stoppedAgain = await f.service.goal('stop', { projectId: p.projectId }, origin);
  assert.equal(stoppedAgain.workerStopReconciliation.targets[0].runId, second.runId);
  assert.equal(f.calls.stops.at(-1).runId, second.runId);
});

test('workerStop force after a lost receipt cannot stop a later run of the same researcher', async t => {
  const { f, p, start, ids } = await assigned(t);
  const { projectId } = p, first = await start();
  const stop = f.research.stopProjectWorker;
  let intent;
  f.research.stopProjectWorker = async (...args) => {
    intent ??= await fs.readFile(goalFile(f, p));
    return stop(...args);
  };
  await f.service.goal('stop', { projectId }, origin);
  const { workerStop, workerStopScope } = JSON.parse(intent);
  assert.equal(workerStop.state, 'pending');
  assert.deepEqual(workerStopScope.targets, [{ workerId: ids.Iris, runId: first.runId, complete: true }]);
  await settleRun(f, p, first);
  await f.service.goal('resume', { projectId }, origin);
  const second = await start();
  assert.equal(second.state, 'started');
  assert.notEqual(second.runId, first.runId);
  await f.service.dispose();
  // Replay only the early Goal write; Project now owns a newer run for Iris.
  await fs.writeFile(goalFile(f, p), intent);
  f.research.projectWorkerReconcile = async ({ projectId, targets }, { guard }) => {
    guard();
    assert.deepEqual(targets, [{ workerId: ids.Iris, runId: first.runId }]);
    const view = f.research.projectWorkerDiagnostic(projectId, first.runId);
    assert.equal(runSettlementState(view), 'settled');
    return { runs: [{ ...targets[0], view, settled: true, status: 'already-settled', persisted: false }] };
  };
  await f.open();
  assert.equal((await goalStatus(f, p)).remaining, 1);
  assert.deepEqual(f.calls.stops.map(call => call.runId), [first.runId]);
  await f.service.goal('pause', { projectId }, origin);
  const forced = await f.service.goal('stop', { projectId, force: true }, origin);
  assert.equal(forced.workerStopReconciliation.state, 'settled');
  assert.deepEqual(await scopeOf(f, p), workerStopScope);
  assert.equal(f.calls.stops.some(call => call.runId === second.runId), false);
  assert.equal(f.jobs.get(second.runId).state, 'running');
  assert.equal((await goalStatus(f, p)).remaining, 1);
});

test('a withdrawal reaches the original run even when launch reports failure after timeout', async t => {
  const entered = defer(), release = defer();
  t.after(() => release.resolve());
  const { f, p, start } = await assigned(t, { timeouts: { controlMs: 250, coreQueueWaitMs: 5000 },
    onStart: entered.resolve, startGate: release, startError: true, knownRun: true });
  const starting = start();
  await entered.promise;
  const [runId] = f.jobs.keys();
  assert.equal((await starting).code, 'PROJECT_CONTROL_TIMEOUT');
  await f.service.stop({ projectId: p.projectId, researcher: 'Iris' }, origin);
  release.resolve();
  await t.waitFor(() => assert.deepEqual(f.calls.stops.map(s => s.runId), [runId]));
});

for (const window of ['before-admission', 'after-admission']) test(`Stop during dispatch (${window}) prevents work or stops the late run`, async t => {
  const entered = defer(), release = defer(); t.after(() => release.resolve());
  const behavior = { onAdmission: () => entered.resolve(), ...(window === 'before-admission' ? { admissionGate: release, checkLateAdmission: true } : { startGate: release }) };
  const { f, p, start } = await assigned(t, behavior), starting = start();
  await entered.promise;
  await f.service.goal('stop', { projectId: p.projectId }, origin);
  release.resolve();
  if (window === 'before-admission') { assert.equal((await starting).code, 'MAIN_CONTROL_WORK_DENIED'); assert.equal(f.jobs.size, 0); }
  else {
    const late = await starting; assert.equal(f.jobs.size, 1); assert.ok(f.calls.stops.some(call => call.runId === late.runId));
    Object.assign(f.jobs.get(late.runId), clean());
  }
});


test('after restart a stop receipt for a different researcher cannot authorize new work', async t => {
  const { f, p, start } = await assigned(t);
  const worker = await start();
  await f.service.goal('stop', { projectId: p.projectId }, origin);
  await settleRun(f, p, worker);
  await f.service.dispose();
  const file = goalFile(f, p);
  const saved = JSON.parse(await fs.readFile(file));
  saved.workerStopScope.targets[0].workerId = 'person-' + 'b'.repeat(32);
  await fs.writeFile(file, JSON.stringify(saved));
  const sends = f.calls.sends.length;
  await f.open();
  await assert.rejects(f.service.goal('resume', { projectId: p.projectId }, origin),
    { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  assert.equal(f.calls.sends.length, sends);
});
