// Software Host with real App registration, workspace, run and relocated Python Core.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { confirmResearcherAdmission, recordResearcherRun } from './helpers/researcher-admission.mjs';
import { branchLease } from './helpers/branch-lease.mjs';
import { createContextService, createContextStore } from '../packages/hana-math/context-service.mjs';
import { researchToolNames } from '../packages/hana-math/research-bindings.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';

const APP = 'hana-math', TOOL = 'fact_get', alias = 'opaque-host-registered-worker-tool';
const factId = 'a'.repeat(16), fact = { factId, section: 'proof' };
const taskFile = { path: 'TASK.md' };
const repo = fileURLToPath(new URL('../', import.meta.url)), source = path.join(repo, 'packages/hana-math');
const exec = promisify(execFile), clone = structuredClone;
const managedExchange = process.platform === 'darwin' && process.arch === 'arm64';
const options = { skip: process.platform === 'win32', timeout: 30000 };
const model = { provider: 'fixture', id: 'scripted' };
const origin = { sessionPath: '/synthetic/creator.jsonl', callToken: 'synthetic-origin-token' };
const assignment = 'This actual assignment replaces the initial task.\nSecond line: prove a claim about $\\Sigma$.\n';
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
async function within(promise, ms = 8000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error('Fixture did not settle')), ms); })]); }
  finally { clearTimeout(timer); }
}
function good(value) {
  assert.equal(value.isError, false, JSON.stringify(value.details));
  assert.deepEqual(JSON.parse(value.content[0].text), value.details);
  return value.details;
}
function refused(value, code) {
  assert.equal(value.isError, true, JSON.stringify(value.details));
  assert.deepEqual(Object.keys(value.details), ['error']);
  if (code) assert.equal(value.details.error.code, code);
  assert.doesNotMatch(JSON.stringify(value), /synthetic-context-|canonical guidance fixture|This actual assignment/);
}

async function fixture(t, { branch = false } = {}) {
  const listeners = new Set();
  let timedAssignment;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-context-')));
  const dataDir = path.join(root, 'data'), packageRoot = path.join(root, 'package');
  const available = new Map(), sessions = new Map(), selections = new Map(), tasks = new Map(), runtime = new Map();
  const sent = deferred(), terminal = deferred(), hooks = {}, calls = { set: [], get: [], core: [], stage: 0 };
  const agents = ['main', 'worker', 'verifier'].map(role => ({ id: `saved-${role}`, state: 'active', deletedAt: null,
    ownerPluginId: APP, visibility: 'plugin_private', plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: role } }));
  let handler, schedule, service, owner, registration;
  t.after(async () => {
    try { await service?.dispose(); await owner?.dispose(); await registration?.dispose(); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  });
  const put = async (name, bytes, mode) => {
    const target = path.join(packageRoot, name); await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes, { mode });
  };
  await fs.mkdir(dataDir);
  await put('runtime/research_entry.py', await fs.readFile(path.join(source, 'runtime/research_entry.py')));
  await fs.cp(path.join(repo, 'engine/src'), path.join(packageRoot, 'engine/src'), { recursive: true,
    filter: name => !name.includes('__pycache__') && !name.endsWith('.pyc') });
  const binary = 'dependencies/python/bin/python3';
  await put(binary, 'synthetic executable placeholder; Host fixture runs real Python 3.12', 0o700);
  await put('dependencies/runtime.json', JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: binary }));
  const port = {
    dataDir,
    capabilities: { async get({ sessionId }) {
      assert.ok(sessions.has(sessionId));
      return { capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: hooks.exposure ?? 'always' }] };
    } },
    agents: { list: async () => ({ agents: clone(agents) }) },
    models: { listAvailable: async () => ({ models: [model] }) },
    tools: {
      async register(def) { assert.ok(!available.has(def.name)); available.set(def.name, def); return () => available.delete(def.name); },
      async list({ scope }) {
        assert.equal(scope, 'own');
        return [...available.keys()].map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
      },
    },
    sessions: {
      async create(input) {
        const sessionId = `model-${sessions.size + 1}`, sessionPath = `/synthetic/${sessionId}.jsonl`;
        const row = { ...input, sessionId, path: sessionPath, sessionPath, ownerPluginId: APP, namespace: 'app', visibility: 'plugin_private',
          lifecycle: 'active', modelId: model.id, modelProvider: model.provider, sessionRef: { sessionId, sessionPath } };
        sessions.set(sessionId, row); return clone(row);
      },
      async get({ sessionId, sessionPath }) {
        const row = sessionId ? sessions.get(sessionId) : [...sessions.values()].find(row => row.path === sessionPath);
        return { session: row?.lifecycle === 'active' ? clone(row) : null };
      },
      async list(input) { return { sessions: clone([...sessions.values()].filter(row => !input?.agentId || row.agentId === input.agentId)) }; },
      async context({ sessionId }) { return { sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
      async setActiveTools({ sessionId, toolNames }) {
        calls.set.push({ sessionId, toolNames: [...toolNames] });
        const native = ['read', 'web_search', 'web_fetch'];
        assert.ok(toolNames.every(name => available.has(name) || native.includes(name)));
        const receipt = { sessionId, toolNames: toolNames.map(name => name === TOOL ? alias : name), pendingToolNames: null, effective: 'current' };
        selections.set(sessionId, receipt); return clone(receipt);
      },
      async getToolSelection({ sessionId }) {
        calls.get.push(sessionId);
        return clone(selections.get(sessionId));
      },
      async tools({ sessionId }) {
        const selection = selections.get(sessionId);
        return clone(hooks.selection?.(selection) ?? selection);
      },
      async send({ sessionId }) {
        const row = sessions.get(sessionId);
        if (row.agentId === 'saved-main') {
          setImmediate(() => {
            for (const notify of listeners) notify({ type: 'agent_end', sessionId,
              messages: [{ role: 'assistant', content: timedAssignment, stopReason: 'stop' }] }, row.path);
          });
        } else sent.resolve(row);
        return { accepted: true, sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
      },
      async abort({ sessionId }) { return { ok: true, aborted: true, sessionId }; },
    },
    bus: { async subscribe(notify) { listeners.add(notify); return Object.assign(() => listeners.delete(notify), { ready: Promise.resolve() }); } },
    tasks: {
      async registerHandler(_, value) { handler = value; return () => { handler = null; }; },
      async create(value) {
        const taskId = `task-${tasks.size + 1}`;
        const isRoot = value.scope === 'session';
        if (isRoot) assert.equal(value.callToken, origin.callToken);
        else assert.equal(value.callToken, undefined);
        const row = { ...value, taskId, pluginId: APP, status: 'pending', handlerKey: value.handlerKey ?? null,
          parentSessionId: isRoot ? 'creator' : null, parentSessionPath: isRoot ? origin.sessionPath : null };
        tasks.set(taskId, row); return clone(row);
      },
      async list() { return clone([...tasks.values()]); },
      async get(id) { return clone(tasks.get(id)); },
      async schedule(input) { schedule = { ...input, pluginId: APP, scheduleId: 'scheduled-1' }; return clone(schedule); },
      async getSchedule(id) { return id === schedule?.scheduleId ? clone(schedule) : null; },
      async listSchedules() { return schedule ? [clone(schedule)] : []; },
      async unschedule() { schedule = null; return { ok: true }; },
      async getDelivery() { return { state: 'staged', delivered: false }; },
      async complete(id) { return settle(id, 'completed'); },
      async fail(id) { return settle(id, 'failed'); },
    },
    runtime: {
      async start(input) {
        assert.equal(input.command, path.join(packageRoot, binary));
        assert.equal(input.profile, 'scoped'); assert.equal(input.network, 'none');
        assert.equal(tasks.get(input.taskId).metadata.researchTaskKind, 'core-execution');
        const request = JSON.parse(await fs.readFile(input.args.at(-2), 'utf8'));
        assert.equal(request.operation, 'fact_get');
        calls.core.push({ input, request });
        await exec(process.env.PYTHON312 || 'python3.12', input.args, { cwd: input.cwd, timeout: 7000 });
        await hooks.afterCore?.();
        const row = { runtimeId: request.requestId, runtime: 'command', profile: 'scoped', network: 'none', state: 'exited', exitCode: 0, signal: null };
        runtime.set(row.runtimeId, row); return clone(row);
      },
      async get(id) { return clone(runtime.get(id)); },
      async stop(id) { return clone(runtime.get(id)); },
      async watch() { assert.fail('Synthetic Host starts a real Core child but returns a terminal receipt'); },
    },
    resources: { async stage() { calls.stage++; assert.fail('Worker context never stages a file'); } },
  };
  function settle(id, status) {
    const row = tasks.get(id); row.status = status;
    if (row.scope === 'session') terminal.resolve(row);
    return clone(row);
  }
  const profiles = {
    async getRoleModel(role) { return { source: 'saved-role', role, agentId: `saved-${role}`, model }; },
    async getRoleToolStatus(role) {
      return { role, agentId: `saved-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: hooks.disabled ? [TOOL] : [] };
    },
  };
  if (managedExchange) owner = createAppResearchCore(port, { packageRoot });
  const createCore = owner?.createCore ?? (x => createResearchRuntime(port, { ...x, packageRoot, platform: 'darwin', arch: 'arm64' }));
  const contexts = createContextService(port);
  service = await createResearchService(port, { contexts, profiles, createCore,
    sessions: createResearchSessions(port), literature: { search: () => assert.fail('Offline read') } });
  registration = await registerMathResearch(port, service);
  async function start(task = assignment) {
    timedAssignment = task;
    const input = { problem: 'Synthetic mathematics problem.', operatorProfile: 'Synthetic profile', workerTask: 'Not the current assignment' };
    let job;
    if (branch) {
      const { projectId } = await contexts.prepare({ projectId: 'synthetic-own', ...input });
      const lease = await branchLease({ sdk: port, agents, model, contexts, service, projectId, actor: 'creator', assignment: task,
        refinementScope: { branchId: 'branch-a', taskId: 'task-a', allowedFactIds: ['a'.repeat(16)] } });
      const f = { store: createContextStore(dataDir), service };
      await confirmResearcherAdmission(f, projectId);
      job = await service.startWorkerRun({ projectId, workerId: lease.workerId, workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 } }, origin, lease.options);
      await recordResearcherRun(f, job);
    } else job = await service.run(input, origin);
    const kickoff = await handler.run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: clone(schedule.payload) });
    assert.equal(kickoff.runId, job.runId);
    const status = () => branch ? service.projectWorkerStatus(job.projectId, job.runId) : service.status(job.runId, origin);
    const session = await within(Promise.race([sent.promise, terminal.promise.then(async () => {
      assert.fail(JSON.stringify(await status()));
    })]));
    const { projectId } = await status();
    return { projectId, job, session, workspace: { cwd: session.cwd }, context: Object.freeze({ sessionPath: session.path, callToken: 'synthetic-worker-token' }) };
  }
  const tool = (args, context) => available.get(TOOL).execute({ ...args, context });
  const material = (args, context) => available.get('math_material_read').execute({ ...args, context });
  const write = (project, relative, bytes) => fs.writeFile(path.join(dataDir, 'context/projects', project, 'shared', relative), bytes);
  return { start, tool, material, write, hooks, calls, available, selections, tasks, dataDir, service, contexts };
}

test('registered material read returns the confirmed task and rejects legacy context fields', options, async t => {
  const f = await fixture(t), { context, session, workspace } = await f.start();
  const def = f.available.get('math_material_read');
  assert.deepEqual(def.sessionPermission, { readOnly: true });
  assert.equal(def.parameters.additionalProperties, false);
  assert.deepEqual(def.parameters.required, ['path']);
  assert.ok(f.calls.set.some(row => row.sessionId === session.sessionId && row.toolNames.includes('math_material_read')));
  assert.ok(f.calls.get.includes(session.sessionId));
  for (const role of ['worker', 'main', 'verifier']) {
    const names = researchToolNames(role);
    for (const name of ['math_worker_context', 'math_branch_context']) {
      assert.ok(!names.includes(name)); assert.ok(!f.available.has(name));
    }
  }
  for (const extra of [{ symbol: 'R' }, { section: 'guidance' }, { submissionId: 'forged' }]) {
    refused(await f.material({ ...taskFile, ...extra }, context), 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.deepEqual(good(await f.material(taskFile, context)), { path: 'TASK.md', content: assignment });
  for (const path of ['glossary.json', 'global_memory/master_guidance.jsonl', '../main/TASK.md']) {
    refused(await f.material({ path }, context), 'ROLE_DENIED');
  }
  const missing = await f.material({ path: 'reviews/submission-00000000-0000-0000-0000-000000000001.md' }, context);
  refused(missing, 'WORKER_REVIEW_UNAVAILABLE');
  assert.equal(missing.details.error.category, 'recoverable_state');
  await fs.writeFile(path.join(workspace.cwd, 'TASK.md'), 'Unconfirmed alternative assignment');
  refused(await f.material(taskFile, context), 'WORKER_ASSIGNMENT_INVALID');
  assert.equal(f.calls.core.length, 0); assert.equal(f.tasks.size, 2); assert.equal(f.calls.stage, 0);
});

test('long Worker assignments continue only under the original file and session', options, async t => {
  const task = 'Start\n' + '中\\\n'.repeat(15000) + 'last condition\n';
  const f = await fixture(t), { context, workspace, session } = await f.start(task);
  let cursor, version, body = '', first;
  do {
    const response = await f.material({ ...taskFile, ...(cursor && { cursor }) }, context);
    const page = good(response);
    assert.ok(Buffer.byteLength(response.content[0].text) <= 32768);
    assert.equal(page.complete, false);
    if (!body) { first = page.nextCursor; version = page.readVersion; }
    assert.equal(page.readVersion, version);
    assert.equal(page.fragment.start, [...body].length);
    body += page.fragment.text;
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(body, task);
  const next = { ...taskFile, cursor: first };
  refused(await f.material({ path: 'PROBLEM.md', cursor: first }, context), 'READ_POSITION_INVALID');
  session.lifecycle = 'archived';
  refused(await f.material(next, context), 'CALLER_UNBOUND');
  session.lifecycle = 'active';
  await fs.writeFile(path.join(workspace.cwd, 'TASK.md'), 'Changed.');
  refused(await f.material(next, context), 'WORKER_ASSIGNMENT_INVALID');
});

test('strict schema, inactive identities, selection, exposure and task mismatch are refused before reads', options, async t => {
  const f = await fixture(t), { context, session, workspace } = await f.start();
  assert.ok(f.selections.get(session.sessionId).toolNames.includes(alias));
  for (const input of [{}, { fact_id: factId }, { ...fact, section: 'glossary' },
    ...['projectId', 'workerId', 'role', 'runId'].map(key => ({ ...fact, [key]: 'override' }))]) {
    refused(await f.tool(input, context), 'RESEARCH_TOOL_INVALID_INPUT');
  }
  refused(await f.tool(fact, origin), 'CALLER_UNBOUND');
  session.lifecycle = 'archived';
  refused(await f.tool(fact, context), 'CALLER_UNBOUND');
  session.lifecycle = 'active';
  session.cwd = path.dirname(session.cwd);
  refused(await f.tool(fact, context), 'CALLER_UNBOUND');
  session.cwd = workspace.cwd;
  f.hooks.exposure = 'denied'; refused(await f.tool(fact, context), 'ROLE_DENIED');
  f.hooks.exposure = 'always'; f.hooks.disabled = true; refused(await f.tool(fact, context), 'ROLE_DENIED');
  f.hooks.disabled = false;
  f.hooks.selection = row => ({ ...row, toolNames: [], pendingToolNames: row.toolNames, effective: 'next-turn' });
  refused(await f.tool(fact, context), 'ROLE_DENIED');
  f.hooks.selection = row => ({ ...row, toolNames: row.toolNames.filter(name => name !== alias) });
  refused(await f.tool(fact, context), 'ROLE_DENIED');
  delete f.hooks.selection;
  const task = [...f.tasks.values()].find(row => row.metadata.researchTaskKind === 'core-execution');
  const originalRun = task.metadata.researchRunId;
  task.metadata.researchRunId = 'different-run'; refused(await f.tool(fact, context), 'CORE_TASK_RECEIPT_MISMATCH');
  task.metadata.researchRunId = originalRun;
  assert.equal(f.calls.core.length, 0);
  assert.equal(f.tasks.size, 2);
});

test('graceful branch stop leaves the round running but denies new private reads', options, async t => {
  const f = await fixture(t, { branch: true }), { projectId, job, context } = await f.start();
  assert.ok(good(await f.material({ path: 'PROBLEM.md' }, context)).content.includes('Synthetic mathematics'));
  refused(await f.material(taskFile, context), 'ROLE_DENIED');
  const graceful = await f.service.stopProjectWorker(projectId, job.runId);
  assert.equal(graceful.stopRequested, true);
  assert.equal(graceful.state, 'running');
  refused(await f.material({ path: 'PROBLEM.md' }, context), 'POOL_STOP_REQUESTED');
  refused(await f.tool(fact, context), 'POOL_STOP_REQUESTED');
  assert.equal(f.calls.core.length, 0);
  assert.equal(f.tasks.size, 2);
});

test('force stop and authority revocation withhold settled branch reads', options, async t => {
  const f = await fixture(t, { branch: true }), { projectId, job, context } = await f.start();
  const factMarkdown = `---\nfact_id: ${factId}\nproblem_id: ${projectId}\nauthor: saved-worker\npredecessors: []\nglossary_introduces: {}\nexternal_refs: []\n---\n\n## statement\nFixture statement.\n\n## proof\nFixture proof.\n`;
  await fs.mkdir(path.join(f.dataDir, 'context/projects', projectId, 'shared/fact_graph/facts'), { recursive: true });
  await f.write(projectId, `fact_graph/facts/${factId}.md`, factMarkdown);

  assert.deepEqual(good(await f.tool(fact, context)), { factId, proof: 'Fixture proof.', predecessors: [] });
  assert.equal(f.calls.core[0].request.context.runId, job.runId);
  assert.equal(f.calls.core[0].request.context.projectId, projectId);

  // Authority revocation and force stop still withhold any settled Python read immediately
  for (const kind of ['selection', 'exposure', 'force-stop']) {
    const entered = deferred(), resume = deferred();
    f.hooks.afterCore = async () => { entered.resolve(); await resume.promise; };
    const pending = f.tool(fact, context);
    try {
      await within(entered.promise);
      if (kind === 'selection') f.hooks.selection = row => ({ ...row, toolNames: row.toolNames.filter(name => name !== alias) });
      if (kind === 'exposure') f.hooks.exposure = 'denied';
      if (kind === 'force-stop') {
        void f.service.stopProjectWorker(projectId, job.runId, { force: true });
      }
    } finally { resume.resolve(); }
    const settled = await within(pending);
    if (kind === 'force-stop') {
      assert.equal(settled.isError, true);
      assert.ok(['RUN_INACTIVE', 'RESEARCH_RUNTIME_CANCELLED'].includes(settled.details.error.code), JSON.stringify(settled.details));
    } else {
      refused(settled, 'ROLE_DENIED');
    }
    await fs.stat(f.calls.core.at(-1).input.cwd); // No verified delivery, so no retirement.
    delete f.hooks.selection; delete f.hooks.exposure;
  }
  const afterForce = await f.tool(fact, context);
  assert.equal(afterForce.isError, true);
  assert.ok(['RUN_INACTIVE', 'CALLER_UNBOUND'].includes(afterForce.details.error.code), JSON.stringify(afterForce.details));
  assert.equal(f.tasks.size, 2);
});
