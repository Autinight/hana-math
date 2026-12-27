import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createProofRefinementController } from '../packages/hana-math/ui/dashboard/refinement-view.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { proofCoreCaller, seedFacts, seedObjectiveFacts } from './helpers/proof-core-fixture.mjs';
import { refinementWorkspace } from './helpers/proof-refinement-fixture.mjs';

const PREFIX = '/workspace-monitor';

function requestStamp(principal = {}, context = {}) {
  return Object.freeze({
    appId: 'hana-math',
    agentId: null,
    document: null,
    ...context,
    principal: Object.freeze({
      appId: 'hana-math',
      kind: 'app',
      credentialKind: 'app_surface_session',
      connectionKind: 'local',
      credentialId: 'surface-session-3c',
      ...principal,
    }),
  });
}

function createMiniApp() {
  const routes = [];
  const register = (method, routePath, handler) => routes.push({ method, routePath, handler });
  const app = {
    get: (p, h) => register('GET', p, h),
    post: (p, h) => register('POST', p, h),
  };
  async function invoke(method, urlPath, { body = null, stamp = requestStamp() } = {}) {
    const match = routes.find((r) => {
      if (r.method !== method) return false;
      const rx = new RegExp(`^${r.routePath.replace(/:[A-Za-z0-9_]+/g, '[^/]+')}$`);
      return rx.test(urlPath.split('?')[0]);
    });
    if (!match) throw new Error(`No route matched ${method} ${urlPath}`);
    const reqInit = { method };
    if (body !== null) {
      reqInit.headers = { 'content-type': 'application/json' };
      reqInit.body = JSON.stringify(body);
    }
    const raw = new Request(`http://127.0.0.1${urlPath}`, reqInit);
    const ctx = {
      req: { raw },
      get: (k) => (k === 'appRequestContext' ? stamp : undefined),
    };
    return match.handler(ctx);
  }
  return { app, invoke };
}

function createFakeDom() {
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.className = '';
      this.textContent = '';
      this.children = [];
      this.dataset = {};
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.type = '';
      this.rows = 0;
      this.placeholder = '';
      this.title = '';
      this.selected = false;
      this.onclick = null;
      this.onchange = null;
      this.oninput = null;
    }
    appendChild(child) { this.children.push(child); return child; }
    append(...nodes) { for (const n of nodes) this.children.push(n); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) {
        if (c && typeof c.findAll === 'function') c.findAll(pred, out);
      }
      return out;
    }
    allText() {
      const parts = [];
      if (this.textContent) parts.push(this.textContent);
      for (const c of this.children) {
        if (typeof c === 'string') parts.push(c);
        else if (c && typeof c.allText === 'function') parts.push(c.allText());
        else if (c && c.textContent) parts.push(c.textContent);
      }
      return parts.join(' ');
    }
  }
  return {
    createElement: (tag) => new FakeNode(tag),
    createTextNode: (txt) => ({ textContent: String(txt) }),
  };
}

test('revoking a shared premise invalidates a pending review without changing the canonical pointer', async () => {
  const projectId = 'project-ref3c-race';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Shared foundational lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Heavy intermediate lemma B.' },
    { key: 'C_old', preds: ['B'], statement: 'Target theorem T.' },
  ]);

  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot, callCore } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.C_old],
      targetStatement: 'Target theorem T.',
      title: 'Target T',
      setCanonical: true,
    });
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'C_new', preds: ['A'], statement: 'Target theorem T.' },
    ], ids);

    const { branch } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'Direct shortcut',
      objective: 'Bypass B directly from A',
    });
    const { task } = await proofRefinement.createTask({
      projectId,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Bypass B',
      scope: { forbidFactIds: [ids.B] },
    });
    await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.C_new });

    // Candidate passes review_ready cleanly BEFORE revocation
    const prep = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.C_new],
      replacementMap: [{ oldFactId: ids.C_old, newFactId: extra.C_new, relation: 'exact' }],
    });
    assert.equal(prep.task.status, 'review_ready');

    // RACE EVENT: critical shared fact A is revoked AFTER review_ready and BEFORE user clicks Merge
    await callCore(projectId, 'fact_revoke', { fact_id: ids.A, reason: 'Counterexample discovered in A' });

    // User clicks Merge & Promote -> MUST be blocked live under lock
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: prep.reviewId,
        expectedReviewDigest: prep.reviewDigest,
        promoteCanonical: true,
      }),
      (err) => err?.code === 'REFINEMENT_MERGE_BLOCKED_REVOKED',
    );

    // Canonical Pointer and family head MUST remain completely untouched (still v1)
    const listed = await proofArtifacts.list({ projectId });
    assert.equal(listed.canonicalArtifactId, v1.artifactId);
    assert.equal(listed.artifacts.length, 1);
  } finally {
    await env.cleanup();
  }
});

test('a candidate-only revocation between extraction and publication still blocks the merge', async () => {
  const projectId = 'project-ref3c-b2-barrier';
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref3c-b2-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });

  try {
    const ids = seedFacts(sharedRoot, projectId, [
      { key: 'A', statement: 'Base lemma A.' },
      { key: 'B', preds: ['A'], statement: 'Original middle lemma B.' },
      { key: 'R_old', preds: ['B'], statement: 'Main theorem R.' },
    ]);
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'D_cand_only', preds: ['A'], statement: 'Candidate-only prerequisite D.' },
      { key: 'R_new', preds: ['D_cand_only'], statement: 'Main theorem R.' },
    ], ids);

    // Deterministic barrier: hold the 2nd proof_artifact_extract call inside merge (the one inside proofArtifacts.extract),
    // execute a real Python Core fact_revoke on D_cand_only while held, then deliver the unmodified valid Core receipt
    let armBarrier = false;
    let extractCountDuringMerge = 0;
    let notifyBarrierHit = null;
    const barrierHit = new Promise((resolve) => { notifyBarrierHit = resolve; });
    let releaseBarrier = null;
    const barrierGate = new Promise((resolve) => { releaseBarrier = resolve; });

    const callCore = proofCoreCaller(dataDir, 'control-ref3c');
    const barrierCallCore = async (pid, op, args) => {
      const result = await callCore(pid, op, args);
      if (armBarrier && op === 'proof_artifact_extract') {
        extractCountDuringMerge += 1;
        if (extractCountDuringMerge === 2) {
          // Core ALREADY returned a valid receipt; hold delivery until concurrent fact_revoke finishes
          notifyBarrierHit();
          await barrierGate;
        }
      }
      return result;
    };

    const resolveProjectState = async () => ({ state: 'paused', completionFactIds: [], title: 'B2 Barrier', problem: 'R' });
    const factLocks = new Map();
    const withFactMutationLock = (pid, fn) => {
      const prev = factLocks.get(pid) || Promise.resolve();
      const run = prev.catch(() => {}).then(fn);
      const tail = run.then(() => {}, () => {});
      factLocks.set(pid, tail);
      return run;
    };
    const proofArtifacts = createProofArtifactService({ dataDir, callCore: barrierCallCore, withFactMutationLock, resolveProjectState });
    const proofRefinement = createProofRefinementService({ dataDir, proofArtifacts, callCore: barrierCallCore, withFactMutationLock, resolveProjectState });

    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.R_old],
      targetStatement: 'Main theorem R.',
      setCanonical: true,
    });
    const { branch } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'B2 race branch',
      objective: 'Bypass B via D_cand_only',
    });
    const { task } = await proofRefinement.createTask({
      projectId,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Bypass B',
    });
    await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.D_cand_only });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.R_new });
    const prep = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.R_new],
      replacementMap: [{ oldFactId: ids.R_old, newFactId: extra.R_new, relation: 'exact' }],
    });

    // Arm barrier and start Merge & Promote
    armBarrier = true;
    const mergePromise = proofRefinement.applyUserDecision({
      projectId,
      taskId: task.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: prep.reviewId,
      expectedReviewDigest: prep.reviewDigest,
      promoteCanonical: true,
    });
    await barrierHit;

    // Concurrent real fact_revoke runs while Core receipt is paused (must NOT deadlock!)
    await withFactMutationLock(projectId, async () => {
      await callCore(projectId, 'fact_revoke', { fact_id: extra.D_cand_only, reason: 'Flaw in candidate prerequisite D' });
    });

    // Now deliver the unmodified valid Core receipt
    releaseBarrier();

    // Commit MUST be blocked with REFINEMENT_MERGE_BLOCKED_REVOKED
    await assert.rejects(
      () => mergePromise,
      (err) => err?.code === 'REFINEMENT_MERGE_BLOCKED_REVOKED',
    );
    const listed = await proofArtifacts.list({ projectId });
    assert.equal(listed.canonicalArtifactId, v1.artifactId, 'Canonical Pointer MUST stay on v1.0');
    assert.equal(listed.artifacts.length, 1, 'No invalid v1.1 artifact may be published');
  } finally {
    await fs.rm(rawTmp, { recursive: true, force: true });
  }
});

test('replacing a candidate makes the previous confirmation unusable', async () => {
  const projectId = 'project-ref3c-b3-stale';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Base lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Original middle lemma B.' },
    { key: 'R_old', preds: ['B'], statement: 'Theorem R.' },
  ]);

  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.R_old],
      targetStatement: 'Theorem R.',
      setCanonical: true,
    });
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'R_candA', preds: ['A'], statement: 'Theorem R.', proof: 'Proof route A (geometric).' },
      { key: 'R_candB', preds: ['A'], statement: 'Theorem R.', proof: 'Proof route B (analytic).' },
    ], ids);

    const { branch } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'B3 snapshot binding',
      objective: 'Prevent Review-A / Publish-B',
    });
    const { task } = await proofRefinement.createTask({
      projectId,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Bypass B',
    });
    await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.R_candA });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.R_candB });

    const reviewA = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.R_candA],
      commentary: 'Route A (geometric).',
    });
    // Missing expectedReviewId rejected
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
      }),
      (err) => err?.code === 'REFINEMENT_REVIEW_BINDING_REQUIRED',
    );

    const reviewB = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.R_candB],
      commentary: 'Route B (analytic).',
    });
    assert.notEqual(reviewA.reviewId, reviewB.reviewId);
    assert.notEqual(reviewA.reviewDigest, reviewB.reviewDigest);

    const publish = review => proofRefinement.applyUserDecision({
      projectId, taskId: task.taskId, decision: 'merge_promote', confirmed: true, expectedReviewId: review.reviewId,
    });
    await assert.rejects(publish(reviewA), { code: 'REFINEMENT_REVIEW_STALE' });

    // Confirmation by ID must also reject changes to the content of that same review.
    const file = path.join(env.dataDir, 'proof-refinement', projectId, 'tasks', task.taskId + '.json');
    const original = await fs.readFile(file, 'utf8');
    const edited = JSON.parse(original);
    edited.candidateReview.title = 'Unreviewed title';
    await fs.writeFile(file, JSON.stringify(edited));
    await assert.rejects(publish(reviewB), { code: 'REFINEMENT_REVIEW_STALE' });
    await fs.writeFile(file, original);
    const stillOnlyV1 = await proofArtifacts.list({ projectId });
    assert.equal(stillOnlyV1.artifacts.length, 1);
    assert.equal(stillOnlyV1.canonicalArtifactId, v1.artifactId);

    const mergedB = await publish(reviewB);
    assert.deepEqual(mergedB.artifact.rootFactIds, [extra.R_candB]);
  } finally {
    await env.cleanup();
  }
});

test('confirmed publication updates the intended proof family and a failed write preserves its head', async () => {
  const projectId = 'project-ref3c-decisions';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Base lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Redundant lemma B.' },
    { key: 'G_old', preds: ['B'], statement: 'Every even integer >= 4 has a clean decomposition.' },
    { key: 'I_old', preds: ['B'], statement: 'Independent corollary I.' },
  ], { completionFactKeys: ['G_old'], problemText: 'Every even integer >= 4 has a clean decomposition.' });

  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot, dataDir } = env;

    // Goal Proof v1.0 & Independent Result v1.0
    const { artifact: goalV1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'goal_proof',
      rootFactIds: [ids.G_old],
      targetStatement: 'Every even integer >= 4 has a clean decomposition.',
      concludingFactId: ids.G_old,
      coverageBasis: 'verified_concluding_fact',
      setCanonical: true,
    });
    const { artifact: indV1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.I_old],
      targetStatement: 'Independent corollary I.',
      title: 'Corollary I',
      setCanonical: false,
    });

    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'G_new', preds: ['A'], statement: 'Every even integer >= 4 has a clean decomposition.' },
      { key: 'G_unrelated', preds: ['A'], statement: '2 + 1 = 3.' },
      { key: 'I_new', preds: ['A'], statement: 'Independent corollary I.' },
      { key: 'I_alt', preds: ['A'], statement: 'Independent corollary I.' },
    ], ids);

    const { branch: bGoal } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: goalV1.artifactId,
      name: 'Simplify Goal Proof',
      objective: 'Bypass B',
    });
    const { task: tGoalBad } = await proofRefinement.createTask({
      projectId,
      branchId: bGoal.branchId,
      type: 'bypass',
      objective: 'Test unrelated goal proof rejection',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tGoalBad.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: bGoal.branchId, taskId: tGoalBad.taskId, factId: extra.G_unrelated });
    await assert.rejects(
      () => proofRefinement.prepareCandidateReview({
        projectId,
        branchId: bGoal.branchId,
        taskId: tGoalBad.taskId,
        candidateRootFactIds: [extra.G_unrelated],
      }),
      (err) => err?.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
    // Task MUST remain running (never polluted into review_ready!)
    const stillRunning = await proofRefinement.getTask({ projectId, taskId: tGoalBad.taskId });
    assert.equal(stillRunning.task.status, 'running');

    // Prepare valid exact-statement Goal Proof -> test M3 direct review_ready -> paused transition -> resume -> Continue -> Merge
    await proofRefinement.recordBranchFact({ projectId, branchId: bGoal.branchId, taskId: tGoalBad.taskId, factId: extra.G_new });
    await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bGoal.branchId,
      taskId: tGoalBad.taskId,
      candidateRootFactIds: [extra.G_new],
      replacementMap: [{ oldFactId: ids.G_old, newFactId: extra.G_new, relation: 'exact' }],
    });
    // M3: direct review_ready -> paused transition MUST succeed
    const directPause = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tGoalBad.taskId,
      decision: 'pause',
      confirmed: true,
      reason: 'Pause directly from review_ready',
    });
    assert.equal(directPause.task.status, 'paused');

    // Resume running -> prepare valid exact-statement Goal Proof -> Continue -> Final Prepare -> Merge
    await proofRefinement.transitionTask({ projectId, taskId: tGoalBad.taskId, toStatus: 'running' });
    const goodPrep2 = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bGoal.branchId,
      taskId: tGoalBad.taskId,
      candidateRootFactIds: [extra.G_new],
      replacementMap: [{ oldFactId: ids.G_old, newFactId: extra.G_new, relation: 'exact' }],
    });
    const contRes = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tGoalBad.taskId,
      decision: 'continue',
      confirmed: true,
      reason: 'Need one more check',
    });
    assert.equal(contRes.task.status, 'running');
    const finalPrep = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bGoal.branchId,
      taskId: tGoalBad.taskId,
      candidateRootFactIds: [extra.G_new],
      replacementMap: [{ oldFactId: ids.G_old, newFactId: extra.G_new, relation: 'exact' }],
    });
    assert.notEqual(goodPrep2.reviewId, finalPrep.reviewId);

    // Confirmation required gate
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: tGoalBad.taskId,
        decision: 'merge_promote',
        confirmed: false,
        expectedReviewId: finalPrep.reviewId,
      }),
      (err) => err?.code === 'REFINEMENT_CONFIRMATION_REQUIRED',
    );

    const mergedGoal = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tGoalBad.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: finalPrep.reviewId,
      expectedReviewDigest: finalPrep.reviewDigest,
      promoteCanonical: true,
    });
    assert.equal(mergedGoal.artifact.displayVersion, 'v1.1');
    assert.equal(mergedGoal.artifact.coversOriginalGoal, true);
    assert.equal(mergedGoal.artifact.isCanonical, true);
    assert.equal(mergedGoal.branch.status, 'merged');
    assert.equal(mergedGoal.task.status, 'merged');
    assert.equal(mergedGoal.artifact.proofManifest.factCount, 2);

    const { branch: bInd } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: indV1.artifactId,
      name: 'Alternative proof of Corollary I',
      objective: 'Save alternative without overwriting indV1 or canonical',
    });
    const { task: tInd } = await proofRefinement.createTask({
      projectId,
      branchId: bInd.branchId,
      type: 'rebuild',
      objective: 'Build alternative proof',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tInd.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: bInd.branchId, taskId: tInd.taskId, factId: extra.I_alt });
    const altPrep = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bInd.branchId,
      taskId: tInd.taskId,
      candidateRootFactIds: [extra.I_alt],
    });
    const altRes = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tInd.taskId,
      decision: 'save_alternative',
      confirmed: true,
      expectedReviewId: altPrep.reviewId,
      expectedReviewDigest: altPrep.reviewDigest,
    });
    assert.equal(altRes.artifact.isCanonical, false);
    assert.equal(altRes.task.status, 'saved_alternative');
    const afterAltList = await proofArtifacts.list({ projectId });
    assert.equal(afterAltList.canonicalArtifactId, mergedGoal.artifact.artifactId, 'Save Alternative must not alter Canonical Pointer');
    assert.equal(afterAltList.families[indV1.artifactFamilyId].currentArtifactId, indV1.artifactId, 'Save Alternative must not alter base family head');

    // Atomic switch fault-injection test: simulate write failure in artifacts directory during merge
    const { branch: bFault } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: indV1.artifactId,
      name: 'Fault injection branch',
      objective: 'Ensure failed write leaves Canonical & family pointers intact',
    });
    const { task: tFault } = await proofRefinement.createTask({
      projectId,
      branchId: bFault.branchId,
      type: 'bypass',
      objective: 'Bypass B for I',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tFault.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: bFault.branchId, taskId: tFault.taskId, factId: extra.I_new });
    const faultPrep = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bFault.branchId,
      taskId: tFault.taskId,
      candidateRootFactIds: [extra.I_new],
    });

    const artifactsDir = path.join(dataDir, 'proof-artifacts', projectId);
    const recordsDir = path.join(artifactsDir, 'artifacts');
    const filesBeforeFault = (await fs.readdir(recordsDir)).sort();
    await fs.chmod(artifactsDir, 0o555);
    try {
      await assert.rejects(
        () => proofRefinement.applyUserDecision({
          projectId,
          taskId: tFault.taskId,
          decision: 'merge_promote',
          confirmed: true,
          expectedReviewId: faultPrep.reviewId,
          expectedReviewDigest: faultPrep.reviewDigest,
          promoteCanonical: true,
        }),
      );
    } finally {
      await fs.chmod(artifactsDir, 0o755);
    }

    // M4: Verify ZERO residual orphan artifact files left behind AND original pointers intact
    const filesAfterFault = (await fs.readdir(recordsDir)).sort();
    assert.deepEqual(filesAfterFault, filesBeforeFault, 'Failed index.json commit must clean up uncommitted artifact file');
    // Also verify index-gated get(): even if an orphan file existed on disk from a hard crash, get() returns 404
    await fs.writeFile(path.join(recordsDir, 'pa-deadbeef0000.json'), JSON.stringify({ artifactId: 'pa-deadbeef0000' }));
    await assert.rejects(
      () => proofArtifacts.get({ projectId, artifactId: 'pa-deadbeef0000' }),
      (err) => err?.code === 'PROOF_ARTIFACT_NOT_FOUND',
    );
    await fs.unlink(path.join(recordsDir, 'pa-deadbeef0000.json'));

    // Verify original pointers & artifacts remain 100% intact and readable after fault
    const afterFault = await proofArtifacts.list({ projectId });
    assert.equal(afterFault.canonicalArtifactId, mergedGoal.artifact.artifactId);
    assert.equal(afterFault.families[indV1.artifactFamilyId].currentArtifactId, indV1.artifactId);
    const readV1 = await proofArtifacts.get({ projectId, artifactId: indV1.artifactId });
    assert.equal(readV1.artifact.currentValidity.status, 'valid');
  } finally {
    await env.cleanup();
  }
});

test('the local dashboard distinguishes pruning from revocation and rejects an obsolete merge decision', async () => {
  const projectId = 'project-ref3c-ui';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Base lemma $A$.' },
    { key: 'B', preds: ['A'], statement: 'Heavy lemma $B$.' },
    { key: 'C_old', preds: ['B'], statement: 'Main theorem $\\theta$.' },
  ], { seed: seedObjectiveFacts });

  const prevDoc = globalThis.document;
  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.C_old],
      targetStatement: 'Main theorem $\\theta$.',
      title: '\\theta Theorem',
      setCanonical: true,
    });
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'C_new', preds: ['A'], statement: 'Main theorem $\\theta$.' },
    ], ids);

    // Register real workspace-dashboard-routes against real proofRefinement service
    const { app, invoke } = createMiniApp();
    const dashboardAdapter = {
      getProofRefinementState: async () => proofRefinement.getProjectRefinementOverview({ projectId }),
      createRefinementBranch: async (body) => proofRefinement.createBranch({ projectId, ...body, createdBy: 'user' }),
      createRefinementTask: async (body) => proofRefinement.createTask({
        projectId,
        branchId: body.branchId,
        type: body.type,
        objective: body.objective,
        scope: body.constraints || {},
        budget: body.taskBudget || {},
        createdBy: 'user',
      }),
      decideRefinementTask: async (taskId, body) => proofRefinement.applyUserDecision({ projectId, taskId, ...body, actor: 'user' }),
      resolveRefinementError: async (branchId, body) => proofRefinement.resolveOriginalProofError({ projectId, branchId, ...body, actor: 'user' }),
    };
    registerWorkspaceDashboardRoutes(app, dashboardAdapter);

    // Auth gate: non-local connection rejected 403 on GET & POST
    const nonLocalStamp = requestStamp({ connectionKind: 'remote' });
    const r403 = await invoke('GET', `${PREFIX}/api/proof-refinement`, { stamp: nonLocalStamp });
    assert.equal(r403.status, 403);
    const r403Post = await invoke('POST', `${PREFIX}/api/proof-refinement/branches`, {
      body: { baseArtifactId: v1.artifactId, name: 'x', objective: 'y' },
      stamp: nonLocalStamp,
    });
    assert.equal(r403Post.status, 403);

    // Unknown fields rejected 400
    const r400Unknown = await invoke('POST', `${PREFIX}/api/proof-refinement/branches`, {
      body: { baseArtifactId: v1.artifactId, name: 'x', objective: 'y', projectId: 'spoof' },
    });
    assert.equal(r400Unknown.status, 400);

    // Create branch & task through real HTTP routes
    const createBrRes = await invoke('POST', `${PREFIX}/api/proof-refinement/branches`, {
      body: { baseArtifactId: v1.artifactId, name: 'Clean direct route', objective: 'Bypass B' },
    });
    assert.equal(createBrRes.status, 200);
    const { branch } = await createBrRes.json();

    const createTaskRes = await invoke('POST', `${PREFIX}/api/proof-refinement/tasks`, {
      body: { branchId: branch.branchId, type: 'bypass', objective: 'Eliminate B', constraints: { forbidFactIds: [ids.B] } },
    });
    assert.equal(createTaskRes.status, 200);
    const { task } = await createTaskRes.json();

    await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.C_new });
    await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.C_new],
      replacementMap: [{ oldFactId: ids.C_old, newFactId: extra.C_new, relation: 'exact' }],
      commentary: 'Direct proof removes heavy lemma B cleanly.',
    });

    // Also create a frozen branch to test Revoke vs Prune visual & semantic separation simultaneously
    const { branch: frozenBr } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'Suspect error branch',
      objective: 'Check error freeze UI',
    });
    await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: frozenBr.branchId,
      factIds: [ids.B],
      reason: 'Suspected sign error in B',
    });

    // Mount Refinement UI controller on fake DOM wired directly to the HTTP routes
    globalThis.document = createFakeDom();
    const host = globalThis.document.createElement('aside');
    let latestOverlay = null;
    let artifactsRefreshed = 0;
    const ctrl = createProofRefinementController({
      fetchApi: async (urlPath, init = {}) => {
        const method = init.method || 'GET';
        const body = init.body ? JSON.parse(init.body) : null;
        return invoke(method, urlPath, { body });
      },
      onOverlayChange: (ov) => { latestOverlay = ov; },
      onArtifactsChanged: () => { artifactsRefreshed += 1; },
    });
    ctrl.mount(host);
    ctrl.setArtifacts([v1]);
    await ctrl.refresh(projectId);
    const snapState = ctrl.getState();
    assert.equal(snapState.error, null, `Unexpected refresh error: ${snapState.error}`);
    assert.equal(snapState.tasks.length, 1, `Expected 1 task, got ${JSON.stringify(snapState)}`);

    // Verify Refinement Graph overlay automatically emitted for review_ready task
    assert.ok(latestOverlay, `Refinement Graph overlay should emit for review_ready task; state=${JSON.stringify({ active: snapState.activeOverlayTaskId, taskStatus: snapState.tasks[0]?.status, hasReview: Boolean(snapState.tasks[0]?.candidateReview) })}`);
    assert.equal(latestOverlay.taskId, task.taskId);
    assert.equal(latestOverlay.pruneCount, 2);

    // Verify Proof Diff quantitative metrics table + separate commentary rendered
    const fullText = host.allText();
    assert.ok(fullText.includes('Direct proof removes heavy lemma B cleanly.'));

    // Verify STRICT visual & semantic isolation between Prune and Revoke
    const pruneBoxes = host.findAll((n) => n.dataset?.semantic === 'prune-non-destructive');
    const revokeBoxes = host.findAll((n) => n.dataset?.semantic === 'revoke-error-freeze');
    assert.equal(pruneBoxes.length, 1);
    assert.ok(revokeBoxes.length >= 1, 'Expected at least one Revoke freeze banner');

    assert.equal(host.findAll((n) => ['create-branch', 'create-task', 'decision-merge_promote', 'resolve-no-error', 'resolve-confirmed-error'].includes(n.dataset?.action)).length, 0,
      'Refinement UI must NOT render mutation/decision buttons');

    // Unfreeze frozenBr (no_error) via service, then refresh UI -> review_ready hint exposes exact copyable reviewId
    await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: frozenBr.branchId,
      outcome: 'no_error',
      reason: 'Verified correct via Agent',
    });
    await ctrl.refresh(projectId);
    const reviewHint = host.findAll((n) => n.dataset?.role === 'refinement-review-readonly-hint')[0];
    assert.ok(reviewHint, 'review_ready task must render read-only Agent guidance with copyable reviewId');
    const reviewIdCode = reviewHint.findAll((n) => n.tagName === 'CODE' && Boolean(n.dataset?.reviewId))[0];
    assert.ok(reviewIdCode && reviewIdCode.dataset.reviewId === snapState.tasks[0].candidateReview.reviewId);

    // Verify backend route B3 stale protection & fresh merge still work through the local-gated API route
    const extraB = seedFacts(sharedRoot, projectId, [
      { key: 'C_new_B', preds: ['A'], statement: 'Main theorem $\\theta$.', proof: 'Alternative route B.' },
    ], ids);
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extraB.C_new_B });

    const staleReviewId = snapState.tasks[0].candidateReview.reviewId;
    const freshReview = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extraB.C_new_B],
      replacementMap: [{ oldFactId: ids.C_old, newFactId: extraB.C_new_B, relation: 'exact' }],
      commentary: 'Updated route B commentary.',
    });
    const staleResp = await invoke('POST', `${PREFIX}/api/proof-refinement/tasks/${task.taskId}/decision`, {
      body: { decision: 'merge_promote', confirmed: true, expectedReviewId: staleReviewId, promoteCanonical: true },
    });
    assert.equal(staleResp.status, 409);
    assert.equal((await staleResp.json()).error?.code, 'REFINEMENT_REVIEW_STALE');

    const freshResp = await invoke('POST', `${PREFIX}/api/proof-refinement/tasks/${task.taskId}/decision`, {
      body: { decision: 'merge_promote', confirmed: true, expectedReviewId: freshReview.reviewId, promoteCanonical: true },
    });
    assert.equal(freshResp.status, 200);
    const finalArtifacts = await proofArtifacts.list({ projectId });
    assert.equal(finalArtifacts.artifacts.length, 2);
    const promoted = finalArtifacts.artifacts.find((a) => a.artifactId === finalArtifacts.canonicalArtifactId);
    assert.equal(promoted.displayVersion, 'v1.1');
    assert.equal(promoted.factCount, 2);

    // Re-freeze & confirm error -> refreshing UI shows terminal revoked banner with full suspect Fact ID and zero write buttons
    await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: frozenBr.branchId,
      factIds: [ids.B],
      reason: 'Confirmed flaw in B',
    });
    await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: frozenBr.branchId,
      outcome: 'confirmed_error',
      confirmRevoke: true,
      reason: 'Confirmed flaw; revoking B',
    });
    await ctrl.refresh(projectId);
    assert.ok(host.allText().includes('已确认数学错误并撤销'));
    assert.ok(host.allText().includes(ids.B), 'Revoked freeze banner must display full 16-char Fact ID');
  } finally {
    globalThis.document = prevDoc;
    await env.cleanup();
  }
});

test('the registered review tool returns a graph linked to the actual replaced fact', async (t) => {
  const noop = async () => ({});
  const fakeResearch = {
    run: noop, status: noop, setupStatus: noop, setToolMode: noop,
    result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop,
  };
  const fakeProjects = {
    create: noop, list: noop, status: noop,
    stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, invokeObjective: noop,
  };
  const ctx = { sessionId: 'sess-main', agentId: 'main-agent' };

  const realEnv = await refinementWorkspace('project-ref3c-m1-tool', [
    { key: 'A', statement: 'Base A.' },
    { key: 'B', preds: ['A'], statement: 'Middle B.' },
    { key: 'R_old', preds: ['B'], statement: 'Root R.' },
  ]);
  try {
    const { ids: m1Ids, proofArtifacts: m1Pa, proofRefinement: m1Pr, sharedRoot: m1Shared } = realEnv;
    const { artifact: m1v1 } = await m1Pa.extract({
      projectId: 'project-ref3c-m1-tool',
      artifactKind: 'independent_result',
      rootFactIds: [m1Ids.R_old],
      targetStatement: 'Root R.',
      setCanonical: true,
    });
    const m1Extra = seedFacts(m1Shared, 'project-ref3c-m1-tool', [
      { key: 'R_new', preds: ['A'], statement: 'Root R.' },
    ], m1Ids);
    const { branch: m1Br } = await m1Pr.createBranch({
      projectId: 'project-ref3c-m1-tool',
      baseArtifactId: m1v1.artifactId,
      name: 'M1 tool test',
      objective: 'Bypass B',
    });
    const { task: m1Task } = await m1Pr.createTask({
      projectId: 'project-ref3c-m1-tool',
      branchId: m1Br.branchId,
      type: 'bypass',
      objective: 'Bypass B',
    });
    await m1Pr.transitionTask({ projectId: 'project-ref3c-m1-tool', taskId: m1Task.taskId, toStatus: 'running' });
    await m1Pr.recordBranchFact({ projectId: 'project-ref3c-m1-tool', branchId: m1Br.branchId, taskId: m1Task.taskId, factId: m1Extra.R_new });

    const realToolMap = new Map();
    const realReg = await registerMathResearch(
      { dataDir: realEnv.dataDir, tools: { register: async (d) => { realToolMap.set(d.name, d); return () => realToolMap.delete(d.name); } } },
      fakeResearch,
      {
        ...fakeProjects,
        refinement: async (args) => m1Pr.prepareCandidateReview({
          projectId: args.projectId,
          branchId: args.branchId,
          taskId: args.taskId,
          candidateRootFactIds: args.factIds,
          replacementMap: args.replacementMap ?? [],
          commentary: args.commentary ?? null,
        }),
      },
    );
    t.after(() => realReg.dispose());
    const realTool = realToolMap.get('math_team_refinement');
    const realRes = await realTool.execute({
      action: 'prepare_review',
      projectId: 'project-ref3c-m1-tool',
      branchId: m1Br.branchId,
      taskId: m1Task.taskId,
      factIds: [m1Extra.R_new],
      replacementMap: [{
        oldFactId: m1Ids.R_old,
        newFactId: m1Extra.R_new,
        relation: 'exact',
        newAssumptions: null,
        assumptionsConfirmed: null,
        downstreamRebuiltFactIds: null,
        note: null,
      }],
      commentary: 'Clean bypass with real Core edges.',
      context: ctx,
    });
    assert.equal(realRes.isError, false, JSON.stringify(realRes.details));
    assert.ok(realRes.details.reviewId);
    assert.ok(realRes.details.diff.graphOverlay.edges.some(edge =>
      edge.source === m1Ids.R_old || edge.target === m1Ids.R_old));
  } finally {
    await realEnv.cleanup();
  }
});

test('a historical goal proof with verified target coverage can be refined', async () => {
  const projectId = 'project-ref3c-legacy-goal';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Base Axiom A.' },
    { key: 'B', preds: ['A'], statement: 'Intermediate Lemma B.' },
    { key: 'R_old', preds: ['B'], statement: 'Main Goal Theorem.' },
  ], { completionFactKeys: ['R_old'], problemText: 'Main Goal Theorem.' });

  try {
    const { dataDir, sharedRoot, ids, proofArtifacts, proofRefinement } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'goal_proof',
      rootFactIds: [ids.R_old],
      targetStatement: 'Main Goal Theorem.',
      title: 'Legacy Goal Proof v1.0',
      setCanonical: true,
    });

    // Simulate pre-v2.2 persisted artifact record on disk where coversOriginalGoal field did not exist yet
    const artifactFile = path.join(dataDir, 'proof-artifacts', projectId, 'artifacts', `${v1.artifactId}.json`);
    const diskRec = JSON.parse(await fs.readFile(artifactFile, 'utf8'));
    delete diskRec.coversOriginalGoal;
    assert.equal(diskRec.artifactKind, 'goal_proof');
    assert.equal(diskRec.validationSnapshot.targetCoverageVerified, true);
    await fs.writeFile(artifactFile, JSON.stringify(diskRec, null, 2), 'utf8');

    // Confirm read path sees coversOriginalGoal === true
    const readBack = await proofArtifacts.get({ projectId, artifactId: v1.artifactId });
    assert.equal(readBack.artifact.coversOriginalGoal, true);

    // Refine & merge bypassing B with exact same Goal statement
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'R_new', preds: ['A'], statement: 'Main Goal Theorem.' },
      { key: 'other', preds: ['A'], statement: 'Main Goal Theorem.', proof: 'A second proof.' },
      { key: 'lemma', preds: ['A'], statement: 'Auxiliary bound.' },
    ], ids);
    const { branch } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'Legacy goal merge branch',
      objective: 'Bypass B cleanly',
    });
    const { task } = await proofRefinement.createTask({
      projectId,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Bypass B',
    });
    await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
    const target = { projectId, branchId: branch.branchId, taskId: task.taskId };
    for (const factId of [extra.R_new, extra.other, extra.lemma]) {
      await proofRefinement.recordBranchFact({ ...target, factId });
    }
    const prepare = options => proofRefinement.prepareCandidateReview({ ...target, ...options });
    const roots = [extra.R_new, extra.other];
    for (const candidateRootFactIds of [[ids.A, extra.lemma], roots]) {
      await assert.rejects(prepare({ candidateRootFactIds }), { code: 'PROOF_TARGET_COVERAGE_INCOMPLETE' });
    }
    await assert.rejects(prepare({ candidateRootFactIds: roots, concludingFactId: extra.R_new,
      targetStatement: 'Weaker conclusion.' }), { code: 'PROOF_TARGET_COVERAGE_UNVERIFIED' });
    const inferred = await prepare({ candidateRootFactIds: [extra.lemma, extra.R_new] });
    assert.equal(inferred.candidateReview.concludingFactId, extra.R_new);
    const rev = await prepare({ candidateRootFactIds: roots, concludingFactId: extra.other,
      replacementMap: [{ oldFactId: ids.R_old, newFactId: extra.other, relation: 'exact' }] });
    assert.equal(rev.candidateReview.concludingFactId, extra.other);

    const merged = await proofRefinement.applyUserDecision({
      projectId,
      taskId: task.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: rev.reviewId,
      expectedReviewDigest: rev.reviewDigest,
      promoteCanonical: true,
    });
    assert.equal(merged.artifact.artifactKind, 'goal_proof');
    assert.equal(merged.artifact.coversOriginalGoal, true);
    assert.equal(merged.artifact.isCanonical, true);
    assert.equal(merged.canonicalArtifactId, merged.artifact.artifactId);

    // Negative guard: legacy goal_proof with targetCoverageVerified !== true MUST still be rejected
    const badDiskRec = JSON.parse(await fs.readFile(artifactFile, 'utf8'));
    delete badDiskRec.coversOriginalGoal;
    badDiskRec.validationSnapshot.targetCoverageVerified = false;
    await fs.writeFile(artifactFile, JSON.stringify(badDiskRec, null, 2), 'utf8');
    await assert.rejects(
      () => proofArtifacts.extract({
        projectId,
        artifactKind: 'goal_proof',
        rootFactIds: [extra.R_new],
        targetStatement: 'Main Goal Theorem.',
        parentArtifactIds: [v1.artifactId],
        refinementMetadata: { baseArtifactId: v1.artifactId },
      }),
      (err) => err.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );
  } finally {
    await env.cleanup();
  }
});
