// Phase 2B tests: optional worker subgoalId binding, worker_context projection,
// backend gm_add auto-stamping, mid-run reassignment, and Verifier isolation.
// Synthetic software fixtures only; includes real Python Core end-to-end coverage.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createResearchBindings, researchAppToolNames } from '../packages/hana-math/research-bindings.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { fixture as projectFixture, origin as projectOrigin } from './helpers/project-service-fixture.mjs';

const APP = 'hana-math';
const repo = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(repo, 'packages/hana-math');
const exec = promisify(execFile);
const clone = structuredClone;
const managedExchange = process.platform === 'darwin' && process.arch === 'arm64';
const posixOnly = { skip: process.platform === 'win32', timeout: 30000 };
const model = { provider: 'fixture', id: 'scripted' };
const origin = { sessionPath: '/synthetic/creator.jsonl', callToken: 'synthetic-origin-token' };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

async function within(promise, ms = 10000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error('Fixture did not settle')), ms); })]); }
  finally { clearTimeout(timer); }
}

function good(value) {
  assert.equal(value.isError, false, JSON.stringify(value.details));
  assert.deepEqual(JSON.parse(value.content[0].text), value.details);
  return value.details;
}

test('Phase 2B math_assign schema and bindings enforce worker-only subgoalId and isolate verifier', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2b-schema-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const researchStub = Object.fromEntries(
    ['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection']
      .map(name => [name, async () => ({})]),
  );
  let assignError = null;
  const projectStub = Object.fromEntries(
    ['create', 'list', 'status', 'assign', 'start', 'stop', 'result', 'invoke', 'handles', 'goal', 'mainGoal']
      .map(name => [name, async () => {
        if (name === 'handles') return true;
        if (name === 'assign' && assignError) throw Object.assign(new Error(assignError), { code: assignError });
        return { assigned: true, subgoalId: 'sg-0001' };
      }]),
  );
  const tools = new Map();
  const regProject = await registerMathResearch(
    { dataDir, tools: { register: async def => { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    researchStub,
    projectStub,
  );
  t.after(() => regProject.dispose());
  const assignSchema = tools.get('math_assign').parameters;
  assert.ok(assignSchema.properties.subgoalId);
  assert.deepEqual(assignSchema.properties.subgoalId.anyOf, [
    { type: 'string', pattern: '^sg-[a-z0-9][a-z0-9-]{0,60}$' },
    { type: 'null' },
  ]);

  // Tool errors for SUBGOAL_NOT_FOUND and SUBGOAL_NOT_ACTIVE surface actionable messages
  for (const [code, rx] of [['SUBGOAL_NOT_FOUND', /No subgoal/i], ['SUBGOAL_NOT_ACTIVE', /active subgoal/i]]) {
    assignError = code;
    const res = await tools.get('math_assign').execute({ task: 'try', subgoalId: 'sg-0001', context: origin });
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, code);
    assert.match(res.details.error.message, rx);
  }
  assignError = null;

  // Legacy non-project math_assign does NOT accept subgoalId
  const legacyTools = new Map();
  const regLegacy = await registerMathResearch(
    { dataDir, tools: { register: async def => { legacyTools.set(def.name, def); return () => legacyTools.delete(def.name); } } },
    researchStub,
  );
  t.after(() => regLegacy.dispose());
  assert.equal(Object.hasOwn(legacyTools.get('math_assign').parameters.properties, 'subgoalId'), false);
  const badLegacy = await legacyTools.get('math_assign').execute({
    task: 'legacy',
    subgoalId: 'sg-0001',
    context: origin,
  });
  assert.equal(badLegacy.isError, true);
  assert.equal(badLegacy.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');

  // Bindings allow subgoalId ONLY on worker; reject main, verifier, and malformed IDs
  const bindings = createResearchBindings({ sessions: {}, agents: {} }, { isRunActive: () => true });
  const base = {
    runId: 'run-1', projectId: 'project-1', agentId: 'saved-worker', author: 'worker-1',
    sessionId: 'sess-w1', sessionPath: '/s/w1.jsonl', cwd: '/tmp/w1', workerId: 'worker-1',
  };
  const boundWorker = bindings.register({ ...base, role: 'worker', subgoalId: 'sg-0001' });
  assert.equal(boundWorker.subgoalId, 'sg-0001');
  assert.throws(() => bindings.register({ ...base, sessionId: 'sess-w2', role: 'worker', subgoalId: 'bad-id' }), { code: 'BINDING_INVALID' });
  assert.throws(() => bindings.register({
    runId: 'run-1', projectId: 'project-1', role: 'main', agentId: 'saved-main', author: 'saved-main',
    sessionId: 'sess-m', sessionPath: '/s/m.jsonl', cwd: '/tmp/m', subgoalId: 'sg-0001',
  }), { code: 'BINDING_INVALID' });
  assert.throws(() => bindings.register({
    runId: 'run-1', projectId: 'project-1', role: 'verifier', agentId: 'saved-verifier', author: 'saved-verifier',
    sessionId: 'sess-v', sessionPath: '/s/v.jsonl', cwd: '/tmp/v', submissionId: 'sub-1', subgoalId: 'sg-0001',
  }), { code: 'BINDING_INVALID' });

  // Verifier has no subgoal/memory/context tools
  assert.deepEqual(researchAppToolNames('verifier'), ['search_arxiv_theorems', 'math_material_read', 'math_verification_report']);
});

test('Phase 2B project assign validates active subgoal, supports many-to-one workers, unbinding, and start propagation', async t => {
  const subgoals = new Map([
    ['sg-0001', { subgoalId: 'sg-0001', title: 'Active lemma', status: 'active' }],
    ['sg-0002', { subgoalId: 'sg-0002', title: 'Solved lemma', status: 'solved' }],
    ['sg-0003', { subgoalId: 'sg-0003', title: 'Dead lemma', status: 'abandoned' }],
  ]);
  const f = await projectFixture(t, {
    multiWorker: true,
    coreCall: (_binding, operation, args) => {
      if (operation === 'subgoal_get') {
        const found = subgoals.get(args.subgoalId);
        if (!found) {
          throw Object.assign(new Error('subgoal not found'), {
            code: 'RESEARCH_RUNTIME_REJECTED',
            operation: 'subgoal_get',
            coreError: { code: 'not_found', message: 'subgoal not found' },
          });
        }
        return { subgoal: structuredClone(found) };
      }
      return { opaque: operation, accepted: true };
    },
  });
  const startOptions = [];
  const origStart = f.research.startWorkerRun;
  f.research.startWorkerRun = async (input, ctx, options) => {
    startOptions.push([input.workerId, options?.subgoalId]);
    return origStart(input, ctx, options);
  };
  const p = await f.create({ problem: 'Multi-worker subgoal fixture', workers: 2 });

  // Reject missing, solved, abandoned, or malformed subgoalId without touching TASK.md
  await assert.rejects(
    f.service.assign({ workerId: 'worker-1', task: 'bad format', subgoalId: 'not-sg' }, p.context),
    { code: 'PROJECT_INVALID_INPUT' },
  );
  await assert.rejects(
    f.service.assign({ workerId: 'worker-1', task: 'missing sg', subgoalId: 'sg-9999' }, p.context),
    { code: 'SUBGOAL_NOT_FOUND' },
  );
  await assert.rejects(
    f.service.assign({ workerId: 'worker-1', task: 'solved sg', subgoalId: 'sg-0002' }, p.context),
    { code: 'SUBGOAL_NOT_ACTIVE' },
  );
  await assert.rejects(
    f.service.assign({ workerId: 'worker-1', task: 'abandoned sg', subgoalId: 'sg-0003' }, p.context),
    { code: 'SUBGOAL_NOT_ACTIVE' },
  );
  const metaBefore = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), 'utf8'));
  assert.equal(metaBefore.worker.assignment.state, 'unassigned');

  // Many-to-one: BOTH worker-1 and worker-2 bind to the same active subgoal sg-0001
  const a1 = await f.service.assign({ workerId: 'worker-1', task: 'Approach A on sg-0001', subgoalId: 'sg-0001' }, p.context);
  const a2 = await f.service.assign({ workerId: 'worker-2', task: 'Approach B on sg-0001', subgoalId: 'sg-0001' }, p.context);
  assert.equal(a1.subgoalId, 'sg-0001');
  assert.equal(a2.subgoalId, 'sg-0001');

  for (const wid of ['worker-1', 'worker-2']) {
    const receipt = JSON.parse(await fs.readFile(
      path.join(f.dataDir, 'context/projects', p.projectId, 'workers', wid, 'project-workspace.json'),
      'utf8',
    ));
    assert.equal(receipt.subgoalId, 'sg-0001');
  }

  // Start propagates subgoalId in options for both workers
  await f.service.start({ projectId: p.projectId, workerId: 'worker-1' }, p.context);
  await f.service.start({ projectId: p.projectId, workerId: 'worker-2' }, p.context);
  assert.deepEqual(startOptions, [
    ['worker-1', 'sg-0001'],
    ['worker-2', 'sg-0001'],
  ]);

  // Status & assignmentHistory preserve subgoalId
  const st = await f.service.status(p.projectId, projectOrigin);
  assert.equal(st.workers[0].assignment.subgoalId, 'sg-0001');
  assert.equal(st.workers[1].assignment.subgoalId, 'sg-0001');
  assert.deepEqual(st.assignmentHistory.assignments.map(a => a.subgoalId), ['sg-0001', 'sg-0001']);

  // Unbind worker-1 explicitly with subgoalId: null; worker-2 stays bound
  const unbound = await f.service.assign({ workerId: 'worker-1', task: 'Global exploration', subgoalId: null }, p.context);
  assert.equal(unbound.subgoalId, null);
  const w1Receipt = JSON.parse(await fs.readFile(
    path.join(f.dataDir, 'context/projects', p.projectId, 'workers/worker-1/project-workspace.json'),
    'utf8',
  ));
  const w2Receipt = JSON.parse(await fs.readFile(
    path.join(f.dataDir, 'context/projects', p.projectId, 'workers/worker-2/project-workspace.json'),
    'utf8',
  ));
  assert.equal(Object.hasOwn(w1Receipt, 'subgoalId'), false);
  assert.equal(w2Receipt.subgoalId, 'sg-0001');

  // Reopen project-service cleanly preserves worker-2's subgoalId and worker-1's unbound state
  await f.service.dispose();
  await f.open();
  const reopened = await f.service.status(p.projectId, projectOrigin);
  assert.equal(Object.hasOwn(reopened.workers[0].assignment, 'subgoalId'), false);
  assert.equal(reopened.workers[1].assignment.subgoalId, 'sg-0001');
});

test('Phase 2B end-to-end: worker_context assignment + gm_add backend auto-stamping & mid-run reassignment with real Python Core', posixOnly, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-subgoal-2b-')));
  const dataDir = path.join(root, 'data');
  const packageRoot = path.join(root, 'package');
  const available = new Map(), sessions = new Map(), selections = new Map(), tasks = new Map(), runtime = new Map();
  const sent = deferred(), terminal = deferred();
  const agents = ['main', 'worker', 'verifier'].map(role => ({
    id: `saved-${role}`, state: 'active', deletedAt: null,
    ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: role },
  }));
  let handler, schedule, service, owner, registration;
  t.after(async () => {
    try { await service?.dispose(); await owner?.dispose(); await registration?.dispose(); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  const put = async (name, bytes, mode) => {
    const target = path.join(packageRoot, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { mode });
  };
  await fs.mkdir(dataDir);
  await put('runtime/research_entry.py', await fs.readFile(path.join(source, 'runtime/research_entry.py')));
  await fs.cp(path.join(repo, 'engine/src'), path.join(packageRoot, 'engine/src'), {
    recursive: true,
    filter: name => !name.includes('__pycache__') && !name.endsWith('.pyc'),
  });
  const binary = 'dependencies/python/bin/python3';
  await put(binary, 'synthetic executable placeholder', 0o700);
  await put('dependencies/runtime.json', JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: binary,
  }));

  const port = {
    dataDir,
    capabilities: {
      async get({ sessionId }) {
        assert.ok(sessions.has(sessionId));
        return { capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: 'always' }] };
      },
    },
    agents: { list: async () => ({ agents: clone(agents) }) },
    models: { listAvailable: async () => ({ models: [model] }) },
    tools: {
      async register(def) { available.set(def.name, def); return () => available.delete(def.name); },
      async list({ scope }) {
        assert.equal(scope, 'own');
        return [...available.keys()].map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
      },
    },
    sessions: {
      async create(input) {
        const sessionId = `model-${sessions.size + 1}`, sessionPath = `/synthetic/${sessionId}.jsonl`;
        const row = {
          ...input, sessionId, path: sessionPath, sessionPath, ownerPluginId: APP, namespace: 'app',
          visibility: 'plugin_private', lifecycle: 'active', modelId: model.id, modelProvider: model.provider,
          sessionRef: { sessionId, sessionPath },
        };
        sessions.set(sessionId, row); return clone(row);
      },
      async get({ sessionId, sessionPath }) {
        return { session: clone(sessionId ? sessions.get(sessionId) : [...sessions.values()].find(row => row.path === sessionPath)) };
      },
      async list(input) { return { sessions: clone([...sessions.values()].filter(row => !input?.agentId || row.agentId === input.agentId)) }; },
      async context({ sessionId }) { return { sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
      async setActiveTools({ sessionId, toolNames }) {
        const receipt = { sessionId, toolNames: [...toolNames], pendingToolNames: null, effective: 'current' };
        selections.set(sessionId, receipt); return clone(receipt);
      },
      async getToolSelection({ sessionId }) { return clone(selections.get(sessionId)); },
      async send({ sessionId }) {
        const row = sessions.get(sessionId); sent.resolve(row);
        return { accepted: true, sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
      },
      async abort({ sessionId }) { return { ok: true, aborted: true, sessionId }; },
    },
    bus: { async subscribe() { return Object.assign(() => {}, { ready: Promise.resolve() }); } },
    tasks: {
      async registerHandler(_, value) { handler = value; return () => { handler = null; }; },
      async create(value) {
        const taskId = `task-${tasks.size + 1}`;
        const isRoot = value.scope === 'session';
        const row = {
          ...value, taskId, pluginId: APP, status: 'pending', handlerKey: value.handlerKey ?? null,
          parentSessionId: isRoot ? 'creator' : null, parentSessionPath: isRoot ? origin.sessionPath : null,
        };
        tasks.set(taskId, row); return clone(row);
      },
      async list() { return clone([...tasks.values()]); },
      async get(id) { return clone(tasks.get(id)); },
      async schedule(input) { schedule = { ...input, pluginId: APP, scheduleId: 'scheduled-1' }; return clone(schedule); },
      async getSchedule(id) { return id === schedule?.scheduleId ? clone(schedule) : null; },
      async listSchedules() { return schedule ? [clone(schedule)] : []; },
      async unschedule() { schedule = null; return { ok: true }; },
      async getDelivery() { return { state: 'staged', delivered: false }; },
      async complete(id) {
        const row = tasks.get(id); row.status = 'completed';
        if (row.scope === 'session') terminal.resolve(row);
        return clone(row);
      },
      async fail(id) {
        const row = tasks.get(id); row.status = 'failed';
        if (row.scope === 'session') terminal.resolve(row);
        return clone(row);
      },
    },
    runtime: {
      async start(input) {
        const request = JSON.parse(await fs.readFile(input.args.at(-2), 'utf8'));
        await exec(process.env.PYTHON312 || 'python3.12', input.args, { cwd: input.cwd, timeout: 10000 });
        const row = { runtimeId: request.requestId, runtime: 'command', profile: 'scoped', network: 'none', state: 'exited', exitCode: 0, signal: null };
        runtime.set(row.runtimeId, row); return clone(row);
      },
      async get(id) { return clone(runtime.get(id)); },
      async stop(id) { return clone(runtime.get(id)); },
      async watch() { assert.fail('Terminal receipt already returned'); },
    },
    resources: { async stage() { assert.fail('No staging expected'); } },
  };
  const profiles = {
    async getRoleModel(role) { return { source: 'saved-role', role, agentId: `saved-${role}`, model }; },
    async getRoleToolStatus(role) { return { role, agentId: `saved-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
  };
  if (managedExchange) owner = createAppResearchCore(port, { packageRoot });
  const createCore = owner?.createCore ?? (x => createResearchRuntime(port, { ...x, packageRoot, platform: 'darwin', arch: 'arm64' }));
  const contexts = createContextService(port);
  service = await createResearchService(port, {
    contexts, profiles, createCore,
    sessions: createResearchSessions(port),
    literature: { search: () => assert.fail('Offline') },
  });
  registration = await registerMathResearch(port, service);

  const prepared = await contexts.prepare({
    projectId: 'synthetic-2b', problem: 'Synthetic problem for 2B.',
    operatorProfile: 'Synthetic profile', workerTask: 'Initial placeholder',
  });
  const { projectId } = prepared;
  const workerId = 'worker-1';
  await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
  await contexts.assignWorkerTask({ projectId, workerId, task: 'Prove spectral bound for sg-0001\n', subgoalId: 'sg-0001' });

  const job = await service.startWorkerRun(
    { projectId, workerId, workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 } },
    origin,
    { subgoalId: 'sg-0001' },
  );
  await handler.run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: clone(schedule.payload) });
  const session = await within(Promise.race([
    sent.promise,
    terminal.promise.then(async () => assert.fail(JSON.stringify(await service.projectWorkerStatus(projectId, job.runId)))),
  ]));
  const wCtx = Object.freeze({ sessionPath: session.path, callToken: 'synthetic-worker-token' });
  const callTool = (name, args) => available.get(name).execute({ ...args, context: wCtx });

  // 1. math_worker_context({section:'assignment'}) exposes subgoalId
  assert.deepEqual(good(await callTool('math_worker_context', { section: 'assignment' })), {
    section: 'assignment',
    task: 'Prove spectral bound for sg-0001\n',
    subgoalId: 'sg-0001',
  });

  // 2. gm_add without links automatically stamps links.subgoal = 'sg-0001'
  const added1 = good(await callTool('gm_add', { kind: 'dead_end', claim: 'First bound attempt fails' }));
  const got1 = good(await callTool('gm_get', { id: added1.id }));
  assert.deepEqual(got1.entry.links, { subgoal: 'sg-0001' });

  // 3. gm_add with other links preserves them AND stamps links.subgoal = 'sg-0001'
  const fid = '0123456789abcdef';
  const added2 = good(await callTool('gm_add', { kind: 'direction', claim: 'Followup direction', links: { fact_ids: [fid] } }));
  const got2 = good(await callTool('gm_get', { id: added2.id }));
  assert.deepEqual(got2.entry.links, { fact_ids: [fid], subgoal: 'sg-0001' });

  // 4. gm_add with explicit links.subgoal override keeps the explicit value
  const added3 = good(await callTool('gm_add', { kind: 'direction', claim: 'Cross-note for sg-0002', links: { subgoal: 'sg-0002' } }));
  const got3 = good(await callTool('gm_get', { id: added3.id }));
  assert.deepEqual(got3.entry.links, { subgoal: 'sg-0002' });

  // 4b. Direct service-layer call with free-text links.subgoal is forcibly overwritten with bound sg-0001
  const addedForced = await service.invoke('gm_add', { kind: 'direction', claim: 'Forced stamp fallback', links: { subgoal: 'free text step' } }, wCtx);
  assert.deepEqual((await service.invoke('gm_get', { id: addedForced.id }, wCtx)).entry.links, { subgoal: 'sg-0001' });

  // 5. gm_add with explicit links.subgoal = null opts out (project-wide finding, NOT stamped)
  const added4 = good(await callTool('gm_add', {
    kind: 'counterexample', claim: 'Global obstruction', evidence: 'Synthetic counterexample body', links: { subgoal: null },
  }));
  const got4 = good(await callTool('gm_get', { id: added4.id }));
  assert.deepEqual(got4.entry.links, { subgoal: null });

  // 6. gm_recent({ subgoal: 'sg-0001' }) sees the two stamped entries only
  const recentSg1 = good(await callTool('gm_recent', { subgoal: 'sg-0001' }));
  assert.deepEqual(new Set(recentSg1.entries.map(e => e.id)), new Set([added1.id, added2.id, addedForced.id]));

  // 7. Mid-run reassignment switches BOTH math_worker_context and gm_add auto-stamp immediately
  await contexts.assignWorkerTask({ projectId, workerId, task: 'Switch to sg-0002\n', subgoalId: 'sg-0002' });
  assert.deepEqual(good(await callTool('math_worker_context', { section: 'assignment' })), {
    section: 'assignment',
    task: 'Switch to sg-0002\n',
    subgoalId: 'sg-0002',
  });
  const added5 = good(await callTool('gm_add', { kind: 'obstacle', claim: 'Obstacle on sg-0002' }));
  assert.deepEqual(good(await callTool('gm_get', { id: added5.id })).entry.links, { subgoal: 'sg-0002' });

  // 8. Mid-run unbind removes subgoalId from assignment and stops gm_add auto-stamping
  await contexts.assignWorkerTask({ projectId, workerId, task: 'Unbound global scan\n', subgoalId: null });
  assert.deepEqual(good(await callTool('math_worker_context', { section: 'assignment' })), {
    section: 'assignment',
    task: 'Unbound global scan\n',
  });
  const added6 = good(await callTool('gm_add', { kind: 'direction', claim: 'General direction note' }));
  assert.deepEqual(good(await callTool('gm_get', { id: added6.id })).entry.links, {});
});
