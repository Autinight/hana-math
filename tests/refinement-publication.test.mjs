import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { approveCoverage, completedProof, proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

const projectId = 'proj-a2-baseline';
const targetStatement = 'Target theorem T holds for all synthetic n >= 1.';
const helper = {
  key: 'dep',
  statement: 'Helper lemma H holds for all synthetic n >= 1.',
  proof: 'Proof of helper lemma H.',
};

async function prepareReview(t, decision, {
  goalProof = false,
  conclusion = { statement: targetStatement, proof: 'Direct refined proof of theorem T using helper lemma H.' },
  wrapCallCore, verifyGoalCoverage, onDiscoveryReviewCreated,
} = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-a2-base-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const dataDir = await fs.realpath(tmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  const refinementDir = path.join(dataDir, 'proof-refinement', projectId);
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  const { base } = seedFacts(sharedRoot, projectId, [
    { key: 'base', statement: targetStatement, proof: 'Original proof of T.' },
  ]);
  const completion = goalProof ? await completedProof(dataDir, projectId, targetStatement, [base]) : {};
  const resolveProjectState = async () => ({
    state: goalProof ? 'completed' : 'paused',
    ...completion,
    title: 'Synthetic A2 Baseline Project',
    exists: true, problemText: targetStatement,
  });

  // Only the first instance has fault injection. A restart reopens the same files.
  function open({ wrapCallCore, verifyGoalCoverage, onDiscoveryReviewCreated } = {}) {
    const raw = proofCoreCaller(dataDir, 'control-a2-baselines', 'refinement-baseline-test');
    const callCore = wrapCallCore ? wrapCallCore(raw) : raw;
    const options = { dataDir, callCore, resolveProjectState };
    const proofArtifacts = { ...createProofArtifactService(options) };
    const proofRefinement = createProofRefinementService({
      ...options, proofArtifacts, verifyGoalCoverage: verifyGoalCoverage ?? approveCoverage, onDiscoveryReviewCreated,
    });
    return { proofArtifacts, proofRefinement };
  }

  const { proofArtifacts, proofRefinement } = open({ wrapCallCore, verifyGoalCoverage, onDiscoveryReviewCreated });
  const { artifact } = await proofArtifacts.extract({
    projectId, rootFactIds: [base], targetStatement,
    artifactKind: goalProof ? 'goal_proof' : 'independent_result',
    title: 'Base Proof', description: 'Initial synthetic proof.',
    setCanonical: goalProof,
  });
  const objective = 'Simplify proof using helper lemma H';
  const { branch } = await proofRefinement.createBranch({
    projectId, baseArtifactId: artifact.artifactId, name: 'a2-baseline-branch', objective,
  });
  const { branchId } = branch;
  const { task } = await proofRefinement.createTask({ projectId, branchId, type: 'rebuild', objective });
  const { taskId } = task;
  const { dep, root } = seedFacts(sharedRoot, projectId, [helper, { key: 'root', preds: ['dep'], ...conclusion }]);
  for (const factId of [dep, root]) {
    await proofRefinement.recordBranchFact({ projectId, branchId, factId });
  }

  const prepare = (commentary) => proofRefinement.prepareCandidateReview({
    projectId, branchId, taskId, candidateRootFactIds: [root], targetStatement, commentary,
  });
  const approval = (review) => ({
    projectId, taskId, decision, confirmed: true,
    expectedReviewId: review.reviewId, expectedReviewDigest: review.reviewDigest,
  });
  const review = await prepare('Cleaner two-step derivation.');
  return {
    proofArtifacts, proofRefinement, open, prepare, approval,
    input: approval(review), candidate: review.candidateReview,
    baseId: artifact.artifactId, dep, taskId, branchId, refinementDir, sharedRoot,
    artifactDir: path.join(dataDir, 'proof-artifacts', projectId),
    reviewDir: path.join(refinementDir, 'discovery-reviews'),
  };
}

async function artifacts({ proofArtifacts }) {
  return (await proofArtifacts.list({ projectId, refreshValidity: false })).artifacts;
}

async function assertState(ws, taskStatus, branchStatus, { proofRefinement } = ws) {
  const { taskId, branchId } = ws;
  assert.equal((await proofRefinement.getTask({ projectId, taskId })).task.status, taskStatus);
  assert.equal((await proofRefinement.getBranch({ projectId, branchId })).branch.status, branchStatus);
}

test('save_alternative keeps the original goal proof canonical', async t => {
  const ws = await prepareReview(t, 'save_alternative', { goalProof: true });
  const saved = await ws.proofRefinement.applyUserDecision(ws.input);
  assert.equal(saved.artifact.artifactKind, 'independent_result');
  assert.equal(saved.task.status, 'saved_alternative');
  assert.equal(saved.branch.status, 'open');
  assert.equal(saved.canonicalArtifactId, ws.baseId);
});

async function rejectReferenceDrift(t, decision, options) {
  let extracts = 0;
  let readdedId;
  let armed = false;
  const ws = await prepareReview(t, decision, {
    ...options,
    wrapCallCore: raw => async (pid, op, args) => {
      const result = await raw(pid, op, args);
      // Change only the predecessor's references between preflight and the locked extraction.
      if (armed && op === 'proof_artifact_extract' && ++extracts === 1) {
        readdedId = seedFacts(ws.sharedRoot, pid, [
          { ...helper, external_refs: [{ title: 'Post-review synthetic reference' }] },
        ]).dep;
      }
      return result;
    },
  });
  armed = true;
  await assert.rejects(ws.proofRefinement.applyUserDecision(ws.input), err => {
    assert.equal(err.code, 'REFINEMENT_REVIEW_STALE');
    assert.deepEqual(err.details.changedFactIds, [ws.dep]);
    assert.equal(err.details.expectedContentHash, ws.candidate.candidateContentHash);
    assert.notEqual(err.details.actualContentHash, ws.candidate.candidateContentHash);
    return true;
  });
  armed = false;
  assert.equal(readdedId, ws.dep, 'changing references preserves the Fact ID');
  assert.deepEqual((await artifacts(ws)).map(a => a.artifactId), [ws.baseId]);
  await assertState(ws, 'review_ready', 'open');
  return ws;
}

test('merge_promote rejects changed external_refs until a fresh review is confirmed', async t => {
  const ws = await rejectReferenceDrift(t, 'merge_promote');
  const refreshed = await ws.prepare('Refreshed after external_refs update.');
  const merged = await ws.proofRefinement.applyUserDecision(ws.approval(refreshed));
  assert.equal(merged.artifact.contentHash, refreshed.candidateReview.candidateContentHash);
  assert.equal(merged.task.status, 'merged');
});

test('merge_promote rejects changed external_refs even with verifier coverage attestation', async t => {
  const verifyGoalCoverage = t.mock.fn(async () => ({
    verdict: 'correct',
    verifierSessionId: 'verifier-sess-a2a-1',
    summary: 'The implication holds for all required integers.',
  }));
  const ws = await rejectReferenceDrift(t, 'merge_promote', {
    goalProof: true, verifyGoalCoverage,
    conclusion: {
      statement: 'For every synthetic integer n >= 1, target theorem T holds cleanly.',
      proof: 'Refined goal proof of T from helper lemma H.',
    },
  });
  assert.equal(ws.candidate.coverageVerification.verifierSessionId, 'verifier-sess-a2a-1');
});

async function readIndex(dir) {
  return JSON.parse(await fs.readFile(path.join(dir, 'index.json'), 'utf8'));
}

async function jsonFiles(dir) {
  return (await fs.readdir(dir)).filter(name => name.endsWith('.json')).sort();
}

async function failSaveAfterReview(t, decision, subdir) {
  const ws = await prepareReview(t, decision, {
    onDiscoveryReviewCreated: () => fs.chmod(dir, 0o500),
  });
  const dir = path.join(ws.refinementDir, subdir);
  try {
    await assert.rejects(ws.proofRefinement.applyUserDecision(ws.input), { code: 'EACCES' });
  } finally {
    await fs.chmod(dir, 0o700);
  }
  return ws;
}

async function retry(ws, restarted, taskStatus, branchStatus) {
  const result = await restarted.proofRefinement.applyUserDecision(ws.input);
  assert.equal(result.task.status, taskStatus);
  assert.equal(result.branch.status, branchStatus);
  await assertState(ws, taskStatus, branchStatus, restarted);
  const index = await readIndex(ws.refinementDir);
  assert.equal(index.tasks[ws.taskId].status, taskStatus);
  assert.equal(index.branches[ws.branchId].status, branchStatus);
  assert.equal((await artifacts(restarted)).length, 2);
  assert.equal((await restarted.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 1);
  return result;
}

for (const [decision, taskStatus, branchStatus] of [
  ['merge_promote', 'merged', 'merged'],
  ['save_alternative', 'saved_alternative', 'open'],
]) {
  test(`${decision} reuses the committed artifact after a discovery review write failure`, async t => {
    const ws = await prepareReview(t, decision);
    const { extract } = ws.proofArtifacts;
    ws.proofArtifacts.extract = async input => {
      const result = await extract(input);
      await fs.writeFile(ws.reviewDir, 'fp2-blocker');
      return result;
    };
    await assert.rejects(ws.proofRefinement.applyUserDecision(ws.input), { code: 'REFINEMENT_UNSAFE_PATH' });
    const listed = await artifacts(ws);
    assert.equal(listed.length, 2);
    const committed = listed.find(a => a.artifactId !== ws.baseId);
    await assertState(ws, 'review_ready', 'open');
    if (decision === 'merge_promote') {
      assert.equal(committed.isFamilyCurrent, true);
      await ws.proofArtifacts.restore({ projectId, artifactId: ws.baseId, target: 'family' });
    }

    await fs.unlink(ws.reviewDir);
    const restarted = ws.open();
    const result = await retry(ws, restarted, taskStatus, branchStatus);
    assert.equal(result.artifact.artifactId, committed.artifactId);
    if (decision === 'merge_promote') {
      const base = (await artifacts(restarted)).find(a => a.artifactId === ws.baseId);
      assert.equal(base.isFamilyCurrent, true, 'retry preserves a subsequent change to the family head');
    }
  });

  test(`${decision} reuses the unindexed discovery review after a task write failure`, async t => {
    const ws = await failSaveAfterReview(t, decision, 'tasks');
    const before = await jsonFiles(ws.reviewDir);
    assert.equal(before.length, 1);
    assert.equal((await ws.proofRefinement.listDiscoveryReviews({ projectId })).reviews.length, 0);
    await retry(ws, ws.open(), taskStatus, branchStatus);
    assert.deepEqual(await jsonFiles(ws.reviewDir), before);
  });
}

test('merge_promote repairs a failed branch write only for the original decision and digest', async t => {
  const ws = await failSaveAfterReview(t, 'merge_promote', 'branches');
  await assertState(ws, 'merged', 'open');
  const restarted = ws.open();
  for (const change of [{ decision: 'save_alternative' }, { expectedReviewDigest: '0'.repeat(64) }]) {
    await assert.rejects(restarted.proofRefinement.applyUserDecision({ ...ws.input, ...change }), {
      code: 'REFINEMENT_REVIEW_REQUIRED',
    });
  }
  const retried = await retry(ws, restarted, 'merged', 'merged');
  const historyLength = retried.task.statusHistory.length;
  const replayed = await retry(ws, restarted, 'merged', 'merged');
  assert.equal(replayed.artifact.artifactId, retried.artifact.artifactId);
  assert.equal(replayed.task.statusHistory.length, historyLength);
});
