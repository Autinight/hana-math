import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProjectMainSession, ensureProjectMainGoalTools, TEAM_TOOL_NAMES } from '../packages/hana-math/project-main-session.mjs';
import { verifyResumeMain } from '../packages/hana-math/project-setup-recovery.mjs';
import { createMainDelivery } from '../packages/hana-math/main-delivery.mjs';
import { createProjectMainHandoff } from '../packages/hana-math/project/main-handoff.mjs';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';
import { verifyWorkerSend } from '../packages/hana-math/research/assignment.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { createPrivateDispatch } from '../packages/hana-math/project/private-dispatch.mjs';
import { createProjectStore } from '../packages/hana-math/project/store.mjs';
import { objectiveToolNames } from '../packages/hana-math/objective-tools.mjs';
import { HORIZON_REPLY_TOOL } from '../packages/hana-math/tool-contracts.mjs';
import { NATIVE_WEB_TOOLS } from '../packages/hana-math/native-literature.mjs';

const MODEL = { provider: 'fixture-provider', id: 'fixture-model' };
const APP_TOOLS = [...objectiveToolNames('main'), HORIZON_REPLY_TOOL];

function mainFixture() {
  const identity = {
    sessionId: 'main-s1',
    path: '/fixture/main.jsonl',
    agentId: 'hana-math-main',
    cwd: '/fixture/projects/p1/main',
    namespace: 'home',
    ownerPluginId: 'hana-math',
    visibility: 'public',
  };
  const resolved = [...NATIVE_WEB_TOOLS, ...APP_TOOLS.map((_, i) => `opaque-${i}`)];
  let liveTools = [...resolved];
  let contextReply = { sessionId: identity.sessionId, model: { ...MODEL }, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
  let getCalls = 0, listCalls = 0, setCalls = [];
  const hooks = {};
  const sdk = {
    dataDir: '/fixture/data',
    models: { async listAvailable() { return { ok: true, models: [{ ...MODEL }] }; } },
    tools: {
      async list({ scope }) {
        if (scope === 'all') return NATIVE_WEB_TOOLS.map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
        return APP_TOOLS.map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
      },
    },
    sessions: {
      async create() {
        return { ...identity, ok: true, modelId: MODEL.id, modelProvider: MODEL.provider, sessionPath: identity.path, sessionRef: { sessionId: identity.sessionId, sessionPath: identity.path }, kind: 'math-project:p1:main' };
      },
      async update() { return { ok: true }; },
      async get() {
        getCalls++;
        if (hooks.get) return hooks.get(getCalls);
        return { session: { ...identity, modelId: MODEL.id, modelProvider: MODEL.provider } };
      },
      async list() {
        listCalls++;
        if (hooks.list) return hooks.list(listCalls);
        return { sessions: [{ ...identity, kind: 'math-project:p1:main', lifecycle: 'active', modelId: MODEL.id, modelProvider: MODEL.provider }] };
      },
      async context() { return structuredClone(contextReply); },
      async setActiveTools(req) {
        setCalls.push(structuredClone(req));
        if (hooks.setActiveTools) return hooks.setActiveTools(req, setCalls.length);
        liveTools = req.toolNames.length === 0 ? [] : [...resolved];
        return { sessionId: req.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
      },
      async getToolSelection(req) {
        return { sessionId: req.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
      },
    },
  };
  const profiles = {
    async getRoleModel() { return { role: 'main', agentId: identity.agentId, model: { ...MODEL }, source: 'saved-role', instanceState: 'active' }; },
    async getRoleToolStatus() { return { role: 'main', agentId: identity.agentId, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
  };
  const binding = {
    privatePool: true,
    ...identity,
    state: 'ready',
    identityConfirmed: true,
    sessionPath: identity.path,
    kind: 'math-project:p1:main',
    model: { ...MODEL },
    sessionModel: { ...MODEL },
    toolSelection: {
      sessionId: identity.sessionId,
      requested: [...TEAM_TOOL_NAMES],
      resolved: [...resolved],
      effective: 'current',
      pendingToolNames: null,
    },
  };
  return {
    sdk, profiles, binding, identity, resolved, hooks, setCalls,
    setLiveTools(v) { liveTools = v; },
    setContext(v) { contextReply = v; },
    counts: () => ({ getCalls, listCalls }),
  };
}

test('M2: createProjectMainSession retries once on transient newlyCreated list.missing', async () => {
  const f = mainFixture();
  f.hooks.list = (n) => (n === 1 ? { sessions: [] } : { sessions: [{ ...f.identity, kind: 'math-project:p1:main', lifecycle: 'active', modelId: MODEL.id, modelProvider: MODEL.provider }] });
  const result = await createProjectMainSession(f.sdk, {
    profiles: f.profiles,
    cwd: f.identity.cwd,
    kind: 'math-project:p1:main',
    privatePool: true,
    onState: async () => {},
  });
  assert.equal(result.state, 'ready');
  assert.equal(result.sessionId, f.identity.sessionId);
  assert.equal(f.counts().listCalls, 2);
});

test('M8: ensureProjectMainGoalTools resyncs drifted tools in-place when Main is idle and refuses reset when streaming', async () => {
  const f = mainFixture();
  f.setLiveTools(['web_search']);
  const ensured = await ensureProjectMainGoalTools(f.sdk, { profiles: f.profiles, binding: f.binding });
  assert.equal(ensured.state, 'ready');
  assert.equal(ensured.resynced, true);
  assert.equal(f.setCalls.length, 1);

  f.setCalls.length = 0;
  f.setLiveTools(['web_search']);
  f.setContext({ sessionId: f.identity.sessionId, model: { ...MODEL }, isStreaming: true, isCompacting: false, pendingMessageCount: 0 });
  await assert.rejects(
    ensureProjectMainGoalTools(f.sdk, { profiles: f.profiles, binding: f.binding }),
    { code: 'TOOL_SELECTION_UNCONFIRMED' },
  );
  assert.equal(f.setCalls.length, 0, 'busy streaming Main must not have tools mutated in-place');
});

test('M4: verifyResumeMain accepts cold unloaded Main but still rejects loaded Main with null pendingMessageCount', async () => {
  const binding = {
    sessionId: 'main-cold',
    sessionPath: '/fixture/cold.jsonl',
    agentId: 'main-agent',
    cwd: '/fixture/p1/main',
    kind: 'math-project:p1:main',
    model: MODEL,
  };
  const makeSdk = (context) => ({
    agents: {
      async list() {
        return {
          ok: true,
          agents: [{
            id: binding.agentId, state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'private',
            plugin: { ownerPluginId: 'hana-math', visibility: 'private', kind: 'role', roleId: 'main' },
          }],
        };
      },
    },
    sessions: {
      async get() {
        return {
          session: {
            sessionId: binding.sessionId, path: binding.sessionPath, agentId: binding.agentId, cwd: binding.cwd,
            namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math', messageCount: 0,
            modelId: MODEL.id, modelProvider: MODEL.provider,
          },
        };
      },
      async list() {
        return {
          sessions: [{
            sessionId: binding.sessionId, path: binding.sessionPath, agentId: binding.agentId, cwd: binding.cwd,
            kind: binding.kind, lifecycle: 'active', visibility: 'public', ownerPluginId: 'hana-math', messageCount: 0,
            modelId: MODEL.id, modelProvider: MODEL.provider,
          }],
        };
      },
      async context() { return context; },
    },
  });

  await assert.doesNotReject(verifyResumeMain(makeSdk({
    sessionId: binding.sessionId, isStreaming: false, isCompacting: false,
    pendingMessageCount: null, systemPrompt: null, model: null,
  }), binding));

  await assert.rejects(verifyResumeMain(makeSdk({
    sessionId: binding.sessionId, isStreaming: false, isCompacting: false,
    pendingMessageCount: null, systemPrompt: 'prompt', model: MODEL,
  }), binding), { code: 'PROJECT_RESUME_SETUP_MAIN_NOT_IDLE' });
});

test('M3: main-delivery sendToMain accepts omitted receipt.sessionId while still rejecting mismatched sessionId', async () => {
  let sendReceipt = { accepted: true, sessionPath: '/fixture/main.jsonl' };
  let blockedError = null;
  const makeProject = () => ({
    meta: {
      projectId: 'p1', goalId: 'g1', generation: 1, state: 'active',
      main: { sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl', identityConfirmed: true },
      due: { control: null, audit: null },
      send: null,
      handoffWake: { state: 'settled' },
      workerStop: { state: 'not-requested' },
      pendingResults: [],
    },
    setupPending: false,
    wake: 'handedOver',
    startupPrefix: 'Continue research.',
    checkIdle: false,
    pendingEvents: [],
    sendJob: null,
  });
  const delivery = createMainDelivery({
    sdk: { sessions: { async send() { return sendReceipt; } } },
    store: { async readJson() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, async write() {} },
    now: () => 1000,
    active: (p) => p.meta.state === 'active',
    save: async () => {},
    bounded: pr => pr,
    track: (_p, job) => job,
    block: (p, err) => { p.meta.state = 'blocked'; blockedError = err; },
    check: (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); },
    checkBinding: async () => ({ sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl' }),
    verifyRecipient: async () => true,
    collectDue: () => {},
    arm: async () => {},
    currentMode: () => 'default',
    recoveryReadiness: async () => ({ ready: true }),
    workerStopSettled: () => true,
    refreshDashboardTerminal: () => {},
  });

  const p1 = makeProject();
  delivery.kick(p1);
  await p1.sendJob;
  assert.equal(blockedError, null);
  assert.equal(p1.meta.send.state, 'accepted');

  const p2 = makeProject();
  sendReceipt = { accepted: true, sessionId: 'wrong-session', sessionPath: '/fixture/main.jsonl' };
  delivery.kick(p2);
  await p2.sendJob;
  assert.equal(p2.meta.send.state, 'unknown');
  assert.equal(blockedError?.code, 'MAIN_CONTROL_SEND_UNKNOWN');
});

test('M1 & M4: main-handoff recovers stale unconfirmed mainRebind, archives failed rebind candidate, and tolerates archived retired Main', async () => {
  const archived = [];
  let orphanStreaming = false;
  let orphanPendingCount = 0;
  let orphanContextError = null;
  let followRebindShouldFail = false;
  let retiredSessionMissing = true;
  const oldMain = {
    privatePool: true, state: 'ready', identityConfirmed: true,
    sessionId: 'old-main', sessionPath: '/fixture/old.jsonl', agentId: 'a1', cwd: '/fixture/p1/main',
    kind: 'math-project:p1:main', namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math',
    role: 'main', phase: 'ready', model: MODEL, sessionModel: MODEL,
  };
  const newMain = { ...oldMain, sessionId: 'new-main', sessionPath: '/fixture/new.jsonl' };
  const p = {
    meta: {
      projectId: 'p1', state: 'ready', taskCreation: 'confirmed', taskSettlement: 'confirmed',
      main: oldMain,
      mainRebind: { state: 'failed', candidate: { createState: 'not-attempted' } },
      researchers: [],
    },
    persistenceFailed: false,
    rebindingMain: false,
    goalMutationCount: 0,
    coreBusy: false,
    coreDraining: false,
    coreWaiting: new Set(),
    coreQueue: [],
    mathematicalFences: new Set(),
    jobs: new Set(),
    writes: Promise.resolve(),
    coreWrites: Promise.resolve(),
    targetWrites: Promise.resolve(),
  };
  const projects = new Map([['p1', p]]);
  const sdk = {
    models: {
      async listAvailable() { return { ok: true, models: [MODEL] }; },
    },
    sessions: {
      async context({ sessionId }) {
        if (sessionId === 'orphan-s') {
          if (orphanContextError) throw orphanContextError;
          return { sessionId, isStreaming: orphanStreaming, isCompacting: false, pendingMessageCount: orphanPendingCount };
        }
        if (sessionId === 'old-main') {
          if (retiredSessionMissing) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
          return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: null, systemPrompt: null, model: null };
        }
        return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
      },
      async get({ sessionId }) {
        if (sessionId === 'old-main' && retiredSessionMissing) return { session: null };
        return { session: { sessionId, path: '/fixture/old.jsonl', agentId: 'a1', cwd: '/fixture/p1/main', namespace: 'home', ownerPluginId: 'hana-math', visibility: 'public' } };
      },
      async list() {
        return { sessions: retiredSessionMissing ? [] : [{ sessionId: 'old-main', path: '/fixture/old.jsonl', agentId: 'a1', cwd: '/fixture/p1/main', kind: 'math-project:p1:main', lifecycle: 'archived', ownerPluginId: 'hana-math', visibility: 'public' }] };
      },
      async archive({ sessionId }) { archived.push(sessionId); return { ok: true }; },
    },
    tasks: {
      async list() { return { tasks: [] }; },
    },
  };
  const handoff = createProjectMainHandoff({
    sdk,
    store: {},
    profiles: {},
    pool: { async roster() { return { researchers: [] }; } },
    research: { list: () => [] },
    createMainSession: async (_sdk, opts) => { await opts.onState(newMain); return newMain; },
    bounded: pr => pr,
    deferHistoricalWork: false,
    projects,
    freshProjects: new WeakSet(),
    replyRetirements: new Set(),
    setupAbortOwners: new WeakMap(),
    followConsent: {
      async rebind(_p, _next, commit) {
        if (followRebindShouldFail) throw Object.assign(new Error('REBIND_FAIL'), { code: 'REBIND_FAIL' });
        return commit({});
      },
    },
    workspaceDashboardGrants: new WeakMap(),
    get: () => p,
    live: () => {},
    ready: () => {},
    coreGate: () => {},
    location: () => 'p1/project.json',
    save: async (proj, patch, _guard, recheck) => {
      if (recheck) await recheck();
      if (patch) Object.assign(proj.meta, patch);
    },
    commitRecoveredSetup: async () => {},
    track: (_p, job) => job,
    control: async (_p, fn) => fn(),
    authorize: async () => 'creator',
    externalCaller: () => {},
    ensureProjectDetails: async () => {},
    taskReceipt: async () => {},
    jobStatus: () => null,
    historicalRunRefs: () => [],
    invalidateDashboardProjectAvailability: () => {},
    getGoals: () => ({
      async status() {
        const mh = handoff.inspectMainHandoff({ projectId: 'p1', goalId: 'g1', main: oldMain });
        return {
          projectId: 'p1', goalId: 'g1', generation: 1, managed: true, state: 'paused', main: oldMain,
          mainHandoff: mh,
          workerStop: { state: 'not-requested' },
        };
      },
      async prepareMainHandoff() { return { guard: () => {}, retiredReview: { at: 1 } }; },
      peekState() { return { goalId: 'g1', generation: 1, mainDelivery: { state: 'settled' } }; },
      async resume() { return { state: 'active', main: p.meta.main }; },
    }),
  });

  // 1) Pre-create failed mainRebind without sessionId reports 'failed', NOT 'unconfirmed'.
  const inspected = handoff.inspectMainHandoff({ projectId: 'p1', goalId: 'g1', main: oldMain });
  assert.equal(inspected.state, 'failed');

  // 2) Streaming orphan, pendingMessageCount > 0, or RPC error on orphan context all fail closed with PROJECT_MAIN_REBIND_UNCONFIRMED.
  p.meta.mainRebind = { state: 'creating', candidate: { sessionId: 'orphan-s', createState: 'created' } };
  orphanStreaming = true;
  await assert.rejects(
    handoff.resumeWithNewMain({ projectId: 'p1' }, { callToken: 't', sessionPath: '/c' }),
    { code: 'PROJECT_MAIN_REBIND_UNCONFIRMED' },
  );
  orphanStreaming = false;
  orphanPendingCount = 2;
  await assert.rejects(
    handoff.resumeWithNewMain({ projectId: 'p1' }, { callToken: 't', sessionPath: '/c' }),
    { code: 'PROJECT_MAIN_REBIND_UNCONFIRMED' },
  );
  orphanPendingCount = 0;
  orphanContextError = Object.assign(new Error('rpc timeout'), { code: 'RPC_TIMEOUT' });
  await assert.rejects(
    handoff.resumeWithNewMain({ projectId: 'p1' }, { callToken: 't', sessionPath: '/c' }),
    { code: 'PROJECT_MAIN_REBIND_UNCONFIRMED' },
  );
  orphanContextError = null;

  // 3) Non-streaming orphan is archived and recovery proceeds; if followConsent.rebind fails, newMain is archived and mainRebind becomes 'failed'.
  orphanStreaming = false;
  followRebindShouldFail = true;
  await assert.rejects(
    handoff.resumeWithNewMain({ projectId: 'p1' }, { callToken: 't', sessionPath: '/c' }),
    { code: 'REBIND_FAIL' },
  );
  assert.deepEqual(archived, ['orphan-s', 'new-main']);
  assert.equal(p.meta.mainRebind.state, 'failed');

  // 4) Retry succeeds cleanly even when retired Main session is archived/missing (M4).
  followRebindShouldFail = false;
  retiredSessionMissing = false;
  const resumed = await handoff.resumeWithNewMain({ projectId: 'p1' }, { callToken: 't', sessionPath: '/c' });
  assert.equal(resumed.state, 'active');
  assert.equal(p.meta.main.sessionId, 'new-main');
});

test('L3 & L4: verifyWorkerSend uses O(1) sessions.get on turn 2+ and defers cleanly on steer mismatch', async () => {
  let listCalled = 0;
  let getCalled = 0;
  let getShouldFail = false;
  const taskBody = Buffer.from('Prove lemma 1\n');
  const taskSha = createHash('sha256').update(taskBody).digest('hex');
  const workerTools = ['fact_get', 'objective_notes', 'objective_memory', 'objective_fact_search', 'objective_fact_get', 'math_material_read', 'math_reference_read', 'search_arxiv_theorems', 'fact_submit', 'research_mode'];
  const sdk = {
    models: {
      async listAvailable() { return { ok: true, models: [MODEL] }; },
    },
    sessions: {
      async get({ sessionId }) {
        getCalled++;
        if (getShouldFail) throw new Error('transient rpc error');
        return {
          session: {
            sessionId, path: '/w/s.jsonl', agentId: 'a-w', cwd: '/w', kind: 'math-worker:p1',
            lifecycle: 'active', namespace: 'home', visibility: 'private', ownerPluginId: 'hana-math',
          },
        };
      },
      async list() { listCalled++; throw new Error('sessions.list must not be called on turn 2+'); },
      async getToolSelection({ sessionId }) {
        return { sessionId, toolNames: ['fact_get'], effective: 'current', pendingToolNames: null };
      },
    },
    agents: {
      async list() {
        return {
          ok: true,
          agents: [{
            id: 'a-w', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'private',
            plugin: { ownerPluginId: 'hana-math', visibility: 'private', kind: 'researcher' },
            appAccess: { mode: 'allowlist', apps: ['hana-math'], disabledTools: [] },
          }],
        };
      },
      async get() {
        return {
          ok: true,
          agent: {
            id: 'a-w', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'private',
            plugin: { ownerPluginId: 'hana-math', visibility: 'private', kind: 'researcher' },
            appAccess: { mode: 'allowlist', apps: ['hana-math'], disabledTools: [] },
          },
        };
      },
    },
    tasks: {
      async get() {
        return {
          taskId: 'task-1', pluginId: 'hana-math', scope: 'session', delivery: 'next-step',
          status: 'running', metadata: { researchRunId: 'run-1' },
          parentSessionId: 'main-s1', parentSessionPath: '/m/s.jsonl',
        };
      },
    },
  };
  const store = {
    async read(p) {
      if (p === 'context/projects/p1/workers/w1/TASK.md') return taskBody;
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    async readJson(p) {
      if (p === 'context/projects/p1/workers/w1/project-workspace.json') {
        return { projectId: 'p1', workerId: 'w1', cwd: '/w' };
      }
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    async fileIdentity(p) {
      if (p === 'context/projects/p1/workers/w1/TASK.md') return 'id-task';
      if (p === 'context/projects/p1/workers/w1/project-workspace.json') return 'id-ws';
      return null;
    },
  };
  const meta = {
    runId: 'run-1',
    projectId: 'p1',
    workerId: 'w1',
    taskId: 'task-1',
    owner: { sessionId: 'main-s1', sessionPath: '/m/s.jsonl' },
    privateAssignment: {
      objectiveId: 'obj-1', actor: 'main-s1', taskFile: 'context/projects/p1/workers/w1/TASK.md',
      taskSha256: taskSha, taskIdentity: 'id-task', receiptIdentity: 'id-ws',
    },
    selections: { worker: { agentId: 'a-w', role: 'worker' } },
  };
  const entry = {
    role: 'worker', sessionId: 'ws-1', sessionPath: '/w/s.jsonl', agentId: 'a-w',
    cwd: '/w', kind: 'math-worker:p1', setupPending: false, modelTurn: 2,
  };
  const snapshot = { sessionId: 'ws-1', requested: ['fact_get'], resolved: ['fact_get'], effective: 'current', pendingToolNames: null };

  // Transient get failure during steer returns false cleanly instead of throwing.
  getShouldFail = true;
  const deferred = await verifyWorkerSend(sdk, store, meta, entry, snapshot, () => {}, 'steer');
  assert.equal(deferred, false);
  assert.equal(listCalled, 0);
  assert.equal(getCalled, 1);

  // Also test transient status/tool mismatch on steer returns false cleanly with zero sessions.list calls.
  getShouldFail = false;
  const mismatch = await verifyWorkerSend(sdk, store, meta, entry, { ...snapshot, resolved: ['other'] }, () => {}, 'steer');
  assert.equal(mismatch, false);
  assert.equal(listCalled, 0);
  assert.equal(getCalled, 2);
});

test('L1: selectTools recovers prepared-selection error when idle on Leader switch and refuses reset when streaming', async () => {
  const setCalls = [];
  let ctxState = { sessionId: 'ws-1', isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
  let preparedFailOnce = false;
  let emitEvent = null;
  const sdk = {
    models: {
      async listAvailable() { return { ok: true, models: [MODEL] }; },
    },
    tools: {
      async list() {
        return ['fact_get', 'objective_notes', 'objective_report'].map(name => ({
          name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true },
        }));
      },
    },
    bus: {
      subscribe(handler) { emitEvent = handler; const unsub = () => {}; unsub.ready = Promise.resolve(); return unsub; },
    },
    sessions: {
      async create() {
        return {
          sessionId: 'ws-1', sessionPath: '/w/s.jsonl', agentId: 'a-w', cwd: '/w',
          namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', kind: 'math-worker:p1',
          modelId: MODEL.id, modelProvider: MODEL.provider,
        };
      },
      async get({ sessionId }) {
        return {
          session: {
            sessionId, path: '/w/s.jsonl', agentId: 'a-w', cwd: '/w',
            namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active',
            modelId: MODEL.id, modelProvider: MODEL.provider,
          },
        };
      },
      async list() {
        return {
          sessions: [{
            sessionId: 'ws-1', path: '/w/s.jsonl', agentId: 'a-w', cwd: '/w', kind: 'math-worker:p1',
            namespace: 'app', lifecycle: 'active', visibility: 'plugin_private', ownerPluginId: 'hana-math',
            modelId: MODEL.id, modelProvider: MODEL.provider,
          }],
        };
      },
      async context() { return ctxState; },
      async setActiveTools(req) {
        setCalls.push(structuredClone(req));
        if (preparedFailOnce && req.toolNames.length > 0) {
          preparedFailOnce = false;
          throw Object.assign(new Error('Pi did not apply the complete prepared session tool selection'), {
            code: 'APP_HOST_ERROR', operation: 'session:set-active-tools', kind: 'host',
          });
        }
        return { sessionId: req.sessionId, toolNames: [...req.toolNames], effective: 'current', pendingToolNames: null };
      },
      async getToolSelection(req) {
        const last = setCalls.at(-1)?.toolNames ?? [];
        return { sessionId: req.sessionId, toolNames: [...last], effective: 'current', pendingToolNames: null };
      },
      async send() {
        setImmediate(() => emitEvent?.({ type: 'agent_end', messages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }] }] }, '/w/s.jsonl'));
        return { accepted: true, sessionId: 'ws-1', sessionPath: '/w/s.jsonl' };
      },
      async abort() { return { ok: true }; },
    },
  };
  const sessions = createResearchSessions(sdk);
  const run = sessions.start({
    role: 'worker',
    turnMode: 'controlled',
    selection: { agentId: 'a-w', model: MODEL },
    cwd: '/w',
    kind: 'math-worker:p1',
    deadlineAt: null,
    toolNames: ['fact_get', 'objective_notes'],
    prompt: 'start',
    onBound: async () => {},
    onUpdate: async () => {},
  });
  await run.nextTurn();

  // Promote to Leader when idle, hitting Pi prepared-selection error once: should recover cleanly via reset+reapply.
  preparedFailOnce = true;
  setCalls.length = 0;
  await run.resume('promoted to leader', ['fact_get', 'objective_notes', 'objective_report']);
  assert.equal(setCalls.some(c => c.toolNames.length === 0), true);
  assert.deepEqual(run.snapshot().toolSelection.resolved, ['fact_get', 'objective_notes', 'objective_report']);
  await run.nextTurn();

  // If streaming when prepared-selection error hits on !initial, must NOT clear tools to [].
  preparedFailOnce = true;
  ctxState = { sessionId: 'ws-1', isStreaming: true, isCompacting: false, pendingMessageCount: 0 };
  setCalls.length = 0;
  await assert.rejects(
    run.resume('demoted while streaming', ['fact_get', 'objective_notes']),
    { code: 'APP_HOST_ERROR' },
  );
  assert.equal(setCalls.some(c => c.toolNames.length === 0), false);
  await sessions.dispose();
});

test('T3: private-dispatch releases orphaned unknown lease on ENOENT and isolates throwing sibling lease', async () => {
  const leaseId = 'd' + 'a'.repeat(20);
  const badId = 'd' + 'b'.repeat(20);
  const orphanRunId = 'run-11111111-2222-4333-8444-555555555555';
  const orphanLease = {
    id: leaseId, projectId: 'p1', root: 'p1', person: 'w2', attempt: orphanRunId,
    state: 'unknown', kind: 'goal', objectiveId: 'obj-1', membership: 1, version: 1, cost: 1, romanName: 'Iris',
  };
  const reservations = {
    [badId]: { id: badId, projectId: 'p1', root: 'p1', person: 'w1', attempt: 'run-bad', state: 'running', kind: 'goal', version: 1, cost: 1 },
    [leaseId]: orphanLease,
  };
  const reqPath = `${POOL_ROOT}/requests/p1/${leaseId}.json`;
  const savedRequests = new Map([
    [reqPath, {
      op: 'objective', projectId: 'p1', key: leaseId, attempt: orphanRunId, person: 'w2', membership: 1,
      version: 1, objectiveId: 'obj-1',
      snapshot: { ...orphanLease },
    }],
  ]);
  const pool = {
    async transaction(fn) {
      const tx = {
        index: { capacity: 4, reservations, grants: { p1: { capacity: 4, members: [{ id: 'w2', cost: 1 }] } } },
        async commit() {},
      };
      return fn(tx);
    },
  };
  const store = {
    async readJson(p) {
      if (p.includes(badId)) throw new Error('corrupt bad-lease');
      const v = savedRequests.get(p);
      if (!v) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return structuredClone(v);
    },
    async write(p, body) { savedRequests.set(p, JSON.parse(body)); },
    async fileIdentity(p) {
      if (p === `research/runs/${orphanRunId}/run.json`) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return '1:1:1:1';
    },
  };
  const settled = [];
  const dispatch = createPrivateDispatch({
    pool,
    store,
    research: {
      readProjectWorkerDiagnostic: async (_pid, runId) => {
        if (runId === 'run-bad') throw new Error('boom on bad-lease');
        return null;
      },
      status: () => null,
    },
    bounded: pr => pr,
    onSettled: (receipt) => settled.push(receipt),
  });

  await dispatch.reconcile('p1');
  assert.equal(Object.hasOwn(reservations, leaseId), false, 'orphaned unknown lease with ENOENT run.json should be released');
  assert.equal(settled.length, 1);
  assert.equal(settled[0].result.state, 'not-started');
});

test('S1: resolveProofProjectState maps historicalDeferred disk active state to blocked', async () => {
  const store = {
    async readJson(p) {
      if (p === 'research/main-controls/p1.json') return { state: 'active', goalId: 'g1' };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    async read() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
  };
  const ps = createProjectStore({
    store,
    dataDir: '/fixture/data',
    deferHistoricalWork: true,
    peekGoalState: () => ({ state: 'blocked', goalId: 'g1', historicalDeferred: true }),
  });
  ps.projects.set('p1', ps.wrap({ projectId: 'p1', title: 'T', state: 'ready', researchers: [] }));
  const resolved = await ps.resolveProofProjectState('p1');
  assert.equal(resolved.state, 'blocked');
});

test('M6 & M7: main-control-service allows force stop on unknown workerStop and clears subscriptionJob on rejection', async () => {
  const files = new Map();
  let subscribeAttempts = 0;
  const pid = 'project-unit2-m6';
  const main = {
    privatePool: true, sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl',
    agentId: 'a1', cwd: '/fixture/p1/main', kind: 'math-main', identityConfirmed: true,
  };
  const seed = {
    schemaVersion: 2, projectId: pid, goalId: 'goal-11111111-2222-4333-8444-555555555555',
    revision: 1, generation: 1, state: 'active',
    authorization: { explicit: true, at: 1000 },
    main,
    nextControlAt: 100000, nextAuditAt: 200000, lastAuditAt: null,
    due: { control: null, audit: null },
    send: null, lateDelivery: null, alarm: null,
    workerStop: { state: 'unknown', cleanupPending: true },
    completion: null,
    error: null,
  };
  files.set(`research/main-controls/${pid}.json`, JSON.stringify(seed));
  const store = {
    async mkdir() {},
    async list() { return [`${pid}.json`]; },
    async readJson(p) {
      if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return JSON.parse(files.get(p));
    },
    async write(p, bytes) { files.set(p, typeof bytes === 'string' ? bytes : bytes.toString('utf8')); },
  };
  const sdk = {
    dataDir: '/fixture/data',
    bus: {
      async subscribe() {
        subscribeAttempts++;
        if (subscribeAttempts === 1) throw new Error('transient subscribe failure');
        const unsub = () => {}; unsub.ready = Promise.resolve(); return unsub;
      },
    },
    sessions: {
      async get() { return { session: { ...main, path: main.sessionPath, ownerPluginId: 'hana-math', visibility: 'public', namespace: 'home', lifecycle: 'active' } }; },
      async list() { return { sessions: [{ ...main, path: main.sessionPath, ownerPluginId: 'hana-math', visibility: 'public', namespace: 'home', lifecycle: 'active' }] }; },
      async send() { return { accepted: true, sessionId: main.sessionId, sessionPath: main.sessionPath }; },
    },
    tasks: {
      async registerHandler() { const d = () => {}; d.ready = Promise.resolve(); d.disposeAsync = async () => {}; return d; },
      async schedule(input) { return { ...input, scheduleId: 'al-1', pluginId: 'hana-math', enabled: true, intervalMs: null }; },
      async getSchedule() { return null; },
      async unschedule() {},
      async listSchedules() { return { schedules: [] }; },
    },
  };
  const service = await createMainControlService(sdk, {
    store,
    authorize: async () => 'creator',
    getMainBinding: () => main,
    verifyCompletion: async () => ({ verified: true }),
    stopWorkers: async () => ({ stopped: true, cleanupPending: false }),
    recoveryReadiness: async () => ({ ready: true, model: MODEL }),
    deferHistoricalWork: false,
  });
  // Force stop works even when workerStop.state === 'unknown' (M6).
  const stopped = await service.stop({ projectId: pid, force: true }, { callToken: 't', sessionPath: '/c' });
  assert.equal(stopped.state, 'stopped');

  // First resume fails during subscribe (attempt 1); subscriptionJob MUST be cleared so second resume retries subscribe (M7).
  await assert.rejects(service.resume({ projectId: pid }, { callToken: 't', sessionPath: '/c' }));
  assert.equal(subscribeAttempts, 1);

  const resumed = await service.resume({ projectId: pid }, { callToken: 't', sessionPath: '/c' });
  assert.equal(resumed.state, 'active');
  assert.equal(subscribeAttempts, 2);
  await service.dispose();
});

test('T4: private-pool models() rejects with MODEL_CATALOG_TIMEOUT instead of hanging forever', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-unit2-pool-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const sdk = {
    dataDir,
    models: { listAvailable: () => new Promise(() => {}) },
  };
  const pool = createPrivatePool(sdk, { modelCatalogTimeoutMs: 50 });
  const settings = await pool.settings();
  assert.equal(settings.models, null);
  await assert.rejects(pool.transaction(({ models }) => models()), { code: 'MODEL_CATALOG_TIMEOUT' });
});
