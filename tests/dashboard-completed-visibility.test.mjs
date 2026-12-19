import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createWorkspaceSnapshotArchive } from '../packages/hana-math/workspace-snapshot-archive.mjs';
import { decodeSnapshot } from '../packages/hana-math/ui/dashboard/snapshot.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

test('completed project stays visible immediately after goal complete, after deferred restart, and even with a stale pending archive barrier', async t => {
  const f = await fixture(t), guard = () => true;
  const project = await f.create({ problem: 'Completed dashboard visibility test', startGoal: true });
  const id = project.projectId;

  // Wait for kickoff send to settle so Goal is cleanly active.
  let goal;
  for (let i = 0; i < 100; i++) {
    goal = await f.service.goal('status', { projectId: id }, origin);
    if (!goal.sendInFlight && goal.send?.state === 'accepted') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(goal.state, 'active');

  // 1. Main completes the Goal (with default startGoal:true — no manual dashboard_follow called).
  const before = Date.now();
  await f.service.mainGoal('complete', {
    projectId: id,
    goalId: goal.goalId,
    generation: goal.generation,
    factIds: ['aaaaaaaaaaaaaaaa'],
  }, project.context);
  const after = Date.now();

  const immediate = await f.service.workspaceDashboard.current(guard);
  assert.ok(['snapshot', 'saved'].includes(immediate.state), `expected snapshot or saved after complete, got ${immediate.state}`);
  assert.equal(immediate.projectId, id);
  if (immediate.state === 'snapshot') {
    assert.ok(immediate.endedAt >= before && immediate.endedAt <= after);
  }

  // 2. Simulate a pre-existing stale `pending` archive barrier on disk + restart with deferHistoricalWork: true.
  await f.service.dispose();
  const archive = createWorkspaceSnapshotArchive(createContextStore(f.dataDir));
  await archive.begin({ projectId: id, endedAt: Date.now() + 1000, scopeSeal: 'd'.repeat(64) }, () => true);

  const reopened = await createProjectService(f.sdk, {
    contexts: f.contexts,
    profiles: f.profiles,
    research: f.research,
    createCore: () => f.core,
    literature: { search: async () => ({ results: [] }) },
    deferHistoricalWork: true,
  });
  t.after(() => reopened.dispose());

  // Completed project must self-heal past the stale pending barrier and remain viewable as read-only saved!
  const restored = await reopened.workspaceDashboard.current(guard, 'surface-1');
  assert.equal(restored.state, 'saved');
  assert.equal(restored.projectId, id);
  assert.ok(Number.isSafeInteger(restored.asOf) && restored.asOf > 0);

  // 3. Explicit dashboard_unfollow must still hide the completed project cleanly.
  await reopened.dashboardUnfollow({ projectId: id }, origin);
  const unfollowed = await reopened.workspaceDashboard.current(guard, 'surface-1');
  assert.ok(['idle', 'unavailable'].includes(unfollowed.state));
});

test('dashboard catalog exposes both active and completed root projects and switches per-surface via select()', async t => {
  const f = await fixture(t), guard = () => true;
  const projA = await f.create({ problem: 'Completed root A', startGoal: true });
  let goalA;
  for (let i = 0; i < 100; i++) {
    goalA = await f.service.goal('status', { projectId: projA.projectId }, origin);
    if (!goalA.sendInFlight && goalA.send?.state === 'accepted') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await f.service.mainGoal('complete', {
    projectId: projA.projectId,
    goalId: goalA.goalId,
    generation: goalA.generation,
    factIds: ['aaaaaaaaaaaaaaaa'],
  }, projA.context);

  const projB = await f.create({ problem: 'Active root B', startGoal: true });
  for (let i = 0; i < 100; i++) {
    const goalB = await f.service.goal('status', { projectId: projB.projectId }, origin);
    if (!goalB.sendInFlight && goalB.send?.state === 'accepted') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  // Active B is default, and completed A is listed in the switcher catalog.
  const curDefault = await f.service.workspaceDashboard.current(guard, 'surface-a');
  assert.equal(curDefault.state, 'active');
  assert.equal(curDefault.projectId, projB.projectId);
  assert.ok(Array.isArray(curDefault.projects));
  assert.deepEqual(
    curDefault.projects.map(p => ({ projectId: p.projectId, role: p.role, state: p.state })),
    [
      { projectId: projB.projectId, role: 'parent', state: 'active' },
      { projectId: projA.projectId, role: 'parent', state: 'completed' },
    ],
  );

  // Switch surface-a to completed project A; surface-b remains on active project B.
  const switched = await f.service.workspaceDashboard.select(projA.projectId, guard, 'surface-a');
  assert.equal(switched.state, 'saved');
  assert.equal(switched.projectId, projA.projectId);
  const surfaceB = await f.service.workspaceDashboard.current(guard, 'surface-b');
  assert.equal(surfaceB.state, 'active');
  assert.equal(surfaceB.projectId, projB.projectId);

  // Switch surface-a back to active project B.
  const back = await f.service.workspaceDashboard.select(projB.projectId, guard, 'surface-a');
  assert.equal(back.state, 'active');
  assert.equal(back.projectId, projB.projectId);
});

test('two simultaneously active root projects both appear in dashboard switcher and stay stable across sibling lifecycle changes', async t => {
  const f = await fixture(t), guard = () => true;
  const waitKickoff = async projectId => {
    for (let i = 0; i < 100; i++) {
      const g = await f.service.goal('status', { projectId }, origin);
      if (!g.sendInFlight && g.send?.state === 'accepted') return g;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return f.service.goal('status', { projectId }, origin);
  };

  const projA = await f.create({ problem: 'Simultaneous active root A', startGoal: true });
  await waitKickoff(projA.projectId);
  const projB = await f.create({ problem: 'Simultaneous active root B', startGoal: true });
  const goalB = await waitKickoff(projB.projectId);

  // Both active projects must appear in the switcher catalog with state === 'active'.
  const curDefault = await f.service.workspaceDashboard.current(guard, 'surface-a');
  assert.equal(curDefault.state, 'active');
  assert.equal(curDefault.projectId, projB.projectId);
  assert.ok(Array.isArray(curDefault.projects), 'expected switcher projects list for two active roots');
  assert.deepEqual(
    curDefault.projects.map(p => ({ projectId: p.projectId, role: p.role, state: p.state })),
    [
      { projectId: projB.projectId, role: 'parent', state: 'active' },
      { projectId: projA.projectId, role: 'parent', state: 'active' },
    ],
  );

  // Surface A switches to projA while Surface B continues tracking projB.
  const switchedA = await f.service.workspaceDashboard.select(projA.projectId, guard, 'surface-a');
  assert.equal(switchedA.state, 'active');
  assert.equal(switchedA.projectId, projA.projectId);
  const curB = await f.service.workspaceDashboard.current(guard, 'surface-b');
  assert.equal(curB.state, 'active');
  assert.equal(curB.projectId, projB.projectId);

  // Creating a 3rd active project (changing baseCurrent & bumping monitorActivation) must NOT invalidate surface-a's generation on projA.
  const projC = await f.create({ problem: 'Simultaneous active root C', startGoal: true });
  await waitKickoff(projC.projectId);
  const stillA = await f.service.workspaceDashboard.current(guard, 'surface-a');
  assert.equal(stillA.state, 'active');
  assert.equal(stillA.projectId, projA.projectId);
  assert.equal(stillA.generation, switchedA.generation);
  assert.deepEqual(
    stillA.projects.map(p => ({ projectId: p.projectId, state: p.state })),
    [
      { projectId: projC.projectId, state: 'active' },
      { projectId: projB.projectId, state: 'active' },
      { projectId: projA.projectId, state: 'active' },
    ],
  );

  // Completing projB keeps surface-a on active projA and transitions projB to completed in the switcher.
  await f.service.mainGoal('complete', {
    projectId: projB.projectId,
    goalId: goalB.goalId,
    generation: goalB.generation,
    factIds: ['aaaaaaaaaaaaaaaa'],
  }, projB.context);
  const afterCompleteB = await f.service.workspaceDashboard.current(guard, 'surface-a');
  assert.equal(afterCompleteB.state, 'active');
  assert.equal(afterCompleteB.projectId, projA.projectId);
  assert.equal(afterCompleteB.generation, switchedA.generation);
  assert.equal(afterCompleteB.projects.find(p => p.projectId === projB.projectId)?.state, 'completed');
});

test('completed projects with archived Main sessions stay selectable, but missing shared dirs or deleted Host sessions exclude them', async t => {
  const f = await fixture(t), guard = () => true;
  const completeProject = async problem => {
    const p = await f.create({ problem, startGoal: true });
    let g;
    for (let i = 0; i < 100; i++) {
      g = await f.service.goal('status', { projectId: p.projectId }, origin);
      if (!g.sendInFlight && g.send?.state === 'accepted') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await f.service.mainGoal('complete', {
      projectId: p.projectId,
      goalId: g.goalId,
      generation: g.generation,
      factIds: ['aaaaaaaaaaaaaaaa'],
    }, p.context);
    return p;
  };

  const kept = await completeProject('Kept completed project');
  const diskCleared = await completeProject('Disk-cleared completed project');
  const sessionDeleted = await completeProject('Session-deleted completed project');
  const sessionArchived = await completeProject('Session-archived completed project');
  const live = await f.create({ problem: 'Current active project', startGoal: true });
  for (let i = 0; i < 100; i++) {
    const g = await f.service.goal('status', { projectId: live.projectId }, origin);
    if (!g.sendInFlight && g.send?.state === 'accepted') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }

  await fs.rm(path.join(f.dataDir, 'context', 'projects', diskCleared.projectId, 'shared'), { recursive: true, force: true });
  f.host.delete(sessionDeleted.status.main.sessionPath);
  f.host.get(sessionArchived.status.main.sessionPath).lifecycle = 'archived';

  const cur = await f.service.workspaceDashboard.current(guard, 'surface-clean');
  assert.equal(cur.state, 'active');
  assert.equal(cur.projectId, live.projectId);
  assert.deepEqual(
    cur.projects.map(p => [p.projectId, p.state]),
    [[live.projectId, 'active'], [sessionArchived.projectId, 'completed'], [kept.projectId, 'completed']],
  );

  // Selecting a cleared project returns unavailable without poisoning the surface selection.
  const pickDiskCleared = await f.service.workspaceDashboard.select(diskCleared.projectId, guard, 'surface-clean');
  assert.equal(pickDiskCleared.state, 'unavailable');
  const pickSessionDeleted = await f.service.workspaceDashboard.select(sessionDeleted.projectId, guard, 'surface-clean');
  assert.equal(pickSessionDeleted.state, 'unavailable');
  const afterRefusal = await f.service.workspaceDashboard.current(guard, 'surface-clean');
  assert.equal(afterRefusal.state, 'active');
  assert.equal(afterRefusal.projectId, live.projectId);

  const pickArchived = await f.service.workspaceDashboard.select(sessionArchived.projectId, guard, 'surface-clean');
  assert.equal(pickArchived.state, 'saved');
  assert.equal(pickArchived.projectId, sessionArchived.projectId);

  // If a selected project disappears from disk mid-view, read() auto-clears the stuck selection so current() recovers.
  const selectedKept = await f.service.workspaceDashboard.select(kept.projectId, guard, 'surface-clean');
  assert.equal(selectedKept.state, 'saved');
  assert.equal(selectedKept.projectId, kept.projectId);
  await fs.rm(path.join(f.dataDir, 'context', 'projects', kept.projectId, 'shared'), { recursive: true, force: true });
  const failedRead = await f.service.workspaceDashboard.read({ view: 'overview' }, selectedKept.generation, guard, 'surface-clean');
  assert.equal(failedRead.state, 'unavailable');
  const recovered = await f.service.workspaceDashboard.current(guard, 'surface-clean');
  assert.equal(recovered.state, 'active');
  assert.equal(recovered.projectId, live.projectId);
});

test('snapshot.mjs decoder accepts .hanamathgraph snapshots with optional subgoals and provenance overlays', () => {
  const seedId = 'a'.repeat(16);
  const payload = {
    schemaVersion: 1,
    kind: 'hana-math.factgraph-snapshot',
    projectId: 'project-sub-snap',
    asOf: '1'.repeat(64),
    capturedAt: 1760000000000,
    graph: {
      nodes: [{
        id: seedId, author: 'parent-seed', problem_id: 'project-sub-snap',
        statement: 'Mounted seed', proof: 'Verified proof', intuition: '', predecessors: [], depth: 0,
      }],
      edges: [],
      max_depth: 0,
      subgoals: [{ id: 'sg-1', title: 'Lemma', status: 'active' }],
      subgoal_edges: [],
      provenance: { parentProjectId: 'project-parent-001', seedFactIds: [seedId], imports: [] },
      completion_fact_ids: [seedId],
    },
  };
  const decoded = decodeSnapshot({
    encoding: 'base64',
    content: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64'),
  });
  assert.equal(decoded.graph.provenance.parentProjectId, 'project-parent-001');
  assert.deepEqual(decoded.graph.provenance.seedFactIds, [seedId]);
  assert.deepEqual(decoded.graph.completion_fact_ids, [seedId]);
  assert.equal(decoded.graph.subgoals.length, 1);
});

test('paused/stopped projects appear in dashboard switcher and selecting any completed/paused project preserves stable switcher order', async t => {
  const f = await fixture(t), guard = () => true;
  const waitKickoff = async projectId => {
    for (let i = 0; i < 100; i++) {
      const g = await f.service.goal('status', { projectId }, origin);
      if (!g.sendInFlight && g.send?.state === 'accepted') return g;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return f.service.goal('status', { projectId }, origin);
  };
  const makeCompleted = async problem => {
    const p = await f.create({ problem, startGoal: true });
    const g = await waitKickoff(p.projectId);
    await new Promise(r => setTimeout(r, 5));
    await f.service.mainGoal('complete', {
      projectId: p.projectId, goalId: g.goalId, generation: g.generation, factIds: ['aaaaaaaaaaaaaaaa'],
    }, p.context);
    return p;
  };

  // Create 2 completed projects, 1 paused project, 1 stopped project, and 1 active project.
  const comp1 = await makeCompleted('Completed project 1');
  const comp2 = await makeCompleted('Completed project 2');
  const paused = await f.create({ problem: 'Paused project', startGoal: true });
  await waitKickoff(paused.projectId);
  await f.service.goal('pause', { projectId: paused.projectId }, origin);
  await new Promise(r => setTimeout(r, 5));
  const stopped = await f.create({ problem: 'Stopped project', startGoal: true });
  await waitKickoff(stopped.projectId);
  await f.service.goal('stop', { projectId: stopped.projectId }, origin);
  const live = await f.create({ problem: 'Live project', startGoal: true });
  await waitKickoff(live.projectId);

  const initial = await f.service.workspaceDashboard.current(guard, 'surface-order');
  assert.equal(initial.state, 'active');
  assert.equal(initial.projectId, live.projectId);
  const initialOrder = initial.projects.map(p => ({ projectId: p.projectId, state: p.state }));
  assert.deepEqual(initialOrder, [
    { projectId: live.projectId, state: 'active' },
    { projectId: stopped.projectId, state: 'stopped' },
    { projectId: paused.projectId, state: 'paused' },
    { projectId: comp2.projectId, state: 'completed' },
    { projectId: comp1.projectId, state: 'completed' },
  ]);

  // Clicking the last completed project (comp1) must NOT jump it to the front!
  const selComp1 = await f.service.workspaceDashboard.select(comp1.projectId, guard, 'surface-order');
  assert.equal(selComp1.state, 'saved');
  assert.equal(selComp1.projectId, comp1.projectId);
  assert.deepEqual(selComp1.projects.map(p => ({ projectId: p.projectId, state: p.state })), initialOrder);

  // Clicking the paused project keeps the exact same order and stays selected on subsequent current() polls.
  const selPaused = await f.service.workspaceDashboard.select(paused.projectId, guard, 'surface-order');
  assert.equal(selPaused.state, 'saved');
  assert.equal(selPaused.projectId, paused.projectId);
  assert.deepEqual(selPaused.projects.map(p => ({ projectId: p.projectId, state: p.state })), initialOrder);
  const pollPaused = await f.service.workspaceDashboard.current(guard, 'surface-order');
  assert.equal(pollPaused.state, 'saved');
  assert.equal(pollPaused.projectId, paused.projectId);
  assert.deepEqual(pollPaused.projects.map(p => ({ projectId: p.projectId, state: p.state })), initialOrder);

  // Even when the active project is paused too (0 active projects), paused projects stay visible in dashboard.
  await f.service.goal('pause', { projectId: live.projectId }, origin);
  const afterAllPaused = await f.service.workspaceDashboard.current(guard, 'surface-fresh');
  assert.ok(['snapshot', 'saved'].includes(afterAllPaused.state), `expected snapshot or saved, got ${afterAllPaused.state}`);
  assert.ok(afterAllPaused.projects.some(p => p.projectId === paused.projectId && p.state === 'paused'));
  assert.ok(afterAllPaused.projects.some(p => p.projectId === live.projectId && p.state === 'paused'));
});

test('after deferred restart with 0 active projects, pausing one project still exposes all paused/blocked/completed projects in dashboard (never unavailable)', async t => {
  const f = await fixture(t), guard = () => true;
  const waitKickoff = async projectId => {
    for (let i = 0; i < 100; i++) {
      const g = await f.service.goal('status', { projectId }, origin);
      if (!g.sendInFlight && g.send?.state === 'accepted') return g;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    return f.service.goal('status', { projectId }, origin);
  };
  const projPaused = await f.create({ problem: 'Will pause after restart', startGoal: true });
  await waitKickoff(projPaused.projectId);
  const projDeferred = await f.create({ problem: 'Remains deferred/blocked after restart', startGoal: true });
  await waitKickoff(projDeferred.projectId);
  const projCompleted = await f.create({ problem: 'Completed before restart', startGoal: true });
  const gComp = await waitKickoff(projCompleted.projectId);
  await f.service.mainGoal('complete', {
    projectId: projCompleted.projectId, goalId: gComp.goalId, generation: gComp.generation, factIds: ['aaaaaaaaaaaaaaaa'],
  }, projCompleted.context);

  // Add an unrelated damaged project dir on disk and restart with deferHistoricalWork: true.
  const brokenDir = path.join(f.dataDir, 'research/projects/project-damaged-other');
  await fs.mkdir(brokenDir, { recursive: true });
  await fs.writeFile(path.join(brokenDir, 'project.json'), '{not-valid-json');
  await f.service.dispose();

  const reopened = await createProjectService(f.sdk, {
    contexts: f.contexts,
    profiles: f.profiles,
    research: f.research,
    createCore: () => f.core,
    literature: { search: async () => ({ results: [] }) },
    deferHistoricalWork: true,
  });
  t.after(() => reopened.dispose());

  // User pauses projPaused directly after restart (leaving 0 active projects, 1 paused, 1 deferred/blocked, 1 completed, 1 damaged).
  const pausedGoal = await reopened.mainGoal('pause', { projectId: projPaused.projectId }, projPaused.context);
  assert.equal(pausedGoal.state, 'paused');

  const cur = await reopened.workspaceDashboard.current(guard, 'surface-restarted');
  assert.equal(cur.state, 'saved', `expected saved catalog, got ${JSON.stringify(cur)}`);
  assert.ok(Array.isArray(cur.projects) && cur.projects.length === 3, `expected all 3 healthy projects, got ${JSON.stringify(cur.projects)}`);
  const byId = new Map(cur.projects.map(p => [p.projectId, p.state]));
  assert.equal(byId.get(projPaused.projectId), 'paused');
  assert.equal(byId.get(projDeferred.projectId), 'blocked');
  assert.equal(byId.get(projCompleted.projectId), 'completed');

  // Switching between paused and completed projects must also succeed when baseCurrent is unavailable.
  const selComp = await reopened.workspaceDashboard.select(projCompleted.projectId, guard, 'surface-restarted');
  assert.equal(selComp.state, 'saved');
  assert.equal(selComp.projectId, projCompleted.projectId);
});
