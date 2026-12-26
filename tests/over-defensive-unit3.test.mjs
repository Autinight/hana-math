import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isCoreMutation, mathematicalUnsettled } from '../packages/hana-math/project/primitives.mjs';
import { createProjectCoreQueue } from '../packages/hana-math/project/core-queue.mjs';
import { createProjectCoreAccess } from '../packages/hana-math/project-core-access.mjs';
import { createProjectStore } from '../packages/hana-math/project/store.mjs';
import { createProjectWorkerControl } from '../packages/hana-math/project/worker-control.mjs';
import { createMainDelivery } from '../packages/hana-math/main-delivery.mjs';
import { createTerminalReadFence, terminalWriteState } from '../packages/hana-math/terminal-dashboard-read.mjs';
import { createManagedReadOwner, managedDashboardReadOwnerFor } from '../packages/hana-math/runtime/managed-read-owner.mjs';
import { createWorkspaceSnapshotArchive } from '../packages/hana-math/workspace-snapshot-archive.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createRunMonitor } from '../packages/hana-math/research/run-monitor.mjs';
import { createResearchRunStore } from '../packages/hana-math/research/run-store.mjs';

test('U3 #1: isCoreMutation distinguishes read-only graph/preview ops from true mutations and clears transient coreBlocked', async () => {
  assert.equal(isCoreMutation('objective_fact_graph', { action: 'map' }), false);
  assert.equal(isCoreMutation('objective_fact_graph', { action: 'dependencies' }), false);
  assert.equal(isCoreMutation('objective_fact_graph', { action: 'frontier' }), false);
  assert.equal(isCoreMutation('objective_fact_graph', { action: 'switch_proof' }), true);
  assert.equal(isCoreMutation('objective_fact_prune', { action: 'preview' }), false);
  assert.equal(isCoreMutation('objective_fact_prune', { action: 'search' }), false);
  assert.equal(isCoreMutation('objective_fact_prune', { action: 'prune' }), true);
  assert.equal(isCoreMutation('objective_fact_revoke', { action: 'preview' }), false);
  assert.equal(isCoreMutation('objective_fact_revoke', { action: 'revoke' }), true);
  assert.equal(isCoreMutation('seed_mount_closure', {}), true);
  assert.equal(isCoreMutation('seed_invalidate', {}), true);
  assert.equal(isCoreMutation('fact_get', {}), false);

  assert.equal(mathematicalUnsettled({ operation: 'objective_fact_graph', mutatesCore: false, outcome: { state: 'pending' } }), false);
  assert.equal(mathematicalUnsettled({ operation: 'objective_fact_graph', mutatesCore: true, outcome: { state: 'pending' } }), true);

  // Verify core-queue does NOT set workspaceCoreWrites or mathematicalFences for read-only objective_fact_graph(map),
  // and clears transient p.coreBlocked on next successful Core write.
  const writes = new Map();
  let nextTask = 1;
  const tasks = new Map();
  const sdk = {
    dataDir: '/fixture/data',
    tasks: {
      async create(input) {
        const taskId = `task-${nextTask++}`;
        const row = {
          taskId, ok: true, pluginId: 'hana-math', scope: 'app', delivery: 'none',
          parentSessionId: null, parentSessionPath: null, status: 'running',
          parentTaskId: null, handlerKey: null, retryable: false,
          metadata: { ...input.metadata, externalId: input.externalId },
        };
        tasks.set(taskId, row);
        return row;
      },
      async get(id) { return tasks.get(id); },
      async complete(id, result) {
        const row = { ...tasks.get(id), status: 'completed', result };
        tasks.set(id, row);
        return row;
      },
      async fail(id, result) {
        const row = { ...tasks.get(id), status: 'failed', result };
        tasks.set(id, row);
        return row;
      },
    },
  };
  const p = {
    meta: { projectId: 'project-u3-core', state: 'ready', main: { state: 'ready', identityConfirmed: true, agentId: 'a-main' } },
    coreWrites: Promise.resolve(),
    records: new Map(),
    mathematicalFences: new Set(),
    core: null,
    coreQueue: [],
    coreWaiting: new Set(),
    coreDraining: false,
    coreBusy: false,
    coreBlocked: false,
    coreLoadCorrupt: false,
    persistenceFailed: false,
    jobs: new Set(),
  };
  const coreQueue = createProjectCoreQueue({
    sdk,
    store: { async write(k, v) { writes.set(k, v); } },
    createCore: () => ({
      async call() { return { ok: true, nodes: [], edges: [] }; },
      async dispose() { return { ok: true, confirmed: true, cleanupPending: false }; },
    }),
    coreQueueWaitMs: 5000,
    projects: new Map([[p.meta.projectId, p]]),
    get: () => p,
    location: (_proj, name) => `${p.meta.projectId}/${name}`,
    live: () => {},
    ready: () => {},
    coreGate: () => {},
    track: (_proj, job) => job,
    targetExclusive: (_proj, fn) => fn(),
    authorize: async () => 'main',
    paperCreatorGuard: () => () => {},
    isClosing: () => false,
  });

  // Simulate prior transient write failure setting coreBlocked (without load corruption).
  p.coreBlocked = true;
  const ctx = { callToken: 'tok', sessionPath: '/main.jsonl' };
  await coreQueue.queueCore(p, 'objective_fact_graph', { action: 'map' }, ctx, false);
  assert.equal(coreQueue.workspaceCoreWrites.has(p), false, 'read-only objective_fact_graph(map) must not record workspaceCoreWrites');
  assert.equal(p.mathematicalFences.size, 0, 'read-only objective_fact_graph(map) must not add mathematicalFences');
  assert.equal(p.coreBlocked, false, 'clean Core write must clear transient coreBlocked');
});

test('U3 #2: project store loadProjectDetails ignores stray non-JSON files in core/ without bricking coreBlocked', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u3-store-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createContextStore(dataDir);
  const pid = 'project-u3-stray';
  await store.mkdir(`research/projects/${pid}/core`);
  await store.mkdir(`context/projects/${pid}/main`);
  await store.write(`research/projects/${pid}/project.json`, JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId: pid, revision: 1, title: 'T', state: 'ready',
    main: {
      privatePool: true, state: 'ready', identityConfirmed: true,
      namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math',
      cwd: store.absolute(`context/projects/${pid}/main`),
      kind: `math-project:${pid}:main`, sessionId: 's1', agentId: 'a1',
    },
    researchers: [],
  }), true);
  // Stray non-JSON file in core/ should NOT brick the project.
  await fs.writeFile(path.join(dataDir, `research/projects/${pid}/core/notes.txt`), 'stray');
  const record = { operationId: 'op-1', projectId: pid, author: 'a1', role: 'main', revision: 1 };
  await store.write(`research/projects/${pid}/core/op-1.json`, JSON.stringify(record), true);
  const ps = createProjectStore({
    store,
    dataDir,
    lineages: { async reconcile() {} },
  });
  await ps.loadAll();
  const loaded = ps.get(pid);
  assert.equal(loaded.records.size, 0);
  await ps.ensureProjectDetails(loaded);
  assert.deepEqual(loaded.records.get(record.operationId), record);
  assert.equal(loaded.coreBlocked, false);
});

test('U3 #3: project-core-access releases the slot on explicit denial and holds it after lost task creation receipts', async () => {
  let createCalls = 0;
  const tasks = new Map();
  const sdk = {
    tasks: {
      async create(input) {
        createCalls++;
        if (createCalls === 1) throw Object.assign(new Error('task creation denied before execution'), { code: 'APP_CAPABILITY_DENIED' });
        const taskId = `task-${createCalls}`;
        const row = {
          taskId, ok: true, pluginId: 'hana-math', scope: 'app', delivery: 'none',
          parentSessionId: null, parentSessionPath: null, status: 'running',
          parentTaskId: null, handlerKey: null, retryable: false,
          metadata: { ...input.metadata, externalId: input.externalId },
        };
        tasks.set(taskId, row);
        return row;
      },
      async get(id) { return tasks.get(id); },
      async complete(id, result) { const row = { ...tasks.get(id), status: 'completed', result }; tasks.set(id, row); return row; },
      async fail(id, result) { const row = { ...tasks.get(id), status: 'failed', result }; tasks.set(id, row); return row; },
    },
  };
  const access = createProjectCoreAccess(sdk, {
    projectId: 'project-u3-access',
    author: 'a-main',
    createCore: () => ({
      async call() { return { facts: [], page: { hasMore: false, nextCursor: null, asOf: 'a'.repeat(64) } }; },
      async dispose() { return { ok: true, confirmed: true, cleanupPending: false }; },
    }),
    onState: async () => true,
  });

  await assert.rejects(access.call('fact_search', { query: 'x' }), { code: 'APP_CAPABILITY_DENIED' });
  const afterFail = access.snapshot();
  assert.equal(afterFail.busy, false, 'active slot must be released after rejected tasks.create');
  assert.equal(afterFail.ownershipBlocked, false, 'ownershipBlocked must be false when tasks.create rejected cleanly');

  const ok = await access.call('fact_search', { query: 'x' });
  assert.deepEqual(ok.facts, []);

  // Timeout on tasks.create must stay 'unconfirmed' / ownershipBlocked (not release slot!).
  sdk.tasks.create = async () => { throw Object.assign(new Error('rpc timeout'), { code: 'RPC_TIMEOUT' }); };
  await assert.rejects(access.call('fact_search', { query: 'y' }));
  assert.equal(access.snapshot().ownershipBlocked, true, 'RPC_TIMEOUT on tasks.create must stay ownershipBlocked');
  await assert.rejects(access.dispose(), { code: 'PROJECT_CORE_CLEANUP_FAILED' });
});

test('U3 #4: worker-control status() flushes save(p) to self-heal transient persistenceFailed', async () => {
  const p = {
    meta: { projectId: 'project-u3-persist', state: 'ready', researchers: [] },
    persistenceFailed: true,
    control: false,
  };
  let saveCalls = 0;
  const wc = createProjectWorkerControl({
    sdk: {},
    research: {},
    bounded: pr => pr,
    projects: new Map([[p.meta.projectId, p]]),
    freshProjects: new WeakSet(),
    get: () => p,
    live: () => {},
    ready: () => {},
    openForBusiness: () => {},
    isDisposeComplete: () => false,
    save: async (proj) => { saveCalls++; proj.persistenceFailed = false; },
    view: (proj) => ({ projectId: proj.meta.projectId, persistenceFailed: proj.persistenceFailed }),
    authorize: async () => 'creator',
    boundMain: async () => p,
  });
  const res = await wc.status(p.meta.projectId, { callToken: 't', sessionPath: '/c' });
  assert.equal(saveCalls, 1);
  assert.equal(res.persistenceFailed, false);
});

test('U3 #5 & #7: main-delivery tolerates transient RPC errors before blocking and only latches idleKey on accepted send', async () => {
  let checkBindingAttempts = 0;
  let sendReceipt = { accepted: false, sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl' };
  let blockedErrors = [];
  const p = {
    meta: {
      projectId: 'project-u3-deliv', goalId: 'g1', generation: 1, state: 'active',
      main: { sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl', identityConfirmed: true },
      due: { control: null, audit: null },
      send: null,
      handoffWake: { state: 'settled' },
      workerStop: { state: 'not-requested' },
      pendingResults: [],
    },
    setupPending: false,
    wake: null,
    startupPrefix: null,
    checkIdle: true,
    idleKey: null,
    pendingEvents: [],
    sendJob: null,
  };
  const delivery = createMainDelivery({
    sdk: {
      sessions: {
        async send() { return sendReceipt; },
        async context({ sessionId }) { return { sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }; },
      },
    },
    store: { async readJson() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, async write() {} },
    now: () => 1000,
    active: (proj) => proj.meta.state === 'active',
    save: async () => {},
    bounded: pr => pr,
    track: (_proj, job) => job,
    block: (proj, err) => { proj.meta.state = 'blocked'; blockedErrors.push(err); },
    check: (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); },
    checkBinding: async () => {
      checkBindingAttempts++;
      if (checkBindingAttempts <= 2) throw Object.assign(new Error('MAIN_CONTROL_TIMEOUT'), { code: 'MAIN_CONTROL_TIMEOUT' });
      return p.meta.main;
    },
    verifyRecipient: async () => true,
    collectDue: () => {},
    arm: async () => {},
    currentMode: () => 'default',
    recoveryReadiness: async () => ({ ready: true }),
    workerStopSettled: () => true,
    refreshDashboardTerminal: () => {},
    teamStatus: async () => ({ researchers: [{ romanName: 'Iris', status: 'available' }], inFlight: 0 }),
  });

  // 1) Two transient MAIN_CONTROL_TIMEOUTs must NOT block the Goal.
  p.checkIdle = true;
  delivery.kick(p);
  await p.sendJob;
  assert.equal(p.meta.state, 'active');
  assert.equal(blockedErrors.length, 0);

  p.checkIdle = true;
  delivery.kick(p);
  await p.sendJob;
  assert.equal(p.meta.state, 'active');
  assert.equal(blockedErrors.length, 0);

  // 2) Third call reaches sendToMain which returns rejected -> idleKey MUST stay null (not latched!).
  p.checkIdle = true;
  delivery.kick(p);
  await p.sendJob;
  assert.equal(p.meta.send.state, 'rejected');
  assert.equal(p.idleKey, null, 'rejected send must not latch p.idleKey');

  // 3) Next call accepted -> idleKey IS latched!
  sendReceipt = { accepted: true, sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl' };
  p.checkIdle = true;
  delivery.kick(p);
  await p.sendJob;
  assert.equal(p.meta.send.state, 'accepted');
  assert.notEqual(p.idleKey, null, 'accepted send must latch p.idleKey');

  // 4) MAIN_CONTROL_TIMEOUT AFTER send invoked on wake must block immediately and NEVER resend a duplicate wake!
  let sendAttempts = 0;
  const pWake = {
    meta: {
      projectId: 'project-u3-wake', goalId: 'g1', generation: 1, state: 'active',
      main: { sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl', identityConfirmed: true },
      due: { control: null, audit: null }, send: null, handoffWake: { state: 'settled' },
      workerStop: { state: 'not-requested' }, pendingResults: [],
    },
    setupPending: false, wake: 'handedOver', startupPrefix: 'Resume.', checkIdle: false, pendingEvents: [], sendJob: null,
  };
  let wakeBlocked = null;
  const wakeDelivery = createMainDelivery({
    sdk: { sessions: { async send() { sendAttempts++; return new Promise(() => {}); } } },
    store: { async readJson() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, async write() {} },
    now: () => 1000,
    active: (proj) => proj.meta.state === 'active',
    save: async () => {},
    bounded: (pr) => {
      // Simulate timeout only on the never-resolving raw send promise, not finish().
      return Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'MAIN_CONTROL_TIMEOUT' })), 15))]);
    },
    track: (_proj, job) => job,
    block: (proj, err) => { proj.meta.state = 'blocked'; wakeBlocked = err; },
    check: (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); },
    checkBinding: async () => pWake.meta.main,
    verifyRecipient: async () => true,
    collectDue: () => {},
    arm: async () => {},
    currentMode: () => 'default',
    recoveryReadiness: async () => ({ ready: true }),
    workerStopSettled: () => true,
    refreshDashboardTerminal: () => {},
  });
  wakeDelivery.kick(pWake);
  await pWake.sendJob;
  assert.equal(sendAttempts, 1, 'timed-out wake send must NOT be re-sent');
  assert.equal(pWake.meta.state, 'blocked');
  assert.equal(wakeBlocked?.code, 'MAIN_CONTROL_TIMEOUT');

  // 5) confirm() returning false shifts stale pendingEvents[0] cleanly without spinning, and next event delivers!
  let confirmCalls = 0;
  let deliveredTexts = [];
  const pSpin = {
    meta: {
      projectId: 'project-u3-spin', goalId: 'g1', generation: 1, state: 'active',
      main: { sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl', identityConfirmed: true },
      due: { control: null, audit: null }, send: null, handoffWake: { state: 'settled' },
      workerStop: { state: 'not-requested' }, pendingResults: [],
    },
    setupPending: false, wake: null, startupPrefix: null, checkIdle: false,
    pendingEvents: [
      { generation: 1, event: { text: 'stale roster' }, confirm: async () => { confirmCalls++; return false; } },
      { generation: 1, event: { text: 'fresh update' }, confirm: async () => { confirmCalls++; return true; } },
    ],
    sendJob: null,
  };
  const spinDelivery = createMainDelivery({
    sdk: { sessions: { async send({ text }) { deliveredTexts.push(text); return { accepted: true, sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl' }; } } },
    store: { async readJson() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, async write() {} },
    now: () => 1000,
    active: (proj) => proj.meta.state === 'active',
    save: async () => {},
    bounded: pr => pr,
    track: (_proj, job) => job,
    block: (proj) => { proj.meta.state = 'blocked'; },
    check: (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); },
    checkBinding: async () => pSpin.meta.main,
    verifyRecipient: async () => true,
    collectDue: () => {},
    arm: async () => {},
    currentMode: () => 'default',
    recoveryReadiness: async () => ({ ready: true }),
    workerStopSettled: () => true,
    refreshDashboardTerminal: () => {},
  });
  spinDelivery.kick(pSpin);
  while (pSpin.sendJob) await pSpin.sendJob;
  assert.equal(pSpin.pendingEvents.length, 0, 'stale confirm=false event must be shifted, not spun infinitely');
  assert.deepEqual(deliveredTexts, ['fresh update']);
  assert.equal(confirmCalls, 3, '1 stale confirm + 2 fresh confirms (pre- and post-save)');

  // 6) finish('unknown') timing out AFTER sending.invoked must block immediately without resending wake!
  let saveCalls = 0;
  let dupSendAttempts = 0;
  const pFinishHang = {
    meta: {
      projectId: 'project-u3-fhang', goalId: 'g1', generation: 1, state: 'active',
      main: { sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl', identityConfirmed: true },
      due: { control: null, audit: null }, send: null, handoffWake: { state: 'settled' },
      workerStop: { state: 'not-requested' }, pendingResults: [],
    },
    setupPending: false, wake: 'handedOver', startupPrefix: 'Resume.', checkIdle: false, pendingEvents: [], sendJob: null,
  };
  const fhangDelivery = createMainDelivery({
    sdk: { sessions: { async send() { dupSendAttempts++; return new Promise(() => {}); } } },
    store: { async readJson() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, async write() {} },
    now: () => 1000,
    active: (proj) => proj.meta.state === 'active',
    save: async () => { saveCalls++; if (saveCalls >= 2) return new Promise(() => {}); },
    bounded: (pr) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'MAIN_CONTROL_TIMEOUT' })), 15))]),
    track: (_proj, job) => job,
    block: (proj) => { proj.meta.state = 'blocked'; },
    check: (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); },
    checkBinding: async () => pFinishHang.meta.main,
    verifyRecipient: async () => true,
    collectDue: () => {},
    arm: async () => {},
    currentMode: () => 'default',
    recoveryReadiness: async () => ({ ready: true }),
    workerStopSettled: () => true,
    refreshDashboardTerminal: () => {},
  });
  fhangDelivery.kick(pFinishHang);
  await pFinishHang.sendJob;
  await new Promise(r => setTimeout(r, 80));
  assert.equal(dupSendAttempts, 1, 'finish(unknown) timeout after sending.invoked must NEVER resend wake');
  assert.equal(pFinishHang.meta.state, 'blocked');

  // 7) Transient error on second confirm() re-queues changedMode signal so backoff retry delivers it cleanly!
  let sigConfirm = 0;
  const sigSent = [];
  const pSig = {
    meta: {
      projectId: 'project-u3-sig', goalId: 'g1', generation: 1, state: 'active',
      main: { sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl', identityConfirmed: true },
      due: { control: null, audit: null }, send: null, handoffWake: { state: 'settled' },
      workerStop: { state: 'not-requested' }, pendingResults: [],
    },
    setupPending: false, wake: null, startupPrefix: null, checkIdle: false,
    pendingEvents: [{ generation: 1, change: 'changedMode' }],
    sendJob: null,
  };
  const sigDelivery = createMainDelivery({
    sdk: { sessions: { async send({ text }) { sigSent.push(text); return { accepted: true, sessionId: 'main-s1', sessionPath: '/fixture/main.jsonl' }; } } },
    store: { async readJson() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, async write() {} },
    now: () => 1000,
    active: (proj) => proj.meta.state === 'active',
    save: async () => {},
    bounded: pr => pr,
    track: (_proj, job) => job,
    block: (proj) => { proj.meta.state = 'blocked'; },
    check: (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); },
    checkBinding: async () => pSig.meta.main,
    verifyRecipient: async () => {
      sigConfirm++;
      if (sigConfirm === 2) throw Object.assign(new Error('rpc hiccup on 2nd confirm'), { code: 'RPC_TIMEOUT' });
      return true;
    },
    collectDue: () => {},
    arm: async () => {},
    currentMode: () => 'default',
    recoveryReadiness: async () => ({ ready: true }),
    workerStopSettled: () => true,
    refreshDashboardTerminal: () => {},
  });
  sigDelivery.kick(pSig);
  await pSig.sendJob;
  assert.equal(pSig.pendingEvents.length, 1, 'changedMode signal must be re-queued on 2nd-confirm transient RPC error');
  await new Promise(r => setTimeout(r, 80));
  while (pSig.sendJob) await pSig.sendJob;
  assert.equal(sigSent.length, 1, 're-queued changedMode signal must be delivered on retry');
});

test('U3 #9a: createTerminalReadFence accepts same-millisecond write.endedAt === token.endedAt and rejects later writes', () => {
  let writeState = { pending: false, endedAt: 5000 };
  const fence = createTerminalReadFence(() => writeState);
  const token = fence.begin(5000);
  assert.doesNotThrow(() => fence.assert(token));

  writeState = { pending: false, endedAt: 5001 };
  assert.throws(() => fence.assert(token), { code: 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED' });

  writeState = { pending: true, endedAt: 5000 };
  assert.throws(() => fence.assert(token), { code: 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED' });

  assert.deepEqual(terminalWriteState(null, { pending: false, endedAt: 5000 }), { pending: false, endedAt: 5000 });
});

test('U3 #9b: projectWorkerMonitor reports standby and retrying phases as active instead of unknown', () => {
  const isDisposed = () => false;
  const { runs, projectWorker } = createResearchRunStore({ isDisposed });
  const { projectWorkerMonitor } = createRunMonitor({ runs, projectWorker, isDisposed });
  for (const phase of ['standby', 'retrying']) {
    const runId = `run-${phase}`;
    runs.set(runId, {
      meta: {
        runId, mode: 'project-worker', projectId: 'project-u3-mon', workerId: 'w1',
        state: 'running', phase, error: null, resourceBlocked: false,
        cleanupPending: false, runtimeCleanupPending: false, indeterminate: false, finalizing: false,
        stopRequested: false,
      },
      persistenceFailed: false,
      recoveryUnsettled: false,
      recoveryCheck: false,
      unsettledMutation: false,
      pipelinePending: true,
      controller: new AbortController(),
    });
    const obs = projectWorkerMonitor('project-u3-mon', 'w1', runId);
    assert.equal(obs.state, 'active', `phase ${phase} should be observed as active`);
  }
});

test('U3 #9c: managed-read-owner cleanly retires non-tampered dashboard slot via retire() while keeping fence() permanently fenced', async (t) => {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return;
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u3-slot-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const root = path.join(dataDir, 'research', 'core-calls');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const sdk = { dataDir };
  const owner = createManagedReadOwner(sdk);
  const prepareDashboard = managedDashboardReadOwnerFor(owner, sdk);
  const req = JSON.stringify({ schemaVersion: 1, requestId: '11111111-2222-4333-8444-555555555555', operation: 'dashboard_memory', arguments: { view: 'overview' }, context: { role: 'main', projectId: 'project-u3-slot' } });
  const slot1 = await prepareDashboard({
    data: dataDir,
    projectId: 'project-u3-slot',
    requestId: '11111111-2222-4333-8444-555555555555',
    request: req,
    reserve: async (_fresh, fn) => fn(root),
    guard: () => {},
  });
  // Cleanly retire slot1 (e.g. settled timeout/abort/clean Core refusal).
  assert.equal(slot1.retire(), true);
  // Next prepareDashboard allocates a fresh O_EXCL slot!
  const slot2 = await prepareDashboard({
    data: dataDir,
    projectId: 'project-u3-slot',
    requestId: '22222222-3333-4444-8555-666666666666',
    request: req.replace('11111111-2222-4333-8444-555555555555', '22222222-3333-4444-8555-666666666666'),
    reserve: async (_fresh, fn) => fn(root),
    guard: () => {},
  });
  assert.notEqual(slot2.directory, slot1.directory);
  // Explicit fence() MUST stay permanently fenced (never auto-unfenced on next prepareDashboard).
  slot2.fence();
  assert.equal(slot2.retire(), false);
  await assert.rejects(prepareDashboard({
    data: dataDir,
    projectId: 'project-u3-slot',
    requestId: '33333333-4444-4555-8666-777777777777',
    request: req.replace('11111111-2222-4333-8444-555555555555', '33333333-4444-4555-8666-777777777777'),
    reserve: async (_fresh, fn) => fn(root),
    guard: () => {},
  }), { code: 'RESEARCH_RUNTIME_READ_SLOT_FENCED' });
  await owner.dispose();
});

test('U3 #10: workspace-snapshot-archive tolerates OS ancestor symlink above dataDir while rejecting internal symlinks', async (t) => {
  const realBase = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u3-snap-real-')));
  await fs.mkdir(path.join(realBase, 'data'), { recursive: true, mode: 0o700 });
  const linkBase = path.join(os.tmpdir(), `hana-u3-snap-link-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.symlink(realBase, linkBase);
  t.after(async () => {
    await fs.rm(linkBase, { force: true });
    await fs.rm(realBase, { recursive: true, force: true });
  });
  // Store initialized via symlinked ancestor path (mirrors macOS /var -> /private/var).
  const store = createContextStore(path.join(linkBase, 'data'));
  const archive = createWorkspaceSnapshotArchive(store);
  const endedAt = Date.now();
  await assert.doesNotReject(archive.begin({ projectId: 'project-u3-snap', endedAt, scopeSeal: 'a'.repeat(64) }, () => true));

  // Internal symlink inside dataDir MUST still be rejected!
  const evilDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u3-evil-')));
  const realBase2 = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u3-snap2-')));
  await fs.mkdir(path.join(realBase2, 'context'), { recursive: true, mode: 0o700 });
  await fs.symlink(evilDir, path.join(realBase2, 'context', 'workspace-snapshot'));
  t.after(async () => {
    await fs.rm(realBase2, { recursive: true, force: true });
    await fs.rm(evilDir, { recursive: true, force: true });
  });
  const evilArchive = createWorkspaceSnapshotArchive(createContextStore(realBase2));
  await assert.rejects(evilArchive.begin({ projectId: 'project-u3-evil', endedAt, scopeSeal: 'b'.repeat(64) }, () => true), { code: 'WORKSPACE_SNAPSHOT_STORAGE' });
});
