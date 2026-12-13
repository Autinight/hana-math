// Wave 1 (v1.1 P0) End-to-End Regression Suite — Agent Interface Engineering Refactor
// Covers 1A (unified data-compat), 1B (concludingFactId + shared merge preflight + unweakened final merge),
// 1C (crash-safe idempotency + crash-window fault injection between Worker launch and attachWorkerRun),
// 1D (five-category structured recoverable errors + redaction), and 1E (single-source ActionRegistry + Strict Schema).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const PYTHON = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';

function seedFacts(sharedRoot, projectId, specs, existingIds = {}) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
ids = dict(req['existingIds'])
for item in req['specs']:
    preds = [ids[p] if p in ids else p for p in item.get('preds', [])]
    fid = fg.add(
        problem_id=req['projectId'],
        author=item.get('author', 'worker-1'),
        predecessors=preds,
        glossary_introduces=item.get('glossary', {}),
        external_refs=item.get('external_refs', []),
        statement=item['statement'],
        proof=item.get('proof', 'Complete synthetic proof.'),
    )
    ids[item['key']] = fid
sys.stdout.write(json.dumps(ids))
`;
  const out = execFileSync(PYTHON, ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, specs, existingIds }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function makeDirectCoreCaller(dataDir) {
  return async function callCore(projectId, operation, args = {}) {
    const script = `
import json, sys, uuid
from pathlib import Path
from hana_math_engine import research
req = json.loads(sys.stdin.read())
res = research.dispatch(Path(req['dataDir']), {
    'schemaVersion': 1,
    'requestId': str(uuid.uuid4()),
    'operation': req['operation'],
    'arguments': req.get('args', {}),
    'context': {
        'projectId': req['projectId'],
        'runId': 'control-wave1',
        'author': 'wave1-test',
        'role': 'main',
    },
})
sys.stdout.write(json.dumps(res, ensure_ascii=False))
`;
    const out = execFileSync(PYTHON, ['-B', '-c', script], {
      env: { ...process.env, PYTHONPATH: ENGINE_SRC },
      input: JSON.stringify({ dataDir, projectId, operation, args }),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(out);
    if (parsed && parsed.ok === false && parsed.error) {
      const err = new Error(parsed.error.message || parsed.error.code || 'CORE_ERROR');
      err.code = parsed.error.code || 'CORE_ERROR';
      err.coreError = parsed.error;
      throw err;
    }
    return parsed.result;
  };
}

async function setupMathWorkspace(t, projectId, specs, {
  state = 'completed',
  goalStatement = 'Main Target Theorem T.',
  completionFactKeys = null,
} = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-wave1-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const dataDir = path.join(base, 'data');
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), `${goalStatement}\n`, 'utf8');

  const ids = seedFacts(sharedRoot, projectId, specs);
  const callCore = makeDirectCoreCaller(dataDir);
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
  projCore = makeDirectCoreCaller(f.dataDir);

  // Extract independent_result artifact on non-active project
  const { artifact: crashArt } = await f.service.proofArtifacts.extract({
    projectId: pid,
    artifactKind: 'independent_result',
    rootFactIds: [projIds.Root],
    targetStatement: 'Independent Crash Test Lemma.',
    title: 'Crash Test Artifact',
    setCanonical: true,
  });
  const { branch: crashBranch } = await f.service.refinement({
    action: 'branch_create',
    projectId: pid,
    baseArtifactId: crashArt.artifactId,
    name: 'Crash Branch',
    objective: 'Verify crash-window worker reconciliation',
  }, origin);
  const { task: crashTask } = await f.service.refinement({
    action: 'task_create',
    projectId: pid,
    branchId: crashBranch.branchId,
    type: 'replace',
    objective: 'Replace Root proof',
  }, origin);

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
    () => f.service.refinement(workerCallArgs, origin),
    (err) => err.code === 'SIMULATED_PROCESS_CRASH',
  );
  assert.equal(f.calls.starts.length, 1, 'Worker must have launched exactly once before crash');
  const launchedRunId = [...f.jobs.keys()][0];
  assert.ok(launchedRunId, 'Live worker run must exist in Host runtime');

  // Confirm task.activeWorkerRun is STILL null (crash happened BEFORE attachWorkerRun!)
  const taskBeforeRestart = await f.service.refinement({
    action: 'task_get',
    projectId: pid,
    taskId: crashTask.taskId,
  }, origin);
  assert.equal(taskBeforeRestart.task.activeWorkerRun ?? null, null, 'activeWorkerRun must still be absent right after crash window');

  // Simulate FULL process restart: dispose old ProjectService and open a brand new instance against the same dataDir!
  await f.service.dispose();
  delete f.behavior.onAfterRefinementWorkerLaunch;
  await f.open();

  // Attempt 2 (post-restart retry with SAME idempotencyKey):
  // MUST reconcile the already-running Worker run, heal attachWorkerRun, return recoveredFromCrash: true,
  // and NEVER launch a second Worker!
  const recovered = await f.service.refinement(workerCallArgs, origin);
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
  const replay = await f.service.refinement(workerCallArgs, origin);
  assert.equal(f.calls.starts.length, 1);
  assert.equal(replay.run.runId, launchedRunId);
  assert.equal(replay.idempotentReplay, true);

  // Same idempotencyKey with different workerTask -> IDEMPOTENCY_KEY_CONFLICT
  await assert.rejects(
    () => f.service.refinement({ ...workerCallArgs, workerTask: 'Different instructions' }, origin),
    (err) => err.code === 'IDEMPOTENCY_KEY_CONFLICT',
  );
  assert.equal(f.calls.starts.length, 1);
});

test('Wave 1D: five-category structured recoverable errors & redaction across research + paper tools', async (t) => {
  const hist = classifyToolError('PROJECT_HISTORY_UNCONFIRMED', { args: { projectId: 'project-abc' } });
  assert.ok(ERROR_CATEGORIES.includes(hist.category));
  assert.equal(hist.category, 'recoverable_state');
  assert.equal(hist.retryable, false);
  assert.deepEqual(hist.recovery, {
    tool: 'math_project',
    action: 'reconcile_runs',
    arguments: { projectId: 'project-abc', mode: 'inspect' },
    requiresUserApproval: false,
  });

  const activeGoal = classifyToolError('REFINEMENT_PROJECT_GOAL_ACTIVE', { args: { projectId: 'project-abc' } });
  assert.equal(activeGoal.category, 'recoverable_state');
  assert.equal(activeGoal.recovery.tool, 'math_goal');
  assert.equal(activeGoal.recovery.action, 'pause');

  const mergeApproval = classifyToolError('REFINEMENT_MERGE_REQUIRES_USER_APPROVAL', { args: { projectId: 'project-abc' } });
  assert.equal(mergeApproval.category, 'user_decision_required');
  assert.equal(mergeApproval.recovery.requiresUserApproval, true);

  const propAuth = classifyToolError('PAPER_PROPOSAL_AUTHORIZATION_REQUIRED', { args: { paperId: 'paper-1', proposalId: 'prp-1' } });
  assert.equal(propAuth.category, 'user_decision_required');
  assert.equal(propAuth.recovery.tool, 'math_paper');
  assert.equal(propAuth.recovery.action, 'authorize_proposal');
  assert.equal(propAuth.recovery.requiresUserApproval, true);

  const conflict = classifyToolError('IDEMPOTENCY_KEY_CONFLICT', { args: { idempotencyKey: 'k-1' } });
  assert.equal(conflict.category, 'invalid_input');

  const cov = classifyToolError('PROOF_TARGET_COVERAGE_INCOMPLETE', {
    cause: { details: { candidates: [{ factId: '0123456789abcdef' }], secretPath: '/Users/private/secret' } },
  });
  assert.equal(cov.category, 'user_decision_required');
  assert.equal(Object.hasOwn(cov.details || {}, 'secretPath'), false, 'Non-allowlisted details must be stripped');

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
  assert.equal(reply.details.error.recovery.action, 'reconcile_runs');
  assert.doesNotMatch(JSON.stringify(reply.details), /PRIVATE_HOST_SECRET|\/Users\/secret\/path/);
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
    handlers: Object.fromEntries(['paper_source_graph', 'paper_source_memory', 'paper_file', 'paper_compile', 'paper_review_submit', 'paper_ledger_update', 'paper_dispatch', 'paper_deliver'].map((n) => [n, noop])),
    paperService: { invoke: noop },
  });
  for (const def of paperDefs) tools.set(def.name, def);

  // Recursively verify OpenAI Strict Schema compliance on all 9 Paper tools + math_proof_refinement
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
