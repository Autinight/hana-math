// Live Core reads and snapshot export for the same synthetic project.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { dashboardSelection } from '../packages/hana-math/dashboard-request.mjs';
import { createWorkspaceSnapshotArchive } from '../packages/hana-math/workspace-snapshot-archive.mjs';
import { createAppResearchCore, createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { decodeSnapshot } from '../packages/hana-math/ui/dashboard/snapshot.mjs';
import { liveChannels } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { directorAccess, authorizeTeam } from './helpers/dashboard-objective.mjs';
import { fixture, origin, initialCollaboration } from './helpers/project-service-fixture.mjs';

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('..', import.meta.url));
const python = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';
const posixOnly = { skip: process.platform === 'win32', timeout: 30000 };
const managed = process.platform === 'darwin' && process.arch === 'arm64';

const SEED_SCRIPT = String.raw`import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine.core.global_memory import GlobalMemory

data_dir = Path(sys.argv[2])
project_id = sys.argv[3]
shared = data_dir / 'context/projects' / project_id / 'shared'
shared.mkdir(parents=True, exist_ok=True)
fg, gm = FactGraph(shared), GlobalMemory(shared)
f1 = fg.add(problem_id=project_id, author='Iris', statement='Synthetic base lemma $x^2 \\ge 0$', proof='Trivial proof for f1.')
f2 = fg.add(problem_id=project_id, author='Sage', statement='Synthetic corollary', proof='Follows from f1.', predecessors=[f1])
e1 = gm.append('conclusion', 'Draft theorem for sg-step-1', 'Full proof draft 1', 'Iris', links={'subgoal': 'sg-step-1'})
e2 = gm.append('conclusion', 'Open candidate for sg-step-2', 'Draft proof 2', 'Sage', links={'subgoal': 'sg-step-2'})
gm.append('verification', 'Verified f1', 'Approved', 'verifier', verdict='correct', fact_id=f1)
gm.set_status(e1, 'verified', fact_id=f1)

print(json.dumps({'f1': f1, 'f2': f2, 'e1': e1, 'e2': e2}))`;

async function seededDashboard(t) {
  const pkg = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2e-pkg-')));
  t.after(() => fs.rm(pkg, { recursive: true, force: true }));
  await fs.cp(path.join(REPO, 'engine/src'), path.join(pkg, 'engine/src'), {
    recursive: true, filter: p => !p.includes('__pycache__') && !p.endsWith('.pyc'),
  });
  await fs.mkdir(path.join(pkg, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(pkg, 'dependencies/python/bin/python3'), 'fixture runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(pkg, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3',
  }));
  await fs.mkdir(path.join(pkg, 'runtime'));
  for (const name of ['research_entry.py', 'research_read_frame.py']) {
    await fs.copyFile(path.join(REPO, 'packages/hana-math/runtime', name), path.join(pkg, 'runtime', name));
  }

  let f, appCore;
  const receipts = new Map();
  f = await fixture(t, {
    directorAccess,
    createCore({ taskId }) {
      return appCore ? appCore.createCore({ taskId }) : createResearchRuntime(f.sdk, { taskId, packageRoot: pkg, platform: 'darwin', arch: 'arm64' });
    },
  });
  if (managed) {
    appCore = createAppResearchCore(f.sdk, { packageRoot: pkg });
    t.after(() => appCore.dispose());
  }

  f.sdk.runtime = {
    async start(cmd) {
      const isFrame = cmd.args[3]?.endsWith('research_read_frame.py');
      const requestId = isFrame ? cmd.args[5] : JSON.parse(await fs.readFile(cmd.args[4], 'utf8')).requestId;
      await run(python, cmd.args, { cwd: cmd.cwd, timeout: 15000 });
      const receipt = { runtimeId: requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
      receipts.set(requestId, receipt);
      return receipt;
    },
    async get(id) { return receipts.get(id); },
    async stop(id) { return receipts.get(id); },
    watch() { assert.fail('Terminal fixture receipt needs no watch'); },
  };

  const p = await f.create({ problem: 'Synthetic 2E problem', researchers: [], capacity: 1 });
  const seeded = JSON.parse((await run(python, ['-I', '-S', '-B', '-c', SEED_SCRIPT, path.join(pkg, 'engine/src'), f.dataDir, p.projectId], { timeout: 15000 })).stdout);
  return { f, p, seeded };
}

test('archiving a project leaves its proof discoverable and archiving the proof survives a change of version', { skip: !managed }, async t => {
  const { f, p: { projectId, main }, seeded } = await seededDashboard(t);
  const ui = input => f.service.workspaceDashboard.libraryRequest(input, () => true, 'library');
  const browse = () => f.service.library({ action: 'list' }, origin);
  const extract = options => f.service.proofArtifacts.extract({
    projectId, artifactKind: 'independent_result', createdBy: 'creator', targetStatement: 'Synthetic corollary', ...options,
  });
  const { artifact } = await extract({ rootFactIds: [seeded.f2] });
  await ui({ action: 'archive', projectId });
  const visible = await browse();
  assert.equal(visible.projects.length, 0);
  assert.deepEqual(visible.artifacts.map(a => a.artifactId), [artifact.artifactId]);
  assert.equal((await f.service.goal('status', { projectId }, origin)).state, 'active');

  await ui({ action: 'archive', projectId, artifactId: artifact.artifactId });
  const { artifact: revised } = await extract({ rootFactIds: [seeded.f1, seeded.f2], artifactFamilyId: artifact.artifactFamilyId });
  await ui({ action: 'restore', projectId, archived: true });
  assert.equal((await browse()).artifacts.length, 0);
  const archive = await ui({ action: 'list', archived: true });
  assert.deepEqual(archive.artifacts.map(a => a.artifactId), [revised.artifactId]);

  await f.service.dispose();
  f.host.delete(main.sessionPath);
  await f.open();
  const proof = await ui({ action: 'read', projectId, artifactId: revised.artifactId, archived: true });
  assert.deepEqual(proof.roots.map(root => root.factId).sort(), [seeded.f1, seeded.f2].sort());
});

test('active successor can open its inherited graph, then overview and memory on the same dashboard', { skip: !managed }, async t => {
  const { f, p, seeded } = await seededDashboard(t);
  await f.service.goal('pause', { projectId: p.projectId }, origin);
  const { artifact } = await f.service.proofArtifacts.extract({
    projectId: p.projectId, rootFactIds: [seeded.f2], artifactKind: 'independent_result',
    targetStatement: 'Synthetic corollary', createdBy: 'creator',
  });
  const { projectId } = await f.service.forkFromProof({
    sourceProjectId: p.projectId, sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal', confirmSupersede: true, idempotencyKey: 'dashboard-successor',
  }, origin);
  await authorizeTeam(f, { projectId });
  await f.service.goal('start', { projectId, authorized: true }, origin);
  const dashboard = f.service.workspaceDashboard;
  const scope = await dashboard.current(() => true);
  assert.equal(scope.projectId, projectId);
  assert.equal(scope.state, 'active');
  const read = path => dashboard.read(dashboardSelection(path), scope.generation, () => true);
  const graph = await read('/api/factgraph');
  const overview = await read('/api/overview');
  const memory = await read('/api/channels');
  assert.deepEqual(graph.provenance, {
    parentProjectId: p.projectId, seedMode: 'closure_dag', seedFactIds: [seeded.f1, seeded.f2].sort(),
    invalidatedSeedFactIds: [], imports: [],
  });
  assert.deepEqual(graph.edges, [{ source: seeded.f1, target: seeded.f2 }]);
  assert.equal(overview.project, projectId);
  assert.equal(overview.facts, 2);
  assert.deepEqual(memory.channels.map(c => c.kind), liveChannels);
});

test('overview, memory and exported facts belong to the selected Objective project', posixOnly, async (t) => {
  const { f, p, seeded } = await seededDashboard(t);
  const initial = await initialCollaboration(f, p.projectId);

  const { objectiveId } = await f.service.invokeObjective('objective', {
    action: 'create', title: 'Base step', statement: 'Prove the base lemma.',
  }, p.context);
  const reader = await f.service.authorizeDashboardView({ projectId: p.projectId }, origin);

  const ov1 = await reader({ view: 'overview' }, () => true);
  const [free] = initial.objectives;
  assert.deepEqual(ov1.collaboration.objectives.map(o => o.objectiveId).sort(), [free.objectiveId, objectiveId].sort());
  assert.deepEqual(ov1.collaboration.objectives.find(o => o.objectiveId === free.objectiveId), free);
  assert.equal(ov1.workers, undefined);
  assert.deepEqual(ov1.team, { capacity: 1, remaining: 1, members: [] });
  assert.equal(ov1.researchMode, 'default');
  await f.service.setResearchMode({ projectId: p.projectId, researchMode: 'focused' }, origin);
  const switched = await reader({ view: 'overview' }, () => true);
  assert.equal(switched.researchMode, 'focused');
  assert.deepEqual(switched.collaboration, ov1.collaboration);
  assert.equal(ov1.verdicts.correct, 1);
  assert.equal(ov1.channel_counts.conclusion, 2);

  const fg = await reader({ view: 'factgraph' }, () => true);
  assert.equal(fg.nodes.length, 2);
  assert.equal(fg.edges.length, 1);
  assert.deepEqual(fg.edges, [{ source: seeded.f1, target: seeded.f2 }]);

  const ch = await reader({ view: 'channel', kind: 'conclusion' }, () => true);
  assert.equal(ch.count, 2);
  const e1 = ch.entries.find(e => e.id === seeded.e1);
  const e2 = ch.entries.find(e => e.id === seeded.e2);
  assert.equal(e1.status, 'verified');
  assert.equal(e1.fact_id, seeded.f1);
  assert.deepEqual(e1.links, { subgoal: 'sg-step-1' });
  assert.equal(e2.status, 'unverified');
  assert.deepEqual(e2.links, { subgoal: 'sg-step-2' });

  // Export binds the Objective snapshot to the verified facts.
  const snap = await f.service.dashboardSnapshot({ projectId: p.projectId }, origin);
  const decoded = decodeSnapshot({ encoding: 'base64', content: snap.bytes.toString('base64') });
  assert.equal(decoded.projectId, p.projectId);
  assert.equal(decoded.graph.nodes.length, 2);
  assert.deepEqual(decoded.collaboration, ov1.collaboration);
  assert.equal(Object.hasOwn(decoded.graph, 'subgoals'), false);
});

test('Legacy snapshot compatibility: WorkspaceSnapshotArchive validates archived subgoal_counts, subgoals, and subgoal_edges and rejects tampering', async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2e-archive-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createContextStore(dir);
  const archive = createWorkspaceSnapshotArchive(store);
  const f1 = '0123456789abcdef';
  const endedAt = 1760000000123;
  const meta = { projectId: 'project-2e-arch', endedAt, scopeSeal: 'a'.repeat(64), inventoryRevision: 'b'.repeat(64) };
  const subgoals = [
    {
      id: 'sg-1', title: 'Solved step', status: 'solved', description: 'Done',
      dependsOnFactIds: [], dependsOnSubgoalIds: [], solvedFactIds: [f1],
      abandonedReason: null, delegatedProjectId: null, reopenCount: 0, depth: 0,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
    },
    {
      id: 'sg-2', title: 'Active step', status: 'active', description: 'Next',
      dependsOnFactIds: [f1], dependsOnSubgoalIds: ['sg-1'], solvedFactIds: [],
      abandonedReason: null, delegatedProjectId: null, reopenCount: 0, depth: 1,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
    },
  ];
  const subgoal_edges = [
    { source: f1, target: 'sg-2', kind: 'fact_to_subgoal' },
    { source: 'sg-1', target: 'sg-2', kind: 'subgoal_to_subgoal' },
    { source: 'sg-1', target: f1, kind: 'subgoal_solved_by' },
  ];
  const channelCounts = Object.fromEntries(liveChannels.map(k => [k, 0]));
  const roles = ['result', 'result', 'result', 'result', 'judgment', 'judgment', 'deadend', 'deadend', 'verify', 'strategy', 'strategy'];
  const panels = {
    '/api/overview': {
      project: meta.projectId, researchMode: 'focused', facts: 1, facts_with_predecessors: 0, facts_by_author: { 'Iris': 1 },
      channel_counts: channelCounts, verdicts: {}, updated_at: endedAt / 1000,
      subgoal_counts: { active: 1, solved: 1, abandoned: 0, delegated: 0, total: 2 },
    },
    '/api/factgraph': {
      nodes: [{ id: f1, author: 'Iris', problem_id: meta.projectId, statement: 'Stmt', proof: 'Proof', intuition: '', predecessors: [], depth: 0 }],
      edges: [], max_depth: 0, subgoals, subgoal_edges,
      provenance: { parentProjectId: 'project-source', seedFactIds: [f1], imports: [],
        seedMode: 'closure_dag', invalidatedSeedFactIds: [f1] },
    },
    '/api/channels': { channels: liveChannels.map((kind, i) => ({ kind, role: roles[i], count: 0 })) },
    ...Object.fromEntries(liveChannels.map(kind => [`/api/channel/${kind}`, { kind, count: 0, entries: [] }])),
  };

  await archive.publish({ ...meta, panels }, () => true);
  const reloaded = createWorkspaceSnapshotArchive(store);
  const ticket = await reloaded.load();
  assert.equal(ticket.projectId, meta.projectId);
  const ov = reloaded.read(ticket, { view: 'overview' }, () => true);
  assert.equal(ov.researchMode, 'focused');
  assert.deepEqual(ov.subgoal_counts, { active: 1, solved: 1, abandoned: 0, delegated: 0, total: 2 });
  const fg = reloaded.read(ticket, { view: 'factgraph' }, () => true);
  assert.equal(fg.subgoals.length, 2);
  assert.deepEqual(fg.provenance, panels['/api/factgraph'].provenance);

  // Tampered subgoal_counts mismatch with graph subgoals is rejected
  const badPanels = structuredClone(panels);
  badPanels['/api/overview'].subgoal_counts.active = 99;
  badPanels['/api/overview'].subgoal_counts.total = 100;
  const badDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synthetic-2e-bad-')));
  t.after(() => fs.rm(badDir, { recursive: true, force: true }));
  const badArchive = createWorkspaceSnapshotArchive(createContextStore(badDir));
  const badMode = structuredClone(panels);
  badMode['/api/overview'].researchMode = 'custom';
  await assert.rejects(badArchive.publish({ ...meta, panels: badMode }, () => true), { code: 'WORKSPACE_SNAPSHOT_INVALID' });
  await assert.rejects(
    badArchive.publish({ ...meta, panels: badPanels }, () => true),
    { code: 'WORKSPACE_SNAPSHOT_INVALID' },
  );
});
