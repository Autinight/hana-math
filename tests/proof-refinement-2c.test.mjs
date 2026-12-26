import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { createProjectRefinementOrchestration } from '../packages/hana-math/project/refinement-orchestration.mjs';
import { scopedCallOptions } from '../packages/hana-math/runtime/research-runtime.mjs';
import { formatToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';
import { createPackagedRuntime } from './helpers/proof-runtime-fixture.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

test('Phase 2C: math_proof_refinement strict schema, normalizer, UI summary, and Main merge block', async (t) => {
  const calls = [];
  const tools = new Map();
  const sdk = {
    dataDir: '/tmp/hana-ref2c-schema',
    tools: {
      async register(def) {
        tools.set(def.name, def);
        return () => { tools.delete(def.name); };
      },
    },
  };
  const noop = async () => ({});
  const researchService = {
    run: noop, status: noop, setupStatus: noop, setToolMode: noop,
    result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop,
  };
  const projects = {
    create: noop, list: noop, status: noop,
    stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, invokeObjective: noop,
    refinement: async (args, ctx) => {
      calls.push({ args, ctx });
      return { ok: true, action: args.action, projectId: args.projectId };
    },
  };
  const reg = await registerMathResearch(sdk, researchService, projects);
  t.after(() => reg.dispose());

  const tool = tools.get('math_proof_refinement');
  assert.ok(tool, 'math_proof_refinement must be registered');
  assert.equal(tool.parameters.additionalProperties, false);

  // Every non-required field must accept null for strict-schema providers (GPT, etc.)
  for (const [key, spec] of Object.entries(tool.parameters.properties)) {
    if (tool.parameters.required.includes(key)) continue;
    const allowsNull = (Array.isArray(spec.type) && spec.type.includes('null'))
      || (Array.isArray(spec.anyOf) && spec.anyOf.some((s) => s?.type === 'null'));
    assert.ok(allowsNull, `math_proof_refinement.${key} must allow null`);
  }

  // Nested objects (constraints & taskBudget) MUST also be closed (additionalProperties: false) for OpenAI strict mode
  for (const nestedKey of ['constraints', 'taskBudget']) {
    const nestedSpec = tool.parameters.properties[nestedKey];
    const objBranch = (nestedSpec.anyOf || []).find((b) => b?.type === 'object');
    assert.ok(objBranch, `math_proof_refinement.${nestedKey} must have an object schema branch`);
    assert.equal(objBranch.additionalProperties, false, `math_proof_refinement.${nestedKey} must forbid additionalProperties`);
    assert.deepEqual(
      [...objBranch.required].sort(),
      Object.keys(objBranch.properties).sort(),
      `math_proof_refinement.${nestedKey} must require all declared properties (nullable for optionality)`,
    );
  }

  // Removed branch_create action must not be advertised in schema enum
  assert.ok(!tool.parameters.properties.action.enum.includes('branch_create'));

  // Normalizer absorbs snake_case aliases while preserving SPOOF_KEYS rejection
  const norm = normalizeToolInput('math_proof_refinement', {
    action: 'plan_save',
    project_id: 'project-abc',
    base_artifact_id: 'pa-1234',
    name: 'Bypass route',
    objective: 'Remove heavy intermediate lemma',
    type: 'bypass',
  });
  assert.equal(norm.projectId, 'project-abc');
  assert.equal(norm.baseArtifactId, 'pa-1234');

  const hostCtx = { sessionId: 'sess-1', sessionPath: '/tmp/s1.jsonl', agentId: 'main', callToken: 'tok-1', ownerPluginId: 'hana-math' };

  // Strict-schema provider populating all unused fields with null succeeds cleanly
  const allNullUnused = Object.fromEntries(
    Object.keys(tool.parameters.properties).map((k) => [k, null]),
  );
  const resList = await tool.execute({
    ...allNullUnused,
    action: 'branch_list',
    projectId: 'project-abc',
    context: hostCtx,
  });
  assert.equal(resList.isError, false, JSON.stringify(resList.details));
  assert.equal(calls.at(-1).args.action, 'branch_list');
  assert.equal(Object.hasOwn(calls.at(-1).args, 'branchId'), false);

  // Non-null constraints (including preferMethods/avoidMethods aliases) and taskBudget (including maxWallTimeMs alias) preserve all fields
  const refiner = tools.get('math_team_refinement');
  const resTaskAlias = await refiner.execute({
    action: 'task_create',
    projectId: 'project-abc',
    branchId: 'rb-1234567890ab',
    type: 'bypass',
    objective: 'Bypass via pure geometry',
    constraints: { preferMethods: ['pure-geometry'], avoidMethods: ['spectral'], startFactIds: null },
    taskBudget: { maxRounds: 4, maxFacts: 7, maxWallTimeMs: 120000, maxWorkers: null },
    context: hostCtx,
  });
  assert.equal(resTaskAlias.isError, false, JSON.stringify(resTaskAlias.details));
  assert.deepEqual(calls.at(-1).args.constraints, { preferredMethods: ['pure-geometry'], excludedMethods: ['spectral'] });
  assert.deepEqual(calls.at(-1).args.taskBudget, { maxRounds: 4, maxFacts: 7, timeoutSeconds: 120 });

  // Out-of-range maxRounds (65 > 64) rejected consistently at tool boundary
  const resBadRounds = await refiner.execute({
    action: 'task_create',
    projectId: 'project-abc',
    branchId: 'rb-1234567890ab',
    type: 'bypass',
    objective: 'Invalid budget',
    taskBudget: { maxRounds: 65 },
    context: hostCtx,
  });
  assert.equal(resBadRounds.isError, true);
  assert.equal(resBadRounds.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');

  // Main / model tool CANNOT transition a task to 'merged' (Canonical Pointer is user-only)
  const resMerge = await refiner.execute({
    action: 'task_transition',
    projectId: 'project-abc',
    taskId: 'rt-1',
    toStatus: 'merged',
    context: hostCtx,
  });
  assert.equal(resMerge.isError, true);
  assert.equal(resMerge.details.error.code, 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL');

  // UI summary stays compact and informative
  assert.equal(
    formatToolUiSummary('math_proof_refinement', { action: 'run_worker', projectId: 'project-abc', branchId: 'rb-1', taskId: 'rt-1' }, {}, false),
    'math_proof_refinement · run_worker · rb-1 · rt-1 · project-abc',
  );
});

test('Phase 2C: end-to-end refinement branch run & original Goal Worker lifecycle isolation', async (t) => {
  const { dataDir, bridge } = await createPackagedRuntime(t);
  const projectId = 'project-ref2c-iso';
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(sharedRoot, { recursive: true });
  const problemText = 'Target Theorem.';
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), problemText, 'utf8');

  const ids = seedFacts(sharedRoot, projectId, [
    { key: 'base', statement: 'Base Geometric Axiom.' },
    { key: 'heavy', preds: ['base'], statement: 'Heavy Spectral Lemma to bypass.' },
    { key: 'root', preds: ['heavy'], statement: problemText, proof: 'Apply the Heavy Spectral Lemma.' },
    { key: 'ext', statement: 'Unrelated sibling result.' },
  ]);

  const mainBinding = { projectId, runId: 'control-ref2c-main', role: 'main', author: 'main-agent' };
  const workerBinding = { projectId, runId: 'run-ref2c-w1', role: 'worker', author: 'Iris', workerId: 'person-' + 'a'.repeat(32) };
  const callCore = async (pid, op, args) => bridge.call({ ...mainBinding, projectId: pid }, op, args);

  // Legacy Global Memory is only available through the Python fixture, not the App bridge.
  const legacyMemory = proofCoreCaller(dataDir, mainBinding.runId, mainBinding.author);
  const origGm = await legacyMemory(projectId, 'gm_add', {
    kind: 'direction',
    claim: 'Original Goal global memory note.',
  });
  const gmBefore = await legacyMemory(projectId, 'gm_recent', { include_verified: true });
  assert.deepEqual(gmBefore.entries.map(entry => entry.id), [origGm.id]);

  // Original Goal state is 'completed' with goal.json persisted on disk
  const goalRecord = {
    schemaVersion: 1,
    projectId,
    goalId: 'goal-orig-1',
    state: 'completed',
    generation: 3,
    completion: { factIds: [ids.root], at: 1700000000000 },
  };
  const goalPath = path.join(dataDir, 'research', 'main-controls', `${projectId}.json`);
  await fs.mkdir(path.dirname(goalPath), { recursive: true });
  await fs.writeFile(goalPath, JSON.stringify(goalRecord, null, 2), 'utf8');
  const goalBytesBefore = await fs.readFile(goalPath, 'utf8');

  const resolveProjectState = async () => {
    const goal = JSON.parse(await fs.readFile(goalPath, 'utf8'));
    return {
      exists: true,
      state: goal.state,
      goalId: goal.goalId,
      completionFactIds: goal.completion.factIds,
      completionAt: goal.completion.at,
      title: 'Original Completed Project',
      problemText,
    };
  };

  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const refinement = createProofRefinementService({ dataDir, proofArtifacts, callCore, resolveProjectState });

  // Extract baseline Canonical Proof v1.0 (3 facts: base -> heavy -> root)
  const extracted = await proofArtifacts.extract({
    projectId,
    rootFactIds: [ids.root],
    artifactKind: 'goal_proof',
    targetStatement: problemText,
    title: 'Original Proof v1.0',
    setCanonical: true,
  });
  const canonicalBefore = await proofArtifacts.get({
    projectId,
    artifactId: extracted.artifact.artifactId,
  });
  assert.equal(canonicalBefore.artifact.isCanonical, true);
  const canonicalHashBefore = canonicalBefore.artifact.contentHash;
  const canonicalClosureBefore = [...canonicalBefore.artifact.proofManifest.closureFactIds];

  const { workerId, runId } = workerBinding;
  const { handleRefinementWorkerEvent } = createProjectRefinementOrchestration({
    proofRefinement: refinement,
    get: id => {
      assert.equal(id, projectId);
      return { meta: { projectId, researchers: [{ workerId }] } };
    },
    dispatch: { refinementReceipt: async () => null }, // No private-pool lease for this attached run.
  });

  // 1. Create Refinement Branch & Bypass Task forbidding heavy spectral lemma
  const { branch } = await refinement.createBranch({
    projectId,
    baseArtifactId: extracted.artifact.artifactId,
    name: 'Pure Geometry Bypass',
    objective: 'Bypass Heavy Spectral Lemma directly from Base Geometric Axiom.',
  });
  const { task } = await refinement.createTask({
    projectId,
    branchId: branch.branchId,
    type: 'bypass',
    objective: 'Prove Target Theorem directly from Base Geometric Axiom without Heavy Spectral Lemma.',
    scope: {
      startFactIds: [ids.base],
      targetFactIds: [ids.root],
      forbidFactIds: [ids.heavy],
    },
    budget: { maxRounds: 4 },
  });

  // 2. Write isolated branch memory (must NEVER enter original Goal Global Memory)
  const { entry: branchMemo } = await refinement.appendBranchMemory({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    kind: 'insight',
    claim: 'REFINEMENT_ONLY_SECRET_MEMO: direct geometric integration works.',
  });

  // 3. The task's own handoff must survive both Worker events.
  const handoff = 'Check the bypass closure before presenting it for review.';
  const started = await refinement.transitionTask({
    projectId,
    taskId: task.taskId,
    toStatus: 'running',
    reason: 'Start bypass worker',
    handoff,
  });
  await refinement.attachWorkerRun({ projectId, taskId: task.taskId, workerId, runId });

  const workerScope = {
    branchId: branch.branchId,
    allowedFactIds: [...started.effectiveScope.allowedFactIds],
    forbiddenFactIds: [...started.effectiveScope.forbiddenFactIds],
  };

  const candBypass = {
    statement: problemText,
    proof: 'Direct geometric argument using only Base Geometric Axiom.',
    predecessors: [ids.base],
    source_id: origGm.id, // Must NOT mutate original GM status!
  };
  const prep = await bridge.call(
    workerBinding, 'prepare_submission', candBypass, undefined, scopedCallOptions(undefined, workerScope),
  );
  assert.equal(prep.precheck.passed, true);

  const submitted = await bridge.call(
    workerBinding,
    'fact_submit',
    candBypass,
    {
      candidateDigest: prep.candidateDigest,
      predecessorDigests: prep.predecessorDigests,
      verifierSessionId: 'verifier-ref2c-1',
      report: {
        verdict: 'correct',
        verification_report: { summary: 'Clean pure-geometry bypass verified.', critical_errors: [], gaps: [] },
        repair_hints: '',
      },
    },
    scopedCallOptions(undefined, workerScope),
  );
  assert.equal(submitted.accepted, true);
  const newFactId = submitted.fact_id;

  assert.ok(newFactId, submitted.write_error);
  const event = {
    projectId, workerId, runId,
    refinementBranchId: branch.branchId,
    refinementTaskId: task.taskId,
  };
  await handleRefinementWorkerEvent({ ...event, kind: 'fact_accepted', factId: newFactId });
  const { task: active } = await refinement.getTask({ projectId, taskId: task.taskId });
  assert.equal(active.metrics.newFactsAdded, 1);
  assert.equal(active.metrics.verificationsRun, 1);
  assert.deepEqual(active.activeWorkerRuns.map(run => run.runId), [runId]);

  await handleRefinementWorkerEvent({ ...event, kind: 'worker_exited', state: 'failed', at: Date.now() });
  const { task: exited } = await refinement.getTask({ projectId, taskId: task.taskId });
  assert.equal(exited.lastWorkerExit.state, 'failed');
  assert.equal(exited.lastWorkerExit.runId, runId);
  assert.deepEqual(exited.activeWorkerRuns, []);
  assert.equal(exited.activeWorkerRun, null);
  assert.equal(exited.handoff, handoff);
  assert.equal(exited.status, 'running');

  // Review the accepted Fact through closure and Goal coverage checks, not the Worker exit.
  const reviewReady = await refinement.prepareCandidateReview({
    projectId, branchId: branch.branchId, taskId: task.taskId, candidateRootFactIds: [newFactId],
  });
  assert.equal(reviewReady.task.status, 'review_ready');
  assert.equal(reviewReady.task.metrics.newFactsAdded, 1);
  assert.equal(reviewReady.task.metrics.verificationsRun, 1);

  const branchAfter = await refinement.getBranch({ projectId, branchId: branch.branchId });
  assert.deepEqual(branchAfter.branch.newFactIds, [newFactId]);
  assert.deepEqual(branchAfter.branch.localMemory, [branchMemo]);

  // Main wakeups are checked at the session boundary in proof-refinement-e2e-integration.
  const gmAfter = await legacyMemory(projectId, 'gm_recent', { include_verified: true });
  assert.deepEqual(gmAfter, gmBefore);
  const gmSearchLeak = await legacyMemory(projectId, 'gm_search', { query: 'REFINEMENT_ONLY_SECRET_MEMO', include_verified: true });
  for (const channel of Object.values(gmSearchLeak.results_by_kind)) assert.deepEqual(channel.results, []);
  const origGmCheck = await legacyMemory(projectId, 'gm_get', { id: origGm.id });
  assert.notEqual(origGmCheck.entry.status, 'verified');

  // Original Goal file remains byte-identical and completed.
  const goalBytesAfter = await fs.readFile(goalPath, 'utf8');
  assert.equal(goalBytesAfter, goalBytesBefore);
  assert.equal((await resolveProjectState()).state, 'completed');

  // The new branch Fact must not modify the Canonical Proof or its closure.
  const canonicalAfter = await proofArtifacts.get({
    projectId,
    artifactId: extracted.artifact.artifactId,
  });
  assert.equal(canonicalAfter.artifact.isCanonical, true);
  assert.equal(canonicalAfter.artifact.contentHash, canonicalHashBefore);
  assert.deepEqual(canonicalAfter.artifact.proofManifest.closureFactIds, canonicalClosureBefore);
  assert.equal(canonicalAfter.artifact.proofManifest.closureFactIds.includes(newFactId), false);
});
