// Software Host with real App registration, workspace, run and relocated Python Core.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { branchLease } from './helpers/branch-lease.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { researchToolNames } from '../packages/hana-math/research-bindings.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';

const APP = 'hana-math', TOOL = 'math_worker_context', alias = 'opaque-host-registered-worker-tool';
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
  const toolName = branch ? 'math_branch_context' : TOOL;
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
        return { session: clone(sessionId ? sessions.get(sessionId) : [...sessions.values()].find(row => row.path === sessionPath)) };
      },
      async list(input) { return { sessions: clone([...sessions.values()].filter(row => !input?.agentId || row.agentId === input.agentId)) }; },
      async context({ sessionId }) { return { sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
      async setActiveTools({ sessionId, toolNames }) {
        calls.set.push({ sessionId, toolNames: [...toolNames] });
        const native = ['read', 'web_search', 'web_fetch'];
        assert.ok(toolNames.every(name => available.has(name) || native.includes(name)));
        const receipt = { sessionId, toolNames: toolNames.map(name => name === toolName ? alias : name), pendingToolNames: null, effective: 'current' };
        selections.set(sessionId, receipt); return clone(receipt);
      },
      async getToolSelection({ sessionId }) {
        calls.get.push(sessionId);
        const receipt = selections.get(sessionId);
        return clone(hooks.selection?.(receipt) ?? receipt);
      },
      async send({ sessionId }) {
        const row = sessions.get(sessionId);
        if (row.agentId === 'saved-main') {
          const reply = await available.get('math_timed_assign').execute({ task: timedAssignment,
            context: { sessionPath: row.path, callToken: 'synthetic-main-token' } });
          good(reply);
          setImmediate(() => {
            for (const notify of listeners) notify({ type: 'agent_end', sessionId,
              messages: [{ role: 'assistant', content: 'Assigned.', stopReason: 'stop' }] }, row.path);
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
        assert.ok(['worker_context', 'fact_get'].includes(request.operation));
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
      return { role, agentId: `saved-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: hooks.disabled ? [toolName] : [] };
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
      job = await service.startWorkerRun({ projectId, workerId: lease.workerId, workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 } }, origin, lease.options);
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
  const tool = (args, context) => available.get(toolName).execute({ ...args, context });
  const write = (project, relative, bytes) => fs.writeFile(path.join(dataDir, 'context/projects', project, 'shared', relative), bytes);
  return { start, tool, write, hooks, calls, available, selections, tasks, dataDir, service, contexts };
}

test('registered handler reads confirmed TASK.md, appended guidance, and one glossary symbol using the existing task', options, async t => {
  const f = await fixture(t), { projectId, job, session, context } = await f.start();
  const def = f.available.get(TOOL);
  assert.deepEqual(def.sessionPermission, { readOnly: true });
  assert.equal(def.parameters.additionalProperties, false);
  assert.deepEqual(def.parameters.properties.section.enum, ['assignment', 'guidance', 'glossary', 'review']);
  assert.deepEqual(def.parameters.required, ['section']);
  assert.equal(def.parameters.properties.symbol.maxLength, 128);
  assert.match(def.parameters.properties.submissionId.description, /rejection notice on the current assignment/i);
  assert.ok(f.calls.set.some(row => row.sessionId === session.sessionId && row.toolNames.includes(TOOL)));
  assert.ok(f.selections.get(session.sessionId).toolNames.includes(alias));
  assert.ok(f.calls.get.includes(session.sessionId));
  for (const role of ['main', 'verifier']) assert.ok(!researchToolNames(role).includes(TOOL));
  const before = f.tasks.size;
  assert.equal(before, 2);
  for (const symbol of ['R', ' ', '/']) refused(await f.tool({ section: 'assignment', symbol }, context), 'RESEARCH_TOOL_INVALID_INPUT');
  for (const symbol of ['', null]) {
    assert.deepEqual(good(await f.tool({ section: 'assignment', symbol }, context)), { section: 'assignment', task: assignment });
  }
  assert.deepEqual(good(await f.tool({ section: 'assignment' }, context)), { section: 'assignment', task: assignment });
  const missing = await f.tool({ section: 'review', submissionId: 'submission-00000000-0000-0000-0000-000000000001' }, context);
  refused(missing, 'WORKER_REVIEW_UNAVAILABLE');
  assert.equal(missing.details.error.category, 'recoverable_state');
  assert.match(missing.details.error.message, /wait for feedback.*registered Fact/i);
  assert.equal(f.calls.core.length, 0);
  const expected = { id: 'a'.repeat(16), kind: 'master_guidance', author: 'main-fixture', timestamp_utc: '2030-01-01T00:00:00Z', claim: 'canonical guidance fixture', evidence: 'verbatim\ndetails' };
  await f.write(projectId, 'global_memory/master_guidance.jsonl', [JSON.stringify({ ...expected, timestamp_utc: '2040-01-01T00:00:00Z', claim: 'obsolete' }),
    JSON.stringify({ ...expected, path: f.dataDir, links: { projectId: 'forbidden-project' } }), ''].join('\n'));
  await f.write(projectId, 'fact_graph/glossary.json', JSON.stringify({ R: 'The local symbol R', S: 'Not requested' }));
  assert.deepEqual(good(await f.tool({ section: 'guidance' }, context)), { section: 'guidance', entry: expected });
  assert.deepEqual(good(await f.tool({ section: 'glossary', symbol: 'R' }, context)),
    { section: 'glossary', symbol: 'R', project: 'The local symbol R', global: 'The field of real numbers.' });
  assert.deepEqual(good(await f.tool({ section: 'glossary', symbol: '𝑥'.repeat(128) }, context)),
    { section: 'glossary', symbol: '𝑥'.repeat(128), project: null, global: null });
  assert.equal(f.calls.core.length, 3);
  const coreTask = [...f.tasks.values()].find(row => row.metadata.researchTaskKind === 'core-execution');
  for (const { input, request } of f.calls.core) {
    assert.equal(input.taskId, coreTask.taskId);
    assert.deepEqual(request.context, { projectId, runId: job.runId, role: 'worker', author: 'saved-worker' });
    await fs.stat(input.cwd);
  }
  await f.write(projectId, 'fact_graph/glossary.json', '{"R":null}');
  refused(await f.tool({ section: 'glossary', symbol: 'not-present' }, context), 'RESEARCH_RUNTIME_REJECTED');
  assert.equal(f.tasks.size, before); assert.equal(f.calls.stage, 0);
});

test('long Worker guidance and assignments continue at the same verified scope and version', options, async t => {
  const task = 'Start\n' + '中\\\n'.repeat(15000) + 'last condition\n';
  const f = await fixture(t), { projectId, context } = await f.start(task);
  const claim = '图\\"'.repeat(6000);
  assert.ok(Buffer.byteLength(claim) < 32768 && Buffer.byteLength(JSON.stringify(claim)) > 32768);
  const row = { id: 'b'.repeat(16), kind: 'master_guidance', author: 'fixture', timestamp_utc: '2030-01-01T00:00:00Z', claim, evidence: '' };
  await f.write(projectId, 'global_memory/master_guidance.jsonl', JSON.stringify(row) + '\n');
  for (const [section, expected] of [['guidance', claim], ['assignment', task]]) {
    let cursor, version, body = '', first;
    do {
      const response = await f.tool({ section, ...(cursor ? { cursor } : {}) }, context);
      const page = good(response);
      assert.ok(Buffer.byteLength(response.content[0].text) <= 32768);
      assert.equal(page.complete, false);
      if (!body) { first = page.nextCursor; version = page.readVersion; }
      assert.equal(page.readVersion, version);
      assert.equal(page.fragment.start, [...body].length);
      body += page.fragment.text;
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(body, expected);
    if (section === 'guidance') {
      await f.write(projectId, 'global_memory/master_guidance.jsonl', JSON.stringify({ ...row, claim: 'new' }) + '\n');
      refused(await f.tool({ section, cursor: first }, context), 'READ_POSITION_INVALID');
    }
  }
});

test('strict schema, inactive identities, selection, exposure and task mismatch are refused before reads', options, async t => {
  const f = await fixture(t), { context, session, workspace } = await f.start();
  for (const input of [{}, { section: 'assignment', path: 'TASK.md' }, { section: 'guidance', path: 'other' }, { section: 'glossary' },
    ...['', ' ', null, '\nX', '𝑥'.repeat(129)].map(symbol => ({ section: 'glossary', symbol })),
    ...['projectId', 'workerId', 'role', 'runId'].map(key => ({ section: 'assignment', [key]: 'override' }))]) {
    refused(await f.tool(input, context), 'RESEARCH_TOOL_INVALID_INPUT');
  }
  refused(await f.tool({ section: 'guidance' }, origin), 'CALLER_UNBOUND');
  session.lifecycle = 'archived';
  refused(await f.tool({ section: 'guidance' }, context), 'CALLER_UNBOUND');
  session.lifecycle = 'active';
  session.cwd = path.dirname(session.cwd);
  refused(await f.tool({ section: 'guidance' }, context), 'CALLER_UNBOUND');
  session.cwd = workspace.cwd;
  const expected = { section: 'guidance' };
  f.hooks.exposure = 'denied'; refused(await f.tool(expected, context), 'ROLE_DENIED');
  f.hooks.exposure = 'always'; f.hooks.disabled = true; refused(await f.tool(expected, context), 'ROLE_DENIED');
  f.hooks.disabled = false;
  f.hooks.selection = row => ({ ...row, pendingToolNames: [], effective: 'next-turn' });
  refused(await f.tool(expected, context), 'ROLE_DENIED');
  f.hooks.selection = row => ({ ...row, toolNames: row.toolNames.filter(name => name !== alias) });
  refused(await f.tool(expected, context), 'ROLE_DENIED');
  delete f.hooks.selection;
  const task = [...f.tasks.values()].find(row => row.metadata.researchTaskKind === 'core-execution');
  const originalRun = task.metadata.researchRunId;
  task.metadata.researchRunId = 'different-run'; refused(await f.tool(expected, context), 'CORE_TASK_RECEIPT_MISMATCH');
  task.metadata.researchRunId = originalRun;
  assert.equal(f.calls.core.length, 0);
  await fs.writeFile(path.join(workspace.cwd, 'TASK.md'), 'Unconfirmed alternative assignment');
  refused(await f.tool({ section: 'assignment' }, context), 'WORKER_ASSIGNMENT_INVALID');
  assert.equal(f.tasks.size, 2);
});

test('graceful branch stop leaves the round running but denies new private reads', options, async t => {
  const f = await fixture(t, { branch: true }), { projectId, job, context } = await f.start();
  assert.deepEqual(good(await f.tool({ section: 'assignment' }, context)), { section: 'assignment', task: assignment });
  const graceful = await f.service.stopProjectWorker(projectId, job.runId);
  assert.equal(graceful.stopRequested, true);
  assert.equal(graceful.state, 'running');
  refused(await f.tool({ section: 'assignment' }, context), 'POOL_STOP_REQUESTED');
  refused(await f.tool({ section: 'glossary', symbol: 'R' }, context), 'POOL_STOP_REQUESTED');
  refused(await f.available.get('fact_get').execute({ fact_id: 'a'.repeat(16), context }), 'POOL_STOP_REQUESTED');
  assert.equal(f.calls.core.length, 0);
  assert.equal(f.tasks.size, 2);
});

test('force stop and authority revocation withhold settled branch reads', options, async t => {
  const f = await fixture(t, { branch: true }), { projectId, job, context } = await f.start();
  const fid = 'a'.repeat(16);
  const factMarkdown = `---\nfact_id: ${fid}\nproblem_id: ${projectId}\nauthor: saved-worker\npredecessors: []\nglossary_introduces: {}\nexternal_refs: []\n---\n\n## statement\nFixture statement.\n\n## proof\nFixture proof.\n`;
  await fs.mkdir(path.join(f.dataDir, 'context/projects', projectId, 'shared/fact_graph/facts'), { recursive: true });
  await f.write(projectId, `fact_graph/facts/${fid}.md`, factMarkdown);

  assert.deepEqual(good(await f.tool({ section: 'assignment' }, context)), { section: 'assignment', task: assignment });
  assert.deepEqual(good(await f.tool({ section: 'glossary', symbol: 'R' }, context)), { section: 'glossary', symbol: 'R', project: null, global: 'The field of real numbers.' });
  const factReply = good(await f.available.get('fact_get').execute({ fact_id: fid, context }));
  assert.equal(factReply.fact_id, fid);
  assert.equal(factReply.markdown, factMarkdown);

  // Authority revocation and force stop still withhold any settled Python read immediately
  for (const kind of ['selection', 'exposure', 'force-stop']) {
    const entered = deferred(), resume = deferred();
    f.hooks.afterCore = async () => { entered.resolve(); await resume.promise; };
    const pending = f.tool({ section: 'glossary', symbol: 'R' }, context);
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
  const afterForce = await f.tool({ section: 'assignment' }, context);
  assert.equal(afterForce.isError, true);
  assert.ok(['RUN_INACTIVE', 'CALLER_UNBOUND'].includes(afterForce.details.error.code), JSON.stringify(afterForce.details));
  assert.equal(f.tasks.size, 2);
});
