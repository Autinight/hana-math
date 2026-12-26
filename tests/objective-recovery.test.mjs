import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './helpers/project-service-fixture.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { createPrivateDispatch } from '../packages/hana-math/project/private-dispatch.mjs';
import { createObjectiveRecords } from '../packages/hana-math/project/objective-records.mjs';
import { HANDLER, submissionHistory } from '../packages/hana-math/research/primitives.mjs';

async function interrupted(t, { unread = true, change = {} } = {}) {
  const directorAccess = { withStaffingDirector: (ctx, run) => run({ agentId: 'director', revision: 1 }, async () => true) };
  const f = await fixture(t, { privatePool: true, recoveryIdle: true, directorAccess });
  const { sdk, contexts, tasks, schedules } = f;
  const pool = createPrivatePool(sdk), store = createContextStore(sdk.dataDir);
  const model = { provider: 'fixture-provider', id: 'fixture-model' };
  await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Iris', displayName: 'Iris', model, cost: 1 } },
    { actor: 'operator', guard() {} });
  const { projectId, context, status } = await f.create({ problem: 'Bounds', researchers: ['Iris'], capacity: 1 });
  assert.equal(status.startup.state, 'accepted', JSON.stringify(status));
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Bounds', statement: 'Prove P.' }, context);
  let assignment;
  const start = f.research.startWorkerRun;
  f.research.startWorkerRun = (...args) => {
    const { selection, ...a } = args[2].privateAssignment;
    assignment = a;
    return start(...args);
  };
  await f.service.invokeObjective('team', { action: 'assign', objectiveId, researchers: ['Iris'], leader: 'Iris' }, context);
  const { person: workerId, attempt: runId, version, actor, goalId, generation } = assignment;
  const location = `research/projects/${projectId}/project.json`;
  const p = { meta: await store.readJson(location), mathematicalFences: new Set() };
  const worker = p.meta.researchers[0];
  const base = `context/projects/${projectId}/workers/${workerId}`;
  await store.write(`${base}/run-ref.json`, JSON.stringify({ schemaVersion: 1, projectId, workerId, runId }));
  const owner = { sessionId: actor, sessionPath: context.sessionPath };
  const session = { sessionId: 'original', agentId: 'old-agent', cwd: store.absolute(base), kind: `math-research:${runId}:0`,
    namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active', path: '/fixture/old.jsonl' };
  f.host.set(session.path, session);
  const path = `research/runs/${runId}`, id = randomUUID();
  if (unread) await store.write(`${path}/inbox/${id}.txt`, 'Use the new bound.');
  const run = { schemaVersion: 2, mode: 'project-worker', projectId, workerId, runId, state: 'running', phase: 'standby',
    owner, taskId: 'old-root', coreTaskId: 'old-core', taskCreatePending: false, coreTaskCreatePending: false,
    coreTaskSettlementPending: true, schedulePending: false, scheduleIds: [], privateAssignment: assignment, assignmentVersion: version,
    runtimeCleanupPending: false, runtimeCleanupError: null, candidateSettlement: null, verifiedFactIds: [], submissions: [],
    submissionDiagnostics: submissionHistory(), cleanupErrors: [], cleanupPending: false, finalizing: false, pendingMutations: [],
    indeterminate: false, standbyReason: 'No lead', stopRequested: false, inbox: unread ? [id] : [],
    sessions: [{ ...session, sessionPath: session.path, role: 'worker', sendState: 'accepted', sendPending: false, active: true }], ...change };
  await store.write(`${path}/run.json`, JSON.stringify(run));
  const old = { status: 'failed', pluginId: 'hana-math', metadata: { researchRunId: runId } };
  tasks.set('old-root', { ...old, taskId: 'old-root', scope: 'session', delivery: 'next-step', parentSessionId: actor, parentSessionPath: context.sessionPath });
  tasks.set('old-core', { ...old, taskId: 'old-core', scope: 'app', delivery: 'none', parentSessionId: null, parentSessionPath: null,
    handlerKey: null, metadata: { ...old.metadata, researchTaskKind: 'core-execution' } });
  sdk.resources = {};
  installResearcherFixture(sdk, f.agents);
  sdk.sessions.context = async ({ sessionId }) => ({ sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
  const create = sdk.tasks.create;
  Object.assign(sdk.tasks, { list: async () => [...tasks.values()], listSchedules: async () => [...schedules.values()],
    getDelivery: async () => ({ state: 'published', delivered: true }), async create(input) {
      if (input.scope !== 'session') return create(input);
      assert.equal(input.callToken, context.callToken);
      const row = { ...input, pluginId: 'hana-math', taskId: randomUUID(), status: 'running', parentSessionId: actor, parentSessionPath: context.sessionPath };
      tasks.set(row.taskId, row);
      return row;
    } });
  const sends = [];
  const research = await createResearchService(sdk, { contexts, literature: { search() {} },
    createCore: () => ({ call() {}, async dispose() { return { confirmed: true }; } }),
    profiles: { getRoleModel: async role => ({ role, source: 'saved-role', agentId: 'verifier', model }),
      getRoleToolStatus: async role => ({ role, agentId: 'verifier', appEnabled: true, resolvedMode: 'full', disabledTools: [] }) },
    sessions: { start(input) {
      sends.push(input);
      const result = { state: 'running', sessionId: 'new-worker', sendState: 'accepted', sendPending: false, modelTurn: 1, turnEnded: true };
      return { done: Promise.resolve(), stop: async () => ({ ...result, state: 'stopped' }), snapshot: () => result,
        nextTurn: async () => {
          await input.onBound({ ...input.selection, sessionId: result.sessionId, sessionPath: '/fixture/new.jsonl', cwd: input.cwd });
          await input.onTurnStarted(1);
          return result;
        }, resume: () => assert.fail('standby must not open an autonomous turn'), complete: () => ({ ...result, state: 'completed' }) };
    } } });
  research.connectObjectives(createObjectiveRecords({ store, pool }));
  const refs = () => worker.runs.map(runId => ({ workerId, runId }));
  const workerControl = { workerRunsStartedHere: new WeakMap(), workerStopVersion: new WeakMap(), control: (p, fn) => fn(),
    jobStatus: (p, w, status) => status, priorPublication() {}, withCoreControlGate: (p, guard, fn) => fn(),
    prepareWorkerAdmission: (p, guard) => research.confirmProjectAdmission(projectId, refs(), guard) };
  const goals = { prepareProject() {}, peekState: () => ({ goalId, generation: generation + 1, state: 'active' }),
    admit: () => ({}), assertAdmission() {} };
  const dispatch = createPrivateDispatch({ research, contexts, pool, store, workerControl, getGoals: () => goals,
    authorize: async (p, ctx) => assert.equal(ctx, context), ready() {}, coreGate() {}, isClosing: () => false,
    track: (p, job) => job, bounded: value => value, save: async (p, update) => {
      update?.(p.meta); await store.write(location, JSON.stringify(p.meta), true);
    } });
  const recover = ctx => dispatch.recoverObjectives(p, ctx);
  const ledger = () => store.readJson(`${POOL_ROOT}/index.json`);
  return { f, sends, projectId, assignment, context, recover, research, dispatch, run, ledger, worker, store, path, pool };
}

for (const unread of [true, false]) test(`Objective restart retains one lease, duty and standby; unread=${unread}`, async t => {
  const h = await interrupted(t, { unread });
  const { f, projectId, assignment, worker, research, dispatch, recover, sends } = h;
  try {
    await recover();
    await dispatch.reconcile(projectId);
    assert.equal((await h.ledger()).reservations[assignment.id].attempt, assignment.attempt);
    assert.equal((await h.store.readJson(`${h.path}/run.json`)).state, 'interrupted');
    assert.deepEqual(sends, []);
    const [result] = await recover(h.context);
    assert.equal(result.state, 'accepted', JSON.stringify(result));
    const lease = (await h.ledger()).reservations[assignment.id];
    assert.notEqual(lease.attempt, assignment.attempt);
    assert.equal(lease.membership, assignment.membership);
    assert.equal(lease.cost, assignment.cost);
    assert.deepEqual(worker.runs, [assignment.attempt, lease.attempt]);
    assert.deepEqual(await recover(h.context), []);
    await dispatch.reconcile(projectId, new Set([assignment.attempt]));
    assert.equal((await h.ledger()).reservations[assignment.id].attempt, lease.attempt);
    const scheduled = [...f.schedules.values()].filter(s => s.handlerKey === HANDLER);
    assert.equal(scheduled.length, 1);
    const [{ scheduleId, payload: input }] = scheduled;
    const launch = () => f.handlers.get(HANDLER).run({ kind: 'schedule', scheduleId, input });
    assert.equal((await launch()).status, 'started');
    assert.equal((await launch()).status, 'ignored');
    const state = () => h.store.readJson(`research/runs/${lease.attempt}/run.json`);
    if (!unread) {
      await t.waitFor(async () => assert.equal((await state()).phase, 'standby'));
      assert.equal(sends.length, 0);
      assert.equal(await research.deliverObjective(projectId, lease.attempt, 'Use the new bound.'), true);
    }
    await t.waitFor(async () => {
      const m = await state();
      assert.equal(m.phase, 'standby', JSON.stringify(m.error));
      assert.equal(m.standbyReason, 'No lead');
      assert.deepEqual(m.inbox, []);
      assert.equal(m.sendingInput, undefined);
      assert.equal(sends.length, 1);
    });
    assert.match(sends[0].prompt, /Prove P\..*on standby.*Use the new bound\./s);
    assert.ok(sends[0].toolNames.includes('objective_report'));
  } finally { await research.dispose(); }
});

test('clean disposal requires a new Main call; two contenders still create only one replacement', async t => {
  const h = await interrupted(t, { change: { state: 'stopped', phase: 'stopped', endedAt: Date.now(),
    error: { code: 'DISPOSED', indeterminate: false }, taskTerminalExpected: 'canceled', coreTaskTerminalExpected: 'canceled',
    coreTaskSettlementPending: false, taskSettlementPending: false, abortOutcome: 'confirmed' } });
  try {
    for (const id of ['old-root', 'old-core']) h.f.tasks.get(id).status = 'canceled';
    await h.recover();
    await h.dispatch.reconcile(h.projectId);
    assert.equal((await h.ledger()).reservations[h.assignment.id].attempt, h.assignment.attempt);
    const both = await Promise.allSettled([h.recover(h.context), h.recover(h.context)]);
    assert.equal(both.filter(r => r.value?.[0]?.state === 'accepted').length, 1, JSON.stringify(both));
    assert.equal([...h.f.schedules.values()].filter(s => s.handlerKey === HANDLER).length, 1);
  } finally { await h.research.dispose(); }
});

test('stop, withdrawal or a different membership defeats an old recovery opportunity', async t => {
  const h = await interrupted(t);
  try {
    await h.recover();
    h.worker.stopRequested = true;
    assert.deepEqual(await h.recover(h.context), []);
    h.worker.stopRequested = false;
    const update = fn => h.pool.transaction(async ({ index, commit }) => {
      fn(index.reservations[h.assignment.id], index.grants[h.projectId].members[0]);
      await commit();
    });
    await update(lease => { lease.stopping = true; });
    assert.deepEqual(await h.recover(h.context), []);
    await update((lease, member) => { delete lease.stopping; member.membership = randomUUID(); });
    await assert.rejects(h.recover(h.context), { code: 'POOL_ASSIGNMENT_STALE' });
    assert.equal((await h.ledger()).reservations[h.assignment.id].attempt, h.assignment.attempt);
    assert.equal([...h.f.schedules.values()].filter(s => s.handlerKey === HANDLER).length, 0);
  } finally { await h.research.dispose(); }
});

for (const [label, change] of Object.entries({ submitting: { submissions: [{ state: 'submitting' }] },
  candidate: { candidateSettlement: { state: 'unknown' } }, writing: { pendingMutations: [{ id: 'in-flight' }] },
  delivery: { sendingInput: { count: 1 } }, active: {}, streaming: {} })) {
  test(`Objective restart refuses ${label} without modifying the original evidence`, async t => {
    const h = await interrupted(t, { change });
    try {
      if (label === 'active') h.f.tasks.get('old-root').status = 'running';
      if (label === 'streaming') h.f.sdk.sessions.context = async ({ sessionId }) => ({ sessionId, isStreaming: true, isCompacting: false, pendingMessageCount: 0 });
      await assert.rejects(h.recover(h.context), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
      if (label !== 'active' && label !== 'streaming') {
        const reconcile = async mode => (await h.research.projectWorkerReconcile({ projectId: h.projectId, mode,
          targets: [{ workerId: h.worker.workerId, runId: h.assignment.attempt }] }, { guard() {} })).runs[0];
        assert.ok((await reconcile('inspect')).blockers.some(b => b.code === 'OBJECTIVE_SETTLEMENT_PENDING'));
        const result = await reconcile('apply');
        assert.equal(result.status, 'insufficient-evidence');
        assert.equal(result.settled, false);
        assert.equal(result.persisted, false);
      }
      await h.dispatch.reconcile(h.projectId);
      assert.equal((await h.ledger()).reservations[h.assignment.id].attempt, h.assignment.attempt);
      assert.deepEqual(await h.store.readJson(`${h.path}/run.json`), h.run);
      assert.equal(h.sends.length, 0);
    } finally { await h.research.dispose(); }
  });
}
