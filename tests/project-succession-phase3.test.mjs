// Phase 3 tests: superseded read-only permission matrix (zero disk drift on forbidden writes,
// full execution of allowed reads/exports/paper creation/derive_new_goal/formal fact_revoke),
// and bidirectional seed invalidation propagation (reverse local seed_invalidate -> source review alert
// with zero source fact_graph mutation + completion blocking; forward source fact_revoke -> 1-hop & 2-hop
// derived invalidation + source_unavailable handling).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { evaluateUpstreamSeedProvenance } from '../packages/hana-math/seed-provenance.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { buildProofArtifactZip } from '../packages/hana-math/proof-artifact-export.mjs';
import { classifyToolError } from '../packages/hana-math/error-catalog.mjs';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';
import { PYTHON_VERSION } from '../packages/hana-math/runtime/python-launch.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { readProofZip } from './helpers/proof-core-fixture.mjs';
import { branchRefiner, forkMain, startGoal } from './helpers/objective-proof-project.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');

async function resolvePythonBin() {
  for (const candidate of ['python3.12', '/Users/austin/.local/bin/python3.12', 'python3']) {
    try {
      const { stdout } = await execFileAsync(candidate, ['-c', 'import sys; print(sys.version_info >= (3, 11))']);
      if (stdout.trim() === 'True') return candidate;
    } catch { /* try next */ }
  }
  throw new Error('Python >= 3.11 required for Phase 3 Core integration tests');
}

const PYTHON_BIN = await resolvePythonBin();

async function dispatchRealCore(dataDir, { projectId, operation, args = {}, role = 'main', author = 'saved-main', workerId = null, verification = null }) {
  const req = {
    schemaVersion: 1,
    requestId: randomUUID(),
    operation,
    context: {
      projectId,
      runId: 'run-p3-test',
      role,
      author,
      ...(workerId ? { workerId } : {}),
    },
    arguments: args,
    ...(verification ? { verification } : {}),
  };
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.research import dispatch
data_dir = Path(sys.argv[1]).resolve()
req = json.loads(sys.argv[2])
print(json.dumps(dispatch(data_dir, req), ensure_ascii=False))
`;
  const { stdout } = await execFileAsync(PYTHON_BIN, ['-c', script, dataDir, JSON.stringify(req)], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    maxBuffer: 8 * 1024 * 1024,
  });
  const env = JSON.parse(stdout.trim());
  if (!env.ok) {
    const err = new Error(env.error?.message || env.error?.code || 'CORE_REJECTED');
    err.code = 'RESEARCH_RUNTIME_REJECTED';
    err.operation = operation;
    err.coreError = env.error;
    err.coreCode = env.error?.code || 'CORE_REJECTED';
    throw err;
  }
  return env.result;
}

async function submitProof(dataDir, projectId, { statement, proof, predecessors = [], objectiveId }) {
  const args = {
    statement,
    proof,
    predecessors,
    ...(objectiveId && { objective_id: objectiveId, title: statement.split(':')[0] }),
    intuition: 'Phase 3 synthetic verified fact',
    external_refs: [],
  };
  const prep = await dispatchRealCore(dataDir, {
    projectId,
    operation: 'prepare_submission',
    args,
    role: 'worker',
    author: 'worker-1',
    workerId: 'worker-1',
  });
  const sub = await dispatchRealCore(dataDir, {
    projectId,
    operation: 'fact_submit',
    args,
    role: 'worker',
    author: 'worker-1',
    workerId: 'worker-1',
    verification: {
      candidateDigest: prep.candidateDigest,
      predecessorDigests: prep.predecessorDigests,
      verifierSessionId: 'verifier-p3',
      report: {
        verdict: 'correct',
        verification_report: { summary: 'Verified step.', critical_errors: [], gaps: [] },
        repair_hints: '',
      },
    },
  });
  assert.equal(sub.accepted, true);
  if (objectiveId) assert.ok(sub.proof_id);
  return sub;
}

async function submitVerifiedFact(dataDir, projectId, args) {
  return (await submitProof(dataDir, projectId, args)).fact_id;
}

function realCoreAdapter(dataDir) {
  return () => ({
    async call(binding, operation, args) {
      return dispatchRealCore(dataDir, {
        projectId: binding.projectId,
        operation,
        args,
        role: binding.role || 'main',
        author: binding.author || 'saved-main',
      });
    },
    async dispose() { return { confirmed: true }; },
  });
}

async function snapshotTreeHashes(rootPaths) {
  const out = {};
  async function walk(cur, prefix) {
    let st;
    try {
      st = await fs.lstat(cur);
    } catch (err) {
      if (err?.code === 'ENOENT') return;
      throw err;
    }
    if (st.isFile()) {
      const buf = await fs.readFile(cur);
      out[prefix] = createHash('sha256').update(buf).digest('hex');
      return;
    }
    if (st.isDirectory()) {
      const entries = (await fs.readdir(cur)).sort();
      for (const name of entries) {
        await walk(path.join(cur, name), `${prefix}/${name}`);
      }
    }
  }
  for (const [label, target] of Object.entries(rootPaths)) {
    await walk(target, label);
  }
  return out;
}

async function createPaperServiceForFixture(f, svc) {
  const readQuery = createProjectReadQuery({
    sdk: f.sdk,
    createCore: realCoreAdapter(f.dataDir),
  });
  return createPaperService(f.sdk, {
    readQuery,
    proofArtifacts: svc.proofArtifacts,
    proofRefinement: svc.proofRefinement,
    profiles: null,
  });
}

async function createFixtureWithRealCore(t, onSuccessionPhase) {
  let activeDataDir = null;
  const f = await fixture(t, {
    onSuccessionPhase,
    createCore: () => ({
      async call(binding, operation, args) {
        return dispatchRealCore(activeDataDir, {
          projectId: binding.projectId,
          operation,
          args,
          role: binding.role || 'main',
          author: binding.author || 'saved-main',
        });
      },
      async dispose() { return { confirmed: true }; },
    }),
  });
  activeDataDir = f.dataDir;
  return f;
}

async function setupSeededProject(f, svc, { objectiveFacts = false, title = 'Phase 3 Gen 1', problem = 'Prove Theorem C via A -> B -> C.' } = {}) {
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

test('3A: superseded project enforces exact read-only permission matrix with zero disk drift on forbidden writes and full execution on allowed paths', async (t) => {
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

    // Permissions on superseded Gen 1 must report isSuperseded=true and canRefine=false
    const artRead = await svc.proofArtifacts.get({ projectId: gen1.projectId, artifactId: gen1.artifactId });
    assert.equal(artRead.permissions.isSuperseded, true);
    assert.equal(artRead.permissions.canRefine, false);
    assert.equal(artRead.permissions.canRefineIndependent, false);
    assert.equal(artRead.permissions.canRefineGoalProof, false);

    // Snapshot every file belonging to superseded Gen 1 before hammering all forbidden write entry points
    const gen1Paths = {
      researchProject: path.join(f.dataDir, 'research', 'projects', gen1.projectId),
      sharedContext: path.join(f.dataDir, 'context', 'projects', gen1.projectId, 'shared'),
      mainControl: path.join(f.dataDir, 'research', 'main-controls', `${gen1.projectId}.json`),
    };
    const beforeSnapshot = await snapshotTreeHashes(gen1Paths);

    // --- FORBIDDEN WRITES: EVERY ONE MUST REJECT WITH PROJECT_SUPERSEDED_READONLY ---
    const expectSuperseded = async (label, fn) => {
      await assert.rejects(fn, (err) => {
        assert.equal(err?.code, 'PROJECT_SUPERSEDED_READONLY', `${label} expected PROJECT_SUPERSEDED_READONLY, got ${err?.code}: ${err?.message}`);
        return true;
      }, `${label} should reject`);
    };

    // Goal mutations (creator & main)
    await expectSuperseded('goal(start)', () => svc.goal('start', { projectId: gen1.projectId, authorized: true }, origin));
    await expectSuperseded('goal(resume)', () => svc.goal('resume', { projectId: gen1.projectId }, origin));
    await expectSuperseded('goal(resume, newMain)', () => svc.goal('resume', { projectId: gen1.projectId, newMain: true }, origin));
    await expectSuperseded('goal(pause)', () => svc.goal('pause', { projectId: gen1.projectId }, origin));
    await expectSuperseded('goal(stop)', () => svc.goal('stop', { projectId: gen1.projectId }, origin));
    const main = (tool, args) => svc.invokeObjective(tool, args, gen1.mainCtx);
    await expectSuperseded('complete', () => main('goal', { action: 'complete', factIds: [gen1.fidC] }));
    await expectSuperseded('team.assign', () => main('team', { action: 'assign', objectiveId, researchers: ['Iris'] }));
    await expectSuperseded('authorize', () => svc.privateProjectSettings('authorize', {
      projectId: gen1.projectId, researchers: [], capacity: 1, expectedRevision: 0,
    }, () => {}));
    await expectSuperseded('setResearchMode', () => svc.setResearchMode({ projectId: gen1.projectId, researchMode: 'default' }, origin));
    await expectSuperseded('attachReference', () => svc.attachReference({ projectId: gen1.projectId, referenceProjects: [{ projectId: forked.projectId }] }, origin));
    await expectSuperseded('detachReference', () => svc.detachReference({ projectId: gen1.projectId, referenceProjectIds: [forked.projectId] }, origin));
    await expectSuperseded('finalize(write)', () => svc.finalize({ projectId: gen1.projectId, factIds: [gen1.fidC] }, origin));

    await expectPruningReadOnly(svc, gen1);
    await expectSuperseded('project_notes.write', () => main('project_notes', { action: 'write', content: 'Forbidden change' }));
    await expectSuperseded('objective.create', () => main('objective', { action: 'create', title: 'New work', statement: 'Must fail' }));
    await expectSuperseded('objective.update', () => main('objective', { action: 'update', objectiveId, title: 'Changed' }));

    // A draft does not block succession or move to the new generation.
    const getPlan = { action: 'plan_get', projectId: gen1.projectId, planId: plan.planId };
    assert.deepEqual(await svc.refinement(getPlan, origin), plan);
    await expectSuperseded('plan_save', () => svc.refinement(savePlan, origin));
    await expectSuperseded('plan_start', () => svc.refinement({ ...getPlan, action: 'plan_start' }, origin));
    await assert.rejects(() => svc.refinement({ ...getPlan, projectId: forked.projectId }, origin), { code: 'REFINEMENT_PLAN_NOT_FOUND' });

    // Refinement mutations (via service & via ProjectService.refinement)
    await expectSuperseded('refinement(task_create)', () => svc.refinement({
      action: 'task_create',
      projectId: gen1.projectId,
      branchId: 'rb-blocked',
      type: 'bypass',
      objective: 'Must fail on superseded project',
    }, origin));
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

    // Re-snapshot superseded Gen 1 files: MUST BE 100% IDENTICAL (ZERO DISK DRIFT)
    const afterForbiddenSnapshot = await snapshotTreeHashes(gen1Paths);
    assert.deepEqual(afterForbiddenSnapshot, beforeSnapshot, 'Superseded project must have zero disk drift after all forbidden write attempts');

    // --- ALLOWED OPERATIONS ON SUPERSEDED PROJECT ---
    // 1. The creator and the bound Main can still inspect the evidence.
    const st = await svc.lineageInfo(gen1.projectId, origin);
    assert.equal(st.projectId, gen1.projectId);
    assert.equal((await svc.status(gen1.projectId, origin)).projectId, gen1.projectId);
    assert.equal(st.lifecycle, 'superseded');
    const gSt = await svc.goal('status', { projectId: gen1.projectId }, origin);
    assert.equal(gSt.projectId, gen1.projectId);
    assert.deepEqual(await main('goal', { action: 'status' }), gSt);
    const factRead = await main('fact_get', { factId: gen1.evidenceId });
    assert.equal(factRead.factId, gen1.evidenceId);
    const factSearch = await main('fact_search', { query: 'convex' });
    assert.ok(factSearch.results.some(row => row.factId === gen1.evidenceId));
    assert.equal((await main('project_notes', { action: 'read' })).content, 'Verified convexity.');
    const graph = await main('fact_graph', { action: 'map' });
    assert.deepEqual(new Set(graph.nodes.map(n => n.factId)), new Set([gen1.evidenceId]));
    const { objectives } = await main('objective', { action: 'list' });
    assert.deepEqual(objectives.map(o => o.title).sort(), ['Convexity', 'Free Exploration']);
    assert.equal(objectives.find(o => o.title === 'Convexity').objectiveId, objectiveId);
    const brList = await svc.refinement({ action: 'branch_list', projectId: gen1.projectId }, origin);
    assert.equal(brList.branches.length, 0);

    // 2. View & ZIP-export existing Proof Artifact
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

    // 3. Maintain existing Paper Studio manuscript bound to Gen 1
    const existingStatus = await paperSvc.status({ paperId: existingPaper.paperId });
    assert.equal(existingStatus.ok, true);
    assert.equal(existingStatus.sources[0].artifactId, gen1.artifactId);
    const existingPinCheck = await paperSvc.sourceReader.verifyHeadlineFacts(existingStatus.sources);
    assert.equal(existingPinCheck.valid, true);

    // 4. Create a NEW Paper Studio manuscript from Gen 1's valid Proof Artifact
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

    // 5. Derive a new independent Goal (derive_new_goal) from Gen 1's valid Proof Artifact
    const derived = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'Independent Follow-up from Superseded Gen 1',
      newProblem: 'Extend Uniqueness Theorem C to non-smooth domains.',
      startGoal: false,
      idempotencyKey: 'p3a-derive-from-superseded',
    }, origin);
    assert.equal(derived.mode, 'derive_new_goal');
    assert.equal(derived.workspaceGeneration, 1);
    assert.notEqual(derived.goalLineageId, forked.goalLineageId);
    assert.equal(derived.mountedSeedCount, 3);
    assert.equal(derived.mountedEdgeCount, 2);

    // Only control audit logs may change. The project, its notes and the proof graph must not.
    const afterAllowedSnapshot = await snapshotTreeHashes(gen1Paths);
    const stripReadAuditLogs = (snap) => Object.fromEntries(
      Object.entries(snap).filter(([k]) => !k.startsWith('researchProject/core/control-')),
    );
    assert.deepEqual(
      stripReadAuditLogs(afterAllowedSnapshot),
      stripReadAuditLogs(beforeSnapshot),
      'Allowed operations on superseded project must not mutate superseded project metadata or shared research data',
    );
  } finally {
    await svc.dispose();
  }
});

test('3B Reverse: local seed_invalidate refreshes local artifact validity, blocks completion, leaves source fact_graph untouched, and records readable source review alert', async (t) => {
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

    // Snapshot ENTIRE source Gen 1 shared/fact_graph before local seed_invalidate on Gen 2
    const sourceFgPaths = {
      factGraph: path.join(f.dataDir, 'context', 'projects', gen1.projectId, 'shared', 'fact_graph'),
    };
    const sourceFgBefore = await snapshotTreeHashes(sourceFgPaths);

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

    // 1. Local Proof Artifact dynamic currentValidity flips to invalid while immutable snapshot & contentHash stay intact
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

    // 2. Restoring or forking from the now-invalid artifact is blocked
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

    // 3. Goal completion on Gen 2 referencing fact E (downstream of invalidated seed B) MUST BE BLOCKED
    await startGoal(f, gen2Id);
    await assert.rejects(
      () => svc.invokeObjective('goal', { action: 'complete', factIds: [fidE] }, gen2MainCtx),
      (err) => err?.code === 'PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED',
    );
    const goalAfterBlocked = await svc.goal('status', { projectId: gen2Id }, origin);
    assert.equal(goalAfterBlocked.state, 'active');

    // Positive control: a brand-new local fact H depending ONLY on still-valid seed A CAN complete cleanly!
    const fidH = await submitVerifiedFact(f.dataDir, gen2Id, {
      statement: 'Independent Theorem H: Alternative elementary proof directly from Base Lemma A.',
      proof: 'Avoids invalidated Lemma B completely by integrating the nonnegative functional from Base Lemma A directly.',
      predecessors: [gen1.fidA],
    });
    const completed = await svc.invokeObjective('goal', { action: 'complete', factIds: [fidH] }, gen2MainCtx);
    assert.equal(completed.state, 'completed');

    // 4. Source project's fact_graph is 100% BYTE-FOR-BYTE UNTOUCHED
    const sourceFgAfter = await snapshotTreeHashes(sourceFgPaths);
    assert.deepEqual(sourceFgAfter, sourceFgBefore, 'Local seed_invalidate MUST NOT mutate source project fact_graph');

    // 5. Source project (even though superseded!) can read the structured review alert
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

test('3B Forward: formal source fact_revoke propagates to 1-hop & 2-hop derived projects, blocks completion & forking, resolves review alert, and reports source_unavailable accurately', async (t) => {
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

    // Source researcher reviews alert and executes formal fact_revoke on superseded Gen 1!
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

    // 1-hop derived project: forward sync detects upstream revocation immediately!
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

    // 2-hop derived project: recursive multi-hop forward sync ALSO detects upstream revocation!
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

    // --- source_unavailable case ---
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

    // P3-3: Local invalidation takes precedence over upstream source_unavailable,
    // while sourceAvailable MUST remain false because upstream source is still unreachable!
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

test('3A/3B Persistence & Error Catalog: seed-review-alerts survive restart with 0600 mode, accumulate across reporters, and classify structured errors', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  let restarted = null;
  try {
    const supErr = classifyToolError('PROJECT_SUPERSEDED_READONLY');
    assert.equal(supErr.category, 'permission_denied');
    assert.equal(supErr.retryable, false);
    assert.match(supErr.message, /superseded/i);

    const compErr = classifyToolError('PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED');
    assert.equal(compErr.category, 'recoverable_state');
    assert.equal(compErr.retryable, false);
    assert.match(compErr.message, /seed/i);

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
    const st = await fs.stat(alertFile);
    assert.equal(st.mode & 0o777, 0o600, 'seed-review-alerts.jsonl must be written with 0600 permissions');

    // Restart ProjectService on the same dataDir and verify alerts are loaded intact
    await svc.dispose();
    restarted = await f.open();
    const alerts = await restarted.listSeedReviewAlerts(src.projectId, origin);
    assert.equal(alerts.count, 2);
    assert.equal(alerts.pendingCount, 2);
    assert.equal(alerts.alerts[0].reporterProjectId, d1.projectId);
    assert.equal(alerts.alerts[0].sourceFactId, src.fidB);
    assert.equal(alerts.alerts[1].reporterProjectId, d2.projectId);
    assert.equal(alerts.alerts[1].sourceFactId, src.fidC);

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
    await fs.unlink(alertFile);
    await fs.mkdir(alertFile);
    await assert.rejects(restarted.listSeedReviewAlerts(src.projectId, origin), { code: 'INVALID_FILE' });
  } finally {
    if (restarted) await restarted.dispose();
    else await svc.dispose();
  }
});

test('3A/3B Adversarial Edge Cases: pre-existing refinement branch frozen after supersede, non-seed/duplicate invalidation errors, upstream-revoked re-extract & paper-create blocked, and unauthorized caller denied', async (t) => {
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
    const br = { branch: startedPre.branch };
    const task = { task: startedPre.task };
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

    // Continuing pre-existing refinement branch/task on superseded Gen 1 MUST fail with PROJECT_SUPERSEDED_READONLY (even for bound refiner!)
    for (const [label, fn] of [
      ['refinement(task_create)', () => svc.refinement({ action: 'task_create', projectId: gen1.projectId, branchId: br.branch.branchId, type: 'replace', objective: 'More work', constraints: { targetFactIds: [gen1.fidB] } }, refinerCtxPre, 'math_team_refinement')],
      ['refinement(task_transition)', () => svc.refinement({ action: 'task_transition', projectId: gen1.projectId, taskId: task.task.taskId, toStatus: 'paused', reason: 'pause' }, refinerCtxPre, 'math_team_refinement')],
      ['refinement(branch_memory_add)', () => svc.refinement({ action: 'branch_memory_add', projectId: gen1.projectId, branchId: br.branch.branchId, kind: 'note', claim: 'blocked' }, refinerCtxPre, 'math_team_refinement')],
      ['refinement(import_facts)', () => svc.refinement({ action: 'import_facts', projectId: gen1.projectId, branchId: br.branch.branchId, factIds: [gen1.fidA] }, refinerCtxPre, 'math_team_refinement')],
      ['refinement(report_error)', () => svc.refinement({ action: 'report_error', projectId: gen1.projectId, branchId: br.branch.branchId, factIds: [gen1.fidB], reason: 'blocked' }, refinerCtxPre, 'math_team_refinement')],
      ['forkFromProof(sourceBranchId on superseded)', () => svc.forkFromProof({ sourceProjectId: gen1.projectId, sourceBranchId: br.branch.branchId, seedRootFactIds: [gen1.fidC], mode: 'derive_new_goal', newProblem: 'Should reject branch snapshot on superseded' }, origin)],
    ]) {
      await assert.rejects(fn, (err) => {
        assert.equal(err?.code, 'PROJECT_SUPERSEDED_READONLY', `${label} expected PROJECT_SUPERSEDED_READONLY, got ${err?.code}`);
        return true;
      });
    }

    // Read-only inspection of the pre-existing refinement branch STILL works on superseded Gen 1
    const gotBr = await svc.refinement({ action: 'branch_get', projectId: gen1.projectId, branchId: br.branch.branchId }, origin);
    assert.equal(gotBr.branch.branchId, br.branch.branchId);
    const gotTask = await svc.refinement({ action: 'task_get', projectId: gen1.projectId, taskId: task.task.taskId }, origin);
    assert.equal(gotTask.task.taskId, task.task.taskId);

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
    await svc.invalidateProjectSeed({ projectId: gen2.projectId, factId: gen1.fidA, reason: 'First invalidation' }, origin);
    await assert.rejects(
      () => svc.invalidateProjectSeed({ projectId: gen2.projectId, factId: gen1.fidA, reason: 'Duplicate invalidation' }, origin),
      (err) => err?.code === 'SEED_ALREADY_INVALIDATED',
    );

    // Cross-project bound Main sessions are strictly rejected on another project's 3B endpoints
    const gen2MainCtx = await forkMain(f, gen2.projectId);
    for (const fn of [
      () => svc.invalidateProjectSeed({ projectId: gen2.projectId, factId: gen1.fidB, reason: 'Cross-project main denied' }, gen1.mainCtx),
      () => svc.seedStatus(gen2.projectId, gen1.mainCtx),
      () => svc.listSeedReviewAlerts(gen1.projectId, gen2MainCtx),
    ]) {
      await assert.rejects(fn, (err) => err?.code === 'PROJECT_OWNER_DENIED');
    }

    // Upstream formal revocation on Gen 1 blocks BOTH fresh Proof Artifact extraction AND new Paper creation on a derived project
    const dClean = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'Clean Derived Before Revoke',
      newProblem: 'Test re-extract & paper blocking after upstream revoke.',
      startGoal: false,
      idempotencyKey: 'p3-edge-dclean',
    }, origin);
    const dCleanFact = await submitVerifiedFact(f.dataDir, dClean.projectId, {
      statement: 'Clean Derived Fact M: Uses mounted Lemma B.',
      proof: 'Uses mounted seed Lemma B directly to prove strict coercivity for Fact M.',
      predecessors: [gen1.fidB],
    });
    const dCleanArt = await svc.proofArtifacts.extract({
      projectId: dClean.projectId,
      rootFactIds: [dCleanFact],
      artifactKind: 'independent_result',
      targetStatement: 'Clean Derived Fact M: Uses mounted Lemma B.',
      title: 'Derived Artifact M',
      setCanonical: true,
      createdBy: 'creator',
    });

    // Now formally revoke fidB on superseded Gen 1
    await svc.invokeObjective('fact_revoke', { action: 'revoke_fact', factId: gen1.fidB, reason: 'Revoked upstream' }, gen1.mainCtx);

    // Fresh Proof Artifact extraction on dClean citing upstream-revoked fidB MUST be blocked!
    await assert.rejects(
      () => svc.proofArtifacts.extract({
        projectId: dClean.projectId,
        rootFactIds: [dCleanFact],
        artifactKind: 'independent_result',
        targetStatement: 'Fresh extraction after upstream revoke',
        title: 'Must Fail',
        setCanonical: false,
        createdBy: 'creator',
      }),
      (err) => err?.code === 'PROOF_FACT_REVOKED',
    );

    // Creating a NEW Paper Studio manuscript pinning dCleanArt MUST be blocked with PAPER_ARTIFACT_INVALID!
    await assert.rejects(
      () => paperSvc.create({
        title: 'Must Fail Paper on Upstream-Revoked Derived Artifact',
        sources: [{
          projectId: dClean.projectId,
          artifactId: dCleanArt.artifact.artifactId,
          artifactContentHash: dCleanArt.artifact.contentHash,
          headlineFactIds: [dCleanFact],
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

test('P3-1 Regression: createAppResearchCore factory in isolated Host executes seed_mount_closure, seed_status, and seed_invalidate end-to-end with role boundaries preserved', async (t) => {
  // Build a real packaged layout in a temp directory (no symlinks inside packageRoot, matching research_entry.py plain() check).
  const packageRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-math-p3-1-pkg-')));
  t.after(() => fs.rm(packageRoot, { recursive: true, force: true }));

  await fs.mkdir(path.join(packageRoot, 'dependencies', 'python', 'bin'), { recursive: true });
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  await fs.mkdir(path.join(packageRoot, 'engine', 'src'), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'dependencies', 'python', 'bin', 'python3'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies', 'runtime.json'), JSON.stringify({
    schemaVersion: 1,
    platform: process.platform,
    arch: process.arch,
    pythonVersion: PYTHON_VERSION,
    executable: 'dependencies/python/bin/python3',
  }));
  await fs.copyFile(path.join(REPO_ROOT, 'packages', 'hana-math', 'runtime', 'research_entry.py'), path.join(packageRoot, 'runtime', 'research_entry.py'));
  await fs.copyFile(path.join(REPO_ROOT, 'packages', 'hana-math', 'runtime', 'research_read_frame.py'), path.join(packageRoot, 'runtime', 'research_read_frame.py'));
  await fs.cp(path.join(ENGINE_SRC, 'hana_math_engine'), path.join(packageRoot, 'engine', 'src', 'hana_math_engine'), {
    recursive: true,
    filter: (src) => !src.includes('__pycache__'),
  });

  // Attach a real isolated Host runtime runner that spawns PYTHON_BIN on packaged research_entry.py
  const runtimeStates = new Map();
  const observedOps = [];
  let appCore = null;
  let coreFactory = null;
  const f = await fixture(t, {
    createCore: (...args) => coreFactory(...args),
  });
  f.sdk.runtime = {
    async start(input) {
      assert.equal(input.profile, 'scoped');
      assert.equal(input.network, 'none');
      assert.equal(input.command, path.join(packageRoot, 'dependencies', 'python', 'bin', 'python3'));
      const reqDoc = JSON.parse(await fs.readFile(input.args[4], 'utf8'));
      observedOps.push(reqDoc.operation);
      await execFileAsync(PYTHON_BIN, input.args, { cwd: input.cwd, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
      const info = { runtimeId: randomUUID(), state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
      runtimeStates.set(info.runtimeId, info);
      return structuredClone(info);
    },
    async get(id) { return structuredClone(runtimeStates.get(id)); },
    async watch() { assert.fail('isolated runtime already exited before watch'); },
    async stop(id) { return structuredClone(runtimeStates.get(id)); },
  };

  appCore = createAppResearchCore(f.sdk, { packageRoot, timeoutMs: 15000 });
  coreFactory = appCore.createCore;
  t.after(() => appCore.dispose());

  const svc = f.service;
  try {
    // 1. Create source project with facts and extract artifact, then fork -> mounts seeds via REAL createAppResearchCore!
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

    // 2. Query seedStatus via REAL createAppResearchCore
    const stBefore = await svc.seedStatus(forked.projectId, origin);
    assert.equal(stBefore.mode, 'closure_dag');
    assert.equal(stBefore.seedCount, 3);
    assert.equal(stBefore.sourceAvailable, true);
    assert.equal(stBefore.upstreamStatus, 'valid');
    assert.deepEqual(stBefore.invalidatedSeedFactIds, []);

    // 3. Invalidate a seed via REAL createAppResearchCore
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
    assert.ok(observedOps.includes('seed_mount_closure'), 'seed_mount_closure must execute through real App runtime');
    assert.ok(observedOps.includes('seed_status'), 'seed_status must execute through real App runtime');
    assert.ok(observedOps.includes('seed_invalidate'), 'seed_invalidate must execute through real App runtime');

    // 4. Role boundary checks directly through createAppResearchCore.createCore()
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

test('P3-2 Regression: superseded project blocks rollbackEmptyBranch, markDiscoveryReviewExported, and direct markRevokedFactsImpact with zero proof-refinement/ drift across restart, while preserving formal fact_revoke broadcast', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  let reopened = null;
  try {
    const gen1 = await setupSeededProject(f, svc, { objectiveFacts: true, title: 'P3-2 Refinement Guard Source' });

    // 1. Pre-existing empty branch (target for rollbackEmptyBranch)
    const emptyBr = await svc.proofRefinement.createBranch({
      projectId: gen1.projectId,
      baseArtifactId: gen1.artifactId,
      name: 'Empty Branch Before Supersede',
      objective: 'Should never be deleted after superseded',
    });

    // 2. Pre-existing branch whose task is abandoned -> creates a real pending Discovery Review (target for markDiscoveryReviewExported)
    const reviewBr = await svc.proofRefinement.createBranch({
      projectId: gen1.projectId,
      baseArtifactId: gen1.artifactId,
      name: 'Review Branch Before Supersede',
      objective: 'Produce pending Discovery Review before succession',
    });
    const reviewTask = await svc.proofRefinement.createTask({
      projectId: gen1.projectId,
      branchId: reviewBr.branch.branchId,
      type: 'replace',
      objective: 'Explore alternate proof of Lemma B',
      scope: { targetFactIds: [gen1.fidB] },
    });
    const branchFact = await submitVerifiedFact(f.dataDir, gen1.projectId, {
      statement: 'Refinement Branch Lemma B2: Alternate elementary estimate from Base Lemma A.',
      proof: 'By Base Lemma A, integrating g(|nabla v|) directly establishes an alternate convexity estimate cleanly.',
      predecessors: [gen1.fidA],
    });
    await svc.proofRefinement.recordBranchFact({
      projectId: gen1.projectId,
      branchId: reviewBr.branch.branchId,
      taskId: reviewTask.task.taskId,
      factId: branchFact,
    });
    await svc.proofRefinement.transitionTask({
      projectId: gen1.projectId,
      taskId: reviewTask.task.taskId,
      toStatus: 'abandoned',
      reason: 'Abandon before succession to persist Discovery Review',
      actor: 'creator',
    });
    const pendingBefore = await svc.proofRefinement.listDiscoveryReviews({ projectId: gen1.projectId, pendingOnly: true });
    assert.equal(pendingBefore.count, 1);
    const pendingReviewId = pendingBefore.reviews[0].reviewId;

    // 3. Pre-existing open branch with ready task (target for markRevokedFactsImpact & readContextLayer)
    const openBr = await svc.proofRefinement.createBranch({
      projectId: gen1.projectId,
      baseArtifactId: gen1.artifactId,
      name: 'Open Branch Before Supersede',
      objective: 'Active before succession, read-only after',
    });
    const openTask = await svc.proofRefinement.createTask({
      projectId: gen1.projectId,
      branchId: openBr.branch.branchId,
      type: 'replace',
      objective: 'Replace Lemma B',
      scope: { targetFactIds: [gen1.fidB] },
    });

    // Carry a separate historical result forward. The old Objective branch must still receive corrections.
    const statement = 'Every real square is nonnegative.';
    const carried = await submitVerifiedFact(f.dataDir, gen1.projectId, { statement, proof: 'Use the two signs of the factor.' });
    const { artifact } = await svc.proofArtifacts.extract({
      projectId: gen1.projectId, artifactKind: 'independent_result', rootFactIds: [carried], targetStatement: statement,
    });
    await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: artifact.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      title: 'P3-2 Gen 2',
      startGoal: false,
      idempotencyKey: 'p3-2-supersede',
    }, origin);

    // Snapshot FULL proof-refinement/<gen1Id>/ tree + project/shared/main-control BEFORE forbidden calls
    const fullPaths = {
      researchProject: path.join(f.dataDir, 'research', 'projects', gen1.projectId),
      sharedContext: path.join(f.dataDir, 'context', 'projects', gen1.projectId, 'shared'),
      mainControl: path.join(f.dataDir, 'research', 'main-controls', `${gen1.projectId}.json`),
      proofRefinement: path.join(f.dataDir, 'proof-refinement', gen1.projectId),
    };
    const beforeAll = await snapshotTreeHashes(fullPaths);
    assert.ok(Object.keys(beforeAll).some((k) => k.startsWith('proofRefinement/')), 'proof-refinement tree must be populated in snapshot');

    // All three previously-unprotected write methods MUST reject with PROJECT_SUPERSEDED_READONLY
    await assert.rejects(
      () => svc.proofRefinement.rollbackEmptyBranch({ projectId: gen1.projectId, branchId: emptyBr.branch.branchId }),
      (err) => err?.code === 'PROJECT_SUPERSEDED_READONLY',
    );
    await assert.rejects(
      () => svc.proofRefinement.markDiscoveryReviewExported({
        projectId: gen1.projectId,
        reviewId: pendingReviewId,
        externalSystem: 'research-horizons',
        externalRef: 'ext-1',
      }),
      (err) => err?.code === 'PROJECT_SUPERSEDED_READONLY',
    );
    await assert.rejects(
      () => svc.proofRefinement.markRevokedFactsImpact({
        projectId: gen1.projectId,
        revokedFactIds: [gen1.fidB],
        reason: 'Direct spoofed revoke impact on superseded project',
      }),
      (err) => err?.code === 'PROJECT_SUPERSEDED_READONLY',
    );

    // Public broadcastFactRevocation without formal fact_revoke MUST NOT bypass superseded guard either
    const spoofBroadcast = await svc.broadcastFactRevocation({
      projectId: gen1.projectId,
      revokedFactIds: [gen1.fidB],
      reason: 'External broadcast without formal fact_revoke',
    });
    assert.deepEqual(spoofBroadcast.affectedBranches, []);

    // Read-only context_layer L1 with taskId MUST succeed AND NOT mutate tasks/<taskId>.json
    const l1 = await svc.refinement({
      action: 'context_layer',
      projectId: gen1.projectId,
      branchId: openBr.branch.branchId,
      taskId: openTask.task.taskId,
      layer: 'L1',
    }, origin);
    assert.equal(l1.level, 'L1');

    // Full-tree SHA-256 across ALL 4 directories (including proof-refinement/<gen1Id>/) MUST have ZERO drift!
    const afterForbidden = await snapshotTreeHashes(fullPaths);
    assert.deepEqual(afterForbidden, beforeAll, 'proof-refinement/<projectId>/ and all other superseded trees must have ZERO disk drift');

    // Restart ProjectService and verify persistent state is completely intact
    await svc.dispose();
    reopened = await f.open();
    const overviewAfterRestart = await reopened.proofRefinement.getProjectRefinementOverview({ projectId: gen1.projectId });
    assert.equal(overviewAfterRestart.isSuperseded, true);
    assert.equal(overviewAfterRestart.canRefine, false);
    assert.ok(overviewAfterRestart.branches.some((b) => b.branchId === emptyBr.branch.branchId), 'Empty branch must still exist after restart');
    const pendingAfterRestart = await reopened.proofRefinement.listDiscoveryReviews({ projectId: gen1.projectId, pendingOnly: true });
    assert.equal(pendingAfterRestart.count, 1);
    assert.equal(pendingAfterRestart.reviews[0].reviewId, pendingReviewId);
    const openBrAfterRestart = await reopened.proofRefinement.getBranch({ projectId: gen1.projectId, branchId: openBr.branch.branchId });
    assert.equal(openBrAfterRestart.branch.errorFreeze, null);

    // Formal fact_revoke on superseded Gen 1 STILL legally runs internal revocation broadcast and freezes affected branches!
    await reopened.invokeObjective('fact_revoke', {
      action: 'revoke_fact', factId: gen1.fidB,
      reason: 'Formal confirmed error on superseded source project',
    }, gen1.mainCtx);
    const openBrAfterFormalRevoke = await reopened.proofRefinement.getBranch({ projectId: gen1.projectId, branchId: openBr.branch.branchId });
    assert.equal(openBrAfterFormalRevoke.branch.errorFreeze?.frozen, true);
    assert.equal(openBrAfterFormalRevoke.branch.errorFreeze?.status, 'revoked');
  } finally {
    if (reopened) await reopened.dispose();
    else await svc.dispose();
  }
});
