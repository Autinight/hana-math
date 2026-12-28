import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { directorAccess, assignObjective, authorizeTeam } from './helpers/dashboard-objective.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { runSettlementState } from '../packages/hana-math/worker-stop-reconciliation.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { liveChannels } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';

const options = { skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 20_000 };
const prefix = '/workspace-monitor', generationHeader = 'x-hana-math-monitor-generation';
const unavailable = { state:'unavailable' };
// These scenarios drive workers or explicitly start the Goal after setup.
const idleProject = { problem: 'Synthetic dashboard fixture', startGoal: false };
const sha = bytes => createHash('sha256').update(bytes).digest();
const stamp = Object.freeze({ appId:'hana-math', agentId:null, document:null,
  principal:Object.freeze({ kind:'app', appId:'hana-math', credentialKind:'app_surface_session', connectionKind:'local', credentialId:'synthetic-surface' }) });

async function until(observe) {
  const end = performance.now() + 3200;
  while (performance.now() < end) { const result = await observe(); if (result) return result; await sleep(3); }
  assert.fail('fixture observation did not settle');
}

async function setup(t, behavior = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'math-workspace-grant-package-')));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  for (const [file, text] of Object.entries({
    'dependencies/python/bin/python3':'Fixture, never executed',
    'dependencies/runtime.json':JSON.stringify({ schemaVersion:1, platform:'darwin', arch:'arm64', pythonVersion:'3.12.14', executable:'dependencies/python/bin/python3' }),
    'runtime/research_entry.py':'# unused', 'runtime/research_read_frame.py':'# unused', 'engine/src/hana_math_engine/research.py':'# unused',
  })) {
    const dest = path.join(root,file); await fs.mkdir(path.dirname(dest),{recursive:true}); await fs.writeFile(dest,text,{mode:0o700});
  }
  let core, hold;
  const f = await fixture(t,{ directorAccess, recoveryIdle: true, ...behavior, createCore:options => core.createCore(options) });
  core = createAppResearchCore(f.sdk,{ packageRoot:root });
  t.after(() => core.dispose());
  const starts = [], receipts = new Map();
  f.sdk.runtime = { async start(input) {
    assert.equal(input.profile,'scoped'); assert.equal(input.network,'none');
    assert.equal(input.args[3],path.join(root,'runtime/research_read_frame.py'));
    assert.equal(f.tasks.get(input.taskId)?.scope,'app');
    const file = key => path.join(input.cwd,key+'.frame');
    const state = await fs.readFile(file('state'));
    assert.equal(state[8],1);
    const request = JSON.parse((await fs.readFile(file('request'))).subarray(0,state.readUInt32BE(33)));
    const { projectId } = request.context;
    assert.equal(request.requestId,input.args[5]); assert.equal(request.context.role,'main');
    starts.push({ projectId, operation:request.operation, selection:request.arguments });
    if (hold) { const gate = hold; hold = null; gate.started.resolve(); await gate.release.promise; }
    let result;
    if (request.operation === 'dashboard_factgraph') result = { projectId, asOf:'d'.repeat(64),
      graph:{ nodes:[{ id:'a'.repeat(16), statement:'Fixture statement', proof:`Fixture proof ${projectId}` }], edges:[], max_depth:0 } };
    else {
      assert.equal(request.operation,'dashboard_memory');
      assert.deepEqual(request.arguments,{view:'overview'});
      result = { projectId, data:{ project:projectId, facts:1, facts_with_predecessors:0, facts_by_author:{}, verdicts:{}, updated_at:1,
        channel_counts:Object.fromEntries(liveChannels.map(k=>[k,0])) } };
    }
    const bytes = Buffer.from(JSON.stringify({ schemaVersion:1, requestId:request.requestId, ok:true, result }));
    const frame = Buffer.alloc(1<<20); bytes.copy(frame); state[8] = 3; state.writeUInt32BE(bytes.length,33);
    sha(bytes).copy(state,37); sha(state.subarray(0,69)).copy(state,69);
    await fs.writeFile(file('result'),frame); await fs.writeFile(file('state'),state);
    const receipt = { runtimeId:request.requestId, state:'exited', exitCode:0, runtime:'command', profile:'scoped', network:'none' };
    receipts.set(receipt.runtimeId,receipt); return receipt;
  }, async get(id) { return receipts.get(id); }, watch() { assert.fail('no watch on exited fixture'); }, stop() { assert.fail('no stop on exited fixture'); } };
  f.research.projectWorkerMonitor = (id, worker, run) => {
    const row = f.jobs.get(run); assert.equal(row.projectId,id); assert.equal(row.workerId,worker);
    return { state:row.state === 'running' ? 'active' : 'idle' };
  };
  function mount(service = f.service) {
    const handlers = new Map();
    registerWorkspaceDashboardRoutes({ get(route, handler) { handlers.set(route,handler); } },service.workspaceDashboard);
    return async (route, generation, context = stamp) => {
      const req = new Request('http://fixture.invalid'+prefix+route, { headers:generation ? {[generationHeader]:generation} : undefined });
      return handlers.get(new URL(req.url).pathname)({ req:{raw:req}, get(key) { assert.equal(key,'appRequestContext'); return context; } });
    };
  }
  const settleGoal = project => until(async () => {
    const status = await f.service.goal('status',{projectId:project.projectId},origin);
    return !status.sendInFlight && status.lastSend?.state === 'accepted' && status;
  });
  return { f, mount, starts, settleGoal, hold() { hold = { started:defer(), release:defer() }; const gate = hold; t.after(()=>gate.release.resolve()); return gate; } };
}
const discover = route => route('/current').then(r=>r.json());

test('fresh confirmed creator setup enables only the active project; canceled settlement does not', options, async t => {
  const g = await setup(t), route = g.mount();
  assert.deepEqual(await discover(route),{state:'idle'});
  const fresh = await g.f.create(idleProject);
  await until(async () => (await discover(route)).state === 'idle');
  assert.equal(g.starts.length,0);
  await authorizeTeam(g.f, fresh);
  await g.f.service.goal('start', { projectId: fresh.projectId, authorized: true }, origin);
  const first = await until(async () => { const s = await discover(route); return s.state === 'active' && s; });
  assert.equal(first.projectId,fresh.projectId);
  const wrong = { ...stamp, principal:{ ...stamp.principal, connectionKind:'relay' } };
  assert.equal((await route('/api/overview',first.generation,wrong)).status,403);
  assert.equal(g.starts.length,0);
  const packet = await route('/api/factgraph',first.generation);
  assert.equal(packet.status,200); assert.equal((await packet.json()).nodes[0].proof,`Fixture proof ${fresh.projectId}`);
  const complete = g.f.sdk.tasks.complete;
  g.f.sdk.tasks.complete = async (id,data) => {
    const result = await complete(id,data);
    if (result.scope !== 'session' || result.handlerKey !== 'math-project-setup') return result;
    g.f.tasks.get(id).status = 'canceled'; return { ...result,status:'canceled' };
  };
  const canceled = await g.f.create({ problem: 'Canceled setup', researchers: [], capacity: 1 });
  assert.equal(g.f.tasks.get(canceled.queued.taskId).status, 'canceled');
  assert.equal((await discover(route)).projectId,fresh.projectId,'a canceled but cleaned setup must not create a grant');
  assert.deepEqual(g.starts.map(row=>row.projectId),[fresh.projectId]);
});

test('a blocked Goal cannot hide a running Worker from its followed dashboard or override unfollow', options, async t => {
  const g = await setup(t), { f } = g, route = g.mount();
  const p = await f.create(idleProject), id = { projectId: p.projectId };
  await authorizeTeam(f, p, ['Iris']);
  const subscribe = t.mock.method(f.sdk.bus, 'subscribe');
  await f.service.goal('start', { ...id, authorized: true }, origin);
  await g.settleGoal(p);
  await assignObjective(f.service, p, ['Iris']);
  assert.equal((await discover(route)).state, 'active');
  const [onMain] = subscribe.mock.calls[0].arguments;
  onMain({ type: 'turn_end', aborted: true }, p.main.sessionPath);
  await until(async () => (await f.service.goal('status', id, origin)).state === 'blocked');
  const live = await discover(route);
  assert.partialDeepStrictEqual(live, { ...id, state: 'active' });
  assert.equal((await route('/api/overview', live.generation)).status, 200);
  await f.service.dashboardUnfollow(id, origin);
  assert.notEqual((await discover(route)).projectId, p.projectId);
  assert.equal((await route('/api/overview', live.generation)).status, 409);
});

test('reopened idle records do not backfill; creator Goal start/resume track live, and a switched route cannot deliver late data', options, async t => {
  const g = await setup(t);
  const historical = await g.f.create(idleProject);
  await authorizeTeam(g.f, historical);
  await g.f.service.dispose(); await g.f.open(); // Same synthetic data root, new process-local grant registry.
  const route = g.mount();
  assert.deepEqual(await discover(route),{state:'idle'});
  const fresh = await g.f.create({ problem: 'Active project', researchers: [], capacity: 1 });
  const initial = await discover(route); assert.equal(initial.projectId,fresh.projectId);
  const id = historical.projectId;
  await assert.rejects(g.f.service.goal('start',{projectId:id,authorized:true},historical.context),{code:'MAIN_CONTROL_FORBIDDEN'});
  assert.equal((await discover(route)).projectId,fresh.projectId);
  await g.f.service.goal('start',{projectId:id,authorized:true},origin); await g.settleGoal(historical);
  const first = await discover(route); assert.equal(first.projectId,id); assert.notEqual(first.generation,initial.generation);
  assert.equal((await route('/api/overview',initial.generation)).status,409); assert.equal(g.starts.length,0);
  const gate = g.hold(), pending = route('/api/factgraph',first.generation);
  await gate.started.promise;
  await g.f.service.goal('pause',{projectId:id},origin);
  const second = await discover(route); assert.equal(second.projectId,fresh.projectId); assert.notEqual(second.generation,first.generation);
  gate.release.resolve(); const old = await pending;
  assert.equal(old.status,409); assert.deepEqual(await old.json(),unavailable);
  const freshResponse = await route('/api/overview',second.generation);
  assert.equal(freshResponse.status,200); assert.equal((await freshResponse.json()).project,fresh.projectId);
  await g.f.service.goal('resume',{projectId:id},origin); await g.settleGoal(historical);
  const third = await discover(route); assert.equal(third.projectId,id); assert.notEqual(third.generation,first.generation);
  assert.equal((await route('/api/factgraph',first.generation)).status,409);
  const current = await route('/api/factgraph',third.generation); assert.equal(current.status,200);
  assert.equal((await current.json()).nodes[0].proof,`Fixture proof ${id}`);
  await g.f.service.goal('stop',{projectId:id},origin);
  assert.equal((await discover(route)).projectId,fresh.projectId);
  assert.equal((await route('/api/factgraph',third.generation)).status,409);
  assert.deepEqual(g.starts.map(row=>row.projectId),[id,fresh.projectId,id]);
  const stop = g.f.service;
  await stop.dispose();
  assert.deepEqual(await discover(route),unavailable);
});

test('Main handoff carries valid Σ consent into a fresh reader, never a revoked or corrupt binding', options, async t => {
  const g = await setup(t), { f } = g, route = g.mount();
  const p = await f.create(idleProject), id = { projectId: p.projectId };
  await authorizeTeam(f, p);
  const file = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  const disk = async () => JSON.parse(await fs.readFile(file));
  const replace = async () => {
    await f.service.goal('resume', { ...id, newMain: true }, origin);
    assert.equal((await g.settleGoal(p)).mainHandoff.state, 'aligned');
  };
  await f.service.goal('start', { ...id, authorized: true }, origin); await g.settleGoal(p);
  const before = await discover(route), policy = (await disk()).workspaceFollow;
  assert.partialDeepStrictEqual(before, { ...id, state: 'active' });
  const oldReader = await f.service.authorizeDashboardView(id, origin);
  await replace();
  const next = await discover(route), migrated = (await disk()).workspaceFollow;
  assert.partialDeepStrictEqual(next, { ...id, state: 'active' });
  assert.notEqual(next.generation, before.generation);
  assert.notEqual(migrated.binding, policy.binding);
  assert.deepEqual(migrated, { ...policy, binding: migrated.binding });
  await assert.rejects(oldReader({ view: 'overview' }, () => true), { code: 'PROJECT_DASHBOARD_VIEW_CHANGED' });
  assert.equal((await route('/api/overview', before.generation)).status, 409);
  assert.equal((await (await route('/api/overview', next.generation)).json()).project, id.projectId);
  await f.service.dashboardUnfollow(id, origin);
  const revoked = (await disk()).workspaceFollow;
  await replace();
  assert.deepEqual((await disk()).workspaceFollow, revoked);
  assert.equal((await discover(route)).projectId, undefined);
  await f.service.dashboardFollow(id, origin);
  await f.service.goal('pause', id, origin); await f.service.dispose();
  const corrupt = await disk(); corrupt.workspaceFollow.binding = '0'.repeat(64);
  await fs.writeFile(file, JSON.stringify(corrupt)); await f.open();
  await replace();
  assert.deepEqual((await disk()).workspaceFollow, corrupt.workspaceFollow);
  assert.equal((await discover(g.mount())).projectId, undefined);
});

test('reopened active worker auto-tracks unless explicitly unfollowed; unfollow survives another reopen', options, async t => {
  const g = await setup(t), { f } = g;
  const p = await f.create(idleProject), unfollowed = await f.create(idleProject);
  await authorizeTeam(f, p, ['Iris']);
  await authorizeTeam(f, unfollowed, ['Sage']);
  await f.service.dashboardUnfollow({ projectId:unfollowed.projectId }, origin);
  await f.service.dispose(); await f.open();
  let route = g.mount();
  const start = async project => {
    const { projectId } = project;
    const goal = await f.service.goal('status', { projectId }, origin);
    if (goal.managed) await f.service.goal('resume', { projectId }, origin);
    else await f.service.goal('start', { projectId, authorized: true }, origin);
    await g.settleGoal(project);
    const [row] = await assignObjective(f.service, project, [project === p ? 'Iris' : 'Sage']);
    return row;
  };
  const stop = project => f.service.goal('stop', { projectId: project.projectId, force: true }, origin);
  const id = { projectId:p.projectId };
  const old = await start(p);
  assert.partialDeepStrictEqual(await discover(route),{state:'active',projectId:p.projectId});
  assert.equal(g.starts.length,0);
  await assert.rejects(f.service.dashboardFollow(id,p.context));
  await assert.rejects(f.service.dashboardFollow(id,unfollowed.context), { code:'PROJECT_OWNER_DENIED' });
  const before = { runs:f.calls.starts.length, sends:f.calls.sends.length, schedules:f.calls.schedules.length, tasks:f.calls.tasks.length };
  const assistant = { ...origin, sessionPath:'/fixture/different-creator.jsonl' };
  assert.deepEqual(await f.service.dashboardFollow(id,assistant), { ...id, enabled:true });
  await f.service.dashboardFollow(id,origin);
  assert.deepEqual({ runs:f.calls.starts.length, sends:f.calls.sends.length, schedules:f.calls.schedules.length, tasks:f.calls.tasks.length },before);
  const first = await discover(route);
  assert.partialDeepStrictEqual(first,{state:'active',projectId:p.projectId});
  assert.equal((await route('/api/overview',first.generation)).status,200);
  await start(unfollowed);
  const afterOtherStart = await discover(route);
  assert.partialDeepStrictEqual(afterOtherStart,{state:'active',projectId:p.projectId},'an explicitly unfollowed worker cannot displace the tracked active project');
  if (afterOtherStart.generation !== first.generation) assert.equal((await route('/api/overview',first.generation)).status,409);
  const stillFollowed = await route('/api/overview',afterOtherStart.generation);
  assert.equal(stillFollowed.status,200); assert.equal((await stillFollowed.json()).project,p.projectId);
  await stop(unfollowed); await stop(p);
  f.research.projectWorkerReconcile = async ({ projectId, targets, mode, cleanupOnly }, { guard }) => {
    guard();
    assert.equal(projectId, p.projectId);
    assert.equal(mode, 'apply'); assert.equal(cleanupOnly, true);
    const runs = targets.map(({ workerId, runId }) => {
      const view = f.research.projectWorkerDiagnostic(projectId, runId);
      assert.equal(view.workerId, workerId);
      assert.equal(runSettlementState(view), 'settled');
      return { workerId, runId, view, settled: true, status: 'already-settled', persisted: false };
    });
    return { runs };
  };
  await f.service.dispose(); await f.open(); route = g.mount();
  const fresh = await start(p);
  assert.notEqual(fresh.runId,old.runId);
  const renewed = await discover(route);
  assert.partialDeepStrictEqual(renewed,{state:'active',projectId:p.projectId});
  assert.notEqual(renewed.generation,first.generation);
  assert.equal((await route('/api/overview',first.generation)).status,409);
  await assert.rejects(f.service.dashboardUnfollow(id,p.context));
  const gate = g.hold(), pending = route('/api/factgraph',renewed.generation);
  try { await gate.started.promise; await f.service.dashboardUnfollow(id,origin); }
  finally { gate.release.resolve(); }
  const late = await pending;
  assert.equal(late.status,409); assert.deepEqual(await late.json(),unavailable);
  assert.deepEqual(await discover(route),unavailable);
  assert.equal((await f.service.goal('status',id,origin)).state,'active');
  await stop(p);
  await f.service.dispose(); await f.open(); route = g.mount(); await start(p);
  const launches = g.starts.length;
  assert.deepEqual(await discover(route),unavailable);
  const stale = await route('/api/factgraph',renewed.generation);
  assert.equal(stale.status,409); assert.deepEqual(await stale.json(),unavailable);
  assert.equal(g.starts.length,launches);
});

test('private overview tracks stop receipt and holds charged cost until release', options, async t => {
  const { f, mount } = await setup(t, { privatePool: true, recoveryIdle: true });
  const pool = createPrivatePool(f.sdk);
  const operator = { actor: 'operator', guard() {} };
  const person = await pool.saveProfile({ expectedRevision: 0, changes: {
    displayName: '同名', romanName: 'Iris', cost: 2, model: { provider: 'fixture-provider', id: 'fixture-model' },
  } }, operator);
  const { projectId, context } = await f.create(idleProject);
  await f.service.privateProjectSettings('authorize', { projectId, researchers: ['Iris'], capacity: 2, expectedRevision: 0 }, () => {});
  await f.service.goal('start', { projectId, authorized: true }, origin);
  const route = mount();
  const team = async () => {
    const scope = await discover(route);
    assert.equal(scope.projectId, projectId);
    const response = await route('/api/overview', scope.generation);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.doesNotMatch(JSON.stringify(data), /person-|fixture-model|fixture-provider|worker-1|agentId/);
    return data.team;
  };
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Monotonicity', statement: 'Check monotonicity.' }, context);
  assert.equal((await team()).members[0].state, 'idle');
  const preview = await f.service.authorizeDashboardView({ projectId }, origin);
  const document = await preview({ view: 'overview' }, () => true);
  assert.deepEqual(document.team, await team());
  assert.doesNotMatch(JSON.stringify(document), /profileId|person-|fixture-model|fixture-provider|agentId/);
  await f.service.invokeObjective('team', { action: 'assign', researchers: ['Iris'], leader: 'Iris', objectiveId }, context);
  await pool.saveProfile({ profileId: person.profileId, expectedRevision: person.revision, changes: { cost: 1 } }, operator);
  const row = [...f.jobs.values()][0];
  row.verifying = true;
  assert.deepEqual(await team(), { capacity: 2, remaining: 0, members: [
    { displayName: '同名', romanName: 'Iris', cost: 2, state: 'verifying', accepting: true, subgoalId: null, objectiveId, leader: true, status: 'verifying' },
  ] });
  f.research.stopProjectWorker = () => structuredClone(row);
  await f.service.invokeObjective('team', { action: 'withdraw', researcher: 'Iris' }, context);
  assert.equal((await team()).members[0].state, 'requested');
  Object.assign(row, { state: 'stopped', cleanupPending: true, coordinatorActive: false, verifying: false });
  const stopping = await team();
  assert.equal(stopping.members[0].state, 'cleanup');
  assert.equal(stopping.remaining, 0);
  row.cleanupPending = false;
  await f.service.invokeObjective('team', { action: 'status' }, context);
  const completed = await team();
  assert.equal(completed.members[0].state, 'idle');
  assert.equal(completed.members[0].cost, 1);
  assert.equal(completed.remaining, 2);
});
