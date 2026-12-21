// Synthetic software fixtures only; never uses an installed Host or real research data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';

const APP = 'hana-math';
const FID = '0123456789abcdef';
const FID2 = 'fedcba9876543210';
const REPO = fileURLToPath(new URL('../', import.meta.url));
const SOURCE = path.join(REPO, 'packages/hana-math');
const exec = promisify(execFile);
const clone = structuredClone;
const managedExchange = process.platform === 'darwin' && process.arch === 'arm64';
const posixOnly = { skip: process.platform === 'win32', timeout: 30000 };
const model = { provider: 'fixture-provider', id: 'fixture-model' };
const origin = { sessionPath: '/synthetic/creator-2d.jsonl', callToken: 'synthetic-creator-2d' };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

async function within(promise, label = 'step', ms = 4000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`Fixture did not settle at: ${label}`)), ms); })]); }
  finally { clearTimeout(timer); }
}

function good(value) {
  assert.equal(value.isError, false, JSON.stringify(value.details));
  assert.deepEqual(JSON.parse(value.content[0].text), value.details);
  return value.details;
}

test('Timed tool surface: schemas, readOnly permissions, strict validation and actionable error mapping', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2d-tools-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const calls = [];
  let invokeError = null;
  const researchStub = Object.fromEntries(
    ['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection']
      .map(name => [name, async () => ({})]),
  );
  researchStub.invoke = async (name, args) => {
    calls.push(clone(args));
    if (invokeError) throw invokeError;
    return { ok: true, name };
  };

  const tools = new Map();
  const reg = await registerMathResearch(
    { dataDir, tools: { register: async def => { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    researchStub,
  );
  t.after(() => reg.dispose());
  assert.deepEqual(tools.get('fact_graph_map').sessionPermission, { readOnly: true });
  assert.deepEqual(tools.get('graph_neighbors').sessionPermission, { readOnly: true });
  assert.equal(Object.hasOwn(tools.get('math_timed_subgoal'), 'sessionPermission'), false);
  assert.deepEqual(tools.get('math_subgoal_read').sessionPermission, { readOnly: true });
  assert.deepEqual(Object.keys(tools.get('math_timed_assign').parameters.properties), ['task']);
  assert.deepEqual(tools.get('math_timed_subgoal').parameters.properties.action.enum,
    ['create', 'update', 'solve', 'abandon', 'reopen', 'list', 'get']);

  assert.equal((await tools.get('gm_search').execute({ query: 'q', include_folded: true, context: origin })).isError, false);
  assert.equal((await tools.get('gm_recent').execute({ include_folded: false, context: origin })).isError, false);
  for (const [toolName, bad] of [
    ['gm_search', { query: 'q', include_folded: 'true' }],
    ['gm_recent', { include_folded: 1 }],
  ]) {
    const res = await tools.get(toolName).execute({ ...bad, context: origin });
    assert.equal(res.isError, true, `${toolName} should reject ${JSON.stringify(bad)}`);
    assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }

  const validSubgoalInputs = [
    { action: 'create', title: 'Prove bound', subgoalId: 'sg-bound', description: 'details', dependsOnFactIds: [FID], dependsOnSubgoalIds: ['sg-prev'] },
    { action: 'update', subgoalId: 'sg-bound', title: 'Updated bound' },
    { action: 'solve', subgoalId: 'sg-bound', factIds: [FID, FID2] },
    { action: 'abandon', subgoalId: 'sg-bound', reason: 'Dead end' },
    { action: 'reopen', subgoalId: 'sg-bound', reason: 'Retry' },
    { action: 'list' },
    { action: 'list', status: 'active' },
    { action: 'get', subgoalId: 'sg-bound' },
  ];
  for (const input of validSubgoalInputs) {
    const res = await tools.get('math_timed_subgoal').execute({ ...input, context: origin });
    assert.equal(res.isError, false, JSON.stringify(input));
    assert.deepEqual(calls.at(-1), input);
  }
  const callsBeforeReject = calls.length;
  const badInputs = [
    ['math_timed_assign', { task: 'Local task', subgoalId: 'sg-bound' }],
    ['math_timed_subgoal', { action: 'delegate', subgoalId: 'sg-bound' }],
    ['math_timed_subgoal', { action: 'list', status: 'delegated' }],
    ['math_timed_subgoal', { action: 'create', title: 'Nested', parentSubgoalId: 'sg-parent' }],
    ['math_timed_subgoal', { action: 'create', title: '   ' }],
    ['math_timed_subgoal', { action: 'create', title: 'Bad id', subgoalId: 'not-sg' }],
    ['math_timed_subgoal', { action: 'update', subgoalId: 'sg-1' }],
    ['math_timed_subgoal', { action: 'solve', subgoalId: 'sg-1', factIds: [] }],
    ['math_timed_subgoal', { action: 'abandon', subgoalId: 'sg-1', reason: '   ' }],
    ['math_timed_subgoal', { action: 'reopen', subgoalId: 'sg-1' }],
    ['math_timed_subgoal', { action: 'list', status: 'bogus' }],
    ['math_timed_subgoal', { action: 'list', subgoalId: 'sg-1' }],
    ['math_timed_subgoal', { action: 'get' }],
    ['fact_graph_map', { include_solved_subgoals: 'yes' }],
    ['fact_graph_map', { extra: true }],
    ['graph_neighbors', { anchorId: 'not-valid' }],
    ['graph_neighbors', { anchorId: FID.toUpperCase() }],
    ['graph_neighbors', { anchorId: 'sg-1', depth: 0 }],
    ['graph_neighbors', { anchorId: 'sg-1', include_folded: 'true' }],
  ];
  for (const [toolName, bad] of badInputs) {
    const res = await tools.get(toolName).execute({ ...bad, context: origin });
    assert.equal(res.isError, true, `${toolName} should reject ${JSON.stringify(bad)}`);
    assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(calls.length, callsBeforeReject, 'invalid inputs must never reach service dispatch');

  const expectedMessages = [
    ['math_timed_subgoal', { action: 'get', subgoalId: 'sg-missing' }, 'SUBGOAL_NOT_FOUND', /No subgoal/i],
    ['math_timed_subgoal', { action: 'create', subgoalId: 'sg-dup', title: 'Dup' }, 'SUBGOAL_CONFLICT', /already exists/i],
    ['math_timed_subgoal', { action: 'update', subgoalId: 'sg-1', dependsOnSubgoalIds: ['sg-2'] }, 'SUBGOAL_CYCLE_DETECTED', /cycle/i],
    ['math_timed_subgoal', { action: 'solve', subgoalId: 'sg-1', factIds: [FID] }, 'SUBGOAL_INVALID_STATE', /not permitted.*status/i],
    ['math_timed_subgoal', { action: 'create', title: 'Huge' }, 'SUBGOAL_TEXT_LIMIT', /32 KiB.*limit/i],
    ['math_timed_subgoal', { action: 'solve', subgoalId: 'sg-1', factIds: [FID] }, 'FACT_REVOKED', /revoked/i],
    ['graph_neighbors', { anchorId: 'sg-missing' }, 'GRAPH_ANCHOR_NOT_FOUND', /No active fact or subgoal/i],
  ];
  for (const [toolName, input, code, rx] of expectedMessages) {
    invokeError = Object.assign(new Error('opaque internal text'), { code });
    const res = await tools.get(toolName).execute({ ...input, context: origin });
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, code);
    assert.match(res.details.error.message, rx);
    assert.doesNotMatch(res.details.error.message, /opaque internal text/);
  }
});

async function timedRun(t, beforeCore) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-subgoal-2d-')));
  const dataDir = path.join(root, 'data');
  const packageRoot = path.join(root, 'package');
  const available = new Map(), sessions = new Map(), selections = new Map(), tasks = new Map(), schedules = new Map(), runtime = new Map();
  const hostSessionsByPath = new Map();
  const events = new Map();
  const calls = [], done = deferred();
  let pending = deferred();
  let research = null, owner = null, registration = null;

  t.after(async () => {
    try {
      await research?.dispose();
      await owner?.dispose();
      await registration?.dispose();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  const put = async (name, bytes, mode) => {
    const target = path.join(packageRoot, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { mode });
  };
  await fs.mkdir(dataDir);
  await put('runtime/research_entry.py', await fs.readFile(path.join(SOURCE, 'runtime/research_entry.py')));
  await put('runtime/research_read_frame.py', await fs.readFile(path.join(SOURCE, 'runtime/research_read_frame.py')));
  await fs.cp(path.join(REPO, 'engine/src'), path.join(packageRoot, 'engine/src'), {
    recursive: true,
    filter: name => !name.includes('__pycache__') && !name.endsWith('.pyc'),
  });
  const binary = 'dependencies/python/bin/python3';
  await put(binary, 'synthetic executable placeholder', 0o700);
  await put('dependencies/runtime.json', JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: binary,
  }));

  const agents = ['main', 'worker', 'verifier'].map(role => ({
    id: `saved-${role}`, state: 'active', deletedAt: null,
    ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: role },
  }));
  hostSessionsByPath.set(origin.sessionPath, {
    sessionId: 'creator-stable', path: origin.sessionPath, agentId: 'ordinary-user', namespace: 'home',
    visibility: 'public', ownerPluginId: null, lifecycle: 'active',
  });

  const nativeTools = [
    'read', 'web_search', 'web_fetch', 'subagent', 'subagent_reply', 'subagent_message',
    'subagent_close', 'wait_for_tasks', 'current_status', 'loop_control',
  ];
  const diskProjection = row => { const projected = clone(row); projected.modelId = null; delete projected.modelProvider; return projected; };
  const handlers = new Map();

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
      async list({ scope } = {}) {
        const names = new Set([...available.keys(), 'submit_refinement_review']);
        const own = [...names].map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
        if (scope === 'own') return own;
        const custom = nativeTools.map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
        return [...custom, ...own];
      },
    },
    sessions: {
      async create(input) {
        const sessionId = `sess-${sessions.size + 1}`, sessionPath = `/synthetic/${sessionId}.jsonl`;
        const row = {
          ...input, sessionId, path: sessionPath, sessionPath, ownerPluginId: APP,
          namespace: input.namespace ?? 'app',
          visibility: input.visibility ?? (input.namespace === 'home' ? 'public' : 'plugin_private'),
          lifecycle: 'active', modelId: model.id, modelProvider: model.provider,
          sessionRef: { sessionId, sessionPath },
        };
        sessions.set(sessionId, row);
        hostSessionsByPath.set(sessionPath, row);
        return { ok: true, ...clone(row) };
      },
      async get({ scope, sessionId, sessionPath }) {
        const row = sessionId ? sessions.get(sessionId) : hostSessionsByPath.get(sessionPath);
        const allByPath = scope === 'all' && sessionId === undefined && row?.path === sessionPath;
        if (!row || (!allByPath && row.ownerPluginId !== APP)) throw Object.assign(new Error('denied'), { code: 'SESSION_ACCESS_DENIED' });
        return { session: diskProjection(row) };
      },
      async list(input) {
        return {
          sessions: [...sessions.values()]
            .filter(row => row.ownerPluginId === APP && (!input?.agentId || row.agentId === input.agentId))
            .map(diskProjection),
        };
      },
      async context({ sessionId }) {
        const row = sessions.get(sessionId);
        if (!row) throw Object.assign(new Error('denied'), { code: 'SESSION_ACCESS_DENIED' });
        return { sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
      },
      async setActiveTools({ sessionId, toolNames }) {
        const receipt = { sessionId, toolNames: [...toolNames], pendingToolNames: null, effective: 'current' };
        selections.set(sessionId, receipt);
        return clone(receipt);
      },
      async getToolSelection({ sessionId }) { return clone(selections.get(sessionId)); },
      async send({ sessionId, text }) {
        const row = sessions.get(sessionId);
        pending.resolve({ row, text });
        return { accepted: true, sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
      },
      async abort({ sessionId }) { return { ok: true, aborted: true, sessionId }; },
    },
    bus: {
      async subscribe(listener, options) {
        if (options?.sessionPath) events.set(options.sessionPath, listener);
        return Object.assign(() => { if (options?.sessionPath && events.get(options.sessionPath) === listener) events.delete(options.sessionPath); }, { ready: Promise.resolve() });
      },
    },
    tasks: {
      async registerHandler(key, value) { handlers.set(key, value); return () => handlers.delete(key); },
      async create(value) {
        const taskId = `task-${tasks.size + 1}`;
        const caller = hostSessionsByPath.get(origin.sessionPath);
        const isRoot = value.scope === 'session';
        const { callToken, ...definition } = value;
        assert.equal(callToken, isRoot ? origin.callToken : undefined);
        const row = {
          ...definition, taskId, pluginId: APP, status: 'pending', handlerKey: value.handlerKey ?? null,
          parentSessionId: isRoot ? caller.sessionId : null, parentSessionPath: isRoot ? caller.path : null,
        };
        tasks.set(taskId, row);
        return clone(row);
      },
      async list() { return clone([...tasks.values()]); },
      async get(id) { return clone(tasks.get(id)); },
      async schedule(input) {
        const scheduleId = `sched-${schedules.size + 1}`;
        const row = { ...input, intervalMs: input.intervalMs ?? null, pluginId: APP, scheduleId };
        schedules.set(scheduleId, row);
        return clone(row);
      },
      async getSchedule(id) { return schedules.has(id) ? clone(schedules.get(id)) : null; },
      async listSchedules() { return clone([...schedules.values()]); },
      async unschedule(id) { schedules.delete(id); return { ok: true }; },
      async getDelivery() { return { state: 'staged', delivered: false }; },
      async complete(id, result) {
        const row = tasks.get(id);
        row.status = 'completed';
        row.result = clone(result ?? {});
        if (row.scope === 'session') done.resolve(row);
        return clone(row);
      },
      async fail(id, error) {
        const row = tasks.get(id);
        row.status = 'failed';
        row.error = error;
        if (row.scope === 'session') done.resolve(row);
        return clone(row);
      },
    },
    runtime: {
      async start(input) {
        const isFrame = input.args[3]?.endsWith('research_read_frame.py');
        let request;
        let requestId;
        if (isFrame) {
          requestId = input.args[5];
        } else {
          request = JSON.parse(await fs.readFile(input.args.at(-2), 'utf8'));
          requestId = request.requestId;
          await beforeCore?.(request);
        }
        await exec(process.env.PYTHON312 || 'python3.12', input.args, { cwd: input.cwd, timeout: 15000 });
        if (request) calls.push({ request, envelope: JSON.parse(await fs.readFile(input.args.at(-1), 'utf8')) });
        const row = { runtimeId: requestId, runtime: 'command', profile: 'scoped', network: 'none', state: 'exited', exitCode: 0, signal: null };
        runtime.set(row.runtimeId, row);
        return clone(row);
      },
      async get(id) { return clone(runtime.get(id)); },
      async stop(id) { return clone(runtime.get(id)); },
      async watch() { assert.fail('Terminal receipt already returned'); },
    },
    resources: { async stage() { assert.fail('No staging expected'); } },
  };

  const profiles = {
    async getRoleModel(role) { return { source: 'saved-role', role, agentId: `saved-${role}`, model, instanceState: 'active' }; },
    async getRoleToolStatus(role) { return { role, agentId: `saved-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
  };
  if (managedExchange) owner = createAppResearchCore(port, { packageRoot });
  const createCore = owner?.createCore ?? (x => createResearchRuntime(port, { ...x, packageRoot, platform: 'darwin', arch: 'arm64' }));
  const contexts = createContextService(port);
  const researchSessions = createResearchSessions(port);
  research = await createResearchService(port, {
    contexts, profiles, createCore, sessions: researchSessions,
    literature: { async search() { return { results: [] }; } },
  });
  registration = await registerMathResearch(port, research);
  const invoke = (name, args, context = origin) => available.get(name).execute({ ...args, context });
  const { runId, taskId } = good(await invoke('math_research', { action: 'run', problem: 'Synthetic timed problem', timeoutSeconds: 60 }));
  assert.deepEqual(tasks.get(taskId), {
    scope: 'session', handlerKey: 'math-research-once', delivery: 'next-step', label: 'Math bounded research',
    metadata: { researchRunId: runId }, parentSessionId: 'creator-stable', parentSessionPath: origin.sessionPath,
    taskId, pluginId: APP, status: 'pending',
  });
  const schedule = [...schedules.values()].find(s => s.payload?.runId === runId);
  await handlers.get(schedule.handlerKey).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: clone(schedule.payload) });

  async function turn(role) {
    const { row, text } = await within(Promise.race([pending.promise, done.promise]), role);
    if (!row) assert.fail(JSON.stringify(await status()));
    assert.equal(row.agentId, 'saved-' + role);
    pending = deferred();
    const context = { sessionPath: row.path, callToken: 'synthetic-' + row.sessionId };
    const listener = events.get(row.path);
    listener({ type: 'agent_start' }, row.path);
    const finish = () => {
      const message = { role: 'assistant', content: [{ type: 'text', text: 'Synthetic turn complete.' }], stopReason: 'stop' };
      listener({ type: 'message_end', message }, row.path);
      listener({ type: 'agent_end', messages: [message] }, row.path);
    };
    const selected = selections.get(row.sessionId).toolNames.filter(name => available.has(name));
    return { text, selected, call: (name, args = {}) => invoke(name, args, context), finish };
  }
  const status = () => invoke('math_research', { action: 'status', runId }).then(good);
  async function settle() {
    const task = await within(done.promise, 'task completion');
    assert.equal(task.status, 'completed', JSON.stringify(task));
    const result = await status();
    assert.equal(result.state, 'finished');
    return result;
  }
  const runDir = path.join(dataDir, 'research/runs', runId);
  const run = async () => JSON.parse(await fs.readFile(path.join(runDir, 'run.json')));
  return { dataDir, runDir, run, turn, settle, calls };
}

test('Timed Main and Worker navigate local subgoals; independent verification, folding and revoke use real Core', posixOnly, async t => {
  const h = await timedRun(t);
  const plan = await h.turn('main');
  for (const name of ['math_timed_subgoal', 'math_timed_assign', 'fact_graph_map', 'graph_neighbors']) assert.ok(plan.selected.includes(name));
  const create = args => plan.call('math_timed_subgoal', { action: 'create', ...args }).then(good);
  const first = await create({ subgoalId: 'sg-step-1', title: 'Establish base estimate', description: 'Prove lemma 1' });
  assert.equal(first.subgoal.status, 'active');
  const next = await create({ subgoalId: 'sg-step-2', title: 'Deduce main theorem', dependsOnSubgoalIds: ['sg-step-1'] });
  assert.deepEqual(next.subgoal.dependsOnSubgoalIds, ['sg-step-1']);
  const cycle = await plan.call('math_timed_subgoal', { action: 'update', subgoalId: 'sg-step-1', dependsOnSubgoalIds: ['sg-step-2'] });
  assert.equal(cycle.details.error.code, 'SUBGOAL_CYCLE_DETECTED');
  assert.deepEqual(good(await plan.call('fact_graph_map')).activeSubgoals.map(s => s.subgoalId), ['sg-step-1', 'sg-step-2']);
  const task = 'Prove the base estimate for sg-step-1.';
  assert.equal(good(await plan.call('math_timed_assign', { task })).assigned, true);
  plan.finish();

  const worker = await h.turn('worker');
  for (const name of ['fact_graph_map', 'graph_neighbors', 'math_subgoal_read']) assert.ok(worker.selected.includes(name));
  assert.ok(!worker.selected.includes('math_timed_subgoal'));
  assert.equal((await worker.call('math_timed_subgoal', { action: 'list' })).details.error.code, 'ROLE_DENIED');
  assert.equal(good(await worker.call('math_material_read', { path: 'TASK.md' })).content, task + '\n');
  assert.equal(good(await worker.call('math_subgoal_read', { action: 'list' })).counts.active, 2);
  assert.equal(good(await worker.call('math_subgoal_read', { action: 'get', subgoalId: 'sg-step-1' })).subgoal.title, 'Establish base estimate');
  assert.equal(good(await worker.call('fact_graph_map')).activeSubgoals.length, 2);
  const workerNb = good(await worker.call('graph_neighbors', { anchorId: 'sg-step-1', depth: 2 }));
  assert.equal(workerNb.anchor.kind, 'subgoal');
  assert.equal(workerNb.anchor.id, 'sg-step-1');
  assert.ok(workerNb.subgoals.some(s => s.subgoalId === 'sg-step-2'));
  const mem = good(await worker.call('gm_add', { kind: 'direction', claim: 'Unique phase2dscratch', links: { subgoal: 'sg-step-1' } }));
  assert.equal(good(await worker.call('gm_get', { id: mem.id })).entry.links.subgoal, 'sg-step-1');
  const submitted = good(await worker.call('fact_submit', {
    statement: 'Synthetic base estimate for sg-step-1', proof: 'Complete synthetic proof text for independent verification.',
  }));
  assert.equal(submitted.pending, true);
  worker.finish();

  const verifier = await h.turn('verifier');
  assert.deepEqual(verifier.selected, ['search_arxiv_theorems', 'math_material_read', 'math_verification_report']);
  assert.match(verifier.text, /^Project glossary\nglossary\.json\nCanonical predecessors\n/m);
  for (const [name, args] of [['fact_graph_map', {}], ['graph_neighbors', { anchorId: 'sg-step-1' }], ['fact_get', { fact_id: FID }],
    ['fact_search', { query: 'base' }], ['math_timed_subgoal', { action: 'list' }], ['math_subgoal_read', { action: 'list' }]]) {
    assert.equal((await verifier.call(name, args)).details.error.code, 'ROLE_DENIED', name);
  }
  good(await verifier.call('math_verification_report', {
    verdict: 'correct',
    verification_report: { summary: 'Synthetic proof verified.', critical_errors: [], gaps: [] },
    repair_hints: '',
  }));
  verifier.finish();
  const feedback = await h.turn('worker');
  const workerFacts = good(await feedback.call('fact_search', { query: 'base estimate' }));
  assert.equal(workerFacts.results.length, 1);
  const factId = workerFacts.results[0].fact_id;
  feedback.finish();
  (await h.turn('worker')).finish();
  const { call, finish } = await h.turn('main');
  const mainFact = good(await call('fact_get', { fact_id: factId }));
  assert.equal(mainFact.fact_id, factId);
  assert.match(mainFact.markdown, /base estimate/i);
  assert.deepEqual(mainFact.predecessors, []);
  const mainFactMissing = await call('fact_get', { fact_id: '0'.repeat(16) });
  assert.equal(mainFactMissing.isError, true);
  assert.equal(mainFactMissing.details.error.code, 'FACT_NOT_FOUND');

  const solved = good(await call('math_timed_subgoal', {
    action: 'solve', subgoalId: 'sg-step-1', factIds: [factId],
  }));
  assert.equal(solved.subgoal.status, 'solved');
  assert.deepEqual(solved.subgoal.solvedFactIds, [factId]);

  const recentDefault = good(await call('gm_recent', {}));
  assert.equal(recentDefault.entries.some(e => e.id === mem.id), false, 'solved subgoal memory must fold by default');

  const recentExpanded = good(await call('gm_recent', { include_folded: true }));
  assert.equal(recentExpanded.entries.some(e => e.id === mem.id), true, 'include_folded:true must expose folded memory');

  const searchDefault = good(await call('gm_search', { query: 'phase2dscratch' }));
  assert.equal(searchDefault.results_by_kind.direction.count, 0);
  const searchExpanded = good(await call('gm_search', { query: 'phase2dscratch', include_folded: true }));
  assert.equal(searchExpanded.results_by_kind.direction.count, 1);

  const nbStep2 = good(await call('graph_neighbors', {
    anchorId: 'sg-step-2', depth: 1,
  }));
  assert.ok(nbStep2.facts.some(f => f.fact_id === factId), 'solved prerequisite subgoal must bridge to its verified fact');
  assert.ok(nbStep2.edges.some(e => e.relation === 'solved_subgoal_fact' && e.from === 'sg-step-2' && e.to === factId));
  assert.equal(nbStep2.memories.some(m => m.id === mem.id), false, 'folded local memories must stay hidden across bridge');

  const revoked = good(await call('fact_revoke', {
    fact_id: factId, reason: 'Synthetic revocation for Phase 2D test',
  }));
  assert.deepEqual(revoked.reopenedSubgoals, ['sg-step-1']);
  const mainFactRevoked = await call('fact_get', { fact_id: factId });
  assert.equal(mainFactRevoked.isError, true);
  assert.equal(mainFactRevoked.details.error.code, 'FACT_REVOKED');

  const sg1After = good(await call('math_timed_subgoal', {
    action: 'get', subgoalId: 'sg-step-1',
  }));
  assert.equal(sg1After.subgoal.status, 'active');

  const recentAfterReopen = good(await call('gm_recent', {}));
  assert.equal(recentAfterReopen.entries.some(e => e.id === mem.id), true, 'reopened subgoal memory must unfold immediately');
  finish();
  await h.settle();
});

for (const concurrent of [false, true]) test(`Timed Core GM size refusal preserves other in-flight writes, concurrent=${concurrent}`, posixOnly, async t => {
  const held = deferred(), release = deferred();
  const h = await timedRun(t, async request => {
    if (request.operation === 'gm_add' && request.arguments.kind === 'direction') {
      held.resolve();
      await release.promise;
    }
  });
  const plan = await h.turn('main');
  good(await plan.call('math_timed_assign', { task: 'Check memory limits.' }));
  plan.finish();
  const worker = await h.turn('worker');
  const { projectId } = await h.run();
  // Fill one channel just below 1 MiB. The other channel must remain writable.
  const seed = `import sys, uuid
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from hana_math_engine.research import dispatch
for i in range(17):
    result = dispatch(Path(sys.argv[2]), {
        'schemaVersion': 1, 'requestId': str(uuid.uuid4()), 'operation': 'gm_add',
        'context': {'projectId': sys.argv[3], 'runId': 'run-seed', 'role': 'worker', 'author': 'opaque-fixture'},
        'arguments': {'kind': 'dead_end', 'claim': 'opaque' + 'x' * 59994},
    })
    assert result['ok'], result
`;
  await exec(process.env.PYTHON312 || 'python3.12', ['-I', '-S', '-B', '-c', seed, path.join(REPO, 'engine/src'), h.dataDir, projectId], { cwd: REPO, timeout: 15000 });
  const project = path.join(h.dataDir, 'context/projects', projectId);
  const gmFile = path.join(project, 'shared/global_memory/dead_end.jsonl'), before = await fs.readFile(gmFile);
  let other, retained = [];
  try {
    if (concurrent) {
      other = worker.call('gm_add', { kind: 'direction', claim: 'opaque held other mutation' });
      await within(held.promise, 'other mutation admitted');
      retained = (await h.run()).pendingMutations;
      assert.equal(retained.length, 1);
    }
    const refused = await worker.call('gm_add', { kind: 'dead_end', claim: 'opaque eighteenth ' + 'x'.repeat(59982) });
    assert.equal(refused.details.error.code, 'RESEARCH_RUNTIME_REJECTED');
    const own = h.calls.find(c => c.request.operation === 'gm_add' && c.request.arguments.kind === 'dead_end');
    assert.equal(own.envelope.ok, false);
    assert.equal(own.envelope.error.code, 'size_limit');
    assert.equal(Object.hasOwn(own.envelope.error, 'mutationState'), false);
    const meta = await h.run();
    assert.equal(meta.indeterminate, false);
    assert.deepEqual(meta.pendingMutations, retained);
    const dir = path.join(h.runDir, 'mutations');
    const receipts = await Promise.all((await fs.readdir(dir)).map(async name => {
      try { return JSON.parse(await fs.readFile(path.join(dir, name, 'receipt.json'))); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }));
    const failure = receipts.find(r => r?.ok === false && r.operation === 'gm_add');
    assert.equal(failure.coreError.code, 'size_limit');
    const journal = JSON.parse(await fs.readFile(path.join(project, 'research/control', own.request.requestId + '.json')));
    assert.equal(journal.state, 'ended');
    assert.deepEqual(journal.response, own.envelope);
    good(await worker.call('fact_search', { query: 'opaque' }));
  } finally {
    release.resolve();
    if (other) good(await other);
  }
  worker.finish();
  (await h.turn('worker')).finish();
  (await h.turn('worker')).finish();
  (await h.turn('main')).finish();
  const status = await h.settle();
  assert.equal(status.indeterminate, false);
  assert.equal(status.cleanupPending, false);
  assert.equal(status.candidateSettlement, null);
  assert.deepEqual((await h.run()).pendingMutations, []);
  assert.deepEqual(await fs.readFile(gmFile), before);
});
