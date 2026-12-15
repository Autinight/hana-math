import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import { liveChannels } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createWorkspaceSnapshotArchive } from '../packages/hana-math/workspace-snapshot-archive.mjs';

const preparedError = () => Object.assign(new Error('Pi did not apply the complete prepared session tool selection'), {
  code: 'APP_HOST_ERROR', kind: 'host', operation: 'session:set-active-tools',
});
const runtimeError = () => Object.assign(new Error('setSessionActiveTools: session runtime is not loaded'), {
  code: 'APP_HOST_ERROR', kind: 'host', operation: 'session:set-active-tools',
});
const input = { problem: '  Existing fixture problem\r\n', operatorProfile: 'Existing fixture profile', workers: 2 };

async function failedSetup(t, { failReadback = false, deferredOpen = false, projectInput = input } = {}) {
  const behavior = { recoveryIdle: true }, f = await fixture(t, behavior), sets = [];
  const { sessions } = f.sdk;
  const normalSet = sessions.setActiveTools, normalGet = sessions.getToolSelection, normalContext = sessions.context;
  const projectRows = result => {
    for (const row of result.sessions ?? [result.session]) if (row) {
      const count = f.host.get(row.path)?.messageCount;
      row.messageCount = count === null ? undefined : count ?? 0;
    }
    return result;
  };
  const get = sessions.get, list = sessions.list;
  sessions.get = async request => projectRows(await get(request));
  sessions.list = async request => projectRows(await list(request));
  let fail = true, setHook, getHook, contextHook;
  sessions.setActiveTools = async request => {
    sets.push(structuredClone(request));
    if (fail && !failReadback) throw runtimeError();
    return setHook ? setHook(request, normalSet) : normalSet(request);
  };
  sessions.getToolSelection = async request => {
    if (fail && failReadback) throw Object.assign(new Error('private fixture detail'), { code: 'HOST_TOOL_SELECTION_FAILED' });
    if (getHook) return getHook(request, normalGet);
    const receipt = await normalGet(request);
    return { ...receipt, toolNames: receipt.toolNames ?? [] };
  };
  sessions.context = async request => {
    const result = await normalContext(request);
    return contextHook ? contextHook(request, result) : result;
  };
  const p = await f.create(projectInput);
  await f.service.dispose();
  const { projectId } = p, taskId = p.queued.taskId;
  const directory = path.join(f.dataDir, 'research/projects', projectId);
  const file = path.join(directory, 'project.json'), fence = path.join(directory, 'setup-recovery.once');
  const workspace = path.join(f.dataDir, 'context/projects', projectId);
  const disk = async () => JSON.parse(await fs.readFile(file, 'utf8'));
  const original = await disk();
  assert.equal(original.state, 'unconfirmed'); assert.equal(original.main.failurePhase, 'tool-selection');
  assert.equal(original.main.identityConfirmed, true); assert.equal(original.startup.state, 'not-sent');
  assert.equal(original.taskSettlement, 'confirmed'); assert.equal(f.tasks.get(taskId).status, 'failed');
  assert.equal(f.calls.sends.length, 0);
  fail = false; sets.length = 0; behavior.deferHistoricalWork = deferredOpen;
  await f.open();
  return { f, projectId, taskId, file, fence, workspace, disk, original, sets, main: f.host.get(original.main.sessionPath),
    setHook: value => { setHook = value; }, getHook: value => { getHook = value; }, contextHook: value => { contextHook = value; },
    resume: (ctx = origin, service = f.service) => service.resumeSetup({ projectId }, ctx),
    async reopen(change) {
      await f.service.dispose();
      if (change) { const data = await disk(); change(data); await fs.writeFile(file, JSON.stringify(data)); }
      await f.open();
    },
  };
}

async function publicTool(t, f) {
  let tool;
  f.sdk.tools.register = async registration => { if (registration.name === 'math_project') tool = registration; return () => {}; };
  const unavailable = () => assert.fail('unexpected Research execution');
  const service = Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection'].map(key => [key, unavailable]));
  const registration = await registerMathResearch(f.sdk, service, f.service);
  t.after(() => registration.dispose());
  return tool;
}

async function allFiles(base, relative = '') {
  const files = [];
  for (const entry of await fs.readdir(path.join(base, relative), { withFileTypes: true })) {
    const key = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await allFiles(base, key));
    else files.push([key, await fs.readFile(path.join(base, key))]);
  }
  return files;
}

test('registered resume_setup restores only the original seven-worker project/Main and preserves the exact normal kickoff and failed task without approving a Horizons handoff', async t => {
  const projectInput = { ...input, workers: 7, startGoal: true, researchMode: 'focused' };
  const normal = await fixture(t); const healthy = await normal.create(projectInput);
  const h = await failedSetup(t, { failReadback: true, deferredOpen: true, projectInput });
  const { f, projectId, taskId, original } = h;
  const originalTask = structuredClone(f.tasks.get(taskId)), material = await allFiles(h.workspace), originalBytes = await fs.readFile(h.file);
  const tool = await publicTool(t, f);
  const schema = tool.parameters;
  assert.equal(schema.type, 'object'); assert.equal(schema.additionalProperties, false);
  assert.ok(schema.required.includes('action')); assert.ok(schema.properties.action.enum.includes('resume_setup'));
  assert.equal(schema.properties.projectId.type, 'string');
  const run = (args, context = origin) => tool.execute({ action: 'resume_setup', ...args, context });
  for (const bad of [{}, { projectId: 'run-fixture' }, { projectId, workerId: 'worker-1' }, { projectId, problem: 'rewritten' }, { projectId, path: '/fixture/other' }]) {
    const result = await run(bad);
    assert.equal(result.isError, true);
    assert.equal(result.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  const status = await tool.execute({ action: 'status', projectId, context: origin });
  assert.equal(status.details.state, 'unconfirmed');
  await assert.rejects(f.service.setResearchMode({ projectId, researchMode: 'default' }, origin), { code: 'PROJECT_NOT_READY' });
  assert.deepEqual(await fs.readFile(h.file), originalBytes);
  assert.equal(f.calls.sends.length, 0); assert.equal(h.sets.length, 0); await assert.rejects(fs.stat(h.fence), { code: 'ENOENT' });
  assert.equal((await run({ projectId }, { ...origin, sessionPath: original.main.sessionPath })).details.error.code, 'PROJECT_OWNER_DENIED');

  const result = await run({ projectId });
  assert.deepEqual(result.details, { state: 'ready', projectId, mainSessionId: original.main.sessionId, taskId, originalTaskStatus: 'failed', startup: 'accepted', theoremEstablished: false });
  const stripGoal = text => text.replace(/\nActive Goal goal-[^\n]+$/, '');
  assert.equal(f.calls.sends.length, 1);
  assert.equal(f.calls.sends[0].sessionId, original.main.sessionId);
  assert.equal(stripGoal(f.calls.sends[0].text), stripGoal(normal.calls.sends[0].text.replaceAll(healthy.projectId, projectId)));
  assert.match(f.calls.sends[0].text, /\nActive Goal goal-[a-f0-9-]+ \(gen 1\) \| due: control=\d+, audit=\d+\. Create subgoals, assign\/start workers, and acknowledge exact due points via math_goal_main\.$/);
  assert.equal(h.sets.length, 1); assert.equal(h.sets[0].sessionId, original.main.sessionId);
  assert.equal(f.calls.sessions.length, 1); assert.equal(f.calls.tasks.length, 1); assert.equal(f.calls.schedules.length, 2);
  assert.deepEqual(f.calls.starts, []); assert.deepEqual(f.calls.core, []);
  assert.deepEqual(f.tasks.get(taskId), originalTask);
  assert.deepEqual(await allFiles(h.workspace), material);
  const saved = await h.disk();
  assert.deepEqual(saved.setupRecovery.original, { taskStatus: 'failed', error: original.error, main: original.main, startup: original.startup });
  assert.equal(saved.startup.state, 'accepted'); assert.equal(saved.taskSettlement, 'confirmed');
  assert.deepEqual(saved.main.model, original.main.model); assert.equal(saved.main.sessionPath, original.main.sessionPath);
  const current = await f.service.status(projectId, origin);
  assert.equal(current.setupRecovery.originalTaskStatus, 'failed'); assert.equal(current.state, 'ready');
  await assert.rejects(f.service.horizonReceipt(projectId, origin), { code: 'PROJECT_TASK_UNCONFIRMED' });
  assert.deepEqual(current.workers.map(w => w.workerId), Array.from({ length: 7 }, (_, i) => `worker-${i + 1}`));
  assert.equal(Object.hasOwn(saved, 'workspaceFollow'), false);
  assert.deepEqual(JSON.parse(await fs.readFile(h.fence)), { projectId, taskId, sessionId: original.main.sessionId });
  await h.reopen();
  assert.equal((await f.service.status(projectId, origin)).state, 'ready');
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  const follow = await (await publicTool(t, f)).execute({ action: 'dashboard_follow', projectId, context: origin });
  assert.equal(follow.isError, false);
  assert.deepEqual(follow.details, { projectId, enabled: true });
  assert.equal((await h.disk()).workspaceFollow.enabled, true);
  assert.deepEqual(f.tasks.get(taskId), originalTask);
  assert.equal(f.calls.sends.length, 1);
});

test('dashboard follow rejects incomplete recovery, a non-matching fence, or a non-matching live setup task', async t => {
  const fence = async (h, edit) => {
    const record = JSON.parse(await fs.readFile(h.fence));
    await fs.writeFile(h.fence, JSON.stringify({ ...record, ...edit }));
  };
  const cases = [
    ['null recovery is not ordinary setup', h => h.reopen(m => { m.setupRecovery = null; h.f.tasks.get(h.taskId).status = 'completed'; })],
    ['missing recovery error', h => h.reopen(m => { delete m.setupRecovery.error; })],
    ['pending recovery', h => h.reopen(m => { m.setupRecovery.state = 'pending'; })],
    ['pending kickoff', h => h.reopen(m => { m.startup.state = 'pending'; })],
    ['null original', h => h.reopen(m => { m.setupRecovery.original = null; })],
    ['null original Main', h => h.reopen(m => { m.setupRecovery.original.main = null; })],
    ['uncertain original kickoff', h => h.reopen(m => { m.setupRecovery.original.startup.state = 'unknown'; })],
    ['unrelated original failure', h => h.reopen(m => { const old = m.setupRecovery.original.main; old.phase = old.failurePhase = 'model-readback'; })],
    ['missing original settlement', h => h.reopen(m => { delete m.setupRecovery.original.taskStatus; })],
    ['missing fence', h => fs.unlink(h.fence)],
    ['empty fence', h => fs.writeFile(h.fence, '')],
    ['null fence', h => fs.writeFile(h.fence, 'null')],
    ['different fenced project', h => fence(h, { projectId: 'project-other' })],
    ['different fenced task', h => fence(h, { taskId: 'task-other' })],
    ['different fenced Main', h => fence(h, { sessionId: 'main-other' })],
    ['extra fenced field', h => fence(h, { extra: true })],
    ['paused task', h => { h.f.tasks.get(h.taskId).status = 'paused'; }, 'PROJECT_OWNER_DENIED'],
    ['completed task', h => { h.f.tasks.get(h.taskId).status = 'completed'; }, 'PROJECT_OWNER_DENIED'],
    ['wrong task handler', h => { h.f.tasks.get(h.taskId).handlerKey = 'other'; }, 'PROJECT_OWNER_DENIED'],
    ['wrong task creator', h => { h.f.tasks.get(h.taskId).parentSessionId = 'other'; }, 'PROJECT_TASK_UNCONFIRMED'],
    ['App-owned worker invocation', h => { h.f.host.set('/fixture/worker-own.jsonl', { sessionId: 'worker-own', path: '/fixture/worker-own.jsonl', ownerPluginId: 'hana-math', namespace: 'app', visibility: 'plugin_private', lifecycle: 'active' }); }, 'PROJECT_OWNER_DENIED', { ...origin, sessionPath: '/fixture/worker-own.jsonl' }],
    ['different Host Main workspace', h => { h.main.cwd += '/wrong'; }, 'PROJECT_MAIN_DENIED'],
    ['different Host Main role', h => { h.f.agents[0].plugin.roleId = 'worker'; }, 'PROJECT_MAIN_DENIED'],
  ];
  for (const [name, alter, code = 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE', ctx = origin] of cases) await t.test(name, async t => {
    const h = await failedSetup(t);
    await h.resume(); await alter(h);
    await assert.rejects(h.f.service.dashboardFollow({ projectId: h.projectId }, ctx), { code });
    assert.equal(Object.hasOwn(await h.disk(), 'workspaceFollow'), false);
  });
  await t.test('ordinary setup still needs a completed task, even with a matching fence', async t => {
    const f = await fixture(t), { projectId, queued: { taskId }, status: { main } } = await f.create();
    f.tasks.get(taskId).status = 'failed';
    await fs.writeFile(path.join(f.dataDir, 'research/projects', projectId, 'setup-recovery.once'), JSON.stringify({ projectId, taskId, sessionId: main.sessionId }));
    await assert.rejects(f.service.dashboardFollow({ projectId }, origin), { code: 'PROJECT_OWNER_DENIED' });
  });
});

const unavailable = { state: 'unavailable' };
function dashboardRoute(service) {
  const stamp = { appId: 'hana-math', agentId: null, document: null, principal: {
    kind: 'app', appId: 'hana-math', credentialKind: 'app_surface_session', connectionKind: 'local', credentialId: 'fixture',
  } };
  const routes = new Map();
  registerWorkspaceDashboardRoutes({ get: (name, handler) => routes.set(name, handler) }, service.workspaceDashboard);
  return async (suffix = '/current', generation) => {
    const name = `/workspace-monitor${suffix}`;
    const raw = new Request(`http://fixture.invalid${name}`, { headers: generation ? { 'x-hana-math-monitor-generation': generation } : {} });
    const result = await routes.get(name)({ req: { raw }, get(key) { assert.equal(key, 'appRequestContext'); return stamp; } });
    return { status: result.status, body: await result.json() };
  };
}

test('creator Goal start follows a recovered project on the dashboard after a ready Horizons receipt', async t => {
  const h = await failedSetup(t, { projectInput: { ...input, startGoal: false } }), { f, projectId, taskId } = h;
  const originalTask = structuredClone(f.tasks.get(taskId));
  const failed = await f.service.horizonReceipt(projectId, origin);
  assert.partialDeepStrictEqual(failed, { projectId, taskId, state: 'unconfirmed', startGoal: false, startup: { state: 'not-sent' } });
  await h.resume(); await h.reopen();
  const recovered = await h.disk();
  assert.partialDeepStrictEqual(recovered, { state: 'ready', startup: { state: 'skipped' },
    setupRecovery: { state: 'accepted', original: { taskStatus: 'failed' } } });
  assert.equal(f.tasks.get(taskId).status, 'failed');
  assert.deepEqual(await f.service.horizonReceipt(projectId, origin), {
    ...failed, state: 'ready', startup: { state: 'skipped' }, goalState: 'unmanaged',
  });
  assert.deepEqual(await h.disk(), recovered);
  assert.deepEqual(f.tasks.get(taskId), originalTask);
  assert.equal(f.calls.sends.length, 0);
  assert.equal((await f.service.goal('start', { projectId, authorized: true }, origin)).state, 'active');
  const api = dashboardRoute(f.service);
  const current = await api();
  assert.equal(current.status, 200);
  assert.partialDeepStrictEqual(current.body, { state: 'active', projectId });
  assert.deepEqual(await api('/api/overview', 'guessed'), { status: 409, body: unavailable });
  assert.deepEqual(f.calls.factories, []);
});

test('dashboard_follow after resume_setup and Main handoff verifies the original failure and the current binding separately', async t => {
  const h = await failedSetup(t, { projectInput: { ...input, startGoal: false } }), { f, projectId, taskId } = h;
  const id = { projectId };
  const settle = async () => {
    for (let i = 0; i < 200; i++) {
      const status = await f.service.goal('status', id, origin);
      if (!status.sendInFlight && status.send?.state === 'accepted') return;
      await delay(5);
    }
    assert.fail('Main send did not settle');
  };
  await h.resume();
  const historical = (await h.disk()).setupRecovery, fence = await fs.readFile(h.fence, 'utf8');
  await f.service.goal('start', { ...id, authorized: true }, origin); await settle();
  await f.service.dashboardUnfollow(id, origin);
  await f.service.goal('resume', { ...id, newMain: true }, origin); await settle();
  const switched = await h.disk();
  assert.equal(switched.workspaceFollow.enabled, false);
  assert.notEqual(switched.main.sessionId, historical.original.main.sessionId);
  assert.deepEqual(switched.setupRecovery, historical); assert.equal(await fs.readFile(h.fence, 'utf8'), fence);
  h.main.lifecycle = 'archived';
  const follow = await (await publicTool(t, f)).execute({ action: 'dashboard_follow', projectId, context: origin });
  assert.deepEqual(follow.details, { projectId, enabled: true });
  assert.partialDeepStrictEqual((await dashboardRoute(f.service)()).body, { state: 'active', projectId });
  await f.service.goal('resume', { ...id, newMain: true }, origin); await settle();
  assert.partialDeepStrictEqual((await dashboardRoute(f.service)()).body, { state: 'active', projectId });
  await f.service.goal('pause', id, origin);
  await f.service.dashboardUnfollow(id, origin);
  const current = await h.disk(), hostMain = f.host.get(current.main.sessionPath);
  const getModel = f.profiles.getRoleModel;
  f.profiles.getRoleModel = async () => { throw Object.assign(new Error('no model'), { code: 'NO_MODEL' }); };
  await assert.rejects(f.service.goal('resume', { ...id, newMain: true }, origin));
  f.profiles.getRoleModel = getModel;
  const unchanged = await h.disk();
  assert.equal(unchanged.main.sessionId, current.main.sessionId);
  assert.equal(unchanged.mainRebind.candidate.createState, 'not-attempted');
  await h.reopen();
  assert.deepEqual(await f.service.dashboardFollow(id, origin), { projectId, enabled: true });
  await f.service.dashboardUnfollow(id, origin);
  await h.reopen(m => Object.assign(m, current));
  const denied = async code => {
    await assert.rejects(f.service.dashboardFollow(id, origin), { code });
    assert.deepEqual((await h.disk()).workspaceFollow, current.workspaceFollow);
  };
  hostMain.lifecycle = 'archived'; await denied('PROJECT_MAIN_DENIED'); hostMain.lifecycle = 'active';
  f.tasks.get(taskId).status = 'completed'; await denied('PROJECT_OWNER_DENIED'); f.tasks.get(taskId).status = 'failed';
  await fs.writeFile(h.fence, JSON.stringify({ projectId, taskId, sessionId: current.main.sessionId }));
  await denied('PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE'); await fs.writeFile(h.fence, fence);
  for (const alter of [m => { delete m.mainHandoff; }, m => { m.mainHandoff.goalId = 'other'; },
    m => { m.mainRebind.state = 'creating'; }, m => { m.mainRebind.candidate.sessionId = 'other'; },
    m => { m.setupRecovery.original.taskStatus = 'completed'; }]) {
    await h.reopen(m => { Object.assign(m, structuredClone(current)); alter(m); });
    await denied('PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
  }
  f.behavior.deferHistoricalWork = true;
  await h.reopen(m => Object.assign(m, current));
  assert.deepEqual(await f.service.dashboardFollow(id, origin), { projectId, enabled: true });
});

test('a recovered worker is tracked on the dashboard after startGoal:false; archive, generation and revocation survive reopen', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 20000,
}, async t => {
  const h = await failedSetup(t, { projectInput: { ...input, startGoal: false } }), { f, projectId, taskId } = h;
  const originalTask = structuredClone(f.tasks.get(taskId)), main = { callToken: 'fixture-Main', sessionPath: h.original.main.sessionPath };
  await h.resume();
  assert.partialDeepStrictEqual(await f.service.horizonReceipt(projectId, origin), {
    projectId, taskId, state: 'ready', startGoal: false, startup: { state: 'skipped' }, goalState: 'unmanaged',
  });
  await f.service.dispose();
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-recovered-dashboard-package-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries({
    'dependencies/python/bin/python3': 'Fixture, never executed',
    'dependencies/runtime.json': JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3' }),
    'runtime/research_entry.py': '# unused', 'runtime/research_read_frame.py': '# unused', 'engine/src/hana_math_engine/research.py': '# unused',
  })) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, content, { mode: 0o700 });
  }
  const core = createAppResearchCore(f.sdk, { packageRoot: root });
  const receipts = new Map(), reads = [], sha = bytes => createHash('sha256').update(bytes).digest();
  const overview = { project: projectId, facts: 1, facts_with_predecessors: 0, facts_by_author: { fixture: 1 }, verdicts: {}, updated_at: 1,
    channel_counts: Object.fromEntries(liveChannels.map(kind => [kind, 0])) };
  f.sdk.runtime = {
    async start(input) {
      assert.equal(input.profile, 'scoped'); assert.equal(input.network, 'none');
      assert.equal(input.args[3], path.join(root, 'runtime/research_read_frame.py'));
      assert.equal(f.tasks.get(input.taskId)?.scope, 'app');
      const file = key => path.join(input.cwd, `${key}.frame`);
      const state = await fs.readFile(file('state')); assert.equal(state[8], 1);
      const request = JSON.parse((await fs.readFile(file('request'))).subarray(0, state.readUInt32BE(33)));
      assert.equal(request.requestId, input.args[5]); assert.equal(request.context.projectId, projectId); assert.equal(request.context.role, 'main');
      const { terminal, view } = request.arguments;
      const result = { projectId, ...(terminal && { inventoryRevision: 'a'.repeat(64) }) };
      reads.push([request.operation, view]);
      if (request.operation === 'dashboard_factgraph') {
        assert.equal(terminal, true);
        result.asOf = 'b'.repeat(64);
        result.graph = { nodes: [{ id: 'a'.repeat(16), author: 'fixture', problem_id: 'problem', statement: 'Fixture statement',
          proof: 'Recovered fixture proof', intuition: '', predecessors: [], depth: 0 }], edges: [], max_depth: 0 };
      } else {
        assert.equal(request.operation, 'dashboard_memory');
        if (view === 'overview') result.data = overview;
        else {
          assert.equal(view, 'channels'); assert.equal(terminal, true);
          const roles = ['result', 'result', 'result', 'result', 'judgment', 'judgment', 'deadend', 'deadend', 'verify', 'strategy', 'strategy'];
          result.data = { channels: liveChannels.map((kind, i) => ({ kind, role: roles[i], count: 0 })) };
        }
      }
      const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, requestId: request.requestId, ok: true, result }));
      const frame = Buffer.alloc(1 << 20); bytes.copy(frame); state[8] = 3; state.writeUInt32BE(bytes.length, 33);
      sha(bytes).copy(state, 37); sha(state.subarray(0, 69)).copy(state, 69);
      await fs.writeFile(file('result'), frame); await fs.writeFile(file('state'), state);
      const receipt = { runtimeId: request.requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
      receipts.set(receipt.runtimeId, receipt); return receipt;
    },
    async get(id) { return receipts.get(id); }, watch() { assert.fail('fixture already exited'); }, stop() { assert.fail('fixture already exited'); },
  };
  f.research.projectWorkerMonitor = (id, workerId, runId) => {
    const job = f.jobs.get(runId); assert.equal(job.projectId, id); assert.equal(job.workerId, workerId);
    return job.state === 'running' ? { state: 'active' } : { state: 'idle', terminal: job.terminal };
  };
  f.research.projectDashboardWriteState = () => ({ pending: false, endedAt: 0 });
  f.research.projectDashboardHistorySeal = (id, runs) => {
    assert.equal(id, projectId); assert.deepEqual(runs, [...f.jobs.keys()]); return 'a'.repeat(64);
  };
  f.research.confirmProjectAdmission = f.research.prepareProjectHistory = async (id, expected, guard, options) => {
    assert.equal(id, projectId); assert.deepEqual(options, { fresh: false }); assert.equal(guard(), true);
    assert.deepEqual(expected, [...f.jobs.values()].map(({ runId, workerId }) => ({ runId, workerId })));
  };
  let publish, service;
  f.research.subscribeProjectDashboardTerminal = handler => { publish = handler; return () => { publish = null; }; };
  const reopen = async () => {
    await service?.dispose();
    service = await createProjectService(f.sdk, { contexts: f.contexts, profiles: f.profiles, research: f.research,
      createCore: core.createCore, literature: { search() { assert.fail('unexpected literature'); } }, deferHistoricalWork: true });
    return dashboardRoute(service);
  };
  try {
    let api = await reopen();
    const id = { projectId }, workerId = 'worker-1';
    await service.assign({ workerId, task: 'Synthetic dashboard assignment' }, main);
    const { runId } = await service.start({ ...id, workerId }, main);
    const autoFollowed = await api();
    assert.equal(autoFollowed.status, 200); assert.partialDeepStrictEqual(autoFollowed.body, { state: 'active', projectId });
    assert.deepEqual(await api('/api/overview', 'guessed'), { status: 409, body: unavailable });
    assert.deepEqual(reads, []);
    await assert.rejects(service.dashboardFollow(id, main), { code: 'PROJECT_OWNER_DENIED' });
    assert.deepEqual(await service.dashboardFollow(id, origin), { projectId, enabled: true });
    const consent = (await h.disk()).workspaceFollow;
    const { status, body: active } = await api();
    assert.equal(status, 200); assert.partialDeepStrictEqual(active, { state: 'active', projectId });
    const live = await api('/api/overview', active.generation);
    const diagnostic = live.status === 200 ? undefined : JSON.stringify({ reads, core: (await service.status(projectId, origin)).coreOperations });
    assert.deepEqual(live, { status: 200, body: { ...overview, researchMode: 'default' } }, diagnostic);
    const fence = await fs.readFile(h.fence);
    await fs.unlink(h.fence);
    assert.deepEqual(await api(), { status: 200, body: unavailable });
    assert.deepEqual(await api('/api/overview', active.generation), { status: 409, body: unavailable });
    await assert.rejects(service.dashboardUnfollow(id, origin), { code: 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE' });
    assert.equal(reads.length, 1);
    await fs.writeFile(h.fence, fence, { flag: 'wx' });
    const endedAt = Date.now() + 1;
    Object.assign(f.jobs.get(runId), { state: 'finished', coordinatorActive: false, terminal: { runId, startedAt: endedAt - 1, endedAt } });
    publish(projectId);
    const store = createContextStore(f.dataDir);
    let ticket;
    for (let i = 0; i < 100 && !ticket; i++) {
      await delay(10);
      ticket = await createWorkspaceSnapshotArchive(store).load();
    }
    assert.equal(ticket?.endedAt, endedAt, JSON.stringify(reads));
    assert.equal(reads.length, 4);
    const snap = (await api()).body;
    assert.partialDeepStrictEqual(snap, { state: 'snapshot', projectId, endedAt });
    assert.notEqual(snap.generation, active.generation);
    assert.deepEqual(await api('/api/factgraph', active.generation), { status: 409, body: unavailable });
    api = await reopen();
    const reopened = (await api()).body;
    assert.partialDeepStrictEqual(reopened, { state: 'snapshot', projectId, endedAt });
    assert.notEqual(reopened.generation, snap.generation);
    assert.deepEqual(await api('/api/factgraph', snap.generation), { status: 409, body: unavailable });
    const graph = await api('/api/factgraph', reopened.generation);
    assert.equal(graph.status, 200); assert.equal(graph.body.nodes[0].proof, 'Recovered fixture proof');
    assert.equal(reads.length, 4, 'archive delivery did not read Core again');
    assert.deepEqual((await h.disk()).workspaceFollow, consent);
    f.host.delete(main.sessionPath);
    assert.deepEqual(await api(), { status: 200, body: unavailable });
    assert.deepEqual(await service.dashboardUnfollow(id, origin), { projectId, enabled: false });
    f.host.set(main.sessionPath, h.main);
    assert.deepEqual(await api('/api/factgraph', reopened.generation), { status: 409, body: unavailable });
    api = await reopen();
    assert.ok(['idle', 'unavailable'].includes((await api()).body.state));
    assert.equal((await h.disk()).workspaceFollow.enabled, false);
    assert.deepEqual(f.tasks.get(taskId), originalTask);
    assert.equal(f.calls.starts.length, 1);
  } finally { await service?.dispose(); await core.dispose(); }
});

test('recovery requires an external assistant, failed task binding, original Main/workspace and known idle/no history', async t => {
  const checks = [
    ['App-owned worker session', h => { h.f.host.set('/fixture/worker-resume.jsonl', { sessionId: 'worker-resume', path: '/fixture/worker-resume.jsonl', ownerPluginId: 'hana-math', namespace: 'app', visibility: 'plugin_private', lifecycle: 'active' }); return h.resume({ ...origin, sessionPath: '/fixture/worker-resume.jsonl' }); }, 'PROJECT_OWNER_DENIED'],
    ['document principal', h => h.resume({ ...origin, document: { id: 'doc-1' } }), 'PROJECT_OWNER_DENIED'],
    ['App principal', h => h.resume({ ...origin, principal: { kind: 'app' } }), 'PROJECT_OWNER_DENIED'],
    ['missing token', h => h.resume({ sessionPath: origin.sessionPath }), 'CALLER_UNBOUND'],
    ['task canceled', h => { h.f.tasks.get(h.taskId).status = 'canceled'; return h.resume(); }, 'PROJECT_RESUME_SETUP_TASK_UNCONFIRMED'],
    ['task completed', h => { h.f.tasks.get(h.taskId).status = 'completed'; return h.resume(); }, 'PROJECT_RESUME_SETUP_TASK_UNCONFIRMED'],
    ['foreign task', h => { h.f.tasks.get(h.taskId).pluginId = 'other-app'; return h.resume(); }, 'PROJECT_TASK_UNCONFIRMED'],
    ['different task creator', h => { h.f.tasks.get(h.taskId).parentSessionId = 'different'; return h.resume(); }, 'PROJECT_TASK_UNCONFIRMED'],
    ['different Main workspace', h => { h.main.cwd += '/wrong'; return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH'],
    ['different Main kind', h => { h.main.kind += '-wrong'; return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH'],
    ['different Main agent', h => { h.main.agentId = 'other'; return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH'],
    ['different Main model', h => { h.contextHook((_, ctx) => ({ ...ctx, model: { ...ctx.model, id: 'different' } })); return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH'],
    ['Main streaming', h => { h.contextHook((_, ctx) => ({ ...ctx, isStreaming: true })); return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_NOT_IDLE'],
    ['unknown pending count', h => { h.contextHook((_, ctx) => ({ ...ctx, pendingMessageCount: null })); return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_NOT_IDLE'],
    ['already used Main', h => { h.main.messageCount = 1; return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_HISTORY_UNCONFIRMED'],
    ['missing Main history evidence', h => { h.main.messageCount = null; return h.resume(); }, 'PROJECT_RESUME_SETUP_MAIN_HISTORY_UNCONFIRMED'],
    ['changed Main material', async h => { await fs.writeFile(path.join(h.workspace, 'main/PROBLEM.md'), 'changed'); return h.resume(); }, 'PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED'],
    ['worker start attempted', async h => { await h.reopen(m => { m.worker.start.error = 'PAST_REFUSAL'; }); return h.resume(); }, 'PROJECT_RESUME_SETUP_WORK_UNCONFIRMED'],
    ['worker run locator survives', async h => { await fs.writeFile(path.join(h.workspace, 'workers/worker-1/run-ref.json'), '{}'); return h.resume(); }, 'PROJECT_HISTORY_UNCONFIRMED'],
    ['other failure phase', async h => { await h.reopen(m => { m.main.phase = m.main.failurePhase = 'model-readback'; }); return h.resume(); }, 'PROJECT_RESUME_SETUP_NOT_ELIGIBLE'],
    ['possible prior kickoff', async h => { await h.reopen(m => { m.startup = { state: 'unknown' }; }); return h.resume(); }, 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED'],
  ];
  for (const [name, run, expected] of checks) await t.test(name, async t => {
    const h = await failedSetup(t);
    await assert.rejects(run(h), { code: expected });
    assert.equal(h.f.calls.sends.length, 0); assert.equal(h.sets.length, 0); assert.equal(h.f.calls.sessions.length, 1);
    await assert.rejects(fs.stat(h.fence), { code: 'ENOENT' });
  });
});

test('exact prepared-order error is handled once with the shared empty/read/reapply sequence', async t => {
  const h = await failedSetup(t), events = [];
  h.setHook((request, set) => {
    events.push(['set', request.toolNames]);
    if (events.filter(([kind]) => kind === 'set').length === 1) throw preparedError();
    return set(request);
  });
  h.getHook(async (request, get) => {
    const current = await get(request); events.push(['get', current.toolNames ?? []]);
    return { ...current, toolNames: current.toolNames ?? [] };
  });
  await h.resume();
  const [full, clear, reapply] = h.sets.map(request => request.toolNames);
  assert.ok(full.length > 0); assert.deepEqual(clear, []); assert.deepEqual(reapply, full);
  assert.deepEqual(events, [['get', []], ['set', full], ['set', []], ['get', []], ['set', full], ['get', full], ['get', full]]);
  assert.equal(h.f.calls.sends.length, 1);
});

test('compatibility failure cannot fall into Goal-tool fallback or replay after reopening', async t => {
  const h = await failedSetup(t);
  h.setHook((request, set) => {
    if (h.sets.length === 1) throw preparedError();
    if (h.sets.length === 3) throw Object.assign(new Error('session tool selection names tools that are not configured for this session'), {
      code: 'APP_HOST_ERROR', kind: 'host', operation: 'session:set-active-tools',
    });
    return set(request);
  });
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED' });
  assert.equal((await h.disk()).startup.state, 'not-sent');
  await h.reopen();
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  assert.equal(h.sets.length, 3); assert.equal(h.f.calls.sends.length, 0);
});

test('busy Main or drifted tools at the final admission cannot send kickoff', async t => {
  for (const [mode, error] of [['busy', 'PROJECT_RESUME_SETUP_MAIN_NOT_IDLE'], ['drift', 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED']]) await t.test(mode, async t => {
    const h = await failedSetup(t);
    let getCount = 0;
    h.getHook(async (request, get) => {
      const receipt = await get(request), toolNames = receipt.toolNames ?? [];
      if (++getCount === 3 && mode === 'drift') return { ...receipt, toolNames: toolNames.slice(1) };
      return { ...receipt, toolNames };
    });
    if (mode === 'busy') h.contextHook((_, ctx) => getCount === 3 ? { ...ctx, isStreaming: true } : ctx);
    await assert.rejects(h.resume(), { code: error });
    assert.equal(h.sets.length, 1); assert.equal(h.f.calls.sends.length, 0);
    assert.equal((await h.disk()).startup.state, 'not-sent');
    await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  });
});

test('concurrent calls and a previously open App instance cannot send a second kickoff', async t => {
  const h = await failedSetup(t), old = h.f.service, enter = defer(), release = defer();
  // Two services with the same on-disk original view; one acquires the exclusive file.
  await h.f.open();
  const normal = h.f.sdk.sessions.send;
  h.f.sdk.sessions.send = async request => {
    enter.resolve(); await release.promise; return normal(request);
  };
  const first = h.resume();
  try {
    await enter.promise;
    const pending = await h.disk(); assert.equal(pending.startup.state, 'pending');
    assert.equal(JSON.parse(await fs.readFile(h.fence)).sessionId, h.original.main.sessionId);
    await assert.rejects(h.resume(), { code: 'PROJECT_CONTROL_BUSY' });
    await assert.rejects(h.resume(origin, old), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  } finally { release.resolve(); try { await first; } finally { await old.dispose(); } }
  assert.equal(h.f.calls.sends.length, 1); assert.equal(h.sets.length, 1);
});

test('an interrupted exclusive claim is never inferred safe from unchanged project metadata', async t => {
  const h = await failedSetup(t);
  // A crash during the exclusive write can leave an empty fence and no JSON update.
  await fs.writeFile(h.fence, '', { flag: 'wx' });
  await h.reopen();
  assert.deepEqual(await h.disk(), h.original);
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  assert.equal(h.f.calls.sends.length, 0); assert.equal(h.sets.length, 0);
});

test('a positive receipt for the wrong Main is unconfirmed and is not replayed', async t => {
  const h = await failedSetup(t);
  h.f.sdk.sessions.send = async request => {
    h.f.calls.sends.push(request);
    return { accepted: true, sessionPath: '/fixture/another-main.jsonl', sessionId: 'another-main' };
  };
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN' });
  assert.equal((await h.disk()).startup.state, 'unknown');
  await h.reopen();
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  assert.equal(h.f.calls.sends.length, 1); assert.equal(h.sets.length, 1);
});

test('a send timeout is terminal across restart even if the original Host call later resolves', async t => {
  const h = await failedSetup(t), enter = defer(), release = defer();
  h.f.sdk.sessions.send = async request => {
    h.f.calls.sends.push(request); enter.resolve(); await release.promise;
    return { accepted: true, sessionPath: h.original.main.sessionPath, sessionId: h.original.main.sessionId };
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempted = assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN' });
  try { await enter.promise; t.mock.timers.tick(10000); await attempted; }
  finally { t.mock.timers.reset(); release.resolve(); }
  const data = await h.disk();
  assert.equal(data.state, 'unconfirmed'); assert.equal(data.startup.state, 'unknown');
  assert.equal(h.f.tasks.get(h.taskId).status, 'failed');
  await h.reopen();
  assert.equal((await h.f.service.status(h.projectId, origin)).startup.state, 'unknown');
  await assert.rejects(h.resume(), { code: 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED' });
  assert.equal(h.f.calls.sends.length, 1); assert.equal(h.sets.length, 1);
});

test('resume_setup recovers a failed tool-selection project on Hana 1.6.40+ host with agent/task tools', async t => {
  const h = await failedSetup(t);
  const retired = new Set(['subagent', 'subagent_reply', 'subagent_message', 'subagent_close', 'wait_for_tasks']);
  let modernSelected = [];
  h.setHook(request => {
    const missing = request.toolNames.filter(name => retired.has(name));
    if (missing.length > 0) {
      throw Object.assign(new Error(`setSessionActiveTools: requested tools are unavailable for this session: ${missing.join(', ')}`), {
        code: 'APP_HOST_ERROR',
        kind: 'host',
        operation: 'session:set-active-tools',
      });
    }
    modernSelected = [...request.toolNames];
    return { sessionId: request.sessionId, toolNames: [...modernSelected], effective: 'current', pendingToolNames: null };
  });
  h.getHook(request => ({ sessionId: request.sessionId, toolNames: [...modernSelected], effective: 'current', pendingToolNames: null }));
  const result = await h.resume();
  assert.equal(result.state, 'ready');
  assert.equal(result.startup, 'accepted');
  assert.equal(h.f.calls.sends.length, 1);
  assert.equal(h.sets.length, 2);
  assert.ok(h.sets[1].toolNames.includes('agent'));
  assert.ok(h.sets[1].toolNames.includes('task'));
  assert.ok(h.sets[1].toolNames.every(name => !retired.has(name)));
  const saved = await h.disk();
  assert.equal(saved.state, 'ready');
  assert.equal(saved.main.toolSelection.exploration.state, 'available');
  assert.ok(saved.main.toolSelection.requested.includes('agent'));
  assert.ok(saved.main.toolSelection.requested.includes('task'));
});
