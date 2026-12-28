// Synthetic sessions and Host receipts. Exchange tests also execute the release Python entry.
import test from 'node:test';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { syncBuiltinESMExports } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { confirmResearcherAdmission, recordResearcherRun } from './helpers/researcher-admission.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { AppSdkError } from '../packages/hana-math/sdk/app-contract/sdk-error.js';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import { refusalFixture } from './rejection-fixture.mjs';
import { fixture as projectFixture, origin as projectOrigin } from './helpers/project-service-fixture.mjs';
import { createContextStore, createContextService } from '../packages/hana-math/context-service.mjs';
const origin = { callToken: 'origin-short-lived-secret', sessionPath: '/host/original.jsonl' };
const GOOD = { verification_report: { summary: 'Software fixture report, not a mathematical proof', critical_errors: [], gaps: [] }, verdict: 'correct', repair_hints: '' };
const BAD = { verification_report: { summary: 'Fixture rejection', critical_errors: [{ location: 'fixture', issue: 'fixture gap' }], gaps: [] }, verdict: 'wrong', repair_hints: 'Repair the fixture gap.' };
const candidate = { statement: 'software fixture statement', proof: 'software fixture proof', predecessors: [], glossary_introduces: {} };
const fid = 'a'.repeat(16);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise((r) => setImmediate(r));
// Timed research uses the shared coordinator, not the per-project Worker permit.
async function assertSharedRunBlocked(f, runId) {
  const { taskCreate, schedule, cores, starts } = f.calls;
  const before = [taskCreate.length, schedule.length, cores.length, starts.length];
  await assert.rejects(f.service.run({ problem: 'another timed run' }, origin), {
    code: 'RECOVERY_BLOCKED', blockingRunId: runId,
  });
  assert.deepEqual([taskCreate.length, schedule.length, cores.length, starts.length], before);
}

async function assertFreshRunAllowed(f, problem = 'new independent project') {
  await tick();
  const originals = new Map();
  for (const id of await f.store.list('research/runs')) {
    try { await f.waitIdle(id); } catch (error) { if (error.code !== 'RUN_NOT_FOUND' && error.code !== 'OWNER_DENIED') throw error; }
    try { originals.set(id, await f.store.read(`research/runs/${id}/run.json`)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; originals.set(id, null); }
  }
  const fresh = await f.service.run({ problem }, origin);
  assert.equal(fresh.state, 'queued'); assert.equal(originals.has(fresh.runId), false);
  await f.service.stop(fresh.runId, origin);
  for (const [id, bytes] of originals) {
    if (bytes === null) await assert.rejects(f.store.read(`research/runs/${id}/run.json`), { code: 'ENOENT' });
    else assert.deepEqual(await f.store.read(`research/runs/${id}/run.json`), bytes);
  }
  return fresh;
}
async function fixture(t, behavior = {}, existing) {
  const dataDir = existing || await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'research-service-')));
  const store = createContextStore(dataDir), scope = new AsyncLocalStorage();
  const calls = { bus: [], starts: [], resumes: [], cores: [], core: [], profiles: [], contexts: [], workspaces: [], schedule: [], unschedule: [], abort: [], taskCreate: [], literature: [], lifecycle: [] };
  const tasks = behavior.tasks || new Map(), schedules = behavior.schedules || new Map(), hostSessions = behavior.hostSessions || new Map(), graphs = new Map(), preparedProjects = new Set(['fixture-project']);
  const finished = deferred(), taskCreated = deferred(), coreTaskCreated = deferred(), sessionStarted = deferred(), preparing = deferred(), sessionCreating = deferred();
  const handlers = new Map(); let service, sessionSequence = 0, coreSequence = 0;
  const roleRounds = new Map(), sessionTools = new Map();
  const agents = ['main', 'worker', 'verifier'].map((role) => ({ id: `saved-${role}`, state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: role } }));
  let sdk = { dataDir,
    agents: { list: async () => ({ agents }) },
    models: { listAvailable: async () => {
      return Object.hasOwn(behavior, 'catalog') ? structuredClone(behavior.catalog)
        : { models: ['main', 'worker', 'verifier'].map((role) => ({ provider: 'saved-provider', id: `${role}-model` })) };
    } },
    sessions: {
      tools: async ({ sessionId }) => ({ sessionId, effective: 'current', pendingToolNames: null, toolNames: sessionTools.get(sessionId) }),
      get: async ({ sessionPath, sessionId }) => {
        const session = sessionId ? hostSessions.get(sessionId) : [...hostSessions.values()].find((s) => s.path === sessionPath);
        if (!session) return { session: null };
        const { kind, lifecycle, ...value } = structuredClone(session);
        return { session: { ...value, sessionKind: kind, ...behavior.getProjectionPatch } };
      },
      context: async ({ sessionId }) => ({ sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'fixture context', model: {}, ...behavior.sessionContext }),
      list: async (input) => {
        if (!input?.agentId) throw Object.assign(new Error('App session list exceeds 32 MiB'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' });
        if (behavior.recoveryListError === input.agentId) throw new Error('discovery unavailable');
        const rows = [...hostSessions.values()].filter((s) => s.agentId === input.agentId).map((s) => {
          const { namespace, ...value } = structuredClone(s); return value;
        });
        return { sessions: rows };
      },
      abort: async ({ sessionId }) => { calls.abort.push(sessionId); return { ok: true, aborted: true, sessionId }; },
    },
    tasks: {
      registerHandler: async (key, handler) => {
        handlers.set(key, handler); const dispose = () => { handlers.delete(key); };
        return Object.assign(dispose, { ready: Promise.resolve(), disposeAsync: async () => dispose() });
      },
      create: async (input) => {
        calls.taskCreate.push(input);
        const core = input.scope === 'app';
        const task = { taskId: `task-${tasks.size + 1}`, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery,
          parentSessionId: core ? null : 'owner-stable-id',
          parentSessionPath: core ? null : origin.sessionPath, status: 'pending', metadata: input.metadata, handlerKey: input.handlerKey ?? null };
        tasks.set(task.taskId, task); (core ? coreTaskCreated : taskCreated).resolve(task);
        if (core && behavior.coreTaskGate) await behavior.coreTaskGate.promise;
        if (!core && behavior.taskGate) await behavior.taskGate.promise;
        if (core && behavior.coreTaskCreateError) throw behavior.coreTaskCreateError;
        return core ? { ...task, ...behavior.coreTaskCreateReceipt } : task;
      },
      get: async (id) => { const task = tasks.get(id); return task?.scope === 'app' ? { ...task, ...behavior.coreTaskGetReceipt } : task; },
      list: async () => { if (behavior.taskListError) throw new Error('task list failed'); const rows = [...tasks.values()]; return behavior.taskRows ? behavior.taskRows(rows) : rows; },
      schedule: async (input) => {
        calls.schedule.push(input); const schedule = { ...input, scheduleId: `schedule-${calls.schedule.length}`, pluginId: 'hana-math' }; schedules.set(schedule.scheduleId, schedule);
        if (behavior.autoDispatch) await scope.run('app', () => handlers.get(input.handlerKey).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: input.payload }));
        if (behavior.scheduleGate) await behavior.scheduleGate.promise;
        return schedule;
      },
      listSchedules: async () => [...schedules.values()],
      unschedule: async (id) => { calls.unschedule.push(id); schedules.delete(id); return { ok: true }; },
      complete: async (id, result) => { calls.lifecycle.push(`complete:${id}`); const task = tasks.get(id); task.status = 'completed'; task.result = result;
        if (task.scope === 'session') finished.resolve(); return { ...task, ...(task.scope === 'app' ? behavior.coreTaskCompleteReceipt : behavior.completeReceipt) }; },
      fail: async (id, error) => {
        calls.lifecycle.push(`fail:${id}`);
        assert.equal(typeof error, 'string');
        const task = tasks.get(id); if (task?.scope === 'app' && behavior.coreTaskFailError) throw behavior.coreTaskFailError;
        if (task) { task.status = 'failed'; task.error = error; } if (task?.scope === 'session') finished.resolve();
        return { ...task }; },
      cancel: async (id, reason) => {
        calls.lifecycle.push(`cancel:${id}`);
        if (reason !== undefined) {
          assert.equal(typeof reason, 'string');
        }
        const task = tasks.get(id);
        if (task) { task.status = 'canceled'; task.error = reason ?? null; }
        if (task?.scope === 'session') {
          if (behavior.abortCallbackOnCancel && task.handlerKey && handlers.get(task.handlerKey)?.abort) {
            await handlers.get(task.handlerKey).abort(id);
          }
          finished.resolve();
        }
        return { ...task }; },
      getDelivery: async () => ({ state: 'staged', delivered: false }),
    },
  };
  sdk.capabilities = { get: async input => {
    if (input.sessionId) {
      assert.ok(hostSessions.has(input.sessionId));
      return { capabilities: [{ capability: 'app/tools.expose-to-model', enforcement: 'hard', status: 'session' }] };
    }
    assert.deepEqual(input, {}); behavior.capabilityReads = (behavior.capabilityReads ?? 0) + 1;
    if (behavior.capabilityError) throw behavior.capabilityError;
    return behavior.capabilities ?? { capabilities: [] };
  } };
  if (behavior.officialSdk) {
    const host = sdk;
    // Standard fixed bus fixture, as in profile.test.mjs. The unmodified SDK,
    // not the fixture, maps listAvailable to model:list and returns its envelope.
    sdk = createAppSdk({ dataDir, models: {}, tools: {}, hooks: {}, media: {}, providers: {}, tasks: host.tasks,
      storage: { global: {}, agent: () => ({}) }, bus: { async request(verb, input) {
        calls.bus.push({ verb, input: structuredClone(input) });
        if (verb === 'model:list') { assert.equal(input, undefined); return host.models.listAvailable(); }
        if (verb === 'agent:list') return host.agents.list(input);
        if (verb === 'app:capabilities') return host.capabilities.get(input);
        const method = { 'session:get': 'get', 'session:list': 'list', 'session:tools': 'tools', 'session:context': 'context', 'session:abort': 'abort' }[verb];
        assert.ok(method, `Unexpected SDK request ${verb}`); return host.sessions[method](input);
      } },
    });
  }
  const profiles = { getRoleModel: async (role) => { assert.ok(scope.getStore() === 'app' || scope.getStore() === undefined); calls.profiles.push(role); if (behavior.profileError) throw behavior.profileError instanceof Error ? behavior.profileError : new Error('saved profile unavailable'); return { role, agentId: `saved-${role}`, model: { provider: 'saved-provider', id: `${role}-model` }, source: 'saved-role' }; } };
  profiles.getRoleToolStatus = async (role) => ({ role, agentId: `saved-${role}`, resolvedMode: 'full', modeSource: 'explicit', explicitMode: 'full', legacyLightweightTools: null, appEnabled: true, disabledTools: [], ...behavior.toolStatus?.[role] });
  profiles.setRoleToolMode = async (role, agentId, toolMode) => {
    behavior.onToolMode?.(role, agentId, toolMode);
    if (behavior.toolModeGate) await behavior.toolModeGate.promise;
    behavior.toolStatus ??= {}; behavior.toolStatus[role] = { resolvedMode: toolMode, explicitMode: toolMode };
    return { saved: true, changed: true, sessionEffect: 'new-session-required', status: await profiles.getRoleToolStatus(role) };
  };
  const realContexts = behavior.realContexts ? createContextService(sdk) : null;
  const contexts = {
    prepareProjectWorkspace: async (input) => {
      calls.workspaces.push(input); assert.ok(realContexts); behavior.onWorkerWorkspace?.();
      if (behavior.workerWorkspaceGate) await behavior.workerWorkspaceGate.promise;
      return realContexts.prepareProjectWorkspace(input);
    },
    assignResearchTask: async (input) => {
      behavior.onAssign?.(input);
      if (behavior.assignGate) await behavior.assignGate.promise;
      if (realContexts) return realContexts.assignResearchTask(input);
      const taskFile = `context/projects/${input.projectId}/research/${input.runId}/worker/TASK.md`;
      const bytes = Buffer.from(input.task.endsWith('\n') ? input.task : `${input.task}\n`);
      await store.write(taskFile, bytes, true);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      await store.write(path.dirname(taskFile) + '/research-workspace.json', JSON.stringify({
        schemaVersion: 1, state: 'ready', projectId: input.projectId, runId: input.runId, role: 'worker', verificationId: null,
        cwd: store.absolute(path.dirname(taskFile)), files: [{ path: 'TASK.md', kind: 'dynamic', sha256 }],
      }));
      return { state: 'ready', projectId: input.projectId, runId: input.runId, taskFile, sha256 };
    },
    prepare: async (input) => { assert.equal(scope.getStore(), 'app'); calls.contexts.push(input); preparing.resolve(); if (behavior.prepareGate) await behavior.prepareGate.promise;
      const prepared = realContexts ? await realContexts.prepare(input) : { state: 'ready', projectId: 'fixture-project', ...behavior.prepared };
      preparedProjects.add(prepared.projectId); return prepared; },
    prepareResearchWorkspace: async (input) => {
      calls.workspaces.push(input); if (realContexts) return realContexts.prepareResearchWorkspace(input); const relative = `context/projects/${input.projectId}/research/${input.runId}/${input.role === 'verifier' ? `verifiers/${input.verificationId}` : input.role}`;
      await store.mkdir(relative, true); if (input.role === 'worker') await store.mkdir(`${relative}/local_memory`);
      return { state: 'ready', ...input, cwd: store.absolute(relative) };
    },
  };
  const createCore = (options) => {
    if (options === undefined && behavior.resultCore) return behavior.resultCore();
    const record = { id: ++coreSequence, disposed: false, options: structuredClone(options) };  calls.cores.push(record);
    return {
      call: async (binding, operation, args, verification, options) => {
        calls.core.push({ core: record.id, binding, operation, args, verification });
        if (!graphs.has(binding.projectId)) graphs.set(binding.projectId, new Map());
        const graph = graphs.get(binding.projectId);
        if (operation !== 'fact_get' || !record.disposed) assert.equal(record.disposed, false);
        if (behavior.beforeCore) await behavior.beforeCore({ binding, operation, args });
        if (behavior.coreError?.operation === operation) throw behavior.coreError.error;
        if (operation === 'prepare_submission' && Object.hasOwn(behavior, 'prepareReply')) return structuredClone(behavior.prepareReply);
        if (operation === 'prepare_submission') return { candidateDigest: behavior.runDigests ? createHash('sha256').update(binding.runId).digest('hex') : 'b'.repeat(64), predecessorDigests: Object.fromEntries((args.predecessors ?? []).map(id => [id, 'c'.repeat(64)])),
          precheck: behavior.precheckReject
            ? { passed: false, status: behavior.precheckStatus ?? 400, detail: behavior.precheckDetail ?? 'fixture precheck' }
            : { passed: true, status: null, detail: null } };
        if (operation === 'fact_submit') {
          assert.equal(scope.getStore(), 'app'); assert.ok(verification.verifierSessionId);
          if (behavior.writeError) return { accepted: true, fact_id: null, write_error: 'fixture write failure' };
          if (verification.report.verdict === 'wrong') return { accepted: false, verdict: 'wrong', repair_hints: verification.report.repair_hints, verification_report: verification.report.verification_report };
          const factId = behavior.contentFacts ? createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0, 16) : fid;
          graph.set(factId, { fact_id: factId, markdown: '---\nfact_id: ' + factId + '\n---\nFull fixture Markdown\n', predecessors: args.predecessors || [] }); return { accepted: true, fact_id: factId };
        }
        if (operation === 'fact_list_page') { assert.ok(preparedProjects.has(binding.projectId)); return fixtureFactPage(behavior.listFacts ?? [...graph.values()], args, binding.projectId); }
        if (operation === 'fact_get') { assert.ok(preparedProjects.has(binding.projectId)); if (Object.hasOwn(behavior, 'readReply')) return structuredClone(behavior.readReply); return graph.get(args.fact_id) || { fact_id: args.fact_id, markdown: 'existing fixture fact', predecessors: [] }; }
        if (operation === 'fact_search') return { query: args.query, results: [] };
        assert.fail(`Unexpected Core call ${operation}`);
      },
      dispose: async () => { calls.lifecycle.push(`dispose:${record.id}`); record.disposed = true;
        if (record.id > 1 && behavior.readDisposeError) throw behavior.readDisposeError;
        if (behavior.coreDisposeError) throw Object.assign(new Error('fixture cleanup failed'), { indeterminate: true }); },
    };
  };
  const sessions = { start(input) {
    assert.equal(scope.getStore(), 'app'); calls.starts.push(input); sessionCreating.resolve(input);
    const done = deferred(); const id = `session-${++sessionSequence}`;
    const state = { state: 'preparing', finalText: '', cleanupPending: false, finalizing: false, setupPending: false, sendPending: false, roundEnded: false, sessionId: id, abortOutcome: 'not-requested' };
    const host = { sessionId: id, path: `/private/${id}.jsonl`, ownerPluginId: 'hana-math', visibility: 'plugin_private', namespace: 'app', lifecycle: 'active', agentId: input.selection.agentId, cwd: input.cwd, kind: input.kind };
    hostSessions.set(id, host);
    sessionTools.set(id, [...input.toolNames]);
    state.toolSelection = { requested: [...input.toolNames], resolved: [...input.toolNames], pendingToolNames: null };
    const caller = { callToken: `host-token-${id}`, sessionPath: host.path };
    const invoke = (name, args) => service.invoke(name, args, caller);
    const roundKey = `${input.kind.split(':')[1]}:${input.role}`;
    const roleRound = (roleRounds.get(roundKey) || 0) + 1; roleRounds.set(roundKey, roleRound);
    const workerIndex = input.role === 'worker' ? roleRound : 0;
    const verifierIndex = input.role === 'verifier' ? roleRound : 0;
    const handle = { done: done.promise, snapshot: () => ({ ...state }), stop: async () => {
      calls.lifecycle.push('session-stop'); behavior.onSessionStop?.(state);
      if (state.state !== 'completed') { state.state = 'stopped'; state.abortOutcome = 'aborted'; if (behavior.sessionCleanupPending) state.cleanupPending = true; done.resolve({ ...state }); }
      return { ...state };
    } };
    if (input.turnMode === 'controlled') {
      assert.equal(input.role, 'worker');
      let turn = deferred(); Object.assign(state, { modelTurn: 1, turnEnded: false, role: input.role, sessionPath: host.path,
        agentId: input.selection.agentId, cwd: input.cwd, kind: input.kind, bound: true });
      const stop = handle.stop;
      handle.stop = async () => { const result = await stop(); turn.resolve(result); return result; };
      handle.nextTurn = () => turn.promise;
      const perform = async prompt => {
        try {
          if (state.state === 'stopped') return;
          state.state = 'running'; state.sendState = 'accepted'; await input.onUpdate({ ...state });
          sessionStarted.resolve({ input, caller, invoke, handle });
          let finalText = 'opaque turn complete';
          if (behavior.turn) finalText = await behavior.turn({ input: { ...input, prompt }, caller, invoke, workerIndex, verifierIndex, modelTurn: state.modelTurn, service, host, handle });
          else if ((workerIndex === 1 || behavior.allRounds) && state.modelTurn === 1) {
            const pending = await invoke('fact_submit', candidate); behavior.onPending?.(pending, calls);
          }
          if (state.state === 'stopped') return;
          if (behavior.modelFailureRounds?.includes(workerIndex)) {
            Object.assign(state, { state: 'failed', error: behavior.modelFailureCode || 'FINAL_ASSISTANT_MISSING', modelStopReason: behavior.modelFailureStopReason || 'stop', failurePhase: 'awaiting-agent-end', sdkError: null,
              sendState: 'accepted', cleanupPending: false, turnEnded: behavior.modelFailureTurnEnded ?? true });
            await input.onUpdate({ ...state }); turn.resolve({ ...state }); done.resolve({ ...state }); return;
          }
          Object.assign(state, { finalText: finalText || 'opaque turn complete', turnEnded: true, modelStopReason: 'stop' });
          await input.onUpdate({ ...state }); turn.resolve({ ...state });
        } catch (error) {
          if (state.state !== 'stopped') { state.state = 'failed'; state.error = error.code || error.message; await input.onUpdate({ ...state }).catch(() => {}); }
          turn.resolve({ ...state }); done.resolve({ ...state });
        }
      };
      handle.resume = async prompt => {
        assert.equal(state.state, 'running'); assert.equal(state.turnEnded, true);
        calls.resumes.push({ sessionId: id, modelTurn: state.modelTurn + 1, prompt });
        if (state.state === 'stopped') throw Object.assign(new Error('stopped fixture'), { code: 'SESSION_STOPPED' });
        state.modelTurn++; state.turnEnded = false; turn = deferred();
        Promise.resolve().then(() => perform(prompt)).catch(done.reject);
        return { accepted: true, sessionId: id, modelTurn: state.modelTurn };
      };
      handle.complete = async () => {
        assert.equal(state.state, 'running'); assert.equal(state.turnEnded, true);
        if (behavior.onComplete) await behavior.onComplete({ invoke, caller });
        state.state = 'completed'; state.roundEnded = true; await input.onUpdate({ ...state });
        const result = { ...state }; done.resolve(result); return result;
      };
      Promise.resolve().then(async () => {
        if (behavior.workerBoundGate) await behavior.workerBoundGate.promise;
        await input.onBound({ sessionId: id, sessionPath: host.path, agentId: input.selection.agentId, role: input.role, model: input.selection.model, cwd: input.cwd,
          ...(Object.hasOwn(input.selection, 'thinkingLevel') ? { thinkingLevel: input.selection.thinkingLevel, reportedThinkingLevel: input.selection.thinkingLevel } : {}) });
        await perform(input.prompt);
      }).catch(error => { state.state = 'failed'; state.error = error.code || error.message; turn.resolve({ ...state }); done.resolve({ ...state }); });
      return handle;
    }
    Promise.resolve().then(async () => {
      try {
        if (behavior.boundGate && input.role === 'main') await behavior.boundGate.promise;
        await input.onBound({ sessionId: id, sessionPath: host.path, agentId: input.selection.agentId, role: input.role, model: input.selection.model, cwd: input.cwd,
          ...(Object.hasOwn(input.selection, 'thinkingLevel') ? { thinkingLevel: input.selection.thinkingLevel, reportedThinkingLevel: input.selection.thinkingLevel } : {}) });
        if (state.state === 'stopped') return;
        state.state = 'running'; state.sendState = 'accepted'; await input.onUpdate({ ...state }); sessionStarted.resolve({ input, caller, invoke, handle });
        let finalText = 'fixture final';
        if (behavior.turn) finalText = await behavior.turn({ input: { ...input, planning: input.role === 'main' && roleRound === 1 }, caller, invoke, workerIndex, verifierIndex, service, host, handle });
        else if (input.role === 'main' && roleRound === 1) finalText = behavior.noAssignment ? '' : 'Bounded fixture task';
        else if (input.role === 'worker' && (workerIndex === 1 || behavior.allRounds)) {
          const pending = await invoke('fact_submit', candidate); behavior.onPending?.(pending, calls);
          assert.equal(pending.accepted, false);
        } else if (input.role === 'main') behavior.onSummary?.();
        else if (input.role === 'verifier' && behavior.verifierModelFailure) {
          Object.assign(state, { state: 'failed', error: 'MODEL_TURN_FAILED', modelStopReason: 'error', failurePhase: 'awaiting-agent-end', turnEnded: true });
          await input.onUpdate({ ...state }); done.resolve({ ...state }); return;
        } else if (input.role === 'verifier') {
          const value = behavior.report || GOOD; if (!behavior.noReport) await invoke(input.toolNames.includes('math_coverage_report') ? 'math_coverage_report' : 'math_verification_report', value); finalText = JSON.stringify(behavior.finalReport || value);
        }
        if (state.state === 'stopped') return;
        state.finalText = finalText ?? 'fixture final'; state.state = 'completed'; state.roundEnded = true;
        completedSessionReceipt(state);
        state.modelStopReason = input.role === 'verifier' && Object.hasOwn(behavior, 'verifierStopReason') ? behavior.verifierStopReason : 'stop';
        await input.onUpdate({ ...state }); done.resolve({ ...state });
      } catch (e) {
        if (state.state !== 'stopped') { state.state = 'failed'; state.error = e.code || e.message; await input.onUpdate({ ...state }).catch(() => {}); done.resolve({ ...state }); }
      }
    }).catch(done.reject);
    return handle;
  } };
  const literature = { search: async (...args) => { calls.literature.push(args); return { query: args[0], count: 0, results: [] }; } };
  service = await (behavior.createService ?? createResearchService)(sdk, { contexts, profiles, createCore, sessions, literature });
  t.after(async () => { await service.dispose(); if (!existing) await fs.rm(dataDir, { recursive: true, force: true }); });
  const dispatch = async (payload) => {
    const found = payload ? calls.schedule.findIndex(call => call.payload.runId === payload.runId) : -1;
    const index = found >= 0 ? found : calls.schedule.length - 1;
    const input = calls.schedule[index], scheduleId = `schedule-${index + 1}`;
    return scope.run('app', () => handlers.get('math-research-once').run({ kind: 'schedule', scheduleId, input: payload || input.payload }));
  };
  const wait = async (id, context = origin) => { await finished.promise; await tick(); return service.status(id, context); };
  const waitIdle = async (id, context = origin) => {
    for (let n = 0; n < 2000; n++) { const status = await service.status(id, context); if (!status.coordinatorActive) return status;
      if (realContexts) await new Promise(resolve => setTimeout(resolve, 5)); else await tick(); }
    throw new Error('fixture coordinator did not end');
  };
  const prepareWorker = async (projectId, workerId, task = 'opaque logical assignment') => {
    assert.ok(realContexts); await realContexts.prepare({ projectId, problem: 'opaque project', operatorProfile: 'opaque operator', workerTask: 'opaque initial hint' });
    preparedProjects.add(projectId);
    await realContexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
    return realContexts.assignWorkerTask({ projectId, workerId, task });
  };
  return { service, sdk, prepareWorker, waitIdle, finished: finished.promise, calls, tasks, schedules, hostSessions, handlers, dispatch, wait, taskCreated, coreTaskCreated, sessionStarted, preparing, sessionCreating, dataDir, store, scope };
}

test('timed Main fact_get preserves the 32 KiB boundary and pages escaped JSON without bypassing full validation', async t => {
  const gate = deferred();
  const head = `---\nfact_id: ${fid}\npredecessors: []\n---\n\n## statement\nS\n\n## proof\n`;
  const max = 32 * 1024;
  const full = { factId: fid, proof: '\\'.repeat(16000), predecessors: [] };
  full.proof += 'x'.repeat(max - Buffer.byteLength(JSON.stringify(full)));
  const readReply = { fact_id: fid, markdown: head + full.proof + '\n', predecessors: [] };
  const f = await fixture(t, { readReply, turn: () => gate.promise });
  const { runId } = await f.service.run({ problem: 'Read a long fact' }, origin);
  await f.dispatch();
  const { input, invoke } = await f.sessionStarted.promise;
  const read = cursor => invoke('fact_get', { factId: fid, section: 'proof', cursor });
  try {
    assert.equal(input.role, 'main');
    assert.equal(Buffer.byteLength(JSON.stringify(full)), max);
    assert.deepEqual(await read(null), full);
    assert.deepEqual(await invoke('fact_get', { factId: fid }), { factId: fid, statement: 'S' });
    readReply.markdown = head + full.proof + 'x\n';
    assert.ok(Buffer.byteLength(readReply.markdown) < max);
    const first = await read(null);
    assert.ok(first.nextCursor);
    let joined = '';
    for (let page = first;; page = await read(page.nextCursor)) {
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= max);
      assert.equal(page.fragment.group, 'proof');
      assert.equal(page.fragment.start, joined.length);
      assert.ok(page.fragment.end > page.fragment.start);
      joined += page.fragment.text;
      if (!page.hasMore) { assert.equal(page.nextCursor, null); break; }
    }
    assert.equal(joined, full.proof + 'x');
    const tampered = first.nextCursor.slice(0, -1) + (first.nextCursor.endsWith('a') ? 'b' : 'a');
    await assert.rejects(read(tampered), { code: 'READ_POSITION_INVALID' });
    readReply.markdown = head + 'short\n';
    await assert.rejects(read(first.nextCursor), { code: 'READ_POSITION_INVALID' });
    assert.deepEqual(await read(null), { factId: fid, proof: 'short', predecessors: [] });
  } finally { gate.resolve(); await f.waitIdle(runId); }
});

test('coverage verifier fails closed for missing, duplicate, foreign or interrupted reports and never opens a research run', async t => {
  const fact = { factId: 'a'.repeat(16), statement: 'P and Q', sha256: 'b'.repeat(64) };
  const request = { projectId: 'fixture-project', baseArtifact: { targetStatement: 'P', facts: [] },
    candidateExtracted: { targetStatement: 'P', rootFactIds: [fact.factId], facts: [fact],
      proofManifest: { factDigests: { [fact.factId]: fact.sha256 } } } };
  for (const behavior of [
    { noReport: true }, { verifierStopReason: 'length' },
    { turn: async ({ invoke }) => {
      await invoke('math_coverage_report', GOOD);
      await assert.rejects(invoke('math_coverage_report', GOOD), { code: 'REPORT_CONFLICT' });
    } },
    { turn: async ({ invoke, host }) => { host.agentId = 'foreign'; await invoke('math_coverage_report', GOOD); } },
    { turn: async ({ invoke }) => { await invoke('fact_submit', candidate); } },
  ]) {
    const f = await fixture(t, behavior);
    await assert.rejects(f.scope.run('app', () => f.service.verifyGoalCoverage(request)),
      err => ['VERIFIER_NOT_NORMALLY_COMPLETED', 'COVERAGE_REPORT_INVALID'].includes(err.code));
    assert.equal(f.calls.starts.length, 1);
    assert.equal(f.calls.core.length, 0); assert.equal(f.tasks.size, 0);
    assert.equal(f.service.handlesSession([...f.hostSessions.values()][0].path), false);
  }
});

test('a rejected fact submission reports the input error even if diagnostics cannot be saved', async t => {
  let f, injected = false, tools = new Map(), observed = false;
  f = await fixture(t, { turn: async ({ input, caller, workerIndex }) => {
    if (input.planning) return 'opaque combined tool fixture';
    if (input.role === 'worker' && workerIndex === 1) {
      const destination = f.store.absolute(`research/runs/${input.kind.split(':')[1]}/run.json`), rename = fs.rename;
      const mocked = t.mock.method(fs, 'rename', async (from, to) => {
        if (to === destination && !injected) { injected = true; throw Object.assign(new Error('SENTINEL_IO'), { code: 'EIO' }); }
        return rename(from, to);
      }); syncBuiltinESMExports();
      try {
        const reply = await tools.get('fact_submit').execute({ statement: 'SENTINEL_BODY', proof: null, context: caller });
        assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT'); observed = true;
      } finally { mocked.mock.restore(); syncBuiltinESMExports(); }
    }
    return 'opaque completion';
  } });
  f.sdk.tools = { async register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name); } };
  const registration = await registerMathResearch(f.sdk, f.service); t.after(() => registration.dispose());
  const run = await f.service.run({ problem: 'opaque combined real services' }, origin); await f.dispatch(); await f.wait(run.runId); await f.waitIdle(run.runId); await f.service.dispose();
  assert.equal(injected, true); assert.equal(observed, true); assert.equal(f.calls.core.filter(c => c.operation === 'prepare_submission').length, 0);
  const file = `research/runs/${run.runId}/run.json`, meta = await f.store.readJson(file);
  assert.equal(meta.submissionDiagnostics.recordingComplete, false);
  meta.submissionDiagnostics.extra = 'SENTINEL_STORED_PRIVATE'; meta.submissionDiagnostics.attempts[0].detail = 'SENTINEL_STORED_PRIVATE';
  await f.store.write(file, JSON.stringify(meta), true); const before = await f.store.read(file);
  const reopened = await fixture(t, { tasks: f.tasks, hostSessions: f.hostSessions }, f.dataDir), status = await reopened.service.status(run.runId, origin);
  assert.equal(status.submissionDiagnostics.available, true); assert.equal(status.submissionDiagnostics.recordingComplete, false);
  assert.equal(status.submissionDiagnostics.attempts[0].source, 'tool-validation');
  assert.equal(status.submissionDiagnostics.attempts[0].code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.doesNotMatch(JSON.stringify(status.submissionDiagnostics), /SENTINEL|detail|extra/);
  assert.deepEqual(await f.store.read(file), before);
});

test('damaged diagnostics stay private and do not block unrelated runs', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'opaque damaged diagnostics' }, origin); await f.dispatch(); await f.wait(run.runId); await f.waitIdle(run.runId); await f.service.dispose();
  const file = `research/runs/${run.runId}/run.json`, base = await f.store.readJson(file);
  base.submissionDiagnostics.attempts[0].code = 'SENTINEL private body';
  await f.store.write(file, JSON.stringify(base), true);
  const settled = await f.store.read(file);
  const independent = await fixture(t, { tasks: f.tasks, hostSessions: f.hostSessions }, f.dataDir);
  const fresh = await independent.service.run({ problem: 'another timed run' }, origin);
  assert.equal(fresh.state, 'queued');
  const history = (await independent.service.status(run.runId, origin)).submissionDiagnostics;
  assert.equal(history.available, false);
  assert.equal(history.history, 'invalid');
  assert.doesNotMatch(JSON.stringify(history), /SENTINEL/);
  await independent.service.stop(fresh.runId, origin);
  assert.deepEqual(await f.store.read(file), settled);
});

for (const [prefix, rule, target] of [['[P1 on proof]', 'P1', 'proof'],
  ['not a rule [P1 on proof]', 'unknown', 'unknown']]) test(`precheck metadata allowlists only the prefix ${prefix}`, async t => {
  const f = await fixture(t, { precheckReject: true, precheckStatus: 400, precheckDetail: `${prefix} SENTINEL_PRECHECK_PRIVATE` });
  const run = await f.service.run({ problem: 'opaque precheck' }, origin); await f.dispatch(); const done = await f.wait(run.runId);
  assert.equal(done.state, 'finished'); assert.equal(done.submissions.length, 0);
  const history = done.submissionDiagnostics; assert.equal(history.total, 1);
  assert.equal(history.attempts[0].outcome, 'precheck-rejected'); assert.deepEqual(history.attempts[0].precheck, { rule, target, status: 400 });
  assert.doesNotMatch(JSON.stringify(history), /SENTINEL_PRECHECK_PRIVATE|detail|software fixture proof/);
  assert.ok(f.calls.starts.filter(s => s.role === 'worker')[1].prompt.includes('SENTINEL_PRECHECK_PRIVATE'));
});

test('prepare rejection retains the revoked candidate code but no raw Core error', async t => {
  const error = Object.assign(new Error('SENTINEL_EXCEPTION'), { code: 'RESEARCH_RUNTIME_REJECTED', coreError: { code: 'revoked_candidate', message: 'SENTINEL_CORE_TEXT' } });
  const f = await fixture(t, { coreError: { operation: 'prepare_submission', error } });
  const run = await f.service.run({ problem: 'opaque revoked fixture' }, origin); await f.dispatch(); const done = await f.wait(run.runId);
  assert.equal(done.submissions.length, 0); const a = done.submissionDiagnostics.attempts[0];
  assert.equal(a.outcome, 'prepare-error'); assert.equal(a.code, 'RESEARCH_RUNTIME_REJECTED'); assert.equal(a.coreCode, 'revoked_candidate');
  assert.doesNotMatch(JSON.stringify(done.submissionDiagnostics), /SENTINEL|message|detail/);
});

test('historical runs without diagnostics remain unknown rather than fabricated zero-attempt histories', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'opaque history' }, origin); await f.dispatch(); await f.wait(run.runId); await f.waitIdle(run.runId); await f.service.dispose();
  const file = `research/runs/${run.runId}/run.json`, meta = await f.store.readJson(file); delete meta.submissionDiagnostics; await f.store.write(file, JSON.stringify(meta), true);
  const reopened = await fixture(t, { tasks: f.tasks, hostSessions: f.hostSessions }, f.dataDir);
  const history = (await reopened.service.status(run.runId, origin)).submissionDiagnostics;
  assert.equal(history.available, false); assert.equal(history.history, 'unknown'); assert.equal(Object.hasOwn(history, 'total'), false);
});

test('a paused goal cannot launch a worker after delayed workspace preparation', async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve()); let valid = true;
  const f = await fixture(t, { realContexts: true, privateWorker: true, onWorkerWorkspace: entered.resolve, workerWorkspaceGate: release, turn: async () => 'opaque' });
  await f.prepareWorker('ticket-pipeline', personA);
  const job = await queueResearcher(f, 'ticket-pipeline', personA, undefined, {
    assertAdmission: () => { if (!valid) throw Object.assign(new Error('opaque paused goal'), { code: 'GOAL_TICKET_INVALID' }); },
  });
  await f.dispatch(); await entered.promise; valid = false; release.resolve();
  await waitResearcher(f, 'ticket-pipeline', job.runId); const closed = await f.service.dispose();
  const status = closed.runs.find(row => row.runId === job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.error.code, 'GOAL_TICKET_INVALID'); assert.equal(status.cleanupPending, false);
  assert.equal(f.calls.taskCreate.length, 1); assert.equal(f.calls.schedule.length, 1); assert.equal(f.calls.starts.length, 0);
});

for (const stopAfterHandoff of [false, true]) test(`admission ticket retires at first helper handoff, including delayed initialization; stop=${stopAfterHandoff}`, async t => {
  const gate = deferred(); t.after(() => gate.resolve()); let valid = true;
  const f = await fixture(t, { realContexts: true, privateWorker: true, workerBoundGate: gate, turn: async () => 'opaque no candidate' });
  await f.prepareWorker('ticket-handoff', personA);
  const job = await queueResearcher(f, 'ticket-handoff', personA, { maxRounds: 2, roundDelaySeconds: 0 }, {
    assertAdmission: () => { if (!valid) throw Object.assign(new Error('opaque paused goal'), { code: 'GOAL_TICKET_INVALID' }); },
  });
  await f.dispatch(); await f.sessionCreating.promise;
  valid = false;
  if (stopAfterHandoff) {
    const requested = await f.service.stopProjectWorker('ticket-handoff', job.runId);
    assert.equal(requested.state, 'running'); assert.equal(requested.stopping, true);
  }
  gate.resolve(); const status = await waitResearcher(f, 'ticket-handoff', job.runId);
  assert.equal(status.state, stopAfterHandoff ? 'stopped' : 'finished');
  assert.equal(f.calls.starts.length, stopAfterHandoff ? 1 : 2); assert.equal(f.calls.schedule.length, 1);
});

test('admission hook cannot clear uncertainty after an actually issued Core task creation', async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true, coreTaskCreateError: Object.assign(new Error('opaque unknown task receipt'), { code: 'APP_HOST_ERROR' }) });
  await f.prepareWorker('ticket-unknown', personA);
  const job = await queueResearcher(f, 'ticket-unknown', personA, undefined, { assertAdmission: () => true });
  await f.dispatch(); await waitResearcher(f, 'ticket-unknown', job.runId); const closed = await f.service.dispose();
  const status = closed.runs.find(row => row.runId === job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.coreTaskCreatePending, true);
  assert.equal(status.coreTaskSettlementPending, true); assert.equal(status.cleanupPending, true);
  assert.equal(f.calls.taskCreate.length, 2); assert.equal(f.calls.schedule.length, 1); assert.equal(f.calls.starts.length, 0);
});

const supportsWorkerExchange = process.platform === 'darwin' && process.arch === 'arm64';
const readExchangeJson = async p => JSON.parse(await fs.readFile(p, 'utf8'));
const absentExchange = p => assert.rejects(fs.lstat(p), { code: 'ENOENT' });
const nonvacuousCandidate = { ...candidate, statement: 'The sum of any two even integers is even.',
  proof: 'This software fixture proof uses the definition of even integers. Write each input as two times an integer. Their sum is two times the sum of those integers, which is an integer.' };
async function workerExchangeFixture(t, { turn, afterPython, existing } = {}) {
  // Actual release Python; Host task/session/model receipts are fixtures.
  const packageRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'worker-ipc-package-')));
  t.after(() => fs.rm(packageRoot, { recursive: true, force: true }));
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const launch = promisify(execFile), python = process.env.HANA_TEST_READ_FRAME_PYTHON ?? 'python3.12';
  const executable = 'dependencies/python/bin/python3';
  await fs.mkdir(path.join(packageRoot, path.dirname(executable)), { recursive: true });
  await fs.writeFile(path.join(packageRoot, executable), 'stub approved path; fixture uses local Python', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable }));
  await fs.mkdir(path.join(packageRoot, 'runtime'));
  for (const name of ['research_entry.py', 'research_read_frame.py']) {
    await fs.copyFile(path.join(repo, 'packages/hana-math/runtime', name), path.join(packageRoot, 'runtime', name));
  }
  await fs.cp(path.join(repo, 'engine/src'), path.join(packageRoot, 'engine/src'), { recursive: true, filter: p => !p.includes('__pycache__') && !p.endsWith('.pyc') });
  const exchanges = [], projectReads = [], statuses = new Map(); let instance;
  const f = await fixture(t, { realContexts: true, privateWorker: true, async createService(sdk, options) {
    sdk.runtime = {
      async start(input) {
        const frame = input.args[3] === path.join(packageRoot, 'runtime/research_read_frame.py');
        const e = frame ? null : { request: await readExchangeJson(input.args.at(-2)), input };
        if (frame) projectReads.push(input); else exchanges.push(e);
        await launch(python, input.args, { cwd: input.cwd, timeout: 5000 });
        if (e) {
          e.response = await readExchangeJson(input.args.at(-1));
          const replacement = await afterPython?.(e);
          if (replacement) {
            e.response = replacement;
            await fs.writeFile(input.args.at(-1), JSON.stringify(replacement), { mode: 0o600 });
          }
        }
        const status = { runtimeId: frame ? input.args[5] : e.request.requestId, runtime: 'command', profile: 'scoped', network: 'none', state: 'exited', exitCode: 0 };
        statuses.set(status.runtimeId, status); return status;
      },
      async get(id) { return statuses.get(id); },
      async watch() { assert.fail('Terminal fixture needs no watch'); },
      async stop() { assert.fail('Terminal fixture needs no stop'); },
    };
    instance = createAppResearchCore(sdk, { packageRoot });
    t.after(() => instance.dispose());
    return createResearchService(sdk, { ...options, createCore: instance.createCore });
  }, turn }, existing);
  return { ...f, exchanges, projectReads, createCore: instance.createCore, ipc: path.join(f.dataDir, 'research/core-calls') };
}

for (const boundary of ['success', 'receipt-write', 'canonical-read']) {
  test(`worker one-shot mutation retirement: ${boundary}`, { skip: !supportsWorkerExchange, timeout: 15000 }, async t => {
    const projectId = 'worker-ipc-' + boundary, workerId = personA;
    let f, injected = false;
    const read = readExchangeJson, absent = absentExchange;
    const diskError = () => Object.assign(Error('synthetic persistence failure'), { code: 'EIO' });
    if (boundary === 'receipt-write') {
      const open = fs.open;
      const opening = t.mock.method(fs, 'open', async (file, ...args) => {
        const handle = await open(file, ...args);
        if (typeof file === 'string' && file.includes('/mutations/') && file.endsWith('/receipt.json')) {
          const write = handle.writeFile.bind(handle);
          handle.writeFile = async (text, ...rest) => {
            const receipt = JSON.parse(text);
            if (receipt.operation === 'fact_submit' && receipt.ok) {
              injected = true; throw diskError();
            }
            return write(text, ...rest);
          };
        }
        return handle;
      });
      syncBuiltinESMExports();
      t.after(() => { opening.mock.restore(); syncBuiltinESMExports(); });
    }
    f = await workerExchangeFixture(t, { async afterPython({ request, response }) {
      if (boundary === 'canonical-read' && request.operation === 'fact_get') {
        injected = true; return { ...response, result: { fact_id: 'foreign' } };
      }
    }, async turn({ input, invoke, modelTurn }) {
      if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
      if (input.role === 'worker' && modelTurn === 1) {
        await invoke('fact_search', { query: 'synthetic' });
        assert.equal((await invoke('fact_submit', nonvacuousCandidate)).pending, true);
      }
      return 'fixture model turn complete';
    } });
    await f.prepareWorker(projectId, workerId);
    const job = await queueResearcher(f, projectId, workerId);
    await f.dispatch();
    const status = await waitResearcher(f, projectId, job.runId), run = await f.store.readJson(`research/runs/${job.runId}/run.json`);
    const op = name => f.exchanges.find(e => e.request.operation === name);
    await absent(op('fact_search').input.cwd);
    const prepare = op('prepare_submission'); assert.equal(prepare.response.result.precheck.passed, true);
    await absent(prepare.input.cwd);
    assert.deepEqual((await f.store.readJson(run.submissions[0].candidateFile)).prepared, prepare.response.result);
    const submit = op('fact_submit'), factId = submit.response.result.fact_id;
    const journal = await f.store.readJson(`context/projects/${projectId}/research/control/${submit.request.requestId}.json`);
    assert.partialDeepStrictEqual(journal, { state: 'ended', response: submit.response });
    if (boundary === 'receipt-write') {
      assert.equal(injected, true); assert.equal(status.state, 'failed'); assert.deepEqual(status.verifiedFactIds, []);
      assert.deepEqual(await read(submit.input.args.at(-1)), submit.response);
      assert.ok(run.pendingMutations.some(marker => marker.operation === 'fact_submit'));
      return;
    }
    const mutationReceipts = await Promise.all((await f.store.list(run.mutationReceipts)).map(id => f.store.readJson(`${run.mutationReceipts}/${id}/receipt.json`)));

    assert.partialDeepStrictEqual(mutationReceipts.find(r => r.operation === 'fact_submit'), { ok: true, result: submit.response.result });
    assert.deepEqual(run.pendingMutations, []);
    const lookup = op('fact_get');
    if (boundary === 'canonical-read') {
      assert.equal(injected, true); assert.equal(status.state, 'failed'); assert.deepEqual(status.verifiedFactIds, []);
      assert.equal(run.candidateSettlement.stage, 'canonical-readback');
      assert.deepEqual(await read(lookup.input.args.at(-1)), lookup.response);
      assert.deepEqual(await read(submit.input.args.at(-1)), submit.response); return;
    }
    await absent(lookup.input.cwd);
    assert.equal(status.state, 'finished', JSON.stringify(status.error));
    assert.deepEqual(status.verifiedFactIds, [factId]); assert.equal(run.candidateSettlement, null);
    assert.equal(run.submissions[0].state, 'accepted');
    assert.deepEqual(await f.store.readJson(run.submissions[0].resultFile), submit.response.result);
    await absent(submit.input.cwd);
    const after = await f.store.read(`context/projects/${projectId}/shared/fact_graph/facts/${factId}.md`);
    assert.equal(after.toString(), lookup.response.result.markdown);
    assert.match(after.toString(), /software fixture proof/);
    await f.service.dispose();
    const reopened = await fixture(t, { realContexts: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions }, f.dataDir);
    await reopened.service.prepareProjectWorkerHistory({ projectId, workerId, runId: job.runId }, () => true);
    const restored = await reopened.service.projectWorkerStatus(projectId, job.runId);
    assert.deepEqual(restored.verifiedFactIds, [factId]);
    assert.deepEqual(reopened.calls.core, []);
  });
}

{
  const operation = 'fact_search', tool = operation, args = { query: 'even integers' };
  const malformed = { ...args, results: [{ fact_id: 'bad', score: 1, statement: '' }] };
  test(`worker read retirement: ${operation} validates delivery and retains failures/revoked calls`, { skip: !supportsWorkerExchange, timeout: 15000 }, async t => {
    const projectId = 'worker-' + operation.replaceAll('_', '-'), workerId = personA;
    let scenario, agent, exercised = 0;
    const f = await workerExchangeFixture(t, { async afterPython({ request, response }) {
      if (request.operation !== operation) return;
      assert.equal(response.ok, true);
      if (scenario === 'malformed') return { ...response, result: malformed };
      if (scenario === 'revoked') agent.ownerPluginId = null; // After Core returns, before authorized delivery.
    }, async turn({ input, invoke, modelTurn }) {
      if (input.role === 'worker' && modelTurn === 1) {
        agent = (await f.sdk.agents.list()).agents.find(a => a.id === input.selection.agentId);
        for (const [type, expected] of [['malformed', 'CORE_RESULT_INVALID'], ['revoked', 'POOL_INSTANCE_UNCONFIRMED'], ['success', null]]) {
          scenario = type;
          if (expected) await assert.rejects(invoke(tool, args), { code: expected });
          else assert.deepEqual(await invoke(tool, args), f.exchanges.at(-1).response.result);
          if (type === 'revoked') agent.ownerPluginId = 'hana-math';
          const { input: call, response } = f.exchanges.at(-1);
          if (expected) assert.deepEqual(await readExchangeJson(call.args.at(-1)), response);
          else await absentExchange(call.cwd);
          exercised++;
        }
      }
      return 'fixture model turn complete';
    } });
    await f.prepareWorker(projectId, workerId);
    const job = await queueResearcher(f, projectId, workerId);
    await f.dispatch();
    assert.equal((await waitResearcher(f, projectId, job.runId)).state, 'finished');
    assert.equal(exercised, 3);
  });
}

test('private researcher results deny run access and expose verified facts through the project',
  { skip: !supportsWorkerExchange, timeout: 20000 }, async t => {
    const pf = await projectFixture(t), p = await pf.create();
    const projectId = p.projectId, workerId = personA;
    await pf.contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
    const assigned = await pf.contexts.assignWorkerTask({ projectId, workerId, task: 'synthetic worker result assignment' });
    assert.equal(assigned.state, 'ready');
    const holding = deferred(), held = deferred(); let mode;
    const f = await workerExchangeFixture(t, { existing: pf.dataDir, async turn({ input, invoke, modelTurn }) {
      if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
      if (input.role === 'worker' && modelTurn === 1) {
        held.resolve(); await holding.promise;
        assert.equal((await invoke('fact_submit', nonvacuousCandidate)).pending, true);
      }
      return 'fixture model turn complete';
    } });
    pf.behavior.createCore = f.createCore;
    const tools = new Map(), stageRecords = [];
    const projects = { ...pf.service, async result(args, ctx) {
      const result = await pf.service.result(args, ctx);
      if (mode === 'foreign') result.fact.fact_id = fid;
      if (mode === 'malformed') result.fact.markdown = result.fact.markdown.replace('predecessors: []', 'predecessors: [malformed]');
      return result;
    } };
    const registration = await registerMathResearch({ ...pf.sdk, tools: { async register(def) { tools.set(def.name, def); return () => {}; } },
      resources: { async stage({ path: file }) {
        stageRecords.push(await fs.readFile(file));
        return { resource: { kind: 'session-file', sessionId: 'creator-stable', fileId: `fixture-${stageRecords.length}` } };
      } } }, f.service, projects);
    t.after(() => registration.dispose());
    const job = await queueResearcher(f, projectId, workerId);
    const read = (args, context = projectOrigin) => tools.get('math_project').execute({ action: 'result', projectId, ...args, context });
    async function denyRunRead(args, context) {
      const before = f.exchanges.length + f.projectReads.length;
      const denied = await tools.get('math_research').execute({ action: 'result', runId: job.runId, ...args, context });
      assert.equal(denied.isError, true); assert.equal(denied.details.error.code, 'OWNER_DENIED');
      assert.equal(f.exchanges.length + f.projectReads.length, before); assert.equal(stageRecords.length, 0);
    }
    await f.dispatch();
    try {
      await held.promise;
      await denyRunRead({ limit: 1 }, origin);
      const page = await read({ limit: 1 }); assert.equal(page.isError, false, JSON.stringify(page.details));
      assert.deepEqual(page.details.facts, []); assert.equal(f.projectReads.length, 1);
    } finally { holding.resolve(); }
    const status = await waitResearcher(f, projectId, job.runId);
    assert.equal(status.state, 'finished', JSON.stringify(status.error));
    const [factId] = status.verifiedFactIds; assert.match(factId, /^[a-f0-9]{16}$/);
    await denyRunRead({ factId }, origin);
    await denyRunRead({ factId }, projectOrigin);
    const page = await read({ limit: 1 }); assert.equal(page.isError, false, JSON.stringify(page.details));
    assert.deepEqual(page.details.facts.map(row => row.fact_id), [factId]);
    mode = 'foreign';
    assert.equal((await read({ factId })).details.error.code, 'FACT_RESULT_INVALID');
    mode = 'malformed';
    assert.equal((await read({ factId })).details.error.code, 'FACT_HEADER_MISMATCH');
    assert.deepEqual(stageRecords, []);
    mode = 'valid';
    const detailed = await read({ factId }); assert.equal(detailed.isError, false);
    assert.equal(stageRecords.length, 1); assert.equal(detailed.details.resource.sessionId, 'creator-stable');
    assert.equal(detailed.details.sha256, createHash('sha256').update(stageRecords[0]).digest('hex'));
    assert.deepEqual(stageRecords[0], await f.store.read(`context/projects/${projectId}/shared/fact_graph/facts/${factId}.md`));
    assert.equal((await read({ factId }, { ...projectOrigin, sessionPath: '/foreign' })).details.error.code, 'PROJECT_OWNER_DENIED');
    pf.host.get(projectOrigin.sessionPath).ownerPluginId = 'hana-math';
    assert.equal((await read({ factId })).details.error.code, 'PROJECT_OWNER_DENIED');
    assert.equal(stageRecords.length, 1);
    for (const input of f.projectReads) assert.equal(pf.tasks.get(input.taskId).status, 'completed');
  });

test('configured MODEL_TURN_FAILED counts once, then a successful round resets the counter', async t => {
  const counts = [];
  const f = await fixture(t, { realContexts: true, privateWorker: true, modelFailureRounds: [1], modelFailureCode: 'MODEL_TURN_FAILED', modelFailureStopReason: 'error', turn: async () => {
    counts.push((await f.service.projectWorkerStatus(projectId, job.runId)).consecutiveFailures); return 'opaque no candidate';
  } });
  const projectId = 'configured-error-reset';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundDelaySeconds: 0, maxConsecutiveFailures: 2 });
  await f.dispatch(); const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'finished'); assert.equal(status.round, 2); assert.equal(status.consecutiveFailures, 0);
  assert.equal(status.lastRoundOutcome.code, 0); assert.equal(f.calls.starts.length, 2); assert.deepEqual(counts, [0, 1]);
});

test('configured MODEL_TURN_FAILED with cap zero counts errors without terminating at a threshold', async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true, modelFailureRounds: [1, 2], modelFailureCode: 'MODEL_TURN_FAILED', modelFailureStopReason: 'error', turn: async () => 'opaque no candidate' });
  const projectId = 'configured-error-cap-zero';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundDelaySeconds: 0, maxConsecutiveFailures: 0 });
  await f.dispatch(); const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'finished'); assert.equal(status.round, 2); assert.equal(status.consecutiveFailures, 2); assert.equal(f.calls.starts.length, 2);
  assert.equal(status.lastRoundOutcome.code, 1);
});

for (const failure of ['MODEL_TURN_FAILED', 'APP_PERMISSION_DENIED']) test(`an unfinished or unauthorized turn cannot use the model failure allowance (${failure})`, async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async () => 'opaque',
    modelFailureRounds: [1], modelFailureCode: failure, modelFailureTurnEnded: false, modelFailureStopReason: 'error' });
  const projectId = 'configured-hard-failure';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 4, roundDelaySeconds: 0, maxConsecutiveFailures: 0 });
  await f.dispatch(); const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.consecutiveFailures, 0); assert.equal(f.calls.starts.length, 1);
});

test('configured verifier MODEL_TURN_FAILED with worker-shaped fields cannot mint a worker retry proof', async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true, verifierModelFailure: true });
  const projectId = 'configured-verifier-error';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundDelaySeconds: 0, maxConsecutiveFailures: 0 });
  await f.dispatch(); const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.consecutiveFailures, 0); assert.equal(f.calls.starts.length, 2);
  assert.equal(status.error.code, 'MODEL_TURN_FAILED');
});

for (const [stopDuring, report] of [['working', GOOD], ['verifying', GOOD], ['verifying', BAD]]) test(`graceful stop during ${stopDuring} settles a pending ${report.verdict} verdict without resuming worker`, async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  let workerTurnsSeen = 0;
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async ({ input, invoke, modelTurn }) => {
    if (input.role === 'worker') {
      workerTurnsSeen += 1;
      assert.equal((await invoke('fact_submit', candidate)).pending, true);
      if (stopDuring === 'working' && modelTurn === 1) { entered.resolve(); await release.promise; }
      return `worker turn ${modelTurn}`;
    }
    if (stopDuring === 'verifying') { entered.resolve(); await release.promise; }
    await invoke('math_verification_report', report);
    return JSON.stringify(report);
  } });
  const projectId = `graceful-after-verifier-${stopDuring}`;
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 5, roundDelaySeconds: 0, roundTimeoutSeconds: 120 });
  await f.dispatch(); await entered.promise;
  const stopping = await f.service.stopProjectWorker(projectId, job.runId, { force: false });
  assert.equal(stopping.state, 'running');
  assert.equal(stopping.stopping, true);
  release.resolve();
  const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'stopped');
  assert.equal(status.round, 1);
  assert.deepEqual(status.verifiedFactIds, report === GOOD ? [fid] : []);
  assert.deepEqual(status.submissions.map(s => s.state), [report === GOOD ? 'accepted' : 'rejected']);
  assert.equal(workerTurnsSeen, 1, 'stopping should not start a repair turn');
});

// waitResearcher polls with setTimeout, which cannot advance under a frozen clock.
async function waitClockedResearcher(f, projectId, runId) {
  await f.finished;
  for (let i = 0; i < 2000; i++) {
    const status = await f.service.projectWorkerStatus(projectId, runId);
    if (!status.coordinatorActive) return status;
    await tick();
  }
  throw new Error('researcher did not settle');
}

for (const scenario of ['completed', 'forced', 'cleanup pending', 'deadline']) {
  test(`the dashboard distinguishes a graceful final round from an interrupted stop (${scenario})`, async t => {
    const clocked = scenario === 'deadline';
    if (clocked) t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
    const entered = deferred(), release = deferred(), settlements = [];
    t.after(() => release.resolve());
    const f = await fixture(t, { realContexts: true, privateWorker: true, abortCallbackOnCancel: true,
      onSessionStop: scenario === 'cleanup pending' ? s => { s.cleanupPending = true; } : completedSessionReceipt,
      async turn() { entered.resolve(); await release.promise; return 'round completed'; },
    });
    const projectId = 'project-graceful-round', workerId = personA;
    await f.prepareWorker(projectId, workerId);
    const { runId } = await queueResearcher(f, projectId, workerId,
      { maxRounds: 2, roundDelaySeconds: 0, roundTimeoutSeconds: clocked ? 1 : 120 });
    const monitor = () => f.service.projectWorkerMonitor(projectId, workerId, runId);
    f.service.subscribeProjectWorkerSettlement(() => settlements.push(monitor()));
    await f.dispatch(); await entered.promise;
    await f.service.stopProjectWorker(projectId, runId, { force: false });
    assert.equal(monitor().gracefulRound, true);
    assert.deepEqual(settlements, []);
    if (scenario === 'forced') await f.service.stopProjectWorker(projectId, runId, { force: true });
    if (clocked) t.mock.timers.tick(1000);
    release.resolve();
    await (clocked ? waitClockedResearcher : waitResearcher)(f, projectId, runId);
    const result = monitor();
    await tick();
    if (scenario === 'completed' || scenario === 'forced') {
      assert.deepEqual([...f.tasks.values()].map(task => task.status), ['canceled', 'canceled']);
    }
    if (scenario === 'completed') {
      assert.equal(result.state, 'idle');
      assert.equal(result.terminal.runId, runId);
      assert.ok(result.terminal.startedAt <= result.terminal.endedAt);
      assert.deepEqual(settlements, [result]);
    } else {
      assert.equal(result.terminal, undefined);
      assert.ok(settlements.every(view => !view.terminal));
    }
    assert.equal(f.calls.starts.length, 1);
  });
}

test('graceful round dashboard witness: queued stop cannot qualify', async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true }), projectId = 'project-graceful-queued', workerId = personA;
  await f.prepareWorker(projectId, workerId);
  const job = await queueResearcher(f, projectId, workerId, { maxRounds: 2 });
  await f.service.stopProjectWorker(projectId, job.runId, { force: false });
  assert.equal((await waitResearcher(f, projectId, job.runId)).state, 'stopped');
  assert.deepEqual(f.service.projectWorkerMonitor(projectId, workerId, job.runId), { state: 'idle' });
  assert.equal(f.calls.starts.length, 0);
});

test('configured timeout resets confirmed MODEL_TURN_FAILED consecutive failures, closes stale credentials and advances only after cleanup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const timed = deferred(), release = deferred(), third = deferred(), releaseThird = deferred();
  t.after(() => { release.resolve(); releaseThird.resolve(); });
  let stale;
  const f = await fixture(t, { realContexts: true, privateWorker: true, modelFailureRounds: [1, 3], modelFailureCode: 'MODEL_TURN_FAILED', modelFailureStopReason: 'error', turn: async event => {
    if (event.workerIndex === 2) { stale = event; timed.resolve(); await release.promise; }
    if (event.workerIndex === 3) { third.resolve(); await releaseThird.promise; }
    return 'opaque no candidate';
  } });
  const projectId = 'configured-timeout';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 4, roundTimeoutSeconds: 1, roundDelaySeconds: 0, maxConsecutiveFailures: 2 });
  await f.dispatch(); await timed.promise;
  assert.equal((await f.service.projectWorkerStatus(projectId, job.runId)).consecutiveFailures, 1);
  t.mock.timers.tick(1000);
  await Promise.race([third.promise, f.finished]);
  const next = await f.service.projectWorkerStatus(projectId, job.runId);
  assert.equal(next.state, 'running'); assert.equal(next.round, 3);
  assert.equal(next.consecutiveFailures, 0); assert.equal(next.lastRoundOutcome.code, 124);
  assert.equal(next.lastRoundOutcome.round, 2); assert.equal(next.deadlineAt, null);
  assert.equal(f.calls.starts[2].deadlineAt, Date.now() + 1000);
  await assert.rejects(stale.invoke('fact_search', {}), { code: 'CALLER_UNBOUND' });
  assert.equal(stale.handle.snapshot().abortOutcome, 'aborted');
  release.resolve(); releaseThird.resolve();
  const status = await waitClockedResearcher(f, projectId, job.runId); assert.equal(status.state, 'finished'); assert.equal(status.round, 4);
  assert.equal(status.consecutiveFailures, 0); assert.equal(status.cleanupPending, false);
});

test('configured verifier timeout closes both old role credentials before the next round succeeds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const verifying = deferred(), nextRound = deferred(), release = deferred(), releaseNext = deferred();
  t.after(() => { release.resolve(); releaseNext.resolve(); });
  let oldWorker, oldVerifier;
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async event => {
    if (event.input.role === 'worker') {
      if (event.workerIndex === 1) oldWorker = event;
      if (event.workerIndex === 2) { nextRound.resolve(); await releaseNext.promise; }
      await event.invoke('fact_submit', candidate);
      return 'opaque end of model turn';
    }
    if (event.verifierIndex === 1) { oldVerifier = event; verifying.resolve(); await release.promise; return JSON.stringify(GOOD); }
    await event.invoke('math_verification_report', GOOD); return JSON.stringify(GOOD);
  } });
  const projectId = 'configured-verifier-timeout';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 3, roundTimeoutSeconds: 1, roundDelaySeconds: 0 });
  await f.dispatch(); await verifying.promise; t.mock.timers.tick(1000);
  await Promise.race([nextRound.promise, f.finished]);
  const current = await f.service.projectWorkerStatus(projectId, job.runId);
  assert.equal(current.state, 'running'); assert.equal(current.round, 2);
  assert.deepEqual(current.verifiedFactIds, []); assert.equal(current.lastRoundOutcome.code, 124);
  assert.equal(current.submissions[0].state, 'interrupted');
  await assert.rejects(oldWorker.invoke('fact_submit', candidate), { code: 'CALLER_UNBOUND' });
  await assert.rejects(oldVerifier.invoke('math_verification_report', GOOD), { code: 'CALLER_UNBOUND' });
  assert.equal(oldWorker.handle.snapshot().abortOutcome, 'aborted'); assert.equal(oldVerifier.handle.snapshot().abortOutcome, 'aborted');
  release.resolve(); releaseNext.resolve(); const status = await waitClockedResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'finished'); assert.equal(status.round, 2);
  assert.deepEqual(status.verifiedFactIds, [fid]); assert.deepEqual(status.submissions.map(s => s.state), ['interrupted', 'accepted']);
  assert.equal(f.calls.resumes.length, 0);
  assert.equal(f.calls.core.filter(call => call.operation === 'fact_submit').length, 1);
});

test('configured timeout drains an already authorized Core read before admitting another round', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const reading = deferred(), release = deferred(), stopped = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { realContexts: true, privateWorker: true, onSessionStop: stopped.resolve,
    beforeCore: async ({ operation }) => { if (operation === 'fact_search') { reading.resolve(); await release.promise; } },
    turn: async ({ workerIndex, invoke }) => { if (workerIndex === 1) await invoke('fact_search', { query: 'opaque' }); return 'opaque'; },
  });
  const projectId = 'configured-drain';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundTimeoutSeconds: 1, roundDelaySeconds: 0 });
  await f.dispatch(); await reading.promise; t.mock.timers.tick(1000); await stopped.promise;
  assert.equal(f.calls.starts.length, 1); assert.equal((await f.service.projectWorkerStatus(projectId, job.runId)).round, 1);
  release.resolve(); const status = await waitClockedResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'finished'); assert.equal(status.round, 2); assert.equal(f.calls.starts.length, 2);
  assert.equal(status.indeterminate, false); assert.equal(status.cleanupPending, false);
});

for (const code of ['MODEL_TURN_FAILED', 'APP_PERMISSION_DENIED']) test(`configured deadline cannot mask retained helper failure ${code}`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { realContexts: true, privateWorker: true,
    onSessionStop: state => { state.errors = [{ operation: 'operation', code }]; },
    turn: async () => { entered.resolve(); await release.promise; return 'opaque'; },
  });
  const projectId = 'configured-deadline-failure';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundTimeoutSeconds: 1, roundDelaySeconds: 0 });
  await f.dispatch(); await entered.promise; t.mock.timers.tick(1000); release.resolve();
  const status = await waitClockedResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.error.code, code); assert.equal(f.calls.starts.length, 1);
  assert.equal(status.lastRoundOutcome, null); assert.equal(status.consecutiveFailures, 0);
});

test('configured timeout with unconfirmed private-session cleanup cannot start another round', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { realContexts: true, privateWorker: true, sessionCleanupPending: true,
    turn: async () => { entered.resolve(); await release.promise; return 'opaque'; } });
  const projectId = 'configured-unclean';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { roundTimeoutSeconds: 1, roundDelaySeconds: 0 });
  await f.dispatch(); await entered.promise; t.mock.timers.tick(1000); release.resolve();
  const status = await waitClockedResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.error.code, 'ROUND_CLEANUP_UNCONFIRMED');
  assert.equal(status.cleanupPending, true); assert.equal(f.calls.starts.length, 1);
});

for (const source of ['ipc', 'core']) test(`the user can see ${source} capacity exhaustion even if the worker catches the error`, async t => {
  const code = source === 'ipc' ? 'RESEARCH_RUNTIME_CAPACITY' : 'RESEARCH_RUNTIME_REJECTED';
  const error = Object.assign(new Error('opaque capacity fixture'), { code, indeterminate: false, cleanup: { confirmed: true },
    ...(source === 'core' ? { coreError: { code: 'capacity_exceeded', mutationState: 'none' } } : {}) });
  let caught = 0;
  const f = await fixture(t, { privateWorker: true, realContexts: true, coreError: { operation: 'fact_search', error }, turn: async ({ invoke }) => {
    try { await invoke('fact_search', { query: 'opaque' }); } catch (e) { assert.equal(e, error); caught++; }
    return 'opaque normal model ending after handled tool error';
  } });
  await f.prepareWorker('configured-capacity', personA);
  const job = await queueResearcher(f, 'configured-capacity', personA, { maxRounds: 4, roundDelaySeconds: 0 });
  await f.dispatch(); await waitResearcher(f, 'configured-capacity', job.runId); const closed = await f.service.dispose();
  const status = closed.runs.find(row => row.runId === job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.error.code, code); assert.equal(caught, 1);
  assert.equal(status.indeterminate, false); assert.equal(status.cleanupPending, false);
  assert.equal(f.calls.core.filter(call => call.operation === 'fact_search').length, 1);
});

test('configured oversized read can be narrowed without a capacity latch or another run', async t => {
  const error = Object.assign(new Error('opaque query response limit'), { code: 'RESEARCH_RUNTIME_REJECTED', coreError: { code: 'size_limit', mutationState: 'none' }, indeterminate: false, cleanup: { confirmed: true } });
  const behavior = { realContexts: true, privateWorker: true, beforeCore: async ({ args }) => { behavior.coreError = args.query === 'wide' ? { operation: 'fact_search', error } : null; },
    turn: async ({ invoke, workerIndex }) => {
      if (workerIndex === 1) await assert.rejects(invoke('fact_search', { query: 'wide' }), e => e === error);
      assert.deepEqual(await invoke('fact_search', { query: 'narrow' }), { query: 'narrow', results: [] }); return 'opaque normal end';
    } };
  const f = await fixture(t, behavior);
  const projectId = 'configured-read-limit';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundDelaySeconds: 0 });
  await f.dispatch(); const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'finished'); assert.equal(status.round, 2); assert.equal(status.resourceBlocked, undefined);
  assert.equal(status.indeterminate, false); assert.equal(f.calls.core.filter(call => call.operation === 'fact_search').length, 3);
});

for (const coreCode of ['size_limit', 'capacity_exceeded']) test(`configured post-mutation ${coreCode} keeps the indeterminate fence`, async t => {
  const error = Object.assign(new Error('opaque post-mutation failure'), { code: 'RESEARCH_RUNTIME_REJECTED', coreError: { code: coreCode, mutationState: 'indeterminate' }, indeterminate: true, cleanup: { confirmed: true } });
  const f = await fixture(t, { realContexts: true, privateWorker: true, coreError: { operation: 'fact_submit', error } });
  const projectId = 'configured-mutation-limit';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 4, roundDelaySeconds: 0 });
  await f.dispatch(); await waitResearcher(f, projectId, job.runId); const closed = await f.service.dispose();
  const status = closed.runs.find(row => row.runId === job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.indeterminate, true);
  assert.deepEqual(f.calls.starts.map(start => start.role), ['worker', 'verifier']);
  const meta = await f.store.readJson(`research/runs/${job.runId}/run.json`);
  assert.equal(meta.pendingMutations.length, 1); assert.equal(meta.pendingMutations[0].operation, 'fact_submit');
});

test('configured malformed persisted policy is rejected without defaults or journal rewriting', async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async () => 'opaque no candidate' });
  const projectId = 'configured-damaged';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 1, roundDelaySeconds: 0 });
  await f.dispatch(); await waitResearcher(f, projectId, job.runId); await f.service.dispose();
  const file = `research/runs/${job.runId}/run.json`, damaged = await f.store.readJson(file);
  delete damaged.executionPolicy.workerPolicy.maxRounds;
  await f.store.write(file, JSON.stringify(damaged), true); const bytes = await f.store.read(file);
  const reopened = await fixture(t, { realContexts: true, privateWorker: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions }, f.dataDir);
  await assert.rejects(reopened.service.prepareProjectWorkerHistory({ projectId, workerId: personA, runId: job.runId }, () => true),
    { code: 'WORKER_EXECUTION_POLICY_INVALID' });
  await assert.rejects(reopened.service.projectWorkerStatus(projectId, job.runId), { code: 'RUN_NOT_FOUND' });
  await assert.rejects(queueResearcher(reopened, projectId, personA, {}), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal(reopened.calls.taskCreate.length, 0);
  assert.deepEqual(await f.store.read(file), bytes); assert.equal(reopened.calls.starts.length, 0);
});

test('configured unlimited rounds continue until a graceful stop in round five', async t => {
  const fifth = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async ({ workerIndex }) => {
    if (workerIndex === 5) { fifth.resolve(); await release.promise; } return 'opaque no candidate';
  } });
  const projectId = 'configured-unlimited';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { roundDelaySeconds: 0 });
  await f.dispatch(); await fifth.promise;
  const requested = await f.service.stopProjectWorker(projectId, job.runId);
  assert.equal(requested.state, 'running'); assert.equal(requested.round, 5); assert.equal(requested.stopRequested, true);
  release.resolve(); const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'stopped'); assert.equal(f.calls.starts.length, 5);
  assert.equal(new Set(status.sessions.map(row => row.sessionId)).size, 5);
});

test('configured inter-round delay is interrupted without advancing the fake clock', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const delay = deferred(), schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => { const timer = schedule(fn, ms, ...args); if (ms === 5250) delay.resolve(); return timer; });
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async () => 'opaque no candidate' });
  const projectId = 'configured-delay';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { roundDelaySeconds: 5.25 });
  await f.dispatch(); await delay.promise;
  assert.equal((await f.service.projectWorkerStatus(projectId, job.runId)).phase, 'between-rounds');
  assert.equal(f.calls.starts[0].deadlineAt, 2000000000000 + 14400 * 1000);
  await f.service.stopProjectWorker(projectId, job.runId); const status = await waitClockedResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'stopped'); assert.equal(f.calls.starts.length, 1); assert.equal(Date.now(), 2000000000000);
});

for (const control of [false, true]) test(`configured ${control ? 'ten-second control bound' : 'explicit total deadline'} stays separate from four-hour round budget`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async () => { entered.resolve(); await release.promise; return 'opaque'; } });
  const projectId = 'configured-total';
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, {}, control ? {} : { timeoutSeconds: 60 });
  if (control) { const catalog = f.sdk.models.listAvailable; f.sdk.models.listAvailable = async () => { entered.resolve(); await release.promise; return catalog(); }; }
  assert.equal(job.executionPolicy.totalTimeoutSeconds, control ? null : 60);
  await f.dispatch(); await entered.promise;
  if (!control) assert.equal(f.calls.starts[0].deadlineAt, job.deadlineAt);
  t.mock.timers.tick(control ? 10001 : 60000); release.resolve();
  const status = await waitClockedResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'failed'); assert.equal(status.error.code, control ? 'CONTROL_TIMEOUT' : 'DEADLINE_EXCEEDED');
  assert.equal(f.calls.starts.length, control ? 0 : 1);
});

test('worker precheck leaves proof sufficiency to cold verifiers and only the repair enters the graph', { skip: !supportsWorkerExchange, timeout: 15000 }, async t => {
  const projectId = 'proof-precheck', workerId = personA;
  const facts = `context/projects/${projectId}/shared/fact_graph/facts`;
  const claim = { ...candidate, statement: 'The first n positive odd numbers sum to n².' };
  const incomplete = 'It is well known that the sum telescopes.';
  const repair = `${incomplete} Indeed, 2k-1 = k²-(k-1)²; summing from k = 1 to n gives n²-0² = n².`;
  const f = await workerExchangeFixture(t, { async turn({ input, invoke, verifierIndex, modelTurn }) {
    if (input.role === 'verifier') {
      const report = verifierIndex === 1 ? BAD : GOOD;
      await invoke('math_verification_report', report);
      return JSON.stringify(report);
    }
    if (modelTurn === 1) {
      const placeholder = await invoke('fact_submit', { ...claim, proof: 'TODO' });
      assert.equal(placeholder.precheck.passed, false);
      assert.equal((await invoke('fact_submit', { ...claim, proof: incomplete })).pending, true);
    } else if (modelTurn === 2) {
      assert.ok(input.prompt.includes(BAD.repair_hints));
      assert.deepEqual(await f.store.list(facts), []);
      assert.equal((await invoke('fact_submit', { ...claim, proof: repair })).pending, true);
    }
    return 'fixture turn complete';
  } });
  await f.prepareWorker(projectId, workerId);
  const job = await queueResearcher(f, projectId, workerId); await f.dispatch();
  const status = await waitResearcher(f, projectId, job.runId);
  const preparations = f.exchanges.filter(e => e.request.operation === 'prepare_submission');
  assert.deepEqual(preparations.map(e => e.response.result.precheck.passed), [false, true, true]);
  assert.equal(status.state, 'finished', JSON.stringify(status.error));
  assert.deepEqual(status.submissionDiagnostics.attempts.map(a => a.outcome), ['precheck-rejected', 'registered', 'registered']);
  const writes = f.exchanges.filter(e => e.request.operation === 'fact_submit');
  assert.deepEqual(writes.map(e => e.request.arguments.proof), [incomplete, repair]);
  assert.deepEqual(writes.map(e => e.request.verification.report.verdict), ['wrong', 'correct']);
  assert.equal(new Set(writes.map(e => e.request.verification.verifierSessionId)).size, 2);
  assert.deepEqual(writes.map(e => e.response.result.accepted), [false, true]);
  const factId = writes[1].response.result.fact_id;
  assert.deepEqual(status.verifiedFactIds, [factId]);
  assert.deepEqual(await f.store.list(facts), [`${factId}.md`]);
  assert.ok((await f.store.read(`${facts}/${factId}.md`)).includes(repair));
});

test('controlled precheck rejection retries in the same turn while concurrent pending submission stays single-slot', async t => {
  const preparing = deferred(), release = deferred(); let prepareCalls = 0;
  const behavior = { realContexts: true, privateWorker: true, precheckReject: true,
    beforeCore: async ({ operation }) => { if (operation === 'prepare_submission' && ++prepareCalls === 2) { preparing.resolve(); await release.promise; } },
    turn: async ({ input, invoke, workerIndex, modelTurn }) => {
      if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
      if (workerIndex === 1 && modelTurn === 1) {
        assert.equal((await invoke('fact_submit', candidate)).precheck.passed, false); behavior.precheckReject = false;
        const pending = invoke('fact_submit', { ...candidate, proof: 'opaque corrected precheck fixture' }); await preparing.promise;
        await assert.rejects(invoke('fact_submit', candidate), { code: 'SUBMISSION_ALREADY_PENDING' }); release.resolve();
        assert.equal((await pending).pending, true);
      }
      return 'opaque completion';
    } };
  t.after(() => release.resolve());
  const f = await fixture(t, behavior); await f.prepareWorker('controlled-precheck', personA);
  const job = await queueResearcher(f, 'controlled-precheck'); await f.dispatch();
  const status = await waitResearcher(f, 'controlled-precheck', job.runId); assert.equal(status.state, 'finished', JSON.stringify(status));
  assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, 1);
  assert.doesNotMatch(JSON.stringify(status.submissionDiagnostics), /opaque corrected precheck fixture/);
  assert.deepEqual(status.verifiedFactIds, [fid]);
  assert.deepEqual(status.submissionDiagnostics.attempts.map(a => a.outcome), ['precheck-rejected', 'registered', 'slot-rejected']);
});

for (const scenario of ['bad-report', 'complete-failure']) test(`${scenario} cannot replay a submission or lose an accepted fact`, async t => {
  const behavior = { realContexts: true, privateWorker: true };
  if (scenario === 'bad-report') behavior.report = { ...GOOD, repair_hints: 'contradiction' };
  else behavior.onComplete = async () => { throw Object.assign(new Error('completion failed'), { code: 'APP_HOST_ERROR' }); };
  const f = await fixture(t, behavior); await f.prepareWorker('controlled-failure', personA);
  const job = await queueResearcher(f, 'controlled-failure', personA, { maxRounds: 4, roundDelaySeconds: 0 }); await f.dispatch();
  const status = await waitResearcher(f, 'controlled-failure', job.runId); assert.equal(status.state, 'failed');
  assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, scenario === 'bad-report' ? 0 : 1);
  assert.equal(f.calls.starts.filter(input => input.role === 'worker').length, 1);
  assert.deepEqual(status.verifiedFactIds, scenario === 'bad-report' ? [] : [fid]);
});

test('controlled no-candidate completion closes tool admission before awaiting helper complete', async t => {
  let checked = 0;
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async () => 'opaque empty mathematical round',
    onComplete: async ({ invoke }) => {
      await assert.rejects(invoke('fact_submit', candidate), { code: 'CALLER_UNBOUND' }); checked++;
    } });
  await f.prepareWorker('controlled-complete', personA);
  const job = await queueResearcher(f, 'controlled-complete', personA, { maxRounds: 3, roundDelaySeconds: 0 }); await f.dispatch();
  const status = await waitResearcher(f, 'controlled-complete', job.runId); assert.equal(status.state, 'finished', JSON.stringify(status));
  assert.equal(checked, 3); assert.equal(f.calls.core.some(call => call.operation === 'prepare_submission'), false);
});

test('stop during controlled verification denies worker tools and stops both held handles without resume', async t => {
  const verifying = deferred(), release = deferred(); let workerInvoke;
  const f = await fixture(t, { realContexts: true, privateWorker: true, turn: async ({ input, invoke }) => {
    if (input.role === 'worker') { workerInvoke = invoke; await invoke('fact_submit', candidate); }
    else { verifying.resolve(); await release.promise; }
    return 'opaque completion';
  } });
  t.after(() => release.resolve()); await f.prepareWorker('controlled-stop', personA);
  const job = await queueResearcher(f, 'controlled-stop'); await f.dispatch(); await verifying.promise;
  await assert.rejects(workerInvoke('fact_search', { query: 'opaque' }), { code: 'CALLER_UNBOUND' });
  const stopped = await f.service.stopProjectWorker('controlled-stop', job.runId, { force: true }); release.resolve();
  await assert.rejects(workerInvoke('fact_search', { query: 'opaque' }), { code: 'CALLER_UNBOUND' });
  assert.equal(stopped.state, 'stopped'); assert.equal(f.calls.resumes.length, 0);
  assert.ok(f.calls.lifecycle.filter(v => v === 'session-stop').length >= 2);
  assert.equal(f.calls.core.some(c => c.operation === 'fact_submit'), false);
});

test('logical worker executes fresh jobs on one assigned workspace without private main stages', async (t) => {
  const projectId = 'project-native', workerId = personA, completed = [];
  const f = await fixture(t, { realContexts: true, privateWorker: true, runDigests: true, contentFacts: true, turn: async ({ input, invoke, workerIndex, modelTurn }) => {
    assert.notEqual(input.role, 'main');
    if (input.role === 'worker') {
      assert.equal(input.cwd, f.store.absolute(`context/projects/${projectId}/workers/${workerId}`));
      assert.equal(await fs.readFile(path.join(input.cwd, 'TASK.md'), 'utf8'), 'opaque persistent B\n');
      assert.ok(input.prompt.includes('opaque persistent B'));
      if (workerIndex === 1 && modelTurn === 1) {
        const predecessors = completed.length ? [completed[0].meta.submissions[0].factId] : [];
        await invoke('fact_search', { query: 'opaque existing context' });
        const pending = await invoke('fact_submit', { ...candidate, predecessors });
        assert.equal(pending.pending, true);
      }
    } else {
      await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD);
    }
    return 'opaque turn complete';
  } });
  await f.prepareWorker(projectId, workerId, 'opaque persistent B');
  for (let n = 0; n < 2; n++) {
    const job = await queueResearcher(f, projectId, workerId, undefined, {
      timeoutSeconds: 60, allowedFactIds: n ? completed[0].meta.verifiedFactIds : [],
    });
    await f.dispatch();
    const status = await waitResearcher(f, projectId, job.runId); assert.equal(status.state, 'finished', JSON.stringify(status.error));
    const meta = await f.store.readJson(`research/runs/${job.runId}/run.json`);
    assert.deepEqual(meta.submissions.map(s => s.state), ['accepted']);
    assert.deepEqual(status.verifiedFactIds, [meta.submissions[0].factId]);
    completed.push({ job, meta });
  }
  assert.notEqual(completed[0].job.runId, completed[1].job.runId);
  assert.notEqual(completed[0].job.taskId, completed[1].job.taskId);
  const submissions = f.calls.core.filter(call => call.operation === 'fact_submit'); assert.equal(submissions.length, 2);
  const [first, second] = completed.map(({ meta }) => meta.submissions[0].factId);
  assert.notEqual(first, second);
  assert.deepEqual(submissions.map(c => c.args.predecessors), [[], [first]]);
  for (const call of f.calls.core) { assert.equal(call.binding.projectId, projectId); assert.equal(call.binding.workerId, workerId); }
  assert.notEqual(submissions[0].verification.candidateDigest, submissions[1].verification.candidateDigest);
  assert.notEqual(submissions[0].verification.verifierSessionId, submissions[1].verification.verifierSessionId);
});

test('logical worker admission is per key, including pending task creation; internal controls reject legacy and wrong project', async (t) => {
  const gate = deferred(); t.after(() => gate.resolve());
  const projectId = 'project-native', workerPolicy = { maxRounds: 1, roundDelaySeconds: 0 };
  const behavior = { realContexts: true, privateWorker: true, taskGate: gate, ...workerSubmission };
  const f = await fixture(t, behavior);
  await f.prepareWorker(projectId, personA); await f.prepareWorker(projectId, personB, 'independent branch');
  const first = queueResearcher(f, projectId, personA, workerPolicy);
  const task = await f.taskCreated.promise;
  const pending = await f.store.readJson(`research/runs/${task.metadata.researchRunId}/run.json`);
  // Project cannot publish started or authorize a sibling until the Host returns the task receipt.
  const file = `research/projects/${projectId}/project.json`, project = await f.store.readJson(file);
  project.researchers.push({ workerId: personA, runs: [], lastRun: null,
    start: { state: 'pending', runId: null, decision: pending.privateAssignment.id } });
  await f.store.write(file, JSON.stringify(project), true);
  await assert.rejects(confirmResearcherAdmission(f, projectId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal(f.calls.taskCreate.length, 1);
  gate.resolve();
  const started = await first;
  await confirmResearcherAdmission(f, projectId);
  await assert.rejects(f.service.startWorkerRun({ projectId, workerId: personA, workerPolicy }, origin, {
    refinementScope: pending.refinementScope, privateAssignment: { ...pending.privateAssignment, selection: pending.selections.worker },
  }), { code: 'WORKER_BUSY' });

  // Extend the same grant without replacing the first researcher's membership or lease.
  const base = `context/projects/${projectId}/workers/${personB}`, romanName = 'Luna';
  const assignment = (await f.store.read(`${base}/TASK.md`)).toString();
  const sha256 = createHash('sha256').update(assignment).digest('hex');
  const attempt = `run-${randomUUID()}`, id = 'd' + randomUUID().replaceAll('-', '').slice(0, 20), membership = randomUUID();
  const lease = { ...pending.privateAssignment, id, attempt, membership, person: personB, romanName, sha256, taskSha: sha256,
    branchId: 'rb-bbbbbbbbbbbb', taskId: 'rt-bbbbbbbbbbbb', taskIdentity: await f.store.fileIdentity(`${base}/TASK.md`),
    receiptIdentity: await f.store.fileIdentity(`${base}/project-workspace.json`) };
  await createPrivatePool(f.sdk).transaction(async ({ index, commit }) => {
    index.people[personB] = { revision: 1, sha256, romanName };
    index.grants[projectId].capacity = 2;
    index.grants[projectId].members.push({ id: personB, revision: 1, accepting: true, membership });
    index.reservations[id] = lease;
    await commit();
  });
  await f.store.write(`research/private-pool/requests/${projectId}/${id}.json`, JSON.stringify({ key: id, projectId, person: personB, attempt, assignment }));
  const profile = { profileId: personB, revision: 1, displayName: romanName, romanName, model: pending.selections.worker.model, identity: '', instructions: '' };
  await confirmResearcherAdmission(f, projectId);
  const selection = await f.service.prepareResearcher({ projectId, profile, refinement: true, assertAdmission() {} });
  const second = await f.service.startWorkerRun({ projectId, workerId: personB, workerPolicy }, origin, {
    refinementScope: { branchId: lease.branchId, taskId: lease.taskId, allowedFactIds: [] }, privateAssignment: { ...lease, selection },
  });
  await recordResearcherRun(f, second);
  const jobs = [started, second];
  await assert.rejects(f.service.run({ problem: 'opaque legacy' }, origin), { code: 'RUN_BUSY' });
  await assert.rejects(f.service.projectWorkerStatus('project-other', jobs[0].runId), { code: 'PROJECT_WORKER_MISMATCH' });
  await assert.rejects(f.service.stopProjectWorker('project-other', jobs[0].runId), { code: 'PROJECT_WORKER_MISMATCH' });
  for (const job of jobs) await f.dispatch(f.calls.schedule.find(call => call.payload.runId === job.runId).payload);
  assert.deepEqual(jobs.map(job => job.workerId), [personA, personB]);
  assert.notEqual(jobs[0].selections.worker.agentId, jobs[1].selections.worker.agentId);
  for (const job of jobs) assert.equal((await waitResearcher(f, projectId, job.runId)).state, 'finished');
  const legacy = await f.service.run({ problem: 'opaque legacy' }, origin); await f.dispatch();
  const legacyStatus = await f.waitIdle(legacy.runId); assert.equal(legacyStatus.state, 'finished');
  assert.equal(Object.hasOwn(legacyStatus, 'executionBridge'), false);
  await assert.rejects(f.service.projectWorkerStatus(legacyStatus.projectId, legacy.runId), { code: 'PROJECT_WORKER_MISMATCH' });
  await assert.rejects(f.service.stopProjectWorker(legacyStatus.projectId, legacy.runId), { code: 'PROJECT_WORKER_MISMATCH' });
  const contexts = createContextService(f.sdk);
  await contexts.prepareProjectWorkspace({ projectId: legacyStatus.projectId, role: 'worker', workerId: personA });
  await contexts.assignWorkerTask({ projectId: legacyStatus.projectId, workerId: personA, task: 'legacy project assignment' });
  const tasks = f.calls.taskCreate.length;
  await assert.rejects(queueResearcher(f, legacyStatus.projectId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal(f.calls.taskCreate.length, tasks);
});

test('unknown cleanup blocks only the same logical worker; trusted stop uses no fabricated owner context', async (t) => {
  const behavior = { realContexts: true, privateWorker: true, coreDisposeError: true };
  const f = await fixture(t, behavior); await f.prepareWorker('project-uncertain', personA);
  const old = await queueResearcher(f, 'project-uncertain'); await f.dispatch();
  const oldStatus = await waitResearcher(f, 'project-uncertain', old.runId); assert.equal(oldStatus.runtimeCleanupPending, true);
  await assert.rejects(queueResearcher(f, 'project-uncertain'), { code: 'WORKER_BUSY' });
  behavior.coreDisposeError = false;
  await f.prepareWorker('project-independent', personA);
  const fresh = await queueResearcher(f, 'project-independent');
  const stopped = await f.service.stopProjectWorker('project-independent', fresh.runId, { force: true }); assert.equal(stopped.state, 'stopped');
  assert.equal(f.calls.starts.some(call => call.kind.split(':')[1] === fresh.runId), false);
  assert.equal((await f.service.projectWorkerStatus('project-uncertain', old.runId)).runtimeCleanupPending, true);
});

test('historical legacy cleanup uncertainty does not freeze an independent project worker job', async (t) => {
  const behavior = { realContexts: true, coreDisposeError: true }, f = await fixture(t, behavior);
  const legacy = await f.service.run({ problem: 'opaque old legacy fixture' }, origin); await f.dispatch();
  assert.equal((await f.waitIdle(legacy.runId)).runtimeCleanupPending, true);
  const before = await f.store.read(`research/runs/${legacy.runId}/run.json`);
  Object.assign(behavior, workerSubmission, { coreDisposeError: false, privateWorker: true });
  await f.prepareWorker('project-after-legacy', personA);
  const job = await queueResearcher(f, 'project-after-legacy'); await f.dispatch();
  assert.equal((await waitResearcher(f, 'project-after-legacy', job.runId)).state, 'finished');
  assert.deepEqual(await f.store.read(`research/runs/${legacy.runId}/run.json`), before);
  assert.ok(f.calls.starts.filter(call => call.kind.split(':')[1] === job.runId).every(call => call.role !== 'main'));
});

for (const damaged of [false, true]) test(`project worker recovery uncertainty remains scoped to its project (damaged=${damaged})`, async (t) => {
  const f = await fixture(t, { realContexts: true, privateWorker: true }); await f.prepareWorker('project-recover', personA);
  const run = await queueResearcher(f, 'project-recover');
  await f.service.stopProjectWorker('project-recover', run.runId, { force: true }); await f.service.dispose();
  const location = `research/runs/${run.runId}/run.json`;
  const ids = { projectId: 'project-recover', workerId: personA, runId: run.runId };
  await fenceWorkerHistory(f.store, location, damaged ? { submissions: null } : {});
  const before = await f.store.read(location);
  const g = await fixture(t, { realContexts: true, privateWorker: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions, taskListError: !damaged }, f.dataDir);
  if (damaged) await assert.rejects(g.service.prepareProjectWorkerHistory(ids, () => true), { code: 'RECOVERY_RECORD_INVALID' });
  else {
    await g.service.prepareProjectWorkerHistory(ids, () => true);
    assert.equal((await g.service.projectWorkerRecheck(ids, recheckOptions)).code, 'RECHECK_UNCONFIRMED');
    assert.equal((await g.service.projectWorkerStatus(ids.projectId, ids.runId)).recoveryUnsettled, true);
  }
  await assert.rejects(queueResearcher(g, ids.projectId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal(g.calls.taskCreate.length, 0);
  await g.prepareWorker('project-clean', personA);
  const fresh = await queueResearcher(g, 'project-clean');
  assert.equal((await g.service.stopProjectWorker('project-clean', fresh.runId, { force: true })).state, 'stopped');
  assert.deepEqual(await g.store.read(location), before);
});

for (const externalStatus of [null, 'completed']) test(`worker snapshot evidence requires real same-run work and a confirmed local terminal receipt (pre-settled=${externalStatus})`, async t => {
  const projectId = 'project-monitor', workerId = personA;
  const f = await fixture(t, { realContexts: true, privateWorker: true, ...workerSubmission, onSessionStop: completedSessionReceipt });
  await f.prepareWorker(projectId,workerId);
  const stopped = await queueResearcher(f, projectId, workerId);
  assert.deepEqual(f.service.projectWorkerMonitor(projectId,workerId,stopped.runId),{ state:'idle', snapshotUnconfirmed:true });
  await f.service.stopProjectWorker(projectId,stopped.runId, { force: true });
  assert.deepEqual(f.service.projectWorkerMonitor(projectId,workerId,stopped.runId),{ state:'idle' });
  const run = await queueResearcher(f, projectId, workerId);
  if (externalStatus) {
    const get = f.sdk.tasks.get;
    f.sdk.tasks.get = async id => {
      const task = await get(id);
      const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
      return task?.metadata?.researchRunId === run.runId && task.scope === 'session' && meta.phase === 'finished'
        ? { ...task, status:externalStatus } : task;
    };
  }
  // No monitor/UI polling while the new run is doing its work.
  await f.dispatch();
  assert.equal((await waitResearcher(f, projectId, run.runId)).state,'finished');
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  const observed = f.service.projectWorkerMonitor(projectId,workerId,run.runId);
  if (externalStatus) assert.deepEqual(observed,{ state:'idle', snapshotUnconfirmed:true });
  else {
    assert.ok(Number.isSafeInteger(observed.terminal.startedAt) && observed.terminal.startedAt >= meta.createdAt);
    assert.deepEqual(observed,{ state:'idle', terminal:{ runId:run.runId, startedAt:observed.terminal.startedAt, endedAt:meta.endedAt } });
    await f.service.dispose();
    const reopened = await fixture(t, { realContexts: true, privateWorker: true, tasks:f.tasks, schedules:f.schedules, hostSessions:f.hostSessions }, f.dataDir);
    await reopened.service.prepareProjectWorkerHistory({ projectId, workerId, runId: run.runId }, () => true);
    assert.deepEqual(reopened.service.projectWorkerMonitor(projectId,workerId,run.runId),{ state:'idle' });
  }
});

test('project worker admission rejects forged selectors and requires a real invocation context', async (t) => {
  const f = await fixture(t, { realContexts: true, privateWorker: true });
  const projectId = 'project-native'; await f.prepareWorker(projectId, personA);
  // Capture a valid, unused dispatch so each rejection changes only one input.
  await confirmResearcherAdmission(f, projectId);
  const { input, options } = await prepareResearcherDispatch(f, projectId);
  const { refinementScope, privateAssignment } = options;
  await assert.rejects(f.service.startWorkerRun({ ...input, workerId: personB }, origin, options), { code: 'POOL_ASSIGNMENT_INVALID' });
  await assert.rejects(f.service.startWorkerRun(input, origin, { refinementScope, privateAssignment: { ...privateAssignment,
    selection: { ...privateAssignment.selection, role: 'main' } } }), { code: 'POOL_ASSIGNMENT_INVALID' });
  await assert.rejects(f.service.startWorkerRun(input, origin, { refinementScope, privateAssignment: { ...privateAssignment,
    attempt: `run-${randomUUID()}` } }), { code: 'POOL_ASSIGNMENT_STALE' });
  await assert.rejects(f.service.startWorkerRun(input, {}, options), { code: 'CALLER_UNBOUND' });
  assert.equal(f.calls.taskCreate.length, 0); assert.equal(f.calls.starts.length, 0);
  const job = await f.service.startWorkerRun(input, origin, options);
  await recordResearcherRun(f, job);
  assert.equal(job.runId, privateAssignment.attempt);
  assert.equal((await f.service.stopProjectWorker(projectId, job.runId, { force: true })).state, 'stopped');
});

async function researcherProject(t) {
  const directorAccess = { withStaffingDirector: (ctx, run) => run({ agentId: 'director', revision: 1 }, async () => true) };
  const pf = await projectFixture(t, { privatePool: true, recoveryIdle: true, directorAccess });
  const model = { provider: 'fixture-provider', id: 'fixture-model' };
  const person = await createPrivatePool(pf.sdk).saveProfile({ expectedRevision: 0,
    changes: { romanName: 'Iris', displayName: 'Iris', model, cost: 1 } }, { actor: 'operator', guard() {} });
  const p = await pf.create({ problem: 'Scoped recheck', researchers: ['Iris'], capacity: 1, startGoal: false });
  return { pf, p, person: person.profileId };
}

const personA = 'person-' + 'a'.repeat(32), personB = 'person-' + 'b'.repeat(32);
function researcherRecord(projectId, person, runId) {
  const branchId = 'rb-0123456789ab', taskId = 'rt-0123456789ab';
  return { schemaVersion: 2, workerId: person, assignmentVersion: 1,
    refinementScope: { branchId, taskId, allowedFactIds: [], forbiddenFactIds: [] },
    privateAssignment: { projectId, person, romanName: 'Iris', attempt: runId, version: 1, kind: 'refinement', branchId, taskId },
    selections: { worker: { source: 'private-pool', romanName: 'Iris', agentId: 'saved-worker' }, verifier: { agentId: 'saved-verifier' } } };
}

async function waitResearcher(f, projectId, runId) {
  for (let n = 0; n < 2000; n++) {
    const status = await f.service.projectWorkerStatus(projectId, runId);
    if (!status.coordinatorActive) return status;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('researcher did not settle');
}

async function queueResearcher(f, projectId, ...args) {
  await confirmResearcherAdmission(f, projectId);
  const job = await startAdmittedResearcher(f, projectId, ...args);
  await recordResearcherRun(f, job);
  return job;
}

// Admission tests supply (or deliberately withhold) their own one-shot permit.
async function startAdmittedResearcher(f, projectId, ...args) {
  const { input, options } = await prepareResearcherDispatch(f, projectId, ...args);
  return f.service.startWorkerRun(input, origin, options);
}

const researcherHosts = new WeakMap();
async function prepareResearcherDispatch(f, projectId, person = personA, workerPolicy = { maxRounds: 1, roundDelaySeconds: 0 }, options = {}) {
  const { sdk, store } = f;
  const attempt = 'run-' + randomUUID(), id = 'd' + randomUUID().replaceAll('-', '').slice(0, 20);
  const base = 'context/projects/' + projectId + '/workers/' + person;
  const assignment = (await store.read(base + '/TASK.md')).toString();
  const sha256 = createHash('sha256').update(assignment).digest('hex');
  const { privateAssignment, refinementScope } = researcherRecord(projectId, person, attempt);
  const membership = randomUUID();
  const lease = { ...privateAssignment, id, root: projectId, cost: 1, actor: 'owner-stable-id', membership, profileRevision: 1,
    sha256, taskSha: sha256, taskIdentity: await store.fileIdentity(base + '/TASK.md'),
    receiptIdentity: await store.fileIdentity(base + '/project-workspace.json') };
  await createPrivatePool(sdk).transaction(async ({ index, commit }) => {
    for (const [key, prior] of Object.entries(index.reservations)) {
      if (prior.projectId === projectId && prior.person === person) delete index.reservations[key];
    }
    index.people[person] = { revision: 1, sha256, romanName: 'Iris' };
    index.grants[projectId] = { root: projectId, capacity: 1, revision: 1, members: [{ id: person, revision: 1, accepting: true, membership }] };
    index.reservations[id] = lease;
    await commit();
  });
  await store.write('research/private-pool/requests/' + projectId + '/' + id + '.json',
    JSON.stringify({ key: id, projectId, person, attempt, assignment }));
  if (!researcherHosts.has(f.hostSessions)) {
    sdk.resources ??= {};
    installResearcherFixture(sdk, (await sdk.agents.list()).agents);
    researcherHosts.set(f.hostSessions, { agents: sdk.agents, resources: sdk.resources });
  } else Object.assign(sdk, researcherHosts.get(f.hostSessions));
  const profile = { profileId: person, revision: 1, displayName: 'Iris', romanName: 'Iris',
    model: { provider: 'saved-provider', id: 'worker-model' }, identity: '', instructions: '' };
  const selection = await f.service.prepareResearcher({ projectId, profile, refinement: true, assertAdmission() {} });
  const { timeoutSeconds, allowedFactIds = [], ...guards } = options;
  refinementScope.allowedFactIds = allowedFactIds;
  return { input: { projectId, workerId: person, workerPolicy, ...(timeoutSeconds && { timeoutSeconds }) },
    options: { ...guards, refinementScope, privateAssignment: { ...lease, selection } } };
}

function stoppedResearcher(workerId, runId) {
  return { workerId, runs: [runId], lastRun: runId, assignment: { state: 'assigned' }, start: { state: 'settled', runId } };
}

// A terminal journal without a confirmed stop is readable but still needs an explicit Host recheck.
async function fenceWorkerHistory(store, loc, patch = {}) {
  const meta = await store.readJson(loc);
  delete meta.workerSettledAt;
  await store.write(loc, JSON.stringify({ ...meta, abortOutcome: 'unconfirmed', ...patch }), true);
}

function completedSessionReceipt(state) {
  if (state.state === 'completed') Object.assign(state, { phase: 'completed', error: null, failurePhase: null, sdkError: null });
}

const workerSubmission = {
  prepareReply: { candidateDigest: 'b'.repeat(64), predecessorDigests: {}, precheck: { passed: true, status: null, detail: null } },
  async turn({ input, invoke, modelTurn }) {
    if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
    if (modelTurn === 1) await invoke('fact_submit', candidate);
    return 'fixture completion';
  },
};

async function recheckFixture(t, { completed = false, projectId = 'project-active-recheck', person = personA } = {}) {
  const f = await fixture(t, { realContexts: true, privateWorker: true, ...workerSubmission });
  const workerId = person;
  await f.prepareWorker(projectId, workerId);
  const run = await queueResearcher(f, projectId, workerId);
  if (completed) {
    await f.dispatch();
    const status = await waitResearcher(f, projectId, run.runId);
    assert.equal(status.state, 'finished', JSON.stringify(status.error));
    assert.deepEqual(status.verifiedFactIds, [fid]);
  } else await f.service.stopProjectWorker(projectId, run.runId);
  await f.service.dispose();
  const loc = `research/runs/${run.runId}/run.json`;
  await fenceWorkerHistory(f.store, loc);
  const bytes = await f.store.read(loc);
  const behavior = { realContexts: true, privateWorker: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions };
  const ids = { projectId, workerId, runId: run.runId };
  const g = await fixture(t, behavior, f.dataDir);
  await g.service.prepareProjectWorkerHistory(ids, () => true);
  return { g, ids, loc, bytes };
}
const recheckOptions = { guard: () => {} };
const recheckCounts = g => ({ scheduleRemove: g.calls.unschedule.length, sessionAbort: g.calls.abort.length, taskFail: g.calls.lifecycle.filter(x => x.startsWith('fail:')).length });

for (const change of ['none', 'owner revoked', 'app closed', 'timeout']) {
  test(`concurrent rechecks settle old tasks once and respect loss of authority (${change})`, async t => {
    const { g, ids, loc, bytes } = await recheckFixture(t, { completed: true });
    const meta = await g.store.readJson(loc);
    const entered = deferred(), release = deferred();
    t.after(() => release.resolve());
    const list = g.sdk.tasks.listSchedules;
    g.schedules.set('late-schedule', { scheduleId: 'late-schedule', pluginId: 'hana-math', scope: 'app',
      handlerKey: 'math-research-once', payload: { runId: ids.runId } });
    g.tasks.get(meta.taskId).status = 'pending';
    g.tasks.get(meta.coreTaskId).status = 'pending';
    g.sdk.tasks.listSchedules = async () => { entered.resolve(); await release.promise; return list(); };
    if (change === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    let authorized = true;
    const first = g.service.projectWorkerRecheck(ids, { guard: () => authorized });
    await entered.promise;
    const second = g.service.projectWorkerRecheck(ids, recheckOptions);
    if (change === 'owner revoked') authorized = false;
    if (change === 'app closed') await g.service.dispose();
    if (change === 'timeout') {
      t.mock.timers.runAll();
      for (const report of await Promise.all([first, second])) {
        assert.equal(report.state, 'unknown');
        assert.equal(report.code, 'RECHECK_TIMEOUT');
      }
      assert.equal(g.tasks.get(meta.coreTaskId).status, 'pending');
    }
    release.resolve();
    const reports = await Promise.all([first, second]);
    if (change === 'timeout') await g.service.dispose();
    for (const result of reports) assert.equal(result.state, change === 'none' ? 'settled' : 'unknown');
    if (change === 'none') {
      assert.equal(g.schedules.has('late-schedule'), false);
      assert.equal(g.tasks.get(meta.taskId).status, 'failed');
      assert.equal(g.tasks.get(meta.coreTaskId).status, 'failed');
      assert.equal(g.calls.unschedule.length, 1);
      assert.equal(recheckCounts(g).taskFail, 2);
    } else if (change !== 'timeout') {
      assert.deepEqual(recheckCounts(g), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
    }
    const failures = g.calls.lifecycle.filter(entry => entry.startsWith('fail:'));
    assert.equal(new Set(failures).size, failures.length);
    assert.equal(new Set(g.calls.abort).size, g.calls.abort.length);
    assert.equal(g.calls.starts.length, 0);
    assert.equal(g.calls.taskCreate.length, 0);
    assert.deepEqual(await g.store.read(loc), bytes);
  });
}

test('recheck counts an already-issued abort but invalidation prevents subsequent aborts/task failures and fence clear', async t => {
  const { g, ids, loc, bytes } = await recheckFixture(t, { completed: true }); let valid = true;
  const abort = g.sdk.sessions.abort, before = recheckCounts(g);
  g.sdk.sessions.abort = async input => { const receipt = await abort(input); valid = false; return receipt; };
  const dto = await g.service.projectWorkerRecheck(ids, { guard: () => valid });
  assert.equal(dto.state, 'unknown'); assert.equal(dto.recoveryUnsettledAfter, true);
  assert.deepEqual(dto.mutationAttempts, { scheduleRemove: 0, sessionAbort: 1, taskFail: 0 });
  assert.equal(g.calls.abort.length - before.sessionAbort, 1); assert.deepEqual(await g.store.read(loc), bytes);
});

test('recheck through real Project/Research improves doctor and scoped workerStop projection without changing Goal/gen/budget/restart markers', async t => {
  const { pf, p, person } = await researcherProject(t);
  const { g, ids, loc, bytes } = await recheckFixture(t, { projectId: p.projectId, person });
  const projectStore = createContextStore(pf.dataDir);
  const file = 'research/projects/' + p.projectId + '/project.json';
  await pf.service.dispose();
  const record = await projectStore.readJson(file);
  record.researchers = [stoppedResearcher(person, ids.runId)];
  await projectStore.write(file, JSON.stringify(record), true);
  await pf.open();
  pf.jobs.set(ids.runId, await g.service.projectWorkerStatus(ids.projectId, ids.runId));
  pf.research.projectWorkerDiagnostic = g.service.projectWorkerDiagnostic;
  pf.research.projectWorkerRecheck = g.service.projectWorkerRecheck;
  await pf.service.goal('start', { projectId: p.projectId, authorized: true }, projectOrigin);
  const stopped = await pf.service.goal('stop', { projectId: p.projectId }, projectOrigin);
  assert.equal(stopped.workerStop.state, 'requested'); assert.equal(stopped.workerStop.cleanupPending, true);
  assert.equal(stopped.workerStopReconciliation.state, 'pending');
  const beforeDoctor = await pf.service.doctor({ projectId: p.projectId }, projectOrigin);
  assert.equal(beforeDoctor.runs.find(row => row.runId === ids.runId).recoveryUnsettled, true);
  assert.equal(beforeDoctor.goal.generation, stopped.generation);
  const goalFile = path.join(pf.dataDir, 'research/main-controls', `${p.projectId}.json`);
  const goalBytes = await fs.readFile(goalFile);
  const projectFile = path.join(pf.dataDir, 'research/projects', p.projectId, 'project.json'), projectBytes = await fs.readFile(projectFile);
  const dto = await pf.service.recheck({ projectId: p.projectId, researcher: 'Iris', runId: ids.runId }, projectOrigin); assert.equal(dto.state, 'settled');
  const current = await pf.service.goal('status', { projectId: p.projectId }, projectOrigin), afterDoctor = await pf.service.doctor({ projectId: p.projectId }, projectOrigin);
  assert.equal(current.workerStopReconciliation.state, 'settled');
  assert.deepEqual(afterDoctor.goal, beforeDoctor.goal);
  assert.equal(afterDoctor.runs.find(row => row.runId === ids.runId).recoveryUnsettled, false);
  assert.deepEqual(current.workerStop, stopped.workerStop);
  assert.equal(current.generation, stopped.generation);
  assert.deepEqual(await fs.readFile(goalFile), goalBytes); assert.deepEqual(await fs.readFile(projectFile), projectBytes); assert.deepEqual(await g.store.read(loc), bytes);
  assert.equal(g.calls.starts.length, 0); assert.equal(g.calls.taskCreate.length, 0);
});

for (const uncertain of [false, true]) test(`explicit project recheck clears transient recovery only (real uncertainty=${uncertain})`, async (t) => {
  const projectId = 'project-recheck', workerId = personA, f = await fixture(t, { realContexts: true });
  await f.prepareWorker(projectId, workerId);
  const run = await queueResearcher(f, projectId, workerId);
  await f.service.stopProjectWorker(projectId, run.runId); await f.service.dispose();
  const loc = `research/runs/${run.runId}/run.json`;
  const ids = { projectId, workerId, runId: run.runId };
  await fenceWorkerHistory(f.store, loc, uncertain ? { indeterminate: true, pendingMutations: [{ callTag: 'opaque-unsettled-mutation' }] } : {});
  const before = await f.store.read(loc);
  const behavior = { realContexts: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions, taskListError: true };
  const g = await fixture(t, behavior, f.dataDir);
  await g.service.prepareProjectWorkerHistory(ids, () => true);
  assert.equal((await g.service.projectWorkerStatus(projectId, run.runId)).recoveryUnsettled, true);
  await assert.rejects(g.service.stopProjectWorker(projectId, run.runId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  const recheck = () => g.service.projectWorkerRecheck(ids, recheckOptions);
  if (uncertain) await assert.rejects(recheck(), { code: 'RECHECK_RUN_DIRTY' });
  else assert.equal((await recheck()).code, 'RECHECK_UNCONFIRMED');
  assert.equal((await g.service.projectWorkerStatus(projectId, run.runId)).recoveryUnsettled, true);
  behavior.taskListError = false;
  await assert.rejects(queueResearcher(g, projectId, workerId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  if (uncertain) await assert.rejects(recheck(), { code: 'RECHECK_RUN_DIRTY' });
  else assert.equal((await recheck()).code, 'RECHECK_SETTLED');
  const status = g.service.projectWorkerDiagnostic(projectId, run.runId);
  assert.equal(status.recoveryUnsettled, uncertain); assert.equal(status.indeterminate, uncertain);
  assert.equal(status.unsettledMutation, uncertain); assert.equal(status.pendingMutationCount, uncertain ? 1 : 0);
  assert.deepEqual(await g.store.read(loc), before);
  assert.equal(g.calls.taskCreate.length, 0);
  if (uncertain) await assert.rejects(queueResearcher(g, projectId, workerId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  else {
    const next = await queueResearcher(g, projectId, workerId);
    assert.notEqual(next.runId, run.runId); await g.service.stopProjectWorker(projectId, next.runId, { force: true });
    assert.deepEqual(await g.store.read(loc), before);
  }
});

test('a damaged Worker journal blocks its project before Host session discovery, not other projects', async (t) => {
  const projectId = 'project-ref', workerId = personA;
  const f = await fixture(t, { realContexts: true, privateWorker: true, ...workerSubmission, onSessionStop: completedSessionReceipt });
  await f.prepareWorker(projectId, workerId);
  const run = await queueResearcher(f, projectId, workerId); await f.dispatch();
  assert.equal((await waitResearcher(f, projectId, run.runId)).state, 'finished'); await f.service.dispose();
  const refFile = `context/projects/${projectId}/workers/${workerId}/run-ref.json`;
  assert.deepEqual(await f.store.readJson(refFile), { schemaVersion: 1, projectId, workerId, runId: run.runId });
  const loc = `research/runs/${run.runId}/run.json`, original = await f.store.read(loc);
  await f.store.write(loc, '{opaque bad JSON', true);
  const g = await fixture(t, { realContexts: true, privateWorker: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions }, f.dataDir);
  const discovery = t.mock.method(g.sdk.sessions, 'list');
  await assert.rejects(g.service.prepareProjectWorkerHistory({ projectId, workerId, runId: run.runId }, () => true), { code: 'RECOVERY_RECORD_INVALID' });
  await assert.rejects(queueResearcher(g, projectId, workerId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  await g.prepareWorker(projectId, personB);
  await assert.rejects(queueResearcher(g, projectId, personB), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal(discovery.mock.callCount(), 0);
  assert.equal(g.calls.taskCreate.length, 0); assert.equal(g.calls.starts.length, 0);
  assert.equal((await g.store.read(loc)).toString(), '{opaque bad JSON');
  assert.equal((await g.store.readJson(refFile)).runId, run.runId);
  await g.prepareWorker('project-ref-independent', personA);
  const independent = await queueResearcher(g, 'project-ref-independent', personA);
  await g.service.stopProjectWorker(independent.projectId, independent.runId);
  assert.equal((await waitResearcher(g, independent.projectId, independent.runId)).state, 'stopped');

  // The single-seat fixture can reassign Iris only after the original journal proves settlement.
  await g.store.write(loc, original, true);
  const inspected = await g.service.projectWorkerReconcile({ projectId, mode: 'inspect', targets: [{ workerId, runId: run.runId }] }, recheckOptions);
  assert.equal(inspected.runs[0].settled, true);
  await createPrivatePool(g.sdk).transaction(async ({ index, commit }) => {
    const prior = Object.values(index.reservations).find(lease => lease.projectId === projectId && lease.person === personA);
    assert.equal(prior.attempt, run.runId);
    delete index.reservations[prior.id];
    index.people[personA].romanName = 'Ada';
    await commit();
  });
  const other = await queueResearcher(g, projectId, personB);
  await g.service.stopProjectWorker(projectId, other.runId);
  assert.equal((await waitResearcher(g, projectId, other.runId)).state, 'stopped');
  assert.equal((await g.store.readJson(refFile)).runId, run.runId);
});

for (const mismatch of ['missing-target', 'wrong-project', 'wrong-worker']) test(`worker run reference rejects ${mismatch} before external work`, async (t) => {
  const f = await fixture(t, { realContexts: true, privateWorker: true }), projectId = 'project-invalid-ref', workerId = personA;
  await f.prepareWorker(projectId, workerId);
  const old = await queueResearcher(f, projectId, workerId); await f.service.stopProjectWorker(projectId, old.runId);
  assert.equal((await waitResearcher(f, projectId, old.runId)).state, 'stopped');
  const refFile = `context/projects/${projectId}/workers/${workerId}/run-ref.json`, ref = await f.store.readJson(refFile);
  if (mismatch === 'missing-target') ref.runId = 'run-absent';
  else if (mismatch === 'wrong-project') ref.projectId = 'project-other';
  else { const loc = `research/runs/${old.runId}/run.json`, meta = await f.store.readJson(loc);
    meta.workerId = personB;
    await f.store.write(loc, JSON.stringify(meta), true);
  }
  await f.store.write(refFile, JSON.stringify(ref), true);
  const tasks = f.calls.taskCreate.length;
  // Project scope validates the locator; the run guard independently rereads the target journal.
  const code = mismatch === 'wrong-worker' ? 'WORKER_RUN_REF_INVALID' : 'PROJECT_HISTORY_UNCONFIRMED';
  await assert.rejects(queueResearcher(f, projectId, workerId), { code });
  assert.equal(f.calls.taskCreate.length, tasks); assert.equal(f.calls.starts.length, 0);
  assert.deepEqual(await f.store.readJson(refFile), ref);
});

test('worker reference atomic write failure cannot start a root task, Core task, schedule or session', async (t) => {
  const f = await fixture(t, { realContexts: true, privateWorker: true }), projectId = 'project-ref-write', workerId = personA;
  await f.prepareWorker(projectId, workerId);
  const destination = f.store.absolute(`context/projects/${projectId}/workers/${workerId}/run-ref.json`), rename = fs.rename;
  let injected = 0;
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === destination) { injected++; throw Object.assign(new Error('opaque ref write failure'), { code: 'EIO' }); }
    return rename(from, to);
  });
  syncBuiltinESMExports(); const restore = () => { mocked.mock.restore(); syncBuiltinESMExports(); }; t.after(restore);
  await assert.rejects(queueResearcher(f, projectId, workerId), { code: 'EIO' }); restore();
  assert.equal(injected, 1); assert.equal(f.calls.taskCreate.length, 0); assert.equal(f.calls.schedule.length, 0); assert.equal(f.calls.starts.length, 0);
  await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
});

test('a timed run uses the saved roles and gives its owner the registered fact only once', async (t) => {
  let pendingSeen = false;
  const f = await fixture(t, { onPending(value, calls) { assert.equal(value.pending, true); assert.equal(calls.starts.filter((s) => s.role === 'verifier').length, 0); pendingSeen = true; } });
  const queued = await f.service.run({ problem: 'fixture problem' }, origin);
  assert.equal(queued.state, 'queued'); assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.profiles.length, 0);
  assert.equal(f.calls.taskCreate[0].callToken, origin.callToken); assert.equal(f.calls.taskCreate[0].delivery, 'next-step');
  assert.equal(f.calls.schedule[0].scope, 'app'); assert.equal(f.calls.schedule[0].callToken, undefined);
  const launch = await f.dispatch(); assert.equal(launch.status, 'started');
  const result = await f.wait(queued.runId);
  assert.equal(result.state, 'finished', JSON.stringify(result.error)); assert.equal(result.theoremEstablished, false); assert.deepEqual(result.verifiedFactIds, [fid]); assert.ok(pendingSeen);
  for (const { selection, role } of f.calls.starts) {
    assert.equal(selection.agentId, `saved-${role}`);
    assert.equal(selection.model.id, `${role}-model`);
  }
  assert.ok(f.calls.cores[0].disposed); assert.ok(f.calls.unschedule.length);
  assert.equal((await f.dispatch()).status, 'ignored');
  const metadata = await f.store.readJson(`research/runs/${queued.runId}/run.json`);
  assert.equal(metadata.owner.sessionId, 'owner-stable-id'); assert.ok(!JSON.stringify(metadata).includes(origin.callToken)); assert.ok(!JSON.stringify(metadata).includes(candidate.proof));
  const full = await f.service.result(queued.runId, fid, origin);
  assert.deepEqual(full, { runId: queued.runId, projectId: 'fixture-project', fact: { fact_id: fid, markdown: '---\nfact_id: ' + fid + '\n---\nFull fixture Markdown\n', predecessors: [] } });
  assert.ok(f.calls.cores.every(core => core.disposed));
});

test('an uncertain mutation blocks shared admission and preserves the original journal', async (t) => {
  const behavior = { realContexts: true, coreDisposeError: true, coreError: { operation: 'fact_submit', error: Object.assign(new Error('opaque failure'), {
    code: 'RESEARCH_RUNTIME_FAILED', phase: 'start', requestId: '12345678-1234-1234-1234-123456789abc', startOutcome: 'unknown', indeterminate: true, cleanup: { confirmed: false, errors: [] },
  }) } };
  const f = await fixture(t, behavior);
  const old = await f.service.run({ problem: 'opaque old project' }, origin); await f.dispatch(); await f.wait(old.runId); await f.waitIdle(old.runId);
  const before = await f.store.read(`research/runs/${old.runId}/run.json`), oldMeta = JSON.parse(before);
  assert.equal(oldMeta.runtimeCleanupPending, true); assert.equal(oldMeta.indeterminate, true); assert.equal(oldMeta.pendingMutations.length, 1);
  const oldActor = (await f.sessionStarted.promise).caller;
  behavior.coreError = null; behavior.coreDisposeError = false;
  await assertSharedRunBlocked(f, old.runId);
  await assert.rejects(f.service.result(old.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  await assert.rejects(f.service.invoke('fact_search', { query: 'opaque' }, oldActor), { code: 'CALLER_UNBOUND' });
  assert.deepEqual(await f.store.read(`research/runs/${old.runId}/run.json`), before);
});

test('simultaneous fresh admissions reserve exactly one current coordinator', async (t) => {
  const f = await fixture(t);
  const replies = await Promise.allSettled([f.service.run({ problem: 'opaque one' }, origin), f.service.run({ problem: 'opaque two' }, origin)]);
  assert.equal(replies.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(replies.find(r => r.status === 'rejected').reason.code, 'RUN_BUSY');
  assert.equal(f.calls.taskCreate.length, 1); assert.equal(f.calls.starts.length, 0);
  await f.service.stop(replies.find(r => r.status === 'fulfilled').value.runId, origin);
});

test('a stopped metadata state does not release an unfinished current pipeline', async (t) => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
  const f = await fixture(t, { realContexts: true, beforeCore: async ({ operation }) => {
    if (operation === 'fact_submit') { entered.resolve(); await gate.promise; }
  } });
  const old = await f.service.run({ problem: 'opaque pending pipeline' }, origin); await f.dispatch(); await entered.promise;
  const stopped = await f.service.stop(old.runId, origin);
  assert.equal(stopped.state, 'stopped'); assert.equal(stopped.finalizing, false); assert.equal(stopped.coordinatorActive, true);
  await assert.rejects(f.service.run({ problem: 'too early' }, origin), { code: 'RUN_BUSY' });
  gate.resolve(); await f.waitIdle(old.runId);
  await assertSharedRunBlocked(f, old.runId);
});

test('unavailable data root rejects admission before tasks or model messages', async (t) => {
  const f = await fixture(t), displaced = f.dataDir + '-saved';
  await fs.rename(f.dataDir, displaced); await fs.writeFile(f.dataDir, 'opaque not-a-directory');
  try {
    const g = await fixture(t, {}, f.dataDir);
    await assert.rejects(g.service.run({ problem: 'must not start' }, origin), { code: 'RECOVERY_BLOCKED' });
    assert.equal(g.calls.taskCreate.length, 0); assert.equal(g.calls.starts.length, 0);
  } finally { await fs.unlink(f.dataDir); await fs.rename(displaced, f.dataDir); }
});

test('a reused project result is refused before Core or model creation', async (t) => {
  const f = await fixture(t, { prepared: { reused: true } });
  const run = await f.service.run({ problem: 'opaque' }, origin); await f.dispatch(); const result = await f.waitIdle(run.runId);
  assert.equal(result.error.code, 'PROJECT_NOT_FRESH'); assert.equal(f.calls.cores.length, 0); assert.equal(f.calls.starts.length, 0);
});

test('Core runs under its own App task and historical reads keep the original owner', async (t) => {
  const f = await fixture(t); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId); await f.service.stop(run.runId, origin);
  const status = await f.service.status(run.runId, origin), meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.notEqual(status.coreTaskId, status.taskId);
  assert.equal(f.tasks.get(status.coreTaskId).scope, 'app');
  assert.equal(f.calls.cores[0].options.taskId, status.coreTaskId);
  assert.equal(f.tasks.get(status.coreTaskId).status, 'completed'); assert.equal(f.tasks.get(status.coreTaskId).parentSessionId, null);
  assert.equal(f.tasks.get(status.taskId).scope, 'session'); assert.equal(meta.owner.sessionPath, origin.sessionPath);
  await f.service.result(run.runId, undefined, origin); assert.equal(f.calls.cores.at(-1).options, undefined);
  assert.equal(f.calls.taskCreate.length, 2);
});

for (const patch of [{ pluginId: 'foreign' }, { taskId: 'task-1' }]) {
  test(`a Core receipt for a foreign app or root task cannot authorize execution (${JSON.stringify(patch)})`, async t => {
    const f = await fixture(t, { coreTaskCreateReceipt: patch }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId);
    const status = await f.service.stop(run.runId, origin);
    assert.equal(status.coreTaskId, null); assert.equal(status.coreTaskCreatePending, true); assert.equal(status.coreTaskSettlementPending, true);
    assert.equal(status.cleanupPending, true); assert.equal(f.calls.cores.length, 0); assert.equal(f.calls.starts.length, 0);
    assert.equal(f.calls.taskCreate.length, 2);
    await f.waitIdle(run.runId);
    await assertSharedRunBlocked(f, run.runId);
    await assert.rejects(f.service.setToolMode(run.runId, 'main', 'full', origin), { code: 'RECOVERY_BLOCKED', blockingRunId: run.runId });
  });
}

test('Core get identity mismatch after creation cannot start Core or role sessions', async (t) => {
  const f = await fixture(t, { coreTaskGetReceipt: { parentSessionId: 'foreign' } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId); const status = await f.service.stop(run.runId, origin);
  assert.equal(status.coreTaskCreatePending, false); assert.equal(status.coreTaskSettlementPending, true); assert.equal(status.cleanupPending, true);
  assert.equal(f.calls.cores.length, 0); assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.taskCreate.length, 2);
});

test('late Core create receipt after cancellation is settled without constructing a runtime', async (t) => {
  const gate = deferred(); const f = await fixture(t, { coreTaskGate: gate });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); const task = await f.coreTaskCreated.promise;
  const stopping = f.service.stop(run.runId, origin); await tick();
  assert.equal((await f.service.status(run.runId, origin)).coreTaskCreatePending, true); assert.equal(f.calls.cores.length, 0);
  gate.resolve(); await stopping;
  assert.equal(task.status, 'canceled'); assert.equal(f.calls.cores.length, 0); assert.equal(f.calls.starts.length, 0);
  const status = await f.service.status(run.runId, origin); assert.equal(status.coreTaskId, task.taskId);
  assert.equal(status.coreTaskCreatePending, false); assert.equal(status.coreTaskSettlementPending, false); assert.equal(status.cleanupPending, false);
});

test('a Core receipt arriving after control timeouts is compensated without another create', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const gate = deferred(); t.after(() => gate.resolve());
  const f = await fixture(t, { coreTaskGate: gate }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const task = await f.coreTaskCreated.promise;
  t.mock.timers.tick(10001);
  let persisted;
  for (let n = 0; n < 1000; n++) {
    persisted = await f.store.readJson(`research/runs/${run.runId}/run.json`);
    if (persisted.phase === 'finalizing') break;
    await tick();
  }
  assert.equal(persisted.phase, 'finalizing'); await tick();
  t.mock.timers.tick(15001);
  const timedOut = await f.wait(run.runId);
  assert.equal(timedOut.coreTaskCreatePending, true); assert.equal(timedOut.cleanupPending, true); assert.equal(f.calls.cores.length, 0);
  const settled = deferred(), fail = f.sdk.tasks.fail;
  f.sdk.tasks.fail = async (id, error) => { const value = await fail(id, error); if (id === task.taskId) settled.resolve(); return value; };
  gate.resolve(); await settled.promise;
  const final = await f.service.stop(run.runId, origin);
  assert.equal(final.coreTaskCreatePending, false); assert.equal(final.coreTaskSettlementPending, false); assert.equal(final.cleanupPending, false);
  assert.equal(f.calls.taskCreate.length, 2); assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.cores.length, 0);
});

test('unknown Core creation is not inferred or settled from a matching Host task on restart', async (t) => {
  const f = await fixture(t, { coreTaskCreateError: new Error('fixture unknown create') });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId); await f.service.stop(run.runId, origin); await f.service.dispose();
  const bytes = await f.store.read(`research/runs/${run.runId}/run.json`);
  const g = await fixture(t, { tasks: f.tasks, schedules: f.schedules }, f.dataDir);
  const status = await g.service.status(run.runId, origin), meta = await g.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.equal(status.coreTaskId, null); assert.equal(status.coreTaskCreatePending, true); assert.equal(status.coreTaskSettlementPending, true); assert.equal(status.cleanupPending, true);
  assert.equal(status.taskId, run.taskId); assert.equal(meta.owner.sessionPath, origin.sessionPath);
  await assertSharedRunBlocked(g, run.runId);
  assert.equal([...g.tasks.values()].find((task) => task.scope === 'app').status, 'pending');
  await assertHistoryUnchanged(g, run.runId, bytes);
});

for (const [failure, behavior] of [
  ['the failure receipt is lost', { coreTaskFailError: new Error('fixture settlement unavailable'), noAssignment: true }],
  ['the completion receipt belongs to a different task', { coreTaskCompleteReceipt: { taskId: 'foreign' } }],
]) test(`Core settlement stays pending when ${failure}`, async t => {
  const f = await fixture(t, behavior);
  const run = await f.service.run({ problem: 'fixture' }, origin);
  await f.dispatch();
  await f.wait(run.runId);
  const status = await f.service.stop(run.runId, origin);
  assert.equal(status.coreTaskSettlementPending, true);
  assert.equal(status.cleanupPending, true);
  assert.equal(status.coreTaskCreatePending, false);
  assert.notEqual(status.coreTaskId, status.taskId);
  const released = f.calls.lifecycle.indexOf('dispose:1');
  const attempted = f.calls.lifecycle.findIndex(event => event.endsWith(`:${status.coreTaskId}`));
  assert.ok(released >= 0 && released < attempted, f.calls.lifecycle.join(', '));
});

test('a missing Verifier model prevents project and session setup', async t => {
  const catalog = { models: ['main', 'worker'].map(role => ({ provider: 'saved-provider', id: `${role}-model` })) };
  const f = await fixture(t, { officialSdk: true, catalog });
  const run = await f.service.run({ problem: 'fixture' }, origin);
  await f.dispatch();
  const status = await f.wait(run.runId);
  assert.equal(status.state, 'failed');
  assert.equal(status.error.code, 'MODEL_NOT_AVAILABLE');
  assert.equal(status.projectId, null);
  assert.equal(status.cleanupPending, false);
  assert.equal(f.calls.contexts.length, 0);
  assert.equal(f.calls.starts.length, 0);
  assert.equal(f.calls.cores.length, 0);
});

test('only the owning session can inspect or stop an active timed run', async (t) => {
  const f = await fixture(t);
  const run = await f.service.run({ problem: 'fixture' }, origin);
  await assert.rejects(f.service.run({ problem: 'another' }, origin), { code: 'RUN_BUSY' });
  for (const method of [() => f.service.status(run.runId, { ...origin, sessionPath: '/other' }), () => f.service.result(run.runId, fid, { ...origin, sessionPath: '/other' }), () => f.service.stop(run.runId, { ...origin, sessionPath: '/other' })]) await assert.rejects(method(), { code: 'OWNER_DENIED' });
  await assert.rejects(f.service.invoke('fact_get', { factId: fid }, origin), { code: 'CALLER_UNBOUND' });
  const stopped = await f.service.stop(run.runId, origin); assert.equal(stopped.state, 'stopped'); assert.equal(stopped.cleanupPending, false);
  assert.equal((await f.dispatch()).status, 'ignored'); assert.equal(f.calls.starts.length, 0);
});

test('timed workers receive the saved assignment and the result of their previous submission', async (t) => {
  const task = 'opaque assigned B-9f843';
  const f = await fixture(t, { realContexts: true, turn: async ({ input, invoke, workerIndex }) => {
    if (input.planning) {
      await assert.rejects(invoke('fact_submit', candidate), { code: 'ROLE_DENIED' });
      return task;
    }
    if (input.role === 'worker') {
      assert.ok(input.prompt.includes(task));
      assert.deepEqual(await invoke('math_material_read', { path: 'TASK.md' }), { path: 'TASK.md', content: task + '\n' });
      await assert.rejects(invoke('math_material_read', { path: '../main/TASK.md' }), { code: 'ROLE_DENIED' });
      if (workerIndex === 1) await invoke('search_arxiv_theorems', { query: 'fixture query' });
      if (workerIndex === 3) assert.ok(input.prompt.includes(fid));
      if (workerIndex === 2) await invoke('fact_submit', candidate);
    }
    if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
    return 'opaque turn complete';
  } });
  const run = await f.service.run({ problem: 'opaque fixture', workerTask: 'opaque initial A-82dda' }, origin); await f.dispatch();
  const status = await f.wait(run.runId);
  assert.equal(status.state, 'finished', JSON.stringify(status.error));
  assert.deepEqual(status.verifiedFactIds, [fid]);
  assert.equal(f.calls.literature[0][0], 'fixture query');
});

test('a single planning answer waits for the assignment write before starting work', async t => {
  const gate = deferred(), entered = deferred(); let writes = 0;
  const f = await fixture(t, { realContexts: true, assignGate: gate, onAssign() { writes++; entered.resolve(); },
    turn: async ({ input }) => input.planning ? 'opaque B' : 'opaque no candidate' });
  const run = await f.service.run({ problem: 'opaque fixture' }, origin); await f.dispatch(); await entered.promise; await tick();
  try { assert.equal(writes, 1); assert.equal(f.calls.starts.filter(call => call.role === 'worker').length, 0); }
  finally { gate.resolve(); }
  assert.equal((await f.wait(run.runId)).state, 'finished'); assert.equal(writes, 1);
});

test('an assignment write failure leaves no worker running', async t => {
  let injected = false, assigning = false;
  const f = await fixture(t, { realContexts: true, onAssign() { assigning = true; },
    turn: async () => 'opaque replacement B' });
  const original = fs.rename;
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (assigning && to.startsWith(f.dataDir) && to.endsWith('/TASK.md')) {
      injected = true;
      throw Object.assign(new Error('opaque write failure'), { code: 'EIO' });
    }
    return original(from, to);
  });
  syncBuiltinESMExports(); const restore = () => { mocked.mock.restore(); syncBuiltinESMExports(); }; t.after(restore);
  const run = await f.service.run({ problem: 'opaque fixture', workerTask: 'opaque initial A' }, origin); await f.dispatch();
  const status = await f.wait(run.runId); restore(); assert.equal(status.state, 'failed'); assert.equal(injected, true); assert.equal(status.error.code, 'EIO');
  assert.equal(f.calls.starts.filter(call => call.role === 'worker').length, 0);
});

for (const damage of ['missing', 'replaced']) test(`next worker turn rereads TASK and refuses a ${damage} file`, async (t) => {
  const f = await fixture(t, { realContexts: true, turn: async ({ input, invoke }) => {
    if (input.planning) return 'opaque B';
    if (input.role === 'worker') {
      if (damage === 'missing') await fs.unlink(path.join(input.cwd, 'TASK.md'));
      else await fs.writeFile(path.join(input.cwd, 'TASK.md'), damage === 'empty' ? ' \n\t' : 'different assignment\n');
    }
    return 'opaque no candidate';
  } });
  const run = await f.service.run({ problem: 'opaque fixture' }, origin); await f.dispatch();
  const status = await f.wait(run.runId); assert.equal(status.state, 'failed');
  assert.equal(status.error.code, 'WORKER_ASSIGNMENT_INVALID');
  assert.equal(f.calls.starts.filter(call => call.role === 'worker').length, 1);
  assert.equal(f.calls.starts.filter(call => call.role === 'verifier').length, 0);
});

test('rejected verifier feedback reaches new worker sessions, bounded at three', async (t) => {
  const f = await fixture(t, { report: BAD, allRounds: true }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const result = await f.wait(run.runId); assert.equal(result.state, 'finished'); assert.deepEqual(result.verifiedFactIds, []);
  assert.equal(f.calls.starts.filter((s) => s.role === 'worker').length, 3); assert.equal(f.calls.starts.filter((s) => s.role === 'verifier').length, 3);
  assert.ok(f.calls.starts.filter(s => s.role === 'worker')[1].prompt.includes(BAD.repair_hints));
  assert.equal(f.calls.core.filter((c) => c.operation === 'fact_submit').length, 3);
  assert.equal(new Set(f.calls.starts.filter((s) => s.role === 'verifier').map((s) => s.cwd)).size, 3);
});

// Advance only when the service arms its one-second retry or between-round delay.
// Disk writes and cancellation must finish in their normal order before the next retry.
async function retryFixture(t, behavior) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const f = await fixture(t, behavior);
  async function dispatchAndWait(run, duringDelay) {
    const schedule = globalThis.setTimeout, delayMs = 1_000;
    let waiting = deferred();
    const timer = t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
      const handle = schedule(fn, ms, ...args);
      if (ms === delayMs) waiting.resolve();
      return handle;
    });
    try {
      await f.dispatch();
      const finished = behavior.privateWorker
        ? f.finished.then(tick).then(() => f.service.projectWorkerStatus(run.projectId, run.runId))
        : f.wait(run.runId);
      for (;;) {
        const status = await Promise.race([finished, waiting.promise]);
        if (status) return status;
        waiting = deferred();
        await duringDelay?.();
        t.mock.timers.tick(delayMs);
      }
    } finally { timer.mock.restore(); }
  }
  return { ...f, dispatchAndWait };
}

test('candidate settlement fence is durable before final Core submission', async t => {
  let f, checked = false;
  f = await fixture(t, { beforeCore: async ({ binding, operation }) => {
    if (operation !== 'fact_submit') return;
    const meta = await f.store.readJson(`research/runs/${binding.runId}/run.json`);
    t.diagnostic(`candidate settlement before submit: ${JSON.stringify(meta.candidateSettlement)}`);
    assert.equal(meta.candidateSettlement?.schemaVersion, 1); assert.equal(meta.candidateSettlement.stage, 'submitting');
    assert.equal(meta.candidateSettlement.submissionId, meta.submissions[0].submissionId); checked = true;
  } });
  const run = await f.service.run({ problem: 'opaque durable settlement' }, origin); await f.dispatch();
  assert.equal((await f.wait(run.runId)).state, 'finished'); assert.equal(checked, true);
  assert.equal((await f.store.readJson(`research/runs/${run.runId}/run.json`)).candidateSettlement, null);
});

test('production candidate metadata crash cuts stay fenced on restart without verifier/write/read replay', async t => {
  let f, acceptedReceipt = false; const cuts = new Map(), rename = fs.rename, open = fs.open;
  const opening = t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (typeof file === 'string' && /\/(receipt|result)\.json$/.test(file)) {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (...values) => {
        const result = await write(...values);
        if (file.endsWith('/receipt.json')) { const packet = JSON.parse(values[0]); if (packet.ok && packet.result?.accepted) acceptedReceipt = true; }
        if (file.endsWith('/result.json') && file.includes('/submissions/')) cuts.set('result-file', JSON.parse(await fs.readFile(file.slice(0, file.indexOf('/submissions/')) + '/run.json')));
        return result;
      };
    }
    return handle;
  });
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    const result = await rename(from, to);
    if (!f || !to.startsWith(f.dataDir)) return result;
    if (to.endsWith('/run.json')) {
      const meta = JSON.parse(await fs.readFile(to)), marker = meta.candidateSettlement;
      if (marker?.stage === 'submitting' && !meta.pendingMutations.length) cuts.set(acceptedReceipt ? 'receipt-cleared' : 'fence', structuredClone(meta));
      if (marker?.stage === 'canonical-readback') cuts.set('readback-stage', structuredClone(meta));
      if (marker === null && meta.submissions.some(sub => sub.state === 'accepted') && !cuts.has('closed')) cuts.set('closed', structuredClone(meta));
    }
    return result;
  }); syncBuiltinESMExports();
  let run;
  try { f = await fixture(t, { realContexts: true, privateWorker: true, ...workerSubmission }); await f.prepareWorker('settlement-cuts', personA);
    run = await queueResearcher(f, 'settlement-cuts'); await f.dispatch(); await waitResearcher(f, 'settlement-cuts', run.runId); await f.service.dispose();
  } finally { mocked.mock.restore(); opening.mock.restore(); syncBuiltinESMExports(); }
  assert.deepEqual([...cuts.keys()].sort(), ['closed', 'fence', 'readback-stage', 'receipt-cleared', 'result-file'].sort());
  const resultFile = cuts.get('closed').submissions[0].resultFile, resultBytes = await f.store.read(resultFile);
  for (const [label, meta] of cuts) {
    if (['fence', 'receipt-cleared'].includes(label)) await fs.rm(f.store.absolute(resultFile), { force: true }); else await f.store.write(resultFile, resultBytes, true);
    await f.store.write(`research/runs/${run.runId}/run.json`, JSON.stringify(meta), true);
    const reopened = await fixture(t, { realContexts: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions }, f.dataDir);
    await reopened.service.prepareProjectWorkerHistory({ projectId: 'settlement-cuts', workerId: personA, runId: run.runId }, () => true);
    const status = await reopened.service.projectWorkerStatus('settlement-cuts', run.runId);
    assert.equal(status.candidateSettlement === null, label === 'closed');
    assert.deepEqual(status.verifiedFactIds, label === 'closed' ? [fid] : []);
    if (label !== 'closed') {
      await assert.rejects(queueResearcher(reopened, 'settlement-cuts'), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
      assert.equal(reopened.calls.taskCreate.length, 0);
      await assert.rejects(reopened.service.result(run.runId, fid, origin), { code: 'OWNER_DENIED' });
    }
    assert.equal(reopened.calls.core.length, 0); assert.equal(reopened.calls.starts.length, 0); await reopened.service.dispose();
  }
});

for (const kind of ['malformed', 'inconsistent']) test(`a ${kind} settlement blocks replay of this worker without blocking unrelated work`, async t => {
  const f = await fixture(t, { realContexts: true, privateWorker: true, ...workerSubmission });
  await f.prepareWorker('settlement-recovery', personA);
  const run = await queueResearcher(f, 'settlement-recovery'); await f.dispatch(); await waitResearcher(f, 'settlement-recovery', run.runId); await f.service.dispose();
  const file = `research/runs/${run.runId}/run.json`, meta = await f.store.readJson(file), sub = meta.submissions[0];
  sub.state = 'verifying';
  meta.candidateSettlement = kind === 'malformed'
    ? { schemaVersion: 1, private: '/PRIVATE/fixture' }
    : { schemaVersion: 1, submissionId: 'submission-missing', stage: 'submitting', round: meta.round };
  await f.store.write(file, JSON.stringify(meta), true); const bytes = await f.store.read(file);
  const restored = await fixture(t, { realContexts: true, privateWorker: true, tasks: f.tasks, schedules: f.schedules, hostSessions: f.hostSessions }, f.dataDir);
  const ids = { projectId: 'settlement-recovery', workerId: personA, runId: run.runId };
  await restored.service.prepareProjectWorkerHistory(ids, () => true);
  const status = await restored.service.projectWorkerStatus('settlement-recovery', run.runId);
  assert.equal(status.candidateSettlement.pending, true);
  assert.equal(status.candidateSettlement.valid, false);
  assert.doesNotMatch(JSON.stringify(status.candidateSettlement), /PRIVATE|resultFile/);
  await assert.rejects(queueResearcher(restored, ids.projectId), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  await assert.rejects(restored.service.projectWorkerRecheck(ids, recheckOptions), { code: 'RECHECK_RUN_DIRTY' });
  assert.equal(restored.calls.taskCreate.length, 0);
  assert.deepEqual(await f.store.read(file), bytes); assert.equal(restored.calls.core.length, 0); assert.equal(restored.calls.starts.length, 0);
  await restored.prepareWorker('settlement-other', personA);
  const other = await queueResearcher(restored, 'settlement-other', personA); assert.ok(other.runId);
  await restored.service.dispose();
});

const prepareBusy = () => Object.assign(new Error('opaque Core busy'), { code: 'RESEARCH_RUNTIME_REJECTED',
  coreError: { code: 'busy', message: 'project is busy' }, operation: 'prepare_submission',
  requestId: 'a9ce7831-83e1-45af-8a5f-3fe37dd72af8', runtimeId: '46cb1cae-86e1-42f3-9bc4-323708c7a481',
  phase: 'result', runtimeState: 'exited', exitCode: 0, signal: null, startOutcome: 'acknowledged',
  processTerminalConfirmed: true, indeterminate: false, cleanup: { confirmed: true, errors: [] } });

test('accepted canonical busy retries only the read once under the same candidate', async t => {
  let reads = 0;
  const error = prepareBusy(); error.operation = 'fact_get';
  const f = await retryFixture(t, { beforeCore: ({ operation }) => { if (operation === 'fact_get' && ++reads === 1) throw error; } });
  const run = await f.service.run({ problem: 'opaque canonical read retry' }, origin);
  const status = await f.dispatchAndWait(run);
  assert.equal(status.state, 'finished'); assert.equal(status.candidateSettlement, null); assert.deepEqual(status.verifiedFactIds, [fid]);
  assert.equal(reads, 2); assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, 1);
  assert.equal(f.calls.starts.filter(s => s.role === 'verifier').length, 1);
});

for (const mode of ['second-busy', 'revoked', 'wrong-id']) test(`canonical retry retains accepted evidence on ${mode}`, async t => {
  let reads = 0;
  const busy = prepareBusy(); busy.operation = 'fact_get';
  const behavior = { beforeCore: ({ operation }) => {
    if (operation !== 'fact_get') return;
    if (++reads === 1) throw busy;
    if (mode === 'second-busy') throw busy;
    if (mode === 'revoked') { busy.coreError.code = 'revoked'; throw busy; }
    behavior.readReply = { fact_id: 'f'.repeat(16), markdown: 'opaque wrong ID' };
  } };
  const f = await retryFixture(t, behavior), run = await f.service.run({ problem: 'opaque canonical failure' }, origin);
  const status = await f.dispatchAndWait(run);
  assert.equal(status.state, 'failed'); assert.equal(status.candidateSettlement.pending, true); assert.equal(status.candidateSettlement.stage, 'canonical-readback');
  assert.equal(status.candidateSettlement.readbackRetryReserved, true); assert.deepEqual(status.verifiedFactIds, []); assert.equal(reads, mode === 'second-busy' ? 5 : 2);
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`); assert.equal((await f.store.readJson(meta.submissions[0].resultFile)).accepted, true);
  assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, 1); assert.equal(f.calls.starts.filter(s => s.role === 'verifier').length, 1);
});

for (const boundary of ['result-file', 'readback-stage']) test(`accepted evidence remains fenced after ${boundary} EIO`, async t => {
  let injected = false; const open = fs.open, rename = fs.rename;
  const opening = t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (boundary === 'result-file' && typeof file === 'string' && file.endsWith('/result.json') && file.includes('/submissions/')) {
      handle.writeFile = async () => { injected = true; throw Object.assign(new Error('opaque result file'), { code: 'EIO' }); };
    }
    return handle;
  });
  const renaming = t.mock.method(fs, 'rename', async (from, to) => {
    if (boundary === 'readback-stage' && !injected && to.endsWith('/run.json') && JSON.parse(await fs.readFile(from)).candidateSettlement?.stage === 'canonical-readback') {
      injected = true; throw Object.assign(new Error('opaque readback stage'), { code: 'EIO' });
    }
    return rename(from, to);
  }); syncBuiltinESMExports();
  try {
    const f = await fixture(t), run = await f.service.run({ problem: 'opaque result evidence' }, origin); await f.dispatch(); const status = await f.wait(run.runId);
    assert.equal(injected, true); assert.equal(status.state, 'failed'); assert.equal(status.candidateSettlement.pending, true); assert.deepEqual(status.verifiedFactIds, []);
    const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`), tags = await f.store.list(meta.mutationReceipts);
    const receipts = await Promise.all(tags.map(tag => f.store.readJson(`${meta.mutationReceipts}/${tag}/receipt.json`)));
    assert.ok(receipts.some(receipt => receipt.ok && receipt.operation === 'fact_submit' && receipt.result.accepted && receipt.result.fact_id === fid));
    assert.equal(f.calls.core.filter(call => call.operation === 'fact_submit').length, 1); assert.equal(f.calls.core.filter(call => call.operation === 'fact_get').length, 0);
  } finally { opening.mock.restore(); renaming.mock.restore(); syncBuiltinESMExports(); }
});

for (const [stage, action] of [
  ['delay', 'force'], ['read', 'graceful'], ['read', 'round-deadline'],
  ['commit', 'total-deadline'], ['commit', 'EIO'], ['commit', 'rename-then-EIO'],
]) test(`canonical settlement ${action} during ${stage}`, async t => {
  let f, run, reads = 0, acted = false, stopping, clock;
  const busy = prepareBusy(); busy.operation = 'fact_get'; const rename = fs.rename;
  async function act() {
    if (acted) return; acted = true;
    const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
    if (action === 'force' || action === 'graceful') stopping = f.service.stopProjectWorker(meta.projectId, run.runId, { force: action === 'force' });
    else if (action.endsWith('deadline')) clock = t.mock.method(Date, 'now', () => (action === 'total-deadline' ? meta.deadlineAt : meta.roundDeadlineAt) + 1);
  }
  const renameMock = t.mock.method(fs, 'rename', async (from, to) => {
    if (stage === 'commit' && !acted && to.endsWith('/run.json') && reads === 2) {
      const packet = JSON.parse(await fs.readFile(from));
      if (packet.candidateSettlement === null && packet.submissions.some(sub => sub.state === 'accepted')) {
        await act();
        if (action === 'rename-then-EIO') await rename(from, to);
        if (action.includes('EIO')) throw Object.assign(new Error('opaque final publication'), { code: 'EIO' });
      }
    }
    return rename(from, to);
  }); syncBuiltinESMExports();
  try {
    f = await retryFixture(t, { realContexts: true, privateWorker: true, beforeCore: async ({ operation }) => {
      if (operation !== 'fact_get') return;
      if (++reads === 1) throw busy;
      if (stage === 'read') await act();
    } });
    await f.prepareWorker('settlement-cancel', personA);
    run = await queueResearcher(f, 'settlement-cancel', personA, { maxRounds: 1, roundTimeoutSeconds: 10, roundDelaySeconds: 0, maxConsecutiveFailures: 1 }, { timeoutSeconds: 60 });
    const status = await f.dispatchAndWait(run, stage === 'delay' ? act : undefined);
    if (stopping) await stopping;
    assert.equal(acted, true); assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, 1);
    assert.equal(status.state, ['force', 'graceful'].includes(action) ? 'stopped' : 'failed');
    assert.equal(f.calls.resumes.length, 0, 'graceful stop settles verification cleanly and completes without resuming worker for another turn');
    assert.equal(status.round, 1, 'cancellation must not start another mathematical round');
    assert.equal(f.calls.starts.filter(s => s.role === 'verifier').length, 1); assert.equal(f.calls.starts.filter(s => s.role === 'worker').length, 1);
    const closed = action === 'graceful' || stage === 'commit' && !action.includes('EIO');
    assert.deepEqual(status.verifiedFactIds, closed ? [fid] : []);
    if (closed) { assert.equal(status.candidateSettlement, null); assert.equal(status.indeterminate, false); }
    else assert.equal(status.candidateSettlement.pending, true);
    assert.equal(reads, stage === 'delay' && action !== 'graceful' ? 1 : 2);
    const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
    assert.equal((await f.store.readJson(meta.submissions[0].resultFile)).accepted, true);
  } finally { clock?.mock.restore(); renameMock.mock.restore(); syncBuiltinESMExports(); }
});

for (const mode of ['unknown-cleanup', 'closure-EIO', 'receipt-EIO', 'marker-removal-EIO']) test(`submit settlement refuses ${mode}`, async t => {
  let injected = false, receiptWritten = false;
  const error = prepareBusy(); error.operation = 'fact_submit';
  if (mode === 'unknown-cleanup') error.cleanup.confirmed = false;
  const rename = fs.rename, open = fs.open;
  const opening = t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (typeof file === 'string' && file.endsWith('/receipt.json')) {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (...values) => {
        const packet = JSON.parse(values[0]);
        if (packet.operation === 'fact_submit' && mode === 'receipt-EIO') { injected = true; throw Object.assign(new Error('opaque receipt'), { code: 'EIO' }); }
        const result = await write(...values); if (packet.operation === 'fact_submit') receiptWritten = true; return result;
      };
    }
    return handle;
  });
  const mocked = t.mock.method(fs, 'rename', async (from, to) => {
    if (mode === 'marker-removal-EIO' && receiptWritten && to.endsWith('/run.json')) {
      const packet = JSON.parse(await fs.readFile(from));
      if (!packet.pendingMutations.length && packet.candidateSettlement?.stage === 'submitting') { injected = true; throw Object.assign(new Error('opaque mutation removal'), { code: 'EIO' }); }
    }
    if (mode === 'closure-EIO' && to.endsWith('/run.json')) {
      const packet = JSON.parse(await fs.readFile(from));
      if (packet.candidateSettlement === null && packet.submissions.some(s => s.state === 'not-recorded')) { injected = true; throw Object.assign(new Error('opaque closure'), { code: 'EIO' }); }
    }
    return rename(from, to);
  }); syncBuiltinESMExports();
  try {
    const f = await retryFixture(t, { realContexts: true, privateWorker: true, coreError: { operation: 'fact_submit', error } });
    await f.prepareWorker('settlement-denied', personA);
    const run = await queueResearcher(f, 'settlement-denied', personA, { maxRounds: 2, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 2 });
    const status = await f.dispatchAndWait(run);
    assert.equal(status.state, 'failed'); assert.equal(status.candidateSettlement.pending, true); assert.notEqual(status.submissions[0].state, 'not-recorded');
    assert.deepEqual(status.verifiedFactIds, []); assert.equal(f.calls.starts.filter(s => s.role === 'worker').length, 1);
    if (mode.includes('EIO')) assert.ok(injected);
  } finally { mocked.mock.restore(); opening.mock.restore(); syncBuiltinESMExports(); }
});

for (const [configured, verdict] of [[false, GOOD], [true, BAD]]) test(`Core busy leaves a ${verdict.verdict} review intact without registering a Fact`, async t => {
  const error = prepareBusy(); error.operation = 'fact_submit';
  const f = await retryFixture(t, { realContexts: configured, privateWorker: configured, allRounds: true, report: verdict,
    coreError: { operation: 'fact_submit', error } });
  let run;
  if (configured) {
    await f.prepareWorker('settlement-operational', personA);
    run = await queueResearcher(f, 'settlement-operational', personA, { maxRounds: 3, roundTimeoutSeconds: 60, roundDelaySeconds: 1, maxConsecutiveFailures: 2 });
  } else run = await f.service.run({ problem: 'opaque operational closure' }, origin);
  const status = await f.dispatchAndWait(run);
  assert.equal(status.state, 'failed'); assert.equal(status.indeterminate, false); assert.equal(status.cleanupPending, false);
  assert.equal(status.candidateSettlement, null); assert.deepEqual(status.verifiedFactIds, []);
  assert.equal(status.submissions.length, configured ? 2 : 1);
  for (const sub of status.submissions) {
    assert.equal(sub.state, 'not-recorded'); assert.equal(sub.operationalFailure.verification_verdict, verdict.verdict);
    const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`), own = meta.submissions.find(s => s.submissionId === sub.submissionId);
    assert.deepEqual(await f.store.readJson(own.reportFile), verdict); assert.equal(Object.hasOwn(own, 'resultFile'), false);
  }
  assert.equal(f.calls.starts.filter(s => s.role === 'verifier').length, configured ? 2 : 1);
  if (configured) {
    assert.equal(status.lastRoundOutcome.code, 1); assert.equal(status.consecutiveFailures, 2); assert.equal(status.error.code, 'CONSECUTIVE_ROUND_FAILURES');
    const prompt = f.calls.starts.filter(s => s.role === 'worker')[1].prompt;
    assert.equal(status.submissions[0].operationalFailure.code, 'CANDIDATE_CORE_BUSY');
    assert.ok(prompt.includes(verdict.repair_hints));
  } else { assert.equal(status.error.code, 'CANDIDATE_CORE_BUSY'); await assertFreshRunAllowed(f); }
});

test('a new Worker round receives the original task and prior review before a successful revision', async t => {
  const task = 'Check the boundary of the requested implication.\n';
  const f = await fixture(t, {
    realContexts: true, privateWorker: true,
    prepareReply: { candidateDigest: 'b'.repeat(64), predecessorDigests: {}, precheck: { passed: true, status: null, detail: null } },
    async turn({ input, modelTurn, verifierIndex, invoke }) {
      if (input.role === 'verifier') await invoke('math_verification_report', verifierIndex === 1 ? BAD : GOOD);
      else if (modelTurn === 1) assert.equal((await invoke('fact_submit', candidate)).pending, true);
      return 'End turn.';
    },
  });
  await f.prepareWorker('kickoff-fidelity', personA, task);
  const run = await queueResearcher(f, 'kickoff-fidelity', personA, { maxRounds: 2, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 0 });
  await f.dispatch();
  const status = await waitResearcher(f, run.projectId, run.runId);
  assert.equal(status.state, 'finished');
  assert.deepEqual(status.submissions.map(s => s.state), ['rejected', 'accepted']);
  assert.deepEqual(status.verifiedFactIds, [fid]);
  const workers = f.calls.starts.filter(s => s.role === 'worker');
  assert.equal(workers.length, 2);
  for (const worker of workers) assert.ok(worker.prompt.includes(task.trim()));
  for (const { prompt } of [f.calls.resumes[0], workers[1]]) {
    assert.ok(prompt.includes(BAD.repair_hints));
    assert.ok(prompt.includes(BAD.verification_report.summary));
  }
});

for (const branch of [false, true]) test(`unresolved reports point to the full audit through math_material_read (branch=${branch})`, async t => {
  const report = structuredClone(BAD);
  report.verification_report.critical_errors = [];
  report.verification_report.gaps = ['A', 'B'].map(location => ({ location, issue: location.repeat(256 * 1024), reason: 'unresolved' }));
  const f = await fixture(t, { realContexts: true, privateWorker: branch, report, finalReport: 'Report submitted.' });
  if (branch) await f.prepareWorker('large-feedback', personA);
  const run = branch
    ? await queueResearcher(f, 'large-feedback', personA)
    : await f.service.run({ problem: 'Check the same boundary in timed research.' }, origin);
  await f.dispatch();
  const status = branch ? await waitResearcher(f, run.projectId, run.runId) : await f.wait(run.runId);
  assert.equal(status.state, 'finished', JSON.stringify(status.error));
  assert.deepEqual(status.verifiedFactIds, []);
  const { prompt } = branch ? f.calls.resumes[0] : f.calls.starts.filter(s => s.role === 'worker')[1];
  assert.ok(Buffer.byteLength(prompt) <= 512 * 1024);
  assert.ok(prompt.includes(report.verification_report.gaps[0].issue));
  assert.ok(prompt.includes(`reviews/${status.submissions[0].submissionId}.md`));
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.deepEqual(await f.store.readJson(meta.submissions[0].reportFile), report);
});

test('after a busy preparation the worker can retry without duplicate writes', async t => {
  let f, checked = false;
  const behavior = { coreError: { operation: 'prepare_submission', error: prepareBusy() }, turn: async ({ input, invoke, workerIndex }) => {
    if (input.planning) return 'opaque busy retry';
    if (input.role === 'worker' && workerIndex === 1) {
      await assert.rejects(invoke('fact_submit', candidate), { code: 'SUBMISSION_CORE_BUSY' });
      assert.equal(f.calls.starts.some(s => s.role === 'verifier'), false);
      delete behavior.coreError;
      assert.equal((await invoke('fact_submit', candidate)).pending, true);
      checked = true;
    }
    if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
    return 'opaque completion';
  } };
  f = await fixture(t, behavior); const run = await f.service.run({ problem: 'opaque busy' }, origin); await f.dispatch();
  assert.equal((await f.wait(run.runId)).state, 'finished'); assert.equal(checked, true);
  assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, 1);
});

test('uncertain writes block retries and shared admission after the coordinator ends', async (t) => {
  for (const behavior of [ { writeError: true }, { coreError: { operation: 'fact_submit', error: Object.assign(new Error('trace failed'), { code: 'RESEARCH_RUNTIME_REJECTED', requestId: 'fixture-request', indeterminate: true, cleanup: { confirmed: true, errors: [] } }) } } ]) {
    const f = await fixture(t, behavior); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); const result = await f.wait(run.runId);
    assert.equal(result.state, 'failed'); assert.equal(result.indeterminate, true); assert.deepEqual(result.verifiedFactIds, []);
    assert.equal(f.calls.starts.filter((s) => s.role === 'worker').length, 1);
    await f.waitIdle(run.runId);
    await assertSharedRunBlocked(f, run.runId);
    if (behavior.coreError) assert.equal(result.error.requestId, 'fixture-request');
  }
});

test('timed Main cannot revoke a registered Fact, and model arguments cannot cross project binding', async (t) => {
  const f = await fixture(t, { turn: async ({ input, invoke, workerIndex, host }) => {
    if (input.planning) return 'fixture';
    else if (input.role === 'main') await assert.rejects(invoke('fact_revoke', { action: 'revoke_fact', factId: fid, reason: 'fixture revoke' }), { code: 'ROLE_DENIED' });
    else if (input.role === 'worker' && workerIndex === 1) {
      await assert.rejects(invoke('fact_submit', { ...candidate, projectId: 'other-project' }), { code: 'INVALID_INPUT' });
      const cwd = host.cwd; host.cwd = '/different-project';
      await assert.rejects(invoke('fact_search', { query: 'x' }), { code: 'CALLER_UNBOUND' }); host.cwd = cwd;
      await invoke('fact_submit', candidate);
      await assert.rejects(invoke('fact_submit', candidate), { code: 'SUBMISSION_ALREADY_PENDING' });
    } else if (input.role === 'verifier') {
      await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD);
    }
    return 'done';
  } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); const result = await f.wait(run.runId); assert.equal(result.state, 'finished'); assert.deepEqual(result.verifiedFactIds, [fid]);
  assert.ok(!f.calls.core.some(c => c.operation === 'fact_revoke'));
  assert.ok(f.calls.core.every((c) => c.binding.projectId === 'fixture-project'));
});

test('stop during pending setup does not start a model after late receipt', async (t) => {
  const gate = deferred(); const f = await fixture(t, { prepareGate: gate }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  // Await the explicit preparation call rather than polling.
  await f.preparing.promise; const stopped = f.service.stop(run.runId, origin); gate.resolve();
  const result = await stopped; assert.equal(result.state, 'stopped'); assert.equal(f.calls.starts.length, 0); assert.ok(f.calls.cores.every((c) => c.disposed));
});

test('shutdown reports pending session cleanup even when there is no run to attach it to', async t => {
  const f = await fixture(t, { createService(sdk, options) {
    options.sessions.dispose = async () => ({ cleanupPending: true });
    return createResearchService(sdk, options);
  } });
  assert.equal((await f.service.dispose()).cleanupPending, true);
  assert.equal(f.handlers.size, 0);
});

test('late task creation is failed with a readable string and no model work', async (t) => {
  const gate = deferred(); const f = await fixture(t, { taskGate: gate });
  const running = f.service.run({ problem: 'fixture' }, origin);
  const rejected = assert.rejects(running, { code: 'RUN_INACTIVE' });
  const task = await f.taskCreated.promise;
  // Owner is not yet bound until create resolves; shutdown, not owner control,
  // exercises compensation of this genuinely late receipt.
  const stopping = f.service.dispose();
  gate.resolve(); await rejected; await stopping;
  assert.equal(task.status, 'failed'); assert.equal(typeof task.error, 'string');
  assert.ok(task.error.includes(task.metadata.researchRunId));
  assert.equal(f.calls.starts.length, 0);
});

test('root handler cancellation and late binding cannot send new inference', async (t) => {
  const gate = deferred(); const f = await fixture(t, { boundGate: gate }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  await f.sessionCreating.promise;
  const reply = await f.handlers.get('math-research-once').abort(run.taskId); assert.equal(reply.status, 'stopping'); gate.resolve();
  const result = await f.wait(run.runId); assert.equal(result.state, 'stopped'); assert.equal(f.calls.starts.filter((s) => s.role === 'worker').length, 0);
});

test('restart reads a running journal only for its owner; stale schedule and abort cannot revive it', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'fixture' }, origin);
  const entry = recoverySession(f, run.runId);
  const sessions = [entry, { ...entry, kind: 'math-research:' + run.runId + ':1', state: 'creating', sessionId: null, sendState: 'unconfirmed' }];
  const g = await recoveredFixture(t, f, run.runId, { state: 'running', sessions }, { officialSdk: true });
  const handler = g.handlers.get('math-research-once');
  const stale = { kind: 'schedule', scheduleId: 'schedule-1', input: f.calls.schedule[0].payload };
  assert.deepEqual(await handler.run(stale), { status: 'ignored' });
  const foreign = { ...origin, sessionPath: '/foreign.jsonl' };
  await assert.rejects(g.service.status(run.runId, foreign), { code: 'OWNER_DENIED' });
  const status = await g.service.status(run.runId, origin);
  assert.equal(status.state, 'running'); assert.equal(status.coordinatorActive, false);
  assert.equal(status.sessions[0].sessionId, entry.sessionId);
  assert.equal(status.sessions[1].sessionId, null); assert.equal(status.sessions[1].sendState, 'unconfirmed');
  await assert.rejects(g.service.stop(run.runId, foreign), { code: 'OWNER_DENIED' });
  await assert.rejects(g.service.stop(run.runId, origin), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  await assert.rejects(g.service.result(run.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  assert.deepEqual(await handler.run(stale), { status: 'ignored' });
  assert.deepEqual(await handler.abort(run.taskId), { status: 'ignored' });
  await assertSharedRunBlocked(g, run.runId);
  await g.service.dispose();
  assert.deepEqual(g.calls.bus, []);
  assert.equal(g.tasks.get(run.taskId).status, 'pending'); assert.ok(g.schedules.has(stale.scheduleId));
  await assertHistoryUnchanged(g, run.runId);
});

test('legacy failed run status exposes persisted child code without inference or rewriting task history', async (t) => {
  const f = await fixture(t); const run = await f.service.run({ problem: 'fixture' }, origin);
  await f.service.stop(run.runId, origin); await f.service.dispose();
  const location = `research/runs/${run.runId}/run.json`;
  const meta = await f.store.readJson(location);
  Object.assign(meta, { state: 'failed', phase: 'failed', error: { code: 'SESSION_NOT_COMPLETED', message: 'PRIVATE_MESSAGE', details: 'PRIVATE_DETAIL' },
    cleanupPending: false, finalizing: false, taskSettlementPending: false,
    lastResultError: { primary: { code: 'RESEARCH_RUNTIME_FAILED', runtime: { code: 'RESEARCH_RUNTIME_FAILED', phase: 'start',
      requestId: '12345678-1234-1234-1234-123456789abc', runtimeId: 'legacy-runtime',
      sdk: { code: 'APP_CAPABILITY_DENIED', operation: 'runtime.start', kind: 'permission', capability: 'app/runtime.execute', message: 'PRIVATE_SDK' },
      requests: Array.from({ length: 60 }, () => ({ primary: { code: 'RESEARCH_RUNTIME_FAILED', phase: 'watch', message: 'PRIVATE_REQUEST' } })),
      cleanup: { confirmed: false, errors: Array.from({ length: 50 }, () => ({ code: 'RPC_TIMEOUT', phase: 'cleanup-stop', message: 'PRIVATE_CLEANUP' })) },
      argv: ['PRIVATE_ARGV'], details: 'PRIVATE_DETAILS' } }, cleanup: { confirmed: true, error: null, message: 'PRIVATE_FINAL' } },
    cleanupErrors: [{ code: 'PRIVATE invalid code', message: 'PRIVATE_MESSAGE' }],
    selections: Object.fromEntries(['main', 'worker', 'verifier'].map((role) => [role, { agentId: `saved-${role}` }])),
    sessions: [{ role: 'main', sessionId: 'legacy-main', agentId: 'saved-main', state: 'failed', abortOutcome: 'idle-confirmed',
      error: 'MODEL_TURN_FAILED', sendState: 'accepted', modelStopReason: 'error', sessionPath: '/PRIVATE_PATH',
      prompt: 'PRIVATE_PROMPT', config: { secret: 'PRIVATE_CONFIG' }, transcript: 'PRIVATE_TRANSCRIPT', reasoning: 'PRIVATE_REASONING' },
    { role: 'worker', sessionId: 'legacy-empty', state: 'failed' }] });
  delete meta.runtimeCleanupPending; delete meta.runtimeCleanupError; // Actual legacy records predate the independent latch.
  await f.store.write(location, JSON.stringify(meta), true);
  const taskBefore = structuredClone(f.tasks.get(run.taskId));
  const g = await fixture(t, { tasks: f.tasks, schedules: f.schedules }, f.dataDir);
  const status = await g.service.status(run.runId, origin);
  assert.equal(status.error.code, 'SESSION_NOT_COMPLETED');
  assert.equal(status.error.message, 'SESSION_NOT_COMPLETED');
  assert.equal(status.lastResultError.primary.runtime.requests.length, 32);
  assert.equal(status.lastResultError.primary.runtime.cleanup.errors.length, 16);
  assert.equal(status.lastResultError.primary.runtime.sdk.operation, 'runtime.start');
  assert.equal(status.lastResultError.cleanup.confirmed, true);
  assert.equal(status.runtimeCleanupPending, false); assert.equal(status.runtimeCleanupError, null);
  assert.equal(status.cleanupErrors[0].code, 'RESEARCH_FAILED');
  assert.equal(status.cleanupErrors[0].message, 'RESEARCH_FAILED');
  assert.deepEqual(status.sessions[0], { role: 'main', sessionId: 'legacy-main', agentId: 'saved-main', state: 'failed',
    cleanupPending: false, abortOutcome: 'idle-confirmed', error: 'MODEL_TURN_FAILED', sendState: 'accepted', modelStopReason: 'error',
    phase: null, failurePhase: null, sdkError: null, actualModel: null });
  for (const key of ['agentId', 'error', 'sendState', 'modelStopReason', 'phase', 'failurePhase']) assert.equal(status.sessions[1][key], null);
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE_|sessionPath|transcript|reasoning|prompt|config|details/);
  await assert.rejects(g.service.status(run.runId, { ...origin, sessionPath: '/foreign.jsonl' }), { code: 'OWNER_DENIED' });
  const setup = await g.service.setupStatus(run.runId, origin);
  assert.deepEqual(setup.roles.map((role) => role.agentId), ['saved-main', 'saved-worker', 'saved-verifier']);
  assert.deepEqual(g.tasks.get(run.taskId), taskBefore); assert.equal(g.calls.starts.length, 0);
  assert.equal(g.calls.cores.length, 0); assert.equal(g.calls.profiles.length, 0); assert.equal(g.calls.abort.length, 0);
});

test('normal child failure keeps structured run error and readable task root/role/child code', async (t) => {
  const f = await fixture(t, { turn: async () => { throw Object.assign(new Error('PRIVATE_MESSAGE'), { code: 'MODEL_TURN_FAILED' }); } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const status = await f.wait(run.runId);
  assert.equal(status.error.code, 'SESSION_NOT_COMPLETED'); assert.equal(status.error.message, status.error.code);
  assert.equal(status.sessions[0].error, 'MODEL_TURN_FAILED');
  const message = f.tasks.get(run.taskId).error;
  for (const value of [status.error.code, 'main', status.sessions[0].error, run.runId]) assert.ok(message.includes(value));
  assert.doesNotMatch(message, /PRIVATE_MESSAGE/);
  assert.equal((await f.store.readJson(`research/runs/${run.runId}/run.json`)).error.code, 'SESSION_NOT_COMPLETED');
});

for (const [patch, code] of [
  [{ resolvedMode: 'standard' }, 'ROLE_TOOLS_REQUIRE_FULL'], [{ disabledTools: ['fact_get'] }, 'ROLE_TOOLS_DISABLED'],
]) test(`run refuses tool setup ${JSON.stringify(patch)} without config writes or model work`, async (t) => {
  let writes = 0; const f = await fixture(t, { toolStatus: { main: patch }, onToolMode: () => writes++ });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const status = await f.wait(run.runId); assert.equal(status.error.code, code);
  assert.equal(writes, 0); assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.cores.length, 0);
  assert.equal(status.selections.main.agentId, 'saved-main');
});

test('setup reports capability session and unknown states and never replays a failed run', async (t) => {
  const behavior = { officialSdk: true, toolStatus: { main: { resolvedMode: 'standard' } }, capabilities: { capabilities: [
    { capability: 'app/agents.read', status: 'session', enforcement: 'hard', secret: 'PRIVATE_CAP' },
    { capability: 'app/agents.manage', status: 'always', enforcement: 'hard' },
    { capability: 'app/agents.manage', status: 'always', enforcement: 'hard' },
    { capability: 'app/resources.read', status: 'PRIVATE_STATUS', enforcement: 'hard' },
    { capability: 'private/secret', status: 'always', enforcement: 'hard' },
    { capability: 'app/runtime.execute', status: 'not_asked', enforcement: 'advisory' },
    { capability: 'app/tasks.manage', status: 'denied', enforcement: 'hard' },
  ] } };
  const f = await fixture(t, behavior); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId);
  await f.service.stop(run.runId, origin);
  const taskBefore = structuredClone(f.tasks.get(run.taskId));
  const status = await f.service.setupStatus(run.runId, origin);
  assert.equal(status.roles[0].resolvedMode, 'standard');
  const grants = new Map(status.capabilities.map(item => [item.capability, item.status]));
  assert.equal(grants.get('app/agents.read'), 'session');
  assert.equal(grants.get('app/resources.read'), 'unknown');
  assert.equal(grants.get('app/runtime.execute'), 'not_asked');
  assert.equal(grants.get('app/tasks.manage'), 'denied');
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE|private\/secret|"config"|apiKey/);
  assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.cores.length, 0); assert.deepEqual(f.tasks.get(run.taskId), taskBefore);
  for (const action of [() => f.service.setupStatus(run.runId, { ...origin, sessionPath: '/foreign' }), () => f.service.setToolMode(run.runId, 'main', 'full', { ...origin, sessionPath: '/foreign' })]) await assert.rejects(action(), { code: 'OWNER_DENIED' });
  behavior.toolStatus.main.agentId = 'replacement';
  assert.equal((await f.service.setupStatus(run.runId, origin)).roles[0].error.code, 'ROLE_SELECTION_CONFLICT');
  assert.equal((await f.service.setToolMode(run.runId, 'main', 'full', origin)).error.code, 'ROLE_SELECTION_CONFLICT');
});

test('explicit tool-mode mutation fences new run, result reads and concurrent setters until actual completion', async (t) => {
  const gate = deferred(); let entered = false;
  const f = await fixture(t, { toolStatus: { main: { resolvedMode: 'standard' } }, toolModeGate: gate, onToolMode: (role, id, mode) => {
    assert.equal(role, 'main'); assert.equal(id, 'saved-main'); assert.equal(mode, 'full'); entered = true;
  } });
  const run = await f.service.run({ problem: 'fixture' }, origin);
  await assert.rejects(f.service.setToolMode(run.runId, 'main', 'full', origin), { code: 'RUN_BUSY' });
  assert.equal(entered, false);
  await f.dispatch(); await f.wait(run.runId); await f.service.stop(run.runId, origin);
  await f.waitIdle(run.runId);
  const writing = f.service.setToolMode(run.runId, 'main', 'full', origin);
  for (let n = 0; n < 100 && !entered; n++) await tick(); assert.equal(entered, true);
  try {
    await assert.rejects(f.service.run({ problem: 'new' }, origin), { code: 'CONFIGURATION_BUSY' });
    await assert.rejects(f.service.result(run.runId, undefined, origin), { code: 'CONFIGURATION_BUSY' });
    await assert.rejects(f.service.setToolMode(run.runId, 'worker', 'full', origin), { code: 'CONFIGURATION_BUSY' });
    assert.equal((await f.service.setupStatus(run.runId, origin)).roles[0].resolvedMode, 'standard');
  } finally { gate.resolve(); }
  assert.equal((await writing).saved, true);
  assert.equal((await f.service.setupStatus(run.runId, origin)).roles[0].resolvedMode, 'full');
  assert.equal(f.calls.starts.length, 0);
});

test('setup remains read-only while indeterminate cleanup blocks mutation', async (t) => {
  let writes = 0;
  const f = await fixture(t, { coreDisposeError: true, onToolMode: () => writes++ });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId);
  assert.equal((await f.waitIdle(run.runId)).runtimeCleanupPending, true);
  const before = f.calls.starts.length, aborts = f.calls.abort.length;
  assert.equal((await f.service.setupStatus(run.runId, origin)).roles.length, 3);
  await assert.rejects(f.service.setToolMode(run.runId, 'main', 'full', origin), { code: 'RECOVERY_BLOCKED', blockingRunId: run.runId });
  assert.equal(writes, 0); assert.equal(f.calls.starts.length, before); assert.equal(f.calls.abort.length, aborts);
});

for (const uncertain of [false, true]) test(`terminal result returns real Runtime diagnostics without rewriting the journal (cleanup unknown=${uncertain})`, async t => {
  const behavior = { turn: async () => { throw Object.assign(new Error('opaque stopped setup'), { code: 'MODEL_TURN_FAILED' }); } };
  const f = await fixture(t, behavior), run = await f.service.run({ problem: 'opaque software refusal fixture' }, origin);
  await f.dispatch(); await f.wait(run.runId); await f.waitIdle(run.runId); await f.service.stop(run.runId, origin);
  const journal = `research/runs/${run.runId}/run.json`, before = await f.store.read(journal);
  assert.equal(JSON.parse(before).error.code, 'SESSION_NOT_COMPLETED');
  const real = await refusalFixture(t, { dataDir: f.dataDir }), reads = [];
  behavior.resultCore = () => { const bridge = real.create(); reads.push(bridge); return bridge; };
  const tools = new Map(); f.sdk.tools = { register: async tool => { tools.set(tool.name, tool); return () => {}; } };
  const registration = await registerMathResearch(f.sdk, f.service); t.after(() => registration.dispose());
  const open = fs.open;
  if (uncertain) { fs.open = async (...args) => { if (String(args[0]).endsWith('/.complete')) throw Object.assign(new Error('PRIVATE marker'), { code: 'EACCES' }); return open(...args); }; syncBuiltinESMExports(); }
  try {
    const reply = await tools.get('math_research').execute({ action: 'result', runId: run.runId, context: origin });
    assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'RESEARCH_RUNTIME_REJECTED');
    assert.equal(reply.details.error.rejection.reason, 'response-bytes'); assert.equal(reply.details.error.rejection.observation, 'at-refusal');
    assert.equal(reply.details.error.resultCleanup.confirmed, !uncertain); assert.equal(reply.details.error.runtime.cleanup.confirmed, !uncertain);
    assert.ok(!JSON.stringify(reply).includes('PRIVATE')); assert.equal(real.requests.length, 1); assert.equal(real.requests[0].operation, 'fact_list_page');
    assert.deepEqual(await f.store.read(journal), before);
  } finally { fs.open = open; syncBuiltinESMExports(); await Promise.all(reads.map(b => b.dispose())); await f.service.dispose(); }
});

async function activeResultFixture(t, behavior) {
  const gate = deferred();
  t.after(() => gate.resolve());
  const f = await fixture(t, Object.assign(behavior, { turn: () => gate.promise }));
  const run = await f.service.run({ problem: 'fixture' }, origin);
  await f.dispatch();
  await f.sessionStarted.promise;
  return { f, run };
}

test('a failed result read and failed cleanup preserve both errors but no private details', async (t) => {
  const sdkError = new AppSdkError({ code: 'APP_RUNTIME_SANDBOX_UNAVAILABLE', operation: 'runtime.start', kind: 'unavailable',
    capability: 'app/runtime.execute', message: 'PRIVATE_SDK_MESSAGE', details: { path: 'PRIVATE_PATH' } });
  const cleanupFailure = { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', phase: 'cleanup-start', cause: sdkError };
  const primary = Object.assign(new Error('PRIVATE_PRIMARY'), { code: 'RESEARCH_RUNTIME_FAILED', phase: 'start', operation: 'fact_list_page',
    requestId: '12345678-1234-1234-1234-123456789abc', runtimeId: null, startOutcome: 'unknown', processTerminalConfirmed: false,
    indeterminate: true, cause: sdkError, cleanup: { confirmed: false, errors: [cleanupFailure] },
    runtime: { code: 'APP_RUNTIME_SANDBOX_UNAVAILABLE', private: 'PRIVATE_NOT_A_MODULE_DTO' } });
  const secondary = Object.assign(new Error('PRIVATE_DISPOSE'), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', phase: 'dispose',
    cleanup: { confirmed: false, errors: [cleanupFailure] }, errors: [{ primary }] });
  const { f, run } = await activeResultFixture(t, { coreError: { operation: 'fact_list_page', error: primary }, readDisposeError: secondary });
  await assert.rejects(f.service.result(run.runId, undefined, origin), (error) => error === primary);
  const persisted = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  const status = await f.service.status(run.runId, origin);
  assert.deepEqual(status.lastResultError, persisted.lastResultError);
  assert.equal(status.lastResultError.primary.runtime.sdk.code, 'APP_RUNTIME_SANDBOX_UNAVAILABLE');
  assert.equal(status.lastResultError.cleanup.confirmed, false);
  assert.equal(status.lastResultError.cleanup.error.runtime.phase, 'dispose');
  assert.equal(status.cleanupPending, true);
  assert.doesNotMatch(JSON.stringify(status.lastResultError), /PRIVATE|coreError|coreResult|argv/);
});

test('a later successful result clears only lastResultError, never another read cleanup fence', async (t) => {
  const gate = deferred(); let reads = 0;
  const primary = Object.assign(new Error('fixture read'), { code: 'RESEARCH_RUNTIME_FAILED' });
  const secondary = Object.assign(new Error('fixture cleanup'), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED' });
  const behavior = { coreError: { operation: 'fact_list_page', error: primary }, readDisposeError: secondary,
    beforeCore: async ({ operation }) => { if (operation === 'fact_list_page' && ++reads === 2) await gate.promise; } };
  const { f, run } = await activeResultFixture(t, behavior);
  const first = f.service.result(run.runId, undefined, origin);
  const rejected = assert.rejects(first, (error) => error === primary);
  const second = f.service.result(run.runId, undefined, origin);
  await rejected;
  assert.equal((await f.service.status(run.runId, origin)).cleanupPending, true);
  behavior.coreError = null; behavior.readDisposeError = null; gate.resolve(); await second;
  const status = await f.service.status(run.runId, origin);
  assert.equal(status.lastResultError, null); assert.equal(status.cleanupPending, true); assert.equal(status.runtimeCleanupPending, true);
  assert.equal(status.runtimeCleanupError.code, 'RESEARCH_RUNTIME_CLEANUP_FAILED');
  await assert.rejects(f.service.result(run.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  const confirmed = await f.service.stop(run.runId, origin);
  assert.equal(confirmed.runtimeCleanupPending, false); assert.equal(confirmed.runtimeCleanupError, null);
  assert.equal(confirmed.cleanupPending, false); assert.equal(confirmed.abortOutcome, 'confirmed');
});

test('in-flight result Core read blocks config mutation even for a finished run', async (t) => {
  const gate = deferred(); let entered = false;
  const f = await fixture(t, { beforeCore: async ({ operation }) => {
    if (operation === 'fact_list_page') { entered = true; await gate.promise; }
  } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId); await f.service.stop(run.runId, origin);
  const reading = f.service.result(run.runId, undefined, origin);
  for (let n = 0; n < 100 && !entered; n++) await tick(); assert.equal(entered, true);
  try { await assert.rejects(f.service.setToolMode(run.runId, 'main', 'full', origin), { code: 'RESEARCH_UNSETTLED' }); }
  finally { gate.resolve(); }
  await reading;
});

test('a settled historical result is readable by the original session without restoring control', async t => {
  const f = await fixture(t, { turn: async () => 'fixture completion' });
  const run = await f.service.run({ problem: 'fixture' }, origin);
  await f.dispatch(); await f.wait(run.runId);
  const done = await f.waitIdle(run.runId);
  assert.equal(done.state, 'finished');
  const { sessions } = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.ok(sessions.length && sessions.every(s => s.abortOutcome === 'not-requested'));
  const g = await recoveredFixture(t, f, run.runId, {}, { listFacts: [{ fact_id: fid, predecessors: [] }] });
  await assert.rejects(g.service.result(run.runId, undefined, { ...origin, sessionPath: '/foreign' }), { code: 'OWNER_DENIED' });
  assert.deepEqual(g.calls.cores, []);
  const result = await g.service.result(run.runId, undefined, origin);
  assert.equal(result.projectId, done.projectId); assert.deepEqual(result.facts.map(row => row.fact_id), [fid]);
  assert.deepEqual(g.calls.core.map(call => call.operation), ['fact_list_page']);
  assert.ok(g.calls.cores[0].disposed);
  await assert.rejects(g.service.stop(run.runId, origin), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.deepEqual(g.calls.starts, []); assert.deepEqual(g.calls.taskCreate, []);
  await assertFreshRunAllowed(g);
  assert.deepEqual(await g.store.read(`research/runs/${run.runId}/run.json`), g.journal);

  // A completed label alone does not establish a normal model stop.
  sessions.find(s => s.role === 'worker').modelStopReason = 'length';
  const uncertain = await recoveredFixture(t, f, run.runId, { sessions });
  await assert.rejects(uncertain.service.result(run.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  await assertSharedRunBlocked(uncertain, run.runId);
  await assertHistoryUnchanged(uncertain, run.runId);
});

test('a truncated verifier completion cannot authorize a matching report', async (t) => {
    const f = await fixture(t, { verifierStopReason: 'length' });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const status = await f.wait(run.runId);
  assert.equal(status.state, 'failed');
  assert.equal(status.error.code, 'VERIFIER_NOT_NORMALLY_COMPLETED');
  assert.deepEqual(status.verifiedFactIds, []);
  assert.equal(f.calls.core.filter((c) => c.operation === 'fact_submit').length, 0);
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.deepEqual(await f.store.readJson(meta.submissions[0].reportFile), GOOD);
});

test('result listing contains current graph metadata only, never proof bodies or a chosen final fact', async (t) => {
  const other = 'c'.repeat(16);
  const f = await fixture(t, { listFacts: [{ fact_id: other, predecessors: [fid], markdown: 'private full proof body', proof: 'extra body' }] });
  const run = await f.service.run({ problem: 'fixture' }, origin);
  assert.deepEqual(await f.service.result(run.runId, undefined, origin), { runId: run.runId, projectId: null, facts: [], page: null });
  assert.equal(f.calls.core.length, 0);
  await f.dispatch(); await f.wait(run.runId);
  const listed = await f.service.result(run.runId, null, origin, { limit: 2 });
  assert.deepEqual(listed.facts.map(fact => fact.fact_id), [other]);
  const before = f.calls.core.length;
  await assert.rejects(f.service.result(run.runId, null, { ...origin, sessionPath: '/foreign' }, { limit: 1 }), { code: 'OWNER_DENIED' });
  assert.equal(f.calls.core.length, before);
  assert.ok(!JSON.stringify(listed).includes('body'));
  assert.equal(f.calls.core.at(-1).operation, 'fact_list_page'); assert.ok(f.calls.cores.at(-1).disposed);
});

test('missing report and abnormal verifier completion never submit', async (t) => {
  for (const abnormal of [false, true]) {
    const f = await fixture(t, { turn: async ({ input, invoke, workerIndex }) => {
      if (input.planning) return 'fixture';
      if (input.role === 'worker' && workerIndex === 1) await invoke('fact_submit', candidate);
      if (input.role === 'verifier' && abnormal) { await invoke('math_verification_report', GOOD); throw new Error('fixture abnormal terminal'); }
      return JSON.stringify(GOOD);
    } });
    const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
    const status = await f.wait(run.runId); assert.equal(status.state, 'failed'); assert.deepEqual(status.verifiedFactIds, []);
    assert.equal(f.calls.starts.filter(s => s.role === 'verifier').length, 1);
    assert.equal(f.calls.core.filter((c) => c.operation === 'fact_submit').length, 0);
  }
});

test('saved-profile setup failure and expired queued permit cannot start a model', async (t) => {
  const f = await fixture(t, { profileError: true }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  assert.equal((await f.wait(run.runId)).state, 'failed'); assert.equal(f.calls.starts.length, 0);
  const g = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2000000000000 });
  const queued = await g.service.run({ problem: 'fixture', timeoutSeconds: 60 }, origin);
  t.mock.timers.tick(60000);
  assert.equal((await g.dispatch()).status, 'ignored');
  assert.equal((await g.wait(queued.runId)).state, 'failed'); assert.equal(g.calls.starts.length, 0);
});

test('unconfirmed session and core cleanup remain visible and block another run', async (t) => {
  const turn = deferred();
  const f = await fixture(t, { sessionCleanupPending: true, turn: async () => turn.promise });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.sessionStarted.promise;
  const status = await f.service.stop(run.runId, origin); turn.resolve('late ignored');
  assert.equal(status.cleanupPending, true); assert.equal(status.abortOutcome, 'unconfirmed');
  await f.waitIdle(run.runId);
  await assertSharedRunBlocked(f, run.runId);
  const g = await fixture(t, { coreDisposeError: true }); const other = await g.service.run({ problem: 'fixture' }, origin); await g.dispatch();
  const final = await g.wait(other.runId); assert.equal(final.cleanupPending, true); assert.equal(final.indeterminate, true);
  await g.waitIdle(other.runId);
  await assertSharedRunBlocked(g, other.runId);
  assert.equal((await g.service.dispose()).cleanupPending, true);
});

test('new Worker sessions can read their own prior audit, never another submission', async t => {
  let reviewPath, reads = 0;
  const f = await fixture(t, { turn: async ({ input, invoke, workerIndex }) => {
    if (input.planning) return 'fixture';
    if (input.role === 'worker' && workerIndex === 1) {
      const pending = await invoke('fact_submit', candidate);
      reviewPath = `reviews/${pending.submissionId}.md`;
    } else if (input.role === 'worker') {
      const { content } = await invoke('math_material_read', { path: reviewPath });
      assert.ok(content.includes(BAD.repair_hints)); reads++;
      await assert.rejects(invoke('math_material_read', { path: `reviews/submission-${randomUUID()}.md` }), { code: 'WORKER_REVIEW_UNAVAILABLE' });
    }
    else if (input.role === 'verifier') { await invoke('math_verification_report', BAD); return JSON.stringify(BAD); }
    return 'unverified worker wording is not truth';
  } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); assert.equal((await f.wait(run.runId)).state, 'finished'); assert.equal(reads, 2);
  assert.equal(f.calls.workspaces.filter((w) => w.role === 'worker').length, 1);
  assert.ok(!f.calls.starts.at(-1).prompt.includes('unverified worker wording is not truth'));
});

test('denied formal App handler registration has no alternative execution channel', async (t) => {
  const f = await fixture(t);
  f.sdk.tasks.registerHandler = async () => { throw Object.assign(new Error('not granted'), { code: 'APP_CAPABILITY_DENIED' }); };
  await assert.rejects(createResearchService(f.sdk, {
    contexts: { prepare() {}, prepareResearchWorkspace() {} }, profiles: { getRoleModel() {} },
    createCore() { throw new Error('must not create core'); }, sessions: { start() { throw new Error('must not create session'); } }, literature: { search() {} },
  }), { code: 'APP_CAPABILITY_DENIED' });
  assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.schedule.length, 0);
});

async function recoveredFixture(t, f, runId, patch = {}, behavior = {}) {
  const destination = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'research-crash-snapshot-')));
  await fs.cp(f.dataDir, destination, { recursive: true });
  const store = createContextStore(destination);
  const meta = { ...await store.readJson(`research/runs/${runId}/run.json`), ...patch };
  const journal = Buffer.from(JSON.stringify(meta));
  await store.write(`research/runs/${runId}/run.json`, journal, true);
  const cloneMap = (values) => new Map([...values].map(([id, value]) => [id, structuredClone(value)]));
  const g = await fixture(t, { tasks: cloneMap(f.tasks), schedules: cloneMap(f.schedules), hostSessions: cloneMap(f.hostSessions), ...behavior }, destination);
  t.after(() => fs.rm(destination, { recursive: true, force: true }));
  return { ...g, journal };
}

async function assertHistoryUnchanged(f, runId, bytes = f.journal) {
  for (const key of ['taskCreate', 'schedule', 'unschedule', 'abort', 'lifecycle', 'starts', 'resumes', 'cores', 'core']) {
    assert.deepEqual(f.calls[key], [], key);
  }
  assert.deepEqual(await f.store.read(`research/runs/${runId}/run.json`), bytes);
}

test('a durable in-flight fact_submit survives a crash and forbids replay', async t => {
  const operation = 'fact_submit';
  const entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
  const f = await fixture(t, {
    beforeCore: async call => { if (call.operation === operation) { entered.resolve(call); await gate.promise; } },
  });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await entered.promise;
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.equal(meta.pendingMutations.length, 1); const marker = meta.pendingMutations[0]; assert.equal(marker.operation, operation);
  assert.equal((await f.store.readJson(marker.requestFile)).operation, operation);
  const g = await recoveredFixture(t, f, run.runId, { phase: 'overwritten-phase' });
  const recovered = await g.service.status(run.runId, origin);
  assert.equal(recovered.state, meta.state); assert.equal(recovered.indeterminate, meta.indeterminate);
  await assert.rejects(g.service.result(run.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  await assertSharedRunBlocked(g, run.runId);
  await assertHistoryUnchanged(g, run.runId);
  assert.deepEqual(await g.store.read(marker.requestFile), await f.store.read(marker.requestFile));
  await assert.rejects(g.store.read(marker.receiptFile), { code: 'ENOENT' });
  const stopping = f.service.stop(run.runId, origin); gate.resolve(); await stopping;
});

test('a definite rejection clears only the Core mutation, leaving the unregistered candidate fenced', async (t) => {
  const coreResult = { accepted: true, fact_id: null, write_error: 'original write error' }, coreError = { code: 'write_error', mutationState: 'indeterminate' };
  const failure = Object.assign(new Error('facade rejected'), { code: 'RESEARCH_RUNTIME_REJECTED', requestId: 'original-core-request', indeterminate: true, coreError, coreResult, cleanup: { confirmed: true, errors: [] } });
  const f = await fixture(t, { coreError: { operation: 'fact_submit', error: failure } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId);
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`); assert.equal(meta.pendingMutations.length, 1);
  const receipt = await f.store.readJson(meta.pendingMutations[0].receiptFile);
  assert.deepEqual(receipt.coreResult, coreResult); assert.deepEqual(receipt.coreError, coreError); assert.equal(receipt.error.requestId, failure.requestId);
  assert.ok(!JSON.stringify(meta).includes('original write error')); assert.equal(meta.indeterminate, true);
  const rejected = Object.assign(new Error('definite rejection'), { code: 'RESEARCH_RUNTIME_REJECTED', indeterminate: false, cleanup: { confirmed: true, errors: [] }, coreError: { code: 'forbidden' } });
  const g = await fixture(t, { coreError: { operation: 'fact_submit', error: rejected } });
  const other = await g.service.run({ problem: 'fixture' }, origin); await g.dispatch();
  assert.equal((await g.wait(other.runId)).state, 'failed');
  const settled = await g.store.readJson(`research/runs/${other.runId}/run.json`);
  assert.deepEqual(settled.pendingMutations, []);
  assert.equal(settled.indeterminate, true); assert.equal(settled.candidateSettlement.stage, 'submitting');
  assert.deepEqual(settled.verifiedFactIds, []);
  await assert.rejects(g.service.result(other.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  const tags = await g.store.list(settled.mutationReceipts); assert.equal(tags.length, 1);
  assert.deepEqual((await g.store.readJson(`${settled.mutationReceipts}/${tags[0]}/receipt.json`)).coreError, { code: 'forbidden' });
});

test('a foreign completion receipt leaves delivery unconfirmed', async t => {
    const f = await fixture(t, { completeReceipt: { taskId: 'foreign' } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); const result = await f.wait(run.runId);
  assert.equal(result.cleanupPending, true); assert.equal(result.delivery.delivered, false); assert.equal(result.delivery.error.code, 'TASK_RECEIPT_MISMATCH');
});

test('a confirmed task failure releases the run after a missing assignment', async t => {
  const f = await fixture(t, { noAssignment: true }); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const result = await f.wait(run.runId); assert.equal(result.state, 'failed'); assert.equal(result.cleanupPending, false); assert.equal(result.delivery.state, 'staged');
});

function recoverySession(f, runId) {
  const session = { sessionId: 'recover-known', path: '/private/recover-known', ownerPluginId: 'hana-math', visibility: 'plugin_private', namespace: 'app', lifecycle: 'active',
    agentId: 'saved-worker', cwd: `${f.dataDir}/context/projects/fixture-project/research/${runId}/worker`, kind: `math-research:${runId}:0` };
  f.hostSessions.set(session.sessionId, session);
  return { ...session, role: 'worker', state: 'completed', sendState: 'accepted', sendPending: false, modelStopReason: 'stop' };
}

function recoveredCoreTask(runId) {
  return { taskId: 'fixture-recovered-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', parentSessionId: null, parentSessionPath: null,
    handlerKey: null, status: 'pending', metadata: { researchRunId: runId, researchTaskKind: 'core-execution' } };
}

test('historical root and Core task identities stay separate and pending without Host cleanup', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'fixture' }, origin);
  const core = recoveredCoreTask(run.runId); f.tasks.set(core.taskId, core);
  const g = await recoveredFixture(t, f, run.runId, { state: 'running', coreTaskId: core.taskId, coreTaskSettlementPending: true });
  const status = await g.service.status(run.runId, origin);
  assert.equal(status.taskId, run.taskId); assert.equal(status.coreTaskId, core.taskId);
  assert.equal(status.coreTaskSettlementPending, true);
  await assert.rejects(g.service.setToolMode(run.runId, 'main', 'full', origin), { code: 'RECOVERY_BLOCKED', blockingRunId: run.runId });
  assert.equal(g.tasks.get(core.taskId).status, 'pending'); assert.equal(g.tasks.get(run.taskId).status, 'pending');
  await assertHistoryUnchanged(g, run.runId);
});

test('shared admission checks the recorded Core task identity and terminal receipt on demand', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'fixture' }, origin);
  await f.service.stop(run.runId, origin);
  const core = recoveredCoreTask(run.runId); f.tasks.set(core.taskId, core);
  const g = await recoveredFixture(t, f, run.runId, { coreTaskId: core.taskId });
  await assertSharedRunBlocked(g, run.runId);
  const hostTask = g.tasks.get(core.taskId);
  Object.assign(hostTask, { status: 'failed', scope: 'session' });
  await assert.rejects(g.service.run({ problem: 'conflicting receipt' }, origin), {
    code: 'RECOVERY_BLOCKED', blockingRunId: run.runId, causeCode: 'CORE_TASK_RECEIPT_MISMATCH',
  });
  await assertHistoryUnchanged(g, run.runId);
  hostTask.scope = 'app';
  const fresh = await g.service.run({ problem: 'verified terminal receipt' }, origin);
  assert.equal(fresh.state, 'queued');
  await g.service.stop(fresh.runId, origin);
  assert.deepEqual(await g.store.read(`research/runs/${run.runId}/run.json`), g.journal);
  assert.equal(g.calls.taskCreate.length, 1); assert.equal(g.calls.taskCreate[0].scope, 'session');
  assert.deepEqual(g.calls.starts, []); assert.deepEqual(g.calls.cores, []);
});

test('an orphan App Core task never supplies missing root task or originating owner identity', async (t) => {
  const f = await fixture(t); const run = await f.service.run({ problem: 'fixture' }, origin), core = recoveredCoreTask(run.runId); f.tasks.set(core.taskId, core);
  const g = await recoveredFixture(t, f, run.runId, { state: 'running', taskId: null, owner: null, taskCreatePending: true,
    coreTaskId: null, coreTaskCreatePending: true, coreTaskSettlementPending: true });
  await assert.rejects(g.service.status(run.runId, origin), { code: 'OWNER_DENIED' });
  await assert.rejects(g.service.stop(run.runId, origin), { code: 'OWNER_DENIED' });
  await assert.rejects(g.service.result(run.runId, undefined, origin), { code: 'OWNER_DENIED' });
  await assertSharedRunBlocked(g, run.runId);
  assert.equal(g.tasks.get(core.taskId).status, 'pending'); assert.equal(g.tasks.get(run.taskId).status, 'pending');
  await assertHistoryUnchanged(g, run.runId);
});

test('terminal Core authorization cannot clear persisted unknown runtime or mathematical mutation fences', async (t) => {
  const f = await fixture(t); const run = await f.service.run({ problem: 'fixture' }, origin), core = recoveredCoreTask(run.runId);
  core.status = 'failed'; f.tasks.set(core.taskId, core);
  const pendingMutations = [{ callTag: 'opaque-pending-mutation', operation: 'fact_submit' }];
  const unknown = { code: 'RESEARCH_RUNTIME_FAILED', runtime: { code: 'RESEARCH_RUNTIME_FAILED', phase: 'start', operation: 'fact_search',
    startOutcome: 'unknown', runtimeId: null, processTerminalConfirmed: false, indeterminate: true, cleanup: { confirmed: false, errors: [] }, requests: [] } };
  const g = await recoveredFixture(t, f, run.runId, { state: 'failed', coreTaskId: core.taskId, coreTaskSettlementPending: true,
    cleanupPending: true, indeterminate: true, error: unknown, pendingMutations, runtimeCleanupPending: undefined, runtimeCleanupError: undefined });
  const status = await g.service.status(run.runId, origin);
  assert.equal(status.coreTaskSettlementPending, true); assert.equal(status.cleanupPending, true); assert.equal(status.indeterminate, true);
  assert.equal(status.error.runtime.startOutcome, 'unknown'); assert.equal(status.runtimeCleanupPending, true);
  assert.equal(status.abortOutcome, 'unconfirmed'); assert.equal(status.runtimeCleanupError.runtime.startOutcome, 'unknown');
  await assert.rejects(g.service.stop(run.runId, origin), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  await assert.rejects(g.service.result(run.runId, undefined, origin), { code: 'RUN_UNSETTLED' });
  await assert.rejects(g.service.setToolMode(run.runId, 'main', 'full', origin), { code: 'RECOVERY_BLOCKED', blockingRunId: run.runId });
  await assertSharedRunBlocked(g, run.runId);
  await assertHistoryUnchanged(g, run.runId);
});

test('legacy cleanup uncertainty survives diagnostic truncation and repeated read-only restarts', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'fixture' }, origin);
  const unknown = { code: 'RESEARCH_RUNTIME_FAILED', runtime: { code: 'RESEARCH_RUNTIME_FAILED', phase: 'start', operation: 'gm_search',
    requestId: '12345678-1234-1234-1234-123456789abc', startOutcome: 'unknown', runtimeId: null, cleanup: { confirmed: false, errors: [] }, requests: [] } };
  const cleanupErrors = [unknown, ...Array.from({ length: 32 }, () => ({ code: 'CONTROL_TIMEOUT' }))];
  const g = await recoveredFixture(t, f, run.runId, { state: 'failed', cleanupPending: true, indeterminate: true,
    error: { code: 'SESSION_NOT_COMPLETED' }, cleanupErrors, runtimeCleanupPending: undefined, runtimeCleanupError: undefined });
  for (let n = 0; n < 2; n++) {
    const current = n === 0 ? g : await fixture(t, { tasks: g.tasks, schedules: g.schedules }, g.dataDir);
    await assert.rejects(current.service.stop(run.runId, origin), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
    const status = await current.service.status(run.runId, origin);
    assert.equal(status.runtimeCleanupPending, true); assert.equal(status.abortOutcome, 'unconfirmed');
    assert.equal(status.error.code, 'SESSION_NOT_COMPLETED');
    assert.equal(status.runtimeCleanupError.runtime.requestId, unknown.runtime.requestId);
    assert.equal(status.runtimeCleanupError.runtime.startOutcome, 'unknown');
    await current.service.dispose();
    await assertHistoryUnchanged(current, run.runId, g.journal);
  }
});

test('a late runtime failure ORs indeterminate without replacing the first stop cause', async (t) => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
  const unknown = Object.assign(new Error('PRIVATE_LATE'), { code: 'RESEARCH_RUNTIME_FAILED', phase: 'start', startOutcome: 'unknown',
    indeterminate: true, cleanup: { confirmed: false, errors: [] } });
  const f = await fixture(t, { turn: async ({ invoke }) => { await invoke('fact_search', { query: 'fixture' }); },
    beforeCore: async ({ operation }) => { if (operation === 'fact_search') { entered.resolve(); await gate.promise; } },
    coreError: { operation: 'fact_search', error: unknown }, coreDisposeError: true });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await entered.promise;
  const stopping = f.service.stop(run.runId, origin);
  assert.equal((await f.service.status(run.runId, origin)).error.code, 'EXPLICIT_STOP');
  gate.resolve(); const result = await stopping;
  assert.equal(result.error.code, 'EXPLICIT_STOP'); assert.equal(result.indeterminate, true);
  assert.equal(result.runtimeCleanupPending, true); assert.equal(result.runtimeCleanupError.runtime.startOutcome, 'unknown');
  assert.equal(result.abortOutcome, 'unconfirmed'); assert.doesNotMatch(JSON.stringify(result), /PRIVATE_LATE/);
});

test('legacy final read-dispose failure without runtime metadata seeds a conservative latch', async (t) => {
  const f = await fixture(t); const run = await f.service.run({ problem: 'fixture' }, origin);
  const g = await recoveredFixture(t, f, run.runId, { state: 'failed', cleanupPending: true,
    runtimeCleanupPending: undefined, runtimeCleanupError: undefined,
    lastResultError: { primary: null, cleanup: { confirmed: false, error: { code: 'CONTROL_TIMEOUT' } } } });
  const status = await g.service.status(run.runId, origin);
  assert.equal(status.runtimeCleanupPending, true); assert.equal(status.runtimeCleanupError.code, 'CONTROL_TIMEOUT');
  assert.equal(status.cleanupPending, true); assert.equal(status.abortOutcome, 'unconfirmed');
  await assert.rejects(g.service.stop(run.runId, origin), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  await assertHistoryUnchanged(g, run.runId);
});

test('same-generation actual Core dispose can clear only runtime uncertainty, never mathematical pending markers', async (t) => {
  const failure = Object.assign(new Error('PRIVATE_RUNTIME'), { code: 'RESEARCH_RUNTIME_FAILED', phase: 'start', startOutcome: 'unknown',
    indeterminate: true, cleanup: { confirmed: false, errors: [] } });
  const behavior = { coreError: { operation: 'fact_submit', error: failure }, coreDisposeError: true };
  const f = await fixture(t, behavior); const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch(); await f.wait(run.runId);
  const failed = await f.service.stop(run.runId, origin);
  assert.equal(failed.runtimeCleanupPending, true); assert.equal(failed.cleanupPending, true); assert.equal(failed.abortOutcome, 'unconfirmed');
  const before = await f.store.readJson(`research/runs/${run.runId}/run.json`); assert.equal(before.pendingMutations.length, 1);
  behavior.coreDisposeError = false;
  const stopped = await f.service.stop(run.runId, origin);
  assert.equal(f.calls.cores.length, 1); assert.equal(stopped.runtimeCleanupPending, false); assert.equal(stopped.runtimeCleanupError, null);
  assert.equal(stopped.cleanupPending, false); assert.equal(stopped.abortOutcome, 'confirmed'); assert.equal(stopped.indeterminate, true);
  assert.deepEqual(stopped.error, failed.error); assert.doesNotMatch(JSON.stringify(stopped), /PRIVATE_RUNTIME/);
  const after = await f.store.readJson(`research/runs/${run.runId}/run.json`); assert.deepEqual(after.pendingMutations, before.pendingMutations);
  const g = await recoveredFixture(t, f, run.runId);
  assert.equal((await g.service.status(run.runId, origin)).runtimeCleanupPending, false);
  assert.equal((await g.service.status(run.runId, origin)).indeterminate, true);
  await assertSharedRunBlocked(g, run.runId);
});

test('a malformed researcher record fails on access without destroying its schedule', async t => {
  const f = await fixture(t), projectId = 'project-damaged', schedules = new Map();
  const id = 'run-broken-researcher';
  await f.store.mkdir('research/runs/' + id);
  await f.store.write('research/runs/' + id + '/run.json', JSON.stringify({ ...researcherRecord(projectId, personB, id),
    projectId, runId: id, mode: 'project-worker', state: 'running', cleanupPending: 'invalid' }));
  schedules.set(id, { scheduleId: id, scope: 'app', pluginId: 'hana-math', handlerKey: 'math-research-once', payload: { runId: id } });
  const recovered = await fixture(t, { schedules }, f.dataDir);
  await assert.rejects(recovered.service.status(id, origin), { code: 'OWNER_DENIED' });
  await assert.rejects(recovered.service.prepareProjectWorkerHistory({ projectId, workerId: personB, runId: id }, () => true),
    { code: 'RECOVERY_RECORD_INVALID' });
  await assertSharedRunBlocked(recovered, id);
  await recovered.service.dispose();
  assert.ok(schedules.has(id)); assert.deepEqual(recovered.calls.unschedule, []);
});

test('cold construction and an authorized status read leave unrelated damaged history untouched', async t => {
  const f = await fixture(t), run = await f.service.run({ problem: 'fixture' }, origin);
  await f.service.stop(run.runId, origin); await f.service.dispose();
  const file = 'research/runs/' + run.runId + '/run.json', before = await f.store.read(file);
  const damagedId = 'run-damaged', damaged = 'research/runs/' + damagedId + '/run.json';
  await f.store.write(damaged, '{broken');
  recoverySession(f, damagedId);
  const task = { taskId: 'damaged-task', pluginId: 'hana-math', status: 'running', scope: 'session', delivery: 'next-step',
    parentSessionId: 'owner-stable-id', parentSessionPath: origin.sessionPath, metadata: { researchRunId: damagedId } };
  f.tasks.set(task.taskId, task);
  const tasksBefore = structuredClone(f.tasks);
  const g = await fixture(t, { tasks: f.tasks, hostSessions: f.hostSessions, officialSdk: true }, f.dataDir);
  const status = await g.service.status(run.runId, origin);
  assert.equal(status.state, 'stopped'); assert.deepEqual(status.recoveryWarnings, []);
  await assert.rejects(g.service.status(damagedId, origin), { code: 'RECOVERY_RECORD_INVALID' });
  assert.deepEqual(g.tasks, tasksBefore);
  await assertHistoryUnchanged(g, run.runId, before);
  assert.equal((await f.store.read(damaged)).toString(), '{broken');
});

test('missing, corrupt and ownerless journals fail on access without overwriting evidence', async t => {
  for (const [content, code] of [[null, 'RUN_NOT_FOUND'], ['{bad json', 'RECOVERY_RECORD_INVALID'], ['{}', 'OWNER_DENIED']]) {
    const f = await fixture(t), runId = 'run-corrupt', file = 'research/runs/' + runId + '/run.json';
    await f.store.mkdir('research/runs/' + runId);
    if (content !== null) await f.store.write(file, content);
    const core = recoveredCoreTask(runId);
    const g = await fixture(t, { tasks: new Map([[core.taskId, core]]) }, f.dataDir);
    await assert.rejects(g.service.status(runId, origin), { code });
    await assertSharedRunBlocked(g, runId);
    assert.equal(core.status, 'pending'); assert.deepEqual(g.calls.lifecycle, []);
    if (content !== null) assert.equal((await g.store.read(file)).toString(), content);
    else await assert.rejects(g.store.read(file), { code: 'ENOENT' });
  }
});

test('verifier receives complete bodies and predecessor locators, while metadata stays with candidate storage and Core', async (t) => {
  const submitted = { ...candidate, statement: ' \r\n  原样 fixture statement \t\n', proof: ' \t' + '原样-proof-'.repeat(12000) + '  ',
    predecessors: [fid], glossary_introduces: { fixture_symbol: 'opaque-glossary-7b01819e' }, external_refs: [{ arxiv_id: 'opaque-reference-8c12920f', theorem_id: 'fixture-id' }], intuition: 'opaque-intuition-9d23a310', source_id: 'opaque-source-ae34b421' };
  assert.ok(Buffer.byteLength(submitted.proof) > 32768); let sawFullBody = false;
  const f = await fixture(t, { turn: async ({ input, invoke, workerIndex }) => {
    const read = (path, cursor) => invoke('math_material_read', { path, ...(cursor && { cursor }) });
    if (input.planning) return 'fixture task';
    else if (input.role === 'worker' && workerIndex === 1) {
      await fs.writeFile(path.join(input.cwd, 'local_memory/note.txt'), 'PRIVATE-NOTE-NOT-FOR-VERIFIER');
      await invoke('fact_submit', submitted);
    } else if (input.role === 'verifier') {
      assert.ok(input.prompt.includes(submitted.statement));
      assert.ok(input.prompt.includes(submitted.proof));
      for (const sentinel of [submitted.glossary_introduces.fixture_symbol, submitted.external_refs[0].arxiv_id, submitted.intuition, submitted.source_id]) assert.ok(!input.prompt.includes(sentinel));
      const premise = `facts/${fid}.md`;
      assert.ok(input.prompt.includes(premise));
      assert.equal((await read(premise)).content, 'canonical premise');
      assert.equal((await read('glossary.json')).content, '{}');
      for (const file of ['PROBLEM.md', 'OPERATOR.md', 'PATHS.json', 'skills/direct-proving/SKILL.md',
        'facts/bbbbbbbbbbbbbbbb.md', '../../worker/local_memory/note.txt', path.join(input.cwd, 'PROOF.md')]) {
        await assert.rejects(read(file), { code: 'ROLE_DENIED' });
      }
      const first = await read('PROOF.md');
      assert.ok(first.nextCursor);
      await assert.rejects(read('STATEMENT.md', first.nextCursor), { code: 'READ_POSITION_INVALID' });
      let proof = first.fragment.text;
      for (let page = first; page.nextCursor;) {
        page = await read('PROOF.md', page.nextCursor);
        proof += page.fragment.text;
      }
      assert.equal(proof, submitted.proof);
      assert.ok(!input.prompt.includes('PRIVATE-NOTE-NOT-FOR-VERIFIER')); sawFullBody = true;
      await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD);
    }
    return 'fixture done';
  } });
  const graph = 'context/projects/fixture-project/shared/fact_graph';
  await f.store.write(`${graph}/facts/${fid}.md`, 'canonical premise');
  await f.store.write(`${graph}/facts/bbbbbbbbbbbbbbbb.md`, 'outside review');
  await f.store.write(`${graph}/glossary.json`, '{}');
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const status = await f.wait(run.runId);
  assert.equal(status.state, 'finished', JSON.stringify({ error: status.error, sessions: status.sessions })); assert.equal(sawFullBody, true);
  const calls = f.calls.core.filter((c) => ['prepare_submission', 'fact_submit'].includes(c.operation));
  assert.deepEqual(calls.map(c => c.operation), ['prepare_submission', 'fact_submit']);
  for (const call of calls) assert.deepEqual(call.args, submitted);
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.deepEqual((await f.store.readJson(meta.submissions[0].candidateFile)).arguments, submitted);
});

test('verifier UTF-8 budget rejects before pending and permits a smaller candidate in the same worker session', async (t) => {
  let retryAccepted = false;
  const tooLarge = { ...candidate, statement: '界'.repeat(87380), proof: '字'.repeat(87380) };
  assert.ok(tooLarge.statement.length + tooLarge.proof.length < 512 * 1024);
  const f = await fixture(t, { turn: async ({ input, invoke, workerIndex }) => {
    if (input.planning) return 'fixture';
    else if (input.role === 'worker' && workerIndex === 1) {
      await assert.rejects(invoke('fact_submit', tooLarge), { code: 'VERIFIER_INPUT_TOO_LARGE' });
      const metadataHeavy = { ...candidate, external_refs: Array.from({ length: 3 }, () => ({ opaque: 'x'.repeat(180 * 1024) })) };
      assert.ok(Buffer.byteLength(JSON.stringify(metadataHeavy)) < 1024 * 1024);
      await assert.rejects(invoke('fact_submit', { ...candidate, external_refs: [...metadataHeavy.external_refs, ...metadataHeavy.external_refs] }), { code: 'JSON_LIMIT' });
      assert.equal(f.calls.core.filter((c) => c.operation === 'prepare_submission').length, 0);
      assert.equal(f.calls.starts.filter((s) => s.role === 'verifier').length, 0);
      const meta = await f.store.readJson(`research/runs/${input.kind.split(':')[1]}/run.json`); assert.deepEqual(meta.submissions, []);
      const pending = await invoke('fact_submit', metadataHeavy); assert.equal(pending.pending, true); retryAccepted = true;
    } else if (input.role === 'verifier') { await invoke('math_verification_report', GOOD); return JSON.stringify(GOOD); }
    return 'fixture done';
  } });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  assert.equal((await f.wait(run.runId)).state, 'finished'); assert.equal(retryAccepted, true);
  assert.equal(f.calls.starts.filter((s) => s.role === 'verifier').length, 1);
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`); assert.equal(meta.submissions.length, 1);
});

test('successful mutation receipt cannot clear its durable fence when the clearing metadata rename fails', async (t) => {
  let marker, injected = 0, seenReceipt;
  const f = await fixture(t, {
    beforeCore: async ({ binding, operation }) => {
      if (operation === 'fact_submit') marker = (await f.store.readJson(`research/runs/${binding.runId}/run.json`)).pendingMutations[0];
    },
  });
  const run = await f.service.run({ problem: 'fixture' }, origin);
  const originalRename = fs.rename;
  const mocked = t.mock.method(fs, 'rename', async (source, destination) => {
    if (marker && injected === 0 && destination === path.join(f.dataDir, `research/runs/${run.runId}/run.json`)) {
      const saving = JSON.parse(await fs.readFile(source, 'utf8'));
      if (saving.pendingMutations.length === 0) {
        seenReceipt = await f.store.readJson(marker.receiptFile);
        assert.equal(seenReceipt.ok, true); assert.equal(seenReceipt.operation, 'fact_submit');
        injected++;
        throw Object.assign(new Error('fixture clearing metadata rename failed'), { code: 'EIO' });
      }
    }
    return originalRename(source, destination);
  });
  syncBuiltinESMExports();
  const restore = () => { mocked.mock.restore(); syncBuiltinESMExports(); }; t.after(restore);
  await f.dispatch(); const status = await f.wait(run.runId); restore();
  assert.equal(injected, 1); assert.deepEqual(seenReceipt.result, { accepted: true, fact_id: fid });
  assert.equal(status.state, 'failed'); assert.equal(status.indeterminate, true);
  const meta = await f.store.readJson(`research/runs/${run.runId}/run.json`);
  assert.equal(meta.pendingMutations.length, 1); assert.equal(meta.pendingMutations[0].callTag, marker.callTag);
  assert.equal(meta.indeterminate, true); assert.deepEqual(await f.store.readJson(marker.receiptFile), seenReceipt);
  const g = await recoveredFixture(t, f, run.runId);
  assert.equal((await g.service.status(run.runId, origin)).indeterminate, true);
  await assertSharedRunBlocked(g, run.runId);
  assert.equal(g.calls.starts.length, 0); assert.equal(g.calls.core.length, 0);
});

const dispatchModel = { provider: 'saved-provider', id: 'worker-model' };

test('worker dispatch marks only the original private admission refusal and allocates no run', async t => {
  const projectId = 'dispatch-recheck', f = await fixture(t, { realContexts: true, privateWorker: true });
  await f.prepareWorker(projectId, personA);
  const code = 'POOL_DECISION_STALE', error = Object.assign(new Error(code), { code });
  await assert.rejects(queueResearcher(f, projectId, personA, undefined, {
    assertDispatch() { throw error; },
  }), actual => actual === error);
  assert.equal(f.service.isWorkerAdmissionRejection(error), true);
  assert.equal(f.service.isWorkerAdmissionRejection(Object.assign(new Error(code), { code })), false);
  assert.equal(f.calls.taskCreate.length, 0); assert.equal(f.calls.schedule.length, 0); assert.equal(f.calls.starts.length, 0);
  const allocated = await fs.readdir(path.join(f.dataDir, 'research/runs')).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
  assert.deepEqual(allocated, []);
  const retry = await queueResearcher(f, projectId);
  assert.equal(retry.state, 'queued'); assert.deepEqual(retry.selections.worker.model, dispatchModel);
});

test('worker dispatch keeps private model and thinking snapshots separate from model-only runs and saved verifiers', async t => {
  const projectId = 'dispatch-snapshot';
  const model = { provider: 'saved-provider', id: 'profile-model' };
  const verifierModel = { provider: 'saved-provider', id: 'verifier-model' };
  const custom = { realContexts: true, privateWorker: true,
    catalog: { models: [{ ...model, customThinkingLevels: ['xhigh'] }, dispatchModel, verifierModel] } };
  const plain = { realContexts: true, privateWorker: true, capabilityError: new Error('model-only must not query capability') };
  const a = await fixture(t, custom), b = await fixture(t, plain);
  await a.prepareWorker(projectId, personA); await b.prepareWorker(projectId, personB);
  const service = { ...a.service, prepareResearcher: options => a.service.prepareResearcher({
    ...options, profile: { ...options.profile, model, thinkingLevel: 'xhigh' },
  }) };
  const first = await queueResearcher({ ...a, service }, projectId, personA);
  const second = await queueResearcher(b, projectId, personB);
  assert.notEqual(first.selections.worker.agentId, second.selections.worker.agentId);
  await Promise.all([a.dispatch(), b.dispatch()]);
  for (const [f, job, expected, level] of [[a, first, model, 'xhigh'], [b, second, dispatchModel, undefined]]) {
    const status = await waitResearcher(f, projectId, job.runId);
    assert.equal(status.state, 'finished', JSON.stringify(status.error));
    assert.equal(job.selections.worker.source, 'private-pool');
    assert.deepEqual(job.selections.worker.model, expected);
    assert.equal(job.selections.worker.thinkingLevel, level);
    assert.deepEqual(status.selections.worker, job.selections.worker);
    const workers = f.calls.starts.filter(s => s.role === 'worker');
    assert.equal(workers.length, 1);
    assert.deepEqual(workers[0].selection, job.selections.worker);
    const verifier = f.calls.starts.find(s => s.role === 'verifier');
    assert.deepEqual(verifier.selection.model, verifierModel); assert.equal(Object.hasOwn(verifier.selection, 'thinkingLevel'), false);
    assert.equal(status.sessions.find(s => s.role === 'worker').reportedThinkingLevel, level);
    assert.equal(Object.hasOwn(status.sessions.find(s => s.role === 'verifier'), 'thinkingLevel'), false);
  }
  assert.equal(plain.capabilityReads, undefined);
  assert.equal(Object.hasOwn(second.selections.worker, 'thinkingLevel'), false);
  custom.catalog = { models: [] };
  assert.deepEqual((await a.service.projectWorkerStatus(projectId, first.runId)).selections.worker, first.selections.worker);
});

test('starting work in a fresh project leaves unrelated history unopened', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'research-deferred-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createContextStore(dir);
  const projectId = 'fixture-project', workerId = personA;
  const runBase = store.absolute('research/runs');
  await store.write('research/runs/run-prior-other/run.json', '{broken');
  await store.mkdir(`research/projects/${projectId}`, true);
  await store.write(`research/projects/${projectId}/project.json`, JSON.stringify({ schemaVersion: 2,
    collaboration: 'objective', projectId, researchers: [] }));
  const originalRead = fs.open, originalList = fs.readdir, historical = [];
  fs.open = (file, ...args) => {
    if (typeof file === 'string' && file.startsWith(`${runBase}/run-prior-`)) historical.push('open');
    return originalRead(file, ...args);
  };
  fs.readdir = (file, ...args) => {
    if (file === runBase) historical.push('list');
    return originalList(file, ...args);
  };
  syncBuiltinESMExports();
  try {
    const f = await fixture(t, { realContexts: true }, dir);
    assert.equal(f.service.projectDashboardHistorySeal(projectId, []), null);
    await f.prepareWorker(projectId, workerId);
    await f.service.confirmProjectAdmission(projectId, [], () => true, { fresh: true });
    assert.ok(f.service.projectDashboardHistorySeal(projectId, []));
    assert.equal(f.service.projectDashboardHistorySeal('another-project', []), null);
    // The read path may run after admission confirmation without taking it away.
    await f.service.prepareProjectHistory(projectId, [], () => true, { fresh: true });
    const run = await startAdmittedResearcher(f, projectId, workerId);
    assert.equal(run.state, 'queued'); assert.equal(f.calls.taskCreate.length, 1); assert.equal(f.calls.schedule.length, 1);
    assert.equal(f.service.projectDashboardHistorySeal(projectId, []), null);
    assert.deepEqual(historical, []);
    await f.service.dispose();
  } finally { fs.open = originalRead; fs.readdir = originalList; syncBuiltinESMExports(); }
});

test('a parked run stays private and unchanged across restart, and only finished history is readable', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'research-deferred-prior-')));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const store = createContextStore(dir);
  const projectId = 'fixture-project', workerId = personA, runId = 'run-old', taskId = 'task-old';
  const owner = {sessionId: 'owner-stable-id', sessionPath: origin.sessionPath};
  const prior = { ...researcherRecord(projectId, workerId, runId), runId, projectId, taskId, owner, mode: 'project-worker',
    state: 'running', phase: 'working', finalizing: false, cleanupPending: false, indeterminate: false,
    cleanupErrors: [], sessions: [], submissions: [], verifiedFactIds: [], pendingMutations: [], scheduleIds: [],
    taskCreatePending: false, schedulePending: false, taskSettlementPending: true, coreTaskId: null,
    coreTaskCreatePending: false, coreTaskSettlementPending: false, runtimeCleanupPending: false, runtimeCleanupError: null };
  await store.mkdir(`research/runs/${runId}`);
  const journal = `research/runs/${runId}/run.json`, bytes = JSON.stringify(prior);
  await store.write(journal, bytes);
  await store.mkdir(`research/projects/${projectId}`, true);
  const projectFile = `research/projects/${projectId}/project.json`;
  const idle = { workerId: personB, runs: [], lastRun: null, start: { state: 'idle' } };
  const project = { schemaVersion: 2, collaboration: 'objective', projectId, researchers: [idle,
    { workerId, runs: [runId], lastRun: runId, start: { state: 'started', runId } },
  ] };
  await store.write(projectFile, JSON.stringify(project));
  const ref = `context/projects/${projectId}/workers/${workerId}/run-ref.json`;
  await store.mkdir(path.dirname(ref));
  await store.write(ref, JSON.stringify({ schemaVersion: 1, projectId, workerId, runId }));
  const f = await fixture(t, {}, dir);
  await assert.rejects(f.service.status(runId, {...origin, sessionPath: '/foreign.jsonl'}), {code: 'OWNER_DENIED'});
  await assert.rejects(f.service.projectWorkerStatus(projectId, runId), {code: 'RUN_NOT_FOUND'});
  const refs = [{workerId, runId}];
  await assert.rejects(f.service.prepareProjectHistory(projectId, [], () => true, {fresh: false}), {code: 'PROJECT_HISTORY_UNCONFIRMED'});
  await assert.rejects(f.service.prepareProjectHistory(projectId, refs, () => true, {fresh: true}), {code: 'PROJECT_HISTORY_UNCONFIRMED'});
  await assert.rejects(f.service.prepareProjectHistory(projectId, [{workerId: personB, runId}], () => true, {fresh: false}), {code: 'PROJECT_HISTORY_UNCONFIRMED'});
  await f.service.prepareProjectHistory(projectId, refs, () => true, {fresh: false});
  const status = await f.service.projectWorkerStatus(projectId, runId);
  assert.equal(status.state, 'running'); assert.equal(status.coordinatorActive, false); assert.equal(status.recoveryUnsettled, true);
  assert.equal(f.service.projectDashboardHistorySeal(projectId, [runId]), null);
  await assert.rejects(f.service.confirmProjectAdmission(projectId, refs, () => true), {code: 'PROJECT_HISTORY_UNCONFIRMED'});
  await assert.rejects(f.service.result(runId, fid, origin), {code: 'OWNER_DENIED'});
  await assert.rejects(f.service.stop(runId, origin), {code: 'OWNER_DENIED'});
  await assert.rejects(f.service.run({problem: 'global fixture'}, origin), {code: 'RECOVERY_BLOCKED'});
  const handler = f.handlers.get('math-research-once');
  assert.deepEqual(await handler.abort(taskId), {status: 'ignored'});
  assert.deepEqual(await handler.run({kind: 'schedule', input: {runId, nonce: 'old'}}), {status: 'ignored'});
  await f.service.dispose();
  assert.equal((await store.read(journal)).toString(), bytes);
  assert.deepEqual({abort: f.calls.abort, tasks: f.calls.taskCreate, core: f.calls.core, schedule: f.calls.schedule}, {abort: [], tasks: [], core: [], schedule: []});

  // The dashboard can read a completed run without authorizing a new writer.
  const done = { ...prior, state: 'finished', phase: 'finished', endedAt: 42, taskSettlementPending: false, abortOutcome: 'confirmed',
    verifiedFactIds: [fid], sessions: [{ role: 'worker', sessionId: 'fixture-child', sessionPath: '/fixture/child.jsonl',
      active: false, cwd: store.absolute(`context/projects/${projectId}/workers/${workerId}`), cleanupPending: false,
      sendPending: false, sendState: 'accepted', abortOutcome: 'idle-confirmed' }] };
  await store.write(journal, JSON.stringify(done), true);
  const g = await fixture(t, {}, dir);
  assert.equal(g.service.projectDashboardHistorySeal(projectId, [runId]), null);
  await g.service.prepareProjectHistory(projectId, refs, () => true);
  assert.ok(g.service.projectDashboardHistorySeal(projectId, [runId]));
  assert.equal(g.service.projectDashboardHistorySeal(projectId, []), null);
  assert.deepEqual(g.service.projectWorkerMonitor(projectId, workerId, runId), { state: 'idle' });
  await assert.rejects(g.service.confirmProjectAdmission(projectId, refs, () => true), {code: 'PROJECT_HISTORY_UNCONFIRMED'});
  assert.deepEqual(g.calls.abort, []);
  assert.equal((await store.read(journal)).toString(), JSON.stringify(done));
  await assert.rejects(g.service.result(runId, fid, origin), { code: 'OWNER_DENIED' });
  await g.service.dispose();
});

for (const state of ['finished', 'failed', 'stopped']) test(`reopening a settled ${state} run needs no manual cleanup`, async t => {
  const projectId = 'auto-settle', workerId = personA;
  const f = await fixture(t, { realContexts: true, privateWorker: true, modelFailureRounds: state === 'failed' ? [1] : [],
    modelFailureCode: 'MODEL_TURN_FAILED', modelFailureStopReason: 'error', onSessionStop(s) {
    if (s.state === 'completed') Object.assign(s, { phase: 'completed', error: null, failurePhase: null, sdkError: null });
    else s.phase = 'stopped';
  }, turn: async ({ service, input }) => {
    if (state === 'stopped') await service.stopProjectWorker(projectId, input.kind.split(':')[1]);
    return 'fixture';
  } });
  await f.prepareWorker(projectId, workerId);
  const { runId } = await queueResearcher(f, projectId, workerId, { maxRounds: 1, roundDelaySeconds: 0, maxConsecutiveFailures: 1 });
  await f.dispatch(); assert.equal((await waitResearcher(f, projectId, runId)).state, state);
  await assert.rejects(f.service.result(runId, fid, origin), { code: 'OWNER_DENIED' });
  await f.service.dispose();
  const g = await fixture(t, {}, f.dataDir);
  const inspected = await g.service.projectWorkerReconcile({ projectId, targets: [{ workerId, runId }], mode: 'inspect' }, recheckOptions);
  assert.equal(inspected.runs[0].settled, true); assert.deepEqual(inspected.runs[0].blockers, []);
  assert.equal(inspected.runs[0].view.recoveryUnsettled, false);
});

for (const stage of ['pending', 'verifying', 'cleanup-unconfirmed']) test(`explicit stop settles only clean pre-submit Worker: ${stage}`, async t => {
  const projectId = 'stop-before-submit', workerId = personA, entered = deferred(), release = deferred();
  const dirty = stage === 'cleanup-unconfirmed';
  const f = await fixture(t, { realContexts: true, privateWorker: true, sessionCleanupPending: dirty,
    prepareReply: workerSubmission.prepareReply,
    onSessionStop(s) { s.phase = 'stopped'; },
    turn: async ({ input, invoke }) => {
      if (input.role === 'worker') {
        await invoke('fact_submit', candidate);
        if (stage !== 'pending') return 'await feedback';
      }
      entered.resolve(); await release.promise; return 'late completion';
    } });
  t.after(() => release.resolve());
  await f.prepareWorker(projectId, workerId);
  const { runId } = await queueResearcher(f, projectId, workerId);
  await f.dispatch(); await entered.promise;
  const before = (await f.service.projectWorkerStatus(projectId, runId)).submissions[0];
  assert.equal(before.state, stage === 'pending' ? 'pending' : 'verifying');
  await f.service.stopProjectWorker(projectId, runId, { force: true }); release.resolve();
  const status = await waitResearcher(f, projectId, runId), file = `research/runs/${runId}/run.json`, m = await f.store.readJson(file);
  assert.equal(status.state, 'stopped'); assert.equal(status.error.code, 'EXPLICIT_STOP');
  assert.deepEqual(status.submissions, [{ ...before, state: dirty ? 'verifying' : 'interrupted' }]);
  assert.equal(status.recoveryUnsettled, dirty); assert.equal(status.cleanupPending, dirty);
  assert.deepEqual(m.verifiedFactIds, []); assert.equal(m.candidateSettlement, null);
  assert.equal(f.calls.core.some(c => c.operation === 'fact_submit'), false); assert.equal(f.calls.resumes.length, 0);
  if (dirty) return;
  await f.service.dispose();
  const g = await fixture(t, {}, f.dataDir);
  const inspected = await g.service.projectWorkerReconcile({ projectId, targets: [{ workerId, runId }], mode: 'inspect' }, recheckOptions);
  assert.equal(inspected.runs[0].settled, true); assert.deepEqual(inspected.runs[0].blockers, []);
});

async function deferredStoppedWorkers(t, { count, patch } = {}) {
  const behavior = { privateWorker: true, realContexts: true };
  const f = await fixture(t, behavior);
  const { store, service } = f;
  const projectId = 'project-mayer';
  const owner = { sessionId: 'owner-stable-id', sessionPath: origin.sessionPath };
  const mainSession = { sessionId: 'mayer-main-id', sessionPath: '/host/mayer-main.jsonl', agentId: 'saved-main' };
  const natural = { state: 'completed', phase: 'completed', abortOutcome: 'not-requested', sendState: 'accepted',
    active: false, sendPending: false, cleanupPending: false, setupPending: false, finalizing: false,
    modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null };
  const runSpecs = [
    { workerId: personA, runId: 'run-stop-1', taskId: 'task-stop-1', coreTaskId: 'task-core-1',
      sessions: [{ ...natural, role: 'worker', agentId: 'saved-worker', kind: 'math-research:run-stop-1:1', sessionId: 'sess-w1-1', sessionPath: '/host/w1-1.jsonl', cwd: store.absolute(`context/projects/${projectId}/workers/${personA}`), modelTurn: 1, turnEnded: true }],
      expectedBefore: true },
    { workerId: personA, runId: 'run-stop-2', taskId: 'task-stop-2', coreTaskId: 'task-core-2',
      sessions: [
        { ...natural, role: 'worker', agentId: 'saved-worker', kind: 'math-research:run-stop-2:1', state: 'stopped', phase: 'stopped', abortOutcome: 'aborted', error: 'EXPLICIT_STOP', failurePhase: 'awaiting-agent-end', turnEnded: false, modelStopReason: null, sessionId: 'sess-w1-2', sessionPath: '/host/w1-2.jsonl', cwd: store.absolute(`context/projects/${projectId}/workers/${personA}`), modelTurn: 1 },
        { ...natural, role: 'verifier', agentId: 'saved-verifier', kind: 'math-research:run-stop-2:2', sessionId: 'sess-v1-2', sessionPath: '/host/v1-2.jsonl', submissionId: 'sub-1', cwd: store.absolute(`context/projects/${projectId}/research/run-stop-2/verifiers/sub-1`) },
      ],
      straySchedule: 'sched-stop-2', pendingCoreTask: true, expectedBefore: true },
    { workerId: personB, runId: 'run-stop-3', taskId: 'task-stop-3', coreTaskId: 'task-core-3',
      sessions: [{ ...natural, role: 'worker', agentId: 'saved-worker', kind: 'math-research:run-stop-3:1', state: 'stopped', phase: 'stopped', abortOutcome: 'aborted', sessionId: 'sess-w2-3', sessionPath: '/host/w2-3.jsonl', cwd: store.absolute(`context/projects/${projectId}/workers/${personB}`), modelTurn: 1, turnEnded: true }],
      expectedBefore: false },
    { workerId: personB, runId: 'run-stop-4', taskId: 'task-stop-4', coreTaskId: 'task-core-4',
      sessions: [{ ...natural, role: 'worker', agentId: 'saved-worker', kind: 'math-research:run-stop-4:1', sessionId: 'sess-w2-4', sessionPath: '/host/w2-4.jsonl', cwd: store.absolute(`context/projects/${projectId}/workers/${personB}`), modelTurn: 2, turnEnded: true }],
      expectedBefore: true },
  ];
  if (count !== undefined) {
    const template = runSpecs[0].sessions[0];
    runSpecs.length = 0;
    for (let i = 0; i < count; i++) {
      const runId = `run-old-${i}`;
      runSpecs.push({ workerId: personA, runId, taskId: `root-${i}`, coreTaskId: `core-${i}`,
        sessions: [{ ...template, sessionId: `child-${i}`, sessionPath: `/host/child-${i}.jsonl`, kind: `math-research:${runId}:0` }] });
    }
  }
  await f.prepareWorker(projectId, personA);
  await f.prepareWorker(projectId, personB);
  const journalBytes = new Map();
  for (const spec of runSpecs) {
    const loc = `research/runs/${spec.runId}/run.json`;
    await store.mkdir(`research/runs/${spec.runId}`, true);
    const meta = {
      ...researcherRecord(projectId, spec.workerId, spec.runId), mode: 'project-worker', projectId, runId: spec.runId,
      taskId: spec.taskId, owner, state: 'stopped', phase: 'stopped', endedAt: 100, finalizing: false,
      cleanupPending: false, abortOutcome: 'confirmed', indeterminate: false, cleanupErrors: [],
      submissions: [], verifiedFactIds: [], pendingMutations: [], scheduleIds: [],
      taskCreatePending: false, schedulePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed',
      coreTaskId: spec.coreTaskId, coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
      runtimeCleanupPending: false, runtimeCleanupError: null, sessions: spec.sessions,
    };
    patch?.(meta);
    const bytes = JSON.stringify(meta);
    await store.write(loc, bytes);
    journalBytes.set(loc, bytes);
    f.tasks.set(spec.taskId, { taskId: spec.taskId, pluginId: 'hana-math', scope: 'session', delivery: 'next-step', status: 'failed',
      parentSessionId: owner.sessionId, parentSessionPath: owner.sessionPath, metadata: { researchRunId: spec.runId } });
    f.tasks.set(spec.coreTaskId, { taskId: spec.coreTaskId, pluginId: 'hana-math', scope: 'app', delivery: 'none',
      parentSessionId: null, parentSessionPath: null, handlerKey: null, status: spec.pendingCoreTask ? 'pending' : 'failed',
      metadata: { researchRunId: spec.runId, researchTaskKind: 'core-execution' } });
    if (spec.straySchedule) {
      f.schedules.set(spec.straySchedule, { scheduleId: spec.straySchedule, pluginId: 'hana-math', scope: 'app',
        handlerKey: 'math-research-once', payload: { runId: spec.runId } });
    }
    for (const s of spec.sessions) {
      f.hostSessions.set(s.sessionId, { sessionId: s.sessionId, path: s.sessionPath, agentId: s.agentId, kind: s.kind,
        ownerPluginId: 'hana-math', namespace: 'app', visibility: 'plugin_private', lifecycle: 'active', active: false, cwd: s.cwd });
    }
  }
  const workers = [];
  for (const workerId of new Set(runSpecs.map(s => s.workerId))) {
    const runs = runSpecs.filter(s => s.workerId === workerId).map(s => s.runId), lastRun = runs.at(-1);
    await store.write(`context/projects/${projectId}/workers/${workerId}/run-ref.json`,
      JSON.stringify({ schemaVersion: 1, projectId, workerId, runId: lastRun }), true);
    workers.push({ workerId, runs, lastRun, start: { state: 'started', runId: lastRun }, assignment: { state: 'unassigned' } });
  }
  await store.mkdir(`research/projects/${projectId}`, true);
  await store.write(`research/projects/${projectId}/project.json`, JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId, state: 'ready', creator: owner, creatorRejected: false,
    main: { state: 'ready', identityConfirmed: true, ...mainSession, cwd: store.absolute(`context/projects/${projectId}/main`), kind: `math-project:${projectId}:main` },
    researchers: workers,
  }));
  const refs = runSpecs.map(({ workerId, runId }) => ({ workerId, runId }));
  const verify = (guard = () => true) => service.prepareProjectHistory(projectId, refs, guard, { verifyTerminal: true });
  return { f, store, service, projectId, behavior, refs, runSpecs, journalBytes, verify, origin };
}

function stoppedDuringVerification(m) {
  const worker = m.sessions[0], submissionId = 'submission-1';
  m.error = { code: 'EXPLICIT_STOP', indeterminate: false }; m.candidateSettlement = null;
  m.submissions.push({ submissionId, workerSessionId: worker.sessionId, state: 'verifying',
    candidateFile: `research/runs/${m.runId}/submissions/${submissionId}/candidate.json`,
    reportFile: `context/projects/${m.projectId}/research/${m.runId}/verifiers/${submissionId}/results/${submissionId}/verification.json` });
  const { modelTurn, turnEnded, ...session } = worker;
  Object.assign(worker, { state: 'stopped', phase: 'stopped', abortOutcome: 'aborted', error: 'EXPLICIT_STOP' });
  m.sessions.push({ ...session, role: 'verifier', agentId: 'saved-verifier', kind: `math-research:${m.runId}:1`, submissionId,
    sessionId: 'verifier-1', sessionPath: '/host/verifier-1.jsonl', cwd: path.join(worker.cwd, '../../research', m.runId, 'verifiers', submissionId),
    state: 'stopped', phase: 'stopped', abortOutcome: 'aborted', error: 'EXPLICIT_STOP', modelStopReason: null });
}

test('explicit stop deferred verification needs idle Host evidence and keeps the raw journal for admission', async t => {
  const { f, service, projectId, behavior, store, refs, verify, journalBytes } = await deferredStoppedWorkers(t, { count: 1, patch: stoppedDuringVerification });
  const [ref] = refs, [[file, bytes]] = journalBytes, guard = () => true;
  const status = () => service.projectWorkerStatus(projectId, ref.runId);
  behavior.sessionContext = { isStreaming: true };
  assert.equal(await verify(), false); assert.equal((await status()).submissions[0].state, 'verifying');
  assert.equal((await status()).recoveryUnsettled, true);
  behavior.sessionContext = {};
  assert.equal(await verify(), true);
  assert.equal((await status()).submissions[0].state, 'interrupted'); assert.equal((await status()).recoveryUnsettled, false);
  const inspected = await service.projectWorkerReconcile({ projectId, targets: refs, mode: 'inspect' }, recheckOptions);
  assert.equal(inspected.runs[0].settled, true); assert.deepEqual(inspected.runs[0].blockers, []);
  await service.confirmProjectAdmission(projectId, refs, guard);
  assert.equal((await store.read(file)).toString(), bytes);
  assert.deepEqual(recheckCounts(f), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 }); assert.deepEqual(f.calls.core, []);
});

test('explicit stop deferred verification without a marker requires a stopped verifier and admits the next run', async t => {
  const { f, service, projectId, store, refs, journalBytes } = await deferredStoppedWorkers(t, { count: 1, patch(m) {
    stoppedDuringVerification(m); delete m.candidateSettlement;
    m.verifiedFactIds.push(fid); m.submissions.unshift({ submissionId: 'previous', state: 'accepted', factId: fid });
  } });
  const [{ workerId, runId }] = refs;
  await service.confirmProjectAdmission(projectId, refs, () => true);
  const status = await service.projectWorkerStatus(projectId, runId);
  assert.deepEqual(status.verifiedFactIds, [fid]); assert.deepEqual(status.submissions.map(s => s.state), ['accepted', 'interrupted']);
  const next = await startAdmittedResearcher(f, projectId, workerId);
  assert.equal(next.state, 'queued'); await service.stopProjectWorker(projectId, next.runId);
  for (const [file, bytes] of journalBytes) assert.equal((await store.read(file)).toString(), bytes);
});

for (const [label, patch] of [
  ['candidate', m => { m.candidateSettlement = { stage: 'submitting' }; }],
  ['pending mutation', m => { m.pendingMutations.push({ operation: 'fact_submit' }); }],
  ['unknown write', m => { m.indeterminate = true; }],
  ['mismatched verifier', m => { m.sessions[1].submissionId = 'foreign'; m.sessions[1].cwd = path.join(m.sessions[1].cwd, '../foreign'); }],
  ['unconfirmed report write', m => { m.submissions[0].reportWriting = true; }],
]) test(`explicit stop deferred verification stays blocked: ${label}`, async t => {
  const { f, service, projectId, store, refs, verify, journalBytes } = await deferredStoppedWorkers(t, { count: 1, patch(m) { stoppedDuringVerification(m); patch(m); } });
  assert.equal(await verify(), false);
  await assert.rejects(service.confirmProjectAdmission(projectId, refs, () => true), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  const status = await service.projectWorkerStatus(projectId, refs[0].runId);
  assert.equal(status.recoveryUnsettled, true); assert.equal(status.submissions[0].state, 'verifying');
  for (const [file, bytes] of journalBytes) assert.equal((await store.read(file)).toString(), bytes);
  assert.deepEqual(recheckCounts(f), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
});

test('project admission requires complete history and notices changed ownership or pending writes', async t => {
  const { store, service, projectId, refs, journalBytes, verify } = await deferredStoppedWorkers(t, { count: 2 });
  const [[file, bytes]] = journalBytes, guard = () => true;
  const admit = () => service.confirmProjectAdmission(projectId, refs, guard);
  const meta = JSON.parse(bytes);
  await service.prepareProjectHistory(projectId, refs, guard);
  assert.ok(service.projectDashboardHistorySeal(projectId, refs.map(ref => ref.runId)));
  assert.equal(await verify(), true);
  await admit();
  for (const changed of [bytes.replace('owner-stable-id', 'other-stable-id'), bytes.slice(1),
    JSON.stringify({ ...meta, pendingMutations: [{ operation: 'gm_add' }] })]) {
    await store.write(file, changed, true);
    await assert.rejects(admit(), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  }
  await store.write(file, bytes, true);
  await assert.rejects(service.confirmProjectAdmission(projectId, refs.slice(1), guard), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  await admit();
});

test('active, mismatched or missing Host evidence prevents unsafe readmission', async t => {
  const { f, behavior, verify, service, projectId, refs } = await deferredStoppedWorkers(t, { count: 1 });
  behavior.sessionContext = { isStreaming: true };
  assert.equal(await verify(), false);
  behavior.sessionContext = {}; behavior.getProjectionPatch = { path: '/other' }; assert.equal(await verify(), false);
  behavior.getProjectionPatch = {};
  for (const task of f.tasks.values()) {
    task.status = 'running'; assert.equal(await verify(), false);
    task.status = 'failed';
  }
  const root = f.tasks.get('root-0'); f.tasks.delete('root-0'); assert.equal(await verify(), false); f.tasks.set('root-0', root);
  f.schedules.set('old', { scheduleId: 'old', pluginId: 'hana-math', scope: 'app', handlerKey: 'math-research-once', payload: refs[0] });
  await assert.rejects(service.confirmProjectAdmission(projectId, refs, () => true), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  f.schedules.clear();
  f.hostSessions.delete('child-0'); // Both list and direct lookup now confirm absence.
  await service.confirmProjectAdmission(projectId, refs, () => true);
  assert.deepEqual(recheckCounts(f), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
});

test('explicit reconciliation refuses creating session under failed agent lookup when Core write is indeterminate, and settles with warnings when no Core write is pending', async t => {
  const { f, service, behavior, projectId, refs, journalBytes } = await deferredStoppedWorkers(t, { count: 1, patch(m) {
    m.state = 'running';
    m.indeterminate = true;
    m.pendingMutations = [{ id: 'mut-create', operation: 'fact_submit' }];
    Object.assign(m.sessions[0], { state: 'creating', agentId: 'old-worker', sessionId: null, sessionPath: null });
  } });
  f.hostSessions.clear();
  const [[file, bytes]] = journalBytes;
  const apply = async () => (await service.projectWorkerReconcile({ projectId, targets: refs, mode: 'apply' }, recheckOptions)).runs[0];
  behavior.recoveryListError = 'old-worker';
  const blocked = await apply();
  assert.equal(blocked.status, 'insufficient-evidence');
  assert.deepEqual(blocked.missingEvidence, ['HOST_SESSIONS_UNCONFIRMED']);
  assert.equal((await f.store.read(file)).toString(), bytes);
  behavior.recoveryListError = null;
  assert.equal((await apply()).status, 'settled');
  assert.deepEqual((await f.store.readJson(file)).sessions, []);

  // On an already-terminal run without critical fences, explicit reconciliation settles with warnings instead of bricking on agent lookup failure
  const clean = await deferredStoppedWorkers(t, { count: 1, patch(m) {
    m.state = m.phase = 'failed';
    Object.assign(m.sessions[0], { state: 'creating', agentId: 'old-worker', sessionId: null, sessionPath: null });
  } });
  clean.f.hostSessions.clear();
  clean.behavior.recoveryListError = 'old-worker';
  const settled = (await clean.service.projectWorkerReconcile({ projectId: clean.projectId, targets: clean.refs, mode: 'apply' }, recheckOptions)).runs[0];
  assert.equal(settled.status, 'settled');
  assert.deepEqual(settled.warnings, ['HOST_SESSIONS_UNCONFIRMED']);
  const [[cleanFile]] = clean.journalBytes;
  assert.deepEqual((await clean.f.store.readJson(cleanFile)).sessions, []);
});

test('deferred auto-settlement rejects extra sessions and duplicate IDs across retired research agents', async t => {
  const { f, behavior, verify } = await deferredStoppedWorkers(t, { count: 1 });
  const { agents } = await f.sdk.agents.list();
  const retired = { ...agents.find(a => a.id === 'saved-worker'), id: 'old-worker', state: 'retired', deletedAt: 1 };
  f.sdk.agents.list = async ({ lifecycle }) => ({ agents: lifecycle === 'all' ? [...agents, retired] : agents });
  const child = f.hostSessions.get('child-0');
  f.hostSessions.set('extra', { ...child, agentId: retired.id, sessionId: 'unrecorded', lifecycle: 'archived' });
  assert.equal(await verify(), false);
  f.hostSessions.set('extra', { ...child, agentId: retired.id, kind: 'unrelated' });
  assert.equal(await verify(), false);
  f.hostSessions.delete('extra');
  behavior.recoveryListError = retired.id; assert.equal(await verify(), false);
  behavior.recoveryListError = null; assert.equal(await verify(), true);
  assert.deepEqual(recheckCounts(f), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
});

test('deferred auto-settlement verifies failed pre-handoff workers with no sessions or submissions', async t => {
  const { f, verify, service, projectId, refs } = await deferredStoppedWorkers(t, { count: 1, patch(m) {
    m.state = m.phase = 'failed'; m.sessions = [];
  } });
  assert.equal(await verify(), false, 'Host reports a session missing from the journal');
  f.hostSessions.clear();
  assert.equal(await verify(), true);
  assert.equal((await service.projectWorkerReconcile({ projectId, mode: 'inspect', targets: refs }, recheckOptions)).runs[0].settled, true);
  assert.deepEqual(recheckCounts(f), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
});

test('deferred auto-settlement requires positive evidence of retirement and gets unlisted tasks', async t => {
  const { f, behavior, verify, store, journalBytes, projectId } = await deferredStoppedWorkers(t, { count: 3 });
  const pending = index => f.service.projectWorkerDiagnostic(projectId, `run-old-${index}`).recoveryUnsettled;
  const { sessions } = f.sdk, get = sessions.get;
  const child = f.hostSessions.get('child-0'), archived = f.hostSessions.get('child-2');
  archived.lifecycle = 'archived';
  let code = 'SESSION_NOT_FOUND';
  sessions.get = async ref => {
    if (ref.sessionId === 'child-2') return get(ref);
    throw Object.assign(new Error('fixture'), { code: ref.sessionId === 'child-0' ? code : 'NOT_FOUND' });
  };
  behavior.taskRows = () => [];
  behavior.coreTaskGetReceipt = { status: 'running' }; assert.equal(await verify(), false);
  behavior.coreTaskGetReceipt = {}; archived.path = '/host/other.jsonl';
  assert.equal(await verify(), false);
  assert.equal(pending(0), true, 'listed sessions cannot disappear on get');
  assert.equal(pending(2), true, 'archived session path changed');
  f.hostSessions.delete('child-0'); f.hostSessions.delete('child-1');
  code = 'APP_HOST_ERROR'; assert.equal(await verify(), false);
  assert.equal(pending(0), true); assert.equal(pending(1), false);
  code = 'SESSION_NOT_FOUND';
  f.tasks.set('orphan', { ...f.tasks.get('root-0'), taskId: 'orphan' });
  behavior.taskRows = rows => rows; archived.path = '/host/child-2.jsonl';
  assert.equal(await verify(), false); assert.equal(pending(2), false);
  f.hostSessions.set('orphan', { ...child, sessionId: 'orphan' });
  f.tasks.delete('orphan'); assert.equal(await verify(), false, 'extra session still present');
  f.hostSessions.delete('orphan'); assert.equal(await verify(), true);
  assert.deepEqual(recheckCounts(f), { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
  for (const [loc, bytes] of journalBytes) assert.equal((await store.read(loc)).toString(), bytes);
});

test('a timed-out task lookup cannot admit work after its late reply, and retry rechecks live sessions', async t => {
  const { f, service, projectId, refs, behavior, verify } = await deferredStoppedWorkers(t, { count: 2 });
  const entered = deferred(), release = deferred(), get = f.sdk.tasks.get;
  t.after(() => release.resolve());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.sdk.tasks.get = async id => {
    if (id === 'core-1') { entered.resolve(); await release.promise; }
    return get(id);
  };
  const pending = service.confirmProjectAdmission(projectId, refs, () => true);
  await entered.promise;
  t.mock.timers.runAll();
  await assert.rejects(pending, { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  release.resolve(); await tick();
  const late = await service.projectWorkerStatus(projectId, refs[1].runId);
  assert.ok(late.recoveryWarnings.some(w => w.error.code === 'CONTROL_TIMEOUT'));
  await assert.rejects(startAdmittedResearcher(f, projectId, personA), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  behavior.sessionContext = { isStreaming: true };
  assert.equal(await verify(), false);
  behavior.sessionContext = {};
  await service.confirmProjectAdmission(projectId, refs, () => true);
  assert.deepEqual((await service.projectWorkerStatus(projectId, refs[1].runId)).recoveryWarnings, []);
});

test('deferred auto-settlement cannot grant a superseded or revoked admission', async t => {
  const { f, service, projectId, refs, verify, behavior } = await deferredStoppedWorkers(t, { count: 1 });
  const entered = deferred(), release = deferred(), context = f.sdk.sessions.context;
  t.after(() => release.resolve());
  f.sdk.sessions.context = async args => { entered.resolve(); await release.promise; return context(args); };
  const pending = service.confirmProjectAdmission(projectId, refs, () => true);
  await entered.promise;
  // A competing verification replaces the permit. A plain history read would not.
  behavior.taskListError = true;
  assert.equal(await verify(), false);
  behavior.taskListError = false;
  release.resolve(); await assert.rejects(pending, { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  let valid = true;
  f.sdk.sessions.context = async args => { valid = false; return context(args); };
  await assert.rejects(verify(() => valid), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal((await service.projectWorkerStatus(projectId, refs[0].runId)).recoveryUnsettled, true);
  await assert.rejects(startAdmittedResearcher(f, projectId, personA), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  assert.equal(f.calls.taskCreate.length + f.calls.schedule.length, 0);
  f.sdk.sessions.context = context; assert.equal(await verify(), true);
});

test('deferred historical stopped runs settle via creator recheck and unblock Project admission without rewriting journals or replaying', async t => {
  const { f, store, service, projectId, behavior, refs, runSpecs, journalBytes } = await deferredStoppedWorkers(t);
  // Direct recheck before prepareProjectHistory works on an unloaded deferred run (run-stop-4).
  behavior.sessionContext = { isStreaming: true };
  const r4 = await service.projectWorkerRecheck({ projectId, workerId: personB, runId: 'run-stop-4' }, recheckOptions);
  assert.equal(r4.state, 'settled'); assert.equal(r4.code, 'RECHECK_SETTLED');
  assert.equal(r4.recoveryUnsettledBefore, true); assert.equal(r4.recoveryUnsettledAfter, false);
  await assert.rejects(service.confirmProjectAdmission(projectId, refs, () => true), { code: 'PROJECT_HISTORY_UNCONFIRMED' });

  // Recheck run-stop-1 (already loaded with deferredHistory=true by confirmProjectAdmission above).
  const r1 = await service.projectWorkerRecheck({ projectId, workerId: personA, runId: 'run-stop-1' }, recheckOptions);
  assert.equal(r1.state, 'settled'); assert.equal(r1.code, 'RECHECK_SETTLED');
  assert.equal(r1.recoveryUnsettledBefore, true); assert.equal(r1.recoveryUnsettledAfter, false);

  // Recheck run-stop-2 while Host task discovery fails -> records attempted cleanup, stays unconfirmed, keeps admission blocked.
  behavior.taskListError = true;
  const r2Fail = await service.projectWorkerRecheck({ projectId, workerId: personA, runId: 'run-stop-2' }, recheckOptions);
  assert.equal(r2Fail.state, 'unknown'); assert.equal(r2Fail.code, 'RECHECK_UNCONFIRMED'); assert.equal(r2Fail.recoveryUnsettledAfter, true);
  behavior.taskListError = false;
  await assert.rejects(service.confirmProjectAdmission(projectId, refs, () => true), { code: 'PROJECT_HISTORY_UNCONFIRMED' });

  // Retry run-stop-2 -> confirms all 4 Host resource domains clean and settles.
  const r2 = await service.projectWorkerRecheck({ projectId, workerId: personA, runId: 'run-stop-2' }, recheckOptions);
  assert.equal(r2.state, 'settled'); assert.equal(r2.code, 'RECHECK_SETTLED');
  assert.equal(r2.recoveryUnsettledBefore, true); assert.equal(r2.recoveryUnsettledAfter, false);
  // run-stop-3 still has an unreconciled historical session -> admission stays blocked!
  await assert.rejects(service.confirmProjectAdmission(projectId, refs, () => true), { code: 'PROJECT_HISTORY_UNCONFIRMED' });

  // Recheck run-stop-3 (priorJournalSettled=true so recoveryUnsettledBefore=false, yet sessions.length>0).
  const r3 = await service.projectWorkerRecheck({ projectId, workerId: personB, runId: 'run-stop-3' }, recheckOptions);
  assert.equal(r3.state, 'settled'); assert.equal(r3.code, 'RECHECK_SETTLED');
  assert.equal(r3.recoveryUnsettledBefore, false); assert.equal(r3.recoveryUnsettledAfter, false);

  // Repeat recheck is a zero-mutation no-op.
  const beforeAgain = recheckCounts(f);
  for (const spec of runSpecs) {
    const again = await service.projectWorkerRecheck({ projectId, workerId: spec.workerId, runId: spec.runId }, recheckOptions);
    assert.equal(again.code, 'RECHECK_NOT_NEEDED'); assert.equal(again.initiated, false);
  }
  assert.deepEqual(recheckCounts(f), beforeAgain);
  assert.equal(f.calls.starts.length, 0); assert.equal(f.calls.taskCreate.length, 0);

  // All 4 stopped runs reconciled -> confirmProjectAdmission succeeds and new worker run starts cleanly!
  await service.confirmProjectAdmission(projectId, refs, () => true);
  const started = await startAdmittedResearcher(f, projectId, personA);
  assert.equal(started.state, 'queued'); assert.equal(f.calls.taskCreate.length, 1);

  // Historical journals remain byte-identical and old abort/schedule callbacks remain ignored.
  const handler = f.handlers.get('math-research-once');
  for (const spec of runSpecs) {
    assert.deepEqual(await handler.abort(spec.taskId), { status: 'ignored' });
    assert.deepEqual(await handler.run({ kind: 'schedule', input: { runId: spec.runId, nonce: 'old' } }), { status: 'ignored' });
    assert.equal((await store.read(`research/runs/${spec.runId}/run.json`)).toString(), journalBytes.get(`research/runs/${spec.runId}/run.json`));
  }
  await service.dispose();
  for (const [loc, bytes] of journalBytes) assert.equal((await store.read(loc)).toString(), bytes);
});

test('deferred recheck enforces exact identity, terminal/clean state, guard validity and creator auth through ProjectService', async t => {
  const f = await fixture(t);
  const { store, service } = f;
  const projectId = 'project-mayer-guard', workerId = personA;
  const owner = { sessionId: 'owner-stable-id', sessionPath: origin.sessionPath };
  const baseMeta = (runId, patch = {}) => ({
    ...researcherRecord(projectId, workerId, runId), mode: 'project-worker', projectId, runId, taskId: `task-${runId}`, owner,
    state: 'stopped', phase: 'stopped', endedAt: 100, finalizing: false, cleanupPending: false,
    abortOutcome: 'confirmed', indeterminate: false, cleanupErrors: [], submissions: [], verifiedFactIds: [],
    pendingMutations: [], scheduleIds: [], taskCreatePending: false, schedulePending: false,
    taskSettlementPending: false, taskTerminalExpected: 'failed', coreTaskId: null,
    coreTaskCreatePending: false, coreTaskSettlementPending: false, runtimeCleanupPending: false, runtimeCleanupError: null,
    sessions: [{ role: 'worker', sessionId: `s-${runId}`, sessionPath: `/host/${runId}.jsonl`, active: false, cleanupPending: false, sendPending: false, sendState: 'accepted', abortOutcome: 'not-requested', cwd: store.absolute(`context/projects/${projectId}/workers/${workerId}`) }],
    ...patch,
  });
  const writeRun = async (runId, content) => {
    await store.mkdir(`research/runs/${runId}`, true);
    await store.write(`research/runs/${runId}/run.json`, typeof content === 'string' ? content : JSON.stringify(content));
  };
  await writeRun('run-active', baseMeta('run-active', { state: 'running', phase: 'working', endedAt: null }));
  await writeRun('run-dirty', baseMeta('run-dirty', { cleanupPending: true }));
  await writeRun('run-wrong-worker', baseMeta('run-wrong-worker', { ...researcherRecord(projectId, personB, 'run-wrong-worker'), sessions: [] }));
  await writeRun('run-corrupt', '{broken');
  await writeRun('run-guard-flip', baseMeta('run-guard-flip'));

  const before = recheckCounts(f);
  await assert.rejects(service.projectWorkerRecheck({ projectId, workerId, runId: 'run-missing' }, recheckOptions), { code: 'RECHECK_RUN_NOT_LOADED' });
  await assert.rejects(service.projectWorkerRecheck({ projectId, workerId, runId: 'run-wrong-worker' }, recheckOptions), { code: 'RECHECK_RUN_MISMATCH' });
  await assert.rejects(service.projectWorkerRecheck({ projectId: 'project-other', workerId, runId: 'run-guard-flip' }, recheckOptions), { code: 'RECHECK_RUN_MISMATCH' });
  await assert.rejects(service.projectWorkerRecheck({ projectId, workerId, runId: 'run-active' }, recheckOptions), { code: 'RECHECK_RUN_ACTIVE' });
  await assert.rejects(service.projectWorkerRecheck({ projectId, workerId, runId: 'run-dirty' }, recheckOptions), { code: 'RECHECK_RUN_DIRTY' });
  await assert.rejects(service.projectWorkerRecheck({ projectId, workerId, runId: 'run-corrupt' }, recheckOptions), { code: 'RECOVERY_RECORD_INVALID' });
  let calls = 0;
  await assert.rejects(service.projectWorkerRecheck({ projectId, workerId, runId: 'run-guard-flip' }, { guard: () => ++calls === 1 }), { code: 'RECHECK_GUARD_INVALID' });
  assert.deepEqual(recheckCounts(f), before);

  const { pf, p, person } = await researcherProject(t);
  const rrun = 'run-e2e-stopped';
  const g = await fixture(t, { realContexts: true }, pf.dataDir);
  const loc = `research/runs/${rrun}/run.json`;
  const runMeta = {
    ...baseMeta(rrun, { projectId: p.projectId, ...researcherRecord(p.projectId, person, rrun), owner: { sessionId: 'creator-stable', sessionPath: projectOrigin.sessionPath } }),
    sessions: [{ role: 'worker', agentId: 'saved-worker', kind: `math-research:${rrun}:1`, sessionId: 'sess-e2e', sessionPath: '/host/e2e.jsonl', active: false, cleanupPending: false,
      sendPending: false, sendState: 'accepted', abortOutcome: 'not-requested', cwd: g.store.absolute(`context/projects/${p.projectId}/workers/${person}`) }],
  };
  await g.store.mkdir(`research/runs/${rrun}`, true);
  await g.store.write(loc, JSON.stringify(runMeta));
  await g.store.write(`context/projects/${p.projectId}/workers/${person}/run-ref.json`,
    JSON.stringify({ schemaVersion: 1, projectId: p.projectId, workerId: person, runId: rrun }), true);
  g.tasks.set(runMeta.taskId, { taskId: runMeta.taskId, pluginId: 'hana-math', scope: 'session', delivery: 'next-step', status: 'failed',
    parentSessionId: 'creator-stable', parentSessionPath: projectOrigin.sessionPath, metadata: { researchRunId: rrun } });
  g.hostSessions.set('sess-e2e', { sessionId: 'sess-e2e', path: '/host/e2e.jsonl', agentId: 'saved-worker', kind: `math-research:${rrun}:1`, ownerPluginId: 'hana-math',
    namespace: 'app', visibility: 'plugin_private', lifecycle: 'active', active: false, cwd: runMeta.sessions[0].cwd });
  // Simulate restart: bind the historical run in project.json and open a fresh ProjectService.
  const projectFile = `research/projects/${p.projectId}/project.json`;
  const record = await g.store.readJson(projectFile);
  record.researchers = [stoppedResearcher(person, rrun)];
  await g.store.write(projectFile, JSON.stringify(record), true);
  const literature = { async search() { return { results: [] }; } };
  const createCore = () => ({ async call() { return { ok: true }; }, async dispose() { return { confirmed: true }; } });
  const restarted = await createProjectService(pf.sdk, {
    contexts: pf.contexts, profiles: pf.profiles, research: g.service, createCore, literature,
  });
  t.after(() => restarted.dispose());

  // An App-owned Worker is not an external operator. Missing turn evidence
  // still blocks admission until the operator explicitly repairs this run.
  const admission = () => g.service.confirmProjectAdmission(p.projectId, [{ workerId: person, runId: rrun }], () => true);
  await assert.rejects(admission(), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  const target = { projectId: p.projectId, researcher: 'Iris', runId: rrun };
  const workerSession = g.hostSessions.get('sess-e2e');
  pf.host.set(workerSession.path, workerSession);
  await assert.rejects(restarted.recheck(target, { callToken: 'worker-token', sessionPath: workerSession.path }), { code: 'PROJECT_OWNER_DENIED' });
  await assert.rejects(restarted.recheck(target, p.context), { code: 'PROJECT_OWNER_DENIED' });
  await assert.rejects(restarted.recheck({ ...target, researcher: 'Other' }, projectOrigin), { code: 'PROJECT_WORKER_MISMATCH' });
  const settled = await restarted.recheck(target, projectOrigin);
  assert.equal(settled.state, 'settled'); assert.equal(settled.code, 'RECHECK_SETTLED');
  await admission();
  await g.service.dispose();
});

test('researchRound preserves sdkError and sessionOperation diagnostics on unrecovered session failures', async (t) => {
  const sdkError = { code: 'APP_HOST_ERROR', operation: 'session:set-active-tools', kind: 'host', capability: null };
  const projectId = 'round-sdk-error-diag';
  const f = await fixture(t, {
    realContexts: true, privateWorker: true,
    onSessionStop: (state) => { state.errors = [{ operation: 'operation', code: 'APP_HOST_ERROR', sdkError }]; },
    turn: async () => 'opaque completed turn',
  });
  await f.prepareWorker(projectId, personA);
  const job = await queueResearcher(f, projectId, personA, { maxRounds: 2, roundTimeoutSeconds: 10, roundDelaySeconds: 0 });
  await f.dispatch();
  const status = await waitResearcher(f, projectId, job.runId);
  assert.equal(status.state, 'failed');
  assert.equal(status.error.code, 'APP_HOST_ERROR');
  assert.deepEqual(status.error.sdkError, sdkError);
  assert.equal(status.error.sessionOperation, 'operation');
});

test('late schedule acknowledgement is cleaned and duplicate dispatcher cannot replay', async (t) => {
  const gate = deferred(), summarized = deferred(); const f = await fixture(t, { autoDispatch: true, scheduleGate: gate, onSummary: () => summarized.resolve() });
  const pending = f.service.run({ problem: 'fixture' }, origin); pending.catch(() => {}); await f.taskCreated.promise;
  // Model work may finish before schedule RPC acknowledges; cleanup waits for the receipt.
  await summarized.promise; gate.resolve(); const run = await pending; await f.wait(run.runId);
  assert.ok(f.calls.unschedule.length >= 1); assert.equal((await f.dispatch()).status, 'ignored');
  assert.equal(f.calls.starts.filter((s) => s.role === 'verifier').length, 1);
  await f.service.stop(run.runId, origin);
});

test('a verifier can safely retry a report without replacing it with a conflicting verdict', async t => {
  const f = await fixture(t, {
    turn: async ({ input, invoke, workerIndex }) => {
      if (input.planning) return 'fixture';
      else if (input.role === 'worker' && workerIndex === 1) await invoke('fact_submit', candidate);
      else if (input.role === 'verifier') {
        await assert.rejects(invoke('math_verification_report', { ...GOOD, repair_hints: 'must be empty when correct' }), { code: 'REPORT_CONTRADICTION' });
        const invalid = structuredClone(BAD);
        invalid.verification_report.critical_errors[0].reason = 'timeout';
        await assert.rejects(invoke('math_verification_report', invalid), { code: 'INVALID_REPORT' });
        assert.deepEqual(await invoke('math_verification_report', GOOD), { written: true });
        assert.deepEqual(await invoke('math_verification_report', GOOD), { written: true });
        await assert.rejects(invoke('math_verification_report', BAD), { code: 'REPORT_CONFLICT' });
        return 'Report submitted.';
      }
      return 'done';
    },
  });
  const run = await f.service.run({ problem: 'fixture' }, origin); await f.dispatch();
  const status = await f.wait(run.runId);
  assert.equal(status.state, 'finished');
  assert.deepEqual(f.calls.core.find(c => c.operation === 'fact_submit').verification.report, GOOD);
  assert.equal(f.calls.core.filter(c => c.operation === 'fact_submit').length, 1);
});

async function boundedSettlement(f, runId, action) {
  await f.finished;
  const status = await f.waitIdle(runId);
  const settlements = f.calls.lifecycle.filter(event => /^(complete|fail|cancel):/.test(event));
  assert.deepEqual(settlements.sort(), [`${action}:${status.coreTaskId}`, `${action}:${status.taskId}`].sort());
  return status;
}

test('the summary uses the actual assignment and only facts registered by this run', async t => {
  const assignment = 'Actual task {{runFactIdsOrNone}}.\nUse the retained assumptions.';
  const unverified = 'c'.repeat(16);
  const summary = 'Only the independently checked statement is established.';
  const mainReplies = [assignment, summary];
  const f = await fixture(t, {
    prepareReply: { candidateDigest: 'b'.repeat(64), predecessorDigests: {}, precheck: { passed: true, status: null, detail: null } },
    turn: async ({ input, invoke, workerIndex }) => {
      if (input.role === 'main') return mainReplies.shift();
      if (input.role === 'verifier') {
        await invoke('math_verification_report', GOOD);
        return 'Report submitted.';
      }
      if (workerIndex === 1) {
        await assert.rejects(invoke('math_verification_report', GOOD), { code: 'ROLE_DENIED' });
        assert.equal((await invoke('fact_submit', candidate)).pending, true);
        await assert.rejects(invoke('fact_submit', candidate), { code: 'SUBMISSION_ALREADY_PENDING' });
      }
      return 'Claimed Fact: ' + unverified;
    },
  });
  const { runId } = await f.service.run({ problem: 'bounded summary fixture', workerTask: 'unused hint' }, origin);
  await f.dispatch();
  const status = await boundedSettlement(f, runId, 'complete');
  assert.equal(status.state, 'finished', JSON.stringify(status.error));
  assert.deepEqual(status.verifiedFactIds, [fid]);
  const { prompt } = f.calls.starts.at(-1);
  assert.ok(prompt.includes(assignment));
  assert.ok(prompt.includes(fid));
  assert.ok(!prompt.includes('unused hint') && !prompt.includes(unverified));
  assert.equal((await f.store.read(status.summaryFile)).toString(), summary);
});

for (const fault of ['stop', 'deadline']) test(`bounded Worker ${fault} prevents further turns and summary, settling each task once`, async t => {
  const f = await fixture(t, { turn: async ({ input }) => {
    if (input.role === 'worker') {
      if (fault === 'stop') await f.service.stop(runId, origin);
      else {
        const expired = Date.now() + 120000;
        t.mock.method(Date, 'now', () => expired);
      }
    }
    return 'actual task';
  } });
  const { runId } = await f.service.run({ problem: 'time and stop control', timeoutSeconds: 60 }, origin);
  await f.dispatch();
  const status = await boundedSettlement(f, runId, fault === 'stop' ? 'cancel' : 'fail');
  assert.deepEqual(f.calls.starts.map(s => s.role), ['main', 'worker']);
  assert.equal(status.summaryFile, null);
  assert.equal(status.state, fault === 'stop' ? 'stopped' : 'failed');
  if (fault === 'deadline') assert.equal(status.error.code, 'DEADLINE_EXCEEDED');
});

test('bounded summary with no registered Facts cannot turn a Core cleanup failure into success', async t => {
  const f = await fixture(t, { coreDisposeError: true, turn: () => 'fixture' });
  const { runId } = await f.service.run({ problem: 'cleanup after summary' }, origin);
  await f.dispatch();
  const status = await boundedSettlement(f, runId, 'fail');
  assert.equal(f.tasks.get(status.taskId).status, 'failed');
  assert.equal(f.tasks.get(status.coreTaskId).status, 'failed');
  assert.equal(status.cleanupPending, true);
});
