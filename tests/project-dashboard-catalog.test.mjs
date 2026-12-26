import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import {
  DASHBOARD_CATALOG_LIMIT,
  buildDashboardCatalog,
  buildDashboardProjectEntry,
  isHistoricalOrDerivedCandidateViewable,
  selectDefaultFallbackRootId,
} from '../packages/hana-math/project/dashboard-catalog.mjs';
import { dashboardSelection } from '../packages/hana-math/dashboard-request.mjs';
import { liveChannels } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { directorAccess, proofCore, completeDashboardGoal } from './helpers/dashboard-objective.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

const unavailable = { state: 'unavailable' };
const OVERVIEW_SELECTION = dashboardSelection('/api/overview');
const stamp = {
  appId: 'hana-math',
  agentId: null,
  document: null,
  principal: {
    kind: 'app',
    appId: 'hana-math',
    credentialKind: 'app_surface_session',
    connectionKind: 'local',
    credentialId: 'fixture-catalog',
  },
};

async function createOverviewFrameCore(t, sdk, dataDir) {
  const pkgRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-catalog-frame-pkg-')));
  t.after(() => fs.rm(pkgRoot, { recursive: true, force: true }));
  for (const [name, content] of Object.entries({
    'dependencies/python/bin/python3': 'Fixture, never executed',
    'dependencies/runtime.json': JSON.stringify({
      schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3',
    }),
    'runtime/research_entry.py': '# unused',
    'runtime/research_read_frame.py': '# unused',
    'engine/src/hana_math_engine/research.py': '# unused',
  })) {
    const file = path.join(pkgRoot, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, { mode: 0o700 });
  }
  const appCore = createAppResearchCore(sdk, { packageRoot: pkgRoot });
  t.after(() => appCore.dispose());
  const receipts = new Map();
  const sha = bytes => createHash('sha256').update(bytes).digest();
  sdk.runtime = {
    async start(input) {
      const file = key => path.join(input.cwd, `${key}.frame`);
      const state = await fs.readFile(file('state'));
      const request = JSON.parse((await fs.readFile(file('request'))).subarray(0, state.readUInt32BE(33)));
      const projectId = request.context.projectId;
      const { terminal, view, kind } = request.arguments;
      let payload;
      try {
        await fs.access(path.join(dataDir, 'context/projects', projectId, 'shared'));
        const result = {
          projectId,
          ...(terminal ? { inventoryRevision: 'd'.repeat(64) } : {}),
        };
        if (request.operation === 'dashboard_factgraph') {
          result.asOf = 'd'.repeat(64);
          result.graph = {
            nodes: [{ id: 'a'.repeat(16), author: 'fixture', problem_id: projectId, statement: 'Claim',
              proof: `Proof for ${projectId}`, intuition: '', predecessors: [], depth: 0 }],
            edges: [], max_depth: 0,
          };
        } else if (view === 'channel' && kind === 'direction') {
          result.data = { kind, count: 1, entries: [{ claim: `Memory for ${projectId}` }] };
        } else if (view === 'overview') {
          result.data = {
            project: projectId,
            facts: 1,
            facts_with_predecessors: 0,
            facts_by_author: { fixture: 1 },
            verdicts: {},
            updated_at: 1700000000,
            channel_counts: Object.fromEntries(liveChannels.map(kind => [kind, kind === 'direction' ? 1 : 0])),
          };
        }
        payload = { schemaVersion: 1, requestId: request.requestId, ok: true, result };
      } catch {
        payload = { schemaVersion: 1, requestId: request.requestId, ok: false, error: { code: 'not_found', message: 'shared dir missing' } };
      }
      const bytes = Buffer.from(JSON.stringify(payload));
      const frame = Buffer.alloc(1 << 20);
      bytes.copy(frame);
      state[8] = 3;
      state.writeUInt32BE(bytes.length, 33);
      sha(bytes).copy(state, 37);
      sha(state.subarray(0, 69)).copy(state, 69);
      await fs.writeFile(file('result'), frame);
      await fs.writeFile(file('state'), state);
      const receipt = { runtimeId: request.requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
      receipts.set(receipt.runtimeId, receipt);
      return receipt;
    },
    async get(id) { return receipts.get(id); },
    watch() { assert.fail('fixture runtime already exited'); },
    stop() { assert.fail('fixture runtime already exited'); },
  };
  return options => appCore.createCore(options);
}

async function waitGoalKickoff(t, service, projectId) {
  await t.waitFor(async () => {
    const goal = await service.goal('status', { projectId }, origin);
    assert.equal(goal.sendInFlight, false);
    assert.equal(goal.lastSend?.state, 'accepted');
  }, { interval: 5 });
}

function apiFor(service) {
  const routes = new Map();
  const register = (name, handler) => routes.set(name, handler);
  registerWorkspaceDashboardRoutes({ get: register, post: register }, service.workspaceDashboard);
  return async (suffix = '/current', { projectId, generation, auth = stamp, signal, query = '' } = {}) => {
    const name = '/workspace-monitor' + suffix;
    const raw = new Request('http://fixture.invalid' + name + query, {
      signal,
      ...(suffix === '/select' ? { method: 'POST', body: JSON.stringify({ projectId }) } : {}),
      headers: generation ? { 'x-hana-math-monitor-generation': generation } : {},
    });
    const result = await routes.get(name)({ req: { raw }, get: () => auth });
    return { status: result.status, body: await result.json() };
  };
}

test('project access when the unfiltered session list exceeds the RPC limit', async t => {
  function limitSessionList(sdk) {
    const list = sdk.sessions.list;
    sdk.sessions.list = async query => {
      if (!query?.agentId) throw Object.assign(new Error('Unfiltered session list too large'), { code: 'APP_RPC_MESSAGE_TOO_LARGE' });
      return list(query);
    };
  }

  await t.test('ordinary project creation reaches ready', async t => {
    const f = await fixture(t);
    limitSessionList(f.sdk);
    const project = await f.create();
    assert.equal(project.status.state, 'ready');
  });

  let coreFactory;
  const f = await fixture(t, { directorAccess, createCore: opts => coreFactory(opts) });
  coreFactory = await createOverviewFrameCore(t, f.sdk, f.dataDir);
  const { projectId } = await f.create({ problem: 'Existing dashboard project', researchers: [], capacity: 1 });
  limitSessionList(f.sdk);

  await t.test('another external assistant can list the project', async () => {
    const assistant = { callToken: 'assistant-token', sessionId: 'assistant', sessionPath: '/fixture/assistant.jsonl' };
    f.host.set(assistant.sessionPath, { sessionId: assistant.sessionId, path: assistant.sessionPath, ownerPluginId: null, lifecycle: 'active' });
    const listed = await f.service.list(assistant);
    assert.deepEqual(listed.projects.map(row => row.projectId), [projectId]);
  });

  await t.test('an internal refiner cannot list projects as an external assistant', async () => {
    const refiner = { callToken: 'refiner-token', sessionId: 'refiner', sessionPath: '/fixture/refiner.jsonl' };
    f.host.set(refiner.sessionPath, {
      sessionId: refiner.sessionId, path: refiner.sessionPath, agentId: 'saved-refiner',
      namespace: 'home', visibility: 'public', ownerPluginId: 'hana-math', lifecycle: 'active',
    });
    assert.deepEqual((await f.service.list(refiner)).projects, []);
  });

  await t.test('the workspace can read the current project overview', async () => {
    f.host.delete(origin.sessionPath);
    const api = apiFor(f.service);
    const current = await api();
    assert.equal(current.body.state, 'active');
    assert.equal(current.body.projectId, projectId);
    const overview = await api('/api/overview', { generation: current.body.generation });
    assert.equal(overview.status, 200);
    assert.equal(overview.body.project, projectId);
  });
});

test('current preserves canonical group ordering with saved-follow fallback', async t => {
  const f = await fixture(t, { directorAccess, coreCall: proofCore, recoveryIdle: true }), guard = () => true;

  const emptyCur = await f.service.workspaceDashboard.current(guard, 'surface-order');
  assert.equal(emptyCur.state, 'idle');

  const activeProj = await f.create({ problem: 'Active group project', title: 'Alpha Active', researchers: [], capacity: 1 });
  const singleCur = await f.service.workspaceDashboard.current(guard, 'surface-order');
  assert.equal(singleCur.state, 'active');
  assert.equal(singleCur.projectId, activeProj.projectId);
  assert.equal(singleCur.projects, undefined, 'single catalog item omits projects array');

  // Build all 4 groups: active, paused, completed, and an unmanaged next-gen (idleForked) project.
  const completedProj = await f.create({ problem: 'Completed group project', title: 'Delta Done', researchers: [], capacity: 1 });
  await completeDashboardGoal(f, completedProj);

  const pausedProj = await f.create({ problem: 'Paused group project', title: 'Beta Paused', researchers: [], capacity: 1 });
  await f.service.goal('pause', { projectId: pausedProj.projectId }, origin);

  const forkedIdle = await f.create({ problem: 'Forked idle project', title: 'Gamma Fork', startGoal: false });
  // Mark forkedIdle as a derived primary project before reopening.
  await f.service.dispose();
  const forkedMetaPath = path.join(f.dataDir, 'research/projects', forkedIdle.projectId, 'project.json');
  const forkedMeta = JSON.parse(await fs.readFile(forkedMetaPath, 'utf8'));
  forkedMeta.derivedFrom = {
    sourceProjectId: completedProj.projectId,
    sourceArtifactId: 'pa-fork-idle-1',
    sourceContentHash: 'a'.repeat(64),
    mode: 'derive_new_goal',
    createdAt: 1000,
  };
  await fs.writeFile(forkedMetaPath, JSON.stringify(forkedMeta) + '\n');
  const reopened = await createProjectService(f.sdk, {
    contexts: f.contexts,
    profiles: f.profiles,
    research: f.research,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  t.after(() => reopened.dispose());

  // Re-activate activeProj so group 1 (active) is populated alongside paused, idleForked, completed.
  await reopened.goal('resume', { projectId: activeProj.projectId }, origin);
  await waitGoalKickoff(t, reopened, activeProj.projectId);

  const multiCur = await reopened.workspaceDashboard.current(guard, 'surface-order');
  assert.equal(multiCur.state, 'active');
  assert.equal(multiCur.projectId, activeProj.projectId);
  assert.deepEqual(
    multiCur.projects.map(p => ({ projectId: p.projectId, role: p.role, state: p.state })),
    [
      { projectId: activeProj.projectId, role: 'parent', state: 'active' },
      { projectId: pausedProj.projectId, role: 'parent', state: 'paused' },
      { projectId: forkedIdle.projectId, role: 'parent', state: 'idle' },
      { projectId: completedProj.projectId, role: 'parent', state: 'completed' },
    ],
  );
  // Multi-root labels carry #xxxx prefix.
  assert.match(multiCur.projects[0].label, /^#[0-9a-f]{4} Alpha Active$/);
  assert.match(multiCur.projects[1].label, /^#[0-9a-f]{4} Beta Paused$/);

  assert.deepEqual(await reopened.workspaceDashboard.current(guard, 'surface-order'), multiCur);

  // Pause activeProj, explicitly follow completedProj, and reopen so no in-process terminal snapshot exists:
  // default fallback (!baseReadable) must prefer savedFollowChoice over paused/idleForked roots!
  await reopened.goal('pause', { projectId: activeProj.projectId }, origin);
  await reopened.dashboardFollow({ projectId: completedProj.projectId }, origin);
  await reopened.dispose();
  const reopenedFallback = await createProjectService(f.sdk, {
    contexts: f.contexts,
    profiles: f.profiles,
    research: f.research,
    createCore: () => ({ call: async () => ({}), dispose: async () => ({ confirmed: true }) }),
    literature: { search: async () => ({ results: [] }) },
  });
  t.after(() => reopenedFallback.dispose());
  const fallback = await reopenedFallback.workspaceDashboard.current(guard, 'surface-fallback');
  assert.equal(fallback.state, 'saved');
  assert.equal(fallback.projectId, completedProj.projectId, 'savedFollowChoice preferred among fallback roots');
  // Catalog order remains canonical: paused (pausedProj has newer authorization.at than activeProj) -> idleForked -> completed.
  assert.deepEqual(
    fallback.projects.map(p => ({ projectId: p.projectId, state: p.state })),
    [
      { projectId: pausedProj.projectId, state: 'paused' },
      { projectId: activeProj.projectId, state: 'paused' },
      { projectId: forkedIdle.projectId, state: 'idle' },
      { projectId: completedProj.projectId, state: 'completed' },
    ],
  );
});

test('dashboard routes read a paused project with an archived Main and retired agent, then switch back to live', async t => {
  let coreFactory;
  const f = await fixture(t, { directorAccess, createCore: opts => coreFactory(opts) });
  coreFactory = await createOverviewFrameCore(t, f.sdk, f.dataDir);
  const { projectId, context } = await f.create({ problem: 'Historical project', researchers: [], capacity: 1 });
  await f.service.goal('pause', { projectId }, origin);
  await f.service.dispose();

  // Give the historical Main its own Host identity, separate from the live project's agent.
  const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const meta = JSON.parse(await fs.readFile(file, 'utf8'));
  const session = f.host.get(context.sessionPath);
  const main = f.agents.find(a => a.id === session.agentId);
  f.agents.push({ ...main, id: 'retired-main', state: 'retired', deletedAt: 1 });
  for (const row of [meta.main, meta.main.selection, meta.main.creation, session]) row.agentId = 'retired-main';
  session.lifecycle = 'archived';
  await fs.writeFile(file, JSON.stringify(meta) + '\n');
  await f.open();
  const live = await f.create({ problem: 'Live project', researchers: [], capacity: 1 });

  const api = apiFor(f.service);
  const current = await api();
  assert.equal(current.status, 200);
  assert.equal(current.body.projectId, live.projectId);
  assert.deepEqual(current.body.projects?.map(p => [p.projectId, p.state]), [[live.projectId, 'active'], [projectId, 'paused']]);
  const selected = await api('/select', { projectId });
  assert.equal(selected.status, 200);
  assert.equal(selected.body.state, 'saved');
  assert.equal(selected.body.projectId, projectId);
  const { generation } = selected.body;
  const overview = await api('/api/overview', { generation });
  assert.equal(overview.status, 200);
  assert.equal(overview.body.project, projectId);
  const graph = await api('/api/factgraph', { generation });
  assert.equal(graph.status, 200);
  assert.equal(graph.body.nodes[0].proof, `Proof for ${projectId}`);
  const memory = await api('/api/channel/direction', { generation });
  assert.equal(memory.status, 200);
  assert.equal(memory.body.entries[0].claim, `Memory for ${projectId}`);

  const back = await api('/select', { projectId: live.projectId });
  assert.equal(back.status, 200);
  assert.equal(back.body.state, 'active');
  assert.equal(back.body.projectId, live.projectId);
  assert.equal((await api()).body.projectId, live.projectId);
  await f.service.dashboardUnfollow({ projectId }, origin);
  assert.deepEqual(await api('/select', { projectId }), { status: 403, body: unavailable });
});

test('select distinguishes forbidden vs unavailable, isolates surfaces, and read rechecks auth, disk, live flip, and generation', async t => {
  let coreFactory = null;
  const f = await fixture(t, { directorAccess, createCore: opts => coreFactory(opts) }), guard = () => true;
  coreFactory = await createOverviewFrameCore(t, f.sdk, f.dataDir);
  const projA = await f.create({ problem: 'Surface isolation A', title: 'Root A', researchers: [], capacity: 1 });
  const projB = await f.create({ problem: 'Surface isolation B', title: 'Root B', researchers: [], capacity: 1 });
  const projC = await f.create({ problem: 'Host session gone C', title: 'Root C', researchers: [], capacity: 1 });
  await f.service.goal('pause', { projectId: projC.projectId }, origin);

  // Select projA on surface-a and projC on surface-c while surface-b remains on default projB.
  const selA = await f.service.workspaceDashboard.select(projA.projectId, guard, 'surface-a');
  assert.equal(selA.state, 'active');
  assert.equal(selA.projectId, projA.projectId);
  const selC = await f.service.workspaceDashboard.select(projC.projectId, guard, 'surface-c');
  assert.equal(selC.state, 'saved');
  assert.equal(selC.projectId, projC.projectId);
  const curB = await f.service.workspaceDashboard.current(guard, 'surface-b');
  assert.equal(curB.state, 'active');
  assert.equal(curB.projectId, projB.projectId);

  // Positive scoped and default reads succeed with real dashboardSelection('/api/overview') before any mutation.
  const readABefore = await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, selA.generation, guard, 'surface-a');
  assert.equal(readABefore.project, projA.projectId);
  const readCBefore = await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, selC.generation, guard, 'surface-c');
  assert.equal(readCBefore.project, projC.projectId);
  const readBBefore = await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, curB.generation, guard, 'surface-b');
  assert.equal(readBBefore.project, projB.projectId);

  // Unknown projectId -> forbidden; must NOT disturb surface-a or surface-b.
  const forbidden = await f.service.workspaceDashboard.select('project-00000000-0000-0000-0000-000000000000', guard, 'surface-a');
  assert.deepEqual(forbidden, { state: 'forbidden' });
  assert.equal((await f.service.workspaceDashboard.current(guard, 'surface-a')).projectId, projA.projectId);
  assert.equal((await f.service.workspaceDashboard.current(guard, 'surface-b')).projectId, projB.projectId);

  // Stale generation and another scoped surface's generation are rejected on read().
  assert.deepEqual(
    await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, 'stale-generation', guard, 'surface-a'),
    unavailable,
  );
  assert.deepEqual(
    await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, selC.generation, guard, 'surface-a'),
    unavailable,
  );
  assert.deepEqual(
    await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, selA.generation, guard, 'surface-c'),
    unavailable,
  );

  // Live -> paused state flip invalidates scoped read on surface-a while surface-b remains readable.
  await f.service.goal('pause', { projectId: projA.projectId }, origin);
  assert.deepEqual(
    await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, selA.generation, guard, 'surface-a'),
    unavailable,
    'live->paused state change must invalidate prior active generation',
  );
  assert.equal(
    (await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, curB.generation, guard, 'surface-b')).project,
    projB.projectId,
  );

  // Re-acquiring current on surface-a issues a new saved generation whose positive read succeeds.
  const savedA = await f.service.workspaceDashboard.current(guard, 'surface-a');
  assert.equal(savedA.state, 'saved');
  assert.equal(savedA.projectId, projA.projectId);
  assert.notEqual(savedA.generation, selA.generation);
  assert.equal(
    (await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, savedA.generation, guard, 'surface-a')).project,
    projA.projectId,
  );

  // A second surface stays quiet through both revocation and re-consent.
  const quiet = await f.service.workspaceDashboard.select(projA.projectId, guard, 'surface-quiet');
  assert.equal(quiet.projectId, projA.projectId);
  await f.service.dashboardUnfollow({ projectId: projA.projectId }, origin);
  assert.deepEqual(
    await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, savedA.generation, guard, 'surface-a'),
    unavailable,
    'revoked follow consent must invalidate scoped read',
  );
  assert.equal(
    (await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, curB.generation, guard, 'surface-b')).project,
    projB.projectId,
  );

  // Re-follow projA, verify positive read, then remove its shared dir on disk:
  // read() detects disk loss directly (without prior select()) and subsequent select() returns unavailable (not forbidden).
  await f.service.dashboardFollow({ projectId: projA.projectId }, origin);
  const dashboard = f.service.workspaceDashboard;
  assert.deepEqual(await dashboard.read(OVERVIEW_SELECTION, quiet.generation, guard, 'surface-quiet'), unavailable);
  const renewed = await dashboard.current(guard, 'surface-quiet');
  assert.notEqual(renewed.generation, quiet.generation);
  assert.equal((await dashboard.read(OVERVIEW_SELECTION, renewed.generation, guard, 'surface-quiet')).project, projA.projectId);
  assert.equal((await dashboard.read(OVERVIEW_SELECTION, curB.generation, guard, 'surface-b')).project, projB.projectId);
  const reselected = await f.service.workspaceDashboard.select(projA.projectId, guard, 'surface-a');
  assert.equal(reselected.projectId, projA.projectId);
  assert.equal(
    (await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, reselected.generation, guard, 'surface-a')).project,
    projA.projectId,
  );
  await fs.rm(path.join(f.dataDir, 'context/projects', projA.projectId, 'shared'), { recursive: true, force: true });
  assert.deepEqual(
    await f.service.workspaceDashboard.read(OVERVIEW_SELECTION, reselected.generation, guard, 'surface-a'),
    unavailable,
    'read() must reject and invalidate when shared dir disappears on disk',
  );
  assert.deepEqual(
    await f.service.workspaceDashboard.select(projA.projectId, guard, 'surface-a'),
    unavailable,
    'known project missing on disk must return unavailable',
  );
  assert.equal((await f.service.workspaceDashboard.current(guard, 'surface-b')).projectId, projB.projectId);

  // Host session disappears while disk remains intact -> select() forces Host refresh and returns unavailable (not forbidden).
  f.host.delete(projC.context.sessionPath);
  assert.deepEqual(
    await f.service.workspaceDashboard.select(projC.projectId, guard, 'surface-a'),
    unavailable,
    'known project whose Host session vanished must return unavailable after forced refresh',
  );
  assert.equal((await f.service.workspaceDashboard.current(guard, 'surface-b')).projectId, projB.projectId);
});

test('select allows historical and derived sources but rejects unrelated superseded projects', async t => {
  const f = await fixture(t, { directorAccess, recoveryIdle: true }), guard = () => true;
  const root1 = await f.create({ problem: 'Parent root 1', title: 'Parent One', researchers: [], capacity: 1 });
  const root2 = await f.create({ problem: 'Parent root 2', title: 'Parent Two', researchers: [], capacity: 1 });

  const hist = await f.create({ problem: 'Superseded gen1', title: 'Gen One', startGoal: false });
  const crossDerivedSrc = await f.create({ problem: 'Cross-lineage source', title: 'Origin Seed', startGoal: false });
  const unrelatedSuperseded = await f.create({ problem: 'Unrelated superseded', title: 'Other Sup', startGoal: false });
  await f.service.dispose();

  const patchMeta = async (projectId, mutate) => {
    const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
    const meta = JSON.parse(await fs.readFile(file, 'utf8'));
    mutate(meta);
    await fs.writeFile(file, JSON.stringify(meta) + '\n');
  };
  const lineageId = 'lin-parity-test';
  await patchMeta(root2.projectId, m => {
    m.goalLineageId = lineageId;
    m.workspaceGeneration = 2;
    m.supersedesProjectId = hist.projectId;
    m.derivedFrom = {
      sourceProjectId: hist.projectId,
      sourceArtifactId: 'pa-hist-gen1',
      sourceContentHash: 'b'.repeat(64),
      mode: 'supersede_goal',
      createdAt: 1000,
    };
  });
  await patchMeta(hist.projectId, m => {
    m.goalLineageId = lineageId;
    m.workspaceGeneration = 1;
    m.supersededByProjectId = root2.projectId;
    m.lifecycle = 'superseded';
    m.derivedFrom = {
      sourceProjectId: crossDerivedSrc.projectId,
      sourceArtifactId: 'pa-origin-seed',
      sourceContentHash: 'c'.repeat(64),
      mode: 'derive_new_goal',
      createdAt: 500,
    };
  });
  await patchMeta(crossDerivedSrc.projectId, m => {
    m.goalLineageId = 'lin-origin-seed';
    m.workspaceGeneration = 1;
  });
  await patchMeta(unrelatedSuperseded.projectId, m => {
    m.goalLineageId = 'lin-unrelated';
    m.workspaceGeneration = 1;
    m.supersededByProjectId = root1.projectId;
    m.lifecycle = 'superseded';
  });
  await fs.mkdir(path.join(f.dataDir, 'research/lineages'), { recursive: true });
  await fs.writeFile(path.join(f.dataDir, 'research/lineages', `${lineageId}.json`), JSON.stringify({
    schemaVersion: 1,
    goalLineageId: lineageId,
    activeProjectId: root2.projectId,
    activeWorkspaceGeneration: 2,
    generations: [
      { projectId: hist.projectId, workspaceGeneration: 1, status: 'superseded', supersededByProjectId: root2.projectId, sourceArtifactId: null },
      { projectId: root2.projectId, workspaceGeneration: 2, status: 'active', supersedesProjectId: hist.projectId, sourceArtifactId: 'pa-hist-gen1' },
    ],
  }) + '\n');

  const createCore = await createOverviewFrameCore(t, f.sdk, f.dataDir);
  const svc = await createProjectService(f.sdk, {
    contexts: f.contexts,
    profiles: f.profiles,
    research: f.research,
    createCore,
    literature: { search: async () => ({ results: [] }) },
  });
  t.after(() => svc.dispose());

  await svc.goal('resume', { projectId: root2.projectId }, origin);
  await waitGoalKickoff(t, svc, root2.projectId);
  await svc.goal('pause', { projectId: root1.projectId }, origin);

  const cur = await svc.workspaceDashboard.current(guard, 'surface-lin');
  assert.equal(cur.projectId, root2.projectId);
  assert.equal(cur.projects.some(p => p.projectId === hist.projectId), false, 'superseded gen is excluded from primary catalog');

  // getProjectLineage on root2 exposes historical generation & derived source as selectable.
  await svc.workspaceDashboard.select(root2.projectId, guard, 'surface-lin');
  const lin = await svc.workspaceDashboard.getProjectLineage(guard, 'surface-lin');
  assert.equal(lin.activeProjectId, root2.projectId);
  assert.equal(lin.historicalGenerations.length, 1);
  assert.equal(lin.historicalGenerations[0].projectId, hist.projectId);
  assert.equal(lin.historicalGenerations[0].selectable, true);
  assert.equal(lin.derivedFrom.sourceProjectId, hist.projectId);
  assert.equal(lin.derivedFrom.sourceSelectable, true);

  const lineagePath = path.join(f.dataDir, 'research/lineages', `${lineageId}.json`);
  const bytes = await fs.readFile(lineagePath);
  try {
    await fs.writeFile(lineagePath, '{');
    await assert.rejects(svc.workspaceDashboard.getProjectLineage(guard, 'surface-lin'), { code: 'LINEAGE_RECORD_INVALID' });
  } finally { await fs.writeFile(lineagePath, bytes); }
  // A read begun on the old selection must not appear on the new one.
  const read = fs.readFile;
  const during = t.mock.method(fs, 'readFile', async (file, ...args) => {
    if (file === lineagePath) {
      during.mock.restore(); syncBuiltinESMExports();
      const next = await svc.workspaceDashboard.select(root1.projectId, guard, 'switching');
      assert.equal(next.projectId, root1.projectId);
    }
    return read(file, ...args);
  });
  syncBuiltinESMExports();
  try { assert.deepEqual(await svc.workspaceDashboard.getProjectLineage(guard, 'switching'), unavailable); }
  finally { during.mock.restore(); syncBuiltinESMExports(); }

  // Historical generation of root2 IS selectable; hopping from selected hist to its cross-lineage derived source works
  // via select()'s selectedItem fallback (even though hist itself is superseded and not in primary catalog);
  // unrelated superseded project is forbidden.
  await svc.dashboardFollow({ projectId: crossDerivedSrc.projectId }, origin);
  const selHist = await svc.workspaceDashboard.select(hist.projectId, guard, 'surface-lin');
  assert.equal(selHist.projectId, hist.projectId);
  assert.equal(selHist.state, 'saved');
  const histLin = await svc.workspaceDashboard.getProjectLineage(guard, 'surface-lin');
  assert.equal(histLin.derivedFrom.sourceProjectId, crossDerivedSrc.projectId);
  const selCross = await svc.workspaceDashboard.select(crossDerivedSrc.projectId, guard, 'surface-lin');
  assert.equal(selCross.projectId, crossDerivedSrc.projectId);
  assert.equal(selCross.state, 'saved');
  assert.equal(
    (await svc.workspaceDashboard.read(OVERVIEW_SELECTION, selCross.generation, guard, 'surface-lin')).project,
    crossDerivedSrc.projectId,
  );
  assert.deepEqual(
    await svc.workspaceDashboard.select(unrelatedSuperseded.projectId, guard, 'surface-lin'),
    { state: 'forbidden' },
  );

  await svc.dashboardUnfollow({ projectId: crossDerivedSrc.projectId }, origin);
  assert.deepEqual(await svc.workspaceDashboard.read(OVERVIEW_SELECTION, selCross.generation, guard, 'surface-lin'), unavailable);
  assert.deepEqual(await svc.workspaceDashboard.select(unrelatedSuperseded.projectId, guard, 'surface-lin'), { state: 'forbidden' });
});

function makeItem(projectId, overrides = {}) {
  return {
    projectId,
    title: null,
    hiddenFromPrimary: false,
    superseded: false,
    staging: false,
    rootEligible: true,
    live: false,
    goalState: 'unmanaged',
    goalActivationOrder: 0,
    goalUpdatedAt: null,
    goalCompletedAt: null,
    updatedAt: null,
    createdAt: null,
    isForkedOrNextGen: false,
    ...overrides,
  };
}

test('pure dashboard-catalog enforces group order, intra-group tie-breakers, dedup, 31/32/33 cap, and labels', () => {
  // 1. Group order + intra-group tie-breakers
  const items = [
    makeItem('project-act-low', { title: 'Act Low', live: true, goalState: 'active', goalActivationOrder: 1, updatedAt: 500 }),
    makeItem('project-act-tie-b', { title: 'Act Tie B', live: true, goalState: 'active', goalActivationOrder: 2, updatedAt: 100 }),
    makeItem('project-act-tie-a', { title: 'Act Tie A', live: true, goalState: 'active', goalActivationOrder: 2, updatedAt: 100 }),
    makeItem('project-act-primary', { title: 'Primary Live', live: true, goalState: 'active', goalActivationOrder: 0, updatedAt: 1 }),
    makeItem('project-paused-old', { title: 'Paused Old', goalState: 'paused', goalUpdatedAt: 10 }),
    makeItem('project-stopped-mid', { title: 'Stopped Mid', goalState: 'stopped', goalUpdatedAt: 20 }),
    makeItem('project-blocked-new', { title: 'Blocked New', goalState: 'blocked', goalUpdatedAt: 30 }),
    makeItem('project-fork-old', { title: 'Fork Old', isForkedOrNextGen: true, updatedAt: 5 }),
    makeItem('project-fork-new', { title: 'Fork New', isForkedOrNextGen: true, updatedAt: 50 }),
    makeItem('project-done-old', { title: 'Done Old', goalState: 'completed', goalCompletedAt: 100 }),
    makeItem('project-done-new', { title: 'Done New', goalState: 'completed', goalCompletedAt: 200 }),
    makeItem('project-superseded', { title: 'Old Gen', hiddenFromPrimary: true, superseded: true }),
    makeItem('project-staging', { title: 'Staging', hiddenFromPrimary: true, staging: true }),
  ];

  const res = buildDashboardCatalog(items, 'project-act-primary', 'project-blocked-new');
  assert.deepEqual(res.projectIds, [
    'project-act-primary',
    'project-act-tie-a',
    'project-act-tie-b',
    'project-act-low',
    'project-blocked-new',
    'project-stopped-mid',
    'project-paused-old',
    'project-fork-new',
    'project-fork-old',
    'project-done-new',
    'project-done-old',
  ]);
  assert.equal(res.rootCount, 11);
  // Deduplication when primaryRootId === selectedProjectId produces identical list with zero duplicates
  const deduped = buildDashboardCatalog(items, 'project-act-primary', 'project-act-primary');
  assert.equal(new Set(deduped.projectIds).size, deduped.projectIds.length);

  // Fallback selection helpers
  assert.equal(selectDefaultFallbackRootId(items), 'project-blocked-new');
  assert.equal(selectDefaultFallbackRootId(items, 'project-done-old'), 'project-done-old');
  assert.equal(selectDefaultFallbackRootId(items, 'project-act-low'), 'project-blocked-new');

  // 2. 31 / 32 / 33 item boundary
  for (const count of [31, 32, 33]) {
    const many = Array.from({ length: count }, (_, idx) =>
      makeItem(`project-${String(idx).padStart(4, '0')}`, { goalState: 'completed', goalCompletedAt: 1000 - idx }));
    const cat = buildDashboardCatalog(many, null, null);
    assert.equal(cat.projectIds.length, Math.min(count, DASHBOARD_CATALOG_LIMIT));
    assert.equal(cat.entries.length, Math.min(count, DASHBOARD_CATALOG_LIMIT));
  }
  // 3. Single-root vs multi-root labels + UTF-8 64-byte truncation
  const untitled = makeItem('project-abcd1234', { goalState: 'paused' });
  const titled = makeItem('project-ef567890', { title: 'Curvature Bound', live: true, goalState: 'active' });
  const longTitled = makeItem('project-11223344', { title: '测'.repeat(30), goalState: 'completed' });
  assert.equal(buildDashboardProjectEntry(untitled, false).label, '主项目');
  assert.equal(buildDashboardProjectEntry(untitled, true).label, 'project-abcd1234');
  assert.equal(buildDashboardProjectEntry(titled, false).label, 'Curvature Bound');
  assert.equal(buildDashboardProjectEntry(titled, true).label, '#ef56 Curvature Bound');
  const truncatedLabel = buildDashboardProjectEntry(longTitled, false).label;
  assert.equal(truncatedLabel, '测'.repeat(20) + '…');
  const mixed = buildDashboardProjectEntry({ ...longTitled, title: 'A' + '测'.repeat(30) }, false).label;
  assert.equal(mixed, 'A' + '测'.repeat(20) + '…');
  assert.equal(Buffer.byteLength(mixed), 64);

  // 4. Intra-group tie-breakers (updatedAt/createdAt and projectId asc) and non-live fallback appending
  const tieItems = [
    makeItem('project-act-same-ord-older', { live: true, goalState: 'active', goalActivationOrder: 5, createdAt: 10 }),
    makeItem('project-act-same-ord-newer', { live: true, goalState: 'active', goalActivationOrder: 5, updatedAt: 20 }),
    makeItem('project-paused-b', { goalState: 'paused', createdAt: 50 }),
    makeItem('project-paused-a', { goalState: 'paused', createdAt: 50 }),
    makeItem('project-fork-b', { isForkedOrNextGen: true, createdAt: 40 }),
    makeItem('project-fork-a', { isForkedOrNextGen: true, createdAt: 40 }),
    makeItem('project-done-b', { goalState: 'completed', updatedAt: 30 }),
    makeItem('project-done-a', { goalState: 'completed', updatedAt: 30 }),
    makeItem('project-idle-primary', { goalState: 'unmanaged' }),
    makeItem('project-idle-selected', { goalState: 'unmanaged' }),
  ];
  const tieCat = buildDashboardCatalog(tieItems, 'project-idle-primary', 'project-idle-selected');
  assert.deepEqual(tieCat.projectIds, [
    'project-act-same-ord-newer',
    'project-act-same-ord-older',
    'project-paused-a',
    'project-paused-b',
    'project-fork-a',
    'project-fork-b',
    'project-done-a',
    'project-done-b',
    'project-idle-primary',
    'project-idle-selected',
  ]);

  // 5. Historical / derived viewability check (including selectedItem 3rd parameter for chained hops)
  const activeGen2 = { projectId: 'project-g2', staging: false, historyEligible: true, goalLineageId: 'lin-1', derivedSourceProjectId: 'project-src' };
  const histGen1 = { projectId: 'project-g1', staging: false, historyEligible: true, goalLineageId: 'lin-1', derivedSourceProjectId: 'project-grandparent' };
  const derivedSrc = { projectId: 'project-src', staging: false, historyEligible: true, goalLineageId: 'lin-other', derivedSourceProjectId: null };
  const grandparent = { projectId: 'project-grandparent', staging: false, historyEligible: true, goalLineageId: 'lin-grand', derivedSourceProjectId: null };
  const foreign = { projectId: 'project-foreign', staging: false, historyEligible: true, goalLineageId: 'lin-z', derivedSourceProjectId: null };
  assert.equal(isHistoricalOrDerivedCandidateViewable(histGen1, [activeGen2]), true);
  assert.equal(isHistoricalOrDerivedCandidateViewable(derivedSrc, [activeGen2]), true);
  assert.equal(isHistoricalOrDerivedCandidateViewable(grandparent, [activeGen2]), false);
  assert.equal(isHistoricalOrDerivedCandidateViewable(grandparent, [activeGen2], histGen1), true);
  assert.equal(isHistoricalOrDerivedCandidateViewable(foreign, [activeGen2], histGen1), false);
  assert.equal(isHistoricalOrDerivedCandidateViewable({ ...histGen1, historyEligible: false }, [activeGen2]), false);
});
