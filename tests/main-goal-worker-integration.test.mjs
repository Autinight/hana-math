import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { objectiveEvent } from '../packages/hana-math/objective-tools.mjs';
import { shortProjectTag } from '../packages/hana-math/session-naming.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';
import { padStrictNullableFields, strictifyJsonSchema } from '../packages/hana-math/action-registry.mjs';
// Joint SOFTWARE acceptance only. Real services/helpers/Core, opaque Host/model
// events and identities. No real App, model, research data or mathematics.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { syncBuiltinESMExports } from 'node:module';
import { createSummaryWriter } from '../packages/hana-math/report-writer.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { proofCoreCaller, seedObjectiveFacts, submitVerifiedFact } from './helpers/proof-core-fixture.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createProfileService } from '../packages/hana-math/profile-service.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerHorizonTools } from '../packages/hana-math/horizons/tools.mjs';
import { AppSdkError } from '../packages/hana-math/sdk/app-contract/sdk-error.js';

const APP = 'hana-math', repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const supportsWorkerExchange = process.platform === 'darwin' && process.arch === 'arm64';
const execute = promisify(execFile), clone = structuredClone;
// Software lock contention only: separate Core child, real LOCK_NB rejection.
const lockedCore = `import fcntl, os, subprocess, sys
from pathlib import Path
p = Path(sys.argv[1]); p.parent.mkdir(parents=True, exist_ok=True)
fd = os.open(p, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    result = subprocess.run([sys.executable, *sys.argv[2:]], close_fds=True, timeout=10, check=False)
    raise SystemExit(result.returncode)
finally:
    fcntl.flock(fd, fcntl.LOCK_UN); os.close(fd)
`;
// Enlarge the proposed Objective snapshot after graph mutation, before Core's publication check.
const overflowSnapshot = `import runpy, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]) / 'engine/src'))
from hana_math_engine import research
original = research._check_objective_capacity
def check(files, directories):
    files[Path('opaque-overflow.bin')] = b'x' * (research.MAX_JSON + 1)
    original(files, directories)
research._check_objective_capacity = check
sys.argv = sys.argv[2:]
runpy.run_path(sys.argv[0], run_name='__main__')
`;
const REPORT = { verification_report: { summary: 'opaque software verifier fixture', critical_errors: [], gaps: [] }, verdict: 'correct', repair_hints: '' };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
function deadline(promise, label, ms = 15000) {
  let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Fixture deadline: ${label}`)), ms); })]).finally(() => clearTimeout(timer));
}
function good(reply) { assert.equal(reply.isError, false, JSON.stringify(reply.details)); return reply.details; }

async function fixture(t, behavior = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'joint-main-worker-')));
  const dataDir = path.join(base, 'data'), packageRoot = path.join(base, 'package');
  const scope = new AsyncLocalStorage(), tools = new Map(), handlers = new Map(), schedules = new Map(), tasks = new Map();
  const hosts = new Map(), contextsByToken = new Map(), subscriptions = new Set(), processes = new Map(), events = new Map();
  const jobs = [], errors = [], gates = [];
  const calls = { create: [], send: [], abort: [], schedule: [], tasks: [], core: [], tools: [] };
  let research, project, registration, workerCore, workerIndex = 0, prepareLockHeld = false;
  const event = key => { if (!events.has(key)) events.set(key, deferred()); return events.get(key); };
  const gate = () => { const value = deferred(); gates.push(value); return value; };
  const wait = key => deadline(event(key).promise, key);
  async function close() {
    // Both controllers stop accepting work before scripted model barriers open.
    const closingProject = project?.dispose(), closingResearch = research?.dispose();
    for (const item of gates) item.resolve();
    let outcomes;
    try {
      outcomes = await deadline(Promise.allSettled([closingProject, closingResearch]), 'service cleanup', 25000);
      await deadline(Promise.allSettled(jobs), 'script cleanup');
    } finally { await registration?.dispose(); await workerCore?.dispose(); }
    for (const outcome of outcomes) assert.equal(outcome.status, 'fulfilled', outcome.reason?.stack);
    assert.equal(subscriptions.size, 0); assert.equal(handlers.size, 0);
  }
  t.after(async () => { try { await close(); assert.deepEqual(errors.map(e => e.stack), []); } finally { await fs.rm(base, { recursive: true, force: true }); } });
  await fs.mkdir(dataDir); await fs.mkdir(packageRoot);
  // Same relocated packaged-entry protocol as research-integration.test.mjs.
  const source = path.join(repo, 'packages/hana-math');
  for (const relDir of ['roles', 'prompts']) {
    await fs.cp(path.join(source, relDir), path.join(packageRoot, relDir), { recursive: true });
  }
  for (const name of ['runtime/research_entry.py', 'runtime/core_entry.py', 'runtime/research_read_frame.py']) {
    await fs.mkdir(path.dirname(path.join(packageRoot, name)), { recursive: true }); await fs.copyFile(path.join(source, name), path.join(packageRoot, name));
  }
  await fs.cp(path.join(repo, 'engine/src'), path.join(packageRoot, 'engine/src'), { recursive: true, filter: name => !name.includes('__pycache__') && !name.endsWith('.pyc') });
  await fs.mkdir(path.join(packageRoot, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'dependencies/python/bin/python3'), 'opaque runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3' }));
  const roles = ['main', 'worker', 'verifier', 'evaluator'];
  const agents = roles.map(role => ({ id: `saved-${role}`, state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private', plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: role } }));
  const privateAgent = id => id.startsWith('hmr-');
  const model = agentId => ({ provider: 'opaque-provider', id: `${privateAgent(agentId) ? 'saved-worker' : agentId}-model` });
  function hostContext(session) {
    const context = Object.freeze({ callToken: `opaque-host-token-${session.sessionId}`, sessionPath: session.path });
    contextsByToken.set(context.callToken, context); return context;
  }
  const creator = { sessionId: 'opaque-creator', path: '/opaque-host/creator.jsonl', agentId: 'ordinary-user-agent', namespace: 'home', visibility: 'public', ownerPluginId: null, lifecycle: 'active' };
  hosts.set(creator.sessionId, creator); const origin = hostContext(creator);
  async function tool(name, args, ctx = origin) {
    assert.equal(contextsByToken.get(ctx.callToken), ctx, 'only Host-issued contexts may enter registered tools');
    assert.equal(Object.hasOwn(args, 'context'), false); assert.ok(tools.has(name));
    const caller = [...hosts.values()].find(session => session.path === ctx.sessionPath);
    if (caller?.agentId === 'saved-main' && (name === 'goal' || name === 'math_goal')) {
      assert.ok(caller.toolNames.includes(name), 'main Goal tool must be selected by the Host fixture');
    }
    return scope.run({ kind: 'model-tool', context: ctx, name, action: args.action, newMain: args.newMain }, async () => {
      const result = await tools.get(name).execute({ ...clone(args), context: ctx });
      assert.deepEqual(JSON.parse(result.content[0].text), result.details);
      calls.tools.push({ name, args: clone(args), sessionPath: ctx.sessionPath, result: clone(result) }); return result;
    });
  }
  function sessionRow(session) {
    const { context, workerIndex, turn, aborted, ...row } = session;
    return clone(row); // Host context/token and script bookkeeping are not API rows.
  }
  async function emit(session, data) {
    for (const item of [...subscriptions]) if (item.filter.sessionPath === session.path && item.filter.types.includes(data.type)) item.callback({ ...data, sessionId: session.sessionId }, session.path);
  }
  async function scriptedTurn(session) {
    await emit(session, { type: 'agent_start' });
    let text = 'opaque completed model turn';
    if (privateAgent(session.agentId)) {
      const reply = await behavior.workerTurn(session, tool);
      if (typeof reply === 'string') text = reply;
    } else if (session.agentId === 'saved-evaluator') {
      text = await behavior.evaluate(session, (name, args) => tool(name, args, session.context));
    } else if (session.agentId === 'saved-verifier') {
      if (behavior.holdVerifier) {
        event('verifier-send').resolve(session);
        await behavior.holdVerifier.promise;
        if (session.aborted) return;
      }
      if (session.toolNames.includes('math_coverage_report')) {
        const report = await behavior.coverageTurn(session, tool);
        good(await tool('math_coverage_report', report, session.context));
      } else {
        if (behavior.verifierTurn) await behavior.verifierTurn(session, tool);
        good(await tool('math_verification_report', behavior.report ?? REPORT, session.context));
      }
      text = 'Review submitted.';
    }
    if (session.aborted) return;
    session.streaming = false;
    const stopReason = behavior.stopReason?.(session) ?? 'stop';
    await emit(session, { type: 'message_end', message: { role: 'assistant', content: text, stopReason } });
    await emit(session, { type: 'agent_end', messages: [{ role: 'assistant', content: text, stopReason }] });
    await emit(session, { type: 'turn_end', aborted: false });
  }
  const sdk = { dataDir,
    tools: {
      async register(def) { assert.equal(tools.has(def.name), false); tools.set(def.name, def); return () => tools.delete(def.name); },
      async list({ scope }) {
        assert.equal(scope, 'own'); return [...tools.values()].map(def => ({ name: def.name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
      },
    },
    agents: {
      async create() { assert.fail('use the configured role'); },
      async list() { return { agents: clone(agents) }; },
      async config({ agentId }) { assert.ok(agents.some(agent => agent.id === agentId)); return { config: { tool_call_mode: 'full', agent: { name: agentId }, models: { chat: model(agentId) } } }; },
      async createFromRole() { assert.fail('no role cloning'); }, async updateConfig() { assert.fail('no role edits'); },
    },
    models: { async listAvailable() { return { models: agents.filter(a => !privateAgent(a.id)).map(agent => model(agent.id)) }; } },
    storage: { global: { async get(key, fallback) { const role = roles.find(role => key === `profile.role.${role}`); return role ? { agentId: `saved-${role}` } : fallback; }, async set() { assert.fail('no saved-role writes'); } } },
    sessions: {
      async create(input) {
        const caller = scope.getStore();
        if (caller?.kind === 'model-tool' && caller.name === 'goal' && caller.action === 'complete') {
          assert.equal(input.agentId, 'saved-verifier');
          assert.match(input.kind, /^math-coverage:/);
        } else if (caller?.kind === 'model-tool') {
          assert.equal(input.agentId, 'saved-main');
          assert.equal(caller.context, origin);
          assert.deepEqual([caller.name, caller.action, caller.newMain], ['math_goal', 'resume', true]);
        } else assert.equal(caller?.kind, 'app');
        assert.equal(input.memoryEnabled, false);
        const isMain = input.agentId === 'saved-main'; assert.equal(input.namespace, isMain ? 'home' : 'app'); assert.deepEqual(input.model, model(input.agentId));
        const sessionId = `joint-session-${hosts.size}`;
        const session = { sessionId, path: `/opaque-host/${sessionId}.jsonl`, agentId: input.agentId, cwd: input.cwd, kind: input.kind,
          ownerPluginId: APP, visibility: isMain ? 'public' : 'plugin_private', namespace: input.namespace, lifecycle: 'active', streaming: false, turn: 0 };
        if (privateAgent(input.agentId)) session.workerIndex = ++workerIndex;
        session.context = hostContext(session); hosts.set(sessionId, session); calls.create.push(clone(input));
        return { ok: true, ...sessionRow(session), sessionPath: session.path, sessionRef: { sessionId, sessionPath: session.path }, modelId: input.model.id, modelProvider: input.model.provider };
      },
      async get({ scope, sessionId, sessionPath }) {
        const value = sessionId ? hosts.get(sessionId) : [...hosts.values()].find(row => row.path === sessionPath);
        if (scope === 'all') assert.ok(value && sessionId === undefined && value.path === sessionPath);
        else assert.ok(value?.ownerPluginId === APP, 'App session lookup must stay own');
        return { session: sessionRow(value) };
      },
      async list(input) { return { sessions: [...hosts.values()].filter(row => row.ownerPluginId === APP && (!input?.agentId || row.agentId === input.agentId)).map(row => sessionRow(row)) }; },
      async context({ sessionId }) { const row = hosts.get(sessionId); assert.equal(row.ownerPluginId, APP); return { sessionId, model: model(row.agentId), isStreaming: row.streaming, isCompacting: row.compacting === true, pendingMessageCount: 0 }; },
      async setActiveTools({ sessionId, toolNames }) {
        assert.ok(hosts.has(sessionId)); const available = new Set(['read', 'web_search', 'web_fetch', 'subagent', 'subagent_reply', 'subagent_message', 'subagent_close', 'wait_for_tasks', 'current_status', 'loop_control', ...tools.keys()]);
        assert.equal(new Set(toolNames).size, toolNames.length); assert.ok(toolNames.every(name => available.has(name)));
        if (behavior.readAlias) toolNames = toolNames.map(name => name === 'verifier_fact_get' ? behavior.readAlias : name);
        hosts.get(sessionId).toolNames = [...toolNames]; return { sessionId, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
      },
      async tools({ sessionId }) { return { sessionId, toolNames: [...hosts.get(sessionId).toolNames] }; },
      async getToolSelection({ sessionId }) { return { sessionId, toolNames: [...hosts.get(sessionId).toolNames], effective: 'current', pendingToolNames: null }; },
      async send(input) {
        const row = hosts.get(input.sessionId); assert.equal(row.ownerPluginId, APP); calls.send.push(clone(input)); row.turn++;
        if (row.agentId === 'saved-main') {
          event(`main-send:${row.sessionId}:${row.turn}`).resolve(input);
        }
        else {
          row.streaming = true;
          const job = new Promise(resolve => setImmediate(resolve)).then(() => scriptedTurn(row)).catch(async error => {
            errors.push(error); row.streaming = false; await emit(row, { type: 'agent_end', messages: [{ role: 'assistant', content: 'opaque fixture error', stopReason: 'error' }] });
          }); jobs.push(job);
        }
        return { accepted: true, sessionId: row.sessionId, sessionPath: row.path, sessionRef: { sessionId: row.sessionId, sessionPath: row.path } };
      },
      async abort({ sessionId }) { const row = hosts.get(sessionId); assert.notEqual(row.agentId, 'saved-main'); row.aborted = true; row.streaming = false; calls.abort.push(sessionId); return { ok: true, aborted: true, sessionId, sessionRef: { sessionId, sessionPath: row.path } }; },
    },
    bus: { async subscribe(callback, filter) { const item = { callback, filter }; subscriptions.add(item); return Object.assign(() => subscriptions.delete(item), { ready: Promise.resolve() }); } },
    tasks: {
      async registerHandler(key, handler) { assert.equal(handlers.has(key), false); handlers.set(key, handler); return Object.assign(() => handlers.delete(key), { ready: Promise.resolve() }); },
      async create(input) {
        assert.equal(Object.hasOwn(input, 'parentSessionId'), false); assert.equal(Object.hasOwn(input, 'parentSessionPath'), false);
        let parent = null;
        if (input.scope === 'session') {
          const ctx = scope.getStore()?.context; assert.equal(input.callToken, ctx?.callToken);
          assert.equal(contextsByToken.get(input.callToken), ctx); parent = [...hosts.values()].find(row => row.path === ctx.sessionPath); assert.ok(parent);
        } else { assert.equal(input.scope, 'app'); assert.equal(input.delivery, 'none'); assert.equal(input.callToken, undefined); }
        const { callToken, ...definition } = input;
        const row = { ...clone(definition), handlerKey: input.handlerKey ?? null, taskId: `joint-task-${tasks.size + 1}`, pluginId: APP, status: 'pending', parentSessionId: parent?.sessionId ?? null, parentSessionPath: parent?.path ?? null };
        tasks.set(row.taskId, row); calls.tasks.push(clone(row)); return clone(row);
      },
      async get(id) { return clone(tasks.get(id)); }, async list() { return clone([...tasks.values()]); },
      async schedule(input) { assert.equal(input.scope, 'app'); assert.equal(input.callToken, undefined); const row = { ...clone(input), intervalMs: input.intervalMs ?? null, scheduleId: `joint-schedule-${calls.schedule.length + 1}`, pluginId: APP }; schedules.set(row.scheduleId, row); calls.schedule.push(clone(row)); return clone(row); },
      async getSchedule(id) { return clone(schedules.get(id) ?? null); }, async listSchedules() { return clone([...schedules.values()]); },
      async unschedule(id) { if (!schedules.delete(id)) throw Object.assign(new Error('opaque schedule absent'), { code: 'APP_HOST_ERROR' }); return { ok: true }; },
      async complete(id, result) { const row = tasks.get(id); Object.assign(row, { status: 'completed', result }); event(`task:${id}`).resolve(clone(row)); return clone(row); },
      async fail(id, error) { const row = tasks.get(id); Object.assign(row, { status: 'failed', error }); event(`task:${id}`).resolve(clone(row)); return clone(row); },
      async getDelivery() { return { state: 'staged', delivered: false }; },
    },
    runtime: {
      async start(input) {
        assert.equal(input.command, path.join(packageRoot, 'dependencies/python/bin/python3'));
        assert.deepEqual(input.args.slice(0, 4), ['-I', '-S', '-B', path.join(packageRoot, 'runtime/research_entry.py')]);
        assert.equal(input.profile, 'scoped'); assert.equal(input.network, 'none'); // Requested API contract, not a real Host sandbox claim.
        const owner = tasks.get(input.taskId); assert.ok(owner); assert.equal(owner.scope, 'app'); assert.equal(owner.parentSessionId, null);
        assert.equal(input.callToken, undefined); assert.ok(['pending', 'running'].includes(owner.status));
        const request = JSON.parse(await fs.readFile(input.args[4], 'utf8'));
        assert.equal(input.cwd, path.join(dataDir, 'research/core-calls', request.requestId));
        if (behavior.unknownWrite && request.operation === 'fact_submit') { event('unknown-write').resolve(request); throw Object.assign(new Error('opaque unknown runtime start'), { code: 'APP_HOST_ERROR' }); }
        if (!prepareLockHeld && request.operation === behavior.busyOperation) {
          prepareLockHeld = true;
          const lock = path.join(dataDir, 'context/projects', request.context.projectId, 'research/control/project.lock');
          await execute('python3.12', ['-I', '-S', '-B', '-c', lockedCore, lock, ...input.args], { cwd: input.cwd, timeout: 15000, maxBuffer: 2 << 20 });
        } else if (behavior.snapshotOverflow && request.operation === 'fact_submit') {
          await execute(process.env.PYTHON312 || 'python3.12', ['-I', '-S', '-B', '-c', overflowSnapshot, packageRoot, ...input.args.slice(3)], { cwd: input.cwd, timeout: 15000, maxBuffer: 2 << 20 });
        } else await execute('python3.12', input.args, { cwd: input.cwd, timeout: 15000, maxBuffer: 2 << 20 });
        const envelope = JSON.parse(await fs.readFile(input.args[5], 'utf8')); assert.equal(envelope.requestId, request.requestId);
        calls.core.push({ request, envelope, taskId: owner.taskId });
        const result = { runtimeId: randomUUID(), state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
        processes.set(result.runtimeId, result); return clone(result);
      },
      async get(id) { return clone(processes.get(id)); }, async stop(id) { return clone(processes.get(id)); }, async watch() { assert.fail('fixture process already exited'); },
    },
    resources: { async stage() { assert.fail('small opaque facts should not require staging'); } },
  };
  const privateSdk = installResearcherFixture(sdk, agents), pool = createPrivatePool(sdk);
  const contexts = createContextService(sdk, { packageRoot }), profiles = createProfileService(sdk);
  const createCore = (options = {}) => createResearchRuntime(sdk, { packageRoot, platform: 'darwin', arch: 'arm64', timeoutMs: 20000, ...(options.taskId ? { taskId: options.taskId } : {}) });
  const literature = { async search() { assert.fail('no literature/network'); } };
  async function boot() {
    if (supportsWorkerExchange) workerCore = createAppResearchCore(sdk, { packageRoot, timeoutMs: 20000 });
    research = await createResearchService(sdk, { contexts, profiles, createCore: workerCore?.createCore ?? createCore,
      sessions: createResearchSessions(sdk), literature });
    project = await createProjectService(sdk, { pool,
      summaryWriter: createSummaryWriter({ sdk, sessions: createResearchSessions(sdk), profiles }),
      directorAccess: { withDirector: async (ctx, fn) => {
        if (ctx !== origin) throw Object.assign(new Error(), { code: 'HORIZONS_ACCESS_DENIED' });
        return fn({ agentId: 'director', revision: 1 });
      }, withStaffingDirector: async (ctx, fn) => {
        assert.equal(ctx, origin); return fn({ agentId: 'director', revision: 1 }, async () => true);
      } }, contexts, profiles, research, createCore, literature });
    registration = await registerMathResearch(sdk, research, project);
  }
  await registerHorizonTools(sdk, {});
  await boot();
  async function dispatch(predicate) {
    const row = [...schedules.values()].find(predicate); assert.ok(row, 'expected scheduled action');
    return scope.run({ kind: 'app' }, () => handlers.get(row.handlerKey).run({ kind: 'schedule', scheduleId: row.scheduleId, input: clone(row.payload) }));
  }
  return { dataDir, sdk, privateSdk, pool, tools, agents, get research() { return research; }, get project() { return project; }, calls, hosts, origin, tool, dispatch, wait, event, gate, close, behavior,
    externalAssistant() {
      const assistant = { ...creator, sessionId: 'another-assistant', path: '/opaque-host/another.jsonl' };
      hosts.set(assistant.sessionId, assistant);
      return hostContext(assistant);
    },
    async restart() { await close(); await boot(); } };
}

const options = { timeout: 60000 };

function assertRoleTools({ toolNames }, role) {
  for (const name of ['leader_objective_notes', 'objective_report']) {
    assert.equal(toolNames.includes(name), role === 'leader', name);
  }
}

async function reportToMain(t, h, turn, text) {
  good(await turn.call('objective_report', { text }));
  await t.waitFor(() => assert.ok(h.calls.send.some(s => s.sessionId === h.main.sessionId && s.text.includes(text))));
}

function materialEntries(sessionId, name, request, receipt) {
  return { sessionId, leafId: 'result', entries: [
    { id: 'call', parentId: null, type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'read-id', name, arguments: request }] } },
    { id: 'result', parentId: 'call', type: 'message', message: { role: 'toolResult', toolCallId: 'read-id', toolName: name, ...receipt } },
  ] };
}

async function privateIntegration(t, behavior = {}) {
  const f = await fixture(t, behavior);
  f.sdk.capabilities = { get: async () => ({ capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: 'session' }] }) };
  const { pool } = f;
  const operator = { actor: 'operator', guard() {} };
  const profiles = {};
  if (behavior.team) assert.deepEqual((await pool.settings()).people, []);
  for (const [romanName, cost] of Object.entries(behavior.team ?? { Iris: 1, Sage: 1 })) profiles[romanName] = await pool.saveProfile({
    expectedRevision: 0, changes: { romanName, displayName: '机密', cost,
      model: { provider: 'opaque-provider', id: 'saved-worker-model' }, instructions: 'Check every equality case in detail.' },
  }, operator);
  const queued = good(await f.tool('math_project', { action: 'create', problem: behavior.problem ?? 'Research the equality case.',
    researchers: behavior.team ? Object.keys(behavior.team) : ['Iris'], capacity: behavior.capacity ?? 2 }));
  const pid = queued.projectId;
  await f.dispatch(row => row.payload?.projectId === pid);
  const receipt = await f.wait('task:' + queued.taskId);
  assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
  const main = [...f.hosts.values()].find(s => s.agentId === 'saved-main');
  const raw = (args, name) => f.tool(name, args, main.context);
  const strict = (args, name) => raw(padStrictNullableFields(args, strictifyJsonSchema(f.tools.get(name).parameters)), name);
  const team = args => strict(args, 'team').then(good);
  const status = () => team({ action: 'status' });
  const objective = args => strict(args, 'main_objective').then(good);
  const createObjective = async (statement, title = 'Boundary') => (await objective({ action: 'create', title, statement })).objectiveId;
  const assign = (objectiveId, researchers = ['Iris'], fields = {}) => team({ action: 'assign', objectiveId, researchers, ...fields });
  const dispatch = async ({ runId }) => {
    const root = f.calls.tasks.find(a => a.scope === 'session' && a.metadata?.researchRunId === runId);
    assert.ok(root, runId);
    await f.dispatch(row => row.payload?.runId === runId);
    return root;
  };
  const start = async statement => {
    const objectiveId = await createObjective(statement);
    const batch = await assign(objectiveId);
    const [member] = batch.researchers;
    assert.equal(member.state, 'accepted', JSON.stringify(batch));
    const root = await dispatch(member);
    return { objectiveId, runId: member.runId, root };
  };
  // Keep a scripted model turn open until its caller releases it. This lets
  // tests issue tools under the actual session binding, including stale calls.
  f.behavior.workerTurn ??= async session => {
    const gate = f.gate();
    const call = (name, args) => f.tool(name, args, session.context);
    const standby = async () => {
      assert.equal(good(await call('research_mode', { action: 'standby', reason: 'Waiting for evidence.' })).autonomous, false);
      gate.resolve();
    };
    const text = f.calls.send.findLast(s => s.sessionId === session.sessionId).text;
    f.event('turn:' + session.workerIndex + ':' + session.turn).resolve({ session, call, text, standby, finish: gate.resolve });
    return gate.promise;
  };
  const turn = (index = 1, n = 1) => f.wait('turn:' + index + ':' + n);
  const run = async runId => JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/runs', runId, 'run.json')));
  const balance = remaining => t.waitFor(async () => assert.equal((await status()).remaining, remaining), { timeout: 5000 });
  return { ...f, pool, profiles, main, pid, raw, strict, status, team, objective, createObjective, assign, dispatch, start, turn, run, balance,
    dispatchSchedule: f.dispatch, operator };
}

for (const restored of ['immediately', 'on exit', 'after restart']) test(`Project setup receipt lost: original task readable ${restored}`, async t => {
  const f = await fixture(t);
  f.sdk.capabilities = { get: async () => ({ capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: 'session' }] }) };
  await createPrivatePool(f.sdk).saveProfile({ expectedRevision: 0, changes: { romanName: 'Iris', displayName: 'Iris', cost: 1,
    model: { provider: 'opaque-provider', id: 'saved-worker-model' } } }, { actor: 'operator', guard() {} });
  const { projectId, taskId } = good(await f.tool('math_project', { action: 'create', problem: 'Check equality.', researchers: ['Iris'], capacity: 1 }));
  const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const disk = async () => JSON.parse(await fs.readFile(file));
  const goal = (action, extra) => f.tool('math_goal', { action, projectId, ...extra });
  const tasks = f.sdk.tasks, { complete, get, fail } = tasks;
  let unavailable = false, readBack = false, completions = 0, failures = 0;
  tasks.complete = async (id, result) => {
    const receipt = await complete(id, result);
    if (id === taskId && ++completions === 1) {
      unavailable = restored !== 'immediately';
      throw Object.assign(new Error('Lost completion receipt'), { code: 'APP_HOST_ERROR' });
    }
    return receipt;
  };
  tasks.fail = (id, error) => { if (id === taskId) failures++; return fail(id, error); };
  tasks.get = async id => {
    if (id === taskId && unavailable) throw new Error('Host unavailable');
    const row = await get(id);
    if (id === taskId && row.status === 'completed') readBack = true;
    return row;
  };
  await f.dispatch(row => row.handlerKey === 'math-project-setup' && row.payload.projectId === projectId);
  assert.partialDeepStrictEqual(await f.wait('task:' + taskId), { status: 'completed', result: { projectId, startup: 'accepted' } });
  await t.waitFor(async () => assert.notEqual((await disk()).taskSettlement, 'pending'));
  const { main, startup, taskSettlement } = await disk();
  assert.equal(startup.state, 'accepted');
  assert.equal(taskSettlement, unavailable ? 'unknown' : 'confirmed');
  assert.deepEqual(f.calls.send.map(s => s.sessionId), [main.sessionId]);
  if (restored === 'on exit') unavailable = false;
  assert.equal((await f.project.dispose()).cleanupPending, unavailable);
  const closed = await disk();
  assert.equal(closed.taskSettlement, unavailable ? 'unknown' : 'confirmed');
  if (!unavailable) assert.ok(!closed.taskError);
  assert.equal(readBack, !unavailable);

  const list = t.mock.method(tasks, 'list'), lookup = t.mock.method(tasks, 'get');
  await f.restart();
  assert.equal(list.mock.callCount(), 0);
  assert.ok(!lookup.mock.calls.some(c => c.arguments[0] === taskId));
  assert.equal(good(await goal('pause')).state, 'paused');
  if (unavailable) {
    const blocked = await goal('resume');
    assert.equal(f.calls.send.length, 1);
    assert.equal(blocked.isError, true, JSON.stringify(blocked.details));
    assert.equal(blocked.details.error.code, 'PROJECT_RECOVERY_UNSETTLED');
    unavailable = false;
  }
  assert.equal(good(await goal('resume')).state, 'active');
  assert.equal(readBack, true);
  const settled = await disk();
  assert.partialDeepStrictEqual(settled, { projectId, taskId, taskSettlement: 'confirmed' });
  assert.ok(!settled.taskError);
  const drained = () => t.waitFor(async () => assert.equal(good(await goal('status')).sendInFlight, false));
  await drained();
  assert.equal(good(await goal('resume', { newMain: true })).state, 'active');
  await drained();
  const next = (await disk()).main.sessionId;
  assert.notEqual(next, main.sessionId);
  assert.deepEqual(good(await f.tool('math_project', { action: 'dashboard_follow', projectId })), { projectId, enabled: true });
  assert.deepEqual(f.calls.send.map(s => s.sessionId), [main.sessionId, main.sessionId, next]);
  assert.equal(f.calls.send.filter(s => s.text === f.calls.send[0].text).length, 1);
  assert.deepEqual(f.calls.tasks.filter(row => row.handlerKey === 'math-project-setup').map(row => row.taskId), [taskId]);
  // After a restart, unopened report history independently keeps shutdown pending.
  await assert.rejects(f.project.summaryStatus({ projectId, reportId: `report-${randomUUID()}` }, f.origin),
    { code: 'PROJECT_REPORT_NOT_FOUND' });
  assert.equal((await f.project.dispose()).cleanupPending, false);
  assert.deepEqual([completions, failures], [1, 0]);
});

test('Objective integration: one session gets two results and a rejection, changes proof, then completes with both Facts', options, async t => {
  const h = await privateIntegration(t);
  const main = async (name, args) => good(await h.raw(args, name));
  const { objectiveId } = await main('main_objective', { action: 'create', title: 'Signs', statement: 'Inspect the two cases.' });
  const complete = h.gate();
  const corrected = h.gate();
  let sid, first, second, proofId, originalProof, reviewCount = 0;
  const statement = '  The first case.\n\n## Hypotheses\nAssume the first condition.\n';
  const proof = 'First step.\n\n## Second step\nLast step.';
  h.behavior.verifierTurn = async (s, invoke) => {
    assert.ok(s.toolNames.includes('verifier_fact_get'));
    assert.ok(!s.toolNames.includes('fact_get') && !s.toolNames.includes('math_material_read'));
    reviewCount++;
    if (reviewCount === 2 || reviewCount === 3) {
      const premise = good(await invoke('verifier_fact_get', { factId: first }, s.context));
      assert.equal(premise.statement, statement);
      assert.equal((await invoke('math_material_read', { path: 'glossary.json' }, s.context)).isError, true);
    }
    h.behavior.report = reviewCount === 2 ? { verdict: 'wrong', repair_hints: 'Check the endpoint.',
      verification_report: { summary: 'Missing endpoint.', critical_errors: [], gaps: [{ location: 'Line 1', issue: 'No endpoint argument.' }] } } : REPORT;
  };
  h.behavior.workerTurn = async (s, invoke) => {
    try {
      sid ??= s.sessionId;
      assert.equal(s.sessionId, sid);
      const call = async (tool, args) => good(await invoke(tool, args, s.context));
      const submit = async fields => assert.equal((await call('fact_submit', fields)).pending, true);
      const input = h.calls.send.findLast(x => x.sessionId === sid).text;
      if (s.turn === 1) return submit({ title: 'First case', statement, proof });
      const id = /Fact ([a-f0-9]{16})/.exec(input)?.[1];
      if (s.turn === 2) {
        first = id;
        assert.ok(first, input);
        assert.deepEqual((await call('fact_search', { query: 'Hypotheses' })).results, [{ factId: first, statement }]);
        return submit({ title: 'Second case', statement: 'The second case.', proof: 'Check interior points.', predecessors: [first] });
      }
      if (s.turn === 3) {
        assert.match(input, /No endpoint argument/);
        return submit({ title: 'Second case', statement: 'The second case.', proof: 'Include the missing endpoint.', predecessors: [first] });
      }
      if (s.turn === 4) {
        second = id;
        assert.ok(second && second !== first, input);
        return submit({ factId: second, proof: 'An independent derivation.', intuition: 'Distinctive shortcut.' });
      }
      if (s.turn === 6) {
        assert.ok(input.includes('Proof ' + originalProof + ' of Fact ' + second + ' was revoked. The statement remains established.'));
        corrected.resolve();
        return;
      }
      assert.equal(s.turn, 5);
      assert.equal(id, second);
      proofId = /Alternative proof ([a-f0-9]{16})/.exec(input)?.[1];
      assert.ok(proofId, input);
      const versions = await call('fact_get', { factId: second, section: 'proofs' });
      assert.equal(versions.proofs.length, 2);
      assert.equal(versions.proofs.find(p => p.proofId === proofId).active, false);
      originalProof = versions.proofs.find(p => p.active).proofId;
      await call('research_mode', { action: 'standby', reason: 'Both cases proved.' });
      complete.resolve();
    } catch (error) { complete.resolve(error); throw error; }
  };
  const batch = await main('team', { action: 'assign', objectiveId, researchers: ['Iris'] });
  const { runId } = batch.researchers[0];
  assert.equal(batch.remaining, 1);
  await h.dispatchSchedule(row => row.payload?.runId === runId);
  const task = h.calls.tasks.find(t => t.scope === 'session' && t.metadata?.researchRunId === runId);
  const failure = await deadline(Promise.race([complete.promise, h.event('task:' + task.taskId).promise.then(row => new Error(JSON.stringify(row)))]), 'four reviews');
  if (failure) {
    const run = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', runId, 'run.json')));
    throw new Error(JSON.stringify({ core: h.calls.core.map(c => [c.request.operation, c.envelope.error]), error: run.error, submissions: run.submissions.map(s => s.state),
      phases: run.sessions.map(s => [s.role, s.phase, s.error]), tools: h.calls.tools.map(t => [t.name, t.result.details.error?.code]) }), { cause: failure });
  }
  assert.equal(reviewCount, 4);
  assert.equal((await main('team', { action: 'status' })).remaining, 1);
  assert.ok(!h.calls.send.some(msg => msg.sessionId === h.main.sessionId && msg.text.includes(first)));
  const graph = (action, args) => main('main_fact_graph', { action, ...args });
  assert.deepEqual((await graph('closure', { factIds: [second] })).nodes.map(n => n.factId).sort(), [first, second].sort());
  await graph('switch_proof', { factId: second, proofId });
  assert.deepEqual((await graph('closure', { factIds: [second] })).nodes.map(n => n.factId), [second]);
  let correction;
  h.project.setPaperRevocationNotifier(async event => { correction = event; });
  const revoked = await main('fact_revoke', { action: 'revoke_proof', factId: second,
    proofId: originalProof, reason: 'The original proof omitted a case.' });
  assert.deepEqual(revoked.revokedFactIds, []);
  assert.deepEqual(correction.invalidProofs, [{ factId: second, proofId: originalProof, cause: 'proof_revoked' }]);
  await deadline(corrected.promise, 'standby receives the proof correction');
  const settled = deferred();
  const unsubscribe = h.research.subscribeProjectWorkerSettlement(projectId => {
    if (projectId === h.pid) settled.resolve();
  });
  t.after(unsubscribe);
  const narrative = 'Together both cases settle the question.';
  h.behavior.coverageTurn = async (s, invoke) => {
    const read = async path => good(await invoke('math_material_read', { path }, s.context)).content;
    assert.equal(await read('STATEMENT.md'), 'Research the equality case.');
    const candidate = JSON.parse(await read('PROOF.md'));
    if (candidate.conclusions.length === 1) return {
      verdict: 'wrong', repair_hints: 'Address the omitted case.',
      verification_report: { summary: 'The claim is incomplete.', critical_errors: [],
        gaps: [{ location: 'Equality', issue: 'The second case is missing.' }] },
    };
    assert.deepEqual(candidate.conclusions.map(c => c.factId).sort(), [first, second].sort());
    assert.equal(candidate.narrative, narrative);
    return REPORT;
  };
  const partial = await main('goal', { action: 'complete', factIds: [first] });
  const rejection = await h.wait('task:' + partial.coverageTaskId);
  assert.equal(rejection.status, 'failed');
  assert.match(rejection.error, /The second case is missing/);
  assert.equal((await main('goal', { action: 'status' })).state, 'active');
  assert.equal((await h.project.proofArtifacts.list({ projectId: h.pid })).total, 0);

  const pending = await main('goal', { action: 'complete', factIds: [first, second], narrative });
  assert.equal(pending.status, 'verifying_coverage');
  const receipt = await h.wait('task:' + pending.coverageTaskId);
  assert.equal(receipt.status, 'completed', receipt.error);
  const done = receipt.result;
  assert.equal(done.state, 'completed');
  assert.deepEqual(done.completion.factIds, [first, second]);
  assert.equal(done.completion.artifact?.artifactKind, 'goal_proof', JSON.stringify(done.completion));
  assert.equal(done.completion.artifact.coversOriginalGoal, true);
  const frozen = await h.project.proofArtifacts.get({ projectId: h.pid, artifactId: done.completion.artifact.artifactId });
  assert.equal(frozen.artifact.proofManifest.proofIds[second], proofId);
  assert.equal(frozen.artifact.facts.find(f => f.factId === first).statement, statement);
  await h.wait('task:' + task.taskId);
  await deadline(settled.promise, 'session, tools and Core settled');
  assert.equal((await main('team', { action: 'status' })).remaining, 2);

  const papers = createPaperService(h.sdk, { canMountSource: h.project.canMountPaperSource,
    proofArtifacts: h.project.proofArtifacts, readCore: proofCoreCaller(h.dataDir, 'control-paper') });
  t.after(() => papers.dispose());
  assert.deepEqual((await papers.listSources()).projects.map(p => p.projectId), [h.pid]);
  const paper = await papers.create({ sources: [{ projectId: h.pid, artifactId: frozen.artifact.artifactId }], autoDraft: false });
  const { nodes } = await papers.sourceReader.computeClosure(paper.sources);
  assert.equal(nodes.find(n => n.factId === second).proofId, proofId);
  assert.equal(nodes.find(n => n.factId === first).markdown, frozen.artifact.facts.find(f => f.factId === first).rawMarkdown);
});

test('Objective integration: two members share the statement, not guidance; standby retains capacity and leadership follows the lease', options, async t => {
  const h = await privateIntegration(t, { team: { Iris: 1, Rowan: 1, Sage: 1, Talent: 3 }, capacity: 4 });
  const main = async (tool, args) => good(await h.raw(args, tool));
  const statement = 'Can the same bound hold without convexity?';
  const { objectiveId } = await main('main_objective', { action: 'create', title: 'Dumbbells', statement });
  const assign = { action: 'assign', objectiveId, researchers: ['Iris', 'Rowan'], leader: 'Iris', individualGuidance: { Rowan: 'Use a thin neck.' } };
  for (const researchers of [['Iris', 'Missing'], ['Talent', 'Rowan', 'Iris']]) {
    assert.equal((await h.raw({ ...assign, researchers, individualGuidance: {} }, 'team')).isError, true);
    assert.equal((await main('team', { action: 'status' })).remaining, 4);
  }
  const batch = await main('team', assign);
  assert.equal(batch.remaining, 2, JSON.stringify(batch));
  async function open(index) {
    const row = batch.researchers[index - 1];
    assert.ok(row.runId && !row.code, JSON.stringify(row));
    await h.dispatch(row);
    const turn = await h.turn(index);
    assert.ok(turn.text.includes(statement) && turn.text.includes('Iris') && turn.text.includes('Rowan'));
    assert.equal(turn.text.includes('Use a thin neck.'), row.researcher === 'Rowan');
    assertRoleTools(turn.session, row.researcher === 'Iris' ? 'leader' : 'worker');
    return turn;
  }
  const iris = await open(1);
  const reason = 'No further lead.\nCheck the endpoint separately.';
  const standby = () => iris.call('research_mode', { action: 'standby', reason });
  for (const reply of await Promise.all([standby(), standby()])) assert.equal(good(reply).autonomous, false);
  iris.finish();
  const rowan = await open(2);
  const [entry] = good(await rowan.call('worker_objective_memory', { action: 'read' })).entries;
  assert.equal(entry.author, 'Iris');
  assert.equal(entry.content, `Iris entered standby.\n${reason}`);
  assert.ok(!rowan.text.includes(reason));
  good(await rowan.call('worker_objective_memory', { action: 'write', content: 'Take opposite constants.' }));
  const awake = await h.turn(1, 2);
  assert.ok(awake.text.startsWith(objectiveEvent('wake')) && awake.text.endsWith('Take opposite constants.'));
  good(await awake.call('leader_objective_notes', { action: 'write', content: 'Try a symmetric neck.' }));
  // A Host reload reset the bound Main's tools between turns.
  const mainTools = h.main.toolNames;
  h.main.toolNames = ['read', 'current_status', ...mainTools];
  await reportToMain(t, h, awake, 'We have a test function.');
  assert.deepEqual(new Set(h.main.toolNames), new Set(mainTools));
  await awake.standby(); // Responding while on standby does not start another standby interval.
  await t.waitFor(async () => assert.equal((await h.run(batch.researchers[0].runId)).phase, 'standby'));
  await rowan.standby();
  await t.waitFor(() => assert.ok(h.calls.send.some(s => s.sessionId === h.main.sessionId
    && s.text.includes(objectiveId) && s.text.includes('All researchers are on standby.'))));
  const status = await main('team', { action: 'status' });
  assert.equal(status.remaining, 2);
  assert.equal((await h.raw({ action: 'assign', objectiveId, researchers: ['Talent'] }, 'team')).isError, true);
  await main('team', { action: 'set_leader', objectiveId, leader: 'Rowan' });
  const promoted = await h.turn(2, 2), demoted = await h.turn(1, 3);
  assertRoleTools(promoted.session, 'leader');
  assertRoleTools(demoted.session, 'worker');
  good(await promoted.call('leader_objective_notes', { action: 'edit', oldText: 'symmetric', newText: 'long' }));
  await reportToMain(t, h, promoted, 'The long neck works.');
  const stale = await demoted.call('leader_objective_notes', { action: 'write', content: 'Too late.' });
  assert.equal(stale.details.error?.code, 'ROLE_DENIED', 'the previous leader must not overwrite these notes');
  assert.equal(good(await demoted.call('worker_objective_notes', { action: 'read' })).content, 'Try a long neck.');
  assert.equal((await demoted.call('objective_report', { text: 'Too late.' })).isError, true);
  promoted.finish(); demoted.finish();
  assert.equal((await main('main_objective_notes', { objectiveId })).content, 'Try a long neck.');
  const settled = deferred();
  let settledCount = 0;
  const unsubscribe = h.research.subscribeProjectWorkerSettlement(projectId => {
    if (projectId === h.pid && ++settledCount === batch.researchers.length) settled.resolve();
  });
  t.after(unsubscribe);
  await main('team', { action: 'disband', objectiveId });
  for (const row of batch.researchers) {
    const task = h.calls.tasks.find(t => t.metadata?.researchRunId === row.runId && t.scope === 'session');
    await h.wait('task:' + task.taskId);
  }
  await deadline(settled.promise, 'both assignments settled');
  assert.equal((await main('team', { action: 'status' })).remaining, 4);
  assert.deepEqual((await main('main_objective', { action: 'get', objectiveId })).members, []);
  const saved = await main('main_objective_memory', { action: 'read', objectiveId });
  assert.deepEqual(saved.entries.map(e => e.content).sort(),
    [entry.content, 'Rowan entered standby.\nWaiting for evidence.', 'Take opposite constants.'].sort());
  const sent = h.calls.send.filter(s => s.sessionId === h.main.sessionId).map(s => s.text).join('\n');
  assert.doesNotMatch(sent, /Too late\.|No further lead|Waiting for evidence|Take opposite constants/);
});


test('Director saves a private researcher before project creation and can check the name after restart', options, async t => {
  const f = await fixture(t);
  const call = args => f.tool('math_researcher', args);
  const model = { provider: 'opaque-provider', id: 'saved-worker-model' };
  const check = { action: 'check', romanName: 'iris' };
  const fields = { romanName: 'Iris', model, cost: 2, displayName: '小林',
    description: 'Checks endpoint estimates.', identity: 'You study sharp constants.', instructions: 'Test equality.' };
  const avatar = await fs.readFile(path.join(repo, 'packages/hana-math/ui/assets/avatars/role-main.png'));
  const create = { action: 'create', ...fields, avatarFileId: 'iris-avatar' };
  f.sdk.resources.stat = async ref => {
    assert.deepEqual(ref, { kind: 'session-file', fileId: ref.fileId, sessionPath: f.origin.sessionPath });
    if (ref.fileId === 'stat-error') throw new Error('PRIVATE STAT');
    return { exists: true, size: ref.fileId === 'large' ? 512 * 1024 + 1 : avatar.length };
  };
  f.sdk.resources.read = async ref => {
    if (ref.fileId === 'read-error') throw new Error('PRIVATE READ');
    if (ref.fileId === 'undecodable') return { content: { type: 'unsupported' } };
    if (ref.fileId === 'changed') return { content: avatar.subarray(1) };
    if (ref.fileId === 'corrupt') return { content: Buffer.alloc(avatar.length) };
    assert.deepEqual(ref, { kind: 'session-file', fileId: 'iris-avatar', sessionPath: f.origin.sessionPath });
    return { content: avatar };
  };
  for (const avatarFileId of ['stat-error', 'read-error', 'undecodable', 'changed', 'corrupt']) {
    const { error } = (await call({ ...create, avatarFileId })).details;
    assert.equal(error.code, avatarFileId === 'changed' ? 'SETTINGS_FILE_CHANGED'
      : avatarFileId === 'corrupt' ? 'INVALID_AVATAR' : 'SETTINGS_FILE_UNAVAILABLE');
    assert.match(error.message, /No profile was saved/);
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE/);
  }
  assert.match((await call({ ...create, description: 'Two\nlines' })).details.error.message, /English on one line/);
  assert.equal(good(await call(check)).found, false);
  assert.equal((await call({ ...create, avatarFileId: 'large' })).details.error.code, 'SETTINGS_AVATAR_TOO_LARGE');
  assert.equal((await call({ ...check, avatarFileId: 'iris-avatar' })).details.error.category, 'invalid_input');
  for (const invalid of [{ ...create, profileId: 'other' }, { ...check, model }, { ...create, cost: 0 },
    { ...create, model: { ...model, id: 'retired' } }, { ...create, thinkingLevel: 'unsupported' }]) {
    assert.equal((await call(invalid)).details.error.category, 'invalid_input');
  }
  const { message, ...saved } = good(await call(create));
  assert.deepEqual(saved, { created: true, romanName: 'Iris', revision: 1, cost: 2 });
  assert.equal((await call({ ...create, romanName: 'IRIS', cost: 5 })).details.error.code, 'POOL_NAME_TAKEN');
  await f.restart();
  assert.deepEqual(good(await call(check)), { found: true, romanName: 'Iris', revision: 1, cost: 2 });
  good(await call({ action: 'create', romanName: '  Dawn ', model }));
  const { people, template } = await createPrivatePool(f.sdk).settings();
  assert.equal(people.length, 2);
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(people[0][key], value);
  assert.equal(people[0].avatarDataUrl, 'data:image/png;base64,' + avatar.toString('base64'));
  assert.equal(people[1].avatarDataUrl, null);
  assert.equal(people[1].displayName, 'Dawn');
  assert.equal(people[1].instructions, template.instructions);
  assert.equal(people[1].cost, 1);
  const update = { action: 'update', romanName: 'iris', expectedRevision: 1, cost: 3 };
  const retire = { action: 'retire', romanName: 'Iris', expectedRevision: 2 };
  for (const invalid of [{ ...create, expectedRevision: 1 }, { ...check, action: 'update', cost: 3 },
    { ...check, action: 'update', expectedRevision: 1 }, { ...retire, cost: 1 }, { ...check, action: 'retire' }]) {
    assert.equal((await call(invalid)).details.error.category, 'invalid_input');
  }
  const { pool } = f;
  const operator = { actor: 'operator', guard() {}, async recheck() {} };
  const grant = { projectId: 'first', researchers: ['Iris'], capacity: 4, expectedRevision: 0 };
  await pool.authorize(grant, operator);
  await pool.authorize({ ...grant, projectId: 'second' }, operator);
  assert.equal(good(await call(update)).updated, true);
  assert.deepEqual((await pool.settings()).people[0], { ...people[0], revision: 2, cost: 3 });
  assert.equal((await pool.roster('second')).researchers[0].cost, 3);
  assert.equal((await call(update)).details.error.code, 'POOL_CONFLICT');
  assert.equal((await call({ ...retire, expectedRevision: 1 })).details.error.code, 'POOL_CONFLICT');
  await pool.transaction(async ({ index, commit }) => {
    index.reservations.run = { id: 'run', cost: 3, version: 1, person: people[0].profileId, projectId: 'second', root: 'second' };
    await commit();
  });
  assert.equal((await call(retire)).details.error.code, 'POOL_PROFILE_BUSY');
  assert.equal((await pool.roster('second')).remaining, 1);
  assert.equal((await pool.roster('first')).remaining, 4);
  await pool.transaction(async ({ index, commit }) => { delete index.reservations.run; await commit(); });
  assert.equal(good(await call(retire)).retired, true);
  await f.restart();
  assert.deepEqual(good(await call(check)), { found: true, retired: true, romanName: 'Iris', revision: 3, cost: 3 });
  assert.deepEqual((await pool.settings()).people, [people[1]]);
  for (const projectId of ['first', 'second']) {
    assert.deepEqual(await pool.roster(projectId), { revision: 3, capacity: 4, remaining: 4, researchers: [] });
  }
  assert.equal((await call({ ...update, expectedRevision: 3 })).details.error.code, 'POOL_PROFILE_RETIRED');
  assert.equal((await call(create)).details.error.code, 'POOL_NAME_TAKEN');
  await assert.rejects(pool.authorize({ ...grant, expectedRevision: 3 }, operator), { code: 'POOL_NAME_UNAVAILABLE' });
  assert.equal(f.calls.tasks.length, 0);
  assert.equal(f.privateSdk.created.length, 0);
});

test('Director can distinguish total input and merged profile limits without losing the last revision', options, async t => {
  const f = await fixture(t);
  const call = args => f.tool('math_researcher', { romanName: 'Iris', ...args });
  const model = { provider: 'opaque-provider', id: 'saved-worker-model' };
  const long = 'X' + '"'.repeat(255 * 1024);
  const big = { displayName: long, description: long, instructions: 'X'.repeat(128 * 1024) };
  const input = (await call({ action: 'create', model, ...big })).details.error;
  assert.equal(input.code, 'RESEARCH_TOOL_INPUT_LIMIT');
  assert.equal(input.category, 'invalid_input');
  const image = Buffer.alloc(512 * 1024);
  image.set([137, 80, 78, 71, 13, 10, 26, 10]);
  f.sdk.resources.stat = async () => ({ exists: true, size: image.length });
  f.sdk.resources.read = async () => ({ content: image });
  good(await call({ action: 'create', model, displayName: long, avatarFileId: 'avatar' }));
  good(await call({ action: 'update', expectedRevision: 1, description: long }));
  const persona = '"'.repeat(110 * 1024);
  good(await call({ action: 'update', expectedRevision: 2, identity: persona }));
  const saved = (await call({ action: 'update', expectedRevision: 3, instructions: persona })).details.error;
  assert.equal(saved.code, 'POOL_PROFILE_TOO_LARGE');
  assert.equal(good(await call({ action: 'check' })).revision, 3);
});

test('Objective: registered Main tools reject ungranted assignments, cross-role writes and ambiguous withdrawals', options, async t => {
  const h = await privateIntegration(t);
  const { pid } = h;
  await assert.rejects(h.raw({ action: 'status', projectId: pid }, 'math_goal'), /must be selected/);
  for (const action of ['pause', 'stop', 'resume']) {
    assert.equal((await h.raw({ action }, 'goal')).isError, true, action);
  }
  assert.equal(good(await h.raw({ action: 'status' }, 'goal')).state, 'active');
  const objectiveId = await h.createObjective('Check the endpoint.');
  const state = await h.status();
  assert.doesNotMatch(JSON.stringify(state), /机密|Sage|saved-worker|person-|provider|worker-[1-7]|decision/i);
  const assign = { action: 'assign', objectiveId, researchers: ['Iris'] };
  for (const args of [{ ...assign, researchers: ['Sage'] }, { ...assign, leader: 'Sage' },
    { ...assign, individualGuidance: { Sage: 'Private.' } }, { ...assign, researchers: ['Iris', 'Iris'] }]) {
    assert.equal((await h.raw(args, 'team')).isError, true, JSON.stringify(args));
  }
  for (const [name, args] of [
    ['math_researcher', { action: 'check', romanName: 'Iris' }],
    ['math_staffing', { action: 'authorize', projectId: pid, researchers: ['Iris', 'Sage'], capacity: 4, expectedRevision: 1 }],
  ]) assert.equal((await h.raw(args, name)).details.error.category, 'permission_denied');
  assert.equal((await h.tool('team', assign)).isError, true);
  assert.equal((await h.tool('team', assign, h.externalAssistant())).isError, true);
  assert.equal(h.privateSdk.created.length, 0);
  assert.deepEqual((await h.status()).researchers, state.researchers);
  const [member] = (await h.assign(objectiveId)).researchers;
  await h.dispatch(member);
  const worker = await h.turn();
  assert.equal((await h.strict({ action: 'withdraw' }, 'team')).isError, true);
  for (const [name, args] of [['team', { action: 'disband', objectiveId }], ['goal', { action: 'status' }],
    ['objective_report', { text: 'Not Leader.' }], ['leader_objective_notes', { action: 'write', content: 'Not Leader.' }],
    ['math_material_read', { path: 'TASK.md' }], ['main_project_notes', { action: 'write', content: 'Not Main.' }]]) {
    assert.equal((await worker.call(name, args)).isError, true, name);
  }
  assert.equal((await h.status()).remaining, 1);
  assert.equal(good(await h.raw({ objectiveId }, 'main_objective_notes')).content, '');
  assert.equal(good(await h.raw({ action: 'read' }, 'main_project_notes')).content, '');
  assert.equal(h.calls.abort.length, 0);
  await worker.standby();
});

test('Worker actions and memory attribution use the private identity even if a public agent has the same name', options, async t => {
  const h = await privateIntegration(t);
  h.agents.push({ id: 'Iris', name: 'Other', state: 'active', ownerPluginId: null, visibility: 'public' });
  const statement = 'Given $x$ and {{projectId}} where $x\\ne 0$, prove equality.\n\n末句 Ω';
  const { objectiveId, root, runId } = await h.start(statement);
  const { session, call, text, standby } = await h.turn();
  assert.ok(text.includes(statement));
  assert.doesNotMatch(text, /机密|opaque-provider|person-/);
  assert.equal(good(await call('worker_objective', { action: 'get' })).statement, statement);
  assert.equal(root.parentSessionId, h.main.sessionId);
  assert.equal(h.privateSdk.created.length, 1);
  const [agent] = h.privateSdk.created;
  assert.equal(agent.id, session.agentId);
  assert.notEqual(agent.id, 'Iris');
  assert.equal(agent.name, h.profiles.Iris.displayName);
  assert.equal(h.privateSdk.profiles.get(agent.id).memoryPolicy.enabled, false);
  assert.match(h.privateSdk.resources.get(agent.id + '/AGENTS.md').content, /Check every equality case/);
  const content = 'Substitution gives equality.';
  const { id } = good(await call('worker_objective_memory', { action: 'write', content }));
  const { entry } = good(await h.raw({ action: 'read', objectiveId, id }, 'main_objective_memory'));
  assert.equal(entry.author, 'Iris');
  assert.equal(entry.content, content);
  assert.doesNotMatch(JSON.stringify(entry), /机密|person-|hmr-/);
  assert.equal((await h.raw({ action: 'stop', runId }, 'math_research')).isError, true);
  await standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  const terminal = await h.wait('task:' + root.taskId);
  assert.doesNotMatch(JSON.stringify(terminal), /机密|opaque-provider|person-|saved-worker|hmr-|worker-1/);
  await h.balance(2);
});

for (const change of ['same-length', 'identity', 'receipt', 'tool-selection', 'ambiguous', 'revoked', 'conflicting session']) {
  test('no first request after ' + change + ' change at the session boundary', options, async t => {
    const h = await privateIntegration(t);
    const onSet = h.sdk.sessions.setActiveTools;
    let injected = false;
    h.sdk.sessions.setActiveTools = async input => {
      const selected = await onSet(input);
      const row = h.hosts.get(input.sessionId);
      if (!row.agentId.startsWith('hmr-') || injected) return selected;
      injected = true;
      const file = path.join(row.cwd, 'TASK.md'), receipt = path.join(row.cwd, 'project-workspace.json');
      if (change === 'same-length') await fs.writeFile(file, 'Change this condition.\n');
      if (change === 'identity' || change === 'receipt') {
        const target = change === 'receipt' ? receipt : file;
        await fs.copyFile(target, target + '.other');
        await fs.rename(target + '.other', target);
      }
      if (change === 'tool-selection') row.toolNames[row.toolNames.length - 1] = 'exec';
      if (change === 'ambiguous') h.agents.push({ ...h.agents.find(a => a.id === row.agentId) });
      if (change === 'conflicting session') {
        const get = h.sdk.sessions.get;
        h.sdk.sessions.get = async query => {
          const result = await get(query);
          if (query.sessionId === row.sessionId) result.session.path = '/other.jsonl';
          return result;
        };
      }
      if (change === 'revoked') {
        const regrant = async (revision, researchers) => h.project.privateProjectSettings('authorize', {
          projectId: h.pid, researchers, capacity: 2, expectedRevision: revision }, () => {});
        await regrant(1, []);
        await regrant(2, ['Iris']);
      }
      return selected;
    };
    const { root } = await h.start('Retain this condition.');
    const terminal = await h.wait('task:' + root.taskId);
    assert.ok(injected);
    assert.equal(terminal.status, 'failed');
    assert.equal(h.calls.send.filter(s => s.sessionId !== h.main.sessionId).length, 0);
    assert.equal(h.calls.core.length, 0);
  });
}

test('admission lost after reserving an instance allows a fresh request before any Host creation', options, async t => {
  const h = await privateIntegration(t);
  const directory = path.join(h.dataDir, POOL_ROOT, 'instances');
  const denied = new Error('Admission revoked before creation');
  await assert.rejects(h.research.prepareResearcher({ projectId: h.pid, profile: h.profiles.Iris, assertAdmission() {
    if (existsSync(directory) && readdirSync(directory).length) throw denied;
  } }), denied);
  assert.equal(h.privateSdk.created.length, 0);
  await h.start('Try a new assignment.');
  await (await h.turn()).standby();
  assert.equal(h.privateSdk.created.length, 1);
});

test('a lost creation receipt needs confirmed ownership before initialization and never reissues creation', options, async t => {
  const h = await privateIntegration(t);
  const prepare = () => h.research.prepareResearcher({ projectId: h.pid, profile: h.profiles.Iris, assertAdmission: h.operator.guard });
  const create = h.sdk.agents.createFromRole;
  const lost = Object.assign(new Error('Late creation, missing reply'), { code: 'RPC_TIMEOUT', kind: 'timeout' });
  let pendingCreate;
  const requests = t.mock.method(h.sdk.agents, 'createFromRole', async input => {
    pendingCreate = input;
    throw lost;
  });
  await assert.rejects(prepare(), lost);
  assert.ok(pendingCreate);
  await assert.rejects(prepare(), { code: 'POOL_CREATION_UNCONFIRMED' });
  assert.equal(requests.mock.callCount(), 1);
  await create(pendingCreate);
  const { id } = h.privateSdk.created[0];
  const agent = h.agents.find(a => a.id === id);
  agent.plugin.roleId = 'verifier';
  await assert.rejects(prepare(), { code: 'POOL_INSTANCE_UNCONFIRMED' });
  assert.equal(h.privateSdk.profiles.get(id).memoryPolicy.enabled, true);
  agent.plugin.roleId = 'worker';
  const profile = h.privateSdk.profiles.get(id);
  profile.ownerPluginId = 'other-app';
  await assert.rejects(prepare(), { code: 'POOL_INSTANCE_UNCONFIRMED' });
  assert.equal(profile.memoryPolicy.enabled, true);
  profile.ownerPluginId = APP;
  const interrupted = new Error('Configuration unavailable');
  t.mock.method(h.sdk.agents, 'updateConfig', async () => { throw interrupted; }, { times: 1 });
  await assert.rejects(prepare(), interrupted);
  assert.equal((await prepare()).agentId, id);
  assert.equal(h.privateSdk.profiles.get(id).memoryPolicy.enabled, false);
  assert.deepEqual(h.privateSdk.configs.get(id).models.chat, h.profiles.Iris.model);
  assert.equal(requests.mock.callCount(), 1);
});

test('ready researchers keep their identity and model when pinning a legacy name or changing the display name', options, async t => {
  const h = await privateIntegration(t);
  const { configs, created } = h.privateSdk;
  const prepare = displayName => h.research.prepareResearcher({ projectId: h.pid,
    profile: { ...h.profiles.Iris, displayName }, assertAdmission: h.operator.guard });
  const selection = await prepare('  Iris  ');
  const { agentId } = selection;
  assert.equal(created[0].name, 'Iris');
  delete configs.get(agentId).agent.latinNameSource;
  const update = t.mock.method(h.sdk.agents, 'updateConfig');
  assert.deepEqual(await prepare('Iris'), selection);
  assert.deepEqual(await prepare('  小林  '), selection);
  assert.deepEqual(await prepare('小林'), selection);
  assert.equal(created.length, 1);
  assert.deepEqual(configs.get(agentId).models.chat, h.profiles.Iris.model);
  configs.get(agentId).agent.latinName = 'Other';
  await assert.rejects(prepare('小周'), { code: 'POOL_INSTANCE_UNCONFIRMED' });
  assert.deepEqual(update.mock.calls.map(call => call.arguments[0]), ['Iris', '小林'].map(name => ({
    agentId, partial: { agent: { name, latinName: 'Iris', latinNameSource: 'user' } },
  })));
});

test('After A → B → A the new leader receives guidance and can report, while the previous assignments stay closed', options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const A = await h.createObjective('First question.', 'A');
  const B = await h.createObjective('Second question.', 'B');
  const revised = 'First question, including the endpoint.';
  const prior = [];
  for (const [i, objectiveId] of [A, B, A].entries()) {
    const batch = i === 0 ? await h.assign(A, ['Iris'], { leader: 'Iris' })
      : await h.team({ action: 'transfer', researcher: 'Iris', objectiveId, guidance: 'New direction ' + i });
    if (i) assert.equal(batch.withdrawn, prior[i - 1].objectiveId);
    assert.equal(batch.remaining, 0);
    const [member] = batch.researchers;
    assert.equal(member.state, 'accepted', JSON.stringify(batch));
    const root = await h.dispatch(member);
    const current = await h.turn(i + 1);
    const view = good(await current.call('worker_objective', { action: 'get' }));
    assert.equal(view.objectiveId, objectiveId);
    assert.equal(view.statement, ['First question.', 'Second question.', revised][i]);
    assert.equal(view.leader, i ? null : 'Iris');
    assert.ok(current.text.includes(view.statement));
    if (i) assert.ok(current.text.includes('New direction ' + i));
    assert.equal(current.text.includes('Remember the boundary.'), i === 2);
    for (const old of prior) {
      assert.notEqual(current.session.sessionId, old.session.sessionId);
      assert.notEqual(member.runId, old.runId);
      assert.notEqual(root.taskId, old.root.taskId);
      assert.equal((await h.run(old.runId)).state, 'stopped');
      assert.equal(await h.research.deliverObjective(h.pid, old.runId, 'Expired guidance.'), false);
      assert.equal((await old.call('worker_objective_memory', { action: 'write', content: 'Obsolete.' })).isError, true);
      assert.equal((await old.call('fact_submit', candidate)).isError, true);
      await h.research.stopProjectWorker(h.pid, old.runId);
    }
    const status = await h.status();
    assert.equal(status.remaining, 0);
    assert.equal(status.researchers[0].objectiveId, objectiveId);
    assert.equal(status.researchers[0].status, 'started');
    const memory = good(await current.call('worker_objective_memory', { action: 'read' }));
    assert.deepEqual(memory.entries.map(e => e.content), i === 2 ? ['Iris entered standby.\nWaiting for evidence.'] : []);
    if (!i) {
      good(await current.call('leader_objective_notes', { action: 'write', content: 'Remember the boundary.' }));
      await current.standby();
      assert.equal((await h.objective({ action: 'update', objectiveId, statement: revised })).queued, 1);
      const update = await h.turn(1, 2);
      assert.equal(update.session.sessionId, current.session.sessionId);
      assert.ok(update.text.endsWith(`Revised objective ${A} · A\n${revised}`));
      update.finish();
      await t.waitFor(async () => assert.equal((await h.run(member.runId)).phase, 'standby'));
    } else if (i === 2) {
      await h.team({ action: 'set_leader', objectiveId, leader: 'Iris' });
      await current.standby();
    }
    // Leave B's model turn open. Transferring back to A must end it.
    prior.push({ ...current, root, objectiveId, runId: member.runId });
  }
  const promoted = await h.turn(3, 2);
  assertRoleTools(promoted.session, 'leader');
  promoted.finish();
  await t.waitFor(async () => assert.equal((await h.run(prior[2].runId)).phase, 'standby'));
  await h.team({ action: 'guide', researcher: 'Iris', guidance: 'Current guidance.' });
  const awake = await h.turn(3, 3);
  assert.ok(awake.text.includes('Current guidance.'));
  assert.ok(!h.calls.send.some(s => s.text.includes('Expired guidance.')));
  const content = 'The endpoint follows by continuity.';
  good(await awake.call('leader_objective_notes', { action: 'write', content }));
  assert.equal(good(await h.raw({ objectiveId: A }, 'main_objective_notes')).content, content);
  await reportToMain(t, h, awake, 'Endpoint proved.');
  assert.equal(good(await awake.call('research_mode', { action: 'resume' })).autonomous, true);
  awake.finish();
  const autonomous = await h.turn(3, 4);
  await autonomous.standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.balance(1);
});

test('Parallel assignments start once each when a newly created session is briefly missing', options, async t => {
  const h = await privateIntegration(t, { team: { Iris: 1, Rowan: 1 } });
  const objectiveId = await h.createObjective('Study the boundary.');
  const { researchers } = await h.assign(objectiveId, ['Iris', 'Rowan'], { leader: 'Iris' });
  const get = h.sdk.sessions.get;
  let missing;
  h.sdk.sessions.get = async input => {
    const res = await get(input);
    // Only a new, bound Worker can rely on its creation receipt until get catches up.
    if (!missing && res.session.agentId.startsWith('hmr-')) {
      missing = input.sessionId;
      return { session: null };
    }
    return res;
  };
  await Promise.all(researchers.map(h.dispatch));
  const ids = await Promise.all(researchers.map(({ runId }) => t.waitFor(async () => {
    const [session] = (await h.run(runId)).sessions;
    assert.equal(session?.sendState, 'accepted');
    return session.sessionId;
  })));
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.includes(missing));
  const sent = h.calls.send.filter(s => s.sessionId !== h.main.sessionId);
  assert.deepEqual(sent.map(s => s.sessionId).sort(), ids.sort());
  for (const i of [1, 2]) await (await h.turn(i)).standby();
  await h.team({ action: 'disband', objectiveId });
  await h.balance(2);
});

test('Objective: a rejected Memory write leaves standby retryable; only resume starts another standby interval', options, async t => {
  const h = await privateIntegration(t);
  const { objectiveId, runId } = await h.start('Check the boundary.');
  const worker = await h.turn();
  const resumed = [];
  t.after(h.research.subscribeProjectWorkerEvents(event => {
    if (event.kind === 'research_state_changed' && event.resumedObjectiveId) resumed.push(event.resumedObjectiveId);
  }));
  // The entry with its standby heading exceeds the Memory limit.
  const refused = await worker.call('research_mode', { action: 'standby', reason: 'x'.repeat(128 * 1024) });
  assert.equal(refused.details.error.code, 'PROJECT_INVALID_INPUT');
  const run = await h.run(runId);
  assert.equal(run.standbyReason, null);
  assert.deepEqual(run.pendingMutations, []);
  await worker.standby();
  await t.waitFor(async () => assert.equal((await h.run(runId)).phase, 'standby'));
  await h.team({ action: 'guide', researcher: 'Iris', guidance: 'Try a dilation.' });
  const awake = await h.turn(1, 2);
  assert.ok(awake.text.startsWith(objectiveEvent('wake')));
  for (let i = 0; i < 2; i++) assert.equal(good(await awake.call('research_mode', { action: 'resume' })).autonomous, true);
  awake.finish();
  const next = await h.turn(1, 3);
  assert.equal(next.text, objectiveEvent('continue'));
  assert.deepEqual(resumed, [objectiveId]);
  await next.standby();
  const { entries } = good(await h.raw({ action: 'read', objectiveId }, 'main_objective_memory'));
  assert.deepEqual(entries.map(e => e.content), Array(2).fill('Iris entered standby.\nWaiting for evidence.'));
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.balance(2);
});

test('Objective: a departing standby Leader leaves a vacancy; remaining members keep their work and need explicit promotion', options, async t => {
  const h = await privateIntegration(t, { team: { Iris: 1, Rowan: 1 } });
  const objectiveId = await h.createObjective('Study the boundary.');
  const { researchers } = await h.assign(objectiveId, ['Iris', 'Rowan'], { leader: 'Iris' });
  for (const [i, member] of researchers.entries()) {
    await h.dispatch(member);
    await (await h.turn(i + 1)).standby();
  }
  await t.waitFor(async () => assert.deepEqual((await h.status()).researchers.map(r => r.status), ['standby', 'standby']));
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.balance(1);
  const left = await h.turn(2, 2);
  assert.ok(left.text.endsWith('Left: Iris\nCurrent team: Rowan\nLeader: None'));
  assertRoleTools(left.session, 'worker');
  assert.equal((await left.call('objective_report', { text: 'No appointment.' })).isError, true);
  const view = await h.objective({ action: 'get', objectiveId });
  assert.equal(view.leader, null);
  assert.deepEqual(view.members, ['Rowan']);
  const vacancy = `Objective ${objectiveId} currently has no leader. Remaining researchers: Rowan`;
  await t.waitFor(() => assert.equal(h.calls.send.filter(s => s.sessionId === h.main.sessionId && s.text.includes(vacancy)).length, 1));
  // Promote while the response to Iris's departure is still in progress.
  await h.team({ action: 'set_leader', objectiveId, leader: 'Rowan' });
  good(await left.call('fact_search', { query: 'endpoint' }));
  left.finish();
  const promoted = await h.turn(2, 3);
  assert.equal(promoted.session.sessionId, left.session.sessionId);
  const notice = objectiveEvent('leader', { leader: 'Rowan' });
  assert.deepEqual(h.calls.send.filter(s => s.sessionId === left.session.sessionId && s.text.includes(notice)).map(s => s.text), [promoted.text]);
  assertRoleTools(promoted.session, 'leader');
  good(await promoted.call('leader_objective_notes', { action: 'write', content: 'The endpoint remains open.' }));
  assert.equal(good(await h.raw({ objectiveId }, 'main_objective_notes')).content, 'The endpoint remains open.');
  good(await promoted.call('objective_report', { text: 'Now appointed.' }));
  promoted.finish();
  await t.waitFor(async () => assert.partialDeepStrictEqual((await h.status()).researchers[1], { status: 'standby', leader: true }));
  await h.team({ action: 'disband', objectiveId });
  await h.balance(2);
});

const candidate = { title: 'Boundary identity', statement: 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.',
  proof: 'First step.\n\n## Second step\nLast step.', intuition: 'Marker only in intuition.' };

async function submit(worker, fields = candidate) {
  const result = good(await worker.call('fact_submit', fields));
  assert.equal(result.pending, true);
  assert.equal(result.accepted, false);
  return result.submissionId;
}

test('Objective: dispatch before the schedule receipt cleans once, verifies a candidate and refunds the point', options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const objectiveId = await h.createObjective('Check the boundary.');
  const { schedule } = h.sdk.tasks;
  h.sdk.tasks.schedule = async input => {
    const row = await schedule(input);
    if (row.payload?.runId) await h.dispatchSchedule(x => x.scheduleId === row.scheduleId);
    return row;
  };
  const { researchers: [{ runId }] } = await h.assign(objectiveId);
  const worker = await h.turn();
  await submit(worker);
  worker.finish();
  await (await h.turn(1, 2)).standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.balance(1);
  const run = await h.run(runId);
  assert.equal(run.verifiedFactIds.length, 1);
  assert.deepEqual(run.cleanupErrors, []);
  assert.equal(run.schedulePending, false);
  assert.deepEqual(run.scheduleIds, []);
});

for (const code of ['APP_HOST_ERROR', 'HOST_OPERATION_FAILED']) test(`Objective: a failed first unschedule ends the run before any Worker session (${code})`, options, async t => {
  const h = await privateIntegration(t);
  const { researchers: [member] } = await h.assign(await h.createObjective('Check the boundary.'));
  t.mock.method(h.sdk.tasks, 'unschedule', async () => {
    if (code === 'HOST_OPERATION_FAILED') return {};
    throw Object.assign(new Error('Host cleanup failed'), { code: 'APP_HOST_ERROR' });
  }, { times: 1 });
  const root = await h.dispatch(member);
  await deadline(Promise.race([h.event('task:' + root.taskId).promise, h.event('turn:1:1').promise]), 'Worker launch');
  assert.equal(h.calls.create.some(c => c.agentId.startsWith('hmr-')), false);
  const run = await h.run(member.runId);
  assert.equal(run.state, 'failed');
  assert.equal(run.cleanupErrors[0].code, code);
  assert.deepEqual(run.scheduleIds, []);
});

test('Objective: failed Worker setup before binding retains a known creation error', options, async t => {
  const h = await privateIntegration(t);
  t.mock.method(h.sdk.sessions, 'create', async () => {
    throw new AppSdkError({ code: 'APP_HOST_ERROR', operation: 'session:create', kind: 'host', message: 'PRIVATE_DETAIL' });
  });
  const { runId, root } = await h.start('Check the boundary.');
  assert.equal((await h.wait('task:' + root.taskId)).status, 'failed');
  const row = good(await h.tool('math_project', { action: 'doctor', projectId: h.pid })).runs.find(r => r.runId === runId);
  assert.deepEqual(row.sessionFailure, { code: 'APP_HOST_ERROR', failurePhase: 'session-create', sendState: 'not-sent' });
});

test('Creator diagnostics attribute historical setup failure only to the matching session', options, async t => {
  const h = await privateIntegration(t);
  const get = h.sdk.sessions.get;
  let invalid = true;
  h.sdk.sessions.get = async input => {
    const result = await get(input);
    if (invalid && result.session.agentId.startsWith('hmr-')) {
      invalid = false;
      return {};
    }
    return result;
  };
  const { runId, root } = await h.start('Check the boundary.');
  assert.equal((await h.wait('task:' + root.taskId)).status, 'failed');
  await h.balance(2);
  const run = await h.run(runId);
  const expected = { code: 'SESSION_INFO_INVALID', failurePhase: 'send', sendState: 'not-sent', sessionInfoReason: 'get.invalid' };
  assert.equal(run.error.code, expected.code);
  assert.equal(h.calls.send.some(s => s.sessionId === run.sessions[0].sessionId), false);
  const doctor = async ctx => good(await h.tool('math_project', { action: 'doctor', projectId: h.pid }, ctx)).runs.find(r => r.runId === runId);
  await h.close();
  const file = path.join(h.dataDir, 'research/runs', runId, 'run.json');
  run.error = { code: 'SESSION_NOT_COMPLETED', message: 'SESSION_NOT_COMPLETED', indeterminate: false };
  await fs.writeFile(file, JSON.stringify(run));
  await h.restart();
  const legacy = await doctor();
  assert.equal(legacy.error.code, 'SESSION_NOT_COMPLETED');
  assert.deepEqual(legacy.sessionFailure, expected);
  assert.equal((await doctor(h.main.context)).sessionFailure, undefined);
  assert.equal((await h.run(runId)).error.code, 'SESSION_NOT_COMPLETED');
  run.error.code = 'RESEARCH_FAILED';
  await fs.writeFile(file, JSON.stringify(run));
  assert.equal((await doctor()).sessionFailure, undefined);
  run.error.code = 'SESSION_NOT_COMPLETED';
  run.sessions[0].binding.runId = 'run-previous';
  await fs.writeFile(file, JSON.stringify(run));
  assert.equal((await doctor()).sessionFailure, undefined);
  run.sessions[0].binding.runId = runId;
  run.sessions.push({ ...run.sessions[0], state: 'completed', error: null, kind: `math-research:${runId}:1` });
  await fs.writeFile(file, JSON.stringify(run));
  assert.equal((await doctor()).sessionFailure, undefined);
});

for (const rejected of [true, false]) test(`Objective: Worker dispatch ${rejected ? 'rejection' : 'unknown platform code'} never replays`, options, async t => {
  const h = await privateIntegration(t);
  const send = h.sdk.sessions.send;
  const attempts = [];
  h.sdk.sessions.send = async input => {
    const { sessionId } = input;
    if (sessionId === h.main.sessionId) return send(input);
    attempts.push(sessionId);
    if (rejected) return { accepted: false, sessionId, sessionPath: h.hosts.get(sessionId).path };
    throw Object.assign(new Error('PRIVATE_DETAIL'), { code: 'PRIVATE_PLATFORM_CODE' });
  };
  const { runId, root } = await h.start('Check the boundary.');
  assert.equal((await h.wait('task:' + root.taskId)).status, 'failed');
  const run = await h.run(runId);
  assert.deepEqual(attempts, [run.sessions[0].sessionId]);
  assert.equal(run.sessions.at(-1).sendState, rejected ? 'rejected' : 'unconfirmed');
  assert.equal(run.error.code, rejected ? 'SEND_NOT_ACCEPTED' : 'SESSION_NOT_COMPLETED');
  const row = good(await h.tool('math_project', { action: 'doctor', projectId: h.pid })).runs.find(r => r.runId === runId);
  assert.deepEqual(row.sessionFailure, rejected ? { code: 'SEND_NOT_ACCEPTED', failurePhase: 'send', sendState: 'rejected' } : undefined);
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE_|opaque-host|hmr-/);
});

test('Objective: creator doctor identifies a failed Worker send after a completed Verifier', options, async t => {
  const h = await privateIntegration(t);
  const { runId, root } = await h.start('Check the boundary.');
  const worker = await h.turn();
  await submit(worker);
  const send = h.sdk.sessions.send;
  h.sdk.sessions.send = async input => input.sessionId === worker.session.sessionId
    ? { accepted: false, sessionId: input.sessionId, sessionPath: worker.session.path } : send(input);
  worker.finish();
  assert.equal((await h.wait('task:' + root.taskId)).status, 'failed');
  const row = good(await h.tool('math_project', { action: 'doctor', projectId: h.pid })).runs.find(r => r.runId === runId);
  assert.equal(row.error.code, 'SEND_NOT_ACCEPTED');
  assert.deepEqual(row.sessionFailure, { code: 'SEND_NOT_ACCEPTED', failurePhase: 'send', sendState: 'rejected' });
});

test('Objective: prepared tool selection recovers for one Worker and both independent Verifiers', options, async t => {
  const f = await privateIntegration(t);
  const failedOnce = new Set();
  const originalSetActiveTools = f.sdk.sessions.setActiveTools;
  f.sdk.sessions.setActiveTools = async input => {
    const row = f.hosts.get(input.sessionId);
    if (row && row.agentId !== 'saved-main' && input.toolNames.length > 0 && !failedOnce.has(input.sessionId)) {
      failedOnce.add(input.sessionId);
      throw new AppSdkError({
        code: 'APP_HOST_ERROR',
        operation: 'session:set-active-tools',
        kind: 'host',
        message: 'Pi did not apply the complete prepared session tool selection',
      });
    }
    return originalSetActiveTools(input);
  };
  const { runId, root } = await f.start('Check two different statements.');
  const worker = await f.turn();
  await submit(worker);
  worker.finish();
  const next = await f.turn(1, 2);
  await submit(next, { title: 'Endpoint', statement: 'Zero is nonnegative.', proof: 'By reflexivity of the real order.' });
  next.finish();
  const feedback = await f.turn(1, 3);
  assert.equal(feedback.session.sessionId, worker.session.sessionId);
  await feedback.standby();
  await f.team({ action: 'withdraw', researcher: 'Iris' });
  await f.wait('task:' + root.taskId);
  await f.balance(2);
  const status = await f.research.projectWorkerStatus(f.pid, runId);
  assert.equal(status.error, null);
  assert.deepEqual(status.cleanupErrors, []);
  assert.equal(status.verifiedFactIds.length, 2);
  assert.equal(failedOnce.size, 3);
  const writes = f.calls.core.filter(c => c.request.operation === 'fact_submit');
  assert.equal(writes.length, 2);
  assert.ok(writes.every(c => c.request.context.author === 'Iris' && c.request.context.workerId === f.profiles.Iris.profileId));
});

test('Objective: verification_reads on a stopped project reports the rejection evidence without changing the project or restarting work', options, async t => {
  const f = await privateIntegration(t);
  const { runId, root } = await f.start('Check a dependent statement.');
  const worker = await f.turn();
  await submit(worker);
  worker.finish();
  const next = await f.turn(1, 2);
  const [predecessor] = (await f.run(runId)).verifiedFactIds;
  assert.ok(predecessor);
  f.behavior.readAlias = 'opaque-fact-reader';
  const request = { factId: predecessor };
  let receipt;
  f.behavior.verifierTurn = async (session, invoke) => {
    receipt = await invoke('verifier_fact_get', request, session.context);
    assert.deepEqual(good(receipt), { factId: predecessor, statement: candidate.statement });
  };
  f.behavior.report = { verification_report: { summary: 'Opaque rejection fixture', critical_errors: [{ location: 'opaque', issue: 'opaque issue' }], gaps: [] }, verdict: 'wrong', repair_hints: 'opaque repair' };
  const submissionId = await submit(next, { title: 'Later candidate', statement: 'A consequence.',
    proof: 'Apply the previous conclusion.', predecessors: [predecessor] });
  next.finish();
  const rejected = await f.turn(1, 3);
  assert.match(rejected.text, /opaque issue/);
  await rejected.standby();
  // Finish the project before measuring read effects. A live Goal can still notify Main of a withdrawal.
  assert.equal(good(await f.tool('math_goal', { action: 'stop', projectId: f.pid })).state, 'stopped');
  await f.wait('task:' + root.taskId);
  await f.balance(2);
  const meta = await f.run(runId), sub = meta.submissions.find(row => row.submissionId === submissionId);
  const verifier = meta.sessions.filter(row => row.role === 'verifier').at(-1);
  assert.equal(sub.state, 'rejected');
  const records = ['research/runs/' + runId + '/run.json', 'research/projects/' + f.pid + '/project.json', sub.candidateFile];
  const readRecords = () => Promise.all(records.map(file => fs.readFile(path.join(f.dataDir, file))));
  const before = await readRecords();
  const activity = () => Object.fromEntries(['create', 'send', 'abort', 'schedule', 'tasks', 'core'].map(k => [k, f.calls[k].length]));
  const idle = activity();
  let entries = 0;
  f.sdk.sessions.entries = async ref => {
    entries++;
    assert.deepEqual(ref, { sessionId: verifier.sessionId, scope: 'own' });
    return materialEntries(verifier.sessionId, f.behavior.readAlias, request, receipt);
  };
  const audit = ctx => f.tool('math_project', { action: 'verification_reads', projectId: f.pid, runId, submissionId }, ctx);
  for (const ctx of [f.origin, f.main.context]) {
    const dto = good(await audit(ctx));
    assert.equal(dto.coverage, 'complete');
    assert.equal(dto.verifierSessionId, verifier.sessionId);
    assert.equal(dto.predecessors[0].exactMatchCount, 1);
    assert.equal(dto.verdictTiming, 'not-established');
    assert.equal(dto.hostMaterializationBounded, false);
    assert.ok(!JSON.stringify(dto).includes(candidate.statement));
    assert.ok(!JSON.stringify(dto).includes(f.dataDir));
  }
  const authorizedReads = entries;
  assert.equal((await audit(worker.session.context)).isError, true);
  assert.equal(entries, authorizedReads);
  assert.deepEqual(activity(), idle);
  assert.deepEqual(await readRecords(), before);
});

test('Objective: prepublication overflow preserves the verdict and reports the failed registration without replay', options, async t => {
  const f = await privateIntegration(t, { snapshotOverflow: true });
  const { runId, root } = await f.start('Check an identity.');
  const worker = await f.turn();
  await submit(worker);
  worker.finish();
  const next = await f.turn(1, 2);
  assert.match(next.text, /registration failed.*size_limit/);
  const status = await f.research.projectWorkerStatus(f.pid, runId), meta = await f.run(runId);
  const call = f.calls.core.find(c => c.request.operation === 'fact_submit');
  assert.equal(call.envelope.ok, false); assert.equal(call.envelope.error.code, 'size_limit');
  assert.equal(Object.hasOwn(call.envelope.error, 'mutationState'), false); assert.equal(Object.hasOwn(call.envelope, 'result'), false);
  assert.equal(status.state, 'running'); assert.equal(status.candidateSettlement, null); assert.equal(status.indeterminate, false);
  assert.deepEqual(status.verifiedFactIds, []); assert.deepEqual(meta.pendingMutations, []);
  assert.equal(status.submissions[0].state, 'not-recorded');
  assert.deepEqual(meta.submissions[0].operationalFailure, { kind: 'operational_failure', code: 'size_limit', verification_verdict: 'correct' });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dataDir, meta.submissions[0].reportFile), 'utf8')), REPORT);
  const facts = await fs.readdir(path.join(f.dataDir, 'context/projects', f.pid, 'shared/fact_graph/facts')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  assert.deepEqual(facts, []); assert.equal(f.calls.core.filter(c => c.request.operation === 'fact_submit').length, 1);
  assert.equal((await f.status()).remaining, 1);
  await next.standby();
  await f.team({ action: 'withdraw', researcher: 'Iris' });
  await f.wait('task:' + root.taskId);
  await f.balance(2);
});

for (const [stage, report] of [['fact_submit', REPORT], ['fact_get', REPORT], ['fact_submit', {
  verification_report: { summary: 'opaque rejection', critical_errors: [{ location: 'opaque', issue: 'opaque' }], gaps: [] }, verdict: 'wrong', repair_hints: 'opaque repair',
}]]) test(`Objective: real flock ${stage}/${report.verdict} settles without verifier or submission replay`, options, async t => {
  const f = await privateIntegration(t, { busyOperation: stage, report });
  const { runId } = await f.start('Check the boundary.');
  const worker = await f.turn();
  await submit(worker);
  worker.finish();
  const feedback = await f.turn(1, 2);
  const status = await f.research.projectWorkerStatus(f.pid, runId);
  assert.equal(status.candidateSettlement, null); assert.equal(status.indeterminate, false);
  assert.equal(f.calls.create.filter(call => call.agentId === 'saved-verifier').length, 1);
  // Only an accepted proof still needs graph registration. A wrong verdict is final.
  const retry = stage === 'fact_submit' && report.verdict === 'correct';
  assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_submit').length, retry ? 2 : 1);
  const busy = f.calls.core.find(call => call.request.operation === stage && call.envelope.ok === false);
  assert.equal(busy.envelope.error.code, 'busy'); assert.equal(busy.envelope.requestId, busy.request.requestId);
  if (report.verdict === 'wrong') {
    assert.equal(status.submissions[0].state, 'rejected'); assert.deepEqual(status.verifiedFactIds, []);
    assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_get').length, 0);
  } else {
    assert.equal(status.verifiedFactIds.length, 1); assert.equal(status.submissions[0].state, 'accepted');
    assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_get').length, stage === 'fact_get' ? 2 : 1);
  }
  await feedback.standby();
  await f.team({ action: 'withdraw', researcher: 'Iris' });
  await f.balance(2);
});

test('Objective: real prepare lock busy allows an explicit same-worker retry without replay', options, async t => {
  const f = await privateIntegration(t, { busyOperation: 'prepare_submission' });
  const { runId } = await f.start('Check the boundary.');
  const worker = await f.turn();
  const refused = await worker.call('fact_submit', candidate);
  assert.equal(refused.isError, true); assert.equal(refused.details.error.code, 'SUBMISSION_CORE_BUSY');
  assert.equal(refused.details.error.runtime.operation, 'prepare_submission'); assert.equal(refused.details.error.runtime.phase, 'result');
  assert.equal(refused.details.error.runtime.startOutcome, 'acknowledged'); assert.equal(refused.details.error.runtime.processTerminalConfirmed, true);
  assert.equal(refused.details.error.runtime.indeterminate, false); assert.equal(refused.details.error.runtime.cleanup.confirmed, true);
  assert.doesNotMatch(JSON.stringify(refused), /coreError|callToken|\/opaque-host\/|project is busy/);
  assert.match(refused.details.error.message, /No automatic replay/);
  assert.equal(f.calls.core.filter(call => call.request.operation === 'prepare_submission').length, 1);
  assert.equal(f.calls.core.some(call => call.request.operation === 'fact_submit'), false);
  await submit(worker);
  worker.finish();
  const feedback = await f.turn(1, 2);
  const status = await f.research.projectWorkerStatus(f.pid, runId);
  assert.equal(status.verifiedFactIds.length, 1);
  assert.deepEqual(status.submissionDiagnostics.attempts.map(attempt => attempt.outcome), ['prepare-error', 'registered']);
  for (const attempt of status.submissionDiagnostics.attempts) { assert.equal(attempt.round, 1); assert.equal(attempt.workerSessionId, worker.session.sessionId); }
  const preparations = f.calls.core.filter(call => call.request.operation === 'prepare_submission'); assert.equal(preparations.length, 2);
  assert.equal(preparations[0].envelope.ok, false); assert.equal(preparations[0].envelope.error.code, 'busy');
  assert.equal(preparations[0].envelope.requestId, preparations[0].request.requestId);
  assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_submit').length, 1);
  await feedback.standby();
  await f.team({ action: 'withdraw', researcher: 'Iris' });
  await f.balance(2);
});

test('math_goal resume succeeds and syncs Main binding after user switches Main session model in Host', options, async t => {
  const f = await privateIntegration(t);
  const originalModel = { provider: 'opaque-provider', id: 'saved-main-model' };
  const switchedModel = { provider: 'enterprise-provider', id: 'gpt-6.2-sol' };
  assert.equal(good(await f.strict({ action: 'status' }, 'goal')).state, 'active');
  good(await f.tool('math_goal', { action: 'pause', projectId: f.pid }));
  // User switches the live Main session model in Hana UI (and old model is even no longer in available catalog).
  const origListModels = f.sdk.models.listAvailable;
  const origContext = f.sdk.sessions.context;
  f.sdk.models.listAvailable = async () => {
    const base = await origListModels();
    return { models: [...base.models.filter(m => m.id !== originalModel.id), switchedModel] };
  };
  f.sdk.sessions.context = async input => {
    const ctx = await origContext(input);
    if (input.sessionId === f.main.sessionId) return { ...ctx, model: { ...switchedModel } };
    return ctx;
  };
  const resumed = good(await f.tool('math_goal', { action: 'resume', projectId: f.pid }));
  assert.equal(resumed.state, 'active');
  const projectRecord = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', f.pid, 'project.json'), 'utf8'));
  assert.deepEqual(projectRecord.main.model, switchedModel);
  assert.deepEqual(projectRecord.main.sessionModel, switchedModel);
  // Original creation snapshot remains preserved as historical audit record.
  assert.equal(projectRecord.main.creation.modelProvider, originalModel.provider);
  assert.equal(projectRecord.main.creation.modelId, originalModel.id);
});

for (const restart of [false, true]) test(`Objective: external assistant resumes after force stop during verification, restart=${restart}`, options, async t => {
  const h = await privateIntegration(t);
  const hold = h.behavior.holdVerifier = h.gate();
  const { runId, root } = await h.start('Check the endpoint.');
  const worker = await h.turn();
  await submit(worker);
  worker.finish();
  const verifier = await h.wait('verifier-send');
  const settled = deferred();
  t.after(h.research.subscribeProjectWorkerSettlement(settled.resolve));
  const stopped = good(await h.tool('math_goal', { action: 'stop', projectId: h.pid, force: true }));
  hold.resolve();
  assert.equal(stopped.state, 'stopped');
  assert.ok(h.calls.abort.includes(verifier.sessionId));
  await h.wait('task:' + root.taskId);
  assert.equal(await deadline(settled.promise, 'Worker settlement'), h.pid);
  const interrupted = await h.run(runId);
  assert.deepEqual(interrupted.submissions.map(s => s.state), ['interrupted']);
  assert.equal(interrupted.candidateSettlement, null);
  assert.deepEqual(interrupted.pendingMutations, []);
  assert.equal(h.calls.core.some(c => c.request.operation === 'fact_submit'), false);
  if (restart) await h.restart();
  const resumed = good(await h.tool('math_goal', { action: 'resume', projectId: h.pid }));
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.workerStopReconciliation.state, 'settled');
  assert.deepEqual(resumed.workerStopReconciliation.targets.map(t => t.runId), [runId]);
  assert.equal(h.calls.core.some(c => c.request.operation === 'fact_submit'), false);
  await h.balance(2);
});

test('Objective: pause during admission prevents the first send and restores capacity', options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const objectiveId = await h.createObjective('Check admission.');
  const entered = deferred(), release = h.gate();
  const create = h.sdk.agents.createFromRole;
  h.sdk.agents.createFromRole = async input => {
    entered.resolve();
    await release.promise;
    return create(input);
  };
  const admission = h.assign(objectiveId);
  await deadline(entered.promise, 'reserved before Host creation receipt');
  assert.equal(good(await h.tool('math_goal', { action: 'pause', projectId: h.pid })).state, 'paused');
  release.resolve();
  const result = await admission;
  assert.equal(result.researchers[0].state, 'not-started');
  assert.equal(result.remaining, 1);
  assert.equal(h.calls.tasks.some(t => t.metadata?.researchRunId), false);
  assert.equal(h.calls.create.some(c => c.agentId.startsWith('hmr-')), false);
  assert.equal(h.calls.send.some(c => c.sessionId !== h.main.sessionId), false);
});

for (const point of ['run-ref', 'handoff']) test(`Objective: pause at ${point} blocks Worker creation and send`, options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const objectiveId = await h.createObjective('Check admission.');
  const entered = deferred(), release = h.gate();
  const ref = path.join(h.dataDir, 'context/projects', h.pid, 'workers', h.profiles.Iris.profileId, 'run-ref.json');
  const rename = fs.rename;
  const mark = t.mock.method(fs, 'rename', async (from, to) => {
    if (point === 'run-ref' ? to === ref : to.endsWith('/run.json') &&
        JSON.parse(await fs.readFile(from)).sessions.some(s => s.role === 'worker' && s.state === 'creating' && s.sessionId === null)) {
      entered.resolve();
      await release.promise;
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  const starting = h.assign(objectiveId);
  let root;
  try {
    if (point === 'handoff') root = await h.dispatch((await starting).researchers[0]);
    await deadline(entered.promise, point);
    assert.equal(good(await h.tool('math_goal', { action: 'pause', projectId: h.pid })).state, 'paused');
  } finally { mark.mock.restore(); syncBuiltinESMExports(); release.resolve(); }
  const [member] = (await starting).researchers;
  if (root) await h.wait('task:' + root.taskId);
  else assert.equal(h.calls.tasks.some(t => t.metadata?.researchRunId), false);
  await t.waitFor(async () => {
    const status = await h.research.projectWorkerStatus(h.pid, member.runId);
    assert.equal(status.state, 'failed');
    assert.equal(status.error.code, 'MAIN_CONTROL_WORK_DENIED');
    assert.equal(status.coordinatorActive, false);
  });
  assert.equal(h.calls.create.some(c => c.agentId.startsWith('hmr-')), false);
  assert.equal(h.calls.send.some(c => c.sessionId !== h.main.sessionId), false);
});

test('Objective: pause after Worker creation preserves the issued turn, force stop aborts it and refunds once', options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const entered = deferred(), release = h.gate(), create = h.sdk.sessions.create;
  h.sdk.sessions.create = async input => {
    const response = await create(input);
    entered.resolve();
    await release.promise;
    return response;
  };
  const { runId, root } = await h.start('Check the boundary.');
  await deadline(entered.promise, 'Worker creation');
  assert.equal(good(await h.tool('math_goal', { action: 'pause', projectId: h.pid })).state, 'paused');
  release.resolve();
  const worker = await h.turn();
  const stop = good(await h.tool('math_goal', { action: 'stop', force: true, projectId: h.pid }));
  assert.equal(stop.state, 'stopped');
  assert.equal(stop.workerStop.state, 'requested');
  assert.deepEqual(h.calls.abort, [worker.session.sessionId]);
  worker.finish();
  await h.wait('task:' + root.taskId);
  await h.balance(1);
  const run = await h.run(runId);
  assert.equal(run.state, 'stopped');
  assert.equal(run.cleanupPending, false);
  assert.equal(run.indeterminate, false);
  assert.equal(run.sessions.length, 1);
});

test('Objective: pausing and resuming Main does not settle an in-flight verification or refund its point', options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const hold = h.behavior.holdVerifier = h.gate();
  const { runId, root } = await h.start('Check the endpoint.');
  const worker = await h.turn();
  const goal = action => h.tool('math_goal', { action, projectId: h.pid }).then(good);
  assert.equal((await goal('pause')).state, 'paused');
  const submissionId = await submit(worker);
  worker.finish();
  await h.wait('verifier-send');
  const inspect = () => h.tool('math_project', { action: 'reconcile_runs', projectId: h.pid, mode: 'inspect', runIds: [runId] }).then(good);
  assert.equal((await inspect()).allSettled, false);
  assert.equal((await goal('resume')).state, 'active');
  const verifying = await h.run(runId);
  assert.partialDeepStrictEqual(verifying.submissions, [{ submissionId, state: 'verifying' }]);
  assert.deepEqual(verifying.verifiedFactIds, []);
  assert.equal((await h.status()).remaining, 0);
  assert.equal((await inspect()).allSettled, false);
  hold.resolve();
  const feedback = await h.turn(1, 2);
  assert.equal(feedback.session.sessionId, worker.session.sessionId);
  const result = await h.run(runId);
  assert.equal(result.verifiedFactIds.length, 1);
  assert.partialDeepStrictEqual(result.submissions, [{ submissionId, state: 'accepted', factId: result.verifiedFactIds[0] }]);
  assert.ok(feedback.text.includes(result.verifiedFactIds[0]));
  await feedback.standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.wait('task:' + root.taskId);
  await h.balance(1);
  assert.equal((await inspect()).allSettled, true);
  assert.deepEqual(h.calls.abort, []);
});

test('Director gets independent assessments at fixed cutoffs and can distinguish a zero GHI from an unscored interval', options, async t => {
  const h = await privateIntegration(t);
  const manage = (action, args = {}) => h.tool('math_evaluation', { action, projectId: h.pid, ...args }).then(good);
  const facts = seedObjectiveFacts(path.join(h.dataDir, 'context/projects', h.pid, 'shared'), h.pid,
    Array.from({ length: 30 }, (_, i) => ({ key: 'case-' + i, statement: 'Restatement ' + i })));
  const first = facts['case-0'];
  assert.equal((await h.tool('math_evaluation', { action: 'assess', projectId: h.pid, startSeq: 1 }, h.externalAssistant())).isError, true);
  const a = await manage('assess', { startSeq: 1 });
  await submitVerifiedFact(h.dataDir, h.pid, { objectiveId: 'obj-1', statement: 'The second case follows.', proof: 'Use radiality.', predecessors: [first] });
  const b = await manage('assess', { startSeq: 31 });
  const seen = new Set();
  h.behavior.evaluate = async (session, call) => {
    seen.add(session.sessionId);
    const { problem, startSeq, endSeq } = good(await call('evaluator_read', { action: 'problem' }));
    assert.equal(problem, 'Research the equality case.');
    const standard = startSeq === 1;
    const { results } = good(await call('evaluator_read', { action: 'range' }));
    assert.equal(results.length, standard ? 30 : 1);
    const [row] = results;
    assert.deepEqual([row.factSeq, results.at(-1).factSeq], [startSeq, endSeq]);
    const graph = good(await call('evaluator_graph', { action: 'closure', factIds: [row.factId] }));
    assert.equal(graph.nodes.length, standard ? 1 : 2);
    const hits = good(await call('evaluator_search', { query: 'radiality' })).results;
    assert.deepEqual(hits.map(hit => hit.factSeq), standard ? [] : [31]);
    if (standard) assert.equal((await call('evaluator_graph', { action: 'map', asOf: 31 })).isError, true);
    good(await call('evaluator_submit', { ghi: standard ? 0 : null, baseline: 'Earlier results.', mathematicalGain: row.statement,
      representativeFactIds: [row.factId], rationale: standard ? 'Only restatements.' : 'A case is resolved.', limitations: 'Other cases remain.' }));
    return '';
  };
  const results = await Promise.all([a, b].map(q => h.dispatchSchedule(row => row.payload.reportId === q.reportId)));
  assert.deepEqual(results.map(r => r.state), ['completed', 'completed'], JSON.stringify(results));
  assert.equal(seen.size, 2);
  await h.restart();
  const { reports } = await manage('list');
  assert.deepEqual(reports.map(r => [r.startSeq, r.ghi]).sort(), [[1, 0], [31, null]]);
  const report = await manage('read', { reportId: a.reportId });
  assert.deepEqual(report.representativeFactIds, [first]);
  assert.equal(report.model.id, 'saved-evaluator-model');
  assert.equal(report.ghi, 0);
  assert.equal(report.scoringVersion, 'v1.0');
  assert.equal((await manage('assess', { startSeq: 1, endSeq: 30 })).reportId, a.reportId);
});

test('Objective: Worker and Main read the same proof graph, only Main can archive and restore Facts', options, async t => {
  const h = await privateIntegration(t);
  const { runId } = await h.start('Check the boundary.');
  const worker = await h.turn();
  await submit(worker);
  worker.finish();
  const feedback = await h.turn(1, 2);
  const factIds = (await h.run(runId)).verifiedFactIds;
  assert.equal(factIds.length, 1);
  const graph = args => h.raw(args, 'main_fact_graph').then(good);
  const prune = args => h.raw(args, 'fact_prune').then(good);
  for (const args of [{ action: 'closure', factIds }, { action: 'diff', left: factIds, right: factIds }]) {
    const result = good(await feedback.call('worker_fact_graph', args));
    assert.deepEqual(result, await graph(args));
    if (args.action === 'diff') {
      assert.deepEqual(result.common.map(node => node.factId), factIds);
      assert.deepEqual(result.leftOnly, []);
      assert.deepEqual(result.rightOnly, []);
    } else {
      assert.deepEqual(result.nodes.map(node => node.factId), factIds);
      assert.ok(!('factSeq' in result.nodes[0]));
      assert.ok(!('statement' in result.nodes[0]));
      const full = good(await feedback.call('worker_fact_graph', { ...args, mode: 'full' }));
      assert.equal(full.nodes[0].statement, candidate.statement);
    }
  }
  const archive = { action: 'archive', factIds, reason: 'Set aside for later.' };
  assert.ok(!feedback.session.toolNames.includes('fact_prune'));
  assert.equal((await feedback.call('fact_prune', archive)).isError, true);
  assert.deepEqual((await graph({ action: 'frontier' })).nodes.map(node => node.factId), factIds);
  await feedback.standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.balance(2);
  assert.deepEqual((await prune({ action: 'preview', factIds })).archivableFactIds, factIds);
  assert.deepEqual((await prune(archive)).archivedFactIds, factIds);
  assert.deepEqual((await graph({ action: 'map' })).nodes, []);
  const found = await prune({ action: 'search', query: 'conormal' });
  assert.deepEqual(found.results, [{ factId: factIds[0], statement: candidate.statement }]);
  assert.deepEqual((await prune({ action: 'restore', factIds })).restoredFactIds, factIds);
  assert.deepEqual((await graph({ action: 'map' })).nodes.map(node => node.factId), factIds);
});

test('Objective: a peer wakes on shared Memory and retrieves exact formal sections for independent review', options, async t => {
  const h = await privateIntegration(t, { team: { Iris: 1, Rowan: 1 } });
  const objectiveId = await h.createObjective('Check the boundary.');
  const { researchers } = await h.assign(objectiveId, ['Iris', 'Rowan']);
  await h.dispatch(researchers[0]);
  const iris = await h.turn();
  await iris.standby();
  await h.dispatch(researchers[1]);
  const rowan = await h.turn(2);
  assert.equal(Buffer.byteLength(candidate.statement), 82);
  assert.equal(Buffer.byteLength(candidate.proof), 38);

  async function checkRegistration(turn, member, submissionId, title) {
    const { submissions, verifiedFactIds } = await h.run(member.runId);
    assert.equal(submissions.length, 1);
    const [sub] = submissions;
    assert.partialDeepStrictEqual(sub, { submissionId, state: 'accepted', alternative: false });
    assert.deepEqual(verifiedFactIds, [sub.factId]);
    assert.match(sub.factId, /^[a-f0-9]{16}$/);
    assert.match(sub.proofId, /^[a-f0-9]{16}$/);
    assert.equal(turn.text, objectiveEvent('registered', { submissionId, title, factId: sub.factId, proofId: sub.proofId }));
    return sub;
  }
  const rowanSubmission = await submit(rowan);
  rowan.finish();
  const registered = await h.turn(2, 2);
  assert.equal(registered.session.sessionId, rowan.session.sessionId);
  const { factId, proofId } = await checkRegistration(registered, researchers[1], rowanSubmission, candidate.title);
  const content = 'The conormal identity may settle the normal direction.';
  const { id } = good(await registered.call('worker_objective_memory', { action: 'write', content }));
  const peer = await h.turn(1, 2);
  assert.equal(peer.session.sessionId, iris.session.sessionId);
  const notice = objectiveEvent('memory', { id, author: 'Rowan', content });
  assert.equal(peer.text, `${objectiveEvent('wake')}\n\n${notice}`);
  const ipc = request => path.join(h.dataDir, 'research/core-calls', request.requestId);
  const firstRead = h.calls.core.length;
  const search = query => peer.call('fact_search', { query }).then(good);
  const [empty, match] = await Promise.all([search('noSuchSyntheticSymbol'), search('Hypotheses')]);
  assert.deepEqual(empty.results, []);
  assert.deepEqual(match.results, [{ factId, statement: candidate.statement }]);
  const read = section => peer.call('fact_get', { factId, section }).then(good);
  const [statement, proof, intuition] = await Promise.all(['statement', 'proof', 'intuition'].map(read));
  assert.deepEqual(statement, { factId, title: candidate.title, statement: candidate.statement });
  assert.deepEqual(proof, { factId, proofId, proof: candidate.proof, predecessors: [] });
  assert.deepEqual(intuition, { factId, proofId, intuition: candidate.intuition });
  const graph = good(await peer.call('worker_fact_graph', { action: 'map', mode: 'full' }));
  assert.partialDeepStrictEqual(graph.nodes[0], { ...statement, activeProofId: proofId });
  const reads = h.calls.core.slice(firstRead);
  assert.equal(reads.length, 6);
  for (const { request } of reads) {
    assert.equal(Object.hasOwn(request.context, 'callToken'), false);
    if (supportsWorkerExchange) await assert.rejects(fs.stat(ipc(request)), { code: 'ENOENT' });
  }

  const [first, missing, third, fourth] = await Promise.all([read('statement'),
    peer.call('fact_get', { factId: 'ffffffffffffffff', section: 'statement' }), read('proof'), read('intuition')]);
  assert.deepEqual([first, third, fourth], [statement, proof, intuition]);
  assert.equal(missing.details.error.code, 'FACT_NOT_FOUND');

  // Revoke access after Python returns. An archived session disappears from session:get.
  const { sessions } = h.sdk;
  const { tools, get } = sessions;
  const codes = ['app_resource_call_token_invalid', 'ROLE_DENIED', 'CALLER_UNBOUND'];
  const retained = [];
  for (const code of codes) {
    const before = h.calls.core.length;
    const lookup = code === 'CALLER_UNBOUND' ? t.mock.method(sessions, 'get', async input => {
      if (input.sessionPath === peer.session.path && h.calls.core[before]?.envelope.ok) return { session: null };
      return get(input);
    }) : t.mock.method(sessions, 'tools', async input => {
      if (input.sessionId !== peer.session.sessionId || !h.calls.core[before]?.envelope.ok) return tools(input);
      if (code !== 'ROLE_DENIED') throw new AppSdkError({ code, operation: 'session:tools', message: 'private fixture detail' });
      const active = await tools(input);
      assert.ok(active.toolNames.includes('fact_get'));
      return { ...active, toolNames: active.toolNames.filter(name => name !== 'fact_get') };
    });
    const warn = t.mock.method(console, 'warn', () => {});
    let denied;
    try {
      denied = await peer.call('fact_get', { factId, section: 'proof' });
    } finally {
      warn.mock.restore();
      lookup.mock.restore();
    }
    assert.equal(h.calls.core.length, before + 1);
    const { request, envelope } = h.calls.core[before];
    assert.equal(request.operation, 'objective_fact_get');
    assert.partialDeepStrictEqual(request.context, { projectId: h.pid, runId: researchers[0].runId, role: 'worker', author: 'Iris' });
    assert.deepEqual(request.arguments, { factId, section: 'proof' });
    assert.equal(envelope.ok, true);
    assert.deepEqual(envelope.result, proof);
    assert.equal(denied.isError, true);
    assert.equal(denied.details.error.code, code);
    assert.equal(denied.details.error.hostOperation, code === 'app_resource_call_token_invalid' ? 'session:tools' : undefined);
    assert.doesNotMatch(JSON.stringify([denied, warn.mock.calls.map(c => c.arguments)]), /private fixture detail|opaque-host-token|First step/);
    retained.push(ipc(request));
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(ipc(request), 'result.json'))), envelope);

    assert.deepEqual(await read('proof'), proof);
    assert.equal(h.calls.core.length, before + 2);
    const retry = h.calls.core.at(-1).request;
    assert.notEqual(retry.requestId, request.requestId);
    if (supportsWorkerExchange) await assert.rejects(fs.stat(ipc(retry)), { code: 'ENOENT' });
  }

  const reviews = () => h.calls.send.filter(s => h.hosts.get(s.sessionId).agentId === 'saved-verifier');
  const reviewPrompt = ({ statement, proof, predecessors = [] }) => objectiveEvent('verification', {
    factIds: JSON.stringify(predecessors), statement, statementBytes: Buffer.byteLength(statement), proof, proofBytes: Buffer.byteLength(proof),
  });
  assert.equal(reviews()[0].text, reviewPrompt(candidate));
  h.behavior.verifierTurn = async (s, tool) => {
    for (const [name, args] of [['math_material_read', { path: `facts/${factId}.md` }], ['fact_get', { factId, section: 'proof' }]]) {
      const denied = await tool(name, args, s.context);
      assert.equal(denied.isError, true);
      assert.equal(denied.details.error.code, 'ROLE_DENIED');
    }
    const premise = { factId };
    const receipt = await tool('verifier_fact_get', premise, s.context);
    assert.deepEqual(good(receipt), { factId, statement: candidate.statement });
    sessions.entries = async input => {
      assert.equal(input.sessionId, s.sessionId);
      return materialEntries(s.sessionId, 'verifier_fact_get', premise, receipt);
    };
  };
  const next = { title: 'Normal', statement: 'The normal is perpendicular.',
    proof: 'Use the outward conormal and orthogonality.', predecessors: [factId] };
  const submissionId = await submit(peer, next);
  peer.finish();
  const result = await h.turn(1, 3);
  assert.equal(result.session.sessionId, peer.session.sessionId);
  await checkRegistration(result, researchers[0], submissionId, next.title);
  assert.equal(reviews().length, 2);
  assert.notEqual(reviews()[0].sessionId, reviews()[1].sessionId);
  assert.equal(reviews()[1].text, reviewPrompt(next));
  assert.ok(!h.calls.send.some(s => s.sessionId === h.main.sessionId && s.text.includes(factId)));
  assert.equal((await h.status()).remaining, 0);
  result.finish();
  await t.waitFor(async () => assert.equal((await h.run(researchers[0].runId)).phase, 'standby'));
  await registered.standby();
  await h.team({ action: 'disband', objectiveId });
  await h.balance(2);
  const audit = good(await h.tool('math_project', { action: 'verification_reads', projectId: h.pid,
    runId: researchers[0].runId, submissionId }));
  assert.equal(audit.coverage, 'complete', JSON.stringify(audit.reasons));
  assert.partialDeepStrictEqual(audit.predecessors, [{ factId, exactMatchCount: 1 }]);
  const { workerToolFailures } = await h.run(researchers[0].runId);
  assert.partialDeepStrictEqual(workerToolFailures.slice(-codes.length), codes.map(code => ({ tool: 'fact_get', code })));
  for (const directory of retained) assert.ok((await fs.stat(directory)).isDirectory());
});

for (const failedRole of ['worker', 'verifier']) {
  test('Objective: confirmed ' + failedRole + ' model error after submission leaves no unsettled review', options, async t => {
    const h = await privateIntegration(t, { stopReason: session =>
      (failedRole === 'verifier' ? session.agentId === 'saved-verifier' : session.agentId.startsWith('hmr-')) && session.turn === 1 ? 'error' : 'stop' });
    const { runId } = await h.start('Check the endpoint.');
    const worker = await h.turn();
    const proof = { title: 'Endpoint', statement: 'Zero is nonnegative.', proof: 'By reflexivity of the real order.' };
    const submissionId = await submit(worker, proof);
    worker.finish();
    let next = await h.turn(1, 2);
    assert.equal(next.session.sessionId, worker.session.sessionId);
    const log = await h.run(runId);
    assert.equal(log.lastResponseFailure.source, failedRole);
    assert.equal(log.lastResponseFailure.code, 'MODEL_TURN_FAILED');
    assert.equal(log.submissions[0].state, failedRole === 'worker' ? 'accepted' : 'interrupted');
    assert.equal(log.verifiedFactIds.length, failedRole === 'worker' ? 1 : 0);
    assert.equal(log.candidateSettlement, null);
    if (failedRole === 'verifier') {
      assert.ok(next.text.includes(submissionId));
      assert.ok(next.text.includes(objectiveEvent('reviewInterrupted')));
      h.behavior.stopReason = undefined;
      await submit(next, proof);
      next.finish();
      next = await h.turn(1, 3);
    }
    const { verifiedFactIds } = await h.run(runId);
    assert.equal(verifiedFactIds.length, 1);
    assert.ok(next.text.includes(verifiedFactIds[0]));
    await next.standby();
    await h.team({ action: 'withdraw', researcher: 'Iris' });
    await h.balance(2);
  });
}

for (const reason of [undefined, null, 'incomplete', 'mixed']) {
  test('Objective: empty submitting turn still receives exact rejection and classification ' + reason, options, async t => {
    const gap = { location: 'Equation (3)', issue: 'The equality in (3) assumes $x>0$.\n  The endpoint is missing.' };
    if (reason !== undefined && reason !== 'mixed') gap.reason = reason;
    const critical = reason === 'mixed' ? [
      { location: 'A', issue: 'The implication is reversed.', reason: 'incorrect' },
      { location: 'B', issue: 'Check source page $4$.', reason: 'unresolved' },
    ] : [];
    const report = { verdict: 'wrong', verification_report: { summary: 'Endpoint unproved.', critical_errors: critical, gaps: [gap] },
      repair_hints: 'Prove the endpoint separately.\n  Keep $x=0$.' };
    const h = await privateIntegration(t, { report });
    const { runId } = await h.start('Check the endpoint in (3).');
    const worker = await h.turn();
    await submit(worker, { title: 'Endpoint', statement: 'Equation (3) holds for all $x\\ge 0$.',
      proof: 'Apply the displayed equality after division by $x$.' });
    worker.finish('');
    const next = await h.turn(1, 2);
    assert.equal(worker.session.sessionId, next.session.sessionId);
    const log = await h.run(runId);
    assert.equal(log.submissions[0].state, 'rejected');
    assert.deepEqual(log.verifiedFactIds, []);
    if (reason === null) delete gap.reason;
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(h.dataDir, log.submissions[0].reportFile))), report);
    for (const term of [report.verification_report.summary, gap.location, gap.issue, report.repair_hints, ...critical.map(c => c.issue)]) {
      assert.equal(next.text.split(term).length, 2, term);
    }
    assert.equal(next.text.includes('Classification: incomplete.'), reason === 'incomplete');
    assert.equal(next.text.includes('This is not a refutation.'), reason === 'mixed');
    assert.doesNotMatch(next.text, /person-|Check the endpoint in \(3\)/);
    await next.standby();
    await h.team({ action: 'withdraw', researcher: 'Iris' });
    await h.balance(2);
    assert.equal(worker.session.turn, 2);
  });
}

test('Objective: a long review continues only for its author, attempt and unmodified source', options, async t => {
  const gaps = ['A', 'B', 'C'].map((letter, i) => ({
    location: 'Step ' + (i + 1), issue: letter.repeat((i < 2 ? 245 : 24) * 1024) + ' ∀x 🧮', reason: 'unresolved',
  }));
  const report = { verdict: 'wrong', verification_report: { summary: 'No endpoint justification.', critical_errors: [], gaps },
    repair_hints: 'Use the endpoint lemma.' };
  const h = await privateIntegration(t, { report });
  const { runId, objectiveId } = await h.start('Check all endpoint arguments.');
  const worker = await h.turn();
  const id = await submit(worker);
  worker.finish();
  const next = await h.turn(1, 2);
  const request = { path: `reviews/${id}.md` };
  assert.ok(next.text.endsWith(`The review continues at ${request.path}. Read it with math_material_read.`));
  assert.ok(Buffer.byteLength(next.text) <= 512 * 1024);
  const read = args => next.call('math_material_read', { ...request, ...args });
  assert.equal((await read({ path: `reviews/submission-${randomUUID()}.md` })).details.error.code, 'WORKER_REVIEW_UNAVAILABLE');
  assert.equal((await h.raw(request, 'math_material_read')).isError, true);
  let cursor, total = '', first, version, pages = 0;
  do {
    const result = await read(cursor ? { cursor } : {});
    const p = good(result);
    assert.ok(Buffer.byteLength(result.content[0].text) <= 32768);
    assert.equal(p.fragment.group, 'content');
    assert.equal(p.fragment.encoding, 'text');
    assert.equal(p.fragment.start, [...total].length);
    assert.equal(p.path, request.path);
    total += p.fragment.text;
    cursor = p.nextCursor;
    first ??= cursor;
    version ??= p.readVersion;
    assert.equal(version, p.readVersion);
    assert.ok(++pages < 40);
  } while (cursor);
  assert.ok(pages > 16);
  assert.ok(total.includes(report.verification_report.summary) && total.includes(report.repair_hints));
  for (const { location, issue } of gaps) assert.ok(total.includes(location + ' — ' + issue));
  const file = path.join(h.dataDir, (await h.run(runId)).submissions[0].reportFile);
  const before = await fs.readFile(file, 'utf8');
  try {
    await fs.writeFile(file, before.replace('Step 2', 'Step 9'));
    for (const reply of [await read({ cursor: first }), await read()]) {
      assert.equal(reply.details.error.code, 'WORKER_REVIEW_INTEGRITY');
      assert.doesNotMatch(JSON.stringify(reply), /Step 9|verification\.json/);
    }
    await fs.writeFile(file, '{');
    assert.equal((await read()).details.error.code, 'WORKER_REVIEW_INTEGRITY');
  } finally { await fs.writeFile(file, before); }
  await next.standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.balance(2);
  const [newMember] = (await h.assign(objectiveId)).researchers;
  await h.dispatch(newMember);
  const replacement = await h.turn(2);
  assert.equal((await replacement.call('math_material_read', request)).details.error.code, 'WORKER_REVIEW_UNAVAILABLE');
  assert.equal((await replacement.call('math_material_read', { ...request, cursor: first })).details.error.code, 'READ_POSITION_INVALID');
  await replacement.standby();
});

test('Objective: withdrawal during verification waits for the original registration, never resumes and settles the same task once', options, async t => {
  const h = await privateIntegration(t);
  const holdVerifier = h.gate();
  h.behavior.holdVerifier = holdVerifier;
  const { runId, root } = await h.start('Check the endpoint.');
  const worker = await h.turn();
  const submissionId = await submit(worker);
  const verifier = await h.wait('verifier-send');
  const fail = t.mock.method(h.sdk.tasks, 'fail'), complete = t.mock.method(h.sdk.tasks, 'complete');
  const withdraw = { action: 'withdraw', researcher: 'Iris' };
  assert.equal((await h.status()).researchers[0].status, 'verifying');
  const receipt = await h.team(withdraw);
  assert.equal(receipt.researchers[0].runId, runId);
  assert.equal(receipt.remaining, 1);
  assert.equal((await h.raw(withdraw, 'team')).details.error.code, 'OBJECTIVE_MEMBER_REQUIRED');
  assert.equal((await h.status()).remaining, 1);
  assert.equal(h.calls.core.some(c => c.request.operation === 'fact_submit'), false);
  assert.equal(h.calls.abort.includes(verifier.sessionId), false);
  assert.equal((await worker.call('fact_submit', candidate)).isError, true);
  assert.equal((await h.run(runId)).submissions.length, 1);
  holdVerifier.resolve();
  await h.wait('task:' + root.taskId);
  await h.balance(2);
  worker.finish();
  await h.research.stopProjectWorker(h.pid, runId);
  const settlements = [...fail.mock.calls, ...complete.mock.calls].filter(c => c.arguments[0] === root.taskId);
  assert.equal(settlements.length, 1);
  assert.equal(h.calls.core.filter(c => c.request.operation === 'fact_submit').length, 1);
  const run = await h.run(runId);
  assert.partialDeepStrictEqual(run.submissions, [{ submissionId, state: 'accepted' }]);
  assert.equal(worker.session.turn, 1);
  assert.equal((await h.status()).remaining, 2);
  const next = await h.start('Check a different statement.');
  const replacement = await h.turn(2);
  assert.notEqual(next.runId, runId);
  assert.equal((await h.tool('math_verification_report', REPORT, verifier.context)).isError, true);
  assert.deepEqual((await h.run(next.runId)).submissions, []);
  assert.equal((await h.status()).remaining, 1);
  assert.equal(h.calls.core.filter(c => c.request.operation === 'fact_submit').length, 1);
  await replacement.standby();
});

for (const handoff of [false, true]) test(`Objective: restarting a standby Leader requires fresh Main authority, handoff=${handoff}`, options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const objectiveId = await h.createObjective('Revisit the endpoint.');
  const { researchers: [first] } = await h.assign(objectiveId, ['Iris'], { leader: 'Iris' });
  await h.dispatch(first);
  const worker = await h.turn();
  await worker.standby();
  await t.waitFor(async () => assert.equal((await h.run(first.runId)).phase, 'standby'));
  const count = () => h.calls.tasks.filter(row => row.scope === 'session' && row.metadata?.researchRunId).length;
  let main = h.main;
  if (handoff) {
    good(await h.tool('math_goal', { action: 'resume', newMain: true, projectId: h.pid }));
    main = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s !== h.main);
    await h.wait(`main-send:${main.sessionId}:1`);
    await t.waitFor(async () => assert.equal(good(await h.tool('math_goal', { action: 'status', projectId: h.pid })).mainHandoff.wakeState, 'accepted'));
  }
  const team = args => h.tool('team', args, main.context).then(good);
  await h.restart();
  assert.equal(count(), 1);
  const nextTurn = main.turn + 1;
  const resume = good(await h.tool('math_goal', { action: 'resume', projectId: h.pid }));
  assert.equal(resume.state, 'active');
  const wake = await h.wait(`main-send:${main.sessionId}:${nextTurn}`);
  assert.ok(wake.text.includes(objectiveEvent('mainRestored')));
  assert.ok(!wake.text.includes(objectiveId));
  assert.equal(count(), 1);
  if (handoff) assert.equal((await h.raw({ action: 'status' }, 'team')).isError, true);
  const status = await team({ action: 'status' });
  assert.equal(status.remaining, 0);
  assert.equal(status.researchers[0].objectiveId, objectiveId);
  assert.equal(status.researchers[0].leader, true);
  assert.equal(count(), 2);
  const runId = h.calls.tasks.findLast(row => row.scope === 'session' && row.metadata?.researchRunId).metadata.researchRunId;
  assert.notEqual(runId, first.runId);
  await h.dispatch({ runId });
  await t.waitFor(async () => assert.equal((await h.run(runId)).phase, 'standby'));
  assert.equal((await h.run(runId)).sessions.length, 0);
  assert.equal((await team({ action: 'guide', researcher: 'Iris', guidance: 'Check the boundary term.' })).queued, true);
  const next = await h.turn(2, 1);
  assert.match(next.text, /Check the boundary term/);
  assertRoleTools(next.session, 'leader');
  await next.standby();
  await team({ action: 'withdraw', researcher: 'Iris' });
  await t.waitFor(async () => assert.equal((await team({ action: 'status' })).remaining, 1));
  assert.equal(count(), 2);
});

test('Objective: unknown registration retains its mutation evidence and point after force stop and restart', options, async t => {
  const h = await privateIntegration(t, { unknownWrite: true });
  const { root, runId } = await h.start('Check an identity.');
  const worker = await h.turn();
  await submit(worker);
  worker.finish();
  const request = await h.wait('unknown-write');
  await h.wait('task:' + root.taskId);
  const before = await h.run(runId);
  assert.equal(before.pendingMutations.length, 1);
  const stop = good(await h.tool('math_goal', { action: 'stop', projectId: h.pid, force: true }));
  assert.equal(stop.workerStop.cleanupPending, true);
  const state = await h.status();
  assert.equal(state.remaining, 1);
  assert.equal(state.researchers[0].reserved, 1);
  await h.restart();
  assert.equal((await h.status()).remaining, 1);
  const after = await h.run(runId);
  assert.deepEqual(after.pendingMutations, before.pendingMutations);
  assert.equal(after.indeterminate, true);
  assert.equal(after.runtimeCleanupPending, true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/core-calls', request.requestId, 'request.json'))), request);
  const inspect = good(await h.tool('math_project', { action: 'reconcile_runs', projectId: h.pid, runIds: [runId], mode: 'inspect' }));
  assert.equal(inspect.allSettled, false);
  assert.equal((await h.status()).remaining, 1);
});

test('refusal on the disk succession check returns capacity once before run registration', options, async t => {
  const h = await privateIntegration(t, { capacity: 1 });
  const file = path.join(h.dataDir, 'research/projects', h.pid, 'project.json');
  const rename = fs.rename;
  let injected = false;
  const mark = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === file && !injected) {
      const record = JSON.parse(await fs.readFile(from));
      if (record.researchers[0]?.start.state === 'pending') {
        injected = true;
        await fs.writeFile(from, JSON.stringify({ ...record, lifecycle: 'superseded' }));
      }
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  const objectiveId = await h.createObjective('Canceled launch.');
  let reply;
  try { reply = await h.assign(objectiveId); }
  finally { mark.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(injected, true);
  assert.equal(reply.researchers[0].state, 'not-started');
  assert.equal(reply.remaining, 1);
  assert.equal(h.calls.tasks.filter(row => row.metadata?.researchRunId).length, 0);
  await h.restart();
  assert.equal((await h.status()).remaining, 1);
  good(await h.tool('math_researcher', { action: 'retire', romanName: 'Iris', expectedRevision: 1 }));
});

test('Objective: a failed task creation releases its member and lets the same batch continue', options, async t => {
  const h = await privateIntegration(t, { team: { Iris: 1, Rowan: 1 } });
  const objectiveId = await h.createObjective('Check endpoint hypotheses.');
  t.mock.method(h.sdk.tasks, 'create', async () => {
    throw Object.assign(new Error('Fixture unavailable'), { code: 'APP_HOST_ERROR' });
  }, { times: 1 });
  const batch = await h.assign(objectiveId, ['Iris', 'Rowan']);
  assert.deepEqual(batch.researchers.map(r => r.state).sort(), ['accepted', 'not-started']);
  assert.equal(batch.remaining, 1);
  const survivor = batch.researchers.find(r => r.state === 'accepted');
  await h.dispatch(survivor);
  const worker = await h.turn();
  const view = good(await worker.call('worker_objective', { action: 'get' }));
  assert.deepEqual(view.members, [survivor.researcher]);
  assert.equal((await h.raw({ action: 'assign', objectiveId, researchers: [survivor.researcher] }, 'team')).isError, true);
  assert.equal(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).length, 1);
  await worker.standby();
  await h.team({ action: 'withdraw', researcher: survivor.researcher });
  await h.balance(2);
});

test('Objective: Goal stop bars writes while the original turn drains, then reconciles just that run and resumes only Main', options, async t => {
  const h = await privateIntegration(t);
  const { root, runId, objectiveId } = await h.start('Check continuity.');
  const worker = await h.turn();
  const note = content => worker.call('worker_objective_memory', { action: 'write', content });
  good(await note('Before stop.'));
  const stop = good(await h.tool('math_goal', { action: 'stop', projectId: h.pid }));
  assert.equal(stop.state, 'stopped');
  assert.equal(stop.workerStop.cleanupPending, true);
  assert.equal(stop.workerStopReconciliation.state, 'pending');
  assert.equal((await note('Late write.')).details.error.code, 'POOL_STOP_REQUESTED');
  assert.equal((await worker.call('fact_submit', candidate)).details.error.code, 'POOL_STOP_REQUESTED');
  assert.equal((await h.status()).remaining, 1);
  assert.deepEqual(h.calls.abort, []);
  worker.finish();
  await h.wait('task:' + root.taskId);
  await h.balance(2);
  const goal = good(await h.tool('math_goal', { action: 'status', projectId: h.pid }));
  assert.deepEqual(goal.workerStop, stop.workerStop);
  const now = goal.workerStopReconciliation;
  assert.equal(now.state, 'settled');
  assert.equal(now.generation, stop.workerStop.generation);
  assert.deepEqual(now.targets.map(t => t.runId), [runId]);
  assert.doesNotMatch(JSON.stringify([goal, stop]), /person-|workerId|sessionPath/);
  assert.equal(good(await h.tool('math_goal', { action: 'resume', projectId: h.pid })).state, 'active');
  assert.equal((await h.status()).remaining, 2);
  assert.equal(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).length, 1);
  const saved = good(await h.raw({ action: 'read', objectiveId }, 'main_objective_memory'));
  assert.deepEqual(saved.entries.map(e => e.content), ['Before stop.']);
});

async function drainedGoalStop(t) {
  const h = await privateIntegration(t);
  const { runId, root, objectiveId } = await h.start('Check the endpoint.');
  const worker = await h.turn();
  const stop = good(await h.tool('math_goal', { action: 'stop', projectId: h.pid }));
  assert.equal(stop.workerStop.cleanupPending, true);
  worker.finish();
  await h.wait('task:' + root.taskId);
  await h.balance(2);
  assert.equal((await h.run(runId)).state, 'stopped');
  return { h, runId, objectiveId, stop };
}

test('Objective: a slow, damaged run in A cannot hold admission or stop in B after restart', options, async t => {
  const { h, runId } = await drainedGoalStop(t);
  const root = path.join(h.dataDir, 'research'), project = path.join(root, 'projects', h.pid);
  const controls = path.join(root, 'main-controls'), journal = path.join(root, 'runs', runId, 'run.json');
  const bytes = await fs.readFile(journal), sends = h.calls.send.length;
  await fs.writeFile(journal, '{broken');
  const details = ['core', 'targets', 'reports'].map(name => path.join(project, name));
  for (const dir of details) await fs.mkdir(dir, { recursive: true });
  const reads = new Set(), entered = deferred(), release = deferred();
  const { open, readdir } = fs;
  t.mock.method(fs, 'readdir', (dir, ...args) => { reads.add(dir); return readdir(dir, ...args); });
  t.mock.method(fs, 'open', async (file, ...args) => {
    reads.add(file);
    if (file === journal) { entered.resolve(); await release.promise; }
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  const inspect = () => h.tool('math_project', { action: 'doctor', projectId: h.pid });
  let inspection;
  try {
    await deadline(h.restart(), 'restart without reading A');
    assert.equal(h.calls.send.length, sends);
    assert.ok(reads.has(path.join(project, 'project.json')) && reads.has(controls));
    for (const name of [...details, journal, path.join(controls, `${h.pid}.json`)]) assert.ok(!reads.has(name), name);
    inspection = inspect();
    await deadline(entered.promise, 'first authorized access to A');

    const q = good(await h.tool('math_project', { action: 'create', problem: 'Independent B', researchers: ['Iris'], capacity: 1 }));
    await h.dispatchSchedule(row => row.payload?.projectId === q.projectId);
    assert.equal((await h.wait('task:' + q.taskId)).status, 'completed');
    const main = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s.cwd.includes(q.projectId));
    const team = args => h.tool('team', args, main.context).then(good);
    const { objectiveId } = good(await h.tool('main_objective', { action: 'create', title: 'Bound', statement: 'Prove B.' }, main.context));
    const { researchers: [job] } = await team({ action: 'assign', researchers: ['Iris'], objectiveId });
    assert.equal(job.state, 'accepted');
    const task = await h.dispatch(job), worker = await h.turn(2);
    assert.equal((await team({ action: 'status' })).remaining, 0);
    const stopped = good(await h.tool('math_goal', { action: 'stop', projectId: q.projectId }));
    assert.equal(stopped.state, 'stopped');
    worker.finish();
    await h.wait('task:' + task.taskId);
    await t.waitFor(async () => assert.equal((await team({ action: 'status' })).remaining, 1));
    assert.equal((await h.run(job.runId)).state, 'stopped');
  } finally { release.resolve(); t.mock.restoreAll(); syncBuiltinESMExports(); }
  const [bad] = good(await inspection).runs;
  assert.equal(bad.runId, runId);
  assert.equal(bad.error.code, 'PROJECT_DOCTOR_RUN_UNAVAILABLE');
  assert.equal(await fs.readFile(journal, 'utf8'), '{broken');
  await fs.writeFile(journal, bytes);
  assert.equal(good(await inspect()).runs[0].state, 'stopped');
});

for (const witness of [true, false]) test(`Objective: restart before the stop receipt reconciles the original run on creator pause and resume, witness=${witness}`, options, async t => {
  const { h, runId, objectiveId, stop } = await drainedGoalStop(t);
  await h.close();
  const run = await h.run(runId);
  assert.ok(run.workerSettledAt);
  if (!witness) {
    delete run.workerSettledAt;
    await fs.writeFile(path.join(h.dataDir, 'research/runs', runId, 'run.json'), JSON.stringify(run));
  }
  const request = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, run.privateAssignment.id + '.json');
  const receipt = await fs.readFile(request);
  assert.partialDeepStrictEqual(JSON.parse(receipt), { attempt: runId, result: { state: 'settled', remaining: 2 } });
  // Keep the original scope and the already settled pool receipt.
  const file = path.join(h.dataDir, 'research/main-controls', h.pid + '.json');
  const intent = JSON.parse(await fs.readFile(file));
  const { generation } = stop.workerStop;
  assert.deepEqual(intent.workerStopScope, { generation, targets: [{ workerId: run.workerId, runId, complete: true }] });
  intent.state = 'stopping';
  intent.workerStop.state = 'pending';
  await fs.writeFile(file, JSON.stringify(intent));
  const goal = action => h.tool('math_goal', { action, projectId: h.pid }).then(good);
  const sends = h.calls.send.length;
  await h.restart();
  assert.equal((await goal('status')).workerStop.generation, generation);
  assert.deepEqual(JSON.parse(await fs.readFile(file)), intent);
  assert.equal((await goal('pause')).state, 'paused');
  assert.equal(h.calls.send.length, sends);
  const nextTurn = h.main.turn + 1;
  const resumed = await goal('resume');
  assert.equal(resumed.state, 'active');
  assert.partialDeepStrictEqual(resumed.workerStopReconciliation, { state: 'settled', generation });
  assert.deepEqual(resumed.workerStopReconciliation.targets.map(t => t.runId), [runId]);
  await h.wait(`main-send:${h.main.sessionId}:${nextTurn}`);
  assert.deepEqual(h.calls.send.slice(sends).map(s => s.sessionId), [h.main.sessionId]);
  assert.equal((await h.status()).remaining, 2);
  assert.deepEqual(await fs.readFile(request), receipt);
  assert.deepEqual(await h.run(runId), run);
  assert.deepEqual(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).map(t => t.metadata.researchRunId), [runId]);
  const next = await h.assign(objectiveId);
  assert.equal(next.researchers[0].state, 'accepted');
  assert.notEqual(next.researchers[0].runId, runId);
  assert.equal(next.remaining, 1);
});

test('Objective: creator force stop after an early restart preserves pending writes and settles only the original active run', options, async t => {
  const h = await privateIntegration(t);
  const { runId, root } = await h.start('Check the endpoint.');
  const worker = await h.turn();
  const goal = path.join(h.dataDir, 'research/main-controls', h.pid + '.json');
  const run = path.join(h.dataDir, 'research/runs', runId, 'run.json');
  const project = path.join(h.dataDir, 'research/projects', h.pid, 'project.json');
  const index = path.join(h.dataDir, POOL_ROOT, 'index.json');
  const request = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, (await h.run(runId)).privateAssignment.id + '.json');
  const [published, reserved, started] = await Promise.all([project, index, request].map(file => fs.readFile(file)));
  // Capture both real intents before the write and stop callbacks clear them.
  let pending, active, intent;
  const rename = fs.rename;
  const capture = t.mock.method(fs, 'rename', async (from, to) => {
    if ((to === run && !pending) || (to === goal && !intent)) {
      const record = JSON.parse(await fs.readFile(from));
      if (to === run && record.pendingMutations.length) pending = record;
      if (to === goal && record.workerStop.state === 'pending') intent = record;
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    good(await worker.call('worker_objective_memory', { action: 'write', content: 'Before stop.' }));
    active = await h.run(runId);
    good(await h.tool('math_goal', { action: 'stop', projectId: h.pid }));
  } finally { capture.mock.restore(); syncBuiltinESMExports(); }
  worker.finish();
  await h.wait('task:' + root.taskId);
  assert.partialDeepStrictEqual(pending, { state: 'running', pendingMutations: [{ operation: 'objective_memory' }] });
  assert.partialDeepStrictEqual(active, { state: 'running', stopRequested: false });
  assert.deepEqual(active.pendingMutations, []);
  const { generation } = intent.workerStop;
  assert.equal(intent.state, 'stopping');
  assert.deepEqual(intent.workerStopScope, { generation, targets: [{ workerId: active.workerId, runId, complete: true }] });

  // Replay two crash points in the same turn, without the fixture's orderly shutdown writes.
  async function restartAndForce(snapshot) {
    await h.close();
    await Promise.all([fs.writeFile(goal, JSON.stringify(intent)), fs.writeFile(run, JSON.stringify(snapshot)),
      fs.writeFile(project, published), fs.writeFile(index, reserved), fs.writeFile(request, started)]);
    await h.restart();
    return h.tool('math_goal', { action: 'stop', projectId: h.pid, force: true });
  }
  assert.equal((await restartAndForce(pending)).details.error.code, 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
  assert.deepEqual((await h.run(runId)).pendingMutations, pending.pendingMutations);
  assert.deepEqual(await fs.readFile(request), started);
  assert.equal((await h.status()).remaining, 1);

  const stopped = good(await restartAndForce(active));
  assert.equal(stopped.state, 'stopped');
  assert.partialDeepStrictEqual(stopped.workerStopReconciliation, { generation, state: 'settled' });
  assert.deepEqual(stopped.workerStopReconciliation.targets.map(t => t.runId), [runId]);
  assert.partialDeepStrictEqual(await h.run(runId), { state: 'interrupted', cleanupPending: false, reconciledBlockers: ['RUN_ACTIVE'] });
  assert.partialDeepStrictEqual(JSON.parse(await fs.readFile(request)), { attempt: runId, result: { state: 'settled', remaining: 2 } });
  const nextTurn = h.main.turn + 1;
  assert.equal(good(await h.tool('math_goal', { action: 'resume', projectId: h.pid })).state, 'active');
  await h.wait(`main-send:${h.main.sessionId}:${nextTurn}`);
  assert.equal((await h.status()).remaining, 2);
  assert.deepEqual(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).map(t => t.metadata.researchRunId), [runId]);
});

for (const lookup of ['confirmed', 'unavailable', 'wrong run']) test(`Objective: creator force stop after restart with a queued Worker schedule (${lookup})`, options, async t => {
  const h = await privateIntegration(t);
  const { researchers: [{ runId }], remaining } = await h.assign(await h.createObjective('Check the endpoint.'));
  assert.equal(remaining, 1);
  const queued = await h.run(runId), tasks = h.sdk.tasks;
  const row = h.calls.schedule.find(s => s.payload?.runId === runId);
  const { scheduleId } = row;
  assert.partialDeepStrictEqual(queued, { state: 'queued', schedulePending: false });
  assert.deepEqual(queued.scheduleIds, [scheduleId]);
  assert.deepEqual(queued.sessions, []);
  const goal = path.join(h.dataDir, 'research/main-controls', h.pid + '.json');
  const request = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, queued.privateAssignment.id + '.json');
  const files = [request, path.join(h.dataDir, POOL_ROOT, 'index.json'), path.join(h.dataDir, 'research/projects', h.pid, 'project.json'),
    path.join(h.dataDir, 'research/runs', runId, 'run.json')];
  const before = await Promise.all(files.map(file => fs.readFile(file)));
  // Keep the Host task and schedule live across orderly teardown. Replay the published journals before the stop receipt.
  const offline = ['unschedule', 'fail'].map(name => t.mock.method(tasks, name, async () => { throw new Error('Host offline'); }));
  good(await h.tool('math_goal', { action: 'stop', projectId: h.pid }));
  await h.close();
  for (const method of offline) method.mock.restore();
  const intent = JSON.parse(await fs.readFile(goal));
  const { generation } = intent.workerStop;
  assert.deepEqual(intent.workerStopScope, { generation, targets: [{ workerId: queued.workerId, runId, complete: true }] });
  intent.state = 'stopping';
  intent.workerStop = { state: 'pending', generation, cleanupPending: true };
  await fs.writeFile(goal, JSON.stringify(intent));
  await Promise.all(files.map((file, i) => fs.writeFile(file, before[i])));
  const other = await tasks.schedule({ scope: 'app', handlerKey: row.handlerKey, runAt: row.runAt, payload: { ...row.payload, runId: randomUUID() } });
  await h.restart();
  assert.deepEqual(await tasks.getSchedule(scheduleId), row);
  assert.equal((await tasks.get(queued.taskId)).status, 'pending');
  const force = () => h.tool('math_goal', { action: 'stop', projectId: h.pid, force: true });
  if (lookup !== 'confirmed') {
    const corrupt = item => {
      if (lookup === 'unavailable') throw new Error('Host schedule lookup failed');
      return item?.scheduleId === scheduleId ? { ...item, payload: other.payload } : item;
    };
    const { listSchedules, getSchedule } = tasks;
    const list = t.mock.method(tasks, 'listSchedules', async () => (await listSchedules()).map(corrupt));
    const get = t.mock.method(tasks, 'getSchedule', async id => corrupt(await getSchedule(id)));
    const blocked = await force();
    list.mock.restore(); get.mock.restore();
    assert.deepEqual(await tasks.getSchedule(scheduleId), row);
    assert.equal(blocked.details.error.code, 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    assert.deepEqual(await fs.readFile(request), before[0]);
    assert.equal((await h.status()).remaining, 1);
  }
  const stopped = good(await force());
  assert.equal(stopped.state, 'stopped');
  assert.partialDeepStrictEqual(stopped.workerStopReconciliation, { state: 'settled', generation });
  assert.deepEqual(stopped.workerStopReconciliation.targets.map(t => t.runId), [runId]);
  assert.equal(await tasks.getSchedule(scheduleId), null);
  assert.deepEqual(await tasks.getSchedule(other.scheduleId), other);
  const settled = await h.run(runId);
  assert.equal(settled.state, 'interrupted');
  assert.deepEqual(settled.scheduleIds, []);
  assert.partialDeepStrictEqual(JSON.parse(await fs.readFile(request)), { attempt: runId, result: { state: 'settled', runId, remaining: 2 } });
  const nextTurn = h.main.turn + 1;
  assert.equal(good(await h.tool('math_goal', { action: 'resume', projectId: h.pid })).state, 'active');
  await h.wait(`main-send:${h.main.sessionId}:${nextTurn}`);
  assert.equal((await h.status()).remaining, 2);
  assert.deepEqual(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).map(t => t.metadata.researchRunId), [runId]);
  assert.deepEqual(h.calls.schedule.filter(s => s.payload?.runId), [row, other]);
  assert.equal(h.calls.create.some(c => c.agentId.startsWith('hmr-')), false);
});

for (const newMain of [false, true]) test(`Objective: a pending graceful stop resumes after restart, newMain=${newMain}`, options, async t => {
  const { h, runId, stop } = await drainedGoalStop(t);
  await h.restart();
  const nextTurn = newMain ? 1 : h.main.turn + 1;
  const resumed = good(await h.tool('math_goal', { action: 'resume', projectId: h.pid, newMain }));
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.main, undefined);
  const mains = [...h.hosts.values()].filter(row => row.agentId === 'saved-main');
  assert.equal(mains.length, newMain ? 2 : 1);
  const wake = await h.wait(`main-send:${mains.at(-1).sessionId}:${nextTurn}`);
  assert.equal(wake.sessionId !== h.main.sessionId, newMain);
  assert.deepEqual(resumed.workerStop, stop.workerStop);
  assert.equal(resumed.workerStopReconciliation.state, 'settled');
  assert.deepEqual(resumed.workerStopReconciliation.targets.map(t => t.runId), [runId]);
  assert.deepEqual(h.calls.abort, []);
});

for (const recovery of ['resume', 'apply']) test(`A closed assignment releases capacity after restart without waiting for ${recovery}`, options, async t => {
  const h = await privateIntegration(t);
  const { runId, root } = await h.start('Check the endpoint.');
  const worker = await h.turn();
  const index = path.join(h.dataDir, POOL_ROOT, 'index.json');
  const reserved = await fs.readFile(index);
  const [lease] = Object.values(JSON.parse(reserved).reservations);
  assert.equal(lease.attempt, runId);
  const request = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, lease.id + '.json');
  const started = await fs.readFile(request);
  await worker.standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.wait('task:' + root.taskId);
  await h.balance(2);
  await h.close();
  const run = await h.run(runId);
  assert.ok(run.workerSettledAt);
  delete run.workerSettledAt;
  if (recovery === 'resume') {
    run.cleanupPending = true;
    run.sessions[0].cleanupPending = true;
    worker.session.lifecycle = 'archived';
  }
  await Promise.all([fs.writeFile(index, reserved), fs.writeFile(request, started),
    fs.writeFile(path.join(h.dataDir, 'research/runs', runId, 'run.json'), JSON.stringify(run))]);
  await h.restart();
  const reconcile = mode => h.tool('math_project', { action: 'reconcile_runs', projectId: h.pid, runIds: [runId], mode }).then(good);
  assert.equal((await reconcile('inspect')).allSettled, false);
  assert.deepEqual(await fs.readFile(request), started);
  assert.equal((await h.status()).remaining, 2);
  const receipt = await fs.readFile(request);
  assert.partialDeepStrictEqual(JSON.parse(receipt), { attempt: runId, result: { state: 'settled', remaining: 2, runId } });
  if (recovery === 'resume') {
    assert.equal(good(await h.tool('math_goal', { action: 'resume', projectId: h.pid })).state, 'active');
  } else {
    assert.equal((await reconcile('apply')).allSettled, true);
  }
  assert.equal((await reconcile('apply')).allSettled, true);
  await h.restart();
  assert.equal((await h.status()).remaining, 2);
  assert.deepEqual(await fs.readFile(request), receipt);
  assert.equal(h.calls.tasks.filter(t => t.metadata?.researchRunId === runId && t.scope === 'session').length, 1);
});

test('a retired researcher stays identifiable to operators for historical repair only', options, async t => {
  const h = await privateIntegration(t);
  const projectId = h.pid, assistant = h.externalAssistant();
  const { runId, root } = await h.start('Check the endpoint.');
  await (await h.turn()).standby();
  await h.team({ action: 'withdraw', researcher: 'Iris' });
  await h.wait('task:' + root.taskId);
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
  await h.close();
  const file = path.join(h.dataDir, 'research/runs', runId, 'run.json');
  const run = JSON.parse(await fs.readFile(file));
  assert.ok(run.workerSettledAt);
  delete run.workerSettledAt;
  await fs.writeFile(file, JSON.stringify(run));
  await h.restart();
  const doctor = async () => good(await h.tool('math_project', { action: 'doctor', projectId }, assistant));
  assert.ok((await doctor()).issues.includes('PROJECT_DOCTOR_UNSETTLED'));
  await h.pool.saveProfile({ profileId: h.profiles.Iris.profileId, expectedRevision: 1, changes: { romanName: 'Irene' } }, h.operator);
  good(await h.tool('math_researcher', { action: 'retire', romanName: 'Irene', expectedRevision: 2 }));
  const before = await doctor();
  assert.partialDeepStrictEqual(before.runs, [{ runId, researcher: 'Iris', recoveryUnsettled: true }]);
  assert.doesNotMatch(JSON.stringify(before), /person-|hmr-|opaque-host/);
  assert.deepEqual((await h.status()).researchers, []);
  const inspect = async () => good(await h.tool('math_project', { action: 'reconcile_runs', projectId, runIds: [runId], mode: 'inspect' }, assistant));
  assert.partialDeepStrictEqual((await inspect()).runs, [{ runId, researcher: 'Iris', settled: false }]);
  const request = { action: 'recheck', projectId, runId, researcher: 'Iris' };
  assert.equal((await h.tool('math_project', { ...request, researcher: 'Irene' }, assistant)).details.error.code, 'PROJECT_WORKER_MISMATCH');
  assert.equal((await h.tool('math_project', request, h.main.context)).details.error.code, 'PROJECT_OWNER_DENIED');
  assert.equal((await inspect()).allSettled, false);
  const repaired = good(await h.tool('math_project', request, assistant));
  assert.partialDeepStrictEqual(repaired, { runId, researcher: 'Iris', state: 'settled' });
  assert.equal((await inspect()).allSettled, true);
  assert.ok(!(await doctor()).issues.includes('PROJECT_DOCTOR_UNSETTLED'));
  assert.deepEqual((await h.pool.roster(projectId)).researchers, []);
});

test('Offline Pi requests preserve the Objective in both the opening and the tool result',
  { ...options, skip: !process.env.HANA_SERVER_ROOT && 'requires matching local Pi distribution' }, async t => {
    const { offlineRequests } = await import('./helpers/pi-requests.mjs');
    const task = 'For every $x\\ge0$, prove (3).\n  除非 $x=0$。'.padEnd(553, 'x') + '末句 Ω';
    const h = await privateIntegration(t);
    await h.start(task);
    const worker = await h.turn();
    const name = 'worker_objective', definition = h.tools.get(name);
    const requests = await offlineRequests({ text: worker.text, tools: [{ name, label: name, description: definition.description,
      parameters: definition.parameters, execute: (_, args) => worker.call(name, args) }],
    calls: [{ name, arguments: { action: 'get' } }] });
    assert.equal(requests.length, 2);
    assert.ok(requests[0].messages.some(message => typeof message.content === 'string' ? message.content.includes(task)
      : message.content.some(block => block.type === 'text' && block.text.includes(task))));
    const result = requests[1].messages.at(-1);
    assert.equal(result.role, 'toolResult');
    assert.equal(JSON.parse(result.content[0].text).statement, task);
    await worker.standby();
  });

test('Objective: a 128 KiB statement reaches the first model request and can be read back without loss', options, async t => {
  const h = await privateIntegration(t);
  const statement = '🧮'.repeat(32767) + 'end.';
  assert.equal(Buffer.byteLength(statement), 128 * 1024);
  assert.equal((await h.strict({ action: 'create', title: 'Overflow', statement: statement + '!' }, 'main_objective')).isError, true);
  const { objectiveId } = await h.start(statement);
  const worker = await h.turn();
  assert.ok(Buffer.byteLength(worker.text) > 128 * 1024 && Buffer.byteLength(worker.text) <= 512 * 1024);
  assert.equal(worker.text.split(statement).length, 2);
  assert.equal(good(await worker.call('math_material_read', { path: 'PROBLEM.md' })).content.trimEnd(), 'Research the equality case.');
  let cursor, restored = '', pages = 0;
  do {
    const result = await worker.call('worker_objective', { action: 'get', ...(cursor && { cursor }) });
    assert.equal(result.isError, false, `worker_objective page ${pages + 1}: ${result.details.error?.code}`);
    const page = result.details;
    assert.ok(Buffer.byteLength(result.content[0].text) <= 32768);
    if (page.fragment) {
      assert.equal(page.fragment.group, 'statement');
      assert.equal(page.fragment.start, [...restored].length);
      restored += page.fragment.text;
    }
    cursor = page.nextCursor;
    assert.ok(++pages <= 7);
  } while (cursor);
  assert.ok(pages > 4 && restored === statement, objectiveId);
  await worker.standby();
});

test('Objective: revoking membership during a Memory continuation blocks the page even after an immediate regrant', options, async t => {
  const h = await privateIntegration(t);
  const { objectiveId } = await h.start('Check a private argument.');
  const worker = await h.turn();
  const content = 'x'.repeat(40000) + '\nPrivate endpoint condition';
  const { id } = good(await worker.call('worker_objective_memory', { action: 'write', content }));
  const read = input => worker.call('worker_objective_memory', { action: 'read', id, ...input });
  const first = good(await read());
  assert.equal(first.fragment.fields.author, 'Iris');
  const next = { cursor: first.nextCursor };
  assert.equal(first.fragment.text + good(await read(next)).fragment.text, content);
  const target = path.join(h.dataDir, 'research/projects', h.pid, 'objectives', objectiveId, id + '.json');
  const open = fs.open, entered = h.gate(), release = h.gate();
  const mark = t.mock.method(fs, 'open', async (file, ...args) => {
    if (file === target) { entered.resolve(); await release.promise; }
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  const pending = read(next);
  try {
    await deadline(entered.promise, 'in-flight Memory read');
    const grant = (expectedRevision, researchers) => h.project.privateProjectSettings('authorize', {
      projectId: h.pid, expectedRevision, researchers, capacity: 2 }, () => {});
    await grant(1, []);
    await grant(2, ['Iris']);
  } finally { mark.mock.restore(); syncBuiltinESMExports(); release.resolve(); }
  const denied = await pending;
  assert.equal(denied.details.error.code, 'POOL_ASSIGNMENT_STALE');
  assert.doesNotMatch(JSON.stringify(denied), /Private endpoint|person-/);
  assert.equal((await read()).details.error.code, 'POOL_ASSIGNMENT_STALE');
  worker.finish();
});

test('project status, Director and Main team reads preserve complete roster entries across pages', options, async t => {
  const h = await privateIntegration(t, { team: { Iris: 1, Rowan: 1 } });
  const descriptions = [];
  for (const p of Object.values(h.profiles)) {
    const description = 'Use "$\\Sigma$". '.repeat(1000) + p.romanName;
    descriptions.push(description);
    await h.pool.saveProfile({ profileId: p.profileId, expectedRevision: p.revision, changes: { description } }, h.operator);
  }
  const projectId = h.pid;
  const read = cursor => h.tool('math_staffing', { action: 'read', projectId, cursor });
  const status = cursor => h.tool('math_project', { action: 'status', projectId, cursor });
  const checkPages = async request => {
    const first = await request(null);
    const { nextCursor, researchers } = good(first);
    const bytes = Buffer.byteLength(first.content[0].text);
    assert.ok(bytes <= 32768, `${request.name}: ${bytes} bytes`);
    assert.ok(nextCursor);
    const last = await request(nextCursor);
    assert.ok(Buffer.byteLength(last.content[0].text) <= 32768);
    assert.equal(good(last).hasMore, false);
    assert.deepEqual([...researchers, ...last.details.researchers].map(row => row.description), descriptions);
  };
  await checkPages(status);
  await checkPages(read);
  const grant = await h.tool('math_staffing', { action: 'authorize', projectId, researchers: ['Iris', 'Rowan'],
    expectedRevision: good(await read(null)).revision, capacity: 3 });
  assert.ok(Buffer.byteLength(grant.content[0].text) <= 32768);
  assert.deepEqual(good(grant).nextRead, { action: 'read', projectId });
  const { nextCursor: cursor, revision } = good(await h.tool('math_staffing', grant.details.nextRead));
  assert.equal((await status(cursor)).details.error.code, 'READ_POSITION_INVALID');
  const revoke = { action: 'authorize', projectId, expectedRevision: revision, researchers: ['Iris'], capacity: 2 };
  assert.equal((await h.tool('math_staffing', { ...revoke, cursor })).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  good(await h.tool('math_staffing', revoke));
  assert.equal((await read(cursor)).details.error.code, 'READ_POSITION_INVALID');
  assert.deepEqual(good(await read(null)).researchers.map(r => r.romanName), ['Iris']);
  assert.deepEqual((await h.status()).researchers.map(r => r.description), descriptions.slice(0, 1));
  good(await h.tool('math_staffing', { action: 'authorize', projectId, expectedRevision: revision + 1,
    researchers: ['Iris', 'Rowan'], capacity: 2 }));
  const team = cursor => h.strict({ action: 'status', ...(cursor && { cursor }) }, 'team');
  await checkPages(team);
});

test('only public roster changes reach Main, mode changes preserve actual due points', options, async t => {
  const h = await privateIntegration(t);
  // Roster notices can be interleaved with scheduling nudges.
  const notices = () => h.calls.send.filter(s => s.sessionId === h.main.sessionId
    && /^(Roster update|The authorized roster|The point limit|The research mode)/.test(s.text));
  const goal = () => h.strict({ action: 'status' }, 'goal').then(good);
  const before = await goal();
  const objectiveId = await h.createObjective('Old command');
  let profile = h.profiles.Iris;
  const change = async changes => {
    profile = await h.pool.saveProfile({ profileId: profile.profileId, expectedRevision: profile.revision, changes }, h.operator);
    return h.status();
  };
  const unchanged = await change({ displayName: '保密显示名' });
  assert.equal(unchanged.researchers[0].romanName, 'Iris');
  await change({ instructions: 'Verify sign choices.' });
  const current = await change({ cost: 2 });
  assert.equal(current.researchers[0].cost, 2);
  await t.waitFor(() => assert.equal(notices().length, 1));
  const update = notices()[0].text;
  assert.match(update, /^Roster update\. Iris .*Cost 2/);
  assert.doesNotMatch(update, /controlAt=|auditAt=|acknowledge/);
  assert.doesNotMatch(update, /保密|Verify sign|person-|provider|worker-1/);
  await change({ romanName: 'Joy' });
  await t.waitFor(() => assert.equal(notices().length, 2));
  assert.match(notices()[1].text, /authorized roster has changed/);
  assert.ok(notices()[1].text.includes(`Joy · ${current.researchers[0].description} · Cost 2 · available`));
  assert.doesNotMatch(notices()[1].text, /Iris/);
  assert.equal((await h.strict({ action: 'assign', researchers: ['Iris'], objectiveId }, 'team')).isError, true);
  const modified = await h.project.privateProjectSettings('authorize', { expectedRevision: (await h.status()).revision,
    researchers: ['Joy'], projectId: h.pid, capacity: 4 }, () => {});
  assert.equal(modified.remaining, 4);
  await t.waitFor(() => assert.equal(notices().length, 3));
  assert.match(notices()[2].text, /point limit changed. Available capacity 4 \/ 4/);
  assert.doesNotMatch(notices()[2].text, /Joy/);
  const setMode = { action: 'set_research_mode', projectId: h.pid, researchMode: 'focused' };
  assert.equal((await h.raw(setMode, 'math_project')).isError, true);
  const [member] = (await h.assign(objectiveId, ['Joy'])).researchers;
  await h.dispatch(member);
  const worker = await h.turn();
  const result = good(await h.tool('math_project', setMode));
  assert.equal(result.researchMode, 'focused');
  await t.waitFor(() => assert.equal(notices().length, 4));
  assert.match(notices()[3].text, /The research mode changed/);
  assert.match(notices()[3].text, /\nFocused: Concentrate on the most credible research direction\./);
  assert.doesNotMatch(notices()[3].text, /dispatch idle|wait\(|continue_work|worker-1|Roster update/);
  const after = await goal();
  assert.equal(after.due, undefined);
  assert.equal(after.ack, undefined);
  assert.ok(before.nextControlAt > 0 && before.nextAuditAt > before.nextControlAt);
  assert.equal(after.nextControlAt, before.nextControlAt);
  assert.equal(after.nextAuditAt, before.nextAuditAt);
  assert.equal(worker.session.streaming, true);
  assert.deepEqual(h.calls.abort, []);
  assert.doesNotMatch(h.calls.send.filter(s => s.sessionId === h.main.sessionId).map(s => s.text).join('\n'), /保密显示名|Verify sign choices/);
  await worker.standby();
});

test('Objective: replacement Main gets concise tool-only recovery guidance and reads notes/objectives on demand without restarting the Worker or keeping the old authority', options, async t => {
  const problem = 'Research the equality case.\nInclude both endpoints.';
  const h = await privateIntegration(t, { problem });
  const notes = 'Keep the original endpoint hypotheses.\n' + 'LONG_PROJECT_NOTE_BODY '.repeat(2500);
  good(await h.raw({ action: 'write', content: notes }, 'main_project_notes'));
  const objStatement = 'Check the endpoint.\n' + 'LONG_OBJECTIVE_STATEMENT '.repeat(2500);
  const { objectiveId, root } = await h.start(objStatement);
  const worker = await h.turn();
  const workerNotes = good(await worker.call('worker_project_notes', { action: 'read' }));
  assert.ok((workerNotes.content ?? workerNotes.fragment?.text ?? '').includes('Keep the original endpoint hypotheses.'));
  const oldCount = h.main.turn;
  const first = good(await h.raw({ action: 'status' }, 'goal'));
  const next = good(await h.tool('math_goal', { action: 'resume', newMain: true, projectId: h.pid }));
  assert.equal(next.state, 'active');
  assert.ok(next.generation > first.generation);
  const main = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s !== h.main);
  const prompt = await h.wait(`main-send:${main.sessionId}:1`);
  // Replacement Main first prompt stays concise (recovery guidance only; never inlines notes, objectives, or full problem).
  assert.ok(Buffer.byteLength(prompt.text) < 2500, `handoff prompt too large: ${Buffer.byteLength(prompt.text)} bytes`);
  assert.ok(prompt.text.includes('Main · restored context'));
  assertRoleTools(main, 'main');
  assert.match(prompt.text, /\bmain_project_notes\b/);
  assert.match(prompt.text, /\bmain_objective\b/);
  assert.match(prompt.text, /team/);
  assert.match(prompt.text, /math_material_read/);
  assert.equal(prompt.text.includes(problem), false);
  assert.equal(prompt.text.includes('Keep the original endpoint hypotheses.'), false);
  assert.equal(prompt.text.includes('LONG_PROJECT_NOTE_BODY'), false);
  assert.equal(prompt.text.includes('Check the endpoint.'), false);
  assert.equal(prompt.text.includes('LONG_OBJECTIVE_STATEMENT'), false);
  assert.doesNotMatch(prompt.text, /person-|saved-worker|worker-1|机密|acknowledge/);
  assert.equal((await h.raw({ action: 'write', content: 'Stale.' }, 'main_project_notes')).isError, true);
  const withdraw = { action: 'withdraw', researcher: 'Iris' };
  assert.equal((await h.raw(withdraw, 'team')).isError, true);
  const call = (name, args) => h.tool(name, args, main.context).then(good);
  // Replacement Main reads Project Notes, objectives, team status, and PROBLEM.md on demand via tools.
  const firstNotesPage = await call('main_project_notes', { action: 'read' });
  assert.ok((firstNotesPage.content ?? firstNotesPage.fragment?.text ?? '').includes('Keep the original endpoint hypotheses.'));
  const listedObjectives = await call('main_objective', { action: 'list' });
  assert.ok(listedObjectives.objectives.some(o => o.objectiveId === objectiveId));
  assert.equal((await call('team', { action: 'status' })).remaining, 1);
  assert.equal((await call('math_material_read', { path: 'PROBLEM.md' })).content.trimEnd(), problem);
  await worker.standby();
  const expected = `Objective ${objectiveId} · Boundary\nAll researchers are on standby.\nIris · Capacity occupied: 1`;
  const inbox = () => h.calls.send.filter(s => s.sessionId === main.sessionId).map(s => s.text);
  await t.waitFor(() => assert.equal(inbox().filter(text => text.includes(expected)).length, 1));
  assert.doesNotMatch(inbox().join('\n'), /Waiting for evidence\.|Iris entered standby/);
  assert.equal(h.main.turn, oldCount);
  assert.equal(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).length, 1);
  await call('team', withdraw);
  await h.wait('task:' + root.taskId);
  await t.waitFor(async () => assert.equal((await call('team', { action: 'status' })).remaining, 2));
});

test('Objective: concurrent projects share one private instance but not tasks, directories, titles, failures or stop targets', options, async t => {
  const h = await privateIntegration(t);
  const titles = new Map();
  h.sdk.sessions.update = async ({ sessionId, title }) => {
    const session = h.hosts.get(sessionId);
    session.title = title;
    titles.set(sessionId, title);
    return { ok: true, sessionId, session: { ...session } };
  };
  const queued = good(await h.tool('math_project', { action: 'create', problem: 'Second independent problem.', researchers: ['Iris'], capacity: 2 }));
  const pid2 = queued.projectId;
  await h.dispatchSchedule(row => row.payload?.projectId === pid2);
  assert.equal((await h.wait('task:' + queued.taskId)).status, 'completed');
  const main2 = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s.cwd.includes(pid2));
  const other = (args, name = 'team') => h.tool(name, args, main2.context).then(good);
  const firstId = await h.createObjective('Project 1 task.', 'Bound one');
  const { objectiveId } = await other({ action: 'create', title: 'Bound two', statement: 'Project 2 task.' }, 'main_objective');
  const [first, second] = await Promise.all([h.assign(firstId), other({ action: 'assign', researchers: ['Iris'], objectiveId })]);
  const jobs = [first.researchers[0], second.researchers[0]];
  const [one, two] = await Promise.all(jobs.map(h.dispatch));
  assert.equal(one.parentSessionId, h.main.sessionId);
  assert.equal(two.parentSessionId, main2.sessionId);
  assert.notEqual(one.taskId, two.taskId);
  const turns = await Promise.all([h.turn(1), h.turn(2)]);
  const [a, b] = [h.pid, pid2].map(pid => turns.find(w => w.session.cwd.includes(pid)));
  assert.equal(a.session.agentId, b.session.agentId);
  assert.match(a.session.agentId, /^hmr-[a-f0-9]{40}$/);
  assert.notEqual(a.session.sessionId, b.session.sessionId);
  assert.equal(h.privateSdk.created.length, 1);
  for (const [w, pid, title] of [[a, h.pid, 'Bound one'], [b, pid2, 'Bound two']]) {
    assert.equal(w.session.cwd, path.join(h.dataDir, 'context/projects', pid, 'workers', h.profiles.Iris.profileId));
    await t.waitFor(() => assert.equal(titles.get(w.session.sessionId), `Iris · ${shortProjectTag(pid)} · ${title}`));
  }
  const missing = { path: `reviews/submission-${randomUUID()}.md` };
  const errors = await Promise.all(Array.from({ length: 33 }, () => a.call('math_material_read', missing)));
  assert.ok(errors.every(e => e.details.error.code === 'WORKER_REVIEW_UNAVAILABLE'));
  assert.equal((await b.call('math_material_read', { path: 'TASK.md' })).details.error.code, 'ROLE_DENIED');
  const withdraw = { action: 'withdraw', researcher: 'Iris' };
  await h.team(withdraw);
  a.finish();
  await h.wait('task:' + one.taskId);
  await h.balance(2);
  assert.equal((await h.run(jobs[0].runId)).state, 'stopped');
  assert.equal((await other({ action: 'status' })).remaining, 1);
  assert.ok(!h.calls.abort.includes(b.session.sessionId));
  good(await b.call('worker_objective_memory', { action: 'write', content: 'Project 2 only.' }));
  assert.deepEqual(good(await h.raw({ action: 'read', objectiveId: firstId }, 'main_objective_memory')).entries, []);
  await b.standby();
  await other(withdraw);
  await h.wait('task:' + two.taskId);
  await t.waitFor(async () => assert.equal((await other({ action: 'status' })).remaining, 2));
  await h.restart();
  const assistant = h.externalAssistant();
  for (const [i, projectId] of [h.pid, pid2].entries()) {
    const { runs } = good(await h.tool('math_project', { action: 'doctor', projectId }, assistant));
    assert.equal(runs.length, 1);
    assert.equal(runs[0].runId, jobs[i].runId);
    const failures = runs[0].workerToolFailures;
    assert.equal(failures.length, i ? 1 : 32);
    assert.deepEqual((await h.run(jobs[i].runId)).workerToolFailures, failures);
    for (const { at, ...row } of failures) {
      assert.ok(Number.isSafeInteger(at) && at > 0);
      assert.deepEqual(row, { tool: 'math_material_read', assignmentVersion: 1, ...(i
        ? { code: 'ROLE_DENIED' }
        : { code: 'WORKER_REVIEW_UNAVAILABLE', section: 'review', verificationState: 'unknown' }) });
    }
  }
});
