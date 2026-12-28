import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';
import { createContextService, createContextStore } from '../packages/hana-math/context-service.mjs';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';

const projectId = 'project-terminal-fixture', workerId = 'person-' + 'a'.repeat(32);
const model = { provider: 'fixture', id: 'model' };
const creator = { callToken: 'opaque-creator', sessionPath: '/fixture/creator.jsonl' };
const main = { callToken: 'opaque-main', sessionPath: '/fixture/main.jsonl' };
const binding = { privatePool: true, sessionId: 'main-fixture', sessionPath: main.sessionPath, agentId: 'saved-main', cwd: '/fixture/project/main', kind: 'math-main', identityConfirmed: true };
const deferred = () => Promise.withResolvers();
const accept = { accepted: true, sessionId: binding.sessionId, sessionPath: binding.sessionPath };

async function refinementAssignment(sdk, service) {
  const store = createContextStore(sdk.dataDir), base = `context/projects/${projectId}/workers/${workerId}`;
  const assignment = (await store.read(`${base}/TASK.md`)).toString();
  const sha256 = createHash('sha256').update(assignment).digest('hex');
  const id = 'd' + '1'.repeat(20), attempt = `run-${randomUUID()}`, membership = randomUUID();
  const branch = { branchId: 'rb-0123456789ab', taskId: 'rt-0123456789ab' };
  const profile = { profileId: workerId, revision: 1, romanName: 'Iris', displayName: 'Iris', model, identity: '', instructions: '' };
  const lease = { id, projectId, root: projectId, person: workerId, romanName: profile.romanName, membership, attempt,
    actor: 'creator-fixture', kind: 'refinement', ...branch, version: 1, profileRevision: 1, cost: 1, sha256, taskSha: sha256,
    taskIdentity: await store.fileIdentity(`${base}/TASK.md`), receiptIdentity: await store.fileIdentity(`${base}/project-workspace.json`) };
  await createPrivatePool(sdk).transaction(async ({ index, commit }) => {
    index.people[workerId] = { revision: 1, sha256, romanName: profile.romanName };
    index.grants[projectId] = { root: projectId, capacity: 1, revision: 1, members: [{ id: workerId, revision: 1, accepting: true, membership }] };
    index.reservations[id] = lease;
    await commit();
  });
  await store.write(`${POOL_ROOT}/requests/${projectId}/${id}.json`, JSON.stringify({ key: id, projectId, person: workerId, attempt, assignment }));
  const selection = await service.prepareResearcher({ projectId, profile, refinement: true, assertAdmission() {} });
  return { refinementScope: { ...branch, allowedFactIds: [] }, privateAssignment: { ...lease, selection } };
}

async function researchFixture(t, behavior = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dashboard-terminal-')));
  const tasks = new Map(), schedules = new Map(), sessions = new Map();
  const owned = { ownerPluginId: 'hana-math', visibility: 'plugin_private' };
  const agents = [{ id: 'saved-verifier', ...owned, state: 'active', plugin: { ...owned, kind: 'role', roleId: 'verifier' } }];
  const scheduleEntered = deferred(), rootEntered = deferred(), workerEntered = deferred();
  let handler, sequence = 0;
  const sdk = { dataDir, models: { listAvailable: async () => ({ models: [model] }) },
    agents: { list: async () => ({ agents }) }, resources: {},
    sessions: {
      get: async ({ sessionId, sessionPath }) => ({ session: structuredClone(sessionId ? sessions.get(sessionId) : [...sessions.values()].find(s => s.path === sessionPath)) }),
      getToolSelection: async ({ sessionId }) => ({ sessionId, effective: 'current', pendingToolNames: null, toolNames: sessions.get(sessionId).toolNames }),
      list: async ({ agentId }) => ({ sessions: [...sessions.values()].filter(s => s.agentId === agentId) }),
      abort: async ({ sessionId }) => ({ ok: true, aborted: true, sessionId }),
    }, tasks: {
      async registerHandler(key, value) { assert.equal(key, 'math-research-once'); handler = value; return () => {}; },
      async create(input) {
        const session = input.scope === 'session', taskId = `task-${++sequence}`;
        const task = { ...input, taskId, pluginId: 'hana-math', status: 'pending', parentSessionId: session ? 'creator-fixture' : null,
          parentSessionPath: session ? creator.sessionPath : null, handlerKey: input.handlerKey ?? null };
        delete task.callToken;
        tasks.set(taskId, task); return structuredClone(task);
      },
      async get(id) { return structuredClone(tasks.get(id)); },
      async list() { return [...tasks.values()].map(row => structuredClone(row)); },
      async schedule(input) {
        const row = { ...input, scheduleId: 'schedule-fixture', pluginId: 'hana-math' }; schedules.set(row.scheduleId, row);
        scheduleEntered.resolve(row);
        await behavior.schedule?.promise; return row;
      },
      async unschedule(id) { schedules.delete(id); return { ok: true }; },
      async listSchedules() { return [...schedules.values()]; },
      async complete(id) {
        const row = tasks.get(id);
        if (row.scope === 'session') { rootEntered.resolve(row); await behavior.root?.promise; }
        row.status = row.scope === 'session' && behavior.badRoot ? 'failed' : 'completed';
        return structuredClone(row);
      },
      async fail(id) { const row = tasks.get(id); row.status = 'failed'; return structuredClone(row); },
      async getDelivery() { throw new Error('fixture delivery lookup failed'); },
    } };
  installResearcherFixture(sdk, agents);
  const contexts = createContextService(sdk);
  await contexts.prepare({ projectId, problem: 'opaque fixture', operatorProfile: 'opaque fixture', workerTask: 'opaque fixture' });
  await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
  await contexts.assignWorkerTask({ projectId, workerId, task: 'opaque fixture' });
  const profiles = { async getRoleModel(role) { return { role, source: 'saved-role', agentId: `saved-${role}`, model }; },
    async getRoleToolStatus(role) { return { role, agentId: `saved-${role}`, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; } };
  const dependencies = { contexts, profiles, literature: { async search() { assert.fail('unexpected literature call'); } },
    createCore: () => ({ call: behavior.coreCall ?? (() => assert.fail('unexpected Core call')), async dispose() {} }),
    sessions: { start(input) {
      const sessionId = `${input.role}-${++sequence}`, sessionPath = `/fixture/${sessionId}.jsonl`;
      const ctx = { callToken: `opaque-${input.role}`, sessionPath };
      sessions.set(sessionId, { sessionId, path: sessionPath, cwd: input.cwd, agentId: input.selection.agentId, kind: input.kind,
        ...owned, namespace: 'app', lifecycle: 'active', toolNames: input.toolNames });
      let state = { sessionId, state: 'running', cleanupPending: false, sendState: 'accepted', sendPending: false,
        setupPending: false, finalizing: false, abortOutcome: 'not-requested', error: null, failurePhase: null, sdkError: null };
      const done = deferred();
      const bound = input.onBound({ ...input, ...input.selection, sessionId, sessionPath });
      function complete() {
        state = { ...state, state: 'completed', phase: 'completed', roundEnded: true, modelStopReason: 'stop', finalText: 'Fixture result.' };
        done.resolve(state); return state;
      }
      if (input.role === 'verifier') {
        bound.then(() => service.invoke('math_verification_report', behavior.report, ctx)).then(complete, done.reject);
      } else state.modelTurn = 1;
      return { done: done.promise, snapshot: () => state,
        async nextTurn() {
          await bound;
          await input.beforeSend({ requested: input.toolNames, resolved: input.toolNames });
          workerEntered.resolve(ctx);
          await behavior.turn?.promise;
          await behavior.workerTurn?.(ctx, state.modelTurn);
          state.turnEnded = true;
          return state;
        },
        complete,
        async resume() {
          assert.ok(behavior.report, 'unexpected resume');
          state = { ...state, modelTurn: state.modelTurn + 1, turnEnded: false };
          return { ...state, accepted: true };
        },
        async stop() {
          if (state.state !== 'completed') state = { ...state, state: 'stopped', phase: 'stopped', abortOutcome: 'aborted' };
          done.resolve(state); return state;
        },
      };
    } } };
  const store = createContextStore(dataDir);
  const saveProject = runId => store.write(`research/projects/${projectId}/project.json`, JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId,
    researchers: runId ? [{ workerId, start: { state: 'started', runId }, lastRun: runId, runs: [runId] }] : [],
  }), true);
  await saveProject();
  const service = await createResearchService(sdk, dependencies);
  t.after(async () => {
    behavior.schedule?.resolve(); behavior.root?.resolve(); behavior.turn?.resolve();
    try { await service.dispose(); }
    finally { await fs.rm(dataDir, { recursive: true, force: true }); }
  });
  const assignment = await refinementAssignment(sdk, service);
  assert.equal(service.projectDashboardHistorySeal(projectId, []), null);
  await service.confirmProjectAdmission(projectId, [], () => true, { fresh: true });
  return { service, sdk, tasks, dependencies, scheduleEntered, rootEntered, workerEntered,
    async start() {
      const run = await service.startWorkerRun({ projectId, workerId, workerPolicy: { maxRounds: 1, roundDelaySeconds: 0 } }, creator, assignment);
      await saveProject(run.runId);
      return run;
    },
    dispatch: row => handler.run({ kind: 'schedule', scheduleId: row.scheduleId, input: row.payload }) };
}

for (const earlySchedule of [false, true]) test(`worker terminal requires root settlement and coordinator release (early schedule: ${earlySchedule})`, { timeout: 5000 }, async t => {
  const schedule = earlySchedule ? deferred() : undefined, root = deferred();
  const worker = earlySchedule ? deferred() : undefined;
  const f = await researchFixture(t, { schedule, root, turn: worker });
  const terminal = deferred(), observed = [], failures = [], removed = [];
  const unsub = f.service.subscribeProjectDashboardTerminal(id => removed.push(id));
  unsub(); unsub();
  f.service.subscribeProjectDashboardTerminal(id => { failures.push(id); throw new Error('ignored sync failure'); });
  f.service.subscribeProjectDashboardTerminal(async id => { failures.push(id); throw new Error('ignored async failure'); });
  f.service.subscribeProjectDashboardTerminal((...args) => {
    observed.push(args);
    const evidence = f.service.projectWorkerMonitor(projectId, workerId, runId);
    terminal.resolve(evidence);
    return new Promise(() => {}); // Observers must not join the coordinator.
  });
  const starting = f.start(), row = await f.scheduleEntered.promise, runId = row.payload.runId;
  if (!schedule) await starting;
  assert.equal((await f.dispatch(row)).status, 'started');
  assert.equal((await f.dispatch(row)).status, 'ignored');
  if (schedule) {
    // Host may dispatch before its schedule creation receipt has returned.
    await f.workerEntered.promise;
    assert.equal((await f.service.projectWorkerStatus(projectId, runId)).coordinatorActive, true);
    assert.deepEqual(observed, []);
    schedule.resolve(); await starting; worker.resolve();
  }
  await f.rootEntered.promise;
  assert.deepEqual(observed, []);
  assert.equal(f.service.projectWorkerMonitor(projectId, workerId, runId).terminal, undefined);
  root.resolve();
  const evidence = await terminal.promise;
  assert.equal(evidence.terminal.runId, runId);
  assert.deepEqual(observed, [[projectId]]);
  assert.deepEqual(failures, [projectId, projectId]);
  assert.deepEqual(removed, []);
  assert.equal((await f.service.projectWorkerStatus(projectId, runId)).coordinatorActive, false);
  const late = [];
  f.service.subscribeProjectDashboardTerminal(id => late.push(id));
  await f.service.stopProjectWorker(projectId, runId);
  await f.service.dispose(); await turn();
  assert.deepEqual(observed, [[projectId]]); assert.deepEqual(late, []);
  const recovered = await createResearchService(f.sdk, f.dependencies);
  try {
    recovered.subscribeProjectDashboardTerminal(id => late.push(id));
    assert.equal(recovered.projectDashboardHistorySeal(projectId, [runId]), null);
    await recovered.prepareProjectHistory(projectId, [{ workerId, runId }], () => true);
    await turn();
    assert.deepEqual(recovered.projectWorkerMonitor(projectId, workerId, runId), { state: 'idle' });
    assert.match(recovered.projectDashboardHistorySeal(projectId, [runId]), /^[a-f0-9]{64}$/);
    assert.deepEqual(late, []);
  } finally { await recovered.dispose(); }
});

for (const ending of ['unconfirmed', 'stop', 'dispose']) test(`worker dashboard terminal is silent on ${ending}`, { timeout: 5000 }, async t => {
  const gate = deferred();
  const f = await researchFixture(t, ending === 'unconfirmed' ? { badRoot: true } : { turn: gate });
  const events = [], settlements = [];
  f.service.subscribeProjectDashboardTerminal(id => events.push(id));
  f.service.subscribeProjectWorkerSettlement(id => settlements.push(id));
  const run = await f.start(); await f.dispatch(await f.scheduleEntered.promise);
  if (ending === 'unconfirmed') await f.rootEntered.promise;
  else {
    await f.workerEntered.promise;
    const closing = ending === 'stop' ? f.service.stopProjectWorker(projectId, run.runId, { force: true }) : f.service.dispose();
    await closing; gate.resolve();
  }
  for (let i = 0; (await f.service.projectWorkerStatus(projectId, run.runId)).coordinatorActive; ++i) {
    assert.ok(i < 10000, 'coordinator cleanup must settle'); await turn();
  }
  await turn();
  assert.deepEqual(events, []);
  assert.deepEqual(settlements, ending === 'stop' ? [projectId] : []);
  assert.equal(f.service.projectWorkerMonitor(projectId, workerId, run.runId).terminal, undefined);
});

test('Research history seal records each shared intent and survives reload without settling pending writes', { timeout: 5000 }, async t => {
  const round = deferred(), wake = deferred(), inspected = [];
  let pendingWrite;
  const report = { verdict: 'wrong', repair_hints: 'Repair the gap.',
    verification_report: { summary: 'Fixture rejection', critical_errors: [{ location: 'fixture', issue: 'gap' }], gaps: [] } };
  const f = await researchFixture(t, { turn: round, report,
    async workerTurn(ctx, n) {
      if (n <= 2) return f.service.invoke('fact_submit', { statement: 'Fixture statement', proof: `Attempt ${n}` }, ctx);
      assert.equal(n, 3);
    },
    async coreCall(binding, operation) {
      if (operation === 'prepare_submission') return { candidateDigest: 'b'.repeat(64), predecessorDigests: {}, precheck: { passed: true, status: null, detail: null } };
      const journal = path.join(f.sdk.dataDir, 'research/runs', binding.runId, 'run.json');
      const meta = JSON.parse(await fs.readFile(journal, 'utf8'));
      assert.deepEqual(meta.pendingMutations.map(marker => marker.operation), [operation]);
      const nonce = meta.dashboardSharedWriteNonce;
      inspected.push({ operation, nonce, tag: meta.pendingMutations[0].callTag });
      assert.equal(operation, 'fact_submit');
      pendingWrite = meta;
      return { accepted: false, verdict: 'wrong' };
    },
  });
  assert.equal(f.service.projectDashboardHistorySeal(projectId), null, 'omitted scope is not an empty history');
  const noRuns = f.service.projectDashboardHistorySeal(projectId, []);
  assert.match(noRuns, /^[a-f0-9]{64}$/);
  const run = await f.start(); await f.dispatch(await f.scheduleEntered.promise);
  await f.workerEntered.promise;
  assert.equal(f.service.projectDashboardHistorySeal(projectId, [run.runId]), null);
  f.service.subscribeProjectDashboardTerminal(() => wake.resolve()); round.resolve(); await wake.promise;
  assert.deepEqual(inspected.map(item => item.operation), ['fact_submit', 'fact_submit']);
  const [first, second] = inspected;
  assert.equal(first.nonce, first.tag); assert.equal(second.nonce, second.tag);
  assert.notEqual(first.nonce, second.nonce);
  assert.equal(f.service.projectDashboardHistorySeal(projectId, []), null, 'expected run membership must match exactly');
  const seal = f.service.projectDashboardHistorySeal(projectId, [run.runId]);
  assert.match(seal, /^[a-f0-9]{64}$/); assert.notEqual(seal, noRuns);
  await f.service.dispose();
  const record = path.join(f.sdk.dataDir, 'research/runs', run.runId, 'run.json');
  const meta = JSON.parse(await fs.readFile(record, 'utf8'));
  assert.deepEqual(meta.submissions.map(s => s.state), ['rejected', 'rejected']);
  assert.equal(meta.dashboardSharedWriteNonce, second.nonce);
  assert.ok(meta.workerSettledAt);
  const refs = [{ workerId, runId: run.runId }];
  const restored = await createResearchService(f.sdk, f.dependencies);
  try {
    await restored.prepareProjectWorkerHistory({ projectId, workerId, runId: run.runId }, () => true);
    assert.equal(restored.projectDashboardHistorySeal(projectId, [run.runId]), null, 'a single Worker read cannot establish project membership');
    await restored.prepareProjectHistory(projectId, refs, () => true);
    assert.equal(restored.projectWorkerDiagnostic(projectId, run.runId).recoveryUnsettled, false);
    assert.equal(restored.projectDashboardHistorySeal(projectId, [run.runId]), seal);
  } finally { await restored.dispose(); }

  // A crash before the Core receipt leaves the shared write unresolved even with a complete Host projection.
  await fs.writeFile(record, JSON.stringify(pendingWrite));
  const uncertain = await createResearchService(f.sdk, f.dependencies);
  try {
    await uncertain.prepareProjectHistory(projectId, refs, () => true);
    const diagnostic = uncertain.projectWorkerDiagnostic(projectId, run.runId);
    assert.equal(diagnostic.pendingMutationCount, 1);
    assert.equal(diagnostic.unsettledMutation, true);
    assert.equal(uncertain.projectDashboardWriteState(projectId), null);
    assert.equal(uncertain.projectDashboardHistorySeal(projectId, [run.runId]), null);
    await assert.rejects(uncertain.confirmProjectAdmission(projectId, refs, () => true), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  } finally { await uncertain.dispose(); }
});

test('scoped dashboard history is read-only and cannot grant Worker admission', { timeout: 5000 }, async t => {
  const f = await researchFixture(t), terminal = deferred();
  f.service.subscribeProjectDashboardTerminal(terminal.resolve);
  const { runId } = await f.start();
  await f.dispatch(await f.scheduleEntered.promise);
  await terminal.promise;
  const seal = f.service.projectDashboardHistorySeal(projectId, [runId]);
  assert.match(seal, /^[a-f0-9]{64}$/);
  await f.service.dispose();

  const record = path.join(f.sdk.dataDir, 'research/runs', runId, 'run.json');
  const meta = JSON.parse(await fs.readFile(record, 'utf8'));
  assert.ok(meta.workerSettledAt);
  delete meta.workerSettledAt;
  await fs.writeFile(record, JSON.stringify(meta));
  const refs = [{ workerId, runId }], guard = () => true;
  const denied = { code: 'PROJECT_HISTORY_UNCONFIRMED' };
  const restored = await createResearchService(f.sdk, f.dependencies);
  try {
    await assert.rejects(restored.prepareProjectHistory(projectId, [], guard), denied);
    await assert.rejects(restored.prepareProjectHistory(projectId, [{ workerId: 'person-' + 'b'.repeat(32), runId }], guard), denied);
    assert.equal(restored.projectDashboardHistorySeal(projectId, []), null);
    await restored.prepareProjectHistory(projectId, refs, guard);
    assert.equal(restored.projectDashboardHistorySeal(projectId, [runId]), seal);
    assert.equal(restored.projectWorkerDiagnostic(projectId, runId).recoveryUnsettled, true);
    // A natural completion is readable, but without a settlement receipt admission needs an idle Host session.
    let busy = true;
    f.sdk.sessions.context = async ({ sessionId }) => ({ sessionId, isStreaming: busy, isCompacting: false, pendingMessageCount: 0 });
    await assert.rejects(restored.confirmProjectAdmission(projectId, refs, guard), denied);
    busy = false;
    await restored.confirmProjectAdmission(projectId, refs, guard);
    assert.equal(restored.projectWorkerDiagnostic(projectId, runId).recoveryUnsettled, false);
    assert.equal(restored.projectDashboardHistorySeal(projectId, [runId]), seal);
  } finally { await restored.dispose(); }

  const running = JSON.stringify({ ...meta, state: 'running', phase: 'working' });
  await fs.writeFile(record, running);
  const prior = await createResearchService(f.sdk, f.dependencies);
  try {
    await prior.prepareProjectHistory(projectId, refs, guard);
    assert.equal((await prior.projectWorkerStatus(projectId, runId)).state, 'running');
    assert.deepEqual(prior.projectWorkerMonitor(projectId, workerId, runId), { state: 'unknown' });
    assert.equal(prior.projectDashboardHistorySeal(projectId, [runId]), null);
    await assert.rejects(prior.confirmProjectAdmission(projectId, refs, guard), denied);
    assert.equal(await fs.readFile(record, 'utf8'), running);
  } finally { await prior.dispose(); }
});

async function goalFixture(t, behavior = {}, files = new Map()) {
  const schedules = new Map(), scheduleEntered = deferred(), sendEntered = deferred(), cleanEntered = deferred();
  const deadlines = new Map();
  let sequence = 0, activation = 0, handler, now = 100_000;
  const clock = { now: () => now,
    setTimeout(fn, ms) {
      const timer = setTimeout(() => { deadlines.delete(timer); fn(); }, ms);
      if (ms === 30000) deadlines.set(timer, fn);
      return timer;
    },
    clearTimeout(timer) { deadlines.delete(timer); clearTimeout(timer); },
  };
  const sdk = { sessions: {
    async get() { return { session: { ...binding, path: binding.sessionPath, ownerPluginId: 'hana-math', visibility: 'public', lifecycle: 'active', namespace: 'home' } }; },
    async list() { return { sessions: [(await this.get()).session] }; },
    async send() { sendEntered.resolve(); return behavior.send ? behavior.send.promise : accept; },
  }, bus: { async subscribe() { return () => {}; } }, tasks: {
    async registerHandler(_key, value) { handler = value; return () => {}; },
    async schedule(input) {
      const row = { ...input, scheduleId: `alarm-${++sequence}`, intervalMs: null, pluginId: 'hana-math' }; schedules.set(row.scheduleId, row);
      if (sequence === 2) { scheduleEntered.resolve(); await behavior.arm?.promise; }
      return row;
    },
    async unschedule(id) { cleanEntered.resolve(); await behavior.clean?.promise; assert.ok(schedules.delete(id)); return { ok: true }; },
    async getSchedule(id) { return schedules.get(id) ?? null; },
  } };
  const base = 'research/main-controls/';
  const store = { async mkdir() {}, async list() { return [...files.keys()].map(name => name.slice(base.length)); },
    async readJson(name) { return JSON.parse(files.get(name)); },
    async write(name, value) { await behavior.write?.(JSON.parse(value)); files.set(name, value); },
  };
  const service = await createMainControlService(sdk, {
    store, clock,
    nextMonitorActivation: () => ++activation, onDashboardTerminal: behavior.onDashboardTerminal,
    authorize: ctx => ctx === creator ? 'creator' : ctx === main ? 'main' : null,
    getMainBinding: () => binding, verifyCompletion: (_ctx, args, _guard, commit) => commit({ coverageEvidence: { goalId: args.goalId }, pin: args }),
    pinCompletion: async () => ({ artifactId: 'pa-123456789abc', coversOriginalGoal: false }),
    stopWorkers: behavior.stopWorkers ?? (() => ({ requested: true, cleanupPending: Boolean(behavior.observe) })),
    captureWorkerStopScope: () => ({ targets: [{ workerId: 'person-' + 'a'.repeat(32), runId: null, complete: true }] }),
    observeWorkerStopScope: input => ({ projectId, targets: input.scope.targets.map(row => ({ ...row,
      state: behavior.observe?.() ? 'settled' : 'pending', reasons: [] })) }),
  });
  t.after(async () => { behavior.send?.resolve(accept); behavior.arm?.resolve(); behavior.clean?.resolve(); await service.dispose(); });
  return { service, files, sendEntered, cleanEntered, scheduleEntered,
    expireDeadline() {
      assert.equal(deadlines.size, 1, 'the send receipt must be the only remaining deadline');
      const [[timer, fn]] = deadlines; clock.clearTimeout(timer); fn();
    },
    fire(id) {
      const row = schedules.get(id); now = row.runAt;
      return handler.run({ kind: 'schedule', scheduleId: id, input: row.payload });
    },
    start: () => service.start({ projectId, authorized: true }, creator),
    complete: goal => service.complete({ projectId, goalId: goal.goalId, generation: goal.generation, factIds: ['aaaaaaaaaaaaaaaa'] }, main),
  };
}

for (const finalBarrier of ['send', 'arming', 'worker-cleanup', 'unschedule']) test(`Goal terminal waits for ${finalBarrier} and wakes without a viewer`, { timeout: 5000 }, async t => {
  const wake = deferred(), events = [];
  const send = finalBarrier === 'send' ? deferred() : undefined;
  const arm = finalBarrier === 'arming' ? deferred() : undefined;
  const clean = finalBarrier === 'unschedule' ? deferred() : undefined;
  let workerSettled = false;
  const f = await goalFixture(t, { send, arm, clean, ...(finalBarrier === 'worker-cleanup' ? { observe: () => workerSettled } : {}),
    async onDashboardTerminal(...args) { events.push({ args, lifecycle: f.service.monitorLifecycle(projectId) }); wake.resolve(); throw new Error('ignored observer rejection'); },
  });
  const goal = await f.start(); await f.sendEntered.promise;
  if (arm) {
    assert.equal(f.fire(goal.alarm.id).status, 'accepted');
    await f.scheduleEntered.promise;
    await turn(); // Let the due review finish sending while schedule creation remains pending.
    assert.equal((await f.service.status({ projectId }, creator)).send.state, 'accepted');
  }
  const completion = f.complete(goal);
  if (clean) { await f.cleanEntered.promise; await turn(); assert.deepEqual(events, []); clean.resolve(); }
  assert.equal((await completion).state, 'completed');
  if (send || arm || finalBarrier === 'worker-cleanup') {
    await turn(); assert.deepEqual(events, []);
    assert.deepEqual(f.service.monitorLifecycle(projectId), { state: 'completed', snapshotUnconfirmed: true });
    if (send) send.resolve(accept);
    else if (arm) arm.resolve();
    else { workerSettled = true; f.service.refreshDashboardTerminal(projectId); }
  }
  await wake.promise;
  assert.equal(events.length, 1); assert.deepEqual(events[0].args, [projectId]);
  assert.equal(events[0].lifecycle.state, 'completed'); assert.equal(events[0].lifecycle.terminal.order, 1);
  f.service.refreshDashboardTerminal(projectId); f.service.refreshDashboardTerminal(projectId);
  await turn(); assert.equal(events.length, 1);
});

test('Goal waits for durable late send acceptance even after sendJob times out', { timeout: 5000 }, async t => {
  const send = deferred(), committing = deferred(), commit = deferred();
  const events = [];
  t.after(() => commit.resolve());
  const f = await goalFixture(t, { send,
    async write(meta) {
      if (meta.state === 'completed' && meta.send.state === 'accepted') { committing.resolve(); await commit.promise; }
    },
    onDashboardTerminal(id) { events.push(id); throw new Error('advisory observer'); },
  });
  const goal = await f.start(); await f.sendEntered.promise;
  await f.complete(goal); await turn();
  f.expireDeadline(); await turn();
  const status = await f.service.status({ projectId }, creator);
  assert.equal(status.sendInFlight, false); assert.equal(status.send.state, 'unknown');
  send.resolve(accept); await committing.promise;
  f.service.refreshDashboardTerminal(projectId); await turn(); assert.deepEqual(events, []);
  commit.resolve();
  await t.waitFor(() => assert.ok(f.service.dashboardCompletionSeal(projectId)), { interval: 1 });
  await turn();
  assert.deepEqual(events, [projectId], 'a durable late acceptance must wake the dashboard without another refresh');
});

test('Goal waiting on a real worker coordinator wakes on graceful stop, not on a worker terminal event', { timeout: 5000 }, async t => {
  const round = deferred(), wake = deferred(), workerEvents = [];
  const research = await researchFixture(t, { turn: round });
  const worker = await research.start(); await research.dispatch(await research.scheduleEntered.promise);
  await research.workerEntered.promise;
  const goalService = await goalFixture(t, {
    async stopWorkers() {
      const receipt = await research.service.stopProjectWorker(projectId, worker.runId);
      assert.equal(receipt.coordinatorActive, true);
      return { requested: true, cleanupPending: true };
    },
    observe: () => {
      const diagnostic = research.service.projectWorkerDiagnostic(projectId, worker.runId);
      return diagnostic.state === 'stopped' && !diagnostic.coordinatorActive && !diagnostic.cleanupPending && !diagnostic.taskSettlementPending;
    },
    onDashboardTerminal: id => wake.resolve(id),
  });
  t.after(research.service.subscribeProjectDashboardTerminal(id => workerEvents.push(id)));
  t.after(research.service.subscribeProjectWorkerSettlement(goalService.service.refreshDashboardTerminal));
  const goal = await goalService.start(); await goalService.sendEntered.promise;
  assert.equal((await goalService.complete(goal)).state, 'completed');
  assert.equal(goalService.service.monitorLifecycle(projectId).terminal, undefined);
  round.resolve();
  assert.equal(await wake.promise, projectId);
  assert.ok(goalService.service.monitorLifecycle(projectId).terminal);
  assert.deepEqual(workerEvents, []);
});

test('Goal pause and stop publish terminal snapshots, while historical completion and disposal before dispatch do not', { timeout: 5000 }, async t => {
  const events = [];
  const onDashboardTerminal = id => { events.push(id); };
  const a = await goalFixture(t, { onDashboardTerminal });
  await a.start(); await a.sendEntered.promise; await turn();
  await a.service.pause({ projectId }, creator); await turn();
  assert.equal(events.length, 1);
  assert.ok(a.service.monitorLifecycle(projectId).terminal);
  await a.service.resume({ projectId }, creator); await turn();
  await a.service.stop({ projectId }, creator); await turn();
  assert.equal(events.length, 2);
  assert.ok(a.service.monitorLifecycle(projectId).terminal);
  let suppressed = 0;
  const deny = () => { suppressed++; throw new Error('observer must not be called'); };
  const b = await goalFixture(t, { onDashboardTerminal: deny });
  const goal = await b.start(); await turn(); await b.complete(goal); await b.service.dispose();
  await turn(); assert.equal(suppressed, 0);
  const c = await goalFixture(t, { onDashboardTerminal: deny }, new Map(b.files));
  assert.deepEqual(c.service.monitorLifecycle(projectId), { state: 'unknown' });
  assert.equal((await c.service.status({ projectId }, creator)).state, 'completed');
  c.service.refreshDashboardTerminal(projectId);
  await turn(); assert.deepEqual(c.service.monitorLifecycle(projectId), { state: 'completed' }); assert.equal(suppressed, 0);
});

test('Goal completion seal is stable across status and reload, but not pending cleanup or changed facts', { timeout: 5000 }, async t => {
  const clean = deferred();
  const f = await goalFixture(t, { clean });
  const goal = await f.start(); await f.sendEntered.promise;
  const completing = f.complete(goal);
  await f.cleanEntered.promise;
  assert.equal(f.service.dashboardCompletionSeal(projectId), null);
  clean.resolve(); await completing;
  const seal = f.service.dashboardCompletionSeal(projectId);
  assert.match(seal, /^[a-f0-9]{64}$/);
  await f.service.status({ projectId }, creator);
  assert.equal(f.service.dashboardCompletionSeal(projectId), seal);
  const loaded = await goalFixture(t, {}, new Map(f.files));
  assert.equal(loaded.service.dashboardCompletionSeal(projectId), null);
  assert.equal((await loaded.service.status({ projectId }, creator)).state, 'completed');
  assert.equal(loaded.service.dashboardCompletionSeal(projectId), seal);
  assert.deepEqual(loaded.service.monitorLifecycle(projectId), { state: 'completed' });
  const changed = new Map([...f.files].map(([name, value]) => {
    const meta = JSON.parse(value); meta.completion.factIds = ['bbbbbbbbbbbbbbbb']; return [name, JSON.stringify(meta)];
  }));
  const revised = await goalFixture(t, {}, changed);
  assert.equal((await revised.service.status({ projectId }, creator)).state, 'completed');
  assert.match(revised.service.dashboardCompletionSeal(projectId), /^[a-f0-9]{64}$/);
  assert.notEqual(revised.service.dashboardCompletionSeal(projectId), seal);
});
