import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { authorizeTeam, assignObjective, completeDashboardGoal, proofCore, seedDashboardHistory, observeDashboardHistory } from './helpers/dashboard-objective.mjs';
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

async function activate(f, project, researchers = ['Iris']) {
  await authorizeTeam(f, project, researchers);
  await f.service.goal('start', { projectId: project.projectId, authorized: true }, origin);
}

test('monitor observes Objective work without public status, Core, Host or project writes', async t => {
  const f = await fixture(t), monitor = f.service.workspaceMonitor;
  const a = await f.create(idleProject), b = await f.create(idleProject);
  assert.deepEqual(monitor.current(), { status: 'idle' });
  await activate(f, a, []);
  await activate(f, b);
  const [row] = await assignObjective(f.service, b, ['Iris']);
  const job = f.jobs.get(row.runId);
  f.research.projectWorkerMonitor = (projectId, workerId, runId) => {
    assert.deepEqual([projectId, workerId, runId], [b.projectId, job.workerId, row.runId]);
    return { state: job.monitorState ?? 'active' };
  };
  const read = ticket => monitor.read(ticket.selection, ticket.generation, () => true);
  const ticket = monitor.current();
  assert.equal(read(ticket).projectId, b.projectId);
  await f.service.goal('pause', { projectId: b.projectId }, origin);
  const files = [a,b].map(p => join(f.dataDir,'research/projects',p.projectId,'project.json'));
  const before = await Promise.all(files.map(file => readFile(file)));
  const calls = structuredClone(f.calls);
  const original = f.research.projectWorkerStatus;
  try {
    f.research.projectWorkerStatus = () => assert.fail('must not use a public status path');
    for (const state of ['unknown', 'idle']) {
      job.monitorState = state;
      assert.equal(read(monitor.current()).projectId, a.projectId);
    }
    assert.deepEqual(read(ticket), { status: 'unavailable' });
    assert.deepEqual(f.calls, calls);
    assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before);
  } finally { f.research.projectWorkerStatus = original; }
  await f.service.goal('pause', { projectId: a.projectId }, origin);
  assert.deepEqual(monitor.current(), { status: 'idle' });
});

test('a paused Goal remains live until all its Objective researchers are quiet', async t => {
  const f = await fixture(t), p = await f.create(idleProject);
  const names = ['Iris', 'Sage', 'Rowan'];
  await activate(f, p, names);
  const runs = await assignObjective(f.service, p, names);
  assert.deepEqual(runs.map(row => row.researcher), names);
  const seen = new Set();
  let lastFinished = false;
  f.research.projectWorkerMonitor = (id, workerId, runId) => {
    assert.equal(f.jobs.get(runId).workerId, workerId);
    assert.equal(id, p.projectId);
    seen.add(runId);
    return { state: !lastFinished && runId === runs.at(-1).runId ? 'active' : 'idle' };
  };
  await f.service.goal('pause', { projectId: p.projectId }, origin);
  const current = () => f.service.workspaceDashboard.current(() => true);
  const active = await current();
  assert.equal(active.state, 'active'); assert.equal(active.projectId, p.projectId);
  assert.deepEqual(seen, new Set(runs.map(row => row.runId)));
  lastFinished = true; seen.clear();
  const snapshot = await current();
  assert.equal(snapshot.state, 'snapshot'); assert.equal(snapshot.projectId, p.projectId);
  assert.notEqual(snapshot.generation, active.generation);
  assert.deepEqual(seen, new Set(runs.map(row => row.runId)));
});

test('only exact graceful-round evidence keeps a paused Objective live, never force escalation', async t => {
  const f = await fixture(t), p = await f.create(idleProject), id = { projectId: p.projectId };
  let observation = { state: 'active' };
  f.research.projectWorkerMonitor = () => observation;
  f.research.stopProjectWorker = (id, runId) => f.research.projectWorkerStatus(id, runId);
  await activate(f, p);
  const [{ runId }] = await assignObjective(f.service, p, ['Iris']);
  await f.service.goal('pause', id, origin);
  const current = () => f.service.workspaceDashboard.current(() => true);
  assert.equal((await current()).state, 'active');
  await assert.rejects(f.service.stop(id, p.context), { code: 'PROJECT_OWNER_DENIED' });
  await f.service.stop(id, origin);
  assert.notEqual((await current()).state, 'active', 'stop intent alone is not a running round');
  observation = { state: 'active', gracefulRound: true };
  assert.equal((await current()).state, 'active');
  assert.deepEqual(f.service.workspaceMonitor.current(), { status: 'idle' });
  observation = { state: 'idle', gracefulRound: true, terminal: { runId: 'wrong-run', startedAt: 111, endedAt: 222 } };
  assert.notEqual((await current()).state, 'snapshot');
  observation.terminal.runId = runId;
  const terminal = await current();
  assert.equal(terminal.state, 'snapshot'); assert.notEqual(terminal.endedAt, 222, 'the Goal owns terminal time');
  await f.service.stop({ ...id, force: true }, origin);
  observation = { state: 'active', gracefulRound: true };
  assert.notEqual((await current()).state, 'active', 'force blocks a stale graceful witness');
  assert.deepEqual(f.calls.core, []);
});

test('stopping during admission retires the live reader without certifying an incomplete snapshot', async t => {
  const f = await fixture(t), p = await f.create(idleProject), { projectId } = p;
  await activate(f, p);
  const { objectiveId } = await f.service.invokeObjective('objective', {
    action: 'create', title: 'Concurrent stop', statement: 'Check the claim.',
  }, p.context);
  const dashboard = f.service.workspaceDashboard, guard = () => true;
  f.research.projectWorkerMonitor = (id, worker, run) => ({ state: f.jobs.get(run).state === 'running' ? 'active' : 'idle' });
  const live = await dashboard.current(guard);
  assert.equal(live.state, 'active');
  const gate = f.behavior.startGate = defer(), entered = defer();
  f.behavior.onStart = entered.resolve;
  const starting = f.service.invokeObjective('team', { action: 'assign', researchers: ['Iris'], objectiveId }, p.context);
  const runId = await Promise.race([entered.promise, starting.then(() => assert.fail('missing admission'))]);
  const stopping = f.service.goal('stop', { projectId, force: true }, origin);
  try {
    await t.waitFor(async () => assert.notEqual((await f.service.goal('status', { projectId }, origin)).state, 'active'));
    assert.deepEqual(await dashboard.read(dashboardSelection('/api/overview'), live.generation, guard), { state: 'unavailable' });
    assert.equal(f.calls.core.length, 0);
  } finally { gate.resolve(); }
  const [assignment, stopped] = await Promise.all([starting, stopping]);
  assert.equal(stopped.state, 'stopped');
  assert.deepEqual(assignment.researchers, [{ researcher: 'Iris', state: 'stop-requested', runId }]);
  assert.equal(f.calls.starts.length, 1);
  assert.deepEqual(f.calls.stops.map(row => row.runId), [runId]);
  assert.equal(f.jobs.get(runId).state, 'stopped');
  assert.deepEqual(stopped.workerStopReconciliation.reasons, ['WORKER_STOP_SCOPE_INCOMPLETE']);
  const saved = await dashboard.current(guard);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.projectId, projectId);
  assert.equal(Object.hasOwn(saved, 'endedAt'), false);
  assert.notEqual(saved.generation, live.generation);
  assert.deepEqual(await dashboard.read(dashboardSelection('/api/overview'), live.generation, guard), { state: 'unavailable' });
});

test('a late Objective admission cannot restore an earlier terminal grant or outlive revocation', async t => {
  const f = await fixture(t), project = await f.create(idleProject), id = { projectId: project.projectId };
  const dashboard = f.service.workspaceDashboard, guard = () => true;
  f.research.projectWorkerMonitor = (id, worker, run) => ({ state: f.jobs.get(run).state === 'running' ? 'active' : 'idle' });
  await activate(f, project);
  const [firstRun] = await assignObjective(f.service, project, ['Iris']);
  Object.assign(f.jobs.get(firstRun.runId), { state: 'finished', coordinatorActive: false });
  await f.service.goal('pause', id, origin);
  const first = await dashboard.current(guard);
  assert.equal(first.state, 'snapshot'); assert.equal(first.projectId, project.projectId);
  assert.equal(typeof first.generation, 'string');
  await f.service.goal('resume', id, origin);
  const gate = f.behavior.startGate = defer(), entered = defer();
  f.behavior.onAdmission = () => entered.resolve();
  const starting = assignObjective(f.service, project, ['Iris']);
  const stale = generation => dashboard.read(dashboardSelection('/api/overview'), generation, guard);
  await Promise.race([entered.promise, starting.then(() => assert.fail('missing admission'))]);
  try {
    assert.deepEqual(await stale(first.generation), { state: 'unavailable' });
    await f.service.dashboardUnfollow(id, origin);
  } finally { gate.resolve(); }
  const [secondRun] = await starting;
  assert.notEqual(firstRun.runId, secondRun.runId);
  assert.deepEqual(await dashboard.current(guard), { state: 'unavailable' });
  await f.service.dashboardFollow(id, origin);
  await f.service.goal('stop', { ...id, force: true }, origin);
  const second = await dashboard.current(guard);
  assert.equal(second.state, 'snapshot'); assert.notEqual(second.generation, first.generation);
  await f.service.dashboardUnfollow(id, origin);
  assert.deepEqual(await stale(second.generation), { state: 'unavailable' });
  assert.deepEqual(f.calls.core, []);
  await f.service.dispose(); await f.open();
  const { prepared } = observeDashboardHistory(f);
  assert.deepEqual(await f.service.workspaceDashboard.current(guard), { state: 'unavailable' });
  assert.equal((await f.service.goal('status', id, origin)).state, 'stopped');
  assert.equal(prepared.size, 0);
  const refs = [firstRun, secondRun].map(({ runId }) => ({ runId, workerId: f.jobs.get(runId).workerId }));
  await f.research.prepareProjectHistory(project.projectId, refs, guard);
  assert.deepEqual(await f.service.workspaceDashboard.current(guard), { state: 'idle' });
  assert.deepEqual(await f.service.workspaceDashboard.read(dashboardSelection('/api/overview'), second.generation, guard), { state: 'unavailable' });
});

test('ProjectService carries a creator Goal grant across only its confirmed matching terminal generation', async t => {
  const f = await fixture(t, { coreCall: proofCore }), project = await f.create(idleProject), guard = () => true;
  const dashboard = f.service.workspaceDashboard;
  const id = project.projectId;
  await activate(f, project, []);
  await t.waitFor(async () => {
    const status = await f.service.goal('status', { projectId: id }, origin);
    assert.equal(status.sendInFlight, false);
    assert.equal(status.lastSend?.state, 'accepted');
  }, { interval: 5 });
  const before = Date.now();
  await completeDashboardGoal(f, project);
  const after = Date.now(), snapshot = await dashboard.current(guard);
  assert.equal(snapshot.state,'snapshot');
  assert.equal(snapshot.projectId,id);
  assert.ok(snapshot.endedAt >= before && snapshot.endedAt <= after);
  assert.deepEqual(f.service.workspaceMonitor.current(),{ status:'idle' });
});

test('Goal lifecycle auto-follows on active, keeps snapshot on pause/stop, persists across restart, and respects explicit unfollow', async t => {
  const f = await fixture(t), project = await f.create(idleProject), guard = () => true;
  const id = project.projectId;
  const settle = () => t.waitFor(async () => {
    const status = await f.service.goal('status', { projectId: id }, origin);
    assert.equal(status.sendInFlight, false);
    assert.equal(status.lastSend?.state, 'accepted');
  }, { interval: 5 });
  // 1. Goal start automatically activates dashboard tracking (no manual dashboard_follow needed).
  await activate(f, project, []);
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
  const { prepared } = observeDashboardHistory(f);
  const restored = await f.service.workspaceDashboard.current(guard);
  assert.ok(['snapshot', 'saved'].includes(restored.state), `expected snapshot or saved after restart, got ${restored.state}`);
  assert.equal(restored.projectId, id);

  // 6. Explicit dashboard_unfollow withdraws it and stays withdrawn across restart.
  await f.service.dashboardUnfollow({ projectId: id }, origin);
  assert.equal((await f.service.workspaceDashboard.current(guard)).state, 'idle');
  await f.service.dispose();
  prepared.clear();
  await f.open();
  assert.deepEqual(await f.service.workspaceDashboard.current(guard), { state: 'unavailable' });
  assert.equal(prepared.size, 0);
  assert.equal((await f.service.goal('status', { projectId: id }, origin)).state, 'stopped');
  assert.deepEqual(await f.service.workspaceDashboard.current(guard), { state: 'idle' });
});

test('dashboard tracking survives pruned Host setup tasks, moved main session paths, and unrelated damaged project records', async t => {
  const f = await fixture(t), project = await f.create(idleProject), guard = () => true;
  const [run] = await seedDashboardHistory(f, { Iris: project });
  await f.service.dashboardFollow({ projectId:project.projectId }, origin);

  // Add an unrelated damaged project directory and reopen.
  const brokenDir = join(f.dataDir, 'research/projects/project-damaged-other');
  await mkdir(brokenDir, { recursive: true });
  await writeFile(join(brokenDir, 'project.json'), '{not-valid-json');
  await f.service.dispose();

  // Simulate Host pruning the completed setup task (returns null / NOT_FOUND) and moving main sessionPath.
  const mainPath = project.main.sessionPath;
  const mainEntry = f.host.get(mainPath);
  const movedPath = mainPath.replace(/\.jsonl$/, '-moved.jsonl');
  f.host.delete(mainPath);
  f.host.set(movedPath, { ...mainEntry, path: movedPath });

  const origGetTask = f.sdk.tasks.get;
  f.sdk.tasks.get = async id => id === project.queued.taskId ? null : origGetTask(id);
  try {
    await f.open();
    const { prepared } = observeDashboardHistory(f);
    const saved = await f.service.workspaceDashboard.current(guard);
    assert.deepEqual([...prepared], [project.projectId]);
    assert.equal(saved.state, 'saved');
    assert.equal(saved.projectId, project.projectId);

    // Also test NOT_FOUND rejection on tasks.get while starting a new active worker.
    f.sdk.tasks.get = async id => {
      if (id === project.queued.taskId) throw Object.assign(new Error('Task pruned'), { code: 'NOT_FOUND' });
      return origGetTask(id);
    };
    const context = { ...project.context, sessionPath: movedPath };
    await f.service.invokeObjective('objective', { action: 'create', title: 'Moved Main', statement: 'Check the moved session.' }, context);
    await f.service.goal('start', { projectId: project.projectId, authorized: true }, origin);
    const [next] = await assignObjective(f.service, { context }, ['Iris']);
    const active = await f.service.workspaceDashboard.current(guard);
    assert.equal(active.state, 'active');
    assert.equal(active.projectId, project.projectId);
    assert.notEqual(run.runId, next.runId);
  } finally {
    f.sdk.tasks.get = origGetTask;
  }
});
