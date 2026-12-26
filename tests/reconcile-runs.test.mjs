import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { TEAM_TOOL_NAMES } from '../packages/hana-math/project-main-session.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';

const names = ['Iris', 'Rowan', 'Sage', 'Dawn', 'Ash'];
const model = { provider: 'fixture', id: 'model-1' };
async function historyTeam(dataDir, projectId, count) {
  const pool = createPrivatePool({ dataDir, models: { listAvailable: async () => ({ models: [model] }) } });
  const operator = { actor: 'operator', guard() {}, recheck: async () => true };
  const researchers = names.slice(0, count), ids = [];
  for (const romanName of researchers) {
    const person = await pool.saveProfile({ expectedRevision: 0, changes: { romanName, displayName: romanName, model, cost: 1 } }, operator);
    ids.push(person.profileId);
  }
  await pool.authorize({ projectId, researchers, capacity: count, expectedRevision: 0 }, operator);
  const dir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(path.join(dir, 'objectives'), { recursive: true });
  await fs.writeFile(path.join(dir, 'objectives/project.md'), '');
  await fs.writeFile(path.join(dir, 'input.json'), JSON.stringify({ problem: 'Test the bound.' }));
  const contexts = createContextService({ dataDir });
  await contexts.prepare({ projectId, problem: 'Test the bound.', operatorProfile: 'Fixture', workerTask: 'Unassigned' });
  await contexts.prepareProjectWorkspace({ projectId, role: 'main' });
  for (const workerId of ids) await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
  return ids;
}

function savedMain(session) {
  const { sessionId } = session;
  return { ...session, sessionPath: session.path, privatePool: true, state: 'ready', identityConfirmed: true, model,
    toolSelection: { sessionId, requested: TEAM_TOOL_NAMES, resolved: TEAM_TOOL_NAMES, effective: 'current', pendingToolNames: null } };
}

function historyRun(meta, ids) {
  const { workerId: person, projectId, runId: attempt } = meta, romanName = names[ids.indexOf(person)];
  assert.ok(romanName);
  return { ...meta, schemaVersion: 2, assignmentVersion: 1, inbox: [],
    privateAssignment: { kind: 'goal', objectiveId: 'obj-1', version: 1, person, projectId, attempt, romanName },
    selections: { worker: { source: 'private-pool', romanName, agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } } };
}

async function dispatchIris(projects, ctx) {
  const { objectiveId } = await projects.invokeObjective('objective', { action: 'create', title: 'Bounds', statement: 'Check equality.' }, ctx);
  const batch = await projects.invokeObjective('team', { action: 'assign', objectiveId, researchers: ['Iris'] }, ctx);
  assert.equal(batch.researchers[0].state, 'accepted', JSON.stringify(batch));
  return batch.researchers[0];
}

const origin = Object.freeze({ callToken: 'creator-token', sessionPath: '/fixture/creator.jsonl' });
const assistantCtx = Object.freeze({ callToken: 'assistant-token', sessionPath: '/fixture/other-assistant.jsonl' });

function makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, unlistedTaskIds = new Set(), onSend = null }) {
  const creatorSession = { sessionId: 'creator-sid', path: origin.sessionPath, ownerPluginId: null,
    namespace: 'home', visibility: 'public', lifecycle: 'active' };
  const assistantSession = { ...creatorSession, sessionId: 'other-assistant', path: assistantCtx.sessionPath };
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
        const own = TEAM_TOOL_NAMES.filter(name => !name.startsWith('web_'))
          .map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
        const web = ['web_search', 'web_fetch']
          .map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
        return scope === 'all' ? [...web, ...own] : own;
      },
    },
    tasks: {
      async registerHandler() { return () => {}; },
      async create(input) {
        const taskId = `app:hana-math:new-${hostTasks.size + 1}`;
        const parent = input.callToken === origin.callToken ? creatorSession
          : input.callToken === assistantCtx.callToken ? assistantSession : mainSession;
        const row = {
          taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery,
          handlerKey: input.handlerKey, status: 'running', metadata: structuredClone(input.metadata ?? {}),
          ...(input.scope === 'session' ? { parentSessionId: parent.sessionId, parentSessionPath: parent.path } : {}),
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
      async list({ agentId } = {}) {
        if (!agentId) throw Object.assign(new Error('App session list exceeds 32 MiB'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' });
        return { ok: true, sessions: [...hostSessions.values()].filter(s => s.agentId === agentId).map(s => structuredClone(s)) };
      },
      async get(ref) {
        if (ref.scope === 'all' && ref.sessionId === undefined) {
          const external = [creatorSession, assistantSession].find(s => s.path === ref.sessionPath);
          if (external) return { ok: true, session: structuredClone(external) };
        }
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
        return { sessionId, toolNames: [...(mainSession.activeTools ?? TEAM_TOOL_NAMES)], pendingToolNames: null, effective: 'current' };
      },
      async setActiveTools({ sessionId, toolNames }) {
        mainSession.activeTools = [...toolNames];
        return { sessionId, toolNames: [...toolNames], pendingToolNames: null, effective: 'current' };
      },
    },
  };
}

async function workerHistoryFixture(t, [run1, run2, run3]) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-reconcile-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const projectId = 'project-reconcile-01';
  const ids = await historyTeam(dataDir, projectId, 3);
  const mainCwd = path.join(dataDir, 'context/projects', projectId, 'main');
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
    ['sess-w1', { sessionId: 'sess-w1', path: '/fixture/w1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[0]), kind: `math-research:${run1}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true }],
    ['sess-w2', { sessionId: 'sess-w2', path: '/fixture/w2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[1]), kind: `math-research:${run2}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-w3', { sessionId: 'sess-w3', path: '/fixture/w3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[2]), kind: `math-research:${run3}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
  ]);

  // Persist the project and worker run references.
  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(projDir, { recursive: true });
  const workerEntry = (workerId, runId, startState) => ({
    workerId, assignment: { state: 'assigned', sha256: 'a'.repeat(64), taskFile: `context/projects/${projectId}/workers/${workerId}/TASK.md` },
    start: { state: startState, runId }, lastRun: runId, runs: [runId], status: null,
  });
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId, revision: 1, state: 'ready',
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:proj-setup', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    main: savedMain(mainSession),
    startup: { state: 'accepted' }, error: null,
    assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
    researchers: [
      workerEntry(ids[0], run1, 'started'),
      workerEntry(ids[1], run2, 'settled'), workerEntry(ids[2], run3, 'started'),
    ],
  }));

  const writeRun = async (runId, meta) => {
    const dir = path.join(dataDir, 'research/runs', runId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify(historyRun(meta, ids)));
    await fs.writeFile(path.join(dataDir, 'context/projects', projectId, 'workers', meta.workerId, 'run-ref.json'), JSON.stringify({
      schemaVersion: 1, projectId, workerId: meta.workerId, runId,
    }));
  };

  const boot = async ({ onSend = null } = {}) => {
    const sdk = makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, onSend });
    sdk.resources = {}; installResearcherFixture(sdk, agents);
    const contexts = createContextService(sdk);
    const profiles = {
      async getRoleModel(role) {
        return { role, source: 'saved-role', agentId: `hana-math-${role}`, instanceState: 'active', model: { provider: 'fixture', id: 'model-1' } };
      },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
    };
    const sessions = { start() { throw new Error('unexpected session start'); }, async dispose() {} };
    const research = await createResearchService(sdk, {
      contexts, profiles, createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      sessions, literature: { search: async () => ({ results: [] }) },
    });
    const projects = await createProjectService(sdk, {
      contexts, profiles, research,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
    });
    return { sdk, research, projects };
  };

  return { ids, dataDir, projectId, mainSession, hostTasks, hostSessions, writeRun, boot };
}

async function settledHistory(t) {
  const outcomes = [['finished', 'completed'], ['stopped', 'canceled'], ['failed', 'failed']];
  const runIds = outcomes.map(([state]) => `run-history-${state}`);
  const { ids, dataDir, projectId, mainSession, hostTasks, hostSessions, writeRun, boot } = await workerHistoryFixture(t, runIds);
  const factId = 'a'.repeat(16);
  const facts = path.join(dataDir, 'context/projects', projectId, 'shared/fact_graph/facts');
  await fs.mkdir(facts, { recursive: true });
  const factFile = path.join(facts, `${factId}.md`);
  await fs.writeFile(factFile, 'Verified synthetic fact.\n');

  const completed = ({ sessionId, path: sessionPath, agentId, cwd, kind }) => ({
    sessionId, sessionPath, agentId, cwd, kind, active: false, cleanupPending: false, sendPending: false,
    setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested',
    state: 'completed', phase: 'completed', modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null,
  });
  for (const [i, runId] of runIds.entries()) {
    const [state, status] = outcomes[i];
    const taskId = `app:hana-math:t${i + 1}`, coreTaskId = `app:hana-math:ct${i + 1}`;
    hostTasks.get(taskId).status = status;
    hostTasks.set(coreTaskId, { ...hostTasks.get('app:hana-math:ct1'), taskId: coreTaskId, status,
      metadata: { researchRunId: runId, researchTaskKind: 'core-execution' } });
    const worker = hostSessions.get(`sess-w${i + 1}`);
    worker.kind = `math-research:${runId}:0`;
    worker.isStreaming = false;
    const sessions = [{ ...completed(worker), role: 'worker', modelTurn: 1, turnEnded: true }];
    const submissions = [];
    if (state === 'finished') {
      const verifier = { ...worker, sessionId: 'sess-v1', path: '/fixture/v1.jsonl', agentId: 'hana-math-verifier',
        kind: `math-research:${runId}:1`, cwd: path.join(dataDir, 'context/projects', projectId, 'research', runId, 'verifiers/sub-1') };
      hostSessions.set(verifier.sessionId, verifier);
      sessions.push({ ...completed(verifier), role: 'verifier', submissionId: 'sub-1' });
      submissions.push({ submissionId: 'sub-1', state: 'accepted', factId });
    }
    await writeRun(runId, {
      runId, mode: 'project-worker', projectId, workerId: ids[i],
      owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
      taskId, taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: status,
      coreTaskId, coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: status,
      state, phase: state, round: 1, createdAt: 1000, endedAt: 2000, deadlineAt: null,
      finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
      abortOutcome: 'confirmed', cleanupErrors: [], error: state === 'failed' ? { code: 'APP_HOST_ERROR', indeterminate: false } : null,
      schedulePending: false, scheduleIds: [], sessions, submissions, candidateSettlement: null, pendingMutations: [],
      verifiedFactIds: state === 'finished' ? [factId] : [], delivery: { state: 'published', delivered: false },
    });
  }
  const files = [...runIds.map(id => path.join(dataDir, 'research/runs', id, 'run.json')), factFile];
  const readHistory = () => Promise.all(files.map(file => fs.readFile(file)));
  const before = await readHistory();
  const initial = await boot();
  await initial.projects.goal('start', { projectId, authorized: true }, origin);
  await initial.projects.dispose();
  await initial.research.dispose();
  return { dataDir, projectId, mainSession, hostSessions, runIds, factId, boot, readHistory, before };
}

test('after restart, Objective finished, stopped and failed Workers allow Goal resume and a new run without reconciliation', async t => {
  const { projectId, mainSession, runIds, factId, boot, readHistory, before } = await settledHistory(t);
  const sent = Promise.withResolvers();
  const { sdk, projects, research } = await boot({ onSend: sent.resolve });
  const abort = t.mock.method(sdk.sessions, 'abort');
  const fail = t.mock.method(sdk.tasks, 'fail');
  try {
    const resumed = await projects.goal('resume', { projectId }, origin);
    assert.equal(resumed.state, 'active');
    await sent.promise;
    const mainCtx = { callToken: 'main-token', sessionPath: mainSession.path };
    const next = await dispatchIris(projects, mainCtx);
    assert.ok(next.runId && !runIds.includes(next.runId));
    const prior = await research.projectWorkerStatus(projectId, runIds[0]);
    assert.deepEqual(prior.verifiedFactIds, [factId]);
    assert.deepEqual(prior.submissions, [{ submissionId: 'sub-1', state: 'accepted', factId }]);
    assert.equal(abort.mock.callCount(), 0);
    assert.equal(fail.mock.callCount(), 0);
  } finally {
    await projects.dispose();
    await research.dispose();
  }
  assert.deepEqual(await readHistory(), before);
});

test('Objective Worker sessions retired by the App do not require a manual repair to resume', async t => {
  const { projectId, hostSessions, mainSession, boot, readHistory, before } = await settledHistory(t);
  for (const id of ['sess-w1', 'sess-w2', 'sess-w3']) hostSessions.delete(id);
  hostSessions.get('sess-v1').lifecycle = 'archived';
  const { sdk, projects, research } = await boot();
  const abort = t.mock.method(sdk.sessions, 'abort');
  const fail = t.mock.method(sdk.tasks, 'fail');
  try {
    const ctx = { callToken: 'main-token', sessionPath: mainSession.path };
    await assert.rejects(projects.invokeObjective('goal', { action: 'resume' }, ctx), { code: 'PROJECT_TOOL_DENIED' });
    assert.equal((await projects.goal('resume', { projectId }, origin)).state, 'active');
    assert.equal(abort.mock.callCount(), 0);
    assert.equal(fail.mock.callCount(), 0);
    assert.deepEqual(await readHistory(), before);
  } finally {
    await projects.dispose();
    await research.dispose();
  }
});

test('Horizons denies a retired project while an Objective nomination cannot substitute for Verifier settlement', async t => {
  const { projectId, hostSessions, boot, readHistory, before } = await settledHistory(t);
  hostSessions.get('sess-v1').isStreaming = true;
  const { sdk, projects, research } = await boot();
  try {
    const archive = createHorizonArchive({ dataDir: sdk.dataDir });
    const nomination = { action: 'nominate', body: 'An unfinished lead', idempotencyKey: 'unfinished' };
    await assert.rejects(archive.write({ role: 'main', projectId: 'project-retired', agentId: 'main' }, nomination), { code: 'HORIZONS_NOT_FOUND' });
    const { nominationId } = await archive.write({ role: 'main', projectId, agentId: 'main' }, nomination);
    await assertReadOnlyRejection(t, sdk, projects, projectId);
    assert.equal((await archive.read({ role: 'user' }, { action: 'get', nominationId })).status, 'Pending');
    assert.deepEqual(await readHistory(), before);
  } finally { await projects.dispose(); await research.dispose(); }
});

test('a streaming Verifier contradicts Objective completion and blocks resume without changing the Host or journal', async t => {
  const { projectId, hostSessions, boot, readHistory, before } = await settledHistory(t);
  hostSessions.get('sess-v1').isStreaming = true;
  const { sdk, projects, research } = await boot();
  try {
    await assertReadOnlyRejection(t, sdk, projects, projectId);
    assert.deepEqual(await readHistory(), before);
  } finally {
    await projects.dispose();
    await research.dispose();
  }
});

async function assertReadOnlyRejection(t, sdk, projects, projectId) {
  const abort = t.mock.method(sdk.sessions, 'abort');
  const fail = t.mock.method(sdk.tasks, 'fail');
  const unschedule = t.mock.method(sdk.tasks, 'unschedule');
  await assert.rejects(projects.goal('resume', { projectId }, origin), { code: 'PROJECT_WORKER_UNSETTLED' });
  assert.equal(abort.mock.callCount(), 0);
  assert.equal(fail.mock.callCount(), 0);
  assert.equal(unschedule.mock.callCount(), 0);
}

test('an authorized repair can close a failed pre-review submission without registering or deleting it', async t => {
  const { projectId, runIds, boot, before, dataDir } = await settledHistory(t);
  const runId = runIds[2], dir = path.join(dataDir, 'research/runs', runId);
  const m = JSON.parse(before[2]), worker = m.sessions[0];
  Object.assign(worker, { submitted: true, state: 'stopped', phase: 'stopped', abortOutcome: 'aborted' });
  m.error.code = 'CANDIDATE_OTHER_FENCE';
  const submissionId = 'submission-test', candidateFile = `research/runs/${runId}/submissions/${submissionId}/candidate.json`;
  m.submissions.push({ submissionId, state: 'pending', candidateFile, assignmentVersion: m.assignmentVersion,
    workerSessionId: worker.sessionId, workerAgentId: worker.agentId });
  const original = JSON.stringify({ proof: 'This unreviewed draft must survive.' });
  await fs.mkdir(path.dirname(path.join(dataDir, candidateFile)), { recursive: true });
  await fs.writeFile(path.join(dataDir, candidateFile), original);
  const file = path.join(dir, 'run.json');
  for (const reviewing of [true, false]) {
    const input = structuredClone(m);
    if (reviewing) input.submissions[0].reportFile = 'already-started';
    await fs.writeFile(file, JSON.stringify(input));
    const { projects, research } = await boot();
    const reconcile = mode => projects.reconcileRuns({ projectId, runIds: [runId], mode }, origin);
    try {
      assert.equal((await reconcile('inspect')).allSettled, false);
      assert.deepEqual(JSON.parse(await fs.readFile(file)), input);
      if (reviewing) {
        const reviewed = await reconcile('apply');
        assert.equal(reviewed.allSettled, true, JSON.stringify(reviewed));
        const savedReviewed = JSON.parse(await fs.readFile(file));
        assert.equal(savedReviewed.state, 'failed');
        assert.equal(savedReviewed.submissions[0].state, 'not-recorded');
        assert.deepEqual(savedReviewed.verifiedFactIds, []);
        assert.equal(await fs.readFile(path.join(dataDir, candidateFile), 'utf8'), original);
        assert.equal((await projects.goal('resume', { projectId }, origin)).state, 'active');
        continue;
      }
      const result = await reconcile('apply');
      assert.equal(result.allSettled, true);
      assert.deepEqual(result.runs[0].mutationAttempts, { scheduleRemove: 0, sessionAbort: 0, taskFail: 0 });
      assert.equal((await reconcile('apply')).runs[0].status, 'already-settled');
      const saved = JSON.parse(await fs.readFile(file));
      assert.equal(saved.state, 'failed');
      assert.equal(saved.submissions[0].state, 'not-recorded');
      assert.deepEqual(saved.verifiedFactIds, []);
      assert.equal(await fs.readFile(path.join(dataDir, candidateFile), 'utf8'), original);
      assert.equal((await projects.goal('resume', { projectId }, origin)).state, 'active');
    } finally { await projects.dispose(); await research.dispose(); }
  }
});

test('A stopped Objective with a pre-Core pending submission auto-heals on creator resume, while damaged candidate receipt or sendingInput stays blocked until reconcile_runs(apply)', async t => {
  const { projectId, runIds, boot, readHistory, before, dataDir } = await settledHistory(t);
  const runId = runIds[1], file = path.join(dataDir, 'research/runs', runId, 'run.json');
  // Pre-Core unverified draft submission auto-heals on creator resume (marks not-recorded, never Fact)
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(before[1]), submissions: [{ submissionId: 'sub-pending', state: 'pending' }] }));
  {
    const { projects, research } = await boot();
    try {
      const inspected = await projects.reconcileRuns({ projectId, runIds: [runId], mode: 'inspect' }, origin);
      assert.equal(inspected.allSettled, false);
      assert.ok(inspected.runs[0].blockers.some(b => b.code === 'SUBMISSION_UNSETTLED'));
      assert.equal((await projects.goal('resume', { projectId }, origin)).state, 'active');
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      assert.equal(saved.submissions[0].state, 'not-recorded');
      assert.deepEqual(saved.verifiedFactIds, []);
    } finally { await projects.dispose(); await research.dispose(); }
  }
  for (const patch of [
    { candidateSettlement: { submissionId: 'sub-pending', stage: 'canonical-readback' } },
    { candidateSettlement: {} },
    { sendingInput: { count: 1 } },
  ]) {
    await fs.writeFile(file, JSON.stringify({ ...JSON.parse(before[1]), ...patch }));
    const initial = await readHistory();
    const { sdk, projects, research } = await boot();
    try {
      // Automatic resume still refuses without mutating Host or disk.
      await assertReadOnlyRejection(t, sdk, projects, projectId);
      assert.deepEqual(await readHistory(), initial);
      const inspected = await projects.reconcileRuns({ projectId, runIds: [runId], mode: 'inspect' }, origin);
      assert.equal(inspected.allSettled, false);
      // Explicit operator apply verifies Host idleness, clears blockers, and unlocks resume.
      const { runs: [row] } = await projects.reconcileRuns({ projectId, runIds: [runId], mode: 'apply' }, origin);
      assert.equal(row.status, 'settled', JSON.stringify(row));
      assert.equal(row.settled, true);
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      assert.equal(saved.candidateSettlement, null);
      assert.equal(saved.sendingInput, undefined);
      assert.deepEqual(saved.verifiedFactIds, []);
      assert.equal((await projects.goal('resume', { projectId }, origin)).state, 'active');
    } finally { await projects.dispose(); await research.dispose(); }
  }
});

test('reconcile_runs inspects blockers, settles dirty stopped runs and failed APP_HOST_ERROR run, persists across restart, unblocks doctor and math_goal resume', async t => {
  const run1 = 'run-dirty-stopped-1';
  const run2 = 'run-failed-host-2';
  const run3 = 'run-insufficient-3';
  const { ids, dataDir, projectId, mainSession, hostTasks, hostSessions, writeRun, boot } = await workerHistoryFixture(t, [run1, run2, run3]);

  // Run 1: mirrors real stopped/finalizing run with pending coreTask, active session, unrecorded submission
  await writeRun(run1, {
    runId: run1, mode: 'project-worker', projectId, workerId: ids[0],
    taskId: 'app:hana-math:t1', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ct1', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-w1', sessionPath: '/fixture/w1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[0]), kind: `math-research:${run1}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [{ submissionId: 'sub-1', state: 'not-recorded' }],
    candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  // Run 2: mirrors real failed/APP_HOST_ERROR run with cleanupErrors and naturally completed session
  await writeRun(run2, {
    runId: run2, mode: 'project-worker', projectId, workerId: ids[1],
    taskId: 'app:hana-math:t2', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ct2', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'failed', phase: 'failed', round: 1, createdAt: 1000, endedAt: 2000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'confirmed', cleanupErrors: [{ code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' }],
    error: { code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' },
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed', schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-w2', sessionPath: '/fixture/w2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[1]), kind: `math-research:${run2}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'completed', phase: 'completed', modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null, modelTurn: 1, turnEnded: true }],
    submissions: [{ submissionId: 'sub-2', state: 'accepted', factId: 'a'.repeat(16) }],
    candidateSettlement: null, pendingMutations: [], verifiedFactIds: ['a'.repeat(16)], delivery: { state: 'published', delivered: false },
  });

  // Run 3: missing core task on Host => settles once evicted in explicit apply
  await writeRun(run3, {
    runId: run3, mode: 'project-worker', projectId, workerId: ids[2],
    taskId: 'app:hana-math:t3', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ct3', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-w3', sessionPath: '/fixture/w3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[2]), kind: `math-research:${run3}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  let app = await boot();
  const mainCtx = { callToken: 'main-token', sessionPath: mainSession.path };

  // 1. Only external operators can reconcile. Main retains read-only diagnostics.
  const workerOwnedCtx = { callToken: 'worker-token', sessionPath: hostSessions.get('sess-w1').path };
  await assert.rejects(app.projects.reconcileRuns({ projectId, mode: 'inspect' }, workerOwnedCtx), { code: 'PROJECT_OWNER_DENIED' });
  const assistantInspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, assistantCtx);
  assert.equal(assistantInspected.allSettled, false);
  for (const mode of ['inspect', 'apply']) await assert.rejects(app.projects.reconcileRuns({ projectId, mode }, mainCtx), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(assistantInspected.runs.find(r => r.runId === run1).status, 'needs-reconcile');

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
  for (const expected of ['FINALIZING_PENDING', 'PHASE_MISMATCH', 'ENDED_AT_MISSING', 'ABORT_OUTCOME_UNCONFIRMED', 'CORE_TASK_SETTLEMENT_PENDING', 'SESSION_UNSETTLED']) {
    assert.ok(i1Codes.has(expected), `expected blocker ${expected} in ${JSON.stringify(i1.blockers)}`);
  }

  // 4a. Active listed Core task whose fail() rejects reports insufficient-evidence (even on explicit apply)
  //     because Host positively confirmed the Core task is still running; once evicted/missing, apply settles cleanly.
  hostTasks.set('app:hana-math:ct3', { taskId: 'app:hana-math:ct3', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running', metadata: { researchRunId: run3, researchTaskKind: 'core-execution' } });
  const failTaskOrig = app.sdk.tasks.fail;
  app.sdk.tasks.fail = async (taskId, reason) => {
    if (taskId === 'app:hana-math:ct3') throw Object.assign(new Error('Host busy'), { code: 'APP_HOST_ERROR' });
    return failTaskOrig(taskId, reason);
  };
  const badApply = await app.projects.reconcileRuns({ projectId, runIds: [run3], mode: 'apply' }, origin);
  assert.equal(badApply.allSettled, false);
  assert.equal(badApply.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(badApply.runs[0].missingEvidence, ['HOST_CORE_TASK_UNCONFIRMED']);
  app.sdk.tasks.fail = failTaskOrig;

  // 4b. Once ct3 is evicted/missing on Host, apply on run3 settles cleanly without deadlocking
  hostTasks.delete('app:hana-math:ct3');
  const applied3 = await app.projects.reconcileRuns({ projectId, runIds: [run3], mode: 'apply' }, origin);
  assert.equal(applied3.allSettled, true, JSON.stringify(applied3, null, 2));
  assert.equal(applied3.runs[0].status, 'settled');
  assert.deepEqual(applied3.runs[0].missingEvidence, []);

  // 5. apply on run1 and run2 settles both, preserves true terminal states (stopped / failed), never promotes an unrecorded submission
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

  // 7. Repeat apply on run3 is idempotent, restart App, verify persistence + doctor + Goal resume readiness
  const repeat3 = await app.projects.reconcileRuns({ projectId, runIds: [run3], mode: 'apply' }, origin);
  assert.equal(repeat3.allSettled, true);
  assert.equal(repeat3.runs[0].status, 'already-settled');

  await app.projects.dispose();
  await app.research.dispose();

  // After restart, doctor loads the settled runs on demand.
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

  // External Goal recovery must preserve the failed run and allow a fresh assignment.
  const goalStarted = await app.projects.goal('start', { projectId, authorized: true }, origin);
  assert.equal(goalStarted.state, 'active');
  await app.projects.dispose();
  await app.research.dispose();

  // After another restart, explicitly resume the parked Goal via math_goal.
  let resolveResumeSend;
  const resumeSent = new Promise(resolve => { resolveResumeSend = resolve; });
  app = await boot({ onSend: ref => resolveResumeSend(ref) });
  const resumed = await app.projects.goal('resume', { projectId }, origin);
  assert.equal(resumed.state, 'active');
  // Wait for the resumed Goal's initial kick steer message to reach Main before Main starts a Worker
  await resumeSent;

  const liveRun = await dispatchIris(app.projects, mainCtx);
  assert.ok(liveRun.runId && liveRun.runId !== run1);
  const liveReconcile = await app.projects.reconcileRuns({ projectId, runIds: [liveRun.runId], mode: 'apply' }, origin);
  assert.equal(liveReconcile.allSettled, false);
  assert.equal(liveReconcile.runs[0].status, 'blocked');
  assert.ok(liveReconcile.runs[0].missingEvidence.includes('RUN_ACTIVE'), JSON.stringify(liveReconcile.runs[0]));

  await app.projects.dispose();
  await app.research.dispose();
});

test('reconcile_runs handles Host-unlisted tasks, pruned settled tasks, pruned unsettled tasks, and unconfirmed session sends', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-reconcile-edge-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const projectId = 'project-reconcile-edge-02';
  const ids = await historyTeam(dataDir, projectId, 4);
  const mainCwd = path.join(dataDir, 'context/projects', projectId, 'main');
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
    // ctu4 is absent from Host while coreTaskSettlementPending is true => settles once evicted in explicit apply
  ]);
  // Simulate Host tasks.list() omitting older archived/unlisted tasks while tasks.get() still returns them
  const unlistedTaskIds = new Set(['app:hana-math:tu1', 'app:hana-math:ctu1']);
  const hostSchedules = new Map();
  const hostSessions = new Map([
    [mainSession.sessionId, mainSession],
    ['sess-e1', { sessionId: 'sess-e1', path: '/fixture/e1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[0]), kind: `math-research:${runUnlisted}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-e2', { sessionId: 'sess-e2', path: '/fixture/e2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[1]), kind: `math-research:${runPrunedSettled}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-e3', { sessionId: 'sess-e3', path: '/fixture/e3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[2]), kind: `math-research:${runUnconfirmedSend}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true }],
    ['sess-e4', { sessionId: 'sess-e4', path: '/fixture/e4.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[3]), kind: `math-research:${runPrunedUnsettled}:worker`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
  ]);

  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(projDir, { recursive: true });
  const workerEntry = (workerId, runId, startState) => ({
    workerId, assignment: { state: 'assigned', sha256: 'b'.repeat(64), taskFile: `context/projects/${projectId}/workers/${workerId}/TASK.md` },
    start: { state: startState, runId }, lastRun: runId, runs: [runId], status: null,
  });
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId, revision: 1, state: 'ready',
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:proj-setup-2', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    main: savedMain(mainSession),
    startup: { state: 'accepted' }, error: null,
    researchers: [
      workerEntry(ids[0], runUnlisted, 'started'),
      workerEntry(ids[1], runPrunedSettled, 'settled'),
      workerEntry(ids[2], runUnconfirmedSend, 'started'),
      workerEntry(ids[3], runPrunedUnsettled, 'started'),
    ],
  }));

  const writeRun = async (runId, meta) => {
    const dir = path.join(dataDir, 'research/runs', runId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify(historyRun(meta, ids)));
    await fs.writeFile(path.join(dataDir, 'context/projects', projectId, 'workers', meta.workerId, 'run-ref.json'), JSON.stringify({
      schemaVersion: 1, projectId, workerId: meta.workerId, runId,
    }));
  };

  await writeRun(runUnlisted, {
    runId: runUnlisted, mode: 'project-worker', projectId, workerId: ids[0],
    taskId: 'app:hana-math:tu1', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ctu1', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'interrupted', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'INTERRUPTED', indeterminate: false, message: 'INTERRUPTED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e1', sessionPath: '/fixture/e1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[0]), kind: `math-research:${runUnlisted}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(runPrunedSettled, {
    runId: runPrunedSettled, mode: 'project-worker', projectId, workerId: ids[1],
    taskId: 'app:hana-math:pruned-t2', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:pruned-ct2', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'failed', phase: 'failed', round: 1, createdAt: 1000, endedAt: 2000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'confirmed', cleanupErrors: [{ code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' }],
    error: { code: 'APP_HOST_ERROR', indeterminate: false, message: 'APP_HOST_ERROR' },
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed', schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e2', sessionPath: '/fixture/e2.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[1]), kind: `math-research:${runPrunedSettled}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'completed', phase: 'completed', modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null, modelTurn: 1, turnEnded: true }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'published', delivered: false },
  });

  await writeRun(runUnconfirmedSend, {
    runId: runUnconfirmedSend, mode: 'project-worker', projectId, workerId: ids[2],
    taskId: 'app:hana-math:tu3', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:ctu3', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e3', sessionPath: '/fixture/e3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[2]), kind: `math-research:${runUnconfirmedSend}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'unconfirmed', abortOutcome: 'not-requested', state: 'running', phase: 'send' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(runPrunedUnsettled, {
    runId: runPrunedUnsettled, mode: 'project-worker', projectId, workerId: ids[3],
    taskId: 'app:hana-math:tu4', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:pruned-ct4', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'stopped', phase: 'finalizing', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: true, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: { code: 'ROOT_TASK_CANCELLED', indeterminate: false, message: 'ROOT_TASK_CANCELLED' },
    taskCreatePending: false, taskSettlementPending: false, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-e4', sessionPath: '/fixture/e4.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[3]), kind: `math-research:${runPrunedUnsettled}:worker`, active: false, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  const boot = async () => {
    const sdk = makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, unlistedTaskIds });
    sdk.resources = {}; installResearcherFixture(sdk, agents);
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
        return { role, source: 'saved-role', agentId: `hana-math-${role}`, instanceState: 'active', model: { provider: 'fixture', id: 'model-1' } };
      },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
    };
    const sessions = { start() { throw new Error('unexpected session start'); }, async dispose() {} };
    const research = await createResearchService(sdk, {
      contexts, profiles, createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      sessions, literature: { search: async () => ({ results: [] }) },
    });
    const projects = await createProjectService(sdk, {
      contexts, profiles, research,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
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

  const send = await app.projects.reconcileRuns({ projectId, runIds: [runUnconfirmedSend], mode: 'apply' }, origin);
  assert.equal(send.allSettled, true, JSON.stringify(send));
  assert.equal(send.runs[0].status, 'settled');
  assert.equal(hostSessions.get('sess-e3').aborted, true);

  // Pruned unsettled core task (tasks.get returns null while coreTaskSettlementPending: true) settles cleanly on explicit apply
  const settledPruned = await app.projects.reconcileRuns({ projectId, runIds: [runPrunedUnsettled], mode: 'apply' }, origin);
  assert.equal(settledPruned.allSettled, true, JSON.stringify(settledPruned, null, 2));
  assert.equal(settledPruned.runs[0].status, 'settled');
  assert.deepEqual(settledPruned.runs[0].missingEvidence, []);

  // Restart retains all four settlements cleanly (including evicted runPrunedUnsettled).
  await app.projects.dispose();
  await app.research.dispose();
  app = await boot();
  const reInspect = await app.projects.reconcileRuns({ projectId, runIds: [runUnlisted, runPrunedSettled, runUnconfirmedSend, runPrunedUnsettled], mode: 'inspect' }, origin);
  assert.equal(reInspect.allSettled, true, JSON.stringify(reInspect));
  assert.deepEqual(reInspect.runs.map(row => row.settled), [true, true, true, true]);

  await app.projects.dispose();
  await app.research.dispose();
});

test('reconcile_runs settles deferred runs including pending verification and unconfirmed sends once Host confirms idle/aborted', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-reconcile-active-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));

  const projectId = 'project-reconcile-active-03';
  const ids = await historyTeam(dataDir, projectId, 5);
  const mainCwd = path.join(dataDir, 'context/projects', projectId, 'main');
  const mainSession = {
    sessionId: 'main-sid-3', path: '/fixture/main-active.jsonl', agentId: 'hana-math-main',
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

  const run1 = 'run-pre-restart-working-1';
  const run2 = 'run-pre-restart-verifying-2';
  const run3 = 'run-pre-restart-send-pending-3';
  const run4 = 'run-pre-restart-queued-4';
  const run5 = 'run-pre-restart-still-live-5';

  const hostTasks = new Map([
    ['app:hana-math:ta1', { taskId: 'app:hana-math:ta1', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'running', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run1 } }],
    ['app:hana-math:cta1', { taskId: 'app:hana-math:cta1', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running', metadata: { researchRunId: run1, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:ta2', { taskId: 'app:hana-math:ta2', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'aborted', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run2 } }],
    ['app:hana-math:cta2', { taskId: 'app:hana-math:cta2', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running', metadata: { researchRunId: run2, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:ta3', { taskId: 'app:hana-math:ta3', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'canceled', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run3 } }],
    ['app:hana-math:cta3', { taskId: 'app:hana-math:cta3', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: run3, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:ta4', { taskId: 'app:hana-math:ta4', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'running', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run4 } }],
    ['app:hana-math:ta5', { taskId: 'app:hana-math:ta5', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'running', parentSessionId: mainSession.sessionId, parentSessionPath: mainSession.path, metadata: { researchRunId: run5 } }],
    ['app:hana-math:cta5', { taskId: 'app:hana-math:cta5', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running', metadata: { researchRunId: run5, researchTaskKind: 'core-execution' } }],
  ]);
  const hostSchedules = new Map([
    ['sched-stale-4', { scheduleId: 'sched-stale-4', pluginId: 'hana-math', scope: 'app', handlerKey: 'math-research-once', payload: { runId: run4, nonce: 'old' }, enabled: true, runAt: 1000, intervalMs: null }],
  ]);
  const verifierCwd2 = path.join(dataDir, 'context/projects', projectId, 'research', run2, 'verifiers', 'sub-w2');
  const hostSessions = new Map([
    [mainSession.sessionId, mainSession],
    ['sess-a1', { sessionId: 'sess-a1', path: '/fixture/a1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[0]), kind: `math-research:${run1}:0`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true }],
    ['sess-a2-w', { sessionId: 'sess-a2-w', path: '/fixture/a2-w.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[1]), kind: `math-research:${run2}:0`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-a2-v', { sessionId: 'sess-a2-v', path: '/fixture/a2-v.jsonl', agentId: 'hana-math-verifier', cwd: verifierCwd2, kind: `math-research:${run2}:1`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true }],
    ['sess-a3', { sessionId: 'sess-a3', path: '/fixture/a3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[2]), kind: `math-research:${run3}:0`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: false }],
    ['sess-a5', { sessionId: 'sess-a5', path: '/fixture/a5.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[4]), kind: `math-research:${run5}:0`, namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', isStreaming: true, refuseAbort: true }],
  ]);

  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(projDir, { recursive: true });
  const workerEntry = (workerId, runId) => ({
    workerId, assignment: { state: 'assigned', sha256: 'c'.repeat(64), taskFile: `context/projects/${projectId}/workers/${workerId}/TASK.md` },
    start: { state: 'started', runId }, lastRun: runId, runs: [runId], status: null,
  });
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId, revision: 1, state: 'ready',
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:proj-setup-3', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    main: savedMain(mainSession),
    startup: { state: 'accepted' }, error: null,
    researchers: [
      workerEntry(ids[0], run1),
      workerEntry(ids[1], run2),
      workerEntry(ids[2], run3),
      workerEntry(ids[3], run4),
      workerEntry(ids[4], run5),
    ],
  }));

  // Write a pre-restart active Goal (surfaces as blocked / historicalDeferred after restart)
  const goalDir = path.join(dataDir, 'research/main-controls');
  await fs.mkdir(goalDir, { recursive: true });
  await fs.writeFile(path.join(goalDir, `${projectId}.json`), JSON.stringify({
    schemaVersion: 2, projectId, goalId: 'goal-pre-restart-03', revision: 2, generation: 1,
    state: 'active', authorization: { explicit: true, at: 1000 },
    main: { privatePool: true, sessionId: mainSession.sessionId, sessionPath: mainSession.path, agentId: mainSession.agentId, cwd: mainSession.cwd, kind: mainSession.kind, identityConfirmed: true },
    nextControlAt: 1000 + 1800000, nextAuditAt: 1000 + 14400000, lastAuditAt: null,
    due: { control: null, audit: null },
    waiting: false, continueRequested: false, send: null, lateDelivery: null, alarm: null,
    workerStop: { state: 'not-requested', cleanupPending: null }, completion: null, error: null,
  }));

  const writeRun = async (runId, meta) => {
    const dir = path.join(dataDir, 'research/runs', runId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify(historyRun(meta, ids)));
    await fs.writeFile(path.join(dataDir, 'context/projects', projectId, 'workers', meta.workerId, 'run-ref.json'), JSON.stringify({
      schemaVersion: 1, projectId, workerId: meta.workerId, runId,
    }));
  };

  await writeRun(run1, {
    runId: run1, mode: 'project-worker', projectId, workerId: ids[0],
    taskId: 'app:hana-math:ta1', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:cta1', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'running', phase: 'working', round: 2, createdAt: 1000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: null,
    taskCreatePending: false, taskSettlementPending: true, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-a1', sessionPath: '/fixture/a1.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[0]), kind: `math-research:${run1}:0`, active: true, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(run2, {
    runId: run2, mode: 'project-worker', projectId, workerId: ids[1],
    taskId: 'app:hana-math:ta2', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:cta2', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'running', phase: 'verifying', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: null,
    taskCreatePending: false, taskSettlementPending: true, schedulePending: false, scheduleIds: [],
    sessions: [
      { role: 'worker', sessionId: 'sess-a2-w', sessionPath: '/fixture/a2-w.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[1]), kind: `math-research:${run2}:0`, active: true, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' },
      { role: 'verifier', submissionId: 'sub-w2', sessionId: 'sess-a2-v', sessionPath: '/fixture/a2-v.jsonl', agentId: 'hana-math-verifier', cwd: verifierCwd2, kind: `math-research:${run2}:1`, active: true, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' },
    ],
    submissions: [{ submissionId: 'sub-w2', state: 'verifying' }],
    candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(run3, {
    runId: run3, mode: 'project-worker', projectId, workerId: ids[2],
    taskId: 'app:hana-math:ta3', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:cta3', coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    state: 'running', phase: 'working', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: null,
    taskCreatePending: false, taskSettlementPending: true, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-a3', sessionPath: '/fixture/a3.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[2]), kind: `math-research:${run3}:0`, active: true, cleanupPending: false, sendPending: true, setupPending: false, finalizing: false, sendState: 'pending', abortOutcome: 'not-requested', state: 'running', phase: 'send' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(run4, {
    runId: run4, mode: 'project-worker', projectId, workerId: ids[3],
    taskId: null, owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: null, coreTaskCreatePending: false, coreTaskSettlementPending: false,
    state: 'queued', phase: 'queued', round: 0, createdAt: 1000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: null,
    taskCreatePending: true, taskSettlementPending: true, schedulePending: false, scheduleIds: ['sched-stale-4'],
    sessions: [{ role: 'worker', sessionId: null, sessionPath: null, agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[3]), kind: `math-research:${run4}:0`, active: true, cleanupPending: false, sendPending: false, setupPending: true, finalizing: false, sendState: 'not-sent', abortOutcome: 'not-requested', state: 'creating' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  await writeRun(run5, {
    runId: run5, mode: 'project-worker', projectId, workerId: ids[4],
    taskId: 'app:hana-math:ta5', owner: { sessionId: mainSession.sessionId, sessionPath: mainSession.path },
    coreTaskId: 'app:hana-math:cta5', coreTaskCreatePending: false, coreTaskSettlementPending: true,
    state: 'running', phase: 'working', round: 1, createdAt: 1000, deadlineAt: null,
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null, indeterminate: false,
    abortOutcome: 'not-requested', cleanupErrors: [], error: null,
    taskCreatePending: false, taskSettlementPending: true, schedulePending: false, scheduleIds: [],
    sessions: [{ role: 'worker', sessionId: 'sess-a5', sessionPath: '/fixture/a5.jsonl', agentId: 'hana-math-worker', cwd: path.join(dataDir, 'context/projects', projectId, 'workers', ids[4]), kind: `math-research:${run5}:0`, active: true, cleanupPending: false, sendPending: false, setupPending: false, finalizing: false, sendState: 'accepted', abortOutcome: 'not-requested', state: 'running', phase: 'awaiting-agent-end' }],
    submissions: [], candidateSettlement: null, pendingMutations: [], verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
  });

  const boot = async ({ onSend = null } = {}) => {
    const sdk = makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, onSend });
    sdk.resources = {}; installResearcherFixture(sdk, agents);
    const origAbort = sdk.sessions.abort;
    sdk.sessions.abort = async (ref) => {
      const row = [...hostSessions.values()].find(s => (ref.sessionId && s.sessionId === ref.sessionId) || (ref.sessionPath && s.path === ref.sessionPath));
      if (row?.refuseAbort) return { ok: true, aborted: false, sessionId: row.sessionId, path: row.path };
      return origAbort(ref);
    };
    const contexts = createContextService(sdk);
    const profiles = {
      async getRoleModel(role) {
        return { role, source: 'saved-role', agentId: `hana-math-${role}`, instanceState: 'active', model: { provider: 'fixture', id: 'model-1' } };
      },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
    };
    const sessions = { start() { throw new Error('unexpected session start'); }, async dispose() {} };
    const research = await createResearchService(sdk, {
      contexts, profiles, createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      sessions, literature: { search: async () => ({ results: [] }) },
    });
    const projects = await createProjectService(sdk, {
      contexts, profiles, research,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
    });
    return { sdk, research, projects };
  };

  let app = await boot();

  // A force stop cannot substitute for evidence on restart.
  await app.projects.stop({ projectId, force: true }, origin);
  const readHistory = () => Promise.all([run1, run2, run3, run4, run5].map(id => fs.readFile(path.join(dataDir, 'research/runs', id, 'run.json'))));
  const before = await readHistory();
  await assertReadOnlyRejection(t, app.sdk, app.projects, projectId);
  assert.deepEqual(await readHistory(), before);

  // Inspect identifies pre-restart active runs with deferredHistory: true
  const inspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
  assert.equal(inspected.allSettled, false);
  const w2Inspect = inspected.runs.find(r => r.runId === run2);
  assert.ok(w2Inspect.blockers.some(b => b.code === 'RUN_ACTIVE' && b.deferredHistory === true), JSON.stringify(w2Inspect.blockers));
  assert.ok(w2Inspect.blockers.some(b => b.code === 'SUBMISSION_UNSETTLED' && b.state === 'verifying'), JSON.stringify(w2Inspect.blockers));

  // Host confirmation settles runs 1, 2, 3, and 4 once Host confirms abort/idle. Run 5 still streams (refuseAbort).
  const firstApply = await app.projects.reconcileRuns({ projectId, mode: 'apply' }, origin);
  assert.equal(firstApply.allSettled, false);
  assert.equal(firstApply.projectUpdated, true);
  for (const rid of [run1, run2, run3, run4]) {
    const row = firstApply.runs.find(r => r.runId === rid);
    assert.equal(row.status, 'settled', JSON.stringify(row));
    assert.equal(row.state, 'interrupted', JSON.stringify(row));
    assert.equal(row.error?.code, 'INTERRUPTED');
    assert.deepEqual(row.blockers, [], JSON.stringify(row.blockers));
  }
  const r5Blocked = firstApply.runs.find(r => r.runId === run5);
  assert.equal(r5Blocked.status, 'insufficient-evidence');
  assert.deepEqual(r5Blocked.missingEvidence, ['HOST_SESSIONS_UNCONFIRMED']);

  // Verify run5 was NOT mutated on disk while evidence was insufficient
  const disk5StillRunning = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', run5, 'run.json'), 'utf8'));
  assert.equal(disk5StillRunning.state, 'running');

  // Verify run2 aborted its orphaned verifier and marked sub-w2 not-recorded (never promoted to Fact), and run3 cleared sendPending.
  const disk2 = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', run2, 'run.json'), 'utf8'));
  assert.equal(disk2.submissions[0].state, 'not-recorded');
  assert.deepEqual(disk2.verifiedFactIds, []);
  assert.equal(hostSessions.get('sess-a2-v').aborted, true);
  assert.equal(hostTasks.get('app:hana-math:cta2').status, 'failed');
  const disk3 = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', run3, 'run.json'), 'utf8'));
  assert.equal(disk3.sessions[0].sendPending, false);
  assert.equal(disk3.sessions[0].sendState, 'unconfirmed');

  // Verify the queued run backfilled taskId, cleared stale schedule, and removed never-created phantom session
  const disk4 = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', run4, 'run.json'), 'utf8'));
  assert.equal(disk4.taskId, 'app:hana-math:ta4');
  assert.deepEqual(disk4.sessions, []);
  assert.equal(hostSchedules.has('sched-stale-4'), false);
  assert.equal(hostTasks.get('app:hana-math:ta4').status, 'failed');

  // Once Host stops streaming sess-a5, applying run5 settles cleanly
  hostSessions.get('sess-a5').refuseAbort = false;
  const secondApply = await app.projects.reconcileRuns({ projectId, runIds: [run5], mode: 'apply' }, origin);
  assert.equal(secondApply.allSettled, true, JSON.stringify(secondApply, null, 2));
  assert.equal(secondApply.runs[0].state, 'interrupted');
  assert.equal(hostSessions.get('sess-a5').aborted, true);

  await app.projects.dispose(); await app.research.dispose();
  app = await boot();
  const postRestart = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
  assert.equal(postRestart.allSettled, true, JSON.stringify(postRestart));
  assert.equal((await app.projects.goal('resume', { projectId }, origin)).state, 'active');
  await app.projects.dispose();
  await app.research.dispose();
});
