import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';

const origin = Object.freeze({ callToken: 'creator-token', sessionPath: '/fixture/creator.jsonl' });

function makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, unlistedTaskIds = new Set(), onSend = null }) {
  return {
    dataDir,
    bus: {
      async subscribe() { return () => {}; },
    },
    agents: {
      async list() { return { ok: true, agents: structuredClone(agents) }; },
      async get(id) { return { ok: true, agent: structuredClone(agents.find(a => a.id === id)) }; },
    },
    models: {
      async listAvailable() { return { ok: true, models: [{ provider: 'fixture', id: 'model-1', thinkingLevels: [] }] }; },
    },
    tools: {
      async list({ scope } = {}) {
        const own = ['math_project', 'math_assign', 'math_goal_main', 'gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'search_arxiv_theorems']
          .map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
        const web = ['read', 'web_search', 'web_fetch', 'subagent', 'subagent_reply', 'subagent_message', 'subagent_close']
          .map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
        return scope === 'all' ? [...web, ...own] : own;
      },
    },
    tasks: {
      async registerHandler() { return () => {}; },
      async create(input) {
        const taskId = `app:hana-math:new-${hostTasks.size + 1}`;
        const row = {
          taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery,
          handlerKey: input.handlerKey, status: 'running', metadata: structuredClone(input.metadata ?? {}),
          ...(input.scope === 'session' ? { parentSessionId: input.callToken === origin.callToken ? 'creator-sid' : mainSession.sessionId, parentSessionPath: input.callToken === origin.callToken ? origin.sessionPath : mainSession.path } : {}),
        };
        hostTasks.set(taskId, row);
        return structuredClone(row);
      },
      async get(taskId) {
        const row = hostTasks.get(taskId);
        if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
        return structuredClone(row);
      },
      async list() { return [...hostTasks.values()].filter(t => !unlistedTaskIds.has(t.taskId)).map(t => structuredClone(t)); },
      async getSchedule(scheduleId) {
        const row = hostSchedules.get(scheduleId);
        return row ? structuredClone(row) : null;
      },
      async listSchedules() { return [...hostSchedules.values()].map(s => structuredClone(s)); },
      async schedule(input) {
        const scheduleId = `sched-${hostSchedules.size + 1}`;
        const row = {
          scheduleId, pluginId: 'hana-math', scope: input.scope, handlerKey: input.handlerKey,
          payload: structuredClone(input.payload), enabled: true, runAt: input.runAt ?? null,
          intervalMs: input.intervalMs ?? null,
        };
        hostSchedules.set(scheduleId, row);
        return structuredClone(row);
      },
      async unschedule(scheduleId) { hostSchedules.delete(scheduleId); return { ok: true }; },
      async fail(taskId) {
        const row = hostTasks.get(taskId);
        if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
        row.status = 'failed';
        return structuredClone(row);
      },
      async complete(taskId) {
        const row = hostTasks.get(taskId);
        if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
        row.status = 'completed';
        return structuredClone(row);
      },
      async getDelivery(taskId) { return { state: 'published', delivered: false, taskId }; },
    },
    sessions: {
      async list() { return { ok: true, sessions: [...hostSessions.values()].map(s => structuredClone(s)) }; },
      async get(ref) {
        const row = [...hostSessions.values()].find(s => (ref.sessionId && s.sessionId === ref.sessionId) || (ref.sessionPath && s.path === ref.sessionPath));
        if (!row) throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' });
        return { ok: true, session: structuredClone(row) };
      },
      async context(ref) {
        const row = [...hostSessions.values()].find(s => (ref.sessionId && s.sessionId === ref.sessionId) || (ref.sessionPath && s.path === ref.sessionPath));
        if (!row) throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' });
        return {
          ok: true, sessionId: row.sessionId, path: row.path,
          model: row.model ?? { provider: 'fixture', id: 'model-1' },
          thinkingLevel: null, isStreaming: !!row.isStreaming, isCompacting: false,
          pendingMessageCount: 0, systemPrompt: '', contextUsage: null,
        };
      },
      async abort(ref) {
        const row = [...hostSessions.values()].find(s => (ref.sessionId && s.sessionId === ref.sessionId) || (ref.sessionPath && s.path === ref.sessionPath));
        if (!row) throw Object.assign(new Error('SESSION_NOT_FOUND'), { code: 'SESSION_NOT_FOUND' });
        const wasStreaming = !!row.isStreaming;
        row.isStreaming = false;
        if (wasStreaming) row.aborted = true;
        return { ok: true, aborted: wasStreaming, sessionId: row.sessionId, path: row.path };
      },
      async send(ref) {
        const row = [...hostSessions.values()].find(s => (ref?.sessionId && s.sessionId === ref.sessionId) || (ref?.sessionPath && s.path === ref.sessionPath));
        onSend?.(ref);
        return { ok: true, accepted: true, ...(row ? { sessionId: row.sessionId, sessionPath: row.path } : {}) };
      },
      async getToolSelection({ sessionId }) {
        return { sessionId, toolNames: [...(mainSession.activeTools ?? [])], pendingToolNames: null, effective: 'current' };
      },
      async setActiveTools({ sessionId, toolNames }) {
        mainSession.activeTools = [...toolNames];
        return { sessionId, toolNames: [...toolNames], pendingToolNames: null, effective: 'current' };
      },
    },
  };
}

test('reconcile_runs inspects blockers, settles dirty stopped runs and failed APP_HOST_ERROR run, persists across restart, unblocks doctor and math_goal resume', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-reconcile-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const projectId = 'project-reconcile-01';
  const mainCwd = path.join(dataDir, 'context/projects', projectId, 'main');
  await fs.mkdir(mainCwd, { recursive: true });
  for (const wid of ['worker-1', 'worker-2', 'worker-3']) {
    const wdir = path.join(dataDir, 'context/projects', projectId, 'workers', wid);
    await fs.mkdir(wdir, { recursive: true });
    await fs.writeFile(path.join(wdir, 'TASK.md'), 'opaque task\n');
    await fs.writeFile(path.join(wdir, 'project-workspace.json'), JSON.stringify({
      scope: 'logical-worker', state: 'ready', projectId, workerId: wid, role: 'worker', verificationId: null, cwd: wdir,
    }));
  }

  const mainSession = {
    sessionId: 'main-sid-1', path: '/fixture/main.jsonl', agentId: 'hana-math-main',
    cwd: mainCwd, kind: `math-project:${projectId}:main`, namespace: 'home', visibility: 'public',
    ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false,
  };
  const agents = [
    { id: 'hana-math-main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
      plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
    { id: 'hana-math-worker', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
      plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' } },
    { id: 'hana-math-verifier', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
      plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'verifier' } },
  ];

  const run1 = 'run-dirty-stopped-1';
  const run2 = 'run-failed-host-2';
  const run3 = 'run-insufficient-3';

  const hostTasks = new Map([
    ['app:hana-math:t1', { taskId: 'app:hana-math:t1', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'canceled', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run1 } }],
    ['app:hana-math:ct1', { taskId: 'app:hana-math:ct1', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running', metadata: { researchRunId: run1, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:t2', { taskId: 'app:hana-math:t2', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'failed', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run2 } }],
    ['app:hana-math:ct2', { taskId: 'app:hana-math:ct2', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: run2, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:t3', { taskId: 'app:hana-math:t3', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'canceled', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run3 } }],
    // Intentionally omit ct3 from hostTasks to test insufficient-evidence path!
  ]);
  const hostSchedules = new Map();
  const hostSessions = new Map([
    [mainSession.sessionId, mainSession],
    ['sess-w1', { sessionId: 'sess-w1', path: '/fixture/w1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-1'), kind: `math-research:${run1}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true }],
    ['sess-w2', { sessionId: 'sess-w2', path: '/fixture/w2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-2'), kind: `math-research:${run2}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-w3', { sessionId: 'sess-w3', path: '/fixture/w3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-3'), kind: `math-research:${run3}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
  ]);

  // Write persisted project.json, run.json files, and a parked Goal
  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(projDir, { recursive: true });
  const workerEntry = (workerId, runId, startState) => ({
    workerId, assignment: { state: 'assigned', sha256: 'a'.repeat(64), taskFile: `context/projects/${projectId}/workers/${workerId}/TASK.md` },
    start: { state: startState, runId }, lastRun: runId, runs: [runId], status: null,
  });
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 1, projectId, revision: 1, state: 'ready',
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:proj-setup', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    main: { ...mainSession, sessionPath: mainSession.path, state: 'ready', identityConfirmed: true, model: { provider: 'fixture', id: 'model-1' } },
    startup: { state: 'accepted' }, error: null,
    workerPolicy: { maxRounds: 5, roundTimeoutSeconds: 14400, roundDelaySeconds: 5, maxConsecutiveFailures: 5 },
    worker: workerEntry('worker-1', run1, 'started'),
    extraWorkers: [workerEntry('worker-2', run2, 'settled'), workerEntry('worker-3', run3, 'started')],
  }));

  const writeRun = async (runId, meta) => {
    const dir = path.join(dataDir, 'research/runs', runId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify(meta));
    await fs.writeFile(path.join(dataDir, 'context/projects', projectId, 'workers', meta.workerId, 'run-ref.json'), JSON.stringify({
      schemaVersion: 1, projectId, workerId: meta.workerId, runId,
    }));
  };

  // Run 1: mirrors real stopped/finalizing run with pending coreTask, active session, pending submission
  await writeRun(run1, {
    schemaVersion: 1, runId: run1, mode: 'project-worker', projectId, workerId: 'worker-1', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:t1', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ct1', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-w1', sessionPath: '/fixture/w1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-1'), kind: `math-research:${run1}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [{ submissionId: 'sub-1', state: 'pending' }],
    candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  // Run 2: mirrors real failed/APP_HOST_ERROR run with cleanupErrors and naturally completed session
  await writeRun(run2, {
    schemaVersion: 1, runId: run2, mode: 'project-worker', projectId, workerId: 'worker-2', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:t2', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ct2', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'failed', phase: 'failed', round: 1, createdAt: 1000, endedAt: 2000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'confirmed', cleanupErrors: [{ code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' }],
    error: { code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' },
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed', schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-w2', sessionPath: '/fixture/w2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-2'), kind: `math-research:${run2}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'completed', phase: 'completed', modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null, modelTurn: 1, turnEnded: true }],
    submissions: [{ submissionId: 'sub-2', state: 'accepted', factId: 'a'.repeat(16) }],
    candidateSettlement: null, pendingMutations: [], verifiedFactIds: ['a'.repeat(16)], delivery: { state: 'published', delivered: false },
  });

  // Run 3: missing core task on Host => insufficient evidence
  await writeRun(run3, {
    schemaVersion: 1, runId: run3, mode: 'project-worker', projectId, workerId: 'worker-3', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:t3', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ct3', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-w3', sessionPath: '/fixture/w3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-3'), kind: `math-research:${run3}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  const boot = async ({ onSend = null } = {}) => {
    const sdk = makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, onSend });
    const contexts = createContextService(sdk);
    const profiles = {
      async getRoleModel(role) {
        if (role === 'explorer') throw Object.assign(new Error('ROLE_NOT_CONFIGURED'), { code: 'ROLE_NOT_CONFIGURED' });
        return { role, source: 'saved-role', agentId: `hana-math-${role}`, instanceState: 'active', model: { provider: 'fixture', id: 'model-1' } };
      },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
    };
    const sessions = { start() { throw new Error('unexpected session start'); }, async dispose() {} };
    const research = await createResearchService(sdk, {
      contexts, profiles, createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      sessions, literature: { search: async () => ({ results: [] }) }, deferHistoricalWork: true,
    });
    const projects = await createProjectService(sdk, {
      contexts, profiles, research,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
      createMainSession: () => ({
        async ensureProjectMainGoalTools() { return { state: 'ready', selection: {}, explorer: null }; },
        async readProjectMainRecoveryReadiness() { return { ready: true }; },
      }),
      deferHistoricalWork: true,
    });
    return { sdk, research, projects };
  };

  let app = await boot();
  const mainCtx = { callToken: 'main-token', sessionPath: mainSession.path };

  // 1. Foreign callers cannot call reconcile_runs, while bound main can inspect and apply
  const foreignCtx = { callToken: 'foreign-token', sessionPath: '/fixture/foreign-reconcile.jsonl' };
  await assert.rejects(app.projects.reconcileRuns({ projectId, mode: 'inspect' }, foreignCtx), { code: 'PROJECT_OWNER_DENIED' });
  const mainInspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, mainCtx);
  assert.equal(mainInspected.allSettled, false);
  assert.equal(mainInspected.runs.find(r => r.runId === run1).status, 'needs-reconcile');

  // 2. doctor reads the same deferred runs instead of throwing RUN_NOT_FOUND
  const docBefore = await app.projects.doctor({ projectId }, mainCtx);
  assert.equal(docBefore.runs.some(r => r.error?.code === 'RUN_NOT_FOUND'), false, JSON.stringify(docBefore.runs));
  assert.equal(docBefore.runs.find(r => r.runId === run1).finalizing, true);
  assert.equal(docBefore.runs.find(r => r.runId === run2).state, 'failed');

  // 3. inspect reports concrete blockers (not just DIRTY) without mutating
  const inspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
  assert.equal(inspected.allSettled, false);
  const i1 = inspected.runs.find(r => r.runId === run1);
  assert.equal(i1.status, 'needs-reconcile');
  const i1Codes = new Set(i1.blockers.map(b => b.code));
  for (const expected of ['FINALIZING_PENDING', 'PHASE_MISMATCH', 'ENDED_AT_MISSING', 'ABORT_OUTCOME_UNCONFIRMED', 'CORE_TASK_SETTLEMENT_PENDING', 'SESSION_UNSETTLED', 'SUBMISSION_UNSETTLED']) {
    assert.ok(i1Codes.has(expected), `expected blocker ${expected} in ${JSON.stringify(i1.blockers)}`);
  }

  // 4. apply on run3 reports insufficient-evidence without settling (and only flags missing core task, not confirmed root task)
  const badApply = await app.projects.reconcileRuns({ projectId, runIds: [run3], mode: 'apply' }, origin);
  assert.equal(badApply.allSettled, false);
  assert.equal(badApply.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(badApply.runs[0].missingEvidence, ['HOST_CORE_TASK_UNCONFIRMED']);

  // 5. apply on run1 and run2 settles both, preserves true terminal states (stopped / failed), turns pending submission into not-recorded
  const applied = await app.projects.reconcileRuns({ projectId, runIds: [run1, run2], mode: 'apply' }, origin);
  assert.equal(applied.allSettled, true, JSON.stringify(applied, null, 2));
  assert.equal(applied.projectUpdated, true);
  const a1 = applied.runs.find(r => r.runId === run1);
  const a2 = applied.runs.find(r => r.runId === run2);
  assert.equal(a1.status, 'settled'); assert.equal(a1.state, 'stopped'); assert.equal(a1.persisted, true);
  assert.equal(a2.status, 'settled'); assert.equal(a2.state, 'failed'); assert.equal(a2.error.code, 'APP_HOST_ERROR');
  assert.equal(hostTasks.get('app:hana-math:ct1').status, 'failed');
  assert.equal(hostSessions.get('sess-w1').aborted, true);

  // Verify unverified submission was NOT promoted to fact, and idle sess-w2 was confirmed idle via aborted:false + context
  const persistedRun1 = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', run1, 'run.json'), 'utf8'));
  assert.equal(persistedRun1.submissions[0].state, 'not-recorded');
  assert.deepEqual(persistedRun1.verifiedFactIds, []);
  const persistedRun2 = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', run2, 'run.json'), 'utf8'));
  assert.equal(persistedRun2.sessions[0].abortOutcome, 'idle-confirmed');
  assert.equal(persistedRun2.sessions[0].state, 'completed');

  // 6. Repeat apply is idempotent (no side effects, no writes)
  const repeat = await app.projects.reconcileRuns({ projectId, runIds: [run1, run2], mode: 'apply' }, origin);
  assert.equal(repeat.allSettled, true);
  assert.equal(repeat.projectUpdated, false);
  assert.deepEqual(repeat.runs.map(r => r.status), ['already-settled', 'already-settled']);
  assert.deepEqual(repeat.runs[0].mutationAttempts, { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });

  // 7. Add ct3 to Host, settle run3, restart App, verify persistence + doctor + Goal resume readiness
  hostTasks.set('app:hana-math:ct3', { taskId: 'app:hana-math:ct3', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: run3, researchTaskKind: 'core-execution' } });
  const applied3 = await app.projects.reconcileRuns({ projectId, runIds: [run3], mode: 'apply' }, origin);
  assert.equal(applied3.allSettled, true);

  await app.projects.dispose();
  await app.research.dispose();

  // Reopen fresh process with deferHistoricalWork: true
  app = await boot();
  const docAfter = await app.projects.doctor({ projectId }, mainCtx);
  assert.deepEqual(docAfter.issues, [], JSON.stringify(docAfter.issues));
  assert.equal(docAfter.runs.length, 3);
  for (const row of docAfter.runs) {
    assert.equal(row.finalizing, false);
    assert.equal(row.recoveryUnsettled, false);
    assert.equal(row.coreTaskSettlementPending, false);
  }

  // Verify inspect after restart reports allSettled: true
  const inspectedAfter = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
  assert.equal(inspectedAfter.allSettled, true);

  // Verify Main can start a Goal, park it on restart, resume it via math_goal resume (with worker-2's failed/APP_HOST_ERROR history), and start a new Worker
  const goalStarted = await app.projects.goal('start', { projectId, authorized: true }, origin);
  assert.equal(goalStarted.state, 'active');
  await app.projects.dispose();
  await app.research.dispose();

  // Restart again to verify parked Goal resumes cleanly via math_goal resume under deferHistoricalWork: true
  let resolveResumeSend;
  const resumeSent = new Promise(resolve => { resolveResumeSend = resolve; });
  app = await boot({ onSend: ref => resolveResumeSend(ref) });
  const resumed = await app.projects.goal('resume', { projectId }, origin);
  assert.equal(resumed.state, 'active');
  // Wait for the resumed Goal's initial kick steer message to reach Main before Main starts a Worker
  await resumeSent;

  // Verify Main can start a new Worker on worker-1 after historical runs are settled
  const newRun = await app.projects.start({ projectId, workerId: 'worker-1' }, mainCtx);
  assert.equal(newRun.workerId, 'worker-1');
  assert.ok(newRun.runId && newRun.runId !== run1);

  await app.projects.dispose();
  await app.research.dispose();
});

test('reconcile_runs handles Host-unlisted tasks, pruned settled tasks, pruned unsettled tasks, and unconfirmed session sends', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-reconcile-edge-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const projectId = 'project-reconcile-edge-02';
  const mainCwd = path.join(dataDir, 'context/projects', projectId, 'main');
  await fs.mkdir(mainCwd, { recursive: true });
  for (const wid of ['worker-1', 'worker-2', 'worker-3', 'worker-4']) {
    const wdir = path.join(dataDir, 'context/projects', projectId, 'workers', wid);
    await fs.mkdir(wdir, { recursive: true });
    await fs.writeFile(path.join(wdir, 'TASK.md'), 'opaque task\n');
    await fs.writeFile(path.join(wdir, 'project-workspace.json'), JSON.stringify({
      scope: 'logical-worker', state: 'ready', projectId, workerId: wid, role: 'worker', verificationId: null, cwd: wdir,
    }));
  }

  const mainSession = {
    sessionId: 'main-sid-2', path: '/fixture/main-edge.jsonl', agentId: 'hana-math-main',
    cwd: mainCwd, kind: `math-project:${projectId}:main`, namespace: 'home', visibility: 'public',
    ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false,
  };
  const agents = [
    { id: 'hana-math-main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
      plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
    { id: 'hana-math-worker', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
      plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' } },
  ];

  const runUnlisted = 'run-unlisted-1';
  const runPrunedSettled = 'run-pruned-settled-2';
  const runUnconfirmedSend = 'run-unconfirmed-send-3';
  const runPrunedUnsettled = 'run-pruned-unsettled-4';

  const hostTasks = new Map([
    ['app:hana-math:tu1', { taskId: 'app:hana-math:tu1', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'canceled', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: runUnlisted } }],
    ['app:hana-math:ctu1', { taskId: 'app:hana-math:ctu1', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running', metadata: { researchRunId: runUnlisted, researchTaskKind: 'core-execution' } }],
    // runPrunedSettled tasks t2/ct2 are intentionally absent from BOTH list() and get() (pruned by Host)
    ['app:hana-math:tu3', { taskId: 'app:hana-math:tu3', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'canceled', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: runUnconfirmedSend } }],
    ['app:hana-math:ctu3', { taskId: 'app:hana-math:ctu3', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: runUnconfirmedSend, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:tu4', { taskId: 'app:hana-math:tu4', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'canceled', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: runPrunedUnsettled } }],
    // ctu4 is absent from Host while coreTaskSettlementPending is true => insufficient evidence
  ]);
  // Simulate Host tasks.list() omitting older archived/unlisted tasks while tasks.get() still returns them
  const unlistedTaskIds = new Set(['app:hana-math:tu1', 'app:hana-math:ctu1']);
  const hostSchedules = new Map();
  const hostSessions = new Map([
    [mainSession.sessionId, mainSession],
    ['sess-e1', { sessionId: 'sess-e1', path: '/fixture/e1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-1'), kind: `math-research:${runUnlisted}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-e2', { sessionId: 'sess-e2', path: '/fixture/e2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-2'), kind: `math-research:${runPrunedSettled}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-e3', { sessionId: 'sess-e3', path: '/fixture/e3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-3'), kind: `math-research:${runUnconfirmedSend}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true }],
    ['sess-e4', { sessionId: 'sess-e4', path: '/fixture/e4.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-4'), kind: `math-research:${runPrunedUnsettled}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
  ]);

  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(projDir, { recursive: true });
  const workerEntry = (workerId, runId, startState) => ({
    workerId, assignment: { state: 'assigned', sha256: 'b'.repeat(64), taskFile: `context/projects/${projectId}/workers/${workerId}/TASK.md` },
    start: { state: startState, runId }, lastRun: runId, runs: [runId], status: null,
  });
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 1, projectId, revision: 1, state: 'ready',
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:proj-setup-2', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    main: { ...mainSession, sessionPath: mainSession.path, state: 'ready', identityConfirmed: true, model: { provider: 'fixture', id: 'model-1' } },
    startup: { state: 'accepted' }, error: null,
    workerPolicy: { maxRounds: 5, roundTimeoutSeconds: 14400, roundDelaySeconds: 5, maxConsecutiveFailures: 5 },
    worker: workerEntry('worker-1', runUnlisted, 'started'),
    extraWorkers: [
      workerEntry('worker-2', runPrunedSettled, 'settled'),
      workerEntry('worker-3', runUnconfirmedSend, 'started'),
      workerEntry('worker-4', runPrunedUnsettled, 'started'),
    ],
  }));

  const writeRun = async (runId, meta) => {
    const dir = path.join(dataDir, 'research/runs', runId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify(meta));
    await fs.writeFile(path.join(dataDir, 'context/projects', projectId, 'workers', meta.workerId, 'run-ref.json'), JSON.stringify({
      schemaVersion: 1, projectId, workerId: meta.workerId, runId,
    }));
  };

  await writeRun(runUnlisted, {
    schemaVersion: 1, runId: runUnlisted, mode: 'project-worker', projectId, workerId: 'worker-1', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:tu1', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ctu1', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'interrupted', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'INTERRUPTED', indeterminate: false, message: 'INTERRUPTED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e1', sessionPath: '/fixture/e1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-1'), kind: `math-research:${runUnlisted}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(runPrunedSettled, {
    schemaVersion: 1, runId: runPrunedSettled, mode: 'project-worker', projectId, workerId: 'worker-2', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:pruned-t2', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:pruned-ct2', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'failed', phase: 'failed', round: 1, createdAt: 1000, endedAt: 2000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'confirmed', cleanupErrors: [{ code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' }],
    error: { code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' },
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed', schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e2', sessionPath: '/fixture/e2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-2'), kind: `math-research:${runPrunedSettled}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'completed', phase: 'completed', modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null, modelTurn: 1, turnEnded: true }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'published', delivered: false },
  });

  await writeRun(runUnconfirmedSend, {
    schemaVersion: 1, runId: runUnconfirmedSend, mode: 'project-worker', projectId, workerId: 'worker-3', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:tu3', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ctu3', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e3', sessionPath: '/fixture/e3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-3'), kind: `math-research:${runUnconfirmedSend}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'unconfirmed', abortOutcome: 'not-requested', state: 'running', phase: 'send' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(runPrunedUnsettled, {
    schemaVersion: 1, runId: runPrunedUnsettled, mode: 'project-worker', projectId, workerId: 'worker-4', workerFeedbackMode: 'same-session',
    taskId: 'app:hana-math:tu4', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:pruned-ct4', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e4', sessionPath: '/fixture/e4.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers/worker-4'), kind: `math-research:${runPrunedUnsettled}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  const boot = async () => {
    const sdk = makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, unlistedTaskIds });
    // Also simulate tasks.get() returning null (per SDK contract) for pruned tasks
    const origGet = sdk.tasks.get;
    sdk.tasks.get = async (taskId) => {
      if (taskId === 'app:hana-math:pruned-t2' || taskId === 'app:hana-math:pruned-ct4') return null;
      return origGet(taskId);
    };
    const origDelivery = sdk.tasks.getDelivery;
    sdk.tasks.getDelivery = async (taskId) => {
      if (taskId === 'app:hana-math:pruned-t2') throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
      return origDelivery(taskId);
    };
    const contexts = createContextService(sdk);
    const profiles = {
      async getRoleModel(role) {
        if (role === 'explorer') throw Object.assign(new Error('ROLE_NOT_CONFIGURED'), { code: 'ROLE_NOT_CONFIGURED' });
        return { role, source: 'saved-role', agentId: `hana-math-${role}`, instanceState: 'active', model: { provider: 'fixture', id: 'model-1' } };
      },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
    };
    const sessions = { start() { throw new Error('unexpected session start'); }, async dispose() {} };
    const research = await createResearchService(sdk, {
      contexts, profiles, createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      sessions, literature: { search: async () => ({ results: [] }) }, deferHistoricalWork: true,
    });
    const projects = await createProjectService(sdk, {
      contexts, profiles, research,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
      deferHistoricalWork: true,
    });
    return { sdk, research, projects };
  };

  let app = await boot();

  // Inspect flags sendUnconfirmed on runUnconfirmedSend
  const inspected = await app.projects.reconcileRuns({ projectId, runIds: [runUnconfirmedSend], mode: 'inspect' }, origin);
  const sessBlocker = inspected.runs[0].blockers.find(b => b.code === 'SESSION_UNSETTLED');
  assert.ok(sessBlocker?.issues.includes('sendUnconfirmed'), JSON.stringify(inspected.runs[0].blockers));

  // Unlisted tasks (absent from list(), present in get()) and Host-pruned already-settled tasks both settle cleanly
  const applied = await app.projects.reconcileRuns({ projectId, runIds: [runUnlisted, runPrunedSettled], mode: 'apply' }, origin);
  assert.equal(applied.allSettled, true, JSON.stringify(applied, null, 2));
  assert.equal(applied.runs[0].state, 'interrupted');
  assert.equal(applied.runs[0].status, 'settled');
  assert.equal(hostTasks.get('app:hana-math:ctu1').status, 'failed');
  assert.equal(applied.runs[1].state, 'failed');
  assert.equal(applied.runs[1].status, 'settled');
  const savedPruned = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', runPrunedSettled, 'run.json'), 'utf8'));
  assert.equal(savedPruned.delivery.state, 'published');
  assert.equal(savedPruned.sessions[0].abortOutcome, 'idle-confirmed');

  // Unconfirmed session send settles once Host confirms abort/idle
  const okSend = await app.projects.reconcileRuns({ projectId, runIds: [runUnconfirmedSend], mode: 'apply' }, origin);
  assert.equal(okSend.allSettled, true, JSON.stringify(okSend, null, 2));
  assert.equal(okSend.runs[0].status, 'settled');

  // Pruned unsettled core task (tasks.get returns null while coreTaskSettlementPending: true) is refused with ONLY HOST_CORE_TASK_UNCONFIRMED
  const badPruned = await app.projects.reconcileRuns({ projectId, runIds: [runPrunedUnsettled], mode: 'apply' }, origin);
  assert.equal(badPruned.allSettled, false);
  assert.equal(badPruned.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(badPruned.runs[0].missingEvidence, ['HOST_CORE_TASK_UNCONFIRMED']);

  // Restart and confirm settled runs stay settled without re-reconciling
  await app.projects.dispose();
  await app.research.dispose();
  app = await boot();
  const reInspect = await app.projects.reconcileRuns({ projectId, runIds: [runUnlisted, runPrunedSettled], mode: 'inspect' }, origin);
  assert.equal(reInspect.allSettled, true, JSON.stringify(reInspect, null, 2));

  await app.projects.dispose();
  await app.research.dispose();
});
