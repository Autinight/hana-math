import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectFullGraphCycles, validateCandidateClosure } from '../packages/hana-math/proof-refinement-diff.mjs';
import { seedFacts, seedObjectiveFacts } from './helpers/proof-core-fixture.mjs';
import { refinementWorkspace } from './helpers/proof-refinement-fixture.mjs';

test('only verified, acyclic replacements within the agreed assumptions and scope can reach review', async () => {
  const projectId = 'project-ref3a-neg';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Base geometric axiom A.' },
    { key: 'B_heavy', preds: ['A'], statement: 'Heavy spectral intermediate lemma B.' },
    { key: 'C_old', preds: ['B_heavy'], statement: 'Main theorem C: geometric rigidity holds.' },
    { key: 'SibRoot', preds: ['A'], statement: 'Independent sibling theorem S.' },
    { key: 'SibRoot2', preds: ['A'], statement: 'Refined sibling theorem S2.' },
  ], { seed: seedObjectiveFacts });

  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot } = env;

    // Extract two independent families: FamA (C_old) and FamB (SibRoot)
    const { artifact: famAv1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.C_old],
      targetStatement: 'Main theorem C: geometric rigidity holds.',
      title: 'Rigidity Family A',
      setCanonical: true,
    });
    const { artifact: famBv1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.SibRoot],
      targetStatement: 'Independent sibling theorem S.',
      title: 'Sibling Family B',
      setCanonical: false,
    });

    const { branch: branchA } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: famAv1.artifactId,
      name: 'Bypass heavy spectral lemma',
      objective: 'Eliminate B_heavy using direct geometry',
    });
    const { task: taskA } = await proofRefinement.createTask({
      projectId,
      branchId: branchA.branchId,
      type: 'bypass',
      objective: 'Bypass B_heavy while preserving A',
      scope: {
        targetFactIds: [ids.C_old],
        forbidFactIds: [ids.B_heavy],
        preserveFactIds: [ids.A],
      },
    });
    await proofRefinement.transitionTask({ projectId, taskId: taskA.taskId, toStatus: 'running' });

    // Unverified / missing candidate fact (M2 exact error code)
    await assert.rejects(
      () => proofRefinement.prepareCandidateReview({
        projectId,
        branchId: branchA.branchId,
        taskId: taskA.taskId,
        candidateRootFactIds: ['deadbeefdeadbeef'],
      }),
      (err) => err?.code === 'PROOF_FACT_MISSING',
    );

    // Seed new facts for testing gates 2, 4, and valid path
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'M_bad', preds: ['B_heavy'], statement: 'Intermediate wrapper using forbidden B_heavy.' },
      { key: 'C_sneaky', preds: ['M_bad'], statement: 'Main theorem C: geometric rigidity holds.' },
      { key: 'D_clean', preds: ['A'], statement: 'Direct geometric lemma D.' },
      { key: 'C_clean', preds: ['D_clean'], statement: 'Main theorem C: geometric rigidity holds.' },
    ], ids);

    // Record M_bad, C_sneaky, D_clean, C_clean as branch new facts so they are in branch scope
    for (const fid of [extra.M_bad, extra.C_sneaky, extra.D_clean, extra.C_clean]) {
      await proofRefinement.recordBranchFact({ projectId, branchId: branchA.branchId, taskId: taskA.taskId, factId: fid });
    }

    // Incompatible replacement relation rejected
    await assert.rejects(
      () => proofRefinement.prepareCandidateReview({
        projectId,
        branchId: branchA.branchId,
        taskId: taskA.taskId,
        candidateRootFactIds: [extra.C_clean],
        replacementMap: [{ oldFactId: ids.C_old, newFactId: extra.C_clean, relation: 'incompatible' }],
      }),
      (err) => err?.code === 'REFINEMENT_REPLACEMENT_INCOMPATIBLE',
    );

    // Unconfirmed new assumptions rejected
    await assert.rejects(
      () => proofRefinement.prepareCandidateReview({
        projectId,
        branchId: branchA.branchId,
        taskId: taskA.taskId,
        candidateRootFactIds: [extra.C_clean],
        replacementMap: [{
          oldFactId: ids.C_old,
          newFactId: extra.C_clean,
          relation: 'contextual',
          newAssumptions: ['Assume ambient curvature >= 0'],
          assumptionsConfirmed: false,
        }],
      }),
      (err) => err?.code === 'REFINEMENT_UNCONFIRMED_ASSUMPTIONS',
    );

    // Full union-graph dependency cycle detection
    assert.throws(
      () => detectFullGraphCycles({
        baseEdges: [{ from: ids.B_heavy, to: ids.A }, { from: extra.D_clean, to: extra.C_clean }],
        candidateEdges: [{ from: extra.C_clean, to: extra.D_clean }],
      }),
      (err) => err?.code === 'REFINEMENT_DEPENDENCY_CYCLE',
    );
    // Also catches circular replacement (newFact depends on oldFact!)
    assert.throws(
      () => detectFullGraphCycles({
        candidateEdges: [{ from: extra.C_clean, to: ids.C_old }],
        replacementMap: [{ oldFactId: ids.C_old, newFactId: extra.C_clean, relation: 'exact' }],
      }),
      (err) => err?.code === 'REFINEMENT_DEPENDENCY_CYCLE',
    );
    assert.throws(
      () => validateCandidateClosure({
        baseArtifact: famAv1,
        candidateExtracted: {
          rootFactIds: [extra.C_clean],
          proofManifest: {
            closureFactIds: [extra.D_clean, extra.C_clean],
          },
          edges: [
            { from: extra.D_clean, to: extra.C_clean },
            { from: extra.C_clean, to: extra.D_clean },
          ],
          facts: [
            { factId: extra.D_clean, predecessors: [extra.C_clean], statement: 'D', externalRefs: [] },
            { factId: extra.C_clean, predecessors: [extra.D_clean], statement: 'C', externalRefs: [] },
          ],
          currentValidity: { status: 'valid' },
        },
        allowedFactIds: [ids.A, ids.B_heavy, ids.C_old, extra.D_clean, extra.C_clean],
        scope: { targetFactIds: [], forbidFactIds: [], preserveFactIds: [] },
        replacementMap: [],
      }),
      (err) => err?.code === 'REFINEMENT_DEPENDENCY_CYCLE',
    );

    // real Core { source, target } transitive replacement cycle
    // Base chain: A -> B_heavy -> C_old. New fact N depends on C_old; replacing B_heavy -> N creates B_heavy -> N -> C_old -> B_heavy
    const cycleExtra = seedFacts(sharedRoot, projectId, [
      { key: 'N_cyclic', preds: ['C_old'], statement: 'Cyclic replacement for B_heavy depending on C_old.' },
    ], ids);
    await proofRefinement.recordBranchFact({
      projectId,
      branchId: branchA.branchId,
      taskId: taskA.taskId,
      factId: cycleExtra.N_cyclic,
    });
    const { task: taskCycleCheck } = await proofRefinement.createTask({
      projectId,
      branchId: branchA.branchId,
      type: 'replace',
      objective: 'Test real Core transitive cycle rejection',
    });
    await assert.rejects(
      () => proofRefinement.prepareCandidateReview({
        projectId,
        branchId: branchA.branchId,
        taskId: taskCycleCheck.taskId,
        candidateRootFactIds: [cycleExtra.N_cyclic],
        replacementMap: [{ oldFactId: ids.B_heavy, newFactId: cycleExtra.N_cyclic, relation: 'exact' }],
      }),
      (err) => err?.code === 'REFINEMENT_DEPENDENCY_CYCLE',
      'Transitive cycle B_heavy -> N_cyclic -> C_old -> B_heavy with real Core { source, target } edges must be rejected!',
    );

    // Indirect transitive Forbid in candidate closure
    await assert.rejects(
      () => proofRefinement.prepareCandidateReview({
        projectId,
        branchId: branchA.branchId,
        taskId: taskA.taskId,
        candidateRootFactIds: [extra.C_sneaky],
      }),
      (err) => err?.code === 'REFINEMENT_FORBIDDEN_IN_CLOSURE',
    );

    // Multi-family lineage baseline conflict
    // Advance FamB (sibling family) to v1.1 — MUST NOT cause conflict for branchA (FamA)
    await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      artifactFamilyId: famBv1.artifactFamilyId,
      rootFactIds: [ids.SibRoot2],
      targetStatement: 'Independent sibling theorem S.',
      title: 'Sibling Family B v1.1',
      setCanonical: false,
    });
    // Now prepare a valid candidate review on branchA (succeeds cleanly despite FamB advancing!)
    const reviewRes = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branchA.branchId,
      taskId: taskA.taskId,
      candidateRootFactIds: [extra.C_clean],
      replacementMap: [{
        oldFactId: ids.C_old,
        newFactId: extra.C_clean,
        relation: 'exact',
        downstreamRebuiltFactIds: [extra.C_clean],
      }],
      commentary: 'Direct geometric lemma D bypasses heavy spectral lemma B.',
    });
    assert.equal(reviewRes.task.status, 'review_ready');

    // Advance FamA itself to v1.1 -> branchA is now behind its own lineage head
    await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      artifactFamilyId: famAv1.artifactFamilyId,
      rootFactIds: [extra.C_clean],
      targetStatement: 'Main theorem C: geometric rigidity holds.',
      title: 'Rigidity Family A external v1.1',
      setCanonical: false,
    });
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: taskA.taskId,
        decision: 'merge_promote',
        confirmed: true,
        expectedReviewId: reviewRes.reviewId,
        expectedReviewDigest: reviewRes.reviewDigest,
      }),
      (err) => err?.code === 'REFINEMENT_BASELINE_CONFLICT',
    );

    // Original-proof error freeze + no_error unfreeze + confirmed_error revoke
    const { branch: branchErr1 } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: famAv1.artifactId,
      name: 'Error test branch 1',
      objective: 'Test original-proof error freeze',
    });
    const { branch: branchErr2 } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: famBv1.artifactId,
      name: 'Error test branch 2 sharing A',
      objective: 'Sibling branch sharing suspect fact A',
    });

    const freezeRes = await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: branchErr1.branchId,
      factIds: [ids.A],
      reason: 'Suspected sign error in base geometric axiom A.',
      evidence: 'Check boundary orientation term.',
    });
    assert.equal(freezeRes.errorFreeze.frozen, true);
    assert.equal(freezeRes.errorFreeze.status, 'pending_review');
    assert.ok(freezeRes.frozenBranchIds.includes(branchErr1.branchId));
    assert.ok(freezeRes.frozenBranchIds.includes(branchErr2.branchId), 'Sibling branch sharing suspect fact must also freeze');

    // Task creation on frozen branch must be rejected
    await assert.rejects(
      () => proofRefinement.createTask({
        projectId,
        branchId: branchErr1.branchId,
        type: 'replace',
        objective: 'Should be blocked while frozen',
      }),
      (err) => err?.code === 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
    );

    // Unfreeze via no_error
    const unfreezeRes = await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: branchErr1.branchId,
      outcome: 'no_error',
      reason: 'Independent re-check confirmed boundary sign is correct.',
    });
    assert.equal(unfreezeRes.outcome, 'no_error');
    assert.equal(unfreezeRes.errorFreeze.frozen, false);
    assert.equal(unfreezeRes.errorFreeze.status, 'cleared');

    // Freeze again on B_heavy and confirm error -> requires confirmRevoke: true -> executes fact_revoke
    await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: branchErr1.branchId,
      factIds: [ids.B_heavy],
      reason: 'Confirmed missing compactness hypothesis in B_heavy.',
    });
    await assert.rejects(
      () => proofRefinement.resolveOriginalProofError({
        projectId,
        branchId: branchErr1.branchId,
        outcome: 'confirmed_error',
        confirmRevoke: false,
      }),
      (err) => err?.code === 'REFINEMENT_CONFIRMATION_REQUIRED',
    );
    const revokeRes = await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: branchErr1.branchId,
      outcome: 'confirmed_error',
      confirmRevoke: true,
      reason: 'Confirmed gap; revoking B_heavy.',
    });
    assert.equal(revokeRes.outcome, 'confirmed_error');
    assert.deepEqual(revokeRes.revokedFactIds, [ids.B_heavy]);
    assert.deepEqual(revokeRes.unprovedFactIds, [ids.C_old]);

    // Verify affected Proof Artifact dynamically turns invalid immediately while keeping immutable validationSnapshot
    const refreshedFamAv1 = await proofArtifacts.get({ projectId, artifactId: famAv1.artifactId });
    assert.equal(refreshedFamAv1.artifact.validationSnapshot.status, 'verified');
    assert.equal(refreshedFamAv1.artifact.currentValidity.status, 'invalid');
    assert.ok(refreshedFamAv1.artifact.currentValidity.revokedFactIds.includes(ids.B_heavy));
  } finally {
    await env.cleanup();
  }
});

test('a shorter proof previews unused dependencies without revoking them', async () => {
  const projectId = 'project-ref3b-diff';
  const env = await refinementWorkspace(projectId, [
    { key: 'A', statement: 'Base lemma A: $x^2 \\ge 0$.', external_refs: [{ citation: 'Ref-Base-1' }] },
    { key: 'B', preds: ['A'], statement: 'Heavy technical lemma B.', external_refs: [{ citation: 'Ref-Heavy-2' }] },
    { key: 'C', preds: ['B'], statement: 'Intermediate lemma C.' },
    { key: 'R_old', preds: ['C'], statement: 'Target Theorem: $\\theta$-graph rigidity holds.' },
  ]);

  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot, callCore } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.R_old],
      targetStatement: 'Target Theorem: $\\theta$-graph rigidity holds.',
      title: 'Theta Rigidity',
      setCanonical: true,
    });
    assert.equal(v1.proofManifest.factCount, 4);

    // Seed shorter direct proof: A -> D_new -> R_new (eliminates B and C, replaces R_old with R_new)
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'D_new', preds: ['A'], statement: 'Direct geometric lemma D (stronger).' },
      { key: 'R_new', preds: ['D_new'], statement: 'Target Theorem: $\\theta$-graph rigidity holds.' },
    ], ids);

    const { branch } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'Direct geometric route',
      objective: 'Bypass B and C with D_new',
    });
    const { task } = await proofRefinement.createTask({
      projectId,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Bypass heavy B and C',
      scope: { forbidFactIds: [ids.B], preserveFactIds: [ids.A] },
    });
    await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.D_new });
    await proofRefinement.recordBranchFact({ projectId, branchId: branch.branchId, taskId: task.taskId, factId: extra.R_new });

    const review = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: branch.branchId,
      taskId: task.taskId,
      candidateRootFactIds: [extra.R_new],
      replacementMap: [
        { oldFactId: ids.C, newFactId: extra.D_new, relation: 'stronger', note: 'Strictly stronger direct bound' },
        { oldFactId: ids.R_old, newFactId: extra.R_new, relation: 'exact', downstreamRebuiltFactIds: [extra.R_new] },
      ],
      commentary: 'Eliminates spectral lemma B and heavy external citation Ref-Heavy-2.',
    });

    const { prunePreview, diff } = review;
    // Natural prune set P = Cl_{V0}(R0) \ Cl_{V1}(R1) = {B, C, R_old}
    assert.deepEqual(new Set(prunePreview.prunedFactIds), new Set([ids.B, ids.C, ids.R_old]));
    assert.equal(prunePreview.prunedCount, 3);
    assert.equal(prunePreview.preservedInHistory, true);
    assert.equal(prunePreview.isRevocation, false);

    // Metrics check (strictly structured, no auto single score!)
    assert.equal(diff.metrics.baseFactCount, 4);
    assert.equal(diff.metrics.candidateFactCount, 3);
    assert.equal(diff.metrics.factDelta, -1);
    assert.equal(diff.metrics.baseMaxDepth, 3);
    assert.equal(diff.metrics.candidateMaxDepth, 2);
    assert.equal(diff.metrics.depthDelta, -1);
    assert.equal(diff.metrics.baseExternalRefCount, 2);
    assert.equal(diff.metrics.candidateExternalRefCount, 1);
    assert.equal(diff.metrics.externalRefDelta, -1);
    assert.equal(Object.hasOwn(diff.metrics, 'autoScore'), false);
    assert.equal(Object.hasOwn(diff, 'score'), false);

    // All 9 structural categories present
    for (const key of ['added', 'removed', 'replaced', 'retained', 'rewired', 'strengthened', 'weakened', 'newAssumptions']) {
      assert.ok(Array.isArray(diff.structural[key]), `Missing structural diff category: ${key}`);
    }
    assert.ok(diff.structural.externalDependencies && Array.isArray(diff.structural.externalDependencies.removed));
    assert.deepEqual(new Set(diff.structural.added.map((x) => x.factId)), new Set([extra.D_new, extra.R_new]));
    assert.deepEqual(new Set(diff.structural.removed.map((x) => x.factId)), new Set([ids.B, ids.C, ids.R_old]));
    assert.deepEqual(diff.structural.retained.map((x) => x.factId), [ids.A]);
    assert.equal(diff.structural.replaced.length, 2);
    assert.equal(diff.structural.strengthened.length, 1);
    assert.equal(diff.structural.externalDependencies.removed.length, 1);

    // Separate Main qualitative commentary
    assert.equal(diff.commentary, 'Eliminates spectral lemma B and heavy external citation Ref-Heavy-2.');

    // Graph overlay roles & M1: ALL real Core dependency edges preserved with non-empty source/target/from/to (zero undefined!)
    const roleById = new Map(diff.graphOverlay.nodes.map((n) => [n.factId, n.diffRole]));
    assert.equal(roleById.get(ids.A), 'retained');
    assert.equal(roleById.get(ids.B), 'pruned');
    assert.equal(roleById.get(ids.C), 'pruned');
    assert.equal(roleById.get(ids.R_old), 'pruned');
    assert.equal(roleById.get(extra.D_new), 'replaced');
    assert.equal(roleById.get(extra.R_new), 'replaced');

    // Base has 3 edges (A->B, B->C, C->R_old -> all pruned), candidate has 2 edges (A->D_new, D_new->R_new -> both added), plus 2 replacement edges = 7 total edges
    assert.equal(diff.graphOverlay.edges.length, 7);
    for (const e of diff.graphOverlay.edges) {
      assert.equal(typeof e.source, 'string');
      assert.equal(typeof e.target, 'string');
      assert.equal(typeof e.from, 'string');
      assert.equal(typeof e.to, 'string');
      assert.ok(e.source.length === 16 && e.target.length === 16);
    }
    const edgeRoles = diff.graphOverlay.edges.reduce((acc, e) => { acc[e.diffRole] = (acc[e.diffRole] || 0) + 1; return acc; }, {});
    assert.equal(edgeRoles.pruned, 3);
    assert.equal(edgeRoles.added, 2);
    assert.equal(edgeRoles.replacement, 2);

    // Verify exited old facts & historical v1.0 Artifact are 100% untouched & still valid
    const oldFactB = await callCore(projectId, 'fact_get', { fact_id: ids.B });
    assert.equal(oldFactB.fact?.id ?? oldFactB.fact_id ?? oldFactB.id, ids.B);
    const histV1 = await proofArtifacts.get({ projectId, artifactId: v1.artifactId });
    assert.equal(histV1.artifact.currentValidity.status, 'valid');
  } finally {
    await env.cleanup();
  }
});

test('retries find a saved branch and task even if the index update was interrupted', async t => {
  const projectId = 'project-recovery';
  const targetStatement = 'A bound on a compact set.';
  const env = await refinementWorkspace(projectId, [
    { key: 'H', statement: 'Auxiliary lemma.' }, { key: 'T', statement: targetStatement, preds: ['H'] },
  ]);
  t.after(() => env.cleanup());
  const { dataDir, ids, proofArtifacts, proofRefinement } = env;
  const { artifact } = await proofArtifacts.extract({
    projectId, rootFactIds: [ids.T], artifactKind: 'independent_result', targetStatement,
  });
  const dir = path.join(dataDir, 'proof-refinement', projectId);
  async function retry(create, folder) {
    const rename = fs.rename;
    const hook = t.mock.method(fs, 'rename', async (from, to) => {
      if (to === path.join(dir, 'index.json')) throw Object.assign(new Error('interrupted index write'), { code: 'EIO' });
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try { await assert.rejects(create(), /interrupted index write/); }
    finally { hook.mock.restore(); syncBuiltinESMExports(); }
    const [file] = await fs.readdir(path.join(dir, folder));
    const result = await create();
    assert.deepEqual(await fs.readdir(path.join(dir, folder)), [file]);
    return result;
  }

  const { branch } = await retry(() => proofRefinement.createBranch({
    projectId, baseArtifactId: artifact.artifactId, name: 'Direct proof', objective: 'Avoid H', idempotencyKey: 'branch',
  }), 'branches');
  assert.deepEqual((await proofRefinement.listBranches({ projectId })).branches.map(b => b.branchId), [branch.branchId]);
  const { task } = await retry(() => proofRefinement.createTask({
    projectId, branchId: branch.branchId, type: 'bypass', objective: 'Eliminate H',
    scope: { forbidFactIds: [ids.H] }, idempotencyKey: 'task',
  }), 'tasks');
  assert.deepEqual((await proofRefinement.listTasks({ projectId })).tasks.map(x => x.taskId), [task.taskId]);

  // A damaged scope must not silently permit the excluded lemma.
  await proofRefinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'running' });
  const file = path.join(dir, 'tasks', task.taskId + '.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  saved.scope.forbidFactIds = ids.H;
  await fs.writeFile(file, JSON.stringify(saved));
  await assert.rejects(proofRefinement.prepareCandidateReview({
    projectId, branchId: branch.branchId, taskId: task.taskId, candidateRootFactIds: [ids.T],
  }), { code: 'REFINEMENT_INVALID_RECORD' });
});
