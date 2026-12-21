// Offline entry smoke: import the actual production dependency graph and execute
// setup over public SDK fixtures with an empty temporary App-data directory.
// This is not a real Host, session, permission, runtime or model acceptance test.
import test from 'node:test';
import { projectResearchTools } from './helpers/research-tool-names.mjs';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const appRoot = new URL('../packages/hana-math/', import.meta.url);
async function awaitBusinessReady(tool) {
  const end = performance.now() + 3000;
  while (performance.now() < end) {
    const result = await tool.execute({ action: 'status' });
    if (!result.isError) return;
    assert.equal(result.details.error.code, 'MATH_BOOTSTRAP_PENDING');
    await delay(3);
  }
  assert.fail('App business preparation did not complete');
}

test('production index and project dependencies import and register through the actual defineApp without inference', async (t) => {
  const entry = await import(new URL('index.js', appRoot));
  const project = await import(new URL('project-service.mjs', appRoot));
  const main = await import(new URL('project-main-session.mjs', appRoot));
  assert.equal(entry.name, 'hana-math'); assert.equal(typeof entry.default.apply, 'function');
  assert.equal(typeof project.createProjectService, 'function'); assert.equal(typeof main.createProjectMainSession, 'function');
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-project-entry-')));
  const tools = new Map(), routes = [], disposers = [], calls = [];
  const origin = Object.freeze({ callToken: 'opaque-fixture-token', sessionPath: '/fixture/owner.jsonl' });
  const second = { sessionPath: '/fixture/other.jsonl', callToken: 'second-token' };
  const sessions = new Map([
    [origin.sessionPath, { sessionId: 'owner', path: origin.sessionPath, ownerPluginId: null }],
    [second.sessionPath, { sessionId: 'other', path: second.sessionPath, ownerPluginId: 'other-app' }],
    ['/fixture/internal.jsonl', { sessionId: 'internal-main', path: '/fixture/internal.jsonl', agentId: 'saved-main',
      lifecycle: 'active', visibility: 'public', ownerPluginId: 'hana-math' }],
  ]);
  t.after(async () => {
    for (const dispose of disposers) await dispose();
    // The SDK does not expose App shutdown. A queued tool-metrics flush may still create telemetry/.
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  });
  const unused = (name) => async () => { assert.fail(`Unexpected Host operation during setup: ${name}`); };
  function registration() {
    const dispose = () => {};
    dispose.ready = Promise.resolve(); dispose.disposeAsync = async () => dispose();
    disposers.push(dispose); return dispose;
  }
  const tasks = Object.fromEntries(['create', 'schedule', 'unschedule', 'get', 'complete', 'fail', 'getDelivery'].map((name) => [name, unused(`tasks.${name}`)]));
  Object.assign(tasks, {
    async registerHandler(name) { calls.push(['tasks.registerHandler', name]); return registration(); },
    async list() { calls.push(['tasks.list']); return []; },
    async listSchedules() { calls.push(['tasks.listSchedules']); return []; },
  });
  const context = { dataDir, tasks,
    models: {}, media: {}, providers: {}, hooks: {}, runtime: {}, resources: {}, network: { fetch: unused('network.fetch') },
    bus: { async request(verb, input) {
      if (verb === 'session:list') {
        assert.equal(input.scope, 'own'); assert.ok(input.agentId);
        return { sessions: [...sessions.values()].filter(s => s.ownerPluginId === 'hana-math' && s.agentId === input.agentId) };
      }
      if (verb === 'agent:list') return { agents: [] };
      if (verb === 'role:list') return { roles: [] };
      assert.equal(verb, 'session:get'); calls.push(['bus.request', verb]);
      const row = sessions.get(input.sessionPath);
      if (input.scope === 'all') assert.deepEqual(input, { scope: 'all', sessionPath: input.sessionPath });
      else if (row?.ownerPluginId !== 'hana-math') return { session: null };
      return { session: structuredClone(row ?? null) };
    }, subscribe: unused('bus.subscribe') },
    storage: { global: { async get(key, fallback) { return fallback; }, set: unused('storage.set') }, agent: () => assert.fail('No Agent storage is read without a binding') },
    tools: { async register(tool) { assert.equal(tools.has(tool.name), false); tools.set(tool.name, tool); return registration(); } },
    routes: { async register(register) { assert.equal(routes.length, 0, 'one registrar'); register({ get(route) { routes.push(['GET', route]); }, post(route) { routes.push(['POST', route]); } }); return registration(); } },
    documents: { read: unused('documents.read'), requestView: unused('documents.requestView') },
    launchArgs: { async get(name) { assert.equal(name, 'core-self-test'); return false; } },
    logger: { info: unused('logger.info'), warn: unused('logger.warn'), error: unused('logger.error') },
  };
  const retired = 'project-before-objectives';
  const legacyDir = path.join(dataDir, 'research/projects', retired);
  await fs.mkdir(legacyDir, { recursive: true });
  await fs.writeFile(path.join(legacyDir, 'project.json'), JSON.stringify({ projectId: retired, schemaVersion: 2, revision: 1, state: 'ready', researchers: [] }));
  await entry.default.apply(context);
  const registered = calls.length;
  await assert.rejects(entry.default.apply({ ...context }), { code:'HANA_MATH_DUPLICATE_SETUP' });
  assert.equal(calls.length, registered);
  await assert.rejects(fs.lstat(path.join(dataDir,'research/core-calls')), {code:'ENOENT'});
  assert.equal(projectResearchTools.length, 57);
  assert.deepEqual([...tools.keys()], ['math_context', 'math_dashboard_view', ...projectResearchTools,
    'math_paper', 'paper_source_graph', 'paper_source_memory', 'paper_file', 'paper_writer_file', 'paper_review_file', 'paper_citation_file', 'paper_reader_file',
    'paper_compile', 'paper_review_submit', 'paper_ledger_update', 'paper_dispatch', 'paper_deliver',
    'start_refinement', 'submit_refinement_review', 'create_paper_from_artifact', 'fork_project_from_proof', 'manage_proof_artifact', 'decide_refinement_review',
    'math_horizons_dialogue', 'math_horizons', 'math_horizons_write', 'math_horizons_curate', 'math_horizons_sources', 'math_horizons_contact', 'math_horizons_handoff', 'math_settings']);
  assert.deepEqual(tools.get('math_dashboard_view').view, { providerId: 'app:hana-math/live-dashboard' });
  const { LIVE_ACTIVATE, LIVE_ROUTE, livePaths } = await import(new URL('ui/dashboard/live-protocol.mjs', appRoot));
  assert.deepEqual(routes, [['GET', '/panel'], ['GET', '/editor/role/:id'], ['POST', '/editor/role/:id'],
    ['GET', '/settings/tex'], ['POST', '/settings/tex'], ['POST', '/settings/tex/test'],
    ...[LIVE_ACTIVATE, ...livePaths.map(p => LIVE_ROUTE + p), `${LIVE_ROUTE}/api/fact/:factId`].map(p => ['GET', p]),
    ['GET', '/workspace-monitor/current'], ...livePaths.map(p => ['GET', `/workspace-monitor${p}`]),
    ['GET', '/workspace-monitor/api/fact/:factId'], ['POST', '/workspace-monitor/select'],
    ['GET', '/workspace-monitor/api/proof-artifacts'], ['GET', '/workspace-monitor/api/proof-artifacts/:artifactId'],
    ['GET', '/workspace-monitor/api/proof-artifacts/:artifactId/export'], ['POST', '/workspace-monitor/api/proof-artifacts/extract'],
    ['POST', '/workspace-monitor/api/proof-artifacts/:artifactId/restore'], ['GET', '/workspace-monitor/api/proof-refinement'],
    ['POST', '/workspace-monitor/api/proof-refinement/branches'], ['POST', '/workspace-monitor/api/proof-refinement/tasks'],
    ['POST', '/workspace-monitor/api/proof-refinement/tasks/:taskId/decision'], ['POST', '/workspace-monitor/api/proof-refinement/branches/:branchId/resolve-error'],
    ['GET', '/workspace-monitor/api/project-lineage'], ['GET', '/papers/api/list'], ['GET', '/papers/api/status/:paperId'], ['GET', '/papers/api/artifact/:paperId/:version/:kind'],
    ['GET', '/settings/researchers'], ['POST', '/settings/researchers'],
    ['GET', '/settings/horizons'], ['POST', '/settings/horizons'], ['GET', '/horizons/api/search'], ['GET', '/horizons/api/get'],
    ['GET', '/horizons/api/alerts'], ['GET', '/horizons/api/export'],
    ['GET', '/settings/horizons/backup'], ['POST', '/settings/horizons/restore'], ['GET', '/api/tool-metrics']]);
  assert.ok(calls.some(([name]) => name === 'tasks.registerHandler'));
  assert.equal(calls.some(([name]) => name === 'bus.request'), false, 'Setup must not query a session');
  await awaitBusinessReady(tools.get('math_context'));
  for (const args of [{ action: 'check' }, { action: 'create', model: { provider: 'fixture', id: 'fixture' } },
    { action: 'update', expectedRevision: 1, cost: 2 }, { action: 'retire', expectedRevision: 1 }]) {
    const result = await tools.get('math_researcher').execute({ ...args, romanName: 'Iris', context: origin });
    assert.equal(result.details.error.code, 'HORIZONS_ACCESS_DENIED');
  }
  const denied = await tools.get('math_horizons_write').execute({ action: 'create', kind: 'inspiration', body: 'Unbound author', idempotencyKey: 'do-not-store' });
  assert.equal(denied.isError, true);
  assert.doesNotMatch(JSON.stringify(denied), /Unbound author/);
  const request = { action: 'create', kind: 'inspiration', body: 'Bounded curvature', idempotencyKey: 'same-key' };
  const write = context => tools.get('math_horizons_write').execute({ ...request, context });
  const read = (inspirationId, context) => tools.get('math_horizons').execute({ action: 'get', inspirationId, context });
  const settings = context => tools.get('math_settings').execute({ action: 'get', context });
  const papers = context => tools.get('math_paper').execute({ action: 'list', context });
  const paper = args => tools.get('math_paper').execute({ ...args, context: origin });
  assert.deepEqual((await paper({ action: 'list_sources' })).details.projects, []);
  const source = { projectId: retired, headlineFactIds: ['a'.repeat(16)] };
  for (const args of [{ action: 'inspect_source', projectId: retired }, { action: 'create', sources: [source], autoDraft: false }]) {
    const denied = await paper(args);
    assert.equal(denied.details.error?.code, 'PAPER_QUERY_PROJECT_FORBIDDEN', JSON.stringify(denied.details));
  }
  for (const ctx of [origin, second]) {
    const paperList = await papers(ctx);
    assert.ok(!paperList.isError, JSON.stringify(paperList.details));
    const out = await settings(ctx);
    assert.ok(!out.isError, JSON.stringify(out.details));
    assert.deepEqual(out.details.director, { agentId: null, agents: [], revision: 0 });
  }
  const first = await write(origin);
  assert.ok(!first.isError && first.details.inspirationId, JSON.stringify(first.details));
  const { inspirationId } = first.details;
  assert.equal((await write(origin)).details.inspirationId, inspirationId);
  const other = await write(second);
  assert.ok(other.details.inspirationId && other.details.inspirationId !== inspirationId);
  const entryA = (await read(inspirationId, second)).details;
  const entryB = (await read(other.details.inspirationId, origin)).details;
  assert.equal(entryA.actor.role, 'operator');
  assert.notDeepEqual(entryA.actor, entryB.actor);
  assert.doesNotMatch(JSON.stringify([entryA, entryB]), /fixture\/|opaque-fixture-token|second-token/);
  for (const ctx of [{ ...origin, sessionPath: '/fixture/internal.jsonl' }, { ...origin, sessionId: 'internal-main' },
    { ...origin, sessionPath: '/fixture/missing.jsonl' },
    { ...origin, document: {} }, { ...origin, principal: { kind: 'app' } }, { ...origin, callToken: '' }]) {
    assert.equal((await write(ctx)).isError, true);
    assert.equal((await settings(ctx)).isError, true);
    assert.equal((await papers(ctx)).isError, true);
  }
  const result = await tools.get('math_project').execute({ action: 'create', problem: 'Opaque software fixture', role: 'main', context: origin });
  assert.equal(result.isError, true); assert.equal(result.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  const rejected = await tools.get('fact_submit').execute({ statement: 'PRIVATE opaque fixture', proof: '', context: origin });
  assert.equal(rejected.isError, true); assert.equal(rejected.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.doesNotMatch(JSON.stringify(rejected), /PRIVATE/);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'research/runs')).catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e)), [], 'Unauthorized input must not create run metadata');
});

for (const failRegistration of [false, true]) test(`D04 production entry defers historical Goals on App load without scanning or mutating seeded state: fail=${failRegistration}`, async t => {
  const entry = await import(new URL('index.js', appRoot));
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-restart-entry-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const projectId = 'project-restart-entry', main = { sessionId: 'opaque-main', sessionPath: '/fixture/main.jsonl', agentId: 'saved-main',
    cwd: path.join(dataDir, 'context/projects', projectId, 'main'), kind: `math-project:${projectId}:main`, namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math', state: 'ready', identityConfirmed: true };
  const projectDir = path.join(dataDir, 'research/projects', projectId), goalDir = path.join(dataDir, 'research/main-controls');
  await fs.mkdir(projectDir, { recursive: true }); await fs.mkdir(goalDir, { recursive: true });
  await fs.writeFile(path.join(projectDir, 'project.json'), JSON.stringify({ schemaVersion: 2, projectId, revision: 0, state: 'ready',
    main: { ...main, privatePool: true }, collaboration: 'objective', researchers: [],
    taskCreation: 'confirmed', taskSettlement: 'confirmed', startup: { state: 'accepted' } }));
  const goalFile = path.join(goalDir, `${projectId}.json`);
  await fs.writeFile(goalFile, JSON.stringify({ schemaVersion: 1, projectId, goalId: 'goal-restart-entry', revision: 0, generation: 1, state: 'active',
    authorization: { explicit: true, at: 0 }, restartAuthorization: { resume: 'preserve-budget' }, main,
    nextControlAt: 1, nextAuditAt: 1, lastAuditAt: null, waiting: true, continueRequested: false,
    due: { control: null, audit: null }, ack: { control: null, audit: null }, workerStop: { state: 'not-requested', cleanupPending: null }, send: null, alarm: null }));
  const reads = [], tools = new Map(), registration = () => Object.assign(() => {}, { ready: Promise.resolve() });
  const setup = entry.default.apply({ dataDir, models: {}, media: {}, providers: {}, hooks: {}, runtime: {}, resources: {},
    tasks: { ...Object.fromEntries(['create', 'schedule', 'unschedule', 'get', 'complete', 'fail', 'getDelivery'].map(key => [key, () => assert.fail(`Unexpected task ${key}`)])),
      async registerHandler() { return registration(); }, async list() { return []; }, async listSchedules() { return []; } },
    bus: { async request(verb) { reads.push(verb); if (verb === 'session:get') return { session: null }; if (verb === 'session:list') return { sessions: [] }; assert.fail(verb); }, subscribe() { assert.fail('No valid identity to subscribe'); } },
    storage: { global: {}, agent: () => assert.fail('No Agent creation') },
    tools: { async register(tool) { tools.set(tool.name, tool); if (failRegistration && tool.name === 'math_goal') throw new Error('D04 registration fixture'); return registration(); } },
    routes: { async register(register) { register({ get() {}, post() {} }); return registration(); } },
    launchArgs: { async get() { return false; } }, logger: { info() {}, warn() {}, error() {} },
  });
  if (failRegistration) {
    await assert.rejects(setup, /D04 registration fixture/);
    await delay(10);
  } else {
    await setup;
    await awaitBusinessReady(tools.get('math_context'));
  }
  // Production entry sets deferHistoricalWork=true and never auto-resumes prior Goals on load.
  assert.equal(reads.length, 0);
  assert.equal(JSON.parse(await fs.readFile(goalFile)).state, 'active');
  assert.ok(tools.has('math_project'));
});

test('actual ProjectService result projects canonical Core facts into project identity without a runId', async (t) => {
  const { createProjectService } = await import(new URL('project-service.mjs', appRoot));
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-project-result-entry-')));
  const projectId = 'project-fixture', factId = '0123456789abcdef';
  const ctx = { sessionPath: '/fixture/owner.jsonl', callToken: 'opaque-owner-token' };
  const fact = { fact_id: factId, predecessors: [], markdown: `---\nfact_id: ${factId}\npredecessors: []\n---\nOpaque fixture proof bytes.\r\n` };
  const directory = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(directory, { recursive: true });
  // Persisted, purely opaque fixture state. No real App state or session is read.
  const main = { state: 'ready', identityConfirmed: true, namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math',
    cwd: path.join(dataDir, 'context/projects', projectId, 'main'), kind: `math-project:${projectId}:main`,
    sessionId: 'main-fixture', sessionPath: '/fixture/main.jsonl', agentId: 'saved-main-fixture' };
  await fs.writeFile(path.join(directory, 'project.json'), JSON.stringify({ schemaVersion: 2, projectId, revision: 0, state: 'ready',
    taskId: null, taskSettlement: 'confirmed', creator: { sessionId: 'owner-fixture', sessionPath: ctx.sessionPath },
    main: { ...main, privatePool: true }, collaboration: 'objective', researchers: [] }), { mode: 0o600 });
  const tasks = new Map(), disposed = new Set(); let sequence = 0, service;
  const sessions = new Map([[ctx.sessionPath, { sessionId: 'owner-fixture', path: ctx.sessionPath, namespace: 'home', ownerPluginId: null }]]);
  // Another project's public Main shares the role agent, not the bound session.
  const mainRow = { path: main.sessionPath, sessionId: main.sessionId, agentId: main.agentId, cwd: main.cwd, kind: main.kind,
    namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math', lifecycle: 'active' };
  sessions.set(mainRow.path, mainRow);
  sessions.set('/fixture/foreign-main.jsonl', { ...mainRow, path: '/fixture/foreign-main.jsonl',
    sessionId: 'foreign-main-fixture', cwd: '/fixture/foreign-main', kind: 'math-project:project-foreign:main' });
  for (const role of ['foreign', 'worker', 'verifier']) sessions.set(`/fixture/${role}.jsonl`, {
    sessionId: `${role}-fixture`, path: `/fixture/${role}.jsonl`, namespace: role === 'foreign' ? 'home' : 'app', ownerPluginId: role === 'foreign' ? null : 'hana-math',
    agentId: `saved-${role}`, cwd: `/fixture/${role}`, lifecycle: 'active', visibility: role === 'foreign' ? 'public' : 'plugin_private',
  });
  const sdk = { dataDir,
    sessions: {
      async get(ref) {
        const row = sessions.get(ref.sessionPath);
        if (ref.scope === 'all') assert.deepEqual(ref, { scope: 'all', sessionPath: ref.sessionPath });
        else assert.equal(row?.ownerPluginId, 'hana-math', 'default own get must not read the external creator');
        return { session: structuredClone(row ?? null) };
      },
      async list(input) {
        const own = { scope: 'own', lifecycle: 'all', ownerPluginId: 'hana-math' };
        assert.deepEqual(input, { ...own, agentId: main.agentId });
        return { sessions: [...sessions.values()].filter(row => row.ownerPluginId === 'hana-math'
          && row.agentId === input.agentId).map(row => structuredClone(row)) };
      },
    },
    tasks: {
      async registerHandler() { const remove = () => {}; remove.ready = Promise.resolve(); remove.disposeAsync = async () => {}; return remove; },
      async create(input) {
        assert.equal(input.scope, 'app'); assert.equal(input.delivery, 'none');
        const task = { taskId: `app:hana-math:entry-${++sequence}`, pluginId: 'hana-math', scope: 'app', delivery: 'none',
          parentSessionId: null, parentSessionPath: null, status: 'pending', metadata: structuredClone(input.metadata) };
        tasks.set(task.taskId, task); return structuredClone(task);
      },
      async get(taskId) { return structuredClone(tasks.get(taskId)); },
      async complete(taskId) { assert.ok(disposed.has(taskId)); const task = tasks.get(taskId); task.status = 'completed'; return structuredClone(task); },
      async fail() { assert.fail('Successful fixture Core facts must not fail a task'); },
    },
  };
  t.after(async () => { try { await service?.dispose(); } finally { await fs.rm(dataDir, { recursive: true, force: true }); } });
  const unused = () => assert.fail('Result must not start workers, prepare workspaces, send models or search literature');
  service = await createProjectService(sdk, { contexts: { prepare: unused, prepareProjectWorkspace: unused, assignWorkerTask: unused }, profiles: {},
    research: { startWorkerRun: unused, projectWorkerStatus: unused, stopProjectWorker: unused }, literature: { search: unused },
    createCore({ taskId }) { return {
      async call(binding, operation, args) {
        assert.equal(binding.projectId, projectId); assert.equal(binding.author, 'saved-main-fixture'); assert.equal(binding.role, 'main');
        assert.equal(tasks.get(taskId).status, 'pending');
        if (operation === 'fact_get') { assert.deepEqual(args, { fact_id: factId }); return structuredClone(fact); }
        assert.equal(operation, 'fact_list_page'); assert.deepEqual(args, {}); return fixtureFactPage([{ fact_id: factId, predecessors: [] }], args, projectId);
      },
      async dispose() { disposed.add(taskId); return { cleanupPending: false }; },
    }; },
  });
  await t.test('actual authorization rejects foreign Main/worker/verifier control before any Core work', async () => {
    for (const role of ['foreign-main', 'worker', 'verifier', 'foreign']) {
      const caller = { sessionPath: `/fixture/${role}.jsonl`, callToken: `opaque-${role}-token` };
      if (role === 'foreign') {
        // A different external chat is an operator, but not the project's Main.
        assert.equal((await service.status(projectId, caller)).projectId, projectId);
      } else {
        for (const request of [() => service.status(projectId, caller), () => service.stop({ projectId }, caller),
          () => service.result({ projectId, factId }, caller)]) {
          await assert.rejects(request(), { code: 'PROJECT_OWNER_DENIED' });
        }
      }
      await assert.rejects(service.invokeObjective('team', { action: 'assign', objectiveId: 'obj-1', researchers: ['Iris'] }, caller), { code: 'PROJECT_MAIN_DENIED' });
      await assert.rejects(service.invokeObjective('objective_fact_search', { query: 'fixture' }, caller), { code: 'PROJECT_MAIN_DENIED' });
      await assert.rejects(service.invoke('search_arxiv_theorems', { query: 'fixture' }, caller), { code: 'PROJECT_MAIN_DENIED' });
    }
    assert.equal(tasks.size, 0);
  });
  await t.test('list receipt', async () => assert.deepEqual(await service.result({ projectId }, ctx), { projectId, ...fixtureFactPage([{ fact_id: factId, predecessors: [] }], {}, projectId) }));
  await t.test('complete fact receipt', async () => assert.deepEqual(await service.result({ projectId, factId }, ctx), { projectId, fact }));
});

test('bundled defineApp has no public shutdown-disposer contract; entry does not invent one', async () => {
  const types = await fs.readFile(new URL('sdk/app-contract/server-client.d.ts', appRoot), 'utf8');
  const sdk = await fs.readFile(new URL('sdk/app-contract/server-client.js', appRoot), 'utf8');
  const entry = await fs.readFile(new URL('index.js', appRoot), 'utf8');
  assert.match(types, /defineApp\(setup: \(sdk: AppSdk\) => void \| Promise<void>\)/);
  assert.match(sdk, /await setup\(createAppSdk\(context\)\)/);
  assert.doesNotMatch(entry, /sdk\.(?:onDispose|onShutdown|dispose|bus|hooks)|process\.on\(|return\s+(?:async\s*)?\(\)\s*=>/);
});
