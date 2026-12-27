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

function makeSdk(dataDir, { hostTasks, hostSessions, hostSchedules, agents, mainSession, onSend = null }) {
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
      async list() { return [...hostTasks.values()].map(t => structuredClone(t)); },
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
  return { dataDir, projectId, mainSession, hostSessions, hostTasks, runIds, factId, boot, readHistory, before };
}

test('after restart, Objective finished, stopped and failed Workers allow Goal resume and a new run without reconciliation', async t => {
  const { projectId, mainSession, hostSessions, runIds, factId, boot, readHistory, before } = await settledHistory(t);
  hostSessions.delete('sess-w2');
  hostSessions.get('sess-v1').lifecycle = 'archived';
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
    const live = await projects.reconcileRuns({ projectId, runIds: [next.runId], mode: 'apply' }, origin);
    assert.equal(live.allSettled, false);
    assert.ok(live.runs[0].missingEvidence.includes('RUN_ACTIVE'));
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
  await fs.writeFile(file, JSON.stringify(m));
  const { projects, research } = await boot();
  try {
    const reconcile = mode => projects.reconcileRuns({ projectId, runIds: [runId], mode }, origin);
    assert.equal((await reconcile('inspect')).allSettled, false);
    assert.deepEqual(JSON.parse(await fs.readFile(file)), m);
    assert.equal((await reconcile('apply')).allSettled, true);
    const saved = JSON.parse(await fs.readFile(file));
    assert.equal(saved.state, 'failed');
    assert.equal(saved.submissions[0].state, 'not-recorded');
    assert.deepEqual(saved.verifiedFactIds, []);
    assert.equal(await fs.readFile(path.join(dataDir, candidateFile), 'utf8'), original);
  } finally { await projects.dispose(); await research.dispose(); }
});

test('resume keeps unreviewed work out of the graph and requires evidence for a pending registration', async t => {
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
  const candidateSettlement = { submissionId: 'sub-pending', stage: 'canonical-readback' };
  await fs.writeFile(file, JSON.stringify({ ...JSON.parse(before[1]), candidateSettlement }));
  const initial = await readHistory();
  const { sdk, projects, research } = await boot();
  try {
    await assertReadOnlyRejection(t, sdk, projects, projectId);
    assert.deepEqual(await readHistory(), initial);
    const result = await projects.reconcileRuns({ projectId, runIds: [runId], mode: 'apply' }, origin);
    assert.equal(result.allSettled, true);
    assert.deepEqual(JSON.parse(await fs.readFile(file)).verifiedFactIds, []);
    assert.equal((await projects.goal('resume', { projectId }, origin)).state, 'active');
  } finally { await projects.dispose(); await research.dispose(); }
});

test('a restarted project cannot close a running Verifier until the Host confirms it has stopped', async t => {
  const { projectId, runIds, before, hostSessions, hostTasks, dataDir, boot } = await settledHistory(t);
  const run = JSON.parse(before[0]);
  Object.assign(run, { state: 'running', phase: 'verifying', endedAt: null, verifiedFactIds: [],
    taskSettlementPending: true, coreTaskSettlementPending: true, delivery: { state: 'pending', delivered: false },
    submissions: [{ submissionId: 'sub-1', state: 'verifying' }] });
  delete run.taskTerminalExpected;
  delete run.coreTaskTerminalExpected;
  Object.assign(run.sessions[1], { state: 'running', phase: 'awaiting-agent-end', active: true });
  const verifier = hostSessions.get('sess-v1');
  verifier.isStreaming = true;
  hostTasks.get(run.coreTaskId).status = 'running';
  hostTasks.get(run.taskId).status = 'running';
  const file = path.join(dataDir, 'research/runs', runIds[0], 'run.json');
  await fs.writeFile(file, JSON.stringify(run));
  const { projects, research, sdk } = await boot();
  const apply = () => projects.reconcileRuns({ projectId, runIds: [run.runId], mode: 'apply' }, origin);
  try {
    const abort = sdk.sessions.abort;
    sdk.sessions.abort = async ({ sessionId }) => ({ ok: true, aborted: false, sessionId });
    const blocked = await apply();
    assert.ok(blocked.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'), JSON.stringify(blocked));
    assert.equal(JSON.parse(await fs.readFile(file)).state, 'running');
    sdk.sessions.abort = abort;
    const result = await apply();
    assert.equal(result.allSettled, true, JSON.stringify(result));
    assert.ok(verifier.aborted);
    const saved = JSON.parse(await fs.readFile(file));
    assert.equal(saved.state, 'interrupted');
    assert.equal(saved.submissions[0].state, 'not-recorded');
    assert.deepEqual(saved.verifiedFactIds, []);
  } finally { await projects.dispose(); await research.dispose(); }
});

test('Creator repair preserves terminal outcomes and cannot retire a Core task that is still running', async t => {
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

  // Only external operators can reconcile. Main retains read-only diagnostics.
  const workerOwnedCtx = { callToken: 'worker-token', sessionPath: hostSessions.get('sess-w1').path };
  await assert.rejects(app.projects.reconcileRuns({ projectId, mode: 'inspect' }, workerOwnedCtx), { code: 'PROJECT_OWNER_DENIED' });
  const assistantInspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, assistantCtx);
  assert.equal(assistantInspected.allSettled, false);
  for (const mode of ['inspect', 'apply']) await assert.rejects(app.projects.reconcileRuns({ projectId, mode }, mainCtx), { code: 'PROJECT_OWNER_DENIED' });
  assert.equal(assistantInspected.runs.find(r => r.runId === run1).status, 'needs-reconcile');

  // doctor reads the same deferred runs instead of throwing RUN_NOT_FOUND
  const docBefore = await app.projects.doctor({ projectId }, mainCtx);
  assert.equal(docBefore.runs.some(r => r.error?.code === 'RUN_NOT_FOUND'), false, JSON.stringify(docBefore.runs));
  assert.equal(docBefore.runs.find(r => r.runId === run1).finalizing, true);
  assert.equal(docBefore.runs.find(r => r.runId === run2).state, 'failed');

  // inspect reports concrete blockers (not just DIRTY) without mutating
  const inspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
  assert.equal(inspected.allSettled, false);
  const i1 = inspected.runs.find(r => r.runId === run1);
  assert.equal(i1.status, 'needs-reconcile');
  const i1Codes = new Set(i1.blockers.map(b => b.code));
  assert.ok(i1Codes.has('CORE_TASK_SETTLEMENT_PENDING'));
  assert.ok(i1Codes.has('SESSION_UNSETTLED'));

  // Active listed Core task whose fail() rejects reports insufficient-evidence (even on explicit apply)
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

  // Once ct3 is evicted/missing on Host, apply on run3 settles cleanly without deadlocking
  hostTasks.delete('app:hana-math:ct3');
  const applied3 = await app.projects.reconcileRuns({ projectId, runIds: [run3], mode: 'apply' }, origin);
  assert.equal(applied3.allSettled, true, JSON.stringify(applied3, null, 2));

  // apply on run1 and run2 settles both, preserves true terminal states (stopped / failed), never promotes an unrecorded submission
  const applied = await app.projects.reconcileRuns({ projectId, runIds: [run1, run2], mode: 'apply' }, origin);
  assert.equal(applied.allSettled, true, JSON.stringify(applied, null, 2));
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

  await app.projects.dispose();
  await app.research.dispose();

  // After restart, doctor loads the settled runs on demand.
  app = await boot();
  const inspectedAfter = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
  assert.equal(inspectedAfter.allSettled, true);

  await app.projects.dispose();
  await app.research.dispose();
});
