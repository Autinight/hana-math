// Behavioral tests for the aligned Proof Refinement & Main Pruning architecture:
//   - Main: atomic fact_prune (leaf-only, subgoal migration/folding) & reversible fact_unprune
//     with zero human approval and zero refinement-task coupling
//   - Refiner: sole owner of Proof Refinement tasks (non-expanding smaller Main), summoned via
//     start_refinement OR Paper Studio authorize_proposal
//   - External assistant & Main locked out of refinement task execution (REFINEMENT_ORCHESTRATOR_ONLY)
//   - Narrowed refinement Worker tool surface (no gm_* or math_subgoal_read)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createProfileService } from '../packages/hana-math/profile-service.mjs';
import { REFINER_APP_TOOLS } from '../packages/hana-math/refiner-session.mjs';
import { researchToolNames, REFINEMENT_STRIPPED_WORKER_TOOLS } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerWorkflowTools } from '../packages/hana-math/workflow-tools.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const PYTHON_BIN = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';

async function dispatchRealCore(dataDir, { projectId, operation, args = {}, role = 'main', author = 'saved-main', runId = 'run-refiner-test', workerId = null, verification = null }) {
  const req = {
    schemaVersion: 1,
    requestId: randomUUID(),
    operation,
    context: { projectId, runId, role, author, ...(workerId ? { workerId } : {}) },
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
  const { stdout } = await execFileAsync(PYTHON_BIN, ['-B', '-c', script, dataDir, JSON.stringify(req)], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    maxBuffer: 8 * 1024 * 1024,
  });
  const env = JSON.parse(stdout.trim());
  if (!env.ok) {
    const err = new Error(env.error?.message || env.error?.code || 'CORE_REJECTED');
    err.code = 'RESEARCH_RUNTIME_REJECTED';
    err.operation = operation;
    err.coreError = env.error;
    throw err;
  }
  return env.result;
}

async function seedVerifiedFact(dataDir, projectId, { statement, proof, predecessors = [] }) {
  const args = { statement, proof, predecessors, glossary_introduces: {}, intuition: 'Synthetic fact', external_refs: [] };
  const prep = await dispatchRealCore(dataDir, { projectId, operation: 'prepare_submission', args, role: 'worker', author: 'worker-1', workerId: 'worker-1' });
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
      verifierSessionId: 'verifier-refiner-test',
      report: { verdict: 'correct', verification_report: { summary: 'Valid.', critical_errors: [], gaps: [] }, repair_hints: '' },
    },
  });
  assert.equal(sub.accepted, true);
  return sub.fact_id;
}

test('Refinement Worker tools drop gm_* and math_subgoal_read while normal research Worker retains them', () => {
  const normalTools = researchToolNames('worker', { refinement: false });
  const refTools = researchToolNames('worker', { refinement: true });

  for (const name of REFINEMENT_STRIPPED_WORKER_TOOLS) {
    assert.ok(normalTools.includes(name), `normal worker must retain ${name}`);
    assert.equal(refTools.includes(name), false, `refinement worker must drop ${name}`);
  }
  for (const required of ['fact_submit', 'fact_get', 'fact_search', 'fact_graph_map', 'graph_neighbors', 'math_local_memory', 'math_worker_context', 'math_worker_handoff', 'search_arxiv_theorems']) {
    assert.ok(refTools.includes(required), `refinement worker must keep ${required}`);
  }
  for (const forbidden of ['math_subgoal', 'gm_add', 'fact_revoke', 'fact_prune', 'fact_unprune', 'math_assign', 'decide_refinement_review']) {
    assert.equal(REFINER_APP_TOOLS.includes(forbidden), false, `refiner must never receive ${forbidden}`);
  }
});

test('profiles.ensureRefinerProfile auto-provisions from main when preset and preserves custom saved refiner model', async () => {
  const store = new Map();
  const agents = new Map([
    ['hana-math-main', { id: 'hana-math-main', name: 'main', state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
      plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } }],
  ]);
  const configs = new Map([
    ['hana-math-main', { agent: { name: 'main' }, models: { chat: { provider: 'anthropic', id: 'claude-opus' }, chat_thinking_level: 'high' }, tool_call_mode: 'full' }],
  ]);
  store.set('profile.role.main', { agentId: 'hana-math-main' });

  const sdk = {
    storage: { global: { get: async (k, d = null) => (store.has(k) ? structuredClone(store.get(k)) : d), set: async (k, v) => { store.set(k, structuredClone(v)); } } },
    agents: {
      list: async () => ({ agents: [...agents.values()].map((a) => structuredClone(a)) }),
      config: async ({ agentId }) => ({ config: structuredClone(configs.get(agentId)) }),
      createFromRole: async ({ roleId, id }) => {
        const row = { id, name: roleId, state: 'active', deletedAt: null, ownerPluginId: 'hana-math', visibility: 'plugin_private',
          plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId } };
        agents.set(id, row);
        configs.set(id, { agent: { name: roleId }, models: {} });
        return { ok: true, agent: structuredClone(row) };
      },
      updateConfig: async ({ agentId, partial }) => {
        const cur = configs.get(agentId) || {};
        if (partial.tool_call_mode) cur.tool_call_mode = partial.tool_call_mode;
        if (partial.models) cur.models = { ...(cur.models || {}), ...partial.models };
        configs.set(agentId, cur);
        return { ok: true };
      },
    },
  };

  const profiles = createProfileService(sdk);
  const provisioned = await profiles.ensureRefinerProfile();
  assert.equal(provisioned.role, 'refiner');
  assert.equal(provisioned.agentId, 'hana-math-refiner');
  assert.deepEqual(provisioned.model, { provider: 'anthropic', id: 'claude-opus' });
  assert.equal(provisioned.thinkingLevel, 'high');
  assert.equal(configs.get('hana-math-refiner').tool_call_mode, 'full');

  configs.get('hana-math-refiner').models.chat = { provider: 'openai', id: 'gpt-5' };
  const custom = await profiles.ensureRefinerProfile();
  assert.deepEqual(custom.model, { provider: 'openai', id: 'gpt-5' });
});

test('Main atomic fact_prune/unprune, Refiner exclusive refinement tasks, and Paper Studio authorize_proposal -> Refiner', async (t) => {
  let activeDataDir = null;
  const f = await fixture(t, {
    createCore: () => ({
      async call(binding, operation, args) {
        return dispatchRealCore(activeDataDir, {
          projectId: binding.projectId,
          operation,
          args,
          runId: binding.runId || 'run-refiner-orch',
          role: binding.role || 'main',
          author: binding.author || 'saved-main',
        });
      },
      async dispose() { return { confirmed: true }; },
    }),
  });
  activeDataDir = f.dataDir;

  const created = await f.create({ problem: 'Prove Main Theorem T cleanly.', title: 'Refiner Arch Test' });
  const projectId = created.projectId;
  const mainCtx = created.context;

  // Seed facts: A -> B -> C (old route), A -> CNew (shorter route), A -> D (dead-end leaf)
  const fidA = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Foundational Axiom A on synthetic domain.', proof: 'Given baseline assumption on domain.' });
  const fidB = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Heavy Intermediate Lemma B via spectral bound.', proof: 'Derived from Foundational Axiom A.', predecessors: [fidA] });
  const fidC = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Prove Main Theorem T cleanly.', proof: 'Derived from Heavy Intermediate Lemma B.', predecessors: [fidB] });
  const fidCNew = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Prove Main Theorem T cleanly.', proof: 'Direct variational proof from Foundational Axiom A.', predecessors: [fidA] });
  const fidDead = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Unneeded Exploratory Lemma D on side branch.', proof: 'Derived from Foundational Axiom A.', predecessors: [fidA] });

  // Register research + workflow tools
  const tools = new Map();
  const toolSdk = {
    dataDir: f.dataDir,
    tools: { async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } },
  };
  const noop = async () => ({ ok: true });
  const regResearch = await registerMathResearch(
    toolSdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop, handlesSession: () => false },
    f.service,
  );
  const disposeWf = await registerWorkflowTools(toolSdk, { projects: f.service, proofArtifacts: f.service.proofArtifacts, papers: {} });
  t.after(async () => { await disposeWf(); await regResearch.dispose(); });

  // Extract a valid Proof Artifact BEFORE Main prunes [B, C]
  const baseline = await f.service.proofArtifacts.extract({
    projectId,
    rootFactIds: [fidC],
    artifactKind: 'independent_result',
    targetStatement: 'Prove Main Theorem T cleanly.',
    title: 'Baseline Artifact v1.0',
    setCanonical: true,
    createdBy: 'creator',
  });

  // === 1. Main autonomous atomic tree pruning while Goal is ACTIVE (zero human approval!) ===
  // Create subgoals: sgOld (solved by fidC), sgDown (depends on fidC), sgDead (solved by fidDead)
  const sgOld = (await tools.get('math_subgoal').execute({ action: 'create', title: 'Old Theorem Route', dependsOnFactIds: [fidA], context: mainCtx })).details.subgoal.subgoalId;
  await tools.get('math_subgoal').execute({ action: 'solve', subgoalId: sgOld, factIds: [fidC], context: mainCtx });
  const sgDown = (await tools.get('math_subgoal').execute({ action: 'create', title: 'Downstream Corollary', dependsOnFactIds: [fidC], context: mainCtx })).details.subgoal.subgoalId;
  const sgDead = (await tools.get('math_subgoal').execute({ action: 'create', title: 'Dead Side Lemma', dependsOnFactIds: [fidA], context: mainCtx })).details.subgoal.subgoalId;
  await tools.get('math_subgoal').execute({ action: 'solve', subgoalId: sgDead, factIds: [fidDead], context: mainCtx });

  // Main CANNOT create refinement tasks (only Refiner owns refinement tasks!)
  await assert.rejects(
    () => f.service.refinement({ action: 'branch_create', projectId, baseArtifactId: baseline.artifact.artifactId, name: 'No', objective: 'No' }, mainCtx),
    { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
  );

  // Main deterministic read-only graph loop: fact_frontier -> fact_closure -> fact_diff -> fact_prune_preview
  const frontierRes = await tools.get('fact_frontier').execute({ context: mainCtx });
  assert.equal(frontierRes.isError ?? false, false, JSON.stringify(frontierRes.details));
  assert.equal(frontierRes.details.frontier_count, 3);
  assert.deepEqual(frontierRes.details.frontier.map((x) => x.fact_id).sort(), [fidC, fidCNew, fidDead].sort());

  const closureRes = await tools.get('fact_closure').execute({ fact_ids: [fidC], context: mainCtx });
  assert.equal(closureRes.isError ?? false, false, JSON.stringify(closureRes.details));
  assert.equal(closureRes.details.size, 3);
  assert.equal(closureRes.details.depth, 2);
  assert.deepEqual(closureRes.details.closure, [fidA, fidB, fidC]);

  const diffRes = await tools.get('fact_diff').execute({ left: [fidC], right: [fidCNew], context: mainCtx });
  assert.equal(diffRes.isError ?? false, false, JSON.stringify(diffRes.details));
  assert.equal(diffRes.details.shared_count, 1);
  assert.equal(diffRes.details.left_only_count, 2);
  assert.equal(diffRes.details.right_only_count, 1);
  assert.deepEqual(diffRes.details.shared, [fidA]);

  const previewRes = await tools.get('fact_prune_preview').execute({ fact_ids: [fidC], context: mainCtx });
  assert.equal(previewRes.isError ?? false, false, JSON.stringify(previewRes.details));
  assert.deepEqual(previewRes.details.prunable, [fidB, fidC]);
  assert.deepEqual(previewRes.details.shared_boundary, [fidA]);
  assert.equal(previewRes.details.count, 2);

  // Main atomically prunes previewRes.details.prunable ([fidB, fidC]) with replaced_by: [fidCNew] -> migrates subgoals cleanly!
  const pruneSub = await tools.get('fact_prune').execute({
    fact_ids: previewRes.details.prunable,
    reason: 'Replaced by direct variational proof CNew',
    replaced_by: [fidCNew],
    context: mainCtx,
  });
  assert.equal(pruneSub.isError ?? false, false, JSON.stringify(pruneSub.details));
  assert.deepEqual(pruneSub.details.pruned, [fidB, fidC]);
  assert.ok(pruneSub.details.migratedSubgoals.includes(sgDown));
  assert.ok(pruneSub.details.migratedSubgoals.includes(sgOld));

  // Main folds dead-end leaf fidDead without replaced_by -> auto-folds solved subgoal sgDead
  const pruneDead = await tools.get('fact_prune').execute({
    fact_ids: [fidDead],
    reason: 'Side branch not useful for Goal',
    replaced_by: null,
    context: mainCtx,
  });
  assert.equal(pruneDead.isError ?? false, false, JSON.stringify(pruneDead.details));
  assert.deepEqual(pruneDead.details.foldedSubgoals, [sgDead]);

  // Active fact_graph_map aligns with Main's clean tree (only fidA and fidCNew remain active!)
  const mapAfterPrune = await tools.get('fact_graph_map').execute({ context: mainCtx });
  assert.deepEqual(mapAfterPrune.details.facts.map((x) => x.fact_id).sort(), [fidA, fidCNew].sort());

  // Main searches pruned archive via fact_pruned_search and gets exact restore_requires
  const prunedSearch = await tools.get('fact_pruned_search').execute({ query: 'variational', context: mainCtx });
  assert.equal(prunedSearch.isError ?? false, false, JSON.stringify(prunedSearch.details));
  assert.equal(prunedSearch.details.total_pruned, 3);
  const hitC = prunedSearch.details.results.find((r) => r.fact_id === fidC);
  assert.ok(hitC, 'fact_pruned_search must return fidC');
  assert.deepEqual(hitC.replaced_by, [fidCNew]);
  assert.deepEqual(hitC.restore_requires, [fidB]);
  assert.equal(hitC.restorable, true);

  // Already-extracted Proof Artifact remains mathematically VALID despite [fidB, fidC] being pruned!
  const artCheck = await f.service.proofArtifacts.get({ projectId, artifactId: baseline.artifact.artifactId, refreshValidity: true });
  assert.equal(artCheck.artifact.currentValidity.status, 'valid');

  // Reversible fact_unprune restores [hitC.restore_requires..., fidC] cleanly
  const unpruneRes = await tools.get('fact_unprune').execute({
    fact_ids: [...hitC.restore_requires, fidC],
    reason: 'Restoring lemma B for comparison',
    context: mainCtx,
  });
  assert.equal(unpruneRes.isError ?? false, false, JSON.stringify(unpruneRes.details));
  assert.deepEqual(unpruneRes.details.unpruned, [fidB, fidC]);

  // === 2. Pause Goal -> Refiner exclusive execution + direct iteration from review_ready ===
  await f.service.goal('pause', { projectId }, origin);

  // External assistant calling refinement writes directly is rejected
  await assert.rejects(
    () => f.service.refinement({ action: 'branch_create', projectId, baseArtifactId: baseline.artifact.artifactId, name: 'No', objective: 'No' }, origin),
    { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
  );

  const startsBefore = f.calls.starts.length;
  const startRes = await tools.get('start_refinement').execute({
    projectId: projectId.slice(8, 14),
    baseArtifactId: null,
    objective: 'Confirmed plan: bypass heavy Lemma B',
    workerTask: 'Derive T directly from Axiom A',
    type: 'bypass',
    idempotencyKey: 'refiner-orch-001',
    detail: 'full',
    context: origin,
  });
  assert.equal(startRes.isError ?? false, false, JSON.stringify(startRes.details));
  assert.equal(startRes.details.orchestratorRole, 'refiner');
  assert.ok(startRes.details.refinerSessionId);
  assert.equal(f.calls.starts.length, startsBefore, 'start_refinement must summon refiner, NOT launch worker directly');

  const refinerCtx = {
    callToken: 'refiner-orch-tok',
    sessionId: startRes.details.refinerSessionId,
    sessionPath: startRes.details.refinerSessionPath,
  };

  // Refiner reads project facts read-only, is blocked from write/expansion tools, and submits review_ready
  assert.equal(await f.service.handlesRefiner(refinerCtx), true);
  const factGetRes = await tools.get('fact_get').execute({ fact_id: fidA, context: refinerCtx });
  assert.equal(factGetRes.isError ?? false, false);
  for (const forbidden of ['gm_add', 'math_subgoal', 'fact_revoke', 'fact_prune', 'fact_unprune', 'math_assign']) {
    await assert.rejects(() => f.service.invokeRefiner(forbidden, {}, refinerCtx), { code: 'REFINER_TOOL_DENIED' });
  }
  await f.service.proofRefinement.recordBranchFact({ projectId, branchId: startRes.details.branchId, taskId: startRes.details.taskId, factId: fidCNew });
  const refinerReview = await tools.get('submit_refinement_review').execute({
    projectId,
    branchId: startRes.details.branchId,
    taskId: startRes.details.taskId,
    candidateRootFactIds: [fidCNew],
    concludingFactId: fidCNew,
    replacementMap: null,
    detail: 'summary',
    context: refinerCtx,
  });
  assert.equal(refinerReview.isError ?? false, false, JSON.stringify(refinerReview.details));
  assert.equal(refinerReview.details.status, 'review_ready');

  // Direct feedback in Refiner chat: Refiner can launch another worker pass straight from review_ready!
  const iterRun = await f.service.refinement({
    action: 'run_worker',
    projectId,
    branchId: startRes.details.branchId,
    taskId: startRes.details.taskId,
    workerTask: 'Tighten constants based on direct user feedback',
  }, refinerCtx);
  assert.ok(iterRun.run.runId);
  for (const job of f.jobs.values()) {
    Object.assign(job, { state: 'finished', coordinatorActive: false, cleanupPending: false, runtimeCleanupPending: false, indeterminate: false, finalizing: false, coreTaskCreatePending: false, coreTaskSettlementPending: false, recoveryUnsettled: false });
  }
  // Re-submit review_ready, then Creator decides continue -> wakes Refiner
  const reReview = await tools.get('submit_refinement_review').execute({
    projectId,
    branchId: startRes.details.branchId,
    taskId: startRes.details.taskId,
    candidateRootFactIds: [fidCNew],
    concludingFactId: fidCNew,
    replacementMap: null,
    detail: 'summary',
    context: refinerCtx,
  });
  assert.equal(reReview.isError ?? false, false);
  const sendsBeforeContinue = f.calls.sends.filter((s) => s.sessionId === startRes.details.refinerSessionId).length;
  const contRes = await tools.get('decide_refinement_review').execute({
    projectId,
    taskId: startRes.details.taskId,
    decision: 'continue',
    reviewId: null,
    reviewDigest: null,
    promoteCanonical: null,
    confirm: null,
    reason: 'Also polish step 2',
    detail: 'full',
    context: origin,
  });
  assert.equal(contRes.isError ?? false, false);
  assert.equal(contRes.details.orchestratorWoken, true);
  assert.equal(f.calls.sends.filter((s) => s.sessionId === startRes.details.refinerSessionId).length, sendsBeforeContinue + 1);

  // Abandon task 1 so concurrency slot is free for Paper Studio proposal test below
  await f.service.proofRefinement.transitionTask({ projectId, taskId: startRes.details.taskId, toStatus: 'abandoned', actor: 'refiner' });

  // === 3. Paper Studio authorize_proposal immediately summons dedicated Refiner session! ===
  const paperSvc = createPaperService(f.sdk, {
    profiles: f.profiles,
    createCore: () => ({
      async call(binding, op, args) { return dispatchRealCore(f.dataDir, { projectId: binding.projectId, operation: op, args }); },
      async dispose() { return { confirmed: true }; },
    }),
    proofArtifacts: f.service.proofArtifacts,
    proofRefinement: f.service.proofRefinement,
    startRefinementFromProposal: (payload) => f.service.startRefinementFromProposal(payload),
  });
  t.after(() => paperSvc.dispose());
  const paperId = 'paper-refiner-bridge';
  await fs.mkdir(path.join(f.dataDir, 'papers', paperId), { recursive: true });
  await fs.writeFile(path.join(f.dataDir, 'papers', paperId, 'paper.json'), JSON.stringify({
    schemaVersion: 1,
    paperId,
    title: 'Synthetic Paper for Refiner Bridge',
    status: 'ready',
    currentVersion: 'v1',
    sources: [{ label: 'main', projectId, artifactId: baseline.artifact.artifactId, headlineFactIds: [fidC] }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }, null, 2));
  const propId = 'prop-0123456789ab';
  await fs.writeFile(path.join(f.dataDir, 'papers', paperId, 'REFINEMENT_PROPOSALS.json'), JSON.stringify({
    schemaVersion: 1,
    paperId,
    proposals: [{
      schemaVersion: 1,
      proposalId: propId,
      paperId,
      sourceProjectId: projectId,
      sourceArtifactId: baseline.artifact.artifactId,
      sourcePaperVersion: 'v1',
      status: 'pending_authorization',
      motivation: 'Paper section 3 spotted a direct variational shortcut bypassing Lemma B.',
      candidateArgument: 'Apply variational convexity directly to Axiom A without spectral bounds.',
      targetFactIds: [fidC],
      suggestedScope: { taskType: 'bypass', targetFactIds: [fidC], forbidFactIds: [fidB] },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
  }, null, 2));

  const authRes = await paperSvc.authorizeProposal({ paperId, proposalId: propId, authorized: true });
  assert.equal(authRes.ok, true);
  assert.ok(authRes.refinerSessionId, 'Authorizing a Paper Studio proposal must summon a dedicated Refiner session');
  assert.equal(authRes.proposal.refinementLink.refinerSessionId, authRes.refinerSessionId);
  assert.equal(authRes.branch.orchestratorRole, 'refiner');
  const propSends = f.calls.sends.filter((s) => s.sessionId === authRes.refinerSessionId);
  assert.equal(propSends.length, 1, 'Paper Studio proposal must deliver kickoff turn to summoned Refiner');
  assert.match(propSends[0].text, /authorized Paper Studio proposal/);
});
