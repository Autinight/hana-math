import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { directorAccess } from './helpers/dashboard-objective.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { CORE_CALLS_MAX_BYTES, createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import { createWorkspaceDashboard, workspaceProjectBusy } from '../packages/hana-math/dashboard-monitor-transport.mjs';
import { dashboardSelection } from '../packages/hana-math/dashboard-request.mjs';
import { createWorkspaceMonitor } from '../packages/hana-math/ui/dashboard/workspace-monitor.mjs';
import { liveChannels } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';

const prefix = '/workspace-monitor';
const header = 'x-hana-math-monitor-generation';
const sha = bytes => createHash('sha256').update(bytes).digest();
const expected = { state: 'unavailable' };
const allowed = () => true;

// Only the local App surface stamp and HTTP dispatch are synthetic.
function mount(dashboard) {
  const handlers = new Map();
  registerWorkspaceDashboardRoutes({ get: (path, handler) => handlers.set(path, handler) }, dashboard);
  const stamp = { appId: 'hana-math', agentId: null, document: null, principal: {
    kind: 'app', appId: 'hana-math', credentialKind: 'app_surface_session', connectionKind: 'local', credentialId: 'synthetic',
  } };
  const fetch = (path, options) => {
    const raw = new Request('http://fixture.invalid' + path, options);
    return handlers.get(new URL(raw.url).pathname)({ req: { raw }, get: key => key === 'appRequestContext' && stamp });
  };
  const get = (route, generation, signal) => fetch(prefix + route, { signal, headers: { [header]: generation } });
  return { fetch, get, current: async () => (await fetch(prefix + '/current')).json() };
}

async function checkRefusal(response, status, body = expected) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), body);
}

async function until(predicate, label = 'observation') {
  const end = performance.now() + 3000;
  while (performance.now() < end) { if (predicate()) return; await delay(2); }
  assert.fail(`monitor fixture did not settle: ${label}`);
}

// Actual App managed transport, Project and authorization code; the fixture
// publishes a deterministic Core reply using synthetic Host runtime receipts.
// Neither Python nor a real Host, model or project storage is used.
async function projectFixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-monitor-package-')));
  for (const [file, contents] of Object.entries({
    'dependencies/python/bin/python3': 'fixture is never executed',
    'dependencies/runtime.json': JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3' }),
    'runtime/research_entry.py': '# unused', 'runtime/research_read_frame.py': '# unused',
    'engine/src/hana_math_engine/research.py': '# unused',
  })) {
    const target = path.join(root, file); await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents, { mode: 0o700 });
  }
  let appCore, heldStart;
  const f = await fixture(t, { directorAccess, createCore: options => appCore.createCore(options) });
  appCore = createAppResearchCore(f.sdk, { packageRoot: root });
  t.after(async () => { await appCore.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const starts = [], runtimeReceipts = new Map();
  f.sdk.runtime = {
    async start(input) {
      assert.equal(input.network, 'none'); assert.equal(input.profile, 'scoped');
      assert.equal(input.args[3], path.join(root, 'runtime/research_read_frame.py'));
      assert.equal(f.tasks.get(input.taskId)?.scope, 'app');
      const file = name => path.join(input.cwd, name + '.frame');
      const state = await fs.readFile(file('state'));
      assert.equal(state[8], 1);
      const length = state.readUInt32BE(33);
      const request = JSON.parse((await fs.readFile(file('request'))).subarray(0, length));
      const { projectId } = request.context;
      assert.equal(request.context.role, 'main');
      assert.equal(request.requestId, input.args[5]);
      starts.push({ projectId, operation: request.operation, args: request.arguments });
      const gate = heldStart; heldStart = undefined; if (gate) { gate.started.resolve(); await gate.release.promise; }
      const counts = Object.fromEntries(liveChannels.map(kind => [kind, kind === 'verification' ? 1 : 0]));
      let result;
      const { view, kind } = request.arguments;
      if (request.operation === 'dashboard_factgraph') result = { projectId, asOf: 'a'.repeat(64),
        graph: { nodes: [{ id: '1'.repeat(16), statement: 'Synthetic fact', proof: `Proof for ${projectId}` }], edges: [], max_depth: 0 } };
      else {
        assert.equal(request.operation, 'dashboard_memory');
        const data = view === 'overview' ? { project: projectId, facts: 1, facts_with_predecessors: 0, updated_at: 1, facts_by_author: {}, channel_counts: counts, verdicts: {} }
          : view === 'channels' ? { channels: liveChannels.map(kind => ({ kind, count: counts[kind], role: 'fixture' })) }
          : { kind, count: 1, entries: [{ claim: `Shared ${kind} for ${projectId}` }] };
        result = { projectId, data };
      }
      const body = Buffer.from(JSON.stringify({ schemaVersion: 1, requestId: request.requestId, ok: true, result }));
      const resultFrame = Buffer.alloc(1 << 20); body.copy(resultFrame);
      state[8] = 3; state.writeUInt32BE(body.length, 33); sha(body).copy(state, 37); sha(state.subarray(0, 69)).copy(state, 69);
      await fs.writeFile(file('result'), resultFrame); await fs.writeFile(file('state'), state);
      const receipt = { runtimeId: request.requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
      runtimeReceipts.set(request.requestId, receipt); return receipt;
    },
    async get(runtimeId) { return runtimeReceipts.get(runtimeId); },
    watch() { assert.fail('no watch with exited fixture'); }, stop() { assert.fail('no stop with exited fixture'); },
  };
  const input = { problem: 'Synthetic dashboard fixture', researchers: [], capacity: 1 };
  const a = await f.create(input), b = await f.create(input);
  await assert.rejects(f.service.authorizeDashboardView({ projectId: a.projectId }, a.context), { code: 'PROJECT_OWNER_DENIED' });
  return { f, a, b, starts,
    holdStart() { heldStart = { started: defer(), release: defer() }; const gate = heldStart; t.after(() => gate.release.resolve()); return gate; },
  };
}

// Control grant lifetime independently of Project selection at the FIFO and cleanup gates.
function controlledDashboard(f) {
  const grants = new Map();
  const dashboard = createWorkspaceDashboard({ workspaceMonitor: f.service.workspaceMonitor, lookupReader: id => grants.get(id) });
  return { ...mount(dashboard),
    async grant({ projectId }) {
      const read = await f.service.authorizeDashboardView({ projectId }, origin);
      grants.set(projectId, { projectId, read });
    },
    revoke: project => grants.delete(project.projectId),
  };
}

const managed = { skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 15_000 };
const overview = dashboardSelection('/api/overview');
const projectId = 'project-fixture';
function selectedMonitor() {
  const ticket = { status: 'selected', selection: {}, generation: Symbol() };
  return { current: () => ticket, read: () => ({ status: 'ok', lifecycle: 'active', projectId }) };
}

test('selection needs a matching synchronous grant, guard and current generation', async () => {
  const workspaceMonitor = selectedMonitor();
  let calls = 0;
  const reader = { projectId, read() { calls++; return { project: projectId }; } };
  let grant = reader;
  const dashboard = createWorkspaceDashboard({ workspaceMonitor, lookupReader: () => grant });
  assert.deepEqual(createWorkspaceDashboard({ workspaceMonitor }).current(allowed), expected);
  for (const guard of [undefined, () => false, async () => true]) {
    const { generation } = dashboard.current(allowed);
    assert.equal(typeof generation, 'string');
    assert.deepEqual(await dashboard.read(overview, generation, guard), expected);
    assert.deepEqual(dashboard.current(guard), expected);
  }
  const { generation } = dashboard.current(allowed);
  assert.deepEqual(await dashboard.read({ view: 'overview' }, generation, allowed), expected);
  for (grant of [undefined, Promise.resolve(reader), { ...reader, projectId: 'other' }]) {
    assert.deepEqual(await dashboard.read(overview, generation, allowed), expected);
    assert.deepEqual(dashboard.current(allowed), expected);
  }
  grant = { ...reader };
  const refreshed = dashboard.current(allowed);
  assert.notEqual(refreshed.generation, generation);
  assert.deepEqual(await dashboard.read(overview, generation, allowed), expected);
  assert.equal(calls, 0);
  assert.deepEqual(await dashboard.read(overview, refreshed.generation, allowed), { project: projectId });
  assert.equal(calls, 1);
});

test('only genuine busy from a still-authorized reader survives; copied errors and late notices stay generic', async () => {
  let failure = workspaceProjectBusy, pause, calls = 0;
  let grant = { projectId, async read() { calls++; if (pause) await pause.promise; throw failure; } };
  const dashboard = createWorkspaceDashboard({ workspaceMonitor: selectedMonitor(), lookupReader: () => grant });
  const { generation } = dashboard.current(allowed);
  const read = () => dashboard.read(overview, generation, allowed);
  assert.equal(await read(), workspaceProjectBusy);
  failure = { ...workspaceProjectBusy };
  assert.deepEqual(await read(), expected);
  failure = Object.assign(new Error('synthetic lookalike'), { code: 'RESEARCH_RUNTIME_CAPACITY', reason: 'byte-limit' });
  assert.deepEqual(await read(), expected);
  failure = workspaceProjectBusy;
  pause = defer();
  const late = read();
  assert.equal(calls, 4);
  grant = null;
  pause.resolve();
  assert.deepEqual(await late, expected);
});

test('managed IPC byte refusal is scoped to the current grant and never launches Core', managed, async t => {
  const g = await projectFixture(t), dashboard = controlledDashboard(g.f);
  await dashboard.grant(g.a);
  assert.deepEqual(await dashboard.current(), expected, 'an older project grant cannot authorize the winner');
  await dashboard.grant(g.b);
  const { generation } = await dashboard.current();
  assert.equal(typeof generation, 'string');
  const retained = path.join(g.f.dataDir, 'research/core-calls/retained-fixture');
  const file = path.join(retained, 'synthetic-private-name');
  await fs.mkdir(retained, { recursive: true });
  await fs.writeFile(file, '');
  await fs.truncate(file, CORE_CALLS_MAX_BYTES + 1); // Sparse, no payload read or Python launch.
  const body = { state: 'unavailable', reason: 'ipc_capacity', resource: 'bytes' };
  const send = gen => dashboard.get('/api/overview', gen);
  await checkRefusal(await send(generation), 409, body);
  await checkRefusal(await send('stale-generation'), 409);

  const projectDashboard = g.f.service.workspaceDashboard;
  const base = await projectDashboard.current(allowed);
  assert.equal(base.projectId, g.b.projectId);
  const scoped = await projectDashboard.select(g.a.projectId, allowed);
  assert.equal(scoped.projectId, g.a.projectId);
  assert.deepEqual(await projectDashboard.read(overview, scoped.generation, allowed), body);

  const entered = defer(), release = defer(), fail = g.f.sdk.tasks.fail;
  t.after(() => release.resolve());
  g.f.sdk.tasks.fail = async (...args) => { entered.resolve(); await release.promise; return fail(...args); };
  const late = send(generation);
  try {
    await Promise.race([entered.promise, late.then(() => assert.fail('expected Core task failure before route delivery'))]);
    dashboard.revoke(g.b);
  } finally { release.resolve(); }
  await checkRefusal(await late, 409);
  g.f.sdk.tasks.fail = fail;
  await dashboard.grant(g.b);
  const refreshed = await dashboard.current();
  assert.equal(typeof refreshed.generation, 'string');
  assert.notEqual(refreshed.generation, generation);
  await fs.truncate(file, 0);
  await fs.symlink(file, path.join(retained, 'unsafe-fixture'));
  await checkRefusal(await send(refreshed.generation), 409);
  assert.deepEqual(g.starts, []);
});

test('workspace UI reads the selected Project through registered routes and settles managed Core tasks', managed, async t => {
  const g = await projectFixture(t);
  const { fetch, get } = mount(g.f.service.workspaceDashboard);
  const visibility = Object.assign(new EventTarget(), { hidden: false }), lifecycle = new EventTarget();
  let visible, status, renders = 0;
  const controller = createWorkspaceMonitor({ ready() {}, fetch }, {
    clear() { visible = null; }, render(value) { renders++; visible = value; }, status(value) { status = value.state; },
  }, { visibility, lifecycle });
  t.after(() => controller.dispose());
  await until(() => status === 'active', 'first settled overview');
  assert.equal(renders, 1);
  assert.equal(visible.scope.projectId, g.b.projectId);
  assert.equal(visible.data.project, g.b.projectId);
  const initial = visible.data.collaboration.objectives;
  assert.deepEqual(initial.map(row => row.title), ['Free Exploration']);
  controller.select('graph'); await until(() => visible?.tab === 'graph');
  assert.equal(visible.data.nodes[0].statement, 'Synthetic fact');
  assert.equal(visible.data.nodes[0].proof, `Proof for ${g.b.projectId}`);
  const { objectiveId } = await g.f.service.invokeObjective('objective', {
    action: 'create', title: 'Base step', statement: 'Prove the base case.',
  }, g.b.context);
  controller.select('memory'); await until(() => visible?.tab === 'overview');
  const objectives = visible.data.collaboration.objectives.map(row => [row.title, row.objectiveId]);
  assert.deepEqual(objectives.sort(), [['Base step', objectiveId], ['Free Exploration', initial[0].objectiveId]]);
  const { generation } = visible.scope;
  const channels = await get('/api/channels', generation);
  assert.equal(channels.status, 200);
  assert.deepEqual((await channels.json()).channels.map(c => c.kind), liveChannels);
  const packet = await get('/api/channel/verification', generation);
  assert.equal(packet.status, 200);
  assert.equal((await packet.json()).entries[0].claim, `Shared verification for ${g.b.projectId}`);
  assert.deepEqual(g.starts.map(r => [r.operation, r.args]), [
    ['dashboard_memory',{view:'overview'}], ['dashboard_factgraph',{}], ['dashboard_memory',{view:'overview'}],
    ['dashboard_memory',{view:'channels'}], ['dashboard_memory',{view:'channel',kind:'verification'}],
  ]);
  assert.ok(g.starts.every(row => row.projectId === g.b.projectId));
  const completed = [...g.f.tasks.values()].filter(task => task.metadata?.operation?.startsWith('dashboard_'));
  assert.equal(completed.length, 5);
  assert.ok(completed.every(task => task.status === 'completed' && task.result?.coreOutcome === 'succeeded'));
  await checkRefusal(await get('/api/overview?projectId=' + g.a.projectId, generation), 400);
  assert.equal(g.starts.length, 5);
});

test('Project recycles managed dashboard tasks but cannot deliver after revocation during the RPC', managed, async t => {
  const g = await projectFixture(t), entered = defer(), release = defer(), recycled = [];
  const projectId = g.a.projectId, baseline = g.f.tasks.size;
  t.after(() => release.resolve());
  g.f.sdk.tasks.recycle = async (taskId, options) => {
    assert.equal(options, undefined);
    const task = g.f.tasks.get(taskId), { operation, controlId } = task.metadata;
    assert.equal(task.status, 'completed');
    const row = JSON.parse(await fs.readFile(path.join(g.f.dataDir, 'research/projects', projectId, 'core', controlId + '.json')));
    assert.partialDeepStrictEqual(row, { taskId, phase: 'finished', pending: false, settlement: { confirmed: true }, cleanup: { confirmed: true }, outcome: { state: 'succeeded' } });
    if (operation === 'dashboard_factgraph') { entered.resolve(); await release.promise; }
    assert.equal(g.f.tasks.delete(taskId), true); recycled.push(operation);
    return { ok: true };
  };
  const read = await g.f.service.authorizeDashboardView({ projectId }, origin);
  assert.equal((await read({ view: 'overview' }, () => true)).project, projectId);
  assert.deepEqual(recycled, ['dashboard_memory']);
  let allowed = true;
  const pending = read({ view: 'factgraph' }, () => allowed);
  const denied = assert.rejects(pending, { code: 'PROJECT_DASHBOARD_VIEW_DENIED' });
  try { await Promise.race([entered.promise, denied.then(() => assert.fail('view settled before the recycle RPC'))]); allowed = false; }
  finally { release.resolve(); }
  await denied;
  assert.deepEqual(recycled, ['dashboard_memory', 'dashboard_factgraph']);
  assert.equal(g.f.tasks.size, baseline);
});

test('FIFO revocation prevents launch; project switch and abort suppress in-flight results', managed, async t => {
  const g = await projectFixture(t), dashboard = controlledDashboard(g.f);
  await dashboard.grant(g.a);
  await dashboard.grant(g.b);
  const old = await dashboard.current();
  const getTask = g.f.sdk.tasks.get, entered = defer(), release = defer(); let reads = 0;
  t.after(() => release.resolve());
  g.f.sdk.tasks.get = async id => {
    if (id === g.b.queued.taskId && ++reads === 2) { entered.resolve(); await release.promise; }
    return getTask(id);
  };
  const queued = dashboard.get('/api/overview', old.generation);
  await entered.promise;
  dashboard.revoke(g.b); release.resolve();
  await checkRefusal(await queued, 409);
  assert.deepEqual(g.starts, []);
  g.f.sdk.tasks.get = getTask;
  await dashboard.grant(g.b);
  const refreshed = await dashboard.current();
  assert.notEqual(refreshed.generation, old.generation);
  const held = g.holdStart(), packet = dashboard.get('/api/factgraph', refreshed.generation);
  await held.started.promise;
  await g.f.service.goal('pause', { projectId: g.b.projectId }, origin);
  const next = await dashboard.current();
  assert.equal(next.projectId, g.a.projectId);
  held.release.resolve();
  await checkRefusal(await packet, 409);
  await checkRefusal(await dashboard.get('/api/factgraph', refreshed.generation), 409);
  const controller = new AbortController(), pendingGate = g.holdStart();
  const pending = dashboard.get('/api/overview', next.generation, controller.signal);
  await pendingGate.started.promise;
  controller.abort(); pendingGate.release.resolve();
  await checkRefusal(await pending, 403);
  assert.deepEqual(g.starts.map(row => row.projectId), [g.b.projectId, g.a.projectId]);
});
