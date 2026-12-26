import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import entry from '../packages/hana-math/index.js';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';
import { createProjectMainHandoff } from '../packages/hana-math/project/main-handoff.mjs';
import {
  TEAM_TOOL_NAMES,
  needsMainToolUpgrade,
  readProjectMainRecoveryReadiness,
  ensureProjectMainGoalTools,
  upgradeProjectMainTools,
} from '../packages/hana-math/project-main-session.mjs';
import { registerHorizonTools } from '../packages/hana-math/horizons/tools.mjs';
import { objectiveToolNames } from '../packages/hana-math/objective-tools.mjs';
import { NATIVE_WEB_TOOLS } from '../packages/hana-math/native-literature.mjs';

const APP = 'hana-math';
const PROJECT_ID = 'project-stuck-main';
const MODEL = { provider: 'fixture-provider', id: 'fixture-model' };
const CREATOR_CTX = { callToken: 'creator-tok', sessionPath: '/fixture/creator.jsonl', sessionId: 'creator-s1' };

function defer() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function waitFor(predicate, label = 'condition', timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/**
 * Integrated harness wiring REAL createMainControlService + REAL createProjectMainHandoff
 * + REAL createMainDelivery with controllable Host session states (streaming, hung send,
 * abort, archive, worker settlement, and restart).
 */
async function createStuckMainHarness(t, opts = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-stuck-main-')));

  let sessionSeq = 1;
  const makeMain = (seq) => ({
    privatePool: true,
    state: 'ready',
    identityConfirmed: true,
    sessionId: `main-s${seq}`,
    sessionPath: `/fixture/main-s${seq}.jsonl`,
    agentId: 'hana-math-main',
    cwd: `/fixture/${PROJECT_ID}/main`,
    kind: `math-project:${PROJECT_ID}:main`,
    namespace: 'home',
    visibility: 'public',
    ownerPluginId: APP,
    role: 'main',
    phase: 'ready',
    model: { ...MODEL },
    sessionModel: { ...MODEL },
  });

  const sessions = new Map();
  const initialMain = makeMain(sessionSeq);
  sessions.set(initialMain.sessionId, {
    ...initialMain,
    path: initialMain.sessionPath,
    lifecycle: 'active',
    isStreaming: false,
    isCompacting: false,
    pendingMessageCount: 0,
  });

  const calls = { sends: [], aborts: [], archives: [], creates: [], schedules: [], unschedules: [] };
  const schedules = new Map();
  const workers = new Map(); // runId -> status
  const behavior = {
    sendHandler: null, // ({ sessionId, text }) => Promise<receipt>
    contextHandler: null, // (sessionId, row) => context | throw
    abortHandler: null, // (sessionId, row) => receipt | throw
    archiveHandler: null, // (sessionId, row) => receipt | throw
    stopWorkersResult: { requested: true, cleanupPending: false },
    ...opts,
  };

  const sdk = {
    dataDir,
    models: { async listAvailable() { return { ok: true, models: [{ ...MODEL }] }; } },
    bus: {
      async subscribe(_fn, _options) {
        return Object.assign(() => {}, { ready: Promise.resolve() });
      },
    },
    tasks: {
      async registerHandler() { return Object.assign(() => {}, { ready: Promise.resolve() }); },
      async schedule(req) {
        const scheduleId = `sched-${calls.schedules.length + 1}`;
        const row = { ...req, intervalMs: req.intervalMs ?? null, scheduleId, pluginId: APP, enabled: true };
        calls.schedules.push(row);
        schedules.set(scheduleId, row);
        return structuredClone(row);
      },
      async unschedule(id) {
        calls.unschedules.push(id);
        schedules.delete(id);
        return { ok: true };
      },
      async getSchedule(id) { return structuredClone(schedules.get(id) ?? null); },
    },
    sessions: {
      async get({ sessionId }) {
        const row = sessions.get(sessionId);
        if (!row) return { session: null };
        return {
          session: {
            sessionId: row.sessionId,
            path: row.path,
            agentId: row.agentId,
            cwd: row.cwd,
            namespace: row.namespace,
            ownerPluginId: row.ownerPluginId,
            visibility: row.visibility,
            modelId: MODEL.id,
            modelProvider: MODEL.provider,
          },
        };
      },
      async list({ agentId }) {
        return {
          sessions: [...sessions.values()]
            .filter((r) => !agentId || r.agentId === agentId)
            .map((r) => ({
              sessionId: r.sessionId,
              path: r.path,
              agentId: r.agentId,
              cwd: r.cwd,
              kind: r.kind,
              lifecycle: r.lifecycle,
              ownerPluginId: r.ownerPluginId,
              visibility: r.visibility,
              modelId: MODEL.id,
              modelProvider: MODEL.provider,
            })),
        };
      },
      async context({ sessionId }) {
        const row = sessions.get(sessionId);
        if (behavior.contextHandler) return behavior.contextHandler(sessionId, row);
        if (!row) throw Object.assign(new Error('not found'), { code: 'SESSION_NOT_FOUND' });
        return {
          sessionId: row.sessionId,
          model: { ...MODEL },
          isStreaming: row.isStreaming,
          isCompacting: row.isCompacting,
          pendingMessageCount: row.pendingMessageCount,
        };
      },
      async abort({ sessionId, reason }) {
        calls.aborts.push({ sessionId, reason });
        const row = sessions.get(sessionId);
        if (behavior.abortHandler) return behavior.abortHandler(sessionId, row);
        if (row) {
          row.isStreaming = false;
          row.isCompacting = false;
          row.pendingMessageCount = 0;
        }
        return { ok: true, aborted: true, sessionId };
      },
      async archive({ sessionId }) {
        calls.archives.push(sessionId);
        const row = sessions.get(sessionId);
        if (behavior.archiveHandler) return behavior.archiveHandler(sessionId, row);
        if (row) row.lifecycle = 'archived';
        return { ok: true, sessionId };
      },
      async send(input) {
        calls.sends.push(structuredClone(input));
        if (behavior.sendHandler) return behavior.sendHandler(input);
        const row = sessions.get(input.sessionId);
        return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
      },
    },
  };

  let projectMeta = {
    projectId: PROJECT_ID,
    title: 'Stuck Main Test Project',
    state: 'ready',
    revision: 1,
    taskCreation: 'confirmed',
    taskSettlement: 'confirmed',
    main: structuredClone(initialMain),
    researchers: [],
  };

  let p;
  let projects;
  let goals;
  let handoff;

  async function open() {
    p = {
      meta: structuredClone(projectMeta),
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
    projects = new Map([[PROJECT_ID, p]]);

    handoff = createProjectMainHandoff({
      sdk,
      store: {},
      profiles: {},
      pool: { async roster() { return { revision: 1, capacity: 4, remaining: 4, researchers: [] }; } },
      research: {
        list: () => [],
        async prepareProjectHistory() { return true; },
        async projectWorkerStatus(_projectId, runId) {
          const row = workers.get(runId);
          return row ? structuredClone(row) : { runId, state: 'missing' };
        },
      },
      createMainSession: async (_sdk, { onState }) => {
        const next = makeMain(++sessionSeq);
        calls.creates.push(next.sessionId);
        sessions.set(next.sessionId, {
          ...next,
          path: next.sessionPath,
          lifecycle: 'active',
          isStreaming: false,
          isCompacting: false,
          pendingMessageCount: 0,
        });
        await onState(next);
        return next;
      },
      bounded: (pr) => pr,
      projects,
      freshProjects: new WeakSet(),
      hasSetupAbortOwner: () => false,
      followConsent: { async rebind(_proj, _next, commit) { return commit({}); } },
      revokeWorkspaceGrant() {},
      get: (id) => {
        assert.equal(id, PROJECT_ID);
        return p;
      },
      live: () => {},
      ready: () => {},
      coreGate: () => {},
      location: () => `${PROJECT_ID}/project.json`,
      save: async (proj, patch, guard, recheck) => {
        guard?.();
        if (recheck) await recheck();
        if (patch) Object.assign(proj.meta, patch);
        proj.meta.revision = (proj.meta.revision ?? 0) + 1;
        projectMeta = structuredClone(proj.meta);
      },
      commitRecoveredSetup: async () => {},
      track: (_proj, job) => {
        p.jobs.add(job);
        job.finally(() => p.jobs.delete(job)).catch(() => {});
        return job;
      },
      control: async (_proj, fn) => {
        p.control = true;
        try { return await fn(); }
        finally { p.control = false; }
      },
      authorize: async () => 'creator',
      externalCaller: () => {},
      ensureProjectDetails: async () => {},
      taskReceipt: async () => {},
      jobStatus: () => null,
      historicalRunRefs: () => [],
      invalidateDashboardProjectAvailability: () => {},
      getGoals: () => goals,
    });

    goals = await createMainControlService(sdk, {
      authorize: async () => 'creator',
      getMainBinding: async () => structuredClone(p.meta.main),
      verifyCompletion: async () => { throw new Error('unused'); },
      stopWorkers: async () => {
        if (typeof behavior.stopWorkersResult === 'function') return behavior.stopWorkersResult();
        return behavior.stopWorkersResult;
      },
      inspectMainHandoff: (meta) => handoff.inspectMainHandoff(meta),
      checkRetiredMain: (input) => handoff.checkRetiredMain(input),
      acceptMainRebind: async ({ next }) => `Replacement kickoff for ${next.sessionId}`,
      recoveryReadiness: async () => ({ ready: true }),
      getResearchMode: () => 'default',
    });
  }

  await open();
  t.after(async () => {
    await goals?.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  return {
    sdk,
    sessions,
    calls,
    workers,
    behavior,
    get p() { return p; },
    get goals() { return goals; },
    get handoff() { return handoff; },
    async restart() {
      await goals.dispose();
      await open();
    },
    addWorker(workerId, runId, status) {
      workers.set(runId, {
        runId,
        projectId: PROJECT_ID,
        mode: 'project-worker',
        state: 'running',
        coordinatorActive: true,
        cleanupPending: false,
        runtimeCleanupPending: false,
        indeterminate: false,
        finalizing: false,
        coreTaskCreatePending: false,
        coreTaskSettlementPending: false,
        resourceBlocked: false,
        taskCreatePending: false,
        taskSettlementPending: false,
        schedulePending: false,
        recoveryUnsettled: false,
        pendingMutationCount: 0,
        unsettledMutation: false,
        submissions: [],
        ...status,
      });
      p.meta.researchers.push({
        workerId,
        runs: [runId],
        lastRun: runId,
        start: { state: 'started', runId },
        assignment: { state: 'assigned' },
      });
      projectMeta = structuredClone(p.meta);
    },
    setWorkerStatus(runId, patch) {
      Object.assign(workers.get(runId), patch);
    },
  };
}

test('Stuck Main #1: explicit newMain aborts streaming old Main with unknown send and switches without waiting for old Main', async (t) => {
  const h = await createStuckMainHarness(t);
  let failSend = true;
  h.behavior.sendHandler = async (input) => {
    if (failSend) throw Object.assign(new Error('send timed out'), { code: 'RPC_TIMEOUT' });
    const row = h.sessions.get(input.sessionId);
    return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
  };

  await h.goals.start({ projectId: PROJECT_ID, authorized: true }, CREATOR_CTX);
  await waitFor(async () => {
    const s = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
    return s.state === 'blocked' && s.send?.state === 'unknown' && !s.sendInFlight;
  }, 'first Main unknown send');

  // Old Main #1 is still streaming/hung and will never reply on its own.
  h.sessions.get('main-s1').isStreaming = true;
  failSend = false;

  const resumed = await h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.main.sessionId, 'main-s2');
  assert.equal(h.calls.aborts.length, 1);
  assert.equal(h.calls.aborts[0].sessionId, 'main-s1');

  await waitFor(async () => {
    const s = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
    return s.mainHandoff?.wakeState === 'accepted' && !s.sendInFlight;
  }, 'replacement Main wake accepted');

  // Never replayed the unknown send to main-s1; woke main-s2 exactly once.
  assert.equal(h.calls.sends.filter((s) => s.sessionId === 'main-s1').length, 1);
  assert.equal(h.calls.sends.filter((s) => s.sessionId === 'main-s2').length, 1);
  assert.match(h.calls.sends.find((s) => s.sessionId === 'main-s2').text, /Replacement kickoff for main-s2/);
});

test('Stuck Main #2: unresponsive old Main (context throws & abort fails) falls back to archive; fails closed if archive also cannot terminate', async (t) => {
  const h = await createStuckMainHarness(t);
  let failSend = true;
  h.behavior.sendHandler = async (input) => {
    if (failSend) throw Object.assign(new Error('send failed'), { code: 'RPC_TIMEOUT' });
    const row = h.sessions.get(input.sessionId);
    return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
  };

  await h.goals.start({ projectId: PROJECT_ID, authorized: true }, CREATOR_CTX);
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).state === 'blocked', 'blocked');

  // Old Main context is completely unresponsive and abort fails.
  h.behavior.contextHandler = async (sid, row) => {
    if (sid === 'main-s1') throw Object.assign(new Error('hung context'), { code: 'RPC_TIMEOUT' });
    return { sessionId: sid, model: { ...MODEL }, isStreaming: row.isStreaming, isCompacting: false, pendingMessageCount: 0 };
  };
  h.behavior.abortHandler = async (sid) => {
    if (sid === 'main-s1') throw Object.assign(new Error('abort failed'), { code: 'HOST_UNAVAILABLE' });
    return { ok: true, aborted: true };
  };

  // First negative control: archive ALSO fails to transition lifecycle -> must fail closed and NOT create main-s2.
  let archiveShouldFail = true;
  h.behavior.archiveHandler = async (sid, row) => {
    if (archiveShouldFail) throw Object.assign(new Error('archive denied'), { code: 'HOST_UNAVAILABLE' });
    row.lifecycle = 'archived';
    return { ok: true, sessionId: sid };
  };
  failSend = false;
  await assert.rejects(
    h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX),
    { code: 'MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED' },
  );
  assert.deepEqual(h.calls.creates, [], 'must not create replacement Main when old session termination is unconfirmed');

  // Once archive succeeds and confirms lifecycle === 'archived', newMain succeeds immediately.
  archiveShouldFail = false;
  const resumed = await h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.main.sessionId, 'main-s2');
  assert.ok(h.calls.archives.includes('main-s1'));
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).mainHandoff?.wakeState === 'accepted', 'main-s2 accepted');
});

test('Stuck Main #3: hung in-flight sendJob on old Main does not block newMain and late resolution never corrupts replacement Main', async (t) => {
  const h = await createStuckMainHarness(t);
  const hungSend = defer();
  h.behavior.sendHandler = async (input) => {
    if (input.sessionId === 'main-s1') return hungSend.promise;
    const row = h.sessions.get(input.sessionId);
    return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
  };

  await h.goals.start({ projectId: PROJECT_ID, authorized: true }, CREATOR_CTX);
  await waitFor(() => h.calls.sends.some((s) => s.sessionId === 'main-s1'), 'main-s1 send started');

  // main-s1's send is STILL hung (p.sendJob in-flight, m.send.state === 'pending') and session is streaming.
  h.sessions.get('main-s1').isStreaming = true;
  const before = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(before.sendInFlight, true);
  assert.equal(before.send.state, 'pending');

  // Explicit newMain pauses active Goal, aborts old Main, detaches stale sendJob, and immediately wakes main-s2.
  const resumed = await h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.main.sessionId, 'main-s2');
  await waitFor(async () => {
    const s = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
    return s.mainHandoff?.wakeState === 'accepted' && !s.sendInFlight;
  }, 'main-s2 wake settled while main-s1 send is still hung');

  const settledBeforeLate = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(settledBeforeLate.state, 'active');
  assert.equal(settledBeforeLate.send.state, 'accepted');
  assert.equal(settledBeforeLate.lateDelivery, null);

  // Now the hung send from retired main-s1 finally rejects late: must NEVER corrupt main-s2's Goal state!
  hungSend.reject(Object.assign(new Error('late timeout'), { code: 'RPC_TIMEOUT' }));
  await new Promise((r) => setTimeout(r, 30));

  const afterLate = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(afterLate.state, 'active');
  assert.equal(afterLate.main.sessionId, 'main-s2');
  assert.equal(afterLate.send.id, settledBeforeLate.send.id);
  assert.equal(afterLate.send.state, 'accepted');
  assert.equal(afterLate.lateDelivery, null);
});

test('Stuck Main #4: unknown handoffWake + unknown workerStop across restart unblocks cleanly on explicit newMain once workers settle', async (t) => {
  const h = await createStuckMainHarness(t);
  await h.goals.start({ projectId: PROJECT_ID, authorized: true }, CREATOR_CTX);
  await waitFor(async () => !(await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).sendInFlight, 'initial send settled');

  // Stop with unknown workerStop outcome.
  h.behavior.stopWorkersResult = () => { throw Object.assign(new Error('stop rpc failed'), { code: 'RPC_TIMEOUT' }); };
  const stopped = await h.goals.stop({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(stopped.workerStop.state, 'unknown');

  // First handoff to main-s2 gets an unknown wake delivery.
  let failS2 = true;
  h.behavior.sendHandler = async (input) => {
    if (input.sessionId === 'main-s2' && failS2) throw Object.assign(new Error('wake unknown'), { code: 'RPC_TIMEOUT' });
    const row = h.sessions.get(input.sessionId);
    return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
  };
  await h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX);
  await waitFor(async () => {
    const s = await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX);
    return s.state === 'blocked' && s.mainHandoff?.wakeState === 'unknown' && !s.sendInFlight;
  }, 'main-s2 unknown wake');

  // Restart service (deferred historical load) and switch to main-s3 via explicit newMain.
  failS2 = false;
  await h.restart();
  h.sessions.get('main-s2').isStreaming = true;

  const switched = await h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(switched.state, 'active');
  assert.equal(switched.main.sessionId, 'main-s3');
  assert.equal(switched.workerStop.state, 'not-requested');
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).mainHandoff?.wakeState === 'accepted', 'main-s3 accepted');
  assert.equal(h.calls.sends.filter((s) => s.sessionId === 'main-s2').length, 1, 'must never replay wake to main-s2');
  assert.equal(h.calls.sends.filter((s) => s.sessionId === 'main-s3').length, 1);
});

test('Stuck Main #5: unsettled Worker still blocks newMain on unsettled Main until Worker finishes settling', async (t) => {
  const h = await createStuckMainHarness(t);
  let failSend = true;
  h.behavior.sendHandler = async (input) => {
    if (failSend) throw Object.assign(new Error('send lost'), { code: 'RPC_TIMEOUT' });
    const row = h.sessions.get(input.sessionId);
    return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
  };

  await h.goals.start({ projectId: PROJECT_ID, authorized: true }, CREATOR_CTX);
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).state === 'blocked', 'blocked');

  h.addWorker('w1', 'run-active-1', { state: 'running', coordinatorActive: true });
  failSend = false;

  // Worker is still running -> newMain MUST reject with PROJECT_WORKER_UNSETTLED before creating main-s2.
  await assert.rejects(
    h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX),
    { code: 'PROJECT_WORKER_UNSETTLED' },
  );
  assert.deepEqual(h.calls.creates, []);

  // Once Worker settles, newMain succeeds immediately.
  h.setWorkerStatus('run-active-1', { state: 'stopped', coordinatorActive: false });
  const resumed = await h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(resumed.state, 'active');
  assert.equal(resumed.main.sessionId, 'main-s2');
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).mainHandoff?.wakeState === 'accepted', 'main-s2 accepted');
});

test('Stuck Main #6: crash after committing retiredUnsettled handoff finishes cleanly on plain resume after restart without creating a third Main', async (t) => {
  const h = await createStuckMainHarness(t);
  let failSend = true;
  h.behavior.sendHandler = async (input) => {
    if (failSend) throw Object.assign(new Error('send lost'), { code: 'RPC_TIMEOUT' });
    const row = h.sessions.get(input.sessionId);
    return { accepted: true, sessionId: row.sessionId, sessionPath: row.path };
  };

  await h.goals.start({ projectId: PROJECT_ID, authorized: true }, CREATOR_CTX);
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).state === 'blocked', 'blocked');

  // Simulate transient failure during goals.resume right after ProjectService commits main-s2.
  const origSubscribe = h.sdk.bus.subscribe;
  h.sdk.bus.subscribe = async () => { throw Object.assign(new Error('bus interrupted'), { code: 'HOST_SUBSCRIBE_FAILED' }); };
  failSend = false;
  await assert.rejects(
    h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX),
    { code: 'HOST_SUBSCRIBE_FAILED' },
  );
  assert.equal(h.p.meta.main.sessionId, 'main-s2');
  assert.ok(h.p.meta.mainHandoff?.retiredUnsettled);

  // Restart with deferred historical work; duplicate newMain refuses, plain resume finishes the committed handoff.
  h.sdk.bus.subscribe = origSubscribe;
  await h.restart();
  await assert.rejects(
    h.handoff.resumeWithNewMain({ projectId: PROJECT_ID }, CREATOR_CTX),
    { code: 'PROJECT_MAIN_HANDOFF_PENDING' },
  );
  const finished = await h.goals.resume({ projectId: PROJECT_ID }, CREATOR_CTX);
  assert.equal(finished.state, 'active');
  assert.equal(finished.main.sessionId, 'main-s2');
  assert.deepEqual(h.calls.creates, ['main-s2'], 'must reuse committed main-s2 instead of creating a third Main');
  await waitFor(async () => (await h.goals.status({ projectId: PROJECT_ID }, CREATOR_CTX)).mainHandoff?.wakeState === 'accepted', 'main-s2 accepted');
});

test('Dialogue removal #6: math_horizons_dialogue and math_horizons_contact are removed from TEAM_TOOL_NAMES, Horizons, and App entry, while legacy Main bindings upgrade seamlessly', async (t) => {
  // 1) TEAM_TOOL_NAMES excludes both removed tools.
  assert.equal(TEAM_TOOL_NAMES.includes('math_horizons_dialogue'), false);
  assert.equal(TEAM_TOOL_NAMES.includes('math_horizons_contact'), false);
  assert.deepEqual(TEAM_TOOL_NAMES, [...NATIVE_WEB_TOOLS, ...objectiveToolNames('main')]);

  // 2) registerHorizonTools registers only the 5 core Horizons tools.
  const registeredHorizonTools = [];
  await registerHorizonTools({
    tools: { async register(def) { registeredHorizonTools.push(def.name); } },
  }, { archive: {}, pool: {} });
  assert.deepEqual(registeredHorizonTools, [
    'math_horizons',
    'math_horizons_write',
    'math_horizons_curate',
    'math_horizons_sources',
    'math_horizons_handoff',
  ]);

  // 3) Full App entry (index.js) registers zero removed dialogue/contact tools.
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-entry-tools-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const entryTools = new Set();
  const reg = () => Object.assign(() => {}, { ready: Promise.resolve() });
  await entry.apply({
    dataDir,
    models: { async listAvailable() { return { models: [] }; } },
    hooks: { on: async () => reg(), onDecision: async () => reg() },
    media: {},
    providers: {},
    tasks: { registerHandler: async () => reg() },
    bus: { request: async () => ({}), subscribe: async () => reg() },
    storage: { global: { async get(_k, fb) { return fb; }, async set() {} }, agent: () => ({ async get(_k, fb) { return fb; }, async set() {} }) },
    tools: { async register(def) { entryTools.add(def.name); return reg(); } },
    routes: { async register(fn) { fn({ get() {}, post() {} }); return reg(); } },
    documents: {},
    launchArgs: { async get() { return false; } },
    logger: { info() {}, warn() {}, error() {} },
  });
  assert.equal(entryTools.has('math_horizons_dialogue'), false);
  assert.equal(entryTools.has('math_horizons_contact'), false);
  assert.equal(entryTools.has('math_horizons'), true);
  assert.equal(entryTools.has('math_horizons_handoff'), true);

  // 4) Existing v2.0.4..2.0.18 Main bindings (with saved math_horizons_dialogue) upgrade seamlessly in-place.
  const appTools = objectiveToolNames('main');
  const resolved16 = [...NATIVE_WEB_TOOLS, ...appTools.map((_, i) => `opaque-${i}`)];
  const retiredAlias = 'opaque-retired-dialogue';
  const unified = [...NATIVE_WEB_TOOLS, 'objective', 'team', 'goal', 'project_notes', 'objective_notes', 'objective_memory',
    'fact_search', 'fact_get', 'fact_graph', 'fact_prune', 'fact_revoke', 'math_material_read', 'math_reference_read', 'search_arxiv_theorems'];
  const previous = unified.map(name => resolved16[TEAM_TOOL_NAMES.indexOf(name)] ?? `old-${name}`);

  for (const hostDropped of [false, true]) {
    let liveTools = hostDropped ? [...previous] : [...previous, retiredAlias];
    const setCalls = [];
    const identity = {
      sessionId: 'legacy-main-s1',
      path: '/fixture/legacy-main-s1.jsonl',
      agentId: 'hana-math-main',
      cwd: '/fixture/p1/main',
      namespace: 'home',
      ownerPluginId: APP,
      visibility: 'public',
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
        requested: [...unified, 'math_horizons_dialogue'],
        resolved: [...previous, retiredAlias],
        effective: 'current',
        pendingToolNames: null,
      },
    };
    assert.equal(needsMainToolUpgrade(binding), true);

    const mockSdk = {
      models: { async listAvailable() { return { ok: true, models: [{ ...MODEL }] }; } },
      tools: {
        async list() {
          return appTools.map((name) => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
        },
      },
      sessions: {
        async get() { return { session: { ...identity, modelId: MODEL.id, modelProvider: MODEL.provider } }; },
        async list() { return { sessions: [{ ...identity, kind: binding.kind, lifecycle: 'active', modelId: MODEL.id, modelProvider: MODEL.provider }] }; },
        async context() { return { sessionId: identity.sessionId, model: { ...MODEL }, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
        async getToolSelection() { return { sessionId: identity.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null }; },
        async setActiveTools(req) {
          setCalls.push(req);
          assert.deepEqual(req.toolNames, [...unified.filter(name => TEAM_TOOL_NAMES.includes(name)),
            ...TEAM_TOOL_NAMES.filter(name => !unified.includes(name))]);
          liveTools = [...resolved16];
          return { sessionId: identity.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
        },
      },
    };
    const profiles = {
      async getRoleModel() { return { role: 'main', agentId: identity.agentId, model: { ...MODEL }, source: 'saved-role', instanceState: 'active' }; },
      async getRoleToolStatus() { return { role: 'main', agentId: identity.agentId, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
    };

    // Readonly recovery & ensure accept the legacy binding before upgrade.
    assert.equal((await readProjectMainRecoveryReadiness(mockSdk, { profiles, binding })).ready, true);
    assert.equal((await ensureProjectMainGoalTools(mockSdk, { profiles, binding })).state, 'ready');

    // In-place upgrade replaces the saved selection with the 16-tool TEAM_TOOL_NAMES.
    const { selection } = await upgradeProjectMainTools(mockSdk, { profiles, binding, guard() {} });
    assert.equal(setCalls.length, 1);
    assert.deepEqual(selection.requested, [...TEAM_TOOL_NAMES]);
    assert.deepEqual(selection.resolved, resolved16);
    assert.equal(needsMainToolUpgrade({ ...binding, toolSelection: selection }), false);
  }
});
