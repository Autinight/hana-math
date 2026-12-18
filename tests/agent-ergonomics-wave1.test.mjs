// Wave 1 (v1.1 P0) End-to-End Regression Suite — Agent Interface Engineering Refactor
// Covers 1A (unified data-compat), 1B (concludingFactId + shared merge preflight + unweakened final merge),
// 1C (crash-safe idempotency + crash-window fault injection between Worker launch and attachWorkerRun),
// 1D (five-category structured recoverable errors + redaction), and 1E (single-source ActionRegistry + Strict Schema).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import {
  buildPaperToolDefinitions,
  PAPER_ACTION_REGISTRIES,
} from '../packages/hana-math/paper-studio/paper-tools.mjs';
import {
  registerMathResearch,
  RESEARCH_ACTION_REGISTRIES,
} from '../packages/hana-math/research-tools.mjs';
import {
  validateStrictJsonSchemaValue,
  padStrictNullableFields,
} from '../packages/hana-math/action-registry.mjs';
import { classifyToolError, ERROR_CATEGORIES } from '../packages/hana-math/error-catalog.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

async function setupMathWorkspace(t, projectId, specs, {
  state = 'completed',
  goalStatement = 'Main Target Theorem T.',
  completionFactKeys = null,
} = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-wave1-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const dataDir = path.join(base, 'data');
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), `${goalStatement}\n`, 'utf8');

  const ids = seedFacts(sharedRoot, projectId, specs);
  const callCore = proofCoreCaller(dataDir, 'control-wave1', 'wave1-test');
  const completionFactIds = completionFactKeys ? completionFactKeys.map((k) => ids[k]) : [];
  const projectState = { state, goalStatement, completionFactIds };
  const resolveProjectState = async () => ({ ...projectState });

  const proofArtifacts = createProofArtifactService({
    dataDir,
    callCore,
    resolveProjectState,
  });
  const proofRefinement = createProofRefinementService({
    dataDir,
    proofArtifacts,
    callCore,
    resolveProjectState,
  });

  return { base, dataDir, sharedRoot, ids, callCore, projectState, proofArtifacts, proofRefinement };
}

test('Wave 1A+1B: concludingFactId auto/explicit/ambiguity, legacy compat, unweakened final merge, cycle/revoke, and post-merge paper pinning', async (t) => {
  const projectId = 'project-wave1-goal';
  const goalStatement = 'Main Target Theorem T: Every compact synthetic domain is rigid.';
  const env = await setupMathWorkspace(t, projectId, [
    { key: 'A', statement: 'Foundational Lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Heavy Intermediate Lemma B.' },
    { key: 'Aux', preds: ['A'], statement: 'Auxiliary Estimate Aux.' },
    { key: 'T_old', preds: ['B'], statement: goalStatement },
  ], {
    state: 'completed',
    goalStatement,
    completionFactKeys: ['T_old'],
  });
  const { dataDir, sharedRoot, ids, callCore, proofArtifacts, proofRefinement } = env;

  // 1. Extract baseline v1.0 goal_proof (Canonical)
  const { artifact: v1 } = await proofArtifacts.extract({
    projectId,
    artifactKind: 'goal_proof',
    rootFactIds: [ids.T_old],
    targetStatement: goalStatement,
    title: 'Goal Proof v1.0',
    setCanonical: true,
  });
  assert.equal(v1.coversOriginalGoal, true);

  // Strip coversOriginalGoal from v1.0 on disk to simulate legacy v1.0.23 record (Wave 1A)
  const v1Path = path.join(dataDir, 'proof-artifacts', projectId, 'artifacts', `${v1.artifactId}.json`);
  const v1Disk = JSON.parse(await fs.readFile(v1Path, 'utf8'));
  const origContentHash = v1Disk.contentHash;
  delete v1Disk.coversOriginalGoal;
  await fs.writeFile(v1Path, `${JSON.stringify(v1Disk, null, 2)}\n`, 'utf8');

  // Pin an existing Paper to v1.0 BEFORE refinement merge
  const paperStore = createPaperStore({ dataDir });
  const readQuery = createProjectReadQuery({
    dataDir,
    callCore: async (pid, op, a) => callCore(pid, op, a),
    listProjects: async () => [{ projectId, title: 'Wave 1 Project', state: 'completed' }],
    getProjectStatus: async () => ({ projectId, state: 'completed', goalState: 'completed', completionFactIds: [ids.T_old] }),
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts });
  const paperV1 = await paperStore.createPaper({
    title: 'Paper Pinned to v1.0',
    sources: [{ projectId, artifactId: v1.artifactId, artifactContentHash: origContentHash, headlineFactIds: [ids.T_old] }],
  });

  // Seed candidate facts for multi-root, ambiguity, unrelated, and cycle tests
  const extra = seedFacts(sharedRoot, projectId, [
    { key: 'T_new', preds: ['A'], statement: goalStatement, proof: 'Direct synthetic proof route 1.' },
    { key: 'T_dup', preds: ['A'], statement: goalStatement, proof: 'Distinct direct synthetic proof route 2.' },
    { key: 'Unrelated', preds: ['A'], statement: 'Unrelated Corollary U.' },
    { key: 'Cyc_new', preds: ['T_old'], statement: 'Heavy Intermediate Lemma B.' },
  ], ids);
  assert.notEqual(extra.T_new, extra.T_dup, 'T_new and T_dup must be distinct fact IDs');

  const { branch } = await proofRefinement.createBranch({
    projectId,
    baseArtifactId: v1.artifactId,
    name: 'Eliminate B',
    objective: 'Bypass heavy intermediate lemma B',
  });
  const { task } = await proofRefinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'bypass',
    objective: 'Direct proof from A',
    scope: { forbidFactIds: [ids.B] },
  });
  await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
  await proofRefinement.importProjectFacts({
    projectId,
    branchId: branch.branchId,
    factIds: [ids.Aux],
    reason: 'Import auxiliary estimate into refinement scope',
  });
  for (const fid of [extra.T_new, extra.T_dup, extra.Unrelated, extra.Cyc_new]) {
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: fid });
  }

  // (1B-i) Multi-root with 0 exact statement matches -> REJECTED EARLY at prepare_review
  await assert.rejects(
    () => proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [ids.Aux, extra.Unrelated],
    }),
    (err) => err.code === 'PROOF_TARGET_COVERAGE_INCOMPLETE' && Array.isArray(err.details?.candidates),
  );
  assert.equal((await proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'running');

  // (1B-ii) Multi-root with 2 ambiguous exact statement matches (no concludingFactId) -> REJECTED EARLY
  await assert.rejects(
    () => proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.T_new, extra.T_dup],
    }),
    (err) => err.code === 'PROOF_TARGET_COVERAGE_INCOMPLETE' && err.details?.exactMatches?.length === 2,
  );
  assert.equal((await proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'running');

  // (1B-iii) Unauthorized altered Goal statement -> REJECTED EARLY at prepare_review (never enters review_ready)
  await assert.rejects(
    () => proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.T_new],
      concludingFactId: extra.T_new,
      targetStatement: 'Weakened Unauthorized Goal Statement.',
    }),
    (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
  );
  assert.equal((await proofRefinement.getTask({ projectId, taskId: task.taskId })).task.status, 'running');

  // (1B-iv) Full-graph cycle rejected at prepare_review (on a task without forbidFactIds so cycle gate triggers directly)
  await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'paused', reason: 'Pause for cycle test' });
  const { task: cycTask } = await proofRefinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'replace',
    objective: 'Cycle safety check',
  });
  await proofRefinement.transitionTask({ projectId, taskId: cycTask.taskId, toStatus: 'running' });
  await assert.rejects(
    () => proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: cycTask.taskId,
      candidateRootFactIds: [extra.Cyc_new],
      replacementMap: [{ oldFactId: ids.B, newFactId: extra.Cyc_new, relation: 'exact' }],
    }),
    (err) => err.code === 'REFINEMENT_DEPENDENCY_CYCLE',
  );
  await proofRefinement.transitionTask({ projectId, taskId: cycTask.taskId, toStatus: 'abandoned', reason: 'Cycle test done' });
  await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running', reason: 'Resume main task' });

  // (1B-v) Multi-root with UNIQUE exact statement match auto-selects concludingFactId
  const prepAuto = await proofRefinement.prepareCandidateReview({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    candidateRootFactIds: [ids.Aux, extra.T_new],
    replacementMap: [{ oldFactId: ids.T_old, newFactId: extra.T_new, relation: 'exact' }],
  });
  assert.equal(prepAuto.task.status, 'review_ready');
  assert.equal(prepAuto.candidateReview.concludingFactId, extra.T_new);

  // (1B-vi) Reviewer Constraint #3: Final merge is NEVER weakened!
  // Tamper persisted candidateReview record on disk so candidateRootFactIds / concludingFactId point to Unrelated AFTER review_ready.
  const taskPath = path.join(dataDir, 'proof-refinement', projectId, 'tasks', `${task.taskId}.json`);
  const savedTask = JSON.parse(await fs.readFile(taskPath, 'utf8'));
  const originalReviewCopy = structuredClone(savedTask.candidateReview);
  savedTask.candidateReview.candidateRootFactIds = [extra.Unrelated];
  savedTask.candidateReview.concludingFactId = extra.Unrelated;
  await fs.writeFile(taskPath, `${JSON.stringify(savedTask, null, 2)}\n`, 'utf8');

  await assert.rejects(
    () => proofRefinement.applyUserDecision({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      decision: 'merge_promote',
      expectedReviewId: prepAuto.reviewId,
      expectedReviewDigest: prepAuto.reviewDigest,
      confirmed: true,
    }),
    (err) => err.code === 'PROOF_TARGET_COVERAGE_INCOMPLETE' || err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED' || err.code === 'REFINEMENT_REVIEW_STALE',
  );

  // Restore untampered review record & test explicit concludingFactId on multi-root (T_new + T_dup)
  savedTask.candidateReview = originalReviewCopy;
  savedTask.status = 'running';
  await fs.writeFile(taskPath, `${JSON.stringify(savedTask, null, 2)}\n`, 'utf8');

  const prepExplicit = await proofRefinement.prepareCandidateReview({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    candidateRootFactIds: [extra.T_new, extra.T_dup],
    concludingFactId: extra.T_new,
    replacementMap: [{ oldFactId: ids.T_old, newFactId: extra.T_new, relation: 'exact' }],
  });
  assert.equal(prepExplicit.task.status, 'review_ready');
  assert.equal(prepExplicit.candidateReview.concludingFactId, extra.T_new);

  // Merge succeeds on legacy v1.0 (missing coversOriginalGoal on disk, inferred true via targetCoverageVerified)
  const merged = await proofRefinement.applyUserDecision({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    decision: 'merge_promote',
    expectedReviewId: prepExplicit.reviewId,
    expectedReviewDigest: prepExplicit.reviewDigest,
    confirmed: true,
  });
  assert.equal(merged.task.status, 'merged');
  assert.equal(merged.artifact.coversOriginalGoal, true);
  assert.equal(merged.artifact.displayVersion, 'v1.1');

  // Verify legacy v1.0 file on disk was NEVER mutated and contentHash is unchanged (1A)
  const v1DiskAfter = JSON.parse(await fs.readFile(v1Path, 'utf8'));
  assert.equal(Object.hasOwn(v1DiskAfter, 'coversOriginalGoal'), false);
  assert.equal(v1DiskAfter.contentHash, origContentHash);

  // Verify post-merge paper binding isolation: old paper stays pinned to v1.0, new paper binds canonical v1.1!
  const oldMeta = await paperStore.readPaperMeta(paperV1.paperId);
  assert.equal(oldMeta.sources[0].artifactId, v1.artifactId);
  assert.equal(oldMeta.sources[0].artifactContentHash, origContentHash);

  const listedArtifacts = await proofArtifacts.list({ projectId });
  assert.equal(listedArtifacts.canonicalArtifactId, merged.artifact.artifactId);
  const canonicalArt = (await proofArtifacts.get({ projectId, artifactId: listedArtifacts.canonicalArtifactId })).artifact;
  const paperV2 = await paperStore.createPaper({
    title: 'Paper Bound to v1.1',
    sources: [{ projectId, artifactId: canonicalArt.artifactId, artifactContentHash: canonicalArt.contentHash, headlineFactIds: [extra.T_new] }],
  });
  assert.equal(paperV2.sources[0].artifactId, merged.artifact.artifactId);
  const verifyOld = await sourceReader.verifyHeadlineFacts(oldMeta.sources);
  const verifyNew = await sourceReader.verifyHeadlineFacts(paperV2.sources);
  assert.equal(verifyOld.valid, true);
  assert.equal(verifyNew.valid, true);
  const upgradeBindings = await sourceReader.inspectPinnedArtifactUpdates(oldMeta.sources);
  assert.equal(upgradeBindings[0].upgradeAvailable, true);
  assert.equal(upgradeBindings[0].latestArtifact.artifactId, merged.artifact.artifactId);

  // (1A fail-closed) Historical goal_proof missing BOTH coversOriginalGoal AND targetCoverageVerified -> 'unknown' rejected at BOTH prepare_review AND merge
  const { artifact: vUnknown } = await proofArtifacts.extract({
    projectId,
    artifactKind: 'goal_proof',
    rootFactIds: [ids.T_old],
    targetStatement: goalStatement,
    title: 'Unknown Compat Fixture',
    setCanonical: true,
  });
  const unkPath = path.join(dataDir, 'proof-artifacts', projectId, 'artifacts', `${vUnknown.artifactId}.json`);
  const unkDisk = JSON.parse(await fs.readFile(unkPath, 'utf8'));
  delete unkDisk.coversOriginalGoal;
  delete unkDisk.validationSnapshot.targetCoverageVerified;
  await fs.writeFile(unkPath, `${JSON.stringify(unkDisk, null, 2)}\n`, 'utf8');

  const unkRead = await proofArtifacts.get({ projectId, artifactId: vUnknown.artifactId });
  assert.equal(unkRead.artifact.coversOriginalGoal, 'unknown');
  const { branch: bUnk } = await proofRefinement.createBranch({
    projectId,
    baseArtifactId: vUnknown.artifactId,
    name: 'Unknown coverage branch',
    objective: 'Must fail closed on unknown coverage',
  });
  const { task: tUnk } = await proofRefinement.createTask({
    projectId,
    branchId: bUnk.branchId,
    type: 'replace',
    objective: 'Check fail-closed',
  });
  await proofRefinement.transitionTask({ projectId, taskId: tUnk.taskId, toStatus: 'running' });
  await proofRefinement.recordBranchFact({ projectId, branchId: bUnk.branchId, taskId: tUnk.taskId, factId: extra.T_new });
  await assert.rejects(
    () => proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bUnk.branchId,
      taskId: tUnk.taskId,
      candidateRootFactIds: [extra.T_new],
      concludingFactId: extra.T_new,
    }),
    (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
  );
});

test('Wave 1C: crash-safe idempotency for branch/task/paper/proposal AND SIGKILL crash-window fault injection between Worker launch and attachWorkerRun', async (t) => {
  // Part A: Refinement branch/task + Paper create/proposal concurrent & repeated idempotency + key conflict
  const projectId = 'project-wave1-idem';
  const env = await setupMathWorkspace(t, projectId, [
    { key: 'A', statement: 'Lemma A.' },
    { key: 'T', preds: ['A'], statement: 'Main Target Theorem T.' },
  ], { state: 'paused', goalStatement: 'Main Target Theorem T.' });
  const { dataDir, ids, proofArtifacts, proofRefinement, callCore } = env;

  const { artifact: baseArt } = await proofArtifacts.extract({
    projectId,
    artifactKind: 'independent_result',
    rootFactIds: [ids.T],
    targetStatement: 'Main Target Theorem T.',
    title: 'Independent T',
    setCanonical: true,
  });

  // Concurrent branch_create with same idempotencyKey -> exactly 1 branch created
  const [b1, b2] = await Promise.all([
    proofRefinement.createBranch({
      projectId,
      baseArtifactId: baseArt.artifactId,
      name: 'Branch One',
      objective: 'Simplify proof',
      idempotencyKey: 'idem-branch-001',
    }),
    proofRefinement.createBranch({
      projectId,
      baseArtifactId: baseArt.artifactId,
      name: 'Branch One',
      objective: 'Simplify proof',
      idempotencyKey: 'idem-branch-001',
    }),
  ]);
  assert.equal(b1.branch.branchId, b2.branch.branchId);
  assert.equal((await proofRefinement.listBranches({ projectId })).branches.length, 1);

  // Same key, different payload -> IDEMPOTENCY_KEY_CONFLICT
  await assert.rejects(
    () => proofRefinement.createBranch({
      projectId,
      baseArtifactId: baseArt.artifactId,
      name: 'Different Name',
      objective: 'Different Objective',
      idempotencyKey: 'idem-branch-001',
    }),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );

  // Repeated task_create with same idempotencyKey -> 1 task, idempotentReplay: true
  const t1 = await proofRefinement.createTask({
    projectId,
    branchId: b1.branch.branchId,
    type: 'bypass',
    objective: 'Shorten proof',
    idempotencyKey: 'idem-task-001',
  });
  const t2 = await proofRefinement.createTask({
    projectId,
    branchId: b1.branch.branchId,
    type: 'bypass',
    objective: 'Shorten proof',
    idempotencyKey: 'idem-task-001',
  });
  assert.equal(t1.task.taskId, t2.task.taskId);
  assert.equal(t2.idempotentReplay, true);
  assert.equal((await proofRefinement.listTasks({ projectId })).tasks.length, 1);

  // Paper create + proposeRefinement idempotency
  const paperStore = createPaperStore({ dataDir });
  const readQuery = createProjectReadQuery({
    dataDir,
    callCore: async (pid, op, a) => callCore(pid, op, a),
    listProjects: async () => [{ projectId, title: 'Idem Project', state: 'paused' }],
    getProjectStatus: async () => ({ projectId, state: 'paused', goalState: 'paused', completionFactIds: [] }),
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts });
  const paperSvc = createPaperService({ dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts,
    proofRefinement,
    createEditorSession: async () => ({ sessionId: 'ed-wave1', sessionPath: '/tmp/ed-wave1.jsonl', agentId: 'paper-editor' }),
    sendEditorMessage: async () => ({ accepted: true }),
    profiles: { getRoleModel: async () => ({ role: 'paper-editor', instanceState: 'active', agentId: 'paper-editor', model: { provider: 'p', id: 'm' } }) },
  });
  const [p1, p2] = await Promise.all([
    paperSvc.create({
      sources: [{ projectId, artifactId: baseArt.artifactId, headlineFactIds: [ids.T] }],
      title: 'Idempotent Paper',
      autoDraft: false,
      idempotencyKey: 'idem-paper-001',
    }),
    paperSvc.create({
      sources: [{ projectId, artifactId: baseArt.artifactId, headlineFactIds: [ids.T] }],
      title: 'Idempotent Paper',
      autoDraft: false,
      idempotencyKey: 'idem-paper-001',
    }),
  ]);
  assert.equal(p1.paperId, p2.paperId);
  assert.equal((await paperStore.listPapers()).length, 1);

  const pr1 = await paperSvc.proposeRefinement(
    p1.paperId,
    {
      sourceProjectId: projectId,
      sourceArtifactId: baseArt.artifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [ids.T],
      motivation: 'Bypass intermediate step',
      candidateArgument: 'Prove T directly from Lemma A without intermediate machinery.',
      idempotencyKey: 'idem-prop-001',
    },
    { activeVersion: 'v1', createdBy: 'paper-editor' },
  );
  const pr2 = await paperSvc.proposeRefinement(
    p1.paperId,
    {
      sourceProjectId: projectId,
      sourceArtifactId: baseArt.artifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [ids.T],
      motivation: 'Bypass intermediate step',
      candidateArgument: 'Prove T directly from Lemma A without intermediate machinery.',
      idempotencyKey: 'idem-prop-001',
    },
    { activeVersion: 'v1', createdBy: 'paper-editor' },
  );
  assert.equal(pr1.proposal.proposalId, pr2.proposal.proposalId);
  assert.equal(pr2.idempotentReplay, true);
  assert.equal((await paperStore.readProposals(p1.paperId)).length, 1);

  // Part B: Deterministic SIGKILL Crash-Window Fault Injection on REAL createProjectService!
  // Crash fires right AFTER research.startWorkerRun() returns & persists worker.lastRun,
  // and BEFORE proofRefinement.attachWorkerRun() runs.
  let crashOnce = true;
  let projCore = null;
  const f = await fixture(t, {
    createCore: () => ({
      async call(binding, operation, args) {
        if (projCore) return projCore(binding.projectId, operation, args);
        return { opaque: operation, accepted: true };
      },
      async dispose() { return { confirmed: true }; },
    }),
    onAfterRefinementWorkerLaunch: async () => {
      if (crashOnce) {
        crashOnce = false;
        const err = new Error('Simulated SIGKILL between startWorkerRun and attachWorkerRun');
        err.code = 'SIMULATED_PROCESS_CRASH';
        err.simulateProcessCrash = true;
        throw err;
      }
    },
  });

  const created = await f.create({ problem: 'Crash-safe refinement worker theorem.', startGoal: false });
  const pid = created.projectId;
  const projShared = path.join(f.dataDir, 'context', 'projects', pid, 'shared');
  await fs.mkdir(path.join(projShared, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(projShared, 'fact_graph', '_revoked'), { recursive: true });
  const projIds = seedFacts(projShared, pid, [
    { key: 'Root', statement: 'Independent Crash Test Lemma.' },
  ]);
  projCore = proofCoreCaller(f.dataDir, 'control-wave1', 'wave1-test');

  // Extract independent_result artifact on non-active project
  const { artifact: crashArt } = await f.service.proofArtifacts.extract({
    projectId: pid,
    artifactKind: 'independent_result',
    rootFactIds: [projIds.Root],
    targetStatement: 'Independent Crash Test Lemma.',
    title: 'Crash Test Artifact',
    setCanonical: true,
  });
  const startedCrash = await f.service.startRefinement({
    projectId: pid,
    baseArtifactId: crashArt.artifactId,
    branchName: 'Crash Branch',
    objective: 'Verify crash-window worker reconciliation',
    taskType: 'replace',
  }, origin);
  const crashBranch = startedCrash.branch;
  const crashTask = startedCrash.task;
  const crashRefinerCtx = {
    callToken: 'refiner-crash-tok',
    sessionId: startedCrash.refinerSessionId,
    sessionPath: startedCrash.refinerSessionPath,
  };

  const workerCallArgs = {
    action: 'run_worker',
    projectId: pid,
    branchId: crashBranch.branchId,
    taskId: crashTask.taskId,
    workerTask: 'Produce a shorter self-contained proof of Root.',
    idempotencyKey: 'idem-crash-worker-001',
  };

  // Attempt 1: launches Worker #1, persists worker.lastRun, then "SIGKILL" crashes BEFORE attachWorkerRun!
  await assert.rejects(
    () => f.service.refinement(workerCallArgs, crashRefinerCtx),
    (err) => err.code === 'SIMULATED_PROCESS_CRASH',
  );
  assert.equal(f.calls.starts.length, 1, 'Worker must have launched exactly once before crash');
  const launchedRunId = [...f.jobs.keys()][0];
  assert.ok(launchedRunId, 'Live worker run must exist in Host runtime');

  // The public view uses the project receipt even before the task file is repaired.
  const taskBeforeRestart = await f.service.refinement({
    action: 'task_get',
    projectId: pid,
    taskId: crashTask.taskId,
  }, origin);
  const stored = await f.service.proofRefinement.getTask({ projectId: pid, taskId: crashTask.taskId });
  assert.equal(stored.task.activeWorkerRun ?? null, null, 'the crash preceded persistent attachment');
  assert.deepEqual(taskBeforeRestart.task.activeWorkerRuns.map(r => r.runId), [launchedRunId]);

  // SIGKILL cannot send dispose's graceful stop to the surviving Host worker.
  const stopWorker = f.research.stopProjectWorker;
  f.research.stopProjectWorker = f.research.projectWorkerStatus;
  await f.service.dispose();
  f.research.stopProjectWorker = stopWorker;
  assert.equal(f.jobs.get(launchedRunId).state, 'running');
  delete f.behavior.onAfterRefinementWorkerLaunch;
  await f.open();

  // Attempt 2 (post-restart retry with SAME idempotencyKey):
  // MUST reconcile the already-running Worker run, heal attachWorkerRun, return recoveredFromCrash: true,
  // and NEVER launch a second Worker!
  const recovered = await f.service.refinement(workerCallArgs, crashRefinerCtx);
  assert.equal(f.calls.starts.length, 1, 'Post-crash retry MUST NOT launch a duplicate Worker!');
  assert.equal(recovered.run.runId, launchedRunId);
  assert.equal(recovered.recoveredFromCrash, true);
  assert.equal(recovered.idempotentReplay, true);

  // Confirm attachWorkerRun was healed on disk!
  const taskAfterHeal = await f.service.refinement({
    action: 'task_get',
    projectId: pid,
    taskId: crashTask.taskId,
  }, origin);
  assert.equal(taskAfterHeal.task.activeWorkerRun?.runId, launchedRunId);

  // Attempt 3: subsequent retry returns idempotentReplay: true, still 1 Worker total
  const replay = await f.service.refinement(workerCallArgs, crashRefinerCtx);
  assert.equal(f.calls.starts.length, 1);
  assert.equal(replay.run.runId, launchedRunId);
  assert.equal(replay.idempotentReplay, true);

  // Same idempotencyKey with different workerTask -> IDEMPOTENCY_KEY_CONFLICT
  await assert.rejects(
    () => f.service.refinement({ ...workerCallArgs, workerTask: 'Different instructions' }, crashRefinerCtx),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );
  assert.equal(f.calls.starts.length, 1);
});

test('Wave 1D: five-category structured recoverable errors & redaction across research + paper tools', async (t) => {
  for (const code of ['PROJECT_HISTORY_UNCONFIRMED', 'PROJECT_RUN_HISTORY_UNCONFIRMED', 'PROJECT_WORKER_UNSETTLED']) {
    const hist = classifyToolError(code, { args: { projectId: 'project-abc' } });
    assert.ok(ERROR_CATEGORIES.includes(hist.category));
    assert.equal(hist.category, 'recoverable_state');
    assert.equal(hist.retryable, false);
    assert.deepEqual(hist.recovery, {
      tool: 'math_project',
      action: 'status',
      arguments: { projectId: 'project-abc' },
      requiresUserApproval: false,
    });
    assert.doesNotMatch(hist.message, /recheck|reconcil|apply/i);
  }

  const team = classifyToolError('MAIN_CONTROL_INACTIVE', { toolName: 'math_team_main' });
  assert.equal(team.recovery.tool, 'math_team_goal');
  const activeGoal = classifyToolError('REFINEMENT_PROJECT_GOAL_ACTIVE', { args: { projectId: 'project-abc' } });
  assert.equal(activeGoal.category, 'recoverable_state');
  assert.equal(activeGoal.recovery.tool, 'math_goal');
  assert.equal(activeGoal.recovery.action, 'pause');

  const mergeApproval = classifyToolError('REFINEMENT_MERGE_REQUIRES_USER_APPROVAL', { args: { projectId: 'project-abc' } });
  assert.equal(mergeApproval.category, 'user_decision_required');
  assert.equal(mergeApproval.recovery.requiresExplicitDecision, true);
  assert.equal(mergeApproval.recovery.tool, 'decide_refinement_review');
  assert.match(mergeApproval.message, /user or Director/);
  assert.doesNotMatch(mergeApproval.message, /Dashboard/);

  const propAuth = classifyToolError('PAPER_PROPOSAL_AUTHORIZATION_REQUIRED', { args: { paperId: 'paper-1', proposalId: 'prp-1' } });
  assert.equal(propAuth.category, 'user_decision_required');
  assert.equal(propAuth.recovery.tool, 'math_paper');
  assert.equal(propAuth.recovery.action, 'authorize_proposal');
  assert.equal(propAuth.recovery.requiresExplicitDecision, true);

  const conflict = classifyToolError('IDEMPOTENCY_KEY_CONFLICT', { args: { idempotencyKey: 'k-1' } });
  assert.equal(conflict.category, 'invalid_input');

  const cov = classifyToolError('PROOF_TARGET_COVERAGE_INCOMPLETE', {
    cause: { details: { candidates: [{ factId: '0123456789abcdef' }], secretPath: '/Users/private/secret' } },
  });
  assert.equal(cov.category, 'user_decision_required');
  for (const code of ['PROOF_TARGET_COVERAGE_INCOMPLETE', 'PROOF_TARGET_COVERAGE_UNVERIFIED']) {
    const result = classifyToolError(code, { args: { branchId: 'rb-example', taskId: 'rt-example' } });
    assert.equal(result.category, 'recoverable_state');
  }
  assert.equal(Object.hasOwn(cov.details || {}, 'secretPath'), false, 'Non-allowlisted details must be stripped');
  for (const code of ['PROJECT_SUCCESSION_SOURCE_BUSY', 'PROJECT_SUCCESSION_REFINEMENT_ACTIVE']) {
    const state = classifyToolError(code, { args: { sourceProjectId: 'project-source' } });
    assert.equal(state.category, 'recoverable_state');
    assert.equal(state.recovery.tool, 'math_project');
    assert.deepEqual(state.recovery.arguments, { projectId: 'project-source' });
  }
  for (const toolName of ['math_proof_refinement', 'math_refiner', 'math_team_refinement']) {
    const args = { projectId: 'project-source', taskId: 'rt-example', branchId: 'rb-example' };
    for (const code of ['REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE', 'PROOF_TARGET_COVERAGE_INCOMPLETE']) {
      const { category, message, recovery } = classifyToolError(code, { args, toolName });
      assert.equal(category, 'recoverable_state', code);
      assert.equal(recovery.tool, toolName);
      assert.ok(['branch_get', 'task_get'].includes(recovery.action));
      if (toolName === 'math_proof_refinement') assert.match(message, /Refiner/);
    }
  }

  // Verify live tool error envelope on registered math_proof_refinement & math_paper
  const tools = new Map();
  const sdk = {
    dataDir: '/tmp/hana-wave1-err',
    tools: { async register(def) { tools.set(def.name, def); return () => {}; } },
  };
  const noop = async () => ({});
  const reg = await registerMathResearch(
    sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    {
      create: noop, list: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, mainGoal: noop,
      refinement: async () => {
        const err = new Error('PRIVATE_HOST_SECRET /Users/secret/path');
        err.code = 'PROJECT_HISTORY_UNCONFIRMED';
        throw err;
      },
    },
  );
  t.after(() => reg.dispose());

  const hostCtx = { sessionId: 's1', sessionPath: '/tmp/s1.jsonl', agentId: 'creator', callToken: 'tok', ownerPluginId: null };
  const reply = await tools.get('math_proof_refinement').execute({
    action: 'branch_list',
    projectId: 'project-abc',
    context: hostCtx,
  });
  assert.equal(reply.isError, true);
  assert.equal(reply.details.error.code, 'PROJECT_HISTORY_UNCONFIRMED');
  assert.equal(reply.details.error.category, 'recoverable_state');
  assert.equal(reply.details.error.recovery.tool, 'math_project');
  assert.equal(reply.details.error.recovery.action, 'status');
  assert.doesNotMatch(JSON.stringify(reply.details), /PRIVATE_HOST_SECRET|\/Users\/secret\/path/);
});

test('recovery for single-purpose tools does not invent an action argument', () => {
  for (const [code, tool] of [['REFINEMENT_ORCHESTRATOR_ONLY', 'start_refinement'], ['PROJECT_TASK_UNASSIGNED', 'math_assign']]) {
    const { recovery } = classifyToolError(code);
    assert.equal(recovery.tool, tool);
    assert.equal(Object.hasOwn(recovery, 'action'), false);
  }
});

test('Paper Studio explains refinement and proof errors without exposing service messages or operator tools to the editor', async () => {
  let cause;
  const fail = async () => { throw cause; };
  const defs = buildPaperToolDefinitions({ handlers: { paper_dispatch: fail }, paperService: { invoke: fail } });
  const run = async (name, args) => (await defs.find(d => d.name === name).execute(args)).details.error;
  for (const [code, message, hint] of [
    ['REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE', 'call importProjectFacts', /closure/i],
    ['REFINEMENT_PROJECT_GOAL_ACTIVE', 'REFINEMENT_PROJECT_GOAL_ACTIVE', /Goal.*activ/i],
    ['PROOF_TARGET_COVERAGE_UNVERIFIED', 'private implementation', /concluding fact/i],
    ['PAPER_PROPOSAL_AUTHORIZATION_REQUIRED', 'PAPER_PROPOSAL_AUTHORIZATION_REQUIRED', /authorized/],
  ]) {
    cause = Object.assign(new Error(message), { code });
    const error = await run('math_paper', { action: 'authorize_proposal', paperId: 'paper-1', proposalId: 'prp-1', authorized: true });
    assert.equal(error.code, code);
    assert.notEqual(error.message, message);
    assert.match(error.message, hint);
  }
  cause = Object.assign(new Error('call importProjectFacts'), { code: 'REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE' });
  const scope = await run('paper_dispatch', { action: 'propose_refinement', sourceProjectId: 'project-1' });
  assert.match(scope.message, /closure/i);
  assert.equal(scope.recovery, undefined);
  cause = Object.assign(new Error('REFINEMENT_PROJECT_GOAL_ACTIVE'), { code: 'REFINEMENT_PROJECT_GOAL_ACTIVE' });
  const editor = await run('paper_dispatch', { action: 'list_proposals' });
  assert.equal(editor.category, 'recoverable_state');
  assert.equal(editor.recovery, undefined);
  assert.doesNotMatch(editor.message, /pause|math_goal/i);
});

test('Wave 1E: ActionRegistry single-source schemas satisfy recursive Strict Schema and enforce per-action whitelists', async (t) => {
  const tools = new Map();
  const sdk = {
    dataDir: '/tmp/hana-wave1-registry',
    tools: { async register(def) { tools.set(def.name, def); return () => {}; } },
  };
  const noop = async () => ({ ok: true });
  const reg = await registerMathResearch(
    sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    { create: noop, list: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, mainGoal: noop, refinement: noop },
  );
  t.after(() => reg.dispose());

  const paperDefs = buildPaperToolDefinitions({
    handlers: {},
    paperService: { invoke: noop },
  });
  for (const def of paperDefs) tools.set(def.name, def);

  function assertStrictObjectRecursive(schema, loc) {
    if (!schema || typeof schema !== 'object') return;
    if (Array.isArray(schema.anyOf)) {
      schema.anyOf.forEach((b, i) => assertStrictObjectRecursive(b, `${loc}.anyOf[${i}]`));
      return;
    }
    if (schema.type === 'array') {
      assertStrictObjectRecursive(schema.items, `${loc}[]`);
      return;
    }
    if (schema.type === 'object' && schema.properties) {
      assert.equal(schema.additionalProperties, false, `${loc} must set additionalProperties: false`);
      assert.deepEqual(
        [...(schema.required || [])].sort(),
        Object.keys(schema.properties).sort(),
        `${loc} must require every declared property`,
      );
      for (const [k, v] of Object.entries(schema.properties)) {
        assertStrictObjectRecursive(v, `${loc}.${k}`);
      }
    }
  }

  for (const name of [...paperDefs.map((d) => d.name), 'math_proof_refinement']) {
    const tool = tools.get(name);
    assert.ok(tool, `${name} must exist`);
    assertStrictObjectRecursive(tool.parameters, name);
  }

  // Every registered ActionRegistry example MUST pass real Strict Schema validation (when nullable optionals are padded)
  const allRegistries = { ...PAPER_ACTION_REGISTRIES, ...RESEARCH_ACTION_REGISTRIES };
  for (const [toolName, registry] of Object.entries(allRegistries)) {
    const tool = tools.get(toolName);
    assert.ok(tool, `registered tool missing for registry ${toolName}`);
    for (const actionName of registry.actionNames) {
      const example = registry.exampleFor(actionName);
      assert.ok(example && typeof example === 'object', `${toolName}.${actionName} must declare an example`);
      const padded = padStrictNullableFields(example, tool.parameters);
      const strictRes = validateStrictJsonSchemaValue(padded, tool.parameters, `${toolName}.${actionName}`);
      assert.equal(strictRes.ok, true, `${toolName}.${actionName} example failed strict schema: ${strictRes.errors.join('; ')}`);
    }
  }

  // Non-null wrong-action field on math_proof_refinement is rejected cleanly
  const hostCtx = { sessionId: 's1', sessionPath: '/tmp/s1.jsonl', agentId: 'creator', callToken: 'tok', ownerPluginId: null };
  const badRef = await tools.get('math_proof_refinement').execute({
    action: 'branch_list',
    projectId: 'project-1',
    workerTask: 'should not be allowed on branch_list',
    context: hostCtx,
  });
  assert.equal(badRef.isError, true);
  assert.equal(badRef.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
});


test('QA Retest B1: user-confirmed reviewDigest is cryptographically recomputed under lock (swapping concludingFactId A->B or swapping candidateRootFactIds+contentHash is rejected)', async (t) => {
  const projectId = 'project-retest-b1';
  const goalStatement = 'Main Rigidity Theorem B1.';
  const env = await setupMathWorkspace(t, projectId, [
    { key: 'Base', statement: 'Base Axiom.' },
    { key: 'Old', preds: ['Base'], statement: goalStatement, proof: 'Original proof.' },
  ], { state: 'completed', goalStatement, completionFactKeys: ['Old'] });
  const { dataDir, sharedRoot, ids, callCore, proofArtifacts, proofRefinement } = env;

  const { artifact: v1 } = await proofArtifacts.extract({
    projectId,
    artifactKind: 'goal_proof',
    rootFactIds: [ids.Old],
    targetStatement: goalStatement,
    title: 'Goal v1.0',
    setCanonical: true,
  });

  // Two distinct facts A and B proving the EXACT same goalStatement with different proofs
  const extra = seedFacts(sharedRoot, projectId, [
    { key: 'A', preds: ['Base'], statement: goalStatement, proof: 'Alternative direct proof A.' },
    { key: 'B', preds: ['Base'], statement: goalStatement, proof: 'Alternative direct proof B.' },
  ], ids);
  assert.notEqual(extra.A, extra.B);

  const { branch } = await proofRefinement.createBranch({
    projectId,
    baseArtifactId: v1.artifactId,
    name: 'B1 tampering test',
    objective: 'Verify cryptographic digest rebinding under lock',
  });
  const { task } = await proofRefinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'replace',
    objective: 'Test A vs B',
  });
  await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
  await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.A });
  await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.B });

  // Prepare review explicitly selecting A out of [A, B]
  const prep = await proofRefinement.prepareCandidateReview({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    candidateRootFactIds: [extra.A, extra.B],
    concludingFactId: extra.A,
    replacementMap: [{ oldFactId: ids.Old, newFactId: extra.A, relation: 'exact' }],
  });
  assert.equal(prep.candidateReview.concludingFactId, extra.A);

  const taskPath = path.join(dataDir, 'proof-refinement', projectId, 'tasks', `${task.taskId}.json`);
  const origDisk = JSON.parse(await fs.readFile(taskPath, 'utf8'));

  // Counterexample B1a: mutate ONLY concludingFactId A -> B on disk, preserving reviewId, reviewDigest, candidateContentHash!
  const tamperAtoB = structuredClone(origDisk);
  tamperAtoB.candidateReview.concludingFactId = extra.B;
  await fs.writeFile(taskPath, `${JSON.stringify(tamperAtoB, null, 2)}\n`, 'utf8');

  await assert.rejects(
    () => proofRefinement.applyUserDecision({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      decision: 'merge_promote',
      expectedReviewId: prep.reviewId,
      expectedReviewDigest: prep.reviewDigest,
      confirmed: true,
    }),
    (err) => err.code === 'REFINEMENT_REVIEW_STALE',
  );
  // Canonical pointer MUST remain v1.0
  assert.equal((await proofArtifacts.list({ projectId })).canonicalArtifactId, v1.artifactId);

  // Counterexample B1b: replace candidateRootFactIds=[B] AND candidateContentHash with B's real Core hash, preserving reviewId & reviewDigest!
  const bExtract = await callCore(projectId, 'proof_artifact_extract', {
    rootFactIds: [extra.B],
    artifactKind: 'goal_proof',
    targetStatement: goalStatement,
  });
  const tamperRoots = structuredClone(origDisk);
  tamperRoots.candidateReview.candidateRootFactIds = [extra.B];
  tamperRoots.candidateReview.concludingFactId = extra.B;
  tamperRoots.candidateReview.candidateContentHash = bExtract.contentHash;
  tamperRoots.candidateReview.replacementMap = [{ oldFactId: ids.Old, newFactId: extra.B, relation: 'exact', newAssumptions: [], assumptionsConfirmed: false, downstreamRebuiltFactIds: [], note: '' }];
  await fs.writeFile(taskPath, `${JSON.stringify(tamperRoots, null, 2)}\n`, 'utf8');

  await assert.rejects(
    () => proofRefinement.applyUserDecision({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      decision: 'merge_promote',
      expectedReviewId: prep.reviewId,
      expectedReviewDigest: prep.reviewDigest,
      confirmed: true,
    }),
    (err) => err.code === 'REFINEMENT_REVIEW_STALE',
  );
  assert.equal((await proofArtifacts.list({ projectId })).canonicalArtifactId, v1.artifactId);

  // Restore untampered review -> merge succeeds and publishes A!
  await fs.writeFile(taskPath, `${JSON.stringify(origDisk, null, 2)}\n`, 'utf8');
  const okMerge = await proofRefinement.applyUserDecision({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    decision: 'merge_promote',
    expectedReviewId: prep.reviewId,
    expectedReviewDigest: prep.reviewDigest,
    confirmed: true,
  });
  assert.equal(okMerge.task.status, 'merged');
  assert.equal(okMerge.artifact.validationSnapshot.coverageEvidence.concludingFactId, extra.A);
});

test('QA Retest B2: run ownership never mis-binds an unrelated normal run-2, and earlier SIGKILL windows never duplicate branches/tasks/papers', async (t) => {
  // B2a: Refinement worker run-1 crashes before attachWorkerRun -> same worker legitimately executes normal run-2 ->
  // retry refinement request MUST bind run-1 (NOT run-2!)
  let crashOnce = true;
  let projCore = null;
  const f = await fixture(t, {
    createCore: () => ({
      async call(binding, operation, args) {
        if (projCore) return projCore(binding.projectId, operation, args);
        return { opaque: operation, accepted: true };
      },
      async dispose() { return { confirmed: true }; },
    }),
    onAfterRefinementWorkerLaunch: async () => {
      if (crashOnce) {
        crashOnce = false;
        const err = new Error('Simulated SIGKILL before attach');
        err.code = 'SIMULATED_PROCESS_CRASH';
        err.simulateProcessCrash = true;
        throw err;
      }
    },
  });

  const created = await f.create({ problem: 'B2 run ownership isolation theorem.', startGoal: false });
  const pid = created.projectId;
  const projShared = path.join(f.dataDir, 'context', 'projects', pid, 'shared');
  await fs.mkdir(path.join(projShared, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(projShared, 'fact_graph', '_revoked'), { recursive: true });
  const projIds = seedFacts(projShared, pid, [{ key: 'Root', statement: 'B2 Root Lemma.' }]);
  projCore = proofCoreCaller(f.dataDir, 'control-wave1', 'wave1-test');

  const { artifact: art } = await f.service.proofArtifacts.extract({
    projectId: pid,
    artifactKind: 'independent_result',
    rootFactIds: [projIds.Root],
    targetStatement: 'B2 Root Lemma.',
    title: 'B2 Art',
    setCanonical: true,
  });
  const startedB2 = await f.service.startRefinement({
    projectId: pid,
    baseArtifactId: art.artifactId,
    branchName: 'B2 Branch',
    objective: 'Test run ownership across interleaved runs',
    taskType: 'replace',
  }, origin);
  const branch = startedB2.branch;
  const task = startedB2.task;
  const b2RefinerCtx = {
    callToken: 'refiner-b2-tok',
    sessionId: startedB2.refinerSessionId,
    sessionPath: startedB2.refinerSessionPath,
  };

  const refArgs = {
    action: 'run_worker',
    projectId: pid,
    branchId: branch.branchId,
    taskId: task.taskId,
    workerTask: 'Prove B2 Root directly.',
    idempotencyKey: 'idem-b2-ownership',
  };

  // Launch run-1 and simulate SIGKILL before attachWorkerRun
  await assert.rejects(() => f.service.refinement(refArgs, b2RefinerCtx), (e) => e.code === 'SIMULATED_PROCESS_CRASH');
  assert.equal(f.calls.starts.length, 1);
  const run1Id = [...f.jobs.keys()][0];

  // Mark run-1 settled in host fixture so the same worker can legally execute normal run-2!
  f.jobs.get(run1Id).state = 'stopped';
  f.jobs.get(run1Id).coordinatorActive = false;

  // Simulate restart, then legitimately run a normal (Goal) worker run-2 on the SAME worker
  await f.service.dispose();
  delete f.behavior.onAfterRefinementWorkerLaunch;
  await f.open();

  await f.service.goal('start', { projectId: pid, authorized: true }, origin);
  await f.service.assign({ task: 'Normal goal task for run-2' }, created.context);
  const normalRun2 = await f.service.start({ projectId: pid, idempotencyKey: 'idem-normal-run2' }, created.context);
  assert.notEqual(normalRun2.runId, run1Id);
  f.jobs.get(normalRun2.runId).state = 'stopped';
  f.jobs.get(normalRun2.runId).coordinatorActive = false;
  await f.service.goal('pause', { projectId: pid }, origin);

  // Now retry the original refinement run_worker (key 'idem-b2-ownership'):
  // MUST bind run-1 (NOT run-2!) and NOT start a 3rd run!
  const recovered = await f.service.refinement(refArgs, b2RefinerCtx);
  assert.equal(recovered.run.runId, run1Id, `Must recover original ${run1Id}, NEVER mis-bind unrelated ${normalRun2.runId}`);
  assert.equal(recovered.recoveredFromCrash, true);
  const replayedTask = await f.service.proofRefinement.getTask({ projectId: pid, taskId: task.taskId });
  assert.deepEqual(replayedTask.task.activeWorkerRuns, [], 'A settled historical run must not be reattached');
  assert.equal(f.calls.starts.length, 2, 'Total worker launches must remain 2 (run-1 + normal run-2)');

  // B2b: Earlier SIGKILL windows for branch / task / paper -> 0 duplicates!
  const proj2 = 'project-retest-b2-disk';
  const env2 = await setupMathWorkspace(t, proj2, [{ key: 'R', statement: 'Disk crash lemma.' }], { state: 'paused' });
  const { artifact: base2 } = await env2.proofArtifacts.extract({
    projectId: proj2,
    artifactKind: 'independent_result',
    rootFactIds: [env2.ids.R],
    targetStatement: 'Disk crash lemma.',
    title: 'Base2',
    setCanonical: true,
  });

  // (i) Branch file written on disk, index.json NOT updated, idempotency intent in_progress
  const { branch: realBranch } = await env2.proofRefinement.createBranch({
    projectId: proj2,
    baseArtifactId: base2.artifactId,
    name: 'Branch Disk Crash',
    objective: 'Survive pre-index crash',
    idempotencyKey: 'idem-b2-branch-crash',
  });
  // Roll back index.json to empty AND revert idempotency intent back to in_progress (simulating SIGKILL between saveBranch and saveIndex)
  const refIdxPath = path.join(env2.dataDir, 'proof-refinement', proj2, 'index.json');
  const idxObj = JSON.parse(await fs.readFile(refIdxPath, 'utf8'));
  delete idxObj.branches[realBranch.branchId];
  await fs.writeFile(refIdxPath, `${JSON.stringify(idxObj, null, 2)}\n`, 'utf8');
  const idemDir = path.join(env2.dataDir, 'idempotency');
  for (const sub of await fs.readdir(idemDir)) {
    for (const file of await fs.readdir(path.join(idemDir, sub))) {
      const fp = path.join(idemDir, sub, file);
      const rec = JSON.parse(await fs.readFile(fp, 'utf8'));
      if (rec.key === 'idem-b2-branch-crash') {
        rec.status = 'in_progress';
        delete rec.result;
        await fs.writeFile(fp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
      }
    }
  }
  const recoveredBranch = await env2.proofRefinement.createBranch({
    projectId: proj2,
    baseArtifactId: base2.artifactId,
    name: 'Branch Disk Crash',
    objective: 'Survive pre-index crash',
    idempotencyKey: 'idem-b2-branch-crash',
  });
  assert.equal(recoveredBranch.branch.branchId, realBranch.branchId);
  assert.equal(recoveredBranch.recoveredFromCrash, true);
  assert.equal((await env2.proofRefinement.listBranches({ projectId: proj2 })).branches.length, 1);

  // (ii) Task file written on disk, branch.taskIds & index.json NOT updated, intent in_progress
  const { task: realTask } = await env2.proofRefinement.createTask({
    projectId: proj2,
    branchId: realBranch.branchId,
    type: 'replace',
    objective: 'Survive task pre-index crash',
    idempotencyKey: 'idem-b2-task-crash',
  });
  const idxObj2 = JSON.parse(await fs.readFile(refIdxPath, 'utf8'));
  delete idxObj2.tasks[realTask.taskId];
  await fs.writeFile(refIdxPath, `${JSON.stringify(idxObj2, null, 2)}\n`, 'utf8');
  const branchPath = path.join(env2.dataDir, 'proof-refinement', proj2, 'branches', `${realBranch.branchId}.json`);
  const brObj = JSON.parse(await fs.readFile(branchPath, 'utf8'));
  brObj.taskIds = [];
  await fs.writeFile(branchPath, `${JSON.stringify(brObj, null, 2)}\n`, 'utf8');
  for (const sub of await fs.readdir(idemDir)) {
    for (const file of await fs.readdir(path.join(idemDir, sub))) {
      const fp = path.join(idemDir, sub, file);
      const rec = JSON.parse(await fs.readFile(fp, 'utf8'));
      if (rec.key === 'idem-b2-task-crash') {
        rec.status = 'in_progress';
        delete rec.result;
        await fs.writeFile(fp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
      }
    }
  }
  const recoveredTask = await env2.proofRefinement.createTask({
    projectId: proj2,
    branchId: realBranch.branchId,
    type: 'replace',
    objective: 'Survive task pre-index crash',
    idempotencyKey: 'idem-b2-task-crash',
  });
  assert.equal(recoveredTask.task.taskId, realTask.taskId);
  assert.equal(recoveredTask.recoveredFromCrash, true);
  assert.equal((await env2.proofRefinement.listTasks({ projectId: proj2 })).tasks.length, 1);

  // (iii) Paper workspace created with atomic idempotencyKey in paper.json, versions/v1 missing & intent in_progress
  const paperStore = createPaperStore({ dataDir: env2.dataDir });
  const readQuery = createProjectReadQuery({
    dataDir: env2.dataDir,
    callCore: async (p, op, a) => env2.callCore(p, op, a),
    listProjects: async () => [{ projectId: proj2, title: 'B2 Paper', state: 'paused' }],
    getProjectStatus: async () => ({ projectId: proj2, state: 'paused', goalState: 'paused', completionFactIds: [] }),
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts: env2.proofArtifacts });
  const paperSvc = createPaperService({ dataDir: env2.dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts: env2.proofArtifacts,
    proofRefinement: env2.proofRefinement,
    createEditorSession: async () => ({ sessionId: 'ed-b2', sessionPath: '/tmp/ed-b2.jsonl', agentId: 'paper-editor' }),
    sendEditorMessage: async () => ({ accepted: true }),
    profiles: { getRoleModel: async () => ({ role: 'paper-editor', instanceState: 'active', agentId: 'paper-editor', model: { provider: 'p', id: 'm' } }) },
  });
  const createdPaper = await paperSvc.create({
    sources: [{ projectId: proj2, artifactId: base2.artifactId, headlineFactIds: [env2.ids.R] }],
    title: 'Paper Atomic Key',
    autoDraft: false,
    idempotencyKey: 'idem-b2-paper-crash',
  });
  // Verify paper.json ALREADY persisted idempotencyKey, then delete versions/v1 and revert intent to in_progress
  const paperMetaOnDisk = JSON.parse(await fs.readFile(path.join(paperStore.absolutePath(createdPaper.paperId), 'paper.json'), 'utf8'));
  assert.equal(paperMetaOnDisk.idempotencyKey, 'idem-b2-paper-crash');
  await fs.rm(path.join(paperStore.absolutePath(createdPaper.paperId), 'versions', 'v1'), { recursive: true, force: true });
  const paperIdemDir = path.join(paperStore.rootDir, 'idempotency');
  for (const sub of await fs.readdir(paperIdemDir)) {
    for (const file of await fs.readdir(path.join(paperIdemDir, sub))) {
      const fp = path.join(paperIdemDir, sub, file);
      const rec = JSON.parse(await fs.readFile(fp, 'utf8'));
      if (rec.key === 'idem-b2-paper-crash') {
        rec.status = 'in_progress';
        delete rec.result;
        await fs.writeFile(fp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
      }
    }
  }
  const recoveredPaper = await paperSvc.create({
    sources: [{ projectId: proj2, artifactId: base2.artifactId, headlineFactIds: [env2.ids.R] }],
    title: 'Paper Atomic Key',
    autoDraft: false,
    idempotencyKey: 'idem-b2-paper-crash',
  });
  assert.equal(recoveredPaper.paperId, createdPaper.paperId);
  assert.equal(recoveredPaper.recoveredFromCrash, true);
  assert.equal((await paperStore.listPapers()).length, 1);
});

test('QA Retest B3 & M1 & M2: corrupt forbidFactIds/proposals rejected without data loss, Paper Host error redacted, and proposal payload conflict checks all fields', async (t) => {
  const projectId = 'project-retest-b3';
  const env = await setupMathWorkspace(t, projectId, [
    { key: 'A', statement: 'Lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Forbidden Lemma B.' },
    { key: 'T', preds: ['B'], statement: 'Target T.' },
  ], { state: 'paused' });
  const { dataDir, ids, proofArtifacts, proofRefinement, callCore } = env;

  const { artifact: v1 } = await proofArtifacts.extract({
    projectId,
    artifactKind: 'independent_result',
    rootFactIds: [ids.T],
    targetStatement: 'Target T.',
    title: 'B3 Art',
    setCanonical: true,
  });
  const { branch } = await proofRefinement.createBranch({
    projectId,
    baseArtifactId: v1.artifactId,
    name: 'B3 Branch',
    objective: 'Verify corrupt forbidFactIds fails closed',
  });
  const { task } = await proofRefinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'bypass',
    objective: 'Forbid B',
    scope: { forbidFactIds: [ids.B] },
  });
  await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });

  // B3a: Corrupt forbidFactIds from array -> bare string on disk MUST throw REFINEMENT_INVALID_RECORD (NEVER clear to []!)
  const taskPath = path.join(dataDir, 'proof-refinement', projectId, 'tasks', `${task.taskId}.json`);
  const taskDisk = JSON.parse(await fs.readFile(taskPath, 'utf8'));
  taskDisk.scope.forbidFactIds = ids.B; // corrupt string instead of [ids.B]
  await fs.writeFile(taskPath, `${JSON.stringify(taskDisk, null, 2)}\n`, 'utf8');

  await assert.rejects(
    () => proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [ids.T],
    }),
    (err) => err.code === 'REFINEMENT_INVALID_RECORD',
  );

  // B3b & M2: Corrupt REFINEMENT_PROPOSALS.json MUST reject without overwriting existing data; proposal conflict checks affectedSections & suggestedScope!
  const paperStore = createPaperStore({ dataDir });
  const readQuery = createProjectReadQuery({
    dataDir,
    callCore: async (p, op, a) => callCore(p, op, a),
    listProjects: async () => [{ projectId, title: 'B3 Paper', state: 'paused' }],
    getProjectStatus: async () => ({ projectId, state: 'paused', goalState: 'paused', completionFactIds: [] }),
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts });
  const paperSvc = createPaperService({ dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts,
    proofRefinement,
    createEditorSession: async () => ({ sessionId: 'ed-b3', sessionPath: '/tmp/ed-b3.jsonl', agentId: 'paper-editor' }),
    sendEditorMessage: async () => ({ accepted: true }),
    profiles: { getRoleModel: async () => ({ role: 'paper-editor', instanceState: 'active', agentId: 'paper-editor', model: { provider: 'p', id: 'm' } }) },
  });
  const paper = await paperSvc.create({
    sources: [{ projectId, artifactId: v1.artifactId, headlineFactIds: [ids.T] }],
    title: 'B3 Proposal Paper',
    autoDraft: false,
  });

  // M2: same idempotencyKey with different affectedSections or suggestedScope MUST throw IDEMPOTENCY_KEY_CONFLICT!
  const baseProp = {
    sourceProjectId: projectId,
    sourceArtifactId: v1.artifactId,
    changeCategory: 'eliminate_lemma',
    targetFactIds: [ids.T],
    motivation: 'Eliminate B',
    candidateArgument: 'Direct proof from A',
    affectedSections: ['sec-2'],
    suggestedScope: { taskType: 'bypass', forbidFactIds: [ids.B] },
    idempotencyKey: 'idem-m2-prop',
  };
  await paperSvc.proposeRefinement(paper.paperId, baseProp, { activeVersion: 'v1' });
  await assert.rejects(
    () => paperSvc.proposeRefinement(paper.paperId, { ...baseProp, affectedSections: ['sec-3'] }, { activeVersion: 'v1' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );
  await assert.rejects(
    () => paperSvc.proposeRefinement(paper.paperId, { ...baseProp, suggestedScope: { taskType: 'rebuild', forbidFactIds: [ids.B] } }, { activeVersion: 'v1' }),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );

  // B3b: Corrupt REFINEMENT_PROPOSALS.json container -> MUST throw PAPER_PROPOSALS_INVALID and NEVER overwrite disk file!
  const propFilePath = path.join(paperStore.absolutePath(paper.paperId), 'REFINEMENT_PROPOSALS.json');
  const corruptBytes = `${JSON.stringify({ schemaVersion: 1, proposals: 'corrupt-container-preserving-data' }, null, 2)}\n`;
  await fs.writeFile(propFilePath, corruptBytes, 'utf8');
  await assert.rejects(
    () => paperSvc.proposeRefinement(paper.paperId, { ...baseProp, idempotencyKey: 'idem-b3-new' }, { activeVersion: 'v1' }),
    (err) => err.code === 'PAPER_PROPOSALS_INVALID',
  );
  assert.equal(await fs.readFile(propFilePath, 'utf8'), corruptBytes, 'Corrupt proposals file must NOT be overwritten');

  // M1: Paper tool errorReply MUST redact underlying Host error message and absolute paths!
  const paperDefs = buildPaperToolDefinitions({
    handlers: {},
    paperService: {
      invoke: async () => {
        const err = new Error('SECRET_HOST_FAILURE at /Users/austin/private/credentials.json');
        err.code = 'APP_HOST_ERROR';
        err.operation = 'sessions.create';
        err.kind = 'host';
        throw err;
      },
    },
  });
  const mathPaperTool = paperDefs.find((d) => d.name === 'math_paper');
  const allNulls = Object.fromEntries(Object.keys(mathPaperTool.parameters.properties).map((k) => [k, null]));
  const errRes = await mathPaperTool.execute({ ...allNulls, action: 'role_status' });
  assert.equal(errRes.isError, true);
  assert.equal(errRes.details.error.code, 'APP_HOST_ERROR');
  assert.equal(errRes.details.error.hostOperation, 'sessions.create');
  assert.equal(errRes.details.error.hostKind, 'host');
  assert.doesNotMatch(JSON.stringify(errRes.details), /SECRET_HOST_FAILURE|\/Users\/austin|credentials\.json/);
});


test('QA Retest R1-R4: complete paper crash-recovery (6/6 docs + brief + Editor + kickoff), EIO heal abort (0 duplicates), liveDiff metadata tamper rejection, and PAPER_EDITOR_CREATE_FAILED redaction', async (t) => {
  // --- R1: Early crash right after paper.json write (0/6 init docs, no v1, no Editor, no kickoff) ---
  const pidR1 = 'project-retest-r1';
  const envR1 = await setupMathWorkspace(t, pidR1, [
    { key: 'A', statement: 'Base Lemma R1.' },
    { key: 'T', preds: ['A'], statement: 'Main Theorem R1.' },
  ], { state: 'completed', goalStatement: 'Main Theorem R1.', completionFactKeys: ['T'] });
  const { artifact: artR1 } = await envR1.proofArtifacts.extract({
    projectId: pidR1,
    artifactKind: 'goal_proof',
    rootFactIds: [envR1.ids.T],
    targetStatement: 'Main Theorem R1.',
    title: 'R1 Canonical',
    setCanonical: true,
  });

  const paperStore = createPaperStore({ dataDir: envR1.dataDir });
  const readQuery = createProjectReadQuery({
    dataDir: envR1.dataDir,
    callCore: async (p, op, a) => envR1.callCore(p, op, a),
    listProjects: async () => [{ projectId: pidR1, title: 'R1 Project', state: 'completed' }],
    getProjectStatus: async () => ({ projectId: pidR1, state: 'completed', goalState: 'completed', completionFactIds: [envR1.ids.T] }),
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts: envR1.proofArtifacts });
  let editorCreateCount = 0;
  let kickoffSendCount = 0;
  const paperSvc = createPaperService({ dataDir: envR1.dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts: envR1.proofArtifacts,
    proofRefinement: envR1.proofRefinement,
    createEditorSession: async (_sdk, opts) => {
      editorCreateCount += 1;
      return { sessionId: `ed-r1-${editorCreateCount}`, sessionPath: `/tmp/ed-r1-${editorCreateCount}.jsonl`, agentId: 'paper-editor', title: opts.title, namespace: 'home', visibility: 'public' };
    },
    sendEditorMessage: async () => {
      kickoffSendCount += 1;
      return { accepted: true };
    },
    profiles: { getRoleModel: async () => ({ role: 'paper-editor', instanceState: 'active', agentId: 'paper-editor', model: { provider: 'p', id: 'm' } }) },
  });

  const userBrief = 'CUSTOM USER BRIEF R1: Emphasize geometric barrier invariance in Section 2.';
  const createArgs = {
    sources: [{ projectId: pidR1, artifactId: artR1.artifactId, headlineFactIds: [envR1.ids.T] }],
    title: 'R1 Crash Recovery Paper',
    brief: userBrief,
    autoDraft: true,
    idempotencyKey: 'idem-r1-early-sigkill',
  };

  // Seed initial creation, then strip ALL 6 init docs, v1, editorSession, kickoffSent & revert intent to in_progress
  // (exact disk state of SIGKILL right after first atomic paper.json write!)
  const first = await paperSvc.create(createArgs);
  const paperDir = paperStore.absolutePath(first.paperId);
  const sixDocs = ['BRIEF.md', 'NARRATIVE.md', 'OUTLINE.md', 'NOTATION.md', 'STYLE_GUIDE.md', 'REFERENCE_LEDGER.json'];
  for (const doc of sixDocs) {
    await fs.rm(path.join(paperDir, doc), { force: true });
  }
  await fs.rm(path.join(paperDir, 'versions', 'v1'), { recursive: true, force: true });
  const rawMeta = JSON.parse(await fs.readFile(path.join(paperDir, 'paper.json'), 'utf8'));
  rawMeta.editorSession = null;
  delete rawMeta.kickoffSent;
  await fs.writeFile(path.join(paperDir, 'paper.json'), `${JSON.stringify(rawMeta, null, 2)}\n`, 'utf8');
  const paperIdemDir = path.join(paperStore.rootDir, 'idempotency');
  for (const sub of await fs.readdir(paperIdemDir)) {
    for (const file of await fs.readdir(path.join(paperIdemDir, sub))) {
      const fp = path.join(paperIdemDir, sub, file);
      const rec = JSON.parse(await fs.readFile(fp, 'utf8'));
      if (rec.key === 'idem-r1-early-sigkill') {
        rec.status = 'in_progress';
        delete rec.result;
        await fs.writeFile(fp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
      }
    }
  }
  editorCreateCount = 0;
  kickoffSendCount = 0;

  // Retry after early SIGKILL: must adopt exact same paperId, heal 6/6 docs + brief + v1 + 1 Editor + 1 kickoff!
  const recoveredPaper = await paperSvc.create(createArgs);
  assert.equal(recoveredPaper.paperId, first.paperId);
  assert.equal(recoveredPaper.recoveredFromCrash, true);
  assert.equal((await paperStore.listPapers()).length, 1, 'Must have exactly 1 paper');
  assert.equal(editorCreateCount, 1, 'Must create Editor session once on recovery');
  assert.equal(kickoffSendCount, 1, 'Must send kickoff once on recovery');
  for (const doc of sixDocs) {
    const content = await paperStore.readText(first.paperId, doc);
    assert.ok(content.length > 0, `Recovered workspace missing ${doc}`);
  }
  assert.match(await paperStore.readText(first.paperId, 'BRIEF.md'), /CUSTOM USER BRIEF R1/, 'User brief must be preserved');
  assert.ok(await paperStore.readVersionStatus(first.paperId, 'v1'), 'v1 scaffold must be complete');

  // Replaying again does NOT duplicate paper, Editor, or kickoff
  const replayed = await paperSvc.create(createArgs);
  assert.equal(replayed.paperId, first.paperId);
  assert.equal(replayed.idempotentReplay, true);
  assert.equal(editorCreateCount, 1);
  assert.equal(kickoffSendCount, 1);

  // --- R2: Healing write failure (EACCES/EIO) during branch/task reconcile MUST abort, NEVER duplicate entity! ---
  const pidR2 = 'project-retest-r2';
  const envR2 = await setupMathWorkspace(t, pidR2, [{ key: 'R', statement: 'R2 Lemma.' }], { state: 'paused' });
  const { artifact: artR2 } = await envR2.proofArtifacts.extract({
    projectId: pidR2,
    artifactKind: 'independent_result',
    rootFactIds: [envR2.ids.R],
    targetStatement: 'R2 Lemma.',
    title: 'R2 Art',
    setCanonical: true,
  });

  const { branch: brR2 } = await envR2.proofRefinement.createBranch({
    projectId: pidR2,
    baseArtifactId: artR2.artifactId,
    name: 'R2 Branch',
    objective: 'Test heal failure abort',
    idempotencyKey: 'idem-r2-branch',
  });
  const refProjDir = path.join(envR2.dataDir, 'proof-refinement', pidR2);
  const refIdxPath = path.join(refProjDir, 'index.json');
  const idxR2 = JSON.parse(await fs.readFile(refIdxPath, 'utf8'));
  delete idxR2.branches[brR2.branchId];
  await fs.writeFile(refIdxPath, `${JSON.stringify(idxR2, null, 2)}\n`, 'utf8');
  const idemDirR2 = path.join(envR2.dataDir, 'idempotency');
  for (const sub of await fs.readdir(idemDirR2)) {
    for (const file of await fs.readdir(path.join(idemDirR2, sub))) {
      const fp = path.join(idemDirR2, sub, file);
      const rec = JSON.parse(await fs.readFile(fp, 'utf8'));
      if (rec.key === 'idem-r2-branch') {
        rec.status = 'in_progress';
        delete rec.result;
        await fs.writeFile(fp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
      }
    }
  }
  // Make refinement project directory read-only so saveIndex() atomic tmp write fails with EACCES!
  await fs.chmod(refProjDir, 0o500);
  try {
    await assert.rejects(
      () => envR2.proofRefinement.createBranch({
        projectId: pidR2,
        baseArtifactId: artR2.artifactId,
        name: 'R2 Branch',
        objective: 'Test heal failure abort',
        idempotencyKey: 'idem-r2-branch',
      }),
    );
  } finally {
    await fs.chmod(refProjDir, 0o700);
  }
  // Confirm NO duplicate branch file was created!
  const branchFilesAfterFail = (await fs.readdir(path.join(refProjDir, 'branches'))).filter((f) => f.endsWith('.json'));
  assert.equal(branchFilesAfterFail.length, 1, 'Failed index heal MUST NOT create a duplicate branch');

  // Next retry after write error clears completes healing and returns original branchId!
  const brR2Healed = await envR2.proofRefinement.createBranch({
    projectId: pidR2,
    baseArtifactId: artR2.artifactId,
    name: 'R2 Branch',
    objective: 'Test heal failure abort',
    idempotencyKey: 'idem-r2-branch',
  });
  assert.equal(brR2Healed.branch.branchId, brR2.branchId);
  assert.equal((await envR2.proofRefinement.listBranches({ projectId: pidR2 })).branches.length, 1);

  // Same EACCES heal-abort test for Task!
  const { task: taskR2 } = await envR2.proofRefinement.createTask({
    projectId: pidR2,
    branchId: brR2.branchId,
    type: 'replace',
    objective: 'Test task heal abort',
    idempotencyKey: 'idem-r2-task',
  });
  const idxR2t = JSON.parse(await fs.readFile(refIdxPath, 'utf8'));
  delete idxR2t.tasks[taskR2.taskId];
  await fs.writeFile(refIdxPath, `${JSON.stringify(idxR2t, null, 2)}\n`, 'utf8');
  for (const sub of await fs.readdir(idemDirR2)) {
    for (const file of await fs.readdir(path.join(idemDirR2, sub))) {
      const fp = path.join(idemDirR2, sub, file);
      const rec = JSON.parse(await fs.readFile(fp, 'utf8'));
      if (rec.key === 'idem-r2-task') {
        rec.status = 'in_progress';
        delete rec.result;
        await fs.writeFile(fp, `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
      }
    }
  }
  await fs.chmod(refProjDir, 0o500);
  try {
    await assert.rejects(
      () => envR2.proofRefinement.createTask({
        projectId: pidR2,
        branchId: brR2.branchId,
        type: 'replace',
        objective: 'Test task heal abort',
        idempotencyKey: 'idem-r2-task',
      }),
    );
  } finally {
    await fs.chmod(refProjDir, 0o700);
  }
  const taskFilesAfterFail = (await fs.readdir(path.join(refProjDir, 'tasks'))).filter((f) => f.endsWith('.json'));
  assert.equal(taskFilesAfterFail.length, 1, 'Failed task index heal MUST NOT create a duplicate task');
  const taskR2Healed = await envR2.proofRefinement.createTask({
    projectId: pidR2,
    branchId: brR2.branchId,
    type: 'replace',
    objective: 'Test task heal abort',
    idempotencyKey: 'idem-r2-task',
  });
  assert.equal(taskR2Healed.task.taskId, taskR2.taskId);
  assert.equal((await envR2.proofRefinement.listTasks({ projectId: pidR2 })).tasks.length, 1);

  // --- R3: Tampering review.diff.prunePreview.prunedFactIds & diff.metrics.prunedCount=777 rejected for BOTH merge_promote and save_alternative ---
  const pidR3 = 'project-retest-r3';
  const envR3 = await setupMathWorkspace(t, pidR3, [
    { key: 'A', statement: 'R3 Base.' },
    { key: 'B', preds: ['A'], statement: 'R3 Heavy.' },
    { key: 'Old', preds: ['B'], statement: 'R3 Target.' },
  ], { state: 'paused' });
  const { artifact: v1R3 } = await envR3.proofArtifacts.extract({
    projectId: pidR3,
    artifactKind: 'independent_result',
    rootFactIds: [envR3.ids.Old],
    targetStatement: 'R3 Target.',
    title: 'R3 v1',
    setCanonical: true,
  });
  const extraR3 = seedFacts(envR3.sharedRoot, pidR3, [
    { key: 'New', preds: ['A'], statement: 'R3 Target.', proof: 'Direct proof R3.' },
  ], envR3.ids);
  const { branch: brR3 } = await envR3.proofRefinement.createBranch({
    projectId: pidR3,
    baseArtifactId: v1R3.artifactId,
    name: 'R3 Branch',
    objective: 'Verify liveDiff metadata integrity',
  });
  const { task: tR3 } = await envR3.proofRefinement.createTask({
    projectId: pidR3,
    branchId: brR3.branchId,
    type: 'bypass',
    objective: 'Bypass B',
  });
  await envR3.proofRefinement.transitionTask({ projectId: pidR3, taskId: tR3.taskId, toStatus: 'running' });
  await envR3.proofRefinement.recordBranchFact({ projectId: pidR3, branchId: brR3.branchId, taskId: tR3.taskId, factId: extraR3.New });
  const prepR3 = await envR3.proofRefinement.prepareCandidateReview({
    projectId: pidR3,
    branchId: brR3.branchId,
    taskId: tR3.taskId,
    candidateRootFactIds: [extraR3.New],
    replacementMap: [{ oldFactId: envR3.ids.Old, newFactId: extraR3.New, relation: 'exact' }],
  });

  const tR3Path = path.join(envR3.dataDir, 'proof-refinement', pidR3, 'tasks', `${tR3.taskId}.json`);
  const tR3Orig = JSON.parse(await fs.readFile(tR3Path, 'utf8'));
  const tR3Tampered = structuredClone(tR3Orig);
  // Keep candidate roots, concludingFactId, contentHash, reviewId, reviewDigest UNTOUCHED; tamper ONLY diff metadata!
  tR3Tampered.candidateReview.diff.prunePreview.prunedFactIds = [envR3.ids.A]; // A is still in new closure!
  tR3Tampered.candidateReview.diff.metrics.prunedCount = 777;
  await fs.writeFile(tR3Path, `${JSON.stringify(tR3Tampered, null, 2)}\n`, 'utf8');

  for (const decision of ['merge_promote', 'save_alternative']) {
    await assert.rejects(
      () => envR3.proofRefinement.applyUserDecision({
        projectId: pidR3,
        branchId: brR3.branchId,
        taskId: tR3.taskId,
        decision,
        expectedReviewId: prepR3.reviewId,
        expectedReviewDigest: prepR3.reviewDigest,
        confirmed: true,
      }),
      (err) => err.code === 'REFINEMENT_REVIEW_STALE',
      `${decision} must reject tampered diff metadata`,
    );
  }

  // --- R4: PAPER_EDITOR_CREATE_FAILED must NEVER leak raw underlying Host error message or arbitrary path ---
  const r4Defs = buildPaperToolDefinitions({
    handlers: {},
    paperService: {
      invoke: async () => {
        const err = new Error('SYNTHETIC_HOST_LEAK_TOKEN at /srv/internal/vault/session.db');
        err.code = 'PAPER_EDITOR_CREATE_FAILED';
        throw err;
      },
    },
  });
  const r4Tool = r4Defs.find((d) => d.name === 'math_paper');
  const r4Nulls = Object.fromEntries(Object.keys(r4Tool.parameters.properties).map((k) => [k, null]));
  const r4Res = await r4Tool.execute({ ...r4Nulls, action: 'role_status' });
  assert.equal(r4Res.isError, true);
  assert.equal(r4Res.details.error.code, 'PAPER_EDITOR_CREATE_FAILED');
  assert.doesNotMatch(JSON.stringify(r4Res.details), /SYNTHETIC_HOST_LEAK_TOKEN|\/srv\/internal|vault\/session\.db/);
  assert.doesNotMatch(r4Res.content[0].text, /SYNTHETIC_HOST_LEAK_TOKEN|\/srv\/internal|vault\/session\.db/);
});

test('recovery schemas and catalog messages cover fork_project_from_proof, resolve_error, and paper/artifact codes', () => {
  const sup = classifyToolError('PROJECT_SUCCESSION_CONFIRMATION_REQUIRED', {
    args: { sourceProjectId: 'project-1', sourceArtifactId: 'pa-1234567890ab' },
  });
  assert.equal(sup.recovery.tool, 'fork_project_from_proof');
  assert.equal(Object.hasOwn(sup.recovery, 'action'), false);
  assert.equal(sup.recovery.arguments.confirmSupersede, true);

  const branchSup = classifyToolError('PROJECT_SUCCESSION_CONFIRMATION_REQUIRED', {
    args: {
      sourceProjectId: 'project-1',
      sourceBranchId: 'rb-branch-1',
      seedRootFactIds: ['0123456789abcdef'],
    },
  });
  assert.equal(branchSup.recovery.tool, 'fork_project_from_proof');
  assert.equal(branchSup.recovery.arguments.sourceBranchId, 'rb-branch-1');
  assert.deepEqual(branchSup.recovery.arguments.seedRootFactIds, ['0123456789abcdef']);
  assert.equal(branchSup.recovery.arguments.sourceArtifactId, null);
  assert.equal(branchSup.recovery.arguments.confirmSupersede, true);

  // Incomplete, malformed, duplicate, or conflicting source args omit recovery instead of downgrading to canonical freeze.
  for (const badArgs of [
    { sourceProjectId: 'project-1', sourceBranchId: 'rb-branch-1', seedRootFactIds: ['bad-fid'] },
    { sourceProjectId: 'project-1', sourceBranchId: 'rb-branch-1', seedRootFactIds: ['0123456789abcdef', 'bad-fid'] },
    { sourceProjectId: 'project-1', sourceBranchId: 'rb-branch-1', seedRootFactIds: ['0123456789abcdef', '0123456789abcdef'] },
    { sourceProjectId: 'project-1', sourceArtifactId: 'pa-1234567890ab', sourceBranchId: 'rb-branch-1', seedRootFactIds: ['0123456789abcdef'] },
    { sourceProjectId: 'bad-id', sourceArtifactId: 'pa-1234567890ab' },
  ]) {
    assert.equal(classifyToolError('PROJECT_SUCCESSION_CONFIRMATION_REQUIRED', { args: badArgs }).recovery, undefined, JSON.stringify(badArgs));
  }

  for (const code of [
    'RESEARCH_RESULT_INVALID',
    'FACT_RESULT_INVALID',
    'CORE_RESULT_INVALID',
    'PROJECT_ROUTE_INVALID',
    'POOL_LEDGER_INVALID',
    'PROJECT_RECORD_INVALID',
    'PROJECT_CORE_INVALID_RESULT',
    'PROJECT_CORE_INVALID_BINDING',
    'PROJECT_GRAPH_INVALID_RESULT',
    'PROOF_ARTIFACT_INVALID_RECORD',
    'REFINEMENT_INVALID_RECORD',
    'ACTION_REGISTRY_INVALID',
    'APP_CALL_TOKEN_INVALID',
    'APP_RUNTIME_INVALID_INPUT',
    'APP_TASK_SCOPE_INVALID',
    'PAPER_SOURCE_INVALID_FACT',
    'SUBPROJECT_CORE_INVALID_REQUEST',
    'SUBPROJECT_INVALID_FACT',
    'SUBPROJECT_INVALID_GLOSSARY',
    'SUBPROJECT_INVALID_SEEDS',
    'CONTEXT_INVALID_JSON',
    'CONTEXT_JSON_INVALID',
    'PAPER_BINDING_INVALID',
    'PREPARATION_INVALID',
    'GOAL_TICKET_INVALID',
    'RECHECK_GUARD_INVALID',
    'RECONCILE_GUARD_INVALID',
    'TASK_RECEIPT_INVALID',
    'TASK_WATCH_INVALID',
    'CANDIDATE_LINKAGE_INVALID',
    'UNKNOWN_INTERNAL_STATE_INVALID',
  ]) {
    assert.equal(classifyToolError(code).category, 'internal_error', code);
  }
  for (const code of [
    'INVALID_INPUT',
    'INVALID_MODEL',
    'PROJECT_INVALID_INPUT',
    'PAPER_COMPILE_SOURCE_INVALID',
    'PAPER_ARTIFACT_INVALID',
    'PAPER_ROLE_INVALID',
    'PAPER_SOURCE_INVALID',
    'PROJECT_OPERATOR_PROFILE_INVALID',
    'REFINEMENT_CANDIDATE_INVALID',
    'POOL_INVALID_COST',
    'POOL_INVALID_ROMAN_NAME',
    'FACT_GET_CURSOR_INVALID',
    'READ_RANGE_INVALID',
    'RESEARCH_RUNTIME_INVALID_REQUEST',
  ]) {
    assert.equal(classifyToolError(code).category, 'invalid_input', code);
  }
  for (const code of [
    'REFINEMENT_BASELINE_INVALID',
    'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID',
    'PROOF_SEED_INVALIDATED',
  ]) {
    assert.equal(classifyToolError(code).category, 'recoverable_state', code);
  }

  const rev = classifyToolError('REFINEMENT_CONFIRMATION_REQUIRED', {
    args: { projectId: 'project-1', branchId: 'rb-1' },
    toolName: 'math_proof_refinement',
  });
  assert.equal(rev.recovery.tool, 'math_proof_refinement');
  assert.equal(rev.recovery.action, 'resolve_error');
  assert.equal(rev.recovery.arguments.confirmRevoke, true);

  assert.equal(classifyToolError('PAPER_PROPOSAL_NOT_PENDING', { toolName: 'math_paper' }).category, 'recoverable_state');
  assert.ok(classifyToolError('PAPER_PROPOSAL_NOT_PENDING', { toolName: 'math_paper' }).message);
  assert.ok(classifyToolError('PAPER_PROPOSAL_NOT_SUBSTANTIVE', { toolName: 'paper_dispatch' }).message);
  assert.equal(classifyToolError('PROOF_ARTIFACT_NOT_FOUND', { toolName: 'math_paper' }).category, 'invalid_input');
  assert.match(classifyToolError('REFINEMENT_WORKER_BUDGET_BUSY', { toolName: 'math_team_refinement' }).message, /pendingResearchers/);
});
