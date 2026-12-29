import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createContextStore } from '../../packages/hana-math/context-service.mjs';
import { createWorkspaceSnapshotArchive } from '../../packages/hana-math/workspace-snapshot-archive.mjs';
import { liveChannels } from '../../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createPrivatePool } from '../../packages/hana-math/private-pool.mjs';
import { RUN_RESOURCE_FLAGS, runSettlementState } from '../../packages/hana-math/worker-stop-reconciliation.mjs';
import { origin } from './project-service-fixture.mjs';
import { proofCoreCaller, seedFacts } from './proof-core-fixture.mjs';

export const directorAccess = { withStaffingDirector(ctx, run) {
  assert.equal(ctx.sessionPath, origin.sessionPath);
  return run({ agentId: 'fixture-director', revision: 1 }, async () => true);
} };

export const proofCore = (binding, operation, args, dataDir) =>
  proofCoreCaller(dataDir, binding.runId, binding.author)(binding.projectId, operation, args);

// The setup receipt can be visible on disk before the dashboard grant is issued.
export async function waitForLiveDashboard(t, f, projectId, surface) {
  await t.waitFor(async () => {
    const current = await f.service.workspaceDashboard.current(() => true, surface);
    assert.equal(current.state, 'active');
    assert.equal(current.projectId, projectId);
  }, { interval: 5 });
}

export async function completeDashboardGoal(f, { projectId, context }) {
  const { root } = seedFacts(path.join(f.dataDir, 'context/projects', projectId, 'shared'), projectId,
    [{ key: 'root', statement: 'A synthetic dashboard result.', author: 'Iris' }]);
  const result = await f.finishCoverage(await f.service.invokeObjective('goal', { action: 'complete', factIds: [root] }, context));
  assert.equal(result.state, 'completed');
}

export async function authorizeTeam(f, { projectId }, researchers = []) {
  const pool = createPrivatePool(f.sdk), profiles = [];
  for (const romanName of researchers) {
    profiles.push(await pool.saveProfile({ expectedRevision: 0, changes: { romanName, displayName: romanName,
      model: { provider: 'fixture-provider', id: 'fixture-model' }, cost: 1 } }, { actor: 'operator', guard() {} }));
  }
  await f.service.privateProjectSettings('authorize', { projectId, researchers, capacity: Math.max(1, researchers.length), expectedRevision: 0 }, () => {});
  return profiles;
}

// Exercise the saved-history reader in isolation. A managed Goal would also nominate
// its own catalog entry, masking missing consent or an unconfirmed Research seal.
export async function seedDashboardHistory(f, projects) {
  const jobs = [];
  for (const [name, project] of Object.entries(projects)) {
    const [{ profileId: workerId }] = await authorizeTeam(f, project, [name]);
    await f.service.invokeObjective('objective', { action: 'create', title: 'Earlier work', statement: 'Historical result.' }, project.context);
    jobs.push({ projectId: project.projectId, workerId, runId: `run-${randomUUID()}`, researcher: name,
      mode: 'project-worker', state: 'stopped', pendingMutations: [], ...Object.fromEntries(RUN_RESOURCE_FLAGS.map(key => [key, false])) });
  }
  await f.service.dispose();
  for (const job of jobs) {
    const { projectId, workerId, runId } = job;
    const file = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
    const meta = JSON.parse(await fs.readFile(file));
    meta.researchers.push({ workerId, assignment: { state: 'unassigned' }, start: { state: 'settled', runId },
      lastRun: runId, runs: [runId], status: job });
    await fs.writeFile(file, JSON.stringify(meta));
    f.jobs.set(runId, job);
  }
  await f.open();
  return jobs;
}

// Persisted jobs are not a dashboard observation until Project authorizes their exact scope.
export function observeDashboardHistory({ research, jobs }) {
  const prepared = new Set(), writes = new Map(), uncertain = new Set();
  const prepare = research.prepareProjectHistory;
  research.prepareProjectHistory = async (id, ...args) => {
    const result = await prepare(id, ...args);
    prepared.add(id);
    return result;
  };
  research.projectWorkerMonitor = (id, workerId, runId) => {
    if (!prepared.has(id)) return { state: 'unknown' };
    const job = jobs.get(runId);
    assert.equal(job.projectId, id); assert.equal(job.workerId, workerId);
    if (job.cleanupPending) return { state: 'unknown' };
    if (job.terminal) return { state: 'idle', terminal: job.terminal };
    return job.state === 'running' ? { state: 'active', gracefulRound: job.stopRequested === true } : { state: 'idle' };
  };
  research.projectDashboardWriteState = id => {
    if (!prepared.has(id)) return null;
    return writes.has(id) ? writes.get(id) : { pending: false, endedAt: 0 };
  };
  research.projectDashboardHistorySeal = (id, runs) => {
    if (!prepared.has(id) || uncertain.has(id)) return null;
    const actual = [...jobs.values()].filter(job => job.projectId === id);
    if (actual.some(job => runSettlementState(research.projectWorkerDiagnostic(id, job.runId)) !== 'settled')) return null;
    assert.deepEqual([...runs].sort(), actual.map(job => job.runId).sort());
    return 'a'.repeat(64);
  };
  return { prepared, writes, uncertain };
}

export async function assignObjective(service, { context }, researchers) {
  const { objectiveId } = await service.invokeObjective('objective', {
    action: 'create', title: 'Dashboard fixture', statement: 'Check the synthetic claim.',
  }, context);
  const result = await service.invokeObjective('team', { action: 'assign', objectiveId, researchers, leader: researchers[0] }, context);
  for (const row of result.researchers) assert.equal(row.state, 'started', JSON.stringify(row));
  return result.researchers;
}

export async function publishDashboardHistory(f, project) {
  const meta = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', project.projectId, 'project.json')));
  const { projectId, taskId, creator, main, researchers: [worker] } = meta;
  // v1 archive scope from the 0.36.6 layout, with the synthetic Research seal.
  const identity = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId',
    'state', 'identityConfirmed', 'role', 'phase'].map(k => main[k]);
  const scopeSeal = createHash('sha256').update(JSON.stringify(['workspace-publication-v1', projectId, taskId,
    creator.sessionId, creator.sessionPath, identity, [[worker.workerId, worker.lastRun, worker.runs]], [], 'a'.repeat(64), null])).digest('hex');
  const endedAt = Date.now() - 1;
  const roles = ['result', 'result', 'result', 'result', 'judgment', 'judgment', 'deadend', 'deadend', 'verify', 'strategy', 'strategy'];
  const panels = {
    '/api/overview': { project: projectId, facts: 1, facts_with_predecessors: 0, facts_by_author: { fixture: 1 },
      verdicts: {}, updated_at: endedAt / 1000, channel_counts: Object.fromEntries(liveChannels.map(kind => [kind, 0])) },
    '/api/factgraph': { nodes: [{ id: 'a'.repeat(16), author: 'fixture', problem_id: 'problem', statement: 'Claim',
      proof: 'archived A proof', intuition: '', predecessors: [], depth: 0 }], edges: [], max_depth: 0 },
    '/api/channels': { channels: liveChannels.map((kind, i) => ({ kind, role: roles[i], count: 0 })) },
    ...Object.fromEntries(liveChannels.map(kind => [`/api/channel/${kind}`, { kind, count: 0, entries: [] }])),
  };
  await createWorkspaceSnapshotArchive(createContextStore(f.dataDir)).publish({ projectId, endedAt, scopeSeal, panels }, () => true);
  return endedAt;
}
