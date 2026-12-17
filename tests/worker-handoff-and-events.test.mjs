import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';
import { formatToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';

const APP = 'hana-math';
const FID_1 = '1111111111111111';
const FID_2 = '2222222222222222';
const PROJECT = 'project-handoff-01';
const originCtx = { sessionPath: '/fixture/creator.jsonl', messageId: null, messageText: null, callToken: 'tok-creator' };
const mainCtx = { sessionPath: '/fixture/main.jsonl', messageId: null, messageText: null, callToken: 'tok-main' };

function memoryStore() {
  const files = new Map();
  return {
    files,
    async mkdir() {},
    async list(dir) {
      const prefix = `${dir}/`;
      return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
    },
    async write(rel, content) { files.set(rel, String(content)); },
    async readJson(rel) {
      if (!files.has(rel)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return JSON.parse(files.get(rel));
    },
  };
}

function fakeClock(start = 1_700_000_000_000) {
  let current = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => current,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, runAt: current + Math.max(0, ms) });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    async advance(ms) {
      const target = current + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.runAt <= target).sort((a, b) => a[1].runAt - b[1].runAt);
        if (!due.length) break;
        const [id, entry] = due[0];
        timers.delete(id);
        current = Math.max(current, entry.runAt);
        entry.fn();
        await new Promise(r => setImmediate(r));
      }
      current = target;
      await new Promise(r => setImmediate(r));
    },
    pendingCount: () => timers.size,
  };
}

test('math_project_main exposes six worker controls and queries plus four Horizons actions and blocks creator-only actions at validation', async () => {
  const tools = new Map();
  const calls = [];
  const sdk = {
    dataDir: '/fixture/data',
    tools: {
      async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); },
    },
  };
  const noop = async () => ({});
  const researchStub = { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop };
  const projects = {
    create: noop, list: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: async (ctx) => ctx.sessionPath === mainCtx.sessionPath, goal: noop, mainGoal: noop,
    boundProjectId: (ctx) => (ctx.sessionPath === mainCtx.sessionPath ? PROJECT : null),
    async status(id) { calls.push(['status', id]); return { projectId: id, state: 'ready' }; },
    async dashboardOverview() { throw Object.assign(new Error('creator only'), { code: 'PROJECT_OWNER_DENIED' }); },
  };
  const reg = await registerMathResearch(sdk, researchStub, projects);
  try {
    const mainTool = tools.get('math_project_main');
    assert.ok(mainTool, 'math_project_main must be registered');
    assert.deepEqual(mainTool.parameters.properties.action.enum, [
      'status', 'start', 'stop', 'worker_models', 'doctor', 'result',
      'horizons_search', 'horizons_nominate', 'horizons_reviews', 'horizons_reply',
    ]);
    const team = tools.get('math_team_main');
    assert.deepEqual(team.parameters.properties.action.enum, [
      'status', 'spawn', 'steer', 'stop', 'doctor', 'result',
      'horizons_search', 'horizons_nominate', 'horizons_reviews', 'horizons_reply',
    ]);
    for (const tool of [mainTool, team]) {
      for (const field of ['runId', 'runIds', 'mode', 'workers', 'enabledWorkerIds'])
        assert.equal(Object.hasOwn(tool.parameters.properties, field), false, field);
    }
    for (const tool of [mainTool, team, tools.get('math_goal_main'), tools.get('math_team_goal')]) {
      assert.doesNotMatch(tool.description, /recheck|reconcile_runs/i);
    }

    // Auto-fills bound projectId when omitted
    const okStatus = await mainTool.execute({ action: 'status', context: mainCtx });
    assert.equal(okStatus.isError, false);
    assert.deepEqual(calls, [['status', PROJECT]]);

    // GPT strict-schema tolerance: every optional field is nullable AND unused declared fields
    // (including non-null placeholders populated by strict providers) are stripped cleanly.
    for (const [field, spec] of Object.entries(mainTool.parameters.properties)) {
      if (field === 'action') continue;
      const allowsNull = (Array.isArray(spec.type) && spec.type.includes('null'))
        || (Array.isArray(spec.anyOf) && spec.anyOf.some(opt => opt.type === 'null'));
      assert.ok(allowsNull, `math_project_main.${field} must allow null for strict-schema providers`);
    }
    const gptStrictStatus = await mainTool.execute({
      action: 'status',
      projectId: PROJECT,
      workerId: 'worker-1',
      model: { provider: 'openai', id: 'gpt-6.3-astra' },
      thinkingLevel: '',
      timeoutSeconds: 60,
      force: false,
      factId: '',
      cursor: '',
      limit: 20,
      offset: 0,
      context: mainCtx,
    });
    assert.equal(gptStrictStatus.isError, false, 'math_project_main(status) must tolerate provider-populated unused fields');

    const gptStrictNullStatus = await mainTool.execute({
      action: 'status',
      projectId: null,
      workerId: null,
      model: null,
      thinkingLevel: null,
      timeoutSeconds: null,
      force: null,
      factId: null,
      cursor: null,
      limit: null,
      offset: null,
      context: mainCtx,
    });
    assert.equal(gptStrictNullStatus.isError, false, 'math_project_main(status) must tolerate all-null optional fields');

    // Unknown fields outside mainProjectSchema must still be rejected
    const unknownKey = await mainTool.execute({ action: 'status', projectId: PROJECT, bogusField: 123, context: mainCtx });
    assert.equal(unknownKey.isError, true);
    assert.equal(unknownKey.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');

    // math_assign also tolerates null optional fields from strict-schema providers
    const assignTool = tools.get('math_assign');
    const gptStrictAssign = await assignTool.execute({
      task: 'Prove lemma 1',
      workerId: null,
      model: null,
      thinkingLevel: null,
      displayTitle: null,
      subgoalId: null,
      context: mainCtx,
    });
    assert.equal(gptStrictAssign.isError, false, 'math_assign must tolerate null optional fields');

    // Physically rejects creator-only actions like dashboard_overview / finalize / summary / create
    for (const forbidden of ['dashboard_overview', 'dashboard_snapshot', 'create', 'finalize', 'summary', 'set_max_rounds', 'attach_reference']) {
      const res = await mainTool.execute({ action: forbidden, projectId: PROJECT, context: mainCtx });
      assert.equal(res.isError, true, `${forbidden} must be rejected on math_project_main`);
      assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    }

    // Legacy math_project PROJECT_OWNER_DENIED now returns actionable guidance pointing to math_project_main
    const legacyDenied = await tools.get('math_project').execute({ action: 'dashboard_overview', projectId: PROJECT, context: mainCtx });
    assert.equal(legacyDenied.isError, true);
    assert.equal(legacyDenied.details.error.code, 'PROJECT_OWNER_DENIED');
    assert.match(legacyDenied.details.error.message, /math_project_main/);
  } finally {
    await reg.dispose();
  }
});

test('math_worker_handoff normalizer, validation, and UI summary work cleanly', () => {
  const normalized = normalizeToolInput('math_worker_handoff', {
    status: 'completed',
    reason: 'Proved bridge lemma.',
    factIds: FID_1,
  });
  assert.deepEqual(normalized, {
    status: 'completed',
    summary: 'Proved bridge lemma.',
    fact_ids: [FID_1],
  });

  assert.equal(
    formatToolUiSummary('math_worker_handoff', { status: 'completed', summary: 'Proved lemma' }, { subgoalId: 'sg-bridge' }, false),
    'math_worker_handoff · 交卷 [completed] · sg-bridge · Proved lemma',
  );
  assert.equal(
    formatToolUiSummary('math_project_main', { action: 'start', workerId: 'worker-2', projectId: PROJECT }, {}, false),
    'math_project_main · start · worker-2 · #handoff',
  );
});

test('MainControlService event-driven wakeup handles waiting, busy buffering, wait->agent_end drain, clearWorkerEvents, promotion, cooldown, and budget safety', async () => {
  const clock = fakeClock();
  const store = memoryStore();
  const sent = [];
  const busListeners = [];
  let schedCounter = 0;

  const mainBinding = {
    sessionId: 'sess-main-1',
    sessionPath: '/fixture/main.jsonl',
    agentId: 'hana-math-main',
    cwd: '/fixture/projects/p1/main',
    kind: 'math-project:p1',
    identityConfirmed: true,
    exploration: 'unavailable',
  };

  const sdk = {
    dataDir: '/fixture/data',
    sessions: {
      async send(req) {
        sent.push(req);
        return { accepted: true, ok: true, sessionId: mainBinding.sessionId, sessionPath: mainBinding.sessionPath };
      },
      async get() {
        return {
          session: {
            lifecycle: 'active',
            sessionId: mainBinding.sessionId,
            path: mainBinding.sessionPath,
            agentId: mainBinding.agentId,
            cwd: mainBinding.cwd,
            kind: mainBinding.kind,
            ownerPluginId: APP,
            visibility: 'public',
            namespace: 'home',
          },
        };
      },
      async list() {
        return {
          sessions: [{
            lifecycle: 'active',
            sessionId: mainBinding.sessionId,
            path: mainBinding.sessionPath,
            agentId: mainBinding.agentId,
            cwd: mainBinding.cwd,
            kind: mainBinding.kind,
            ownerPluginId: APP,
            visibility: 'public',
            namespace: 'home',
          }],
        };
      },
    },
    bus: {
      async subscribe(fn) {
        busListeners.push(fn);
        return () => {};
      },
      async request(verb) {
        if (verb === 'session:get') {
          return {
            session: {
              lifecycle: 'active',
              sessionId: mainBinding.sessionId,
              path: mainBinding.sessionPath,
              agentId: mainBinding.agentId,
              cwd: mainBinding.cwd,
              sessionKind: mainBinding.kind,
              namespace: 'home',
            },
          };
        }
        if (verb === 'session:list') {
          return {
            sessions: [{
              lifecycle: 'active',
              sessionId: mainBinding.sessionId,
              path: mainBinding.sessionPath,
              agentId: mainBinding.agentId,
              cwd: mainBinding.cwd,
              kind: mainBinding.kind,
            }],
          };
        }
        return {};
      },
    },
    tasks: {
      async registerHandler() { return () => {}; },
      async schedule(spec) { return { ...structuredClone(spec), scheduleId: `sched-${++schedCounter}`, pluginId: APP, enabled: true, intervalMs: null }; },
      async unschedule() { return { ok: true }; },
      async getSchedule() { return null; },
    },
  };

  const svc = await createMainControlService(sdk, {
    authorize: (_ctx, { action }) => (['start', 'status'].includes(action) ? 'creator' : 'main'),
    getMainBinding: () => mainBinding,
    verifyCompletion: (_ctx, { projectId, factIds }) => ({ verified: true, projectId, factIds }),
    stopWorkers: () => ({ requested: true, cleanupPending: false }),
    getSubgoalSummary: () => 'Subgoals: 2 active, 0 solved (+1 unlinked verified facts).',
    eventTiming: { urgentDebounceMs: 3000, factDebounceMs: 45000, cooldownMs: 20000 },
    store,
    clock,
  });

  const emitBus = (data) => {
    for (const fn of busListeners) fn(data, mainBinding.sessionPath);
  };

  try {
    // 1. Start Goal (initial kickoff review), acknowledge it, and go to wait
    const started = await svc.start({ projectId: PROJECT, authorized: true }, originCtx);
    for (let i = 0; i < 20 && sent.length === 0; i++) await new Promise(r => setImmediate(r));
    assert.equal(sent.length, 1);
    const acked = await svc.acknowledge({
      projectId: PROJECT,
      goalId: started.goalId,
      generation: started.generation,
      controlAt: started.due.control.at,
      auditAt: started.due.audit.at,
    }, mainCtx);
    const waited = await svc.wait({ projectId: PROJECT, goalId: acked.goalId, generation: acked.generation }, mainCtx);
    assert.equal(waited.waiting, true);
    assert.equal(waited.pendingEventsCount, undefined);

    // 2. While Main is WAITING: Tier-2 fact_accepted arms 45s timer, then Tier-1 worker_handoff promotes to 3s & merges both
    assert.equal(svc.notifyEvent(PROJECT, { kind: 'fact_accepted', workerId: 'worker-1', subgoalId: 'sg-bridge', factId: FID_1 }), true);
    await clock.advance(1000);
    assert.equal(sent.length, 1, 'fact_accepted must debounce for 45s');

    assert.equal(svc.notifyEvent(PROJECT, {
      kind: 'worker_handoff',
      workerId: 'worker-1',
      subgoalId: 'sg-bridge',
      status: 'completed',
      factIds: [FID_1],
      summary: 'Proved bridge lemma cleanly.',
    }), true);
    await clock.advance(2900);
    assert.equal(sent.length, 1, 'urgent handoff still coalescing within 3s');
    await clock.advance(200);
    assert.equal(sent.length, 2, 'coalesced event wakeup must fire at 3s');
    const wakeText = sent[1].text;
    assert.match(wakeText, /Event update \(no beat due; no acknowledge needed/);
    assert.match(wakeText, /\[fact_accepted\] worker-1 verified 11111111 on sg-bridge/);
    assert.match(wakeText, /\[worker_handoff\] worker-1 finished \(completed\) on sg-bridge/);
    assert.match(wakeText, /Subgoals: 2 active/);

    // 3. Main is now BUSY (waiting === false). A new worker_handoff arrives: must NOT interrupt mid-turn!
    assert.equal(svc.notifyEvent(PROJECT, {
      kind: 'worker_handoff',
      workerId: 'worker-2',
      subgoalId: 'sg-area',
      status: 'blocked',
      summary: 'Obstruction at genus 3.',
    }), true);
    await clock.advance(5000);
    assert.equal(sent.length, 2, 'must not steer busy Main mid-turn');

    // Main calls wait() cleanly (no error!), receives pendingEventsCount=1, then ends turn -> agent_end drains after cooldown
    const waitWithPending = await svc.wait({ projectId: PROJECT, goalId: acked.goalId, generation: acked.generation }, mainCtx);
    assert.equal(waitWithPending.waiting, true);
    assert.equal(waitWithPending.pendingEventsCount, 1);
    emitBus({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] });
    await clock.advance(1000);
    assert.equal(sent.length, 2, '20s cooldown prevents rapid back-to-back event wakeups');
    await clock.advance(15000);
    assert.equal(sent.length, 3, 'pending handoff drains once cooldown elapses after wait+agent_end');
    assert.match(sent[2].text, /\[worker_handoff\] worker-2 finished \(blocked\) on sg-area/);

    // 4. Zero-echo: Main is busy, worker-2 hands off, Main calls clearWorkerEvents (via start) before wait -> NO wakeup!
    assert.equal(svc.notifyEvent(PROJECT, {
      kind: 'worker_handoff',
      workerId: 'worker-2',
      subgoalId: 'sg-area',
      status: 'completed',
      factIds: [FID_2],
      summary: 'Already handled.',
    }), true);
    assert.equal(svc.clearWorkerEvents(PROJECT, 'worker-2'), 1);
    const cleanWait = await svc.wait({ projectId: PROJECT, goalId: acked.goalId, generation: acked.generation }, mainCtx);
    assert.equal(cleanWait.pendingEventsCount, undefined);
    emitBus({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] });
    await clock.advance(30000);
    assert.equal(sent.length, 3, 'cleared handoff must produce zero echo wakeups');

    // 5. Paused Goal never wakes on events
    await svc.pause({ projectId: PROJECT }, originCtx);
    assert.equal(svc.notifyEvent(PROJECT, { kind: 'worker_handoff', workerId: 'worker-1', status: 'blocked', summary: 'ignored' }), false);
    await clock.advance(60000);
    assert.equal(sent.length, 3);
  } finally {
    await svc.dispose();
  }
});

test('math_worker_handoff enforces verified fact_ids, rejects pending submission, stops worker immediately, and emits worker_handoff event', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-handoff-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const model = { provider: 'fixture', id: 'scripted' };
  const agent = {
    id: 'math-worker', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'worker' },
  };
  const verifierAgent = {
    id: 'math-verifier', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'verifier' },
  };

  let sessionSeq = 0;
  let taskSeq = 0;
  let workerRoundsStarted = 0;
  const sessionMap = new Map();
  const busSubs = new Map();
  let researchSvc;
  let taskHandler = null;
  const workerEvents = [];

  const taskStore = new Map();
  const schedStore = new Map();
  const toolSelections = new Map();
  let lastScheduleEvent = null;
  const sdk = {
    dataDir,
    models: { async listAvailable() { return { ok: true, models: [model] }; } },
    agents: { async list() { return { ok: true, agents: [agent, verifierAgent] }; } },
    capabilities: { async get() { return { ok: true, capabilities: [] }; } },
    tools: {
      async list() {
        return ['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_submit', 'fact_search', 'fact_get', 'fact_graph_map', 'graph_neighbors', 'fact_closure', 'fact_diff', 'math_subgoal_read', 'math_reference_read', 'search_arxiv_theorems', 'math_material_read', 'math_local_memory', 'math_worker_context', 'math_worker_handoff', 'math_verification_report']
          .map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
      },
    },
    sessions: {
      async create(opts) {
        const id = `sess-${++sessionSeq}`;
        const p = path.join(dataDir, `${id}.jsonl`);
        const row = {
          ...opts,
          sessionId: id,
          path: p,
          sessionPath: p,
          agentId: opts.agentId,
          cwd: opts.cwd,
          lifecycle: 'active',
          kind: opts.kind || 'math',
          namespace: opts.namespace || 'app',
          ownerPluginId: APP,
          visibility: 'plugin_private',
          modelId: model.id,
          modelProvider: model.provider,
          sessionRef: { sessionId: id, sessionPath: p },
        };
        sessionMap.set(id, row);
        sessionMap.set(p, row);
        return structuredClone(row);
      },
      async get(q) {
        const row = sessionMap.get(q.sessionId) || sessionMap.get(q.sessionPath);
        return { session: row ? structuredClone(row) : null };
      },
      async list() { return { sessions: [...new Set(sessionMap.values())].map(r => structuredClone(r)) }; },
      async context(q) { return { sessionId: q.sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
      async setActiveTools(q) {
        const rec = { sessionId: q.sessionId, toolNames: [...q.toolNames], pendingToolNames: null, effective: 'current' };
        toolSelections.set(q.sessionId, rec);
        return structuredClone(rec);
      },
      async getToolSelection(q) { return structuredClone(toolSelections.get(q.sessionId) || { sessionId: q.sessionId, toolNames: [], pendingToolNames: null, effective: 'current' }); },
      async update() { return { ok: true }; },
      async abort(q) { return { ok: true, aborted: true, sessionId: q.sessionId }; },
      async send(req) {
        const row = sessionMap.get(req.sessionId);
        workerRoundsStarted++;
        setImmediate(async () => {
          const ctx = { sessionPath: row.path, callToken: `tok-${row.sessionId}` };
          // 1. Hallucinated unverified fact_id must be rejected!
          await assert.rejects(
            researchSvc.invoke('math_worker_handoff', { status: 'completed', summary: 'Fake claim', fact_ids: [FID_2] }, ctx),
            { code: 'HANDOFF_UNVERIFIED_FACTS' },
          );
          // 1b. Formally revoked fact with residual active copy in facts/ must also be rejected!
          await assert.rejects(
            researchSvc.invoke('math_worker_handoff', { status: 'completed', summary: 'Revoked claim', fact_ids: ['3333333333333333'] }, ctx),
            { code: 'HANDOFF_UNVERIFIED_FACTS' },
          );
          // 2. Real verified fact_id on disk succeeds and sets handoffRequested!
          const receipt = await researchSvc.invoke('math_worker_handoff', {
            status: 'completed',
            summary: 'Proved sg-bridge using verified lemma.',
            fact_ids: [FID_1],
          }, ctx);
          assert.equal(receipt.ok, true);
          assert.equal(receipt.handoffRecorded, true);
          assert.equal(receipt.subgoalId, 'sg-bridge');
          assert.deepEqual(receipt.factIds, [FID_1]);

          // End turn
          for (const [subId, fn] of busSubs) {
            void subId;
            fn({ type: 'agent_end', sessionId: row.sessionId, messages: [{ role: 'assistant', stopReason: 'stop' }] }, row.path);
          }
        });
        return { accepted: true, ok: true, sessionId: row.sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
      },
    },
    bus: {
      async subscribe(fn) {
        const id = Symbol();
        busSubs.set(id, fn);
        return () => busSubs.delete(id);
      },
      async request(verb, input) {
        if (verb === 'session:get') {
          const row = sessionMap.get(input?.sessionId) || sessionMap.get(input?.sessionPath);
          return row ? { session: row } : {};
        }
        if (verb === 'session:list') return { sessions: [...new Set(sessionMap.values())] };
        if (verb === 'agent:list') return { agents: [agent, verifierAgent] };
        if (verb === 'session:context') {
          const row = sessionMap.get(input?.sessionId) || sessionMap.get(input?.sessionPath);
          return row ? { sessionId: row.sessionId, model, isStreaming: false, isCompacting: false } : {};
        }
        return {};
      },
    },
    tasks: {
      async registerHandler(_name, handler) { taskHandler = handler; return () => {}; },
      async create(spec) {
        const id = `task-${++taskSeq}`;
        const isApp = spec.scope === 'app';
        const rec = {
          taskId: id,
          id,
          pluginId: APP,
          scope: spec.scope || 'session',
          delivery: spec.delivery || (isApp ? 'none' : 'next-step'),
          parentSessionId: isApp ? null : 'sess-main-1',
          parentSessionPath: isApp ? null : mainCtx.sessionPath,
          handlerKey: isApp ? null : (spec.handlerKey ?? null),
          status: 'running',
          ...spec,
        };
        taskStore.set(id, rec);
        return structuredClone(rec);
      },
      async schedule(spec) {
        const id = `sched-${++taskSeq}`;
        const rec = { ...structuredClone(spec), scheduleId: id, pluginId: APP, enabled: true, intervalMs: null };
        schedStore.set(id, rec);
        lastScheduleEvent = { kind: 'schedule', scheduleId: id, input: structuredClone(spec.payload) };
        return structuredClone(rec);
      },
      async unschedule(id) { schedStore.delete(id); return { ok: true }; },
      async get(id) { return taskStore.has(id) ? structuredClone(taskStore.get(id)) : null; },
      async list() { return { tasks: [...taskStore.values()].map(x => structuredClone(x)) }; },
      async listSchedules() { return { schedules: [...schedStore.values()].map(x => structuredClone(x)) }; },
      async complete(id, result) {
        const rec = taskStore.get(id);
        if (rec) { rec.status = 'completed'; rec.result = result; }
        return rec ? structuredClone(rec) : { taskId: id, status: 'completed' };
      },
      async fail(id, error) {
        const rec = taskStore.get(id);
        if (rec) { rec.status = 'failed'; rec.error = error; }
        return rec ? structuredClone(rec) : { taskId: id, status: 'failed' };
      },
      async cancel(id) {
        const rec = taskStore.get(id);
        if (rec) rec.status = 'cancelled';
        return { ok: true };
      },
      async getDelivery() { return null; },
    },
  };

  const profiles = {
    async getRoleModel(role) {
      return { role, agentId: role === 'worker' ? 'math-worker' : 'math-verifier', model, source: 'saved-role' };
    },
    async getRoleToolStatus(role) {
      return { role, agentId: role === 'worker' ? 'math-worker' : 'math-verifier', resolvedMode: 'full', appEnabled: true, disabledTools: [] };
    },
    async syncRolePrompts() { return null; },
  };

  const contexts = createContextService(sdk);
  const prepared = await contexts.prepare({ problem: 'Synthetic handoff problem', operatorProfile: 'Synthetic operator', workerTask: 'Prove sg-bridge.' });
  const projId = prepared.projectId;
  await contexts.prepareProjectWorkspace({ projectId: projId, role: 'worker', workerId: 'worker-1' });
  await contexts.assignWorkerTask({ projectId: projId, workerId: 'worker-1', task: 'Prove sg-bridge.', subgoalId: 'sg-bridge' });
  const factsDir = path.join(dataDir, 'context/projects', projId, 'shared/fact_graph/facts');
  const revokedDir = path.join(dataDir, 'context/projects', projId, 'shared/fact_graph/_revoked');
  await fs.mkdir(factsDir, { recursive: true });
  await fs.mkdir(revokedDir, { recursive: true });
  await fs.writeFile(path.join(factsDir, `${FID_1}.md`), `---\nfact_id: ${FID_1}\n---\n## statement\nVerified lemma.\n`, 'utf8');
  await fs.writeFile(path.join(factsDir, '3333333333333333.md'), '---\nfact_id: 3333333333333333\n---\n## statement\nResidual copy.\n', 'utf8');
  await fs.writeFile(path.join(revokedDir, '3333333333333333.md'), '---\nfact_id: 3333333333333333\n---\n## statement\nRevoked copy.\n', 'utf8');
  const sessions = createResearchSessions(sdk);
  researchSvc = await createResearchService(sdk, {
    contexts,
    profiles,
    sessions,
    createCore: () => ({ call: async () => ({}), dispose: async () => {} }),
    literature: { search: async () => ({ results: [] }) },
    deferHistoricalWork: false,
  });

  const offEvents = researchSvc.subscribeProjectWorkerEvents(ev => workerEvents.push(ev));
  try {
    const started = await researchSvc.startWorkerRun({
      projectId: projId,
      workerId: 'worker-1',
      workerPolicy: { maxRounds: 0, roundTimeoutSeconds: 60, roundDelaySeconds: 30, maxConsecutiveFailures: 5 },
    }, mainCtx, { subgoalId: 'sg-bridge', assertAdmission: () => true });

    // Launch root schedule handler
    assert.ok(lastScheduleEvent, 'schedule must have been registered');
    await taskHandler.run(lastScheduleEvent);
    // Wait for worker terminal settlement & event emission
    for (let i = 0; i < 100 && workerEvents.length === 0; i++) await new Promise(r => setTimeout(r, 15));

    const st = await researchSvc.projectWorkerStatus(projId, started.runId);
    assert.equal(workerRoundsStarted, 1, `worker must stop after round 1; status=${JSON.stringify(st)}`);
    assert.equal(st.state, 'finished');
    assert.equal(st.handoff.status, 'completed');
    assert.deepEqual(st.handoff.factIds, [FID_1]);
    assert.equal(st.handoff.subgoalId, 'sg-bridge');

    assert.equal(workerEvents.length, 1);
    assert.equal(workerEvents[0].kind, 'worker_handoff');
    assert.equal(workerEvents[0].workerId, 'worker-1');
    assert.equal(workerEvents[0].subgoalId, 'sg-bridge');
    assert.equal(workerEvents[0].status, 'completed');
    assert.deepEqual(workerEvents[0].factIds, [FID_1]);
  } finally {
    offEvents();
    await researchSvc.dispose();
  }
});
