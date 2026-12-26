import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createResearchSessions, confirmResearchSessionStop, verifyResearchSessionIdle, isSessionGoneError } from '../packages/hana-math/research-sessions.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createContextService, createContextStore } from '../packages/hana-math/context-service.mjs';
import { readWorkerAssignment } from '../packages/hana-math/worker-context.mjs';
import { verifyWorkerSend } from '../packages/hana-math/research/assignment.mjs';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { TEAM_TOOL_NAMES } from '../packages/hana-math/project-main-session.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';

const MODEL = { provider: 'fixture-provider', id: 'fixture-model' };
const origin = Object.freeze({ callToken: 'creator-tok', sessionPath: '/fixture/creator.jsonl' });

function sessionRow(overrides = {}) {
  return {
    sessionId: 'sess-1',
    path: '/fixture/sess-1.jsonl',
    agentId: 'saved-worker',
    cwd: '/fixture/work',
    kind: 'math-research:run-1:0',
    namespace: 'app',
    visibility: 'plugin_private',
    ownerPluginId: 'hana-math',
    lifecycle: 'active',
    ...overrides,
  };
}

async function createStuckScreenshotFixture(t, {
  extraRun = null,
  extraSessionPatch = null,
  extraSessionHost = null,
  projectPatch = null,
  goalPatch = null,
  amberRunPatch = null,
  extraTaskPatch = null,
  onTaskGet = null,
  onTaskList = null,
  onSessionList = null,
  onSessionGet = null,
  onUnschedule = null,
  allowCreateMain = false,
} = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-reconcile-dead-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const projectId = 'project-stuck-workers';
  const amberRunId = 'run-11111111-1111-4111-8111-111111111111';
  const malachiteRunId = 'run-22222222-2222-4222-8222-222222222222';
  const extraRunId = 'run-33333333-3333-4333-8333-333333333333';
  const amberKey = 'd' + 'a'.repeat(20);
  const malachiteKey = 'd' + 'b'.repeat(20);

  const pool = createPrivatePool({ dataDir, models: { listAvailable: async () => ({ models: [MODEL] }) } });
  const operator = { actor: 'operator', guard() {}, recheck: async () => true };
  const amberProfile = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Amber', displayName: 'Amber', model: MODEL, cost: 1 } }, operator);
  const malachiteProfile = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Malachite', displayName: 'Malachite', model: MODEL, cost: 2 } }, operator);
  const opalProfile = extraRun
    ? await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Opal', displayName: 'Opal', model: MODEL, cost: 1 } }, operator)
    : null;
  await pool.authorize({
    projectId,
    researchers: extraRun ? ['Amber', 'Malachite', 'Opal'] : ['Amber', 'Malachite'],
    capacity: 10,
    expectedRevision: 0,
  }, operator);

  const amberId = amberProfile.profileId;
  const malachiteId = malachiteProfile.profileId;
  const opalId = opalProfile?.profileId ?? null;
  const contexts = createContextService({ dataDir });
  await contexts.prepare({ projectId, problem: 'Prove theorem.', operatorProfile: 'Fixture', workerTask: 'Unassigned\n' });
  await contexts.prepareProjectWorkspace({ projectId, role: 'main' });
  const amberWs = await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: amberId });
  const malachiteWs = await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: malachiteId });
  const opalWs = opalId ? await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: opalId }) : null;

  const oldMain = {
    sessionId: 'main-old', path: '/fixture/main-old.jsonl', sessionPath: '/fixture/main-old.jsonl',
    agentId: 'hana-math-main', cwd: path.join(dataDir, `context/projects/${projectId}/main`),
    kind: `math-project:${projectId}:main`, namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math',
    lifecycle: 'archived', privatePool: true, state: 'ready', identityConfirmed: true, model: MODEL,
    toolSelection: { sessionId: 'main-old', requested: TEAM_TOOL_NAMES, resolved: TEAM_TOOL_NAMES, effective: 'current', pendingToolNames: null },
  };
  const newMain = {
    ...oldMain,
    sessionId: 'main-new', path: '/fixture/main-new.jsonl', sessionPath: '/fixture/main-new.jsonl',
    lifecycle: 'active',
    toolSelection: { sessionId: 'main-new', requested: TEAM_TOOL_NAMES, resolved: TEAM_TOOL_NAMES, effective: 'current', pendingToolNames: null },
  };

  const researchers = [
    {
      workerId: amberId, runs: [amberRunId], lastRun: amberRunId, status: null,
      assignment: { state: 'assigned', version: 1, sha256: 'a'.repeat(64), taskFile: `context/projects/${projectId}/workers/${amberId}/TASK.md` },
      start: { state: 'started', runId: amberRunId, decision: amberKey },
    },
    {
      workerId: malachiteId, runs: [malachiteRunId], lastRun: malachiteRunId, status: null,
      assignment: { state: 'assigned', version: 1, sha256: 'b'.repeat(64), taskFile: `context/projects/${projectId}/workers/${malachiteId}/TASK.md` },
      start: { state: 'started', runId: malachiteRunId, decision: malachiteKey },
    },
  ];
  if (extraRun) {
    researchers.push({
      workerId: opalId, runs: [extraRunId], lastRun: extraRunId, status: null,
      assignment: { state: 'assigned', version: 1, sha256: 'c'.repeat(64), taskFile: `context/projects/${projectId}/workers/${opalId}/TASK.md` },
      start: { state: 'started', runId: extraRunId, decision: 'd' + 'c'.repeat(20) },
    });
  }

  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(path.join(projDir, 'objectives'), { recursive: true });
  await fs.writeFile(path.join(projDir, 'objectives/project.md'), '');
  await fs.writeFile(path.join(projDir, 'input.json'), JSON.stringify({ problem: 'Prove theorem.' }));
  const projectRecord = {
    schemaVersion: 2, collaboration: 'objective', projectId, state: 'ready', revision: 4, createdAt: 1000, updatedAt: 2000,
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:setup-1', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    startup: { state: 'accepted' }, error: null,
    assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
    main: newMain,
    mainRebind: { state: 'bound', previousSessionId: oldMain.sessionId, candidate: { sessionId: newMain.sessionId, sessionPath: newMain.sessionPath } },
    mainHandoff: { goalId: 'goal-1', previousSessionId: oldMain.sessionId, sessionId: newMain.sessionId, retiredUnsettled: { generation: 1 } },
    researchers,
  };
  if (typeof projectPatch === 'function') projectPatch(projectRecord, { oldMain, newMain, amberId, malachiteId, opalId, amberRunId, malachiteRunId, extraRunId });
  else if (projectPatch) Object.assign(projectRecord, projectPatch);
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify(projectRecord));
  await fs.writeFile(path.join(amberWs.cwd, 'run-ref.json'), JSON.stringify({ schemaVersion: 1, projectId, workerId: amberId, runId: amberRunId }));
  await fs.writeFile(path.join(malachiteWs.cwd, 'run-ref.json'), JSON.stringify({ schemaVersion: 1, projectId, workerId: malachiteId, runId: malachiteRunId }));
  if (opalWs) {
    await fs.writeFile(path.join(opalWs.cwd, 'run-ref.json'), JSON.stringify({ schemaVersion: 1, projectId, workerId: opalId, runId: extraRunId }));
  }

  await pool.transaction(async tx => {
    const root = tx.index.grants[projectId].root;
    const amberLease = {
      id: amberKey, kind: 'goal', projectId, objectiveId: 'obj-1', root,
      person: amberId, romanName: 'Amber', cost: 1, version: 1, membership: 1, attempt: amberRunId,
      profileRevision: 1, taskSha: 'a'.repeat(64), sha256: 'a'.repeat(64), title: 'Obj', state: 'started', stopping: true,
    };
    const malachiteLease = {
      id: malachiteKey, kind: 'goal', projectId, objectiveId: 'obj-1', root,
      person: malachiteId, romanName: 'Malachite', cost: 2, version: 1, membership: 1, attempt: malachiteRunId,
      profileRevision: 1, taskSha: 'b'.repeat(64), sha256: 'b'.repeat(64), title: 'Obj', state: 'started', stopping: true,
    };
    tx.index.reservations[amberKey] = amberLease;
    tx.index.reservations[malachiteKey] = malachiteLease;
    await tx.commit();
    const reqDir = path.join(dataDir, POOL_ROOT, 'requests', projectId);
    await fs.mkdir(reqDir, { recursive: true });
    for (const [key, lease] of [[amberKey, amberLease], [malachiteKey, malachiteLease]]) {
      await fs.writeFile(path.join(reqDir, `${key}.json`), JSON.stringify({
        op: 'objective', projectId, key, person: lease.person, membership: 1, objectiveId: 'obj-1', goalId: 'goal-1',
        at: 1000, assignment: 'Obj', attempt: lease.attempt, snapshot: lease,
        profile: tx.index.people[lease.person].sha256, result: { state: 'unconfirmed' },
      }));
    }
  });

  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  const goalRecord = {
    schemaVersion: 2, projectId, goalId: 'goal-1', generation: 1, revision: 2, state: 'paused',
    authorization: { explicit: true, at: 1000 },
    main: { privatePool: true, sessionId: oldMain.sessionId, sessionPath: oldMain.sessionPath, agentId: oldMain.agentId, cwd: oldMain.cwd, kind: oldMain.kind, identityConfirmed: true },
    nextControlAt: 100000, nextAuditAt: 200000, lastAuditAt: null,
    due: { control: null, audit: null },
    alarm: null,
    send: { id: 'send-old', generation: 1, state: 'unknown', acceptance: 'unknown', invoked: true, late: false },
    lateDelivery: null,
    workerStop: { state: 'unknown', generation: 1, cleanupPending: true },
    completion: null,
    error: null,
  };
  if (typeof goalPatch === 'function') goalPatch(goalRecord, { oldMain, newMain });
  else if (goalPatch) Object.assign(goalRecord, goalPatch);
  await fs.writeFile(path.join(dataDir, 'research/main-controls', `${projectId}.json`), JSON.stringify(goalRecord));

  const baseRun = {
    schemaVersion: 2, projectId, mode: 'project-worker', state: 'failed', phase: 'failed',
    createdAt: 1000, endedAt: 1500, deadlineAt: null, round: 1, assignmentVersion: 1,
    owner: { sessionId: oldMain.sessionId, sessionPath: oldMain.sessionPath },
    finalizing: false, cleanupPending: true, runtimeCleanupPending: false, runtimeCleanupError: null,
    indeterminate: false, abortOutcome: 'unconfirmed', cleanupErrors: [{ code: 'SESSION_CLEANUP_PENDING' }],
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed',
    coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    schedulePending: false, scheduleIds: [], candidateSettlement: null, pendingMutations: [], submissions: [], verifiedFactIds: [], inbox: [],
  };
  await fs.mkdir(path.join(dataDir, 'research/runs', amberRunId), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/runs', amberRunId, 'run.json'), JSON.stringify({
    ...baseRun,
    runId: amberRunId, workerId: amberId, taskId: 'app:hana-math:amber-root', coreTaskId: 'app:hana-math:amber-core',
    error: { code: 'SESSION_NOT_COMPLETED', message: 'SESSION_NOT_COMPLETED', indeterminate: false },
    privateAssignment: { id: amberKey, membership: 1, goalId: 'goal-1', kind: 'goal', objectiveId: 'obj-1', version: 1, person: amberId, projectId, attempt: amberRunId, romanName: 'Amber' },
    selections: { worker: { source: 'private-pool', romanName: 'Amber', agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } },
    sessions: [{
      role: 'worker', agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
      sessionId: 'sess-amber-gone', sessionPath: '/fixture/sess-amber-gone.jsonl',
      state: 'failed', phase: 'failed', sendState: 'accepted', sendPending: false,
      setupPending: false, finalizing: false, active: false, cleanupPending: true, abortOutcome: 'failed',
      ...(amberRunPatch?.sessionPatch || {}),
    }],
    ...(amberRunPatch ? Object.fromEntries(Object.entries(amberRunPatch).filter(([k]) => k !== 'sessionPatch')) : {}),
  }));
  await fs.mkdir(path.join(dataDir, 'research/runs', malachiteRunId), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/runs', malachiteRunId, 'run.json'), JSON.stringify({
    ...baseRun,
    runId: malachiteRunId, workerId: malachiteId, taskId: 'app:hana-math:malachite-root', coreTaskId: 'app:hana-math:malachite-core',
    error: { code: 'POOL_ASSIGNMENT_STALE', message: 'POOL_ASSIGNMENT_STALE', indeterminate: false },
    privateAssignment: { id: malachiteKey, membership: 1, goalId: 'goal-1', kind: 'goal', objectiveId: 'obj-1', version: 1, person: malachiteId, projectId, attempt: malachiteRunId, romanName: 'Malachite' },
    selections: { worker: { source: 'private-pool', romanName: 'Malachite', agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } },
    sessions: [{
      role: 'worker', agentId: 'hana-math-worker', cwd: malachiteWs.cwd, kind: `math-research:${malachiteRunId}:0`,
      sessionId: 'sess-malachite-unlisted', sessionPath: '/fixture/sess-malachite-unlisted.jsonl',
      state: 'failed', phase: 'failed', sendState: 'not-sent', sendPending: false,
      setupPending: false, finalizing: false, active: false, cleanupPending: true, abortOutcome: 'failed',
    }],
  }));
  if (extraRun) {
    await fs.mkdir(path.join(dataDir, 'research/runs', extraRunId), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'research/runs', extraRunId, 'run.json'), JSON.stringify({
      ...baseRun,
      runId: extraRunId, workerId: opalId, taskId: 'app:hana-math:opal-root', coreTaskId: 'app:hana-math:opal-core',
      error: { code: 'CORE_DISPOSE_FAILED', message: 'CORE_DISPOSE_FAILED', indeterminate: false },
      privateAssignment: { id: 'd' + 'c'.repeat(20), membership: 1, goalId: 'goal-1', kind: 'goal', objectiveId: 'obj-1', version: 1, person: opalId, projectId, attempt: extraRunId, romanName: 'Opal' },
      selections: { worker: { source: 'private-pool', romanName: 'Opal', agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } },
      sessions: [{
        role: 'worker', agentId: 'hana-math-worker', cwd: opalWs.cwd, kind: `math-research:${extraRunId}:0`,
        sessionId: 'sess-opal', sessionPath: '/fixture/sess-opal.jsonl',
        state: 'failed', phase: 'failed', sendState: 'accepted', sendPending: false,
        setupPending: false, finalizing: false, active: false, cleanupPending: true, abortOutcome: 'failed',
        ...(typeof extraSessionPatch === 'function' ? extraSessionPatch({ cwd: opalWs.cwd, runId: extraRunId, workerId: opalId }) : extraSessionPatch),
      }],
      ...extraRun,
    }));
  }

  const hostTasks = new Map([
    ['app:hana-math:amber-core', { taskId: 'app:hana-math:amber-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: amberRunId, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:malachite-root', { taskId: 'app:hana-math:malachite-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'failed', parentSessionId: oldMain.sessionId, parentSessionPath: oldMain.sessionPath, metadata: { researchRunId: malachiteRunId } }],
    ['app:hana-math:malachite-core', { taskId: 'app:hana-math:malachite-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: malachiteRunId, researchTaskKind: 'core-execution' } }],
    ...(extraRun ? [
      ['app:hana-math:opal-root', { taskId: 'app:hana-math:opal-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'failed', parentSessionId: oldMain.sessionId, parentSessionPath: oldMain.sessionPath, metadata: { researchRunId: extraRunId }, ...(extraTaskPatch?.root || {}) }],
      ['app:hana-math:opal-core', { taskId: 'app:hana-math:opal-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: extraRunId, researchTaskKind: 'core-execution' }, ...(extraTaskPatch?.core || {}) }],
    ] : []),
  ]);
  if (extraTaskPatch?.deleteCore) hostTasks.delete('app:hana-math:opal-core');
  if (extraTaskPatch?.deleteRoot) hostTasks.delete('app:hana-math:opal-root');
  const createdMains = [];
  const hostSchedules = new Map();
  const wakeSends = [];
  const abortedSessionIds = [];
  const archivedSessionIds = [];
  let malachiteLifecycle = 'active';
  const agents = [
    { id: 'hana-math-main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
    { id: 'hana-math-worker', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' } },
    { id: 'hana-math-verifier', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'verifier' } },
  ];
  const creatorSession = { sessionId: 'creator-sid', path: origin.sessionPath, ownerPluginId: null, namespace: 'home', visibility: 'public', lifecycle: 'active' };
  const sdk = {
    dataDir,
    resources: {},
    bus: { async subscribe() { return () => {}; } },
    agents: {
      async list() { return { ok: true, agents: structuredClone(agents) }; },
      async get(id) { return { ok: true, agent: structuredClone(agents.find(a => a.id === id)) }; },
    },
    models: { async listAvailable() { return { ok: true, models: [{ ...MODEL, thinkingLevels: [] }] }; } },
    tools: {
      async list({ scope } = {}) {
        const own = TEAM_TOOL_NAMES.filter(n => !n.startsWith('web_')).map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
        const web = ['web_search', 'web_fetch'].map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
        return scope === 'all' ? [...web, ...own] : own;
      },
    },
    tasks: {
      async registerHandler() { return () => {}; },
      async create(input) {
        const taskId = `app:hana-math:new-${hostTasks.size + 1}`;
        const row = { taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery, handlerKey: input.handlerKey, status: 'running', metadata: structuredClone(input.metadata ?? {}) };
        hostTasks.set(taskId, row);
        return structuredClone(row);
      },
      async complete(taskId) {
        const row = hostTasks.get(taskId);
        if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
        row.status = 'completed';
        return structuredClone(row);
      },
      async get(taskId) {
        if (onTaskGet) {
          const override = await onTaskGet(taskId, hostTasks);
          if (override !== undefined) return override;
        }
        const row = hostTasks.get(taskId);
        if (!row) throw Object.assign(new Error(`Task not found: ${taskId}`), { code: 'APP_HOST_ERROR' });
        return structuredClone(row);
      },
      async list() {
        if (onTaskList) await onTaskList();
        return [...hostTasks.values()].map(t => structuredClone(t));
      },
      async listSchedules() { return [...hostSchedules.values()].map(s => structuredClone(s)); },
      async getSchedule(id) { return hostSchedules.get(id) ? structuredClone(hostSchedules.get(id)) : null; },
      async schedule(input) {
        const scheduleId = `sched-${hostSchedules.size + 1}`;
        const row = { scheduleId, pluginId: 'hana-math', scope: input.scope, handlerKey: input.handlerKey, payload: structuredClone(input.payload), enabled: true, runAt: input.runAt ?? null, intervalMs: input.intervalMs ?? null };
        hostSchedules.set(scheduleId, row);
        return structuredClone(row);
      },
      async unschedule(id) {
        if (onUnschedule) await onUnschedule(id);
        hostSchedules.delete(id);
        return { ok: true };
      },
      async fail(taskId) {
        const row = hostTasks.get(taskId);
        if (!row) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
        row.status = 'failed';
        return structuredClone(row);
      },
      async getDelivery(taskId) { return { taskId, state: 'delivered' }; },
    },
    sessions: {
      ...(allowCreateMain ? {
        async create(input) {
          const sessionId = `main-rebound-${createdMains.length + 1}`;
          const sessionPath = `/fixture/${sessionId}.jsonl`;
          const row = {
            ...newMain,
            sessionId, path: sessionPath, sessionPath,
            agentId: input.agentId, cwd: input.cwd, kind: input.kind,
            namespace: input.namespace ?? 'home', visibility: input.visibility ?? 'public',
            lifecycle: 'active',
            modelProvider: MODEL.provider, modelId: MODEL.id,
          };
          createdMains.push(row);
          return { ...row, ok: true, sessionRef: { sessionId, sessionPath } };
        },
      } : {}),
      async get(ref) {
        if (onSessionGet) {
          const override = await onSessionGet(ref, { amberWs, malachiteWs, opalWs, amberRunId, malachiteRunId, extraRunId });
          if (override !== undefined) return override;
        }
        const created = createdMains.find(m => ref.sessionId === m.sessionId || ref.sessionPath === m.sessionPath);
        if (created) return { session: structuredClone(created) };
        if (ref.sessionPath === origin.sessionPath || ref.sessionId === creatorSession.sessionId) return { session: structuredClone(creatorSession) };
        if (ref.sessionId === oldMain.sessionId || ref.sessionPath === oldMain.sessionPath) return { session: structuredClone(oldMain) };
        if (ref.sessionId === newMain.sessionId || ref.sessionPath === newMain.sessionPath) return { session: structuredClone(newMain) };
        if (ref.sessionId === 'sess-amber-gone') {
          throw Object.assign(new Error('Session not found: sess-amber-gone'), { code: 'APP_HOST_ERROR' });
        }
        if (ref.sessionId === 'sess-malachite-unlisted') {
          return {
            session: sessionRow({
              sessionId: 'sess-malachite-unlisted', path: '/fixture/sess-malachite-unlisted.jsonl',
              agentId: 'hana-math-worker', cwd: malachiteWs.cwd, kind: `math-research:${malachiteRunId}:0`,
              lifecycle: malachiteLifecycle,
            }),
          };
        }
        if (ref.sessionId === 'sess-opal' && extraSessionHost?.get) {
          return extraSessionHost.get(opalWs.cwd, extraRunId);
        }
        return { session: null };
      },
      async list(input = {}) {
        if (onSessionList) {
          const override = await onSessionList(input, { amberWs, malachiteWs, opalWs, amberRunId, malachiteRunId, extraRunId });
          if (override !== undefined) return override;
        }
        const { agentId } = input;
        const rows = [oldMain, newMain, ...createdMains].filter(s => !agentId || s.agentId === agentId);
        if (extraSessionHost?.listRow) {
          const extra = extraSessionHost.listRow(opalWs.cwd, extraRunId);
          if (extra && (!agentId || extra.agentId === agentId)) rows.push(extra);
        }
        return { sessions: rows.map(r => structuredClone(r)) };
      },
      async context({ sessionId }) {
        if (sessionId === newMain.sessionId || createdMains.some(m => m.sessionId === sessionId)) {
          return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'main', model: MODEL };
        }
        if (sessionId === 'sess-opal' && extraSessionHost?.context) {
          return extraSessionHost.context();
        }
        throw Object.assign(new Error('session runtime is not loaded'), { code: 'APP_HOST_ERROR' });
      },
      async abort({ sessionId }) {
        abortedSessionIds.push(sessionId);
        return { aborted: false, sessionId };
      },
      async archive({ sessionId }) {
        archivedSessionIds.push(sessionId);
        if (sessionId === 'sess-malachite-unlisted') malachiteLifecycle = 'archived';
        if (sessionId === 'sess-opal' && extraSessionHost?.onArchive) extraSessionHost.onArchive();
        return { ok: true };
      },
      async getToolSelection({ sessionId }) {
        return { sessionId, toolNames: [...TEAM_TOOL_NAMES], effective: 'current', pendingToolNames: null };
      },
      async setActiveTools({ sessionId, toolNames }) {
        return { sessionId, toolNames: [...toolNames], effective: 'current', pendingToolNames: null };
      },
      async send({ sessionId, text }) {
        wakeSends.push({ sessionId, text });
        const created = createdMains.find(m => m.sessionId === sessionId);
        const targetPath = created?.sessionPath ?? newMain.sessionPath;
        return { accepted: true, sessionId, sessionPath: targetPath, sessionRef: { sessionId, sessionPath: targetPath } };
      },
    },
  };
  installResearcherFixture(sdk, agents);
  const profiles = {
    async getRoleModel(role) { return { role, source: 'saved-role', agentId: `hana-math-${role}`, model: { ...MODEL }, instanceState: 'active' }; },
    async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
  };
  const researchSessions = createResearchSessions(sdk);
  const research = await createResearchService(sdk, {
    contexts, profiles, sessions: researchSessions,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  const projects = await createProjectService(sdk, {
    pool, contexts, profiles, research,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  t.after(async () => { await projects.dispose(); await research.dispose(); await researchSessions.dispose(); });
  return {
    sdk, dataDir, projectId, pool, projects, research, oldMain, newMain, createdMains, wakeSends,
    amberId, malachiteId, opalId, amberRunId, malachiteRunId, extraRunId, hostTasks, hostSchedules, abortedSessionIds, archivedSessionIds,
  };
}

test('confirmResearchSessionStop and live abort handle list.missing, archived, APP_HOST_ERROR not-found, archive fallback, and reject streaming/host errors/mismatches', async t => {
  let sessionCount = 0;
  const known = new Map();
  const selections = new Map();
  const sdk = {
    models: { async listAvailable() { return { models: [{ ...MODEL }] }; } },
    tools: { async list() { return [{ name: 'fact_get', source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }]; } },
    sessions: {
      async create(input) {
        sessionCount += 1;
        const sessionId = `app-s-${sessionCount}`;
        const sessionPath = `/fixture/${sessionId}.jsonl`;
        const row = sessionRow({ sessionId, path: sessionPath, agentId: input.agentId, cwd: input.cwd, kind: input.kind });
        known.set(sessionId, row);
        return { ...row, ok: true, sessionPath, modelProvider: MODEL.provider, modelId: MODEL.id, sessionRef: { sessionId, sessionPath } };
      },
      async get({ sessionId }) { return { session: known.get(sessionId) ? structuredClone(known.get(sessionId)) : null }; },
      async list() { return { sessions: [] }; },
      async context({ sessionId }) { return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: null, model: null }; },
      async setActiveTools(input) {
        const sel = { sessionId: input.sessionId, toolNames: [...input.toolNames], effective: 'current', pendingToolNames: null };
        selections.set(input.sessionId, sel);
        return structuredClone(sel);
      },
      async getToolSelection(input) { return structuredClone(selections.get(input.sessionId)); },
      async send() { throw new Error('send should not be called'); },
      async abort({ sessionId }) { return { aborted: false, sessionId }; },
    },
    bus: {
      async subscribe() {
        const fn = async () => {};
        return Object.assign(fn, { ready: Promise.resolve(), disposeAsync: fn });
      },
    },
  };
  const sessions = createResearchSessions(sdk);
  t.after(() => sessions.dispose());

  // 1. Never-sent list.missing session (Malachite POOL_ASSIGNMENT_STALE) settles cleanly
  const handle = sessions.start({
    role: 'worker',
    selection: { agentId: 'saved-worker', model: { ...MODEL } },
    cwd: '/fixture/work',
    toolNames: ['fact_get'],
    prompt: 'Work on objective.',
    deadlineAt: Date.now() + 60000,
    kind: 'math-research:run-malachite:0',
    onBound: async () => {},
    beforeSend: async () => { throw Object.assign(new Error('POOL_ASSIGNMENT_STALE'), { code: 'POOL_ASSIGNMENT_STALE' }); },
  });
  const result = await handle.done;
  assert.equal(result.state, 'failed');
  assert.equal(result.error, 'POOL_ASSIGNMENT_STALE');
  assert.equal(result.abortOutcome, 'idle-confirmed');
  assert.equal(result.cleanupPending, false);

  // 2. APP_HOST_ERROR "Session not found" resolves when allowMissingSession=true,
  //    but unrelated/ambiguous messages containing "session" or "not found" do NOT
  const goneSdk = {
    sessions: {
      get: async () => { throw Object.assign(new Error('Session not found: sess-gone'), { code: 'APP_HOST_ERROR' }); },
      list: async () => ({ sessions: [] }),
    },
  };
  const gone = await confirmResearchSessionStop(goneSdk, { ...sessionRow({ sessionId: 'sess-gone' }), sendState: 'unconfirmed' }, { allowMissingSession: true, allowUnconfirmedSend: true });
  assert.equal(gone.abortOutcome, 'idle-confirmed');

  for (const msg of [
    'agent not found',
    'Failed to load session: agent not found',
    'session runtime missing',
    'session runtime not found',
    'session agent not found',
  ]) {
    const unrelatedErrSdk = {
      sessions: {
        get: async () => { throw Object.assign(new Error(msg), { code: 'APP_HOST_ERROR' }); },
        list: async () => ({ sessions: [] }),
      },
    };
    await assert.rejects(
      confirmResearchSessionStop(unrelatedErrSdk, { ...sessionRow({ sessionId: 'sess-x' }), sendState: 'accepted' }, { allowMissingSession: true }),
      { code: 'APP_HOST_ERROR' },
      `get message should not match isSessionGoneError: ${msg}`,
    );
    let archiveCalled = false;
    const contextOrAbortErrSdk = {
      sessions: {
        get: async () => ({ session: sessionRow({ sessionId: 'sess-x' }) }),
        list: async () => ({ sessions: [sessionRow({ sessionId: 'sess-x' })] }),
        abort: async ({ sessionId }) => ({ aborted: false, sessionId }),
        context: async () => { throw Object.assign(new Error(msg), { code: 'APP_HOST_ERROR' }); },
        archive: async () => { archiveCalled = true; return { ok: true }; },
      },
    };
    await assert.rejects(
      confirmResearchSessionStop(contextOrAbortErrSdk, { ...sessionRow({ sessionId: 'sess-x' }), sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true }),
      { code: 'APP_HOST_ERROR' },
      `context message should not match isSessionGoneError: ${msg}`,
    );
    assert.equal(archiveCalled, false, `context error must not archive: ${msg}`);
    const abortErrSdk = {
      sessions: {
        get: async () => ({ session: sessionRow({ sessionId: 'sess-x' }) }),
        list: async () => ({ sessions: [sessionRow({ sessionId: 'sess-x' })] }),
        abort: async () => { throw Object.assign(new Error(msg), { code: 'APP_HOST_ERROR' }); },
      },
    };
    await assert.rejects(
      confirmResearchSessionStop(abortErrSdk, { ...sessionRow({ sessionId: 'sess-x' }), sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true }),
      { code: 'APP_HOST_ERROR' },
      `abort message should not match isSessionGoneError: ${msg}`,
    );
  }

  // 3. Error payloads { ok: false, error: 'HOST_BUSY' } (with or without session: null) on sessions.get
  //    NEVER fake idle-confirmed (in confirmResearchSessionStop OR verifyResearchSessionIdle)
  for (const errEnvelope of [{ ok: false, error: 'HOST_BUSY' }, { ok: false, error: 'HOST_BUSY', session: null }]) {
    const hostBusySdk = {
      sessions: {
        get: async () => ({ ...errEnvelope }),
        list: async () => ({ sessions: [] }),
      },
    };
    await assert.rejects(
      confirmResearchSessionStop(hostBusySdk, { ...sessionRow(), sendState: 'accepted' }, { allowMissingSession: true }),
      { code: 'STOP_SESSION_MISMATCH' },
    );
    await assert.rejects(
      verifyResearchSessionIdle(hostBusySdk, { ...sessionRow(), sessionPath: '/fixture/sess-1.jsonl' }, { unlisted: true }),
      { code: 'SESSION_INFO_INVALID', sessionInfoReason: 'get.invalid' },
    );
  }
  let fallbackGets = 0;
  const fallbackBusySdk = {
    sessions: {
      get: async () => {
        fallbackGets += 1;
        if (fallbackGets <= 2) return { session: sessionRow({ lifecycle: 'archived' }) };
        return { ok: false, error: 'HOST_BUSY' };
      },
      list: async () => ({ sessions: [] }),
    },
  };
  await assert.rejects(
    confirmResearchSessionStop(fallbackBusySdk, { ...sessionRow(), sendState: 'accepted' }, { allowMissingSession: true }),
    { code: 'HOST_OPERATION_FAILED' },
  );

  // 4. Historical cleanup (trustAbortFalse: true) trusts Host abort({ aborted: false }) without cold-loading
  //    dead sessions via sessions.context, skips sessions.list, never calls unpermitted sessions.archive,
  //    and recognizes real Hana Server 1.6.74-beta gone error codes and messages.
  let contextCalls = 0;
  let listCalls = 0;
  let archiveCalls = 0;
  let abortCalls = 0;
  const historicalSdk = {
    sessions: {
      get: async () => ({ session: sessionRow() }),
      list: async () => { listCalls += 1; return { sessions: [sessionRow()] }; },
      abort: async ({ sessionId }) => { abortCalls += 1; return { aborted: false, sessionId }; },
      context: async () => { contextCalls += 1; throw new Error('must not cold-load dead session'); },
      archive: async () => { archiveCalls += 1; return { ok: true }; },
    },
  };
  const trusted = await confirmResearchSessionStop(
    historicalSdk,
    { ...sessionRow(), sendState: 'accepted' },
    { allowMissingSession: true, allowUnconfirmedSend: true, trustAbortFalse: true },
  );
  assert.equal(trusted.abortOutcome, 'idle-confirmed');
  assert.equal(abortCalls, 1);
  assert.equal(contextCalls, 0);
  assert.equal(listCalls, 0);
  assert.equal(archiveCalls, 0);

  // 4a. Real Hana Server 1.6.74-beta session-gone error codes & messages all settle cleanly when allowMissingSession=true;
  //     session_locator_not_active with active lifecycle (relocated active session) is NOT misclassified as gone.
  assert.equal(
    isSessionGoneError(Object.assign(new Error('current lifecycle is active at /new.jsonl; requested /old.jsonl'), { code: 'session_locator_not_active', lifecycle: 'active' }), 'sess-1'),
    false,
  );
  assert.equal(
    isSessionGoneError(Object.assign(new Error('locator inactive'), { code: 'session_locator_not_active' }), 'sess-1'),
    false,
  );
  for (const goneErr of [
    Object.assign(new Error('session manifest not found'), { code: 'session_manifest_not_found' }),
    Object.assign(new Error('session path is not runnable because its current lifecycle is archived'), { code: 'session_locator_not_active', lifecycle: 'archived' }),
    Object.assign(new Error('session path is not runnable because its current lifecycle is deleted'), { code: 'session_locator_not_active' }),
    Object.assign(new Error('session:get: sessionId could not be resolved to a current locator'), { code: 'APP_HOST_ERROR' }),
    Object.assign(new Error('session:abort: session identity is unavailable'), { code: 'APP_HOST_ERROR' }),
    Object.assign(new Error('ensureSessionLoaded: session path is not runnable because its current lifecycle is archived'), { code: 'APP_HOST_ERROR' }),
    Object.assign(new Error('session file unavailable'), { code: 'APP_HOST_ERROR' }),
    Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }),
  ]) {
    assert.equal(isSessionGoneError(goneErr, 'sess-1'), true, goneErr.message);
    const goneHostSdk = {
      sessions: {
        get: async () => { throw goneErr; },
        list: async () => ({ sessions: [] }),
        abort: async () => { throw new Error('must not abort missing session'); },
        context: async () => { throw new Error('must not cold-load missing session'); },
      },
    };
    const res = await confirmResearchSessionStop(
      goneHostSdk,
      { ...sessionRow(), sendState: 'accepted' },
      { allowMissingSession: true, allowUnconfirmedSend: true, trustAbortFalse: true },
    );
    assert.equal(res.abortOutcome, 'idle-confirmed');
  }

  // 4a-ii. Real Hana Server 1.6.74-beta session:get returns sessionKind (omitting kind/lifecycle):
  //        matching sessionKind + path succeeds; mismatched sessionKind OR path throws STOP_SESSION_MISMATCH without calling abort!
  let real1674Aborts = 0;
  const real1674Row = (overrides = {}) => ({
    sessionId: 'sess-1', path: '/fixture/sess-1.jsonl', agentId: 'saved-worker', cwd: '/fixture/work',
    sessionKind: 'math-research:run-1:0', namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math',
    ...overrides,
  });
  const ok1674 = await confirmResearchSessionStop({
    sessions: {
      get: async () => ({ session: real1674Row() }),
      abort: async ({ sessionId }) => { real1674Aborts += 1; return { aborted: false, sessionId }; },
      list: async () => { throw new Error('must not list'); },
      context: async () => { throw new Error('must not context'); },
    },
  }, { ...sessionRow(), sessionPath: '/fixture/sess-1.jsonl', sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true, trustAbortFalse: true });
  assert.equal(ok1674.abortOutcome, 'idle-confirmed');
  assert.equal(real1674Aborts, 1);

  for (const mismatch of [
    { sessionKind: 'math-research:run-OTHER-ACTIVE:0' },
    { sessionKind: null },
  ]) {
    let badAborts = 0;
    await assert.rejects(
      confirmResearchSessionStop({
        sessions: {
          get: async () => ({ session: real1674Row(mismatch) }),
          abort: async () => { badAborts += 1; return { aborted: true }; },
        },
      }, { ...sessionRow(), sessionPath: '/fixture/sess-1.jsonl', sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true, trustAbortFalse: true }),
      { code: 'STOP_SESSION_MISMATCH' },
    );
    assert.equal(badAborts, 0, `cross-run mismatch ${JSON.stringify(mismatch)} must never call abort`);
  }
  // Host-relocated active session (same sessionId/agentId/cwd/sessionKind, updated path) is accepted and returns new sessionPath
  let relocatedAborts = 0;
  const relocatedStop = await confirmResearchSessionStop({
    sessions: {
      get: async () => ({ session: real1674Row({ path: '/fixture/relocated-sess-1.jsonl' }) }),
      list: async () => ({ sessions: [{ ...real1674Row({ path: '/fixture/relocated-sess-1.jsonl' }), kind: 'math-research:run-1:0', lifecycle: 'active' }] }),
      abort: async ({ sessionId }) => { relocatedAborts += 1; return { aborted: true, sessionId, sessionRef: { sessionId, sessionPath: '/fixture/relocated-sess-1.jsonl' } }; },
    },
  }, { ...sessionRow(), sessionPath: '/fixture/sess-1.jsonl', sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: false, trustAbortFalse: false });
  assert.equal(relocatedStop.abortOutcome, 'aborted');
  assert.equal(relocatedStop.sessionPath, '/fixture/relocated-sess-1.jsonl');
  assert.equal(relocatedAborts, 1);

  // 4a-iii. Live handle stop (trustAbortFalse: false) survives 32 MiB APP_RPC_MESSAGE_TOO_LARGE on sessions.list via O(1) session:get fallback
  const bigListSdk = {
    sessions: {
      get: async () => ({ session: real1674Row() }),
      list: async () => { throw Object.assign(new Error('App RPC message exceeds the 32 MiB limit'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' }); },
      abort: async ({ sessionId }) => ({ aborted: true, sessionId }),
    },
  };
  const bigRes = await confirmResearchSessionStop(
    bigListSdk,
    { ...sessionRow(), sessionPath: '/fixture/sess-1.jsonl', sendState: 'accepted' },
    { allowMissingSession: false, allowUnconfirmedSend: false, trustAbortFalse: false },
  );
  assert.equal(bigRes.abortOutcome, 'aborted');

  // Live handle stop (trustAbortFalse: false): still checks sessions.context on { aborted: false },
  // rejects streaming (SESSION_NOT_IDLE) and transient HOST_BUSY, and never calls sessions.archive.
  let contextMode = 'streaming';
  const liveSdk = {
    sessions: {
      get: async () => ({ session: sessionRow() }),
      list: async () => ({ sessions: [sessionRow()] }),
      abort: async ({ sessionId }) => ({ aborted: false, sessionId }),
      context: async ({ sessionId }) => {
        if (contextMode === 'streaming') return { sessionId, isStreaming: true, isCompacting: false, pendingMessageCount: 1 };
        return { ok: false, error: 'HOST_BUSY' };
      },
      archive: async () => { archiveCalls += 1; return { ok: true }; },
    },
  };
  await assert.rejects(
    confirmResearchSessionStop(liveSdk, { ...sessionRow(), sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true }),
    { code: 'SESSION_NOT_IDLE' },
  );
  contextMode = 'busy';
  await assert.rejects(
    confirmResearchSessionStop(liveSdk, { ...sessionRow(), sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true }),
    { code: 'HOST_OPERATION_FAILED' },
  );
  assert.equal(archiveCalls, 0);

  // 4b. allowMissingSession=true NEVER bypasses allowUnconfirmedSend=false on archived or missing sessions
  const archivedOnlySdk = {
    sessions: {
      get: async () => ({ session: sessionRow({ lifecycle: 'archived' }) }),
      list: async () => ({ sessions: [sessionRow({ lifecycle: 'archived' })] }),
    },
  };
  await assert.rejects(
    confirmResearchSessionStop(archivedOnlySdk, { ...sessionRow(), sendState: 'unconfirmed', sendPending: false }, { allowMissingSession: true, allowUnconfirmedSend: false }),
    { code: 'SEND_UNCONFIRMED' },
  );
  const pendingArchived = await confirmResearchSessionStop(
    archivedOnlySdk,
    { ...sessionRow(), sendState: 'pending', sendPending: true },
    { allowMissingSession: true, allowUnconfirmedSend: false },
  );
  assert.equal(pendingArchived.abortOutcome, 'awaiting-send-receipt');
  await assert.rejects(
    confirmResearchSessionStop(goneSdk, { ...sessionRow({ sessionId: 'sess-gone' }), sendState: 'unconfirmed', sendPending: false }, { allowMissingSession: true, allowUnconfirmedSend: false }),
    { code: 'SEND_UNCONFIRMED' },
  );

  // 5. verifyResearchSessionIdle handles unlisted list.missing active AND archived sessions,
  //    and still rejects path tampering on archived unlisted rows with STOP_SESSION_MISMATCH
  const unlistedRow = sessionRow({ sessionId: 'sess-unlisted', path: '/fixture/unlisted.jsonl' });
  await verifyResearchSessionIdle({
    sessions: {
      get: async () => ({ session: unlistedRow }),
      list: async () => ({ sessions: [] }),
      context: async ({ sessionId }) => ({ sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'ok', model: MODEL }),
    },
  }, { ...unlistedRow, sessionPath: unlistedRow.path }, { unlisted: true });

  const unlistedArchivedSdk = {
    sessions: {
      get: async () => ({ session: sessionRow({ sessionId: 'sess-unlisted-arch', path: '/fixture/unlisted-arch.jsonl', lifecycle: 'archived' }) }),
      list: async () => ({ sessions: [] }),
      abort: async () => { throw new Error('must not abort archived session'); },
      context: async () => { throw new Error('must not cold-load archived session'); },
    },
  };
  const unlistedRec = { ...sessionRow({ sessionId: 'sess-unlisted-arch', path: '/fixture/unlisted-arch.jsonl' }), sessionPath: '/fixture/unlisted-arch.jsonl', sendState: 'not-sent', sendPending: false };
  const stopArch = await confirmResearchSessionStop(unlistedArchivedSdk, unlistedRec, { allowMissingSession: true, allowUnconfirmedSend: false, trustAbortFalse: true });
  assert.equal(stopArch.abortOutcome, 'idle-confirmed');
  await verifyResearchSessionIdle(unlistedArchivedSdk, unlistedRec, { unlisted: true });
  await assert.rejects(
    verifyResearchSessionIdle(unlistedArchivedSdk, { ...unlistedRec, sessionPath: '/fixture/tampered.jsonl' }, { unlisted: true }),
    { code: 'STOP_SESSION_MISMATCH' },
  );

  // 6. Foreign agent, mismatched cwd/namespace, or non-string path on archived row fails closed with STOP_SESSION_MISMATCH
  for (const badPatch of [
    { agentId: 'foreign-agent' },
    { cwd: '/fixture/other', lifecycle: 'archived' },
    { namespace: 'home', lifecycle: 'archived' },
    { path: 123, lifecycle: 'archived' },
  ]) {
    const foreignSdk = {
      sessions: {
        get: async () => ({ session: sessionRow(badPatch) }),
        list: async () => ({ sessions: [] }),
      },
    };
    await assert.rejects(
      confirmResearchSessionStop(foreignSdk, { ...sessionRow(), sendState: 'accepted' }, { allowMissingSession: true, allowUnconfirmedSend: true }),
      { code: 'STOP_SESSION_MISMATCH' },
    );
  }
});

test('reconcile_runs(apply) unblocks failed Amber + Malachite, frees 3/10 budget, and wakes committed New Main', async t => {
  const { projectId, pool, projects, newMain, wakeSends, abortedSessionIds, archivedSessionIds } = await createStuckScreenshotFixture(t);

  const beforePool = await pool.transaction(async tx => pool.team(tx.index, projectId));
  assert.equal(beforePool.remaining, 7);

  const reconciled = await projects.reconcileRuns({ projectId, mode: 'apply' }, origin);
  assert.equal(reconciled.allSettled, true, JSON.stringify(reconciled, null, 2));
  assert.equal(reconciled.runs.length, 2);
  for (const row of reconciled.runs) {
    assert.equal(row.status, 'settled', JSON.stringify(row));
    assert.equal(row.settled, true);
    assert.deepEqual(row.missingEvidence, []);
    assert.deepEqual(row.blockers, []);
  }
  assert.ok(abortedSessionIds.includes('sess-malachite-unlisted'));
  assert.deepEqual(archivedSessionIds, []);

  const afterPool = await pool.transaction(async tx => pool.team(tx.index, projectId));
  assert.equal(afterPool.remaining, 10);

  const resumed = await projects.goal('resume', { projectId }, origin);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.mainHandoff?.state, 'aligned');
  for (let i = 0; i < 40 && !wakeSends.some(s => s.sessionId === newMain.sessionId); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(wakeSends.some(s => s.sessionId === newMain.sessionId));
});

test('direct math_goal resume auto-heals pure cleanup-only dead Worker runs without reconcile_runs, frees 3/10 budget, and refuses real Core/lastResultError/sendPending failures', async t => {
  // Part A: pure Host cleanup residue (Amber + Malachite) -> direct creator resume succeeds and frees 3/10 budget
  const { projectId, pool, projects, newMain, wakeSends } = await createStuckScreenshotFixture(t);
  const beforePool = await pool.transaction(async tx => pool.team(tx.index, projectId));
  assert.equal(beforePool.remaining, 7);

  const resumed = await projects.goal('resume', { projectId }, origin);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.mainHandoff?.state, 'aligned');
  for (let i = 0; i < 40 && !wakeSends.some(s => s.sessionId === newMain.sessionId); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(wakeSends.some(s => s.sessionId === newMain.sessionId));

  const afterPool = await pool.transaction(async tx => pool.team(tx.index, projectId));
  assert.equal(afterPool.remaining, 10);

  // Part B: real runtimeCleanupPending (Core child process disposal failure) is NOT silently auto-healed
  const dirtyCore = await createStuckScreenshotFixture(t, {
    extraRun: {
      runtimeCleanupPending: true,
      runtimeCleanupError: { code: 'CORE_DISPOSE_FAILED', message: 'CORE_DISPOSE_FAILED', indeterminate: true },
      indeterminate: true,
      cleanupPending: true,
    },
  });
  await assert.rejects(
    dirtyCore.projects.goal('resume', { projectId: dirtyCore.projectId }, origin),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );

  // Part C: lastResultError with unconfirmed cleanup is NOT silently auto-healed
  const dirtyResult = await createStuckScreenshotFixture(t, {
    extraRun: {
      cleanupPending: true,
      lastResultError: { primary: { code: 'CORE_ERROR' }, cleanup: { confirmed: false, errors: [] } },
    },
  });
  await assert.rejects(
    dirtyResult.projects.goal('resume', { projectId: dirtyResult.projectId }, origin),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );

  // Part D/E/F: sendPending=true, sendState='pending', and sendState='unconfirmed' are NOT silently auto-healed
  // (even when the Host session is already archived with matching cwd/agentId/kind)
  for (const sessionPatch of [
    { sendPending: true, sendState: 'pending' },
    { sendPending: false, sendState: 'pending' },
    { sendPending: false, sendState: 'unconfirmed' },
  ]) {
    let opalSessionGets = 0;
    const dirtySend = await createStuckScreenshotFixture(t, {
      extraRun: { cleanupPending: true },
      extraSessionPatch: sessionPatch,
      extraSessionHost: {
        get: (cwd, runId) => {
          opalSessionGets += 1;
          return {
            session: sessionRow({ sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl', agentId: 'hana-math-worker', cwd, kind: `math-research:${runId}:0`, lifecycle: 'archived' }),
          };
        },
      },
    });
    await assert.rejects(
      dirtySend.projects.goal('resume', { projectId: dirtySend.projectId }, origin),
      { code: 'PROJECT_WORKER_UNSETTLED' },
      `direct resume must refuse ${JSON.stringify(sessionPatch)}`,
    );
    assert.equal(opalSessionGets, 0, `cleanupOnly must skip ${JSON.stringify(sessionPatch)} without probing Host session`);
  }
});

test('reconcile_runs(apply) never aborts/archives foreign sessions (STOP_SESSION_MISMATCH), settles non-Core Host outages with warnings, and keeps pending Core writes fail-closed', async t => {
  // 1. Foreign agent on sess-opal -> STOP_SESSION_MISMATCH NEVER calls abort or archive;
  //    cleanupOnly stays insufficient-evidence while explicit Creator apply settles with warnings + cleanupErrors.
  const foreign = await createStuckScreenshotFixture(t, {
    extraRun: { cleanupPending: true },
    extraSessionHost: {
      get: (cwd, runId) => ({
        session: sessionRow({ sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl', agentId: 'foreign-agent', cwd, kind: `math-research:${runId}:0` }),
      }),
    },
  });
  const rForeignAuto = await foreign.research.projectWorkerReconcile(
    { projectId: foreign.projectId, targets: [{ workerId: foreign.opalId, runId: foreign.extraRunId }], mode: 'apply', cleanupOnly: true },
    { guard: () => true },
  );
  assert.equal(rForeignAuto.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(rForeignAuto.runs[0].missingEvidence, ['HOST_SESSIONS_UNCONFIRMED']);
  assert.equal(foreign.abortedSessionIds.includes('sess-opal'), false);
  assert.equal(foreign.archivedSessionIds.includes('sess-opal'), false);

  const rForeign = await foreign.projects.reconcileRuns({ projectId: foreign.projectId, runIds: [foreign.extraRunId], mode: 'apply' }, origin);
  assert.equal(rForeign.allSettled, true, JSON.stringify(rForeign));
  assert.equal(rForeign.runs[0].status, 'settled');
  assert.deepEqual(rForeign.runs[0].warnings, ['HOST_SESSIONS_UNCONFIRMED']);
  assert.ok(rForeign.runs[0].cleanupErrors.some(e => e.code === 'STOP_SESSION_MISMATCH' && e.sessionId === 'sess-opal'));
  assert.equal(foreign.abortedSessionIds.includes('sess-opal'), false);
  assert.equal(foreign.archivedSessionIds.includes('sess-opal'), false);

  // 2. Host outage ({ ok: false, error: 'HOST_BUSY' }) with an indeterminate Core write (pendingMutations)
  //    MUST STILL fail closed with HOST_SESSIONS_UNCONFIRMED; without pending Core writes, explicit apply
  //    settles with warnings + cleanupErrors while cleanupOnly still refuses.
  const outageCore = await createStuckScreenshotFixture(t, {
    extraRun: { cleanupPending: true, indeterminate: true, pendingMutations: [{ id: 'mut-core-1', operation: 'fact_submit' }] },
    extraSessionHost: {
      get: () => ({ ok: false, error: 'HOST_BUSY' }),
    },
  });
  const rOutageCore = await outageCore.projects.reconcileRuns({ projectId: outageCore.projectId, runIds: [outageCore.extraRunId], mode: 'apply' }, origin);
  assert.equal(rOutageCore.allSettled, false);
  assert.equal(rOutageCore.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(rOutageCore.runs[0].missingEvidence, ['HOST_SESSIONS_UNCONFIRMED']);
  assert.ok(rOutageCore.runs[0].cleanupErrors.some(e => e.code === 'HOST_OPERATION_FAILED' && e.sessionId === 'sess-opal'));

  const outage = await createStuckScreenshotFixture(t, {
    extraRun: { cleanupPending: true },
    extraSessionHost: {
      get: () => ({ ok: false, error: 'HOST_BUSY' }),
    },
  });
  const rOutageAuto = await outage.research.projectWorkerReconcile(
    { projectId: outage.projectId, targets: [{ workerId: outage.opalId, runId: outage.extraRunId }], mode: 'apply', cleanupOnly: true },
    { guard: () => true },
  );
  assert.equal(rOutageAuto.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(rOutageAuto.runs[0].missingEvidence, ['HOST_SESSIONS_UNCONFIRMED']);

  const rOutage = await outage.projects.reconcileRuns({ projectId: outage.projectId, runIds: [outage.extraRunId], mode: 'apply' }, origin);
  assert.equal(rOutage.allSettled, true, JSON.stringify(rOutage));
  assert.equal(rOutage.runs[0].status, 'settled');
  assert.deepEqual(rOutage.runs[0].warnings, ['HOST_SESSIONS_UNCONFIRMED']);
  assert.ok(rOutage.runs[0].cleanupErrors.some(e => e.code === 'HOST_OPERATION_FAILED' && e.sessionId === 'sess-opal'));
  assert.equal(outage.abortedSessionIds.includes('sess-opal'), false, 'must NEVER blind-abort unverified session on HOST_BUSY');
  assert.deepEqual(outage.archivedSessionIds, []);

  // 3. Hard fences (runtimeCleanupPending, indeterminate alone, sendingInput, deferredActive, interruptedObjective)
  //    MUST STILL block explicit reconcile_runs(apply) when Host confirmation fails!
  for (const [label, extraRun] of [
    ['runtimeCleanupPending', { cleanupPending: true, runtimeCleanupPending: true, runtimeCleanupError: { code: 'CORE_DISPOSE_FAILED', message: 'CORE_DISPOSE_FAILED', indeterminate: true } }],
    ['indeterminate-alone', { cleanupPending: true, indeterminate: true }],
    ['sendingInput', { cleanupPending: true, sendingInput: { count: 1 } }],
    ['deferredActive', { state: 'running', phase: 'working', cleanupPending: false, endedAt: undefined }],
    ['interruptedObjective', { state: 'interrupted', phase: 'interrupted', stopRequested: false, cleanupPending: true }],
  ]) {
    const fenced = await createStuckScreenshotFixture(t, {
      extraRun,
      extraSessionHost: { get: () => ({ ok: false, error: 'HOST_BUSY' }) },
    });
    const rFenced = await fenced.projects.reconcileRuns({ projectId: fenced.projectId, runIds: [fenced.extraRunId], mode: 'apply' }, origin);
    assert.equal(rFenced.allSettled, false, `${label} must stay blocked on Host outage`);
    assert.equal(rFenced.runs[0].status, 'insufficient-evidence', `${label} status`);
    assert.deepEqual(rFenced.runs[0].missingEvidence, ['HOST_SESSIONS_UNCONFIRMED'], `${label} missingEvidence`);
    assert.equal(fenced.abortedSessionIds.includes('sess-opal'), false, `${label} must not blind-abort`);
  }
});

// These live runs use Research directly, so the fixture owns ProjectService's run index.
async function startFirstWorker(store, research, input, options) {
  const { projectId, workerId } = input;
  const file = `research/projects/${projectId}/project.json`;
  const project = { schemaVersion: 2, collaboration: 'objective', projectId, state: 'ready', revision: 1, researchers: [] };
  await store.write(file, JSON.stringify(project));
  await research.confirmProjectAdmission(projectId, [], () => true, { fresh: true });
  const { runId } = await research.startWorkerRun(input, { callToken: 'main-tok', sessionPath: '/fixture/main.jsonl' }, options);
  project.researchers.push({ workerId, runs: [runId], lastRun: runId, start: { state: 'started', runId } });
  project.revision++;
  await store.write(file, JSON.stringify(project), true);
}

test('live project-worker terminate() records honest cleanupPending on Host failures, converges across restart via cleanupOnly reconcile, and preserves Core disposal fence', async t => {
  async function runLiveTermination({ coreDisposeFails = false } = {}) {
    const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-live-term-')));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
    const projectId = 'project-live-term';
    const runId = `run-${randomUUID()}`;
    const leaseId = 'd' + randomUUID().replaceAll('-', '').slice(0, 20);
    const store = createContextStore(dataDir);
    const pool = createPrivatePool({ dataDir, models: { listAvailable: async () => ({ models: [MODEL] }) } });
    const operator = { actor: 'operator', guard() {}, recheck: async () => true };
    const profile = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Amber', displayName: 'Amber', model: MODEL, cost: 1 } }, operator);
    const workerId = profile.profileId;
    await pool.authorize({ projectId, researchers: ['Amber'], capacity: 1, expectedRevision: 0 }, operator);
    const contexts = createContextService({ dataDir });
    await contexts.prepare({ projectId, problem: 'Prove theorem.', operatorProfile: 'Fixture', workerTask: 'Task\n' });
    const ws = await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
    const { task: assignment, taskIdentity, receiptIdentity } = await readWorkerAssignment(store, { projectId, workerId, cwd: ws.cwd }, () => {});
    const sha256 = createHash('sha256').update(assignment).digest('hex');

    const tasks = new Map();
    const schedules = new Map();
    const agents = [
      { id: 'hana-math-main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
      { id: 'hana-math-worker', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' } },
      { id: 'hana-math-verifier', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'verifier' } },
    ];
    let handler;
    let failHostCleanup = false;
    let boundWorkerAgentId = null;
    const sdk = {
      dataDir,
      resources: {},
      agents: {
        async list() { return { ok: true, agents: structuredClone(agents) }; },
        async get(id) { return { ok: true, agent: structuredClone(agents.find(a => a.id === id)) }; },
      },
      models: { async listAvailable() { return { ok: true, models: [{ ...MODEL, thinkingLevels: [] }] }; } },
      tasks: {
        async registerHandler(_key, h) { handler = h; return () => {}; },
        async create(input) {
          const taskId = `app:hana-math:t-${tasks.size + 1}`;
          const row = {
            taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery,
            handlerKey: input.handlerKey ?? null, status: 'running',
            parentSessionId: input.scope === 'session' ? 'main-sid' : null,
            parentSessionPath: input.scope === 'session' ? '/fixture/main.jsonl' : null,
            metadata: structuredClone(input.metadata ?? {}),
          };
          tasks.set(taskId, row);
          return structuredClone(row);
        },
        async get(taskId) {
          if (failHostCleanup) throw Object.assign(new Error(`Task host error: ${taskId}`), { code: 'APP_HOST_ERROR' });
          return structuredClone(tasks.get(taskId));
        },
        async list() { return [...tasks.values()].map(r => structuredClone(r)); },
        async listSchedules() { return [...schedules.values()].map(r => structuredClone(r)); },
        async schedule(input) {
          const scheduleId = `sched-${schedules.size + 1}`;
          schedules.set(scheduleId, { scheduleId, pluginId: 'hana-math', scope: input.scope, handlerKey: input.handlerKey, payload: structuredClone(input.payload) });
          return structuredClone(schedules.get(scheduleId));
        },
        async unschedule(id) {
          if (failHostCleanup) throw Object.assign(new Error('Unschedule failed'), { code: 'APP_HOST_ERROR' });
          schedules.delete(id);
          return { ok: true };
        },
        async complete(taskId) {
          if (failHostCleanup) throw Object.assign(new Error('Complete failed'), { code: 'APP_HOST_ERROR' });
          tasks.get(taskId).status = 'completed';
          return structuredClone(tasks.get(taskId));
        },
        async fail(taskId) {
          if (failHostCleanup) throw Object.assign(new Error('Fail failed'), { code: 'APP_HOST_ERROR' });
          tasks.get(taskId).status = 'failed';
          return structuredClone(tasks.get(taskId));
        },
        async getDelivery(taskId) { return { taskId, state: 'delivered' }; },
      },
      sessions: {
        async get({ sessionId }) {
          if (failHostCleanup) throw Object.assign(new Error('Host session error'), { code: 'APP_HOST_ERROR' });
          if (sessionId === 'sess-live-w1') {
            return { session: sessionRow({ sessionId, path: '/fixture/sess-live-w1.jsonl', agentId: boundWorkerAgentId, cwd: ws.cwd, kind: `math-research:${runId}:0`, lifecycle: 'archived' }) };
          }
          return { session: null };
        },
        async list() { return { sessions: [] }; },
        async context() { throw Object.assign(new Error('Context error'), { code: 'APP_HOST_ERROR' }); },
        async abort() { throw Object.assign(new Error('Abort error'), { code: 'APP_HOST_ERROR' }); },
      },
    };
    installResearcherFixture(sdk, agents);
    const profiles = {
      async getRoleModel(role) { return { role, source: 'saved-role', agentId: `hana-math-${role}`, model: { ...MODEL }, instanceState: 'active' }; },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
    };
    const fakeSessions = {
      start(input) {
        boundWorkerAgentId = input.selection.agentId;
        const snap = {
          role: input.role, agentId: input.selection.agentId, model: input.selection.model, cwd: input.cwd, kind: input.kind,
          sessionId: 'sess-live-w1', sessionPath: '/fixture/sess-live-w1.jsonl',
          state: 'running', phase: 'awaiting-agent-end', sendState: 'accepted', sendPending: false,
          setupPending: false, finalizing: false, active: true, cleanupPending: false, abortOutcome: 'not-requested',
          modelTurn: 1, turnEnded: false,
        };
        const done = Promise.withResolvers();
        setImmediate(async () => {
          try {
            await input.onBound({ ...snap });
            failHostCleanup = true;
            snap.state = 'failed';
            snap.phase = 'failed';
            snap.cleanupPending = true;
            snap.abortOutcome = 'failed';
            await input.onUpdate?.({ ...snap });
            done.resolve({ ...snap });
          } catch (err) {
            done.reject(err);
          }
        });
        return {
          done: done.promise,
          nextTurn: () => done.promise,
          snapshot: () => ({ ...snap }),
          stop: async () => { throw Object.assign(new Error('Host session stop exploded'), { code: 'APP_HOST_ERROR' }); },
          resume: async () => ({ accepted: true }),
          complete: async () => ({ ...snap, state: 'completed' }),
        };
      },
      async dispose() {},
    };
    const research = await createResearchService(sdk, {
      contexts, profiles, sessions: fakeSessions,
      createCore: () => ({
        call: async () => ({}),
        dispose: async () => {
          if (coreDisposeFails) throw Object.assign(new Error('Core kill failed'), { code: 'CORE_DISPOSE_FAILED', indeterminate: true });
          return { confirmed: true };
        },
      }),
      literature: { search: async () => ({ results: [] }) },
    });

    let lease;
    await pool.transaction(async ({ index, commit }) => {
      const grant = index.grants[projectId];
      const member = grant.members.find(m => m.id === workerId);
      lease = {
        id: leaseId, kind: 'refinement', projectId, branchId: 'rb-aaaaaaaaaaaa', taskId: 'rt-aaaaaaaaaaaa',
        person: workerId, romanName: 'Amber', version: 1, attempt: runId, root: grant.root, cost: 1,
        actor: 'main-sid', membership: member.membership, profileRevision: profile.revision, sha256, taskSha: sha256,
        taskIdentity,
        receiptIdentity,
      };
      index.reservations[leaseId] = lease;
      await commit();
    });
    await store.write(`${POOL_ROOT}/requests/${projectId}/${leaseId}.json`, JSON.stringify({ key: leaseId, projectId, person: workerId, attempt: runId, assignment }));
    const selection = await research.prepareResearcher({
      projectId,
      profile: { ...profile, identity: '', instructions: '' },
      refinement: true,
      assertAdmission() {},
    });
    await startFirstWorker(store, research,
      { projectId, workerId, workerPolicy: { maxRounds: 1, roundDelaySeconds: 0, roundTimeoutSeconds: 60 }, timeoutSeconds: 120 },
      {
        refinementScope: { branchId: 'rb-aaaaaaaaaaaa', taskId: 'rt-aaaaaaaaaaaa', allowedFactIds: [] },
        privateAssignment: { ...lease, selection },
      },
    );
    const sched = [...schedules.values()][0];
    await handler.run({ kind: 'schedule', scheduleId: sched.scheduleId, input: sched.payload });

    let st, disk;
    try {
      for (let i = 0; i < 100; i++) {
        st = await research.projectWorkerStatus(projectId, runId);
        if (st.state !== 'queued' && st.state !== 'running' && !st.coordinatorActive) {
          disk = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', runId, 'run.json'), 'utf8'));
          break;
        }
        await new Promise(r => setTimeout(r, 20));
      }
      assert.ok(disk, 'run did not terminate');
    } finally {
      await research.dispose();
    }

    // Simulate process restart once Host recovers: cleanupOnly reconcile finishes failing lingering running tasks
    // for pure Host cleanup failures, while skipping runs with real Core disposal failures.
    failHostCleanup = false;
    const reopened = await createResearchService(sdk, {
      contexts, profiles, sessions: fakeSessions,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
    });
    let restartOutcome = null;
    try {
      restartOutcome = await reopened.projectWorkerReconcile(
        { projectId, targets: [{ workerId, runId }], mode: 'apply', cleanupOnly: true },
        { guard: () => true },
      );
    } finally {
      await reopened.dispose();
    }
    return { st, disk, tasks, restartOutcome };
  }

  // Case 1: Host session stop + task settlement fail, Core disposes cleanly ->
  // live terminate() stays honest (cleanupPending: true, tasks still pending — never forges clean settlement),
  // and once Host recovers across restart, cleanupOnly reconcile fails both lingering Host tasks and settles the run!
  const clean = await runLiveTermination({ coreDisposeFails: false });
  assert.equal(clean.st.state, 'failed');
  assert.equal(clean.st.cleanupPending, true);
  assert.equal(clean.disk.cleanupPending, true);
  assert.equal(clean.disk.taskSettlementPending, true);
  assert.equal(clean.disk.coreTaskSettlementPending, true);
  assert.equal(clean.disk.runtimeCleanupPending, false);
  assert.equal(clean.disk.workerSettledAt, undefined);
  assert.equal(clean.restartOutcome.runs[0].status, 'settled');
  for (const task of clean.tasks.values()) assert.equal(task.status, 'failed');

  // Case 2: Core child process disposal fails -> real safety fence preserved across live termination AND restart cleanupOnly!
  const brokenCore = await runLiveTermination({ coreDisposeFails: true });
  assert.equal(brokenCore.st.state, 'failed');
  assert.equal(brokenCore.st.cleanupPending, true);
  assert.equal(brokenCore.st.runtimeCleanupPending, true);
  assert.equal(brokenCore.restartOutcome.runs[0].status, 'skipped-non-cleanup');
  assert.equal(brokenCore.restartOutcome.runs[0].settled, false);
});

test('reconcileCleanupOnlyRuns preserves start.state=unknown, keeps project.json read-only on zero-heal rejection, refuses Main and superseded projects, and works on resumeWithNewMain', async t => {
  const readProj = (dataDir, projectId) => fs.readFile(path.join(dataDir, 'research/projects', projectId, 'project.json'), 'utf8').then(JSON.parse);

  // 1. worker.start.state === 'unknown' is NEVER promoted to 'settled' and reconcileCleanupOnlyRuns never mutates researchers
  //    (tested for both already-settled and cleanup-only runs; getMainBinding may bump revision by at most 1 before checkRetiredMain)
  for (const amberRunPatch of [
    null,
    {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [], reconciledAt: 1600,
      recovery: { schedules: true, tasks: true, coreTasks: true, sessions: true },
      sessionPatch: { cleanupPending: false, abortOutcome: 'idle-confirmed' },
    },
  ]) {
    const unknownStart = await createStuckScreenshotFixture(t, {
      amberRunPatch,
      projectPatch(proj) { proj.researchers[0].start.state = 'unknown'; },
    });
    const beforeUnknown = await readProj(unknownStart.dataDir, unknownStart.projectId);
    await assert.rejects(
      unknownStart.projects.goal('resume', { projectId: unknownStart.projectId }, origin),
      err => ['PROJECT_WORKER_UNSETTLED', 'PROJECT_HISTORY_UNCONFIRMED'].includes(err?.code),
    );
    const afterUnknown = await readProj(unknownStart.dataDir, unknownStart.projectId);
    assert.equal(afterUnknown.revision, beforeUnknown.revision + 1);
    assert.deepEqual(afterUnknown.researchers, beforeUnknown.researchers);
    assert.equal(afterUnknown.researchers[0].start.state, 'unknown');
  }

  // 2. Rejected resume with zero healed runs (already-settled worker + blocked sibling) leaves researchers untouched
  const zeroHeal = await createStuckScreenshotFixture(t, {
    amberRunPatch: {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [], reconciledAt: 1600,
      recovery: { schedules: true, tasks: true, coreTasks: true, sessions: true },
      sessionPatch: { cleanupPending: false, abortOutcome: 'idle-confirmed' },
    },
    extraRun: {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [],
      sendingInput: { count: 1 },
    },
    projectPatch(proj) {
      // Keep only Amber (already settled on disk) and Opal (sendingInput blocker)
      proj.researchers = proj.researchers.filter(r => r.lastRun !== proj.researchers[1].lastRun);
    },
  });
  const beforeZeroHeal = await readProj(zeroHeal.dataDir, zeroHeal.projectId);
  await assert.rejects(
    zeroHeal.projects.goal('resume', { projectId: zeroHeal.projectId }, origin),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );
  const afterZeroHeal = await readProj(zeroHeal.dataDir, zeroHeal.projectId);
  assert.equal(afterZeroHeal.revision, beforeZeroHeal.revision + 1);
  assert.deepEqual(afterZeroHeal.researchers, beforeZeroHeal.researchers);

  // 3. The bound Main cannot resume a stopped Goal or trigger cleanup during recovery.
  const stoppedProject = await createStuckScreenshotFixture(t, {
    projectPatch(proj, { newMain }) {
      delete proj.mainRebind;
      delete proj.mainHandoff;
      proj.main = newMain;
    },
    goalPatch(goal, { newMain }) {
      goal.state = 'stopped';
      goal.main = { privatePool: true, sessionId: newMain.sessionId, sessionPath: newMain.sessionPath, agentId: newMain.agentId, cwd: newMain.cwd, kind: newMain.kind, identityConfirmed: true };
      goal.send = null;
      goal.workerStop = { state: 'not-requested', generation: 1, cleanupPending: false };
    },
  });
  const selfMainCtx = { callToken: 'main-tok', sessionPath: stoppedProject.newMain.sessionPath };
  const beforeSelf = await readProj(stoppedProject.dataDir, stoppedProject.projectId);
  await assert.rejects(
    stoppedProject.projects.goal('resume', { projectId: stoppedProject.projectId }, selfMainCtx),
    { code: 'MAIN_CONTROL_FORBIDDEN' },
  );
  const afterSelf = await readProj(stoppedProject.dataDir, stoppedProject.projectId);
  assert.deepEqual(afterSelf, beforeSelf);
  assert.equal(stoppedProject.archivedSessionIds.length, 0);

  // 4. Superseded project rejects resume with PROJECT_SUPERSEDED_READONLY and mutates nothing
  const superseded = await createStuckScreenshotFixture(t, {
    projectPatch: { lifecycle: 'superseded', supersededByProjectId: 'project-successor-01' },
  });
  const revBeforeSup = (await readProj(superseded.dataDir, superseded.projectId)).revision;
  await assert.rejects(
    superseded.projects.goal('resume', { projectId: superseded.projectId }, origin),
    { code: 'PROJECT_SUPERSEDED_READONLY' },
  );
  assert.equal((await readProj(superseded.dataDir, superseded.projectId)).revision, revBeforeSup);
  assert.equal(superseded.archivedSessionIds.length, 0);

  // 5. resumeWithNewMain (newMain: true) on a paused Goal with pure cleanup-only dead Worker runs auto-heals, creates New Main, wakes it, and frees 3/10 budget
  const rebindFix = await createStuckScreenshotFixture(t, {
    allowCreateMain: true,
    projectPatch(proj, { oldMain }) {
      proj.main = { ...oldMain, lifecycle: 'active' };
      delete proj.mainRebind;
      delete proj.mainHandoff;
    },
  });
  const rebound = await rebindFix.projects.goal('resume', { projectId: rebindFix.projectId, newMain: true }, origin);
  assert.equal(rebound.state, 'active');
  assert.equal(rebindFix.createdMains.length, 1);
  const rebindMainId = rebindFix.createdMains[0].sessionId;
  for (let i = 0; i < 40 && !rebindFix.wakeSends.some(s => s.sessionId === rebindMainId); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(rebindFix.wakeSends.some(s => s.sessionId === rebindMainId));
  const afterPool = await rebindFix.pool.transaction(async tx => rebindFix.pool.team(tx.index, rebindFix.projectId));
  assert.equal(afterPool.remaining, 10);
});

test('projectWorkerReconcile guards corrupt bindings, creating sessions, taskCreatePending, finished running tasks, task handler errors, concurrent recoveryCheck, and guard-aborted persist', async t => {
  // 1. Corrupt binding/selection mismatch is skipped by cleanupOnly
  const corrupt = await createStuckScreenshotFixture(t, {
    extraRun: {
      cleanupPending: false,
      abortOutcome: 'confirmed',
      cleanupErrors: [],
      selections: { worker: { source: 'private-pool', romanName: 'Opal', agentId: 'different-agent' } },
    },
    extraSessionPatch: ({ cwd, runId, workerId }) => ({
      cleanupPending: false,
      abortOutcome: 'idle-confirmed',
      binding: { runId, projectId: 'project-stuck-workers', workerId, role: 'worker', agentId: 'WRONG-AGENT', cwd, sessionId: 'sess-opal', sessionPath: '/fixture/sess-opal.jsonl', submissionId: null },
    }),
  });
  const rCorrupt = await corrupt.research.projectWorkerReconcile(
    { projectId: corrupt.projectId, targets: [{ workerId: corrupt.opalId, runId: corrupt.extraRunId }], mode: 'apply', cleanupOnly: true },
    { guard: () => true },
  );
  assert.equal(rCorrupt.runs[0].status, 'skipped-non-cleanup');
  assert.equal(rCorrupt.runs[0].settled, false);

  // 2. Unrecorded creating session (sessionId: null) is skipped by cleanupOnly
  const creating = await createStuckScreenshotFixture(t, {
    extraRun: { cleanupPending: true },
    extraSessionPatch: { sessionId: null, sessionPath: null, state: 'creating', phase: 'creating', sendState: 'not-sent' },
  });
  const rCreating = await creating.research.projectWorkerReconcile(
    { projectId: creating.projectId, targets: [{ workerId: creating.opalId, runId: creating.extraRunId }], mode: 'apply', cleanupOnly: true },
    { guard: () => true },
  );
  assert.equal(rCreating.runs[0].status, 'skipped-non-cleanup');
  assert.equal(rCreating.runs[0].settled, false);

  // 3. taskCreatePending / coreTaskCreatePending are skipped by cleanupOnly
  for (const patch of [{ taskCreatePending: true }, { coreTaskCreatePending: true }]) {
    const createPend = await createStuckScreenshotFixture(t, { extraRun: { cleanupPending: true, ...patch } });
    const res = await createPend.research.projectWorkerReconcile(
      { projectId: createPend.projectId, targets: [{ workerId: createPend.opalId, runId: createPend.extraRunId }], mode: 'apply', cleanupOnly: true },
      { guard: () => true },
    );
    assert.equal(res.runs[0].status, 'skipped-non-cleanup');
    assert.equal(res.runs[0].settled, false);
  }

  // 4. Finished run with running root or Core task: skipped by cleanupOnly, explicit apply updates
  //    taskTerminalExpected / coreTaskTerminalExpected to 'failed'; split-failure with pending Core mutation
  //    blocks on Attempt 1 and converges on Attempt 2 without TASK_RECEIPT_MISMATCH.
  for (const kind of ['root', 'core']) {
    let sessionBusy = true;
    const finishedSplit = await createStuckScreenshotFixture(t, {
      extraRun: {
        state: 'finished', phase: 'finished', cleanupPending: true,
        indeterminate: true, pendingMutations: [{ id: `mut-${kind}`, operation: 'fact_submit' }],
        taskSettlementPending: kind === 'root', taskTerminalExpected: 'completed',
        coreTaskSettlementPending: kind === 'core', coreTaskTerminalExpected: 'completed',
      },
      extraSessionHost: {
        get: (cwd, runId) => {
          if (sessionBusy) return { ok: false, error: 'HOST_BUSY', session: null };
          return {
            session: sessionRow({ sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl', agentId: 'hana-math-worker', cwd, kind: `math-research:${runId}:0`, lifecycle: 'archived' }),
          };
        },
      },
      extraTaskPatch: kind === 'root'
        ? { root: { status: 'running' }, core: { status: 'completed' } }
        : { root: { status: 'completed' }, core: { status: 'running' } },
    });
    const rFinAuto = await finishedSplit.research.projectWorkerReconcile(
      { projectId: finishedSplit.projectId, targets: [{ workerId: finishedSplit.opalId, runId: finishedSplit.extraRunId }], mode: 'apply', cleanupOnly: true },
      { guard: () => true },
    );
    assert.equal(rFinAuto.runs[0].status, 'skipped-non-cleanup');
    const targetTaskId = kind === 'root' ? 'app:hana-math:opal-root' : 'app:hana-math:opal-core';
    assert.equal(finishedSplit.hostTasks.get(targetTaskId).status, 'running');

    // Attempt 1 (pending Core mutation present): fails task while HOST_BUSY keeps insufficient-evidence
    const rFinSplit1 = await finishedSplit.research.projectWorkerReconcile(
      { projectId: finishedSplit.projectId, targets: [{ workerId: finishedSplit.opalId, runId: finishedSplit.extraRunId }], mode: 'apply' },
      { guard: () => true },
    );
    assert.equal(rFinSplit1.runs[0].status, 'insufficient-evidence');
    assert.deepEqual(rFinSplit1.runs[0].missingEvidence, ['HOST_SESSIONS_UNCONFIRMED']);
    assert.equal(finishedSplit.hostTasks.get(targetTaskId).status, 'failed');

    // Attempt 2: Once Host session recovers, retry converges instead of deadlocking on TASK_RECEIPT_MISMATCH
    sessionBusy = false;
    const rFinSplit2 = await finishedSplit.research.projectWorkerReconcile(
      { projectId: finishedSplit.projectId, targets: [{ workerId: finishedSplit.opalId, runId: finishedSplit.extraRunId }], mode: 'apply' },
      { guard: () => true },
    );
    assert.equal(rFinSplit2.runs[0].status, 'settled', JSON.stringify(rFinSplit2));
    const finDisk = JSON.parse(await fs.readFile(path.join(finishedSplit.dataDir, 'research/runs', finishedSplit.extraRunId, 'run.json'), 'utf8'));
    assert.equal(finDisk[kind === 'root' ? 'taskTerminalExpected' : 'coreTaskTerminalExpected'], 'failed');
  }

  // 5. Unlisted coreTaskId throwing APP_HOST_ERROR("task handler not found") does NOT settle as evicted
  const badTaskMsg = await createStuckScreenshotFixture(t, {
    extraRun: { cleanupPending: true, coreTaskSettlementPending: true },
    extraSessionHost: {
      get: (cwd, runId) => ({
        session: sessionRow({ sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl', agentId: 'hana-math-worker', cwd, kind: `math-research:${runId}:0`, lifecycle: 'archived' }),
      }),
    },
    extraTaskPatch: { deleteCore: true },
    onTaskGet(taskId) {
      if (taskId === 'app:hana-math:opal-core') {
        throw Object.assign(new Error('task handler not found'), { code: 'APP_HOST_ERROR' });
      }
      return undefined;
    },
  });
  const rBadTask = await badTaskMsg.research.projectWorkerReconcile(
    { projectId: badTaskMsg.projectId, targets: [{ workerId: badTaskMsg.opalId, runId: badTaskMsg.extraRunId }], mode: 'apply', cleanupOnly: true },
    { guard: () => true },
  );
  assert.equal(rBadTask.runs[0].status, 'insufficient-evidence');
  assert.deepEqual(rBadTask.runs[0].missingEvidence, ['HOST_CORE_TASK_UNCONFIRMED']);

  // 6. Concurrent projectWorkerRecheck blocks projectWorkerReconcile with COORDINATOR_ACTIVE
  let pauseList = null;
  const listEntered = Promise.withResolvers();
  const listRelease = Promise.withResolvers();
  const concurrent = await createStuckScreenshotFixture(t, {
    extraRun: {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [],
      error: { code: 'SESSION_NOT_COMPLETED', message: 'SESSION_NOT_COMPLETED', indeterminate: false },
    },
    extraSessionPatch: { cleanupPending: false, abortOutcome: 'idle-confirmed' },
    extraSessionHost: {
      get: (cwd, runId) => ({
        session: sessionRow({ sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl', agentId: 'hana-math-worker', cwd, kind: `math-research:${runId}:0`, lifecycle: 'archived' }),
      }),
    },
    async onTaskList() {
      if (pauseList) {
        listEntered.resolve();
        await listRelease.promise;
      }
    },
  });
  pauseList = true;
  const recheckPromise = concurrent.research.projectWorkerRecheck(
    { projectId: concurrent.projectId, workerId: concurrent.opalId, runId: concurrent.extraRunId },
    { guard: () => true },
  );
  await listEntered.promise;
  const rConcurrent = await concurrent.research.projectWorkerReconcile(
    { projectId: concurrent.projectId, targets: [{ workerId: concurrent.opalId, runId: concurrent.extraRunId }], mode: 'apply' },
    { guard: () => true },
  );
  assert.equal(rConcurrent.runs[0].status, 'blocked');
  assert.deepEqual(rConcurrent.runs[0].missingEvidence, ['COORDINATOR_ACTIVE']);
  pauseList = false;
  listRelease.resolve();
  const recheckDone = await recheckPromise;
  assert.notEqual(recheckDone.code, 'RECHECK_GUARD_INVALID');

  // 7. Guard rejection right before disk commit leaves run.json AND in-memory r.meta untouched
  let allowGuard = true;
  let coreTaskChecked = false;
  const guardAbort = await createStuckScreenshotFixture(t, {
    extraRun: {
      cleanupPending: true,
      indeterminate: true,
      runtimeCleanupPending: true,
      runtimeCleanupError: { code: 'CORE_DISPOSE_FAILED', message: 'CORE_DISPOSE_FAILED', indeterminate: true },
    },
    extraSessionHost: {
      get: (cwd, runId) => ({
        session: sessionRow({ sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl', agentId: 'hana-math-worker', cwd, kind: `math-research:${runId}:0`, lifecycle: 'archived' }),
      }),
    },
    onTaskGet(taskId) {
      if (taskId === 'app:hana-math:opal-core') coreTaskChecked = true;
      return undefined;
    },
  });
  const runFile = path.join(guardAbort.dataDir, 'research/runs', guardAbort.extraRunId, 'run.json');
  const beforeBytes = await fs.readFile(runFile, 'utf8');
  let postCoreGuardCalls = 0;
  await assert.rejects(
    guardAbort.research.projectWorkerReconcile(
      { projectId: guardAbort.projectId, targets: [{ workerId: guardAbort.opalId, runId: guardAbort.extraRunId }], mode: 'apply' },
      {
        guard() {
          if (coreTaskChecked) {
            postCoreGuardCalls += 1;
            // Allow reconcile's post-read guard to complete, then fail on the persist/writeGuarded boundary
            if (postCoreGuardCalls >= 3) allowGuard = false;
          }
          if (!allowGuard) throw Object.assign(new Error('MAIN_CONTROL_TIMEOUT'), { code: 'MAIN_CONTROL_TIMEOUT' });
          return true;
        },
      },
    ),
    { code: 'MAIN_CONTROL_TIMEOUT' },
  );
  assert.ok(postCoreGuardCalls >= 3);
  assert.equal(await fs.readFile(runFile, 'utf8'), beforeBytes);
  const afterDiag = guardAbort.research.projectWorkerDiagnostic(guardAbort.projectId, guardAbort.extraRunId);
  assert.equal(afterDiag.indeterminate, true);
  assert.equal(afterDiag.runtimeCleanupPending, true);
  assert.equal(afterDiag.cleanupPending, true);
});

test('reconcileCleanupOnlyRuns retry convergence, resumeWithNewMain with interrupted Objective worker, and EXPLICIT_STOP on stopRequested turn', async t => {
  // Part A: Split-failure retry convergence (run.json already settled in attempt 1, project.json still stale)
  const retryFix = await createStuckScreenshotFixture(t, {
    amberRunPatch: {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [], reconciledAt: 1600,
      recovery: { schedules: true, tasks: true, coreTasks: true, sessions: true },
      sessionPatch: { cleanupPending: false, abortOutcome: 'idle-confirmed' },
    },
    projectPatch(proj, { amberRunId }) {
      // Simulate attempt 1 having settled amber's run.json before timing out prior to save(p):
      // project.json still has start.state='started' and stale status with cleanupPending=true
      proj.researchers = [proj.researchers[0]];
      proj.researchers[0].status = {
        runId: amberRunId, projectId: proj.projectId, workerId: proj.researchers[0].workerId,
        mode: 'project-worker', state: 'failed', phase: 'failed', cleanupPending: true,
      };
    },
  });
  const resumedRetry = await retryFix.projects.goal('resume', { projectId: retryFix.projectId }, origin);
  assert.equal(resumedRetry.state, 'active');
  const retryProj = JSON.parse(await fs.readFile(path.join(retryFix.dataDir, 'research/projects', retryFix.projectId, 'project.json'), 'utf8'));
  assert.equal(retryProj.researchers[0].start.state, 'settled');
  assert.equal(retryProj.researchers[0].status.cleanupPending, false);

  // Part B: resumeWithNewMain (newMain: true) on restarted project with clean Goal delivery + crash-interrupted Objective worker
  const interruptedRunId = 'run-44444444-4444-4444-8444-444444444444';
  const interruptedKey = 'd' + 'e'.repeat(20);
  const taskText = 'Obj';
  const taskSha = createHash('sha256').update(taskText).digest('hex');
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-rebind-interrupted-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const projectId = 'project-rebind-interrupted';
  const pool = createPrivatePool({ dataDir, models: { listAvailable: async () => ({ models: [MODEL] }) } });
  const operator = { actor: 'operator', guard() {}, recheck: async () => true };
  const prof = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Amber', displayName: 'Amber', model: MODEL, cost: 1 } }, operator);
  await pool.authorize({ projectId, researchers: ['Amber'], capacity: 10, expectedRevision: 0 }, operator);
  const amberId = prof.profileId;
  const contexts = createContextService({ dataDir });
  await contexts.prepare({ projectId, problem: 'Prove theorem.', operatorProfile: 'Fixture', workerTask: 'Unassigned\n' });
  await contexts.prepareProjectWorkspace({ projectId, role: 'main' });
  const amberWs = await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: amberId });
  const intStore = createContextStore(dataDir);
  await contexts.assignWorkerTask({ projectId, workerId: amberId, task: taskText }, { assertAdmission() {} });
  const { taskIdentity: intTaskIdentity, receiptIdentity: intReceiptIdentity } = await readWorkerAssignment(intStore, { projectId, workerId: amberId, cwd: amberWs.cwd }, () => {});
  const oldMain = {
    sessionId: 'main-old-clean', path: '/fixture/main-old-clean.jsonl', sessionPath: '/fixture/main-old-clean.jsonl',
    agentId: 'hana-math-main', cwd: path.join(dataDir, `context/projects/${projectId}/main`),
    kind: `math-project:${projectId}:main`, namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math',
    lifecycle: 'active', privatePool: true, state: 'ready', identityConfirmed: true, model: MODEL,
    toolSelection: { sessionId: 'main-old-clean', requested: TEAM_TOOL_NAMES, resolved: TEAM_TOOL_NAMES, effective: 'current', pendingToolNames: null },
  };
  let leaseSnapshot;
  await pool.transaction(async tx => {
    const root = tx.index.grants[projectId].root;
    const member = tx.index.grants[projectId].members.find(m => m.id === amberId);
    leaseSnapshot = {
      id: interruptedKey, kind: 'goal', projectId, objectiveId: 'obj-1', goalId: 'goal-1', generation: 1, root,
      person: amberId, romanName: 'Amber', cost: 1, version: 1, membership: member.membership, attempt: interruptedRunId,
      profileRevision: prof.revision, taskSha, sha256: taskSha, title: 'Obj', guidance: null,
      taskIdentity: intTaskIdentity, receiptIdentity: intReceiptIdentity,
      actor: oldMain.sessionId, state: 'started', stopping: false,
    };
    tx.index.reservations[interruptedKey] = leaseSnapshot;
    await tx.commit();
    const reqDir = path.join(dataDir, POOL_ROOT, 'requests', projectId);
    await fs.mkdir(reqDir, { recursive: true });
    await fs.writeFile(path.join(reqDir, `${interruptedKey}.json`), JSON.stringify({
      op: 'objective', projectId, key: interruptedKey, person: amberId, membership: member.membership,
      objectiveId: 'obj-1', goalId: 'goal-1', generation: 1, actor: oldMain.sessionId,
      at: 1000, assignment: taskText, attempt: interruptedRunId, snapshot: leaseSnapshot,
      profile: tx.index.people[amberId].sha256, result: { state: 'unconfirmed' },
    }));
  });
  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(path.join(projDir, 'objectives'), { recursive: true });
  await fs.writeFile(path.join(projDir, 'objectives/project.md'), '');
  await fs.writeFile(path.join(projDir, 'objectives/obj-1.json'), JSON.stringify({
    schemaVersion: 1, projectId, objectiveId: 'obj-1', title: 'Obj', statement: 'Obj', status: 'active',
    leaderLease: null, createdAt: 1000, updatedAt: 1000,
  }));
  await fs.writeFile(path.join(projDir, 'objectives/obj-1.md'), '');
  await fs.writeFile(path.join(projDir, 'objectives/obj-1.memory.jsonl'), '');
  await fs.writeFile(path.join(projDir, 'input.json'), JSON.stringify({ problem: 'Prove theorem.' }));
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId, state: 'ready', revision: 2, createdAt: 1000, updatedAt: 2000,
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:setup-1', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    startup: { state: 'accepted' }, error: null,
    assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
    main: oldMain,
    researchers: [{
      workerId: amberId, runs: [interruptedRunId], lastRun: interruptedRunId, status: null,
      assignment: { state: 'assigned', version: 1, decision: interruptedKey, sha256: taskSha, taskFile: `context/projects/${projectId}/workers/${amberId}/TASK.md` },
      start: { state: 'started', runId: interruptedRunId, decision: interruptedKey },
      runOwnership: { [interruptedRunId]: { decision: interruptedKey, kind: 'goal', version: 1 } },
    }],
  }));
  await fs.writeFile(path.join(amberWs.cwd, 'run-ref.json'), JSON.stringify({ schemaVersion: 1, projectId, workerId: amberId, runId: interruptedRunId }));
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/main-controls', `${projectId}.json`), JSON.stringify({
    schemaVersion: 2, projectId, goalId: 'goal-1', generation: 1, revision: 2, state: 'paused',
    authorization: { explicit: true, at: 1000 },
    main: { privatePool: true, sessionId: oldMain.sessionId, sessionPath: oldMain.sessionPath, agentId: oldMain.agentId, cwd: oldMain.cwd, kind: oldMain.kind, identityConfirmed: true },
    nextControlAt: 100000, nextAuditAt: 200000, lastAuditAt: null,
    due: { control: null, audit: null },
    alarm: null,
    send: { id: 'send-clean', generation: 1, state: 'accepted', acceptance: 'accepted', invoked: true, late: false },
    lateDelivery: null,
    workerStop: { state: 'not-requested', generation: 1, cleanupPending: false },
    completion: null,
    error: null,
  }));
  await fs.mkdir(path.join(dataDir, 'research/runs', interruptedRunId), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/runs', interruptedRunId, 'run.json'), JSON.stringify({
    schemaVersion: 2, projectId, mode: 'project-worker', state: 'running', phase: 'working',
    runId: interruptedRunId, workerId: amberId, taskId: 'app:hana-math:int-root', coreTaskId: 'app:hana-math:int-core',
    createdAt: 1000, endedAt: null, deadlineAt: null, round: 1, assignmentVersion: 1, stopRequested: false,
    owner: { sessionId: oldMain.sessionId, sessionPath: oldMain.sessionPath },
    finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null,
    indeterminate: false, abortOutcome: 'not-requested', cleanupErrors: [], error: null,
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: null,
    coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: null,
    schedulePending: false, scheduleIds: [], candidateSettlement: null, pendingMutations: [], submissions: [], verifiedFactIds: [], inbox: [],
    standbyReason: null,
    privateAssignment: leaseSnapshot,
    selections: { worker: { source: 'private-pool', romanName: 'Amber', agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } },
    sessions: [{
      role: 'worker', agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${interruptedRunId}:0`,
      sessionId: 'sess-int-w1', sessionPath: '/fixture/sess-int-w1.jsonl',
      state: 'running', phase: 'awaiting-agent-end', sendState: 'accepted', sendPending: false,
      setupPending: false, finalizing: false, active: true, cleanupPending: false, abortOutcome: 'not-requested',
    }],
  }));
  const intAgents = [
    { id: 'hana-math-main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
    { id: 'hana-math-worker', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' } },
    { id: 'hana-math-verifier', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'verifier' } },
  ];
  const intWorkerSess = sessionRow({
    sessionId: 'sess-int-w1', path: '/fixture/sess-int-w1.jsonl',
    agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${interruptedRunId}:0`,
  });
  const intTasks = new Map([
    ['app:hana-math:int-root', { taskId: 'app:hana-math:int-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'failed', parentSessionId: oldMain.sessionId, parentSessionPath: oldMain.sessionPath, metadata: { researchRunId: interruptedRunId } }],
    ['app:hana-math:int-core', { taskId: 'app:hana-math:int-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: interruptedRunId, researchTaskKind: 'core-execution' } }],
  ]);
  const intCreatedMains = [];
  const intWakeSends = [];
  const intCreatorSess = { sessionId: 'creator-sid', path: origin.sessionPath, ownerPluginId: null, namespace: 'home', visibility: 'public', lifecycle: 'active' };
  const intSdk = {
    dataDir, resources: {},
    bus: { async subscribe() { return () => {}; } },
    agents: {
      async list() { return { ok: true, agents: structuredClone(intAgents) }; },
      async get(id) { return { ok: true, agent: structuredClone(intAgents.find(a => a.id === id)) }; },
    },
    models: { async listAvailable() { return { ok: true, models: [{ ...MODEL, thinkingLevels: [] }] }; } },
    tools: {
      async list({ scope } = {}) {
        const own = TEAM_TOOL_NAMES.filter(n => !n.startsWith('web_')).map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
        const web = ['web_search', 'web_fetch'].map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
        return scope === 'all' ? [...web, ...own] : own;
      },
    },
    tasks: {
      async registerHandler() { return () => {}; },
      async create(input) {
        const taskId = `app:hana-math:int-new-${intTasks.size + 1}`;
        const row = { taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery, handlerKey: input.handlerKey, status: 'running', metadata: structuredClone(input.metadata ?? {}) };
        intTasks.set(taskId, row);
        return structuredClone(row);
      },
      async complete(id) { intTasks.get(id).status = 'completed'; return structuredClone(intTasks.get(id)); },
      async fail(id) { intTasks.get(id).status = 'failed'; return structuredClone(intTasks.get(id)); },
      async get(id) {
        const row = intTasks.get(id);
        if (!row) throw Object.assign(new Error(`Task not found: ${id}`), { code: 'APP_HOST_ERROR' });
        return structuredClone(row);
      },
      async list() { return [...intTasks.values()].map(r => structuredClone(r)); },
      async listSchedules() { return []; },
      async getSchedule() { return null; },
      async schedule(input) {
        return {
          scheduleId: 'sched-int-1', pluginId: 'hana-math', scope: input.scope, handlerKey: input.handlerKey,
          payload: structuredClone(input.payload), enabled: true, runAt: input.runAt ?? null, intervalMs: input.intervalMs ?? null,
        };
      },
      async unschedule() { return { ok: true }; },
      async getDelivery(taskId) { return { taskId, state: 'delivered' }; },
    },
    sessions: {
      async create(input) {
        const sessionId = `main-int-new-${intCreatedMains.length + 1}`;
        const sessionPath = `/fixture/${sessionId}.jsonl`;
        const row = { ...oldMain, sessionId, path: sessionPath, sessionPath, agentId: input.agentId, cwd: input.cwd, kind: input.kind, modelProvider: MODEL.provider, modelId: MODEL.id };
        intCreatedMains.push(row);
        return { ...row, ok: true, sessionRef: { sessionId, sessionPath } };
      },
      async get(ref) {
        const created = intCreatedMains.find(m => ref.sessionId === m.sessionId || ref.sessionPath === m.sessionPath);
        if (created) return { session: structuredClone(created) };
        if (ref.sessionPath === origin.sessionPath || ref.sessionId === intCreatorSess.sessionId) return { session: structuredClone(intCreatorSess) };
        if (ref.sessionId === oldMain.sessionId || ref.sessionPath === oldMain.sessionPath) return { session: structuredClone(oldMain) };
        if (ref.sessionId === intWorkerSess.sessionId || ref.sessionPath === intWorkerSess.path) return { session: structuredClone(intWorkerSess) };
        return { session: null };
      },
      async list({ agentId } = {}) {
        return { sessions: [oldMain, ...intCreatedMains, intWorkerSess].filter(s => !agentId || s.agentId === agentId).map(r => structuredClone(r)) };
      },
      async context({ sessionId }) {
        return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'ok', model: MODEL };
      },
      async abort({ sessionId }) { return { aborted: false, sessionId }; },
      async archive() { return { ok: true }; },
      async getToolSelection({ sessionId }) { return { sessionId, toolNames: [...TEAM_TOOL_NAMES], effective: 'current', pendingToolNames: null }; },
      async setActiveTools({ sessionId, toolNames }) { return { sessionId, toolNames: [...toolNames], effective: 'current', pendingToolNames: null }; },
      async send({ sessionId, text }) {
        intWakeSends.push({ sessionId, text });
        const created = intCreatedMains.find(m => m.sessionId === sessionId);
        const sessionPath = created?.sessionPath ?? oldMain.sessionPath;
        return { accepted: true, sessionId, sessionPath, sessionRef: { sessionId, sessionPath } };
      },
    },
  };
  installResearcherFixture(intSdk, intAgents);
  const intProfiles = {
    async getRoleModel(role) { return { role, source: 'saved-role', agentId: `hana-math-${role}`, model: { ...MODEL }, instanceState: 'active' }; },
    async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
  };
  const intResearchSessions = createResearchSessions(intSdk);
  const intResearch = await createResearchService(intSdk, {
    contexts, profiles: intProfiles, sessions: intResearchSessions,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  const intProjects = await createProjectService(intSdk, {
    pool, contexts, profiles: intProfiles, research: intResearch,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  t.after(async () => { await intProjects.dispose(); await intResearch.dispose(); await intResearchSessions.dispose(); });
  const intResumed = await intProjects.goal('resume', { projectId, newMain: true }, origin);
  assert.equal(intResumed.state, 'active');
  assert.equal(intCreatedMains.length, 1);
  const intDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', interruptedRunId, 'run.json'), 'utf8'));
  assert.equal(intDisk.state, 'interrupted');

  // Part C: watchTurn treats EXPLICIT_STOP on a stopRequested turn as clean stopped (not failed SESSION_NOT_COMPLETED)
  const stopDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-explicit-stop-')));
  t.after(() => fs.rm(stopDir, { recursive: true, force: true }));
  const stopProjId = 'project-explicit-stop';
  const stopRunId = `run-${randomUUID()}`;
  const stopLeaseId = 'd' + randomUUID().replaceAll('-', '').slice(0, 20);
  const stopStore = createContextStore(stopDir);
  const stopPool = createPrivatePool({ dataDir: stopDir, models: { listAvailable: async () => ({ models: [MODEL] }) } });
  const stopProf = await stopPool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Amber', displayName: 'Amber', model: MODEL, cost: 1 } }, operator);
  const stopWorkerId = stopProf.profileId;
  await stopPool.authorize({ projectId: stopProjId, researchers: ['Amber'], capacity: 1, expectedRevision: 0 }, operator);
  const stopContexts = createContextService({ dataDir: stopDir });
  await stopContexts.prepare({ projectId: stopProjId, problem: 'Prove theorem.', operatorProfile: 'Fixture', workerTask: 'Task\n' });
  const stopWs = await stopContexts.prepareProjectWorkspace({ projectId: stopProjId, role: 'worker', workerId: stopWorkerId });
  const { task: stopAssignment, taskIdentity: stopTaskIdentity, receiptIdentity: stopReceiptIdentity } = await readWorkerAssignment(stopStore, { projectId: stopProjId, workerId: stopWorkerId, cwd: stopWs.cwd }, () => {});
  const stopSha = createHash('sha256').update(stopAssignment).digest('hex');
  const stopTasks = new Map();
  const stopSchedules = new Map();
  let stopHandler;
  const boundReady = Promise.withResolvers();
  const stopGate = Promise.withResolvers();
  const stopSdk = {
    dataDir: stopDir, resources: {},
    agents: {
      async list() { return { ok: true, agents: structuredClone(intAgents) }; },
      async get(id) { return { ok: true, agent: structuredClone(intAgents.find(a => a.id === id)) }; },
    },
    models: { async listAvailable() { return { ok: true, models: [{ ...MODEL, thinkingLevels: [] }] }; } },
    tasks: {
      async registerHandler(_key, h) { stopHandler = h; return () => {}; },
      async create(input) {
        const taskId = `app:hana-math:es-${stopTasks.size + 1}`;
        const row = {
          taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery,
          handlerKey: input.handlerKey ?? null, status: 'running',
          parentSessionId: input.scope === 'session' ? 'main-sid' : null,
          parentSessionPath: input.scope === 'session' ? '/fixture/main.jsonl' : null,
          metadata: structuredClone(input.metadata ?? {}),
        };
        stopTasks.set(taskId, row);
        return structuredClone(row);
      },
      async get(id) { return structuredClone(stopTasks.get(id)); },
      async list() { return [...stopTasks.values()].map(r => structuredClone(r)); },
      async listSchedules() { return [...stopSchedules.values()].map(r => structuredClone(r)); },
      async schedule(input) {
        const scheduleId = `sched-es-${stopSchedules.size + 1}`;
        stopSchedules.set(scheduleId, { scheduleId, pluginId: 'hana-math', scope: input.scope, handlerKey: input.handlerKey, payload: structuredClone(input.payload) });
        return structuredClone(stopSchedules.get(scheduleId));
      },
      async unschedule(id) { stopSchedules.delete(id); return { ok: true }; },
      async complete(id) { stopTasks.get(id).status = 'completed'; return structuredClone(stopTasks.get(id)); },
      async fail(id) { stopTasks.get(id).status = 'failed'; return structuredClone(stopTasks.get(id)); },
      async getDelivery(taskId) { return { taskId, state: 'delivered' }; },
    },
    sessions: {
      async get() { return { session: null }; },
      async list() { return { sessions: [] }; },
    },
  };
  installResearcherFixture(stopSdk, intAgents);
  const stopFakeSessions = {
    start(input) {
      const snap = {
        role: input.role, agentId: input.selection.agentId, model: input.selection.model, cwd: input.cwd, kind: input.kind,
        sessionId: 'sess-es-w1', sessionPath: '/fixture/sess-es-w1.jsonl',
        state: 'running', phase: 'awaiting-agent-end', sendState: 'accepted', sendPending: false,
        setupPending: false, finalizing: false, active: true, cleanupPending: false, abortOutcome: 'not-requested',
        modelTurn: 1, turnEnded: false,
      };
      const turnWait = Promise.withResolvers();
      setImmediate(async () => {
        await input.onBound({ ...snap });
        boundReady.resolve();
        await stopGate.promise;
        snap.state = 'stopped';
        snap.phase = 'stopped';
        snap.active = false;
        snap.error = 'EXPLICIT_STOP';
        snap.abortOutcome = 'aborted';
        snap.cleanupPending = false;
        await input.onUpdate?.({ ...snap });
        turnWait.resolve({ ...snap });
      });
      return {
        done: turnWait.promise,
        nextTurn: () => turnWait.promise,
        snapshot: () => ({ ...snap }),
        stop: async () => { stopGate.resolve(); return await turnWait.promise; },
        resume: async () => ({ accepted: true }),
        complete: async () => ({ ...snap }),
      };
    },
    async dispose() {},
  };
  const stopResearch = await createResearchService(stopSdk, {
    contexts: stopContexts, profiles: intProfiles, sessions: stopFakeSessions,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  stopResearch.connectObjectives({
    context: async () => ({ objectiveId: 'obj-1', title: 'Obj', statement: 'Obj', members: ['Amber'], leader: null, notes: '' }),
  });
  t.after(() => stopResearch.dispose());
  let stopLease;
  await stopPool.transaction(async ({ index, commit }) => {
    const grant = index.grants[stopProjId];
    const member = grant.members.find(m => m.id === stopWorkerId);
    stopLease = {
      id: stopLeaseId, kind: 'goal', projectId: stopProjId, objectiveId: 'obj-1',
      person: stopWorkerId, romanName: 'Amber', version: 1, attempt: stopRunId, root: grant.root, cost: 1,
      actor: 'main-sid', membership: member.membership, profileRevision: stopProf.revision, sha256: stopSha, taskSha: stopSha,
      taskIdentity: stopTaskIdentity, receiptIdentity: stopReceiptIdentity,
    };
    index.reservations[stopLeaseId] = stopLease;
    await commit();
  });
  await stopStore.write(`${POOL_ROOT}/requests/${stopProjId}/${stopLeaseId}.json`, JSON.stringify({ key: stopLeaseId, projectId: stopProjId, person: stopWorkerId, attempt: stopRunId, assignment: stopAssignment }));
  const stopSelection = await stopResearch.prepareResearcher({
    projectId: stopProjId, profile: { ...stopProf, identity: '', instructions: '' }, assertAdmission() {},
  });
  await startFirstWorker(stopStore, stopResearch,
    { projectId: stopProjId, workerId: stopWorkerId },
    { privateAssignment: { ...stopLease, selection: stopSelection } },
  );
  const stopSched = [...stopSchedules.values()][0];
  await stopHandler.run({ kind: 'schedule', scheduleId: stopSched.scheduleId, input: stopSched.payload });
  const bound = await Promise.race([
    boundReady.promise.then(() => true),
    new Promise(r => setTimeout(() => r(false), 1500)),
  ]);
  assert.equal(bound, true, `worker did not bind: ${JSON.stringify(await stopResearch.projectWorkerStatus(stopProjId, stopRunId))}`);
  const stopping = stopResearch.stopProjectWorker(stopProjId, stopRunId, { force: false });
  for (let i = 0; i < 50; i++) {
    const cur = await stopResearch.projectWorkerStatus(stopProjId, stopRunId);
    if (cur.stopRequested) break;
    await new Promise(r => setTimeout(r, 10));
  }
  stopGate.resolve();
  await stopping;
  let finalStopStatus;
  for (let i = 0; i < 100; i++) {
    finalStopStatus = await stopResearch.projectWorkerStatus(stopProjId, stopRunId);
    if (finalStopStatus.state !== 'queued' && finalStopStatus.state !== 'running' && !finalStopStatus.coordinatorActive) break;
    await new Promise(r => setTimeout(r, 20));
  }
  assert.equal(finalStopStatus.state, 'stopped', JSON.stringify(finalStopStatus));
  assert.equal(finalStopStatus.cleanupPending, false);
  assert.notEqual(finalStopStatus.error?.code, 'SESSION_NOT_COMPLETED');
});

test('Amber + Malachite with completed and interrupted Verifier sessions in verifying state: direct math_goal resume auto-heals without calling sessions.context or touching completed Verifiers', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-verifying-repro-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const projectId = 'project-verifying-repro';
  const amberRunId = 'run-aaaa1111-1111-4111-8111-111111111111';
  const malachiteRunId = 'run-bbbb2222-2222-4222-8222-222222222222';
  const amberKey = 'd' + 'a'.repeat(20);
  const malachiteKey = 'd' + 'b'.repeat(20);
  const acceptedFactId = 'f'.repeat(16);

  const pool = createPrivatePool({ dataDir, models: { listAvailable: async () => ({ models: [MODEL] }) } });
  const operator = { actor: 'operator', guard() {}, recheck: async () => true };
  const amberProf = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Amber', displayName: 'Amber', model: MODEL, cost: 1 } }, operator);
  const malachiteProf = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Malachite', displayName: 'Malachite', model: MODEL, cost: 2 } }, operator);
  await pool.authorize({ projectId, researchers: ['Amber', 'Malachite'], capacity: 10, expectedRevision: 0 }, operator);
  const amberId = amberProf.profileId;
  const malachiteId = malachiteProf.profileId;

  const contexts = createContextService({ dataDir });
  await contexts.prepare({ projectId, problem: 'Prove theorem.', operatorProfile: 'Fixture', workerTask: 'Unassigned\n' });
  await contexts.prepareProjectWorkspace({ projectId, role: 'main' });
  const amberWs = await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: amberId });
  const malachiteWs = await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId: malachiteId });

  const oldMain = {
    sessionId: 'main-old', path: '/fixture/main-old.jsonl', sessionPath: '/fixture/main-old.jsonl',
    agentId: 'hana-math-main', cwd: path.join(dataDir, `context/projects/${projectId}/main`),
    kind: `math-project:${projectId}:main`, namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math',
    lifecycle: 'archived', privatePool: true, state: 'ready', identityConfirmed: true, model: MODEL,
    toolSelection: { sessionId: 'main-old', requested: TEAM_TOOL_NAMES, resolved: TEAM_TOOL_NAMES, effective: 'current', pendingToolNames: null },
  };
  const newMain = {
    ...oldMain,
    sessionId: 'main-new', path: '/fixture/main-new.jsonl', sessionPath: '/fixture/main-new.jsonl', lifecycle: 'active',
    toolSelection: { sessionId: 'main-new', requested: TEAM_TOOL_NAMES, resolved: TEAM_TOOL_NAMES, effective: 'current', pendingToolNames: null },
  };

  const projDir = path.join(dataDir, 'research/projects', projectId);
  await fs.mkdir(path.join(projDir, 'objectives'), { recursive: true });
  await fs.writeFile(path.join(projDir, 'objectives/project.md'), '');
  await fs.writeFile(path.join(projDir, 'input.json'), JSON.stringify({ problem: 'Prove theorem.' }));
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId, state: 'ready', revision: 4, createdAt: 1000, updatedAt: 2000,
    creator: { sessionId: 'creator-sid', sessionPath: origin.sessionPath },
    taskId: 'app:hana-math:setup-1', taskCreation: 'confirmed', taskSettlement: 'confirmed',
    startup: { state: 'accepted' }, error: null,
    assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
    main: newMain,
    mainRebind: { state: 'bound', previousSessionId: oldMain.sessionId, candidate: { sessionId: newMain.sessionId, sessionPath: newMain.sessionPath } },
    mainHandoff: { goalId: 'goal-1', previousSessionId: oldMain.sessionId, sessionId: newMain.sessionId, retiredUnsettled: { generation: 1 } },
    researchers: [
      { workerId: amberId, runs: [amberRunId], lastRun: amberRunId, status: null, assignment: { state: 'assigned', version: 1, sha256: 'a'.repeat(64), taskFile: `context/projects/${projectId}/workers/${amberId}/TASK.md` }, start: { state: 'started', runId: amberRunId, decision: amberKey } },
      { workerId: malachiteId, runs: [malachiteRunId], lastRun: malachiteRunId, status: null, assignment: { state: 'assigned', version: 1, sha256: 'b'.repeat(64), taskFile: `context/projects/${projectId}/workers/${malachiteId}/TASK.md` }, start: { state: 'started', runId: malachiteRunId, decision: malachiteKey } },
    ],
  }));
  await fs.writeFile(path.join(amberWs.cwd, 'run-ref.json'), JSON.stringify({ schemaVersion: 1, projectId, workerId: amberId, runId: amberRunId }));
  await fs.writeFile(path.join(malachiteWs.cwd, 'run-ref.json'), JSON.stringify({ schemaVersion: 1, projectId, workerId: malachiteId, runId: malachiteRunId }));

  await pool.transaction(async tx => {
    const root = tx.index.grants[projectId].root;
    tx.index.reservations[amberKey] = { id: amberKey, kind: 'goal', projectId, objectiveId: 'obj-1', root, person: amberId, romanName: 'Amber', cost: 1, version: 1, membership: 1, attempt: amberRunId, profileRevision: 1, taskSha: 'a'.repeat(64), sha256: 'a'.repeat(64), title: 'Obj', state: 'started', stopping: true };
    tx.index.reservations[malachiteKey] = { id: malachiteKey, kind: 'goal', projectId, objectiveId: 'obj-1', root, person: malachiteId, romanName: 'Malachite', cost: 2, version: 1, membership: 1, attempt: malachiteRunId, profileRevision: 1, taskSha: 'b'.repeat(64), sha256: 'b'.repeat(64), title: 'Obj', state: 'started', stopping: true };
    await tx.commit();
    const reqDir = path.join(dataDir, POOL_ROOT, 'requests', projectId);
    await fs.mkdir(reqDir, { recursive: true });
    for (const [key, lease] of [[amberKey, tx.index.reservations[amberKey]], [malachiteKey, tx.index.reservations[malachiteKey]]]) {
      await fs.writeFile(path.join(reqDir, `${key}.json`), JSON.stringify({
        op: 'objective', projectId, key, person: lease.person, membership: 1, objectiveId: 'obj-1', goalId: 'goal-1',
        at: 1000, assignment: 'Obj', attempt: lease.attempt, snapshot: lease,
        profile: tx.index.people[lease.person].sha256, result: { state: 'unconfirmed' },
      }));
    }
  });

  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/main-controls', `${projectId}.json`), JSON.stringify({
    schemaVersion: 2, projectId, goalId: 'goal-1', generation: 1, revision: 2, state: 'paused',
    authorization: { explicit: true, at: 1000 },
    main: { privatePool: true, sessionId: oldMain.sessionId, sessionPath: oldMain.sessionPath, agentId: oldMain.agentId, cwd: oldMain.cwd, kind: oldMain.kind, identityConfirmed: true },
    nextControlAt: 100000, nextAuditAt: 200000, lastAuditAt: null,
    due: { control: null, audit: null }, alarm: null,
    send: { id: 'send-old', generation: 1, state: 'unknown', acceptance: 'unknown', invoked: true, late: false },
    lateDelivery: null,
    workerStop: { state: 'unknown', generation: 1, cleanupPending: true },
    completion: null, error: null,
  }));

  const verifierCwd = (runId, subId) => path.join(dataDir, `context/projects/${projectId}/research/${runId}/verifiers/${subId}`);
  const completedVerifier = (runId, idx, subId, sid) => ({
    role: 'verifier', submissionId: subId, agentId: 'hana-math-verifier', cwd: verifierCwd(runId, subId),
    kind: `math-research:${runId}:${idx}`, sessionId: sid, sessionPath: `/fixture/${sid}.jsonl`,
    state: 'completed', phase: 'completed', sendState: 'accepted', sendPending: false,
    setupPending: false, finalizing: false, active: false, cleanupPending: false, abortOutcome: 'not-requested',
    modelStopReason: 'stop', error: null, failurePhase: null, sdkError: null,
  });

  const baseRun = {
    schemaVersion: 2, projectId, mode: 'project-worker', state: 'failed', phase: 'failed',
    createdAt: 1000, endedAt: 1500, deadlineAt: null, round: 3, assignmentVersion: 1,
    owner: { sessionId: oldMain.sessionId, sessionPath: oldMain.sessionPath },
    finalizing: false, cleanupPending: true, runtimeCleanupPending: false, runtimeCleanupError: null,
    indeterminate: false, abortOutcome: 'unconfirmed', cleanupErrors: [{ code: 'HOST_SESSIONS_UNCONFIRMED' }],
    taskCreatePending: false, taskSettlementPending: false, taskTerminalExpected: 'failed',
    coreTaskCreatePending: false, coreTaskSettlementPending: false, coreTaskTerminalExpected: 'failed',
    schedulePending: false, scheduleIds: [], candidateSettlement: null, pendingMutations: [], inbox: [],
  };
  await fs.mkdir(path.join(dataDir, 'research/runs', amberRunId), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/runs', amberRunId, 'run.json'), JSON.stringify({
    ...baseRun,
    runId: amberRunId, workerId: amberId, taskId: 'app:hana-math:amber-root', coreTaskId: 'app:hana-math:amber-core',
    error: { code: 'SESSION_NOT_COMPLETED', message: 'SESSION_NOT_COMPLETED', indeterminate: false },
    privateAssignment: { id: amberKey, membership: 1, goalId: 'goal-1', kind: 'goal', objectiveId: 'obj-1', version: 1, person: amberId, projectId, attempt: amberRunId, romanName: 'Amber' },
    selections: { worker: { source: 'private-pool', romanName: 'Amber', agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } },
    submissions: [
      { submissionId: 'sub-a-1', state: 'accepted', factId: acceptedFactId },
      { submissionId: 'sub-a-2', state: 'verifying' },
    ],
    verifiedFactIds: [acceptedFactId],
    sessions: [
      { role: 'worker', agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`, sessionId: 'sess-amber-w', sessionPath: '/fixture/sess-amber-w.jsonl', state: 'failed', phase: 'failed', sendState: 'accepted', sendPending: false, setupPending: false, finalizing: false, active: false, cleanupPending: false, abortOutcome: 'aborted', submitted: true },
      completedVerifier(amberRunId, 1, 'sub-a-1', 'sess-amber-v1-done'),
      { role: 'verifier', submissionId: 'sub-a-2', agentId: 'hana-math-verifier', cwd: verifierCwd(amberRunId, 'sub-a-2'), kind: `math-research:${amberRunId}:2`, sessionId: 'sess-amber-v2-gone', sessionPath: '/fixture/sess-amber-v2-gone.jsonl', state: 'running', phase: 'awaiting-agent-end', sendState: 'unconfirmed', sendPending: true, setupPending: false, finalizing: false, active: false, cleanupPending: true, abortOutcome: 'failed' },
    ],
  }));
  await fs.mkdir(path.join(dataDir, 'research/runs', malachiteRunId), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'research/runs', malachiteRunId, 'run.json'), JSON.stringify({
    ...baseRun,
    runId: malachiteRunId, workerId: malachiteId, taskId: 'app:hana-math:malachite-root', coreTaskId: 'app:hana-math:malachite-core',
    error: { code: 'POOL_ASSIGNMENT_STALE', message: 'POOL_ASSIGNMENT_STALE', indeterminate: false },
    privateAssignment: { id: malachiteKey, membership: 1, goalId: 'goal-1', kind: 'goal', objectiveId: 'obj-1', version: 1, person: malachiteId, projectId, attempt: malachiteRunId, romanName: 'Malachite' },
    selections: { worker: { source: 'private-pool', romanName: 'Malachite', agentId: 'hana-math-worker' }, verifier: { agentId: 'hana-math-verifier' } },
    submissions: [{ submissionId: 'sub-m-1', state: 'verifying' }],
    verifiedFactIds: [],
    sessions: [
      { role: 'worker', agentId: 'hana-math-worker', cwd: malachiteWs.cwd, kind: `math-research:${malachiteRunId}:0`, sessionId: 'sess-malachite-w', sessionPath: '/fixture/sess-malachite-w.jsonl', state: 'failed', phase: 'failed', sendState: 'accepted', sendPending: false, setupPending: false, finalizing: false, active: false, cleanupPending: false, abortOutcome: 'idle-confirmed', submitted: true },
      completedVerifier(malachiteRunId, 1, 'sub-m-prev', 'sess-malachite-v0-done'),
      { role: 'verifier', submissionId: 'sub-m-1', agentId: 'hana-math-verifier', cwd: verifierCwd(malachiteRunId, 'sub-m-1'), kind: `math-research:${malachiteRunId}:2`, sessionId: 'sess-malachite-v1-unloaded', sessionPath: '/fixture/sess-malachite-v1-unloaded.jsonl', state: 'running', phase: 'awaiting-agent-end', sendState: 'accepted', sendPending: false, setupPending: false, finalizing: false, active: false, cleanupPending: true, abortOutcome: 'failed' },
    ],
  }));

  const hostTasks = new Map([
    ['app:hana-math:amber-root', { taskId: 'app:hana-math:amber-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'failed', parentSessionId: oldMain.sessionId, parentSessionPath: oldMain.sessionPath, metadata: { researchRunId: amberRunId } }],
    ['app:hana-math:amber-core', { taskId: 'app:hana-math:amber-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: amberRunId, researchTaskKind: 'core-execution' } }],
    ['app:hana-math:malachite-root', { taskId: 'app:hana-math:malachite-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step', handlerKey: 'math-research-once', status: 'failed', parentSessionId: oldMain.sessionId, parentSessionPath: oldMain.sessionPath, metadata: { researchRunId: malachiteRunId } }],
    ['app:hana-math:malachite-core', { taskId: 'app:hana-math:malachite-core', pluginId: 'hana-math', scope: 'app', delivery: 'none', handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'failed', metadata: { researchRunId: malachiteRunId, researchTaskKind: 'core-execution' } }],
  ]);
  const hostSchedules = new Map();
  const touchedSessionIds = [];
  const contextSessionIds = [];
  const archivedSessionIds = [];
  const wakeSends = [];
  const agents = [
    { id: 'hana-math-main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } },
    { id: 'hana-math-worker', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'worker' } },
    { id: 'hana-math-verifier', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'verifier' } },
  ];
  const creatorSession = { sessionId: 'creator-sid', path: origin.sessionPath, ownerPluginId: null, namespace: 'home', visibility: 'public', lifecycle: 'active' };

  const makeBoot = () => {
    const sdk = {
      dataDir,
      resources: {},
      bus: { async subscribe() { return () => {}; } },
      agents: { async list() { return { ok: true, agents: structuredClone(agents) }; }, async get(id) { return { ok: true, agent: structuredClone(agents.find(a => a.id === id)) }; } },
      models: { async listAvailable() { return { ok: true, models: [{ ...MODEL, thinkingLevels: [] }] }; } },
      tools: {
        async list({ scope } = {}) {
          const own = TEAM_TOOL_NAMES.filter(n => !n.startsWith('web_')).map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
          const web = ['web_search', 'web_fetch'].map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
          return scope === 'all' ? [...web, ...own] : own;
        },
      },
      tasks: {
        async registerHandler() { return () => {}; },
        async create(input) {
          const taskId = `app:hana-math:new-${hostTasks.size + 1}`;
          const row = { taskId, pluginId: 'hana-math', scope: input.scope, delivery: input.delivery, handlerKey: input.handlerKey, status: 'running', metadata: structuredClone(input.metadata ?? {}) };
          hostTasks.set(taskId, row);
          return structuredClone(row);
        },
        async complete(id) { const r = hostTasks.get(id); r.status = 'completed'; return structuredClone(r); },
        async list() { return [...hostTasks.values()].map(x => structuredClone(x)); },
        async get(id) { const r = hostTasks.get(id); if (!r) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' }); return structuredClone(r); },
        async fail(id) { const r = hostTasks.get(id); r.status = 'failed'; return structuredClone(r); },
        async listSchedules() { return [...hostSchedules.values()].map(s => structuredClone(s)); },
        async getSchedule(id) { return hostSchedules.get(id) ? structuredClone(hostSchedules.get(id)) : null; },
        async schedule(input) {
          const scheduleId = `sched-${hostSchedules.size + 1}`;
          const row = { scheduleId, pluginId: 'hana-math', scope: input.scope, handlerKey: input.handlerKey, payload: structuredClone(input.payload), enabled: true, runAt: input.runAt ?? null, intervalMs: input.intervalMs ?? null };
          hostSchedules.set(scheduleId, row);
          return structuredClone(row);
        },
        async unschedule(id) { hostSchedules.delete(id); return { ok: true }; },
        async getDelivery(taskId) { return { taskId, state: 'delivered' }; },
      },
      sessions: {
        async get(ref) {
          if (ref.sessionId) touchedSessionIds.push(ref.sessionId);
          if (ref.sessionPath === origin.sessionPath || ref.sessionId === creatorSession.sessionId) return { session: structuredClone(creatorSession) };
          if (ref.sessionId === oldMain.sessionId || ref.sessionPath === oldMain.sessionPath) return { session: structuredClone(oldMain) };
          if (ref.sessionId === newMain.sessionId || ref.sessionPath === newMain.sessionPath) return { session: structuredClone(newMain) };
          if (ref.sessionId === 'sess-amber-v2-gone') {
            throw Object.assign(new Error('session manifest not found'), { code: 'session_manifest_not_found' });
          }
          if (ref.sessionId === 'sess-malachite-v1-unloaded') {
            return {
              session: sessionRow({
                sessionId: 'sess-malachite-v1-unloaded', path: '/fixture/sess-malachite-v1-unloaded.jsonl',
                agentId: 'hana-math-verifier', cwd: verifierCwd(malachiteRunId, 'sub-m-1'),
                kind: `math-research:${malachiteRunId}:2`,
              }),
            };
          }
          return { session: null };
        },
        async list({ agentId } = {}) {
          return { sessions: [oldMain, newMain].filter(s => !agentId || s.agentId === agentId).map(s => structuredClone(s)) };
        },
        async abort({ sessionId }) {
          touchedSessionIds.push(sessionId);
          return { aborted: false, sessionId };
        },
        async context({ sessionId }) {
          contextSessionIds.push(sessionId);
          if (sessionId === newMain.sessionId) return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'main', model: MODEL };
          throw Object.assign(new Error('session file unavailable'), { code: 'ENOENT' });
        },
        async archive({ sessionId }) { archivedSessionIds.push(sessionId); return { ok: true }; },
        async getToolSelection({ sessionId }) { return { sessionId, toolNames: [...TEAM_TOOL_NAMES], effective: 'current', pendingToolNames: null }; },
        async setActiveTools({ sessionId, toolNames }) { return { sessionId, toolNames: [...toolNames], effective: 'current', pendingToolNames: null }; },
        async send({ sessionId, text }) { wakeSends.push({ sessionId, text }); return { accepted: true, sessionId, sessionPath: newMain.sessionPath, sessionRef: { sessionId, sessionPath: newMain.sessionPath } }; },
      },
    };
    installResearcherFixture(sdk, agents);
    return sdk;
  };

  const boot = async () => {
    const sdk = makeBoot();
    const profiles = {
      async getRoleModel(role) { return { role, source: 'saved-role', agentId: `hana-math-${role}`, model: { ...MODEL }, instanceState: 'active' }; },
      async getRoleToolStatus(role) { return { role, agentId: `hana-math-${role}`, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
    };
    const researchSessions = createResearchSessions(sdk);
    const research = await createResearchService(sdk, {
      contexts, profiles, sessions: researchSessions,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
    });
    const projects = await createProjectService(sdk, {
      pool, contexts, profiles, research,
      createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
      literature: { search: async () => ({ results: [] }) },
    });
    return { research, projects, dispose: async () => { await projects.dispose(); await research.dispose(); await researchSessions.dispose(); } };
  };

  let app = await boot();
  try {
    const resumed = await app.projects.goal('resume', { projectId }, origin);
    assert.equal(resumed.state, 'active', JSON.stringify(resumed));
    assert.equal(resumed.mainHandoff?.state, 'aligned');
    for (let i = 0; i < 40 && !wakeSends.some(s => s.sessionId === newMain.sessionId); i++) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.ok(wakeSends.some(s => s.sessionId === newMain.sessionId));
    assert.deepEqual(archivedSessionIds, []);
    // Every recorded session is verified O(1) via session:get + session:abort (never skipped blindly),
    // while sessions.context is NEVER cold-loaded for dead/completed historical sessions.
    for (const verified of ['sess-amber-w', 'sess-amber-v1-done', 'sess-malachite-w', 'sess-malachite-v0-done']) {
      assert.equal(touchedSessionIds.includes(verified), true, `session ${verified} must be O(1)-verified on Host`);
    }
    assert.deepEqual(contextSessionIds.filter(id => id !== newMain.sessionId), []);

    const amberDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', amberRunId, 'run.json'), 'utf8'));
    assert.deepEqual(amberDisk.verifiedFactIds, [acceptedFactId]);
    assert.equal(amberDisk.submissions.find(s => s.submissionId === 'sub-a-1').state, 'accepted');
    assert.equal(amberDisk.submissions.find(s => s.submissionId === 'sub-a-2').state, 'not-recorded');
    assert.equal(amberDisk.sessions[0].submitted, false);

    const malDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'research/runs', malachiteRunId, 'run.json'), 'utf8'));
    assert.equal(malDisk.submissions[0].state, 'not-recorded');
    assert.equal(malDisk.sessions[0].submitted, false);

    const afterPool = await pool.transaction(async tx => pool.team(tx.index, projectId));
    assert.equal(afterPool.remaining, 10);
  } finally {
    await app.dispose();
  }

  // Restart App and confirm both runs stay settled on disk
  app = await boot();
  try {
    const inspected = await app.projects.reconcileRuns({ projectId, mode: 'inspect' }, origin);
    assert.equal(inspected.allSettled, true, JSON.stringify(inspected));
  } finally {
    await app.dispose();
  }
});

test('explicit Creator reconcile_runs(apply) settles Amber + Malachite verifying runs even under TOTAL Host outage, exposes warnings + cleanupErrors, persists across restart, and unblocks resume', async t => {
  const fix = await createStuckScreenshotFixture(t, {
    amberRunPatch: {
      submissions: [{ submissionId: 'sub-amber-v', state: 'verifying' }],
      sessionPatch: { submitted: true },
    },
    extraRun: {
      cleanupPending: true,
      submissions: [{ submissionId: 'sub-opal-v', state: 'verifying' }],
    },
    extraSessionPatch: { submitted: true },
    extraSessionHost: {
      get: () => { throw Object.assign(new Error('Host session store unreachable'), { code: 'HOST_UNAVAILABLE' }); },
    },
    onTaskGet: () => { throw Object.assign(new Error('Host task store unreachable'), { code: 'HOST_UNAVAILABLE' }); },
    onTaskList: () => { throw Object.assign(new Error('Host task store unreachable'), { code: 'HOST_UNAVAILABLE' }); },
  });

  // Auto-resume (cleanupOnly) refuses under total Host outage instead of silently ignoring Host errors
  await assert.rejects(
    fix.projects.goal('resume', { projectId: fix.projectId }, origin),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );

  // Explicit Creator reconcile_runs(apply) NEVER permanently deadlocks when no Core write is pending
  const reconciled = await fix.projects.reconcileRuns({ projectId: fix.projectId, mode: 'apply' }, origin);
  assert.equal(reconciled.allSettled, true, JSON.stringify(reconciled, null, 2));
  assert.equal(reconciled.runs.length, 3);
  for (const row of reconciled.runs) {
    assert.equal(row.status, 'settled', JSON.stringify(row));
    assert.equal(row.settled, true);
    assert.deepEqual(row.missingEvidence, []);
    assert.deepEqual(row.blockers, []);
    assert.ok(Array.isArray(row.warnings) && row.warnings.length > 0, `expected Host warnings on ${row.runId}: ${JSON.stringify(row)}`);
    assert.ok(Array.isArray(row.cleanupErrors) && row.cleanupErrors.length > 0, `expected cleanupErrors on ${row.runId}: ${JSON.stringify(row)}`);
  }
  const opalRow = reconciled.runs.find(r => r.runId === fix.extraRunId);
  assert.ok(opalRow.warnings.includes('HOST_SESSIONS_UNCONFIRMED'));
  assert.ok(opalRow.cleanupErrors.some(e => e.code === 'HOST_UNAVAILABLE' && e.role === 'worker' && e.sessionId === 'sess-opal'));

  // Persisted run.json has recovery settled, verifying submission -> not-recorded, and reconciledBlockers audited
  const amberDisk = JSON.parse(await fs.readFile(path.join(fix.dataDir, 'research/runs', fix.amberRunId, 'run.json'), 'utf8'));
  assert.deepEqual(amberDisk.recovery, { schedules: true, tasks: true, coreTasks: true, sessions: true });
  assert.equal(amberDisk.submissions[0].state, 'not-recorded');
  assert.ok(Number.isSafeInteger(amberDisk.reconciledAt) && amberDisk.reconciledAt > 0);
  assert.ok(amberDisk.reconciledBlockers.includes('SUBMISSION_UNSETTLED'));

  // Repeat inspect is already settled, budget is freed, and resume wakes committed New Main
  const afterInspect = await fix.projects.reconcileRuns({ projectId: fix.projectId, mode: 'inspect' }, origin);
  assert.equal(afterInspect.allSettled, true, JSON.stringify(afterInspect));
  const afterPool = await fix.pool.transaction(async tx => fix.pool.team(tx.index, fix.projectId));
  assert.equal(afterPool.remaining, 10);
  const resumed = await fix.projects.goal('resume', { projectId: fix.projectId }, origin);
  assert.equal(resumed.state, 'active');
  for (let i = 0; i < 40 && !fix.wakeSends.some(s => s.sessionId === fix.newMain.sessionId); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(fix.wakeSends.some(s => s.sessionId === fix.newMain.sessionId));
});

test('failedDraftOwner Objective run with evicted task and unloadable session auto-heals on plain Creator math_goal resume', async t => {
  const fix = await createStuckScreenshotFixture(t, {
    amberRunPatch: {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [],
      submissions: [{
        submissionId: 'sub-draft-only', state: 'pending', assignmentVersion: 1,
        candidateFile: `research/runs/run-11111111-1111-4111-8111-111111111111/submissions/sub-draft-only/candidate.json`,
        workerSessionId: 'sess-amber-gone', workerAgentId: 'hana-math-worker',
      }],
      sessionPatch: { cleanupPending: false, abortOutcome: 'aborted', submitted: true },
    },
  });
  // Amber's root task is evicted (not in hostTasks) and its session throws Session not found!
  const resumed = await fix.projects.goal('resume', { projectId: fix.projectId }, origin);
  assert.equal(resumed.state, 'active', JSON.stringify(resumed));
  for (let i = 0; i < 40 && !fix.wakeSends.some(s => s.sessionId === fix.newMain.sessionId); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(fix.wakeSends.some(s => s.sessionId === fix.newMain.sessionId));
  const amberDisk = JSON.parse(await fs.readFile(path.join(fix.dataDir, 'research/runs', fix.amberRunId, 'run.json'), 'utf8'));
  assert.equal(amberDisk.submissions[0].state, 'not-recorded');
  assert.equal(amberDisk.sessions[0].submitted, false);
  const afterPool = await fix.pool.transaction(async tx => fix.pool.team(tx.index, fix.projectId));
  assert.equal(afterPool.remaining, 10);
});

test('P0-1: failedDraftOwner under cleanupOnly refuses streaming session, unrecorded child session, or Host outage; hard-fenced runs never skip session verification', async t => {
  const draftPatch = {
    cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [],
    submissions: [{
      submissionId: 'sub-draft-only', state: 'pending', assignmentVersion: 1,
      candidateFile: 'research/runs/run-11111111-1111-4111-8111-111111111111/submissions/sub-draft-only/candidate.json',
      workerSessionId: 'sess-amber-gone', workerAgentId: 'hana-math-worker',
    }],
    sessionPatch: { cleanupPending: false, abortOutcome: 'aborted', submitted: true },
  };

  // (a) Streaming worker session blocks cleanupOnly auto-heal
  const streamingFix = await createStuckScreenshotFixture(t, {
    amberRunPatch: draftPatch,
    onSessionGet: (ref, { amberWs, amberRunId }) => {
      if (ref.sessionId === 'sess-amber-gone') {
        return {
          session: sessionRow({
            sessionId: 'sess-amber-gone', path: '/fixture/sess-amber-gone.jsonl',
            agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
            active: true,
          }),
        };
      }
    },
  });
  await assert.rejects(
    streamingFix.projects.goal('resume', { projectId: streamingFix.projectId }, origin),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );

  // (b) Unrecorded child session for Amber's runId blocks cleanupOnly auto-heal
  const unrecordedFix = await createStuckScreenshotFixture(t, {
    amberRunPatch: draftPatch,
    onSessionList: ({ agentId }, { amberWs, amberRunId }) => {
      if (agentId === 'hana-math-verifier') {
        return {
          sessions: [sessionRow({
            sessionId: 'sess-unrecorded-child', path: '/fixture/sess-unrecorded-child.jsonl',
            agentId: 'hana-math-verifier', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:9`,
            active: true,
          })],
        };
      }
    },
  });
  await assert.rejects(
    unrecordedFix.projects.goal('resume', { projectId: unrecordedFix.projectId }, origin),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );

  // (c) Hard-fenced run (indeterminate: true) with local abortOutcome: 'aborted' still probes Host and blocks on Host outage
  let opalGetCalls = 0;
  const fencedFix = await createStuckScreenshotFixture(t, {
    extraRun: { indeterminate: true, cleanupPending: false, abortOutcome: 'confirmed' },
    extraSessionPatch: { cleanupPending: false, abortOutcome: 'aborted' },
    extraSessionHost: {
      get: () => {
        opalGetCalls++;
        throw Object.assign(new Error('Host session store unreachable'), { code: 'HOST_UNAVAILABLE' });
      },
    },
  });
  const fencedApply = await fencedFix.projects.reconcileRuns({ projectId: fencedFix.projectId, runIds: [fencedFix.extraRunId], mode: 'apply' }, origin);
  assert.equal(fencedApply.allSettled, false);
  assert.equal(fencedApply.runs[0].status, 'insufficient-evidence');
  assert.ok(fencedApply.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'));
  assert.ok(opalGetCalls >= 1, 'hard-fenced run must verify session on Host instead of skipping on local abortOutcome');
});

test('P1-2: oversized shared Verifier session:list (APP_RPC_MESSAGE_TOO_LARGE) does not break verifyTerminalWorkers or unsent null-sessionId verifier reconcile', async t => {
  const fix = await createStuckScreenshotFixture(t, {
    extraRun: {
      cleanupPending: true,
    },
    amberRunPatch: {
      cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [],
      submissions: [{
        submissionId: 'sub-draft-oversized', state: 'pending', assignmentVersion: 1,
        candidateFile: 'research/runs/run-11111111-1111-4111-8111-111111111111/submissions/sub-draft-oversized/candidate.json',
        workerSessionId: 'sess-amber-gone', workerAgentId: 'hana-math-worker',
      }],
      sessionPatch: { cleanupPending: false, abortOutcome: 'aborted', submitted: true },
    },
    onSessionList: ({ agentId }) => {
      if (agentId === 'hana-math-verifier') {
        throw Object.assign(new Error('App RPC message exceeds the 32 MiB limit'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' });
      }
    },
  });
  // Add an unsent null-sessionId verifier entry to Opal's run on disk
  const opalFile = path.join(fix.dataDir, 'research/runs', fix.extraRunId, 'run.json');
  const opalMeta = JSON.parse(await fs.readFile(opalFile, 'utf8'));
  opalMeta.sessions[0].abortOutcome = 'aborted';
  opalMeta.sessions[0].cleanupPending = false;
  opalMeta.sessions.push({
    role: 'verifier', submissionId: 'sub-1', agentId: 'hana-math-verifier', cwd: path.join(fix.dataDir, 'context/projects/project-stuck-workers/research', fix.extraRunId, 'verifiers/sub-1'),
    kind: `math-research:${fix.extraRunId}:1`, sessionId: null, sessionPath: null,
    state: 'failed', phase: 'failed', sendState: 'not-sent', sendPending: false,
    setupPending: true, finalizing: false, active: false, cleanupPending: true, abortOutcome: null,
  });
  await fs.writeFile(opalFile, JSON.stringify(opalMeta));

  const resumed = await fix.projects.goal('resume', { projectId: fix.projectId }, origin);
  assert.equal(resumed.state, 'active', JSON.stringify(resumed));
  for (let i = 0; i < 40 && !fix.wakeSends.some(s => s.sessionId === fix.newMain.sessionId); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.ok(fix.wakeSends.some(s => s.sessionId === fix.newMain.sessionId));
});

test('P1-3: explicit reconcile_runs(apply) blocks on confirmed live Host schedule and on taskCreatePending / resourceBlocked fences under Host failure', async t => {
  // (a) Armed Host schedule whose unschedule() throws blocks explicit apply
  const schedFix = await createStuckScreenshotFixture(t, {
    extraRun: { scheduleIds: ['sched-live-1'], schedulePending: true, cleanupPending: true },
    onUnschedule: (id) => {
      if (id === 'sched-live-1') throw Object.assign(new Error('Host busy'), { code: 'APP_HOST_ERROR' });
    },
  });
  await schedFix.sdk.tasks.schedule({ scope: 'app', handlerKey: 'math-research-once', payload: { runId: schedFix.extraRunId } });
  // Ensure the scheduleId in hostSchedules matches sched-live-1 by replacing the entry
  const listedScheds = await schedFix.sdk.tasks.listSchedules();
  const realSchedId = listedScheds[0].scheduleId;
  const opalSchedFile = path.join(schedFix.dataDir, 'research/runs', schedFix.extraRunId, 'run.json');
  const opalSchedMeta = JSON.parse(await fs.readFile(opalSchedFile, 'utf8'));
  opalSchedMeta.scheduleIds = [realSchedId];
  await fs.writeFile(opalSchedFile, JSON.stringify(opalSchedMeta));
  const origUnsched = schedFix.sdk.tasks.unschedule;
  schedFix.sdk.tasks.unschedule = async (id) => {
    if (id === realSchedId) throw Object.assign(new Error('Host busy'), { code: 'APP_HOST_ERROR' });
    return origUnsched(id);
  };
  const schedApply = await schedFix.projects.reconcileRuns({ projectId: schedFix.projectId, runIds: [schedFix.extraRunId], mode: 'apply' }, origin);
  assert.equal(schedApply.allSettled, false);
  assert.equal(schedApply.runs[0].status, 'insufficient-evidence');
  assert.ok(schedApply.runs[0].missingEvidence.includes('HOST_SCHEDULES_UNCONFIRMED'));

  // (b) taskCreatePending / coreTaskCreatePending / resourceBlocked remain hard fences on Host outage
  for (const patch of [
    { taskCreatePending: true, taskId: null },
    { coreTaskCreatePending: true, coreTaskId: null },
    { resourceBlocked: { code: 'RESEARCH_RESOURCE_BLOCKED', coreCode: 'capacity_exceeded' } },
  ]) {
    const fenceFix = await createStuckScreenshotFixture(t, {
      extraRun: { cleanupPending: true, ...patch },
      onTaskList: () => { throw Object.assign(new Error('Host task store unreachable'), { code: 'HOST_UNAVAILABLE' }); },
      onTaskGet: () => { throw Object.assign(new Error('Host task store unreachable'), { code: 'HOST_UNAVAILABLE' }); },
    });
    const res = await fenceFix.projects.reconcileRuns({ projectId: fenceFix.projectId, runIds: [fenceFix.extraRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false, `fence ${JSON.stringify(patch)} must block explicit apply on Host outage`);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
  }
});

test('P2-2 & P2-3: isSessionGoneError does not misclassify active relocated paths containing archived/deleted, and verifyWorkerSend rejects sessionKind: null', async () => {
  // P2-2: active relocated paths with archived/deleted segments are NOT gone (both with and without lifecycle field)
  for (const err of [
    { code: 'session_locator_not_active', lifecycle: 'active', message: 'ensureSessionLoaded: session path is not runnable because its current lifecycle is active at /tmp/archived/sess.jsonl; requested /tmp/old.jsonl' },
    { code: 'session_locator_not_active', message: 'ensureSessionLoaded: session path is not runnable because its current lifecycle is active at /tmp/agent-deleted-1/sess.jsonl; requested /tmp/old.jsonl' },
  ]) {
    assert.equal(isSessionGoneError(err, 'sess-1'), false, JSON.stringify(err));
  }
  for (const err of [
    { code: 'session_locator_not_active', lifecycle: 'archived', message: 'ensureSessionLoaded: session path is not runnable because its current lifecycle is archived at /tmp/s.jsonl; requested /tmp/s.jsonl' },
    { code: 'session_locator_not_active', message: 'ensureSessionLoaded: session path is not runnable because its current lifecycle is deleted at /tmp/s.jsonl; requested /tmp/s.jsonl' },
  ]) {
    assert.equal(isSessionGoneError(err, 'sess-1'), true, JSON.stringify(err));
  }

  // P2-3: verifyWorkerSend rejects sessionKind: null (Hana 1.6.74-beta's null kind representation)
  const nullKindSdk = {
    sessions: {
      async get() {
        return {
          session: {
            sessionId: 'sess-null-kind', path: '/fixture/sess-null-kind.jsonl',
            agentId: 'hana-math-worker', cwd: '/fixture/worker',
            ownerPluginId: 'hana-math', visibility: 'plugin_private', namespace: 'app',
            sessionKind: null,
          },
        };
      },
    },
  };
  const entry = {
    role: 'worker', agentId: 'hana-math-worker', cwd: '/fixture/worker',
    kind: 'math-research:run-x:0', sessionId: 'sess-null-kind', sessionPath: '/fixture/sess-null-kind.jsonl',
    setupPending: true, modelTurn: 1, sendPending: true, sendState: 'pending', assignmentVersion: 1,
    binding: {
      active: true, runId: 'run-x', objectiveId: 'obj-1', projectId: 'proj-1', workerId: 'w-1',
      role: 'worker', sessionId: 'sess-null-kind', sessionPath: '/fixture/sess-null-kind.jsonl',
      agentId: 'hana-math-worker', cwd: '/fixture/worker', assignmentVersion: 1,
    },
  };
  const meta = {
    runId: 'run-x', projectId: 'proj-1', workerId: 'w-1',
    privateAssignment: { objectiveId: 'obj-1' },
    selections: { worker: { agentId: 'hana-math-worker' } },
    sessions: [entry],
  };
  await assert.rejects(
    verifyWorkerSend(nullKindSdk, {}, meta, entry, {}, () => {}, 'send'),
    { code: 'POOL_INSTANCE_UNCONFIRMED' },
  );
  // Also reject on turn 2+
  entry.setupPending = false;
  entry.modelTurn = 2;
  await assert.rejects(
    verifyWorkerSend(nullKindSdk, {}, meta, entry, {}, () => {}, 'send'),
    { code: 'POOL_INSTANCE_UNCONFIRMED' },
  );
});

test('Final-review regressions: live session abort/context failure blocks explicit apply; draftOwner cleanupOnly uses strict allowlist; verifyResearchSessionIdle surfaces STOP_SESSION_MISMATCH', async t => {
  // 1. P0-1: active:true session whose abort() throws OR returns { aborted: false } with throwing context() blocks explicit apply
  for (const mode of ['abort-throws', 'context-throws']) {
    const fix = await createStuckScreenshotFixture(t, {
      extraRun: { cleanupPending: true },
      extraSessionHost: {
        get: (cwd, runId) => ({
          session: sessionRow({
            sessionId: 'sess-opal', path: '/fixture/sess-opal.jsonl',
            agentId: 'hana-math-worker', cwd, kind: `math-research:${runId}:0`,
            active: true,
          }),
        }),
        context: () => { throw Object.assign(new Error('Host context error'), { code: 'APP_HOST_ERROR' }); },
      },
    });
    if (mode === 'abort-throws') {
      const origAbort = fix.sdk.sessions.abort;
      fix.sdk.sessions.abort = async (arg) => {
        if (arg.sessionId === 'sess-opal') throw Object.assign(new Error('Host abort busy'), { code: 'APP_HOST_ERROR' });
        return origAbort(arg);
      };
    }
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.extraRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false, `${mode} must block explicit apply`);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.ok(res.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'));
  }

  // 2. P0-2: failedDraftOwner under cleanupOnly stays fail-closed with ZERO sessionAbort on agents.list outage,
  //    session:list/get projection mismatch (SESSION_INFO_INVALID), and ROOT_TASK_RECEIPT_MISMATCH
  const draftPatch = {
    cleanupPending: false, abortOutcome: 'confirmed', cleanupErrors: [],
    submissions: [{
      submissionId: 'sub-draft-allowlist', state: 'pending', assignmentVersion: 1,
      candidateFile: 'research/runs/run-11111111-1111-4111-8111-111111111111/submissions/sub-draft-allowlist/candidate.json',
      workerSessionId: 'sess-amber-gone', workerAgentId: 'hana-math-worker',
    }],
    sessionPatch: { cleanupPending: false, abortOutcome: 'aborted', submitted: true },
  };
  // 2a. agents.list throws HOST_UNAVAILABLE
  {
    const fix = await createStuckScreenshotFixture(t, { amberRunPatch: draftPatch });
    const origAgentsList = fix.sdk.agents.list;
    let failAgents = false;
    fix.sdk.agents.list = async () => {
      if (failAgents) throw Object.assign(new Error('Host agents unavailable'), { code: 'HOST_UNAVAILABLE' });
      return origAgentsList();
    };
    failAgents = true;
    const res = await fix.research.projectWorkerReconcile({
      projectId: fix.projectId,
      targets: [{ workerId: fix.amberId, runId: fix.amberRunId }],
      mode: 'apply',
      cleanupOnly: true,
    }, { guard: () => true });
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.equal(res.runs[0].mutationAttempts.sessionAbort, 0);
  }
  // 2b. session:list path disagrees with session:get (SESSION_INFO_INVALID)
  {
    const fix = await createStuckScreenshotFixture(t, {
      amberRunPatch: draftPatch,
      onSessionGet: (ref, { amberWs, amberRunId }) => {
        if (ref.sessionId === 'sess-amber-gone') {
          return {
            session: sessionRow({
              sessionId: 'sess-amber-gone', path: '/fixture/sess-amber-gone.jsonl',
              agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
            }),
          };
        }
      },
      onSessionList: ({ agentId }, { amberWs, amberRunId }) => {
        if (agentId === 'hana-math-worker') {
          return {
            sessions: [sessionRow({
              sessionId: 'sess-amber-gone', path: '/fixture/DIFFERENT-LIST-PATH.jsonl',
              agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
            })],
          };
        }
      },
    });
    const res = await fix.research.projectWorkerReconcile({
      projectId: fix.projectId,
      targets: [{ workerId: fix.amberId, runId: fix.amberRunId }],
      mode: 'apply',
      cleanupOnly: true,
    }, { guard: () => true });
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.equal(res.runs[0].mutationAttempts.sessionAbort, 0);
  }
  // 2c. ROOT_TASK_RECEIPT_MISMATCH
  {
    const fix = await createStuckScreenshotFixture(t, { amberRunPatch: draftPatch });
    fix.hostTasks.set('app:hana-math:amber-root', {
      taskId: 'app:hana-math:amber-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step',
      handlerKey: 'math-research-once', status: 'failed', parentSessionId: 'wrong-owner', parentSessionPath: '/fixture/wrong.jsonl',
      metadata: { researchRunId: fix.amberRunId },
    });
    const res = await fix.research.projectWorkerReconcile({
      projectId: fix.projectId,
      targets: [{ workerId: fix.amberId, runId: fix.amberRunId }],
      mode: 'apply',
      cleanupOnly: true,
    }, { guard: () => true });
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.equal(res.runs[0].mutationAttempts.sessionAbort, 0);
  }

  // 3. P1-1: unrecorded child session with lifecycle:'active' (no .active boolean, real Hana 1.6.74-beta shape)
  //    blocks explicit apply on draftOwner run
  {
    const fix = await createStuckScreenshotFixture(t, {
      amberRunPatch: draftPatch,
      onSessionList: ({ agentId }, { amberWs, amberRunId }) => {
        if (agentId === 'hana-math-verifier') {
          return {
            sessions: [sessionRow({
              sessionId: 'sess-unrecorded-hana-1674', path: '/fixture/sess-unrecorded-hana-1674.jsonl',
              agentId: 'hana-math-verifier', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:9`,
              lifecycle: 'active',
            })],
          };
        }
      },
    });
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.amberRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.ok(res.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'));
  }

  // 4. P2-3: verifyResearchSessionIdle surfaces STOP_SESSION_MISMATCH (not APP_RPC_MESSAGE_TOO_LARGE) on mismatched archived session
  await assert.rejects(
    verifyResearchSessionIdle({
      sessions: {
        list: async () => { throw Object.assign(new Error('32 MiB limit'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' }); },
        get: async () => ({
          session: sessionRow({ lifecycle: 'archived', kind: 'math-research:FOREIGN:0' }),
        }),
        context: async () => ({ sessionId: 'sess-1', isStreaming: false, isCompacting: false, pendingMessageCount: 0 }),
      },
    }, { ...sessionRow(), sessionPath: '/fixture/sess-1.jsonl' }, { unlisted: false }),
    { code: 'STOP_SESSION_MISMATCH' },
  );

  // 5. P1-1: running root/Core tasks with receipt mismatches still latch liveHostResources and block explicit apply
  for (const kind of ['root-mismatch', 'core-mismatch']) {
    const fix = await createStuckScreenshotFixture(t, { extraRun: { cleanupPending: true } });
    if (kind === 'root-mismatch') {
      fix.hostTasks.set('app:hana-math:opal-root', {
        taskId: 'app:hana-math:opal-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step',
        handlerKey: 'math-research-once', status: 'running', parentSessionId: 'stale-owner', parentSessionPath: '/fixture/stale.jsonl',
        metadata: { researchRunId: fix.extraRunId },
      });
    } else {
      fix.hostTasks.set('app:hana-math:opal-core', {
        taskId: 'app:hana-math:opal-core', pluginId: 'hana-math', scope: 'app', delivery: 'next-step',
        handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running',
        metadata: { researchRunId: fix.extraRunId, researchTaskKind: 'core-execution' },
      });
    }
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.extraRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false, `${kind} must block explicit apply`);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
  }

  // 6. P1-2: failedDraftOwner explicit apply does not override proven SESSION_NOT_IDLE (compacting/queued) with trustAbortFalse
  {
    const fix = await createStuckScreenshotFixture(t, {
      amberRunPatch: draftPatch,
      onSessionGet: (ref, { amberWs, amberRunId }) => {
        if (ref.sessionId === 'sess-amber-gone') {
          return {
            session: sessionRow({
              sessionId: 'sess-amber-gone', path: '/fixture/sess-amber-gone.jsonl',
              agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
            }),
          };
        }
      },
    });
    fix.hostTasks.set('app:hana-math:amber-root', {
      taskId: 'app:hana-math:amber-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step',
      handlerKey: 'math-research-once', status: 'failed', parentSessionId: fix.oldMain.sessionId, parentSessionPath: fix.oldMain.sessionPath,
      metadata: { researchRunId: fix.amberRunId },
    });
    const origCtx = fix.sdk.sessions.context;
    fix.sdk.sessions.context = async (ref) => {
      if (ref.sessionId === 'sess-amber-gone') {
        return { sessionId: 'sess-amber-gone', isStreaming: false, isCompacting: true, pendingMessageCount: 2 };
      }
      return origCtx(ref);
    };
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.amberRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.ok(res.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'));
  }

  // 7. P1-1 / P1-2 / P1-3 / P1-4 / P2-1 sign-off regressions
  // 7a. P1-2: draftOwner explicit apply fails closed when verifyTerminalWorkers proves SESSION_NOT_IDLE and fallback context errors transiently
  {
    const fix = await createStuckScreenshotFixture(t, {
      amberRunPatch: draftPatch,
      onSessionGet: (ref, { amberWs, amberRunId }) => {
        if (ref.sessionId === 'sess-amber-gone') {
          return {
            session: sessionRow({
              sessionId: 'sess-amber-gone', path: '/fixture/sess-amber-gone.jsonl',
              agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
            }),
          };
        }
      },
    });
    fix.hostTasks.set('app:hana-math:amber-root', {
      taskId: 'app:hana-math:amber-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step',
      handlerKey: 'math-research-once', status: 'failed', parentSessionId: fix.oldMain.sessionId, parentSessionPath: fix.oldMain.sessionPath,
      metadata: { researchRunId: fix.amberRunId },
    });
    let ctxCalls = 0;
    const origCtx = fix.sdk.sessions.context;
    fix.sdk.sessions.context = async (ref) => {
      if (ref.sessionId === 'sess-amber-gone') {
        ctxCalls++;
        if (ctxCalls === 1) return { sessionId: 'sess-amber-gone', isStreaming: false, isCompacting: true, pendingMessageCount: 2 };
        throw Object.assign(new Error('Transient Host busy'), { code: 'APP_HOST_ERROR' });
      }
      return origCtx(ref);
    };
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.amberRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.ok(res.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'));
  }

  // 7b. P1-3: sessions.list active:true surfaces SESSION_NOT_IDLE so draftOwner fallback does not skip context check
  {
    const fix = await createStuckScreenshotFixture(t, {
      amberRunPatch: draftPatch,
      onSessionGet: (ref, { amberWs, amberRunId }) => {
        if (ref.sessionId === 'sess-amber-gone') {
          return {
            session: sessionRow({
              sessionId: 'sess-amber-gone', path: '/fixture/sess-amber-gone.jsonl',
              agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
            }),
          };
        }
      },
      onSessionList: ({ agentId }, { amberWs, amberRunId }) => {
        if (agentId === 'hana-math-worker') {
          return {
            sessions: [sessionRow({
              sessionId: 'sess-amber-gone', path: '/fixture/sess-amber-gone.jsonl',
              agentId: 'hana-math-worker', cwd: amberWs.cwd, kind: `math-research:${amberRunId}:0`,
              active: true,
            })],
          };
        }
      },
    });
    fix.hostTasks.set('app:hana-math:amber-root', {
      taskId: 'app:hana-math:amber-root', pluginId: 'hana-math', scope: 'session', delivery: 'next-step',
      handlerKey: 'math-research-once', status: 'failed', parentSessionId: fix.oldMain.sessionId, parentSessionPath: fix.oldMain.sessionPath,
      metadata: { researchRunId: fix.amberRunId },
    });
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.amberRunId], mode: 'apply' }, origin);
    assert.equal(res.allSettled, false);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.ok(res.runs[0].missingEvidence.includes('HOST_SESSIONS_UNCONFIRMED'));
  }

  // 7c. P1-4: isPureCleanupOnlyRun skips post-Core / legacy reportWritten / factId verifying submissions under cleanupOnly:true
  {
    const fix = await createStuckScreenshotFixture(t, {
      extraRun: {
        cleanupPending: true,
        submissions: [{
          submissionId: 'sub-post-core', state: 'verifying',
          reportWritten: true, factId: 'ffffffffffffffff', resultFile: 'result.json',
        }],
      },
    });
    const res = await fix.research.projectWorkerReconcile({
      projectId: fix.projectId,
      targets: [{ workerId: fix.opalId, runId: fix.extraRunId }],
      mode: 'apply',
      cleanupOnly: true,
    }, { guard: () => true });
    assert.equal(res.runs[0].status, 'skipped-non-cleanup');
  }

  // 7d. P2-1: reconcile fetches unlisted coreTaskId only once and latches running status before any second failure
  {
    let coreGetCount = 0;
    const fix = await createStuckScreenshotFixture(t, {
      extraRun: { cleanupPending: true },
      onTaskList: () => { throw Object.assign(new Error('Host task list unavailable'), { code: 'HOST_UNAVAILABLE' }); },
      onTaskGet: (taskId) => {
        if (taskId === 'app:hana-math:opal-core') {
          coreGetCount++;
          return {
            taskId: 'app:hana-math:opal-core', pluginId: 'hana-math', scope: 'app', delivery: 'none',
            handlerKey: null, parentSessionId: null, parentSessionPath: null, status: 'running',
            metadata: { researchRunId: fix.extraRunId, researchTaskKind: 'core-execution' },
          };
        }
      },
    });
    const origFail = fix.sdk.tasks.fail;
    fix.sdk.tasks.fail = async (id) => {
      if (id === 'app:hana-math:opal-core') throw Object.assign(new Error('Host busy'), { code: 'APP_HOST_ERROR' });
      return origFail(id);
    };
    const res = await fix.projects.reconcileRuns({ projectId: fix.projectId, runIds: [fix.extraRunId], mode: 'apply' }, origin);
    assert.equal(coreGetCount, 1, 'must not double-fetch unlisted coreTaskId');
    assert.equal(res.allSettled, false);
    assert.equal(res.runs[0].status, 'insufficient-evidence');
    assert.ok(res.runs[0].missingEvidence.includes('HOST_CORE_TASK_UNCONFIRMED'));
  }
});
