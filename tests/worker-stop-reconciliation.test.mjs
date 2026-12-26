// Software-only fixtures. No research, Host runtime, model or network calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { RUN_RESOURCE_FLAGS, resourceBlockedFlag, runSettlementState, stopScope, combineSettlement } from '../packages/hana-math/worker-stop-reconciliation.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

const turn = () => new Promise(setImmediate);
const clean = () => ({ state: 'stopped', ...Object.fromEntries(RUN_RESOURCE_FLAGS.map(key => [key, false])), pendingMutationCount: 0, unsettledMutation: false });
async function bytes(root) {
  const result = {};
  async function visit(dir) { for (const item of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name); if (item.isDirectory()) await visit(file); else result[path.relative(root, file)] = (await fs.readFile(file)).toString('base64');
  } }
  await visit(root); return result;
}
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

test('workerStop settlement requires every resource flag, not merely a terminal state', () => {
  assert.equal(runSettlementState(clean()), 'settled');
  for (const key of RUN_RESOURCE_FLAGS) {
    assert.equal(runSettlementState({ ...clean(), [key]: true }), 'pending', key);
    const missing = clean(); delete missing[key]; assert.equal(runSettlementState(missing), 'unknown', key);
  }
  assert.equal(runSettlementState({ ...clean(), state: 'running' }), 'pending');
  assert.equal(runSettlementState({ ...clean(), pendingMutationCount: 1 }), 'pending');
  assert.equal(runSettlementState({ ...clean(), state: 'missing', cleanupPending: true }), 'unknown');
  assert.equal(runSettlementState({ ...clean(), unsettledMutation: undefined }), 'unknown');
  assert.equal(combineSettlement(['pending', 'unknown']), 'unknown');
  assert.equal(combineSettlement(['settled', 'pending']), 'pending');
  assert.equal(combineSettlement([]), 'unknown');
});

test('workerStop resourceBlocked normalizes only existing metadata semantics and scope rejects bad references', () => {
  assert.equal(resourceBlockedFlag(undefined), false); assert.equal(resourceBlockedFlag(false), false);
  assert.equal(resourceBlockedFlag({ code: 'RESEARCH_RESOURCE_BLOCKED', private: 'not-projected' }), true);
  for (const value of [null, true, 1, 'blocked', {}, []]) assert.equal(resourceBlockedFlag(value), 'unknown');
  const workerId = 'person-' + 'a'.repeat(32);
  const input = { generation: 2, targets: [{ workerId, runId: 'run-old', complete: true }] };
  const bound = stopScope(input, 2, true); input.targets[0].runId = 'run-new';
  assert.equal(bound.targets[0].runId, 'run-old'); assert.ok(Object.isFrozen(bound.targets[0]));
  assert.equal(stopScope(input, 3, true), null);
  assert.deepEqual(stopScope({ generation: 2, targets: [] }, 2, true).targets, []);
  assert.equal(stopScope({ generation: 2, targets: [{ workerId, runId: null }] }, 2, true), null);
  for (const id of ['worker-1', workerId + '\n', 'prefix-' + workerId, [workerId]]) {
    assert.equal(stopScope({ generation: 2, targets: [{ workerId: id, runId: null, complete: true }] }, 2, true), null);
  }
});

test('workerStop captures all stop targets including explicit no-run, and status/doctor observe without writes or side effects', async t => {
  const { f, p, start, ids } = await assigned(t, { admissionError: 'WORKER_BUSY' });
  assert.equal((await start('Rowan')).state, 'not-started');
  f.behavior.admissionError = null;
  const run = await start();
  const stopped = await f.service.goal('stop', { projectId: p.projectId }, origin);
  const targets = [{ workerId: ids.Rowan, runId: null, complete: true }, { workerId: ids.Iris, runId: run.runId, complete: true }];
  assert.deepEqual(await scopeOf(f, p), { generation: stopped.workerStop.generation, targets });
  assert.equal(stopped.workerStop.cleanupPending, true); assert.equal(stopped.workerStopReconciliation.state, 'pending');
  await settleRun(f, p, run);
  const before = await bytes(f.dataDir), counts = Object.fromEntries(Object.entries(f.calls).map(([key, calls]) => [key, calls.length]));
  const originalStatus = f.research.projectWorkerStatus, originalStop = f.research.stopProjectWorker;
  f.research.projectWorkerStatus = () => assert.fail('No refresh/status in read-only evidence');
  f.research.stopProjectWorker = () => assert.fail('No stop from observation');
  const methods = ['writeFile', 'rename', 'mkdir', 'unlink'].map(name => t.mock.method(fs, name, () => assert.fail('No write from observation')));
  syncBuiltinESMExports();
  try {
    const current = await goalStatus(f, p), report = await f.service.doctor({ projectId: p.projectId }, p.context);
    assert.equal(current.workerStopReconciliation.state, 'settled'); assert.equal(current.workerStopReconciliation.source, 'loaded-memory');
    assert.deepEqual(current.workerStop, stopped.workerStop); assert.equal(Object.hasOwn(current, 'workerStopScope'), false);
    assert.equal(current.generation, stopped.generation);
    assert.equal(report.goal.cleanupPending, false);
    assert.deepEqual(current.workerStopReconciliation.targets.map(({ runId, complete }) => ({ runId, complete })),
      targets.map(({ runId, complete }) => ({ runId, complete })));
    assert.doesNotMatch(JSON.stringify(current), /person-|workerId/);
    assert.doesNotMatch(JSON.stringify(report), /sessionPath|provider|callToken|TASK|private/);
    assert.deepEqual(await bytes(f.dataDir), before);
    for (const key of ['tasks', 'schedules', 'unschedules', 'sessions', 'sends', 'starts', 'stops', 'core', 'factories']) assert.equal(f.calls[key].length, counts[key], key);
  } finally { methods.forEach(method => method.mock.restore()); syncBuiltinESMExports(); f.research.projectWorkerStatus = originalStatus; f.research.stopProjectWorker = originalStop; }
});

test('workerStop bound-main complete verifies canonical facts through Project Core and reconciles the exact run after cleanup', async t => {
  const { f, p, ids, start } = await assigned(t, {
    coreCall: (binding, op, args, root) => proofCoreCaller(root, 'stop-completion')(binding.projectId, op, args),
  });
  const run = await start();
  const { root } = seedFacts(path.join(f.dataDir, 'context', 'projects', p.projectId, 'shared'), p.projectId,
    [{ key: 'root', statement: 'A verified result.' }]);
  const completed = await f.service.invokeObjective('goal', { action: 'complete', factIds: [root] }, p.context);
  assert.equal(completed.state, 'completed'); assert.equal(completed.workerStop.cleanupPending, true);
  assert.deepEqual(completed.completion.factIds, [root]);
  const scope = await scopeOf(f, p);
  assert.deepEqual(scope.targets, [{ workerId: ids.Iris, runId: run.runId, complete: true }]);
  assert.equal(completed.workerStopReconciliation.state, 'pending');
  await settleRun(f, p, run);
  const before = await bytes(f.dataDir), current = await f.service.invokeObjective('goal', { action: 'status' }, p.context);
  assert.equal(current.workerStopReconciliation.state, 'settled'); assert.equal(current.workerStopReconciliation.source, 'loaded-memory');
  assert.deepEqual(current.workerStop, completed.workerStop); assert.equal(current.workerStop.cleanupPending, true);
  assert.deepEqual(await scopeOf(f, p), scope); assert.deepEqual(await bytes(f.dataDir), before);
});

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

test('workerStop an unrelated pending Project Core job does not make a known worker run scope incomplete', async t => {
  const entered = defer(), release = defer(); t.after(() => release.resolve());
  const { f, p, start, ids } = await assigned(t, { coreCall: async (_binding, operation, args) => {
    assert.equal(operation, 'fact_get'); entered.resolve(); await release.promise;
    return { fact_id: args.fact_id, markdown: 'opaque unrelated canonical fixture', predecessors: [] };
  } });
  const run = await start();
  const unrelated = f.service.result({ projectId: p.projectId, factId: 'b'.repeat(16) }, p.context); await entered.promise;
  try {
    assert.ok((await f.service.doctor({ projectId: p.projectId }, p.context)).issues.includes('PROJECT_CORE_UNSETTLED'));
    const stopped = await f.service.goal('stop', { projectId: p.projectId }, origin);
    assert.equal(stopped.workerStop.cleanupPending, true);
    assert.deepEqual((await scopeOf(f, p)).targets, [{ workerId: ids.Iris, runId: run.runId, complete: true }]);
    const job = f.jobs.get(run.runId); Object.assign(job, clean(), { coreTaskSettlementPending: true });
    assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'pending', 'Known targets still require every run resource clear');
    await settleRun(f, p, run);
    const before = await bytes(f.dataDir), current = await goalStatus(f, p);
    assert.equal(current.workerStopReconciliation.state, 'settled'); assert.equal(current.workerStopReconciliation.source, 'loaded-memory');
    assert.deepEqual(current.workerStop, stopped.workerStop); assert.equal(current.workerStop.cleanupPending, true);
    const report = await f.service.doctor({ projectId: p.projectId }, p.context);
    assert.ok(report.issues.includes('PROJECT_CORE_UNSETTLED')); assert.equal(report.ready, false, 'Unrelated Core work still blocks project readiness');
    assert.equal(report.goal.cleanupPending, false); assert.deepEqual(await bytes(f.dataDir), before);
  } finally { release.resolve(); await unrelated; }
});

test('workerStop old scope stays bound after resume and a new active run; a second stop captures only the new target', async t => {
  const { f, p, start } = await assigned(t), first = await start();
  const stopped = await f.service.goal('stop', { projectId: p.projectId }, origin), frozenBytes = JSON.stringify((await scopeOf(f, p)));
  Object.assign(f.jobs.get(first.runId), clean());
  await f.service.goal('resume', { projectId: p.projectId }, origin);
  const entered = defer(), release = defer(); t.after(() => release.resolve());
  f.behavior.onAdmission = () => entered.resolve(); f.behavior.startGate = release;
  const starting = start(); await entered.promise;
  assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'settled', 'A new pending start must not contaminate the old run scope');
  release.resolve(); const second = await starting, historical = await goalStatus(f, p);
  assert.equal(historical.workerStopReconciliation.state, 'settled'); assert.equal(historical.workerStopReconciliation.generation, stopped.workerStop.generation);
  assert.equal(historical.workerStopReconciliation.targets[0].runId, first.runId); assert.equal(f.jobs.get(second.runId).state, 'running');
  assert.equal(JSON.stringify((await scopeOf(f, p))), frozenBytes);
  const stoppedAgain = await f.service.goal('stop', { projectId: p.projectId }, origin);
  assert.equal((await scopeOf(f, p)).generation, stoppedAgain.workerStop.generation);
  assert.equal((await scopeOf(f, p)).targets[0].runId, second.runId); assert.equal(stoppedAgain.workerStopReconciliation.state, 'pending');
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

for (const window of ['before-admission', 'after-admission']) test(`workerStop inflight start ${window} scope stays incomplete and never backfills the late run`, async t => {
  const entered = defer(), release = defer(); t.after(() => release.resolve());
  const behavior = { onAdmission: () => entered.resolve(), ...(window === 'before-admission' ? { admissionGate: release, checkLateAdmission: true } : { startGate: release }) };
  const { f, p, start, ids } = await assigned(t, behavior), starting = start();
  await entered.promise;
  const stopped = await f.service.goal('stop', { projectId: p.projectId }, origin);
  const scopeBytes = JSON.stringify((await scopeOf(f, p)));
  assert.deepEqual((await scopeOf(f, p)).targets, [{ workerId: ids.Iris, runId: null, complete: false }]);
  assert.equal(stopped.workerStopReconciliation.state, 'unknown'); release.resolve();
  if (window === 'before-admission') { assert.equal((await starting).code, 'MAIN_CONTROL_WORK_DENIED'); assert.equal(f.jobs.size, 0); }
  else {
    const late = await starting; assert.equal(f.jobs.size, 1); assert.ok(f.calls.stops.some(call => call.runId === late.runId));
    Object.assign(f.jobs.get(late.runId), clean());
  }
  const after = await goalStatus(f, p);
  assert.equal(JSON.stringify((await scopeOf(f, p))), scopeBytes); assert.equal(after.workerStopReconciliation.state, 'unknown');
});

test('workerStop doctor and stop settlement both include the four additional resource flags and preserve missing-field unknowns', async t => {
  const { f, p, start } = await assigned(t), run = await start();
  await f.service.goal('stop', { projectId: p.projectId }, origin); const job = f.jobs.get(run.runId); Object.assign(job, clean());
  const original = f.research.projectWorkerDiagnostic;
  for (const key of ['resourceBlocked', 'taskCreatePending', 'taskSettlementPending', 'schedulePending']) {
    job[key] = true;
    assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'pending', key);
    const report = await f.service.doctor({ projectId: p.projectId }, p.context);
    assert.equal(report.runs[0][key], true); assert.equal(report.ready, false, key); job[key] = false;
    f.research.projectWorkerDiagnostic = (...args) => { const value = original(...args); delete value[key]; return value; };
    assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'unknown', key);
    const unknown = await f.service.doctor({ projectId: p.projectId }, p.context);
    assert.equal(unknown.runs[0][key], 'unknown'); assert.notEqual(unknown.ready, true, key);
    f.research.projectWorkerDiagnostic = original;
  }
  f.research.projectWorkerDiagnostic = (...args) => ({ ...original(...args), workerId: 'person-' + 'b'.repeat(32) });
  assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'unknown');
  f.research.projectWorkerDiagnostic = async (...args) => original(...args);
  assert.equal((await goalStatus(f, p)).workerStopReconciliation.state, 'unknown');
  f.research.projectWorkerDiagnostic = original;
});

for (const scope of ['missing', 'null', 'malformed']) for (const cleanupPending of [true, false]) test(`workerStop loaded ${scope} scope cleanupPending=${cleanupPending} preserves receipt and does not migrate`, async t => {
  const { f, p } = await assigned(t);
  await f.service.goal('stop', { projectId: p.projectId }, origin); await f.service.dispose();
  const file = path.join(f.dataDir, 'research/main-controls', `${p.projectId}.json`), record = JSON.parse(await fs.readFile(file));
  if (scope === 'missing') delete record.workerStopScope;
  else record.workerStopScope = scope === 'null' ? null : { generation: record.workerStop.generation, targets: [{}] };
  record.workerStop.cleanupPending = cleanupPending; await fs.writeFile(file, JSON.stringify(record)); await f.open();
  const before = await bytes(f.dataDir), result = await goalStatus(f, p), doctor = await f.service.doctor({ projectId: p.projectId }, p.context);
  assert.equal(Object.hasOwn(result, 'workerStopScope'), false);
  assert.deepEqual(await scopeOf(f, p), record.workerStopScope);
  const settled = scope !== 'malformed' && cleanupPending === false;
  assert.equal(result.workerStopReconciliation.state, settled ? 'settled' : 'unknown');
  assert.equal(result.workerStopReconciliation.source, settled ? 'receipt' : 'unknown');
  assert.deepEqual(result.workerStop, record.workerStop);
  assert.deepEqual(result.workerStopReconciliation.reasons, settled ? [] : ['WORKER_STOP_UNBOUND_SCOPE']);
  assert.equal(doctor.goal.cleanupPending, false, 'The Goal alarm and send have drained independently of worker evidence');
  assert.deepEqual(await bytes(f.dataDir), before);
});

test('workerStop a loaded scope rejects an unconfirmed same-run start and guards project references around observation', async t => {
  const { f, p, start } = await assigned(t), run = await start();
  await f.service.goal('stop', { projectId: p.projectId }, origin); Object.assign(f.jobs.get(run.runId), clean());
  await f.service.dispose();
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), record = JSON.parse(await fs.readFile(file));
  record.researchers[0].start = { state: 'unknown', runId: run.runId }; await fs.writeFile(file, JSON.stringify(record));
  let loaded; const parse = JSON.parse, decoder = t.mock.method(JSON, 'parse', (...args) => {
    const value = parse(...args); if (value?.projectId === p.projectId && value.researchers && value.main) loaded = value; return value;
  });
  try { await f.open(); } finally { decoder.mock.restore(); }
  const unknown = await goalStatus(f, p); assert.equal(unknown.workerStopReconciliation.state, 'unknown');
  assert.deepEqual(unknown.workerStopReconciliation.targets[0].reasons, ['WORKER_STOP_START_UNCONFIRMED']);
  loaded.researchers[0].start = { state: 'settled', runId: run.runId };
  const original = f.research.projectWorkerDiagnostic;
  f.research.projectWorkerDiagnostic = (...args) => { const value = original(...args); loaded.researchers[0].lastRun = null; return value; };
  const changed = await goalStatus(f, p); assert.equal(changed.workerStopReconciliation.state, 'unknown');
  assert.deepEqual(changed.workerStopReconciliation.reasons, ['WORKER_STOP_OBSERVATION_FAILED']);
  f.research.projectWorkerDiagnostic = original;
});

test('workerStop Goal status keeps a legacy locator unchanged; the ordinary write route still migrates it', async t => {
  const { f, p } = await assigned(t);
  await f.service.goal('pause', { projectId: p.projectId }, origin);
  const row = f.host.get(p.context.sessionPath), moved = '/fixture/stop-status-moved.jsonl';
  f.host.delete(p.context.sessionPath); f.host.set(moved, { ...row, path: moved }); const ctx = { ...p.context, sessionPath: moved };
  const before = await bytes(f.dataDir), observed = await goalStatus(f, p, ctx);
  const savedPath = async () => JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'))).main.sessionPath;
  assert.equal(observed.state, 'paused'); assert.deepEqual(await bytes(f.dataDir), before);
  assert.equal((await f.service.invokeObjective('goal', { action: 'status' }, ctx)).state, 'paused');
  assert.equal(await savedPath(), p.context.sessionPath); assert.deepEqual(await bytes(f.dataDir), before);
  await f.service.status(p.projectId, ctx);
  assert.equal(await savedPath(), moved);
});
