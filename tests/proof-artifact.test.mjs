import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PROJECT_CORE_OPERATIONS } from '../packages/hana-math/runtime/research-runtime.mjs';
import { createProofArtifactService, GOAL_PROOF_FAMILY_ID } from '../packages/hana-math/proof-artifact-service.mjs';
import {
  BUNDLE_POINT_IN_TIME_DISCLAIMER,
  buildProofArtifactBundleFiles,
  buildProofArtifactZip,
  writeProofArtifactBundleDirectory,
  exportAndStageProofArtifact,
} from '../packages/hana-math/proof-artifact-export.mjs';
import { proofCoreCaller, proofPython, seedFacts } from './helpers/proof-core-fixture.mjs';

async function createSyntheticWorkspace(projectId, { state = 'paused', problemText = '# Synthetic Index-4 Rigidity\n' } = {}) {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-pa-test-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  const projDir = path.join(dataDir, 'research', 'projects', projectId);
  await fs.mkdir(sharedRoot, { recursive: true });
  await fs.mkdir(projDir, { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), problemText, 'utf8');
  await fs.writeFile(path.join(projDir, 'project.json'), JSON.stringify({ projectId, title: 'Index-4 Rigidity' }), 'utf8');
  await fs.writeFile(path.join(projDir, 'goal.json'), JSON.stringify({ goalId: 'goal-1', state }), 'utf8');

  // Theta spans seven facts. The second root adds one, leaving two unrelated facts outside the union.
  const facts = seedFacts(sharedRoot, projectId, [
    { key: 'fDirichlet', statement: '支撑函数与 Dirichlet 谱性质 (Index-4 spectral base)',
      proof: 'Spectral estimate via Rayleigh quotient.',
      glossary: { '\\lambda_1': 'First Dirichlet eigenvalue of support function' },
      external_refs: [{ title: 'Fraser-Schoen 2016', author: 'A. Fraser and R. Schoen', year: 2016, doi: '10.1007/s00222-015-0604-x' }] },
    { key: 'fRadial', statement: '径向映射与嵌入性质',
      proof: 'Radial projection yields embedded boundary.', preds: ['fDirichlet'] },
    { key: 'fConvex', statement: '凸补盘与 Gauss 映射结构',
      proof: 'Convex complementary disks govern Gauss map.', preds: ['fRadial'] },
    { key: 'fSpecCount', statement: '闭 Gauss 覆盖谱计数',
      proof: 'Eigenvalue multiplicity bound on closed cover.', preds: ['fDirichlet', 'fConvex'] },
    { key: 'fGenusZero', statement: '一般属零指标下界与 Gauss 延拓',
      proof: 'Genus-zero index lower bound via Gauss extension.', preds: ['fSpecCount', 'fConvex'] },
    { key: 'fSixDomain', statement: 'Gauss 双覆盖六域定理',
      proof: 'Double cover decomposes into six nodal domains.', preds: ['fGenusZero'],
      glossary: { '\\Theta': 'Theta-graph nodal decomposition of Gauss double cover' } },
    { key: 'fThetaRoot', statement: 'θ 图刚性与正高度合并端对',
      proof: 'Theta-graph rigidity forces merged positive-height ends.', preds: ['fSixDomain'] },
    { key: 'fVarRoot', statement: '支撑差界面变分公式',
      proof: 'First variation of support difference across interface.', preds: ['fDirichlet'] },
    // Unrelated branches
    { key: 'fOnesided', statement: '单侧曲面辅助估计 (unrelated)',
      proof: 'One-sided surface lemma.' },
    { key: 'fGenus1', statement: '属一曲面局部引理 (unrelated)',
      proof: 'Genus-1 local bound.', preds: ['fOnesided'] },
  ].map(spec => ({ ...spec, intuition: 'Synthetic test intuition.' })));

  const callCore = proofCoreCaller(dataDir, 'control-test01', 'proof-artifact-test');

  return {
    dataDir,
    sharedRoot,
    callCore,
    facts,
    cleanup: () => fs.rm(dataDir, { recursive: true, force: true }),
  };
}

test('Phase 1B: 3-row permission matrix, isomorphic Test A/B/C closures, and strict target-coverage gate', async () => {
  const pid = 'project-index4-synth';
  const env = await createSyntheticWorkspace(pid, { state: 'paused' });
  try {
    let projectState = 'paused';
    let completionFactIds = [];
    const svc = createProofArtifactService({
      dataDir: env.dataDir,
      callCore: env.callCore,
      resolveProjectState: async () => ({
        exists: true,
        state: projectState,
        goalId: 'goal-1',
        completionFactIds,
        completionAt: projectState === 'completed' ? 1797000000000 : null,
        title: 'Index-4 Rigidity',
        problemText: '# Synthetic Index-4 Rigidity\n',
      }),
    });

    // --- Unfinished (paused) project: Test A (7-fact independent_result closure) ---
    const resA = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.facts.fThetaRoot],
      targetStatement: 'θ 图刚性与正高度合并端对',
      title: 'Theta-Graph Rigidity',
    });
    assert.equal(resA.artifact.artifactKind, 'independent_result');
    assert.equal(resA.artifact.coversOriginalGoal, false, 'v2.2: independent_result always has coversOriginalGoal: false');
    assert.equal(resA.artifact.proofManifest.factCount, 7, 'Test A closure must contain exactly 7 facts');
    assert.equal(resA.canonicalArtifactId, null, 'setCanonical omitted/false must leave canonicalArtifactId null');
    assert.equal(resA.permissions.canExtractIndependent, true);
    assert.equal(resA.permissions.canExtractGoalProof, false);
    assert.equal(resA.permissions.canPromoteCanonical, true, 'v2.2: user may explicitly promote valid independent_result to Canonical');
    assert.equal(resA.permissions.canRefine, true, 'v2.2: paused project permits isolated refinement');
    // Test C: faithful inclusion of spectral predecessor fDirichlet, and exclusion of unrelated branches
    const closureA = new Set(resA.artifact.proofManifest.closureFactIds);
    assert.equal(closureA.has(env.facts.fDirichlet), true, 'Test C: must faithfully keep declared spectral predecessor');
    assert.equal(closureA.has(env.facts.fOnesided), false, 'unrelated one-sided branch must not enter closure');
    assert.equal(closureA.has(env.facts.fGenus1), false, 'unrelated genus-1 branch must not enter closure');

    // --- Unfinished project: Test B (multi-root union = 8 facts, deduplicated shared predecessor) ---
    const resB = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.facts.fThetaRoot, env.facts.fVarRoot],
      targetStatement: 'θ 图刚性与支撑差界面变分公式联合成果',
    });
    assert.equal(resB.artifact.proofManifest.factCount, 8, 'Test B multi-root union must deduplicate shared predecessor to 8 facts');

    // --- Unfinished project MUST still refuse goal_proof (coversOriginalGoal: true requires completed + evidence) ---
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot],
        targetStatement: 'Full Index-4 Rigidity Goal',
      }),
      (err) => err.code === 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
    );
    // v2.2: Explicit promotion of valid independent_result to Canonical Proof IS allowed on paused project
    // with { verified: true, isCanonical: true, coversOriginalGoal: false }, without mutating original Goal state!
    const canonInd = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.facts.fThetaRoot],
      targetStatement: 'θ 图刚性与正高度合并端对',
      setCanonical: true,
    });
    assert.equal(canonInd.canonicalArtifactId, canonInd.artifact.artifactId);
    assert.equal(canonInd.artifact.isCanonical, true);
    assert.equal(canonInd.artifact.coversOriginalGoal, false);
    assert.equal(projectState, 'paused', 'Promoting independent_result must never mutate original Goal state');
    // Active project disables refinement until paused/stopped
    projectState = 'active';
    const activeList = await svc.list({ projectId: pid });
    assert.equal(activeList.permissions.isActiveGoal, true);
    assert.equal(activeList.permissions.canRefine, false, 'active project must pause/stop before refinement');

    // --- Completed project: strict target-coverage gate (§1B + Blocker 01) ---
    projectState = 'completed';
    // Legacy completed project with NO completionFactIds -> MUST reject goal_proof!
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot],
        targetStatement: 'θ 图刚性与正高度合并端对',
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );

    // Bind authoritative Goal completion facts
    completionFactIds = [env.facts.fThetaRoot];

    // Blocker 01 regression: verified fact in graph (and even in completionFactIds) whose statement does NOT match targetStatement MUST be rejected!
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot],
        targetStatement: 'There exist infinitely many prime numbers.',
        setCanonical: false,
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
    // Non-completion fact with matching statement still rejected for goal_proof (allowed as independent_result)
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fVarRoot],
        targetStatement: '支撑差界面变分公式',
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );

    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot],
        targetStatement: 'Full Goal',
        coverageBasis: 'human_confirmation_only',
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot],
        targetStatement: 'Full Goal',
        coverageBasis: 'legacy_completed_flag',
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot, env.facts.fVarRoot],
        targetStatement: 'θ 图刚性与正高度合并端对',
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_INCOMPLETE',
    );
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [env.facts.fThetaRoot],
        targetStatement: 'θ 图刚性与正高度合并端对',
        missingConcludingFact: true,
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_INCOMPLETE',
    );

    // Major 01 regression: goal_proof with setCanonical: false MUST NOT overwrite existing Canonical Pointer!
    const prevCanonBeforeCand = canonInd.artifact.artifactId;
    const goalCand = await svc.extract({
      projectId: pid,
      artifactKind: 'goal_proof',
      rootFactIds: [env.facts.fThetaRoot],
      targetStatement: 'θ 图刚性与正高度合并端对',
      coverageBasis: 'verified_concluding_fact',
      setCanonical: false,
    });
    assert.equal(goalCand.canonicalArtifactId, prevCanonBeforeCand, 'Major 01: setCanonical:false must not overwrite Canonical Pointer');
    assert.equal(goalCand.artifact.isCanonical, false);
    assert.equal(goalCand.artifact.coversOriginalGoal, true);
    assert.equal(goalCand.artifact.validationSnapshot.coverageEvidence.basis, 'goal_completion_exact_statement');

    // Valid goal_proof with explicit setCanonical: true promotes Canonical Pointer
    const goalV1 = await svc.extract({
      projectId: pid,
      artifactKind: 'goal_proof',
      rootFactIds: [env.facts.fThetaRoot],
      targetStatement: 'θ 图刚性与正高度合并端对',
      coverageBasis: 'verified_concluding_fact',
      setCanonical: true,
    });
    assert.equal(goalV1.artifact.artifactKind, 'goal_proof');
    assert.equal(goalV1.artifact.coversOriginalGoal, true);
    assert.equal(goalV1.artifact.artifactFamilyId, GOAL_PROOF_FAMILY_ID);
    assert.equal(goalV1.canonicalArtifactId, goalV1.artifact.artifactId);
    assert.equal(goalV1.artifact.validationSnapshot.targetCoverageVerified, true);
    assert.equal(goalV1.permissions.canRefine, true);

    // v2.2: Completed project also permits explicitly promoting an independent_result to Canonical while keeping coversOriginalGoal: false
    const promotedIndCompleted = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.facts.fVarRoot],
      targetStatement: 'Variational formula',
      setCanonical: true,
    });
    assert.equal(promotedIndCompleted.canonicalArtifactId, promotedIndCompleted.artifact.artifactId);
    assert.equal(promotedIndCompleted.artifact.coversOriginalGoal, false);

    await svc.dispose();
  } finally {
    await env.cleanup();
  }
});

test('Phase 1B: multi-family independent evolution, dual Restore semantics, revoke-blocks-restore, contentHash stability, and cross-archive durability', async () => {
  const pid = 'project-multi-fam';
  const env = await createSyntheticWorkspace(pid, { state: 'completed' });
  try {
    const makeSvc = () => createProofArtifactService({
      dataDir: env.dataDir,
      callCore: env.callCore,
      resolveProjectState: async () => ({
        exists: true,
        state: 'completed',
        goalId: 'goal-1',
        completionFactIds: [env.facts.fThetaRoot],
        completionAt: 1797000000000,
        title: 'Multi-Family Test',
        problemText: '# Multi-Family Problem\n',
      }),
    });
    const svc = makeSvc();

    // Goal proof v1.0 & v1.1
    const g1 = await svc.extract({
      projectId: pid,
      artifactKind: 'goal_proof',
      rootFactIds: [env.facts.fThetaRoot],
      targetStatement: 'θ 图刚性与正高度合并端对',
      setCanonical: true,
    });
    const g2 = await svc.extract({
      projectId: pid,
      artifactKind: 'goal_proof',
      rootFactIds: [env.facts.fThetaRoot, env.facts.fVarRoot],
      concludingFactId: env.facts.fThetaRoot,
      targetStatement: 'θ 图刚性与正高度合并端对',
      setCanonical: true,
    });
    assert.equal(g2.artifact.displayVersion, 'v1.1');
    assert.equal(g2.canonicalArtifactId, g2.artifact.artifactId);

    // Independent family A: v1.0 -> v1.1
    const famA1 = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.facts.fVarRoot],
      targetStatement: 'Independent A',
    });
    const famA2 = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      artifactFamilyId: famA1.artifact.artifactFamilyId,
      rootFactIds: [env.facts.fVarRoot, env.facts.fOnesided],
      targetStatement: 'Independent A extended',
    });
    assert.equal(famA2.artifact.displayVersion, 'v1.1');

    // Compare g1 vs g2
    const diff = await svc.compare({
      projectId: pid,
      baseArtifactId: g1.artifact.artifactId,
      candidateArtifactId: g2.artifact.artifactId,
    });
    assert.deepEqual(diff.structural.addedFactIds, [env.facts.fVarRoot]);
    assert.deepEqual(diff.structural.removedFactIds, []);
    assert.equal(diff.metrics.factCountDelta, 1);

    // Dual Restore #1: default/family restore on independent_result MUST NOT touch project Canonical Pointer!
    const restFam = await svc.restore({ projectId: pid, artifactId: famA1.artifact.artifactId });
    assert.equal(restFam.canonicalArtifactId, g2.artifact.artifactId, 'Family restore of independent_result must not touch Canonical Pointer');
    assert.equal(restFam.familyCurrentArtifactId, famA1.artifact.artifactId);

    // Dual Restore #1b (v2.2): explicit target:'canonical' promotes independent_result to Canonical with coversOriginalGoal: false
    const promoteFamCanon = await svc.restore({ projectId: pid, artifactId: famA1.artifact.artifactId, target: 'canonical' });
    assert.equal(promoteFamCanon.canonicalArtifactId, famA1.artifact.artifactId);
    assert.equal(promoteFamCanon.coversOriginalGoal, false);

    // Dual Restore #2: restoring goal_proof v1.0 updates Canonical Pointer without deleting v1.1 or touching family A
    const restGoal = await svc.restore({ projectId: pid, artifactId: g1.artifact.artifactId });
    assert.equal(restGoal.canonicalArtifactId, g1.artifact.artifactId);
    assert.equal(restGoal.coversOriginalGoal, true);
    const listedBeforeRevoke = await svc.list({ projectId: pid });
    assert.equal(listedBeforeRevoke.artifacts.length, 4, 'Restore must never delete historical versions');
    assert.equal(listedBeforeRevoke.families[famA1.artifact.artifactFamilyId].currentArtifactId, famA1.artifact.artifactId);

    // Minor 01 diagnostic: healthy before orphan injection, detects orphaned disk record without deleting it
    const diagClean = await svc.diagnose({ projectId: pid });
    assert.equal(diagClean.healthy, true);
    assert.equal(diagClean.orphanedArtifactIds.length, 0);
    const orphanPath = path.join(env.dataDir, 'proof-artifacts', pid, 'artifacts', 'pa-deadbeef0001.json');
    await fs.writeFile(orphanPath, '{"schemaVersion":1,"artifactId":"pa-deadbeef0001"}\n', 'utf8');
    const diagOrphan = await svc.diagnose({ projectId: pid });
    assert.equal(diagOrphan.healthy, false);
    assert.deepEqual(diagOrphan.orphanedArtifactIds, ['pa-deadbeef0001']);
    await fs.access(orphanPath); // diagnose() MUST remain read-only and never auto-delete

    // Revoke fDirichlet in live fact_graph via real Python Core!
    const hashBeforeRevoke = g1.artifact.contentHash;
    await env.callCore(pid, 'fact_revoke', { fact_id: env.facts.fDirichlet, reason: 'Synthetic gap found in spectral lemma' });

    // Live currentValidity immediately flips to invalid while validationSnapshot & contentHash remain immutable!
    const afterRevoke = await svc.get({ projectId: pid, artifactId: g1.artifact.artifactId });
    assert.equal(afterRevoke.artifact.contentHash, hashBeforeRevoke, 'contentHash MUST NOT change after fact revocation');
    assert.equal(afterRevoke.artifact.validationSnapshot.status, 'verified', 'validationSnapshot MUST remain immutable');
    assert.equal(afterRevoke.artifact.currentValidity.status, 'invalid');
    assert.ok(afterRevoke.artifact.currentValidity.revokedFactIds.includes(env.facts.fDirichlet));
    assert.equal(afterRevoke.artifact.currentValidity.revokedFactIds.length, 7, 'Cascading revocation must mark all 7 dependent closure facts');

    // Restore MUST be blocked when any closure fact is revoked
    await assert.rejects(
      () => svc.restore({ projectId: pid, artifactId: g2.artifact.artifactId }),
      (err) => err.code === 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID',
    );

    // Restart recovery + cross-archive durability: delete source fact_graph and create fresh service instance
    await svc.dispose();
    await fs.rm(path.join(env.dataDir, 'context', 'projects', pid), { recursive: true, force: true });
    const svcAfterRestart = createProofArtifactService({
      dataDir: env.dataDir,
      // No callCore override -> checks disk presence honestly
      resolveProjectState: async () => ({ exists: false, state: 'archived', goalId: 'goal-1', title: 'Archived', problemText: null }),
    });
    const archivedGet = await svcAfterRestart.get({ projectId: pid, artifactId: g1.artifact.artifactId });
    assert.equal(archivedGet.artifact.contentHash, hashBeforeRevoke);
    assert.equal(archivedGet.artifact.facts.length, 7, 'Embedded immutable facts must remain readable after source removal');
    assert.equal(archivedGet.artifact.currentValidity.status, 'source_unavailable');
    assert.equal(archivedGet.artifact.currentValidity.sourceAvailable, false);
    await svcAfterRestart.dispose();
  } finally {
    await env.cleanup();
  }
});

test('Phase 1C: physical standalone export bundle completeness, UTF-8, point-in-time disclaimer, ZIP verification, staging, and path-escape guards', async () => {
  const pid = 'project-export-test';
  const env = await createSyntheticWorkspace(pid, { state: 'paused' });
  try {
    const svc = createProofArtifactService({
      dataDir: env.dataDir,
      callCore: env.callCore,
      resolveProjectState: async () => ({
        exists: true,
        state: 'paused',
        goalId: 'goal-1',
        title: 'Export Sample',
        problemText: '# Problem Statement\nProve θ-graph rigidity.\n',
      }),
    });
    const { artifact } = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [env.facts.fThetaRoot],
      targetStatement: 'θ 图刚性与正高度合并端对',
      title: 'Theta-Graph Rigidity',
    });

    // Directory export
    const outDir = path.join(env.dataDir, 'proof-artifacts', pid, 'exports', 'bundle-dir');
    const dirRes = await writeProofArtifactBundleDirectory(artifact, outDir, env.dataDir);
    for (const required of [
      'PROBLEM.md', 'THEOREM.md', 'PROOF_OVERVIEW.md', 'MANIFEST.json',
      'GLOSSARY.md', 'REFERENCES.bib', 'graph/dependencies.json', 'verification/provenance.json',
    ]) {
      assert.ok(dirRes.entries.includes(required), `Missing required bundle file: ${required}`);
      const content = await fs.readFile(path.join(outDir, required), 'utf8');
      assert.ok(content.length > 0, `Empty bundle file: ${required}`);
    }
    for (const fid of artifact.proofManifest.closureFactIds) {
      assert.ok(dirRes.entries.includes(`facts/${fid}.md`), `Missing fact file facts/${fid}.md`);
    }

    const manifest = JSON.parse(await fs.readFile(path.join(outDir, 'MANIFEST.json'), 'utf8'));
    const provenance = JSON.parse(await fs.readFile(path.join(outDir, 'verification/provenance.json'), 'utf8'));
    assert.equal(manifest.pointInTimeDisclaimer, BUNDLE_POINT_IN_TIME_DISCLAIMER);
    assert.equal(provenance.pointInTimeDisclaimer, BUNDLE_POINT_IN_TIME_DISCLAIMER);
    assert.equal(manifest.contentHash, artifact.contentHash);
    assert.equal(provenance.contentHash, artifact.contentHash);

    const bib = await fs.readFile(path.join(outDir, 'REFERENCES.bib'), 'utf8');
    assert.match(bib, /@misc\{/);
    assert.match(bib, /Fraser-Schoen 2016/);

    // Path-escape refusal
    await assert.rejects(
      () => writeProofArtifactBundleDirectory(artifact, path.join(env.dataDir, '..', 'escaped-bundle'), env.dataDir),
      (err) => err.code === 'PROOF_EXPORT_UNSAFE_PATH',
    );

    // ZIP packaging + sdk.resources.stage delivery
    const stagedCalls = [];
    const mockSdk = {
      resources: {
        stage: async (arg) => {
          stagedCalls.push(arg);
          return { stagedId: 'stg-1', ...arg };
        },
      },
    };
    const zipRes = await exportAndStageProofArtifact({
      artifact,
      dataDir: env.dataDir,
      sdk: mockSdk,
      stage: true,
      format: 'zip',
    });
    assert.equal(zipRes.format, 'zip');
    assert.equal(stagedCalls.length, 1);
    assert.equal(stagedCalls[0].mime, 'application/zip');
    assert.equal(stagedCalls[0].deliverAs, 'attachment');

    // Verify ZIP archive integrity with Python stdlib zipfile
    const zipEntriesJson = execFileSync(proofPython, ['-B', '-c', `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    assert zf.testzip() is None
    names = zf.namelist()
    manifest_name = [n for n in names if n.endswith('/MANIFEST.json')][0]
    m = json.loads(zf.read(manifest_name).decode('utf-8'))
    sys.stdout.write(json.dumps({'names': names, 'contentHash': m['contentHash'], 'disclaimer': m['pointInTimeDisclaimer']}))
`, zipRes.zipPath], { encoding: 'utf8' });
    const zipCheck = JSON.parse(zipEntriesJson);
    assert.equal(zipCheck.contentHash, artifact.contentHash);
    assert.equal(zipCheck.disclaimer, BUNDLE_POINT_IN_TIME_DISCLAIMER);
    assert.equal(zipCheck.names.length, 8 + 7, '8 standard files + 7 closure fact markdowns');

    // Pure helper sanity
    const pureFiles = buildProofArtifactBundleFiles(artifact);
    const pureZip = buildProofArtifactZip(artifact);
    assert.equal(pureFiles.length, 15);
    assert.ok(pureZip.zipBytes.length > 200);

    await svc.dispose();
  } finally {
    await env.cleanup();
  }
});

test('Phase 1 runtime allowlist regression: both project-core-access and research-runtime admit proof_artifact_extract & proof_artifact_check_validity', async () => {
  const { normalizeProjectCoreArguments } = await import('../packages/hana-math/project-core-access.mjs');
  for (const op of ['proof_artifact_extract', 'proof_artifact_check_validity']) {
    assert.ok(PROJECT_CORE_OPERATIONS.includes(op), op);
  }
  const fid = '0123456789abcdef';
  assert.deepEqual(
    normalizeProjectCoreArguments('proof_artifact_extract', {
      rootFactIds: [fid],
      artifactKind: 'independent_result',
      targetStatement: 'S',
    }),
    { rootFactIds: [fid], artifactKind: 'independent_result', targetStatement: 'S' },
  );
  assert.deepEqual(
    normalizeProjectCoreArguments('proof_artifact_check_validity', {
      closureFactIds: [fid],
      factDigests: { [fid]: 'a'.repeat(64) },
    }),
    { closureFactIds: [fid], factDigests: { [fid]: 'a'.repeat(64) } },
  );
});

test('Blocker 01 regression: unrelated fact ("2+1=3" vs "infinitely many primes") rejected, Verifier attestation accepted, and restore re-checks coverageEvidence', async () => {
  const pid = 'project-blocker01-reg';
  const env = await createSyntheticWorkspace(pid, {
    state: 'completed',
    problemText: '# Problem\nThere exist infinitely many prime numbers.\n',
  });
  try {
    const { fAdd1, fAdd2 } = seedFacts(env.sharedRoot, pid, [
      { key: 'fAdd1', statement: '1 + 1 = 2', proof: 'Peano arithmetic.', intuition: 'Synthetic test intuition.' },
      { key: 'fAdd2', statement: '2 + 1 = 3', proof: 'Follows from 1 + 1 = 2.', preds: ['fAdd1'], intuition: 'Synthetic test intuition.' },
    ]);

    let liveCompletionIds = [fAdd2];
    const svc = createProofArtifactService({
      dataDir: env.dataDir,
      callCore: env.callCore,
      resolveProjectState: async () => ({
        exists: true,
        state: 'completed',
        goalId: 'goal-primes',
        completionFactIds: liveCompletionIds,
        completionAt: 1797000000000,
        title: 'Infinitely Many Primes',
        problemText: '# Problem\nThere exist infinitely many prime numbers.\n',
      }),
    });

    // Exact auditor Blocker 01 reproduction: "2+1=3" claiming "There exist infinitely many prime numbers." -> MUST BE REJECTED!
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [fAdd2],
        targetStatement: 'There exist infinitely many prime numbers.',
        setCanonical: false,
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
    // Double-root with explicit concludingFactId = fAdd2 -> STILL REJECTED!
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [fAdd1, fAdd2],
        concludingFactId: fAdd2,
        targetStatement: 'There exist infinitely many prime numbers.',
        setCanonical: true,
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );

    // Same fact extracted as independent_result is still allowed!
    const ind = await svc.extract({
      projectId: pid,
      artifactKind: 'independent_result',
      rootFactIds: [fAdd2],
      targetStatement: '2 + 1 = 3',
    });
    assert.equal(ind.canonicalArtifactId, null);

    // Valid goal_proof with matching statement + authoritative completionFactIds
    const validGoal = await svc.extract({
      projectId: pid,
      artifactKind: 'goal_proof',
      rootFactIds: [fAdd2],
      targetStatement: '2 + 1 = 3.',
      setCanonical: false,
    });
    assert.equal(validGoal.canonicalArtifactId, null, 'setCanonical:false must not promote');
    assert.equal(validGoal.artifact.validationSnapshot.coverageEvidence.basis, 'goal_completion_exact_statement');

    // Restore re-checks coverageEvidence against live completionFactIds: if removed from completionFactIds -> BLOCKED!
    liveCompletionIds = [];
    await assert.rejects(
      () => svc.restore({ projectId: pid, artifactId: validGoal.artifact.artifactId }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );

    // Once restored in authoritative completionFactIds -> Restore succeeds!
    liveCompletionIds = [fAdd2];
    const promoted = await svc.restore({ projectId: pid, artifactId: validGoal.artifact.artifactId });
    assert.equal(promoted.canonicalArtifactId, validGoal.artifact.artifactId);

    // Plain forged JSON attestation MUST be rejected; only trusted branded attestation is accepted
    const { normalizeStatement, mintVerifierCoverageAttestation } = await import('../packages/hana-math/proof-artifact-service.mjs');
    const { createHash } = await import('node:crypto');
    const targetStmt = 'There exist infinitely many prime numbers.';
    const targetSha = createHash('sha256').update(normalizeStatement(targetStmt), 'utf8').digest('hex');
    const factSha = validGoal.artifact.proofManifest.factDigests[fAdd2];
    const forgedPayload = {
      verdict: 'correct',
      verifierSessionId: 'forged-sess',
      goalId: 'goal-primes',
      concludingFactId: fAdd2,
      concludingFactSha256: factSha,
      targetStatementSha256: targetSha,
    };
    await assert.rejects(
      () => svc.extract({
        projectId: pid,
        artifactKind: 'goal_proof',
        rootFactIds: [fAdd2],
        targetStatement: targetStmt,
        setCanonical: false,
        verifierCoverageAttestation: forgedPayload,
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
    await assert.rejects(svc.extract({
      projectId: pid, artifactKind: 'goal_proof', rootFactIds: [fAdd2], targetStatement: targetStmt,
      parentArtifactIds: [validGoal.artifact.artifactId], refinementMetadata: { baseArtifactId: validGoal.artifact.artifactId },
      verifierCoverageAttestation: mintVerifierCoverageAttestation(forgedPayload),
    }), { code: 'PROOF_TARGET_COVERAGE_UNVERIFIED' });
    const attested = await svc.extract({
      projectId: pid,
      artifactKind: 'goal_proof',
      rootFactIds: [fAdd2],
      targetStatement: targetStmt,
      setCanonical: false,
      verifierCoverageAttestation: mintVerifierCoverageAttestation({
        verifierSessionId: 'ver-sess-001',
        goalId: 'goal-primes',
        concludingFactId: fAdd2,
        concludingFactSha256: factSha,
        targetStatementSha256: targetSha,
      }),
    });
    assert.equal(attested.artifact.validationSnapshot.coverageEvidence.basis, 'verifier_coverage_attestation');
    assert.equal(attested.canonicalArtifactId, validGoal.artifact.artifactId, 'setCanonical:false must not overwrite existing canonical');

    await svc.dispose();
  } finally {
    await env.cleanup();
  }
});

test('proof-artifact export rejects null/incomplete inputs with error codes and publicArtifact preserves non-object coverageEvidence', async () => {
  const { buildProofArtifactZip, exportAndStageProofArtifact } = await import('../packages/hana-math/proof-artifact-export.mjs');
  const { publicArtifact } = await import('../packages/hana-math/refinement/public-view.mjs');
  for (const bad of [null, undefined, {}, []]) {
    assert.throws(() => buildProofArtifactZip(bad), { code: 'PROOF_EXPORT_INVALID_ARTIFACT' });
    await assert.rejects(exportAndStageProofArtifact({ artifact: bad, dataDir: os.tmpdir() }), { code: 'PROOF_EXPORT_INVALID_ARTIFACT' });
  }
  await assert.rejects(
    exportAndStageProofArtifact({ artifact: { artifactId: 'pa-0123456789ab' }, dataDir: os.tmpdir() }),
    { code: 'PROOF_EXPORT_INVALID_ARTIFACT' },
  );
  const escapeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-export-escape-'));
  try {
    await assert.rejects(
      exportAndStageProofArtifact({
        artifact: { artifactId: '../escaped-outside-exports', projectId: 'project-1', facts: [] },
        dataDir: escapeDir,
        format: 'directory',
      }),
      { code: 'PROOF_EXPORT_INVALID_ARTIFACT' },
    );
    for (const badTs of [null, '', 12345, NaN, 'not-a-date', '../../escaped', '2026:..:01']) {
      for (const fmt of ['zip', 'directory']) {
        await assert.rejects(
          exportAndStageProofArtifact({
            artifact: { artifactId: 'pa-0123456789ab', projectId: 'project-1', facts: [] },
            dataDir: escapeDir,
            format: fmt,
            exportedAt: badTs,
          }),
          { code: 'PROOF_EXPORT_INVALID_CONFIG' },
          `${fmt} exportedAt=${String(badTs)}`,
        );
      }
    }
    await assert.rejects(
      exportAndStageProofArtifact({
        artifact: { artifactId: 'pa-0123456789ab', projectId: 'project-1', facts: [{ factId: 'not-hex' }] },
        dataDir: escapeDir,
        format: 'directory',
      }),
      { code: 'PROOF_EXPORT_INVALID_ARTIFACT' },
    );
    await assert.rejects(
      exportAndStageProofArtifact({
        artifact: {
          artifactId: `pa-${'a'.repeat(93)}`,
          projectId: `project-${'p'.repeat(88)}`,
          displayVersion: 'v'.repeat(80),
          facts: [],
        },
        dataDir: escapeDir,
        format: 'zip',
      }),
      { code: 'PROOF_EXPORT_UNSAFE_PATH' },
    );
    await assert.rejects(
      exportAndStageProofArtifact({
        artifact: { artifactId: 'pa-0123456789ab', projectId: 'project-1', facts: [] },
        dataDir: escapeDir,
        format: 'tar',
      }),
      { code: 'PROOF_EXPORT_INVALID_CONFIG' },
    );
    await assert.rejects(
      exportAndStageProofArtifact({
        artifact: { artifactId: 'pa-0123456789ab', projectId: 'project-1', facts: [] },
        dataDir: escapeDir,
        format: 'directory',
        stage: true,
      }),
      { code: 'PROOF_EXPORT_INVALID_CONFIG' },
    );
    assert.deepEqual(await fs.readdir(escapeDir), []);

    // Valid ISO-8601 +08:00 / nanosecond 96-char ID, pa-a..b parity, 3-way concurrent exports, and symlink precheck (zero partial files).
    const tzRes = await exportAndStageProofArtifact({
      artifact: { artifactId: `pa-${'a'.repeat(93)}`, projectId: 'project-tz', facts: [] },
      dataDir: escapeDir,
      format: 'directory',
      exportedAt: '2026-12-18T15:00:00.123456789+08:00',
    });
    assert.ok(tzRes.directory.includes('+08-00'));

    for (const fmt of ['zip', 'directory']) {
      const dotRes = await exportAndStageProofArtifact({
        artifact: { artifactId: 'pa-a..b', projectId: 'project-dot', facts: [] },
        dataDir: escapeDir,
        format: fmt,
      });
      assert.ok(dotRes.zipPath || dotRes.directory);
    }

    const longId = `pa-${'a'.repeat(82)}`;
    const longZip = buildProofArtifactZip({ artifactId: longId, projectId: 'project-long', facts: [] });
    assert.equal(longZip.rootPrefix, `proof-artifact-${longId}`);

    const concurrent = await Promise.all([1, 2, 3].map((n) => exportAndStageProofArtifact({
      artifact: { artifactId: `pa-00000000000${n}`, projectId: 'project-race', facts: [] },
      dataDir: escapeDir,
      format: 'zip',
    })));
    assert.equal(concurrent.length, 3);

    const symExports = path.join(escapeDir, 'proof-artifacts', 'project-sym', 'exports');
    await fs.mkdir(symExports, { recursive: true });
    const symTarget = path.join(escapeDir, 'outside.zip');
    await fs.writeFile(symTarget, 'keep');
    await fs.symlink(symTarget, path.join(symExports, 'project-sym-pa-0123456789ab-v1.zip'));
    await assert.rejects(
      exportAndStageProofArtifact({
        artifact: { artifactId: 'pa-0123456789ab', projectId: 'project-sym', facts: [] },
        dataDir: escapeDir,
        format: 'zip',
      }),
      { code: 'PROOF_EXPORT_UNSAFE_PATH' },
    );

    const partialDir = path.join(escapeDir, 'partial-check');
    await fs.mkdir(path.join(partialDir, 'verification'), { recursive: true });
    await fs.symlink(symTarget, path.join(partialDir, 'verification', 'provenance.json'));
    await assert.rejects(
      writeProofArtifactBundleDirectory({ artifactId: 'pa-0123456789ab', projectId: 'project-sym', facts: [] }, partialDir, escapeDir),
      { code: 'PROOF_EXPORT_UNSAFE_PATH' },
    );
    assert.deepEqual(await fs.readdir(partialDir), ['verification']);
  } finally {
    await fs.rm(escapeDir, { recursive: true, force: true });
  }

  const strArtifact = { artifactId: 'pa-0123456789ab', validationSnapshot: { coverageEvidence: 'opaque-string' } };
  assert.equal(publicArtifact(strArtifact).validationSnapshot.coverageEvidence, 'opaque-string');

  const objArtifact = {
    artifactId: 'pa-0123456789ab',
    validationSnapshot: { coverageEvidence: { basis: 'verifier', verifierSessionId: 'secret-sess' } },
  };
  assert.deepEqual(publicArtifact(objArtifact).validationSnapshot.coverageEvidence, { basis: 'verifier' });
});
