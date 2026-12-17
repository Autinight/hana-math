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
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { createProfileService } from '../packages/hana-math/profile-service.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { REFINER_APP_TOOLS } from '../packages/hana-math/refiner-session.mjs';
import { researchToolNames, REFINEMENT_STRIPPED_WORKER_TOOLS } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { buildWorkflowToolDefinitions, registerWorkflowTools } from '../packages/hana-math/workflow-tools.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { callerLabel, operatorKey } from '../packages/hana-math/operator-identity.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

const external = { callToken: 'external-token', sessionPath: '/fixture/external.jsonl', sessionId: 'external' };
const operator = ctx => `operator:session-${createHash('sha256').update(ctx.sessionPath).digest('hex').slice(0, 24)}`;

async function bindDirector(f) {
  const bucket = new Map();
  f.agents.push({ id: 'alpha', state: 'active', visibility: 'public', ownerPluginId: null, deletedAt: null });
  f.sdk.storage = { agent: (id = 'alpha') => id === 'alpha' ? bucket : new Map() };
  const access = createHorizonAccess(f.sdk);
  await access.bind({ agentId: 'alpha', expectedRevision: 0 });
  return access;
}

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
  for (const required of ['branch_fact_submit', 'fact_get', 'fact_search', 'branch_fact_graph_map', 'branch_graph_neighbors', 'math_branch_memory', 'math_branch_context', 'math_worker_handoff', 'search_arxiv_theorems']) {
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

async function realCoreFixture(t, options = {}) {
  let activeDataDir = null;
  const f = await fixture(t, {
    ...options,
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
  return f;
}

async function completedWorkflow(t, multiple = false, proof = 'The product of two real numbers of the same sign is nonnegative.') {
  const f = await realCoreFixture(t, { deferHistoricalWork: true });
  const { projectId, context } = await f.create({ problem: 'Prove the synthetic bound.' });
  const statement = '定理 T. For every x,\n  $x^2 \\ge 0$.';
  const root = await seedVerifiedFact(f.dataDir, projectId, { statement, proof });
  const factIds = [root];
  if (multiple) factIds.push(await seedVerifiedFact(f.dataDir, projectId, { statement: 'The bound is sharp at zero.', proof: 'Substituting zero makes both sides equal to zero.' }));
  const { goalId, generation } = await f.service.goal('status', { projectId }, origin);
  const completed = await f.service.mainGoal('complete', { projectId, goalId, generation, factIds }, context);
  assert.equal(completed.state, 'completed');
  const tools = new Map();
  const register = () => registerWorkflowTools({ dataDir: f.dataDir, tools: {
    async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); },
  } }, { projects: f.service, papers: { create: () => assert.fail('A non-canonical baseline cannot implicitly start a paper') } });
  let dispose = await register();
  t.after(() => dispose());
  async function restart() {
    await dispose();
    await f.service.dispose();
    await f.open();
    dispose = await register();
  }
  const start = (overrides = {}) => tools.get('start_refinement').execute({
    projectId, baseArtifactId: null, objective: 'Shorten the proof', workerTask: null,
    type: null, idempotencyKey: 'start-once', detail: 'summary', context: origin, ...overrides,
  });
  return { f, projectId, context, root, factIds, statement, start, tools, restart };
}

async function coverageWorkflow(t, turn) {
  const base = await completedWorkflow(t);
  const { f, start, projectId, tools } = base;
  const { branchId, taskId, refinerSessionPath, refinerSessionId } = (await start({ detail: 'full' })).details;
  const context = { sessionId: refinerSessionId, sessionPath: refinerSessionPath, callToken: 'coverage-refiner-call' };
  const candidate = await seedVerifiedFact(f.dataDir, projectId, {
    statement: 'Every real square is nonnegative, with equality only at zero.', proof: 'Split into the positive, negative and zero cases.',
  });
  await f.service.proofRefinement.recordBranchFact({ projectId, branchId, taskId, factId: candidate });
  const selection = { role: 'verifier', source: 'saved-role', agentId: 'saved-verifier', model: { provider: 'fixture-provider', id: 'fixture-model' } };
  f.agents.push({ ...f.agents[0], id: selection.agentId, plugin: { ...f.agents[0].plugin, roleId: 'verifier' } });
  const starts = [], receipts = new Map();
  const create = f.sdk.tasks.create;
  f.sdk.tasks.create = async input => {
    if (input.metadata?.role !== 'goal-coverage') return create(input);
    assert.equal(input.scope, 'session'); assert.equal(input.delivery, 'next-step'); assert.equal(input.callToken, context.callToken);
    const id = 'coverage-task-' + receipts.size;
    const row = { taskId: id, scope: input.scope, delivery: input.delivery, metadata: input.metadata, pluginId: 'hana-math',
      parentSessionId: refinerSessionId, parentSessionPath: refinerSessionPath, status: 'pending' };
    f.tasks.set(id, row); receipts.set(id, Promise.withResolvers()); return structuredClone(row);
  };
  for (const name of ['complete', 'fail']) {
    const finish = f.sdk.tasks[name];
    f.sdk.tasks[name] = async (id, result) => {
      const row = await finish(id, result); receipts.get(id)?.resolve(row); return row;
    };
  }
  const research = await createResearchService({ ...f.sdk, tasks: { ...f.sdk.tasks, list: async () => [], listSchedules: async () => [], getDelivery: async () => ({}) } }, {
    contexts: f.contexts, profiles: { getRoleModel: async role => { assert.equal(role, 'verifier'); return selection; } },
    createCore: () => assert.fail('coverage must not submit facts'), literature: { search: () => assert.fail() }, deferHistoricalWork: true,
    sessions: { start(input) {
      starts.push(input);
      const sessionId = 'coverage-verifier-' + starts.length, sessionPath = '/fixture/' + sessionId + '.jsonl';
      f.host.set(sessionPath, { sessionId, path: sessionPath, agentId: selection.agentId, namespace: 'app', ownerPluginId: 'hana-math',
        visibility: 'plugin_private', lifecycle: 'active', cwd: input.cwd, kind: input.kind });
      const caller = { sessionPath, callToken: 'coverage-report-call' };
      const done = Promise.resolve().then(async () => {
        await input.onBound({ ...selection, sessionId, sessionPath, cwd: input.cwd });
        const submit = () => research.invoke('math_coverage_report', { verdict: 'correct', repair_hints: '',
          verification_report: { summary: 'Drop the equality characterization to obtain the bound.', critical_errors: [], gaps: [] } }, caller);
        if (turn) await turn({ submit, input, research, caller }); else await submit();
        return { sessionId, state: 'completed', modelStopReason: 'stop', roundEnded: true, finalText: 'Report submitted.' };
      });
      return { done, snapshot: () => ({ sessionId }), stop: async () => ({ sessionId, state: 'stopped' }) };
    } },
  });
  t.after(() => research.dispose());
  f.research.verifyGoalCoverage = research.verifyGoalCoverage;
  const submit = (factId = candidate) => tools.get('submit_refinement_review').execute({
    projectId, branchId, taskId, candidateRootFactIds: [factId], concludingFactId: factId, replacementMap: null, detail: 'full', context,
  }).then(r => r.details);
  const merge = ({ reviewId, reviewDigest }, confirm = true) => tools.get('decide_refinement_review').execute({
    projectId, taskId, decision: 'merge_promote', reviewId, reviewDigest, promoteCanonical: true, confirm, reason: null, detail: 'full', context: origin,
  }).then(r => r.details);
  return { ...base, candidate, branchId, taskId, submit, merge, starts, receipts, research };
}

test('coverage: public submission waits for bound verifier before creator promotion', { timeout: 30000 }, async t => {
  const gate = Promise.withResolvers();
  const { submit, merge, projectId, taskId, root, statement, candidate, starts, receipts, f, research, tools } = await coverageWorkflow(t,
    async ({ submit, input, research, caller }) => {
      await gate.promise;
      const read = path => research.invoke('math_material_read', { path }, caller);
      for (const file of ['STATEMENT.md', 'PROOF.md', 'DEFINITIONS.json']) {
        assert.equal((await read(file)).content, await fs.readFile(path.join(input.cwd, file), 'utf8'));
      }
      for (const file of ['PROBLEM.md', 'CONTEXT.md', 'glossary.json', 'facts/aaaaaaaaaaaaaaaa.md']) {
        await assert.rejects(read(file), { code: 'ROLE_DENIED' });
      }
      await submit();
    });
  const pending = await submit();
  assert.equal(pending.status, 'verifying_coverage', JSON.stringify(pending.error));
  assert.equal(pending.pending, true); assert.equal(pending.requiresUserApproval, false);
  assert.equal(pending.taskId, taskId); assert.notEqual(pending.coverageTaskId, taskId); assert.equal(pending.reviewId, undefined);
  assert.equal((await submit()).coverageTaskId, pending.coverageTaskId);
  assert.equal(receipts.size, 1);
  gate.resolve();
  const row = await receipts.get(pending.coverageTaskId).promise;
  assert.equal(row.status, 'completed', row.error);
  assert.equal(row.result.status, 'review_ready'); assert.equal(row.result.requiresUserApproval, false);
  assert.equal(row.result.mergeRequiresExplicitDecision, true);
  assert.ok(row.result.metrics); assert.equal(typeof row.result.prunedCount, 'number');
  assert.equal(starts.length, 1); assert.deepEqual(starts[0].toolNames, ['math_material_read', 'math_coverage_report']);
  const read = file => fs.readFile(path.join(starts[0].cwd, file), 'utf8');
  assert.equal(await read('STATEMENT.md'), statement); assert.match(await read('PROOF.md'), /Every real square/);
  const index = JSON.parse(await read('DEFINITIONS.json'));
  assert.deepEqual(index.base.facts, [{ factId: root, statement }]); assert.ok(index.base.definitions && index.candidate.definitions);
  assert.equal(index.candidate.facts[0].factId, candidate);
  assert.doesNotMatch(JSON.stringify([starts[0].prompt, index, await read('PROOF.md')]), /product of two real numbers|Prove the synthetic bound/);
  await assert.rejects(read('PROBLEM.md'), { code: 'ENOENT' });
  assert.equal(research.handlesSession('/fixture/coverage-verifier-1.jsonl'), false);
  assert.ok((await merge(row.result, false)).error);
  const result = await merge(row.result);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  const { canonicalArtifactId } = await f.service.proofArtifacts.list({ projectId });
  const { artifact } = await f.service.proofArtifacts.get({ projectId, artifactId: canonicalArtifactId });
  assert.equal(artifact.targetStatement, statement);
  assert.equal(artifact.createdBy, operator(origin));
  const { task } = await f.service.proofRefinement.getTask({ projectId, taskId });
  assert.equal(task.statusHistory.at(-1).actor, operator(origin));
  assert.equal(task.result.contentHash, artifact.contentHash);
  assert.equal(artifact.validationSnapshot.coverageEvidence.verifierSessionId, 'coverage-verifier-1');
  assert.equal(artifact.validationSnapshot.coverageEvidence.statementExactMatch, false);
  const manage = tools.get('manage_proof_artifact');
  const full = await manage.execute({
    ...Object.fromEntries(manage.parameters.required.map(name => [name, null])),
    action: 'get', projectId, artifactId: canonicalArtifactId, detail: 'full', context: origin,
  });
  const dashboard = f.service.workspaceDashboard, guard = () => true;
  await dashboard.select(projectId, guard);
  const shown = await dashboard.getProofArtifact(canonicalArtifactId, guard);
  const overview = await dashboard.getProofRefinementState(guard);
  for (const view of [full.details, shown]) {
    assert.equal(view.artifact.contentHash, artifact.contentHash);
    assert.equal(view.artifact.validationSnapshot.coverageEvidence.statementExactMatch, false);
  }
  assert.equal(overview.tasks[0].taskId, taskId);
  const list = await dashboard.listProofArtifacts(guard);
  const papers = createPaperService(f.sdk, { proofArtifacts: f.service.proofArtifacts });
  t.after(() => papers.dispose());
  const paperId = 'paper-coverage';
  await papers.store.writePaperMeta(paperId, { schemaVersion: 1, paperId, title: 'Synthetic proof',
    sources: [{ projectId, artifactId: canonicalArtifactId, headlineFactIds: [candidate] }] });
  const status = await papers.status({ paperId });
  assert.equal(status.artifactBindings[0].validationSnapshot.coverageEvidence.statementExactMatch, false);
  for (const reply of [full, shown, list, overview, status]) {
    assert.doesNotMatch(JSON.stringify(reply), /refinerSession|verifierSession|leadSession|coverage-verifier-1/);
  }
  const visible = await f.service.refinement({ action: 'task_get', projectId, taskId }, origin);
  for (const reply of [pending, row.result, result, visible]) {
    assert.equal(reply.taskId ?? reply.task.taskId, taskId);
    assert.doesNotMatch(JSON.stringify(reply), /refinerSession|verifierSession|leadSession|coverage-verifier-1/);
  }
});

test('coverage: a newer exact review wins while the verifier is outside the lock', { timeout: 30000 }, async t => {
  const gate = Promise.withResolvers();
  const { submit, receipts, f, root, projectId, taskId, starts } = await coverageWorkflow(t, async ({ submit }) => {
    await gate.promise; await submit();
  });
  const pending = await submit();
  const exact = await submit(root);
  assert.equal(exact.status, 'review_ready', JSON.stringify(exact.error));
  assert.equal(exact.requiresUserApproval, false); assert.equal(exact.mergeRequiresExplicitDecision, true);
  gate.resolve();
  const row = await receipts.get(pending.coverageTaskId).promise;
  assert.equal(row.status, 'failed'); assert.match(row.error, /REFINEMENT_REVIEW_STALE/);
  assert.equal(starts.length, 1);
  const { task } = await f.service.proofRefinement.getTask({ projectId, taskId });
  assert.equal(task.candidateReview.reviewId, exact.reviewId);
});

test('coverage: wrong verdict and revoked candidate never change the task', { timeout: 30000 }, async t => {
  let wrong = true;
  const { submit, receipts, f, candidate, projectId, taskId } = await coverageWorkflow(t, async ({ submit, caller, research }) => {
    if (wrong) return research.invoke('math_coverage_report', { verdict: 'wrong', repair_hints: 'Check x = 0.',
      verification_report: { summary: 'Scope gap', critical_errors: [], gaps: [{ location: 'domain', issue: 'Zero missing' }] } }, caller);
    await dispatchRealCore(f.dataDir, { projectId, operation: 'fact_revoke', args: { fact_id: candidate, reason: 'Synthetic error' } });
    await submit();
  });
  const read = () => f.service.proofRefinement.getTask({ projectId, taskId });
  const before = await read();
  const first = await receipts.get((await submit()).coverageTaskId).promise;
  assert.equal(first.status, 'failed'); assert.match(first.error, /COVERAGE_NOT_ESTABLISHED.*not instructions.*Check x = 0/);
  assert.deepEqual(await read(), before);
  wrong = false;
  const second = await receipts.get((await submit()).coverageTaskId).promise;
  assert.equal(second.status, 'failed'); assert.match(second.error, /REVOKED|INVALID/);
  assert.deepEqual(await read(), before);
});

test('coverage: digest covers the audit summary and restart cannot reconstruct the branded credential', { timeout: 30000 }, async t => {
  const { submit, receipts, f, projectId, taskId, merge, branchId, candidate } = await coverageWorkflow(t);
  const row = await receipts.get((await submit()).coverageTaskId).promise;
  assert.equal(row.status, 'completed');
  const file = path.join(f.dataDir, 'proof-refinement', projectId, 'tasks', taskId + '.json');
  const persisted = await fs.readFile(file, 'utf8');
  const modified = JSON.parse(persisted);
  const evidence = modified.candidateReview.coverageVerification;
  assert.match(evidence.summary, /Drop the equality/);
  evidence.summary = 'different derivation';
  await fs.writeFile(file, JSON.stringify(modified));
  assert.equal((await merge(row.result)).error.code, 'REFINEMENT_REVIEW_STALE');
  await fs.writeFile(file, persisted);
  await f.service.dispose(); await f.open();
  const review = { projectId, taskId, decision: 'merge_promote', confirmed: true, expectedReviewId: row.result.reviewId,
    expectedReviewDigest: row.result.reviewDigest, verifierCoverageAttestation: JSON.parse(persisted).candidateReview.coverageVerification };
  await assert.rejects(f.service.proofRefinement.applyUserDecision(review), { code: 'REFINEMENT_COVERAGE_EXPIRED' });
  const again = await f.service.proofRefinement.prepareCandidateReview({ projectId, branchId, taskId, candidateRootFactIds: [candidate] });
  assert.notEqual(again.reviewId, row.result.reviewId);
  assert.equal(again.task.status, 'review_ready');
});

test('coverage: canceling the Host task during verification blocks publication', { timeout: 30000 }, async t => {
  const rechecked = Promise.withResolvers();
  const { f, submit, taskId, projectId, receipts } = await coverageWorkflow(t, async ({ submit }) => {
    await submit();
    const [id] = receipts.keys();
    await f.sdk.tasks.cancel(id, 'Canceled by host');
    const get = f.sdk.tasks.get;
    f.sdk.tasks.get = async requested => {
      const task = await get(requested);
      if (requested === id) rechecked.resolve(task);
      return task;
    };
  });
  const { coverageTaskId } = await submit();
  assert.equal((await rechecked.promise).taskId, coverageTaskId);
  await f.service.dispose();
  const task = JSON.parse(await fs.readFile(path.join(f.dataDir, 'proof-refinement', projectId, 'tasks', taskId + '.json')));
  assert.notEqual(task.status, 'review_ready');
  assert.equal(f.tasks.get(coverageTaskId).status, 'canceled');
});

test('coverage: wrong Host task owner cannot receive a pending or ready review', async t => {
  const { f, submit, starts } = await coverageWorkflow(t);
  const create = f.sdk.tasks.create;
  f.sdk.tasks.create = async input => {
    const task = await create(input);
    return input.scope === 'session' ? { ...task, parentSessionId: 'foreign' } : task;
  };
  assert.equal((await submit()).error.code, 'OWNER_UNCONFIRMED');
  assert.equal(starts.length, 0);
});

test('manage_proof_artifact derives only a null single-root goal_proof and never promotes it implicitly', async t => {
  const { tools, projectId, root, statement, start } = await completedWorkflow(t);
  const extract = (overrides = {}) => tools.get('manage_proof_artifact').execute({
    action: 'extract', projectId, artifactId: null, rootFactIds: [root], artifactKind: 'goal_proof',
    targetStatement: null, title: null, concludingFactId: null, artifactFamilyId: null, cursor: null,
    setCanonical: false, target: null, confirm: null, detail: 'full', context: origin, ...overrides,
  });
  for (const args of [{ targetStatement: '' }, { targetStatement: '  ' }, { artifactKind: 'independent_result' },
    { rootFactIds: [root, 'abcdef1234567890'] }]) {
    assert.equal((await extract(args)).details.error.code, 'WORKFLOW_INVALID_INPUT');
  }
  assert.equal((await extract({ targetStatement: 'Different theorem.' })).details.error.code, 'PROOF_TARGET_COVERAGE_UNVERIFIED');
  const derived = await extract();
  assert.equal(derived.details.ok, true, JSON.stringify(derived.details.error));
  const { artifact } = derived.details;
  assert.equal(artifact.targetStatement, statement);
  assert.equal(artifact.validationSnapshot.coverageEvidence.basis, 'goal_completion_exact_statement');
  assert.equal(derived.details.canonicalArtifactId, null);
  const blocked = await start();
  assert.equal(blocked.details.error.code, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
  assert.deepEqual(blocked.details.error.details.candidates, [artifact.artifactId]);
  assert.equal((await extract({ targetStatement: statement })).details.artifact.contentHash, artifact.contentHash);
});

test('T47 long proof extraction commits once and the authorized get reconstructs that exact version', async t => {
  const proof = 'Suppose $x\\in\\mathbb R$.\n' + '“界” $\\alpha$ '.repeat(1200)
    + '\nUse this only for $x\\ne 0$.\n' + 'Case "B". '.repeat(2100) + '\nEquality holds at $x=0$.';
  const { tools, projectId, root, context } = await completedWorkflow(t, false, proof);
  const tool = tools.get('manage_proof_artifact');
  const call = (args, ctx = origin) => tool.execute({
    ...Object.fromEntries(tool.parameters.required.map(name => [name, null])),
    projectId, detail: 'full', ...args, context: ctx,
  });
  const extract = { action: 'extract', artifactKind: 'goal_proof', rootFactIds: [root] };
  const created = await call(extract);
  assert.equal(created.details.ok, true, JSON.stringify(created.details.error));
  assert.ok(Buffer.byteLength(created.content[0].text) <= 32768);
  const { artifactId } = created.details;
  assert.ok(artifactId);
  const get = created.details.nextRead;
  assert.deepEqual(get, { action: 'get', projectId, artifactId, detail: 'full' });
  let cursor = null, text = '', version, pages = 0;
  do {
    const part = await call({ ...get, cursor });
    assert.equal(part.details.ok, true, JSON.stringify(part.details.error));
    assert.ok(Buffer.byteLength(part.content[0].text) <= 32768);
    const { readVersion, fragment, nextCursor, hasMore } = part.details;
    version ??= readVersion;
    assert.equal(readVersion, version);
    assert.equal(fragment.group, 'facts');
    assert.equal(fragment.field, 'proof');
    assert.equal(fragment.start, [...text].length);
    text += fragment.text;
    cursor = nextCursor;
    assert.equal(hasMore, !!cursor);
    if (++pages === 1) {
      assert.ok(cursor);
      assert.equal((await call({ ...get, cursor }, context)).details.error.code, 'PROJECT_OWNER_DENIED');
      assert.equal((await call({ ...get, cursor, detail: 'summary' })).details.error.code, 'READ_POSITION_INVALID');
      assert.equal((await call({ ...extract, cursor })).details.error.code, 'WORKFLOW_INVALID_INPUT');
    }
  } while (cursor);
  assert.equal(text, proof);
  assert.equal((await call({ action: 'list', detail: 'summary' })).details.count, 1);
});

test('restore summaries identify the restored proof and distinguish family from canonical pointers', async t => {
  const { tools, projectId, root } = await completedWorkflow(t);
  const manage = (args) => tools.get('manage_proof_artifact').execute({
    projectId, artifactId: null, rootFactIds: null, artifactKind: null, targetStatement: null, title: null,
    concludingFactId: null, artifactFamilyId: null, cursor: null, setCanonical: null, target: null, confirm: null,
    detail: 'summary', context: origin, ...args,
  }).then(r => r.details);
  const extract = { action: 'extract', rootFactIds: [root], artifactKind: 'goal_proof', setCanonical: false, detail: 'full' };
  const first = (await manage(extract)).artifact;
  const second = (await manage(extract)).artifact;
  const canonical = await manage({ action: 'restore', target: 'canonical', artifactId: first.artifactId, confirm: true });
  const family = await manage({ action: 'restore', target: 'family', artifactId: second.artifactId, confirm: true });
  for (const [receipt, restored, target] of [[canonical, first, 'canonical'], [family, second, 'family']]) {
    assert.equal(receipt.ok, true, JSON.stringify(receipt.error));
    assert.equal(receipt.artifactId, restored.artifactId);
    assert.equal(receipt.restoredArtifactId, restored.artifactId);
    assert.equal(receipt.target, target);
    assert.equal(receipt.artifactKind, 'goal_proof');
    assert.equal(receipt.artifactFamilyId, restored.artifactFamilyId);
    assert.equal(receipt.familyCurrentArtifactId, restored.artifactId);
    assert.equal(receipt.canonicalArtifactId, first.artifactId);
    assert.equal(receipt.isCanonical, restored.artifactId === first.artifactId);
    assert.equal(receipt.coversOriginalGoal, true);
    assert.equal(receipt.validity, 'valid');
  }
  assert.equal(canonical.previousCanonicalId, null);
  assert.equal(family.previousCanonicalId, first.artifactId);
  assert.equal(family.previousFamilyCurrentId, first.artifactId);
  const same = await manage({ action: 'restore', target: 'family', artifactId: first.artifactId, confirm: true });
  assert.equal(same.isCanonical, true, 'canonical status follows the pointer, not the requested target');
});

test('operator identity requires Host evidence for Director and falls back without revealing a locator', async t => {
  const f = await fixture(t);
  for (const ctx of [null, {}, { sessionPath: '  ' }, { sessionPath: 123 }]) {
    assert.equal(operatorKey(ctx), null);
    assert.equal(await callerLabel(f.sdk, ctx), 'operator:unknown');
  }
  assert.equal('operator:' + operatorKey(external), operator(external));
  assert.equal(await callerLabel(f.sdk, { ...external, agentId: 'alpha' }), operator(external));
  await bindDirector(f);
  assert.equal(await callerLabel(f.sdk, external), 'director:alpha');
  assert.equal(await callerLabel(f.sdk, { sessionPath: external.sessionPath }), operator(external));
  f.sdk.storage.agent = () => new Map();
  assert.equal(await callerLabel(f.sdk, { ...external, agentId: 'alpha' }), operator(external));
});

test('external and bound Director sign proof changes without transferring earlier signatures or Refiner authority', async t => {
  const { f, projectId, root, tools, start, context } = await completedWorkflow(t);
  const manage = (args, ctx) => tools.get('manage_proof_artifact').execute({
    projectId, artifactId: null, rootFactIds: null, artifactKind: null, targetStatement: null, title: null,
    concludingFactId: null, artifactFamilyId: null, cursor: null, setCanonical: null, target: null, confirm: null, detail: 'full', ...args, context: ctx,
  }).then(r => r.details);
  const extract = { action: 'extract', rootFactIds: [root], artifactKind: 'goal_proof', setCanonical: false };
  const first = await manage(extract, external);
  assert.equal(first.ok, true, JSON.stringify(first.error));
  assert.equal(first.artifact.createdBy, operator(external));
  const access = await bindDirector(f);
  const second = await manage(extract, external);
  assert.equal(second.artifact.createdBy, 'director:alpha');
  assert.equal(second.artifact.contentHash, first.artifact.contentHash);
  const restore = { action: 'restore', artifactId: first.artifact.artifactId, target: 'canonical' };
  assert.equal((await manage(restore, external)).error.code, 'PROOF_RESTORE_CONFIRMATION_REQUIRED');
  assert.equal((await manage({ ...restore, confirm: true }, external)).ok, true);
  const started = (await start({ context: external, detail: 'full' })).details;
  assert.equal(started.ok, true, JSON.stringify(started.error));
  const { branchId, taskId } = started;
  const readTask = async () => (await f.service.refinement({ action: 'task_get', projectId, taskId }, external)).task;
  assert.equal((await f.service.refinement({ action: 'branch_get', projectId, branchId }, external)).branch.createdBy, 'director:alpha');
  assert.equal((await readTask()).createdBy, 'director:alpha');
  const report = { action: 'report_error', projectId, branchId, factIds: [root], reason: 'Check the argument' };
  await assert.rejects(f.service.refinement(report, external), { code: 'REFINEMENT_ORCHESTRATOR_ONLY' });
  await f.service.refinement(report, { callToken: 'refiner-token', sessionPath: started.refinerSessionPath });
  const resolved = await f.service.refinement({ action: 'resolve_error', projectId, branchId, outcome: 'no_error' }, external);
  assert.equal(resolved.errorFreeze.resolution.actor, 'director:alpha');
  const abandon = { projectId, taskId, decision: 'abandon', confirm: true };
  await assert.rejects(f.service.decideRefinementReview(abandon, context), { code: 'PROJECT_OWNER_DENIED' });
  await f.service.decideRefinementReview({ projectId, taskId, decision: 'continue' }, external);
  await access.bind({ agentId: null, expectedRevision: 1 });
  const replay = (await start({ context: external, detail: 'full' })).details;
  assert.equal(replay.taskId, taskId);
  assert.equal(replay.task.createdBy, 'director:alpha');
  await f.service.decideRefinementReview(abandon, external);
  const task = await readTask();
  assert.equal(task.statusHistory[0].actor, 'director:alpha');
  assert.equal(task.statusHistory.at(-2).actor, 'director:alpha');
  assert.equal(task.statusHistory.at(-1).actor, operator(external));
  const { history } = await f.service.manageProofArtifact({ action: 'list', projectId }, external);
  assert.deepEqual(history.map(e => e.actor), [operator(external), 'director:alpha', 'director:alpha']);
  assert.doesNotMatch(JSON.stringify([history, task]), /external-token|external\.jsonl/);
});

async function continueWorkflow(t) {
  const { f, projectId, start, tools } = await completedWorkflow(t);
  const started = (await start({ detail: 'full' })).details;
  assert.equal(started.ok, true, JSON.stringify(started.error));
  const { taskId, branchId } = started;
  const resume = detail => tools.get('decide_refinement_review').execute({
    projectId, taskId, decision: 'continue', reviewId: null, reviewDigest: null, promoteCanonical: null,
    confirm: null, reason: 'Check step two', detail, context: origin,
  });
  const list = () => f.service.refinement({ action: 'task_list', projectId }, origin);
  const launch = (options = {}) => f.service.refinement({ action: 'run_worker', projectId, taskId, branchId, workerTask: 'Check step two', ...options },
    { callToken: 'refiner-token', sessionPath: started.refinerSessionPath });
  return { f, projectId, taskId, resume, list, started, launch };
}

test('continue: uncertain send releases the slot, reports failure in both formats and only retries explicitly', async t => {
  const { f, projectId, taskId, resume, list } = await continueWorkflow(t);
  const before = f.calls.sends.length;
  f.behavior.sendError = true;
  for (const [i, detail] of ['summary', 'full'].entries()) {
    const failed = await resume(detail);
    assert.equal(f.calls.sends.length, before + i + 1);
    assert.equal((await list()).activeTaskId, null);
    assert.equal(failed.isError, true);
    assert.equal(failed.details.ok, false);
    assert.equal(failed.details.orchestratorWoken, false);
    assert.equal(failed.details.task?.status ?? failed.details.taskStatus, 'paused');
    assert.equal(failed.details.error.category, 'recoverable_state');
    assert.equal(failed.details.error.retryable, false);
    assert.equal(failed.details.error.recovery.tool, 'math_proof_refinement');
    assert.equal(failed.details.error.recovery.action, 'task_get');
    assert.deepEqual(failed.details.error.recovery.arguments, { projectId, taskId });
    assert.match(failed.details.error.message, /continue/);
    assert.doesNotMatch(JSON.stringify(failed), /opaque send uncertainty|HOST_SEND_UNKNOWN/);
  }
  f.behavior.sendError = false;
  const retried = await resume('summary');
  assert.equal(retried.details.ok, true, JSON.stringify(retried.details.error));
  assert.equal(retried.details.orchestratorWoken, true);
  assert.equal(retried.details.taskStatus, 'running');
  assert.equal((await list()).activeTaskId, taskId);
  assert.equal(f.calls.sends.length, before + 3);
});

test('continue: a timed-out send cannot block the queue or restart the task on a late receipt', { timeout: 15000 }, async t => {
  const { f, resume, list } = await continueWorkflow(t);
  const send = f.sdk.sessions.send, sending = Promise.withResolvers(), receipt = Promise.withResolvers();
  f.sdk.sessions.send = input => { sending.resolve(input); return receipt.promise; };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = resume('summary');
  const input = await sending.promise;
  t.mock.timers.tick(10001);
  t.mock.timers.reset();
  const failed = await pending;
  assert.equal(failed.details.orchestratorWoken, false);
  assert.equal(failed.details.taskStatus, 'paused');
  receipt.resolve(await send(input));
  assert.equal((await list()).activeTaskId, null);
  f.sdk.sessions.send = send;
  assert.equal((await resume('full')).details.orchestratorWoken, true);
});

test('continue: a negative or mismatched send receipt is not a wake', async t => {
  const { f, resume, list, started } = await continueWorkflow(t);
  const sent = { accepted: true, sessionId: started.refinerSessionId, sessionPath: started.refinerSessionPath };
  for (const receipt of [
    { ...sent, accepted: false }, { ...sent, sessionId: 'other' }, { ...sent, sessionPath: '/fixture/other.jsonl' },
    { ...sent, sessionRef: { sessionId: 'other', sessionPath: sent.sessionPath } }, { ...sent, error: 'not sent' },
  ]) {
    f.sdk.sessions.send = async () => receipt;
    const result = await resume('full');
    assert.equal(result.isError, true);
    assert.equal(result.details.orchestratorWoken, false);
    assert.equal(result.details.task.status, 'paused');
    assert.equal((await list()).activeTaskId, null);
  }
});

test('continue: failed wake cannot undo a newer running transition or a worker attachment', { timeout: 15000 }, async t => {
  const { f, projectId, taskId, resume, list } = await continueWorkflow(t);
  const proof = f.service.proofRefinement;
  const transition = toStatus => proof.transitionTask({ projectId, taskId, toStatus, actor: 'refiner' });
  f.sdk.sessions.send = async () => {
    await transition('paused');
    await transition('running');
    throw new Error('unconfirmed');
  };
  const newer = await resume('full');
  assert.equal(newer.details.task.statusHistory.at(-1).actor, 'refiner');
  assert.equal(newer.details.task.status, 'running');
  assert.equal(newer.details.ok, false);
  assert.equal((await list()).activeTaskId, taskId);
  await transition('paused');
  f.sdk.sessions.send = async () => {
    await proof.attachWorkerRun({ projectId, taskId, workerId: 'worker-1', runId: 'run-in-flight' });
    throw new Error('unconfirmed');
  };
  const concurrent = await resume('full');
  assert.equal(concurrent.details.ok, false);
  assert.equal(concurrent.details.orchestratorWoken, false);
  assert.equal(concurrent.details.task.activeWorkerRun.runId, 'run-in-flight');
  assert.equal(concurrent.details.task.status, 'running');
  assert.equal((await list()).activeTaskId, taskId);
  assert.equal(f.calls.stops.length, 0);
});

test('disabled refinement slot cannot consume a task or prevent replay of an admitted run_worker', { timeout: 15000 }, async t => {
  const { f, projectId, list, launch } = await continueWorkflow(t);
  const options = { idempotencyKey: 'roster-launch' };
  const configure = enabledWorkerIds => f.service.configureWorkers({ projectId, enabledWorkerIds }, origin);
  f.research.confirmProjectAdmission = async (_id, _refs, guard) => guard();
  await configure([]);
  const before = await list();
  await assert.rejects(launch(options), { code: 'PROJECT_WORKER_DISABLED' });
  assert.deepEqual(await list(), before);
  assert.equal(f.calls.starts.length, 0);
  await configure(['worker-1']);
  const first = await launch(options);
  await configure([]);
  const replay = await launch(options);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.run.runId, first.run.runId);
  assert.equal(f.calls.starts.length, 1);
  assert.equal(f.calls.stops.length, 0);
});

for (const [workerId, priorKey] of [['worker-2', 'first-launch'], ['worker-1', 'first-launch'], ['worker-1', null]]) {
  test(`run_worker: a new key on disabled ${workerId} cannot replay worker-1's ${priorKey ? 'keyed' : 'unkeyed'} run`, { timeout: 15000 }, async t => {
    const { f, projectId, taskId, launch } = await continueWorkflow(t);
    f.research.confirmProjectAdmission = async (_id, _refs, guard) => guard();
    const first = await launch({ workerId: 'worker-1', idempotencyKey: priorKey });
    await f.service.configureWorkers({ projectId, workers: 2, enabledWorkerIds: workerId === 'worker-2' ? ['worker-1'] : [] }, origin);
    const options = { workerId, idempotencyKey: 'new-launch' };
    await assert.rejects(launch(options), { code: 'PROJECT_WORKER_DISABLED' });
    await assert.rejects(launch(options), { code: 'PROJECT_WORKER_DISABLED' });
    const { task } = await f.service.refinement({ action: 'task_get', projectId, taskId }, origin);
    assert.equal(task.activeWorkerRun.workerId, 'worker-1');
    assert.equal(task.activeWorkerRun.runId, first.run.runId);
    assert.equal(f.calls.starts.length, 1);
    assert.equal(f.calls.stops.length, 0);
  });
}

test('a refinement launch rejected by a roster change preserves the Main assignment and receipt', async t => {
  const { f, projectId, launch } = await continueWorkflow(t);
  const workerId = 'worker-1';
  await f.contexts.assignWorkerTask({ projectId, workerId, task: 'Pending main assignment' });
  const dir = path.join(f.dataDir, 'context/projects', projectId, 'workers', workerId);
  const read = () => Promise.all(['TASK.md', 'project-workspace.json'].map(file => fs.readFile(path.join(dir, file), 'utf8')));
  const before = await read();
  f.research.confirmProjectAdmission = async (_id, _refs, guard) => guard();
  f.research.startWorkerRun = async (input, ctx, options) => {
    await f.service.configureWorkers({ projectId, enabledWorkerIds: [] }, origin);
    options.assertDispatch();
  };
  await assert.rejects(launch(), { code: 'PROJECT_WORKER_DISABLED' });
  await f.service.configureWorkers({ projectId, enabledWorkerIds: [workerId] }, origin);
  assert.deepEqual(await read(), before);
});

test('continue: a parallel admission check is not evidence of a worker launch', { timeout: 15000 }, async t => {
  const { f, resume, launch, list } = await continueWorkflow(t);
  const checking = Promise.withResolvers(), release = Promise.withResolvers();
  f.research.confirmProjectAdmission = async () => {
    checking.resolve();
    await release.promise;
    throw Object.assign(new Error(), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
  };
  let admission;
  f.sdk.sessions.send = async () => {
    admission = assert.rejects(launch(), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
    await checking.promise;
    return { accepted: false };
  };
  const failed = await resume('summary');
  release.resolve();
  await admission;
  assert.equal(failed.details.taskStatus, 'paused');
  assert.equal((await list()).activeTaskId, null);
});

async function launchDuringFailedContinue({ f, projectId, taskId, resume, list, launch }, beforeRelease) {
  const sending = Promise.withResolvers(), receipt = Promise.withResolvers(), release = Promise.withResolvers();
  f.sdk.sessions.send = () => { sending.resolve(); return receipt.promise; };
  const pending = resume('full');
  await sending.promise;
  f.research.confirmProjectAdmission = async (id, _refs, guard) => { assert.equal(id, projectId); guard(); };
  f.behavior.onAdmission = () => receipt.resolve({ accepted: false });
  f.behavior.admissionGate = release;
  const launching = launch();
  try {
    const failed = await pending;
    assert.equal(failed.details.orchestratorWoken, false);
    assert.equal(failed.details.task.status, 'running');
    assert.equal((await list()).activeTaskId, taskId);
    await beforeRelease?.();
  } finally { release.resolve(); }
  return launching;
}

test('continue: a definitive rejection of the pending worker releases the failed wake slot', { timeout: 15000 }, async t => {
  const workflow = await continueWorkflow(t);
  workflow.f.behavior.admissionError = 'WORKER_BUSY';
  await assert.rejects(launchDuringFailedContinue(workflow), { code: 'WORKER_BUSY' });
  const { activeTaskId, tasks } = await workflow.list();
  assert.equal(activeTaskId, null);
  assert.equal(tasks[0].status, 'paused');
});

test('continue: a late worker rejection cannot pause a newer successful continue', { timeout: 15000 }, async t => {
  const workflow = await continueWorkflow(t);
  const { f, projectId, taskId, resume, list } = workflow;
  const send = f.sdk.sessions.send;
  f.behavior.admissionError = 'WORKER_BUSY';
  await assert.rejects(launchDuringFailedContinue(workflow, async () => {
    await f.service.proofRefinement.transitionTask({ projectId, taskId, toStatus: 'paused' });
    f.sdk.sessions.send = send;
    assert.equal((await resume('full')).details.orchestratorWoken, true);
  }), { code: 'WORKER_BUSY' });
  assert.equal((await list()).activeTaskId, taskId);
});

test('continue: an unknown launch without a run ID is not a rejection', { timeout: 15000 }, async t => {
  const workflow = await continueWorkflow(t);
  workflow.f.behavior.startError = true;
  await assert.rejects(launchDuringFailedContinue(workflow), { code: 'START_UNKNOWN' });
  assert.equal((await workflow.list()).activeTaskId, workflow.taskId);
});

test('continue: preserve an in-flight launch, but a settled old run must not strand a retry', { timeout: 15000 }, async t => {
  const workflow = await continueWorkflow(t);
  const { f, projectId, taskId, resume, list } = workflow;
  const { run } = await launchDuringFailedContinue(workflow);
  await f.service.proofRefinement.transitionTask({ projectId, taskId, toStatus: 'paused' });
  const live = await resume('full');
  assert.equal(live.details.orchestratorWoken, false);
  assert.equal(live.details.task.status, 'running');
  assert.equal(live.details.task.activeWorkerRun.runId, run.runId);
  assert.equal(f.calls.stops.length, 0);
  Object.assign(f.jobs.get(run.runId), { state: 'finished', coordinatorActive: false });
  await f.service.proofRefinement.transitionTask({ projectId, taskId, toStatus: 'paused' });
  const retry = await resume('full');
  assert.equal(retry.details.orchestratorWoken, false);
  assert.equal(retry.details.task.status, 'paused');
  assert.equal((await list()).activeTaskId, null);
});

async function planTool(t, f, projectId) {
  const tools = new Map();
  const noop = async () => ({});
  const reg = await registerMathResearch({ dataDir: f.dataDir, tools: {
    async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); },
  } }, { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop }, f.service);
  t.after(() => reg.dispose());
  return async (args, context = origin, name = 'math_proof_refinement') => {
    const tool = tools.get(name);
    const empty = Object.fromEntries(tool.parameters.required.map(key => [key, null]));
    return (await tool.execute({ ...empty, ...(name === 'math_proof_refinement' && { projectId }), ...args, context })).details;
  };
}

async function planFixture(t, options) {
  const f = await realCoreFixture(t, options);
  const costs = { Talent: 3, Iris: 1, Rowan: 1, Sage: 2 };
  if (options?.privatePool) {
    const pool = createPrivatePool(f.sdk);
    for (const [romanName, cost] of Object.entries(costs)) await pool.saveProfile({ expectedRevision: 0, changes: {
      displayName: '不公开', romanName, model: { provider: 'fixture-provider', id: 'fixture-model' }, cost,
    } }, { actor: 'operator', guard() {} });
  }
  const { projectId, context } = await f.create({ problem: 'Prove the synthetic bound.',
    ...(options?.privatePool && { researchers: Object.keys(costs), capacity: 4 }) });
  const targetStatement = 'Every real square is nonnegative.';
  const root = await seedVerifiedFact(f.dataDir, projectId, { statement: targetStatement, proof: 'Consider the two possible signs of the factor.' });
  const extract = { projectId, artifactKind: 'independent_result', rootFactIds: [root], targetStatement };
  const { artifact } = await f.service.proofArtifacts.extract(extract);
  const save = { action: 'plan_save', baseArtifactId: artifact.artifactId, contentHash: artifact.contentHash,
    name: 'Short proof', objective: 'Use a direct argument', type: 'bypass', workerTask: 'Avoid case splitting' };
  return { f, projectId, context, root, extract, artifact, save, call: await planTool(t, f, projectId) };
}

async function workerPlan(t, maxWorkers, behavior = {}) {
  const { f, projectId, save, call } = await planFixture(t, { multiWorker: true, ...behavior });
  const { planId } = await call({ ...save, ...(maxWorkers ? { taskBudget: { maxWorkers } } : {}) });
  await f.service.goal('pause', { projectId }, origin);
  if (!behavior.privatePool) await f.service.configureWorkers({ projectId, workers: 3 }, origin);
  const started = await call({ action: 'plan_start', planId });
  assert.equal(started.status, 'started', JSON.stringify(started.error));
  const { branchId, taskId } = started;
  const { branch: { leadSession } } = await f.service.proofRefinement.getBranch({ projectId, branchId });
  const refiner = { ...origin, sessionId: leadSession.sessionId, sessionPath: leadSession.sessionPath };
  const input = (workerId, idempotencyKey) => ({ action: 'run_worker', projectId, branchId, taskId,
    ...(behavior.privatePool ? { researcher: workerId } : { workerId }),
    workerTask: save.workerTask, ...(idempotencyKey ? { idempotencyKey } : {}) });
  const launch = (...args) => f.service.refinement(input(...args), refiner);
  const stop = (options = {}) => f.service.refinement({ action: 'stop_worker', projectId, taskId, ...options }, origin);
  const read = async () => (await f.service.refinement({ action: 'task_get', projectId, taskId }, origin)).task;
  const tool = behavior.privatePool ? 'math_team_refinement' : 'math_refiner';
  return { f, projectId, taskId, branchId, started, call, save, read, launch, stop, dispatch: (...args) => call(input(...args), refiner, tool),
    bound: (args, name = tool) => call(args, refiner, name) };
}

const budgetBusy = { code: 'REFINEMENT_WORKER_BUDGET_BUSY' };

test('worker budget: plan_save maxWorkers=1 rejects a second slot before launch or task transition', async t => {
  const { f, projectId, taskId, read, dispatch, launch, stop } = await workerPlan(t, 1);
  const first = await dispatch('worker-1', 'first');
  assert.ok(first.run?.runId, JSON.stringify(first.error));
  const second = await dispatch('worker-2', 'second');
  assert.equal(second.error?.code, budgetBusy.code);
  assert.equal(second.error.category, 'recoverable_state');
  assert.match(second.error.message, /maxWorkers/);
  assert.equal((await dispatch('worker-1', 'first')).idempotentReplay, true);
  await f.service.proofRefinement.transitionTask({ projectId, taskId, toStatus: 'paused' });
  await assert.rejects(launch('worker-2', 'second'), budgetBusy);
  const task = await read();
  assert.equal(task.status, 'paused');
  assert.deepEqual(task.activeWorkerRuns, [task.activeWorkerRun]);
  assert.equal(task.activeWorkerRun.runId, first.run.runId);
  assert.equal(task.metrics.workerRuns, 1);
  assert.equal(f.calls.starts.length, 1);
  assert.equal((await stop()).runId, first.run.runId);
  assert.equal((await launch('worker-2', 'second')).workerId, 'worker-2');
});

test('worker budget: simultaneous dispatches on different slots share one admission limit', async t => {
  const { f, launch, read } = await workerPlan(t, 1);
  const results = await Promise.allSettled([launch('worker-1'), launch('worker-2')]);
  assert.equal(f.calls.starts.length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, budgetBusy.code);
  assert.equal((await read()).activeWorkerRun.runId, results.find(r => r.status === 'fulfilled').value.run.runId);
});

test('worker budget: default two, targeted stops, idempotent attachment and late exits', async t => {
  const { f, projectId, taskId, branchId, launch, stop, read } = await workerPlan(t);
  const proof = f.service.proofRefinement;
  const a = (await launch('worker-1', 'one')).run;
  const b = (await launch('worker-2', 'two')).run;
  const both = await read();
  assert.equal(both.budget.maxWorkers, 2);
  assert.equal(both.activeWorkerRun, null);
  assert.deepEqual(both.activeWorkerRuns.map(r => r.runId), [a.runId, b.runId]);
  assert.ok(both.activeWorkerRuns.every(r => Number.isFinite(Date.parse(r.startedAt))));
  await proof.attachWorkerRun({ projectId, taskId, workerId: a.workerId, runId: a.runId });
  assert.deepEqual(await read(), both);
  await assert.rejects(launch('worker-3'), budgetBusy);
  assert.equal((await launch('worker-1', 'one')).run.runId, a.runId);
  await assert.rejects(stop({ workerId: a.workerId }), { code: 'REFINEMENT_WORKER_RUN_ID_REQUIRED' });
  await assert.rejects(stop({ runId: a.runId, workerId: b.workerId }), { code: 'REFINEMENT_WORKER_MISMATCH' });
  const other = await proof.createTask({ projectId, branchId, type: 'replace', objective: 'Another task' });
  await proof.attachWorkerRun({ projectId, taskId: other.task.taskId, workerId: a.workerId, runId: a.runId });
  await assert.rejects(stop({ taskId: other.task.taskId, runId: a.runId }), { code: 'REFINEMENT_WORKER_MISMATCH' });
  assert.equal(f.calls.stops.length, 0);
  await stop({ runId: a.runId });
  assert.equal((await read()).activeWorkerRun.runId, b.runId);
  const c = (await launch('worker-1')).run;
  await proof.recordWorkerExit({ projectId, taskId, runId: a.runId, workerId: a.workerId, state: 'finished' });
  await proof.recordWorkerExit({ projectId, taskId, state: 'finished' });
  assert.deepEqual((await read()).activeWorkerRuns.map(r => r.runId), [b.runId, c.runId]);
  assert.equal(f.calls.starts.length, 3);
});

test('worker budget: stop requests, handoff and incomplete cleanup still occupy a slot until settled', async t => {
  const { f, projectId, taskId, launch, stop, read } = await workerPlan(t, 1, { stopIgnores: new Set(['worker-1']) });
  const { run: { runId, workerId } } = await launch('worker-1');
  assert.equal((await stop()).workerStop.state, 'running');
  assert.equal((await read()).activeWorkerRun.runId, runId);
  await f.service.proofRefinement.recordTaskHandoff({ projectId, taskId, handoff: { runId, workerId, status: 'done' } });
  assert.equal((await read()).activeWorkerRun.runId, runId);
  Object.assign(f.jobs.get(runId), { state: 'finished', coordinatorActive: false, cleanupPending: true });
  await assert.rejects(launch('worker-2'), budgetBusy);
  f.jobs.get(runId).cleanupPending = false;
  assert.deepEqual((await read()).activeWorkerRuns, [], 'a graceful stop may settle without a worker_exited event');
  const next = await launch('worker-2');
  const task = await read();
  assert.deepEqual(task.activeWorkerRuns.map(r => r.runId), [next.run.runId]);
  assert.equal(task.metrics.workerRuns, 2);
});

test('worker budget: legacy single receipt, unknown status and failed continue preserve the remaining live run', async t => {
  const { f, projectId, taskId, launch, read } = await workerPlan(t, 2);
  const a = (await launch('worker-1')).run;
  const file = path.join(f.dataDir, 'proof-refinement', projectId, 'tasks', `${taskId}.json`);
  const legacy = JSON.parse(await fs.readFile(file));
  delete legacy.activeWorkerRuns;
  await fs.writeFile(file, JSON.stringify(legacy));
  assert.deepEqual((await read()).activeWorkerRuns, [legacy.activeWorkerRun]);
  const b = (await launch('worker-2')).run;
  const status = f.research.projectWorkerStatus;
  f.research.projectWorkerStatus = async (id, rid) => {
    if (rid === a.runId) throw new Error('unavailable');
    return status(id, rid);
  };
  await assert.rejects(launch('worker-3'), budgetBusy);
  f.research.projectWorkerStatus = status;
  // The most recently launched worker has settled, but the first is still live.
  Object.assign(f.jobs.get(b.runId), { state: 'finished', coordinatorActive: false });
  f.behavior.sendError = true;
  const retry = async () => {
    await f.service.proofRefinement.transitionTask({ projectId, taskId, toStatus: 'paused' });
    return f.service.decideRefinementReview({ projectId, taskId, decision: 'continue' }, origin);
  };
  assert.equal((await retry()).task.status, 'running');
  Object.assign(f.jobs.get(a.runId), { state: 'finished', coordinatorActive: false });
  assert.equal((await retry()).task.status, 'paused');
});

test('worker budget: task_get sees both live runs when the old task file recorded just the last one', async t => {
  const { f, projectId, taskId, launch, read } = await workerPlan(t, 2);
  const a = (await launch('worker-1')).run;
  const b = (await launch('worker-2')).run;
  const file = path.join(f.dataDir, 'proof-refinement', projectId, 'tasks', `${taskId}.json`);
  const saved = JSON.parse(await fs.readFile(file));
  saved.activeWorkerRun = saved.activeWorkerRuns.at(-1);
  delete saved.activeWorkerRuns;
  const legacy = JSON.stringify(saved);
  await fs.writeFile(file, legacy);
  const task = await read();
  assert.deepEqual(task.activeWorkerRuns.map(r => r.runId).sort(), [a.runId, b.runId].sort());
  assert.equal(task.activeWorkerRun, null);
  assert.equal(task.metrics.workerRuns, 2);
  assert.equal(await fs.readFile(file, 'utf8'), legacy);
});

for (const force of [false, true]) {
  test(`refinement project stop: pending receipt targets only this run (force=${force})`, { timeout: 15000 }, async t => {
    const { f, projectId, launch, read } = await workerPlan(t, 1, { stopIgnores: new Set(['worker-1']) });
    const old = (await launch('worker-1')).run;
    Object.assign(f.jobs.get(old.runId), { state: 'finished', coordinatorActive: false });
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    Object.assign(f.behavior, { startGate: gate, onAdmission: entered.resolve });
    const starting = launch('worker-1', 'pending');
    await entered.promise;
    try {
      await f.service.stop({ projectId, force }, origin);
      assert.deepEqual(f.calls.stops, []);
    } finally { gate.resolve(); }
    const { run } = await starting;
    assert.deepEqual(f.calls.stops, [{ projectId, runId: run.runId, options: { force } }]);
    assert.equal(run.state, force ? 'stopped' : 'running');
    if (!force) {
      assert.equal((await read()).activeWorkerRun.runId, run.runId);
      await assert.rejects(launch('worker-2'), budgetBusy);
      await f.service.stop({ projectId, force: true }, origin);
      assert.deepEqual(f.calls.stops[1], { projectId, runId: run.runId, options: { force: true } });
    }
    assert.deepEqual((await read()).activeWorkerRuns, []);
    assert.equal((await launch('worker-1', 'pending')).run.runId, run.runId);
    assert.equal((await launch('worker-1', 'next')).run.state, 'running');
    assert.equal(f.calls.starts.length, 3);
    assert.equal(f.calls.stops.length, force ? 1 : 2);
  });
}

for (const knownRun of [false, true]) {
  test(`refinement project stop: launch error ${knownRun ? 'with' : 'without'} a run ID`, { timeout: 15000 }, async t => {
    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    const { f, projectId, launch, read } = await workerPlan(t, 1, {
      startGate: gate, onAdmission: entered.resolve, startError: true, knownRun,
    });
    const pending = assert.rejects(launch('worker-1', 'error'), { code: 'START_UNKNOWN' });
    await entered.promise;
    try { await f.service.stop({ projectId, force: true }, origin); } finally { gate.resolve(); }
    await pending;
    const [runId] = f.jobs.keys();
    assert.deepEqual(f.calls.stops, knownRun ? [{ projectId, runId, options: { force: true } }] : []);
    if (knownRun) {
      assert.equal((await launch('worker-1', 'error')).run.runId, runId);
      assert.deepEqual((await read()).activeWorkerRuns, []);
    } else {
      assert.deepEqual((await read()).pendingWorkerIds, ['worker-1']);
      await assert.rejects(launch('worker-2'), budgetBusy);
    }
    assert.equal(f.calls.starts.length, 1);
  });
}

test('refinement project stop: a late receipt honors force escalation after caller timeout', { timeout: 15000 }, async t => {
  const entered = Promise.withResolvers(), gate = Promise.withResolvers(), launched = Promise.withResolvers();
  const { f, projectId, launch, read } = await workerPlan(t, 1, {
    startGate: gate, onAdmission: entered.resolve, onAfterRefinementWorkerLaunch: launched.resolve,
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = assert.rejects(launch('worker-1', 'timeout-stop'), { code: 'PROJECT_CONTROL_TIMEOUT' });
  await entered.promise;
  t.mock.timers.tick(10001);
  t.mock.timers.reset();
  await pending;
  try {
    await f.service.stop({ projectId }, origin);
    await f.service.stop({ projectId, force: true }, origin);
  } finally { gate.resolve(); }
  const { runId } = await launched.promise;
  assert.deepEqual(f.calls.stops, [{ projectId, runId, options: { force: true } }]);
  assert.deepEqual((await read()).activeWorkerRuns, []);
  assert.equal((await launch('worker-1', 'timeout-stop')).run.runId, runId);
  assert.equal(f.calls.starts.length, 1);
});

test('refinement project stop: a slow first stop cannot double-stop a late receipt or hit a later launch', { timeout: 15000 }, async t => {
  const { f, projectId, launch, read } = await workerPlan(t, 3);
  const first = (await launch('worker-1')).run;
  const entered = Promise.withResolvers(), gate = Promise.withResolvers();
  Object.assign(f.behavior, { startGate: gate, onAdmission: entered.resolve });
  const starting = launch('worker-2');
  await entered.promise;
  const blocked = Promise.withResolvers(), resume = Promise.withResolvers(), stop = f.research.stopProjectWorker;
  f.research.stopProjectWorker = async (id, runId, options) => {
    if (runId === first.runId) { blocked.resolve(); await resume.promise; }
    return stop(id, runId, options);
  };
  const stopping = f.service.stop({ projectId }, origin);
  await blocked.promise;
  gate.resolve();
  let second, third;
  try {
    second = (await starting).run;
    third = (await launch('worker-3')).run;
  } finally { resume.resolve(); await stopping; }
  assert.deepEqual(f.calls.stops.map(s => s.runId).sort(), [first.runId, second.runId].sort());
  assert.equal((await read()).activeWorkerRun.runId, third.runId);
});

test('worker budget: a late receipt after timeout stays reserved and can be replayed without redispatch', { timeout: 15000 }, async t => {
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const { f, launch, read } = await workerPlan(t, 1, { admissionGate: gate, onAdmission: entered.resolve });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = assert.rejects(launch('worker-1', 'timeout'), { code: 'PROJECT_CONTROL_TIMEOUT' });
  await entered.promise;
  t.mock.timers.tick(10001);
  t.mock.timers.reset();
  await pending;
  try {
    await assert.rejects(launch('worker-2'), budgetBusy);
  } finally { gate.resolve(); }
  const replay = await launch('worker-1', 'timeout');
  assert.equal(replay.idempotentReplay, true);
  assert.equal((await read()).activeWorkerRun.runId, replay.run.runId);
  assert.equal(f.calls.starts.length, 1);
});

test('worker budget: crash gap counts before attach and same-key recovery does not double count', async t => {
  let crash = true;
  const { f, launch, read } = await workerPlan(t, 1, { onAfterRefinementWorkerLaunch() {
    if (!crash) return;
    crash = false;
    throw Object.assign(new Error(), { code: 'CRASH', simulateProcessCrash: true });
  } });
  await assert.rejects(launch('worker-1', 'crash'), { code: 'CRASH' });
  await assert.rejects(launch('worker-2'), budgetBusy);
  const recovered = await launch('worker-1', 'crash');
  assert.equal(recovered.recoveredFromCrash, true);
  assert.equal((await read()).activeWorkerRun.runId, recovered.run.runId);
  assert.equal((await read()).metrics.workerRuns, 1);
  assert.equal(f.calls.starts.length, 1);
});

for (const knownRun of [false, true]) {
  test(`worker budget: definite refusal releases, unknown start (${knownRun ? 'with' : 'without'} run ID) reserves`, async t => {
    const { f, launch, stop, read } = await workerPlan(t, 1, { admissionError: 'WORKER_BUSY' });
    await assert.rejects(launch('worker-1'), { code: 'WORKER_BUSY' });
    Object.assign(f.behavior, { admissionError: null, startError: true, knownRun });
    await assert.rejects(launch('worker-2', 'uncertain'), { code: 'START_UNKNOWN' });
    f.behavior.startError = false;
    const task = await read();
    if (knownRun) assert.equal(task.activeWorkerRuns[0]?.runId, [...f.jobs.keys()][0]);
    else assert.deepEqual(task.pendingWorkerIds, ['worker-2']);
    await assert.rejects(launch('worker-1'), budgetBusy);
    assert.equal(f.calls.starts.length, 2);
    if (knownRun) {
      const [runId] = f.jobs.keys();
      assert.equal((await launch('worker-2', 'uncertain')).run.runId, runId);
      await stop({ runId });
      await launch('worker-1');
    }
  });
}

test('refinement plans: active Goal and Worker stay untouched; only the creator can start once after settlement', async t => {
  const { f, projectId, context, root, artifact, save, call } = await planFixture(t);
  await f.service.assign({ task: 'Continue the original research' }, context);
  const run = await f.service.start({ projectId }, context);
  const dir = path.join(f.dataDir, 'proof-refinement', projectId);
  const memory = path.join(f.dataDir, 'context', 'projects', projectId, 'shared', 'global_memory');
  const snapshot = async () => Promise.all([
    ...['sessions', 'sends', 'starts', 'stops', 'schedules', 'unschedules'].map(k => f.calls[k].length),
    fs.readFile(path.join(f.dataDir, 'research', 'main-controls', `${projectId}.json`)),
    fs.readFile(path.join(f.dataDir, 'research', 'projects', projectId, 'project.json')),
    fs.readFile(path.join(f.dataDir, 'proof-artifacts', projectId, 'index.json')),
    ...(await fs.readdir(memory)).sort().map(async file => [file, await fs.readFile(path.join(memory, file))]),
  ]);
  const before = await snapshot();
  const ensure = f.profiles.ensureRefinerProfile;
  f.profiles.ensureRefinerProfile = async () => assert.fail('planning must not provision a Refiner');
  const input = { ...save, taskBudget: { maxWorkers: 1 }, constraints: { targetFactIds: [root] } };
  const [draft, duplicate] = await Promise.all([call(input), call(input, external)]);
  assert.match(draft.planId, /^rp-[a-f0-9]{64}$/, JSON.stringify(draft.error));
  assert.deepEqual(duplicate, draft);
  assert.equal(draft.contentHash, artifact.contentHash);
  assert.equal(draft.workspaceGeneration, 1);
  const get = { action: 'plan_get', planId: draft.planId }, start = { ...get, action: 'plan_start' };
  assert.deepEqual(await call(get), draft);
  for (const args of [input, get, start]) {
    assert.equal((await call(args, context)).error.code, 'PROJECT_OWNER_DENIED');
    assert.equal((await call(args, { ...origin, principal: { kind: 'app' } })).error.code, 'PROJECT_OWNER_DENIED');
  }
  assert.equal((await call({ ...start, objective: 'Override' })).error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal((await call(start)).error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await fs.readdir(dir), ['plans']);
  assert.equal((await f.service.goal('status', { projectId }, origin)).state, 'active');
  assert.equal(f.jobs.get(run.runId).state, 'running');
  f.profiles.ensureRefinerProfile = ensure;
  await f.service.goal('pause', { projectId }, origin);
  assert.equal((await call(start)).error.code, 'PROJECT_WORKER_UNSETTLED');
  assert.deepEqual(await fs.readdir(dir), ['plans']);
  Object.assign(f.jobs.get(run.runId), { state: 'finished', coordinatorActive: false });
  const [first, second] = await Promise.all([call(start), call(start)]);
  assert.equal(first.status, 'started', JSON.stringify(first.error));
  assert.ok(first.refinerSessionId);
  assert.equal(first.refinerSessionId, second.refinerSessionId);
  assert.equal((await call(start)).idempotentReplay, true);
  assert.equal(f.calls.sessions.length, before[0] + 1);
  assert.equal(f.calls.sends.length, before[1] + 1);
  assert.equal(f.calls.starts.length, before[2]);
  assert.equal((await f.service.proofRefinement.listBranches({ projectId })).total, 1);
  const tasks = await f.service.proofRefinement.listTasks({ projectId });
  assert.equal(tasks.total, 1);
  assert.equal(tasks.activeTaskId, null);
  const { task } = await f.service.proofRefinement.getTask({ projectId, taskId: first.taskId });
  assert.equal(task.type, save.type);
  assert.equal(task.budget.maxWorkers, 1);
  assert.equal(task.objective, save.objective);
  assert.equal(task.baseArtifactId, artifact.artifactId);
  const refiner = { ...origin, sessionId: first.refinerSessionId, sessionPath: first.refinerSessionPath };
  for (const args of [input, get, start]) assert.equal((await call(args, refiner)).error.code, 'REFINER_TOOL_DENIED');
  assert.deepEqual(await call(get), draft);
});

test('refinement plans: retry reuses the committed branch when the Goal resumes before task creation', async t => {
  const { f, projectId, save, call } = await planFixture(t);
  const { planId } = await call(save);
  const start = { action: 'plan_start', planId };
  const goal = action => f.service.goal(action, { projectId }, origin);
  await goal('pause');
  const sessions = f.calls.sessions.length;
  const rename = fs.rename;
  let branchId;
  // Resume after the branch receipt is durable, before createTask checks the live Goal.
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (!to.startsWith(path.join(f.dataDir, 'idempotency') + path.sep)) return;
    const receipt = JSON.parse(await fs.readFile(to, 'utf8'));
    if (receipt.key === `${planId}:branch` && receipt.status === 'completed') {
      branchId = receipt.result.branch.branchId;
      await goal('resume');
    }
  });
  syncBuiltinESMExports();
  try { assert.equal((await call(start)).error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE'); }
  finally { hook.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(branchId);
  assert.equal((await call(start)).error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
  assert.equal((await f.service.proofRefinement.listTasks({ projectId })).total, 0);
  assert.equal(f.calls.sessions.length, sessions);

  await goal('pause');
  const resumed = await call(start, external);
  assert.equal(resumed.status, 'started', JSON.stringify(resumed.error));
  assert.equal(resumed.branchId, branchId);
  const { branch } = await f.service.proofRefinement.getBranch({ projectId, branchId });
  const { task } = await f.service.proofRefinement.getTask({ projectId, taskId: resumed.taskId });
  assert.equal(branch.createdBy, operator(origin));
  assert.equal(task.createdBy, operator(external));
  const replay = await call(start);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.taskId, resumed.taskId);
  assert.equal(replay.refinerSessionId, resumed.refinerSessionId);
  assert.equal(f.calls.sessions.length, sessions + 1);
  assert.equal(f.calls.sends.filter(send => send.sessionId === resumed.refinerSessionId).length, 1);
  assert.equal((await f.service.proofRefinement.listBranches({ projectId })).total, 1);
  const { tasks } = await f.service.proofRefinement.listTasks({ projectId });
  assert.deepEqual(tasks.map(t => [t.branchId, t.taskId]), [[branchId, resumed.taskId]]);
});

test('refinement plans: current independent version only, never silently follow a moved family or revoke', async t => {
  const { f, projectId, root, artifact, extract, save, call } = await planFixture(t);
  assert.equal((await call({ ...save, contentHash: '0'.repeat(64) })).error.code, 'REFINEMENT_PLAN_STALE');
  assert.equal((await call({ ...save, taskBudget: { maxRounds: 65 } })).error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  const draft = await call(save);
  const edited = await call({ ...save, workerTask: 'Try a different argument' });
  assert.notEqual(edited.planId, draft.planId);
  await f.service.goal('pause', { projectId }, origin);
  // Change only the family head between the initial check and creation under the branch lock.
  const ensure = f.profiles.ensureRefinerProfile;
  let newer;
  f.profiles.ensureRefinerProfile = async () => {
    newer = (await f.service.proofArtifacts.extract({ ...extract, artifactFamilyId: artifact.artifactFamilyId })).artifact;
    return ensure();
  };
  const stale = await call({ action: 'plan_start', planId: draft.planId });
  f.profiles.ensureRefinerProfile = ensure;
  assert.equal(newer.contentHash, draft.contentHash);
  assert.notEqual(newer.artifactId, draft.baseArtifactId);
  assert.equal(stale.error.code, 'REFINEMENT_PLAN_STALE');
  assert.match(stale.error.message, /current independent_result/);
  assert.equal((await call(save)).error.code, 'REFINEMENT_PLAN_STALE');
  const updated = { ...save, baseArtifactId: newer.artifactId };
  const { planId } = await call(updated);
  await dispatchRealCore(f.dataDir, { projectId, operation: 'fact_revoke', args: { fact_id: root, reason: 'Synthetic counterexample' } });
  assert.equal((await call(updated)).error.code, 'REFINEMENT_BASELINE_INVALID');
  const revoked = await call({ action: 'plan_start', planId });
  assert.equal(revoked.error.code, 'REFINEMENT_BASELINE_INVALID');
  assert.match(revoked.error.message, /valid/);
  assert.deepEqual(await call({ action: 'plan_get', planId: draft.planId }), draft);
  assert.deepEqual(await fs.readdir(path.join(f.dataDir, 'proof-refinement', projectId)), ['plans']);
});

test('refinement plans: goal proofs are not independent results', async t => {
  const { f, projectId, root, statement } = await completedWorkflow(t);
  const { artifact } = await f.service.proofArtifacts.extract({ projectId, artifactKind: 'goal_proof', rootFactIds: [root], targetStatement: statement, setCanonical: true });
  const call = await planTool(t, f, projectId);
  const result = await call({ action: 'plan_save', baseArtifactId: artifact.artifactId, name: 'Short proof', objective: 'Simplify', type: 'bypass' });
  assert.equal(result.error.code, 'REFINEMENT_PLAN_REQUIRES_INDEPENDENT_RESULT');
});

for (const idempotencyKey of ['retry-start', null]) {
  test(`start_refinement: branch retry after Goal resume ${idempotencyKey ? 'keeps the keyed branch and request' : 'cleans up an unkeyed branch'}`, async t => {
    const { f, projectId, save } = await planFixture(t, { deferHistoricalWork: true });
    const { baseArtifactId, objective, type, workerTask } = save;
    const goal = action => f.service.goal(action, { projectId }, origin);
    const start = async (overrides = {}) => {
      const tool = buildWorkflowToolDefinitions({ projects: f.service }).find(d => d.name === 'start_refinement');
      return (await tool.execute({ projectId, baseArtifactId, objective, type, workerTask, idempotencyKey,
        detail: 'summary', context: origin, ...overrides })).details;
    };
    await goal('pause');
    let branchId;
    const rename = fs.rename;
    const hook = t.mock.method(fs, 'rename', async (from, to) => {
      await rename(from, to);
      if (branchId) return;
      if (idempotencyKey) {
        if (!to.startsWith(path.join(f.dataDir, 'idempotency') + path.sep)) return;
        const receipt = JSON.parse(await fs.readFile(to, 'utf8'));
        if (receipt.key !== `${idempotencyKey}:branch` || receipt.status !== 'completed') return;
        branchId = receipt.result.branch.branchId;
      } else {
        if (!to.startsWith(path.join(f.dataDir, 'proof-refinement', projectId, 'branches') + path.sep)) return;
        branchId = path.basename(to, '.json');
      }
      await goal('resume');
    });
    syncBuiltinESMExports();
    try { assert.equal((await start()).error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE'); }
    finally { hook.mock.restore(); syncBuiltinESMExports(); }
    assert.ok(branchId);
    assert.equal((await start()).error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
    assert.equal((await f.service.proofRefinement.listTasks({ projectId })).total, 0);
    assert.equal(f.calls.sessions.filter(s => s.agentId === 'saved-refiner').length, 0);
    await goal('pause');
    if (!idempotencyKey) {
      assert.equal((await f.service.proofRefinement.listBranches({ projectId })).total, 0);
      return;
    }

    await f.service.dispose();
    await f.open();
    f.research.prepareProjectHistory = async () => false;
    assert.equal((await start()).error.code, 'PROJECT_WORKER_UNSETTLED');
    f.research.prepareProjectHistory = async () => true;
    assert.equal((await start({ workerTask: 'Changed route' })).error.code, 'IDEMPOTENCY_KEY_CONFLICT');
    const resumed = await start({ context: external });
    assert.equal(resumed.status, 'started', JSON.stringify(resumed.error));
    assert.equal(resumed.branchId, branchId);
    const { branch } = await f.service.proofRefinement.getBranch({ projectId, branchId });
    const { task } = await f.service.proofRefinement.getTask({ projectId, taskId: resumed.taskId });
    assert.equal(branch.createdBy, operator(origin));
    assert.equal(task.createdBy, operator(external));
    assert.equal((await start()).idempotentReplay, true);
    assert.equal(await singleKickoff(f, projectId, 1), resumed.taskId);
  });
}

test('start_refinement: branch retry validates the first task before committing a legacy-compatible branch receipt', async t => {
  const { f, projectId, root } = await completedWorkflow(t);
  const input = { projectId, baseArtifactId: null, branchName: 'Short proof', objective: 'Simplify', idempotencyKey: 'preflight' };
  const start = overrides => f.service.startRefinement({ ...input, ...overrides }, origin);
  await assert.rejects(start({ taskBudget: { maxWorkers: 0 } }), { code: 'REFINEMENT_INVALID_INPUT' });
  await assert.rejects(start({ constraints: { preserveFactIds: [root], forbidFactIds: [root] } }), { code: 'REFINEMENT_SCOPE_CONFLICT' });
  assert.equal((await f.service.proofRefinement.listBranches({ projectId })).total, 0);
  const started = await start({ taskBudget: { maxWorkers: 1 } });
  assert.equal(started.task.budget.maxWorkers, 1);
  const replay = await f.service.proofRefinement.createBranch({
    projectId, baseArtifactId: started.baseArtifactId, name: input.branchName, objective: input.objective,
    idempotencyKey: `${input.idempotencyKey}:branch`,
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.branch.branchId, started.branchId);
  assert.equal(await singleKickoff(f, projectId, 1), started.taskId);
});

test('start_refinement checks authority, model and workers before writing any baseline', async t => {
  const { f, projectId, context, start } = await completedWorkflow(t);
  assert.equal((await start({ baseArtifactId: 'pa-0123456789ab' })).details.error.code, 'ID_NOT_FOUND');
  assert.equal((await start({ context })).details.error.code, 'PROJECT_OWNER_DENIED');
  const ensure = f.profiles.ensureRefinerProfile;
  f.profiles.ensureRefinerProfile = async () => null;
  assert.equal((await start()).details.error.code, 'REFINER_MODEL_REQUIRED');
  f.profiles.ensureRefinerProfile = ensure;
  f.research.prepareProjectHistory = async () => false;
  assert.equal((await start()).details.error.code, 'PROJECT_WORKER_UNSETTLED');
  assert.equal((await f.service.proofArtifacts.list({ projectId })).total, 0);
});

test('start_refinement creates one non-canonical baseline across concurrent retries', async t => {
  const { f, projectId, root, statement, start, tools } = await completedWorkflow(t);
  const results = await Promise.all([start(), start()]);
  results.push(await start(), await start({ detail: 'full' }));
  const listed = await f.service.proofArtifacts.list({ projectId });
  assert.equal(listed.total, 1, JSON.stringify(results.map(r => r.details.error)));
  assert.equal(listed.canonicalArtifactId, null);
  const [baseline] = listed.artifacts;
  assert.equal(baseline.artifactKind, 'goal_proof');
  assert.deepEqual(baseline.rootFactIds, [root]);
  assert.equal(baseline.targetStatement, statement);
  assert.equal(baseline.currentValidity.status, 'valid');
  assert.equal(baseline.isFamilyCurrent, false);
  const { branches } = await f.service.proofRefinement.listBranches({ projectId });
  assert.equal(branches.length, 1);
  for (const { details } of results) {
    assert.equal(details.ok, true, JSON.stringify(details.error));
    assert.equal(details.baseArtifactId, baseline.artifactId);
    assert.equal(details.branchId, branches[0].branchId);
    assert.equal(details.refinerSessionId, branches[0].refinerSessionId);
  }
  assert.equal(results[2].details.idempotentReplay, true);
  assert.equal(results[3].details.refinerSessionPath, branches[0].refinerSessionPath);
  assert.equal(results[3].details.branch.branchId, branches[0].branchId);
  assert.doesNotMatch(JSON.stringify(results[3]), /leadSession|"cwd"/);
  const paper = await tools.get('create_paper_from_artifact').execute({ projectId, artifactId: null, context: origin });
  assert.equal(paper.details.error.code, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
  await dispatchRealCore(f.dataDir, { projectId, operation: 'fact_revoke', args: { fact_id: root, reason: 'Synthetic counterexample' } });
  assert.equal((await start()).details.error.code, 'REFINEMENT_BASELINE_INVALID');
  assert.equal((await f.service.proofArtifacts.list({ projectId })).total, 1);
});

async function singleKickoff(f, projectId, attempts) {
  const { branches } = await f.service.proofRefinement.listBranches({ projectId });
  const { tasks } = await f.service.proofRefinement.listTasks({ projectId });
  assert.equal(branches.length, 1);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].branchId, branches[0].branchId);
  assert.equal(f.calls.sessions.filter(s => s.agentId === 'saved-refiner').length, 1);
  const sends = f.calls.sends.filter(s => s.text?.startsWith('Refinement task '));
  assert.equal(sends.length, attempts);
  assert.ok(sends.every(s => s.sessionId === branches[0].refinerSessionId && s.text.includes(tasks[0].taskId)));
  return tasks[0].taskId;
}

function checkKickoffError(result, code, taskId, retryable = false) {
  assert.equal(result.status, undefined);
  assert.equal(result.error?.code, code);
  assert.equal(result.error.category, 'recoverable_state');
  assert.equal(result.error.retryable, retryable);
  assert.equal(result.error.details.taskId, taskId);
  assert.equal(result.error.recovery.action, 'task_get');
  assert.equal(result.error.recovery.arguments.taskId, taskId);
  assert.ok(result.error.message.includes(taskId));
  assert.doesNotMatch(result.error.message, /opaque|fixture/);
}

test('start_refinement kickoff: explicit rejection permits only a same-key retry on the existing session', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  const { send } = f.sdk.sessions;
  f.sdk.sessions.send = async input => ({ ...await send(input), accepted: false });
  const first = await start();
  const taskId = await singleKickoff(f, projectId, 1);
  checkKickoffError(first.details, 'REFINEMENT_KICKOFF_REJECTED', taskId, true);
  f.sdk.sessions.send = send;
  await restart();
  assert.equal((await start({ workerTask: 'Changed route' })).details.error.code, 'IDEMPOTENCY_KEY_CONFLICT');
  const results = await Promise.all([start(), start()]);
  for (const { details } of results) {
    assert.equal(details.status, 'started', JSON.stringify(details.error));
    assert.equal(details.taskId, taskId);
  }
  await restart();
  assert.equal((await start()).details.idempotentReplay, true);
  assert.equal(await singleKickoff(f, projectId, 2), taskId);
});

test('start_refinement kickoff: send exception and restart never turn a binding into acceptance', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  f.behavior.sendError = true;
  const first = await start();
  f.behavior.sendError = false;
  const retry = await start();
  await restart();
  const replay = await start();
  const taskId = await singleKickoff(f, projectId, 1);
  for (const { details } of [first, retry, replay]) checkKickoffError(details, 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
});

test('start_refinement kickoff: a late Host response after the control timeout is not permission to resend', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  f.behavior.timeouts = { controlMs: 1000, coreQueueWaitMs: 10000 };
  await restart();
  const { send } = f.sdk.sessions;
  f.sdk.sessions.send = async input => {
    const sent = await send(input);
    await new Promise(resolve => setTimeout(resolve, 1250));
    return sent;
  };
  const first = await start();
  f.sdk.sessions.send = send;
  const second = await start();
  const taskId = await singleKickoff(f, projectId, 1);
  for (const { details } of [first, second]) checkKickoffError(details, 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
});

test('start_refinement kickoff: rejection without a key directs the caller to inspect the existing task', async t => {
  const { f, projectId, start } = await completedWorkflow(t);
  const { send } = f.sdk.sessions;
  f.sdk.sessions.send = async input => ({ ...await send(input), accepted: false });
  const { details } = await start({ idempotencyKey: null });
  checkKickoffError(details, 'REFINEMENT_KICKOFF_REJECTED', await singleKickoff(f, projectId, 1));
  assert.doesNotMatch(details.error.message, /retry .*same/i);
});

test('plan_start kickoff: rejection can resume; a mismatched session receipt cannot be retried', async t => {
  const { f, projectId, save, call } = await planFixture(t);
  const { planId } = await call(save);
  await f.service.goal('pause', { projectId }, origin);
  const start = { action: 'plan_start', planId };
  const { send } = f.sdk.sessions;
  f.sdk.sessions.send = async input => ({ ...await send(input), accepted: false });
  const refused = await call(start);
  const taskId = await singleKickoff(f, projectId, 1);
  checkKickoffError(refused, 'REFINEMENT_KICKOFF_REJECTED', taskId, true);
  f.sdk.sessions.send = async input => ({ ...await send(input), sessionId: 'not-the-refiner' });
  checkKickoffError(await call(start), 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
  f.sdk.sessions.send = send;
  await f.service.dispose();
  await f.open();
  const retry = await planTool(t, f, projectId);
  checkKickoffError(await retry(start), 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
  assert.equal(await singleKickoff(f, projectId, 2), taskId);
});

test('start_refinement kickoff: lost session creation response is recovered before sending once', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  const { create } = f.sdk.sessions;
  f.sdk.sessions.create = async input => {
    await create(input);
    throw Object.assign(new Error('lost session response'), { simulateProcessCrash: true });
  };
  assert.equal((await start()).details.ok, false);
  f.sdk.sessions.create = create;
  await restart();
  const { details } = await start();
  assert.equal(details.status, 'started', JSON.stringify(details.error));
  assert.equal(await singleKickoff(f, projectId, 1), details.taskId);
});

test('start_refinement kickoff: crash after binding but before send resumes once, not a fake success', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  const rename = fs.rename;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (to.startsWith(path.join(f.dataDir, 'proof-refinement', projectId, 'branches') + path.sep)
      && JSON.parse(await fs.readFile(to, 'utf8')).leadSession) {
      throw Object.assign(new Error('crash after binding'), { simulateProcessCrash: true });
    }
  });
  syncBuiltinESMExports();
  try { assert.equal((await start()).details.ok, false); }
  finally { hook.mock.restore(); syncBuiltinESMExports(); }
  await restart();
  const { details } = await start();
  assert.equal(details.status, 'started', JSON.stringify(details.error));
  assert.equal(await singleKickoff(f, projectId, 1), details.taskId);
});

test('start_refinement kickoff: a lost final receipt adopts the confirmed delivery after restart', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  const rename = fs.rename;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (to.startsWith(path.join(f.dataDir, 'idempotency') + path.sep)) {
      const record = JSON.parse(await fs.readFile(from, 'utf8'));
      if (record.scope === `refinement:start:${projectId}` && record.status === 'completed') {
        throw Object.assign(new Error('lost final receipt'), { simulateProcessCrash: true });
      }
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try { assert.equal((await start()).details.ok, false); }
  finally { hook.mock.restore(); syncBuiltinESMExports(); }
  await restart();
  const { details } = await start();
  assert.equal(details.status, 'started', JSON.stringify(details.error));
  assert.equal(details.idempotentReplay, true);
  assert.equal(details.recoveredFromCrash, true);
  assert.equal(await singleKickoff(f, projectId, 1), details.taskId);
});

test('start_refinement kickoff: legacy started records lack proof even when the old send returned normally', async t => {
  const { f, projectId, start, restart } = await completedWorkflow(t);
  const { details: { taskId } } = await start();
  // Reproduce the old journal layout: branch/task plus start, no session or delivery intent.
  const dir = path.join(f.dataDir, 'idempotency');
  let file, receipt;
  for (const entry of await fs.readdir(dir, { recursive: true })) {
    if (!entry.endsWith('.json')) continue;
    const target = path.join(dir, entry);
    const record = JSON.parse(await fs.readFile(target, 'utf8'));
    if (record.key !== 'start-once') continue;
    if (record.scope === `refinement:start:${projectId}`) {
      file = target;
      receipt = record;
    } else await fs.rename(target, `${target}.unused`);
  }
  await restart();
  // An old accepted:false response produced the same completed record as an acceptance.
  checkKickoffError((await start()).details, 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
  // The old catch-path reconciler marked a binding as recovered even when send threw.
  receipt.recoveredAt = receipt.completedAt;
  delete receipt.completedAt;
  await fs.writeFile(file, JSON.stringify(receipt));
  checkKickoffError((await start()).details, 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
  receipt.status = 'in_progress';
  delete receipt.result;
  delete receipt.recoveredAt;
  await fs.writeFile(file, JSON.stringify(receipt));
  checkKickoffError((await start()).details, 'REFINEMENT_KICKOFF_UNCONFIRMED', taskId);
  assert.equal(await singleKickoff(f, projectId, 1), taskId);
});

test('start_refinement cannot infer a baseline from multiple completion facts', async t => {
  const { f, projectId, start, root, statement, tools, factIds } = await completedWorkflow(t, true);
  assert.equal((await start()).details.error.code, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
  assert.equal((await f.service.proofArtifacts.list({ projectId })).total, 0);
  const extract = rootFactIds => tools.get('manage_proof_artifact').execute({
    action: 'extract', projectId, artifactId: null, rootFactIds, artifactKind: 'goal_proof',
    targetStatement: statement, title: null, concludingFactId: root, artifactFamilyId: null, cursor: null,
    setCanonical: false, target: null, confirm: null, detail: 'full', context: origin,
  });
  const { error } = (await extract([root])).details;
  assert.equal(error.code, 'PROOF_TARGET_COVERAGE_INCOMPLETE');
  assert.ok(error.message.includes(factIds[1]), error.message);
  assert.equal((await extract(factIds)).details.ok, true);
});

test('bound review submission sends a Refiner to the assigned branch when the baseline changes', async () => {
  for (const code of ['REFINEMENT_BASELINE_CONFLICT', 'REFINEMENT_FROZEN_ORIGINAL_ERROR']) {
    const projects = { refinement() { throw Object.assign(new Error('internal cause'), { code }); } };
    const tool = buildWorkflowToolDefinitions({ projects }).find(d => d.name === 'submit_refinement_review');
    const { error } = (await tool.execute({ projectId: 'project-source', branchId: 'rb-aaaaaaaaaaaa', taskId: 'rt-aaaaaaaaaaaa',
      candidateRootFactIds: ['a'.repeat(16)], concludingFactId: null, replacementMap: null, detail: 'full', context: origin })).details;
    assert.equal(error.code, code);
    assert.match(error.message, /branch_get/);
    assert.doesNotMatch(JSON.stringify(error), /math_proof_refinement|internal cause/);
  }
});

test('Main atomic fact_prune/unprune, Refiner exclusive refinement tasks, and Paper Studio authorize_proposal -> Refiner', async (t) => {
  const f = await realCoreFixture(t);
  const created = await f.create({ problem: 'Prove Main Theorem T cleanly.', title: 'Refiner Arch Test' });
  const projectId = created.projectId;
  const mainCtx = created.context;

  // Seed facts: A -> B -> C (old route), A -> CNew (shorter route), A -> D (dead-end leaf)
  const fidA = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Foundational Axiom A on synthetic domain.', proof: 'Given baseline assumption on domain.' });
  const longProof = 'Derived from Foundational Axiom A.\n' + '曲率 $\\alpha$ 趋于零。\n'.repeat(1500).trim();
  const fidB = await seedVerifiedFact(f.dataDir, projectId, { statement: 'Heavy Intermediate Lemma B via spectral bound.', proof: longProof, predecessors: [fidA] });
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

  // Main CANNOT create refinement tasks (only Refiner owns refinement tasks!), and removed branch_create is invalid
  await assert.rejects(
    () => f.service.refinement({ action: 'task_create', projectId, branchId: 'rb-missing', type: 'bypass', objective: 'No' }, mainCtx),
    { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
  );
  await assert.rejects(
    () => f.service.refinement({ action: 'branch_create', projectId, baseArtifactId: baseline.artifact.artifactId, name: 'No', objective: 'No' }, mainCtx),
    { code: 'INVALID_INPUT' },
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

  // External assistant calling refinement writes directly is rejected, and removed branch_create is invalid
  await assert.rejects(
    () => f.service.refinement({ action: 'task_create', projectId, branchId: 'rb-missing', type: 'bypass', objective: 'No' }, origin),
    { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
  );
  await assert.rejects(
    () => f.service.refinement({ action: 'branch_create', projectId, baseArtifactId: baseline.artifact.artifactId, name: 'No', objective: 'No' }, origin),
    { code: 'INVALID_INPUT' },
  );

  const startsBefore = f.calls.starts.length;
  const startRes = await tools.get('start_refinement').execute({
    projectId,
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
  const brief = path => tools.get('math_material_read').execute({ path, context: refinerCtx });
  assert.match((await brief('./REFINEMENT_BRIEF.md')).details.content, /bypass heavy Lemma B/);
  assert.equal((await brief('TASK.md')).details.error.code, 'ROLE_DENIED');
  const factGetRes = await tools.get('fact_get').execute({ fact_id: fidA, context: refinerCtx });
  assert.equal(factGetRes.isError ?? false, false);
  const canonical = await dispatchRealCore(f.dataDir, { projectId, operation: 'fact_get', args: { fact_id: fidB } });
  assert.ok(canonical.markdown.includes(longProof));
  for (const context of [mainCtx, refinerCtx]) {
    const read = cursor => tools.get('fact_get').execute({ fact_id: fidB, context, cursor });
    assert.deepEqual((await read(null)).details, (await read('start')).details);
    let joined = '', cursor = 'start';
    do {
      const reply = await read(cursor);
      assert.equal(reply.isError, false, JSON.stringify(reply.details.error));
      assert.ok(Buffer.byteLength(reply.content[0].text) <= 32 * 1024);
      assert.equal(reply.details.complete, false);
      assert.equal(reply.details.offsetBytes, Buffer.byteLength(joined));
      joined += reply.details.markdownFragment;
      if (cursor === 'start') {
        // Some Host projections expose the archived lifecycle only on session:list.
        const session = f.host.get(context.sessionPath), get = f.sdk.sessions.get;
        session.lifecycle = 'archived';
        f.sdk.sessions.get = async input => {
          const row = await get(input);
          delete row.session.lifecycle;
          return row;
        };
        try {
          const denied = await read(reply.details.nextCursor);
          assert.equal(denied.isError, true);
          assert.deepEqual(Object.keys(denied.details), ['error']);
          assert.equal(denied.details.error.code, context === mainCtx ? 'PROJECT_MAIN_DENIED' : 'REFINER_SESSION_DENIED');
        } finally { session.lifecycle = 'active'; f.sdk.sessions.get = get; }
      }
      cursor = reply.details.nextCursor;
    } while (cursor !== null);
    assert.equal(joined, canonical.markdown);
  }
  for (const forbidden of ['gm_add', 'math_subgoal', 'fact_revoke', 'fact_prune', 'fact_unprune', 'math_assign']) {
    await assert.rejects(() => f.service.invokeRefiner(forbidden, {}, refinerCtx), { code: 'REFINER_TOOL_DENIED' });
  }
  await f.service.proofRefinement.recordBranchFact({ projectId, branchId: startRes.details.branchId, taskId: startRes.details.taskId, factId: fidCNew });
  const refinerReview = await tools.get('submit_refinement_review').execute({
    projectId: null,
    branchId: startRes.details.branchId,
    taskId: startRes.details.taskId,
    candidateRootFactIds: [fidCNew],
    concludingFactId: fidCNew,
    replacementMap: null,
    detail: 'summary',
    context: refinerCtx,
  });
  assert.equal(refinerReview.isError ?? false, false, JSON.stringify(refinerReview.details));
  assert.equal(refinerReview.details.projectId, projectId);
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

  await bindDirector(f);
  assert.equal((await f.service.setResearchMode({ projectId, researchMode: 'focused' }, external)).changed, true);
  t.after(await paperSvc.registerTools({ tools: { async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } } }));
  const authorize = args => tools.get('math_paper').execute({ action: 'authorize_proposal', paperId, proposalId: propId,
    authorized: true, context: external, ...args });
  assert.equal((await authorize({ authorizedBy: 'user' })).details.error.code, 'PAPER_INVALID_INPUT');
  const authorization = await authorize({});
  const { details: authRes } = authorization;
  assert.equal(authRes.ok, true, JSON.stringify(authRes.error));
  const [saved] = await paperSvc.store.readProposals(paperId);
  assert.equal(saved.refinementLink.authorizedBy, 'director:alpha');
  assert.doesNotMatch(JSON.stringify(saved), /external-token|external\.jsonl/);
  assert.equal(authRes.branch.createdBy, 'director:alpha');
  assert.equal(authRes.task.createdBy, 'director:alpha');
  const { branch } = await f.service.proofRefinement.getBranch({ projectId, branchId: authRes.branch.branchId });
  assert.ok(saved.refinementLink.refinerSessionId, 'Authorizing a Paper Studio proposal must summon a dedicated Refiner session');
  assert.equal(saved.refinementLink.refinerSessionId, branch.leadSession.sessionId);
  assert.equal(saved.refinementLink.refinerSessionPath, branch.leadSession.sessionPath);
  assert.equal(authRes.branch.orchestratorRole, 'refiner');
  const propSends = f.calls.sends.filter((s) => s.sessionId === saved.refinementLink.refinerSessionId);
  assert.equal(propSends.length, 1, 'Paper Studio proposal must deliver kickoff turn to summoned Refiner');
  assert.match(propSends[0].text, /authorized manuscript proposal\. The paper still uses its original source\./);
  const editor = { sessionPath: '/editor' };
  paperSvc.bindings.register({ ...editor, paperId, roleId: 'paper-editor', activeVersion: 'v1' });
  const paper = args => tools.get('math_paper').execute({ ...args, context: external });
  const replies = [await paper({ action: 'list_proposals', paperId }), await paper({ action: 'list_proposals' }),
    await paper({ action: 'status', paperId }), await paperSvc.status({ paperId }),
    await paperSvc.toolHandlers.paper_dispatch({ action: 'list_proposals' }, editor)];
  for (const reply of replies) {
    const view = reply.details || reply;
    assert.deepEqual((view.proposals || view.refinementProposals)[0].refinementLink, authRes.proposal.refinementLink);
  }
  assert.equal(authRes.proposal.refinementLink.taskId, authRes.task.taskId);
  assert.equal(authRes.proposal.refinementLink.launchStatus, 'started');
  assert.doesNotMatch(JSON.stringify([authorization, ...replies]), /refinerSession|leadSession|"cwd"/);
});

test('T33 branch selection governs summaries, task accounting and complete context pages', async t => {
  const directorAccess = { withStaffingDirector: (_ctx, run) => run({ agentId: 'director', revision: 1 }, async () => {}) };
  const { f, projectId, taskId, branchId, call, save, dispatch, bound, stop } = await workerPlan(t, 2,
    { privatePool: true, recoveryIdle: true, directorAccess });
  const proof = f.service.proofRefinement;
  const workerTask = 'Prove ' + '\\beta'.repeat(7200) + ' under the stated assumptions.';
  const saved = await call({ ...save, workerTask });
  assert.ok(Buffer.byteLength(JSON.stringify(saved)) <= 32768 && saved.planId);
  const plan = { action: 'plan_get', planId: saved.planId };
  let position = null, taskText = '';
  do {
    const page = await call({ ...plan, cursor: position });
    if (page.fragment?.group === 'workerTask') taskText += page.fragment.text;
    position = page.nextCursor;
  } while (position);
  assert.equal(taskText, workerTask);
  const second = await call({ action: 'plan_start', planId: (await call({ ...save, name: 'Second branch' })).planId });
  const { branch: { leadSession } } = await proof.getBranch({ projectId, branchId: second.branchId });
  const other = { ...origin, sessionId: leadSession.sessionId, sessionPath: leadSession.sessionPath };
  const run = await dispatch('Iris', 'original');
  assert.deepEqual((await bound({ action: 'branch_list', query: 'No such branch' })).branches, []);
  assert.deepEqual((await bound({ action: 'branch_list', fields: ['branchId'] })).branches, [{ branchId }]);
  const { error } = await call({ action: 'task_transition', taskId: second.taskId, toStatus: 'running' }, other, 'math_team_refinement');
  assert.equal(error.code, 'REFINEMENT_CONCURRENCY_LIMIT');
  const { tool, action, arguments: args } = error.recovery;
  const visible = await call({ action, ...args }, other, tool);
  assert.equal(visible.activeTaskId, null, JSON.stringify(visible.error));
  assert.equal(JSON.stringify(error).includes(taskId), false);
  const statement = 'Rectifiability ' + 'A'.repeat(40000) + ' if the measure is finite.';
  const cross = await seedVerifiedFact(f.dataDir, projectId, { statement, proof: 'Synthetic argument.' });
  const search = { action: 'context_layer', branchId, taskId, layer: 'L4', query: 'Rectifiability' };
  let cursor = null, reconstructed = '';
  do {
    const page = await bound({ ...search, cursor });
    assert.equal(page.fragment?.inBranchScope, false);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 32768);
    reconstructed += page.fragment.text;
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(reconstructed, statement);
  const task = async id => (await proof.getTask({ projectId, taskId: id })).task;
  const before = await task(second.taskId);
  const refusal = await bound({ action: 'import_facts', branchId, taskId: second.taskId, factIds: [cross] });
  assert.equal(refusal.error.code, 'REFINEMENT_BRANCH_SCOPE_DENIED');
  assert.deepEqual(await task(second.taskId), before);
  assert.ok(!(await proof.getBranch({ projectId, branchId })).allowedFactIds.includes(cross));
  const notes = ['A', 'B', 'C'].map(x => x + '曲\\alpha'.repeat(1200));
  for (const detail of notes) await bound({ action: 'branch_memory_add', branchId, kind: 'note', claim: 'Test route', detail });
  const read = { action: 'context_layer', branchId, taskId, layer: 'L3' };
  const first = await bound(read);
  assert.ok(first.nextCursor);
  const count = (await task(taskId)).metrics.factsRead;
  const last = await bound({ ...read, cursor: first.nextCursor });
  assert.equal(last.hasMore, false);
  assert.equal(last.readVersion, first.readVersion);
  assert.deepEqual([...first.localMemory, ...last.localMemory].map(row => row.evidence), notes);
  assert.equal((await task(taskId)).metrics.factsRead, count);
  const outputs = [await bound({ action: 'branch_list' }), await bound({ action: 'branch_get', branchId }),
    await bound({ action: 'task_get', taskId }), await bound({ action: 'task_transition', taskId, toStatus: 'paused' })];
  for (const result of [first, last, ...outputs]) {
    assert.ok(!result.error, JSON.stringify(result.error));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 32768);
    assert.doesNotMatch(JSON.stringify(result), /leadSession|refinerSession|fixture-provider|person-|workerId/);
  }
  assert.equal(outputs.at(-1).task.activeWorkerRun.researcher, 'Iris');
  await stop({ runId: run.run.runId });
  const denied = await bound({ action: 'task_transition', taskId, toStatus: 'abandoned' });
  assert.equal(denied.error?.category, 'user_decision_required');
  assert.equal((await task(taskId)).status, 'paused');
});

test('a private refinement review and its publication expose the same public Worker and Task', async t => {
  const directorAccess = { withStaffingDirector: (_ctx, run) => run({ agentId: 'director', revision: 1 }, async () => {}) };
  const { f, projectId, taskId, branchId, started, dispatch, stop, bound } = await workerPlan(t, 1,
    { privatePool: true, recoveryIdle: true, directorAccess });
  const job = await dispatch('Iris', 'prepare');
  await stop({ runId: job.run.runId });
  const factId = await seedVerifiedFact(f.dataDir, projectId, {
    statement: 'Every real square is nonnegative.', proof: 'Use the absolute value.',
  });
  const proof = f.service.proofRefinement;
  await proof.recordBranchFact({ projectId, branchId, taskId, factId });
  const review = await bound({ action: 'prepare_review', taskId, branchId, factIds: [factId] });
  assert.ok(review.reviewId && review.reviewDigest, JSON.stringify(review.error));
  const decide = buildWorkflowToolDefinitions({ projects: f.service }).find(t => t.name === 'decide_refinement_review');
  const publish = async detail => (await decide.execute({
    projectId, taskId, decision: 'save_alternative', reviewId: review.reviewId, reviewDigest: review.reviewDigest,
    promoteCanonical: false, confirm: true, reason: null, detail,
  }, origin)).details;
  const full = await publish('full');
  const summary = await publish('summary');
  assert.equal(summary.publishedArtifactId, full.artifact.artifactId);
  for (const receipt of [started, review, full, summary]) {
    assert.equal(receipt.taskId ?? receipt.task.taskId, taskId);
    assert.equal(receipt.branchId ?? receipt.branch.branchId, branchId);
    if (receipt.task) assert.equal(receipt.task.lastWorkerExit.researcher, 'Iris');
    assert.doesNotMatch(JSON.stringify(receipt), /person-|workerId|refinerSession|leadSession|sessionPath/);
  }
  const { task } = await proof.getTask({ projectId, taskId });
  assert.match(task.lastWorkerExit.workerId, /^person-/);
});

test('X02 refinement uses its own worker limit and the shared point balance independently', async t => {
  const directorAccess = { withStaffingDirector: (_ctx, run) => run({ agentId: 'director', revision: 1 }, async () => {}) };
  const { f, projectId, taskId, read, launch, stop, dispatch, bound } = await workerPlan(t, 2, { privatePool: true, recoveryIdle: true, directorAccess });
  const balance = async () => (await f.service.status(projectId, origin)).remaining;
  const inspect = { action: 'task_get', taskId };
  const { team } = await bound(inspect);
  assert.deepEqual(team.researchers.map(r => r.romanName), ['Talent','Iris','Rowan','Sage']);
  assert.equal((await bound(inspect, 'math_proof_refinement')).error.code, 'REFINER_TOOL_DENIED');
  assert.equal((await bound(inspect, 'math_refiner')).error.code, 'REFINER_TOOL_DENIED');
  const talent = await dispatch('Talent', 'talent');
  assert.equal(talent.remaining, 1);
  assert.equal((await launch('Talent', 'talent')).run.runId, talent.run.runId);
  assert.equal((await launch('Sage', 'costly')).code, 'POOL_INSUFFICIENT_CAPACITY');
  assert.equal(f.calls.starts.length, 1);
  const iris = await launch('Iris', 'iris');
  assert.equal(await balance(), 0);
  const both = await launch('Sage', 'both');
  assert.equal(both.remaining, 0);
  assert.equal(both.freeWorkers, 0);
  assert.equal(f.calls.starts.length, 2);
  assert.doesNotMatch(JSON.stringify([talent, iris, await read()]), /person-|不公开|worker-1|fixture-provider/);
  await stop({ runId: talent.run.runId });
  assert.equal(await balance(), 3);
  await launch('Rowan', 'rowan');
  assert.equal(await balance(), 2);
  assert.equal((await launch('Sage', 'no-slot')).code, 'REFINEMENT_WORKER_BUDGET_BUSY');
  assert.equal((await launch('Sage', 'costly')).code, 'POOL_INSUFFICIENT_CAPACITY');
  assert.equal(f.calls.starts.length, 3);
  assert.equal((await f.service.goal('status', { projectId }, origin)).state, 'paused');
});

test('X02 refinement does not hold points or a running task after a confirmed refusal', async t => {
  const directorAccess = { withStaffingDirector: (_ctx, run) => run({ agentId: 'director', revision: 1 }, async () => {}) };
  const { f, projectId, launch, read } = await workerPlan(t, 1, {
    privatePool: true, recoveryIdle: true, directorAccess, admissionError: 'WORKER_BUSY',
  });
  const refused = await launch('Talent', 'busy');
  assert.equal(refused.state, 'not-started');
  assert.equal(refused.remaining, 4);
  const task = await read();
  assert.equal(task.status, 'paused');
  assert.deepEqual(task.activeWorkerRuns, []);
  assert.equal((await f.service.status(projectId, origin)).remaining, 4);
});
