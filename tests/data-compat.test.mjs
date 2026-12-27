import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveCoversOriginalGoal, loadProofArtifact, loadProofArtifactSummary, loadProofArtifactIndex, loadRefinementTask, loadPaperMeta, loadPaperProposals } from '../packages/hana-math/data-compat.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { fixture as projectFixture, origin as projectOrigin } from './helpers/project-service-fixture.mjs';

test('historical proof records cannot supply missing goal coverage or a foreign index', () => {
  const fixedHash = 'a'.repeat(64);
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
  assert.equal(legacyAmbiguous.contentHash, fixedHash);

  const legacyInd = loadProofArtifactSummary({
    artifactId: 'pa-abcdef012345',
    projectId: 'project-legacy-1',
    artifactKind: 'independent_result',
    rootFactIds: ['0123456789abcdef'],
  }, { projectId: 'project-legacy-1', artifactId: 'pa-abcdef012345' });

  assert.equal(legacyInd.coversOriginalGoal, false);
  assert.equal(legacyInd.artifactFamilyId, 'fam-abcdef012345');

  assert.equal(resolveCoversOriginalGoal({
    artifactKind: 'goal_proof',
    coversOriginalGoal: false,
    validationSnapshot: { targetCoverageVerified: true },
  }), false);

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

test('historical refinement tasks and paper proposals preserve method and evidence restrictions', () => {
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
  const paperMeta = loadPaperMeta({
    paperId: 'paper-legacy-01',
    title: 'Legacy Paper',
    sources: [
      { projectId: 'project-a', headlineFactIds: ['0123456789abcdef'] },
      { projectId: 'project-b', artifactId: 'pa-111122223333', headlineFactIds: ['fedcba9876543210'] },
    ],
  }, { paperId: 'paper-legacy-01' });
  assert.equal(paperMeta.archived, false);
  assert.equal(paperMeta.sources[0].bindingMode, 'legacy_project');
  assert.equal(paperMeta.sources[1].bindingMode, 'proof_artifact');

  const propsFromBare = loadPaperProposals([
    {
      proposalId: 'prop-0123456789ab',
      suggestedScope: { preferMethods: ['direct'], avoidMethods: ['heavy'] },
    },
  ]);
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

test('reading a historical proof and its index leaves the original files intact', async () => {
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

    assert.equal(await fs.readFile(artFile, 'utf8'), rawArtBytes);
    assert.equal(await fs.readFile(idxFile, 'utf8'), rawIdxBytes);
    await svc.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('ProjectService and Paper Studio exclude retired projects without rewriting them and isolate invalid current records', async t => {
  const f = await projectFixture(t);
  const parent = await f.create({ problem: 'Primary research parent goal' });
  const parentId = parent.projectId;
  const parentMetaPath = path.join(f.dataDir, 'research', 'projects', parentId, 'project.json');
  const baseMeta = JSON.parse(await fs.readFile(parentMetaPath, 'utf8'));

  const legacy = ['project-depth', 'project-parent', 'project-full'];
  const shapes = [{ depth: 1 }, { parentProjectId: parentId }, { depth: 1, parentProjectId: parentId, projectKind: 'subproject' }];
  const files = new Map();
  async function add(projectId, patch) {
    const dir = path.join(f.dataDir, 'research', 'projects', projectId);
    await fs.mkdir(dir);
    const file = path.join(dir, 'project.json');
    const raw = JSON.stringify({ ...baseMeta, projectId, ...patch });
    await fs.writeFile(file, raw);
    files.set(file, raw);
  }
  for (const [i, projectId] of legacy.entries()) await add(projectId, shapes[i]);
  const corruptId = 'project-invalid-current';
  await add(corruptId, { researchers: [{}] });
  await f.service.dispose();
  const reopened = await f.open();
  assert.deepEqual((await reopened.list(projectOrigin)).projects.map(p => p.projectId), [parentId]);
  const readQuery = createProjectReadQuery({ dataDir: f.dataDir });
  t.after(() => readQuery.dispose());
  const listed = await readQuery.listProjects({ canMountSource: reopened.canMountPaperSource });
  assert.deepEqual(listed.projects.map(p => p.projectId), [parentId]);
  for (const projectId of legacy) await assert.rejects(reopened.status(projectId, projectOrigin), { code: 'PROJECT_NOT_FOUND' });
  await assert.rejects(reopened.status(corruptId, projectOrigin), { code: 'PROJECT_RECORD_INVALID' });
  for (const [file, raw] of files) assert.equal(await fs.readFile(file, 'utf8'), raw);
});
