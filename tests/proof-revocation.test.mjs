import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import {
  evaluateUpstreamSeedProvenance,
  appendSeedReviewAlert,
  readSeedReviewAlerts,
} from '../packages/hana-math/seed-provenance.mjs';
import { classifyToolError } from '../packages/hana-math/error-catalog.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerWorkflowTools } from '../packages/hana-math/workflow-tools.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { dispatchRealCore, proofCore, submitVerifiedFact } from './helpers/proof-core-fixture.mjs';

test('revoked proofs remain invalid through pruning, duplicate records and downstream forks', async t => {
  const f = await fixture(t, {
    multiWorker: true,
    createCore: () => proofCore(f.dataDir),
  });

  const p0 = await f.create({ problem: 'source problem', title: 'P0 Source', startGoal: false });
  const stmtA = 'Source Axiom A for test.';
  const stmtB = 'Source Lemma B depending on A.';
  const factA = await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtA });
  const factB = await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtB, predecessors: [factA] });

  const ext0 = await f.service.proofArtifacts.extract({
    projectId: p0.projectId,
    rootFactIds: [factB],
    artifactKind: 'independent_result',
    targetStatement: stmtB,
    title: 'P0 Artifact',
    actor: 'creator',
  });
  const art0Id = ext0.artifact.artifactId;
  const art0Hash = ext0.artifact.contentHash;

  const fork1 = await f.service.forkFromProof({
    sourceProjectId: p0.projectId,
    sourceArtifactId: art0Id,
    mode: 'derive_new_goal',
    newProblem: '1-hop derived goal',
    startGoal: false,
  }, origin);
  const p1Id = fork1.projectId;
  const stmtL1 = '1-hop Lemma L1 depending on seeded B.';
  const factL1 = await submitVerifiedFact(f.dataDir, p1Id, { statement: stmtL1, predecessors: [factB] });
  const ext1 = await f.service.proofArtifacts.extract({
    projectId: p1Id,
    rootFactIds: [factL1],
    artifactKind: 'independent_result',
    targetStatement: stmtL1,
    title: 'P1 Artifact',
    actor: 'creator',
  });
  const art1Id = ext1.artifact.artifactId;

  const fork2 = await f.service.forkFromProof({
    sourceProjectId: p1Id,
    sourceArtifactId: art1Id,
    mode: 'derive_new_goal',
    newProblem: '2-hop derived goal',
    startGoal: false,
  }, origin);
  const p2Id = fork2.projectId;
  await submitVerifiedFact(f.dataDir, p2Id, { statement: '2-hop Corollary L2 depending on L1.', predecessors: [factL1] });

  await dispatchRealCore(f.dataDir, {
    projectId: p0.projectId,
    operation: 'fact_prune',
    args: { fact_ids: [factA, factB], reason: 'fold branch before revocation' },
  });
  const art0Pruned = await f.service.proofArtifacts.get({ projectId: p0.projectId, artifactId: art0Id, refreshValidity: true });
  assert.equal(art0Pruned.artifact.currentValidity.status, 'valid');
  assert.equal(art0Pruned.artifact.contentHash, art0Hash);
  assert.equal((await evaluateUpstreamSeedProvenance(f.dataDir, p1Id)).status, 'valid');
  assert.equal((await evaluateUpstreamSeedProvenance(f.dataDir, p1Id, null, { requireProvenance: true })).status, 'valid');
  assert.equal((await evaluateUpstreamSeedProvenance(f.dataDir, p2Id)).status, 'valid');
  assert.equal((await evaluateUpstreamSeedProvenance(f.dataDir, p2Id, null, { requireProvenance: true })).status, 'valid');

  // Record a seed review alert referencing factA in P0 to verify readSeedReviewAlerts status precedence too.
  await appendSeedReviewAlert(f.dataDir, p0.projectId, {
    sourceArtifactId: art0Id,
    sourceFactId: factA,
    reporterProjectId: p1Id,
    reason: 'suspect axiom A',
  });

  const factA2 = await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtA });
  assert.equal(factA2, factA);
  await dispatchRealCore(f.dataDir, {
    projectId: p0.projectId,
    operation: 'fact_revoke',
    args: { fact_id: factA, reason: 'Counterexample refutes A' },
  });

  const p0Fg = path.join(f.dataDir, 'context', 'projects', p0.projectId, 'shared', 'fact_graph');
  const prunedFileA = path.join(p0Fg, '_pruned', `${factA}.md`);
  const revokedFileA = path.join(p0Fg, '_revoked', `${factA}.md`);
  const prunedBytesBefore = await fs.readFile(prunedFileA);
  await fs.access(revokedFileA);

  // Core proof_fact_evidence rejects with fact_revoked.
  await assert.rejects(
    dispatchRealCore(f.dataDir, { projectId: p0.projectId, operation: 'proof_fact_evidence', args: { factId: factA } }),
    err => err.coreError?.code === 'fact_revoked',
  );

  // Source artifact validity is now invalid, while historical artifact & original contentHash stay intact.
  const art0RevPruned = await f.service.proofArtifacts.get({ projectId: p0.projectId, artifactId: art0Id, refreshValidity: true });
  assert.equal(art0RevPruned.artifact.currentValidity.status, 'invalid');
  assert.deepEqual(art0RevPruned.artifact.currentValidity.revokedFactIds, [factA]);
  assert.equal(art0RevPruned.artifact.contentHash, art0Hash);

  // Restoring/switching to art0 is blocked.
  await assert.rejects(
    f.service.proofArtifacts.restore({ projectId: p0.projectId, artifactId: art0Id, target: 'family', actor: 'creator' }),
    { code: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID' },
  );

  // 1-hop (P1) and 2-hop (P2) normal AND strict upstream checks all report invalid / revoked
  for (const [label, pid] of [['1-hop P1', p1Id], ['2-hop P2', p2Id]]) {
    const normalUp = await evaluateUpstreamSeedProvenance(f.dataDir, pid);
    assert.equal(normalUp.status, 'invalid', `${label} normal upstream check must be invalid`);
    assert.ok(normalUp.upstreamRevokedFactIds.includes(factA), `${label} normal must include ${factA}`);
    const strictUp = await evaluateUpstreamSeedProvenance(f.dataDir, pid, null, { requireProvenance: true });
    assert.equal(strictUp.status, 'invalid', `${label} strict upstream check must be invalid`);
    assert.ok(strictUp.upstreamRevokedFactIds.includes(factA), `${label} strict must include ${factA}`);
  }

  // P1 artifact validity also becomes invalid via upstream revocation, and restore/extract on P1 is blocked.
  const art1RevPruned = await f.service.proofArtifacts.get({ projectId: p1Id, artifactId: art1Id, refreshValidity: true });
  assert.equal(art1RevPruned.artifact.currentValidity.status, 'invalid');
  await assert.rejects(
    f.service.proofArtifacts.restore({ projectId: p1Id, artifactId: art1Id, target: 'family', actor: 'creator' }),
    { code: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID' },
  );

  // Forking (both derive_new_goal and supersede_goal) from P0/art0 and P1/art1 must be rejected
  for (const mode of ['derive_new_goal', 'supersede_goal']) {
    await assert.rejects(
      f.service.forkFromProof({
        sourceProjectId: p0.projectId,
        sourceArtifactId: art0Id,
        mode,
        ...(mode === 'supersede_goal' ? { confirmSupersede: true } : {}),
        newProblem: `Blocked ${mode} after revoke+pruned`,
        startGoal: false,
      }, origin),
      { code: 'FORK_ARTIFACT_INVALID' },
    );
  }
  await assert.rejects(
    f.service.forkFromProof({
      sourceProjectId: p1Id,
      sourceArtifactId: art1Id,
      mode: 'derive_new_goal',
      newProblem: 'Blocked 2-hop fork after P0 revoke+pruned',
      startGoal: false,
    }, origin),
    { code: 'FORK_ARTIFACT_INVALID' },
  );

  // Unpruning A or [A, B] in P0 is blocked.
  await assert.rejects(
    dispatchRealCore(f.dataDir, { projectId: p0.projectId, operation: 'fact_unprune', args: { fact_ids: [factA], reason: 'try' } }),
    err => err.coreError?.code === 'fact_revoked',
  );
  await assert.rejects(
    dispatchRealCore(f.dataDir, { projectId: p0.projectId, operation: 'fact_unprune', args: { fact_ids: [factA, factB], reason: 'try batch' } }),
    err => err.coreError?.code === 'fact_revoked',
  );

  const activeFileA = path.join(p0Fg, 'facts', `${factA}.md`);
  await fs.copyFile(revokedFileA, activeFileA);

  const art0RevActive = await f.service.proofArtifacts.get({ projectId: p0.projectId, artifactId: art0Id, refreshValidity: true });
  assert.equal(art0RevActive.artifact.currentValidity.status, 'invalid');
  assert.deepEqual(art0RevActive.artifact.currentValidity.revokedFactIds, [factA]);

  await assert.rejects(
    f.service.proofArtifacts.extract({
      projectId: p0.projectId,
      rootFactIds: [factA],
      artifactKind: 'independent_result',
      targetStatement: stmtA,
      actor: 'creator',
    }),
    { code: 'PROOF_FACT_REVOKED' },
  );

  assert.equal((await evaluateUpstreamSeedProvenance(f.dataDir, p1Id)).status, 'invalid');
  assert.equal((await evaluateUpstreamSeedProvenance(f.dataDir, p2Id)).status, 'invalid');

  const alerts = await readSeedReviewAlerts(f.dataDir, p0.projectId);
  assert.equal(alerts.alerts[0].sourceFactStatus, 'revoked', 'revoked must beat leftover active copy in alert status');

  await assert.rejects(
    f.service.forkFromProof({
      sourceProjectId: p0.projectId,
      sourceArtifactId: art0Id,
      mode: 'derive_new_goal',
      newProblem: 'Blocked fork after revoke+active',
      startGoal: false,
    }, origin),
    { code: 'FORK_ARTIFACT_INVALID' },
  );

  // Residual files on disk were never proactively deleted.
  assert.deepEqual(await fs.readFile(prunedFileA), prunedBytesBefore);
  await fs.access(activeFileA);
  await fs.access(revokedFileA);
});

test('revocation during staging prevents succession, derivation and publication', async t => {
  let injectBeforeCommit = null;
  let injectAfterRecheck = null;
  const f = await fixture(t, {
    multiWorker: true,
    createCore: () => {
      const inner = proofCore(f.dataDir);
      return {
        async call(binding, operation, args) {
          const res = await inner.call(binding, operation, args);
          if (operation === 'proof_artifact_check_validity' && typeof injectAfterRecheck === 'function') {
            await injectAfterRecheck(binding, res);
          }
          return res;
        },
        dispose: () => inner.dispose(),
      };
    },
    onSuccessionPhase: async (phase, info) => {
      if (phase === 'after_staging_ready' && typeof injectBeforeCommit === 'function') {
        const fn = injectBeforeCommit;
        injectBeforeCommit = null;
        await fn(info);
      }
    },
  });

  // Case A: forkFromProof (derive_new_goal) where A is pruned-only during preflight,
  // then resubmitted and formally revoked RIGHT before commit (leaving _revoked/A + _pruned/A).
  const p0 = await f.create({ problem: 'Preflight race derive', title: 'Race Derive', startGoal: false });
  const stmtA = 'Preflight race Fact A.';
  const factA = await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtA });
  const ext0 = await f.service.proofArtifacts.extract({
    projectId: p0.projectId,
    rootFactIds: [factA],
    artifactKind: 'independent_result',
    targetStatement: stmtA,
    actor: 'creator',
  });
  await dispatchRealCore(f.dataDir, {
    projectId: p0.projectId,
    operation: 'fact_prune',
    args: { fact_ids: [factA], reason: 'prune before preflight' },
  });

  let firedDeriveRace = false;
  let validityChecksP0 = 0;
  // Fire right AFTER liveRecheck's proof_artifact_check_validity returns 'valid' (2nd check),
  // so ONLY assertSourceArtifactClosureLiveOnDisk inside withFactMutationLock can block the commit
  injectAfterRecheck = async (binding) => {
    if (binding.projectId !== p0.projectId) return;
    validityChecksP0 += 1;
    if (validityChecksP0 === 2) {
      injectAfterRecheck = null;
      firedDeriveRace = true;
      await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtA });
      await dispatchRealCore(f.dataDir, {
        projectId: p0.projectId,
        operation: 'fact_revoke',
        args: { fact_id: factA, reason: 'revoked in liveRecheck->commit lock window' },
      });
    }
  };
  await assert.rejects(
    f.service.forkFromProof({
      sourceProjectId: p0.projectId,
      sourceArtifactId: ext0.artifact.artifactId,
      mode: 'derive_new_goal',
      newProblem: 'Must abort at commit lock',
      startGoal: false,
    }, origin),
    { code: 'FORK_ARTIFACT_INVALID' },
  );
  assert.equal(firedDeriveRace, true, 'post-recheck derive race hook must have fired');

  // Case B: forkFromProof (supersede_goal) where revocation + leftover active copy lands after staging ready,
  // right before liveRecheck & commit lock.
  const p1 = await f.create({ problem: 'Preflight race supersede', title: 'Race Supersede', startGoal: false });
  const stmtS = 'Preflight race Supersede Fact S.';
  const factS = await submitVerifiedFact(f.dataDir, p1.projectId, { statement: stmtS });
  const ext1 = await f.service.proofArtifacts.extract({
    projectId: p1.projectId,
    rootFactIds: [factS],
    artifactKind: 'independent_result',
    targetStatement: stmtS,
    actor: 'creator',
  });
  const p1Fg = path.join(f.dataDir, 'context', 'projects', p1.projectId, 'shared', 'fact_graph');
  let firedSupersedeRace = false;
  injectBeforeCommit = async () => {
    firedSupersedeRace = true;
    await dispatchRealCore(f.dataDir, {
      projectId: p1.projectId,
      operation: 'fact_revoke',
      args: { fact_id: factS, reason: 'revoked before supersede commit' },
    });
    // Also place a leftover active copy so only revocation-first logic can block commit
    await fs.copyFile(path.join(p1Fg, '_revoked', `${factS}.md`), path.join(p1Fg, 'facts', `${factS}.md`));
  };
  await assert.rejects(
    f.service.forkFromProof({
      sourceProjectId: p1.projectId,
      sourceArtifactId: ext1.artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      newProblem: 'Must abort supersede at commit lock',
      startGoal: false,
    }, origin),
    { code: 'FORK_ARTIFACT_INVALID' },
  );
  assert.equal(firedSupersedeRace, true, 'supersede race hook must have fired');
  // Source p1 must NOT have been marked superseded.
  const p1Status = await f.service.status(p1.projectId, origin);
  assert.notEqual(p1Status.lifecycle, 'superseded');

  // Case C: ProofArtifactService extract() race — upstream source revokes (with pruned duplicate)
  // AFTER Core proof_artifact_extract returns and BEFORE atomic commit lock's assertClosureLiveOnDisk.
  const pUp = await f.create({ problem: 'Upstream publish race', title: 'Up Race', startGoal: false });
  const stmtU = 'Upstream Fact U for publish race.';
  const factU = await submitVerifiedFact(f.dataDir, pUp.projectId, { statement: stmtU });
  const extUp = await f.service.proofArtifacts.extract({
    projectId: pUp.projectId,
    rootFactIds: [factU],
    artifactKind: 'independent_result',
    targetStatement: stmtU,
    actor: 'creator',
  });
  const derived = await f.service.forkFromProof({
    sourceProjectId: pUp.projectId,
    sourceArtifactId: extUp.artifact.artifactId,
    mode: 'derive_new_goal',
    newProblem: 'Child publish race',
    startGoal: false,
  }, origin);
  const stmtChild = 'Child Lemma depending on U.';
  const factChild = await submitVerifiedFact(f.dataDir, derived.projectId, { statement: stmtChild, predecessors: [factU] });
  await dispatchRealCore(f.dataDir, {
    projectId: pUp.projectId,
    operation: 'fact_prune',
    args: { fact_ids: [factU], reason: 'prune U first' },
  });

  // Intercept Core proof_artifact_extract on derived: let extraction succeed, then revoke U in pUp
  // right before proofArtifacts.extract enters assertClosureLiveOnDisk under lock
  let injectedRace = false;
  const racingArtifacts = createProofArtifactService({
    dataDir: f.dataDir,
    callCore: async (projectId, operation, args) => {
      const res = await dispatchRealCore(f.dataDir, { projectId, operation, args });
      if (!injectedRace && projectId === derived.projectId && operation === 'proof_artifact_extract') {
        injectedRace = true;
        await submitVerifiedFact(f.dataDir, pUp.projectId, { statement: stmtU });
        await dispatchRealCore(f.dataDir, {
          projectId: pUp.projectId,
          operation: 'fact_revoke',
          args: { fact_id: factU, reason: 'upstream revoked before child artifact commit' },
        });
      }
      return res;
    },
  });
  t.after(() => racingArtifacts.dispose());
  await assert.rejects(
    racingArtifacts.extract({
      projectId: derived.projectId,
      rootFactIds: [factChild],
      artifactKind: 'independent_result',
      targetStatement: stmtChild,
      actor: 'creator',
    }),
    { code: 'PROOF_FACT_REVOKED' },
  );
  assert.equal(injectedRace, true);
  // Confirm zero artifact was committed in derived project.
  const listed = await racingArtifacts.list({ projectId: derived.projectId });
  assert.equal(listed.artifacts.length, 0);
});

async function proofWorkspace(t) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-proof-history-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const callCore = (projectId, operation, args) => dispatchRealCore(dataDir, { projectId, operation, args });
  return { dataDir, callCore };
}

test('superseded branches freeze when the same proof occurs in both revoked and pruned history', async t => {
  const { dataDir, callCore } = await proofWorkspace(t);

  const projectId = 'project-superseded';
  const stmtA = 'Superseded broadcast Fact A.';
  const factA = await submitVerifiedFact(dataDir, projectId, { statement: stmtA });
  let superseded = false;
  const resolveProjectState = async () => ({
    state: 'paused',
    isSuperseded: superseded,
    completionFactIds: [],
    title: 'Superseded result',
    problem: 'Test superseded revocation broadcast.',
  });
  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const internalRevokeAuthority = Symbol('superseded-revoke');
  const proofRefinement = createProofRefinementService({
    dataDir,
    proofArtifacts,
    callCore,
    resolveProjectState,
    internalRevokeAuthority,
  });
  t.after(async () => {
    await proofRefinement.dispose();
    await proofArtifacts.dispose();
  });

  const ext = await proofArtifacts.extract({
    projectId,
    rootFactIds: [factA],
    artifactKind: 'independent_result',
    targetStatement: stmtA,
    actor: 'creator',
  });
  const { branch } = await proofRefinement.createBranch({
    projectId,
    baseArtifactId: ext.artifact.artifactId,
    name: 'superseded-branch',
    objective: 'Check revoked broadcast with residual active file',
  });

  // Revoke factA, then place a residual active copy back in facts/ alongside _revoked/.
  await dispatchRealCore(dataDir, { projectId, operation: 'fact_revoke', args: { fact_id: factA, reason: 'Original proof revoked' } });
  const fgRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared', 'fact_graph');
  await fs.copyFile(path.join(fgRoot, '_revoked', `${factA}.md`), path.join(fgRoot, 'facts', `${factA}.md`));

  superseded = true;
  const broadcast = await proofRefinement.markRevokedFactsImpact(
    { projectId, revokedFactIds: [factA], reason: 'Original proof revoked', actor: 'system' },
    internalRevokeAuthority,
  );
  assert.equal(broadcast.affectedBranches.length, 1, 'superseded broadcast must recognize _revoked over residual facts copy');
  assert.equal(broadcast.affectedBranches[0].branchId, branch.branchId);
  const afterBranch = await proofRefinement.getBranch({ projectId, branchId: branch.branchId });
  assert.equal(afterBranch.branch.errorFreeze?.status, 'revoked');
});

test('a pruned proof can be restored until revocation', async t => {
  const { dataDir, callCore } = await proofWorkspace(t);

  const projectId = 'project-prune';
  await fs.mkdir(path.join(dataDir, 'research', 'projects', projectId), { recursive: true });
  const stmtA = 'Pruned dependency A.';
  const stmtB = 'Alternate proof B.';
  const factA = await submitVerifiedFact(dataDir, projectId, { statement: stmtA });
  const factB = await submitVerifiedFact(dataDir, projectId, { statement: stmtB });

  const proofArtifacts = createProofArtifactService({
    dataDir,
    callCore,
    resolveProjectState: async () => ({
      state: 'paused',
      isSuperseded: false,
      completionFactIds: [],
      title: 'Pruned proof',
      problem: 'Test pruned-only restore and alert status.',
    }),
  });
  t.after(() => proofArtifacts.dispose());

  // Extract v1 on factA, then extract v2 on factB in the same family so v2 becomes family current.
  const v1 = await proofArtifacts.extract({
    projectId,
    rootFactIds: [factA],
    artifactKind: 'independent_result',
    targetStatement: stmtA,
    actor: 'creator',
  });
  const v2 = await proofArtifacts.extract({
    projectId,
    artifactFamilyId: v1.artifact.artifactFamilyId,
    rootFactIds: [factB],
    artifactKind: 'independent_result',
    targetStatement: stmtB,
    actor: 'creator',
  });
  assert.equal(v2.artifact.isFamilyCurrent, true);

  // Prune factA (NOT revoked). Historical proof v1 remains valid and can be restored
  await dispatchRealCore(dataDir, {
    projectId,
    operation: 'fact_prune',
    args: { fact_ids: [factA], reason: 'fold old branch' },
  });

  // readSeedReviewAlerts distinguishes 'pruned' from 'missing'
  await appendSeedReviewAlert(dataDir, projectId, {
    sourceFactId: factA,
    reporterProjectId: 'project-downstream',
    reason: 'Reviewing pruned source fact',
  });
  const alertsPruned = await readSeedReviewAlerts(dataDir, projectId);
  assert.equal(alertsPruned.alerts[0].sourceFactStatus, 'pruned');

  // proofArtifacts.restore succeeds on pruned-only historical proof and reports prunedDependencyFactIds
  const restored = await proofArtifacts.restore({
    projectId,
    artifactId: v1.artifact.artifactId,
    target: 'family',
    actor: 'creator',
  });
  assert.equal(restored.restoredArtifactId, v1.artifact.artifactId);
  assert.equal(restored.familyCurrentArtifactId, v1.artifact.artifactId);
  assert.deepEqual(restored.prunedDependencyFactIds, [factA]);

  await dispatchRealCore(dataDir, {
    projectId,
    operation: 'fact_revoke',
    args: { fact_id: factA, reason: 'confirmed error in pruned fact' },
  });
  await assert.rejects(
    proofArtifacts.restore({
      projectId,
      artifactId: v1.artifact.artifactId,
      target: 'family',
      actor: 'creator',
    }),
    { code: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID' },
  );
  const alertsRevoked = await readSeedReviewAlerts(dataDir, projectId);
  assert.equal(alertsRevoked.alerts[0].sourceFactStatus, 'revoked');
});

test('an archived dependency can be recovered but a missing dependency cannot', async (t) => {
  const f = await fixture(t, {
    multiWorker: true,
    createCore: () => proofCore(f.dataDir),
  });

  const p0 = await f.create({ title: 'Rework A1 Source', problem: 'Rework A1 pruned feedback', startGoal: false });
  const stmtA = 'Axiom A for Rework A1.';
  const stmtB = 'Theorem B depending on A for Rework A1.';
  const factA = await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtA });
  const factB = await submitVerifiedFact(f.dataDir, p0.projectId, { statement: stmtB, predecessors: [factA] });

  const ext0 = await f.service.proofArtifacts.extract({
    projectId: p0.projectId,
    rootFactIds: [factB],
    artifactKind: 'independent_result',
    targetStatement: stmtB,
    title: 'Initial B',
    actor: 'creator',
  });
  const art0Id = ext0.artifact.artifactId;

  // Prune [factA, factB] without revoking
  await dispatchRealCore(f.dataDir, {
    projectId: p0.projectId,
    operation: 'fact_prune',
    args: { fact_ids: [factA, factB], reason: 'fold before testing extract/fork feedback' },
  });

  let prunedErr = null;
  try {
    await f.service.proofArtifacts.extract({
      projectId: p0.projectId,
      rootFactIds: [factB],
      artifactKind: 'independent_result',
      targetStatement: stmtB,
      actor: 'creator',
    });
  } catch (err) {
    prunedErr = err;
  }
  assert.ok(prunedErr, 'extract on pruned fact must throw');
  assert.equal(prunedErr.code, 'PROOF_FACT_PRUNED');
  assert.deepEqual(prunedErr.prunedFactIds, [factA, factB]);
  const classifiedPruned = classifyToolError(prunedErr.code, { cause: prunedErr });
  assert.deepEqual(classifiedPruned.details?.prunedFactIds, [factA, factB]);

  let missingErr = null;
  try {
    await f.service.proofArtifacts.extract({
      projectId: p0.projectId,
      rootFactIds: ['deadbeefdeadbeef'],
      artifactKind: 'independent_result',
      targetStatement: 'Missing fact',
      actor: 'creator',
    });
  } catch (err) {
    missingErr = err;
  }
  assert.ok(missingErr, 'extract on truly missing fact must throw');
  assert.equal(missingErr.code, 'PROOF_FACT_MISSING');
  assert.equal(missingErr.prunedFactIds, undefined);
  assert.equal(missingErr.recoveryAction, undefined);
  const classifiedMissing = classifyToolError(missingErr.code, { cause: missingErr });
  assert.notEqual(classifiedMissing.recovery?.tool, 'fact_prune');
  assert.doesNotMatch(classifiedMissing.message || '', /fact_unprune|fact_prune/);

  const restored = await f.service.proofArtifacts.restore({
    projectId: p0.projectId,
    artifactId: art0Id,
    target: 'family',
    actor: 'creator',
  });
  assert.deepEqual(restored.prunedDependencyFactIds, [factA, factB]);

  const forked = await f.service.forkFromProof({
    sourceProjectId: p0.projectId,
    sourceArtifactId: art0Id,
    mode: 'derive_new_goal',
    newProblem: 'Derived from historical artifact with pruned dependencies',
    startGoal: false,
  }, origin);
  assert.deepEqual(forked.prunedDependencyFactIds, [factA, factB]);
  const fgDir = path.join(f.dataDir, 'context', 'projects', p0.projectId, 'shared', 'fact_graph');
  await assert.rejects(() => fs.access(path.join(fgDir, 'facts', `${factA}.md`)), { code: 'ENOENT' });
  await assert.rejects(() => fs.access(path.join(fgDir, 'facts', `${factB}.md`)), { code: 'ENOENT' });
});

test('Main can execute the Objective restore recovery verbatim and re-extract the original proof', async t => {
  const f = await fixture(t, { createCore: () => proofCore(f.dataDir) });
  const p0 = await f.create({ problem: 'Restore a proof with an archived premise.' });
  const { objectiveId } = await f.service.invokeObjective('objective', {
    action: 'create', title: 'Restore', statement: 'Verify the two-step bound.',
  }, p0.context);
  const stmtB = 'Theorem B depending on A.';
  const factA = await submitVerifiedFact(f.dataDir, p0.projectId, { objectiveId, statement: 'Axiom A.' });
  const factB = await submitVerifiedFact(f.dataDir, p0.projectId, { objectiveId, statement: stmtB, predecessors: [factA] });
  const archived = await f.service.invokeObjective('fact_prune', {
    action: 'archive', factIds: [factA, factB], reason: 'Archive the complete branch.',
  }, p0.context);
  assert.deepEqual(archived.archivedFactIds, [factA, factB]);
  const tools = new Map();
  const toolSdk = {
    dataDir: f.dataDir,
    tools: {
      async register(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
  };
  const disposeResearch = await registerMathResearch(
    toolSdk,
    {
      run: async () => assert.fail('unexpected legacy research run'),
      status: async () => assert.fail('unexpected legacy research status'),
      setupStatus: async () => assert.fail('unexpected legacy research setupStatus'),
      setToolMode: async () => assert.fail('unexpected legacy research setToolMode'),
      result: async () => assert.fail('unexpected legacy research result'),
      stop: async () => assert.fail('unexpected legacy research stop'),
      invoke: async () => assert.fail('unexpected legacy research invoke'),
      recordSubmissionInputRejection: async () => false,
    },
    f.service,
  );
  const disposeWorkflow = await registerWorkflowTools(toolSdk, {
    projects: f.service,
    proofArtifacts: f.service.proofArtifacts,
  });
  t.after(async () => {
    await disposeWorkflow();
    await disposeResearch?.dispose?.();
  });

  const extractArgs = {
    action: 'extract',
    projectId: p0.projectId,
    artifactId: null,
    rootFactIds: [factB],
    artifactKind: 'independent_result',
    targetStatement: stmtB,
    title: 'Re-extracted B after unprune',
    concludingFactId: null,
    artifactFamilyId: null, cursor: null,
    setCanonical: null,
    target: null,
    confirm: null,
    detail: 'full',
    context: origin,
  };
  const failedExtract = await tools.get('manage_proof_artifact').execute(extractArgs);
  assert.equal(failedExtract.isError, true);
  assert.equal(failedExtract.details.error.code, 'PROOF_FACT_PRUNED');
  const { recovery, message } = failedExtract.details.error;
  assert.equal(recovery.tool, 'fact_prune');
  assert.equal(recovery.actor, 'project_main');
  assert.equal(recovery.action, 'restore');
  assert.match(message, /project Main/i);
  assert.deepEqual(recovery.arguments, { factIds: [factA, factB] });

  const restore = context => tools.get(recovery.tool).execute({ action: recovery.action, ...recovery.arguments, context });
  const denied = await restore(origin);
  assert.equal(denied.details.error.code, 'PROJECT_MAIN_DENIED');
  const restored = await restore(p0.context);
  assert.equal(restored.isError ?? false, false, JSON.stringify(restored.details));
  assert.deepEqual(restored.details.restoredFactIds, [factA, factB]);

  // Retry manage_proof_artifact(extract) now succeeds
  const recoveredExtract = await tools.get('manage_proof_artifact').execute(extractArgs);
  assert.equal(recoveredExtract.isError ?? false, false, JSON.stringify(recoveredExtract.details));
  assert.equal(recoveredExtract.details.ok, true);
  assert.equal(recoveredExtract.details.artifact.currentValidity.status, 'valid');
});
