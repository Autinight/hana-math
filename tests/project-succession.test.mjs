import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProjectLineageService } from '../packages/hana-math/project-lineage-service.mjs';
import { normalizeProjectLineage } from '../packages/hana-math/data-compat.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { assignIris, authorizeTeam, forkMain, saveIris, startGoal } from './helpers/objective-proof-project.mjs';
import { buildWorkflowToolDefinitions } from '../packages/hana-math/workflow-tools.mjs';
import { padStrictNullableFields } from '../packages/hana-math/action-registry.mjs';
import { dispatchRealCore, proofCore, submitVerifiedFact } from './helpers/proof-core-fixture.mjs';

async function createSeededSourceProject(t, { deferred = false, ...extraBehavior } = {}) {
  const f = await fixture(t, {
    createCore: () => proofCore(f.dataDir),
    ...extraBehavior,
  });

  const { projectId: sourceId, context } = await f.create({ problem: 'Original Goal: prove Theorem C on compact surface Sigma.' });
  if (!deferred) {
    await startGoal(f, sourceId);
    await f.service.goal('pause', { projectId: sourceId }, origin);
  }

  const fidA = await submitVerifiedFact(f.dataDir, sourceId, {
    statement: 'Axiom A: compact surface Sigma has finite topological genus g.',
    proof: 'Classification of compact surfaces establishes finite genus g cleanly.',
    glossary_introduces: { Sigma: 'compact orientable surface' },
  });
  const fidB = await submitVerifiedFact(f.dataDir, sourceId, {
    statement: 'Lemma B: Dirichlet energy E(u) on Sigma is nonnegative.',
    proof: 'By Axiom A and pointwise nonnegativity of squared gradient on Sigma, E(u) >= 0.',
    predecessors: [fidA],
    glossary_introduces: { E_dir: 'Dirichlet energy functional' },
  });
  const fidC = await submitVerifiedFact(f.dataDir, sourceId, {
    statement: 'Theorem C: harmonic minimizers on Sigma are critical points of E_dir.',
    proof: 'Using Lemma B, first variation of E_dir vanishes at every energy minimizer.',
    predecessors: [fidB],
  });
  const fidU = await submitVerifiedFact(f.dataDir, sourceId, {
    statement: 'Unrelated U: auxiliary spectral estimate outside closure.',
    proof: 'Direct integration by parts on the boundary yields the spectral estimate cleanly.',
  });

  const ext = await f.service.proofArtifacts.extract({
    projectId: sourceId,
    artifactKind: 'independent_result',
    rootFactIds: [fidC],
    targetStatement: 'Theorem C: harmonic minimizers on Sigma are critical points of E_dir.',
    title: 'Theorem C Closure',
    setCanonical: true,
  });

  return { f, context, sourceId, fidA, fidB, fidC, fidU, artifact: ext.artifact };
}

test('a new generation inherits the question and proof but needs its own roster', async t => {
  const { f, sourceId: originalId, artifact: original, fidC } =
    await createSeededSourceProject(t, { deferred: true, recoveryIdle: true });
  const question = 'Extend Theorem C to a surface with boundary.';
  const { projectId: sourceId } = await f.service.forkFromProof({ mode: 'derive_new_goal',
    sourceProjectId: originalId, sourceArtifactId: original.artifactId, newProblem: question }, origin);
  const { artifact } = await f.service.proofArtifacts.extract({ projectId: sourceId, artifactKind: 'independent_result',
    rootFactIds: [fidC], targetStatement: original.targetStatement });
  await authorizeTeam(f, sourceId);
  const input = { mode: 'supersede_goal', sourceProjectId: sourceId, sourceArtifactId: artifact.artifactId,
    confirmSupersede: true, idempotencyKey: 'generation-two' };
  const fork = options => f.service.forkFromProof({ ...input, ...options }, origin);
  await assert.rejects(fork({ startGoal: true }), { code: 'POOL_ROSTER_REQUIRED' });
  const tool = buildWorkflowToolDefinitions({ projects: f.service }).find(d => d.name === 'fork_project_from_proof');
  const invalid = padStrictNullableFields({ ...input, newProblem: 'A different question.' }, tool.parameters);
  assert.equal((await tool.execute(invalid, origin)).details.error.code, 'WORKFLOW_INVALID_INPUT');
  assert.equal((await f.service.list(origin)).projects.length, 2);
  const { projectId, mountedSeedCount, workspaceGeneration } = await fork();
  assert.equal(mountedSeedCount, 3);
  assert.equal(workspaceGeneration, 2);
  assert.equal((await f.service.lineageInfo(sourceId, origin)).supersededByProjectId, projectId);
  await f.service.dispose();
  await f.open();
  assert.equal((await fork()).projectId, projectId);
  const start = id => f.service.goal('start', { projectId: id, authorized: true }, origin);
  await assert.rejects(start(sourceId), { code: 'PROJECT_SUPERSEDED_READONLY' });
  await assert.rejects(start(projectId), { code: 'POOL_ROSTER_REQUIRED' });
  assert.equal(f.calls.sends.length, 0);
  await authorizeTeam(f, projectId);
  assert.equal((await start(projectId)).state, 'active');
  await t.waitFor(() => assert.equal(f.calls.sends.length, 1));
  const [{ text }] = f.calls.sends;
  assert.ok(text.includes(question));
  assert.ok(!text.includes(original.artifactId));
  assert.match(text, /This workspace continues the original question/);
  assert.ok(text.includes(artifact.artifactId));
  assert.doesNotMatch(text, /worker-1/);
});

async function visibleLineages(service) {
  const { projects } = await service.list(origin);
  return Promise.all(projects.map(({ projectId }) => service.lineageInfo(projectId, origin)));
}

async function assertPausedSource(f, projectId) {
  const { state } = await f.service.goal('status', { projectId }, origin);
  assert.equal(state, 'paused');
  const saved = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', projectId, 'project.json')));
  const lineage = normalizeProjectLineage(saved, { projectId, goalState: state });
  assert.equal(lineage.lifecycle, 'paused');
  assert.equal(lineage.supersededByProjectId, null);
}

for (const phase of ['after_staging_ready', 'after_lineage_commit', 'after_new_materialized']) {
  test(`succession interrupted at ${phase} recovers one generation and replays the original request`, async t => {
    let interruptedId;
    const { f, sourceId, artifact } = await createSeededSourceProject(t, {
      onSuccessionPhase(step, { newProjectId }) {
        if (step !== phase || interruptedId) return;
        interruptedId = newProjectId;
        throw Object.assign(new Error('interrupted'), { simulateProcessCrash: true });
      },
    });
    const input = { sourceProjectId: sourceId, sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal', confirmSupersede: true, idempotencyKey: 'retry' };
    await assert.rejects(f.service.forkFromProof(input, origin), /interrupted/);
    await f.service.dispose();
    const reopened = await f.open();
    const current = async () => (await visibleLineages(reopened))
      .filter(p => ['active', 'paused'].includes(p.lifecycle)).map(p => p.projectId);
    if (phase === 'after_staging_ready') {
      await assertPausedSource(f, sourceId);
      assert.deepEqual(await current(), [sourceId]);
      const retry = await reopened.forkFromProof(input, origin);
      assert.deepEqual(await current(), [retry.projectId]);
      assert.equal(retry.workspaceGeneration, 2);
      return;
    }

    assert.deepEqual(await current(), [interruptedId]);
    assert.equal((await reopened.lineageInfo(sourceId, origin)).supersededByProjectId, interruptedId);
    // A delayed receipt can also arrive after the user rolls back the recovered project.
    const rollback = phase === 'after_lineage_commit';
    if (rollback) await reopened.rollbackSuccession({
      projectId: interruptedId, confirmRollback: true, reason: 'Rollback before retry',
    }, origin);
    const replay = await reopened.forkFromProof(input, origin);
    assert.equal(replay.projectId, interruptedId);
    assert.equal(replay.idempotentReplay, true);
    assert.deepEqual(await current(), [rollback ? sourceId : interruptedId]);
    if (rollback) assert.equal((await reopened.lineageInfo(interruptedId, origin)).lifecycle, 'archived');
  });
}

test('superseding a settled project mounts just its dependencies and allows rollback until new work is saved', async (t) => {
  const { f, sourceId, fidA, fidB, fidC, fidU, artifact } = await createSeededSourceProject(t);

  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
    }, origin),
    (err) => err.code === 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED',
  );

  await f.service.goal('resume', { projectId: sourceId }, origin);
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
    }, origin),
    (err) => err.code === 'PROJECT_SUCCESSION_GOAL_ACTIVE',
  );
  await f.service.goal('pause', { projectId: sourceId }, origin);

  const br = await f.service.proofRefinement.createBranch({
    projectId: sourceId,
    baseArtifactId: artifact.artifactId,
    name: 'Active Refinement',
    objective: 'Shorten proof of Lemma B',
  });
  const tk = await f.service.proofRefinement.createTask({
    projectId: sourceId,
    branchId: br.branch.branchId,
    type: 'replace',
    objective: 'Shorten B',
  });
  await f.service.proofRefinement.transitionTask({ projectId: sourceId, taskId: tk.task.taskId, toStatus: 'running' });
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
    }, origin),
    (err) => err.code === 'PROJECT_SUCCESSION_REFINEMENT_ACTIVE',
  );
  await f.service.proofRefinement.transitionTask({ projectId: sourceId, taskId: tk.task.taskId, toStatus: 'abandoned' });

  const artRev = await f.service.proofArtifacts.extract({
    projectId: sourceId,
    artifactKind: 'independent_result',
    rootFactIds: [fidU],
    targetStatement: 'Unrelated U: auxiliary spectral estimate outside closure.',
    title: 'Temp U Artifact',
    setCanonical: false,
  });
  await dispatchRealCore(f.dataDir, {
    projectId: sourceId,
    operation: 'fact_revoke',
    args: { fact_id: fidU, reason: 'synthetic revocation test' },
  });
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artRev.artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
    }, origin),
    (err) => err.code === 'FORK_ARTIFACT_INVALID',
  );

  // Pin the canonical version on the first request.
  const request = { sourceProjectId: sourceId, mode: 'supersede_goal', confirmSupersede: true,
    title: 'Clean Surface Rigidity', idempotencyKey: 'idem-succ-gen2' };
  const gen2 = await f.service.forkFromProof(request, origin);
  assert.equal(gen2.mode, 'supersede_goal');
  assert.equal(gen2.goalLineageId, sourceId);
  assert.equal(gen2.workspaceGeneration, 2);
  assert.equal(gen2.supersedesProjectId, sourceId);
  assert.equal(gen2.mountedSeedCount, 3);
  assert.equal(gen2.mountedEdgeCount, 2);
  assert.equal(gen2.snapshotCreatedFromBranch, false);

  // Verify real Python Core DAG inside Gen 2 (internal edges preserved, U excluded!)
  const seedSt = await dispatchRealCore(f.dataDir, { projectId: gen2.projectId, operation: 'seed_status', args: {} });
  assert.equal(seedSt.mode, 'closure_dag');
  assert.deepEqual(new Set(seedSt.seedFactIds), new Set([fidA, fidB, fidC]));
  const gotB = await dispatchRealCore(f.dataDir, { projectId: gen2.projectId, operation: 'fact_get', args: { fact_id: fidB } });
  assert.deepEqual(gotB.predecessors, [fidA]);
  const provFile = JSON.parse(await fs.readFile(path.join(f.dataDir, 'context', 'projects', gen2.projectId, 'main', 'SEED_PROVENANCE.json'), 'utf8'));
  assert.equal(provFile.sourceArtifactId, artifact.artifactId);
  assert.equal(provFile.sourceContentHash, artifact.contentHash);

  const replay = await f.service.forkFromProof(request, origin);
  assert.equal(replay.projectId, gen2.projectId);
  assert.equal(replay.idempotentReplay, true);
  await assert.rejects(f.service.forkFromProof({ ...request, title: 'Different Title' }, origin),
    { code: 'IDEMPOTENCY_KEY_CONFLICT' });

  // Already-superseded Gen 1 cannot be superseded again
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
    }, origin),
    (err) => err.code === 'PROJECT_ALREADY_SUPERSEDED',
  );

  await assert.rejects(
    () => f.service.rollbackSuccession({ projectId: gen2.projectId }, origin),
    (err) => err.code === 'PROJECT_ROLLBACK_CONFIRMATION_REQUIRED',
  );
  const rolled = await f.service.rollbackSuccession({
    projectId: gen2.projectId,
    confirmRollback: true,
    reason: 'Decided to refine one more lemma on Gen 1 first',
  }, origin);
  assert.equal(rolled.rolledBackProjectId, gen2.projectId);
  assert.equal(rolled.restoredProjectId, sourceId);
  assert.equal(rolled.activeWorkspaceGeneration, 1);
  assert.equal((await f.service.lineageInfo(sourceId, origin)).lifecycle, 'active');
  assert.equal((await f.service.lineageInfo(sourceId, origin)).supersededByProjectId, null);
  assert.equal((await f.service.lineageInfo(gen2.projectId, origin)).lifecycle, 'archived');

  // A delayed receipt belongs to the archived generation even after a pointer change.
  const other = await f.service.proofArtifacts.extract({
    projectId: sourceId, rootFactIds: [fidB], artifactKind: 'independent_result',
    targetStatement: 'Dirichlet energy is nonnegative.', setCanonical: true,
  });
  assert.notEqual(other.artifact.artifactId, artifact.artifactId);
  const tool = buildWorkflowToolDefinitions({ projects: f.service }).find(d => d.name === 'fork_project_from_proof');
  const { details: late } = await tool.execute(padStrictNullableFields(request, tool.parameters), origin);
  assert.equal(late.projectId, gen2.projectId);
  assert.equal(late.sourceArtifactId, artifact.artifactId);
  assert.equal(late.generationStatus, 'rolled_back');

  const gen3 = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
    title: 'Clean Surface Rigidity Gen 3',
  }, origin);
  assert.equal(gen3.workspaceGeneration, 3);
  assert.equal(gen3.supersedesProjectId, sourceId);

  await submitVerifiedFact(f.dataDir, gen3.projectId, {
    statement: 'Corollary D: strict energy positivity on non-constant maps.',
    proof: 'Applying intermediate seeded Lemma B directly gives strict positivity.',
    predecessors: [fidB],
  });
  await assert.rejects(
    () => f.service.rollbackSuccession({ projectId: gen3.projectId, confirmRollback: true }, origin),
    (err) => err.code === 'PROJECT_ROLLBACK_HAS_NEW_FACTS',
  );
});

test('forking from a refinement branch snapshots its proof and preserves the canonical artifact', async (t) => {
  const { f, sourceId, fidA, fidU, artifact } = await createSeededSourceProject(t);

  // Create refinement branch with a brand-new verified fact N citing A
  const br = await f.service.proofRefinement.createBranch({
    projectId: sourceId,
    baseArtifactId: artifact.artifactId,
    name: 'Alternative Route',
    objective: 'Derive direct topological bound from Axiom A',
  });
  const fidN = await submitVerifiedFact(f.dataDir, sourceId, {
    statement: 'Independent Result N: topological bound directly from Axiom A.',
    proof: 'Directly derived from Axiom A via Euler characteristic computation.',
    predecessors: [fidA],
  });
  await f.service.proofRefinement.recordBranchFact({
    projectId: sourceId,
    branchId: br.branch.branchId,
    factId: fidN,
    statement: 'Independent Result N: topological bound directly from Axiom A.',
    predecessors: [fidA],
    author: 'worker-1',
  });

  // Out-of-scope fact U rejected on branch fork
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceBranchId: br.branch.branchId,
      seedRootFactIds: [fidU],
      mode: 'derive_new_goal',
      newProblem: 'New goal from out-of-scope fact.',
    }, origin),
    (err) => err.code === 'FORK_BRANCH_FACT_OUT_OF_SCOPE',
  );

  const input = {
    sourceProjectId: sourceId,
    sourceBranchId: br.branch.branchId,
    seedRootFactIds: [fidN],
    mode: 'derive_new_goal',
    title: 'Higher-Genus Generalization',
    newProblem: 'Extend Independent Result N to surfaces with arbitrary boundary components.',
    idempotencyKey: 'idem-derive-branch-1',
  };
  const derived = await f.service.forkFromProof(input, origin);

  assert.equal(derived.mode, 'derive_new_goal');
  assert.equal(derived.snapshotCreatedFromBranch, true);
  assert.equal(derived.workspaceGeneration, 1);
  assert.equal(derived.goalLineageId, derived.projectId);
  assert.equal(derived.supersedesProjectId, null);
  assert.equal(derived.mountedSeedCount, 2); // A -> N
  assert.equal(derived.mountedEdgeCount, 1);
  assert.notEqual(derived.sourceArtifactId, artifact.artifactId);

  const afterArtList = await f.service.proofArtifacts.list({ projectId: sourceId, refreshValidity: false });
  assert.equal(afterArtList.canonicalArtifactId, artifact.artifactId);

  const artCountAfter = afterArtList.artifacts.length;
  const derivedReplay = await f.service.forkFromProof(input, origin);
  await assert.rejects(f.service.forkFromProof({ ...input, snapshotTargetStatement: 'Different target.' }, origin),
    { code: 'IDEMPOTENCY_KEY_CONFLICT' });
  assert.equal(derivedReplay.projectId, derived.projectId);
  assert.equal(derivedReplay.idempotentReplay, true);
  assert.equal((await f.service.proofArtifacts.list({ projectId: sourceId, refreshValidity: false })).artifacts.length, artCountAfter);

  const gen2 = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
  }, origin);
  assert.equal((await f.service.lineageInfo(sourceId, origin)).lifecycle, 'superseded');
  const supersededMetaSnapshot = await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8');

  const derivedFromSuperseded = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'derive_new_goal',
    title: 'New Goal From Superseded Source',
    newProblem: 'Study non-compact extensions starting from Theorem C.',
  }, origin);
  assert.equal(derivedFromSuperseded.workspaceGeneration, 1);
  assert.equal(derivedFromSuperseded.derivedFrom?.mode ?? 'derive_new_goal', 'derive_new_goal');
  assert.equal(derivedFromSuperseded.mountedSeedCount, 3);
  // Superseded source remains untouched and still superseded by gen2
  assert.equal(await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8'), supersededMetaSnapshot);
  assert.equal((await f.service.lineageInfo(sourceId, origin)).supersededByProjectId, gen2.projectId);
});

test('concurrent succession has one winner and a contradictory lineage cannot authorize either project', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-lineage-unit-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const svc = createProjectLineageService({ dataDir: tmp });
  const lineage = { goalLineageId: 'project-g1', sourceArtifactId: 'pa-000011112222', sourceContentHash: 'b'.repeat(64) };
  const next = ['project-g2a', 'project-g2b'];
  for (const stagedProjectId of next) {
    await svc.beginStaging({ ...lineage, stagedProjectId, currentActiveProjectId: 'project-g1', currentWorkspaceGeneration: 1 });
  }
  const results = await Promise.allSettled(next.map(newProjectId => svc.commitSuccession({
    ...lineage, previousProjectId: 'project-g1', newProjectId, newWorkspaceGeneration: 2,
  })));
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'PROJECT_LINEAGE_CONFLICT');

  // Corrupt lineage JSON fails closed with LINEAGE_RECORD_INVALID
  const fp = path.join(tmp, 'research', 'lineages', 'project-bad-lin.json');
  await fs.mkdir(path.dirname(fp), { recursive: true });
  await fs.writeFile(fp, JSON.stringify({
    schemaVersion: 1,
    goalLineageId: 'project-bad-lin',
    activeProjectId: 'project-x1',
    activeWorkspaceGeneration: 1,
    generations: [
      { projectId: 'project-x1', workspaceGeneration: 1, status: 'active' },
      { projectId: 'project-x2', workspaceGeneration: 2, status: 'active' }, // illegal dual-active!
    ],
  }));
  await assert.rejects(() => svc.read('project-bad-lin'), (err) => err.code === 'LINEAGE_RECORD_INVALID');
});

test('a settled worker no longer prevents succession or rollback', async (t) => {
  const { f, sourceId, artifact, context } = await createSeededSourceProject(t, { deferred: true });
  await saveIris(f);
  const runThenPause = async (projectId, mainCtx, task) => {
    await startGoal(f, projectId, ['Iris']);
    const runId = await assignIris(f, mainCtx, task);
    await f.service.goal('pause', { projectId }, origin);
    assert.equal(f.jobs.get(runId).state, 'running');
    return runId;
  };
  const runId = await runThenPause(sourceId, context, 'Verify auxiliary bound');
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
    }, origin),
    (err) => err.code === 'PROJECT_SUCCESSION_SOURCE_BUSY',
  );

  const afterStop = await f.service.stop({ projectId: sourceId, force: true }, origin);
  assert.equal(f.jobs.get(runId).state, 'stopped');
  assert.equal(afterStop.remaining, 1);
  assert.equal(afterStop.researchers[0].status, 'available');

  const gen2 = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
  }, origin);
  assert.equal(gen2.workspaceGeneration, 2);

  await runThenPause(gen2.projectId, await forkMain(f, gen2.projectId), 'Exploratory read-only check');
  await assert.rejects(
    () => f.service.rollbackSuccession({ projectId: gen2.projectId, confirmRollback: true }, origin),
    (err) => err.code === 'PROJECT_ROLLBACK_BUSY',
  );
  await f.service.stop({ projectId: gen2.projectId, force: true }, origin);
  const rb = await f.service.rollbackSuccession({ projectId: gen2.projectId, confirmRollback: true }, origin);
  assert.equal(rb.restoredProjectId, sourceId);
});
