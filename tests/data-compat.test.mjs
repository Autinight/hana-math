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
  normalizeProjectLineage,
  loadProjectMeta,
} from '../packages/hana-math/data-compat.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { fixture as projectFixture, origin as projectOrigin } from './helpers/project-service-fixture.mjs';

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

test('Succession Phase 1A: project classification & lineage compat protects legacy subprojects and rejects corrupt metadata', () => {
  const hash = 'a'.repeat(64);

  // 1) Legacy primary project (no lineage fields on disk) -> normalized read-only without mutating input
  const legacyPrimaryRaw = {
    schemaVersion: 1,
    projectId: 'project-legacy-main',
    revision: 3,
    state: 'ready',
  };
  const legacyPrimarySnapshot = JSON.stringify(legacyPrimaryRaw);
  const legacyPrimary = loadProjectMeta(legacyPrimaryRaw, { projectId: 'project-legacy-main', goalState: 'paused' });
  assert.equal(legacyPrimary.projectKind, 'primary');
  assert.equal(legacyPrimary.goalLineageId, 'project-legacy-main');
  assert.equal(legacyPrimary.workspaceGeneration, 1);
  assert.equal(legacyPrimary.supersedesProjectId, null);
  assert.equal(legacyPrimary.supersededByProjectId, null);
  assert.equal(legacyPrimary.lifecycle, 'paused');
  assert.equal(legacyPrimary.derivedFrom, null);
  assert.equal(JSON.stringify(legacyPrimaryRaw), legacyPrimarySnapshot, 'Input raw object must never be mutated');

  const unversioned = { projectId: 'project-unversioned' };
  assert.equal(loadProjectMeta(unversioned).schemaVersion, 1);
  assert.deepEqual(unversioned, { projectId: 'project-unversioned' });
  const privateProject = { schemaVersion: 2, projectId: 'project-private', researchers: [] };
  const view = loadProjectMeta(privateProject);
  assert.equal(view.schemaVersion, 2);
  assert.notEqual(view.researchers, privateProject.researchers);
  assert.deepEqual(privateProject, { schemaVersion: 2, projectId: 'project-private', researchers: [] });

  // Legacy archived primary
  const legacyArchived = normalizeProjectLineage(
    { schemaVersion: 1, projectId: 'project-legacy-arch', archived: true },
    { projectId: 'project-legacy-arch' },
  );
  assert.equal(legacyArchived.projectKind, 'primary');
  assert.equal(legacyArchived.lifecycle, 'archived');

  // 2) Legacy subprojects (with parentProjectId and/or depth >= 1) MUST classify as subproject, NEVER primary
  const legacySubByParent = loadProjectMeta({
    schemaVersion: 1,
    projectId: 'project-sub-001',
    parentProjectId: 'project-legacy-main',
    parentSubgoalId: 'sg-1',
    depth: 1,
  }, { projectId: 'project-sub-001' });
  assert.equal(legacySubByParent.projectKind, 'subproject');
  assert.equal(legacySubByParent.goalLineageId, null);
  assert.equal(legacySubByParent.workspaceGeneration, null);
  assert.equal(legacySubByParent.supersedesProjectId, null);
  assert.equal(legacySubByParent.supersededByProjectId, null);
  assert.equal(legacySubByParent.derivedFrom, null);

  const legacySubByDepth = normalizeProjectLineage({
    schemaVersion: 1,
    projectId: 'project-sub-002',
    depth: 2,
  });
  assert.equal(legacySubByDepth.projectKind, 'subproject');
  assert.equal(legacySubByDepth.goalLineageId, null);
  assert.equal(legacySubByDepth.workspaceGeneration, null);

  // 3) Valid Gen 2 succession project and superseded Gen 1 project
  const gen1Superseded = loadProjectMeta({
    schemaVersion: 1,
    projectId: 'project-lin-gen1',
    projectKind: 'primary',
    goalLineageId: 'lin-index4',
    workspaceGeneration: 1,
    supersededByProjectId: 'project-lin-gen2',
    lifecycle: 'superseded',
  }, { projectId: 'project-lin-gen1' });
  assert.equal(gen1Superseded.projectKind, 'primary');
  assert.equal(gen1Superseded.goalLineageId, 'lin-index4');
  assert.equal(gen1Superseded.workspaceGeneration, 1);
  assert.equal(gen1Superseded.lifecycle, 'superseded');
  assert.equal(gen1Superseded.supersededByProjectId, 'project-lin-gen2');

  const gen2Active = loadProjectMeta({
    schemaVersion: 1,
    projectId: 'project-lin-gen2',
    projectKind: 'primary',
    goalLineageId: 'lin-index4',
    workspaceGeneration: 2,
    supersedesProjectId: 'project-lin-gen1',
    lifecycle: 'active',
    derivedFrom: {
      sourceProjectId: 'project-lin-gen1',
      sourceArtifactId: 'pa-1234567890ab',
      sourceArtifactFamilyId: 'fam-theta',
      sourceContentHash: hash,
      mode: 'supersede_goal',
      createdAt: '2026-12-13T16:00:00.000Z',
    },
  }, { projectId: 'project-lin-gen2' });
  assert.equal(gen2Active.workspaceGeneration, 2);
  assert.equal(gen2Active.supersedesProjectId, 'project-lin-gen1');
  assert.equal(gen2Active.derivedFrom.mode, 'supersede_goal');
  assert.equal(gen2Active.derivedFrom.sourceContentHash, hash);

  // 4) Valid derived new-goal project
  const derivedNewGoal = loadProjectMeta({
    schemaVersion: 1,
    projectId: 'project-theta-ext',
    projectKind: 'primary',
    goalLineageId: 'project-theta-ext',
    workspaceGeneration: 1,
    lifecycle: 'active',
    derivedFrom: {
      sourceProjectId: 'project-lin-gen1',
      sourceArtifactId: 'pa-abcdef012345',
      sourceContentHash: hash,
      mode: 'derive_new_goal',
      createdAt: 1797148800000,
    },
  });
  assert.equal(derivedNewGoal.projectKind, 'primary');
  assert.equal(derivedNewGoal.workspaceGeneration, 1);
  assert.equal(derivedNewGoal.supersedesProjectId, null);
  assert.equal(derivedNewGoal.derivedFrom.mode, 'derive_new_goal');
  assert.equal(derivedNewGoal.derivedFrom.sourceArtifactFamilyId, null);

  // 5) Strict corruption rejections (fail closed with PROJECT_RECORD_INVALID)
  const invalidCases = [
    // Subproject falsely labeled primary
    { projectId: 'project-bad-1', parentProjectId: 'project-p', depth: 1, projectKind: 'primary' },
    // Non-subproject falsely labeled subproject
    { projectId: 'project-bad-2', projectKind: 'subproject' },
    // Subproject carrying primary-only lineage fields
    { projectId: 'project-bad-3', parentProjectId: 'project-p', depth: 1, goalLineageId: 'lin-x' },
    { projectId: 'project-bad-4', parentProjectId: 'project-p', depth: 1, workspaceGeneration: 1 },
    { projectId: 'project-bad-5', parentProjectId: 'project-p', depth: 1, lifecycle: 'superseded' },
    // Invalid workspaceGeneration
    { projectId: 'project-bad-6', workspaceGeneration: 0 },
    { projectId: 'project-bad-7', workspaceGeneration: 1.5 },
    { projectId: 'project-bad-8', workspaceGeneration: '2', supersedesProjectId: 'project-old' },
    // Generation vs supersedesProjectId mismatch
    { projectId: 'project-bad-9', workspaceGeneration: 2 },
    { projectId: 'project-bad-10', workspaceGeneration: 1, supersedesProjectId: 'project-old' },
    { projectId: 'project-bad-11', workspaceGeneration: 2, supersedesProjectId: 'project-bad-11' },
    // Lifecycle vs supersededByProjectId mismatch
    { projectId: 'project-bad-12', lifecycle: 'superseded' },
    { projectId: 'project-bad-13', lifecycle: 'active', supersededByProjectId: 'project-new' },
    // Corrupt derivedFrom
    { projectId: 'project-bad-14', derivedFrom: 'bad' },
    {
      projectId: 'project-bad-15',
      workspaceGeneration: 2,
      supersedesProjectId: 'project-old',
      derivedFrom: {
        sourceProjectId: 'project-other',
        sourceArtifactId: 'pa-1234567890ab',
        sourceContentHash: hash,
        mode: 'supersede_goal',
        createdAt: '2026-12-13T16:00:00.000Z',
      },
    },
    {
      projectId: 'project-bad-16',
      workspaceGeneration: 2,
      supersedesProjectId: 'project-old',
      derivedFrom: {
        sourceProjectId: 'project-old',
        sourceArtifactId: 'pa-1234567890ab',
        sourceContentHash: hash,
        mode: 'derive_new_goal',
        createdAt: '2026-12-13T16:00:00.000Z',
      },
    },
    {
      projectId: 'project-bad-17',
      derivedFrom: {
        sourceProjectId: 'project-old',
        sourceArtifactId: 'not-an-artifact',
        sourceContentHash: hash,
        mode: 'derive_new_goal',
        createdAt: '2026-12-13T16:00:00.000Z',
      },
    },
  ];
  for (const raw of invalidCases) {
    assert.throws(
      () => loadProjectMeta({ schemaVersion: 1, ...raw }),
      (err) => err.code === 'PROJECT_RECORD_INVALID',
      `Expected PROJECT_RECORD_INVALID for ${raw.projectId}`,
    );
  }
});

test('Succession Phase 1A (A1 closure): real ProjectService load boundary classifies depth-only, parent-only, and full legacy subprojects consistently without mutating disk', async (t) => {
  const f = await projectFixture(t);
  const parent = await f.create({ problem: 'Primary research parent goal' });
  const parentId = parent.projectId;
  const parentMetaPath = path.join(f.dataDir, 'research', 'projects', parentId, 'project.json');
  const baseMeta = JSON.parse(await fs.readFile(parentMetaPath, 'utf8'));

  async function writeLegacyProject(projectId, patch) {
    const dir = path.join(f.dataDir, 'research', 'projects', projectId);
    await fs.mkdir(dir, { recursive: true });
    const cwd = path.join(f.dataDir, 'context', 'projects', projectId, 'main');
    await fs.mkdir(cwd, { recursive: true });
    const sessionId = `legacy-main-${projectId}`;
    const sessionPath = `/fixture/${sessionId}.jsonl`;
    f.host.set(sessionPath, {
      sessionId,
      path: sessionPath,
      agentId: 'saved-main',
      cwd,
      kind: `math-project:${projectId}:main`,
      namespace: 'home',
      visibility: 'public',
      ownerPluginId: 'hana-math',
      lifecycle: 'active',
    });
    const record = {
      ...structuredClone(baseMeta),
      projectId,
      taskId: null,
      taskCreation: 'not-attempted',
      taskSettlement: 'settled',
      main: {
        ...structuredClone(baseMeta.main),
        sessionId,
        sessionPath,
        cwd,
        kind: `math-project:${projectId}:main`,
      },
      ...patch,
    };
    const raw = JSON.stringify(record, null, 2);
    const file = path.join(dir, 'project.json');
    await fs.writeFile(file, raw, 'utf8');
    return { file, raw };
  }

  // Case 1: legacy subproject with ONLY depth: 1 (no parentProjectId, no parentSubgoalId)
  const depthOnlyId = 'project-legacy-depth-only';
  const depthOnlyDisk = await writeLegacyProject(depthOnlyId, { depth: 1 });

  // Case 2: legacy subproject with ONLY parentProjectId (no parentSubgoalId, no depth)
  const parentOnlyId = 'project-legacy-parent-only';
  const parentOnlyDisk = await writeLegacyProject(parentOnlyId, { parentProjectId: parentId });

  // Case 3: full legacy subproject (parentProjectId + parentSubgoalId + depth: 1)
  const fullSubId = 'project-legacy-sub-full';
  const fullSubDisk = await writeLegacyProject(fullSubId, {
    parentProjectId: parentId,
    parentSubgoalId: 'sg-1',
    depth: 1,
  });

  // Case 4: corrupt project (subproject fields forced as primary) -> isolated as damaged without crashing siblings
  const corruptId = 'project-legacy-corrupt-kind';
  await writeLegacyProject(corruptId, {
    parentProjectId: parentId,
    depth: 1,
    projectKind: 'primary',
  });

  await f.service.dispose();
  const reopened = await f.open();
  const listed = await reopened.list(projectOrigin);
  const byId = new Map(listed.projects.map((p) => [p.projectId, p]));

  // Primary parent stays primary
  assert.equal(byId.get(parentId)?.projectKind, 'primary');
  assert.equal(byId.get(parentId)?.goalLineageId, parentId);
  assert.equal(byId.get(parentId)?.workspaceGeneration, 1);

  // Depth-only legacy record loads cleanly and classifies as subproject (NOT primary!)
  const depthOnly = byId.get(depthOnlyId);
  assert.ok(depthOnly, 'depth-only legacy subproject must load cleanly');
  assert.equal(depthOnly.projectKind, 'subproject');
  assert.equal(depthOnly.goalLineageId, null);
  assert.equal(depthOnly.workspaceGeneration, null);
  assert.equal(depthOnly.depth, 1);

  // Parent-only legacy record loads cleanly (NOT damaged!) and classifies as subproject
  const parentOnly = byId.get(parentOnlyId);
  assert.ok(parentOnly, 'parentProjectId-only legacy subproject must NOT be rejected as damaged');
  assert.equal(parentOnly.projectKind, 'subproject');
  assert.equal(parentOnly.parentProjectId, parentId);
  assert.equal(parentOnly.goalLineageId, null);
  assert.equal(parentOnly.workspaceGeneration, null);

  // Full legacy subproject loads cleanly as subproject
  const fullSub = byId.get(fullSubId);
  assert.ok(fullSub, 'full legacy subproject must load cleanly');
  assert.equal(fullSub.projectKind, 'subproject');
  assert.equal(fullSub.parentProjectId, parentId);
  assert.equal(fullSub.parentSubgoalId, 'sg-1');
  assert.equal(fullSub.depth, 1);

  // Subproject-only operational guards (goal resume with newMain) reject ALL three legacy subprojects
  for (const subId of [depthOnlyId, parentOnlyId, fullSubId]) {
    await assert.rejects(
      () => reopened.goal('resume', { projectId: subId, newMain: true }, projectOrigin),
      (err) => err.code === 'PROJECT_MAIN_REBIND_UNAVAILABLE',
      `goal(resume, newMain:true) must recognize ${subId} as subproject`,
    );
  }

  // Paper Studio read-query also excludes all 3 legacy subproject shapes when includeSubprojects is false
  const readQuery = createProjectReadQuery({ dataDir: f.dataDir });
  const primaryOnly = await readQuery.listProjects({ includeSubprojects: false });
  const primaryOnlyIds = new Set(primaryOnly.projects.map((row) => row.projectId));
  assert.equal(primaryOnlyIds.has(parentId), true);
  assert.equal(primaryOnlyIds.has(depthOnlyId), false);
  assert.equal(primaryOnlyIds.has(parentOnlyId), false);
  assert.equal(primaryOnlyIds.has(fullSubId), false);
  const allRows = await readQuery.listProjects({ includeSubprojects: true });
  const rowById = new Map(allRows.projects.map((row) => [row.projectId, row]));
  assert.equal(rowById.get(depthOnlyId)?.isSubproject, true);
  assert.equal(rowById.get(parentOnlyId)?.isSubproject, true);
  assert.equal(rowById.get(fullSubId)?.isSubproject, true);

  // Corrupt record is isolated as damaged (absent from list, rejected on status)
  assert.equal(byId.has(corruptId), false);
  await assert.rejects(
    () => reopened.status(corruptId, projectOrigin),
    (err) => err.code === 'PROJECT_RECORD_INVALID',
  );

  // Historical disk files remain byte-for-byte untouched
  assert.equal(await fs.readFile(depthOnlyDisk.file, 'utf8'), depthOnlyDisk.raw);
  assert.equal(await fs.readFile(parentOnlyDisk.file, 'utf8'), parentOnlyDisk.raw);
  assert.equal(await fs.readFile(fullSubDisk.file, 'utf8'), fullSubDisk.raw);
});
