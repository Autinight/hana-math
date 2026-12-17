import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { createResearchRuntime, scopedCallOptions } from '../packages/hana-math/runtime/research-runtime.mjs';
import { formatToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const runFile = promisify(execFile);
const PYTHON = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';

function seedFacts(sharedRoot, projectId, specs) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
ids = {}
for item in req['specs']:
    preds = [ids[p] for p in item.get('preds', [])]
    fid = fg.add(
        problem_id=req['projectId'],
        author='worker-1',
        predecessors=preds,
        glossary_introduces=item.get('glossary', {}),
        external_refs=[],
        statement=item['statement'],
        proof=item.get('proof', 'Detailed synthetic proof body.'),
    )
    ids[item['key']] = fid
sys.stdout.write(json.dumps(ids))
`;
  const out = execFileSync(PYTHON, ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, specs }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(out);
}

async function createPackagedRuntime(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref2c-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'package');
  const dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.cp(ENGINE_SRC, path.join(packageRoot, 'engine', 'src'), {
    recursive: true,
    filter: (source) => !source.includes('__pycache__') && !source.endsWith('.pyc'),
  });
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  await fs.copyFile(
    path.join(REPO_ROOT, 'packages/hana-math/runtime/research_entry.py'),
    path.join(packageRoot, 'runtime/research_entry.py'),
  );
  await fs.mkdir(path.join(packageRoot, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'dependencies/python/bin/python3'), 'software runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1,
    platform: 'darwin',
    arch: 'arm64',
    pythonVersion: '3.12.14',
    executable: 'dependencies/python/bin/python3',
  }));
  const states = new Map();
  let seq = 0;
  const sdk = {
    dataDir,
    runtime: {
      async start(input) {
        await runFile(PYTHON, input.args, { cwd: input.cwd, timeout: 20000, maxBuffer: 2 << 20 });
        const runtimeId = String(++seq).padStart(8, '0');
        const info = { runtimeId, state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
        states.set(runtimeId, info);
        return { ...info };
      },
      async get(id) { return { ...states.get(id) }; },
      async watch() { throw new Error('exited fixture must not watch'); },
      async stop(id) { return { ...states.get(id) }; },
    },
  };
  const bridge = createResearchRuntime(sdk, {
    packageRoot,
    platform: 'darwin',
    arch: 'arm64',
    timeoutMs: 20000,
    cleanupTimeoutMs: 3000,
  });
  t.after(() => bridge.dispose());
  return { base, dataDir, bridge };
}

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
    create: noop, list: noop, status: noop, assign: noop, start: noop,
    stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, mainGoal: noop,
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
  const refiner = tools.get('math_refiner');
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
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), '# Original Completed Problem\nProve Target Theorem cleanly.\n', 'utf8');

  const ids = seedFacts(sharedRoot, projectId, [
    { key: 'base', statement: 'Base Geometric Axiom.' },
    { key: 'heavy', preds: ['base'], statement: 'Heavy Spectral Lemma to bypass.' },
    { key: 'root', preds: ['heavy'], statement: 'Target Theorem (original proof via Heavy Spectral Lemma).' },
    { key: 'ext', statement: 'Unrelated sibling result.' },
  ]);

  const mainBinding = { projectId, runId: 'control-ref2c-main', role: 'main', author: 'main-agent' };
  const workerBinding = { projectId, runId: 'run-ref2c-w1', role: 'worker', author: 'worker-1', workerId: 'worker-1' };
  const callCore = async (pid, op, args) => bridge.call({ ...mainBinding, projectId: pid }, op, args);

  // Seed original project Global Memory (must remain 100% untouched throughout refinement!)
  const origGm = await bridge.call(mainBinding, 'gm_add', {
    kind: 'direction',
    claim: 'Original Goal global memory note.',
  });
  const gmBefore = await bridge.call(mainBinding, 'gm_recent', { limit: 20 });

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

  const resolveProjectState = async () => ({
    exists: true,
    state: goalRecord.state,
    goalId: goalRecord.goalId,
    completionFactIds: [...goalRecord.completion.factIds],
    completionAt: goalRecord.completion.at,
    title: 'Original Completed Project',
    problemText: '# Original Completed Problem\nProve Target Theorem cleanly.\n',
  });

  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const refinement = createProofRefinementService({ dataDir, proofArtifacts, callCore, resolveProjectState });

  // Extract baseline Canonical Proof v1.0 (3 facts: base -> heavy -> root)
  const extracted = await proofArtifacts.extract({
    projectId,
    rootFactIds: [ids.root],
    artifactKind: 'goal_proof',
    targetStatement: 'Target Theorem (original proof via Heavy Spectral Lemma).',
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

  // Track original Goal beat/event wakeups — MUST stay 0!
  const originalGoalEvents = [];
  const dispatchWorkerEvent = async (event) => {
    if (event.refinementBranchId) {
      if (event.kind === 'fact_accepted' && event.factId) {
        await refinement.recordBranchFact({
          projectId: event.projectId,
          branchId: event.refinementBranchId,
          taskId: event.refinementTaskId,
          factId: event.factId,
        });
      } else if (event.kind === 'worker_handoff' && event.refinementTaskId) {
        await refinement.recordTaskHandoff({
          projectId: event.projectId,
          taskId: event.refinementTaskId,
          handoff: event,
        });
      } else if (event.kind === 'worker_exited' && event.refinementTaskId) {
        await refinement.recordWorkerExit({
          projectId: event.projectId,
          taskId: event.refinementTaskId,
          state: event.state,
          runId: event.runId,
          workerId: event.workerId,
        });
      }
      return;
    }
    originalGoalEvents.push(event);
  };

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
  await refinement.appendBranchMemory({
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    kind: 'insight',
    claim: 'REFINEMENT_ONLY_SECRET_MEMO: direct geometric integration works.',
  });

  // 3. Start task -> attach worker run -> scoped Worker submits bypass proof through Verifier
  const started = await refinement.transitionTask({
    projectId,
    taskId: task.taskId,
    toStatus: 'running',
    reason: 'Start bypass worker',
  });
  await refinement.attachWorkerRun({
    projectId,
    taskId: task.taskId,
    workerId: 'worker-1',
    runId: 'run-ref2c-w1',
  });

  const workerScope = {
    branchId: branch.branchId,
    allowedFactIds: [...started.effectiveScope.allowedFactIds],
    forbiddenFactIds: [...started.effectiveScope.forbiddenFactIds],
  };

  const candBypass = {
    statement: 'Target Theorem (direct pure-geometry proof bypassing spectral lemma).',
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

  // Simulate Worker events emitted by research-service.mjs
  await dispatchWorkerEvent({
    kind: 'fact_accepted',
    projectId,
    workerId: 'worker-1',
    runId: 'run-ref2c-w1',
    refinementBranchId: branch.branchId,
    refinementTaskId: task.taskId,
    factId: newFactId,
  });
  await dispatchWorkerEvent({
    kind: 'worker_handoff',
    projectId,
    workerId: 'worker-1',
    runId: 'run-ref2c-w1',
    refinementBranchId: branch.branchId,
    refinementTaskId: task.taskId,
    status: 'completed',
    factIds: [newFactId],
    summary: 'Proved direct bypass theorem from base axiom.',
  });
  await dispatchWorkerEvent({
    kind: 'worker_exited',
    projectId,
    workerId: 'worker-1',
    runId: 'run-ref2c-w1',
    refinementBranchId: branch.branchId,
    refinementTaskId: task.taskId,
    state: 'failed', // even a worker failure/stop must NEVER affect original Goal!
  });

  // Transition task through validating -> review_ready (testing metrics + handoff + failure isolation)
  await refinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'validating', reason: 'Closure validation' });
  const reviewReady = await refinement.transitionTask({ projectId, taskId: task.taskId, toStatus: 'review_ready', reason: 'Ready for user review' });
  assert.equal(reviewReady.task.metrics.newFactsAdded, 1);
  assert.equal(reviewReady.task.metrics.verificationsRun, 1);
  assert.equal(reviewReady.task.lastWorkerHandoff.status, 'completed');
  assert.equal(reviewReady.task.lastWorkerExit.state, 'failed');

  const branchAfter = await refinement.getBranch({ projectId, branchId: branch.branchId });
  assert.ok(branchAfter.branch.newFactIds.includes(newFactId));

  // === ASSERT ALL 4 ORIGINAL GOAL LIFECYCLE ISOLATION INVARIANTS ===
  // (1) Original Goal NEVER received a beat/event wakeup from refinement Worker
  assert.equal(originalGoalEvents.length, 0, 'Refinement worker events must NEVER wake original Goal');

  // (2) Original Goal Global Memory NEVER received refinement branch memory OR status mutation
  const gmAfter = await bridge.call(mainBinding, 'gm_recent', { limit: 20 });
  assert.equal(gmAfter.entries.length, gmBefore.entries.length);
  const gmSearchLeak = await bridge.call(mainBinding, 'gm_search', { query: 'REFINEMENT_ONLY_SECRET_MEMO' });
  const leakHits = Object.values(gmSearchLeak.results || {}).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0);
  assert.equal(leakHits, 0);
  const origGmCheck = await bridge.call(mainBinding, 'gm_get', { id: origGm.id });
  assert.notEqual(origGmCheck.entry.status, 'verified');

  // (3) Original Goal state & persisted goal.json remain byte-identical ('completed')
  const goalBytesAfter = await fs.readFile(goalPath, 'utf8');
  assert.equal(goalBytesAfter, goalBytesBefore);
  assert.equal((await resolveProjectState()).state, 'completed');

  // (4) Original Canonical Proof closure & contentHash were NEVER implicitly modified by new branch fact!
  const canonicalAfter = await proofArtifacts.get({
    projectId,
    artifactId: extracted.artifact.artifactId,
  });
  assert.equal(canonicalAfter.artifact.isCanonical, true);
  assert.equal(canonicalAfter.artifact.contentHash, canonicalHashBefore);
  assert.deepEqual(canonicalAfter.artifact.proofManifest.closureFactIds, canonicalClosureBefore);
  assert.equal(canonicalAfter.artifact.proofManifest.closureFactIds.includes(newFactId), false);
});
