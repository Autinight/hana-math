// Software-only Host/worker/Core fixtures. No real model, network or private data.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { approveCoverage } from './proof-core-fixture.mjs';
import { fixtureFactPage } from '../fact-page-fixture.mjs';
import { createContextService } from '../../packages/hana-math/context-service.mjs';
import { createProjectService } from '../../packages/hana-math/project-service.mjs';
import { assertWorkerAdmission, check } from '../../packages/hana-math/research/primitives.mjs';
import { runSettlementState } from '../../packages/hana-math/worker-stop-reconciliation.mjs';
import { objectiveEvent, objectiveToolNames } from '../../packages/hana-math/objective-tools.mjs';
import { REFINER_APP_TOOLS } from '../../packages/hana-math/refiner-session.mjs';

const teamNames = objectiveToolNames('main');
const availableAppTools = [...new Set([...teamNames, ...REFINER_APP_TOOLS])];
export const APP = 'hana-math';
export const defer = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
export const origin = { callToken: 'opaque-origin-token', sessionPath: '/fixture/creator.jsonl' };

export async function initialCollaboration(f, projectId) {
  const dir = path.join(f.dataDir, 'research/projects', projectId, 'objectives');
  const files = (await fs.readdir(dir)).filter(name => name.endsWith('.json'));
  assert.equal(files.length, 1);
  const objectiveId = files[0].slice(0, -5);
  assert.match(objectiveId, /^obj-[a-f0-9-]+$/);
  return { projectNotes: '', objectives: [{ objectiveId, title: 'Free Exploration', statement: objectiveEvent('freeExploration'),
    leader: null, members: [], notes: '', memory: [] }] };
}

export async function fixture(t, behavior = {}) {
  const multiWorker = behavior.multiWorker === true;
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-project-service-')));
  const tasks = new Map(), schedules = new Map(), handlers = new Map(), host = new Map(), selections = new Map(), completions = new Map(), configuredModels = new Map();
  const calls = { tasks: [], schedules: [], unschedules: [], sessions: [], sends: [], starts: [], stops: [], core: [], factories: [], literature: [], gets: [], lists: [], contexts: [] };
  const diskProjection = row => { const projected = structuredClone(row); projected.modelId = null; delete projected.modelProvider; return projected; };
  const agents = [
    { id: 'saved-main', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
      plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
    { id: 'saved-refiner', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
      plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'refiner' } },
  ];
  const creator = { sessionId: 'creator-stable', path: origin.sessionPath, agentId: 'ordinary-user-agent', namespace: behavior.creatorNamespace ?? 'home', visibility: 'public', ownerPluginId: null, lifecycle: 'active' };
  host.set(origin.sessionPath, creator);
  // Only registered synthetic assistants exist. A caller cannot supply its own Host evidence.
  for (const [name, sessionId] of Object.entries({
    assistant: 'assistant', 'assistant-b': 'assistant-b-session', 'assistant-c': 'assistant-c-session', 'assistant-b-ref': 'assistant-b-ref-session',
    other: 'other', 'other-assistant': 'other-assistant', 'different-creator': 'different-creator',
    operator: 'operator', 'other-operator': 'other-operator', external: 'external',
  })) {
    const sessionPath = `/fixture/${name}.jsonl`;
    host.set(sessionPath, { ...creator, path: sessionPath, sessionId, namespace: 'home' });
  }
  const profiles = {
    getRoleModel: async role => {
      assert.ok(role === 'main' || role === 'refiner', `unexpected role ${role}`);
      const agentId = role === 'refiner' ? 'saved-refiner' : 'saved-main';
      return { role, source: 'saved-role', instanceState: 'active', agentId, model: { provider: 'fixture-provider', id: 'fixture-model' } };
    },
    ensureRefinerProfile: async () => ({
      role: 'refiner', source: 'saved-role', instanceState: 'active', agentId: 'saved-refiner', model: { provider: 'fixture-provider', id: 'fixture-model' },
    }),
    getRoleToolStatus: async (role, options) => {
      assert.ok(role === 'main' || role === 'refiner', `unexpected role ${role}`);
      if (role === 'main') {
        assert.deepEqual(options, { additionalAppTools: teamNames });
        return { role, agentId: 'saved-main', resolvedMode: 'full', appEnabled: true, disabledTools: [] };
      }
      return { role, agentId: 'saved-refiner', resolvedMode: 'full', appEnabled: true, disabledTools: [] };
    },
  };
  const sdk = { dataDir,
    bus: { async subscribe(listener, options) {
      assert.ok(host.has(options.sessionPath));
      assert.deepEqual(options.types, ['agent_start', 'agent_end', 'turn_end']);
      return Object.assign(() => {}, { ready: Promise.resolve() });
    } },
    agents: { list: async () => ({ agents: structuredClone(agents) }) },
    models: { listAvailable: async () => ({ models: [{ provider: 'fixture-provider', id: 'fixture-model' }] }) },
    tools: { list: async ({ scope }) => {
      assert.equal(scope, 'own'); return availableAppTools.map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
    } },
    sessions: {
      async get(input) {
        calls.gets.push(structuredClone(input));
        const { scope = 'own', sessionId, sessionPath } = input;
        if (scope === 'all') {
          assert.deepEqual(input, { scope: 'all', sessionPath });
          assert.ok(sessionPath);
          const row = host.get(sessionPath);
          return { session: row ? diskProjection(row) : null };
        }
        assert.equal(scope, 'own');
        const value = sessionPath ? host.get(sessionPath) : [...host.values()].find(s => s.sessionId === sessionId);
        if (value?.ownerPluginId !== APP) throw Object.assign(new Error('own access cannot read external sessions'), { code: 'SESSION_ACCESS_DENIED' });
        return { session: diskProjection(value) };
      },
      async context(input) {
        assert.deepEqual(Object.keys(input), ['sessionId']); calls.contexts.push(structuredClone(input));
        const row = [...host.values()].find(value => value.sessionId === input.sessionId);
        if (row?.ownerPluginId !== APP || !configuredModels.has(input.sessionId)) throw Object.assign(new Error('unknown or external configuration'), { code: 'SESSION_ACCESS_DENIED' });
        if (behavior.contextError) throw Object.assign(new Error('opaque private context failure'), { code: 'HOST_CONTEXT_FAILED' });
        return { sessionId: input.sessionId, model: structuredClone(configuredModels.get(input.sessionId)),
          ...(behavior.recoveryIdle ? { isStreaming: false, isCompacting: false, pendingMessageCount: 0 } : {}) };
      },
      async list(input) {
        calls.lists.push(input); assert.equal(input.scope, 'own'); assert.equal(input.lifecycle, 'all'); assert.equal(input.ownerPluginId, APP);
        assert.ok(input.agentId, 'session inventory requires an agent filter');
        if (behavior.ownListError) throw behavior.ownListError;
        return { sessions: [...host.values()].filter(s => s.ownerPluginId === APP && s.agentId === input.agentId).map(diskProjection) };
      },
      async create(input) {
        calls.sessions.push(input); assert.ok(input.agentId === 'saved-main' || input.agentId === 'saved-refiner'); assert.equal(input.namespace, 'home'); assert.equal(input.memoryEnabled, false);
        if (behavior.createError) throw Object.assign(new Error('opaque create uncertainty'), { code: 'HOST_CREATE_UNKNOWN' });
        const prefix = input.agentId === 'saved-refiner' ? 'refiner' : 'main';
        const sessionId = `${prefix}-${calls.sessions.length}`, sessionPath = `/fixture/${sessionId}.jsonl`;
        const row = { sessionId, path: sessionPath, agentId: input.agentId, cwd: input.cwd, namespace: 'home', visibility: 'public', ownerPluginId: APP,
          kind: input.kind, lifecycle: 'active', modelId: null };
        host.set(sessionPath, row); configuredModels.set(sessionId, structuredClone(input.model));
        return { ok: true, ...structuredClone(row), sessionPath, modelId: input.model.id, modelProvider: input.model.provider };
      },
      async setActiveTools({ sessionId, toolNames }) {
        assert.ok([...host.values()].some(s => s.sessionId === sessionId && s.ownerPluginId === APP));
        const available = new Set(['web_search', 'web_fetch', 'wait_for_tasks', 'task', 'current_status', ...availableAppTools]);
        if (behavior.missingNative) available.delete(behavior.missingNative);
        if (new Set(toolNames).size !== toolNames.length || toolNames.some(name => !available.has(name))) {
          const missing = toolNames.filter(name => !available.has(name));
          throw Object.assign(new Error(`setSessionActiveTools: requested tools are unavailable for this session: ${missing.join(', ')}`),
            { code: 'APP_HOST_ERROR', operation: 'session:set-active-tools' });
        }
        const resolved = toolNames.map(name => behavior.toolAliases?.get(name) ?? name);
        selections.set(sessionId, resolved); return { sessionId, toolNames: [...resolved], effective: 'current', pendingToolNames: null };
      },
      async getToolSelection({ sessionId }) { if (behavior.toolSelectionError) throw Object.assign(new Error('private fixture text must not reach task display'), { code: 'HOST_TOOL_SELECTION_FAILED' });
        return behavior.goalToolsPending ? { sessionId, toolNames: [], effective: 'next-turn', pendingToolNames: selections.get(sessionId) }
          : { sessionId, toolNames: selections.get(sessionId), effective: 'current', pendingToolNames: null }; },
      async send(input) { calls.sends.push(input); if (behavior.sendError) throw Object.assign(new Error('opaque send uncertainty'), { code: 'HOST_SEND_UNKNOWN' });
        const row = [...host.values()].find(s => s.sessionId === input.sessionId); return { accepted: true, sessionId: row.sessionId, sessionPath: row.path }; },
      abort() { assert.fail('visible main must not be aborted'); }, delete() { assert.fail('visible main must not be deleted'); },
      subscribe() { assert.fail('main conversation must not be monitored'); },
    },
    tasks: {
      async registerHandler(key, value) { handlers.set(key, value); const dispose = Object.assign(() => handlers.delete(key), { ready: Promise.resolve() });
        if (behavior.disposeHandler) dispose.disposeAsync = async () => { await behavior.disposeHandler(key); dispose(); }; return dispose; },
      async create(input) {
        calls.tasks.push(input); assert.ok(!Object.hasOwn(input, 'parentSessionId')); assert.ok(!Object.hasOwn(input, 'parentSessionPath'));
        const parent = input.callToken === origin.callToken ? { sessionId: 'creator-stable', path: origin.sessionPath }
          : [...host.values()].find(s => input.callToken === 'opaque-main-token-' + s.sessionId);
        if (input.scope === 'session') assert.ok(parent);
        else { assert.equal(input.scope, 'app'); assert.equal(input.delivery, 'none'); assert.equal(input.callToken, undefined); }
        const taskId = `task-${calls.tasks.length}`, row = { ...input, taskId, pluginId: APP, status: 'pending',
          parentSessionId: parent?.sessionId ?? null, parentSessionPath: parent?.path ?? null };
        if (input.scope === 'app') {
          delete row.externalId;
          row.metadata = { ...input.metadata, externalId: input.externalId };
          row.handlerKey = input.handlerKey ?? null;
          row.retryable = typeof input.handlerKey === 'string' && Object.hasOwn(input, 'input');
        }
        tasks.set(taskId, row); return structuredClone(row);
      },
      async get(id) { return structuredClone(tasks.get(id)); },
      ...(multiWorker ? { async getDelivery() { return { state: 'published', delivered: false }; } } : {}),
      async schedule(input) {
        calls.schedules.push(input);
        if (behavior.scheduleError && input.handlerKey === 'math-project-main-control') throw Object.assign(new Error('opaque schedule failure'), { code: 'HOST_SCHEDULE_FAILED' });
        const scheduleId = `schedule-${calls.schedules.length}`, row = { ...input, enabled: true, intervalMs: input.intervalMs ?? null, scheduleId, pluginId: APP }; schedules.set(scheduleId, row);
        behavior.onSchedule?.(row);
        if (behavior.autoDispatch && input.handlerKey === 'math-project-setup') await handlers.get(input.handlerKey).run({ kind: 'schedule', ...(behavior.handlerWithoutScheduleId ? {} : { scheduleId }), input: input.payload });
        if (behavior.scheduleReceiptGate) await behavior.scheduleReceiptGate.promise;
        return structuredClone(row); },
      async getSchedule(id) { return structuredClone(schedules.get(id) ?? null); },
      async unschedule(id) {
        calls.unschedules.push(id); behavior.onUnschedule?.(id);
        if (behavior.unscheduleGate) await behavior.unscheduleGate.promise;
        if (behavior.unscheduleError || !schedules.has(id)) throw Object.assign(new Error('Host schedule deletion failed or schedule not found'), { code: 'APP_HOST_ERROR' });
        schedules.delete(id); return { ok: true };
      },
      async complete(id, result) { const row = tasks.get(id); row.status = row.scope === 'session' && behavior.completeUnconfirmed ? 'pending' : 'completed'; row.result = result; if (row.scope === 'session') completions.get(row.metadata.projectId)?.resolve(); return structuredClone(row); },
      async cancel(id, reason) { const row = tasks.get(id); row.status = 'canceled'; row.reason = String(reason ?? ''); return structuredClone(row); },
      async fail(id, error) { const row = tasks.get(id); row.status = 'failed'; if (row.scope === 'session') assert.equal(typeof error, 'string'); row.error = String(error); if (row.scope === 'session') completions.get(row.metadata.projectId)?.resolve(); return structuredClone(row); },
    },
  };
  const contexts = createContextService(sdk), jobs = new Map(), contextWrites = new Set();
  for (const name of ['prepare', 'prepareProjectWorkspace']) {
    const prepare = contexts[name];
    contexts[name] = (...args) => {
      const write = prepare(...args);
      contextWrites.add(write);
      write.finally(() => contextWrites.delete(write)).catch(() => {});
      return write;
    };
  }
  const statusOf = (projectId, runId) => { const value = jobs.get(runId); assert.equal(value.projectId, projectId); return structuredClone(value); };
  const declined = new WeakSet();
  // Jobs survive reopen; only this instance's own runs can still be live at admission.
  let startedHere;
  function workerJob(projectId, { workerId, runId }) {
    const job = jobs.get(runId);
    check(job, 'RUN_NOT_FOUND');
    check(job.mode === 'project-worker' && job.projectId === projectId && job.workerId === workerId && job.runId === runId,
      'PROJECT_WORKER_MISMATCH');
    return job;
  }
  const research = {
    verifyGoalCoverage: approveCoverage,
    async prepareProjectWorkerHistory(identity, guard) {
      check(typeof guard === 'function', 'INVALID_INPUT');
      assertWorkerAdmission(guard);
      workerJob(identity.projectId, identity);
    },
    async prepareProjectHistory(projectId, expected, guard, { fresh = false, verifyTerminal = false } = {}) {
      check(typeof guard === 'function', 'INVALID_INPUT');
      assertWorkerAdmission(guard);
      // Successor projects have no setup task. Only the referenced jobs establish their run history.
      check(Array.isArray(expected), 'PROJECT_HISTORY_UNCONFIRMED');
      const scope = expected.map(ref => workerJob(projectId, ref));
      check(new Set(scope).size === scope.length && scope.length === [...jobs.values()].filter(job => job.projectId === projectId).length,
        'PROJECT_HISTORY_UNCONFIRMED');
      const prior = scope.filter(job => !startedHere.has(job));
      check(!fresh || !prior.length, 'PROJECT_HISTORY_UNCONFIRMED');
      if (verifyTerminal) return prior.every(job => runSettlementState(research.projectWorkerDiagnostic(projectId, job.runId)) === 'settled');
    },
    async confirmProjectAdmission(projectId, expected, guard, options) {
      const ready = await research.prepareProjectHistory(projectId, expected, guard, { ...options, verifyTerminal: true });
      assertWorkerAdmission(guard);
      check(ready === true, 'PROJECT_HISTORY_UNCONFIRMED');
    },
    isWorkerAdmissionRejection: error => declined.has(error),
    async prepareResearcher({ profile, projectId, assertAdmission }) {
      assertAdmission();
      if (behavior.prepareResearcher) await behavior.prepareResearcher({ profile, projectId });
      return { model: profile.model, agentId: 'fixture-researcher' };
    },
    async steerProjectWorker(input, options) {
      options.assertCurrent(); calls.guidance ??= []; calls.guidance.push(input);
      return { state: input.reassign ? 'pending' : 'accepted' };
    },
    async startWorkerRun(input, ctx, options) {
      calls.starts.push({ input: structuredClone(input), context: ctx });
      assert.equal(typeof options.assertAdmission, 'function');
      const file = path.join(dataDir, 'research/projects', input.projectId, 'project.json');
      const meta = JSON.parse(await fs.readFile(file));
      const worker = meta.researchers.find(w => w.workerId === input.workerId);
      assert.equal(worker.start.state, 'pending');
      behavior.onAdmission?.();
      if (behavior.admissionGate) await behavior.admissionGate.promise;
      options.assertDispatch?.();
      if (behavior.checkLateAdmission) options.assertAdmission();
      if (behavior.admissionError) {
        const error = Object.assign(new Error('opaque pre-admission refusal'), { code: behavior.admissionError });
        declined.add(error);
        throw error;
      }
      const runId = options.privateAssignment?.attempt ?? `run-${calls.starts.length}`, row = { ...input, runId, mode: 'project-worker', state: 'running', coordinatorActive: true,
        ...(options.privateAssignment && { researcher: options.privateAssignment.romanName }),
        ...(options.privateAssignment?.objectiveId && { objectiveRecoveryPending: false }),
        pendingMutations: [], cleanupPending: false, runtimeCleanupPending: false, indeterminate: false, finalizing: false, coreTaskCreatePending: false, coreTaskSettlementPending: false,
        resourceBlocked: false, taskCreatePending: false, taskSettlementPending: false, schedulePending: false, recoveryUnsettled: false, theoremEstablished: false };
      jobs.set(runId, row);
      startedHere.add(row);
      behavior.onStart?.(runId);
      if (behavior.startGate) await behavior.startGate.promise;
      if (behavior.startError) throw Object.assign(new Error('opaque start uncertainty'), { code: behavior.startErrorCode ?? 'START_UNKNOWN', ...(behavior.knownRun ? { runId } : {}) });
      return structuredClone(row);
    },
    async projectWorkerStatus(projectId, runId) { return statusOf(projectId, runId); },
    projectWorkerDiagnostic(projectId, runId) {
      const value = statusOf(projectId, runId);
      assert.equal(value.runId, runId); assert.equal(value.mode, 'project-worker');
      const count = Array.isArray(value.pendingMutations) ? value.pendingMutations.length : 'unknown';
      return { ...value, pendingMutationCount: Object.hasOwn(value, 'pendingMutationCount') ? value.pendingMutationCount : count,
        unsettledMutation: Object.hasOwn(value, 'unsettledMutation') ? value.unsettledMutation : count === 'unknown' ? 'unknown' : count > 0,
        recoveryWarnings: (value.recoveryWarnings ?? []).filter(warning => warning.runId === runId)
          .map(warning => ({ runId, error: { code: warning.error.code } })) };
    },
    async readProjectWorkerDiagnostic(projectId, runId) {
      return research.projectWorkerDiagnostic(projectId, runId);
    },
    async projectWorkerReconcile({ projectId, targets, mode, cleanupOnly }, { guard }) {
      guard();
      assert.equal(mode, 'apply'); assert.equal(cleanupOnly, true);
      return { runs: targets.map(({ workerId, runId }) => {
        const view = research.projectWorkerDiagnostic(projectId, runId);
        assert.equal(view.workerId, workerId);
        const settled = runSettlementState(view) === 'settled';
        return { workerId, runId, view, settled, status: settled ? 'already-settled' : 'blocked', persisted: false };
      }) };
    },
    async projectWorkerRecheck(identity, { guard }) {
      calls.rechecks ??= []; calls.rechecks.push(structuredClone(identity)); guard();
      if (behavior.recheckHook) await behavior.recheckHook(identity);
      guard();
      return { ...identity, state: 'unknown', code: 'RECHECK_NOT_NEEDED', recoveryUnsettledBefore: false, recoveryUnsettledAfter: false,
        initiated: false, joined: false, recheckPending: false, mutationAttempts: { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 } };
    },
    async projectVerificationReads(identity, options) {
      calls.readAudits ??= []; calls.readAudits.push(structuredClone(identity));
      await options.recheck(); if (behavior.auditHook) await behavior.auditHook(identity); await options.recheck();
      return { schemaVersion: 1, action: 'verification_reads', coverage: 'not-needed', ...identity };
    },
    async stopProjectWorker(projectId, runId, options) {
      calls.stops.push({ projectId, runId, options: structuredClone(options) }); const row = jobs.get(runId); assert.equal(row.projectId, projectId);
      // Software projection fixture only: not evidence of the research runtime's round-boundary implementation.
      if (behavior.roundBoundaryStop && row.workerPolicy && !options.force) { row.stopRequested = true; return statusOf(projectId, runId); }
      if (multiWorker && !options.force && behavior.stopIgnores?.has(row.workerId)) return statusOf(projectId, runId);
      row.state = 'stopped'; row.coordinatorActive = false; return statusOf(projectId, runId);
    },
  };
  const createCore = options => {
    calls.factories.push(options); assert.equal(tasks.get(options.taskId).scope, 'app');
    if (behavior.createCore) return behavior.createCore(options);
    return { async call(binding, operation, args) {
      calls.core.push({ binding, operation, args }); assert.equal(binding.role, 'main'); assert.ok(['saved-main', 'paper-studio-reader'].includes(binding.author));
      if (behavior.coreCall) {
        const value = await behavior.coreCall(binding, operation, args, dataDir);
        // Adapt row-only software behaviors to the new facade wire contract.
        // Explicit coreReply remains raw for malformed-receipt tests.
        return operation === 'fact_list_page' && Array.isArray(value?.facts) && !Object.hasOwn(value, 'page')
          ? fixtureFactPage(value.facts, args, binding.projectId) : value;
      }
      if (behavior.coreUncertain) throw Object.assign(new Error('opaque mutation uncertainty'), { code: 'OPAQUE_MUTATION_FAILED', indeterminate: true, cleanup: { confirmed: true } });
      if (Object.hasOwn(behavior, 'coreReply')) return structuredClone(behavior.coreReply);
      if (operation === 'fact_list_page') return fixtureFactPage([{ fact_id: 'a'.repeat(16), predecessors: [] }], args, binding.projectId);
      if (operation === 'fact_get') return { fact_id: args.fact_id, markdown: 'opaque canonical full fixture', predecessors: [] };
      return { opaque: operation, accepted: true };
    }, async dispose() { return { confirmed: true }; } };
  };
  const literature = { async search(...args) { calls.literature.push(args); return { query: args[0], results: [] }; } };
  let service;
  async function open() {
    startedHere = new WeakSet();
    service = await createProjectService(sdk, { directorAccess: behavior.directorAccess, contexts, profiles, research, createCore, literature,
      // Timing tests are written against short deterministic budgets; production defaults are longer.
      timeouts: behavior.timeouts ?? { controlMs: 10000, coreQueueWaitMs: 10000 },
      ...(multiWorker && behavior.summaryWriter ? { summaryWriter: behavior.summaryWriter } : {}),
      ...(behavior.onSuccessionPhase ? { onSuccessionPhase: behavior.onSuccessionPhase } : {}) });
    return service;
  }
  await open();
  t.after(async () => {
    await service.dispose();
    // A setup deadline settles the task, not the underlying filesystem writer.
    while (contextWrites.size) await Promise.allSettled([...contextWrites]);
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function create(input = { problem: '  opaque 用户输入\r\n', operatorProfile: 'opaque 操作者\t' }) {
    if (input.startGoal === undefined && input.researchers === undefined) input = { ...input, startGoal: false };
    const queued = await service.create(input, origin); assert.equal(queued.state, 'queued');
    const done = defer(); completions.set(queued.projectId, done);
    const schedule = [...schedules.values()].find(s => s.payload.projectId === queued.projectId);
    assert.equal((await handlers.get(schedule.handlerKey).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: schedule.payload })).status, 'started');
    await done.promise;
    const status = await service.status(queued.projectId, origin);
    const file = path.join(dataDir, 'research/projects', queued.projectId, 'project.json');
    const saved = await t.waitFor(async () => {
      const record = JSON.parse(await fs.readFile(file));
      assert.equal(record.taskSettlement, behavior.completeUnconfirmed ? 'unknown' : 'confirmed');
      return record;
    }, { interval: 1 });
    const { main } = saved;
    const context = main?.sessionPath ? { callToken: 'opaque-main-token-' + main.sessionId, sessionPath: main.sessionPath } : null;
    return { queued, status, main, context, projectId: queued.projectId };
  }
  async function finishCoverage(pending) {
    assert.equal(pending.status, 'verifying_coverage');
    const task = await t.waitFor(() => {
      const row = tasks.get(pending.coverageTaskId);
      assert.ok(['completed', 'failed'].includes(row.status));
      return row;
    }, { interval: 2 });
    assert.equal(task.status, 'completed', task.error);
    return task.result;
  }
  return { get service() { return service; }, open, create, finishCoverage, contexts, profiles, sdk, host, agents, tasks, schedules, handlers, calls, jobs, completions, dataDir, behavior, research };
}
