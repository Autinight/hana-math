import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  resolveCoversOriginalGoal,
  loadProofArtifact,
  loadProofArtifactSummary,
  loadProofArtifactIndex,
  loadRefinementBranch,
  loadRefinementTask,
  loadRefinementIndex,
  loadPaperMeta,
  loadPaperProposals,
} from '../packages/hana-math/data-compat.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';

test('Wave 1A: Proof Artifact compatibility normalizes legacy records without fabricating evidence or altering contentHash', () => {
  const fixedHash = 'a'.repeat(64);

  // 1) Legacy goal_proof missing coversOriginalGoal & artifactFamilyId, with targetCoverageVerified === true
  const legacyVerified = loadProofArtifact({
    artifactId: 'pa-111122223333',
    projectId: 'project-legacy-1',
    artifactKind: 'goal_proof',
    targetStatement: 'Theorem G.',
    rootFactIds: ['0123456789abcdef'],
    proofManifest: { closureFactIds: ['0123456789abcdef'] },
    validationSnapshot: { status: 'verified', targetCoverageVerified: true },
    contentHash: fixedHash,
  }, { projectId: 'project-legacy-1', artifactId: 'pa-111122223333' });

  assert.equal(legacyVerified.schemaVersion, 1);
  assert.equal(legacyVerified.coversOriginalGoal, true);
  assert.equal(legacyVerified.artifactFamilyId, 'goal-proof');
  assert.equal(legacyVerified.contentHash, fixedHash);
  assert.deepEqual(legacyVerified.parentArtifactIds, []);
  assert.deepEqual(legacyVerified.facts, []);

  // 2) Legacy goal_proof missing BOTH coversOriginalGoal AND validationSnapshot.targetCoverageVerified -> explicit 'unknown' (fail-closed)
  const legacyAmbiguous = loadProofArtifact({
    artifactId: 'pa-444455556666',
    projectId: 'project-legacy-1',
    artifactKind: 'goal_proof',
    targetStatement: 'Theorem G.',
    rootFactIds: ['0123456789abcdef'],
    proofManifest: { closureFactIds: ['0123456789abcdef'] },
    validationSnapshot: { status: 'verified' },
    contentHash: fixedHash,
  }, { projectId: 'project-legacy-1', artifactId: 'pa-444455556666' });

  assert.equal(legacyAmbiguous.coversOriginalGoal, 'unknown');
  assert.notEqual(legacyAmbiguous.coversOriginalGoal, true, 'Missing evidence must never be fabricated as true');
  assert.equal(legacyAmbiguous.contentHash, fixedHash);

  // 3) Legacy independent_result missing coversOriginalGoal & artifactFamilyId -> false + deterministic family id
  const legacyInd = loadProofArtifactSummary({
    artifactId: 'pa-abcdef012345',
    projectId: 'project-legacy-1',
    artifactKind: 'independent_result',
    rootFactIds: ['0123456789abcdef'],
  }, { projectId: 'project-legacy-1', artifactId: 'pa-abcdef012345' });

  assert.equal(legacyInd.coversOriginalGoal, false);
  assert.equal(legacyInd.artifactFamilyId, 'fam-abcdef012345');

  // 4) Explicit false on goal_proof stays false (never overridden by validationSnapshot)
  assert.equal(resolveCoversOriginalGoal({
    artifactKind: 'goal_proof',
    coversOriginalGoal: false,
    validationSnapshot: { targetCoverageVerified: true },
  }), false);

  // 5) Corrupt schemaVersion or mismatched IDs are rejected
  assert.throws(
    () => loadProofArtifact({
      schemaVersion: 99,
      artifactId: 'pa-111122223333',
      projectId: 'project-legacy-1',
      artifactKind: 'goal_proof',
      proofManifest: {},
    }, { projectId: 'project-legacy-1', artifactId: 'pa-111122223333' }),
    (err) => err.code === 'PROOF_ARTIFACT_INVALID_RECORD',
  );
  assert.throws(
    () => loadProofArtifactIndex({ schemaVersion: 1, projectId: 'other' }, { projectId: 'project-legacy-1' }),
    (err) => err.code === 'PROOF_ARTIFACT_INDEX_CORRUPT',
  );
});

test('Wave 1A: Refinement Branch/Task & Paper Meta/Proposals compatibility absorbs legacy aliases and rejects corrupt payloads', () => {
  const br = loadRefinementBranch({
    branchId: 'rb-0123456789ab',
    projectId: 'project-ref-1',
    baseArtifactId: 'pa-111122223333',
    status: 'open',
  }, { projectId: 'project-ref-1', branchId: 'rb-0123456789ab' });
  assert.equal(br.schemaVersion, 1);
  assert.deepEqual(br.importedFactIds, []);
  assert.deepEqual(br.newFactIds, []);
  assert.equal(br.errorFreeze, null);

  const task = loadRefinementTask({
    taskId: 'rt-0123456789ab',
    branchId: 'rb-0123456789ab',
    projectId: 'project-ref-1',
    scope: {
      sourceFactIds: ['0123456789abcdef'],
      requiredFactIds: ['0123456789abcdef'],
      forbiddenFactIds: ['fedcba9876543210'],
      preferMethods: ['geometry'],
      avoidMethods: ['spectral'],
    },
    budget: { maxRounds: 5, maxWallTimeMs: 180000 },
  }, { projectId: 'project-ref-1', taskId: 'rt-0123456789ab' });
  assert.deepEqual(task.scope.startFactIds, ['0123456789abcdef']);
  assert.deepEqual(task.scope.preserveFactIds, ['0123456789abcdef']);
  assert.deepEqual(task.scope.forbidFactIds, ['fedcba9876543210']);
  assert.deepEqual(task.scope.preferredMethods, ['geometry']);
  assert.deepEqual(task.scope.excludedMethods, ['spectral']);
  assert.equal(task.budget.timeoutSeconds, 180);
  assert.equal(task.metrics.newFactsAdded, 0);

  const refIdx = loadRefinementIndex({ projectId: 'project-ref-1' }, { projectId: 'project-ref-1' });
  assert.equal(refIdx.schemaVersion, 1);
  assert.equal(refIdx.activeTaskId, null);
  assert.deepEqual(refIdx.discoveryReviews, {});

  // Paper Meta: distinguishes legacy_project vs proof_artifact sources cleanly
  const paperMeta = loadPaperMeta({
    paperId: 'paper-legacy-01',
    title: 'Legacy Paper',
    sources: [
      { projectId: 'project-a', headlineFactIds: ['0123456789abcdef'] },
      { projectId: 'project-b', artifactId: 'pa-111122223333', headlineFactIds: ['fedcba9876543210'] },
    ],
  }, { paperId: 'paper-legacy-01' });
  assert.equal(paperMeta.schemaVersion, 1);
  assert.equal(paperMeta.archived, false);
  assert.equal(paperMeta.sources[0].bindingMode, 'legacy_project');
  assert.equal(paperMeta.sources[1].bindingMode, 'proof_artifact');

  // Proposals: supports both schemaVersion envelope and legacy bare array
  const propsFromBare = loadPaperProposals([
    {
      proposalId: 'prop-0123456789ab',
      suggestedScope: { preferMethods: ['direct'], avoidMethods: ['heavy'] },
    },
  ]);
  assert.equal(propsFromBare.length, 1);
  assert.deepEqual(propsFromBare[0].suggestedScope.preferredMethods, ['direct']);
  assert.deepEqual(propsFromBare[0].suggestedScope.excludedMethods, ['heavy']);

  assert.throws(
    () => loadPaperMeta({ paperId: 'paper-wrong', sources: [] }, { paperId: 'paper-legacy-01' }),
    (err) => err.code === 'PAPER_META_INVALID',
  );
  assert.throws(
    () => loadPaperProposals('corrupt-string'),
    (err) => err.code === 'PAPER_PROPOSALS_INVALID',
  );
});

test('Wave 1A: ProofArtifactService reads legacy disk records cleanly without mutating historical files on disk', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-compat-disk-'));
  const projectId = 'project-compat-disk';
  const artifactId = 'pa-deadbeef0001';
  try {
    const baseDir = path.join(dataDir, 'proof-artifacts', projectId);
    await fs.mkdir(path.join(baseDir, 'artifacts'), { recursive: true });

    const rawArtifact = {
      schemaVersion: 1,
      artifactId,
      projectId,
      artifactKind: 'goal_proof',
      displayVersion: 'v1.0',
      title: 'Historical Goal Proof',
      targetStatement: 'Main theorem.',
      rootFactIds: ['0123456789abcdef'],
      proofManifest: {
        closureFactIds: ['0123456789abcdef'],
        factDigests: { '0123456789abcdef': 'b'.repeat(64) },
      },
      facts: [{ factId: '0123456789abcdef', statement: 'Main theorem.', predecessors: [], sha256: 'b'.repeat(64) }],
      validationSnapshot: { status: 'verified', targetCoverageVerified: true },
      contentHash: 'c'.repeat(64),
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const rawIndex = {
      schemaVersion: 1,
      projectId,
      canonicalArtifactId: artifactId,
      families: { 'goal-proof': { currentArtifactId: artifactId } },
      artifacts: {
        [artifactId]: {
          artifactId,
          projectId,
          artifactKind: 'goal_proof',
          displayVersion: 'v1.0',
          rootFactIds: ['0123456789abcdef'],
          closureFactIds: ['0123456789abcdef'],
          validationSnapshot: { status: 'verified', targetCoverageVerified: true },
          contentHash: 'c'.repeat(64),
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
      history: [],
    };
    const artFile = path.join(baseDir, 'artifacts', `${artifactId}.json`);
    const idxFile = path.join(baseDir, 'index.json');
    const rawArtBytes = JSON.stringify(rawArtifact, null, 2);
    const rawIdxBytes = JSON.stringify(rawIndex, null, 2);
    await fs.writeFile(artFile, rawArtBytes, 'utf8');
    await fs.writeFile(idxFile, rawIdxBytes, 'utf8');

    const svc = createProofArtifactService({
      dataDir,
      resolveProjectState: async () => ({ state: 'completed', completionFactIds: ['0123456789abcdef'] }),
    });
    const got = await svc.get({ projectId, artifactId, refreshValidity: false });
    assert.equal(got.artifact.coversOriginalGoal, true);
    assert.equal(got.artifact.artifactFamilyId, 'goal-proof');
    assert.equal(got.artifact.contentHash, 'c'.repeat(64));

    const listed = await svc.list({ projectId, refreshValidity: false });
    assert.equal(listed.artifacts[0].coversOriginalGoal, true);
    assert.equal(listed.artifacts[0].artifactFamilyId, 'goal-proof');

    // Disk files MUST remain byte-for-byte untouched (read-only in-memory normalization!)
    assert.equal(await fs.readFile(artFile, 'utf8'), rawArtBytes);
    assert.equal(await fs.readFile(idxFile, 'utf8'), rawIdxBytes);
    await svc.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
