import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { branchLease } from './helpers/branch-lease.mjs';
import { researchAppToolNames } from '../packages/hana-math/research-bindings.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';
import { formatToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';

const APP = 'hana-math';
const FID_1 = '1111111111111111';
const FID_2 = '2222222222222222';
const mainCtx = { sessionPath: '/fixture/main.jsonl', messageId: null, messageText: null, callToken: 'tok-main' };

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
    formatToolUiSummary('math_worker_handoff', { status: 'completed', summary: 'Proved lemma' }, {}, false),
    'math_worker_handoff · 交卷 [completed] · Proved lemma',
  );
});

test('math_worker_handoff enforces verified fact_ids, rejects conflicting submission, stops worker immediately, and emits worker_handoff event', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-handoff-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const model = { provider: 'fixture', id: 'scripted' };
  const agents = [{
    id: 'math-verifier', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'verifier' },
  }];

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
    agents: { async list() { return { ok: true, agents }; } },
    resources: {},
    capabilities: { async get() { return { ok: true, capabilities: [] }; } },
    tools: {
      async list() {
        return ['worker', 'verifier'].flatMap(role => researchAppToolNames(role, { refinement: true }))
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
          assert.equal(receipt.subgoalId, null);
          assert.deepEqual(receipt.factIds, [FID_1]);
          assert.match(receipt.nextAction, /branch coordinator/);
          await assert.rejects(researchSvc.invoke('branch_fact_submit', {}, ctx), { code: 'HANDOFF_CONFLICT' });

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
        if (verb === 'agent:list') return { agents };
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
    const { workerId, options } = await branchLease({ sdk, agents, model, contexts, service: researchSvc,
      projectId: projId, actor: 'sess-main-1', assignment: 'Prove the bridge.',
      refinementScope: { branchId: 'branch-a', taskId: 'task-a', allowedFactIds: [FID_1, FID_2, '3333333333333333'] } });
    const started = await researchSvc.startWorkerRun({
      projectId: projId, workerId,
      workerPolicy: { maxRounds: 0, roundTimeoutSeconds: 60, roundDelaySeconds: 30, maxConsecutiveFailures: 5 },
    }, mainCtx, options);

    // Launch root schedule handler
    assert.ok(lastScheduleEvent, 'schedule must have been registered');
    await taskHandler.run(lastScheduleEvent);
    // Wait for worker terminal settlement & event emission
    for (let i = 0; i < 100 && workerEvents.length === 0; i++) await new Promise(r => setTimeout(r, 15));

    const st = await researchSvc.projectWorkerStatus(projId, started.runId);
    assert.equal(workerRoundsStarted, 1, `worker must stop after round 1; status=${JSON.stringify(st)}`);
    assert.equal(st.state, 'finished');
    assert.equal(st.handoff.status, 'completed');
    assert.equal(st.handoff.assignmentVersion, 1);
    assert.equal(taskStore.get(st.taskId).status, 'completed');
    assert.deepEqual(taskStore.get(st.taskId).result,
      { state: 'finished', assignmentVersion: 1, handoffRecorded: true, settlement: 'pending' });
    assert.deepEqual(st.handoff.factIds, [FID_1]);
    assert.equal(st.handoff.subgoalId, null);

    assert.equal(workerEvents.length, 1);
    assert.equal(workerEvents[0].kind, 'worker_handoff');
    assert.equal(workerEvents[0].workerId, workerId);
    assert.equal(workerEvents[0].runId, started.runId);
    assert.equal(Object.hasOwn(workerEvents[0], 'subgoalId'), false);
    assert.equal(workerEvents[0].refinementBranchId, 'branch-a');
    assert.equal(workerEvents[0].refinementTaskId, 'task-a');
    assert.equal(workerEvents[0].status, 'completed');
    assert.deepEqual(workerEvents[0].factIds, [FID_1]);
  } finally {
    offEvents();
    await researchSvc.dispose();
  }
});
