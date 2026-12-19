// Phase 2D tests: Node App tool surface (math_subgoal, fact_graph_map, graph_neighbors),
// permissions & Verifier isolation, legacy Main session recovery compatibility (pre-Phase-1 & Phase-1 -> Phase-2),
// and full end-to-end Node -> real Python Core lifecycle (create, cycle reject, worker graph nav, solve, fold, bridge, revoke reopen).
// Synthetic software fixtures only; never uses an installed Host or real research data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { normalizeProjectCoreArguments } from '../packages/hana-math/project-core-access.mjs';
import { ensureProjectMainGoalTools, readProjectMainRecoveryReadiness } from '../packages/hana-math/project-main-session.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { RESEARCH_ROLE_TOOLS, researchAppToolNames } from '../packages/hana-math/research-bindings.mjs';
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

test('Phase 2D tool surface: schemas, readOnly permissions, strict validation and actionable error mapping', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2d-tools-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const calls = [];
  let invokeError = null;
  const researchStub = Object.fromEntries(
    ['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection']
      .map(name => [name, async () => ({})]),
  );
  researchStub.invoke = async (name, args, ctx) => {
    calls.push({ via: 'research', name, args: clone(args), ctx });
    if (invokeError) throw invokeError;
    return { ok: true, via: 'research', name };
  };
  const projectStub = Object.fromEntries(
    ['create', 'list', 'status', 'assign', 'start', 'stop', 'result', 'goal', 'mainGoal']
      .map(name => [name, async () => ({})]),
  );
  projectStub.handles = async () => true;
  projectStub.invoke = async (name, args, ctx) => {
    calls.push({ via: 'project', name, args: clone(args), ctx });
    if (invokeError) throw invokeError;
    return { ok: true, via: 'project', name };
  };

  const tools = new Map();
  const reg = await registerMathResearch(
    { dataDir, tools: { register: async def => { tools.set(def.name, def); return () => tools.delete(def.name); } } },
    researchStub,
    projectStub,
  );
  t.after(() => reg.dispose());

  // 1. Read-only permissions on fact_graph_map & graph_neighbors; no readOnly permission on math_subgoal
  assert.deepEqual(tools.get('fact_graph_map').sessionPermission, { readOnly: true });
  assert.deepEqual(tools.get('graph_neighbors').sessionPermission, { readOnly: true });
  assert.equal(Object.hasOwn(tools.get('math_subgoal'), 'sessionPermission'), false);

  // 2. gm_search / gm_recent accept boolean include_folded and reject non-boolean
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

  // 3. Valid math_subgoal actions forward cleanly through project.invoke
  const validSubgoalInputs = [
    { action: 'create', title: 'Prove bound', subgoalId: 'sg-bound', description: 'details', dependsOnFactIds: [FID], dependsOnSubgoalIds: ['sg-prev'] },
    { action: 'update', subgoalId: 'sg-bound', title: 'Updated bound' },
    { action: 'solve', subgoalId: 'sg-bound', factIds: [FID, FID2] },
    { action: 'abandon', subgoalId: 'sg-bound', reason: 'Dead end' },
    { action: 'reopen', subgoalId: 'sg-bound', reason: 'Retry' },
    { action: 'list' },
    { action: 'list', status: 'active' },
    { action: 'list', status: 'delegated' },
    { action: 'get', subgoalId: 'sg-bound' },
  ];
  for (const input of validSubgoalInputs) {
    const res = await tools.get('math_subgoal').execute({ ...input, context: origin });
    assert.equal(res.isError, false, JSON.stringify(input));
    assert.equal(calls.at(-1).via, 'project');
    assert.equal(calls.at(-1).name, 'math_subgoal');
    assert.deepEqual(calls.at(-1).args, input);
  }

  // 4. Strictly flat & invalid math_subgoal / fact_graph_map / graph_neighbors inputs are rejected before service dispatch
  const callsBeforeReject = calls.length;
  const badInputs = [
    ['math_subgoal', { action: 'create', title: 'Nested', parentSubgoalId: 'sg-parent' }],
    ['math_subgoal', { action: 'create', title: '   ' }],
    ['math_subgoal', { action: 'create', title: 'Bad id', subgoalId: 'not-sg' }],
    ['math_subgoal', { action: 'update', subgoalId: 'sg-1' }],
    ['math_subgoal', { action: 'solve', subgoalId: 'sg-1', factIds: [] }],
    ['math_subgoal', { action: 'abandon', subgoalId: 'sg-1', reason: '   ' }],
    ['math_subgoal', { action: 'reopen', subgoalId: 'sg-1' }],
    ['math_subgoal', { action: 'list', status: 'bogus' }],
    ['math_subgoal', { action: 'list', subgoalId: 'sg-1' }],
    ['math_subgoal', { action: 'get' }],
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

  // 5. Core error codes map to clean user-facing messages
  const expectedMessages = [
    ['math_subgoal', { action: 'get', subgoalId: 'sg-missing' }, 'SUBGOAL_NOT_FOUND', /No subgoal/i],
    ['math_subgoal', { action: 'create', subgoalId: 'sg-dup', title: 'Dup' }, 'SUBGOAL_CONFLICT', /already exists/i],
    ['math_subgoal', { action: 'update', subgoalId: 'sg-1', dependsOnSubgoalIds: ['sg-2'] }, 'SUBGOAL_CYCLE_DETECTED', /cycle/i],
    ['math_subgoal', { action: 'solve', subgoalId: 'sg-1', factIds: [FID] }, 'SUBGOAL_INVALID_STATE', /not permitted.*status/i],
    ['math_subgoal', { action: 'create', title: 'Huge' }, 'SUBGOAL_TEXT_LIMIT', /32 KiB.*limit/i],
    ['math_subgoal', { action: 'solve', subgoalId: 'sg-1', factIds: [FID] }, 'FACT_REVOKED', /revoked/i],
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
  invokeError = null;
});

test('Phase 2D role table and project-core-access allow Main/Worker graph nav, Main-only subgoal mutations, and strictly isolate Verifier', () => {
  assert.ok(RESEARCH_ROLE_TOOLS.main.includes('fact_graph_map'));
  assert.ok(RESEARCH_ROLE_TOOLS.main.includes('graph_neighbors'));
  assert.ok(RESEARCH_ROLE_TOOLS.main.includes('math_subgoal'));

  assert.ok(RESEARCH_ROLE_TOOLS.worker.includes('fact_graph_map'));
  assert.ok(RESEARCH_ROLE_TOOLS.worker.includes('graph_neighbors'));
  assert.equal(RESEARCH_ROLE_TOOLS.worker.includes('math_subgoal'), false);

  assert.deepEqual(researchAppToolNames('verifier'), ['search_arxiv_theorems', 'math_material_read', 'math_verification_report']);

  assert.deepEqual(normalizeProjectCoreArguments('subgoal_create', { title: 'Step 1', dependsOnFactIds: [FID] }), { title: 'Step 1', dependsOnFactIds: [FID] });
  assert.deepEqual(normalizeProjectCoreArguments('subgoal_update', { subgoalId: 'sg-1', title: 'Step 1b' }), { subgoalId: 'sg-1', title: 'Step 1b' });
  assert.deepEqual(normalizeProjectCoreArguments('subgoal_solve', { subgoalId: 'sg-1', factIds: [FID] }), { subgoalId: 'sg-1', factIds: [FID] });
  assert.deepEqual(normalizeProjectCoreArguments('subgoal_abandon', { subgoalId: 'sg-1', reason: 'Dead end' }), { subgoalId: 'sg-1', reason: 'Dead end' });
  assert.deepEqual(normalizeProjectCoreArguments('subgoal_reopen', { subgoalId: 'sg-1', reason: 'Reopen' }), { subgoalId: 'sg-1', reason: 'Reopen' });
  assert.deepEqual(normalizeProjectCoreArguments('fact_graph_map', { include_solved_subgoals: true }), { include_solved_subgoals: true });
  assert.deepEqual(normalizeProjectCoreArguments('graph_neighbors', { anchorId: 'sg-1', depth: 2, include_folded: true, include_verified: false }),
    { anchorId: 'sg-1', depth: 2, include_folded: true, include_verified: false });
  assert.deepEqual(normalizeProjectCoreArguments('gm_search', { query: 'q', include_folded: true }), { query: 'q', include_folded: true });
  assert.deepEqual(normalizeProjectCoreArguments('gm_recent', { include_folded: true }), { include_folded: true });
});

test('Pre-Phase-1 and Phase-1 Main sessions recover once file access is scoped', async () => {
  const builtins = ['read', 'web_search', 'web_fetch', 'subagent', 'subagent_reply', 'subagent_message', 'subagent_close', 'wait_for_tasks', 'current_status', 'loop_control'];
  const historicalSets = [
    {
      label: 'pre-Phase-1 (7 app tools)',
      savedApp: ['gm_add', 'gm_search', 'fact_search', 'fact_revoke', 'search_arxiv_theorems', 'math_assign', 'math_project', 'math_goal_main'],
    },
    {
      label: 'Phase-1 (9 app tools)',
      savedApp: ['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_revoke', 'search_arxiv_theorems', 'math_assign', 'math_project', 'math_goal_main'],
    },
    {
      label: 'Phase-2 (12 app tools)',
      savedApp: ['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'search_arxiv_theorems', 'math_assign', 'math_project', 'math_goal_main'],
    },
  ];
  const currentApp = [
    'gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_prune', 'fact_unprune',
    'fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search',
    'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'math_explore', 'search_arxiv_theorems',
    'math_material_read', 'math_assign', 'math_project', 'math_project_main', 'math_proof_refinement', 'submit_refinement_review', 'math_goal_main',
  ];

  for (const { label, savedApp } of historicalSets) {
    let liveTools = [...builtins, ...savedApp];
    const identity = {
      sessionId: `legacy-${label.slice(0, 7)}`, path: `/fixture/${label.slice(0, 7)}.jsonl`, agentId: 'hana-math-main',
      cwd: '/fixture/projects/legacy/main', namespace: 'home', ownerPluginId: APP, visibility: 'public',
    };
    const profiles = {
      async getRoleModel() { return { role: 'main', agentId: identity.agentId, model, source: 'saved-role', instanceState: 'active' }; },
      async getRoleToolStatus() { return { role: 'main', agentId: identity.agentId, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
    };
    const sdk = createAppSdk({
      dataDir: '/fixture/data', models: {}, hooks: {}, media: {}, providers: {}, storage: { global: {}, agent: () => ({}) },
      tools: { async list() { return currentApp.map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } })); } },
      bus: {
        async request(verb, input) {
          if (verb === 'model:list') return { models: [model] };
          if (verb === 'session:get') return { session: { ...identity, modelId: null, sessionKind: 'math-project:legacy' } };
          if (verb === 'session:list') {
            const { namespace: _, ...row } = identity;
            return { sessions: [{ ...row, modelId: null, kind: 'math-project:legacy', lifecycle: 'active' }] };
          }
          if (verb === 'session:context') return { sessionId: identity.sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
          if (verb === 'session:tool-selection') return { sessionId: identity.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
          if (verb === 'session:set-active-tools') {
            liveTools = [...input.toolNames];
            return { sessionId: identity.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
          }
          assert.fail(`Unexpected bus verb: ${verb}`);
        },
      },
    });
    const binding = {
      ...identity, state: 'ready', identityConfirmed: true, sessionPath: identity.path, kind: 'math-project:legacy',
      model, sessionModel: model,
      toolSelection: { sessionId: identity.sessionId, requested: [...liveTools], resolved: [...liveTools], effective: 'current', pendingToolNames: null },
    };

    await assert.rejects(readProjectMainRecoveryReadiness(sdk, { profiles, binding }), { code: 'TOOL_SELECTION_UNCONFIRMED' });

    const ensured = await ensureProjectMainGoalTools(sdk, { profiles, binding });
    assert.equal(ensured.state, 'ready');
    assert.ok(!liveTools.includes('read'));
    const readiness = await readProjectMainRecoveryReadiness(sdk, { profiles, binding: { ...binding, toolSelection: ensured.selection } });
    assert.equal(readiness.ready, true, label);
    for (const toolName of ['math_material_read', 'fact_get', 'fact_graph_map', 'graph_neighbors', 'math_subgoal']) {
      assert.ok(ensured.selection.requested.includes(toolName), `${label} should upgrade to include ${toolName}`);
      assert.ok(liveTools.includes(toolName), `${label} live tools should include ${toolName}`);
    }
  }
});

test('Phase 2D end-to-end: Project Main + Worker + Verifier + real Python Core (subgoal CRUD, cycle reject, graph nav, folding, bridge, revoke reopen)', posixOnly, async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-subgoal-2d-')));
  const dataDir = path.join(root, 'data');
  const packageRoot = path.join(root, 'package');
  const available = new Map(), sessions = new Map(), selections = new Map(), tasks = new Map(), schedules = new Map(), runtime = new Map();
  const hostSessionsByPath = new Map();
  const events = new Map();
  const sent = new Map();
  let research = null, projects = null, owner = null, registration = null;

  t.after(async () => {
    try {
      await projects?.dispose();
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
  const completions = new Map();
  let pendingWorkerSend = deferred();
  let pendingVerifierSend = deferred();
  let workerRunDone = deferred();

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
        sent.set(sessionId, { row, text });
        if (row.agentId === 'saved-worker') pendingWorkerSend.resolve(row);
        if (row.agentId === 'saved-verifier') pendingVerifierSend.resolve(row);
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
        const isRoot = value.scope === 'session';
        const caller = value.callToken === origin.callToken
          ? { sessionId: 'creator-stable', path: origin.sessionPath }
          : [...sessions.values()].find(s => s.agentId === 'saved-main') ?? { sessionId: 'creator-stable', path: origin.sessionPath };
        const row = {
          ...value, taskId, pluginId: APP, status: 'pending', handlerKey: value.handlerKey ?? null,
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
        if (row.metadata?.projectId && completions.has(row.metadata.projectId)) completions.get(row.metadata.projectId).resolve(row);
        if (row.scope === 'session' && completions.has('worker-run')) completions.get('worker-run').resolve(row);
        return clone(row);
      },
      async fail(id, error) {
        const row = tasks.get(id);
        row.status = 'failed';
        row.error = error;
        if (row.metadata?.projectId && completions.has(row.metadata.projectId)) completions.get(row.metadata.projectId).resolve(row);
        if (row.scope === 'session' && completions.has('worker-run')) completions.get('worker-run').resolve(row);
        return clone(row);
      },
    },
    runtime: {
      async start(input) {
        const isFrame = input.args[3]?.endsWith('research_read_frame.py');
        let requestId;
        if (isFrame) {
          requestId = input.args[5];
        } else {
          const request = JSON.parse(await fs.readFile(input.args.at(-2), 'utf8'));
          requestId = request.requestId;
        }
        await exec(process.env.PYTHON312 || 'python3.12', input.args, { cwd: input.cwd, timeout: 15000 });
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
  projects = await createProjectService(port, { pool: null,
    contexts, profiles, createCore, research,
    literature: { async search() { return { results: [] }; } },
  });
  registration = await registerMathResearch(port, research, projects);

  // 1. Create a real project; verify Main session gets Phase 2 tools
  const created = good(await available.get('math_project').execute({
    action: 'create',
    problem: 'Synthetic Phase 2D end-to-end problem',
    workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 },
    context: origin,
  }));
  const projectId = created.projectId;
  const setupDone = deferred();
  completions.set(projectId, setupDone);
  const setupSchedule = [...schedules.values()].find(s => s.payload?.projectId === projectId);
  assert.ok(setupSchedule, 'project setup schedule should exist');
  await handlers.get(setupSchedule.handlerKey).run({ kind: 'schedule', scheduleId: setupSchedule.scheduleId, input: clone(setupSchedule.payload) });
  await within(setupDone.promise, 'setupDone');
  const status = good(await available.get('math_project').execute({ action: 'status', projectId, context: origin }));
  assert.equal(status.state, 'ready', JSON.stringify(status));
  const mainContext = { sessionPath: status.main.sessionPath, callToken: 'synthetic-main-token' };
  const mainSelection = selections.get(status.main.sessionId);
  const mainGraphTools = ['fact_frontier', 'fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_prune', 'fact_pruned_search', 'fact_unprune'];
  for (const name of ['fact_graph_map', 'graph_neighbors', 'math_subgoal', ...mainGraphTools]) {
    assert.ok(mainSelection.toolNames.includes(name), `Main tool selection missing ${name}`);
  }

  // 2. Main creates two flat subgoals (sg-step-1 -> sg-step-2) and rejects a cycle
  const sg1 = good(await available.get('math_subgoal').execute({
    action: 'create', subgoalId: 'sg-step-1', title: 'Establish base estimate', description: 'Prove lemma 1',
    context: mainContext,
  }));
  assert.equal(sg1.subgoal.subgoalId, 'sg-step-1');
  assert.equal(sg1.subgoal.status, 'active');

  const sg2 = good(await available.get('math_subgoal').execute({
    action: 'create', subgoalId: 'sg-step-2', title: 'Deduce main theorem', dependsOnSubgoalIds: ['sg-step-1'],
    context: mainContext,
  }));
  assert.deepEqual(sg2.subgoal.dependsOnSubgoalIds, ['sg-step-1']);

  const cycleRes = await available.get('math_subgoal').execute({
    action: 'update', subgoalId: 'sg-step-1', dependsOnSubgoalIds: ['sg-step-2'],
    context: mainContext,
  });
  assert.equal(cycleRes.isError, true);
  assert.equal(cycleRes.details.error.code, 'SUBGOAL_CYCLE_DETECTED');

  const mainMap = good(await available.get('fact_graph_map').execute({ context: mainContext }));
  assert.deepEqual(mainMap.activeSubgoals.map(s => s.subgoalId), ['sg-step-1', 'sg-step-2']);

  // 3. Main tests non-blocking assign advisory, then binds worker-1 to sg-step-1 and starts a worker run
  const unboundAssigned = good(await available.get('math_assign').execute({
    task: 'Temporary unbound probe', context: mainContext,
  }));
  assert.equal(unboundAssigned.subgoalId, null);
  assert.match(unboundAssigned.advisory, /sg-step-1, sg-step-2/);

  const explicitUnbind = good(await available.get('math_assign').execute({
    task: 'Explicitly unbound task', subgoalId: null, context: mainContext,
  }));
  assert.equal(explicitUnbind.subgoalId, null);
  assert.equal(Object.hasOwn(explicitUnbind, 'advisory'), false);

  const assigned = good(await available.get('math_assign').execute({
    task: 'Prove base estimate for sg-step-1', subgoalId: 'sg-step-1', context: mainContext,
  }));
  assert.equal(assigned.subgoalId, 'sg-step-1');
  assert.equal(assigned.subgoalTitle, 'Establish base estimate');
  assert.equal(Object.hasOwn(assigned, 'advisory'), false);

  const started = good(await available.get('math_project_main').execute({
    action: 'start', projectId, context: mainContext,
  }));
  completions.set('worker-run', workerRunDone);
  const runSchedule = [...schedules.values()].find(s => s.payload?.runId === started.runId);
  assert.ok(runSchedule, 'worker run schedule should exist');
  await handlers.get(runSchedule.handlerKey).run({ kind: 'schedule', scheduleId: runSchedule.scheduleId, input: clone(runSchedule.payload) });

  const workerSession = await within(pendingWorkerSend.promise, 'workerSend1');
  const workerContext = { sessionPath: workerSession.path, callToken: 'synthetic-worker-token' };
  const workerSelection = selections.get(workerSession.sessionId);
  assert.ok(workerSelection.toolNames.includes('fact_graph_map'));
  assert.ok(workerSelection.toolNames.includes('graph_neighbors'));
  assert.ok(workerSelection.toolNames.includes('math_subgoal_read'), 'Worker must receive read-only math_subgoal_read');
  assert.equal(workerSelection.toolNames.includes('math_subgoal'), false, 'Worker must NOT receive math_subgoal');
  for (const name of mainGraphTools)
    assert.equal(workerSelection.toolNames.includes(name), ['fact_closure', 'fact_diff'].includes(name), name);
  const workerKickoffText = sent.get(workerSession.sessionId)?.text ?? '';
  assert.match(workerKickoffText, /Bound subgoal sg-step-1/);
  assert.match(workerKickoffText, /check current guidance and any bound subgoal/);

  // 4. Inside worker turn:
  // (a) Worker calling math_subgoal directly is denied
  const workerSubgoalDenied = await available.get('math_subgoal').execute({ action: 'list', context: workerContext });
  assert.equal(workerSubgoalDenied.isError, true);
  assert.equal(workerSubgoalDenied.details.error.code, 'ROLE_DENIED');

  // (a2) Worker calling read-only math_subgoal_read succeeds against real Python Core
  const workerSgList = good(await available.get('math_subgoal_read').execute({ action: 'list', context: workerContext }));
  assert.equal(workerSgList.counts.active, 2);
  const workerSgGet = good(await available.get('math_subgoal_read').execute({ action: 'get', subgoalId: 'sg-step-1', context: workerContext }));
  assert.equal(workerSgGet.subgoal.title, 'Establish base estimate');

  // (b) Worker reads fact_graph_map and graph_neighbors (exercises workerObservationMatches on macOS!)
  const workerMap = good(await available.get('fact_graph_map').execute({ context: workerContext }));
  assert.equal(workerMap.activeSubgoals.length, 2);

  const workerNb = good(await available.get('graph_neighbors').execute({
    anchorId: 'sg-step-1', depth: 2, context: workerContext,
  }));
  assert.equal(workerNb.anchor.kind, 'subgoal');
  assert.equal(workerNb.anchor.id, 'sg-step-1');
  assert.ok(workerNb.subgoals.some(s => s.subgoalId === 'sg-step-2'));

  // (c) Worker publishes a process memory (auto-stamped to sg-step-1) and submits a fact
  const mem = good(await available.get('gm_add').execute({
    kind: 'direction', claim: 'Unique step-1 scratch token phase2dscratch', context: workerContext,
  }));
  const memFull = good(await available.get('gm_get').execute({ id: mem.id, context: workerContext }));
  assert.equal(memFull.entry.links.subgoal, 'sg-step-1');

  const submitted = good(await available.get('fact_submit').execute({
    statement: 'Synthetic base estimate for sg-step-1',
    proof: 'Complete synthetic proof text for Phase 2D verification.',
    context: workerContext,
  }));
  assert.equal(submitted.pending, true);

  const emitEnd = (sessionPath, startFirst = false) => {
    const listener = events.get(sessionPath);
    assert.ok(listener, `No bus listener for ${sessionPath}`);
    if (startFirst) listener({ type: 'agent_start' }, sessionPath);
    const message = { role: 'assistant', content: [{ type: 'text', text: 'Synthetic turn complete.' }], stopReason: 'stop' };
    listener({ type: 'message_end', message }, sessionPath);
    listener({ type: 'agent_end', messages: [message] }, sessionPath);
  };

  // End worker turn -> triggers Verifier turn
  pendingWorkerSend = deferred();
  emitEnd(workerSession.path);
  const verifierSession = await within(pendingVerifierSend.promise, 'verifierSend');
  const verifierContext = { sessionPath: verifierSession.path, callToken: 'synthetic-verifier-token' };
  const verifierSelection = selections.get(verifierSession.sessionId);
  assert.equal(verifierSelection.toolNames.includes('fact_graph_map'), false, 'Verifier must stay isolated');
  assert.equal(verifierSelection.toolNames.includes('graph_neighbors'), false, 'Verifier must stay isolated');
  assert.equal(verifierSelection.toolNames.includes('math_subgoal'), false, 'Verifier must stay isolated');
  assert.equal(verifierSelection.toolNames.includes('fact_get'), false, 'Verifier must stay isolated');
  assert.equal(verifierSelection.toolNames.includes('fact_search'), false, 'Verifier must stay isolated');
  for (const name of mainGraphTools) assert.equal(verifierSelection.toolNames.includes(name), false, `Verifier must NOT receive ${name}`);
  assert.match(sent.get(verifierSession.sessionId).text, /^Project glossary\nglossary\.json\nCanonical predecessors\n/m);

  // Verifier calling graph_neighbors, fact_graph_map, or fact_get is denied
  assert.equal((await available.get('fact_graph_map').execute({ context: verifierContext })).isError, true);
  assert.equal((await available.get('graph_neighbors').execute({ anchorId: 'sg-step-1', context: verifierContext })).isError, true);
  assert.equal((await available.get('fact_get').execute({ fact_id: '0'.repeat(16), context: verifierContext })).isError, true);

  // Verifier accepts the candidate -> creates verified fact F1
  good(await available.get('math_verification_report').execute({
    verdict: 'correct',
    verification_report: { summary: 'Synthetic proof verified.', critical_errors: [], gaps: [] },
    repair_hints: '',
    context: verifierContext,
  }));
  emitEnd(verifierSession.path);

  // Wait for worker feedback turn and finish worker round cleanly
  await within(pendingWorkerSend.promise, 'workerSend2');
  const workerFacts = good(await available.get('fact_search').execute({ query: 'base estimate', context: workerContext }));
  assert.equal(workerFacts.results.length, 1);
  const factId = workerFacts.results[0].fact_id;
  const workerClosure = good(await available.get('fact_closure').execute({ fact_ids: [factId], context: workerContext }));
  const workerFull = good(await available.get('fact_closure').execute({ fact_ids: [factId], mode: 'full', context: workerContext }));
  assert.equal(workerFull.nodes[0].statement, workerFacts.results[0].statement);
  assert.ok(!('statement' in workerClosure.nodes[0]));
  const workerDiff = good(await available.get('fact_diff').execute({ left: [factId], right: [factId], context: workerContext }));
  for (const [op, input] of [['fact_prune_preview', { fact_ids: [factId] }], ['fact_frontier', {}]]) {
    const denied = await available.get(op).execute({ ...input, context: workerContext });
    assert.equal(denied.details.error.code, 'ROLE_DENIED');
  }
  emitEnd(workerSession.path, true);
  await within(workerRunDone.promise, 'workerRunDone');

  // 5. Main reads full fact via fact_get (including missing -> FACT_NOT_FOUND), then solves sg-step-1 with F1
  const mainFact = good(await available.get('fact_get').execute({ fact_id: factId, context: mainContext }));
  assert.equal(mainFact.fact_id, factId);
  assert.match(mainFact.markdown, /base estimate/i);
  assert.deepEqual(mainFact.predecessors, []);
  const mainFactMissing = await available.get('fact_get').execute({ fact_id: '0'.repeat(16), context: mainContext });
  assert.equal(mainFactMissing.isError, true);
  assert.equal(mainFactMissing.details.error.code, 'FACT_NOT_FOUND');

  // Exercise Main's reversible graph operations before F1 becomes a solved subgoal's witness.
  const frontier = good(await available.get('fact_frontier').execute({ context: mainContext }));
  assert.deepEqual(frontier.frontier.map(f => f.fact_id), [factId]);
  assert.equal(frontier.frontier[0].closure_size, 1);
  const closure = good(await available.get('fact_closure').execute({ fact_ids: [factId], context: mainContext }));
  assert.deepEqual(closure.closure, [factId]);
  assert.deepEqual(closure, workerClosure);
  const diff = good(await available.get('fact_diff').execute({ left: [factId], right: [factId], context: mainContext }));
  assert.deepEqual(diff.shared, [factId]);
  assert.deepEqual(diff, workerDiff);
  assert.deepEqual(diff.left_only, []);
  assert.deepEqual(diff.right_only, []);

  const preview = good(await available.get('fact_prune_preview').execute({ fact_ids: [factId], context: mainContext }));
  assert.deepEqual(preview.prunable, [factId]);
  const pruned = good(await available.get('fact_prune').execute({
    fact_ids: preview.prunable, reason: 'Set aside the base estimate', context: mainContext,
  }));
  assert.deepEqual(pruned.pruned, [factId]);
  const prunedMap = good(await available.get('fact_graph_map').execute({ context: mainContext }));
  assert.deepEqual(prunedMap.facts, []);
  const archive = good(await available.get('fact_pruned_search').execute({ query: 'base estimate', context: mainContext }));
  assert.deepEqual(archive.results.map(f => f.fact_id), [factId]);
  assert.equal(archive.results[0].restorable, true);
  assert.deepEqual(archive.results[0].restore_requires, []);
  const restored = good(await available.get('fact_unprune').execute({
    fact_ids: [factId], reason: 'Use the base estimate for sg-step-1', context: mainContext,
  }));
  assert.deepEqual(restored.unpruned, [factId]);
  const restoredMap = good(await available.get('fact_graph_map').execute({ context: mainContext }));
  assert.deepEqual(restoredMap.facts.map(f => f.fact_id), [factId]);

  const solved = good(await available.get('math_subgoal').execute({
    action: 'solve', subgoalId: 'sg-step-1', factIds: [factId], context: mainContext,
  }));
  assert.equal(solved.subgoal.status, 'solved');
  assert.deepEqual(solved.subgoal.solvedFactIds, [factId]);

  const recentDefault = good(await available.get('gm_recent').execute({ context: mainContext }));
  assert.equal(recentDefault.entries.some(e => e.id === mem.id), false, 'solved subgoal memory must fold by default');

  const recentExpanded = good(await available.get('gm_recent').execute({ include_folded: true, context: mainContext }));
  assert.equal(recentExpanded.entries.some(e => e.id === mem.id), true, 'include_folded:true must expose folded memory');

  const searchDefault = good(await available.get('gm_search').execute({ query: 'phase2dscratch', context: mainContext }));
  assert.equal(searchDefault.results_by_kind.direction.count, 0);
  const searchExpanded = good(await available.get('gm_search').execute({ query: 'phase2dscratch', include_folded: true, context: mainContext }));
  assert.equal(searchExpanded.results_by_kind.direction.count, 1);

  // 6. graph_neighbors around sg-step-2 bridges solved sg-step-1 directly to verified F1 without leaking folded memory
  const nbStep2 = good(await available.get('graph_neighbors').execute({
    anchorId: 'sg-step-2', depth: 1, context: mainContext,
  }));
  assert.ok(nbStep2.facts.some(f => f.fact_id === factId), 'solved prerequisite subgoal must bridge to its verified fact');
  assert.ok(nbStep2.edges.some(e => e.relation === 'solved_subgoal_fact' && e.from === 'sg-step-2' && e.to === factId));
  assert.equal(nbStep2.memories.some(m => m.id === mem.id), false, 'folded local memories must stay hidden across bridge');

  // 7. Main revokes F1 -> sg-step-1 mechanically reopens and its local memory immediately unfolds!
  const revoked = good(await available.get('fact_revoke').execute({
    fact_id: factId, reason: 'Synthetic revocation for Phase 2D test', context: mainContext,
  }));
  assert.deepEqual(revoked.reopenedSubgoals, ['sg-step-1']);
  const mainFactRevoked = await available.get('fact_get').execute({ fact_id: factId, context: mainContext });
  assert.equal(mainFactRevoked.isError, true);
  assert.equal(mainFactRevoked.details.error.code, 'FACT_REVOKED');

  const sg1After = good(await available.get('math_subgoal').execute({
    action: 'get', subgoalId: 'sg-step-1', context: mainContext,
  }));
  assert.equal(sg1After.subgoal.status, 'active');

  const recentAfterReopen = good(await available.get('gm_recent').execute({ context: mainContext }));
  assert.equal(recentAfterReopen.entries.some(e => e.id === mem.id), true, 'reopened subgoal memory must unfold immediately');
});
