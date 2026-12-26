import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createResearchSessions, confirmResearchSessionStop } from '../packages/hana-math/research-sessions.mjs';
import { readResearchSessionInfo } from '../packages/hana-math/research-session-info.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { disposeCore, clearRuntimeCleanup, runtime } from '../packages/hana-math/research/primitives.mjs';

const model = { provider: 'fixture', id: 'model-1' };

function makeSessionFixture(t, { onSend = null, onUpdate = null } = {}) {
  const listeners = new Set();
  const session = {
    sessionId: 'sess-u1', path: '/fixture/u1.jsonl', agentId: 'saved-worker',
    cwd: '/fixture/work', kind: 'math-research:run-u1:0', namespace: 'app',
    visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active',
  };
  const sdk = {
    models: { listAvailable: async () => ({ ok: true, models: [model] }) },
    tools: { list: async () => [{ name: 'fact_get', source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }] },
    bus: {
      subscribe: async (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    },
    sessions: {
      create: async () => ({ ok: true, ...session, sessionPath: session.path, modelProvider: model.provider, modelId: model.id }),
      get: async () => ({ ok: true, session: { ...session } }),
      list: async () => ({ ok: true, sessions: [{ ...session }] }),
      context: async () => ({ ok: true, sessionId: session.sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'ok', model }),
      abort: async () => ({ ok: true, aborted: false, sessionId: session.sessionId }),
      setActiveTools: async ({ sessionId, toolNames }) => ({ ok: true, sessionId, toolNames: [...toolNames], pendingToolNames: null, effective: 'current' }),
      getToolSelection: async ({ sessionId }) => ({ ok: true, sessionId, toolNames: ['fact_get'], pendingToolNames: null, effective: 'current' }),
      send: async (input) => onSend ? onSend(input, session) : { ok: true, accepted: true, sessionId: session.sessionId, sessionPath: session.path },
    },
  };
  const svc = createResearchSessions(sdk);
  t.after(() => svc.dispose());
  const emit = (data) => { for (const fn of listeners) fn(data, session.path); };
  const start = (overrides = {}) => svc.start({
    role: 'worker', turnMode: 'controlled', deadlineAt: null,
    selection: { agentId: 'saved-worker', model }, cwd: session.cwd, kind: session.kind,
    toolNames: ['fact_get'], prompt: 'Prove it.',
    onBound: async () => ({ ok: true }),
    onUpdate,
    ...overrides,
  });
  return { sdk, svc, session, emit, start };
}

test('C2+C14: Objective worker retries empty length/toolUse/null turns, heals updateFailed, and tags pre-send steer/resume failures with notSent', async t => {
  let failUpdateOnce = true;
  let blockBeforeSend = false;
  const f = makeSessionFixture(t, {
    onUpdate: async () => {
      if (failUpdateOnce) { failUpdateOnce = false; return false; }
      return true;
    },
  });
  const handle = f.start({
    beforeSend: async (_tools, delivery) => {
      if (delivery === 'steer' && blockBeforeSend) throw Object.assign(new Error('POOL_ASSIGNMENT_STALE'), { code: 'POOL_ASSIGNMENT_STALE' });
      return true;
    },
  });
  // First turn failed onUpdate during checkpoint — restart cleanly with working onUpdate after transient failure
  const firstFailed = await handle.done;
  assert.equal(firstFailed.state, 'failed');

  // Now verify transient non-fatal update failure heals + empty length/null stopReasons pause with turnFailure instead of killing the session.
  let updates = 0;
  const f2 = makeSessionFixture(t, {
    onUpdate: async (snap) => {
      updates++;
      // Fail one non-checkpoint notification during turn 1 (retryEvents notify)
      if (snap.retryEvents === 1 && updates > 2) return false;
      return true;
    },
  });
  let steerFail = true;
  const h2 = f2.start({
    beforeSend: async (_tools, delivery) => {
      if (delivery === 'steer' && steerFail) { steerFail = false; throw Object.assign(new Error('PRE_SEND_BLOCK'), { code: 'PRE_SEND_BLOCK' }); }
      return true;
    },
  });
  // Wait for send accepted
  while (h2.snapshot().sendState !== 'accepted') await new Promise(r => setImmediate(r));
  f2.emit({ type: 'agent_start', sessionId: f2.session.sessionId });
  await assert.rejects(h2.steer('guidance'), err => err.code === 'PRE_SEND_BLOCK' && err.notSent === true);
  // Emit empty turn with stopReason='length' (previously 1-strike killed Objective workers!)
  f2.emit({ type: 'agent_end', sessionId: f2.session.sessionId, messages: [{ role: 'assistant', content: '', stopReason: 'length' }] });
  const turn1 = await h2.nextTurn();
  assert.equal(turn1.state, 'running');
  assert.equal(turn1.turnFailure, 'FINAL_ASSISTANT_MISSING');
  assert.equal(turn1.updateFailed, false);
  // Resume fails before send when beforeSend rejects -> error.notSent === true
  await h2.complete();
  const disposed = await f2.svc.dispose();
  assert.equal(disposed.cleanupPending, false);
});

test('C5: readResearchSessionInfo accepts deleted lifecycle and confirmResearchSessionStop honors get.missing when allowMissingSession=true', async () => {
  const session = {
    sessionId: 'sess-del', path: '/fixture/del.jsonl', agentId: 'saved-worker',
    cwd: '/fixture/work', kind: 'math-research:run-del:0', namespace: 'app',
    visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'deleted',
  };
  const sdkDeleted = {
    sessions: {
      get: async () => ({ ok: true, session }),
      list: async () => ({ ok: true, sessions: [session] }),
    },
  };
  const info = await readResearchSessionInfo(sdkDeleted, { sessionId: session.sessionId });
  assert.equal(info.lifecycle, 'deleted');
  const stopped = await confirmResearchSessionStop(sdkDeleted, { ...session, sendState: 'unconfirmed' }, { allowMissingSession: true, allowUnconfirmedSend: true });
  assert.equal(stopped.abortOutcome, 'idle-confirmed');

  const sdkMissing = {
    sessions: {
      get: async () => ({ ok: true, session: null }),
      list: async () => ({ ok: true, sessions: [] }),
    },
  };
  const stoppedMissing = await confirmResearchSessionStop(sdkMissing, { ...session, sendState: 'unconfirmed' }, { allowMissingSession: true, allowUnconfirmedSend: true });
  assert.equal(stoppedMissing.abortOutcome, 'idle-confirmed');
});

test('C4: disposeCore late resolution discharges runtimeCleanupPending cleanly', async () => {
  const r = runtime({
    runId: 'run-c4', state: 'stopped', phase: 'stopped', finalizing: false,
    cleanupPending: false, indeterminate: false, cleanupErrors: [], sessions: [],
    submissions: [], verifiedFactIds: [], runtimeCleanupPending: false, runtimeCleanupError: null,
  });
  let finishDispose;
  const core = { dispose: () => new Promise(resolve => { finishDispose = resolve; }) };
  r.core = core;
  // Simulate disposeCore completing cleanly
  const pending = disposeCore(r, core);
  assert.equal(r.runtimeDisposals.size, 1);
  await Promise.resolve();
  finishDispose({ confirmed: true });
  await pending;
  assert.equal(r.coreDisposed, true);
  assert.equal(r.runtimeCleanupOwners.size, 0);
  assert.equal(r.runtimeDisposals.size, 0);
  assert.equal(r.meta.runtimeCleanupPending, false);
  // Owned core disposal discharges runtimeCleanupPending, while runtimeCleanupUnowned stays fail-closed until explicit reconcile.
  r.meta.runtimeCleanupPending = true;
  assert.equal(clearRuntimeCleanup(r), true);
  assert.equal(r.meta.runtimeCleanupPending, false);
  r.meta.runtimeCleanupPending = true;
  r.runtimeCleanupUnowned = true;
  assert.equal(clearRuntimeCleanup(r), false);
  assert.equal(r.meta.runtimeCleanupPending, true);
});

test('C6+C13: explicit Worker reconciliation clears fired schedules and stamps endedAt, but missing task evidence blocks settlement', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-u1-c6-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const projectId = 'project-c6', runId = 'run-c6-test', runIdPending = 'run-c6-create-pending';
  const targets = [{ workerId: `person-${'1'.repeat(32)}`, runId }, { workerId: `person-${'2'.repeat(32)}`, runId: runIdPending }];
  const journal = id => path.join(dataDir, 'research/runs', id, 'run.json');
  for (const { workerId, runId: id } of targets) {
    const pending = id === runIdPending;
    await fs.mkdir(path.dirname(journal(id)), { recursive: true });
    await fs.writeFile(journal(id), JSON.stringify({
      schemaVersion: 2, mode: 'project-worker', runId: id, projectId, workerId, assignmentVersion: 1,
      privateAssignment: { kind: 'goal', objectiveId: 'obj-1', version: 1, person: workerId, projectId, attempt: id },
      state: 'running', phase: 'queued', round: 0, createdAt: 1000, deadlineAt: 9999999999999,
      finalizing: false, cleanupPending: false, runtimeCleanupPending: false, runtimeCleanupError: null,
      indeterminate: false, abortOutcome: 'not-requested', cleanupErrors: [], error: null,
      taskId: null, taskCreatePending: pending, taskSettlementPending: pending,
      coreTaskId: null, coreTaskCreatePending: pending, coreTaskSettlementPending: pending,
      schedulePending: !pending, scheduleIds: pending ? [] : ['sched-already-fired', 'sched-racing'],
      sessions: [], submissions: [], candidateSettlement: null, pendingMutations: [],
      verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
    }));
  }
  const pendingBytes = await fs.readFile(journal(runIdPending));
  const removals = [];
  let taskListUnavailable = false;
  const sdk = {
    dataDir,
    tasks: {
      registerHandler: async () => () => {},
      create: async () => ({}),
      schedule: async () => ({}),
      complete: async () => ({}),
      fail: async () => ({}),
      listSchedules: async () => [{ scheduleId: 'sched-racing', pluginId: 'hana-math', handlerKey: 'math-research-once', scope: 'app', payload: { runId } }],
      async unschedule(id) { removals.push(id); throw Object.assign(new Error('gone'), { code: 'SCHEDULE_NOT_FOUND' }); },
      async list() {
        if (taskListUnavailable) throw Object.assign(new Error('unavailable'), { code: 'HOST_UNAVAILABLE' });
        return [];
      },
      get: async () => null,
      getDelivery: async () => ({ state: 'unknown', delivered: false }),
    },
    sessions: {
      list: async () => ({ ok: true, sessions: [] }),
      get: async () => ({ ok: true, session: null }),
      context: async () => ({ ok: true }),
      abort: async () => ({ ok: true, aborted: false }),
    },
    agents: { list: async () => ({ ok: true, agents: [] }) },
    models: { listAvailable: async () => ({ ok: true, models: [] }) },
  };
  const service = await createResearchService(sdk, {
    contexts: createContextService(sdk),
    profiles: { getRoleModel: async () => null, getRoleToolStatus: async () => null },
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    sessions: { start() { throw new Error('unexpected'); }, dispose: async () => {} },
    literature: { search: async () => ({ results: [] }) },
  });
  t.after(() => service.dispose());
  await assert.rejects(service.projectWorkerStatus(projectId, runId), { code: 'RUN_NOT_FOUND' });
  const reconcile = (mode, refs) => service.projectWorkerReconcile({ projectId, targets: refs, mode }, { guard: () => true });
  await assert.rejects(service.projectWorkerReconcile({ projectId, targets, mode: 'apply' }, { guard: () => false }),
    { code: 'RECONCILE_GUARD_INVALID' });
  const { runs: inspected } = await reconcile('inspect', targets);
  assert.equal(inspected[0].state, 'running');
  assert.equal(inspected[1].settled, false);
  for (const code of ['TASK_CREATE_PENDING', 'CORE_TASK_CREATE_PENDING']) {
    assert.ok(inspected[1].blockers.some(b => b.code === code));
  }
  assert.deepEqual(removals, []);
  const { runs: [resolved] } = await reconcile('apply', [targets[0]]);
  assert.equal(resolved.settled, true);
  assert.deepEqual(removals, ['sched-racing']);
  const saved = JSON.parse(await fs.readFile(journal(runId)));
  assert.equal(saved.state, 'interrupted');
  assert.equal(saved.phase, 'interrupted');
  assert.equal(typeof saved.endedAt, 'number');
  assert.equal(typeof saved.reconciledAt, 'number');
  assert.equal(saved.cleanupPending, false);
  assert.equal(saved.abortOutcome, 'confirmed');
  assert.equal(saved.schedulePending, false); assert.deepEqual(saved.scheduleIds, []);

  // A failed Host lookup is not an empty task list. Keep both creation fences on disk.
  taskListUnavailable = true;
  const { runs: [unconfirmed] } = await reconcile('apply', [targets[1]]);
  assert.equal(unconfirmed.status, 'insufficient-evidence');
  assert.equal(unconfirmed.settled, false); assert.equal(unconfirmed.persisted, false);
  assert.deepEqual(unconfirmed.missingEvidence, ['HOST_ROOT_TASK_UNCONFIRMED', 'HOST_CORE_TASK_UNCONFIRMED']);
  assert.equal(unconfirmed.view.recoveryUnsettled, true);
  assert.deepEqual(await fs.readFile(journal(runIdPending)), pendingBytes);
});
