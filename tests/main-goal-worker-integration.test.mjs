import { createPrivatePool, POOL_ROOT, researcherPrompts } from '../packages/hana-math/private-pool.mjs';
import { researcherStatus } from '../packages/hana-math/researcher-host.mjs';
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
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { syncBuiltinESMExports } from 'node:module';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createProfileService } from '../packages/hana-math/profile-service.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createHorizonDialogue } from '../packages/hana-math/horizons/dialogue.mjs';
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
// Fault injection only: real Core normal return, then oversized private snapshot.
const overflowSnapshot = `import runpy, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]) / 'engine/src'))
from hana_math_engine import research
original = research.execute
def execute(root, private, request):
    result = original(root, private, request)
    if request['operation'] == 'fact_submit':
        (root / 'opaque-overflow.bin').write_bytes(b'x' * (research.MAX_JSON + 1))
    return result
research.execute = execute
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
  const roles = ['main', 'worker', 'verifier'];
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
    if (caller?.agentId === 'saved-main' && ['math_goal', 'math_goal_main'].includes(name)) {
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
    if (session.agentId === 'saved-worker' || privateAgent(session.agentId)) {
      event('worker-send').resolve(session);
      if (behavior.holdWorker) await behavior.holdWorker.promise;
      if (session.aborted) return;
      if (behavior.workerTurn) {
        const reply = await behavior.workerTurn(session, tool);
        if (typeof reply === 'string') text = reply;
      }
      if (behavior.facts && session.turn === 1) {
        const receipt = good(await tool('fact_submit', { statement: `opaque software fixture statement ${session.workerIndex}`,
          proof: 'opaque software fixture payload with several distinct tokens only', predecessors: [], glossary_introduces: {} }, session.context));
        assert.equal(receipt.pending, true); assert.equal(receipt.accepted, false);
      }
    } else if (session.agentId === 'saved-verifier') {
      if (behavior.holdVerifier) {
        event('verifier-send').resolve(session);
        await behavior.holdVerifier.promise;
        if (session.aborted) return;
      }
      if (behavior.verifierTurn) await behavior.verifierTurn(session, tool);
      const report = behavior.report ?? REPORT;
      good(await tool('math_verification_report', report, session.context)); text = 'Review submitted.';
    }
    if (session.aborted) return;
    session.streaming = false;
    await emit(session, { type: 'message_end', message: { role: 'assistant', content: text, stopReason: 'stop' } });
    await emit(session, { type: 'agent_end', messages: [{ role: 'assistant', content: text, stopReason: 'stop' }] });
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
      async list() { return { agents: clone(agents) }; },
      async config({ agentId }) { assert.ok(agents.some(agent => agent.id === agentId)); return { config: { tool_call_mode: 'full', agent: { name: agentId }, models: { chat: model(agentId) } } }; },
      async createFromRole() { assert.fail('no role cloning'); }, async updateConfig() { assert.fail('no role edits'); },
    },
    models: { async listAvailable() { return { models: agents.filter(a => !privateAgent(a.id)).map(agent => model(agent.id)) }; } },
    storage: { global: { async get(key, fallback) { const role = roles.find(role => key === `profile.role.${role}`); return role ? { agentId: `saved-${role}` } : fallback; }, async set() { assert.fail('no saved-role writes'); } } },
    sessions: {
      async create(input) {
        const caller = scope.getStore();
        if (caller?.kind === 'model-tool') {
          assert.equal(input.agentId, 'saved-main');
          if (caller.name === 'math_team_subgoal') {
            assert.equal(caller.action, 'delegate');
            assert.equal([...hosts.values()].find(s => s.context === caller.context).agentId, 'saved-main');
          } else {
            assert.equal(caller.context, origin);
            assert.deepEqual([caller.name, caller.action, caller.newMain], ['math_goal', 'resume', true]);
          }
        } else assert.equal(caller?.kind, 'app');
        assert.equal(input.memoryEnabled, false);
        const isMain = input.agentId === 'saved-main'; assert.equal(input.namespace, isMain ? 'home' : 'app'); assert.deepEqual(input.model, model(input.agentId));
        const sessionId = `joint-session-${hosts.size}`;
        const session = { sessionId, path: `/opaque-host/${sessionId}.jsonl`, agentId: input.agentId, cwd: input.cwd, kind: input.kind,
          ownerPluginId: APP, visibility: isMain ? 'public' : 'plugin_private', namespace: input.namespace, lifecycle: 'active', streaming: false, turn: 0 };
        if (input.agentId === 'saved-worker' || privateAgent(input.agentId)) session.workerIndex = ++workerIndex;
        session.context = hostContext(session); hosts.set(sessionId, session); calls.create.push(clone(input));
        if (input.agentId === 'saved-worker' || privateAgent(input.agentId)) { event('worker-create').resolve(session); if (behavior.holdWorkerCreate) await behavior.holdWorkerCreate.promise; }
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
        if (behavior.readAlias) toolNames = toolNames.map(name => name === 'math_material_read' ? behavior.readAlias : name);
        hosts.get(sessionId).toolNames = [...toolNames]; return { sessionId, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
      },
      async getToolSelection({ sessionId }) { return { sessionId, toolNames: [...hosts.get(sessionId).toolNames], effective: 'current', pendingToolNames: null }; },
      async send(input) {
        const row = hosts.get(input.sessionId); assert.equal(row.ownerPluginId, APP); calls.send.push(clone(input)); row.turn++;
        if (row.agentId === 'saved-main') {
          event(`main-send:${row.turn}`).resolve(input);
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
        if (behavior.beforeCore) await behavior.beforeCore(request);
        if (behavior.unknownWrite && request.operation === 'fact_submit') { event('unknown-write').resolve(request); throw Object.assign(new Error('opaque unknown runtime start'), { code: 'APP_HOST_ERROR' }); }
        if ((behavior.prepareBusyOnce || behavior.busyOperation) && !prepareLockHeld && request.operation === (behavior.busyOperation ?? 'prepare_submission')) {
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
  const privateSdk = behavior.privatePool ? installResearcherFixture(sdk, agents) : null;
  const contexts = createContextService(sdk, { packageRoot }), profiles = createProfileService(sdk);
  const createCore = (options = {}) => createResearchRuntime(sdk, { packageRoot, platform: 'darwin', arch: 'arm64', timeoutMs: 20000, ...(options.taskId ? { taskId: options.taskId } : {}) });
  const literature = { async search() { assert.fail('no literature/network'); } };
  async function boot() {
    const deferHistoricalWork = behavior.deferHistoricalWork === true;
    if (supportsWorkerExchange && behavior.privatePool) workerCore = createAppResearchCore(sdk, { packageRoot, timeoutMs: 20000 });
    research = await createResearchService(sdk, { contexts, profiles, createCore: workerCore?.createCore ?? createCore,
      sessions: createResearchSessions(sdk), literature, deferHistoricalWork });
    if (behavior.confirmations) {
      const { steerProjectWorker } = research;
      research = { ...research, steerProjectWorker: (input, options) => steerProjectWorker(input, { ...options,
        confirm(state, reason) { behavior.confirmations.push(state); return options.confirm(state, reason); },
      }) };
    }
    project = await createProjectService(sdk, { pool: behavior.privatePool ? undefined : null,
      directorAccess: { withStaffingDirector: async (ctx, fn) => {
        assert.equal(ctx, origin); return fn({ agentId: 'director', revision: 1 }, async () => true);
      } }, contexts, profiles, research, createCore, literature, deferHistoricalWork });
    const horizons = behavior.horizons && createHorizonDialogue({ sdk, projects: project, archive: createHorizonArchive({ dataDir }) });
    registration = await registerMathResearch(sdk, research, project, { horizons });
  }
  await boot();
  async function dispatch(predicate) {
    const row = [...schedules.values()].find(predicate); assert.ok(row, 'expected scheduled action');
    return scope.run({ kind: 'app' }, () => handlers.get(row.handlerKey).run({ kind: 'schedule', scheduleId: row.scheduleId, input: clone(row.payload) }));
  }
  async function create(workerPolicy = { maxRounds: 4, roundDelaySeconds: 0 }, { startGoal } = {}) {
    const queued = good(await tool('math_project', { action: 'create', problem: 'opaque joint problem fixture', ...(workerPolicy ? { workerPolicy } : {}), ...(startGoal !== undefined ? { startGoal } : {}) }));
    await dispatch(row => row.payload?.projectId === queued.projectId); await wait(`task:${queued.taskId}`);
    const status = good(await tool('math_project', { action: 'status', projectId: queued.projectId })); assert.equal(status.state, 'ready');
    const main = hosts.get(status.main.sessionId); assert.ok(main); assert.ok(main.toolNames.includes('math_goal_main'));
    assert.equal(main.toolNames.includes('math_goal'), false);
    good(await tool('math_assign', { task: 'opaque joint assignment, no mathematical computation' }, main.context));
    return { projectId: queued.projectId, main, ctx: main.context };
  }
  async function goal(p) {
    const current = good(await tool('math_goal', { action: 'status', projectId: p.projectId }));
    const started = current.managed ? current : good(await tool('math_goal', { action: 'start', projectId: p.projectId, authorized: true }));
    return { projectId: p.projectId, goalId: started.goalId, generation: started.generation, started };
  }
  return { dataDir, sdk, privateSdk, tools, agents, get research() { return research; }, get project() { return project; }, calls, hosts, origin, tool, create, goal, dispatch, wait, event, emit, gate, close, behavior,
    externalAssistant() {
      const assistant = { ...creator, sessionId: 'another-assistant', path: '/opaque-host/another.jsonl' };
      hosts.set(assistant.sessionId, assistant);
      return hostContext(assistant);
    },
    async restart() { await close(); await boot(); } };
}

function pauseBarrier(t, f, p, point) {
  const entered = deferred(), release = f.gate(); let hit = false;
  const original = point === 'handoff' ? fs.rename : fs.lstat;
  const method = point === 'handoff' ? 'rename' : 'lstat';
  const target = path.join(f.dataDir, 'context/projects', p.projectId, 'workers/worker-1', point === 'workspace' ? 'project-workspace.json' : 'run-ref.json');
  t.mock.method(fs, method, async (...args) => {
    let match = !hit && (point === 'handoff' ? String(args[1]).startsWith(path.join(f.dataDir, 'research/runs') + path.sep) && String(args[1]).endsWith('/run.json') : args[0] === target);
    if (match && point === 'handoff') { const meta = JSON.parse(await fs.readFile(args[0], 'utf8')); match = meta.sessions?.some(row => row.role === 'worker' && row.state === 'creating' && row.sessionId === null); }
    if (match) { hit = true; entered.resolve(); await release.promise; }
    return original(...args);
  }); syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return { entered: deadline(entered.promise, `pause ${point}`), release };
}

const options = { timeout: 60000 };

test('project worker root labels: bound main assignment controls only the next task label, not identity or delivery', options, async t => {
  const f = await fixture(t);
  const setup = good(await f.tool('math_project', { action: 'create', problem: 'Opaque two-worker label fixture',
    workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 } }));
  await f.dispatch(row => row.payload?.projectId === setup.projectId);
  assert.equal((await f.wait(`task:${setup.taskId}`)).status, 'completed');
  const { projectId, main } = good(await f.tool('math_project', { action: 'status', projectId: setup.projectId }));
  good(await f.tool('math_legacy_workers', { action: 'configure_workers', projectId, workers: 2 }));
  const bound = f.hosts.get(main.sessionId);
  assert.ok(bound?.toolNames.includes('math_assign'));
  const inputs = [], create = f.sdk.tasks.create;
  f.sdk.tasks.create = async input => { inputs.push(clone(input)); return create(input); };
  const assign = (workerId, task, title = {}) => f.tool('math_assign', { workerId, task, ...title }, bound.context).then(good);
  const roots = [];
  async function start(workerId, label) {
    const before = f.calls.tasks.length;
    const run = good(await f.tool('math_project_main', { action: 'start', projectId, workerId }, bound.context));
    assert.equal(run.state, 'queued'); assert.equal(run.workerId, workerId);
    assert.equal(f.calls.tasks.length, before + 1);
    const root = f.calls.tasks.at(-1);
    assert.deepEqual(inputs.at(-1), { scope: 'session', callToken: bound.context.callToken, handlerKey: 'math-research-once',
      label, delivery: 'next-step', metadata: { researchRunId: run.runId } });
    assert.deepEqual(root, { scope: 'session', handlerKey: 'math-research-once', delivery: 'next-step', label,
      metadata: { researchRunId: run.runId }, parentSessionId: bound.sessionId, parentSessionPath: bound.path,
      taskId: run.taskId, pluginId: APP, status: 'pending' });
    roots.push(run.taskId);
    return run;
  }
  async function stop(workerId, run) {
    await f.tool('math_project_main', { action: 'stop', projectId, workerId, force: true }, bound.context);
    const current = await f.research.projectWorkerStatus(projectId, run.runId);
    assert.equal(current.state, 'stopped'); assert.equal(current.coordinatorActive, false);
    const root = await f.sdk.tasks.get(run.taskId);
    assert.equal(root.status, 'failed'); assert.equal(root.delivery, 'next-step');
  }
  await assign('worker-1', 'Private one', { displayTitle: '悬链面曲率' });
  await assign('worker-2', 'Private two');
  assert.equal(inputs.length, 0, 'assignment does not create a root');
  const first = await start('worker-1', 'worker-1 · 悬链面曲率');
  const second = await start('worker-2', 'worker-2 · 证明任务');
  await stop('worker-1', first); await stop('worker-2', second);

  await assign('worker-1', 'Private short');
  await stop('worker-1', await start('worker-1', 'worker-1 · 证明任务'));
  await assign('worker-1', 'Private title', { displayTitle: 'Old visible title' });
  await stop('worker-1', await start('worker-1', 'worker-1 · Old visible title'));
  await assign('worker-1', 'Private tiny', { displayTitle: ' \t ' });
  await stop('worker-1', await start('worker-1', 'worker-1 · 证明任务'));
  assert.deepEqual(f.calls.tasks.slice(1).map(row => row.taskId), roots);
  assert.equal(new Set(roots).size, 5);

  const legacy = good(await f.tool('math_research', { action: 'run', problem: 'Opaque legacy label fixture' }));
  const creator = [...f.hosts.values()].find(row => row.path === f.origin.sessionPath);
  assert.deepEqual(inputs.at(-1), { scope: 'session', callToken: f.origin.callToken, handlerKey: 'math-research-once',
    label: 'Math bounded research', delivery: 'next-step', metadata: { researchRunId: legacy.runId } });
  assert.deepEqual(f.calls.tasks.at(-1), { scope: 'session', handlerKey: 'math-research-once', delivery: 'next-step', label: 'Math bounded research',
    metadata: { researchRunId: legacy.runId }, parentSessionId: creator.sessionId, parentSessionPath: creator.path,
    taskId: legacy.taskId, pluginId: APP, status: 'pending' });
  assert.equal(inputs.length, 6); assert.equal(f.calls.tasks.length, 7, 'one setup task and one root per accepted start only');
  assert.deepEqual(f.calls.create.map(row => row.agentId), ['saved-main']);
  assert.deepEqual(f.calls.core, [], 'no worker schedule dispatched and no Python or model needed');
  t.diagnostic(JSON.stringify({ labels: inputs.map(row => row.label), roots: inputs.length, delivery: 'next-step', researchSchedulesDispatched: 0 }));
});

function materialEntries(sessionId, name, request, receipt) {
  return { sessionId, leafId: 'result', entries: [
    { id: 'call', parentId: null, type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'read-id', name, arguments: request }] } },
    { id: 'result', parentId: 'call', type: 'message', message: { role: 'toolResult', toolCallId: 'read-id', toolName: name, ...receipt } },
  ] };
}

test('registered verification_reads follows real Project/Research candidate linkage without any write/Core/lifecycle work', options, async t => {
  const f = await fixture(t, { facts: true }), p = await f.create({ maxRounds: 1, roundTimeoutSeconds: 60, roundDelaySeconds: 0 });
  async function settled(runId) {
    // A Host task receipt precedes pipeline-finally settlement. Use the existing
    // bounded software-fixture wait pattern, never weaken the production fence.
    for (let n = 0; n < 2000; n++) {
      const status = await f.research.projectWorkerStatus(p.projectId, runId);
      if (n === 0) t.diagnostic(JSON.stringify({ fixtureSettlement: runId, coordinatorActive: status.coordinatorActive, finalizing: status.finalizing }));
      if (status.coordinatorActive === false) {
        for (const key of ['cleanupPending', 'runtimeCleanupPending', 'indeterminate', 'finalizing', 'coreTaskCreatePending', 'coreTaskSettlementPending', 'recoveryUnsettled']) assert.equal(status[key], false, key);
        assert.equal(status.candidateSettlement, null); return status;
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('Fixture coordinator did not settle');
  }
  const first = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === first.runId); await f.wait(`task:${first.taskId}`);
  const prior = await settled(first.runId); assert.equal(prior.state, 'finished');
  const predecessor = prior.verifiedFactIds[0]; assert.ok(predecessor);
  const canonicalFile = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts', predecessor + '.md');
  const markdown = await fs.readFile(canonicalFile, 'utf8'); // Fixture construction only, before the observed read-only window.
  f.behavior.facts = false;
  f.behavior.readAlias = 'opaque-material';
  const request = { path: `facts/${predecessor}.md` };
  let receipt;
  f.behavior.verifierTurn = async (session, invoke) => {
    receipt = await invoke('math_material_read', request, session.context);
    assert.equal(good(receipt).content, markdown);
  };
  f.behavior.report = { verification_report: { summary: 'Opaque rejection fixture', critical_errors: [{ location: 'opaque', issue: 'opaque issue' }], gaps: [] }, verdict: 'wrong', repair_hints: 'opaque repair' };
  f.behavior.workerTurn = async (session, invoke) => { if (session.turn === 1) good(await invoke('fact_submit', {
    statement: 'opaque later candidate', proof: 'opaque fixture proof with several distinct tokens', predecessors: [predecessor], glossary_introduces: {},
  }, session.context)); };
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait(`task:${job.taskId}`);
  assert.equal((await settled(job.runId)).state, 'finished');
  const metaFile = path.join(f.dataDir, 'research/runs', job.runId, 'run.json'), projectFile = path.join(f.dataDir, 'research/projects', p.projectId, 'project.json');
  const meta = JSON.parse(await fs.readFile(metaFile)), sub = meta.submissions[0], verifier = meta.sessions.find(row => row.role === 'verifier');
  assert.ok(sub && verifier); assert.notEqual(sub.state, 'accepted');
  const candidateFile = path.join(f.dataDir, sub.candidateFile), before = await Promise.all([metaFile, projectFile, candidateFile].map(file => fs.readFile(file)));
  const counts = Object.fromEntries(['create', 'send', 'abort', 'schedule', 'tasks', 'core'].map(k => [k, f.calls[k].length]));
  let entries = 0;
  f.sdk.sessions.entries = async ref => {
    entries++; assert.deepEqual(ref, { sessionId: verifier.sessionId, scope: 'own' });
    return materialEntries(verifier.sessionId, f.behavior.readAlias, request, receipt);
  };
  const originalOpen = fs.open;
  t.mock.method(fs, 'open', async (file, flags, ...rest) => { assert.equal(flags & 3, 0); assert.equal(file, candidateFile, 'Only derived candidate file may be opened during audit'); return originalOpen(file, flags, ...rest); });
  for (const name of ['writeFile', 'rename', 'mkdir', 'unlink']) t.mock.method(fs, name, () => assert.fail('Audit write: ' + name));
  syncBuiltinESMExports();
  try {
    for (const ctx of [f.origin, p.ctx]) {
      const dto = good(await f.tool('math_project', { action: 'verification_reads', projectId: p.projectId, runId: job.runId, submissionId: sub.submissionId }, ctx));
      assert.equal(dto.coverage, 'complete'); assert.equal(dto.verifierSessionId, verifier.sessionId); assert.equal(dto.predecessors[0].exactMatchCount, 1);
      assert.equal(dto.verdictTiming, 'not-established'); assert.equal(dto.hostMaterializationBounded, false);
      assert.ok(!JSON.stringify(dto).includes(markdown)); assert.ok(!JSON.stringify(dto).includes(f.dataDir));
    }
    assert.equal(entries, 2);
    const worker = [...f.hosts.values()].find(row => row.agentId === 'saved-worker');
    const denied = await f.tool('math_project', { action: 'verification_reads', projectId: p.projectId, runId: job.runId, submissionId: sub.submissionId }, worker.context);
    assert.equal(denied.isError, true); assert.equal(entries, 2);
    for (const [key, count] of Object.entries(counts)) assert.equal(f.calls[key].length, count, key);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.deepEqual(await Promise.all([metaFile, projectFile, candidateFile].map(file => fs.readFile(file))), before);
});
for (const concurrent of [false, true]) test(`joint prepublication GM refusal preserves service lifecycle, concurrent=${concurrent}`, options, async t => {
  let f, p, job, checked = false, followup = false, workerSid, during;
  const held = deferred(), release = deferred();
  f = await fixture(t, {
    async beforeCore(request) {
      if (concurrent && request.operation === 'gm_add' && request.arguments.claim === 'opaque held other mutation') { held.resolve(); await release.promise; }
    },
    async workerTurn(session, tool) {
      if (session.turn !== 1) return;
      workerSid = session.sessionId;
      const metaFile = path.join(f.dataDir, 'research/runs', job.runId, 'run.json');
      let other, retained = [];
      try {
        if (concurrent) {
          other = tool('gm_add', { kind: 'direction', claim: 'opaque held other mutation' }, session.context);
          await deadline(held.promise, 'other mutation admitted');
          retained = JSON.parse(await fs.readFile(metaFile, 'utf8')).pendingMutations;
          assert.equal(retained.length, 1);
        }
        const refused = await tool('gm_add', { kind: 'dead_end', claim: 'opaque eighteenth ' + 'x'.repeat(59982) }, session.context);
        assert.equal(refused.isError, true); assert.equal(refused.details.error.code, 'RESEARCH_RUNTIME_REJECTED');
        const own = f.calls.core.find(c => c.request.operation === 'gm_add' && c.request.arguments.kind === 'dead_end');
        assert.equal(own.envelope.ok, false); assert.equal(own.envelope.error.code, 'size_limit');
        assert.equal(Object.hasOwn(own.envelope.error, 'mutationState'), false);
        const meta = JSON.parse(await fs.readFile(metaFile, 'utf8'));
        assert.equal(meta.indeterminate, false); assert.deepEqual(meta.pendingMutations, retained);
        const receiptNames = await fs.readdir(path.join(f.dataDir, 'research/runs', job.runId, 'mutations'));
        const receipts = await Promise.all(receiptNames.map(async name => {
          try { return JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/runs', job.runId, 'mutations', name, 'receipt.json'), 'utf8')); }
          catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        }));
        const failure = receipts.find(r => r?.ok === false && r.operation === 'gm_add');
        assert.ok(failure); assert.equal(failure.coreError.code, 'size_limit');
        const journal = JSON.parse(await fs.readFile(path.join(f.dataDir, 'context/projects', p.projectId, 'research/control', own.request.requestId + '.json'), 'utf8'));
        assert.equal(journal.state, 'ended'); assert.deepEqual(journal.response, own.envelope);
        during = { rawEnvelope: own.envelope, indeterminate: meta.indeterminate, retainedPendingMutations: meta.pendingMutations, failureReceipt: failure, journal };
        good(await tool('fact_search', { query: 'opaque' }, session.context)); followup = true; checked = true;
      } catch (error) { t.diagnostic(error.stack); throw error; }
      finally { release.resolve(); if (other) good(await other); }
    },
  });
  p = await f.create({ maxRounds: 1, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 1 }); await f.goal(p);
  const seed = `import sys,uuid\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nfrom hana_math_engine.research import dispatch\nfor i in range(17):\n r=dispatch(Path(sys.argv[2]),{'schemaVersion':1,'requestId':str(uuid.uuid4()),'operation':'gm_add','context':{'projectId':sys.argv[3],'runId':'run-seed','role':'worker','author':'opaque-fixture'},'arguments':{'kind':'dead_end','claim':'opaque'+'x'*59994}})\n assert r['ok'],r\n`;
  await execute(process.env.PYTHON312 || 'python3.12', ['-I', '-S', '-B', '-c', seed, path.join(repo, 'engine/src'), f.dataDir, p.projectId], { cwd: repo, timeout: 15000, maxBuffer: 2 << 20 });
  const gmFile = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/global_memory/dead_end.jsonl'), before = await fs.readFile(gmFile);
  job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait(`task:${job.taskId}`);
  const status = await f.research.projectWorkerStatus(p.projectId, job.runId), meta = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/runs', job.runId, 'run.json'), 'utf8'));
  assert.equal(checked, true); assert.equal(followup, true); assert.equal(status.state, 'finished');
  assert.equal(status.indeterminate, false); assert.equal(status.cleanupPending, false); assert.equal(status.candidateSettlement, null);
  assert.deepEqual(meta.pendingMutations, []); assert.deepEqual(await fs.readFile(gmFile), before);
  assert.equal(f.calls.create.filter(c => c.agentId === 'saved-worker').length, 1);
  assert.ok(f.calls.tools.filter(c => c.name === 'gm_add' || c.name === 'fact_search').every(c => c.sessionPath === `/opaque-host/${workerSid}.jsonl`));
  t.diagnostic(JSON.stringify({ scope: 'fake Host/model; real ResearchService/Runtime/Python', concurrent, during, final: { state: status.state, indeterminate: status.indeterminate, cleanupPending: status.cleanupPending, pendingMutations: meta.pendingMutations }, workerSid, followup }));
});

test('joint prepublication non-GM refusal retains candidate fence and verifier report', options, async t => {
  const f = await fixture(t, { facts: true, snapshotOverflow: true });
  const p = await f.create({ maxRounds: 1, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 1 }); await f.goal(p);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait(`task:${job.taskId}`);
  const status = await f.research.projectWorkerStatus(p.projectId, job.runId), meta = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/runs', job.runId, 'run.json'), 'utf8'));
  const call = f.calls.core.find(c => c.request.operation === 'fact_submit');
  assert.equal(call.envelope.ok, false); assert.equal(call.envelope.error.code, 'size_limit');
  assert.equal(Object.hasOwn(call.envelope.error, 'mutationState'), false); assert.equal(Object.hasOwn(call.envelope, 'result'), false);
  assert.equal(status.state, 'failed'); assert.equal(status.candidateSettlement.pending, true); assert.equal(status.indeterminate, true);
  assert.deepEqual(status.verifiedFactIds, []); assert.deepEqual(meta.pendingMutations, []);
  assert.notEqual(status.submissions[0].state, 'accepted'); assert.notEqual(status.submissions[0].state, 'not-recorded');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dataDir, meta.submissions[0].reportFile), 'utf8')), REPORT);
  const facts = await fs.readdir(path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  assert.deepEqual(facts, []); assert.equal(f.calls.core.filter(c => c.request.operation === 'fact_submit').length, 1);
  t.diagnostic(JSON.stringify({ scope: 'fake Host/model; real service/Runtime/Core with private snapshot overflow injection', envelope: call.envelope, state: status.state, candidateSettlement: status.candidateSettlement, indeterminate: status.indeterminate, pendingMutations: meta.pendingMutations, verifiedFactIds: status.verifiedFactIds, reportVerdict: REPORT.verdict }));
});
for (const [stage, report] of [['fact_submit', REPORT], ['fact_get', REPORT], ['fact_submit', {
  verification_report: { summary: 'opaque rejection', critical_errors: [{ location: 'opaque', issue: 'opaque' }], gaps: [] }, verdict: 'wrong', repair_hints: 'opaque repair',
}]]) test(`joint real flock ${stage}/${report.verdict} settles without verifier or submission replay`, options, async t => {
  const f = await fixture(t, { facts: true, busyOperation: stage, report });
  const p = await f.create({ maxRounds: 1, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 1 }); await f.goal(p);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait(`task:${job.taskId}`);
  const status = await f.research.projectWorkerStatus(p.projectId, job.runId);
  assert.equal(status.candidateSettlement, null); assert.equal(status.indeterminate, false);
  assert.equal(f.calls.create.filter(call => call.agentId === 'saved-verifier').length, 1);
  // A confirmed-busy fact_submit never mutated Core, so it is retried once; the verifier is never replayed.
  assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_submit').length, stage === 'fact_submit' ? 2 : 1);
  const busy = f.calls.core.find(call => call.request.operation === stage && call.envelope.ok === false);
  assert.equal(busy.envelope.error.code, 'busy'); assert.equal(busy.envelope.requestId, busy.request.requestId);
  assert.equal(status.state, 'finished');
  if (report.verdict === 'wrong') {
    assert.equal(status.submissions[0].state, 'rejected'); assert.deepEqual(status.verifiedFactIds, []);
    assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_get').length, 0);
  } else {
    assert.equal(status.verifiedFactIds.length, 1); assert.equal(status.submissions[0].state, 'accepted');
    assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_get').length, stage === 'fact_get' ? 2 : 1);
  }
});

test('joint actual Core prepare lock busy allows one explicit same-worker retry and no automatic replay', options, async t => {
  let f, checked = false, workerSid;
  f = await fixture(t, { prepareBusyOnce: true, async workerTurn(session, tool) {
    if (session.workerIndex !== 1 || session.turn !== 1) return;
    workerSid = session.sessionId;
    const candidate = { statement: 'opaque software lock fixture statement', proof: 'opaque software fixture payload with several distinct tokens only', predecessors: [], glossary_introduces: {} };
    const refused = await tool('fact_submit', candidate, session.context);
    assert.equal(refused.isError, true); assert.equal(refused.details.error.code, 'SUBMISSION_CORE_BUSY');
    assert.equal(refused.details.error.runtime.operation, 'prepare_submission'); assert.equal(refused.details.error.runtime.phase, 'result');
    assert.equal(refused.details.error.runtime.startOutcome, 'acknowledged'); assert.equal(refused.details.error.runtime.processTerminalConfirmed, true);
    assert.equal(refused.details.error.runtime.indeterminate, false); assert.equal(refused.details.error.runtime.cleanup.confirmed, true);
    assert.doesNotMatch(JSON.stringify(refused), /coreError|callToken|\/opaque-host\/|project is busy/);
    assert.match(refused.details.error.message, /No automatic replay/);
    assert.equal(f.calls.core.filter(call => call.request.operation === 'prepare_submission').length, 1);
    assert.equal(f.calls.core.some(call => call.request.operation === 'fact_submit'), false);
    assert.equal(good(await tool('fact_submit', candidate, session.context)).pending, true); checked = true;
  } });
  const p = await f.create({ maxRounds: 1, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 5 }); await f.goal(p);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait(`task:${job.taskId}`);
  const status = await f.research.projectWorkerStatus(p.projectId, job.runId);
  assert.equal(checked, true); assert.equal(status.state, 'finished'); assert.equal(status.verifiedFactIds.length, 1);
  assert.deepEqual(status.submissionDiagnostics.attempts.map(attempt => attempt.outcome), ['prepare-error', 'registered']);
  for (const attempt of status.submissionDiagnostics.attempts) { assert.equal(attempt.round, 1); assert.equal(attempt.workerSessionId, workerSid); }
  const preparations = f.calls.core.filter(call => call.request.operation === 'prepare_submission'); assert.equal(preparations.length, 2);
  assert.equal(preparations[0].envelope.ok, false); assert.equal(preparations[0].envelope.error.code, 'busy');
  assert.equal(preparations[0].envelope.requestId, preparations[0].request.requestId);
  assert.equal(f.calls.core.filter(call => call.request.operation === 'fact_submit').length, 1);
});

test('research mode: creator switches a waiting Main without replacing it or interrupting a worker', options, async t => {
  const f = await fixture(t);
  const p = await f.create(), g = await f.goal(p);
  const { projectId, ctx } = p;
  const identity = { projectId, goalId: g.goalId, generation: g.generation };
  const setMode = researchMode => ({ action: 'set_research_mode', projectId, researchMode });
  assert.equal(good(await f.tool('math_project_main', { action: 'status', projectId }, ctx)).researchMode, 'default');
  assert.equal((await f.tool('math_project_main', setMode('focused'), ctx)).isError, true);
  assert.equal((await f.tool('math_project', setMode('focused'), ctx)).isError, true);
  assert.equal(good(await f.tool('math_project', { action: 'status', projectId })).researchMode, 'default');
  good(await f.tool('math_goal_main', { action: 'acknowledge', ...identity,
    controlAt: g.started.due.control.at, auditAt: g.started.due.audit.at }, ctx));
  f.behavior.holdWorker = f.gate();
  const job = good(await f.tool('math_project_main', { action: 'start', projectId }, ctx));
  await f.dispatch(row => row.payload?.runId === job.runId);
  const worker = await f.wait('worker-send');
  good(await f.tool('math_goal_main', { action: 'wait', ...identity }, ctx));
  const next = p.main.turn + 1;
  good(await f.tool('math_project', setMode('focused')));
  const wake = await f.wait(`main-send:${next}`);
  assert.equal(wake.sessionId, p.main.sessionId);
  assert.match(wake.text, /focused/i);
  assert.match(wake.text, /fact_frontier/);
  assert.equal(worker.streaming, true);
  assert.deepEqual(f.calls.abort, []);
  assert.equal(good(await f.tool('math_project_main', { action: 'status', projectId }, ctx)).researchMode, 'focused');
  assert.equal(good(await f.tool('math_goal', { action: 'status', projectId })).generation, identity.generation);
  f.behavior.holdWorker.resolve();
  await f.wait(`task:${job.taskId}`);
});

test('joint Goal registered start/ack/wait/continue -> four real worker rounds -> canonical completion', options, async t => {
  const f = await fixture(t, { facts: true }), p = await f.create(), g = await f.goal(p);
  const identity = { projectId: p.projectId, goalId: g.goalId, generation: g.generation };
  assert.doesNotMatch(f.calls.send[0].text, /thinkingLevel|subagent_reply|explorer-model/);
  const beforeGuard = f.calls.tools.length;
  await assert.rejects(f.tool('math_goal', { action: 'status', projectId: p.projectId }, p.ctx),
    { code: 'ERR_ASSERTION', message: 'main Goal tool must be selected by the Host fixture' });
  assert.equal(f.calls.tools.length, beforeGuard, 'unselected Goal tool must not enter its registered implementation');
  const refused = await f.tool('math_goal_main', { action: 'wait', ...identity }, p.ctx);
  assert.equal(refused.isError, true); assert.equal(refused.details.error.code, 'MAIN_CONTROL_DUE_UNACKNOWLEDGED');
  assert.deepEqual(refused.details.error.pendingReview, { ...identity, controlAt: g.started.due.control.at, auditAt: g.started.due.audit.at });
  assert.match(refused.details.error.message, /substantive.*acknowledge/);
  const ack = good(await f.tool('math_goal_main', { action: 'acknowledge', ...identity, controlAt: g.started.due.control.at, auditAt: g.started.due.audit.at }, p.ctx));
  assert.equal(ack.due.control, null); assert.equal(ack.due.audit, null);
  assert.equal(good(await f.tool('math_goal_main', { action: 'wait', ...identity }, p.ctx)).waiting, true);
  assert.equal(good(await f.tool('math_goal_main', { action: 'continue_work', ...identity }, p.ctx)).waiting, false);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId, timeoutSeconds: 60 }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait(`task:${job.taskId}`);
  const worker = await f.research.projectWorkerStatus(p.projectId, job.runId);
  const status = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx));
  assert.equal(worker.state, 'finished', JSON.stringify(worker)); assert.equal(worker.round, 4);
  assert.deepEqual(status.worker.status.executionPolicy, worker.executionPolicy);
  assert.deepEqual(status.worker.status.submissionDiagnostics, worker.submissionDiagnostics);
  assert.equal(status.worker.status.submissionDiagnostics.attempts.at(-1).round, 4);
  assert.equal(worker.verifiedFactIds.length, 4);
  assert.equal(f.calls.create.filter(row => row.agentId === 'saved-worker').length, 4);
  assert.equal(f.calls.core.filter(row => row.request.operation === 'fact_submit' && row.envelope.result?.accepted).length, 4);
  const before = f.calls.core.length;
  const complete = good(await f.tool('math_goal_main', { action: 'complete', ...identity, factIds: worker.verifiedFactIds }, p.ctx));
  assert.equal(complete.state, 'completed'); assert.deepEqual(complete.completion.factIds, worker.verifiedFactIds);
  assert.equal(complete.workerStop.state, 'requested');
  const reads = f.calls.core.slice(before); assert.equal(reads.length, 4);
  assert.ok(reads.every(row => row.request.operation === 'fact_get' && row.request.context.role === 'main' && row.envelope.ok));
  assert.equal(f.calls.abort.includes(p.main.sessionId), false);
});

for (const point of ['workspace', 'ref', 'handoff']) test(`joint Goal pause at real ${point} boundary prevents worker model send`, options, async t => {
  const f = await fixture(t), p = await f.create(); await f.goal(p);
  const barrier = pauseBarrier(t, f, p, point);
  const starting = f.tool('math_project_main', { action: 'start', projectId: p.projectId }, p.ctx);
  let queued;
  if (point === 'handoff') { queued = good(await starting); await f.dispatch(row => row.payload?.runId === queued.runId); }
  await barrier.entered;
  const schedules = f.calls.schedule.length;
  assert.equal(good(await f.tool('math_goal', { action: 'pause', projectId: p.projectId })).state, 'paused');
  barrier.release.resolve(); const reply = await starting;
  if (point === 'handoff') await f.wait(`task:${queued.taskId}`);
  else { assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'MAIN_CONTROL_WORK_DENIED'); }
  const status = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx));
  assert.equal(status.worker.status.state, 'failed'); assert.equal(status.worker.status.error.code, 'MAIN_CONTROL_WORK_DENIED');
  assert.equal(f.calls.create.filter(row => row.agentId === 'saved-worker').length, 0);
  assert.equal(f.calls.send.filter(row => f.hosts.get(row.sessionId).agentId === 'saved-worker').length, 0);
  assert.equal(f.calls.schedule.length, schedules);
});

for (const force of [false, true]) test(`joint Goal issued helper work survives pause; stop force=${force} reports actual worker cleanup`, options, async t => {
  const f = await fixture(t), init = f.gate(), turn = f.gate(); f.behavior.holdWorkerCreate = init; f.behavior.holdWorker = turn;
  const p = await f.create({ roundDelaySeconds: 0 }); await f.goal(p);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait('worker-create');
  good(await f.tool('math_goal', { action: 'pause', projectId: p.projectId })); init.resolve();
  const active = await f.wait('worker-send'); assert.equal(active.agentId, 'saved-worker');
  const stopped = good(await deadline(f.tool('math_goal', { action: 'stop', projectId: p.projectId, force }), 'Goal stop response', 5000));
  assert.equal(stopped.state, 'stopped'); assert.equal(stopped.workerStop.state, 'requested');
  const beforeRelease = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx)).worker.status;
  if (!force) { assert.equal(beforeRelease.state, 'running'); assert.equal(beforeRelease.stopping, true); assert.equal(stopped.workerStop.cleanupPending, true); assert.equal(f.calls.abort.length, 0); }
  else { assert.equal(beforeRelease.state, 'stopped'); assert.ok(f.calls.abort.includes(active.sessionId)); }
  turn.resolve(); await f.wait(`task:${job.taskId}`);
  const final = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx)).worker.status;
  assert.equal(final.state, 'stopped'); assert.equal(final.cleanupPending, false); assert.equal(final.indeterminate, false);
  assert.equal(f.calls.create.filter(row => row.agentId === 'saved-worker').length, 1);
});

for (const restart of [false, true]) test(`Main can resume after stopping a Worker during verification without operator repair, restart=${restart}`, options, async t => {
  const f = await fixture(t, { facts: true, deferHistoricalWork: true });
  const p = await f.create({ maxRounds: 1, roundDelaySeconds: 0 }), { projectId } = p;
  await f.goal(p);
  const turn = f.behavior.holdVerifier = f.gate(), settled = deferred();
  f.research.subscribeProjectWorkerSettlement(settled.resolve);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId);
  const verifier = await f.wait('verifier-send');
  const stopped = good(await f.tool('math_goal_main', { action: 'stop', projectId, force: true }, p.ctx));
  turn.resolve();
  assert.equal(stopped.state, 'stopped');
  assert.ok(f.calls.abort.includes(verifier.sessionId));
  assert.equal(await deadline(settled.promise, 'Worker settlement'), projectId);
  if (restart) await f.restart();
  const resumed = good(await f.tool('math_goal_main', { action: 'resume', projectId }, p.ctx));
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.workerStopReconciliation.state, 'settled');
  assert.equal(f.calls.core.some(c => c.request.operation === 'fact_submit'), false);
});

test('joint Goal force stop never clears real-runtime unknown mutation evidence', options, async t => {
  const f = await fixture(t, { facts: true, unknownWrite: true }), p = await f.create(); await f.goal(p);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId); await f.wait('unknown-write'); await f.wait(`task:${job.taskId}`);
  const file = path.join(f.dataDir, 'research/runs', job.runId, 'run.json');
  const before = JSON.parse(await fs.readFile(file, 'utf8')); assert.equal(before.pendingMutations.length, 1);
  const stop = good(await f.tool('math_goal', { action: 'stop', projectId: p.projectId, force: true }));
  assert.equal(stop.workerStop.cleanupPending, true);
  const state = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx)).worker.status;
  assert.equal(state.indeterminate, true); assert.equal(state.runtimeCleanupPending, true);
  const after = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(after.pendingMutations, before.pendingMutations); assert.equal(after.indeterminate, true);
  assert.equal(f.calls.create.filter(row => row.agentId === 'saved-worker').length, 1);
});

test('joint Goal absence leaves Goal unmanaged; omitted policy uses Danus research rounds', options, async t => {
  const f = await fixture(t), p = await f.create(null, { startGoal: false });
  assert.equal(good(await f.tool('math_goal', { action: 'status', projectId: p.projectId })).managed, false);
  const status = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx));
  assert.equal(status.workerBridge, 'configured-research-rounds');
  assert.deepEqual(status.workerPolicy, { maxRounds: 0, roundTimeoutSeconds: 14400, roundDelaySeconds: 5, maxConsecutiveFailures: 5 });
  assert.equal(good(await f.tool('math_goal', { action: 'status', projectId: p.projectId })).managed, false);
});

test('prepared tool-selection recovery does not poison Round 1 settlement or block Round 2', options, async t => {
  const f = await fixture(t, { facts: true });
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
  const p = await f.create({ maxRounds: 2, roundDelaySeconds: 0 });
  await f.goal(p);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId: p.projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId);
  await f.wait(`task:${job.taskId}`);
  const status = good(await f.tool('math_project', { action: 'status', projectId: p.projectId }, p.ctx)).worker.status;
  assert.equal(status.state, 'finished');
  assert.equal(status.round, 2);
  assert.equal(status.error, null);
  assert.deepEqual(status.cleanupErrors, []);
  assert.deepEqual(status.lastRoundOutcome, { round: 2, code: 0 });
  assert.equal(status.verifiedFactIds.length, 2);
  assert.ok(failedOnce.size >= 4); // 2 worker sessions + 2 verifier sessions all recovered cleanly
  const factSubmitCalls = f.calls.core.filter(c => c.request.operation === 'fact_submit');
  assert.equal(factSubmitCalls.length, 2);
  assert.ok(factSubmitCalls.every(c => c.request.context.author === 'worker-1' && c.request.context.workerId === 'worker-1'));
});

async function pausedHorizon(t, outcome) {
  const f = await fixture(t, { facts: true, deferHistoricalWork: true, horizons: true });
  const p = await f.create({ maxRounds: 2, roundDelaySeconds: 0 }), { projectId, goalId } = await f.goal(p);
  const worker = f.behavior.holdWorker = f.gate(), verifier = f.behavior.holdVerifier = f.gate();
  const settled = deferred();
  f.research.subscribeProjectWorkerSettlement(settled.resolve);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId);
  await f.wait('worker-send');
  assert.equal(good(await f.tool('math_goal', { action: 'pause', projectId })).state, 'paused');
  assert.equal(f.calls.tools.some(c => c.name === 'fact_submit'), false);
  worker.resolve();
  await f.wait('verifier-send');
  const status = () => f.research.projectWorkerStatus(projectId, job.runId);
  assert.deepEqual((await status()).submissions.map(s => s.state), ['verifying']);

  const archive = createHorizonArchive({ dataDir: f.dataDir });
  const nominate = () => f.tool('math_project_main', { action: 'horizons_nominate', projectId,
    body: 'A follow-up question from the paused round', idempotencyKey: 'paused-round' }, p.ctx);
  let nominationId;
  if (outcome === 'Pending') {
    ({ nominationId } = good(await nominate()));
    const record = await archive.read({ role: 'user' }, { action: 'get', nominationId });
    assert.equal(record.status, 'Pending');
    assert.equal(record.originProjectId, projectId);
    assert.equal(record.originGoalId, goalId);
  } else {
    const open = fs.open, dir = path.join(f.dataDir, 'horizons');
    let failures = 0;
    t.mock.method(fs, 'open', async (file, flags, ...args) => {
      if (flags === 'wx' && path.dirname(file) === dir) {
        failures++;
        throw Object.assign(new Error('fixture archive write failed'), { code: 'ENOSPC' });
      }
      return open(file, flags, ...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const failed = await nominate();
    assert.equal(failures, 1);
    assert.equal(failed.isError, true);
    assert.equal(failed.details.error.code, 'HORIZONS_NOMINATION_UNCONFIRMED');
  }

  const inspect = () => f.project.reconcileRuns({ projectId, mode: 'inspect' }, f.origin);
  assert.equal((await inspect()).allSettled, false);
  assert.equal(good(await f.tool('math_goal', { action: 'status', projectId })).state, 'paused');
  // Release verification and let the real handoff settle before unbinding the
  // synthetic sessions. Disposal is not a substitute for Worker completion.
  async function finish() {
    f.behavior.workerTurn = async (session, invoke) => {
      assert.equal(session.turn, 2);
      const { verifiedFactIds } = await status();
      assert.equal(verifiedFactIds.length, 1);
      const receipt = good(await invoke('math_worker_handoff', { status: 'completed', summary: 'Verified fixture result', fact_ids: verifiedFactIds }, session.context));
      assert.equal(receipt.handoffRecorded, true);
    };
    verifier.resolve();
    assert.equal(await deadline(settled.promise, 'Worker settlement'), projectId);
  }
  return { f, projectId, finish, inspect, status, archive, nominationId };
}

test('Horizons: resuming the live Main clock does not settle a verifying Worker or promote a Pending nomination', options, async t => {
  const { f, projectId, status, inspect, archive, nominationId, finish } = await pausedHorizon(t, 'Pending');
  assert.equal(good(await f.tool('math_goal', { action: 'resume', projectId })).state, 'active');
  const run = await status();
  assert.equal(run.phase, 'verifying');
  assert.equal(run.submissions[0].state, 'verifying');
  assert.deepEqual(run.verifiedFactIds, []);
  assert.equal((await inspect()).allSettled, false);
  assert.equal((await archive.read({ role: 'user' }, { action: 'get', nominationId })).status, 'Pending');
  await finish();
  assert.equal((await inspect()).allSettled, true);
});

for (const outcome of ['Pending', 'write failure']) test(`Horizons: paused Worker settlement and Goal recovery do not wait on nomination (${outcome})`, options, async t => {
  const { f, projectId, finish, inspect, status, archive, nominationId } = await pausedHorizon(t, outcome);
  await finish();
  const run = await status();
  assert.equal(run.state, 'finished');
  assert.equal(run.verifiedFactIds.length, 1);
  assert.equal(run.submissions[0].state, 'accepted');
  assert.equal(run.submissions[0].factId, run.verifiedFactIds[0]);
  assert.equal(run.handoff.status, 'completed');
  assert.deepEqual(run.handoff.factIds, run.verifiedFactIds);
  assert.equal((await inspect()).allSettled, true);
  assert.equal(good(await f.tool('math_goal', { action: 'status', projectId })).state, 'paused');
  await f.restart();
  assert.equal(good(await f.tool('math_goal', { action: 'resume', projectId })).state, 'active');
  assert.deepEqual(f.calls.abort, []);
  const { items } = await archive.read({ role: 'user' }, { action: 'search', kind: 'nomination' });
  assert.deepEqual(items.map(row => [row.nominationId, row.status]), outcome === 'Pending' ? [[nominationId, 'Pending']] : []);
});

for (const actor of ['creator', 'main']) test(`Worker and Verifier settle on completion; a paused Goal resumes after restart without manual cleanup (${actor})`, options, async t => {
  const f = await fixture(t, { facts: true, deferHistoricalWork: true });
  const p = await f.create({ maxRounds: 1, roundDelaySeconds: 0 });
  const { projectId } = p;
  await f.goal(p);
  const turn = f.behavior.holdWorker = f.gate();
  const settled = deferred();
  f.research.subscribeProjectWorkerSettlement(settled.resolve);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId);
  await f.wait('worker-send');
  assert.equal(good(await f.tool('math_goal', { action: 'pause', projectId })).state, 'paused');
  const inspect = () => f.project.reconcileRuns({ projectId, mode: 'inspect' }, f.origin);
  assert.equal((await inspect()).allSettled, false);
  turn.resolve();
  assert.equal(await deadline(settled.promise, 'Worker settlement'), projectId);
  assert.equal(good(await f.tool('math_goal', { action: 'status', projectId })).state, 'paused');
  const file = path.join(f.dataDir, 'research/runs', job.runId, 'run.json');
  const run = await f.research.projectWorkerStatus(projectId, job.runId);
  assert.equal(run.state, 'finished');
  assert.equal(run.verifiedFactIds.length, 1);
  const before = await inspect();
  const bytes = await fs.readFile(file, 'utf8');
  const journal = JSON.parse(bytes);
  assert.deepEqual(journal.sessions.map(s => [s.role, s.abortOutcome]), [['worker', 'not-requested'], ['verifier', 'not-requested']]);
  await f.restart();
  const cold = good(await f.tool('math_project_main', { action: 'status', projectId }, p.ctx));
  assert.equal(cold.worker.statusError, undefined);
  assert.equal(cold.worker.start.state, 'settled');
  assert.deepEqual(cold.worker.status.verifiedFactIds, run.verifiedFactIds);
  const nextTurn = p.main.turn + 1;
  const resumed = actor === 'main'
    ? good(await f.tool('math_goal_main', { action: 'resume', projectId }, p.ctx))
    : good(await f.tool('math_goal', { action: 'resume', projectId }));
  assert.equal(resumed.state, 'active');
  if (actor === 'creator') await f.wait(`main-send:${nextTurn}`);
  assert.equal(before.allSettled, true, JSON.stringify(before.runs));
  assert.equal((await inspect()).allSettled, true);
  assert.equal(await fs.readFile(file, 'utf8'), bytes);
  assert.deepEqual(f.calls.abort, []);
  const next = good(await f.tool('math_project_main', { action: 'start', projectId }, p.ctx));
  assert.notEqual(next.runId, job.runId);
});

for (const newMain of [false, true]) test(`a round-boundary stop can resume after restart even when the original stop receipt was pending (newMain=${newMain})`, options, async t => {
  const f = await fixture(t, { deferHistoricalWork: true });
  const p = await f.create({ maxRounds: 2, roundDelaySeconds: 0 });
  const { projectId } = p;
  await f.goal(p);
  const turn = f.behavior.holdWorker = f.gate();
  const settled = deferred();
  f.research.subscribeProjectWorkerSettlement(settled.resolve);
  const job = good(await f.tool('math_project_main', { action: 'start', projectId }, p.ctx));
  await f.dispatch(row => row.payload?.runId === job.runId);
  await f.wait('worker-send');
  const stopped = good(await f.tool('math_goal', { action: 'stop', projectId }));
  assert.equal(stopped.workerStop.cleanupPending, true);
  turn.resolve();
  assert.equal(await deadline(settled.promise, 'Worker settlement'), projectId);
  assert.equal((await f.research.projectWorkerStatus(projectId, job.runId)).state, 'stopped');
  await f.restart();
  const nextTurn = newMain ? 1 : p.main.turn + 1;
  const resumed = good(await f.tool('math_goal', { action: 'resume', projectId, ...(newMain ? { newMain } : {}) }));
  assert.equal(resumed.main.sessionId !== p.main.sessionId, newMain);
  const wake = await f.wait(`main-send:${resumed.main.sessionId}:${nextTurn}`);
  assert.equal(wake.sessionId, resumed.main.sessionId);
  assert.equal(resumed.state, 'active');
  assert.deepEqual(resumed.workerStop, stopped.workerStop);
  assert.deepEqual(resumed.workerStopScope, stopped.workerStopScope);
  assert.equal(resumed.workerStopReconciliation.state, 'settled');
  assert.equal(resumed.workerStopReconciliation.targets[0].runId, job.runId);
  assert.deepEqual(f.calls.abort, []);
});

test('math_goal resume succeeds and syncs Main binding after user switches Main session model in Host', options, async t => {
  const f = await fixture(t);
  const p = await f.create({ maxRounds: 1, roundDelaySeconds: 0 });
  const originalModel = { provider: 'opaque-provider', id: 'saved-main-model' };
  const switchedModel = { provider: 'enterprise-provider', id: 'gpt-6.2-sol' };
  const started = await f.goal(p);
  assert.equal(started.started.state, 'active');
  good(await f.tool('math_goal', { action: 'pause', projectId: p.projectId }));
  // User switches the live Main session model in Hana UI (and old model is even no longer in available catalog).
  const origListModels = f.sdk.models.listAvailable;
  const origContext = f.sdk.sessions.context;
  f.sdk.models.listAvailable = async () => {
    const base = await origListModels();
    return { models: [...base.models.filter(m => m.id !== originalModel.id), switchedModel] };
  };
  f.sdk.sessions.context = async input => {
    const ctx = await origContext(input);
    if (input.sessionId === p.main.sessionId) return { ...ctx, model: { ...switchedModel } };
    return ctx;
  };
  const resumed = good(await f.tool('math_goal', { action: 'resume', projectId: p.projectId }));
  assert.equal(resumed.state, 'active');
  const projectRecord = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', p.projectId, 'project.json'), 'utf8'));
  assert.deepEqual(projectRecord.main.model, switchedModel);
  assert.deepEqual(projectRecord.main.sessionModel, switchedModel);
  // Original creation snapshot remains preserved as historical audit record.
  assert.equal(projectRecord.main.creation.modelProvider, originalModel.provider);
  assert.equal(projectRecord.main.creation.modelId, originalModel.id);
});

async function privateIntegration(t, behavior = {}, workerPolicy = { maxRounds: 1, roundDelaySeconds: 0 }) {
  const f = await fixture(t, { ...behavior, privatePool: true });
  f.sdk.capabilities = { get: async () => ({ capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: 'session' }] }) };
  const pool = createPrivatePool(f.sdk);
  const operator = { actor: 'operator', guard() {} };
  const profiles = {};
  if (behavior.team) assert.deepEqual((await pool.settings()).people, []);
  for (const [romanName, cost] of Object.entries(behavior.team ?? { Iris: 1, Sage: 1 })) profiles[romanName] = await pool.saveProfile({
    expectedRevision: 0, changes: { romanName, displayName: '机密', cost,
      model: { provider: 'opaque-provider', id: 'saved-worker-model' }, instructions: 'Check every equality case in detail.' },
  }, operator);
  const queued = good(await f.tool('math_project', { action: 'create', problem: 'Research the equality case.',
    workerPolicy, researchers: behavior.team ? Object.keys(behavior.team) : ['Iris'], capacity: behavior.capacity ?? 2 }));
  const pid = queued.projectId;
  await f.dispatch(row => row.payload?.projectId === pid);
  const receipt = await f.wait('task:' + queued.taskId);
  assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
  const main = [...f.hosts.values()].find(s => s.agentId === 'saved-main');
  const raw = (args, name = 'math_team_main') => f.tool(name, args, main.context);
  const strict = (args, name = 'math_team_main') => raw(padStrictNullableFields(args, strictifyJsonSchema(f.tools.get(name).parameters)), name);
  const status = async () => good(await strict({ action: 'status' }));
  const command = async (action, data) => {
    const researcher = data?.researcher ?? 'Iris';
    const member = (await status()).researchers.find(row => row.romanName === researcher);
    return good(await strict({ action, researcher, decision: action === 'stop' ? member.stopDecision : member.decision, ...data }));
  };
  const dispatch = async () => {
    const root = f.calls.tasks.findLast(a => a.scope === 'session' && a.metadata?.researchRunId);
    assert.ok(root, JSON.stringify(await status()));
    await f.dispatch(row => row.payload?.runId === root.metadata.researchRunId);
    return f.wait('task:' + root.taskId);
  };
  return { ...f, pool, profiles, main, pid, raw, strict, status, command, dispatch, dispatchSchedule: f.dispatch, operator };
}

test('J01 D22 D44 Four points cover the original attempts through guidance, reassignment, review and targeted stops', options, async t => {
  const team = { Talent: 3, Iris: 1, Rowan: 1, Sage: 1 };
  const statement = 'For every real $x$, $x^2\\ge 0$.';
  const holdVerifier = deferred();
  const h = await privateIntegration(t, { team, capacity: 4, holdVerifier, workerTurn: async (session, tool) => {
    const researcher = h.privateSdk.configs.get(session.agentId).agent.latinName;
    const text = h.calls.send.findLast(row => row.sessionId === session.sessionId).text;
    if (researcher === 'Rowan') {
      if (text.includes('Original route.')) {
        h.event('Rowan starts').resolve(session);
        return releaseOriginal.promise;
      }
      assert.ok(text.includes('Work on the zero case.'));
      h.event('Rowan changes direction').resolve(session);
      return releaseRowan.promise;
    }
    if (researcher === 'Talent') {
      assert.ok(text.includes('Find the sharp bound.'));
      h.event('Talent starts the fresh assignment').resolve(session);
      return releaseTalent.promise;
    }
    assert.equal(researcher, 'Iris');
    if (session.turn === 1) {
      h.event('Iris starts').resolve(session);
      return releaseIris.promise;
    }
    assert.equal(session.turn, 2);
    assert.ok(text.includes('Check the signs.'));
    const request = good(await tool('fact_submit', { statement, proof: 'Factors of the same sign have a nonnegative product.' }, session.context));
    assert.equal(request.pending, true);
  } });
  const releaseIris = h.gate(), releaseOriginal = h.gate(), releaseRowan = h.gate(), releaseTalent = h.gate();
  const roots = () => h.calls.tasks.filter(task => task.scope === 'session' && task.metadata?.researchRunId);
  const state = async remaining => {
    const current = await h.status();
    assert.deepEqual([current.remaining, current.capacity], [remaining, 4]);
    return Object.fromEntries(current.researchers.map(row => [row.romanName, row]));
  };
  const start = async (researcher, task, remaining) => {
    const receipt = await h.command('spawn', { researcher, task });
    assert.equal(receipt.state, 'accepted');
    assert.deepEqual([receipt.remaining, receipt.capacity], [remaining, 4]);
    assert.ok(receipt.message.includes(`${remaining} / 4`));
    return { job: h.dispatch() };
  };
  try {
    const goal = good(await h.strict({ action: 'status' }, 'math_team_goal'));
    good(await h.strict({ action: 'acknowledge', goalId: goal.goalId, generation: goal.generation,
      controlAt: goal.due.control.at, auditAt: goal.due.audit.at }, 'math_team_goal'));
    const roster = await state(4);
    assert.deepEqual(Object.fromEntries(Object.values(roster).map(({ romanName, cost }) => [romanName, cost])), team);
    const { job: iris } = await start('Iris', 'Establish non-negativity.', 3);
    const irisSession = await h.wait('Iris starts');
    const { job: rowan } = await start('Rowan', 'Original route.', 2);
    const original = await h.wait('Rowan starts');
    const initial = await state(2);
    assert.equal(initial.Iris.status, 'started');
    assert.equal(initial.Rowan.status, 'started');
    assert.equal((await h.command('steer', { guidance: 'Check the signs.' })).state, 'accepted');
    assert.equal((await h.command('steer', { researcher: 'Rowan', reassign: true, task: 'Work on the zero case.' })).state, 'pending');
    releaseOriginal.resolve();
    const next = await h.wait('Rowan changes direction');
    assert.equal(next.agentId, original.agentId);
    assert.notEqual(next.sessionId, original.sessionId);
    const current = await state(2);
    assert.deepEqual([current.Iris.version, current.Rowan.version], [1, 2]);
    const old = { action: 'spawn', researcher: 'Talent', task: 'Old alternate proof.', decision: current.Talent.decision };
    const refused = (await h.strict(old)).details;
    assert.deepEqual([refused.state, refused.cost, refused.remaining, refused.capacity], ['refused', 3, 2, 4]);
    assert.equal(roots().length, 2);
    releaseIris.resolve();
    await h.wait('verifier-send');
    assert.equal((await state(2)).Iris.status, 'verifying');
    holdVerifier.resolve();
    assert.equal((await iris).status, 'completed');
    await t.waitFor(() => state(3));
    assert.equal(irisSession.turn, 2);
    const { outstanding } = await h.status();
    assert.equal(outstanding.length, 1);
    assert.match(outstanding[0].factId, /^[a-f0-9]{16}$/);
    assert.equal((await h.wait('main-send:2')).text, 'Verified Fact ' + outstanding[0].factId + '\n' + statement);
    assert.deepEqual((await h.strict(old)).details, { ...refused, replayed: true });
    assert.equal(roots().length, 2);
    const { job: talent } = await start('Talent', 'Find the sharp bound.', 0);
    await h.wait('Talent starts the fresh assignment');
    const stop = { action: 'stop', researcher: 'Rowan', decision: (await state(0)).Rowan.stopDecision };
    const stopped = good(await h.strict(stop));
    assert.equal(stopped.state, 'stop-requested');
    assert.deepEqual(stopped.pending, [{ researcher: 'Rowan', state: 'delivered' }]);
    assert.equal((await state(0)).Talent.status, 'started');
    releaseRowan.resolve();
    await rowan;
    await t.waitFor(async () => assert.equal((await state(1)).Talent.status, 'started'));
    const rowanDone = good(await h.strict(stop));
    assert.deepEqual([rowanDone.state, rowanDone.settled, rowanDone.remaining, rowanDone.capacity], ['settled', ['Rowan'], 1, 4]);
    const stopAll = { action: 'stop', all: true, decision: (await h.status()).stopAllDecision };
    const all = good(await h.strict(stopAll));
    assert.deepEqual(all.pending, [{ researcher: 'Talent', state: 'delivered' }]);
    releaseTalent.resolve();
    await talent;
    await t.waitFor(() => state(4));
    const talentDone = good(await h.strict(stopAll));
    assert.deepEqual([talentDone.state, talentDone.settled, talentDone.remaining, talentDone.capacity], ['settled', ['Talent'], 4, 4]);
    assert.equal(h.main.turn, 2);
    assert.equal(good(await h.strict({ action: 'status' }, 'math_team_goal')).state, 'active');
    assert.equal(roots().length, 3);
  } finally { holdVerifier.resolve(); }
});

test('Director saves a private researcher before project creation and can check the name after restart', options, async t => {
  const f = await fixture(t, { privatePool: true });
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
  const pool = createPrivatePool(f.sdk);
  const operator = { actor: 'operator', guard() {}, async recheck() {} };
  const grant = { projectId: 'root', researchers: ['Iris'], capacity: 4, expectedRevision: 0 };
  await pool.authorize(grant, operator);
  await pool.authorize({ ...grant, projectId: 'child' }, { ...operator, parentProjectId: 'root' });
  assert.equal(good(await call(update)).updated, true);
  assert.deepEqual((await pool.settings()).people[0], { ...people[0], revision: 2, cost: 3 });
  assert.equal((await pool.roster('child')).researchers[0].cost, 3);
  assert.equal((await call(update)).details.error.code, 'POOL_CONFLICT');
  assert.equal((await call({ ...retire, expectedRevision: 1 })).details.error.code, 'POOL_CONFLICT');
  await pool.transaction(async ({ index, commit }) => {
    index.reservations.run = { id: 'run', cost: 3, version: 1, person: people[0].profileId, projectId: 'child', root: 'root' };
    await commit();
  });
  assert.equal((await call(retire)).details.error.code, 'POOL_PROFILE_BUSY');
  assert.equal((await pool.roster('root')).remaining, 1);
  await pool.transaction(async ({ index, commit }) => { delete index.reservations.run; await commit(); });
  assert.equal(good(await call(retire)).retired, true);
  await f.restart();
  assert.deepEqual(good(await call(check)), { found: true, retired: true, romanName: 'Iris', revision: 3, cost: 3 });
  assert.deepEqual((await pool.settings()).people, [people[1]]);
  for (const projectId of ['root', 'child']) {
    assert.deepEqual(await pool.roster(projectId), { revision: 3, capacity: 4, remaining: 4, researchers: [] });
  }
  assert.equal((await call({ ...update, expectedRevision: 3 })).details.error.code, 'POOL_PROFILE_RETIRED');
  assert.equal((await call(create)).details.error.code, 'POOL_NAME_TAKEN');
  await assert.rejects(pool.authorize({ ...grant, expectedRevision: 3 }, operator), { code: 'POOL_NAME_UNAVAILABLE' });
  assert.equal(f.calls.tasks.length, 0);
  assert.equal(f.privateSdk.created.length, 0);
});

test('Director can distinguish total input and merged profile limits without losing the last revision', options, async t => {
  const f = await fixture(t, { privatePool: true });
  const call = args => f.tool('math_researcher', { romanName: 'Iris', ...args });
  const model = { provider: 'opaque-provider', id: 'saved-worker-model' };
  const long = 'X' + '"'.repeat(255 * 1024);
  const big = { displayName: long, description: long, instructions: 'X'.repeat(128 * 1024) };
  const input = (await call({ action: 'create', model, ...big })).details.error;
  assert.equal(input.code, 'RESEARCH_TOOL_INPUT_LIMIT');
  assert.equal(input.category, 'invalid_input');
  assert.match(input.message, /shorten/i);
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
  assert.match(saved.message, /No profile was saved/);
  assert.equal(good(await call({ action: 'check' })).revision, 3);
});

test('D11 D41 C08 real registration separates team controls, strict null stop never falls through to all', options, async t => {
  const h = await privateIntegration(t);
  const { tools, main, strict, status, raw, pid } = h;
  assert.deepEqual(tools.get('math_team_main').parameters.properties.action.enum,
    ['status','spawn','steer','stop','doctor','result','horizons_search','horizons_nominate','horizons_reviews','horizons_reply']);
  assert.deepEqual(tools.get('math_team_goal').parameters.properties.action.enum, ['status','resume','acknowledge','pause','stop','complete']);
  for (const name of ['math_team_main','math_team_goal','math_team_subgoal','math_team_explore']) {
    assert.ok(main.toolNames.includes(name));
    assert.doesNotMatch(JSON.stringify(tools.get(name).parameters), /"workerId"|"workers"|"model"|"thinkingLevel"|worker_models|continue_work/);
  }
  const state = await status();
  assert.doesNotMatch(JSON.stringify(state), /机密|Sage|saved-worker|person-|provider|worker-[1-7]/i);
  const decision = state.researchers[0].decision;
  for (const [call, name, input, hint] of [
    [strict, 'math_team_main', { action: 'spawn', researcher: 'Iris', task: 'Prove P.' }, /status/i],
    [raw, 'math_team_main', { action: 'spawn', researcher: 'Iris', decision }, /task/i],
    [strict, 'math_team_main', { action: 'steer', researcher: 'Iris', decision }, /guidance/i],
    [strict, 'math_team_subgoal', { action: 'solve', subgoalId: 'sg-demo' }, /math_team_subgoal.*factIds/],
  ]) {
    const { error } = (await call(input, name)).details;
    assert.equal(error.category, 'invalid_input');
    assert.match(error.message, hint);
  }
  for (const extra of [{}, { researcher: 'Sage' }, { researcher: '', all: null }, { researcher: 'Iris', all: true }, { force: true }]) {
    const result = await strict({ action: 'stop', decision, ...extra });
    assert.equal(result.isError, true, JSON.stringify(result.details));
    if (Object.keys(extra).length === 0) assert.equal(result.details.error.category, 'invalid_input');
  }
  for (const [name, args] of [
    ['math_project_main', { action: 'worker_models' }], ['math_team_main', { action: 'start' }], ['math_team_goal', { action: 'wait' }],
    ['math_team_explore', { action: 'spawn', task: 'try', model: { id: 'other', provider: 'other' } }],
    ['math_team_main', { action: 'spawn', task: 'try', researcher: 'Sage', decision }],
    ['math_team_main', { action: 'spawn', task: 'try', researcher: 'Iris', decision, thinkingLevel: 'low' }],
    ['math_researcher', { action: 'check', romanName: 'Iris' }],
    ['math_staffing', { action: 'authorize', projectId: pid, researchers: ['Iris', 'Sage'], capacity: 4, expectedRevision: 1 }],
  ]) {
    const result = await raw(args, name);
    assert.equal(result.isError, true, name);
    if (name === 'math_staffing' || name === 'math_researcher') assert.equal(result.details.error.category, 'permission_denied');
  }
  assert.equal(h.calls.abort.length, 0);
  assert.equal(h.privateSdk.created.length, 0);
  assert.deepEqual((await status()).researchers, state.researchers);
});

test('D14 E01 E02 first Worker send binds 557 characters to an exact instance, assignment and session task', options, async t => {
  const head = 'Given $x$ and {{projectId}} where $x\\ne 0$, prove equality.\n\n';
  const task = head.padEnd(557 - '末句 Ω'.length, 'x') + '末句 Ω';
  const summary = 'Gap at Step 3.\n  Only for $y>0$.';
  let material;
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    material = good(await tool('math_worker_context', { section: 'assignment' }, session.context));
    good(await tool('math_worker_handoff', { status: 'blocked', summary }, session.context));
  } });
  const result = await h.command('spawn', { task });
  assert.equal(result.state, 'accepted', JSON.stringify(result));
  const terminal = await h.dispatch();
  assert.equal(terminal.status, 'completed', JSON.stringify(terminal));
  const worker = [...h.hosts.values()].find(s => s.agentId.startsWith('hmr-'));
  assert.ok(worker);
  const sent = h.calls.send.filter(s => s.sessionId === worker.sessionId);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^Iris · round 1 of 1 · \d+ s per round · text-only mathematics\nAssignment 1\n/);
  assert.equal(sent[0].text.split(task).length, 2);
  assert.doesNotMatch(sent[0].text, /机密|opaque-provider|worker-1|person-|project-[a-f0-9-]{36}|orient via|fact_graph_map|bound subgoal|<location>/);
  assert.match(sent[0].text, /PROBLEM\.md holds the full original problem/);
  assert.doesNotMatch(sent[0].text, /OPERATOR\.md/);
  assert.equal(material.task, task);
  assert.equal(terminal.parentSessionId, h.main.sessionId);
  assert.equal(h.calls.tasks.filter(a => a.metadata?.researchRunId && a.scope === 'session').length, 1);
  assert.equal(h.privateSdk.created.length, 1);
  assert.equal(h.privateSdk.profiles.get(worker.agentId).memoryPolicy.enabled, false);
  assert.match(h.privateSdk.resources.get(worker.agentId + '/AGENTS.md').content, /Check every equality case/);
  assert.equal(h.privateSdk.configs.get(worker.agentId).agent.latinName, 'Iris');
  assert.doesNotMatch(JSON.stringify(terminal), /机密|opaque-provider|person-|saved-worker|hmr-|worker-1/);
  await t.waitFor(async () => assert.ok((await h.status()).remaining === 2), { timeout: 5000 });
});

for (const change of ['same-length', 'identity', 'receipt', 'tool-selection', 'ambiguous', 'revoked']) {
  test('D14 E02 no first request after ' + change + ' change at the session boundary', options, async t => {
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
      if (change === 'revoked') {
        const regrant = async (revision, researchers) => h.project.privateProjectSettings('authorize', {
          projectId: h.pid, researchers, capacity: 2, expectedRevision: revision }, () => {});
        await regrant(1, []);
        await regrant(2, ['Iris']);
      }
      return selected;
    };
    const grant = await h.command('spawn', { task: 'Retain this condition.' });
    assert.equal(grant.state, 'accepted');
    const root = await h.dispatch();
    assert.ok(injected);
    assert.equal(root.status, 'failed');
    assert.equal(h.calls.send.filter(s => s.sessionId !== h.main.sessionId).length, 0);
    assert.equal(h.calls.core.length, 0);
  });
}

test('C03 C04 D14 a Roman name equal to a Host id cannot redirect the Worker or impersonate another saved role', options, async t => {
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    good(await tool('gm_add', { kind: 'example', evidence: 'Substitution gives equality.', claim: 'Boundary case for $x=0$' }, session.context));
    good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Need a bound on $x$.' }, session.context));
  } });
  h.agents.push({ id: 'Iris', name: 'Other', state: 'active', ownerPluginId: null, visibility: 'public' });
  const result = await h.command('spawn', { task: 'Describe the equality case.' });
  assert.equal(result.state, 'accepted', JSON.stringify(result));
  const root = await h.dispatch();
  assert.equal(root.status, 'completed', JSON.stringify(root));
  const agent = h.privateSdk.created[0];
  assert.equal(agent.name, h.profiles.Iris.displayName);
  assert.deepEqual(h.privateSdk.configs.get(agent.id).agent, { name: agent.name, latinName: 'Iris', latinNameSource: 'user' });
  assert.notEqual(agent.id, 'Iris');
  assert.equal(h.calls.create.filter(c => c.agentId === agent.id).length, 1);
  const add = h.calls.core.find(c => c.request.operation === 'gm_add');
  assert.ok(add, JSON.stringify({ tools: h.calls.tools.map(r => [r.name, r.result.isError, r.result.details.error]), calls: h.calls.core.map(r => Object.keys(r.request)), root }));
  assert.equal(add.request.context.author, 'Iris');
  assert.equal(add.request.context.workerId, h.profiles.Iris.profileId);
  const memories = good(await h.raw({ limit: 1 }, 'gm_recent'));
  assert.equal(memories.entries[0].author, 'Iris');
  assert.doesNotMatch(JSON.stringify(memories), /机密|person-|hmr-/);
  assert.equal((await h.raw({ action: 'stop', runId: root.metadata.researchRunId }, 'math_research')).isError, true);
  await t.waitFor(async () => assert.ok((await h.status()).remaining === 2));
});

test('C04 admission lost after reserving an instance allows a fresh request before any Host creation', options, async t => {
  const h = await privateIntegration(t);
  const directory = path.join(h.dataDir, POOL_ROOT, 'instances');
  const denied = new Error('Admission revoked before creation');
  await assert.rejects(h.research.prepareResearcher({ projectId: h.pid, profile: h.profiles.Iris, assertAdmission() {
    if (existsSync(directory) && readdirSync(directory).length) throw denied;
  } }), denied);
  assert.equal(h.privateSdk.created.length, 0);
  assert.equal((await h.command('spawn', { task: 'Try a new assignment.' })).state, 'accepted');
  assert.equal((await h.dispatch()).status, 'completed');
  assert.equal(h.privateSdk.created.length, 1);
});

test('C04 a lost creation receipt needs confirmed ownership before initialization and never reissues creation', options, async t => {
  const h = await privateIntegration(t);
  const prepare = () => h.research.prepareResearcher({ projectId: h.pid, profile: h.profiles.Iris, assertAdmission: h.operator.guard });
  const create = h.sdk.agents.createFromRole;
  const lost = new Error('Late creation, missing reply');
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

test('C03 C04 ready researchers keep their identity and model when pinning a legacy name or changing the display name', options, async t => {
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

test('D31–33 D42–43 A → B → A uses one run and three bound assignments. Delayed handoff and stops cannot land on a replacement', options, async t => {
  const arrivals = [deferred(), deferred(), deferred()], gates = arrivals.map(() => deferred());
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    const i = session.workerIndex - 1;
    const current = good(await tool('math_worker_context', { section: 'assignment' }, session.context));
    arrivals[i].resolve({ session, current });
    await gates[i].promise;
    if (i === 2) good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Third assignment, final obstruction.' }, session.context));
  } });
  const A = 'First question $A$.', B = 'Second question $B$.';
  await h.command('spawn', { task: A });
  const job = h.dispatch();
  const sessions = [], oldStops = [];
  try {
    for (const [i, expected] of [A, B, A].entries()) {
      const { session, current } = await deadline(Promise.race([arrivals[i].promise, job.then(r => { throw Error(JSON.stringify(r)); })]), 'assignment ' + i);
      sessions.push(session);
      assert.equal(current.task, expected);
      await t.waitFor(async () => assert.ok((await h.status()).researchers[0].version === i + 1), { timeout: 2000 });
      const { researchers, remaining } = await h.status();
      assert.equal(remaining, 1);
      const row = researchers[0];
      assert.equal(row.version, i + 1);
      assert.equal(await fs.readFile(path.join(session.cwd, 'TASK.md'), 'utf8'), expected + '\n');
      for (const prior of oldStops) assert.equal((await h.strict(prior)).isError, true);
      if (i > 0) {
        const previous = sessions[i - 1];
        assert.notEqual(session.sessionId, previous.sessionId);
        assert.equal((await h.tool('math_worker_handoff', { status: 'blocked', summary: 'Old reply' }, previous.context)).isError, true);
      }
      if (i < 2) {
        oldStops.push({ action: 'stop', researcher: 'Iris', decision: row.stopDecision });
        const next = await h.command('steer', { reassign: true, task: i ? A : B });
        assert.equal(next.state, 'pending', JSON.stringify(next));
        assert.equal((await h.status()).researchers[0].version, i + 1);
        assert.equal(await fs.readFile(path.join(session.cwd, 'TASK.md'), 'utf8'), expected + '\n');
      }
      gates[i].resolve();
    }
    const root = await job;
    assert.equal(root.status, 'completed');
    const log = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', root.metadata.researchRunId, 'run.json')));
    assert.equal(log.round, 1);
    assert.deepEqual(log.sessions.filter(s => s.role === 'worker').map(s => s.assignmentVersion), [1, 2, 3]);
    assert.equal(log.handoff.assignmentVersion, 3);
    assert.equal(h.calls.tasks.filter(t => t.scope === 'session' && t.metadata?.researchRunId).length, 1);
    assert.equal(h.calls.abort.length, 0);
    await t.waitFor(async () => assert.ok((await h.status()).remaining === 2));
  } finally { gates.forEach(g => g.resolve()); }
});

test('G33 a note page requested before revocation cannot reach the former assignment', options, async t => {
  const holdWorker = deferred();
  let revoke = false;
  const h = await privateIntegration(t, { holdWorker, beforeCore: async request => {
    if (revoke && request.operation === 'local_memory_read') {
      await h.project.privateProjectSettings('authorize', {
        projectId: h.pid, researchers: [], capacity: 2, expectedRevision: 1,
      }, () => {});
    }
  } });
  await h.command('spawn', { task: 'Check the boundary condition.' });
  const job = h.dispatch();
  try {
    const worker = await h.wait('worker-send');
    const note = args => h.tool('math_local_memory', args, worker.context);
    const text = 'x'.repeat(40000) + '\nPrivate endpoint condition';
    good(await note({ action: 'append', text }));
    const first = good(await note({ action: 'read' }));
    const next = { action: 'read', cursor: first.nextCursor };
    assert.equal(first.fragment.fields.author, 'Iris');
    assert.equal(first.fragment.text + good(await note(next)).fragment.text, text);
    revoke = true;
    const response = await note(next);
    assert.equal(response.isError, true);
    assert.doesNotMatch(JSON.stringify(response), /Private endpoint|person-/);
  } finally { holdWorker.resolve(); }
  await job;
});

test('Worker failures stay with the originating project and run when Iris works on two projects concurrently', options, async t => {
  const h = await privateIntegration(t, { workerTurn: async session => {
    h.event('ready-' + session.workerIndex).resolve(session);
    await release.promise;
  } });
  const release = h.gate(), subgoalId = 'sg-diag';
  const plan = args => h.strict({ ...args, subgoalId }, 'math_team_subgoal').then(good);
  await plan({ action: 'create', title: 'Boundary case', description: 'Prove continuity at zero.' });
  const { childProjectId } = await plan({ action: 'delegate', researchers: ['Iris'], brief: 'Check the one-sided limit.' });
  const main = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s !== h.main);
  const child = args => h.tool('math_team_main', args, main.context).then(good);
  await h.command('spawn', { task: 'Check continuity.' });
  const parentJob = h.dispatch();
  let childJob;
  try {
    const first = await h.wait('ready-1');
    const { decision } = (await child({ action: 'status' })).researchers[0];
    await child({ action: 'spawn', researcher: 'Iris', decision, task: 'Check the right limit.' });
    childJob = h.dispatch();
    const second = await h.wait('ready-2');
    const missing = 'submission-' + randomUUID();
    const [parent, other] = await Promise.all([
      Promise.all(Array.from({ length: 33 }, () => h.tool('math_worker_context', { section: 'review', submissionId: missing }, first.context))),
      h.tool('math_worker_handoff', { status: 'completed', summary: 'Private text', fact_ids: ['c'.repeat(16)] }, second.context),
    ]);
    assert.ok(parent.every(e => e.details.error.code === 'WORKER_REVIEW_UNAVAILABLE'));
    assert.equal(other.details.error.code, 'HANDOFF_UNVERIFIED_FACTS');
    assert.doesNotMatch(JSON.stringify(await child({ action: 'doctor' })), /workerToolFailures/);
  } finally { release.resolve(); }
  const done = await Promise.all([parentJob, childJob]);
  await h.restart();
  const assistant = h.externalAssistant();
  for (const [i, projectId] of [h.pid, childProjectId].entries()) {
    const { runs } = good(await h.tool('math_project', { action: 'doctor', projectId }, assistant));
    assert.equal(runs.length, 1);
    assert.equal(runs[0].runId, done[i].metadata.researchRunId);
    const failures = runs[0].workerToolFailures;
    assert.equal(failures.length, i ? 1 : 32);
    const record = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', runs[0].runId, 'run.json')));
    assert.deepEqual(record.workerToolFailures, failures);
    for (const { at, ...row } of failures) {
      assert.ok(Number.isSafeInteger(at) && at > 0);
      assert.deepEqual(row, i ? { tool: 'math_worker_handoff', assignmentVersion: 1, code: 'HANDOFF_UNVERIFIED_FACTS' }
        : { tool: 'math_worker_context', assignmentVersion: 1, code: 'WORKER_REVIEW_UNAVAILABLE', section: 'review', verificationState: 'unknown' });
    }
  }
});

test('D44 a Goal pause leaves issued work live, a graceful Goal stop bars new Worker writes', options, async t => {
  const holdWorker = deferred();
  const h = await privateIntegration(t, { holdWorker });
  await h.command('spawn', { task: 'Check the endpoint.' });
  const job = h.dispatch();
  let stop;
  try {
    const worker = await h.wait('worker-send');
    const note = claim => h.tool('gm_add', { kind: 'direction', claim }, worker.context);
    const goal = action => h.strict({ action }, 'math_team_goal').then(good);
    assert.equal((await goal('pause')).state, 'paused');
    good(await note('Authorized during pause.'));
    stop = await goal('stop');
    assert.equal(stop.state, 'stopped');
    assert.equal(stop.workerStop.cleanupPending, true);
    assert.equal(stop.workerStopReconciliation?.state, 'pending');
    assert.equal((await note('Late note.')).isError, true);
    for (const [name, args] of [
      ['math_local_memory', { action: 'read' }],
      ['math_worker_handoff', { status: 'blocked', summary: 'Private last answer' }],
    ]) assert.equal((await h.tool(name, args, worker.context)).details.error.code, 'POOL_STOP_REQUESTED');
    assert.equal(h.calls.core.filter(c => c.request.operation === 'gm_add').length, 1);
    const pending = await h.status();
    assert.equal(pending.remaining, 1);
    assert.equal(pending.researchers[0].stop, 'delivered');
  } finally { holdWorker.resolve(); }
  await job;
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
  const run = good(await h.tool('math_project', { action: 'doctor', projectId: h.pid })).runs[0];
  assert.deepEqual(run.workerToolFailures.map(({ at, ...row }) => row), [
    { tool: 'gm_add' }, { tool: 'math_local_memory', action: 'read' }, { tool: 'math_worker_handoff' },
  ].map(op => ({ ...op, assignmentVersion: 1, code: 'POOL_STOP_REQUESTED' })));
  const goal = good(await h.tool('math_goal', { action: 'status', projectId: h.pid }));
  const now = goal.workerStopReconciliation;
  assert.deepEqual(goal.workerStop, stop.workerStop);
  assert.equal(now.state, 'settled');
  assert.equal(now.generation, stop.workerStop.generation);
  assert.equal(now.targets[0].runId, h.calls.tasks.find(row => row.metadata?.researchRunId).metadata.researchRunId);
  assert.doesNotMatch(JSON.stringify([goal, stop]), /person-|workerId|sessionPath/);
});

test('D44 a requested stop waits for the original candidate to settle, without resuming its Worker', options, async t => {
  const holdVerifier = deferred();
  const h = await privateIntegration(t, { facts: true, holdVerifier });
  await h.command('spawn', { task: 'Check a candidate.' });
  const job = h.dispatch();
  try {
    await h.wait('verifier-send');
    const receipt = await h.command('stop');
    assert.equal(receipt.state, 'stop-requested');
    assert.equal((await h.status()).remaining, 1);
    assert.equal(h.calls.core.some(c => c.request.operation === 'fact_submit'), false);
  } finally { holdVerifier.resolve(); }
  await job;
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
  assert.equal(h.calls.core.filter(c => c.request.operation === 'fact_submit').length, 1);
  const original = await h.wait('worker-send');
  assert.equal(original.turn, 1);
});

test('H3 refusal on the disk succession check returns capacity once before run registration', options, async t => {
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
  const input = { action: 'spawn', researcher: 'Iris', task: 'Canceled launch.', decision: (await h.status()).researchers[0].decision };
  let reply;
  try { reply = (await h.strict(input)).details; }
  finally { mark.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(injected, true);
  assert.equal(reply.state, 'not-started');
  assert.equal(reply.remaining, 1);
  assert.deepEqual((await h.strict(input)).details, { ...reply, replayed: true });
  assert.equal(h.calls.tasks.filter(row => row.metadata?.researchRunId).length, 0);
  await h.restart();
  assert.equal((await h.status()).remaining, 1);
  good(await h.tool('math_researcher', { action: 'retire', romanName: 'Iris', expectedRevision: 1 }));
});

async function statusDuringSettlement(t, h, request, attempt, settle) {
  const journal = path.join(h.dataDir, 'research/runs', attempt, 'run.json');
  const saved = fs.rename, stat = fs.lstat, release = h.gate();
  let settled = false, held = false;
  const commit = t.mock.method(fs, 'rename', async (from, to) => {
    await saved(from, to);
    if (to === request) settled = true;
  });
  const pending = t.mock.method(fs, 'lstat', async (...args) => {
    if (settled && !held && args[0] === journal) { held = true; await release.promise; }
    return stat(...args);
  });
  syncBuiltinESMExports();
  try {
    await settle();
    await t.waitFor(() => assert.ok(held));
    const observing = h.status();
    const team = await h.pool.roster(h.pid);
    assert.equal(team.remaining, 2);
    assert.equal(team.researchers[0].status, 'available');
    assert.equal(await Promise.race([observing, new Promise(resolve => setTimeout(resolve, 100))]), undefined);
    release.resolve();
    return await observing;
  } finally { release.resolve(); commit.mock.restore(); pending.mock.restore(); syncBuiltinESMExports(); }
}

test('D23 status includes a handoff still being read by the settlement subscription', options, async t => {
  const summary = 'Endpoint obstruction.';
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    good(await tool('math_worker_handoff', { status: 'blocked', summary }, session.context));
  } });
  const { decision } = (await h.status()).researchers[0];
  await h.command('spawn', { decision, task: 'Check endpoint.' });
  const request = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, decision + '.json');
  const { attempt } = JSON.parse(await fs.readFile(request));
  const state = await statusDuringSettlement(t, h, request, attempt, h.dispatch);
  assert.equal(state.remaining, 2);
  assert.equal(state.outstanding?.length, 1);
  assert.ok(state.outstanding[0].report.endsWith(summary));
});

for (const kind of ['worker_exited', 'fact_accepted']) test(`D23 a paused fresh project retries a failed ${kind} registration without replay`, options, async t => {
  const holdVerifier = kind === 'fact_accepted' ? deferred() : null;
  const h = await privateIntegration(t, { facts: !!holdVerifier, holdVerifier });
  await h.command('spawn', { task: 'Check endpoint.' });
  const running = holdVerifier && h.dispatch();
  const events = path.join(h.dataDir, 'research/main-events', h.pid);
  const mainSends = () => h.calls.send.filter(row => row.sessionId === h.main.sessionId).length;
  const saved = fs.rename, failed = h.gate(), sends = mainSends();
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (path.dirname(to) === events && JSON.parse(await fs.readFile(from)).source.kind === kind) {
      failed.resolve(); throw new Error('No space for result');
    }
    return saved(from, to);
  });
  syncBuiltinESMExports();
  try {
    if (holdVerifier) await h.wait('verifier-send');
    good(await h.raw({ action: 'pause' }, 'math_team_goal'));
    holdVerifier?.resolve();
    await (running ?? h.dispatch());
    await deadline(failed.promise, 'event write');
    await t.waitFor(async () => assert.equal((await h.pool.roster(h.pid)).remaining, 2));
    const state = await h.status();
    assert.ok(state.unconfirmedResults);
    assert.equal(state.outstanding, undefined);
  } finally { holdVerifier?.resolve(); hook.mock.restore(); syncBuiltinESMExports(); }
  const recovered = await h.status();
  assert.equal(recovered.unconfirmedResults, undefined);
  assert.equal(recovered.outstanding?.length, 1);
  if (kind === 'worker_exited') assert.equal(recovered.outstanding[0].researcher, 'Iris');
  else {
    const { factId } = recovered.outstanding[0];
    assert.match(factId, /^[a-f0-9]{16}$/);
    assert.deepEqual(h.calls.core.filter(c => c.request.operation === 'fact_submit').map(c => c.envelope.result.fact_id), [factId]);
  }
  assert.deepEqual((await h.status()).outstanding, recovered.outstanding);
  await h.restart();
  const restored = await h.status();
  assert.deepEqual(restored.outstanding, recovered.outstanding);
  assert.equal(restored.remaining, 2);
  assert.equal(mainSends(), sends);
});

for (const first of ['operator', 'Main', 'settled', 'apply']) {
  test('D23 J06 recover an unreported handoff after restart, first observation by ' + first, options, async t => {
    const summary = 'Recovered endpoint obstruction.';
    const h = await privateIntegration(t, { deferHistoricalWork: true, workerTurn: async (session, tool) => {
      good(await tool('math_worker_handoff', { status: 'blocked', summary }, session.context));
    } });
    const { pid: projectId, dataDir } = h;
    const { decision } = (await h.status()).researchers[0];
    await h.command('spawn', { decision, task: 'Test the endpoint.' });
    const index = path.join(dataDir, POOL_ROOT, 'index.json');
    const request = path.join(dataDir, POOL_ROOT, 'requests', projectId, decision + '.json');
    const [reserved, started] = await Promise.all([fs.readFile(index), fs.readFile(request)]);
    const { attempt } = JSON.parse(started);
    await h.dispatch();
    await h.wait('main-send:2');
    good(await h.raw({ action: 'pause' }, 'math_team_goal'));
    const sends = h.calls.send.length;
    await h.close();
    const events = path.join(dataDir, 'research/main-events', projectId);
    await fs.rename(events, events + '.before');
    if (first !== 'settled') await Promise.all([fs.writeFile(index, reserved), fs.writeFile(request, started)]);
    if (first === 'apply') {
      const journal = path.join(dataDir, 'research/runs', attempt, 'run.json');
      const record = JSON.parse(await fs.readFile(journal));
      delete record.workerSettledAt;
      await fs.writeFile(journal, JSON.stringify(record));
    }
    await h.restart();
    const remaining = async () => (await h.pool.roster(projectId)).remaining;
    if (first === 'operator') assert.equal(good(await h.tool('math_project', { projectId, action: 'status' })).remaining, 2);
    if (first === 'apply') {
      const reconcile = mode => h.tool('math_project', { action: 'reconcile_runs', mode, projectId, runIds: [attempt] }).then(good);
      assert.equal((await h.status()).remaining, 1);
      assert.equal((await reconcile('inspect')).allSettled, false);
      assert.equal(await remaining(), 1);
      const state = await statusDuringSettlement(t, h, request, attempt, async () => {
        assert.equal((await reconcile('apply')).allSettled, true);
      });
      assert.equal(state.outstanding?.length, 1);
      assert.equal(await remaining(), 2);
      const receipt = await fs.readFile(request);
      assert.equal((await reconcile('apply')).allSettled, true);
      assert.deepEqual(await fs.readFile(request), receipt);
    }
    for (let i = 0; i < 3; i++) {
      if (i === 2) await h.restart();
      const state = await h.status();
      assert.equal(state.remaining, 2);
      assert.equal(state.outstanding?.length, 1);
      assert.ok(state.outstanding[0].report.endsWith(summary));
    }
    assert.equal(h.calls.send.length, sends);
    assert.equal((await fs.readdir(events)).length, 1);
    if (first === 'apply') {
      assert.equal(good(await h.tool('math_researcher', { action: 'retire', romanName: 'Iris', expectedRevision: 1 })).retired, true);
    } else if (first === 'operator') {
      const grant = (expectedRevision, researchers) => h.tool('math_staffing',
        { action: 'authorize', projectId, expectedRevision, researchers, capacity: 2 }).then(good);
      const revoked = await grant(1, []);
      await grant(revoked.revision, ['Iris']);
      await h.restart();
      assert.equal((await h.status()).outstanding, undefined);
    }
  });
}

for (const switching of [false, true]) test(`D14 D22 J06 an interrupted run releases once and leaves its exit report after restart, switching=${switching}`, options, async t => {
  const h = await privateIntegration(t);
  h.behavior.holdWorker = h.gate();
  const { decision } = (await h.status()).researchers[0];
  await h.command('spawn', { task: 'Interrupted assignment.', decision });
  const job = h.dispatch();
  await h.wait('worker-send');
  const { researchRunId } = h.calls.tasks.findLast(a => a.scope === 'session' && a.metadata?.researchRunId).metadata;
  const key = (await h.status()).researchers[0].decision;
  if (switching) await h.command('steer', { decision: key, reassign: true, task: 'New objective.' });
  good(await h.raw({ action: 'pause' }, 'math_team_goal'));
  const files = ['research/runs/' + researchRunId + '/run.json', 'research/projects/' + h.pid + '/project.json',
    POOL_ROOT + '/index.json', POOL_ROOT + '/requests/' + h.pid + '/' + decision + '.json'].map(name => path.join(h.dataDir, name));
  const before = await Promise.all(files.map(file => fs.readFile(file)));
  const changeFile = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, key + '.json');
  if (switching) {
    const ledger = JSON.parse(before[2]), lease = ledger.reservations[decision];
    const { version, title, subgoalId } = lease;
    const task = path.join(h.dataDir, 'context/projects', h.pid, 'workers', lease.person, 'TASK.md');
    const workspace = path.join(path.dirname(task), 'project-workspace.json');
    const receipt = JSON.parse(await fs.readFile(workspace));
    files.push(workspace);
    before.push(JSON.stringify({ ...receipt, state: 'preparing' }));
    Object.assign(lease, { version: 2, title: 'New objective.', taskKey: key, change: key,
      switching: { key, previous: { version, title, subgoalId } } });
    before[2] = JSON.stringify(ledger);
    const project = JSON.parse(before[1]);
    project.researchers[0].assignment.version = project.researchers[0].runOwnership[researchRunId].version = 2;
    before[1] = JSON.stringify(project);
    files.push(changeFile);
    before.push(await fs.readFile(changeFile));
  }
  const goal = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/main-controls', h.pid + '.json')));
  assert.deepEqual([JSON.parse(before[1]).schemaVersion, goal.schemaVersion, JSON.parse(before[0]).schemaVersion],
    [2, 2, 2], 'The previous release must refuse all three private records before attempting recovery.');
  await h.close();
  await job;
  await Promise.all(files.map((file, i) => fs.writeFile(file, before[i])));
  await h.restart();
  const run = JSON.parse(await fs.readFile(files[0]));
  assert.equal(run.state, 'interrupted');
  good(await h.tool('math_goal', { action: 'resume', projectId: h.pid }));
  await t.waitFor(async () => assert.equal((await h.status()).outstanding?.length, 1));
  const ready = await h.status();
  assert.equal(ready.remaining, 2);
  const { result, version } = JSON.parse(await fs.readFile(files[3]));
  assert.equal(version, 1);
  if (switching) {
    assert.equal(JSON.parse(await fs.readFile(changeFile)).result.state, 'undelivered');
    const [worker] = JSON.parse(await fs.readFile(files[1])).researchers;
    assert.deepEqual([worker.assignment.version, worker.runOwnership[researchRunId].version], [1, 1]);
    assert.equal(ready.unconfirmedResults, undefined);
  }
  assert.deepEqual(result, { state: 'settled', outcome: 'interrupted', remaining: 2, capacity: 2 });
  assert.match(ready.outstanding[0].report, /Iris .*Assignment 1 .*interrupted/);
  assert.equal(h.calls.tasks.filter(a => a.scope === 'session' && a.metadata?.researchRunId).length, 1);
  if (switching) assert.equal((await h.command('spawn', { task: 'Next assignment.' })).version, 2);
});

test('a retired researcher stays identifiable to operators for historical repair only', options, async t => {
  const h = await privateIntegration(t, { deferHistoricalWork: true });
  const projectId = h.pid, assistant = h.externalAssistant();
  await h.command('spawn', { task: 'Check the endpoint.' });
  const { metadata: { researchRunId: runId } } = await h.dispatch();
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
  assert.deepEqual(good(await h.raw({ action: 'doctor' })).runs, []);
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

test('D23 D44 force stop keeps the reservation while the Core registration is unresolved', options, async t => {
  const h = await privateIntegration(t, { facts: true, unknownWrite: true, deferHistoricalWork: true });
  await h.command('spawn', { task: 'Check an identity.' });
  const job = h.dispatch();
  const request = await h.wait('unknown-write');
  const { metadata } = await job;
  const stop = good(await h.strict({ action: 'stop', force: true }, 'math_team_goal'));
  assert.equal(stop.workerStop.cleanupPending, true);
  const state = await h.status();
  assert.equal(state.remaining, 1);
  assert.equal(state.researchers[0].reserved, 1);
  await h.restart();
  assert.equal((await h.status()).remaining, 1);
  const run = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', metadata.researchRunId, 'run.json')));
  assert.equal(run.pendingMutations.length, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/core-calls', request.requestId, 'request.json'))), request);
});

for (const checkpoint of ['TASK.md', 'run.json']) test(`H4 an expired round carries the confirmed replacement into the next Worker turn at ${checkpoint}`, options, async t => {
  const h = await privateIntegration(t, { workerTurn: async session => {
    if (session.workerIndex === 1) return finishA.promise;
    h.event('B starts').resolve(session);
    await finishB.promise;
  } }, { maxRounds: 2, roundDelaySeconds: 0, roundTimeoutSeconds: 5 });
  const finishA = h.gate(), finishB = h.gate();
  await h.command('spawn', { task: 'First task.' });
  const rename = fs.rename;
  let expired = false;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (!expired && to.endsWith('/' + checkpoint) && (checkpoint === 'TASK.md' || JSON.parse(await fs.readFile(from)).assignmentVersion === 2)) {
      expired = true;
      t.mock.timers.tick(5000);
      t.mock.timers.reset();
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const job = h.dispatch();
  try {
    await h.wait('worker-send');
    const before = await h.status();
    const change = { action: 'steer', researcher: 'Iris', decision: before.researchers[0].decision, reassign: true, task: 'Second task.' };
    assert.equal(good(await h.strict(change)).state, 'pending');
    finishA.resolve();
    const next = await h.wait('B starts');
    assert.ok(expired);
    assert.match(h.calls.send.find(s => s.sessionId === next.sessionId).text, /Second task\./);
    const current = await h.status();
    assert.equal(current.researchers[0].version, 2);
    assert.equal(current.researchers[0].assignment, change.task);
    const replay = good(await h.strict(change));
    assert.deepEqual([replay.state, replay.version], ['delivered', 2]);
    const stop = decision => h.strict({ action: 'stop', all: true, decision });
    assert.equal((await stop(before.stopAllDecision)).details.error.code, 'POOL_DECISION_STALE');
    assert.equal(good(await stop(current.stopAllDecision)).state, 'stop-requested');
  } finally {
    t.mock.timers.reset();
    hook.mock.restore(); syncBuiltinESMExports();
    finishA.resolve(); finishB.resolve();
  }
  await job;
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
});

test('H4 stop targets the installed replacement during its retry delay', options, async t => {
  const finish = deferred();
  const h = await privateIntegration(t, { workerTurn: () => finish.promise },
    { maxRounds: 2, roundDelaySeconds: 60, roundTimeoutSeconds: 5 });
  await h.command('spawn', { task: 'Initial.' });
  const rename = fs.rename, delayed = h.gate();
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (to.endsWith('/TASK.md')) { t.mock.timers.tick(5000); t.mock.timers.reset(); }
    if (to.endsWith('/run.json') && JSON.parse(await fs.readFile(from)).phase === 'between-rounds') delayed.resolve();
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const job = h.dispatch();
    await h.wait('worker-send');
    const before = await h.status();
    await h.command('steer', { reassign: true, task: 'Not sent yet.' });
    finish.resolve();
    await deadline(delayed.promise, 'retry delay');
    const current = await h.status();
    assert.ok(current.researchers[0].stopDecision);
    assert.equal((await h.strict({ action: 'stop', all: true, decision: before.stopAllDecision })).details.error.code, 'POOL_DECISION_STALE');
    await h.command('stop');
    await job;
    assert.ok(!h.calls.send.some(row => row.text.includes('Not sent yet.')));
  } finally { t.mock.timers.reset(); hook.mock.restore(); syncBuiltinESMExports(); }
});

for (const [point, maxRounds, expected] of [
  ['before send', 2, 'delivered'], ['after acceptance', 2, 'delivered'], ['after start', 2, 'delivered'],
  ['during replacement', 1, 'undelivered'], ['after acceptance', 1, 'unconfirmed'],
]) test(`H4 reassignment expires ${point} with maxRounds=${maxRounds}`, options, async t => {
  const confirmations = [], finishA = deferred();
  const h = await privateIntegration(t, { confirmations, workerTurn: session => {
    if (session.workerIndex === 1) return finishA.promise;
  } }, { maxRounds, roundDelaySeconds: 0, roundTimeoutSeconds: 5 });
  await h.command('spawn', { task: 'First task.' });
  const rename = fs.rename, send = h.sdk.sessions.send;
  let change, retry, expired = false, timeoutWrites = 0;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (!expired && to.endsWith('/run.json')) {
      const run = JSON.parse(await fs.readFile(from)), entry = run.sessions.at(-1);
      if (point === 'before send' && entry?.assignmentVersion === 2 && entry.phase === 'tool-selection') {
        t.mock.timers.setTime(run.roundDeadlineAt);
      }
      if (run.assignmentVersion === 2 && (point === 'during replacement'
        || point === 'before send' && entry.phase === 'timed-out' && ++timeoutWrites === 2
        || point === 'after acceptance' && entry.assignmentVersion === 2 && entry.sendState === 'accepted'
        || point === 'after start' && confirmations.includes('delivered'))) {
        expired = true;
        t.mock.timers.tick(point === 'before send' ? 0 : 5000);
      }
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  h.sdk.sessions.send = async input => {
    const session = h.hosts.get(input.sessionId);
    if (session.workerIndex === 2 && point === 'after acceptance') return { accepted: true, sessionPath: session.path };
    if (session.workerIndex === 3) retry = { text: input.text, state: (await h.strict(change)).details.state, confirmations: [...confirmations] };
    return send(input);
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const job = h.dispatch();
    await h.wait('worker-send');
    change = { action: 'steer', researcher: 'Iris', decision: (await h.status()).researchers[0].decision, reassign: true, task: 'Second task.' };
    assert.equal(good(await h.strict(change)).state, 'pending');
    finishA.resolve();
    const root = await job;
    assert.ok(expired);
    if (maxRounds === 2) {
      assert.ok(retry, JSON.stringify(root));
      assert.match(retry.text, /Second task\./);
      assert.deepEqual(retry.confirmations, point === 'after start' ? ['delivered'] : []);
      assert.equal(retry.state, point === 'after start' ? 'delivered' : 'pending');
    }
    assert.deepEqual(confirmations, [expected]);
    const replay = await h.strict(change);
    assert.deepEqual([replay.details.state, replay.details.replayed, replay.details.version], [expected, true, expected === 'undelivered' ? undefined : 2]);
  } finally {
    t.mock.timers.reset(); hook.mock.restore(); syncBuiltinESMExports();
    finishA.resolve();
  }
});

test('H4 a restart after the reassignment claim resolves the original unswitched request', options, async t => {
  const h = await privateIntegration(t, { deferHistoricalWork: true });
  h.behavior.holdWorker = h.gate();
  await h.command('spawn', { task: 'First task.' });
  const job = h.dispatch();
  await h.wait('worker-send');
  const { decision } = (await h.status()).researchers[0];
  const change = { action: 'steer', researcher: 'Iris', decision, reassign: true, task: 'Never sent.' };
  assert.equal(good(await h.strict(change)).state, 'pending');
  const runId = h.calls.tasks.find(row => row.metadata?.researchRunId).metadata.researchRunId;
  const files = ['research/runs/' + runId + '/run.json', 'research/projects/' + h.pid + '/project.json',
    'research/main-controls/' + h.pid + '.json', POOL_ROOT + '/index.json',
    POOL_ROOT + '/requests/' + h.pid + '/' + decision + '.json'].map(name => path.join(h.dataDir, name));
  const checkpoint = await Promise.all(files.map(file => fs.readFile(file)));
  await h.close();
  await job;
  await Promise.all(files.map((file, i) => fs.writeFile(file, checkpoint[i])));
  await h.restart();
  const replay = await h.strict(change);
  assert.equal(replay.details.state, 'undelivered');
  assert.equal(replay.details.replayed, true);
  const current = await h.status();
  assert.equal(current.remaining, 1);
  assert.equal(current.researchers[0].version, 1);
  assert.equal(current.researchers[0].reassignment, undefined);
  assert.ok(!h.calls.send.some(row => row.text.includes(change.task)));
});

test('D22 a graceful stop during Fact validation wins before the handoff is recorded', options, async t => {
  const holdWorker = deferred();
  const h = await privateIntegration(t, { holdWorker });
  const id = 'a'.repeat(16), fact = path.join(h.dataDir, 'context/projects', h.pid, 'shared/fact_graph/facts', id + '.md');
  await fs.mkdir(path.dirname(fact), { recursive: true });
  await fs.writeFile(fact, 'Synthetic fact.');
  await h.command('spawn', { task: 'Check a known fact.' });
  const job = h.dispatch();
  const worker = await h.wait('worker-send');
  const entered = deferred(), release = h.gate(), lstat = fs.lstat;
  const hook = t.mock.method(fs, 'lstat', async (...args) => {
    if (args[0] === fact) { entered.resolve(); await release.promise; }
    return lstat(...args);
  });
  syncBuiltinESMExports();
  try {
    const attempt = h.tool('math_worker_handoff', { status: 'completed', summary: 'Must not appear.', fact_ids: [id] }, worker.context);
    await deadline(entered.promise, 'handoff Fact check');
    assert.equal((await h.command('stop')).state, 'stop-requested');
    release.resolve();
    assert.equal((await attempt).details.error?.code, 'POOL_STOP_REQUESTED');
  } finally {
    hook.mock.restore(); syncBuiltinESMExports();
    release.resolve(); holdWorker.resolve();
  }
  const { metadata } = await job;
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
  const run = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', metadata.researchRunId, 'run.json')));
  assert.equal(run.handoff, undefined);
  assert.equal((await h.status()).outstanding, undefined);
});

test('D22 a deadline after handoff publication preserves the committed receipt', options, async t => {
  const holdWorker = deferred();
  const h = await privateIntegration(t, { holdWorker });
  await h.command('spawn', { task: 'Try the endpoint.' });
  const job = h.dispatch();
  const worker = await h.wait('worker-send');
  const handoff = () => h.tool('math_worker_handoff', { status: 'blocked', summary: 'No uniform gap.' }, worker.context).then(good);
  const now = Date.now, rename = fs.rename;
  let clock;
  const time = t.mock.method(Date, 'now', () => clock ?? now());
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (to.endsWith('/run.json')) {
      const record = JSON.parse(await fs.readFile(to));
      if (record.handoff) clock = record.roundDeadlineAt + 1;
    }
  });
  syncBuiltinESMExports();
  try {
    let receipt;
    try { receipt = await handoff(); }
    finally { hook.mock.restore(); syncBuiltinESMExports(); time.mock.restore(); }
    assert.ok(clock);
    assert.equal(receipt.handoffRecorded, true);
    assert.deepEqual(await handoff(), receipt);
    assert.equal((await h.command('stop')).state, 'stop-requested');
  } finally { holdWorker.resolve(); }
  await job;
  await t.waitFor(async () => assert.equal((await h.status()).outstanding?.length, 1));
});

test('D22 D33 an accepted handoff beats a queued reassignment, survives stop and stays on the original task after restart', options, async t => {
  const summary = 'The bound is inconclusive.';
  const h = await privateIntegration(t, { deferHistoricalWork: true, workerTurn: async (session, tool) => {
    if (session.workerIndex > 1) return;
    await submit.promise;
    good(await tool('math_worker_handoff', { status: 'blocked', summary }, session.context));
    h.event('saved handoff').resolve();
    await finish.promise;
  } });
  const submit = h.gate(), finish = h.gate();
  await h.command('spawn', { task: 'First assignment.' });
  const job = h.dispatch();
  const worker = await h.wait('worker-send');
  const row = (await h.status()).researchers[0];
  const change = { action: 'steer', researcher: 'Iris', decision: row.decision, reassign: true, task: 'Aborted replacement.' };
  assert.equal(good(await h.strict(change)).state, 'pending');
  submit.resolve();
  await h.wait('saved handoff');
  const stop = { action: 'stop', researcher: 'Iris', decision: row.stopDecision };
  assert.equal(good(await h.strict(stop)).state, 'stop-requested');
  finish.resolve();
  await job;
  const report = (await h.wait('main-send:2')).text;
  assert.match(report, /Iris · Assignment 1 · blocked\nVerified Fact IDs none\nAvailable capacity 2 \/ 2/);
  assert.ok(report.endsWith(summary));
  assert.equal(good(await h.strict(stop)).remaining, undefined);
  assert.equal((await h.strict(change)).details.state, 'undelivered');
  assert.equal(await fs.readFile(path.join(worker.cwd, 'TASK.md'), 'utf8'), 'First assignment.\n');
  good(await h.raw({ action: 'pause' }, 'math_team_goal'));
  await h.restart();
  good(await h.tool('math_goal', { action: 'resume', projectId: h.pid }));
  assert.ok((await h.status()).outstanding[0].report.endsWith(summary));
  assert.equal((await h.strict(change)).isError, true);
  assert.equal((await h.command('spawn', { task: 'Fresh assignment.' })).version, 2);
  await h.dispatch();
  assert.ok(!h.calls.send.some(row => row.text.includes(change.task)));
});

for (const reassign of [false, true]) for (const outcome of ['stopped', 'rejected', 'lost']) {
  const expected = outcome === 'lost' ? 'unconfirmed' : 'undelivered';
  test(`D33 ${reassign ? 'reassignment' : 'guidance'} stays with the original attempt when ${outcome}`, options, async t => {
    const holdWorker = deferred();
    const h = await privateIntegration(t, { holdWorker });
    await h.command('spawn', { task: 'First question.' });
    const old = h.dispatch();
    try {
      const worker = await h.wait('worker-send');
      const text = 'Only for the first question.';
      const advice = { action: 'steer', researcher: 'Iris', decision: (await h.status()).researchers[0].decision,
        ...(reassign ? { reassign, task: text } : { guidance: text }) };
      assert.equal(good(await h.strict(advice)).state, reassign ? 'pending' : 'accepted');
      const send = h.sdk.sessions.send;
      let attempted;
      if (outcome === 'stopped') await h.command('stop', { force: true });
      else {
        h.sdk.sessions.send = async request => {
          if (h.hosts.get(request.sessionId).agentId !== worker.agentId) return send(request);
          attempted = request.text;
          if (outcome === 'lost') throw new Error('No Host reply');
          return { accepted: false, sessionPath: h.hosts.get(request.sessionId).path };
        };
      }
      holdWorker.resolve();
      await old;
      h.sdk.sessions.send = send;
      await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
      if (outcome !== 'stopped') assert.ok(attempted.includes(text));
      const replay = await h.strict(advice);
      assert.equal(replay.isError, expected === 'undelivered');
      assert.deepEqual([replay.details.researcher, replay.details.state, replay.details.replayed], ['Iris', expected, true]);
      await h.command('spawn', { task: 'Second question.' });
      assert.equal((await h.dispatch()).status, 'completed');
      assert.deepEqual((await h.strict(advice)).details, replay.details);
      assert.ok(!h.calls.send.some(row => row.text.includes(text)));
    } finally { holdWorker.resolve(); }
  });
}

test('D31 ordinary guidance resumes the same Worker without touching the assignment or spending a second point', options, async t => {
  const first = deferred(), unblock = deferred();
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    if (session.turn === 1) { first.resolve(session); await unblock.promise; }
    else good(await tool('math_worker_handoff', { status: 'needs_split', summary: 'Split the two cases.' }, session.context));
  } });
  await h.command('spawn', { task: 'Handle $x=1$.' });
  const job = h.dispatch();
  try {
    const worker = await deadline(first.promise, 'initial assignment');
    const file = path.join(worker.cwd, 'TASK.md');
    const stamp = await fs.stat(file);
    const before = await h.status();
    const guidance = 'Consider the case $x=1$.\n  Keep equality.';
    assert.equal((await h.command('steer', { guidance })).state, 'accepted');
    for (const followup of ['Second.', 'Third.', 'Fourth.']) {
      const { decision } = (await h.status()).researchers[0];
      const reply = await h.project.teamCommand({ action: 'steer', researcher: 'Iris', decision, guidance: followup }, h.main.context);
      assert.deepEqual([reply.state, reply.code], ['undelivered', 'POOL_GUIDANCE_PENDING']);
    }
    const after = await h.status();
    assert.equal(after.researchers[0].version, 1);
    assert.equal(after.remaining, 1);
    assert.equal(after.researchers[0].stopDecision, before.researchers[0].stopDecision);
    unblock.resolve();
    const root = await job;
    assert.equal(root.status, 'completed');
    const messages = h.calls.send.filter(s => s.sessionId === worker.sessionId);
    assert.equal(messages[1].text, 'Suggestion for assignment 1. The objective is unchanged.\n' + guidance);
    assert.equal(messages.length, 2);
    assert.equal((await fs.stat(file)).ino, stamp.ino);
    assert.equal((await fs.stat(file)).mtimeMs, stamp.mtimeMs);
  } finally { unblock.resolve(); }
});

for (const edit of ['A updated', 'B updated', 'B abandoned'])
  test('D32 D33 rejected candidate review and notes retain the answering version across reassignment, ' + edit, options, async t => {
  const verifier = deferred(), second = deferred();
  const report = { verdict: 'wrong', verification_report: { summary: 'A is incomplete.', critical_errors: [],
    gaps: [{ location: 'Step 1', issue: 'The domain is missing.' }] }, repair_hints: 'State the domain.' };
  let submissionId, pendingRead, laterRead;
  const h = await privateIntegration(t, {
    report, holdVerifier: verifier,
    beforeCore: async request => {
      if (request.operation === 'local_memory_read') {
        h.event('note read started').resolve();
        await drain.promise;
      }
    },
    workerTurn: async (session, tool) => {
      const read = (id = submissionId) => tool('math_worker_context', { section: 'review', submissionId: id }, session.context);
      if (submissionId) laterRead = await read();
      if (session.workerIndex === 1 && session.turn === 2) {
        good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Still answering A.' }, session.context));
      } else if (session.workerIndex === 1) {
        good(await tool('gm_add', { kind: 'direction', claim: 'Before' }, session.context));
        // Keep one authorized call in flight so the denials are observed in pending, before verifying.
        const reading = tool('math_local_memory', { action: 'read' }, session.context);
        await h.wait('note read started');
        const candidate = { statement: 'For every $x$, $x=x$.',
          proof: 'This follows by reflexivity of equality.', predecessors: [], glossary_introduces: {} };
        const receipt = good(await tool('fact_submit', candidate, session.context));
        assert.equal(receipt.pending, true);
        submissionId = receipt.submissionId;
        pendingRead = await read();
        const handoff = await tool('math_worker_handoff', { status: 'blocked', summary: 'Still waiting for review.' }, session.context);
        assert.equal(handoff.details.error.code, 'HANDOFF_SUBMISSION_PENDING');
        assert.equal((await tool('fact_submit', candidate, session.context)).details.error.code, 'SUBMISSION_ALREADY_PENDING');
        assert.ok(!h.calls.create.some(c => c.agentId === 'saved-verifier'));
        drain.resolve();
        good(await reading);
        await finishWorker.promise;
      } else {
        assert.deepEqual(laterRead.details, (await read('submission-' + randomUUID())).details);
        second.resolve(session);
        good(await tool('gm_add', { kind: 'direction', claim: 'After' }, session.context));
        good(await tool('gm_add', { kind: 'direction', claim: 'Cross', links: { subgoal: 'sg-a' } }, session.context));
        good(await tool('gm_add', { kind: 'direction', claim: 'Separate', links: { subgoal: null } }, session.context));
        good(await tool('math_worker_handoff', { status: 'needs_split', summary: 'The second objective has two cases.' }, session.context));
      }
    },
  });
  const drain = h.gate(), finishWorker = h.gate();
  for (const subgoalId of ['sg-a', 'sg-b']) good(await h.raw({ action: 'create', subgoalId, title: 'Prove ' + subgoalId }, 'math_team_subgoal'));
  const first = await h.command('spawn', { task: 'Objective $A$.', subgoalId: 'sg-a' });
  assert.equal(first.state, 'accepted');
  const root = h.calls.tasks.find(row => row.metadata?.researchRunId && row.scope === 'session');
  const journal = path.join(h.dataDir, 'research/runs', root.metadata.researchRunId, 'run.json');
  const job = h.dispatch();
  try {
    const reviewSession = await Promise.race([h.wait('verifier-send'), job.then(r => { throw Error(JSON.stringify(r)); })]);
    assert.equal(reviewSession.agentId, 'saved-verifier');
    assert.equal((await h.status()).researchers[0].status, 'verifying');
    const response = await h.command('steer', { reassign: true, task: 'Objective $B$.', subgoalId: 'sg-b' });
    assert.equal(response.state, 'pending');
    const mutation = edit === 'B abandoned' ? { action: 'abandon', subgoalId: 'sg-b', reason: 'Route closed.' }
      : { action: 'update', subgoalId: edit === 'A updated' ? 'sg-a' : 'sg-b', title: 'Revised objective' };
    good(await h.raw(mutation, 'math_team_subgoal'));
    assert.equal((await h.status()).researchers[0].version, 1);
    const worker = await h.wait('worker-send');
    verifier.resolve();
    await t.waitFor(async () => assert.equal(JSON.parse(await fs.readFile(journal)).submissions[0].state, 'rejected'));
    assert.deepEqual([worker.streaming, worker.turn, (await h.sdk.tasks.get(root.taskId)).status], [true, 1, 'pending']);
    assert.equal((await h.status()).remaining, 1);
    assert.equal(await fs.readFile(path.join(worker.cwd, 'TASK.md'), 'utf8'), 'Objective $A$.\n');
    assert.equal(h.calls.create.filter(c => c.agentId.startsWith('hmr-')).length, 1);
  } finally { verifier.resolve(); finishWorker.resolve(); }
  const result = await job;
  const log = JSON.parse(await fs.readFile(journal));
  assert.equal(result.status, 'completed', JSON.stringify(log.error));
  assert.equal(log.submissions.length, 1);
  assert.equal(log.submissions[0].state, 'rejected');
  assert.deepEqual(log.verifiedFactIds, []);
  assert.equal(log.submissions[0].assignmentVersion, 1);
  assert.equal(log.submissions[0].subgoalId, 'sg-a');
  assert.equal(pendingRead.details.error.code, 'SUBMISSION_ALREADY_PENDING');
  assert.equal(pendingRead.details.error.category, 'recoverable_state');
  assert.ok(!JSON.stringify(pendingRead).includes(submissionId));
  const failures = good(await h.tool('math_project', { action: 'doctor', projectId: h.pid })).runs[0].workerToolFailures;
  const expected = ['SUBMISSION_ALREADY_PENDING', 'HANDOFF_SUBMISSION_PENDING', 'SUBMISSION_ALREADY_PENDING'];
  if (edit === 'A updated') expected.push('WORKER_REVIEW_UNAVAILABLE', 'WORKER_REVIEW_UNAVAILABLE');
  assert.deepEqual(failures.map(row => row.code), expected);
  const claim = row => [row.assignmentVersion, row.verificationState, row.submissionId];
  for (const row of failures.slice(0, 3)) assert.deepEqual(claim(row), [1, 'pending', submissionId]);
  if (edit !== 'A updated') {
    assert.equal(log.assignmentVersion, 1);
    assert.equal(log.handoff.assignmentVersion, 1);
    assert.equal(log.handoff.subgoalId, 'sg-a');
    const worker = await h.wait('worker-send');
    assert.equal(await fs.readFile(path.join(worker.cwd, 'TASK.md'), 'utf8'), 'Objective $A$.\n');
    assert.equal(h.calls.create.filter(c => c.agentId.startsWith('hmr-')).length, 1);
    assert.equal(worker.turn, 2);
    const review = good(laterRead);
    assert.equal(review.submissionId, submissionId);
    assert.ok(review.review.includes(report.repair_hints));
    assert.ok(h.calls.send.findLast(s => s.sessionId === worker.sessionId).text.includes(review.review));
    return;
  }
  assert.deepEqual(claim(failures[3]), [2, 'assignment-mismatch', undefined]);
  assert.deepEqual(claim(failures[4]), [2, 'unknown', undefined]);
  assert.equal(laterRead.details.error.code, 'WORKER_REVIEW_UNAVAILABLE');
  assert.equal(laterRead.details.error.category, 'recoverable_state');
  assert.ok(!JSON.stringify(laterRead).includes(submissionId));
  assert.equal(log.assignmentVersion, 2);
  assert.equal(log.handoff.assignmentVersion, 2);
  assert.equal(log.handoff.subgoalId, 'sg-b');
  const audit = good(await h.tool('math_project', { action: 'verification_reads', projectId: h.pid,
    runId: log.runId, submissionId: log.submissions[0].submissionId }));
  assert.equal(audit.coverage, 'not-needed', JSON.stringify(audit.reasons));
  assert.equal(audit.verifierSessionId, log.sessions.find(s => s.role === 'verifier').sessionId);
  assert.deepEqual(h.calls.core.filter(row => row.request.operation === 'gm_add').map(row => row.request.arguments.links.subgoal),
    ['sg-a', 'sg-b', 'sg-a', null]);
  const later = await deadline(second.promise, 'B session');
  const prompt = h.calls.send.find(s => s.sessionId === later.sessionId).text;
  assert.match(prompt, /Assignment 2 replaces 1.\nBound subgoal sg-b\nObjective \$B\$/);
  assert.ok(prompt.includes('Review of 1. The active assignment is 2.'));
  assert.ok(prompt.includes(report.repair_hints));
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
});

test('a saved rejection survives a round timeout while the original Worker is still speaking', options, async t => {
  const report = { verdict: 'wrong', verification_report: { summary: 'Missing case.', critical_errors: [],
    gaps: [{ location: 'Step 2', issue: 'The zero case is missing.' }] }, repair_hints: 'Treat zero separately.' };
  const h = await privateIntegration(t, { report, workerTurn: async (session, tool) => {
    if (session.workerIndex === 1) {
      good(await tool('fact_submit', { statement: 'For every real number $x$, $x^2 \\ge 0$.',
        proof: 'Divide by the square of the nonzero variable.' }, session.context));
      return hold.promise;
    }
    good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Still missing the zero case.' }, session.context));
  } }, { maxRounds: 2, roundDelaySeconds: 0, roundTimeoutSeconds: 10 });
  const hold = h.gate(), rename = fs.rename;
  await h.command('spawn', { task: 'Check the square bound.' });
  let expired = false;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (!expired && to.endsWith('/run.json') && JSON.parse(await fs.readFile(to)).submissions[0]?.state === 'rejected') {
      expired = true;
      t.mock.timers.tick(10000);
      t.mock.timers.reset();
    }
  });
  syncBuiltinESMExports();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const result = await h.dispatch();
    assert.ok(expired);
    assert.equal(result.status, 'completed');
    const retry = h.calls.send.find(s => h.hosts.get(s.sessionId).workerIndex === 2);
    assert.ok(retry.text.includes(report.repair_hints));
    assert.equal(h.calls.create.filter(c => c.agentId === 'saved-verifier').length, 1);
  } finally { hold.resolve(); t.mock.timers.reset(); hook.mock.restore(); syncBuiltinESMExports(); }
});

for (const reason of [undefined, null, 'incomplete', 'mixed']) {
  test('E07 X04 gap at equation (3), same session and recovery, classification ' + reason, options, async t => {
    const gap = { location: 'Equation (3)', issue: 'The equality in (3) assumes $x>0$.\n  The endpoint is missing.' };
    if (reason !== undefined && reason !== 'mixed') gap.reason = reason;
    const critical = reason === 'mixed' ? [
      { location: 'A', issue: 'The implication is reversed.', reason: 'incorrect' },
      { location: 'B', issue: 'Check source page $4$.', reason: 'unresolved' },
    ] : [];
    const report = { verdict: 'wrong', verification_report: { summary: 'Endpoint unproved.', critical_errors: critical, gaps: [gap] },
      repair_hints: 'Prove the endpoint separately.\n  Keep $x=0$.' };
    const h = await privateIntegration(t, { report, workerTurn: async (session, tool) => {
      if (session.workerIndex === 1 && session.turn === 1) {
        const response = good(await tool('fact_submit', { statement: 'Equation (3) holds for all $x\\ge 0$.',
          proof: 'Apply the displayed equality after division by $x$.', predecessors: [], glossary_introduces: {} }, session.context));
        assert.equal(response.pending, true);
      }
      if (session.workerIndex === 2) good(await tool('math_worker_handoff', { status: 'blocked', summary: 'The endpoint is not yet proved.' }, session.context));
    } }, { maxRounds: 2, roundDelaySeconds: 0 });
    await h.command('spawn', { task: 'Check the endpoint in (3).' });
    const result = await h.dispatch();
    const log = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', result.metadata.researchRunId, 'run.json')));
    assert.equal(log.submissions[0]?.state, 'rejected', JSON.stringify(log.error));
    assert.deepEqual(log.verifiedFactIds, []);
    const saved = JSON.parse(await fs.readFile(path.join(h.dataDir, log.submissions[0].reportFile)));
    if (reason === null) delete gap.reason;
    assert.deepEqual(saved, report);
    const [one, two] = log.sessions.filter(s => s.role === 'worker').map(s => s.sessionId);
    const responses = h.calls.send.filter(s => s.sessionId === one || s.sessionId === two);
    assert.deepEqual(responses.map(s => s.sessionId), [one, one, two]);
    for (const { text } of responses.slice(1)) {
      for (const term of [report.verification_report.summary, gap.location, gap.issue, report.repair_hints, ...critical.map(c => c.issue)]) {
        assert.equal(text.split(term).length, 2, text);
      }
      assert.equal(text.includes('Classification: incomplete.'), reason === 'incomplete');
      assert.equal(text.includes('This is not a refutation.'), reason === 'mixed');
      assert.ok(!text.includes('person-'));
    }
    assert.ok(!responses[1].text.includes('Check the endpoint in (3).'));
    assert.ok(responses[2].text.includes('Check the endpoint in (3).'));
  });
}

test('E07 a long review continues only for its author, attempt and unchanged source', options, async t => {
  const gaps = ['A', 'B', 'C'].map((letter, i) => ({
    location: 'Step ' + (i + 1), issue: letter.repeat((i < 2 ? 245 : 24) * 1024) + ' ∀x 🧮', reason: 'unresolved',
  }));
  const report = { verdict: 'wrong', verification_report: { summary: 'No endpoint justification.', critical_errors: [], gaps },
    repair_hints: 'Use the endpoint lemma.' };
  let id, pages = 0, observed;
  const h = await privateIntegration(t, { report, workerTurn: async (session, tool) => {
    try {
      if (session.turn === 1) {
        id = good(await tool('fact_submit', { statement: 'The endpoint is continuous.',
          proof: 'Apply the continuity criterion at the endpoint.', predecessors: [], glossary_introduces: {} }, session.context)).submissionId;
        return;
      }
      const text = h.calls.send.filter(s => s.sessionId === session.sessionId).at(-1).text;
      assert.ok(text.includes('This feedback is incomplete here.'));
      assert.ok(text.includes(id) && Buffer.byteLength(text) <= 512 * 1024);
      const read = (options = {}, ctx = session.context) => tool('math_worker_context',
        { section: 'review', submissionId: id, ...options }, ctx);
      assert.equal((await read({ submissionId: 'submission-' + randomUUID() })).isError, true);
      assert.equal((await read({}, h.main.context)).isError, true);
      let cursor, total = '', first, version;
      do {
        const result = await read(cursor ? { cursor } : {});
        const p = good(result);
        assert.ok(Buffer.byteLength(result.content[0].text) <= 32768);
        assert.equal(p.fragment.group, 'review');
        assert.equal(p.fragment.encoding, 'text');
        assert.equal(p.fragment.start, [...total].length);
        assert.equal(p.submissionId, id);
        total += p.fragment.text;
        cursor = p.nextCursor;
        first ??= cursor;
        version ??= p.readVersion;
        assert.equal(version, p.readVersion);
        assert.ok(++pages < 40);
      } while (cursor);
      assert.ok(total.includes(report.verification_report.summary) && total.includes(report.repair_hints));
      for (const { location, issue } of gaps) assert.ok(total.includes(location + ' — ' + issue));
      const root = h.calls.tasks.findLast(a => a.scope === 'session' && a.metadata?.researchRunId);
      const run = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', root.metadata.researchRunId, 'run.json')));
      const file = path.join(h.dataDir, run.submissions[0].reportFile);
      const before = await fs.readFile(file, 'utf8');
      try {
        await fs.writeFile(file, before.replace('Step 2', 'Step 9'));
        for (const reply of [await read({ cursor: first }), await read()]) {
          assert.equal(reply.isError, true);
          assert.equal(reply.details.error.code, 'WORKER_REVIEW_INTEGRITY');
          assert.doesNotMatch(JSON.stringify(reply), /Step 9|verification\.json/);
        }
        await fs.writeFile(file, '{');
        assert.equal((await read()).details.error.code, 'WORKER_REVIEW_INTEGRITY');
      } finally { await fs.writeFile(file, before); }
      good(await tool('math_worker_handoff', { status: 'blocked', summary: 'The endpoint remains unresolved.' }, session.context));
    } catch (e) { observed = e; throw e; }
  } });
  await h.command('spawn', { task: 'Check all endpoint arguments.' });
  const result = await h.dispatch();
  if (observed) throw observed;
  const log = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', result.metadata.researchRunId, 'run.json')));
  assert.equal(log.submissions[0]?.state, 'rejected', JSON.stringify(log.error));
  assert.ok(pages > 16, JSON.stringify(log.error));
  assert.equal(log.handoff.status, 'blocked');
  const failures = good(await h.tool('math_project', { action: 'doctor', projectId: h.pid })).runs[0].workerToolFailures;
  assert.equal(failures.length, 4);
  assert.ok(failures.slice(1).every(row => row.code === 'WORKER_REVIEW_INTEGRITY' && row.verificationState === 'rejected' && row.submissionId === id));
});

test('E02 E03 offline Pi request copies of the 557-character legacy and private Worker tasks',
  { ...options, skip: !process.env.HANA_SERVER_ROOT && 'requires matching local Pi distribution' }, async t => {
    const { offlineRequests } = await import('./helpers/pi-requests.mjs');
    const task = 'For every $x\\ge0$, prove (3).\n  除非 $x=0$。'.padEnd(553, 'x') + '末句 Ω';
    assert.equal(task.length, 557);
    for (const legacy of [true, false]) {
      let requests, error;
      const behavior = { workerTurn: async (session, tool) => {
        try {
          const { text } = h.calls.send.find(s => s.sessionId === session.sessionId);
          const name = 'math_worker_context';
          const definition = h.tools.get(name);
          requests = await offlineRequests({ text, tools: [{ name, label: name, description: definition.description,
            parameters: definition.parameters, execute: (_, args) => tool(name, args, session.context) }],
          calls: [{ name, arguments: { section: 'assignment' } }] });
          good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Need the endpoint case.' }, session.context));
        } catch (e) { error = e; throw e; }
      } };
      const h = legacy ? await fixture(t, behavior) : await privateIntegration(t, behavior);
      if (legacy) {
        h.sdk.capabilities = { get: async () => ({ capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: 'session' }] }) };
        const p = await h.create({ maxRounds: 1, roundDelaySeconds: 0 });
        good(await h.tool('math_assign', { task }, p.ctx));
        const run = good(await h.tool('math_project_main', { action: 'start', projectId: p.projectId }, p.ctx));
        await h.dispatch(row => row.payload?.runId === run.runId);
        await h.wait('task:' + run.taskId);
      } else {
        await h.command('spawn', { task });
        await h.dispatch();
      }
      if (error) throw error;
      assert.equal(requests.length, 2);
      const visible = message => typeof message.content === 'string' ? message.content.includes(task) : message.content.some(block => block.type === 'text' &&
        (message.role === 'toolResult' ? JSON.parse(block.text).task?.trimEnd() === task : block.text.includes(task)));
      const first = 1 + requests.findIndex(({ messages }) => messages.some(visible));
      assert.equal(first, legacy ? 2 : 1);
      assert.ok(visible(requests[1].messages.at(-1)));
      assert.equal(requests[1].messages.at(-1).toolCallId, 'call-1');
      t.diagnostic(`${legacy ? 'legacy' : 'private'}: first complete task in offline Pi request ${first}`);
    }
  });

test('E02 complete 128 KiB assignment first send and authorized tool pages have independent budgets', options, async t => {
  const task = '🧮'.repeat(32767) + 'end.';
  let first, restored = '', pages = 0, error;
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    try {
      first = h.calls.send.find(s => s.sessionId === session.sessionId).text;
      let cursor;
      do {
        const result = await tool('math_worker_context', { section: 'assignment', cursor: cursor ?? null }, session.context);
        const page = good(result);
        assert.ok(Buffer.byteLength(result.content[0].text) <= 32768);
        assert.equal(page.fragment.group, 'task');
        assert.equal(page.fragment.start, [...restored].length);
        restored += page.fragment.text;
        cursor = page.nextCursor;
        assert.ok(++pages <= 6);
      } while (cursor);
      good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Need the endpoint case.' }, session.context));
    } catch (e) { error = e; throw e; }
  } });
  assert.equal((await h.strict({ action: 'spawn', researcher: 'Iris', decision: (await h.status()).researchers[0].decision,
    task: task + '!' })).isError, true);
  const result = await h.command('spawn', { task });
  assert.equal(result.state, 'accepted');
  const root = await h.dispatch();
  if (error) throw error;
  assert.equal(root.status, 'completed');
  assert.ok(Buffer.byteLength(first) > 128 * 1024 && Buffer.byteLength(first) <= 512 * 1024);
  assert.equal(first.split(task).length, 2);
  assert.ok(pages > 4 && restored === task);
});

for (const route of ['known', 'keyword', 'definition']) {
  test('E04 E05 E06 same assignment via ' + route + ', only premises used go to review', options, async t => {
    const task = 'For every real $x$, show that $|x|=0$ implies $x=0$.';
    const statement = 'For real $x$, $|x|=0$ implies $x=0$.';
    const lemma = 'For real $x$, the absolute value satisfies $|x|^2=x^2$.';
    const proof = 'By definition, $|x|$ is either $x$ or $-x$. Both have square $x^2$.';
    let parent, verified, error;
    const h = await privateIntegration(t, { async verifierTurn(session, tool) {
      if (!parent || route !== 'known') return;
      const request = { path: 'facts/' + parent + '.md' };
      const receipt = await tool('math_material_read', request, session.context);
      assert.ok(good(receipt).content.includes(lemma));
      h.sdk.sessions.entries = async () => materialEntries(session.sessionId, 'math_material_read', request, receipt);
    }, workerTurn: async (session, tool) => {
      try {
        const use = async (name, args) => good(await tool(name, args, session.context));
        const prompt = h.calls.send.filter(s => s.sessionId === session.sessionId).at(-1).text;
        const seed = session.workerIndex === 1;
        assert.equal(session.turn, 1);
        assert.doesNotMatch(prompt, /fact_graph_map|gm_recent|fact_search|orient via/);
        if (!seed) assert.ok(prompt.includes(task));
        const predecessors = [];
        if (!seed && route !== 'definition') {
          let id = parent;
          if (route === 'keyword') {
            const unknown = await use('math_worker_context', { section: 'glossary', symbol: 'SyntheticPhi' });
            assert.equal(unknown.project, null); assert.equal(unknown.global, null);
            const empty = await use('fact_search', { query: 'noSuchSyntheticSymbol' });
            assert.deepEqual(empty.results, []);
            const hits = await use('fact_search', { query: 'absolute value' });
            id = hits.results[0].fact_id;
            assert.equal(id, parent);
          }
          const result = await use('fact_get', { fact_id: id });
          assert.ok(result.markdown.includes(lemma) && result.markdown.includes(proof));
          predecessors.push(id);
        }
        const candidate = seed ? { statement: lemma, proof } : { statement, proof: predecessors.length
          ? `Since $x$ is real, Fact ${parent} gives $x^2=|x|^2=0$. Thus $x=0$ in the real field.`
          : 'By definition $|x|=x$ if $x\\geq 0$ and $|x|=-x$ otherwise. Either equality forces $x=0$.' };
        const receipt = await use('fact_submit', { ...candidate, glossary_introduces: {}, predecessors });
        assert.equal(receipt.pending, true);
        assert.equal(receipt.accepted, false);
      } catch (e) { error = e; throw e; }
    } });
    const ipc = path.join(h.dataDir, 'research/core-calls');
    const baseline = await fs.readdir(ipc).catch(error => { if (error.code !== 'ENOENT') throw error; return []; });
    for (const next of ['Show the square identity.', task]) {
      const grant = await h.command('spawn', { task: next });
      assert.equal(grant.state, 'accepted');
      const root = await h.dispatch();
      if (error) throw error;
      assert.equal(root.status, 'completed');
      await t.waitFor(async () => assert.ok((await h.status()).remaining === 2), { timeout: 3000 });
      const fresh = (await h.status()).outstanding.filter(row => row.factId !== parent);
      assert.equal(fresh.length, 1);
      assert.match(fresh[0].factId, /^[a-f0-9]{16}$/);
      if (next === task) verified = fresh[0].factId; else parent = fresh[0].factId;
      if (supportsWorkerExchange) assert.deepEqual(await fs.readdir(ipc), baseline);
      if (route === 'known' && next === task) {
        const submissionId = h.calls.tools.findLast(call => call.name === 'fact_submit').result.details.submissionId;
        const audit = good(await h.tool('math_project', { action: 'verification_reads', projectId: h.pid,
          runId: root.metadata.researchRunId, submissionId }));
        assert.equal(audit.coverage, 'complete', JSON.stringify(audit.reasons));
        assert.partialDeepStrictEqual(audit.predecessors, [{ factId: parent, exactMatchCount: 1 }]);
      }
    }
    assert.ok(parent && verified && parent !== verified);
    const reviews = h.calls.send.filter(s => h.hosts.get(s.sessionId).agentId === 'saved-verifier');
    assert.equal(reviews.length, 2);
    assert.notEqual(reviews[0].sessionId, reviews[1].sessionId);
    assert.ok(reviews[1].text.includes(statement));
    const predecessors = JSON.parse(reviews[1].text.split('Canonical predecessors\n')[1].split('\n')[0]);
    assert.deepEqual(predecessors.map(p => p.fact_id), route === 'definition' ? [] : [parent]);
    const workerReads = h.calls.tools.map(c => c.name);
    assert.equal(workerReads.includes('fact_get'), route !== 'definition');
    assert.equal(workerReads.includes('fact_search'), route === 'keyword');
    assert.ok(!workerReads.includes('fact_graph_map'));
  });
}

test('F01 F02 F04 F09 the first Fact settles its own run; a fresh assignment can hand off a long report', options, async t => {
  const statement = 'For every real number $x$,\n\n$$x^2 \\ge 0.$$\n\n## Equality case\nEquality holds precisely at $x=0$.';
  const proof = 'Multiplying two real numbers of the same sign gives a nonnegative product. The product is zero exactly when a factor is zero.';
  const summary = '  Equality case:\n\n    $x=0$.\n' + '条件与例外 🧮 \\forall x\\in\\mathbb{R}\n'.repeat(940) + '\n  末句   ';
  const h = await privateIntegration(t, {}, { maxRounds: 2, roundDelaySeconds: 0 });
  const hold = h.behavior.holdWorker = h.gate(), verifier = h.behavior.holdVerifier = h.gate();
  const main = () => h.calls.send.filter(s => s.sessionId === h.main.sessionId);
  assert.equal(main().length, 1);
  const kickoff = main()[0].text;
  for (const token of ['Research the equality case.', 'Iris', 'Mode default.', 'Control review due', 'Strategic review due']) {
    assert.equal(kickoff.split(token).length, 2, token);
  }
  const goal = good(await h.strict({ action: 'status' }, 'math_team_goal'));
  assert.ok(goal.due.control.notified && goal.due.audit.notified);
  assert.doesNotMatch(JSON.stringify(goal), /worker-1|provider|saved-main|callToken|sessionId|privatePool|person-|sessionPath|waiting/);
  for (const patch of [{ generation: null }, { goalId: null }, { force: true }, { controlAt: goal.due.control.at - 1 }]) {
    const invalid = await h.strict({ action: 'acknowledge', goalId: goal.goalId, generation: goal.generation,
      controlAt: goal.due.control.at, ...patch }, 'math_team_goal');
    assert.equal(invalid.isError, true, JSON.stringify(patch));
  }
  good(await h.strict({ action: 'acknowledge', goalId: goal.goalId, generation: goal.generation,
    controlAt: goal.due.control.at, auditAt: goal.due.audit.at }, 'math_team_goal'));
  const task = 'Prove the square bound.', subgoalId = 'sg-square';
  good(await h.raw({ action: 'create', subgoalId, title: 'Classify equality cases.' }, 'math_team_subgoal'));
  await h.command('spawn', { task, subgoalId });
  const first = h.calls.tasks.find(row => row.scope === 'session' && row.metadata?.researchRunId);
  const job = h.dispatch();
  const worker = await h.wait('worker-send');
  const use = (name, args) => h.tool(name, args, worker.context);
  const candidate = { statement, proof, predecessors: [], glossary_introduces: {} };
  const change = { action: 'steer', researcher: 'Iris', decision: (await h.status()).researchers[0].decision,
    reassign: true, task: 'Try a different route.' };
  let id;
  try {
    const refused = good(await use('fact_submit', { ...candidate, proof: 'TODO' }));
    assert.deepEqual([refused.pending, refused.precheck.passed], [false, false]);
    const submitted = good(await use('fact_submit', candidate));
    assert.deepEqual([submitted.pending, submitted.accepted], [true, false]);
    assert.match(submitted.nextAction, /End this turn/);
    const review = await h.wait('verifier-send');
    assert.equal(review.agentId, 'saved-verifier');
    assert.equal((await h.status()).researchers[0].status, 'verifying');
    assert.equal(good(await h.strict(change)).state, 'pending');
    for (const [name, args] of [
      ['fact_search', { query: 'square' }], ['gm_add', { kind: 'direction', claim: 'Too late' }],
      ['math_worker_context', { section: 'review', submissionId: submitted.submissionId }],
      ['fact_submit', candidate], ['math_worker_handoff', { status: 'blocked', summary: 'Waiting.' }],
    ]) {
      const denied = await use(name, args);
      assert.equal(denied.isError, true, name);
      assert.equal(denied.details.error.code, name === 'math_worker_handoff' ? 'HANDOFF_SUBMISSION_PENDING' : 'SUBMISSION_ALREADY_PENDING', name);
    }
    verifier.resolve();
    await t.waitFor(() => assert.ok(main().length > 1), { timeout: 3000 });
    const writes = h.calls.core.filter(c => c.request.operation === 'fact_submit');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].request.context.author, 'Iris');
    assert.equal(writes[0].request.verification.verifierSessionId, review.sessionId);
    id = writes[0].envelope.result.fact_id;
    assert.match(id, /^[a-f0-9]{16}$/);
    assert.deepEqual(h.calls.core.filter(c => c.request.operation === 'fact_get').map(c => c.envelope.result.fact_id), [id]);
    assert.equal(main()[1].text, 'Verified Fact ' + id + '\n' + statement);
    assert.deepEqual([worker.streaming, worker.turn, (await h.sdk.tasks.get(first.taskId)).status], [true, 1, 'pending']);
    const afterFact = await h.status();
    assert.equal(afterFact.remaining, 1);
    assert.equal(afterFact.researchers[0].status, 'cleanup');
    assert.equal(afterFact.researchers[0].decision, undefined);
    const diag = h.research.projectWorkerDiagnostic(h.pid, first.metadata.researchRunId);
    assert.ok(diag.workerToolFailures.some(row => row.tool === 'fact_search' && row.submissionId === submitted.submissionId
      && row.verificationState === 'verifying'));
    const canonical = good(await h.raw({ fact_id: id }, 'fact_get'));
    assert.ok(canonical.markdown.includes(statement));
  } finally { verifier.resolve(); hold.resolve(); }
  const completed = await job;
  assert.equal(completed.status, 'completed');
  assert.equal(completed.result.handoffRecorded, false);
  await t.waitFor(async () => assert.equal((await h.status()).remaining, 2));
  const replay = (await h.strict(change)).details;
  assert.deepEqual([replay.state, replay.replayed, replay.version], ['undelivered', true, undefined]);
  assert.equal(await fs.readFile(path.join(worker.cwd, 'TASK.md'), 'utf8'), task + '\n');
  assert.equal(worker.turn, 1);
  assert.equal(h.calls.create.filter(c => c.agentId.startsWith('hmr-')).length, 1);
  assert.equal(h.calls.create.filter(c => c.agentId === 'saved-verifier').length, 1);
  assert.deepEqual(h.calls.abort, []);
  assert.ok(!h.calls.core.some(c => ['fact_search', 'gm_add'].includes(c.request.operation)));
  assert.equal(h.calls.core.filter(c => c.request.operation === 'prepare_submission').length, 2);
  assert.deepEqual((await h.status()).outstanding.map(row => row.factId), [id]);
  assert.equal(main().length, 2);
  assert.partialDeepStrictEqual(good(await h.strict({ action: 'status' }, 'math_team_goal')), { goalId: goal.goalId, state: 'active' });
  assert.equal(good(await h.raw({ action: 'get', subgoalId }, 'math_team_subgoal')).subgoal.status, 'active');

  h.behavior.workerTurn = async (session, tool) => {
    good(await tool('math_worker_handoff', { status: 'completed', summary, fact_ids: [id] }, session.context));
  };
  assert.equal((await h.command('spawn', { task: 'Report the equality case.' })).version, 2);
  const root = await h.dispatch();
  assert.notEqual(root.metadata.researchRunId, first.metadata.researchRunId);
  assert.equal(root.status, 'completed');
  assert.ok(root.result.handoffRecorded && !root.result.summary);
  await t.waitFor(() => assert.ok(main().length > 2), { timeout: 3000 });
  assert.equal(main().length, 3);
  assert.ok(main()[2].text === `Iris · Assignment 2 · completed\nVerified Fact IDs ${id}\nAvailable capacity 2 / 2\n\n${summary}`);
  assert.ok(!main().some(s => Object.hasOwn(s, 'deliverAs')));
  const run = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', root.metadata.researchRunId, 'run.json')));
  assert.ok(run.handoff.summary === summary);
  const dir = path.join(h.dataDir, 'research/main-events', h.pid);
  const readReceipts = async () => Promise.all((await fs.readdir(dir)).filter(file => file.endsWith('.json'))
    .map(async file => JSON.parse(await fs.readFile(path.join(dir, file)))));
  await t.waitFor(async () => assert.ok((await readReceipts()).filter(r => r.attempts[0]?.state === 'accepted').length === 2));
  assert.equal((await h.status()).remaining, 2);
  let cursor, joined = '', pages = 0;
  do {
    const result = await h.strict({ action: 'status', cursor: cursor ?? null });
    const page = good(result);
    assert.ok(Buffer.byteLength(result.content[0].text) <= 32768);
    if (page.fragment?.group === 'outstanding') {
      assert.equal(page.fragment.field, 'report');
      joined += page.fragment.text;
    }
    cursor = page.nextCursor;
    assert.ok(++pages < 10);
  } while (cursor);
  assert.ok(pages > 1 && joined.endsWith(summary) && !joined.includes('Available capacity'));
  const receipts = await readReceipts();
  assert.deepEqual(receipts.map(r => r.source.kind).sort(), ['fact_accepted', 'worker_handoff']);
  assert.ok(receipts.every(r => !r.source.summary && !r.source.statement));
  assert.ok(receipts.every(r => r.attempts.length === 1 && r.attempts[0].sessionId === h.main.sessionId && !r.processed));
});

test('1.1.3 empty-text turn after fact_submit resumes the same Worker session on rejection', options, async t => {
  const wrong = {
    verdict: 'wrong',
    verification_report: {
      summary: 'Missing sign check.',
      critical_errors: [{ location: 'Step 1', issue: 'Sign of the product is not justified.' }],
      gaps: [],
    },
    repair_hints: 'Check sign.',
  };
  const sessions = [];
  const h = await privateIntegration(t, {
    report: wrong,
    workerTurn: async (session, tool) => {
      sessions.push([session.sessionId, session.turn]);
      if (session.turn === 1) {
        const sub = good(await tool('fact_submit', {
          statement: 'For every real number $x$, $x^2 \\ge 0$.',
          proof: 'Multiplying two real numbers of the same sign gives a nonnegative product, and the zero case gives zero directly.',
          predecessors: [],
          glossary_introduces: {},
        }, session.context));
        assert.equal(sub.pending, true);
        return '';
      }
      good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Needs extra hypothesis.' }, session.context));
    },
  }, { maxRounds: 2, roundDelaySeconds: 0 });
  await h.command('spawn', { task: 'Prove the claim.' });
  const done = await h.dispatch();
  assert.equal(done.status, 'completed');
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0][0], sessions[1][0]);
  assert.deepEqual(sessions.map(s => s[1]), [1, 2]);
});

test('G14 project status and Director reads preserve complete roster entries across pages', options, async t => {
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
  const team = cursor => h.strict({ action: 'status', cursor });
  for (const request of [status, read, team]) {
    const first = await request(null);
    const { nextCursor, researchers } = good(first);
    assert.ok(Buffer.byteLength(first.content[0].text) <= 32768);
    assert.ok(nextCursor);
    const last = await request(nextCursor);
    assert.ok(Buffer.byteLength(last.content[0].text) <= 32768);
    assert.equal(good(last).hasMore, false);
    assert.deepEqual([...researchers, ...last.details.researchers].map(row => row.description), descriptions);
  }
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
});

test('C03 C08 F01 only public roster changes reach Main, mode changes preserve actual due points', options, async t => {
  const h = await privateIntegration(t);
  const main = () => h.calls.send.filter(s => s.sessionId === h.main.sessionId);
  const goal = () => h.strict({ action: 'status' }, 'math_team_goal').then(good);
  const before = await goal();
  const decision = (await h.status()).researchers[0].decision;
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
  await t.waitFor(() => assert.equal(main().length, 2));
  const update = main()[1].text;
  assert.match(update, /^Roster update\. Iris .*Cost 2/);
  assert.ok(update.includes('controlAt=' + before.due.control.at) && update.includes('auditAt=' + before.due.audit.at));
  assert.doesNotMatch(update, /保密|Verify sign|person-|provider|worker-1/);
  await change({ romanName: 'Joy' });
  await t.waitFor(() => assert.equal(main().length, 3));
  assert.match(main()[2].text, /authorized roster has changed/);
  assert.match(main()[2].text, /Joy —/);
  assert.doesNotMatch(main()[2].text, /Iris/);
  assert.equal((await h.strict({ action: 'spawn', researcher: 'Iris', decision, task: 'Old command' })).isError, true);
  const modified = await h.project.privateProjectSettings('authorize', { expectedRevision: (await h.status()).revision,
    researchers: ['Joy'], projectId: h.pid, capacity: 4 }, () => {});
  assert.equal(modified.remaining, 4);
  await t.waitFor(() => assert.equal(main().length, 4));
  assert.match(main()[3].text, /point limit changed. Available capacity 4 \/ 4/);
  assert.doesNotMatch(main()[3].text, /Joy/);
  const result = good(await h.tool('math_project', { action: 'set_research_mode', projectId: h.pid, researchMode: 'focused' }));
  assert.equal(result.researchMode, 'focused');
  await t.waitFor(() => assert.equal(main().length, 5));
  assert.match(main()[4].text, /The research mode changed/);
  assert.match(main()[4].text, /Mode focused/);
  assert.doesNotMatch(main()[4].text, /dispatch idle|wait\(|continue_work|worker-1|Roster update/);
  assert.deepEqual((await goal()).due, before.due);
});

test('X02 D21 explicit child grants share the last point but never share visits or tasks', options, async t => {
  const h = await privateIntegration(t);
  const plan = args => h.strict(args, 'math_team_subgoal');
  const staff = (expectedRevision, researchers, suspended = []) => h.project.privateProjectSettings('authorize',
    { projectId: h.pid, researchers, suspended, capacity: 1, expectedRevision }, () => {});
  const subgoalId = 'sg-child', description = 'For x ≥ 0, characterize equality in the bound $x^2≥0$.';
  good(await plan({ action: 'create', subgoalId, title: 'Equality', description }));
  const delegate = { action: 'delegate', subgoalId, brief: 'Prove the converse too.' };
  for (const choice of [{}, { researchers: ['Sage'] }]) assert.equal((await plan({ ...delegate, ...choice })).isError, true);
  assert.equal([...h.hosts.values()].filter(s => s.agentId === 'saved-main').length, 1);
  await staff(1, ['Iris', 'Sage']);
  const child = good(await plan({ ...delegate, researchers: ['Sage'] }));
  const main = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s !== h.main);
  const call = (args, name = 'math_team_main') => h.tool(name, args, main.context);
  const childState = async () => good(await call({ action: 'status' }));
  const kickoff = h.calls.send.find(a => a.sessionId === main.sessionId).text;
  assert.ok(kickoff.includes(description) && kickoff.includes(delegate.brief) && kickoff.includes(h.pid), kickoff);
  assert.match(kickoff, /Sage/);
  assert.doesNotMatch(kickoff, /Iris|worker-[0-9]|person-|机密/);
  assert.ok(main.toolNames.includes('math_child_subgoal') && !main.toolNames.includes('math_team_subgoal'));
  assert.deepEqual(h.tools.get('math_child_subgoal').parameters.properties.action.enum, ['create','update','solve','abandon','reopen','list','get']);
  assert.equal((await call({ action: 'list' }, 'math_team_subgoal')).isError, true);
  good(await call({ action: 'list' }, 'math_child_subgoal'));
  assert.doesNotMatch(JSON.stringify(child), /SessionId|workerId|person-|saved-worker|Iris/);
  const notices = () => h.calls.send.filter(row => row.sessionId === main.sessionId && row.text.includes('authorized roster has changed'));
  await staff(2, ['Iris', 'Sage'], ['Sage']);
  await t.waitFor(() => assert.equal(notices().length, 1));
  assert.match(notices()[0].text, /Sage .*suspended/);
  await staff(3, ['Iris', 'Sage']);
  await t.waitFor(() => assert.equal(notices().length, 2));
  assert.match(notices()[1].text, /Sage .*available/);
  const info = await childState();
  assert.equal(info.revision, 3);
  assert.deepEqual(info.researchers.map(m => m.romanName), ['Sage']);
  const [a, b] = await Promise.all([
    h.raw({ action: 'spawn', researcher: 'Iris', decision: (await h.status()).researchers[0].decision, task: 'Only for parent.' }),
    call({ action: 'spawn', researcher: 'Sage', decision: info.researchers[0].decision, task: 'Only for child.' }),
  ]);
  assert.deepEqual([a.details.state, b.details.state].sort(), ['accepted', 'refused'], JSON.stringify([a.details,b.details]));
  assert.equal((await childState()).remaining, 0);
  assert.equal((await h.status()).remaining, 0);
  assert.doesNotMatch(JSON.stringify(await childState()), /Only for parent|Iris/);
  assert.doesNotMatch(JSON.stringify(await h.status()), /Only for child/);
  await staff(4, ['Iris']);
  await staff(5, ['Iris', 'Sage']);
  assert.deepEqual((await childState()).researchers, []);
  assert.equal((await h.pool.roster(child.childProjectId)).remaining, 0);
  const restored = createPrivatePool(h.sdk);
  assert.deepEqual((await restored.roster(child.childProjectId)).researchers, []);
  assert.equal((await restored.roster(h.pid)).remaining, 0);
  const guidance = 'Check x = 0.\n  Keep {{message}} literally.  ';
  const receipt = good(await plan({ action: 'subproject_message', subgoalId, message: guidance }));
  assert.equal(receipt.accepted, true);
  assert.doesNotMatch(JSON.stringify(receipt), /sessionId|delivered/);
  assert.ok(h.calls.send.some(row => row.sessionId === main.sessionId && row.text.endsWith(guidance)));
  good(await plan({ action: 'create', subgoalId: 'sg-alone', title: 'A separate lemma' }));
  const solo = good(await plan({ ...delegate, subgoalId: 'sg-alone', brief: description, researchers: [] }));
  const alone = await restored.roster(solo.childProjectId);
  assert.deepEqual(alone.researchers, []);
  assert.equal(alone.remaining, 0);
});

test('F10 F13 replacement Main inherits pending reviews, in-flight work and prior reports without duplicate sends', options, async t => {
  const summary = 'The boundary at zero remains open.';
  const started = deferred();
  const h = await privateIntegration(t, { workerTurn: async (session, tool) => {
    if (session.workerIndex === 2) {
      started.resolve();
      await hold.promise;
    }
    good(await tool('math_worker_handoff', { status: 'blocked',
      summary: session.workerIndex === 1 ? summary : 'The strict bound needs a uniform gap.' }, session.context));
  } });
  const hold = h.gate();
  const { pid: projectId, main, hosts, calls } = h;
  const first = good(await h.raw({ action: 'status' }, 'math_team_goal'));
  const ack = { action: 'acknowledge', generation: first.generation, goalId: first.goalId, controlAt: first.due.control.at };
  good(await h.raw(ack, 'math_team_goal'));
  await h.command('spawn', { task: 'Investigate endpoints.' });
  assert.equal((await h.dispatch()).status, 'completed');
  await t.waitFor(async () => assert.equal((await h.status()).outstanding?.[0].delivery, 'accepted'));
  await h.command('spawn', { task: 'Prove the strict bound.' });
  const running = h.dispatch();
  await deadline(started.promise, 'second Worker started');
  const oldCount = main.turn;
  const next = good(await h.tool('math_goal', { action: 'resume', newMain: true, projectId }));
  assert.equal(next.state, 'active');
  const successor = [...hosts.values()].find(s => s.agentId === 'saved-main' && s !== main);
  const invoke = (name, args) => h.tool(name, args, successor.context);
  const prompt = await h.wait('main-send:' + successor.sessionId + ':1');
  assert.equal(main.turn, oldCount);
  const current = good(await invoke('math_team_goal', { action: 'status' }));
  assert.equal(current.due.control, null);
  assert.equal(current.due.audit.at, first.due.audit.at);
  assert.ok(current.generation > first.generation);
  const review = { action: 'acknowledge', generation: current.generation, goalId: current.goalId, auditAt: first.due.audit.at };
  assert.equal((await h.raw(review, 'math_team_goal')).isError, true);
  assert.equal((await invoke('math_team_goal', { ...review, generation: first.generation })).isError, true);
  const state = good(await invoke('math_team_main', { action: 'status' }));
  assert.equal(state.remaining, 1);
  assert.ok(state.outstanding[0].report.endsWith(summary));
  assert.equal(state.researchers[0].version, 2);
  assert.ok(prompt.text.includes('Iris · Assignment 1'));
  assert.match(prompt.text, /Iris.*Assignment 2.*Prove the strict bound/);
  assert.match(prompt.text, /Strategic review due/);
  assert.doesNotMatch(prompt.text, /Control review due|The boundary|person-|saved-worker|worker-1|机密/);
  good(await invoke('math_team_goal', review));
  assert.equal(calls.send.filter(r => r.sessionId === successor.sessionId).length, 1);
  hold.resolve();
  assert.equal((await running).status, 'completed');
  const done = await h.wait('main-send:' + successor.sessionId + ':2');
  assert.match(done.text, /Iris · Assignment 2/);
  assert.ok(done.text.endsWith('The strict bound needs a uniform gap.'));
  assert.equal(main.turn, oldCount);
  const team = async () => good(await invoke('math_team_main', { action: 'status' }));
  assert.equal((await team()).remaining, 2);
  const { profileId, revision } = h.profiles.Iris;
  await h.pool.saveProfile({ profileId, expectedRevision: revision, changes: { romanName: 'June' } }, h.operator);
  const renamed = await team();
  const original = renamed.outstanding?.find(r => r.version === 1);
  assert.equal(original?.researcher, 'June');
  assert.match(original.report, /^June · Assignment 1/);
  assert.ok(original.report.endsWith(summary));
  const grant = (expectedRevision, researchers) => h.project.privateProjectSettings('authorize',
    { projectId, expectedRevision, researchers, capacity: 2 }, () => {});
  const revoked = await grant(renamed.revision, []);
  await grant(revoked.revision, ['June']);
  assert.equal((await team()).outstanding, undefined);
});

test('F10 F13 a failed Main turn, compaction and deferred restart preserve accepted handoffs and skipped reviews', options, async t => {
  const summary = 'This route fails at the endpoint.';
  const h = await privateIntegration(t, { deferHistoricalWork: true, workerTurn: async (session, tool) => {
    good(await tool('math_worker_handoff', { status: 'blocked', summary }, session.context));
  } });
  const goal = async () => good(await h.raw({ action: 'status' }, 'math_team_goal'));
  const first = await goal();
  await h.command('spawn', { task: 'Test the endpoint.' });
  assert.equal((await h.dispatch()).status, 'completed');
  await t.waitFor(async () => assert.equal((await h.status()).outstanding?.[0].delivery, 'accepted'));
  await h.emit(h.main, { type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'error' }] });
  await h.emit(h.main, { type: 'error', source: 'session:send' });
  const before = h.main.turn;
  h.main.compacting = true;
  await h.emit(h.main, { type: 'compaction_start' });
  assert.deepEqual((await goal()).due, first.due);
  h.main.compacting = false;
  await h.emit(h.main, { type: 'compaction_end' });
  assert.ok((await h.status()).outstanding[0].report.endsWith(summary));
  assert.equal(h.main.turn, before);
  good(await h.raw({ action: 'pause' }, 'math_team_goal'));
  const broken = path.join(h.dataDir, POOL_ROOT, 'requests', h.pid, 'd00000000000000000000.json');
  await fs.writeFile(broken, 'unreadable request');
  await h.restart();
  assert.ok((await h.status()).outstanding?.[0].report.endsWith(summary));
  assert.equal(h.main.turn, before);
  const resumed = good(await h.tool('math_goal', { action: 'resume', projectId: h.pid }));
  assert.equal(resumed.state, 'active');
  const wake = await h.wait('main-send:' + h.main.sessionId + ':' + (before + 1));
  assert.ok(wake.text.includes('Iris · Assignment 1') && !wake.text.includes(summary));
  assert.ok(wake.text.includes('controlAt=' + first.due.control.at));
  assert.ok(wake.text.includes('auditAt=' + first.due.audit.at));
  assert.equal((await goal()).generation, resumed.generation);
  const current = await h.status();
  assert.ok(current.unconfirmedResults);
  assert.equal(await fs.readFile(broken, 'utf8'), 'unreadable request');
  assert.equal(current.outstanding.length, 1);
  assert.equal(current.outstanding[0].delivery, 'accepted');
  assert.ok(current.outstanding[0].report.endsWith(summary));
  assert.equal(h.main.turn, before + 1);
});

test('cross-project concurrent dispatch shares one hmr-* instance, tags session titles, and isolates targeted stops', options, async t => {
  const arrived1 = deferred(), arrived2 = deferred();
  const gate1 = deferred(), gate2 = deferred();
  let pid2;
  const h = await privateIntegration(t, {
    workerTurn: async (session, tool) => {
      if (session.cwd.includes(h.pid)) {
        arrived1.resolve(session);
        await gate1.promise;
        return 'Project 1 interrupted turn.';
      }
      assert.ok(pid2 && session.cwd.includes(pid2));
      arrived2.resolve(session);
      await gate2.promise;
      good(await tool('math_worker_handoff', { status: 'blocked', summary: 'Project 2 completed cleanly.' }, session.context));
    },
  });

  const titleUpdates = [];
  h.sdk.sessions.update = async req => {
    titleUpdates.push(clone(req));
    const row = h.hosts.get(req.sessionId);
    if (row) row.title = req.title;
    return { ok: true, sessionId: req.sessionId, session: row ? { ...row, title: req.title } : { sessionId: req.sessionId, title: req.title } };
  };

  const queued2 = good(await h.tool('math_project', {
    action: 'create',
    problem: 'Second independent project problem.',
    workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 },
    researchers: ['Iris'],
    capacity: 2,
  }));
  pid2 = queued2.projectId;
  await h.dispatchSchedule(row => row.payload?.projectId === pid2);
  assert.equal((await h.wait('task:' + queued2.taskId)).status, 'completed');
  const main2 = [...h.hosts.values()].find(s => s.agentId === 'saved-main' && s.cwd.includes(pid2));
  assert.ok(main2 && main2 !== h.main);
  const raw2 = (args, name = 'math_team_main') => h.tool(name, args, main2.context);
  const strict2 = (args, name = 'math_team_main') => raw2(padStrictNullableFields(args, strictifyJsonSchema(h.tools.get(name).parameters)), name);
  const status2 = async () => good(await strict2({ action: 'status' }));
  const command2 = async (action, data) => {
    const researcher = data?.researcher ?? 'Iris';
    const member = (await status2()).researchers.find(row => row.romanName === researcher);
    return good(await strict2({ action, researcher, decision: action === 'stop' ? member.stopDecision : member.decision, ...data }));
  };

  const [spawn1, spawn2] = await Promise.all([
    h.command('spawn', { task: 'Project 1 task.', displayTitle: 'Bound one' }),
    command2('spawn', { task: 'Project 2 task.', displayTitle: 'Bound two' }),
  ]);
  assert.equal(spawn1.state, 'accepted', JSON.stringify(spawn1));
  assert.equal(spawn2.state, 'accepted', JSON.stringify(spawn2));
  assert.equal(h.privateSdk.created.length, 1);

  const root1 = h.calls.tasks.findLast(a => a.scope === 'session' && a.parentSessionId === h.main.sessionId && a.metadata?.researchRunId);
  const root2 = h.calls.tasks.findLast(a => a.scope === 'session' && a.parentSessionId === main2.sessionId && a.metadata?.researchRunId);
  assert.ok(root1 && root2 && root1.taskId !== root2.taskId);

  const run1 = h.dispatchSchedule(row => row.payload?.runId === root1.metadata.researchRunId).then(() => h.wait('task:' + root1.taskId));
  const run2 = h.dispatchSchedule(row => row.payload?.runId === root2.metadata.researchRunId).then(() => h.wait('task:' + root2.taskId));
  try {
    const [session1, session2] = await Promise.all([
      deadline(arrived1.promise, 'project 1 worker started'),
      deadline(arrived2.promise, 'project 2 worker started'),
    ]);
    assert.equal(session1.agentId, session2.agentId);
    assert.match(session1.agentId, /^hmr-[a-f0-9]{40}$/);
    assert.notEqual(session1.sessionId, session2.sessionId);
    assert.notEqual(session1.cwd, session2.cwd);
    assert.equal(session1.cwd, path.join(h.dataDir, 'context/projects', h.pid, 'workers', h.profiles.Iris.profileId));
    assert.equal(session2.cwd, path.join(h.dataDir, 'context/projects', pid2, 'workers', h.profiles.Iris.profileId));
    assert.equal(h.privateSdk.created.length, 1);

    await t.waitFor(() => {
      assert.ok(titleUpdates.some(u => u.sessionId === session1.sessionId));
      assert.ok(titleUpdates.some(u => u.sessionId === session2.sessionId));
    }, { timeout: 5000 });
    assert.equal(titleUpdates.findLast(u => u.sessionId === session1.sessionId).title, `Iris · ${shortProjectTag(h.pid)} · Bound one`);
    assert.equal(titleUpdates.findLast(u => u.sessionId === session2.sessionId).title, `Iris · ${shortProjectTag(pid2)} · Bound two`);

    const stopReq1 = { action: 'stop', researcher: 'Iris', decision: (await h.status()).researchers[0].stopDecision };
    const stopped1 = good(await h.strict(stopReq1));
    assert.equal(stopped1.state, 'stop-requested');
    assert.deepEqual(stopped1.pending, [{ researcher: 'Iris', state: 'delivered' }]);
    assert.equal((await status2()).researchers[0].status, 'started');

    gate1.resolve();
    const task1 = await run1;
    assert.equal(task1.status, 'failed');
    await t.waitFor(async () => assert.equal((await h.status()).remaining, 2), { timeout: 5000 });
    assert.equal(good(await h.strict(stopReq1)).state, 'settled');
    const run1Log = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', root1.metadata.researchRunId, 'run.json'), 'utf8'));
    assert.equal(run1Log.state, 'stopped');

    assert.equal((await status2()).researchers[0].status, 'started');
    assert.equal((await status2()).remaining, 1);
    assert.equal(h.calls.abort.includes(session2.sessionId), false);

    gate2.resolve();
    const task2 = await run2;
    assert.equal(task2.status, 'completed', JSON.stringify(task2));
    await t.waitFor(async () => assert.equal((await status2()).remaining, 2), { timeout: 5000 });
    const final2 = await status2();
    assert.equal(final2.outstanding?.length, 1);
    assert.ok(final2.outstanding[0].report.endsWith('Project 2 completed cleanly.'));
    assert.equal((await h.status()).outstanding, undefined);
  } finally {
    gate1.resolve();
    gate2.resolve();
  }
});

test('schemaVersion 1 instance recovers cleanly across restart and a fresh dispatch creates schemaVersion 2 without altering v1', options, async t => {
  const sha = value => createHash('sha256').update(value).digest('hex');
  const h = await privateIntegration(t);
  const iris = h.profiles.Iris;
  const body = researcherPrompts(iris);
  const prompts = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, sha(v)]));
  const v1Hash = sha(JSON.stringify([h.pid, iris.profileId, iris.romanName, iris.model.provider, iris.model.id, iris.thinkingLevel ?? null, prompts]));
  const v1AgentId = 'hmr-' + v1Hash.slice(0, 40);

  h.behavior.holdWorker = h.gate();
  const { decision } = (await h.status()).researchers[0];
  await h.command('spawn', { task: 'Legacy v1 assignment.', decision });
  const job = h.dispatch();
  const workerSession = await h.wait('worker-send');
  const initialV2AgentId = workerSession.agentId;
  assert.notEqual(initialV2AgentId, v1AgentId);
  const { researchRunId } = h.calls.tasks.findLast(a => a.scope === 'session' && a.metadata?.researchRunId).metadata;
  good(await h.raw({ action: 'pause' }, 'math_team_goal'));

  const files = [
    'research/runs/' + researchRunId + '/run.json',
    'research/projects/' + h.pid + '/project.json',
    POOL_ROOT + '/index.json',
    POOL_ROOT + '/requests/' + h.pid + '/' + decision + '.json',
  ].map(name => path.join(h.dataDir, name));
  const before = await Promise.all(files.map(file => fs.readFile(file, 'utf8')));
  await h.close();
  await job;

  await fs.rm(path.join(h.dataDir, POOL_ROOT, 'instances', `${initialV2AgentId}.json`));
  const idx = h.agents.findIndex(a => a.id === initialV2AgentId);
  if (idx >= 0) h.agents.splice(idx, 1);
  h.privateSdk.configs.delete(initialV2AgentId);
  h.privateSdk.profiles.delete(initialV2AgentId);
  h.privateSdk.created.length = 0;

  await h.sdk.agents.createFromRole({ id: v1AgentId, roleId: 'worker', name: iris.displayName, importMemory: false });
  await h.sdk.agents.update({ agentId: v1AgentId, memoryPolicy: { enabled: false } });
  await h.sdk.agents.updateConfig({
    agentId: v1AgentId,
    partial: { agent: { name: iris.displayName, latinName: iris.romanName, latinNameSource: 'user' }, tool_call_mode: 'full', models: { chat: iris.model } },
  });
  h.privateSdk.put(v1AgentId, 'identity.md', body.identity);
  h.privateSdk.put(v1AgentId, 'AGENTS.md', body.agentsMd);

  const v1MarkerPath = path.join(h.dataDir, POOL_ROOT, 'instances', `${v1AgentId}.json`);
  const v1MarkerRaw = JSON.stringify({ schemaVersion: 1, projectId: h.pid, profileId: iris.profileId, agentId: v1AgentId, hash: v1Hash, state: 'ready' });
  await fs.writeFile(v1MarkerPath, v1MarkerRaw);

  const v1AgentBefore = clone(h.agents.find(a => a.id === v1AgentId));
  const v1ConfigBefore = clone(h.privateSdk.configs.get(v1AgentId));
  const v1ProfileBefore = clone(h.privateSdk.profiles.get(v1AgentId));

  const runRecord = JSON.parse(before[0]);
  runRecord.selections.worker.agentId = v1AgentId;
  for (const s of runRecord.sessions) {
    if (s.role === 'worker') {
      s.agentId = v1AgentId;
      if (s.binding) s.binding.agentId = v1AgentId;
    }
  }
  before[0] = JSON.stringify(runRecord);
  h.hosts.get(workerSession.sessionId).agentId = v1AgentId;
  await Promise.all(files.map((file, i) => fs.writeFile(file, before[i])));
  h.behavior.holdWorker = null;

  await h.restart();
  const recovered = JSON.parse(await fs.readFile(files[0], 'utf8'));
  assert.equal(recovered.state, 'interrupted');
  assert.equal(recovered.selections.worker.agentId, v1AgentId);
  assert.deepEqual(await researcherStatus(h.sdk, recovered.selections.worker), {
    role: 'worker', agentId: v1AgentId, appEnabled: true, resolvedMode: 'full', disabledTools: [],
  });

  good(await h.tool('math_goal', { action: 'resume', projectId: h.pid }));
  await t.waitFor(async () => assert.equal((await h.status()).outstanding?.length, 1), { timeout: 5000 });
  const afterRecovery = await h.status();
  assert.equal(afterRecovery.remaining, 2);
  assert.match(afterRecovery.outstanding[0].report, /Iris .*Assignment 1 .*interrupted/);

  const freshSpawn = await h.command('spawn', { task: 'Fresh v2 assignment.' });
  assert.equal(freshSpawn.state, 'accepted', JSON.stringify(freshSpawn));
  const freshRoot = await h.dispatch();
  assert.equal(freshRoot.status, 'completed', JSON.stringify(freshRoot));

  const freshRun = JSON.parse(await fs.readFile(path.join(h.dataDir, 'research/runs', freshRoot.metadata.researchRunId, 'run.json'), 'utf8'));
  const v2AgentId = freshRun.selections.worker.agentId;
  assert.equal(v2AgentId, initialV2AgentId);
  assert.notEqual(v2AgentId, v1AgentId);

  const v2Marker = JSON.parse(await fs.readFile(path.join(h.dataDir, POOL_ROOT, 'instances', `${v2AgentId}.json`), 'utf8'));
  assert.equal(v2Marker.schemaVersion, 2);
  assert.equal(Object.hasOwn(v2Marker, 'projectId'), false);
  assert.equal(v2Marker.state, 'ready');
  assert.equal(v2Marker.displayNameRevision, 1);

  assert.equal(await fs.readFile(v1MarkerPath, 'utf8'), v1MarkerRaw);
  assert.deepEqual(h.agents.find(a => a.id === v1AgentId), v1AgentBefore);
  assert.deepEqual(h.privateSdk.configs.get(v1AgentId), v1ConfigBefore);
  assert.deepEqual(h.privateSdk.profiles.get(v1AgentId), v1ProfileBefore);
});
