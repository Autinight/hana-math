// Synthetic Host, real Objective dispatch, Research task settlement and journal recovery.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { addResearcher, authorizeTeam, researchHost } from './helpers/objective-project-fixture.mjs';

for (const mixed of [false, true]) test(`simultaneous Objective settlements keep ${mixed ? 'published and delivered' : 'both delivered'} receipts distinct across restart`, async t => {
  const f = await fixture(t, { recoveryIdle: true }), p = await f.create();
  const { projectId, context } = p, people = ['Iris', 'Rowan'];
  const ids = [];
  for (const name of people) ids.push(await addResearcher(f.sdk, name));
  await authorizeTeam(f.service, projectId, people);
  await f.service.dispose();
  const open = researchHost(f, p);
  const arrivals = [], release = defer(), turns = [], deliveries = [];
  let sessionSeq = 0;
  const sessions = {
    start(input) {
      const turn = defer(), done = defer(), sessionId = `worker-${++sessionSeq}`;
      const binding = { role: input.role, agentId: input.selection.agentId, cwd: input.cwd,
        sessionId, sessionPath: `/fixture/${sessionId}.jsonl`, model: input.selection.model };
      let snapshot = { ...binding, state: 'preparing', cleanupPending: true };
      const finish = async state => {
        snapshot = { ...binding, state, modelTurn: 1, modelStopReason: 'stop', cleanupPending: false, abortOutcome: 'idle-confirmed' };
        await input.onUpdate(snapshot);
        done.resolve(snapshot);
        return snapshot;
      };
      return {
        done: (async () => {
          await input.onBound(binding);
          snapshot = { ...binding, state: 'running', cleanupPending: true };
          await input.onUpdate(snapshot);
          turns.push(() => turn.resolve({ ...binding, state: 'running', turnEnded: true, modelTurn: 1, cleanupPending: false, modelStopReason: 'stop' }));
          return done.promise;
        })(),
        snapshot: () => structuredClone(snapshot), nextTurn: () => turn.promise,
        resume: () => assert.fail('No additional turn after withdrawal'),
        complete: () => finish('completed'), stop: () => snapshot.state === 'completed' ? snapshot : finish('stopped'),
      };
    },
    async dispose() { return { cleanupPending: false, errors: [] }; },
  };
  const createCore = () => ({ call: async () => assert.fail('No mathematical writes'), dispose: async () => ({ confirmed: true }) });
  const openProjects = research => createProjectService(f.sdk, { contexts: f.contexts, profiles: f.profiles, research, createCore,
    literature: { search: async () => assert.fail('No network') } });
  const research = await open(sessions, createCore);
  const projects = await openProjects(research);
  t.after(async () => { release.resolve(); await projects.dispose(); await research.dispose(); });
  await projects.goal('start', { projectId, authorized: true }, origin);
  const { objectiveId } = await projects.invokeObjective('objective', { action: 'create', title: 'Bounds', statement: 'Check both cases.' }, context);
  const batch = await projects.invokeObjective('team', { action: 'assign', objectiveId, researchers: people }, context);
  assert.deepEqual(batch.researchers.map(r => r.state), ['accepted', 'accepted'], JSON.stringify(batch));
  const runIds = people.map(name => batch.researchers.find(r => r.researcher === name).runId);
  const expected = [{ state: 'delivered', delivered: true }, mixed ? { state: 'published', delivered: false } : { state: 'delivered', delivered: true }];
  const cancel = f.sdk.tasks.cancel;
  f.sdk.tasks.cancel = async (taskId, reason) => {
    const row = f.tasks.get(taskId);
    if (row.scope === 'session') {
      arrivals.push(row);
      await release.promise;
    }
    return cancel(taskId, reason);
  };
  f.sdk.tasks.getDelivery = async taskId => {
    const task = f.tasks.get(taskId);
    deliveries.push(taskId);
    return structuredClone(expected[runIds.indexOf(task.metadata.researchRunId)]);
  };
  for (const runId of runIds) {
    const schedule = [...f.schedules.values()].find(s => s.payload?.runId === runId);
    await f.handlers.get(schedule.handlerKey).run({ kind: 'schedule', scheduleId: schedule.scheduleId, input: schedule.payload });
  }
  await t.waitFor(() => assert.equal(turns.length, 2));
  // Continuous assignments end on withdrawal, not on the first agent_end.
  const stopping = await projects.stop({ projectId }, origin);
  assert.equal(stopping.remaining, 0);
  turns.forEach(end => end());
  try {
    await t.waitFor(() => assert.equal(arrivals.length, 2));
    assert.ok(arrivals.every(row => row.parentSessionPath === p.main.sessionPath && row.parentSessionId === p.main.sessionId));
    assert.equal(deliveries.length, 0);
  } finally { release.resolve(); }
  const verify = async service => {
    for (const [i, runId] of runIds.entries()) {
      const run = await service.projectWorkerStatus(projectId, runId);
      assert.equal(run.workerId, ids[i]); assert.equal(run.state, 'stopped');
      assert.equal(run.cleanupPending, false); assert.equal(run.coreTaskSettlementPending, false);
      assert.deepEqual(run.delivery, expected[i]);
      const disk = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/runs', runId, 'run.json')));
      assert.equal(disk.taskSettlementPending, false);
      assert.deepEqual(disk.delivery, expected[i]);
    }
  };
  await t.waitFor(async () => {
    for (const runId of runIds) {
      const record = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/runs', runId, 'run.json')));
      assert.notEqual(record.delivery.state, 'pending');
    }
  });
  await verify(research);
  await t.waitFor(async () => assert.equal((await projects.status(projectId, origin)).remaining, 2));
  assert.deepEqual(deliveries.sort(), arrivals.map(row => row.taskId).sort());
  await projects.dispose(); await research.dispose();
  const restarted = await open();
  let reopened;
  try {
    reopened = await openProjects(restarted);
    assert.equal((await reopened.status(projectId, origin)).remaining, 2);
    await verify(restarted);
  } finally { await reopened?.dispose(); await restarted.dispose(); }
});
