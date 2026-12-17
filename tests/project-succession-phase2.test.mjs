// Phase 2 tests: single-file authoritative lineage commit point, crash-window reconciliation,
// unified Proof Artifact -> New Project fork orchestration, branch snapshot wrapper,
// stationary gates, 0-fact rollback, idempotency, and real Python Core full-DAG mounting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createProjectLineageService } from '../packages/hana-math/project-lineage-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { buildWorkflowToolDefinitions } from '../packages/hana-math/workflow-tools.mjs';
import { padStrictNullableFields } from '../packages/hana-math/action-registry.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');

async function resolvePythonBin() {
  for (const candidate of ['python3.12', '/Users/austin/.local/bin/python3.12', 'python3']) {
    try {
      const { stdout } = await execFileAsync(candidate, ['-c', 'import sys; print(sys.version_info >= (3, 11))']);
      if (stdout.trim() === 'True') return candidate;
    } catch { /* try next */ }
  }
  throw new Error('Python >= 3.11 required for Phase 2 Core integration tests');
}

const PYTHON_BIN = await resolvePythonBin();

async function dispatchRealCore(dataDir, { projectId, operation, args = {}, role = 'main', author = 'saved-main', workerId = null, verification = null }) {
  const req = {
    schemaVersion: 1,
    requestId: randomUUID(),
    operation,
    context: {
      projectId,
      runId: 'run-p2-test',
      role,
      author,
      ...(workerId ? { workerId } : {}),
    },
    arguments: args,
    ...(verification ? { verification } : {}),
  };
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.research import dispatch
data_dir = Path(sys.argv[1]).resolve()
req = json.loads(sys.argv[2])
print(json.dumps(dispatch(data_dir, req), ensure_ascii=False))
`;
  const { stdout } = await execFileAsync(PYTHON_BIN, ['-c', script, dataDir, JSON.stringify(req)], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    maxBuffer: 8 * 1024 * 1024,
  });
  const env = JSON.parse(stdout.trim());
  if (!env.ok) {
    const err = new Error(env.error?.message || env.error?.code || 'CORE_REJECTED');
    err.code = env.error?.code || 'CORE_REJECTED';
    throw err;
  }
  return env.result;
}

async function submitVerifiedFact(dataDir, projectId, { statement, proof, predecessors = [], glossary_introduces = {} }) {
  const args = {
    statement,
    proof,
    predecessors,
    glossary_introduces,
    intuition: 'Phase 2 synthetic verified fact',
    external_refs: [],
  };
  const prep = await dispatchRealCore(dataDir, {
    projectId,
    operation: 'prepare_submission',
    args,
    role: 'worker',
    author: 'worker-1',
    workerId: 'worker-1',
  });
  const sub = await dispatchRealCore(dataDir, {
    projectId,
    operation: 'fact_submit',
    args,
    role: 'worker',
    author: 'worker-1',
    workerId: 'worker-1',
    verification: {
      candidateDigest: prep.candidateDigest,
      predecessorDigests: prep.predecessorDigests,
      verifierSessionId: 'verifier-p2',
      report: {
        verdict: 'correct',
        verification_report: { summary: 'Verified step.', critical_errors: [], gaps: [] },
        repair_hints: '',
      },
    },
  });
  assert.equal(sub.accepted, true);
  return sub.fact_id;
}

function realCoreAdapter(dataDir) {
  return () => ({
    async call(binding, operation, args) {
      return dispatchRealCore(dataDir, {
        projectId: binding.projectId,
        operation,
        args,
        role: binding.role || 'main',
        author: binding.author || 'saved-main',
      });
    },
    async dispose() { return { confirmed: true }; },
  });
}

async function createSeededSourceProject(t, extraBehavior = {}) {
  let activeDataDir = null;
  const f = await fixture(t, {
    createCore: () => ({
      async call(binding, operation, args) {
        return dispatchRealCore(activeDataDir, {
          projectId: binding.projectId,
          operation,
          args,
          role: binding.role || 'main',
          author: binding.author || 'saved-main',
        });
      },
      async dispose() { return { confirmed: true }; },
    }),
    ...extraBehavior,
  });
  activeDataDir = f.dataDir;

  const created = await f.create({ problem: 'Original Goal: prove Theorem C on compact surface Sigma.',
    ...(extraBehavior.privatePool && { startGoal: false }) });
  const sourceId = created.projectId;
  if (!extraBehavior.privatePool) await f.service.goal('pause', { projectId: sourceId }, origin);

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

  return { f, sourceId, fidA, fidB, fidC, fidU, artifact: ext.artifact };
}

test('T46 a new private generation keeps the question and proof, with its own startup authority', async t => {
  const { f, sourceId: originalId, artifact: original, fidC } =
    await createSeededSourceProject(t, { privatePool: true, recoveryIdle: true });
  const question = 'Extend Theorem C to a surface with boundary.';
  const { projectId: sourceId } = await f.service.forkFromProof({ mode: 'derive_new_goal',
    sourceProjectId: originalId, sourceArtifactId: original.artifactId, newProblem: question }, origin);
  const { artifact } = await f.service.proofArtifacts.extract({ projectId: sourceId, artifactKind: 'independent_result',
    rootFactIds: [fidC], targetStatement: original.targetStatement });
  const grant = projectId => f.service.privateProjectSettings('authorize',
    { projectId, researchers: [], capacity: 1, expectedRevision: 0 }, () => {});
  await grant(sourceId);
  const input = { mode: 'supersede_goal', sourceProjectId: sourceId, sourceArtifactId: artifact.artifactId,
    confirmSupersede: true, idempotencyKey: 'generation-two' };
  const fork = options => f.service.forkFromProof({ ...input, ...options }, origin);
  await assert.rejects(fork({ workers: 2 }), { code: 'POOL_LEGACY_DENIED' });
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
  await grant(projectId);
  assert.equal((await start(projectId)).state, 'active');
  await t.waitFor(() => assert.equal(f.calls.sends.length, 1));
  const [{ text }] = f.calls.sends;
  assert.ok(text.includes(question));
  assert.ok(!text.includes(original.artifactId));
  assert.match(text, /This workspace continues the original question/);
  assert.ok(text.includes(artifact.artifactId));
  assert.doesNotMatch(text, /worker-1/);
});

test('Phase 2A: single-file atomic lineage commit point enforces single-active invariant across ALL 3 crash windows', async (t) => {
  // Window 1: crash AFTER staging ready, BEFORE single-file atomic lineage commit rename.
  {
    let crashed = false;
    let stagedIdCaptured = null;
    const { f, sourceId, artifact } = await createSeededSourceProject(t, {
      onSuccessionPhase: async (phase, info) => {
        if (phase === 'after_staging_ready' && !crashed) {
          crashed = true;
          stagedIdCaptured = info.newProjectId;
          // Simulate sudden SIGKILL: bypass catch cleanup by manually leaving staging on disk before restart!
          // We snapshot the staging project dir and lineage file, then restore them right after throw to emulate SIGKILL.
          const err = new Error('SIMULATED_SIGKILL_AFTER_STAGING_READY');
          err.code = 'SIMULATED_SIGKILL';
          err.simulateProcessCrash = true;
          throw err;
        }
      },
    });

    // Run 1a: normal exception path aborts staging cleanly and leaves source active.
    await assert.rejects(
      () => f.service.forkFromProof({
        sourceProjectId: sourceId,
        sourceArtifactId: artifact.artifactId,
        mode: 'supersede_goal',
        confirmSupersede: true,
        idempotencyKey: 'idem-win1',
      }, origin),
      (err) => err.code === 'SIMULATED_SIGKILL',
    );
    assert.ok(stagedIdCaptured);

    // Run 1b: also emulate raw SIGKILL where catch block NEVER ran (uncommitted staging project.json + staging lineage entry left on disk)
    const rawStagingId = 'project-orphan-staging-01';
    const srcMetaRaw = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8'));
    const orphanDir = path.join(f.dataDir, 'research', 'projects', rawStagingId);
    await fs.mkdir(orphanDir, { recursive: true });
    await fs.writeFile(path.join(orphanDir, 'project.json'), JSON.stringify({
      ...srcMetaRaw,
      projectId: rawStagingId,
      projectKind: 'primary',
      goalLineageId: sourceId,
      workspaceGeneration: 2,
      supersedesProjectId: sourceId,
      supersededByProjectId: null,
      lifecycle: 'staging',
      state: 'preparing',
    }, null, 2));
    await f.service.lineages.beginStaging({
      goalLineageId: sourceId,
      currentActiveProjectId: sourceId,
      currentWorkspaceGeneration: 1,
      stagedProjectId: rawStagingId,
      sourceArtifactId: artifact.artifactId,
      sourceContentHash: artifact.contentHash,
    });

    await f.service.dispose();
    const reopened = await f.open();
    const listed = await reopened.list(origin);
    const nonSupersededInLineage = listed.projects.filter(
      (p) => p.goalLineageId === sourceId && !['superseded', 'staging', 'archived'].includes(p.lifecycle),
    );
    assert.equal(nonSupersededInLineage.length, 1, 'Exactly ONE active generation after pre-commit crash');
    assert.equal(nonSupersededInLineage[0].projectId, sourceId);
    assert.equal(nonSupersededInLineage[0].lifecycle, 'paused', 'Pre-commit crash reconcile must preserve paused lifecycle');
    assert.equal(listed.projects.some((p) => p.projectId === rawStagingId), false, 'Uncommitted staging cleaned up');
    const lin = await reopened.lineages.read(sourceId);
    assert.equal(lin.activeProjectId, sourceId);
    assert.deepEqual(lin.staging, []);

    // Retrying with same idempotencyKey now succeeds cleanly!
    const retry = await reopened.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      idempotencyKey: 'idem-win1',
    }, origin);
    assert.equal(retry.workspaceGeneration, 2);
    assert.equal(retry.supersedesProjectId, sourceId);
  }

  // Window 2: crash IMMEDIATELY AFTER single-file lineage commit rename, BEFORE materializing either project.json!
  {
    let crashed = false;
    let committedNewId = null;
    const { f, sourceId, artifact } = await createSeededSourceProject(t, {
      onSuccessionPhase: async (phase, info) => {
        if (phase === 'after_lineage_commit' && !crashed) {
          crashed = true;
          committedNewId = info.newProjectId;
          const err = new Error('SIMULATED_SIGKILL_AFTER_LINEAGE_COMMIT');
          err.code = 'SIMULATED_SIGKILL';
          err.simulateProcessCrash = true;
          throw err;
        }
      },
    });

    await assert.rejects(
      () => f.service.forkFromProof({
        sourceProjectId: sourceId,
        sourceArtifactId: artifact.artifactId,
        mode: 'supersede_goal',
        confirmSupersede: true,
        idempotencyKey: 'idem-win2',
      }, origin),
      (err) => err.code === 'SIMULATED_SIGKILL',
    );
    assert.ok(committedNewId);

    // Verify disk right at the crash moment is genuinely half-materialized (new=staging, old=no superseded yet)
    const newDiskBefore = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research', 'projects', committedNewId, 'project.json'), 'utf8'));
    const oldDiskBefore = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8'));
    assert.equal(newDiskBefore.lifecycle, 'staging');
    assert.notEqual(oldDiskBefore.lifecycle, 'superseded');

    // Restart: authoritative lineage file MUST converge new -> active and old -> superseded (strictly 1 active!)
    await f.service.dispose();
    const reopened = await f.open();
    const listed = await reopened.list(origin);
    const activeInLineage = listed.projects.filter((p) => p.goalLineageId === sourceId && p.lifecycle === 'active');
    assert.equal(activeInLineage.length, 1, 'Strictly 1 active generation after post-commit crash');
    assert.equal(activeInLineage[0].projectId, committedNewId);
    const oldView = await reopened.status(sourceId, origin);
    assert.equal(oldView.lifecycle, 'superseded');
    assert.equal(oldView.supersededByProjectId, committedNewId);

    // Retry with same idempotencyKey MUST adopt committedNewId with 0 duplicates!
    const adopted = await reopened.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      idempotencyKey: 'idem-win2',
    }, origin);
    assert.equal(adopted.projectId, committedNewId);
    assert.equal(adopted.idempotentReplay, true);
    assert.equal(adopted.recoveredFromCrash, true);
  }

  // Window 3: crash BETWEEN materializing new project.json (active) and old project.json (still active on disk!)
  {
    let crashed = false;
    let committedNewId = null;
    const { f, sourceId, artifact } = await createSeededSourceProject(t, {
      onSuccessionPhase: async (phase, info) => {
        if (phase === 'after_new_materialized' && !crashed) {
          crashed = true;
          committedNewId = info.newProjectId;
          const err = new Error('SIMULATED_SIGKILL_BETWEEN_PROJECT_JSONS');
          err.code = 'SIMULATED_SIGKILL';
          err.simulateProcessCrash = true;
          throw err;
        }
      },
    });

    await assert.rejects(
      () => f.service.forkFromProof({
        sourceProjectId: sourceId,
        sourceArtifactId: artifact.artifactId,
        mode: 'supersede_goal',
        confirmSupersede: true,
      }, origin),
      (err) => err.code === 'SIMULATED_SIGKILL',
    );
    // At the crash instant BOTH project.json files appear active on disk:
    const newDiskBefore = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research', 'projects', committedNewId, 'project.json'), 'utf8'));
    const oldDiskBefore = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8'));
    assert.equal(newDiskBefore.lifecycle, 'active');
    assert.notEqual(oldDiskBefore.lifecycle, 'superseded');

    // Restart MUST heal old -> superseded so dual-active NEVER occurs!
    await f.service.dispose();
    const reopened = await f.open();
    const listed = await reopened.list(origin);
    const activeInLineage = listed.projects.filter((p) => p.goalLineageId === sourceId && p.lifecycle === 'active');
    assert.equal(activeInLineage.length, 1);
    assert.equal(activeInLineage[0].projectId, committedNewId);
    assert.equal((await reopened.status(sourceId, origin)).lifecycle, 'superseded');
  }
});

test('Phase 2B: supersede_goal enforces stationary/validity/confirm gates, mounts full DAG, supports idempotency, 0-fact rollback & monotonic Gen 3', async (t) => {
  const { f, sourceId, fidA, fidB, fidC, fidU, artifact } = await createSeededSourceProject(t);

  // 1) Missing confirmSupersede -> rejected
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
    }, origin),
    (err) => err.code === 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED',
  );

  // 2) Active Goal on source -> stationary gate rejects!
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

  // 3) Active Refinement task on source -> stationary gate rejects!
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

  // 4) Revoked/invalid Artifact -> real-time currentValidity gate rejects even though validationSnapshot was 'verified'!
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

  // 6) 0-new-facts atomic rollback restores Gen 1 -> active, Gen 2 -> archived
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
  assert.equal((await f.service.status(sourceId, origin)).lifecycle, 'active');
  assert.equal((await f.service.status(sourceId, origin)).supersededByProjectId, null);
  assert.equal((await f.service.status(gen2.projectId, origin)).lifecycle, 'archived');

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

  // 7) Re-succeeding Gen 1 allocates monotonic Gen 3 (never reuses rolled-back Gen 2!)
  const gen3 = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
    title: 'Clean Surface Rigidity Gen 3',
  }, origin);
  assert.equal(gen3.workspaceGeneration, 3);
  assert.equal(gen3.supersedesProjectId, sourceId);

  // 8) Once Gen 3 has a new verified fact (citing intermediate seed B!), rollback is BLOCKED!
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

test('Phase 2B: branch fork forces immutable snapshot Artifact (Canonical untouched), and derive_new_goal works even from superseded source with zero interference', async (t) => {
  const { f, sourceId, fidA, fidB, fidC, fidU, artifact } = await createSeededSourceProject(t);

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

  // Record source project.json & canonicalArtifactId before branch derive_new_goal
  const srcMetaBefore = await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8');
  const beforeArtList = await f.service.proofArtifacts.list({ projectId: sourceId, refreshValidity: false });
  assert.equal(beforeArtList.canonicalArtifactId, artifact.artifactId);

  // Fork derive_new_goal from refinement branch -> auto-extracts immutable snapshot Artifact (Canonical untouched!)
  const derived = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceBranchId: br.branch.branchId,
    seedRootFactIds: [fidN],
    mode: 'derive_new_goal',
    title: 'Higher-Genus Generalization',
    newProblem: 'Extend Independent Result N to surfaces with arbitrary boundary components.',
    idempotencyKey: 'idem-derive-branch-1',
  }, origin);

  assert.equal(derived.mode, 'derive_new_goal');
  assert.equal(derived.snapshotCreatedFromBranch, true);
  assert.equal(derived.workspaceGeneration, 1);
  assert.equal(derived.goalLineageId, derived.projectId);
  assert.equal(derived.supersedesProjectId, null);
  assert.equal(derived.mountedSeedCount, 2); // A -> N
  assert.equal(derived.mountedEdgeCount, 1);
  assert.notEqual(derived.sourceArtifactId, artifact.artifactId);

  // Canonical Pointer on source project MUST remain untouched & source project.json byte-identical!
  const afterArtList = await f.service.proofArtifacts.list({ projectId: sourceId, refreshValidity: false });
  assert.equal(afterArtList.canonicalArtifactId, artifact.artifactId);
  assert.equal(await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8'), srcMetaBefore);

  // Idempotent replay does NOT create a second snapshot artifact or duplicate derived project!
  const artCountAfter = afterArtList.artifacts.length;
  const derivedReplay = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceBranchId: br.branch.branchId,
    seedRootFactIds: [fidN],
    mode: 'derive_new_goal',
    title: 'Higher-Genus Generalization',
    newProblem: 'Extend Independent Result N to surfaces with arbitrary boundary components.',
    idempotencyKey: 'idem-derive-branch-1',
  }, origin);
  assert.equal(derivedReplay.projectId, derived.projectId);
  assert.equal(derivedReplay.idempotentReplay, true);
  assert.equal((await f.service.proofArtifacts.list({ projectId: sourceId, refreshValidity: false })).artifacts.length, artCountAfter);

  // Now supersede sourceId -> Gen 2, then verify derive_new_goal STILL works from superseded sourceId's valid Artifact!
  const gen2 = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
  }, origin);
  assert.equal((await f.service.status(sourceId, origin)).lifecycle, 'superseded');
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
  // Superseded source remains untouched and still superseded by gen2!
  assert.equal(await fs.readFile(path.join(f.dataDir, 'research', 'projects', sourceId, 'project.json'), 'utf8'), supersededMetaSnapshot);
  assert.equal((await f.service.status(sourceId, origin)).supersededByProjectId, gen2.projectId);
});

test('Phase 2A unit: ProjectLineageService rejects concurrent stale commits and corrupt lineage JSON', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-lineage-unit-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const svc = createProjectLineageService({ dataDir: tmp });
  const hash = 'b'.repeat(64);

  await svc.beginStaging({
    goalLineageId: 'project-g1',
    currentActiveProjectId: 'project-g1',
    currentWorkspaceGeneration: 1,
    stagedProjectId: 'project-g2a',
    sourceArtifactId: 'pa-000011112222',
    sourceContentHash: hash,
  });
  await svc.beginStaging({
    goalLineageId: 'project-g1',
    currentActiveProjectId: 'project-g1',
    currentWorkspaceGeneration: 1,
    stagedProjectId: 'project-g2b',
    sourceArtifactId: 'pa-000011112222',
    sourceContentHash: hash,
  });

  // Two concurrent commits racing from the same previousProjectId -> strictly one wins, other gets PROJECT_LINEAGE_CONFLICT!
  const results = await Promise.allSettled([
    svc.commitSuccession({
      goalLineageId: 'project-g1',
      previousProjectId: 'project-g1',
      newProjectId: 'project-g2a',
      newWorkspaceGeneration: 2,
      sourceArtifactId: 'pa-000011112222',
      sourceContentHash: hash,
    }),
    svc.commitSuccession({
      goalLineageId: 'project-g1',
      previousProjectId: 'project-g1',
      newProjectId: 'project-g2b',
      newWorkspaceGeneration: 2,
      sourceArtifactId: 'pa-000011112222',
      sourceContentHash: hash,
    }),
  ]);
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

test('Phase 2 QA Closure R1: crash recovery -> rollback -> retry original idempotencyKey preserves archived Gen 2 and NEVER creates Gen 3', async (t) => {
  let crashed = false;
  let committedGen2Id = null;
  const { f, sourceId, artifact } = await createSeededSourceProject(t, {
    onSuccessionPhase: async (phase, info) => {
      if (phase === 'after_lineage_commit' && !crashed) {
        crashed = true;
        committedGen2Id = info.newProjectId;
        const err = new Error('SIMULATED_SIGKILL_R1');
        err.code = 'SIMULATED_SIGKILL';
        err.simulateProcessCrash = true;
        throw err;
      }
    },
  });

  // 1) Crash right after atomic lineage commit (intent stays in_progress on disk)
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      idempotencyKey: 'idem-r1-rollback',
    }, origin),
    (err) => err.code === 'SIMULATED_SIGKILL',
  );
  assert.ok(committedGen2Id);

  // 2) Restart -> reconciles Gen 2 active, Gen 1 superseded
  await f.service.dispose();
  const reopened = await f.open();
  assert.equal((await reopened.status(committedGen2Id, origin)).lifecycle, 'active');
  assert.equal((await reopened.status(sourceId, origin)).lifecycle, 'superseded');

  // 3) User rolls back Gen 2 BEFORE original idempotencyKey is retried
  const rb = await reopened.rollbackSuccession({
    projectId: committedGen2Id,
    confirmRollback: true,
    reason: 'Rollback before retry',
  }, origin);
  assert.equal(rb.restoredProjectId, sourceId);
  assert.equal((await reopened.status(committedGen2Id, origin)).lifecycle, 'archived');
  assert.equal((await reopened.status(sourceId, origin)).lifecycle, 'active');

  // 4) Retry original request with SAME idempotencyKey:
  // MUST adopt committedGen2Id, MUST NOT delete archived Gen 2 from disk, MUST NOT create Gen 3!
  const retried = await reopened.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
    idempotencyKey: 'idem-r1-rollback',
  }, origin);
  assert.equal(retried.projectId, committedGen2Id);
  assert.equal(retried.workspaceGeneration, 2);
  assert.equal(retried.idempotentReplay, true);
  assert.equal(retried.recoveredFromCrash, true);

  // Verify archived Gen 2 STILL exists on disk & in service, lineage STILL has 2 generations, Gen 1 STILL active!
  const gen2DiskPath = path.join(f.dataDir, 'research', 'projects', committedGen2Id, 'project.json');
  const gen2Disk = JSON.parse(await fs.readFile(gen2DiskPath, 'utf8'));
  assert.equal(gen2Disk.lifecycle, 'archived');
  assert.equal((await reopened.status(committedGen2Id, origin)).lifecycle, 'archived');
  assert.equal((await reopened.status(sourceId, origin)).lifecycle, 'active');
  const lin = await reopened.lineages.read(sourceId);
  assert.equal(lin.generations.length, 2, 'Lineage must still have exactly 2 generations (no rogue Gen 3)');
  assert.equal(lin.activeProjectId, sourceId);
  const dirs = await fs.readdir(path.join(f.dataDir, 'research', 'projects'));
  assert.equal(dirs.length, 2, 'Disk must contain both Gen 1 and archived Gen 2 (0 deletions, 0 rogue Gen 3)');
});

test('Phase 2 QA Closure R2: stopped and settled Worker does NOT falsely block supersede_goal or rollbackSuccession (while running Worker still blocks)', async (t) => {
  const { f, sourceId, artifact } = await createSeededSourceProject(t);
  const srcStatus = await f.service.status(sourceId, origin);
  const mainCtx = { callToken: 'opaque-main-token', sessionPath: srcStatus.main.sessionPath };

  // Assign & start a real Worker run on sourceId -> running Worker MUST block supersede_goal!
  await f.service.assign({ task: 'Verify auxiliary bound' }, mainCtx);
  const started = await f.service.start({ projectId: sourceId }, mainCtx);
  assert.equal(started.state, 'running');
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
    }, origin),
    (err) => err.code === 'PROJECT_SUCCESSION_SOURCE_BUSY',
  );

  // Stop & settle the Worker (worker.start.state === 'settled', worker.runs === ['run-1'])
  await f.service.stop({ projectId: sourceId, force: true }, origin);
  const afterStop = await f.service.status(sourceId, origin);
  assert.equal(afterStop.worker.start.state, 'settled');
  assert.ok(afterStop.worker.runs.length >= 1);

  // Now supersede_goal MUST SUCCEED!
  const gen2 = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceArtifactId: artifact.artifactId,
    mode: 'supersede_goal',
    confirmSupersede: true,
  }, origin);
  assert.equal(gen2.workspaceGeneration, 2);

  // Also test R2 on rollbackSuccession: run & stop/settle a 0-fact Worker on Gen 2, then rollback MUST SUCCEED!
  const gen2Status = await f.service.status(gen2.projectId, origin);
  const gen2MainCtx = { callToken: 'opaque-main-token-g2', sessionPath: gen2Status.main.sessionPath };
  await f.service.assign({ task: 'Exploratory read-only check' }, gen2MainCtx);
  await f.service.start({ projectId: gen2.projectId }, gen2MainCtx);
  await assert.rejects(
    () => f.service.rollbackSuccession({ projectId: gen2.projectId, confirmRollback: true }, origin),
    (err) => err.code === 'PROJECT_ROLLBACK_BUSY',
  );
  await f.service.stop({ projectId: gen2.projectId, force: true }, origin);
  const rb = await f.service.rollbackSuccession({ projectId: gen2.projectId, confirmRollback: true }, origin);
  assert.equal(rb.restoredProjectId, sourceId);
});

test('Phase 2 QA Closure R3: revoking source Fact before final commit blocks BOTH supersede_goal and derive_new_goal with zero active invalid project', async (t) => {
  // Part A: supersede_goal — source Fact revoked during after_staging_ready right before atomic lineage commit!
  {
    let revokedOnce = false;
    let sourceIdRef = null;
    let fidBRef = null;
    let dataDirRef = null;
    const { f, sourceId, fidB, artifact } = await createSeededSourceProject(t, {
      onSuccessionPhase: async (phase) => {
        if (phase === 'after_staging_ready' && !revokedOnce) {
          revokedOnce = true;
          await dispatchRealCore(dataDirRef, {
            projectId: sourceIdRef,
            operation: 'fact_revoke',
            args: { fact_id: fidBRef, reason: 'R3 late revocation right before succession commit' },
          });
        }
      },
    });
    sourceIdRef = sourceId;
    fidBRef = fidB;
    dataDirRef = f.dataDir;

    await assert.rejects(
      () => f.service.forkFromProof({
        sourceProjectId: sourceId,
        sourceArtifactId: artifact.artifactId,
        mode: 'supersede_goal',
        confirmSupersede: true,
      }, origin),
      (err) => err.code === 'FORK_ARTIFACT_INVALID',
    );
    // Source remains paused & NOT superseded; bootstrap lineage file cleaned up; no second project became active!
    const srcAfterR3 = await f.service.status(sourceId, origin);
    assert.equal(srcAfterR3.lifecycle, 'paused');
    assert.equal(srcAfterR3.supersededByProjectId, null);
    assert.equal((await f.service.goal('status', { projectId: sourceId }, origin)).state, 'paused');
    assert.equal(await f.service.lineages.read(sourceId), null, 'Aborted Gen 1 bootstrap lineage file must be cleaned up');
    assert.equal((await f.service.list(origin)).projects.length, 1);

    // R3 restart check: reopening service MUST keep lifecycle === 'paused' and Goal === 'paused' (never drift to 'active'!)
    await f.service.dispose();
    const reopenedR3 = await f.open();
    const srcAfterRestart = await reopenedR3.status(sourceId, origin);
    assert.equal(srcAfterRestart.lifecycle, 'paused', 'Failed supersede_goal must NOT flip paused project to active after restart');
    assert.equal(srcAfterRestart.supersededByProjectId, null);
    assert.equal((await reopenedR3.goal('status', { projectId: sourceId }, origin)).state, 'paused');

    // Even when a lineage file IS retained on disk (e.g., pre-commit crash leaving lineage file behind),
    // startup reconcile MUST preserve a paused active generation's lifecycle instead of overwriting it to 'active'!
    await reopenedR3.lineages.beginStaging({
      goalLineageId: sourceId,
      currentActiveProjectId: sourceId,
      currentWorkspaceGeneration: 1,
      stagedProjectId: 'project-aborted-sigkill-stage',
      sourceArtifactId: artifact.artifactId,
      sourceContentHash: artifact.contentHash,
    });
    await reopenedR3.dispose();
    const reopenedWithLineage = await f.open();
    assert.equal((await reopenedWithLineage.status(sourceId, origin)).lifecycle, 'paused',
      'Startup reconcile must preserve paused lifecycle on active generation even when lineage file exists');
    assert.equal((await reopenedWithLineage.goal('status', { projectId: sourceId }, origin)).state, 'paused');
  }

  // Part B: derive_new_goal — source Fact revoked right before staging -> active promotion!
  {
    let revokedOnce = false;
    let sourceIdRef = null;
    let fidBRef = null;
    let dataDirRef = null;
    const { f, sourceId, fidB, artifact } = await createSeededSourceProject(t, {
      onSuccessionPhase: async (phase) => {
        if (phase === 'after_staging_ready' && !revokedOnce) {
          revokedOnce = true;
          await dispatchRealCore(dataDirRef, {
            projectId: sourceIdRef,
            operation: 'fact_revoke',
            args: { fact_id: fidBRef, reason: 'R3 late revocation right before derive promotion' },
          });
        }
      },
    });
    sourceIdRef = sourceId;
    fidBRef = fidB;
    dataDirRef = f.dataDir;

    await assert.rejects(
      () => f.service.forkFromProof({
        sourceProjectId: sourceId,
        sourceArtifactId: artifact.artifactId,
        mode: 'derive_new_goal',
        newProblem: 'Derived goal that must be aborted on late revoke',
      }, origin),
      (err) => err.code === 'FORK_ARTIFACT_INVALID',
    );
    assert.equal((await f.service.list(origin)).projects.length, 1, 'No invalid derived project may survive');
  }
});

test('Phase 2 QA Closure R4 & R5: idempotency key rejects modified snapshotTitle/snapshotTargetStatement, and Paper listProjects skips truncated JSON without crashing', async (t) => {
  const { f, sourceId, fidA, artifact } = await createSeededSourceProject(t);

  // R4: Branch fork with idempotencyKey -> modifying snapshotTitle or snapshotTargetStatement MUST reject IDEMPOTENCY_KEY_CONFLICT!
  const br = await f.service.proofRefinement.createBranch({
    projectId: sourceId,
    baseArtifactId: artifact.artifactId,
    name: 'R4 Branch',
    objective: 'Test R4 snapshot payload digest',
  });
  const fidN = await submitVerifiedFact(f.dataDir, sourceId, {
    statement: 'R4 Fact N derived from Axiom A.',
    proof: 'Derived directly from Axiom A for R4 idempotency payload conflict verification.',
    predecessors: [fidA],
  });
  await f.service.proofRefinement.recordBranchFact({
    projectId: sourceId,
    branchId: br.branch.branchId,
    factId: fidN,
    statement: 'R4 Fact N derived from Axiom A.',
    predecessors: [fidA],
    author: 'worker-1',
  });

  const first = await f.service.forkFromProof({
    sourceProjectId: sourceId,
    sourceBranchId: br.branch.branchId,
    seedRootFactIds: [fidN],
    snapshotTitle: 'Original Snapshot Title',
    snapshotTargetStatement: 'Original Snapshot Target Statement.',
    mode: 'derive_new_goal',
    newProblem: 'R4 derived problem statement',
    idempotencyKey: 'idem-r4-snap',
  }, origin);
  assert.equal(first.snapshotCreatedFromBranch, true);

  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceBranchId: br.branch.branchId,
      seedRootFactIds: [fidN],
      snapshotTitle: 'Modified Snapshot Title',
      snapshotTargetStatement: 'Original Snapshot Target Statement.',
      mode: 'derive_new_goal',
      newProblem: 'R4 derived problem statement',
      idempotencyKey: 'idem-r4-snap',
    }, origin),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );
  await assert.rejects(
    () => f.service.forkFromProof({
      sourceProjectId: sourceId,
      sourceBranchId: br.branch.branchId,
      seedRootFactIds: [fidN],
      snapshotTitle: 'Original Snapshot Title',
      snapshotTargetStatement: 'Modified Snapshot Target Statement.',
      mode: 'derive_new_goal',
      newProblem: 'R4 derived problem statement',
      idempotencyKey: 'idem-r4-snap',
    }, origin),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );

  // R5: Single truncated project.json, JSON literal `null`, & contradictory record skipped;
  // legacy missing project.json preserved; real OS I/O errors (EIO) MUST propagate (never swallowed)!
  const truncDir = path.join(f.dataDir, 'research', 'projects', 'project-truncated-01');
  await fs.mkdir(truncDir, { recursive: true });
  await fs.writeFile(path.join(truncDir, 'project.json'), '{"schemaVersion":1,"projectId":"project-truncated-01",', 'utf8');

  const nullDir = path.join(f.dataDir, 'research', 'projects', 'project-null-literal-01');
  await fs.mkdir(nullDir, { recursive: true });
  await fs.writeFile(path.join(nullDir, 'project.json'), 'null\n', 'utf8');

  const contraDir = path.join(f.dataDir, 'research', 'projects', 'project-contradictory-01');
  await fs.mkdir(contraDir, { recursive: true });
  await fs.writeFile(path.join(contraDir, 'project.json'), JSON.stringify({
    schemaVersion: 1,
    projectId: 'project-contradictory-01',
    parentProjectId: sourceId,
    depth: 1,
    projectKind: 'primary',
  }), 'utf8');

  // Legacy bare directory with missing project.json (ENOENT) remains backward-compatible
  const bareDir = path.join(f.dataDir, 'research', 'projects', 'project-legacy-bare-01');
  await fs.mkdir(bareDir, { recursive: true });
  const bareMain = path.join(f.dataDir, 'context', 'projects', 'project-legacy-bare-01', 'main');
  await fs.mkdir(bareMain, { recursive: true });
  await fs.writeFile(path.join(bareMain, 'PROBLEM.md'), 'Legacy bare problem statement.', 'utf8');

  const readQuery = createProjectReadQuery({ dataDir: f.dataDir });
  for (const includeSubprojects of [false, true]) {
    const listed = await readQuery.listProjects({ includeSubprojects });
    const ids = new Set(listed.projects.map((p) => p.projectId));
    assert.equal(ids.has(sourceId), true);
    assert.equal(ids.has(first.projectId), true);
    assert.equal(ids.has('project-legacy-bare-01'), true, 'Genuinely missing project.json (ENOENT) preserves legacy compat');
    assert.equal(ids.has('project-truncated-01'), false, 'Truncated project.json must be skipped cleanly');
    assert.equal(ids.has('project-null-literal-01'), false, 'JSON literal null project.json must be skipped in both modes');
    assert.equal(ids.has('project-contradictory-01'), false, 'Contradictory project.json must be skipped cleanly');
  }

  // Inject real EIO on project.json read -> MUST reject with EIO (never silently drop valid projects!)
  const eioOnMeta = createProjectReadQuery({
    store: {
      list: async (rel) => fs.readdir(path.join(f.dataDir, rel)),
      readJson: async (rel) => {
        if (rel === `research/projects/${sourceId}/project.json`) {
          throw Object.assign(new Error('i/o error'), { code: 'EIO' });
        }
        return JSON.parse(await fs.readFile(path.join(f.dataDir, rel), 'utf8'));
      },
      read: async (rel) => fs.readFile(path.join(f.dataDir, rel)),
    },
  });
  await assert.rejects(
    () => eioOnMeta.listProjects({ includeSubprojects: false }),
    (err) => err.code === 'EIO',
    'EIO reading project.json must propagate to caller',
  );

  // Inject real EIO on main-controls/<pid>.json read -> MUST reject with EIO too!
  const eioOnGoal = createProjectReadQuery({
    store: {
      list: async (rel) => fs.readdir(path.join(f.dataDir, rel)),
      readJson: async (rel) => {
        if (rel === `research/main-controls/${sourceId}.json`) {
          throw Object.assign(new Error('i/o error'), { code: 'EIO' });
        }
        return JSON.parse(await fs.readFile(path.join(f.dataDir, rel), 'utf8'));
      },
      read: async (rel) => fs.readFile(path.join(f.dataDir, rel)),
    },
  });
  await assert.rejects(
    () => eioOnGoal.listProjects({ includeSubprojects: true }),
    (err) => err.code === 'EIO',
    'EIO reading goal control record must propagate to caller',
  );
});
