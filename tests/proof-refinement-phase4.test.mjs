import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { registerPaperDashboardRoutes, PAPERS_ROUTE_PREFIX } from '../packages/hana-math/paper-studio/paper-dashboard-routes.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');

function runPythonCore(dataDir, request) {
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
        'runId': 'control-p4',
        'author': 'phase4-test',
        'role': 'main',
    },
})
sys.stdout.write(json.dumps(res, ensure_ascii=False))
`;
  const stdout = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ dataDir, ...request }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  if (parsed.ok === false) {
    const err = new Error(parsed.error?.message || parsed.error?.code || 'core_error');
    err.coreError = parsed.error;
    err.code = parsed.error?.code;
    throw err;
  }
  return parsed.result;
}

function seedFacts(sharedRoot, projectId, specs, existingIds = {}) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
ids = dict(req.get('existingIds', {}))
for item in req['specs']:
    preds = [ids.get(p, p) for p in item.get('preds', [])]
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
  const out = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, specs, existingIds }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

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
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  const ids = seedFacts(sharedRoot, projectId, specs);
  const callCore = async (pid, op, args) => runPythonCore(dataDir, { projectId: pid, operation: op, args });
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
