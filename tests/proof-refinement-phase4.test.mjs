import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { registerPaperDashboardRoutes, PAPERS_ROUTE_PREFIX } from '../packages/hana-math/paper-studio/paper-dashboard-routes.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

function requestStamp() {
  return Object.freeze({
    appId: 'hana-math',
    agentId: null,
    document: null,
    principal: Object.freeze({
      appId: 'hana-math',
      kind: 'app',
      credentialKind: 'app_surface_session',
      connectionKind: 'local',
      credentialId: 'surface-session-p4',
    }),
  });
}

function createMiniApp() {
  const routes = [];
  const app = { get: (p, h) => routes.push({ routePath: p, handler: h }) };
  async function getJson(urlPath) {
    const match = routes.find((r) => {
      const rx = new RegExp(`^${r.routePath.replace(/:([A-Za-z0-9_]+)/g, '([^/]+)')}$`);
      return rx.test(urlPath.split('?')[0]);
    });
    if (!match) throw new Error(`No route matched ${urlPath}`);
    const paramNames = [...match.routePath.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
    const rx = new RegExp(`^${match.routePath.replace(/:([A-Za-z0-9_]+)/g, '([^/]+)')}$`);
    const vals = rx.exec(urlPath.split('?')[0]).slice(1);
    const params = Object.fromEntries(paramNames.map((k, i) => [k, vals[i]]));
    const raw = new Request(`http://127.0.0.1${urlPath}`, { method: 'GET' });
    const ctx = {
      req: { raw, param: (k) => params[k] },
      get: (k) => (k === 'appRequestContext' ? requestStamp() : undefined),
    };
    const res = await match.handler(ctx);
    return { status: res.status, body: await res.json() };
  }
  return { app, getJson };
}

async function setupPhase4Env(projectId, specs, { state = 'completed', completionFactKeys = [] } = {}) {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-p4-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  const ids = seedFacts(sharedRoot, projectId, specs);
  const callCore = proofCoreCaller(dataDir, 'control-p4', 'phase4-test');
  const completionFactIds = completionFactKeys.map((k) => ids[k]);
  const resolveProjectState = async () => ({
    state,
    completionFactIds,
    title: 'Phase 4 Synthetic Geometry',
    problem: 'Prove rigidity cleanly.',
  });

  const factLocks = new Map();
  const withFactMutationLock = (pid, fn) => {
    const prev = factLocks.get(pid) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    factLocks.set(pid, tail);
    return run;
  };

  let paperService = null;
  const proofArtifacts = createProofArtifactService({ dataDir, callCore, withFactMutationLock, resolveProjectState });
  const proofRefinement = createProofRefinementService({
    dataDir,
    proofArtifacts,
    callCore,
    withFactMutationLock,
    resolveProjectState,
    onFactsRevoked: async ({ projectId: pid, revokedFactIds, reason }) => {
      if (paperService) {
        return paperService.scanRevocationImpact({ projectId: pid, revokedFactIds, reason });
      }
      return null;
    },
  });

  const fakeReadQuery = {
    projectDocs: async ({ projectId: pid }) => ({
      projectId: pid,
      goalState: state,
      completionFactIds,
      problem: 'Prove rigidity cleanly.',
      researchNarrative: 'Synthetic narrative.',
    }),
    glossary: async () => ({ glossary: { '\\Sigma': 'Compact surface' } }),
    subprojectProvenance: async () => null,
    factGet: async ({ projectId: pid, factId }) => {
      const res = await callCore(pid, 'fact_get', { fact_id: factId });
      const factObj = res.fact || res;
      return {
        fact: {
          fact_id: factObj.id || factObj.fact_id || factId,
          predecessors: factObj.predecessors || [],
          markdown: factObj.markdown || `---\nfact_id: ${factId}\n---\n## Statement\n${factObj.statement || ''}\n\n## Proof\n${factObj.proof || ''}\n`,
        },
      };
    },
    scope: () => fakeReadQuery,
  };

  paperService = createPaperService({ dataDir }, {
    readQuery: fakeReadQuery,
    proofArtifacts,
    proofRefinement,
    createEditorSession: null,
    sendEditorMessage: null,
  });

  return {
    dataDir,
    sharedRoot,
    ids,
    callCore,
    proofArtifacts,
    proofRefinement,
    paperService,
    cleanup: () => fs.rm(rawTmp, { recursive: true, force: true }),
  };
}

test('Phase 4A & 4B: Pinned Proof Artifact binding (immutable pin + optional upgrade prompt + legacy compat) & Editor Refinement Proposal closed loop', async () => {
  const projectId = 'project-p4-ab';
  const env = await setupPhase4Env(projectId, [
    { key: 'A', statement: 'Base convex hull lemma $A$.', glossary: { '\\Gamma': 'Boundary curve' } },
    { key: 'B_heavy', preds: ['A'], statement: 'Heavy spectral lemma $B$.' },
    { key: 'R_old', preds: ['B_heavy'], statement: 'Theorem: $\\theta$-graph rigidity holds.' },
    { key: 'S_ind', preds: ['A'], statement: 'Independent corollary $S$.' },
  ], { state: 'paused' });

  try {
    const { ids, proofArtifacts, proofRefinement, paperService, sharedRoot } = env;

    // Extract two independent Proof Artifacts from the SAME project
    const { artifact: artV1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.R_old],
      targetStatement: 'Theorem: $\\theta$-graph rigidity holds.',
      title: 'Theta Rigidity',
      setCanonical: true,
    });
    const { artifact: artCor } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.S_ind],
      targetStatement: 'Independent corollary $S$.',
      title: 'Corollary S',
      setCanonical: false,
    });

    // Reject mismatched artifactContentHash on paper creation
    await assert.rejects(
      () => paperService.create({
        title: 'Bad Hash Paper',
        sources: [{ projectId, artifactId: artV1.artifactId, artifactContentHash: '0'.repeat(64) }],
        autoDraft: false,
      }),
      (err) => err?.code === 'PAPER_ARTIFACT_HASH_MISMATCH',
    );

    // 1. Create a paper pinned to BOTH artifacts from the same project!
    const pinnedPaper = await paperService.create({
      title: 'Theta Rigidity and Corollary Paper',
      sources: [
        { projectId, artifactId: artV1.artifactId, artifactContentHash: artV1.contentHash },
        { projectId, artifactId: artCor.artifactId },
      ],
      autoDraft: false,
    });
    assert.equal(pinnedPaper.ok, true);
    assert.equal(pinnedPaper.sources.length, 2);
    assert.equal(pinnedPaper.sources[0].artifactId, artV1.artifactId);
    assert.equal(pinnedPaper.sources[0].artifactContentHash, artV1.contentHash);
    assert.equal(pinnedPaper.sources[1].artifactId, artCor.artifactId);
    assert.equal(pinnedPaper.sources[1].artifactContentHash, artCor.contentHash);

    // 2. Also create a legacy raw projectId paper (backward compatibility)
    const legacyPaper = await paperService.create({
      title: 'Legacy Project Bound Paper',
      sources: [{ projectId, headlineFactIds: [ids.R_old] }],
      autoDraft: false,
    });
    assert.equal(legacyPaper.ok, true);
    assert.equal(legacyPaper.sources[0].artifactId, undefined);

    // 3. Phase 4B: Bind Paper Editor & Paper Writer sessions to test Editor-only proposal creation & substantive boundary
    const editorCtx = { sessionPath: '/tmp/paper-editor-p4' };
    const writerCtx = { sessionPath: '/tmp/paper-writer-p4' };
    paperService.bindings.register({
      sessionPath: editorCtx.sessionPath,
      paperId: pinnedPaper.paperId,
      roleId: 'paper-editor',
      activeVersion: 'v1',
    });
    paperService.bindings.register({
      sessionPath: writerCtx.sessionPath,
      paperId: pinnedPaper.paperId,
      roleId: 'paper-writer',
      activeVersion: 'v1',
    });

    // Writer is forbidden from calling paper_dispatch(propose_refinement)
    await assert.rejects(
      () => paperService.toolHandlers.paper_dispatch({
        action: 'propose_refinement',
        sourceProjectId: projectId,
        targetFactIds: [ids.R_old],
        motivation: 'Bypass B',
        candidateArgument: 'Direct bound',
      }, writerCtx),
      (err) => err?.code === 'PAPER_TOOL_FORBIDDEN',
    );

    // Non-substantive editorial change (prose_only / notation_only) MUST be rejected -> stays in Editor!
    await assert.rejects(
      () => paperService.toolHandlers.paper_dispatch({
        action: 'propose_refinement',
        sourceProjectId: projectId,
        sourceArtifactId: artV1.artifactId,
        changeCategory: 'prose_only',
        targetFactIds: [ids.R_old],
        motivation: 'Improve English readability in Section 3',
        candidateArgument: 'Rephrase paragraph 2',
      }, editorCtx),
      (err) => err?.code === 'PAPER_PROPOSAL_NOT_SUBSTANTIVE',
    );

    // Editor creates a substantive Refinement Proposal (eliminate heavy lemma B_heavy)
    const propRes = await paperService.toolHandlers.paper_dispatch({
      action: 'propose_refinement',
      sourceProjectId: projectId,
      sourceArtifactId: artV1.artifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [ids.R_old],
      motivation: 'Spectral lemma B_heavy is unnecessary for Theorem 1; direct geometric convexity closes it cleanly.',
      candidateArgument: 'Apply boundary convexity directly from A to obtain R_new without spectral eigenvalues.',
      affectedSections: ['sections/rigidity.tex'],
      suggestedScope: {
        taskType: 'bypass',
        forbidFactIds: [ids.B_heavy],
        preserveFactIds: [ids.A],
        preferredMethods: ['pure-geometry'],
      },
    }, editorCtx);
    assert.equal(propRes.ok, true);
    assert.equal(propRes.proposal.status, 'pending_authorization');
    assert.equal(propRes.proposal.sourceArtifactId, artV1.artifactId);

    // Editor proposal alone MUST NOT create any branch on the source project
    const branchesBeforeAuth = await proofRefinement.listBranches({ projectId });
    assert.equal(branchesBeforeAuth.branches.length, 0);

    // Authorization requires explicit authorized: true
    await assert.rejects(
      () => paperService.invoke({
        action: 'authorize_proposal',
        paperId: pinnedPaper.paperId,
        proposalId: propRes.proposal.proposalId,
        authorized: false,
      }),
      (err) => err?.code === 'PAPER_PROPOSAL_AUTHORIZATION_REQUIRED',
    );

    // User authorizes proposal -> spawns formal Refinement Branch + Task on source project!
    const authRes = await paperService.invoke({
      action: 'authorize_proposal',
      paperId: pinnedPaper.paperId,
      proposalId: propRes.proposal.proposalId,
      authorized: true,
    });
    assert.equal(authRes.ok, true);
    assert.equal(authRes.proposal.status, 'authorized');
    assert.equal(authRes.proposal.refinementLink.authorizedBy, 'operator:unknown');
    assert.equal(authRes.branch.createdBy, 'operator:unknown');
    assert.equal(authRes.task.createdBy, 'operator:unknown');
    assert.equal(authRes.proposal.refinementLink.branchId, authRes.branch.branchId);
    assert.equal(authRes.proposal.refinementLink.taskId, authRes.task.taskId);

    // Source project completes the refinement & publishes v1.1 (bypassing B_heavy!)
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'R_new', preds: ['A'], statement: 'Theorem: $\\theta$-graph rigidity holds.' },
    ], ids);
    await proofRefinement.transitionTask({ projectId, taskId: authRes.task.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: authRes.branch.branchId, taskId: authRes.task.taskId, factId: extra.R_new });
    const prep = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: authRes.branch.branchId,
      taskId: authRes.task.taskId,
      candidateRootFactIds: [extra.R_new],
      replacementMap: [{ oldFactId: ids.R_old, newFactId: extra.R_new, relation: 'exact' }],
      commentary: 'Eliminated B_heavy via pure geometry per Paper Proposal.',
    });
    const merged = await proofRefinement.applyUserDecision({
      projectId,
      taskId: authRes.task.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: prep.reviewId,
      expectedReviewDigest: prep.reviewDigest,
      promoteCanonical: true,
    });
    assert.equal(merged.artifact.displayVersion, 'v1.1');

    // CRITICAL 4A INVARIANT: existing paper MUST remain strictly pinned to artV1 (zero silent mutation!),
    // while paper_status AND Dashboard route surface an OPTIONAL upgrade prompt + Diff summary!
    const statusAfterMerge = await paperService.status({ paperId: pinnedPaper.paperId });
    assert.equal(statusAfterMerge.sources[0].artifactId, artV1.artifactId, 'Existing paper must stay pinned to v1.0');
    assert.equal(statusAfterMerge.sources[0].artifactContentHash, artV1.contentHash, 'Pinned contentHash must not silently change');

    const bindingV1 = statusAfterMerge.artifactBindings.find((b) => b.artifactId === artV1.artifactId);
    assert.ok(bindingV1);
    assert.equal(bindingV1.upgradeAvailable, true);
    assert.equal(bindingV1.latestArtifact.artifactId, merged.artifact.artifactId);
    assert.equal(bindingV1.latestArtifact.displayVersion, 'v1.1');
    assert.equal(bindingV1.diffSummary.factCountDelta, -1); // 3 facts -> 2 facts
    assert.equal(bindingV1.diffSummary.removedCount, 2); // B_heavy + R_old exited
    assert.equal(bindingV1.diffSummary.addedCount, 1); // R_new added

    // Verify Dashboard GET /papers/api/status/:paperId exposes the exact upgrade prompt & proposals!
    const { app, getJson } = createMiniApp();
    registerPaperDashboardRoutes(app, paperService);
    const dashStatus = await getJson(`${PAPERS_ROUTE_PREFIX}/status/${pinnedPaper.paperId}`);
    assert.equal(dashStatus.status, 200);
    assert.equal(dashStatus.body.artifactBindings[0].upgradeAvailable, true);
    assert.equal(dashStatus.body.refinementProposals.length, 1);

    // Also test reject_proposal
    const prop2 = await paperService.toolHandlers.paper_dispatch({
      action: 'propose_refinement',
      sourceProjectId: projectId,
      sourceArtifactId: artCor.artifactId,
      changeCategory: 'substantive_math',
      targetFactIds: [ids.S_ind],
      motivation: 'Explore weaker assumption on S',
      candidateArgument: 'Drop compactness hypothesis',
    }, editorCtx);
    const rej = await paperService.invoke({
      action: 'reject_proposal',
      paperId: pinnedPaper.paperId,
      proposalId: prop2.proposal.proposalId,
      reason: 'Keep compactness assumption for V1 submission.',
    });
    assert.equal(rej.proposal.status, 'rejected');
  } finally {
    await env.cleanup();
  }
});

test('Phase 4C: Cross-version revocation broadcast (Artifacts + Branches + Pinned/Legacy Papers) & offline standalone Discovery Review (merged, saved_alternative, abandoned)', async () => {
  const projectId = 'project-p4-c';
  const env = await setupPhase4Env(projectId, [
    { key: 'A', statement: 'Foundational lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Heavy intermediate lemma B.' },
    { key: 'R_old', preds: ['B'], statement: 'Main theorem R.' },
  ], { state: 'paused' });

  try {
    const { ids, proofArtifacts, proofRefinement, paperService, sharedRoot } = env;

    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      artifactKind: 'independent_result',
      rootFactIds: [ids.R_old],
      targetStatement: 'Main theorem R.',
      title: 'Main Theorem R',
      setCanonical: true,
    });
    const extra = seedFacts(sharedRoot, projectId, [
      { key: 'D_alt', preds: ['A'], statement: 'Stronger geometric lemma D.' },
      { key: 'R_alt', preds: ['D_alt'], statement: 'Main theorem R.', proof: 'Alternative geometric proof.' },
      { key: 'R_merged', preds: ['A'], statement: 'Main theorem R.', proof: 'Direct merged proof.' },
      { key: 'D_abandoned', preds: ['A'], statement: 'Partial insight from abandoned branch.' },
    ], ids);

    // --- Part 1: Offline standalone Discovery Review (NO external discovery system!) ---
    // 1a. Save Alternative -> Discovery Review records hasUnmergedAlternative: true
    const { branch: brAlt } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'Geometric alternative branch',
      objective: 'Find geometric alternative proof',
    });
    const { task: tAlt } = await proofRefinement.createTask({
      projectId,
      branchId: brAlt.branchId,
      type: 'rebuild',
      objective: 'Build alternative geometric route',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tAlt.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: brAlt.branchId, taskId: tAlt.taskId, factId: extra.D_alt });
    await proofRefinement.recordBranchFact({ projectId, branchId: brAlt.branchId, taskId: tAlt.taskId, factId: extra.R_alt });
    const prepAlt = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: brAlt.branchId,
      taskId: tAlt.taskId,
      candidateRootFactIds: [extra.R_alt],
      replacementMap: [
        { oldFactId: ids.B, newFactId: extra.D_alt, relation: 'stronger', note: 'Generalizes to arbitrary genus' },
        { oldFactId: ids.R_old, newFactId: extra.R_alt, relation: 'exact' },
      ],
      commentary: 'Beautiful alternative geometric construction worth archiving.',
    });
    const savedAlt = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tAlt.taskId,
      decision: 'save_alternative',
      confirmed: true,
      expectedReviewId: prepAlt.reviewId,
      expectedReviewDigest: prepAlt.reviewDigest,
    });
    assert.ok(savedAlt.discoveryReview);
    assert.equal(savedAlt.discoveryReview.decision, 'saved_alternative');
    assert.equal(savedAlt.discoveryReview.alternativeMethods.hasUnmergedAlternative, true);
    assert.equal(savedAlt.discoveryReview.alternativeMethods.publishedArtifactId, savedAlt.artifact.artifactId);
    assert.equal(savedAlt.discoveryReview.strengthenedResults.length, 1);

    // 1b. Merge & Promote -> Discovery Review records exited old facts (Prune) + newly created facts
    const { branch: brMerge } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'Direct merge branch',
      objective: 'Bypass B directly',
    });
    const { task: tMerge } = await proofRefinement.createTask({
      projectId,
      branchId: brMerge.branchId,
      type: 'bypass',
      objective: 'Bypass B',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tMerge.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: brMerge.branchId, taskId: tMerge.taskId, factId: extra.R_merged });
    const prepMerge = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: brMerge.branchId,
      taskId: tMerge.taskId,
      candidateRootFactIds: [extra.R_merged],
      replacementMap: [{ oldFactId: ids.R_old, newFactId: extra.R_merged, relation: 'exact' }],
      commentary: 'Clean direct proof eliminating B.',
    });
    const mergedRes = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tMerge.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: prepMerge.reviewId,
      expectedReviewDigest: prepMerge.reviewDigest,
      promoteCanonical: true,
    });
    assert.ok(mergedRes.discoveryReview);
    assert.equal(mergedRes.discoveryReview.decision, 'merged');
    assert.deepEqual(new Set(mergedRes.discoveryReview.exitedResults.map((x) => x.factId)), new Set([ids.B, ids.R_old]));
    assert.deepEqual(mergedRes.discoveryReview.newlyCreatedResults.map((x) => x.factId), [extra.R_merged]);

    // 1c. Abandoned branch with partial verified fact -> Discovery Review still preserves the partial insight!
    const { branch: brAb } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: mergedRes.artifact.artifactId,
      name: 'Exploratory abandoned branch',
      objective: 'Try speculative approach',
    });
    const { task: tAb } = await proofRefinement.createTask({
      projectId,
      branchId: brAb.branchId,
      type: 'replace',
      objective: 'Test speculative lemma',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tAb.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: brAb.branchId, taskId: tAb.taskId, factId: extra.D_abandoned });
    const abRes = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tAb.taskId,
      decision: 'abandon',
      reason: 'Did not shorten main proof, but D_abandoned is interesting.',
    });
    assert.ok(abRes.discoveryReview);
    assert.equal(abRes.discoveryReview.decision, 'abandoned');
    assert.equal(abRes.discoveryReview.alternativeMethods.hasUnmergedAlternative, true);
    assert.ok(abRes.discoveryReview.newlyCreatedResults.some((x) => x.factId === extra.D_abandoned));

    // Verify list / get / markExported loose-coupling interface
    const pendingList = await proofRefinement.listDiscoveryReviews({ projectId, pendingOnly: true });
    assert.equal(pendingList.count, 3);
    const exported = await proofRefinement.markDiscoveryReviewExported({
      projectId,
      reviewId: savedAlt.discoveryReview.reviewId,
      externalSystem: 'math-career-system',
      externalRef: 'career-hor-001',
    });
    assert.equal(exported.review.exportStatus.exported, true);
    const pendingAfter = await proofRefinement.listDiscoveryReviews({ projectId, pendingOnly: true });
    assert.equal(pendingAfter.count, 2);

    // --- Part 2: Cross-version revocation broadcast across Artifacts + Branches + Papers ---
    const pinnedPaper = await paperService.create({
      title: 'Paper pinned to v1.1',
      sources: [{ projectId, artifactId: mergedRes.artifact.artifactId }],
      autoDraft: false,
    });
    const legacyPaper = await paperService.create({
      title: 'Legacy paper referencing R_old',
      sources: [{ projectId, headlineFactIds: [ids.R_old] }],
      autoDraft: false,
    });
    const { branch: brOpenSibling } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: mergedRes.artifact.artifactId,
      name: 'Open sibling branch',
      objective: 'Should freeze when A is revoked',
    });

    // Trigger confirmed_error revocation of foundational fact A (cascades to all dependents!)
    await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: brOpenSibling.branchId,
      factIds: [ids.A],
      reason: 'Fatal counterexample found in foundational lemma A',
    });
    const revRes = await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: brOpenSibling.branchId,
      outcome: 'confirmed_error',
      confirmRevoke: true,
      reason: 'Confirmed fatal flaw in A',
    });
    assert.ok(revRes.revokedFactIds.includes(ids.A));
    assert.ok(revRes.affectedArtifacts.length >= 3, 'All historical, canonical, and alternative artifacts depending on A must turn invalid');
    assert.ok(revRes.downstreamBroadcast?.affectedPapers?.length === 2, 'Both pinned paper and legacy paper must receive revocation broadcast');

    // Verify historical v1.0 & canonical v1.1 keep immutable validationSnapshot + contentHash while live currentValidity is invalid!
    const histV1 = await proofArtifacts.get({ projectId, artifactId: v1.artifactId });
    assert.equal(histV1.artifact.validationSnapshot.status, 'verified');
    assert.equal(histV1.artifact.contentHash, v1.contentHash);
    assert.equal(histV1.artifact.currentValidity.status, 'invalid');

    // Verify BOTH papers received persistent non-destructive revocation alerts AND verifyHeadlineFacts flags invalid!
    const pinnedStatus = await paperService.status({ paperId: pinnedPaper.paperId });
    assert.equal(pinnedStatus.revocationAlerts.length, 1);
    assert.equal(pinnedStatus.artifactBindings[0].currentValidity.status, 'invalid');
    const pinnedHeadlineCheck = await paperService.sourceReader.verifyHeadlineFacts(pinnedStatus.sources);
    assert.equal(pinnedHeadlineCheck.valid, false);
    assert.equal(pinnedHeadlineCheck.invalid[0].code, 'PAPER_PINNED_ARTIFACT_INVALID');

    const legacyStatus = await paperService.status({ paperId: legacyPaper.paperId });
    assert.equal(legacyStatus.revocationAlerts.length, 1);
    const legacyHeadlineCheck = await paperService.sourceReader.verifyHeadlineFacts(legacyStatus.sources);
    assert.equal(legacyHeadlineCheck.valid, false);

    // Also verify markRevokedFactsImpact directly (the path invoked by Main's fact_revoke broadcast in project-service.mjs)
    const impactRes = await proofRefinement.markRevokedFactsImpact({
      projectId,
      revokedFactIds: [ids.A],
      reason: 'External Main fact_revoke broadcast test',
      actor: 'main',
    });
    assert.ok(impactRes.affectedBranches.length >= 1);
    const overviewAfter = await proofRefinement.getProjectRefinementOverview({ projectId });
    assert.equal(overviewAfter.discoveryReviews.length, 3);
  } finally {
    await env.cleanup();
  }
});

async function createPhase4Env(projectId) {
  const env = await setupPhase4Env(projectId, [
    { key: 'A', statement: 'Foundational Geometric Axiom A.' },
    { key: 'B', preds: ['A'], statement: 'Intermediate Lemma B.' },
    { key: 'C', preds: ['B'], statement: 'Technical Lemma C.' },
    { key: 'R_old', preds: ['C'], statement: 'Main theorem (old route).' },
    { key: 'X_alt', preds: ['A'], statement: 'Independent auxiliary Lemma X_alt.' },
  ], { state: 'completed', completionFactKeys: ['R_old'] });
  return { ...env, projectId };
}

test('Phase 4 Audit B1: Pinned Proof Artifact rejects out-of-closure and nonexistent headlineFactIds at create and verifyHeadlineFacts', async () => {
  const env = await createPhase4Env('project-p4-b1');
  try {
    const { projectId, ids, proofArtifacts, paperService } = env;
    const { artifact: artA } = await proofArtifacts.extract({
      projectId,
      rootFactIds: [ids.R_old],
      artifactKind: 'independent_result',
      targetStatement: 'Main theorem (old route).',
      title: 'Pinned Route A',
    });

    // 1) Same-project fact NOT in artA closure (ids.X_alt) must be rejected at create
    await assert.rejects(
      () => paperService.create({
        title: 'Bad Headline Same Project',
        sources: [{ projectId, artifactId: artA.artifactId, headlineFactIds: [ids.X_alt] }],
        autoDraft: false,
      }),
      (err) => err.code === 'PAPER_HEADLINE_OUT_OF_ARTIFACT',
    );

    // 2) Completely nonexistent 16-hex factId must be rejected at create
    const fakeFactId = 'deadbeefcafebabe';
    await assert.rejects(
      () => paperService.create({
        title: 'Bad Headline Nonexistent',
        sources: [{ projectId, artifactId: artA.artifactId, headlineFactIds: [fakeFactId] }],
        autoDraft: false,
      }),
      (err) => err.code === 'PAPER_HEADLINE_OUT_OF_ARTIFACT',
    );

    // 3) Zero papers persisted on disk from rejected creates
    const listed = await paperService.list({});
    assert.equal(listed.papers.length, 0);

    // 4) Direct verifyHeadlineFacts check also rejects out-of-closure & nonexistent headlines on a valid pinned Artifact
    const checkSameProj = await paperService.sourceReader.verifyHeadlineFacts([
      { projectId, artifactId: artA.artifactId, artifactContentHash: artA.contentHash, headlineFactIds: [ids.X_alt] },
    ]);
    assert.equal(checkSameProj.valid, false);
    assert.equal(checkSameProj.invalid[0].code, 'PAPER_HEADLINE_OUT_OF_ARTIFACT');

    const checkFake = await paperService.sourceReader.verifyHeadlineFacts([
      { projectId, artifactId: artA.artifactId, artifactContentHash: artA.contentHash, headlineFactIds: [fakeFactId] },
    ]);
    assert.equal(checkFake.valid, false);
    assert.equal(checkFake.invalid[0].code, 'PAPER_HEADLINE_OUT_OF_ARTIFACT');

    // 5) Genuine root fact inside artA passes both create & verifyHeadlineFacts
    const okPaper = await paperService.create({
      title: 'Valid Pinned Headline',
      sources: [{ projectId, artifactId: artA.artifactId, headlineFactIds: [ids.R_old] }],
      autoDraft: false,
    });
    const checkOk = await paperService.sourceReader.verifyHeadlineFacts(okPaper.sources);
    assert.equal(checkOk.valid, true);
  } finally {
    await env.cleanup();
  }
});

test('Phase 4 Audit B2: confirmed_error on Proof A never terminates unrelated pending_review branch Z', async () => {
  const env = await createPhase4Env('project-p4-b2');
  try {
    const { projectId, sharedRoot, ids, proofArtifacts, proofRefinement } = env;
    // Seed completely disjoint Proof Z (Z0 -> Z1) sharing zero facts with Proof A (A -> B -> C -> R_old)
    const zIds = seedFacts(sharedRoot, projectId, [
      { key: 'Z0', statement: 'Independent Base Z0.' },
      { key: 'Z1', preds: ['Z0'], statement: 'Independent Theorem Z1.' },
    ], ids);

    const { artifact: artA } = await proofArtifacts.extract({
      projectId,
      rootFactIds: [ids.R_old],
      artifactKind: 'independent_result',
      targetStatement: 'Proof A theorem.',
      title: 'Proof A',
    });
    const { artifact: artZ } = await proofArtifacts.extract({
      projectId,
      rootFactIds: [zIds.Z1],
      artifactKind: 'independent_result',
      targetStatement: 'Proof Z theorem.',
      title: 'Proof Z',
    });

    const { branch: brA } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: artA.artifactId,
      name: 'Branch A',
      objective: 'Refine A',
    });
    const { branch: brZ } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: artZ.artifactId,
      name: 'Branch Z',
      objective: 'Refine Z',
    });

    // Freeze BOTH A and Z into pending_review independently
    await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: brA.branchId,
      factIds: [ids.A],
      reason: 'Suspected flaw in A',
    });
    await proofRefinement.reportOriginalProofError({
      projectId,
      branchId: brZ.branchId,
      factIds: [zIds.Z0],
      reason: 'Suspected flaw in Z0',
    });

    // Confirm error on A -> revokes A only!
    const revA = await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: brA.branchId,
      outcome: 'confirmed_error',
      confirmRevoke: true,
      reason: 'Confirmed flaw in A',
    });
    assert.ok(revA.revokedFactIds.includes(ids.A));

    // Verify A is revoked while Z stays pending_review and artZ stays valid!
    const loadedA = await proofRefinement.getBranch({ projectId, branchId: brA.branchId });
    const loadedZ = await proofRefinement.getBranch({ projectId, branchId: brZ.branchId });
    assert.equal(loadedA.branch.errorFreeze.status, 'revoked');
    assert.equal(loadedZ.branch.errorFreeze.status, 'pending_review');
    assert.equal(loadedZ.branch.errorFreeze.frozen, true);
    const liveArtZ = await proofArtifacts.get({ projectId, artifactId: artZ.artifactId, refreshValidity: true });
    assert.equal(liveArtZ.artifact.currentValidity.status, 'valid');

    // Z must cleanly resolve no_error without HTTP 409 REFINEMENT_NOT_FROZEN!
    const clearZ = await proofRefinement.resolveOriginalProofError({
      projectId,
      branchId: brZ.branchId,
      outcome: 'no_error',
      reason: 'Z0 verified sound',
    });
    assert.equal(clearZ.outcome, 'no_error');
    assert.equal(clearZ.errorFreeze.status, 'cleared');
    assert.equal(clearZ.errorFreeze.frozen, false);
  } finally {
    await env.cleanup();
  }
});

test('Phase 4 Audit B3 & M1: Proposal concurrency serialization (no lost writes / mutually exclusive decisions) & failed authorize rolls back empty branch', async () => {
  const env = await createPhase4Env('project-p4-b3m1');
  try {
    const { projectId, ids, proofArtifacts, proofRefinement, paperService } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      rootFactIds: [ids.R_old],
      artifactKind: 'independent_result',
      targetStatement: 'Main theorem (old route).',
      title: 'Pinned v1.0',
      setCanonical: true,
    });

    // Register real tools on mock SDK
    const tools = new Map();
    const mockSdk = {
      tools: {
        register: async (def) => {
          tools.set(def.name, def);
          return { disposeAsync: async () => tools.delete(def.name) };
        },
      },
    };
    const disposeTools = await paperService.registerTools(mockSdk);

    const creator = { callToken: 'create-token', sessionPath: '/fixture/create.jsonl' };
    const other = { callToken: 'other-token', sessionPath: '/fixture/other.jsonl' };
    const label = ctx => 'operator:session-' + createHash('sha256').update(ctx.sessionPath).digest('hex').slice(0, 24);
    const createdPaper = await paperService.create({
      title: 'Concurrency Test Paper',
      sources: [{ projectId, artifactId: v1.artifactId }],
      autoDraft: false,
    }, creator);
    const paperId = createdPaper.paperId;
    const meta = await paperService.store.readPaperMeta(paperId);
    assert.deepEqual(meta.creator, { label: label(creator) });
    const editorCtx = { sessionPath: '/tmp/b3-editor.jsonl', sessionId: 'sess-b3-ed' };
    paperService.bindings.register({ sessionPath: editorCtx.sessionPath, paperId, roleId: 'paper-editor', activeVersion: 'v1' });

    const paperDispatchTool = tools.get('paper_dispatch');
    const mathPaperTool = tools.get('math_paper');

    // 1) B3: 3 concurrent Editor proposals must all persist (0 lost writes)
    const propCalls = await Promise.all([1, 2, 3].map((n) => paperDispatchTool.execute({
      action: 'propose_refinement',
      sourceProjectId: projectId,
      sourceArtifactId: v1.artifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [ids.R_old],
      motivation: `Concurrent proposal #${n}`,
      candidateArgument: `Alternative geometric argument #${n}`,
      suggestedScope: { taskType: 'bypass', forbidFactIds: [ids.B] },
    }, editorCtx)));
    for (const res of propCalls) {
      assert.equal(res.isError, undefined, JSON.stringify(res.details));
      assert.equal(res.details.ok, true);
    }
    const listAfter3 = await paperService.listProposals({ paperId });
    assert.equal(listAfter3.count, 3, 'All 3 concurrent proposals must be saved without lost updates');
    const [p1, p2, p3] = listAfter3.proposals;

    // 2) B3: Same proposal authorized twice concurrently -> exactly 1 succeeds (1 branch + 1 task), 1 rejected PAPER_PROPOSAL_NOT_PENDING
    const [auth1, auth2] = await Promise.all([
      mathPaperTool.execute({ action: 'authorize_proposal', paperId, proposalId: p1.proposalId, authorized: true, context: creator }, other),
      mathPaperTool.execute({ action: 'authorize_proposal', paperId, proposalId: p1.proposalId, authorized: true, context: other }),
    ]);
    const authSuccesses = [auth1, auth2].filter((r) => !r.isError);
    const authFailures = [auth1, auth2].filter((r) => r.isError);
    assert.equal(authSuccesses.length, 1);
    assert.equal(authFailures.length, 1);
    assert.equal(authFailures[0].details.error.code, 'PAPER_PROPOSAL_NOT_PENDING');
    const { proposal, branch, task } = authSuccesses[0].details;
    assert.equal(proposal.refinementLink.authorizedBy, label(other));
    assert.equal(branch.createdBy, label(other));
    assert.equal(task.createdBy, label(other));
    assert.equal((await proofRefinement.listBranches({ projectId })).branches.length, 1);
    assert.equal((await proofRefinement.listTasks({ projectId })).tasks.length, 1);

    // 3) B3: Same proposal authorized and rejected concurrently -> strictly mutually exclusive
    const [raceAuth, raceRej] = await Promise.all([
      mathPaperTool.execute({ action: 'authorize_proposal', paperId, proposalId: p2.proposalId, authorized: true }),
      mathPaperTool.execute({ action: 'reject_proposal', paperId, proposalId: p2.proposalId, reason: 'Concurrent reject' }),
    ]);
    const raceSuccesses = [raceAuth, raceRej].filter((r) => !r.isError);
    const raceFailures = [raceAuth, raceRej].filter((r) => r.isError);
    assert.equal(raceSuccesses.length, 1);
    assert.equal(raceFailures.length, 1);
    assert.equal(raceFailures[0].details.error.code, 'PAPER_PROPOSAL_NOT_PENDING');

    // 4) M1: Authorize failure (createTask rejects scope conflict forbid+preserve) rolls back empty branch (0 orphan branches!)
    const branchesBeforeM1 = (await proofRefinement.listBranches({ projectId })).branches.length;
    const conflictPropRes = await paperDispatchTool.execute({
      action: 'propose_refinement',
      sourceProjectId: projectId,
      sourceArtifactId: v1.artifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [ids.R_old],
      motivation: 'Conflicting scope proposal',
      candidateArgument: 'Both forbid and preserve B',
      suggestedScope: { taskType: 'bypass', forbidFactIds: [ids.B], preserveFactIds: [ids.B] },
    }, editorCtx);
    assert.equal(conflictPropRes.details.ok, true);
    const badPropId = conflictPropRes.details.proposal.proposalId;

    for (let attempt = 0; attempt < 2; attempt++) {
      const failAuth = await mathPaperTool.execute({
        action: 'authorize_proposal',
        paperId,
        proposalId: badPropId,
        authorized: true,
      });
      assert.equal(failAuth.isError, true);
      assert.equal(failAuth.details.error.code, 'REFINEMENT_SCOPE_CONFLICT');
    }
    const branchesAfterM1 = (await proofRefinement.listBranches({ projectId })).branches.length;
    assert.equal(branchesAfterM1, branchesBeforeM1, 'Failed authorize_proposal must roll back freshly created empty branch');
    // Proposal stays pending_authorization after rollback
    const pBadCheck = (await paperService.listProposals({ paperId })).proposals.find((x) => x.proposalId === badPropId);
    assert.equal(pBadCheck.status, 'pending_authorization');
    // Unused p3 still pending
    const p3Check = (await paperService.listProposals({ paperId })).proposals.find((x) => x.proposalId === p3.proposalId);
    assert.equal(p3Check.status, 'pending_authorization');
    const rejected = await mathPaperTool.execute({ action: 'reject_proposal', paperId, proposalId: p3.proposalId, context: other });
    assert.equal(rejected.details.proposal.rejectedBy, label(other));
    assert.doesNotMatch(rejected.details.proposal.rejectionReason, /user/i);
    const saved = await paperService.store.readProposals(paperId);
    assert.equal(saved.find(p => p.proposalId === p1.proposalId).refinementLink.authorizedBy, label(other));
    assert.doesNotMatch(JSON.stringify(saved), /other-token|other\.jsonl/);

    await disposeTools();
  } finally {
    await env.cleanup();
  }
});

async function proposalLaunch(t, { localOnly = false, privatePool = false } = {}) {
  const directorAccess = privatePool ? { withStaffingDirector(_ctx, run) { return run({ agentId: 'director', revision: 1 }, async () => true); } } : undefined;
  const f = await fixture(t, {
    deferHistoricalWork: true,
    ...(privatePool ? { privatePool: true, recoveryIdle: true, directorAccess } : {}),
    createCore: () => ({
      call: ({ projectId }, operation, args) => callCore(projectId, operation, args),
      async dispose() { return { confirmed: true }; },
    }),
  });
  const callCore = proofCoreCaller(f.dataDir, 'control-p4', 'phase4-test');
  let irisProfile = null;
  if (privatePool) {
    const pool = createPrivatePool(f.sdk);
    irisProfile = await pool.saveProfile({
      expectedRevision: 0,
      changes: { romanName: 'Iris', displayName: '不公开', model: { provider: 'fixture-provider', id: 'fixture-model' }, cost: 1 },
    }, { actor: 'operator', guard() {} });
  }
  const { projectId } = await f.create({
    problem: 'A synthetic proof', startGoal: false,
    ...(privatePool ? { researchers: ['Iris'], capacity: 4 } : {}),
  });
  const statement = 'Synthetic inequality.';
  const { root } = seedFacts(path.join(f.dataDir, 'context', 'projects', projectId, 'shared'), projectId, [{ key: 'root', statement }]);
  const { artifact } = await f.service.proofArtifacts.extract({
    projectId, rootFactIds: [root], artifactKind: 'independent_result', targetStatement: statement, title: 'Synthetic baseline',
  });
  const paperId = 'paper-retry';
  const store = { ...createPaperStore({ sdk: f.sdk }) };
  await store.writePaperMeta(paperId, {
    schemaVersion: 1, paperId, title: 'Synthetic paper', status: 'ready', currentVersion: 'v1',
    sources: [{ projectId, artifactId: artifact.artifactId, headlineFactIds: [root], label: 'main' }],
  });
  function open() {
    const papers = createPaperService(f.sdk, {
      paperStore: store, createCore: f.behavior.createCore, proofArtifacts: f.service.proofArtifacts, proofRefinement: f.service.proofRefinement,
      startRefinementFromProposal: localOnly ? null : input => f.service.startRefinementFromProposal(input),
    });
    t.after(() => papers.dispose());
    return papers;
  }
  let papers = open();
  const { proposal } = await papers.proposeRefinement(paperId, {
    sourceProjectId: projectId, targetFactIds: [root], motivation: 'Shorten proof.', candidateArgument: 'Apply convexity.',
  });
  const args = { paperId, proposalId: proposal.proposalId };
  return {
    f, store, projectId, root, callCore, irisProfile,
    first: () => papers.authorizeProposal({ ...args, authorized: true, branchName: 'Pinned name' }, origin),
    async retryTool() {
      const tools = new Map();
      t.after(await papers.registerTools({ tools: { async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } } }));
      return tools.get('math_paper').execute({ action: 'authorize_proposal', ...args });
    },
    retry: overrides => papers.authorizeProposal({ ...args, ...overrides }),
    saved: async () => (await store.readProposals(paperId))[0],
    async restart() { await f.service.dispose(); await f.open(); papers = open(); },
    async single(link) {
      const { branches } = await f.service.proofRefinement.listBranches({ projectId });
      const { tasks } = await f.service.proofRefinement.listTasks({ projectId });
      assert.deepEqual(branches.map(b => b.branchId), [link.branchId]);
      assert.deepEqual(tasks.map(t => t.taskId), [link.taskId]);
    },
  };
}

test('Proposal launch: lost branch checkpoint pins the decision, not a second branch or an invalid baseline', async t => {
  const x = await proposalLaunch(t);
  const { saveProposals } = x.store;
  x.store.saveProposals = async (id, proposals) => {
    if (proposals[0].refinementLink?.branchId) throw new Error('lost branch checkpoint');
    return saveProposals(id, proposals);
  };
  await assert.rejects(x.first(), /lost branch checkpoint/);
  x.store.saveProposals = saveProposals;
  const { branches } = await x.f.service.proofRefinement.listBranches({ projectId: x.projectId });
  assert.equal(branches.length, 1);
  assert.equal((await x.saved()).status, 'authorized');
  await x.restart();
  x.f.behavior.createError = true;
  await assert.rejects(x.retry(), { code: 'HOST_CREATE_UNKNOWN' });
  const { refinementLink } = await x.saved();
  assert.equal(refinementLink.branchId, branches[0].branchId);
  x.f.behavior.createError = false;
  await x.callCore(x.projectId, 'fact_revoke', { fact_id: x.root, reason: 'Synthetic flaw' });
  await assert.rejects(x.retry(), { code: 'REFINEMENT_BASELINE_INVALID' });
  await x.single(refinementLink);
  assert.equal(x.f.calls.sends.length, 0);
});

test('Proposal launch: lost task checkpoint replays the original local branch and task, not a second pair', async t => {
  const x = await proposalLaunch(t, { localOnly: true });
  const { saveProposals } = x.store;
  let lost;
  x.store.saveProposals = async (id, proposals) => {
    if (proposals[0].refinementLink?.taskId) {
      lost = proposals[0].refinementLink;
      throw new Error('lost task checkpoint');
    }
    return saveProposals(id, proposals);
  };
  await assert.rejects(x.first(), /lost task checkpoint/);
  x.store.saveProposals = saveProposals;
  await x.restart();
  const result = await x.first();
  await x.single(lost);
  assert.equal(result.task.taskId, lost.taskId);
  assert.equal(result.proposal.refinementLink.launchStatus, 'task_created');
});

test('Proposal launch: failed Refiner creation leaves an authorized task; restart reuses it without reauthorization', async t => {
  const x = await proposalLaunch(t);
  await assert.rejects(x.retry(), { code: 'PAPER_PROPOSAL_AUTHORIZATION_REQUIRED' });
  x.f.behavior.createError = true;
  await assert.rejects(x.first(), { code: 'HOST_CREATE_UNKNOWN' });
  const saved = await x.saved();
  assert.equal(saved.status, 'authorized');
  const link = saved.refinementLink;
  assert.equal(link.launchStatus, 'task_created');
  await x.single(link);
  x.f.behavior.createError = false;
  await x.restart();
  await assert.rejects(x.retry({ branchName: 'Other name' }), { code: 'IDEMPOTENCY_KEY_CONFLICT' });
  await assert.rejects(x.retry({ baseArtifactId: 'pa-0123456789ab' }), { code: 'IDEMPOTENCY_KEY_CONFLICT' });
  const { details: result } = await x.retryTool();
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.proposal.refinementLink.launchStatus, 'started');
  assert.equal(result.proposal.refinementLink.authorizedAt, link.authorizedAt);
  assert.equal(result.proposal.refinementLink.authorizedBy, link.authorizedBy);
  assert.match(link.authorizedBy, /^operator:session-/);
  assert.equal(result.branch.createdBy, link.authorizedBy);
  assert.equal(result.task.createdBy, link.authorizedBy);
  assert.equal(result.branch.name, 'Pinned name');
  assert.equal(x.f.calls.sends.length, 1);
  await x.single(link);
});

test('Proposal launch: lost session receipt and lost final paper checkpoint never create or wake twice', async t => {
  const x = await proposalLaunch(t);
  const { sessions } = x.f.sdk;
  const create = sessions.create;
  sessions.create = async input => { await create(input); throw new Error('lost create receipt'); };
  await assert.rejects(x.first(), /lost create receipt/);
  sessions.create = create;
  const { saveProposals } = x.store;
  x.store.saveProposals = async (id, proposals) => {
    if (proposals[0].refinementLink?.launchStatus === 'started') throw new Error('paper checkpoint unavailable');
    return saveProposals(id, proposals);
  };
  await assert.rejects(x.retry(), /paper checkpoint unavailable/);
  const link = (await x.saved()).refinementLink;
  assert.equal(link.launchStatus, 'session_bound');
  assert.ok(link.refinerSessionId);
  x.store.saveProposals = saveProposals;
  await x.restart();
  const result = await x.retry({ authorized: true });
  assert.equal(result.proposal.refinementLink.launchStatus, 'started');
  const resumed = (await x.saved()).refinementLink;
  assert.equal(resumed.refinerSessionId, link.refinerSessionId);
  assert.equal(resumed.refinerSessionPath, link.refinerSessionPath);
  assert.equal(x.f.calls.sends[0].sessionId, link.refinerSessionId);
  assert.doesNotMatch(JSON.stringify(result), /refinerSession|leadSession/);
  assert.equal(x.f.calls.sessions.filter(s => s.agentId === 'saved-refiner').length, 1);
  assert.equal(x.f.calls.sends.length, 1);
  await x.single(link);
});

test('Proposal launch: v2 crash recovery after session_bound redacts person-* workerIds on returned task', async t => {
  const x = await proposalLaunch(t, { privatePool: true });
  const { saveProposals } = x.store;
  x.store.saveProposals = async (id, proposals) => {
    if (proposals[0].refinementLink?.launchStatus === 'started') throw new Error('paper checkpoint unavailable');
    return saveProposals(id, proposals);
  };
  await assert.rejects(x.first(), /paper checkpoint unavailable/);
  const link = (await x.saved()).refinementLink;
  assert.equal(link.launchStatus, 'session_bound');
  x.store.saveProposals = saveProposals;

  const taskPath = path.join(x.f.dataDir, 'proof-refinement', x.projectId, 'tasks', `${link.taskId}.json`);
  const taskRecord = JSON.parse(await fs.readFile(taskPath, 'utf8'));
  const pid = x.irisProfile.profileId;
  taskRecord.activeWorkerRuns = [{ workerId: pid, runId: 'run-v2-1' }];
  taskRecord.activeWorkerRun = { workerId: pid, runId: 'run-v2-1' };
  taskRecord.lastWorkerHandoff = { workerId: pid, runId: 'run-v2-0', summary: 'handoff' };
  taskRecord.lastWorkerExit = { workerId: pid, runId: 'run-v2-0', state: 'completed' };
  await fs.writeFile(taskPath, JSON.stringify(taskRecord, null, 2) + '\n');

  const branchPath = path.join(x.f.dataDir, 'proof-refinement', x.projectId, 'branches', `${link.branchId}.json`);
  const branchRecord = JSON.parse(await fs.readFile(branchPath, 'utf8'));
  branchRecord.newFactRecords = [{ factId: '0123456789abcdef', author: pid, recordedAt: '2026-12-18T00:00:00Z' }];
  branchRecord.importedFactRecords = [{ factId: 'fedcba9876543210', author: pid, importedAt: '2026-12-18T00:00:00Z' }];
  await fs.writeFile(branchPath, JSON.stringify(branchRecord, null, 2) + '\n');

  await x.restart();
  const result = await x.retry({ authorized: true });
  assert.equal(result.ok, true);
  assert.equal(result.proposal.refinementLink.launchStatus, 'started');
  assert.doesNotMatch(JSON.stringify(result), /person-|workerId|refinerSession|leadSession/);
  assert.equal(result.task.activeWorkerRuns[0].researcher, 'Iris');
  assert.equal(result.task.activeWorkerRun.researcher, 'Iris');
  assert.equal(result.task.lastWorkerHandoff.researcher, 'Iris');
  assert.equal(result.task.lastWorkerExit.researcher, 'Iris');
  assert.equal(result.branch.newFactRecords[0].author, 'Iris');
  assert.equal(result.branch.importedFactRecords[0].author, 'Iris');
});

test('Proposal launch: an explicit rejection allows a retry on the same bound task without a second decision', async t => {
  const x = await proposalLaunch(t);
  const send = x.f.sdk.sessions.send;
  x.f.sdk.sessions.send = async input => ({ ...await send(input), accepted: false });
  await assert.rejects(x.first(), { code: 'REFINEMENT_KICKOFF_REJECTED' });
  const { refinementLink: link } = await x.saved();
  assert.equal(link.launchStatus, 'session_bound');
  x.f.sdk.sessions.send = send;
  await x.restart();
  const result = await x.retryTool();
  assert.equal(result.details.proposal.refinementLink.launchStatus, 'started');
  assert.deepEqual(x.f.calls.sends.map(s => s.sessionId), [link.refinerSessionId, link.refinerSessionId]);
  await x.single(link);
});

test('Proposal launch: an unconfirmed kickoff is neither success nor permission to resend after restart', async t => {
  const x = await proposalLaunch(t);
  x.f.behavior.sendError = true;
  await assert.rejects(x.first(), { code: 'REFINEMENT_KICKOFF_UNCONFIRMED' });
  const saved = await x.saved();
  assert.equal(saved.status, 'authorized');
  assert.equal(saved.refinementLink.launchStatus, 'kickoff_unconfirmed');
  assert.equal(saved.refinementLink.refinerSessionId, x.f.calls.sends[0].sessionId);
  x.f.behavior.sendError = false;
  await x.restart();
  await assert.rejects(x.retry(), { code: 'REFINEMENT_KICKOFF_UNCONFIRMED' });
  assert.equal(x.f.calls.sessions.filter(s => s.agentId === 'saved-refiner').length, 1);
  assert.equal(x.f.calls.sends.length, 1);
  await x.single(saved.refinementLink);
});

test('Proposal launch: losing even the unconfirmed checkpoint does not permit a second send', async t => {
  const x = await proposalLaunch(t);
  const { saveProposals } = x.store;
  x.store.saveProposals = async (id, proposals) => {
    if (proposals[0].refinementLink?.launchStatus === 'kickoff_unconfirmed') throw new Error('lost warning');
    return saveProposals(id, proposals);
  };
  x.f.behavior.sendError = true;
  await assert.rejects(x.first(), /lost warning/);
  x.store.saveProposals = saveProposals;
  x.f.behavior.sendError = false;
  await x.restart();
  const { details } = await x.retryTool();
  assert.equal(details.error.code, 'REFINEMENT_KICKOFF_UNCONFIRMED');
  assert.equal(details.error.category, 'recoverable_state');
  assert.equal(x.f.calls.sends.length, 1);
  assert.equal((await x.saved()).refinementLink.launchStatus, 'kickoff_unconfirmed');
});

test('Proposal launch: an accepted receipt for another session cannot confirm kickoff', async t => {
  const x = await proposalLaunch(t);
  x.f.sdk.sessions.send = async () => ({ accepted: true, sessionPath: '/fixture/unrelated.jsonl' });
  await assert.rejects(x.first(), { code: 'REFINEMENT_KICKOFF_UNCONFIRMED' });
  assert.equal((await x.saved()).refinementLink.launchStatus, 'kickoff_unconfirmed');
});

test('Phase 4 Audit M2, M3, M4, M5: No terminal bypass, Discovery Review separates imported vs newly created, Paper Strict Schemas & strict runtime validation', async () => {
  const env = await createPhase4Env('project-p4-m2345');
  try {
    const { projectId, sharedRoot, ids, proofArtifacts, proofRefinement, paperService } = env;
    const { artifact: v1 } = await proofArtifacts.extract({
      projectId,
      rootFactIds: [ids.R_old],
      artifactKind: 'independent_result',
      targetStatement: 'Main theorem (old route).',
      title: 'Baseline v1.0',
      setCanonical: true,
    });

    // --- M2: Direct transitionTask('saved_alternative') blocked; direct transitionTask('abandoned') persists Discovery Review ---
    const { branch: brM2 } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'M2 Terminal Guard Branch',
      objective: 'Verify no bypass',
    });
    const { task: tM2 } = await proofRefinement.createTask({
      projectId,
      branchId: brM2.branchId,
      type: 'replace',
      objective: 'Test M2',
    });
    const m2Extra = seedFacts(sharedRoot, projectId, [
      { key: 'N_m2', preds: ['A'], statement: 'Speculative M2 Lemma.' },
    ], ids);
    await proofRefinement.transitionTask({ projectId, taskId: tM2.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: brM2.branchId, taskId: tM2.taskId, factId: m2Extra.N_m2 });
    await proofRefinement.transitionTask({ projectId, taskId: tM2.taskId, toStatus: 'validating' });
    await proofRefinement.transitionTask({ projectId, taskId: tM2.taskId, toStatus: 'review_ready' });

    await assert.rejects(
      () => proofRefinement.transitionTask({ projectId, taskId: tM2.taskId, toStatus: 'saved_alternative' }),
      (err) => err.code === 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL',
    );
    await assert.rejects(
      () => proofRefinement.transitionTask({ projectId, taskId: tM2.taskId, toStatus: 'merged' }),
      (err) => err.code === 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL',
    );
    const directAbandon = await proofRefinement.transitionTask({
      projectId,
      taskId: tM2.taskId,
      toStatus: 'abandoned',
      reason: 'Abandoned via direct transitionTask',
    });
    assert.equal(directAbandon.task.status, 'abandoned');
    assert.ok(directAbandon.discoveryReview, 'Direct transitionTask("abandoned") must persist a Discovery Review');
    assert.equal(directAbandon.discoveryReview.decision, 'abandoned');
    assert.equal(directAbandon.discoveryReview.newlyCreatedResults.length, 1);
    assert.equal(directAbandon.discoveryReview.newlyCreatedResults[0].factId, m2Extra.N_m2);

    // --- M3: Discovery Review strictly separates imported existing project facts from newly created branch facts ---
    const { branch: brM3 } = await proofRefinement.createBranch({
      projectId,
      baseArtifactId: v1.artifactId,
      name: 'M3 Imported vs New Branch',
      objective: 'Use pre-existing X_alt + 1 new theorem fact R_using_imported',
    });
    await proofRefinement.importProjectFacts({
      projectId,
      branchId: brM3.branchId,
      factIds: [ids.X_alt],
    });
    const m3New = seedFacts(sharedRoot, projectId, [
      { key: 'R_imp', preds: ['A', 'X_alt'], statement: 'Main theorem proved using imported X_alt.' },
    ], ids);
    const { task: tM3 } = await proofRefinement.createTask({
      projectId,
      branchId: brM3.branchId,
      type: 'bypass',
      objective: 'Bypass B and C via imported X_alt',
    });
    await proofRefinement.transitionTask({ projectId, taskId: tM3.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: brM3.branchId, taskId: tM3.taskId, factId: m3New.R_imp });
    const revM3 = await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: brM3.branchId,
      taskId: tM3.taskId,
      candidateRootFactIds: [m3New.R_imp],
      replacementMap: [{ oldFactId: ids.R_old, newFactId: m3New.R_imp, relation: 'exact' }],
    });
    const mergedM3 = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tM3.taskId,
      decision: 'merge_promote',
      confirmed: true,
      expectedReviewId: revM3.reviewId,
      expectedReviewDigest: revM3.reviewDigest,
    });
    assert.equal(mergedM3.discoveryReview.newlyCreatedResults.length, 1, 'Only genuinely new branch fact R_imp belongs in newlyCreatedResults');
    assert.equal(mergedM3.discoveryReview.newlyCreatedResults[0].factId, m3New.R_imp);
    assert.equal(mergedM3.discoveryReview.importedExistingResults.length, 1, 'Pre-existing imported fact X_alt must be classified under importedExistingResults');
    assert.equal(mergedM3.discoveryReview.importedExistingResults[0].factId, ids.X_alt);

    // --- M4: All 9 Paper tools satisfy recursive OpenAI/GPT Strict Schema rules ---
    const tools = new Map();
    const mockSdk = {
      tools: {
        register: async (def) => {
          tools.set(def.name, def);
          return { disposeAsync: async () => tools.delete(def.name) };
        },
      },
    };
    const disposeTools = await paperService.registerTools(mockSdk);
    assert.equal(tools.size, 13, 'Expected math_paper and all role-specific paper tools');

    function assertStrictSchemaRecursive(node, pathLabel) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node.anyOf)) {
        for (let i = 0; i < node.anyOf.length; i++) {
          assertStrictSchemaRecursive(node.anyOf[i], `${pathLabel}.anyOf[${i}]`);
        }
        return;
      }
      if (node.type === 'array') {
        assertStrictSchemaRecursive(node.items, `${pathLabel}[]`);
        return;
      }
      if (node.type === 'object') {
        assert.equal(node.additionalProperties, false, `${pathLabel} must set additionalProperties: false`);
        assert.ok(node.properties && typeof node.properties === 'object', `${pathLabel} must declare properties`);
        assert.ok(Array.isArray(node.required), `${pathLabel} must declare required[]`);
        assert.deepEqual(
          [...node.required].sort(),
          Object.keys(node.properties).sort(),
          `${pathLabel} must list every property key in required[] for OpenAI strict mode`,
        );
        for (const [k, propSpec] of Object.entries(node.properties)) {
          assertStrictSchemaRecursive(propSpec, `${pathLabel}.${k}`);
        }
      }
    }

    for (const [toolName, def] of tools.entries()) {
      assertStrictSchemaRecursive(def.parameters, toolName);
    }

    // --- M5: Strict runtime argument validation (0 side effects on bad inputs, strict-mode nulls accepted) ---
    const mathPaperTool = tools.get('math_paper');
    const paperDispatchTool = tools.get('paper_dispatch');
    const paperCompileTool = tools.get('paper_compile');
    const paperFileTool = tools.get('paper_file');

    // Strict-mode provider sending all unused optional fields as null succeeds cleanly
    const allNullMathPaper = Object.fromEntries(Object.keys(mathPaperTool.parameters.properties).map((k) => [k, null]));
    const nullListRes = await mathPaperTool.execute({ ...allNullMathPaper, action: 'list' });
    assert.equal(nullListRes.isError, undefined, JSON.stringify(nullListRes.details));
    assert.equal(nullListRes.details.ok, true);

    // Create a paper & pending proposal for M5 negative tests
    const paper = await paperService.create({
      title: 'M5 Validation Paper',
      sources: [{ projectId, artifactId: v1.artifactId }],
      autoDraft: false,
    });
    const editorCtx = { sessionPath: '/tmp/m5-editor.jsonl', sessionId: 'sess-m5-ed' };
    paperService.bindings.register({ sessionPath: editorCtx.sessionPath, paperId: paper.paperId, roleId: 'paper-editor', activeVersion: 'v1' });
    const propRes = await paperService.proposeRefinement(paper.paperId, {
      sourceProjectId: projectId,
      sourceArtifactId: v1.artifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [ids.R_old],
      motivation: 'Valid proposal for M5 test',
      candidateArgument: 'Clean proof',
    });
    const proposalId = propRes.proposal.proposalId;
    const branchesBefore = (await proofRefinement.listBranches({ projectId })).branches.length;

    const badCalls = [
      // Unknown / extra fields
      () => mathPaperTool.execute({ action: 'list', unknownExtra: true }),
      () => mathPaperTool.execute({ action: 'create', sources: [{ projectId, artifactId: v1.artifactId, extraNested: 1 }], autoDraft: false }),
      // Cross-action fields
      () => mathPaperTool.execute({ action: 'authorize_proposal', paperId: paper.paperId, proposalId, authorized: true, title: 'cross-action' }),
      () => mathPaperTool.execute({ action: 'reject_proposal', paperId: paper.paperId, proposalId, authorized: true }),
      // Wrong primitive / structured types (must NOT silently coerce or create side effects!)
      () => mathPaperTool.execute({ action: 'authorize_proposal', paperId: paper.paperId, proposalId, authorized: true, baseArtifactId: 12345 }),
      () => mathPaperTool.execute({ action: 'authorize_proposal', paperId: paper.paperId, proposalId, authorized: true, branchName: 999 }),
      () => mathPaperTool.execute({ action: 'authorize_proposal', paperId: paper.paperId, proposalId, authorized: true, branchName: {} }),
      () => mathPaperTool.execute({ action: 'reject_proposal', paperId: paper.paperId, proposalId, reason: 42 }),
      () => mathPaperTool.execute({ action: 'create', title: 123, sources: [{ projectId, artifactId: v1.artifactId }], autoDraft: false }),
      () => mathPaperTool.execute({ action: 'create', sources: [{ projectId, artifactId: v1.artifactId }], autoDraft: 'false' }),
      () => mathPaperTool.execute({ action: 'list', includeArchived: 'true' }),
      () => paperDispatchTool.execute({ action: 'propose_refinement', sourceProjectId: projectId, targetFactIds: ids.R_old, motivation: 'm', candidateArgument: 'c' }, editorCtx),
      () => paperDispatchTool.execute({ action: 'propose_refinement', sourceProjectId: projectId, targetFactIds: [ids.R_old], motivation: 'm', candidateArgument: 'c', suggestedScope: { taskType: 'bypass', extraScopeKey: 1 } }, editorCtx),
      () => paperDispatchTool.execute({ action: 'propose_refinement', sourceProjectId: projectId, targetFactIds: [ids.R_old], motivation: 'm', candidateArgument: 'c', role: 'writer' }, editorCtx),
      () => paperCompileTool.execute({ version: 1 }, editorCtx),
      () => paperFileTool.execute({ action: 'read', path: 'BRIEF.md', startLine: '1' }, editorCtx),
    ];

    for (let i = 0; i < badCalls.length; i++) {
      const res = await badCalls[i]();
      assert.equal(res.isError, true, `M5 bad call #${i} must be rejected`);
      assert.equal(res.details.error.code, 'PAPER_INVALID_INPUT', `M5 bad call #${i} must return PAPER_INVALID_INPUT, got ${JSON.stringify(res.details)}`);
    }

    // Confirm ZERO side effects occurred from any rejected call!
    assert.equal((await proofRefinement.listBranches({ projectId })).branches.length, branchesBefore);
    const propAfterM5 = (await paperService.listProposals({ paperId: paper.paperId })).proposals.find((p) => p.proposalId === proposalId);
    assert.equal(propAfterM5.status, 'pending_authorization');
    assert.equal((await paperService.list({})).papers.length, 1);

    // --- M5 Action-Whitelist Alignment (all 5 combinations x plain & strict-null forms = 10 cases) ---
    const paperSourceGraphTool = tools.get('paper_source_graph');
    const paperSourceMemoryTool = tools.get('paper_source_memory');
    const allNullGraph = Object.fromEntries(Object.keys(paperSourceGraphTool.parameters.properties).map((k) => [k, null]));
    const allNullMemory = Object.fromEntries(Object.keys(paperSourceMemoryTool.parameters.properties).map((k) => [k, null]));

    // Ensure fakeReadQuery supports factBatchGet / subgoals / gmRecent for live end-to-end tool calls
    const baseQuery = env.paperService.readQuery;
    const origBatchGet = baseQuery.factBatchGet;
    const origSubgoals = baseQuery.subgoals;
    const origGmRecent = baseQuery.gmRecent;
    let gmRecentCalls = 0;
    baseQuery.factBatchGet = async ({ projectId: pid, factIds, expandEncapsulated }) => ({
      projectId: pid,
      facts: factIds.map((fid) => ({ fact_id: fid })),
      expandEncapsulated,
    });
    baseQuery.subgoals = async ({ projectId: pid, status, subgoalId }) => ({
      projectId: pid,
      subgoals: [],
      status: status ?? null,
      subgoalId: subgoalId ?? null,
    });
    baseQuery.gmRecent = async ({ projectId: pid, subgoal }) => {
      gmRecentCalls += 1;
      return { projectId: pid, entries: [], subgoal: subgoal ?? null };
    };

    try {
      for (const pad of [{}, allNullGraph]) {
        // 1) paper_source_graph.get + expandEncapsulated: true -> ALLOWED
        const resGet = await paperSourceGraphTool.execute(
          { ...pad, action: 'get', projectId, factId: ids.R_old, expandEncapsulated: true },
          editorCtx,
        );
        assert.equal(resGet.isError, undefined, `paper_source_graph.get(expandEncapsulated:true) must succeed: ${JSON.stringify(resGet.details)}`);

        // 2) paper_source_graph.batch_get + expandEncapsulated: true -> ALLOWED
        const resBatch = await paperSourceGraphTool.execute(
          { ...pad, action: 'batch_get', projectId, factIds: [ids.R_old], expandEncapsulated: true },
          editorCtx,
        );
        assert.equal(resBatch.isError, undefined, `paper_source_graph.batch_get(expandEncapsulated:true) must succeed: ${JSON.stringify(resBatch.details)}`);
        assert.equal(resBatch.details.expandEncapsulated, true);

        // 3) paper_source_graph.skeleton + expandEncapsulated: true -> REJECTED
        const resSkel = await paperSourceGraphTool.execute(
          { ...pad, action: 'skeleton', expandEncapsulated: true },
          editorCtx,
        );
        assert.equal(resSkel.isError, true, 'paper_source_graph.skeleton(expandEncapsulated:true) must be rejected');
        assert.equal(resSkel.details.error.code, 'PAPER_INVALID_INPUT');
      }

      for (const pad of [{}, allNullMemory]) {
        // 4) paper_source_memory.subgoals + subgoalId -> ALLOWED
        const resSg = await paperSourceMemoryTool.execute(
          { ...pad, action: 'subgoals', projectId, subgoalId: 'sg-01' },
          editorCtx,
        );
        assert.equal(resSg.isError, undefined, `paper_source_memory.subgoals(subgoalId) must succeed: ${JSON.stringify(resSg.details)}`);
        assert.equal(resSg.details.subgoalId, 'sg-01');

        // 5) paper_source_memory.gm_recent + subgoalId -> REJECTED (zero backend query!)
        const beforeGm = gmRecentCalls;
        const resGmBad = await paperSourceMemoryTool.execute(
          { ...pad, action: 'gm_recent', projectId, subgoalId: 'sg-01' },
          editorCtx,
        );
        assert.equal(resGmBad.isError, true, 'paper_source_memory.gm_recent(subgoalId) must be rejected');
        assert.equal(resGmBad.details.error.code, 'PAPER_INVALID_INPUT');
        assert.equal(gmRecentCalls, beforeGm, 'Rejected gm_recent(subgoalId) must not invoke backend query');

        // Control: paper_source_memory.gm_recent + subgoal -> ALLOWED
        const resGmOk = await paperSourceMemoryTool.execute(
          { ...pad, action: 'gm_recent', projectId, subgoal: 'sg-01' },
          editorCtx,
        );
        assert.equal(resGmOk.isError, undefined, `paper_source_memory.gm_recent(subgoal) must succeed: ${JSON.stringify(resGmOk.details)}`);
        assert.equal(resGmOk.details.subgoal, 'sg-01');
      }
    } finally {
      baseQuery.factBatchGet = origBatchGet;
      baseQuery.subgoals = origSubgoals;
      baseQuery.gmRecent = origGmRecent;
    }

    await disposeTools();
  } finally {
    await env.cleanup();
  }
});
