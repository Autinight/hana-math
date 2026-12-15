import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { dashboardSelection } from '../packages/hana-math/dashboard-request.mjs';
import { observeProjectLifecycle, observeProjectSnapshot, createWorkspaceMonitorSelection, createWorkspaceDashboardSelection } from '../packages/hana-math/dashboard-monitor-selection.mjs';

const stamp = order => ({ order });
const goal = (state, order) => ({ state, activation: order === undefined ? null : stamp(order) });
const observed = (input = {}) => observeProjectLifecycle({ reliable: true, goal: null, workers: [], ...input });

// These scenarios drive workers or explicitly start the Goal after setup.
const idleProject = { problem: 'Synthetic dashboard fixture', startGoal: false };

test('project observation prioritizes active Goal or running workers and distinguishes idle, paused, completed, stopped and uncertainty when quiet', () => {
  assert.equal(observed().lifecycle, 'idle');
  for (const [state, expected] of [['paused','paused'], ['completed','completed'], ['stopped','idle'], ['unknown','unknown']]) {
    assert.equal(observed({ goal: goal(state), workers: [] }).lifecycle, expected);
    assert.deepEqual(observed({ goal: goal(state), workers: [{ state:'active', activation:stamp(4) }] }),
      { lifecycle:'active', source:'legacy-worker', activation:stamp(4) });
  }
  assert.equal(observed({ reliable:false, goal:goal('active', 1) }).lifecycle, 'unknown');
  assert.equal(observed({ workers:[{state:'unknown'}] }).lifecycle, 'unknown');
  assert.deepEqual(observed({ goal:goal('active', 3), workers:[{state:'idle'}] }),
    { lifecycle:'active', source:'goal', activation:stamp(3) });
  assert.deepEqual(observed({ workers:[{state:'active', activation:stamp(3)}] }),
    { lifecycle:'active', source:'legacy-worker', activation:stamp(3) });
  assert.deepEqual(observed({ goal:goal('active', 3), workers:[{state:'unknown'}] }),
    { lifecycle:'active', source:'goal', activation:stamp(3) });
});

test('orders by confirmed activation only, preserves tickets across unrelated reads/facts and invalidates on exit or generation change', () => {
  const a = {}, b = {}, rows = new Map(); let sequence = 2;
  function row(project, projectId, proof) { rows.set(project, { project, projectId, ...proof }); }
  const older = goal('active', 1), newer = goal('active', 2);
  row(a, 'a', observed({ goal:older })); row(b, 'b', observed({ goal:newer }));
  const source = createWorkspaceMonitorSelection(() => [...rows.values()], () => sequence);
  const ticket = source.current();
  assert.equal(ticket.status, 'selected');
  assert.equal(Object.hasOwn(ticket,'projectId'),false);
  assert.deepEqual(source.read(ticket.selection,ticket.generation,()=>true), { status:'ok', projectId:'b', lifecycle:'active', source:'goal' });
  rows.get(a).mtime = 1e12; rows.get(a).factWrites = 500;
  assert.equal(source.current().generation, ticket.generation);
  for (const guard of [undefined,()=>false,async()=>true,()=>{ throw Error('opaque'); }])
    assert.deepEqual(source.read(ticket.selection,ticket.generation,guard), {status:'unavailable'});
  assert.deepEqual(source.read({}, ticket.generation, () => true), {status:'unavailable'});
  row(b, 'b', observed({ goal:goal('paused') }));
  const fallback = source.current();
  assert.notEqual(fallback.generation, ticket.generation);
  assert.deepEqual(source.read(ticket.selection,ticket.generation,()=>true),{status:'unavailable'});
  sequence++;
  // The newer activation can leave again before observation; the old epoch still cannot be redeemed.
  assert.deepEqual(source.read(fallback.selection,fallback.generation,()=>true),{status:'unavailable'});
  const latest = source.current();
  assert.deepEqual(source.read(latest.selection,latest.generation,()=>{row(a,'a',observed({goal:goal('completed')})); return true;}), {status:'unavailable'});
  assert.deepEqual(source.current(), {status:'idle'});
});

test('multiple active projects prefer confirmed order without bricking when an order is missing or tied', () => {
  let rows = [{ project:{}, projectId:'a', ...observed({ goal:goal('active',1) }) },
    { project:{}, projectId:'b', ...observed({ goal:goal('active') }) }];
  const source = createWorkspaceMonitorSelection(() => rows, () => 2);
  const first = source.current();
  assert.equal(first.status, 'selected');
  assert.equal(source.read(first.selection, first.generation, () => true).projectId, 'a');
  rows = rows.map((r, i) => i ? { ...r, activation:stamp(1) } : r);
  const tied = source.current();
  assert.equal(tied.status, 'selected');
  assert.equal(source.read(tied.selection, tied.generation, () => true).projectId, 'a');
});

test('idle is explicit; a sole proven active is selectable without order and is not poisoned by unrelated unknown rows', () => {
  const project = {}, contender = {};
  const active = { project, projectId:'only-active', ...observed({ goal:goal('active') }) };
  let rows = [];
  const source = createWorkspaceMonitorSelection(() => rows, () => 0);
  assert.deepEqual(source.current(), {status:'idle'});
  rows = [active, { project:contender, ...observed({ goal:goal('paused') }) }];
  const first = source.current();
  assert.equal(source.read(first.selection,first.generation,()=>true).projectId,'only-active');
  rows[1] = { project:contender, lifecycle:'unknown' };
  const withUnknown = source.current();
  assert.equal(withUnknown.status, 'selected');
  assert.equal(source.read(withUnknown.selection,withUnknown.generation,()=>true).projectId,'only-active');
  rows = [{ project:contender, lifecycle:'unknown' }];
  assert.deepEqual(source.current(), {status:'unavailable'});
  rows = [active];
  const latest = source.current();
  assert.notEqual(latest.generation,first.generation);
  assert.deepEqual(source.read(first.selection,first.generation,()=>true),{status:'unavailable'});
  assert.equal(source.read(latest.selection,latest.generation,()=>true).projectId,'only-active');
});

test('snapshot-only observation refuses unsettled work and only a Goal terminal can finish a Goal project', () => {
  const finished = { state:'idle', terminal:{ order:4, startedAt:1_000, endedAt:2_000 } };
  assert.deepEqual(observeProjectSnapshot(null,[finished]), { lifecycle:'snapshot', source:'legacy-worker', activation:stamp(4), endedAt:2_000 });
  for (const state of ['paused','stopped','active','completed']) assert.deepEqual(observeProjectSnapshot({ state },[finished]), { lifecycle:'idle' });
  for (const worker of [{ state:'idle', snapshotUnconfirmed:true }, { state:'active' }, { state:'unknown' }]) {
    assert.deepEqual(observeProjectSnapshot(null,[finished,worker]), { lifecycle:'unknown' });
    assert.deepEqual(observeProjectSnapshot({ state:'completed', terminal:finished.terminal },[worker]), { lifecycle:'unknown' });
  }
  for (const endedAt of [NaN, Infinity, '2000', 0, 999, 1000.5, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(observeProjectSnapshot(null,[{ ...finished, terminal:{ ...finished.terminal, endedAt } }]), { lifecycle:'unknown' });
  }
});

test('dashboard ranks true terminal time, keeps tickets opaque, and stays resilient to unrelated uncertainty', () => {
  const a = {}, b = {}, c = {}, ok = () => true;
  let epoch = 2;
  const grants = new Map([[a,{ projectId:'project-a' }],[b,{ projectId:'project-b' }]]);
  const snap = (project, projectId, order, endedAt, projectName) => ({ project, projectId, lifecycle:'idle', projectName,
    snapshot:{ lifecycle:'snapshot', source:'legacy-worker', activation:stamp(order), endedAt } });
  const later = snap(a,'project-a',1,4_000,'独立标题');
  const older = snap(b,'project-b',2,3_000,'bad\nname');
  const rows = [later,older];
  const dashboard = createWorkspaceDashboardSelection(() => rows, () => epoch, p => grants.get(p));
  const monitor = createWorkspaceMonitorSelection(() => rows, () => epoch);
  const first = dashboard.current();
  assert.deepEqual(Object.keys(first), ['status','selection','generation']);
  assert.deepEqual(monitor.current(),{ status:'idle' });
  assert.deepEqual(dashboard.read(first.selection,first.generation,ok),
    { status:'ok', lifecycle:'snapshot', projectId:'project-a', projectName:'独立标题', endedAt:4_000 });
  assert.deepEqual(dashboard.read(first.selection,first.generation,() => { grants.delete(a); return true; }),{ status:'unavailable' });
  const remaining = dashboard.current();
  assert.deepEqual(dashboard.read(remaining.selection,remaining.generation,ok),
    { status:'ok', lifecycle:'snapshot', projectId:'project-b', projectName:'project-b', endedAt:3_000 });
  grants.set(a,{ projectId:'project-a' });
  for (const row of [{ project:c, lifecycle:'unknown' }, { project:c, lifecycle:'active' },
    { project:c, lifecycle:'idle', snapshot:{ lifecycle:'unknown' } }]) {
    rows.push(row);
    const unaffected = dashboard.current();
    assert.equal(dashboard.read(unaffected.selection,unaffected.generation,ok).projectId,'project-a');
    rows.pop();
  }
  rows[0] = { project:a, projectId:'project-a', lifecycle:'active', source:'legacy-worker', activation:stamp(++epoch) };
  const active = dashboard.current();
  assert.deepEqual(dashboard.read(active.selection,active.generation,ok),{ status:'ok', projectId:'project-a', lifecycle:'active', source:'legacy-worker' });
  rows[0] = snap(a,'project-a',epoch,3_000);
  const tieBroken = dashboard.current();
  assert.equal(dashboard.read(tieBroken.selection,tieBroken.generation,ok).projectId,'project-a');
  rows.shift();
  const fallback = dashboard.current();
  assert.deepEqual(dashboard.read(fallback.selection,fallback.generation,ok),
    { status:'ok', lifecycle:'snapshot', projectId:'project-b', projectName:'project-b', endedAt:3_000 });
  assert.deepEqual(dashboard.read(first.selection,first.generation,ok),{ status:'unavailable' });
});

test('ProjectService observes only formally started fixture workers and never calls status, Core, or Host on selection', async t => {
  const f = await fixture(t);
  const monitor = f.service.workspaceMonitor;
  assert.deepEqual(monitor.current(), { status:'idle' });
  const a = await f.create(idleProject);
  const b = await f.create(idleProject);
  assert.deepEqual(monitor.current(), { status:'idle' });
  f.research.projectWorkerMonitor = (projectId, workerId, runId) => {
    const row = f.jobs.get(runId);
    assert.equal(row.projectId, projectId);
    assert.equal(row.workerId, workerId);
    return { state: row.monitorState ?? 'active' };
  };
  for (const p of [a,b]) {
    await f.service.assign({ task:'Synthetic fixture task' }, p.context);
    await f.service.start({ projectId:p.projectId }, p.context);
  }
  const files = [a,b].map(p => join(f.dataDir,'research/projects',p.projectId,'project.json'));
  const before = await Promise.all(files.map(file => readFile(file)));
  const calls = structuredClone(f.calls);
  const ticket = monitor.current();
  assert.equal(monitor.read(ticket.selection,ticket.generation,()=>true).projectId,b.projectId);
  const original = f.research.projectWorkerStatus;
  try {
    f.research.projectWorkerStatus = () => assert.fail('must not use a public status path');
    f.jobs.get('run-2').monitorState = 'unknown';
    const fallbackOnUnknown = monitor.current();
    assert.equal(monitor.read(fallbackOnUnknown.selection,fallbackOnUnknown.generation,()=>true).projectId,a.projectId);
    f.jobs.get('run-2').monitorState = 'idle';
    const fallback = monitor.current();
    assert.equal(monitor.read(fallback.selection,fallback.generation,()=>true).projectId,a.projectId);
    assert.deepEqual(monitor.read(ticket.selection,ticket.generation,()=>true), {status:'unavailable'});
    f.jobs.get('run-1').monitorState = 'idle';
    assert.deepEqual(monitor.current(), {status:'idle'});
    assert.deepEqual(f.calls, calls);
    assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before);
  } finally { f.research.projectWorkerStatus = original; }
});

test('Σ observes all seven workers and selects worker-7 activity and its terminal snapshot', async t => {
  const f = await fixture(t, { multiWorker: true }), p = await f.create({ problem: 'Seven-slot dashboard fixture', startGoal: false, workers: 7 });
  const ids = Array.from({ length: 7 }, (_, i) => `worker-${i + 1}`), seen = new Set();
  const guard = () => true, dashboard = f.service.workspaceDashboard;
  for (const workerId of ids) {
    await f.service.assign({ task: 'Synthetic fixture task', workerId }, p.context);
    await f.service.start({ projectId: p.projectId, workerId }, p.context);
  }
  let lastFinished = false;
  f.research.projectWorkerMonitor = (projectId, workerId, runId) => {
    const job = f.jobs.get(runId);
    assert.equal(job.projectId, projectId); assert.equal(job.workerId, workerId);
    seen.add(workerId);
    if (workerId !== 'worker-7') return { state:'idle' };
    return lastFinished ? { state:'idle', terminal:{ runId, startedAt:100, endedAt:200 } } : { state:'active' };
  };
  const active = await dashboard.current(guard);
  assert.equal(active.state, 'active'); assert.equal(active.projectId, p.projectId);
  assert.deepEqual([...seen], ids);
  lastFinished = true; seen.clear();
  const snapshot = await dashboard.current(guard);
  assert.equal(snapshot.state, 'snapshot'); assert.equal(snapshot.projectId, p.projectId); assert.equal(snapshot.endedAt, 200);
  assert.deepEqual([...seen], ids);
});

test('Σ joins a round-boundary stop only with matching Research evidence; force never qualifies', async t => {
  const f = await fixture(t), p = await f.create(idleProject), guard = () => true;
  let observation = { state:'active' };
  f.research.projectWorkerMonitor = () => observation;
  f.research.stopProjectWorker = (id,runId) => f.research.projectWorkerStatus(id,runId); // keep the run held through the request
  await f.service.assign({task:'Round-boundary fixture'},p.context);
  const {runId} = await f.service.start({projectId:p.projectId},p.context);
  const current = () => f.service.workspaceDashboard.current(guard);
  const active = await current(); assert.equal(active.state,'active');
  await f.service.stop({projectId:p.projectId,force:false},p.context);
  assert.deepEqual(await current(),{state:'unavailable'},'Project stop intent alone is not a running round');
  observation = {state:'active',gracefulRound:true};
  assert.equal((await current()).state,'active');
  assert.deepEqual(f.service.workspaceMonitor.current(),{status:'idle'},'legacy monitor contract unchanged');
  observation = {state:'idle',gracefulRound:true,terminal:{runId:'wrong-run',startedAt:111,endedAt:222}};
  assert.deepEqual(await current(),{state:'unavailable'});
  observation.terminal.runId = runId;
  const terminal = await current(); assert.equal(terminal.state,'snapshot'); assert.equal(terminal.endedAt,222);
  await f.service.stop({projectId:p.projectId,force:true},p.context);
  assert.notEqual((await current()).state,'snapshot');
  observation = {state:'active',gracefulRound:true};
  assert.deepEqual(await current(),{state:'unavailable'},'force escalation blocks a stale graceful witness');
  assert.deepEqual(f.calls.core,[]);
});

test('a graceful boundary at admission return keeps the verified run activation; mere stop intent does not', async t => {
  for (const witnessed of [false,true]) {
    const f = await fixture(t), p = await f.create(idleProject), gate = f.behavior.startGate = defer(), entered = defer();
    f.behavior.onAdmission = () => entered.resolve();
    let observation = {state:'idle',snapshotUnconfirmed:true};
    f.research.projectWorkerMonitor = () => observation;
    const stop = f.research.stopProjectWorker;
    f.research.stopProjectWorker = async (id,runId,options) => {
      const value = await stop(id,runId,options);
      observation = {state:'idle',gracefulRound:witnessed,terminal:{runId,startedAt:10,endedAt:20}};
      return value;
    };
    await f.service.assign({task:'admission-race fixture'},p.context);
    const starting = f.service.start({projectId:p.projectId},p.context);
    await entered.promise;
    try { await f.service.stop({projectId:p.projectId},p.context); } finally { gate.resolve(); }
    await starting;
    const terminal = await f.service.workspaceDashboard.current(() => true);
    assert.equal(terminal.state,witnessed ? 'snapshot' : 'idle');
    assert.equal(f.calls.starts.length,1);
  }
});

test('ProjectService selects a worker that ended without a viewer, invalidates on same-project admission and grant revocation', async t => {
  const f = await fixture(t), guard = () => true;
  let record;
  const mapSet = Map.prototype.set;
  const capture = t.mock.method(Map.prototype,'set',function(key, value) {
    if (value?.meta?.projectId === key && value?.meta?.worker && value.mathematicalFences instanceof Set) record = value;
    return mapSet.call(this,key,value);
  });
  let project;
  try { project = await f.create(idleProject); } finally { capture.mock.restore(); }
  assert.equal(record?.meta.projectId,project.projectId);
  const dashboard = f.service.workspaceDashboard;
  f.research.projectWorkerMonitor = (projectId, workerId, runId) => {
    const job = f.jobs.get(runId);
    assert.equal(job.projectId,projectId); assert.equal(job.workerId,workerId);
    return job.observation ?? { state:'active' };
  };
  const start = async () => {
    await f.service.assign({ task:'Synthetic fixture only' },project.context);
    return f.service.start({ projectId:project.projectId },project.context);
  };
  const finish = (runId, endedAt) => Object.assign(f.jobs.get(runId), { state:'finished', coordinatorActive:false,
    observation:{ state:'idle', terminal:{ runId, startedAt:endedAt-10, endedAt } } });
  const firstRun = await start();
  finish(firstRun.runId,48_001);
  const first = dashboard.current(guard);
  assert.equal(first.state,'snapshot'); assert.equal(first.projectId,project.projectId); assert.equal(first.endedAt,48_001);
  assert.equal(typeof first.generation,'string');
  assert.deepEqual(f.service.workspaceMonitor.current(),{ status:'idle' });
  const gate = f.behavior.startGate = defer();
  const admission = f.behavior.admissionGate = defer(), entered = defer();
  f.behavior.onAdmission = () => entered.resolve();
  const secondStarting = start();
  await entered.promise;
  assert.deepEqual(dashboard.current(guard),{ state:'unavailable' });
  admission.resolve(); gate.resolve();
  const secondRun = await secondStarting;
  Object.assign(f.jobs.get(secondRun.runId), { observation:{ state:'idle', snapshotUnconfirmed:true } });
  assert.deepEqual(dashboard.current(guard),{ state:'unavailable' },'queued/setup is not a terminal run');
  assert.deepEqual(await dashboard.read(dashboardSelection('/api/overview'),first.generation,guard),{ state:'unavailable' });
  finish(secondRun.runId,50_003);
  const second = dashboard.current(guard);
  assert.equal(second.endedAt,50_003);
  assert.notEqual(second.generation,first.generation);
  record.meta.main = { ...record.meta.main }; // Replaced identity invalidates the issued grant, even with identical fields.
  assert.deepEqual(dashboard.current(guard),{ state:'unavailable' });
  assert.deepEqual(await dashboard.read(dashboardSelection('/api/overview'),second.generation,guard),{ state:'unavailable' });
  assert.deepEqual(f.calls.core,[]);
  await f.service.dispose(); await f.open();
  assert.deepEqual(f.service.workspaceDashboard.current(guard),{ state:'idle' },'neither a grant nor activation may be rebuilt from history');
});

test('ProjectService carries a creator Goal grant across only its confirmed matching terminal generation', async t => {
  const f = await fixture(t), project = await f.create(idleProject), guard = () => true;
  const dashboard = f.service.workspaceDashboard;
  const id = project.projectId;
  const goal = await f.service.goal('start',{ projectId:id, authorized:true },origin);
  // Drain the real service's asynchronous send using only its synthetic SDK.
  for (let i = 0; i < 100; i++) {
    const status = await f.service.goal('status',{ projectId:id },origin);
    if (!status.sendInFlight && status.send?.state === 'accepted') break;
    await new Promise(resolve => setTimeout(resolve,5));
  }
  const before = Date.now();
  await f.service.mainGoal('complete',{ projectId:id, goalId:goal.goalId, generation:goal.generation, factIds:['aaaaaaaaaaaaaaaa'] },project.context);
  const after = Date.now(), snapshot = await dashboard.current(guard);
  assert.equal(snapshot.state,'snapshot');
  assert.equal(snapshot.projectId,id);
  assert.ok(snapshot.endedAt >= before && snapshot.endedAt <= after);
  assert.deepEqual(f.service.workspaceMonitor.current(),{ status:'idle' });
});

test('Goal lifecycle auto-follows on active, keeps snapshot on pause/stop, persists across restart, and respects explicit unfollow', async t => {
  const f = await fixture(t), project = await f.create(idleProject), guard = () => true;
  const id = project.projectId;
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const status = await f.service.goal('status', { projectId: id }, origin);
      if (!status.sendInFlight && status.send?.state === 'accepted') return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  // 1. Goal start automatically activates dashboard tracking (no manual dashboard_follow needed).
  await f.service.goal('start', { projectId: id, authorized: true }, origin);
  await settle();
  const active1 = await f.service.workspaceDashboard.current(guard);
  assert.equal(active1.state, 'active');
  assert.equal(active1.projectId, id);

  // 2. Goal pause transitions cleanly to a mounted read-only snapshot instead of clearing.
  await f.service.goal('pause', { projectId: id }, origin);
  const pausedSnap = await f.service.workspaceDashboard.current(guard);
  assert.equal(pausedSnap.state, 'snapshot');
  assert.equal(pausedSnap.projectId, id);
  assert.ok(Number.isSafeInteger(pausedSnap.endedAt) && pausedSnap.endedAt > 0);

  // 3. Goal resume returns immediately to active live tracking.
  await f.service.goal('resume', { projectId: id }, origin);
  await settle();
  const active2 = await f.service.workspaceDashboard.current(guard);
  assert.equal(active2.state, 'active');
  assert.equal(active2.projectId, id);
  assert.notEqual(active2.generation, active1.generation);

  // 4. Goal stop transitions cleanly to a mounted read-only snapshot.
  await f.service.goal('stop', { projectId: id }, origin);
  const stoppedSnap = await f.service.workspaceDashboard.current(guard);
  assert.equal(stoppedSnap.state, 'snapshot');
  assert.equal(stoppedSnap.projectId, id);
  assert.ok(stoppedSnap.endedAt >= pausedSnap.endedAt);

  // 5. Across App restart/reload, the auto-followed project stays mounted automatically.
  await f.service.dispose();
  await f.open();
  f.research.projectDashboardHistorySeal = () => 'a'.repeat(64);
  f.research.projectDashboardWriteState = () => ({ pending: false, endedAt: 0 });
  const restored = await f.service.workspaceDashboard.current(guard);
  assert.ok(['snapshot', 'saved'].includes(restored.state), `expected snapshot or saved after restart, got ${restored.state}`);
  assert.equal(restored.projectId, id);

  // 6. Explicit dashboard_unfollow withdraws it and stays withdrawn across restart.
  await f.service.dashboardUnfollow({ projectId: id }, origin);
  assert.equal((await f.service.workspaceDashboard.current(guard)).state, 'idle');
  await f.service.dispose();
  await f.open();
  assert.equal((await f.service.workspaceDashboard.current(guard)).state, 'idle');
});

test('dashboard tracking survives pruned Host setup tasks, moved main session paths, and unrelated damaged project records', async t => {
  const f = await fixture(t), project = await f.create(idleProject), guard = () => true;
  await f.service.assign({ task:'Resilience regression fixture' }, project.context);
  const run = await f.service.start({ projectId:project.projectId }, project.context);
  await f.service.stop({ projectId:project.projectId, force:true }, project.context);
  await f.service.dashboardFollow({ projectId:project.projectId }, origin);

  // Add an unrelated damaged project directory and reopen.
  const brokenDir = join(f.dataDir, 'research/projects/project-damaged-other');
  await mkdir(brokenDir, { recursive: true });
  await writeFile(join(brokenDir, 'project.json'), '{not-valid-json');
  await f.service.dispose();

  // Simulate Host pruning the completed setup task (returns null / NOT_FOUND) and moving main sessionPath.
  const mainPath = project.status.main.sessionPath;
  const mainEntry = f.host.get(mainPath);
  const movedPath = mainPath.replace(/\.jsonl$/, '-moved.jsonl');
  f.host.delete(mainPath);
  f.host.set(movedPath, { ...mainEntry, path: movedPath });

  const origGetTask = f.sdk.tasks.get;
  f.sdk.tasks.get = async id => id === project.queued.taskId ? null : origGetTask(id);
  try {
    await f.open();
    f.research.projectDashboardHistorySeal = () => 'a'.repeat(64);
    f.research.projectDashboardWriteState = () => ({ pending: false, endedAt: 0 });
    f.research.projectWorkerMonitor = (projectId, workerId, runId) => {
      const job = f.jobs.get(runId);
      if (job?.projectId === projectId && job?.workerId === workerId) return { state: job.state === 'running' ? 'active' : 'idle' };
      return { state: 'idle' };
    };
    const saved = await f.service.workspaceDashboard.current(guard);
    assert.equal(saved.state, 'saved');
    assert.equal(saved.projectId, project.projectId);

    // Also test NOT_FOUND rejection on tasks.get while starting a new active worker.
    f.sdk.tasks.get = async id => {
      if (id === project.queued.taskId) throw Object.assign(new Error('Task pruned'), { code: 'NOT_FOUND' });
      return origGetTask(id);
    };
    await f.service.start({ projectId:project.projectId }, { ...project.context, sessionPath: movedPath });
    const active = await f.service.workspaceDashboard.current(guard);
    assert.equal(active.state, 'active');
    assert.equal(active.projectId, project.projectId);
    assert.notEqual(run.runId, null);
  } finally {
    f.sdk.tasks.get = origGetTask;
  }
});
