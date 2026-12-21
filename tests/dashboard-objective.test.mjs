// Real dispatcher + CoreAccess and dashboard, synthetic Host, submissions and verifier receipts.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createProjectWorkspaceDashboard } from '../packages/hana-math/project/workspace-dashboard.mjs';
import { createProjectCoreAccess } from '../packages/hana-math/project-core-access.mjs';
import { createWorkspaceSnapshotArchive } from '../packages/hana-math/workspace-snapshot-archive.mjs';
import { decodeSnapshot, decodeSnapshotFile } from '../packages/hana-math/ui/dashboard/snapshot.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

const src = fileURLToPath(new URL('../engine/src', import.meta.url));
const run = promisify(execFile);
const dispatch = `import sys, json
sys.path.insert(0, sys.argv[1])
from hana_math_engine.research import dispatch
print(json.dumps(dispatch(sys.argv[2], json.loads(sys.argv[3]))))`;
async function call(context, operation, args, dataDir, verification) {
  const request = { schemaVersion: 1, requestId: randomUUID(), context, operation, arguments: args, verification };
  const { stdout } = await run(process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12',
    ['-I', '-S', '-B', '-c', dispatch, src, dataDir, JSON.stringify(request)], { timeout: 10000 });
  const reply = JSON.parse(stdout);
  if (!reply.ok) throw Object.assign(new Error(reply.error.message), reply.error);
  return reply.result;
}

const guard = () => true;
const overview = { view: 'overview' }, graph = { view: 'factgraph' };

test('alternative addition, switch and notes refresh the live dashboard but not exported proof bytes', async t => {
  const f = await fixture(t), projectId = 'fixture-dashboard';
  const store = createContextStore(f.dataDir);
  const core = createProjectCoreAccess(f.sdk, { projectId, author: 'saved-main', onState() {},
    createCore: () => ({ call: (ctx, op, args) => call(ctx, op, args, f.dataDir), dispose: () => ({ confirmed: true }) }) });
  t.after(() => core.dispose());
  const main = { projectId, runId: `control-${randomUUID()}`, role: 'main', author: 'saved-main' };
  const read = (op, args) => call(main, op, args, f.dataDir);
  const worker = { projectId, runId: 'run-iris', workerId: 'person-' + 'a'.repeat(32), role: 'worker', author: 'Iris' };
  async function add(args) {
    const candidate = { objective_id: 'obj-1', ...args };
    const { candidateDigest, predecessorDigests } = await call(worker, 'prepare_submission', candidate, f.dataDir);
    return call(worker, 'fact_submit', candidate, f.dataDir, { candidateDigest, predecessorDigests, verifierSessionId: 'review',
      report: { verdict: 'correct', verification_report: { summary: 'fixture', critical_errors: [], gaps: [] }, repair_hints: '' } });
  }
  const { fact_id: a } = await add({ title: 'A', statement: 'Premise', proof: 'Immediate.' });
  const { fact_id: d, proof_id: p1 } = await add({ title: 'D', statement: '  Claim\n', proof: '  Via A.\n', predecessors: [a] });
  await assert.rejects(call(worker, 'dashboard_factgraph', {}, f.dataDir), { code: 'forbidden' });

  const meta = { projectId, collaboration: 'objective', schemaVersion: 2, state: 'ready', researchers: [],
    taskCreation: 'confirmed', taskSettlement: 'confirmed', startup: { state: 'accepted' },
    main: { state: 'ready', identityConfirmed: true }, creator: { sessionId: 'creator-stable', sessionPath: origin.sessionPath } };
  const project = { meta, core, mathematicalFences: new Set() };
  const index = { people: { iris: { romanName: 'Iris' } }, grants: { [projectId]: { root: projectId, capacity: 2,
    members: [{ id: 'iris', accepting: true }] } }, reservations: { lease: { id: 'lease', root: projectId, projectId, person: 'iris', cost: 2, attempt: 'run-iris' } } };
  const diagnostic = { projectId, workerId: 'iris', runId: 'run-iris', state: 'running', standby: true };
  const collaboration = { projectNotes: 'Route', objectives: [{ objectiveId: 'obj-1', title: 'Topic', statement: 'Question',
    notes: 'Notes', leader: 'Iris', members: ['Iris'], memory: [{ id: 'm-1', author: 'Iris', time: 123, content: 'Idea' }] }] };
  let reads = 0, owner = false, duringSnapshot;
  const dashboard = createProjectWorkspaceDashboard({ store, get: () => project,
    projects: new Map([[projectId, project]]), damaged: new Set(), workspaceCoreWrites: new WeakMap(), dashboardViewAdmissions: new WeakMap(),
    dashboardAdmissions: new WeakSet(), dashboardMemoryAdmissions: new WeakSet(), getGoalDashboard: () => null,
    live() {}, ready() {}, isDisposed: () => false,
    pool: { transaction: fn => fn({ index, load: async () => ({ displayName: 'Iris' }) }) },
    research: { projectWorkerDiagnostic: () => diagnostic, projectDashboardWriteState: () => ({ pending: false, endedAt: 0 }) },
    objectiveSnapshot: id => { assert.equal(id, projectId); return structuredClone(collaboration); },
    paperCreatorGuard: () => guard, authorize: () => owner ? 'creator' : 'main',
    queueCore: (_, operation, args, ctx) => {
      reads++;
      if (!ctx) return core.dashboardViewRead(operation, args, guard);
      if (operation === 'dashboard_memory') return core.dashboardMemory(args);
      duringSnapshot?.();
      return core.dashboardFactgraph(args);
    } });
  await assert.rejects(dashboard.dashboardSnapshot({ projectId }, origin), { code: 'PROJECT_OWNER_DENIED' });
  owner = true;
  dashboard.grantWorkspaceDashboard(project);
  const grant = dashboard.lookupWorkspaceGrant(project);
  await assert.rejects(grant.read(overview, () => false), { code: 'PROJECT_DASHBOARD_VIEW_DENIED' });
  assert.equal(reads, 0);
  const first = await grant.read(overview, guard);
  assert.equal(first.team.remaining, 0);
  assert.partialDeepStrictEqual(first.team.members[0], { objectiveId: 'obj-1', leader: true, status: 'standby' });
  diagnostic.verifying = true;
  collaboration.projectNotes = 'New route';
  const refreshed = await grant.read(overview, guard);
  assert.equal(reads, 1);
  assert.equal(refreshed.team.members[0].status, 'verifying');
  assert.deepEqual(refreshed.collaboration, collaboration);
  const initial = await grant.read(graph, guard);
  assert.equal((await grant.read(graph, guard)).asOf, initial.asOf);
  assert.equal(reads, 2);
  const publicOverview = await dashboard.dashboardOverview({ projectId }, origin);
  assert.deepEqual(publicOverview.collaboration, collaboration);
  assert.equal(publicOverview.team, undefined);
  const original = await read('dashboard_factgraph', { terminal: true });
  const { proof_id: p2 } = await add({ fact_id: d, proof: 'Independent.', intuition: 'Direct', external_refs: [{ key: 'ref' }] });
  const live = await grant.read(graph, guard);
  assert.notEqual(live.asOf, initial.asOf);
  const withAlternative = await grant.read(overview, guard);
  assert.equal(withAlternative.facts, 2);
  assert.deepEqual(withAlternative.verdicts, { correct: 3 });
  const page = await core.dashboardViewRead('dashboard_factgraph', { mode: 'index', terminal: true }, guard);
  assert.notEqual(page.inventoryRevision, original.inventoryRevision);
  assert.equal(page.asOf, live.asOf);
  assert.equal(page.page.total_edges, 1);
  assert.equal(page.page.nodes.find(n => n.id === d).proofs.length, 2);
  assert.doesNotMatch(JSON.stringify(page), /Independent|Via A|externalRefs/);
  const detail = await grant.read({ view: 'fact', factId: d }, guard);
  assert.deepEqual(detail.proofs, live.nodes.find(n => n.id === d).proofs);
  const file = await dashboard.dashboardSnapshot({ projectId }, origin);
  const endedAt = Date.now(), identity = { projectId, endedAt, scopeSeal: 'a'.repeat(64) };
  const panels = { '/api/overview': await grant.readSnapshot(overview, guard, endedAt),
    '/api/factgraph': await grant.readSnapshot(graph, guard, endedAt),
    '/api/channels': await grant.readSnapshot({ view: 'channels' }, guard, endedAt) };
  delete panels['/api/factgraph'].asOf;
  for (const { kind, count } of panels['/api/channels'].channels) {
    panels[`/api/channel/${kind}`] = count ? await grant.readSnapshot({ view: 'channel', kind }, guard, endedAt)
      : { kind, count: 0, entries: [] };
  }
  const archive = createWorkspaceSnapshotArchive(store);
  await archive.begin(identity, guard);
  await archive.publish({ ...identity, inventoryRevision: grant.snapshotRevision(endedAt), panels }, guard);
  await read('objective_fact_graph', { action: 'switch_proof', factId: d, proofId: p2 });
  await assert.rejects(read('dashboard_factgraph', { mode: 'fact', factId: d, asOf: page.asOf }), { code: 'fact_page_changed' });
  const current = await grant.read(graph, guard);
  assert.deepEqual(current.edges, []);
  assert.equal(current.nodes.find(n => n.id === d).activeProofId, p2);
  const after = await dashboard.dashboardSnapshot({ projectId }, origin);
  const decode = packet => decodeSnapshot({ encoding: 'base64', content: packet.bytes.toString('base64') });
  assert.equal(decode(after).graph.nodes.find(n => n.id === d).proof, 'Independent.');
  const saved = await decodeSnapshotFile(new File([file.bytes], 'fixture.hanamathgraph'));
  assert.deepEqual(saved.collaboration, collaboration);
  const restored = createWorkspaceSnapshotArchive(store), ticket = await restored.load();
  assert.deepEqual(restored.read(ticket, graph), saved.graph);
  assert.deepEqual(restored.read(ticket, overview), panels['/api/overview']);
  assert.deepEqual(saved.graph.edges, [{ source: a, target: d }]);
  const node = saved.graph.nodes.find(n => n.id === d);
  assert.partialDeepStrictEqual(node, { title: 'D', activeProofId: p1, statement: '  Claim\n', proof: '  Via A.\n' });
  assert.deepEqual(node.proofs.find(p => p.proofId === p2), { proofId: p2, author: 'Iris', objectiveId: 'obj-1',
    proof: 'Independent.', intuition: 'Direct', externalRefs: [{ key: 'ref' }], predecessors: [] });
  node.activeProofId = p2;
  assert.throws(() => decode({ bytes: Buffer.from(JSON.stringify(saved)) }), /Invalid fact graph snapshot/);
  const end = Date.now();
  await grant.readSnapshot(overview, guard, end);
  duringSnapshot = () => { collaboration.objectives[0].notes = 'Changed'; };
  await assert.rejects(dashboard.dashboardSnapshot({ projectId }, origin), { code: 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED' });
  await assert.rejects(grant.readSnapshot(graph, guard, end), { code: 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED' });
});
