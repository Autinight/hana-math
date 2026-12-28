import test from 'node:test';
import { packagedProofCore } from './helpers/proof-runtime-fixture.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evaluateUpstreamSeedProvenance } from '../packages/hana-math/seed-provenance.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { buildProofArtifactZip } from '../packages/hana-math/proof-artifact-export.mjs';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { readProofZip, proofCore, submitProof, submitVerifiedFact } from './helpers/proof-core-fixture.mjs';
import { branchRefiner, forkMain, startGoal } from './helpers/objective-proof-project.mjs';

async function createPaperServiceForFixture(f, svc) {
  const readQuery = createProjectReadQuery({
    sdk: f.sdk,
    createCore: () => proofCore(f.dataDir),
  });
  return createPaperService(f.sdk, {
    readQuery,
    proofArtifacts: svc.proofArtifacts,
    proofRefinement: svc.proofRefinement,
    profiles: null,
  });
}

async function createFixtureWithRealCore(t, onSuccessionPhase) {
  const f = await fixture(t, {
    onSuccessionPhase,
    createCore: () => proofCore(f.dataDir),
  });
  return f;
}

async function setupSeededProject(f, svc, { objectiveFacts = false, title = 'Gen 1', problem = 'Prove Theorem C via A -> B -> C.' } = {}) {
  const created = await f.create({
    problem,
    title,
    operatorProfile: 'Synthetic researcher',
    startGoal: false,
  });
  const pid = created.projectId;
  // Historical artifacts use the shared Core format. Formal Main corrections need Objective proof identities.
  const objectiveId = objectiveFacts ? (await svc.invokeObjective('objective', {
    action: 'create', title, statement: problem,
  }, created.context)).objectiveId : undefined;
  const fidA = await submitVerifiedFact(f.dataDir, pid, {
    objectiveId,
    statement: 'Base Lemma A: For all real x >= 0, the test functional g(x) = x^2 is nonnegative.',
    proof: 'Because every real square x^2 satisfies x^2 >= 0 pointwise on [0, infinity), g(x) >= 0 holds universally.',
  });
  const fidB = await submitVerifiedFact(f.dataDir, pid, {
    objectiveId,
    statement: 'Intermediate Lemma B: Under Base Lemma A, the energy E(u) is strictly convex.',
    proof: 'By Base Lemma A, the second variation d^2 E(u)[v, v] = integral g(|nabla v|) dx is strictly positive for nonzero v.',
    predecessors: [fidA],
  });
  const fidC = await submitVerifiedFact(f.dataDir, pid, {
    objectiveId,
    statement: 'Main Result C: Strict convexity from Lemma B implies uniqueness of minimizers.',
    proof: 'Applying Intermediate Lemma B, if u1 and u2 both minimize E then their midpoint achieves strictly smaller energy unless u1 = u2.',
    predecessors: [fidB],
  });
  const extracted = await svc.proofArtifacts.extract({
    projectId: pid,
    rootFactIds: [fidC],
    artifactKind: 'independent_result',
    targetStatement: 'Main Result C: Strict convexity from Lemma B implies uniqueness of minimizers.',
    title: 'Uniqueness Theorem C',
    setCanonical: true,
    createdBy: 'creator',
  });
  return {
    projectId: pid,
    mainCtx: created.context,
    fidA,
    fidB,
    fidC,
    objectiveId,
    pinned: extracted.artifact.facts.find(fact => fact.factId === fidC),
    artifactId: extracted.artifact.artifactId,
    contentHash: extracted.artifact.contentHash,
  };
}

async function expectPruningReadOnly(svc, gen) {
  for (const args of [{ action: 'archive', reason: 'Archived generation' }, { action: 'restore' }]) {
    await assert.rejects(svc.invokeObjective('fact_prune', { ...args, factIds: [gen.evidenceId] }, gen.mainCtx),
      { code: 'PROJECT_SUPERSEDED_READONLY' }, args.action);
  }
}

test('a superseded generation stays readable and exportable but cannot resume or accept edits', async (t) => {
  let gen1, checkedAtCommit = false;
  const f = await createFixtureWithRealCore(t, async phase => {
    if (phase !== 'after_lineage_commit') return;
    await expectPruningReadOnly(svc, gen1);
    checkedAtCommit = true;
  });
  const svc = f.service;
  const paperSvc = await createPaperServiceForFixture(f, svc);
  try {
    gen1 = await setupSeededProject(f, svc, { title: 'Index-4 Rigidity Gen 1' });
    const { objectiveId } = await svc.invokeObjective('objective', {
      action: 'create', title: 'Convexity', statement: 'Check convexity independently.',
    }, gen1.mainCtx);
    gen1.evidenceId = await submitVerifiedFact(f.dataDir, gen1.projectId, {
      objectiveId, statement: 'The quadratic functional is convex.', proof: 'Its second variation is nonnegative.',
    });
    await svc.invokeObjective('project_notes', { action: 'write', content: 'Verified convexity.' }, gen1.mainCtx);

    // Create a Paper bound to Gen 1 BEFORE superseding, plus a pending Refinement Proposal targeting Gen 1
    const existingPaper = await paperSvc.create({
      title: 'Existing Paper on Gen 1 Artifact',
      sources: [{
        projectId: gen1.projectId,
        artifactId: gen1.artifactId,
        artifactContentHash: gen1.contentHash,
        headlineFactIds: [gen1.fidC],
      }],
      autoDraft: false,
      createEditor: false,
    }, origin);
    assert.equal(existingPaper.ok, true);

    const submittedProp = await paperSvc.proposeRefinement(existingPaper.paperId, {
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      targetFactIds: [gen1.fidB],
      motivation: 'Replace Lemma B with an elementary proof avoiding spectral bounds.',
      candidateArgument: 'Direct integration by parts establishes convexity cleanly without spectral machinery.',
      changeCategory: 'substantive_math',
      affectedSections: ['Section 2'],
    });
    assert.equal(submittedProp.ok, true);
    const proposalId = submittedProp.proposal.proposalId;

    const savePlan = { action: 'plan_save', projectId: gen1.projectId, baseArtifactId: gen1.artifactId,
      name: 'Direct proof', type: 'bypass', objective: 'Avoid the intermediate lemma' };
    const plan = await svc.refinement(savePlan, origin);
    await svc.setResearchMode({ projectId: gen1.projectId, researchMode: 'focused' }, origin);
    const forked = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      title: 'Index-4 Rigidity Gen 2',
      startGoal: false,
      idempotencyKey: 'p3a-supersede-1',
    }, origin);
    assert.equal(forked.mode, 'supersede_goal');
    assert.equal(forked.workspaceGeneration, 2);
    assert.equal((await svc.status(forked.projectId, origin)).researchMode, 'focused');
    assert.equal(checkedAtCommit, true);

    const artRead = await svc.proofArtifacts.get({ projectId: gen1.projectId, artifactId: gen1.artifactId });
    assert.equal(artRead.permissions.isSuperseded, true);
    assert.equal(artRead.permissions.canRefine, false);
    const expectSuperseded = (label, fn) => assert.rejects(fn, { code: 'PROJECT_SUPERSEDED_READONLY' }, label);
    await expectSuperseded('goal(resume)', () => svc.goal('resume', { projectId: gen1.projectId }, origin));
    const main = (tool, args) => svc.invokeObjective(tool, args, gen1.mainCtx);
    await expectSuperseded('complete', () => main('goal', { action: 'complete', factIds: [gen1.fidC] }));
    await expectSuperseded('team.assign', () => main('team', { action: 'assign', objectiveId, researchers: ['Iris'] }));
    await expectSuperseded('authorize', () => svc.privateProjectSettings('authorize', {
      projectId: gen1.projectId, researchers: [], capacity: 1, expectedRevision: 0,
    }, () => {}));
    await expectSuperseded('setResearchMode', () => svc.setResearchMode({ projectId: gen1.projectId, researchMode: 'default' }, origin));
    await expectSuperseded('attachReference', () => svc.attachReference({ projectId: gen1.projectId, referenceProjects: [{ projectId: forked.projectId }] }, origin));
    await expectSuperseded('finalize(write)', () => svc.finalize({ projectId: gen1.projectId, factIds: [gen1.fidC] }, origin));

    await expectPruningReadOnly(svc, gen1);
    await expectSuperseded('project_notes.write', () => main('project_notes', { action: 'write', content: 'Forbidden change' }));
    await expectSuperseded('objective.update', () => main('objective', { action: 'update', objectiveId, title: 'Changed' }));

    // A draft does not block succession or move to the new generation.
    const getPlan = { action: 'plan_get', projectId: gen1.projectId, planId: plan.planId };
    assert.deepEqual(await svc.refinement(getPlan, origin), plan);
    await expectSuperseded('plan_save', () => svc.refinement(savePlan, origin));
    await expectSuperseded('plan_start', () => svc.refinement({ ...getPlan, action: 'plan_start' }, origin));
    await assert.rejects(() => svc.refinement({ ...getPlan, projectId: forked.projectId }, origin), { code: 'REFINEMENT_PLAN_NOT_FOUND' });

    await expectSuperseded('proofRefinement.createBranch', () => svc.proofRefinement.createBranch({
      projectId: gen1.projectId,
      baseArtifactId: gen1.artifactId,
      name: 'Blocked direct branch',
      objective: 'Must fail',
    }));

    // Paper Refinement Proposal authorization targeting superseded project
    await expectSuperseded('paperSvc.authorizeProposal', () => paperSvc.authorizeProposal({
      paperId: existingPaper.paperId,
      proposalId,
      authorized: true,
    }));
    const propAfter = await paperSvc.listProposals({ paperId: existingPaper.paperId });
    assert.equal(propAfter.proposals[0].status, 'pending_authorization');

    // Local seed_invalidate on superseded project
    await expectSuperseded('invalidateProjectSeed', () => svc.invalidateProjectSeed({
      projectId: gen1.projectId,
      factId: gen1.fidB,
      reason: 'Superseded is read-only',
    }, origin));

    const st = await svc.lineageInfo(gen1.projectId, origin);
    assert.equal(st.lifecycle, 'superseded');
    const gSt = await svc.goal('status', { projectId: gen1.projectId }, origin);
    assert.deepEqual(await main('goal', { action: 'status' }), gSt);
    const factRead = await main('fact_get', { factId: gen1.evidenceId });
    assert.equal(factRead.factId, gen1.evidenceId);
    assert.equal((await main('project_notes', { action: 'read' })).content, 'Verified convexity.');
    const graph = await main('fact_graph', { action: 'map' });
    assert.deepEqual(new Set(graph.nodes.map(n => n.factId)), new Set([gen1.evidenceId]));
    const { objectives } = await main('objective', { action: 'list' });
    assert.equal(objectives.find(o => o.title === 'Convexity').objectiveId, objectiveId);

    const listedArts = await svc.proofArtifacts.list({ projectId: gen1.projectId, refreshValidity: true });
    assert.equal(listedArts.artifacts.length, 1);
    assert.equal(listedArts.artifacts[0].currentValidity.status, 'valid');
    const fetchedArt = await svc.proofArtifacts.get({ projectId: gen1.projectId, artifactId: gen1.artifactId, refreshValidity: true });
    const exported = buildProofArtifactZip(fetchedArt.artifact);
    assert.equal(fetchedArt.artifact.contentHash, gen1.contentHash);
    const files = readProofZip(exported.zipBytes, gen1.artifactId);
    const manifest = JSON.parse(files['MANIFEST.json']);
    assert.equal(manifest.projectId, gen1.projectId);
    assert.equal(manifest.contentHash, gen1.contentHash);
    assert.deepEqual(Object.keys(files).filter(name => name.startsWith('facts/')).sort(),
      [gen1.fidA, gen1.fidB, gen1.fidC].map(id => `facts/${id}.md`).sort());

    const existingStatus = await paperSvc.status({ paperId: existingPaper.paperId });
    assert.equal(existingStatus.ok, true);
    assert.equal(existingStatus.sources[0].artifactId, gen1.artifactId);
    const existingPinCheck = await paperSvc.sourceReader.verifyHeadlineFacts(existingStatus.sources);
    assert.equal(existingPinCheck.valid, true);

    const newPaper = await paperSvc.create({
      title: 'New Paper Directly from Superseded Project Artifact',
      sources: [{
        projectId: gen1.projectId,
        artifactId: gen1.artifactId,
        artifactContentHash: gen1.contentHash,
        headlineFactIds: [gen1.fidC],
      }],
      autoDraft: false,
      createEditor: false,
    }, origin);
    assert.equal(newPaper.ok, true);
    assert.equal(newPaper.closureSize, 3);
    const newPaperStatus = await paperSvc.status({ paperId: newPaper.paperId });
    const newPaperPinCheck = await paperSvc.sourceReader.verifyHeadlineFacts(newPaperStatus.sources);
    assert.equal(newPaperPinCheck.valid, true);
  } finally {
    await svc.dispose();
  }
});

test('a local seed challenge blocks dependent work and leaves the upstream proof intact for review', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    const gen1 = await setupSeededProject(f, svc, { title: 'Source Gen 1' });
    const forked = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      title: 'Successor Gen 2',
      startGoal: false,
      idempotencyKey: 'p3b-rev-fork',
    }, origin);
    const gen2Id = forked.projectId;
    const gen2MainCtx = await forkMain(f, gen2Id);

    // Build local facts D (depends on seed B) and E (depends on seed C and local D) in Gen 2
    const fidD = await submitVerifiedFact(f.dataDir, gen2Id, {
      statement: 'Local Lemma D: Applying Lemma B yields an explicit stability constant.',
      proof: 'Integrating the positive second variation guaranteed by mounted seed Lemma B yields an explicit quadratic stability constant.',
      predecessors: [gen1.fidB],
    });
    const fidE = await submitVerifiedFact(f.dataDir, gen2Id, {
      statement: 'Local Theorem E: Stability constant D plus Uniqueness C gives quantitative rigidity.',
      proof: 'Combining the uniqueness statement from mounted seed C with the explicit stability constant in local Lemma D establishes quantitative rigidity.',
      predecessors: [gen1.fidC, fidD],
    });

    // Extract a local Proof Artifact on Gen 2 rooted at [E]
    const gen2Art = await svc.proofArtifacts.extract({
      projectId: gen2Id,
      rootFactIds: [fidE],
      artifactKind: 'independent_result',
      targetStatement: 'Local Theorem E: Stability constant D plus Uniqueness C gives quantitative rigidity.',
      title: 'Quantitative Rigidity E',
      setCanonical: true,
      createdBy: 'creator',
    });
    assert.equal(gen2Art.artifact.currentValidity.status, 'valid');
    const origHash = gen2Art.artifact.contentHash;

    // Execute local seed_invalidate on Gen 2 for seed B
    const inv = await svc.invalidateProjectSeed({
      projectId: gen2Id,
      factId: gen1.fidB,
      reason: 'Counterexample at n=4 breaks strict convexity in Lemma B',
      evidenceSummary: 'Constructed u_eps with negative second variation along boundary mode.',
    }, origin);

    assert.equal(inv.invalidatedFactId, gen1.fidB);
    assert.equal(inv.seedProvenance.sourceProjectId, gen1.projectId);
    assert.equal(inv.seedProvenance.sourceFactId, gen1.fidB);
    assert.deepEqual(inv.affectedSeedFactIds, [gen1.fidC]);
    assert.deepEqual(inv.affectedLocalFactIds, [fidD, fidE].sort());
    assert.equal(inv.affectedArtifacts.length, 1);
    assert.equal(inv.affectedArtifacts[0].artifactId, gen2Art.artifact.artifactId);
    assert.equal(inv.affectedArtifacts[0].status, 'invalid');
    assert.equal(inv.sourceAlert.delivered, true);

    const artAfter = await svc.proofArtifacts.get({
      projectId: gen2Id,
      artifactId: gen2Art.artifact.artifactId,
      refreshValidity: true,
    });
    assert.equal(artAfter.artifact.contentHash, origHash);
    assert.equal(artAfter.artifact.validationSnapshot.status, 'verified');
    assert.equal(artAfter.artifact.currentValidity.status, 'invalid');
    assert.deepEqual(artAfter.artifact.currentValidity.invalidatedSeedFactIds, [gen1.fidB]);
    assert.match(artAfter.artifact.currentValidity.invalidationReasons[gen1.fidB], /Counterexample at n=4/);

    await assert.rejects(
      () => svc.proofArtifacts.restore({ projectId: gen2Id, artifactId: gen2Art.artifact.artifactId }),
      (err) => err?.code === 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID',
    );
    await assert.rejects(
      () => svc.forkFromProof({
        sourceProjectId: gen2Id,
        sourceArtifactId: gen2Art.artifact.artifactId,
        mode: 'derive_new_goal',
        newProblem: 'Should fail on invalidated seed',
      }, origin),
      (err) => err?.code === 'FORK_ARTIFACT_INVALID',
    );

    await startGoal(f, gen2Id);
    await assert.rejects(
      () => svc.invokeObjective('goal', { action: 'complete', factIds: [fidE] }, gen2MainCtx),
      (err) => err?.code === 'PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED',
    );
    const goalAfterBlocked = await svc.goal('status', { projectId: gen2Id }, origin);
    assert.equal(goalAfterBlocked.state, 'active');

    // Positive control: a brand-new local fact H depending ONLY on still-valid seed A CAN complete cleanly
    const fidH = await submitVerifiedFact(f.dataDir, gen2Id, {
      statement: 'Independent Theorem H: Alternative elementary proof directly from Base Lemma A.',
      proof: 'Avoids invalidated Lemma B completely by integrating the nonnegative functional from Base Lemma A directly.',
      predecessors: [gen1.fidA],
    });
    const completed = await f.finishCoverage(await svc.invokeObjective('goal', { action: 'complete', factIds: [fidH] }, gen2MainCtx));
    assert.equal(completed.state, 'completed');

    // Only the descendant loses the seed. The source proof remains valid until formally revoked.
    const source = await svc.proofArtifacts.get({
      projectId: gen1.projectId, artifactId: gen1.artifactId, refreshValidity: true,
    });
    assert.equal(source.artifact.contentHash, gen1.contentHash);
    assert.equal(source.artifact.currentValidity.status, 'valid');
    const alerts = await svc.listSeedReviewAlerts(gen1.projectId, origin);
    assert.equal(alerts.count, 1);
    assert.equal(alerts.pendingCount, 1);
    assert.equal(alerts.alerts[0].sourceFactId, gen1.fidB);
    assert.equal(alerts.alerts[0].reporterProjectId, gen2Id);
    assert.equal(alerts.alerts[0].reporterActor, 'operator:session-' + createHash('sha256').update(origin.sessionPath).digest('hex').slice(0, 24));
    assert.equal(alerts.alerts[0].sourceFactStatus, 'active');
    assert.equal(alerts.alerts[0].reviewStatus, 'pending_review');
    assert.match(alerts.alerts[0].reason, /Counterexample at n=4/);
    assert.match(alerts.alerts[0].evidenceSummary, /negative second variation/);
  } finally {
    await svc.dispose();
  }
});

test('a derived project keeps the mounted proof across selection changes until that proof is revoked', async t => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  t.after(() => svc.dispose());
  const src = await setupSeededProject(f, svc, { objectiveFacts: true });
  const { projectId } = await svc.forkFromProof({
    sourceProjectId: src.projectId, sourceArtifactId: src.artifactId,
    mode: 'derive_new_goal', title: 'Derived', newProblem: 'Apply uniqueness.',
    startGoal: false, idempotencyKey: 'derive-proof-version',
  }, origin);
  const factId = src.fidC;
  const strict = () => evaluateUpstreamSeedProvenance(f.dataDir, projectId, [factId], { requireProvenance: true });
  assert.equal((await strict()).status, 'valid');
  const alt = await submitProof(f.dataDir, src.projectId, {
    objectiveId: src.objectiveId, statement: src.pinned.statement,
    proof: 'Two distinct minimizers contradict strict convexity.', predecessors: [src.fidB],
  });
  assert.equal(alt.fact_id, factId);
  assert.notEqual(alt.proof_id, src.pinned.proofId);
  await svc.invokeObjective('fact_graph', { action: 'switch_proof', factId, proofId: alt.proof_id }, src.mainCtx);
  assert.equal((await svc.seedStatus(projectId, origin)).upstreamStatus, 'valid');
  assert.equal((await strict()).status, 'valid');

  const original = path.join(f.dataDir, 'context', 'projects', src.projectId, 'shared',
    'fact_graph', 'proofs', factId, `${src.pinned.proofId}.md`);
  const bytes = await fs.readFile(original);
  await fs.appendFile(original, 'altered');
  assert.deepEqual((await strict()).upstreamTamperedFactIds, [factId]);
  await fs.writeFile(original, bytes);

  svc.setPaperRevocationNotifier(async () => { throw new Error('Private paper storage error'); });
  let notified;
  svc.setHorizonRevocationNotifier(async input => { notified = input.projectId; });
  const correction = await svc.invokeObjective('fact_revoke', {
    action: 'revoke_proof', factId, proofId: src.pinned.proofId, reason: 'Flaw confined to the first proof.',
  }, src.mainCtx);
  assert.deepEqual(correction.impactUnconfirmed, ['papers']);
  assert.equal(notified, src.projectId);
  assert.doesNotMatch(JSON.stringify(correction), /Private paper storage error/);
  const status = await svc.seedStatus(projectId, origin);
  assert.equal(status.upstreamStatus, 'invalid');
  assert.equal(status.sourceAvailable, true);
  assert.deepEqual(status.upstreamRevokedFactIds, []);
  assert.deepEqual(status.upstreamInvalidatedFactIds, [factId]);
  assert.deepEqual((await strict()).upstreamInvalidatedFactIds, [factId]);
});

test('revocation reaches indirect descendants and an unavailable source remains distinguishable', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    const gen1 = await setupSeededProject(f, svc, { objectiveFacts: true, title: 'Origin Gen 1' });

    // Supersede Gen 1 so we also prove formal fact_revoke works on a superseded source after review
    const gen2 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      title: 'Gen 2 Active',
      startGoal: false,
      idempotencyKey: 'p3b-fwd-gen2',
    }, origin);

    // Derive an independent project (1-hop) from Gen 1
    const derived1 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'Derived 1-Hop',
      newProblem: 'Prove Theorem F using mounted Lemma B.',
      startGoal: false,
      idempotencyKey: 'p3b-fwd-d1',
    }, origin);
    const d1Id = derived1.projectId;
    const d1MainCtx = await forkMain(f, d1Id);

    const fidF = await submitVerifiedFact(f.dataDir, d1Id, {
      statement: 'Derived Theorem F: Consequence of mounted Lemma B.',
      proof: 'Applying the strict convexity estimate from mounted seed Lemma B directly gives the coercive lower bound in Derived Theorem F.',
      predecessors: [gen1.fidB],
    });
    const d1Art = await svc.proofArtifacts.extract({
      projectId: d1Id,
      rootFactIds: [fidF],
      artifactKind: 'independent_result',
      targetStatement: 'Derived Theorem F: Consequence of mounted Lemma B.',
      title: 'Derived Artifact F',
      setCanonical: true,
      createdBy: 'creator',
    });

    // Derive a 2-hop project from d1Art (Gen 1 -> d1 -> hop2)
    const hop2 = await svc.forkFromProof({
      sourceProjectId: d1Id,
      sourceArtifactId: d1Art.artifact.artifactId,
      mode: 'derive_new_goal',
      title: 'Derived 2-Hop',
      newProblem: 'Prove Theorem G from 1-hop Artifact F.',
      startGoal: false,
      idempotencyKey: 'p3b-fwd-hop2',
    }, origin);
    const hop2Id = hop2.projectId;
    const fidG = await submitVerifiedFact(f.dataDir, hop2Id, {
      statement: 'Hop-2 Corollary G: Follows from mounted Derived Theorem F.',
      proof: 'Evaluating the coercive lower bound of mounted Derived Theorem F along minimizing sequences directly establishes Hop-2 Corollary G.',
      predecessors: [fidF],
    });
    const hop2Art = await svc.proofArtifacts.extract({
      projectId: hop2Id,
      rootFactIds: [fidG],
      artifactKind: 'independent_result',
      targetStatement: 'Hop-2 Corollary G: Follows from mounted Derived Theorem F.',
      title: 'Hop-2 Artifact G',
      setCanonical: true,
      createdBy: 'creator',
    });

    // Gen 2 files a downstream review alert first
    await svc.invalidateProjectSeed({
      projectId: gen2.projectId,
      factId: gen1.fidB,
      reason: 'Lemma B fails for boundary mode',
    }, origin);
    const alertsBefore = await svc.listSeedReviewAlerts(gen1.projectId, origin);
    assert.equal(alertsBefore.pendingCount, 1);

    // Source researcher reviews alert and executes formal fact_revoke on superseded Gen 1
    const revokeRes = await svc.invokeObjective('fact_revoke', {
      action: 'revoke_fact', factId: gen1.fidB,
      reason: 'Confirmed flaw after reviewing Gen 2 alert',
    }, gen1.mainCtx);
    assert.deepEqual(revokeRes.revokedFactIds, [gen1.fidB]);
    assert.deepEqual(revokeRes.unprovedFactIds, [gen1.fidC]);

    // Review alert on Gen 1 automatically reflects resolved_revoked
    const alertsAfter = await svc.listSeedReviewAlerts(gen1.projectId, origin);
    assert.equal(alertsAfter.pendingCount, 0);
    assert.equal(alertsAfter.alerts[0].sourceFactStatus, 'revoked');
    assert.equal(alertsAfter.alerts[0].reviewStatus, 'resolved_revoked');

    // 1-hop derived project: forward sync detects upstream revocation immediately
    const d1SeedSt = await svc.seedStatus(d1Id, origin);
    assert.equal(d1SeedSt.upstreamStatus, 'invalid');
    assert.equal(d1SeedSt.sourceAvailable, true);
    assert.deepEqual(d1SeedSt.upstreamRevokedFactIds, [gen1.fidB]);
    assert.deepEqual(d1SeedSt.upstreamInvalidatedFactIds, [gen1.fidC]);
    assert.ok(d1SeedSt.affectedLocalFactIds.includes(fidF));
    assert.match(d1SeedSt.upstreamRevocationReasons[gen1.fidB], /Confirmed flaw/);

    const d1ArtAfter = await svc.proofArtifacts.get({
      projectId: d1Id,
      artifactId: d1Art.artifact.artifactId,
      refreshValidity: true,
    });
    assert.equal(d1ArtAfter.artifact.contentHash, d1Art.artifact.contentHash);
    assert.equal(d1ArtAfter.artifact.validationSnapshot.status, 'verified');
    assert.equal(d1ArtAfter.artifact.currentValidity.status, 'invalid');
    assert.ok(d1ArtAfter.artifact.currentValidity.upstreamRevokedFactIds.includes(gen1.fidB));

    // 1-hop completion & re-forking are both blocked
    await startGoal(f, d1Id);
    await assert.rejects(
      () => svc.invokeObjective('goal', { action: 'complete', factIds: [fidF] }, d1MainCtx),
      (err) => err?.code === 'PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED',
    );
    await svc.goal('pause', { projectId: d1Id }, origin);
    await assert.rejects(
      () => svc.forkFromProof({
        sourceProjectId: d1Id,
        sourceArtifactId: d1Art.artifact.artifactId,
        mode: 'derive_new_goal',
        newProblem: 'Should fail on upstream revoked seed',
      }, origin),
      (err) => err?.code === 'FORK_ARTIFACT_INVALID',
    );

    // 2-hop derived project: recursive multi-hop forward sync ALSO detects upstream revocation
    const hop2SeedSt = await svc.seedStatus(hop2Id, origin);
    assert.equal(hop2SeedSt.upstreamStatus, 'invalid');
    assert.ok(hop2SeedSt.upstreamRevokedFactIds.includes(gen1.fidB));
    assert.ok(hop2SeedSt.affectedLocalFactIds.includes(fidG));

    const hop2ArtAfter = await svc.proofArtifacts.get({
      projectId: hop2Id,
      artifactId: hop2Art.artifact.artifactId,
      refreshValidity: true,
    });
    assert.equal(hop2ArtAfter.artifact.currentValidity.status, 'invalid');
    assert.ok(hop2ArtAfter.artifact.currentValidity.upstreamRevokedFactIds.includes(gen1.fidB));

    const src2 = await setupSeededProject(f, svc, { title: 'Removable Source Project' });
    const orphan = await svc.forkFromProof({
      sourceProjectId: src2.projectId,
      sourceArtifactId: src2.artifactId,
      mode: 'derive_new_goal',
      title: 'Derived Whose Source Vanishes',
      newProblem: 'Check source_unavailable semantics.',
      startGoal: false,
      idempotencyKey: 'p3b-orphan',
    }, origin);
    const orphanArt = await svc.proofArtifacts.extract({
      projectId: orphan.projectId,
      rootFactIds: [src2.fidC],
      artifactKind: 'independent_result',
      targetStatement: 'Main Result C: Strict convexity from Lemma B implies uniqueness of minimizers.',
      title: 'Orphan Closure Artifact',
      setCanonical: true,
      createdBy: 'creator',
    });
    assert.equal(orphanArt.artifact.currentValidity.status, 'valid');

    // Remove src2's fact_graph directory from disk
    const orphanSeedBefore = await svc.seedStatus(orphan.projectId, origin);
    assert.equal(orphanSeedBefore.sourceAvailable, true);
    await fs.rm(path.join(f.dataDir, 'context', 'projects', src2.projectId, 'shared', 'fact_graph'), { recursive: true, force: true });

    const orphanSeedSt = await svc.seedStatus(orphan.projectId, origin);
    assert.equal(orphanSeedSt.upstreamStatus, 'source_unavailable');
    assert.equal(orphanSeedSt.sourceAvailable, false);
    assert.ok(orphanSeedSt.upstreamUnavailableFactIds.includes(src2.fidA));
    assert.ok(orphanSeedSt.upstreamUnavailableFactIds.includes(src2.fidB));
    assert.ok(orphanSeedSt.upstreamUnavailableFactIds.includes(src2.fidC));

    const orphanArtUnavailable = await svc.proofArtifacts.get({
      projectId: orphan.projectId,
      artifactId: orphanArt.artifact.artifactId,
      refreshValidity: true,
    });
    assert.equal(orphanArtUnavailable.artifact.currentValidity.status, 'source_unavailable');
    assert.equal(orphanArtUnavailable.artifact.currentValidity.sourceAvailable, false);
    assert.ok(orphanArtUnavailable.artifact.currentValidity.upstreamUnavailableFactIds.includes(src2.fidC));

    await assert.rejects(
      () => svc.forkFromProof({
        sourceProjectId: orphan.projectId,
        sourceArtifactId: orphanArt.artifact.artifactId,
        mode: 'derive_new_goal',
        newProblem: 'Cannot fork when upstream source is unavailable',
      }, origin),
      (err) => err?.code === 'FORK_ARTIFACT_SOURCE_UNAVAILABLE',
    );

    await svc.invalidateProjectSeed({
      projectId: orphan.projectId,
      factId: src2.fidB,
      reason: 'Local counterexample even after source removed',
    }, origin);
    const orphanArtLocalInvalid = await svc.proofArtifacts.get({
      projectId: orphan.projectId,
      artifactId: orphanArt.artifact.artifactId,
      refreshValidity: true,
    });
    assert.equal(orphanArtLocalInvalid.artifact.currentValidity.status, 'invalid');
    assert.equal(orphanArtLocalInvalid.artifact.currentValidity.sourceAvailable, false);
    assert.deepEqual(orphanArtLocalInvalid.artifact.currentValidity.invalidatedSeedFactIds, [src2.fidB]);
    assert.equal(orphanArtLocalInvalid.artifact.currentValidity.upstreamUnavailableFactIds.length, 3);

    const orphanSeedAfterLocalInv = await svc.seedStatus(orphan.projectId, origin);
    assert.equal(orphanSeedAfterLocalInv.sourceAvailable, false);
    assert.equal(orphanSeedAfterLocalInv.upstreamStatus, 'source_unavailable');
    assert.deepEqual(orphanSeedAfterLocalInv.invalidatedSeedFactIds, [src2.fidB]);
    assert.equal(orphanSeedAfterLocalInv.upstreamUnavailableFactIds.length, 3);
  } finally {
    await svc.dispose();
  }
});

test('seed challenges survive restart and a failed alert cannot undo the local decision', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  let restarted = null;
  try {
    const src = await setupSeededProject(f, svc, { title: 'Restart Alert Source' });
    const d1 = await svc.forkFromProof({
      sourceProjectId: src.projectId,
      sourceArtifactId: src.artifactId,
      mode: 'derive_new_goal',
      title: 'Reporter D1',
      newProblem: 'Follow-up D1',
      startGoal: false,
      idempotencyKey: 'p3-persist-d1',
    }, origin);
    const d2 = await svc.forkFromProof({
      sourceProjectId: src.projectId,
      sourceArtifactId: src.artifactId,
      mode: 'derive_new_goal',
      title: 'Reporter D2',
      newProblem: 'Follow-up D2',
      startGoal: false,
      idempotencyKey: 'p3-persist-d2',
    }, origin);

    await svc.invalidateProjectSeed({
      projectId: d1.projectId,
      factId: src.fidB,
      reason: 'Reporter D1 found gap in Lemma B',
      evidenceSummary: 'Boundary term missing in step 2',
    }, origin);
    await svc.invalidateProjectSeed({
      projectId: d2.projectId,
      factId: src.fidC,
      reason: 'Reporter D2 found hidden compactness assumption in Theorem C',
    }, origin);

    const alertFile = path.join(f.dataDir, 'research', 'projects', src.projectId, 'seed-review-alerts.jsonl');
    // Restart ProjectService on the same dataDir and verify alerts are loaded intact
    await svc.dispose();
    restarted = await f.open();
    const alerts = await restarted.listSeedReviewAlerts(src.projectId, origin);
    assert.equal(alerts.count, 2);
    assert.equal(alerts.pendingCount, 2);
    assert.deepEqual(new Map(alerts.alerts.map(a => [a.reporterProjectId, a.sourceFactId])),
      new Map([[d1.projectId, src.fidB], [d2.projectId, src.fidC]]));

    await fs.rename(alertFile, `${alertFile}.saved`);
    assert.equal((await restarted.listSeedReviewAlerts(src.projectId, origin)).count, 0);
    // Core has already committed by the time the index is read and the alert is appended.
    await fs.mkdir(path.join(f.dataDir, 'proof-artifacts', d1.projectId, 'index.json'), { recursive: true });
    const open = fs.open;
    const write = t.mock.method(fs, 'open', async (file, ...args) => {
      if (file === alertFile) throw Object.assign(new Error('storage unavailable'), { code: 'EIO' });
      return open(file, ...args);
    });
    const partial = await restarted.invalidateProjectSeed({
      projectId: d1.projectId, factId: src.fidA, reason: 'Gap in base lemma',
    }, origin);
    write.mock.restore();
    assert.equal(partial.invalidatedFactId, src.fidA);
    assert.equal(partial.affectedArtifacts, null);
    assert.deepEqual(partial.impactUnconfirmed, ['artifacts']);
    assert.partialDeepStrictEqual(partial.sourceAlert, { delivered: false, reason: 'ALERT_DELIVERY_UNCONFIRMED', error: 'EIO' });
    assert.ok((await restarted.seedStatus(d1.projectId, origin)).invalidatedSeedFactIds.includes(src.fidA));

    await fs.writeFile(alertFile, '{"truncated":');
    await assert.rejects(restarted.listSeedReviewAlerts(src.projectId, origin), { code: 'INVALID_FILE' });
  } finally {
    if (restarted) await restarted.dispose();
    else await svc.dispose();
  }
});

test('an upstream revocation freezes the old branch and blocks new publications from dependent facts', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  const paperSvc = await createPaperServiceForFixture(f, svc);
  try {
    const gen1 = await setupSeededProject(f, svc, { objectiveFacts: true, title: 'Pre-Existing Branch Source' });

    // Create a refinement branch + ready task BEFORE superseding via startRefinement
    const startedPre = await svc.startRefinement({
      projectId: gen1.projectId,
      baseArtifactId: gen1.artifactId,
      branchName: 'Pre-Supersede Branch',
      objective: 'Simplify Lemma B before succession',
      taskType: 'replace',
      constraints: { targetFactIds: [gen1.fidB] },
    }, origin);
    const refinerCtxPre = await branchRefiner(f, gen1.projectId, startedPre.branchId);

    // Supersede Gen 1 -> Gen 2 (branch & ready task are stationary so succession succeeds)
    const gen2 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      title: 'Successor Gen 2',
      startGoal: false,
      idempotencyKey: 'p3-edge-supersede',
    }, origin);

    const { branchId, taskId } = startedPre;
    await assert.rejects(svc.refinement({
      action: 'task_transition', projectId: gen1.projectId, taskId, toStatus: 'paused', reason: 'pause',
    }, refinerCtxPre, 'math_team_refinement'), { code: 'PROJECT_SUPERSEDED_READONLY' });
    await assert.rejects(svc.forkFromProof({ sourceProjectId: gen1.projectId, sourceBranchId: branchId,
      seedRootFactIds: [gen1.fidC], mode: 'derive_new_goal', newProblem: 'Use an obsolete branch' }, origin),
      { code: 'PROJECT_SUPERSEDED_READONLY' });
    const inspected = await svc.refinement({ action: 'task_get', projectId: gen1.projectId, taskId }, origin);
    assert.equal(inspected.task.taskId, taskId);

    // Non-seed invalidation & duplicate invalidation error mapping on Gen 2
    const localFact = await submitVerifiedFact(f.dataDir, gen2.projectId, {
      statement: 'Local Fact L: Depends on mounted Lemma B.',
      proof: 'Direct consequence of mounted seed Lemma B establishing local bound L cleanly.',
      predecessors: [gen1.fidB],
    });
    await assert.rejects(
      () => svc.invalidateProjectSeed({ projectId: gen2.projectId, factId: localFact, reason: 'Not a seed' }, origin),
      (err) => err?.code === 'SEED_NOT_FOUND',
    );
    const gen2MainCtx = await forkMain(f, gen2.projectId);
    for (const fn of [
      () => svc.invalidateProjectSeed({ projectId: gen2.projectId, factId: gen1.fidB, reason: 'Cross-project main denied' }, gen1.mainCtx),
      () => svc.seedStatus(gen2.projectId, gen1.mainCtx),
      () => svc.listSeedReviewAlerts(gen1.projectId, gen2MainCtx),
    ]) {
      await assert.rejects(fn, (err) => err?.code === 'PROJECT_OWNER_DENIED');
    }

    const derivedArtifact = await svc.proofArtifacts.extract({
      projectId: gen2.projectId,
      rootFactIds: [localFact],
      artifactKind: 'independent_result',
      targetStatement: 'Local Fact L: Depends on mounted Lemma B.',
      title: 'Derived Artifact M',
      setCanonical: true,
      createdBy: 'creator',
    });

    await svc.invokeObjective('fact_revoke', { action: 'revoke_fact', factId: gen1.fidB, reason: 'Revoked upstream' }, gen1.mainCtx);
    const affected = await svc.proofRefinement.getBranch({ projectId: gen1.projectId, branchId });
    assert.equal(affected.branch.errorFreeze?.status, 'revoked');
    await assert.rejects(
      () => svc.proofArtifacts.extract({
        projectId: gen2.projectId,
        rootFactIds: [localFact],
        artifactKind: 'independent_result',
        targetStatement: 'Fresh extraction after upstream revoke',
        title: 'Must Fail',
        setCanonical: false,
        createdBy: 'creator',
      }),
      (err) => err?.code === 'PROOF_FACT_REVOKED',
    );

    await assert.rejects(
      () => paperSvc.create({
        title: 'Must Fail Paper on Upstream-Revoked Derived Artifact',
        sources: [{
          projectId: gen2.projectId,
          artifactId: derivedArtifact.artifact.artifactId,
          artifactContentHash: derivedArtifact.artifact.contentHash,
          headlineFactIds: [localFact],
        }],
        autoDraft: false,
        createEditor: false,
      }, origin),
      (err) => err?.code === 'PAPER_ARTIFACT_INVALID',
    );
  } finally {
    await svc.dispose();
  }
});

test('the packaged Core bridge mounts seeds and enforces role-specific access to them', async (t) => {
  const { packageRoot, runtime } = await packagedProofCore(t);
  const f = await fixture(t, { createCore: options => appCore.createCore(options) });
  f.sdk.runtime = runtime;
  const appCore = createAppResearchCore(f.sdk, { packageRoot });
  t.after(() => appCore.dispose());

  const svc = f.service;
  try {

    const gen1 = await setupSeededProject(f, svc, { title: 'Runtime P3-1 Source' });
    const forked = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'Runtime P3-1 Derived',
      newProblem: 'Verify real createAppResearchCore handles seed_mount_closure, seed_status, and seed_invalidate.',
      startGoal: false,
      idempotencyKey: 'p3-1-runtime-fork',
    }, origin);
    assert.equal(forked.mountedSeedCount, 3);
    assert.equal(forked.mountedEdgeCount, 2);

    const stBefore = await svc.seedStatus(forked.projectId, origin);
    assert.equal(stBefore.mode, 'closure_dag');
    assert.equal(stBefore.seedCount, 3);
    assert.equal(stBefore.sourceAvailable, true);
    assert.equal(stBefore.upstreamStatus, 'valid');
    assert.deepEqual(stBefore.invalidatedSeedFactIds, []);

    const inv = await svc.invalidateProjectSeed({
      projectId: forked.projectId,
      factId: gen1.fidB,
      reason: 'Runtime P3-1 verification invalidation',
      evidenceSummary: 'Executed through real createAppResearchCore -> research_entry.py',
    }, origin);
    assert.equal(inv.invalidatedFactId, gen1.fidB);
    assert.equal(inv.sourceAlert.delivered, true);

    const stAfter = await svc.seedStatus(forked.projectId, origin);
    assert.deepEqual(stAfter.invalidatedSeedFactIds, [gen1.fidB]);
    assert.deepEqual(stAfter.affectedSeedFactIds, [gen1.fidC]);

    const directBridge = appCore.createCore({ taskId: undefined });
    t.after(() => directBridge.dispose());
    const workerBinding = { projectId: forked.projectId, runId: 'run-worker-check', role: 'worker', author: 'worker-1', workerId: 'worker-1' };
    const verifierBinding = { projectId: forked.projectId, runId: 'run-verifier-check', role: 'verifier', author: 'verifier-1' };

    // Worker can read seed_status, but is forbidden from seed_invalidate & seed_mount_closure
    const workerSeedSt = await directBridge.call(workerBinding, 'seed_status', {});
    assert.equal(workerSeedSt.mode, 'closure_dag');
    await assert.rejects(
      () => directBridge.call(workerBinding, 'seed_invalidate', { factId: gen1.fidA, reason: 'worker forbidden' }),
      (err) => err?.code === 'RESEARCH_RUNTIME_REJECTED' && err?.coreError?.code === 'forbidden',
    );
    await assert.rejects(
      () => directBridge.call(workerBinding, 'seed_mount_closure', {
        sourceProjectId: gen1.projectId,
        sourceArtifactId: gen1.artifactId,
        sourceContentHash: gen1.contentHash,
        rootFactIds: [gen1.fidC],
        facts: [],
      }),
      (err) => err?.code === 'RESEARCH_RUNTIME_REJECTED' && err?.coreError?.code === 'forbidden',
    );
    // Verifier is forbidden from seed_status
    await assert.rejects(
      () => directBridge.call(verifierBinding, 'seed_status', {}),
      (err) => err?.code === 'RESEARCH_RUNTIME_REJECTED' && err?.coreError?.code === 'forbidden',
    );
  } finally {
    await svc.dispose();
  }
});
