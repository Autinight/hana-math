import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createProofRefinementController } from '../packages/hana-math/ui/dashboard/refinement-view.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const PREFIX = '/workspace-monitor';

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
        'runId': 'control-ref3c',
        'author': 'refinement-test',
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

async function setupWorkspace(projectId, specs, { state = 'paused', completionFactKeys = [] } = {}) {
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref3c-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  const ids = seedFacts(sharedRoot, projectId, specs);
  const callCore = async (pid, op, args) => runPythonCore(dataDir, { projectId: pid, operation: op, args });
  let currentState = state;
  const completionFactIds = completionFactKeys.map((k) => ids[k]);
  const resolveProjectState = async () => ({
    state: currentState,
    completionFactIds,
    title: 'Synthetic Merge Project',
    problem: 'Prove target theorem cleanly.',
  });
  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const proofRefinement = createProofRefinementService({ dataDir, proofArtifacts, callCore, resolveProjectState });
  return {
    dataDir,
    sharedRoot,
    ids,
    callCore,
    proofArtifacts,
    proofRefinement,
    setState(next) { currentState = next; },
    cleanup: () => fs.rm(rawTmp, { recursive: true, force: true }),
  };
}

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

test('Phase 3C: Revoke-vs-Merge concurrency race is blocked live under lock with Canonical Pointer intact', async () => {
  const projectId = 'project-ref3c-race';
  const env = await setupWorkspace(projectId, [
    { key: 'A', statement: 'Shared foundational lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Heavy intermediate lemma B.' },
    { key: 'C_old', preds: ['B'], statement: 'Target theorem T.' },
  ], { state: 'paused' });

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

    // RACE EVENT: critical shared fact A is revoked AFTER review_ready and BEFORE user clicks Merge!
    await callCore(projectId, 'fact_revoke', { fact_id: ids.A, reason: 'Counterexample discovered in A' });

    // User clicks Merge & Promote -> MUST be blocked live under lock!
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: task.taskId,
        decision: 'merge_promote',
        confirmed: true,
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

test('Phase 3C: Merge & Promote (independent + goal_proof coverage gate), Save Alternative, Continue/Pause/Abandon, and atomic switch fault-injection rollback', async () => {
  const projectId = 'project-ref3c-decisions';
  const env = await setupWorkspace(projectId, [
    { key: 'A', statement: 'Base lemma A.' },
    { key: 'B', preds: ['A'], statement: 'Redundant lemma B.' },
    { key: 'G_old', preds: ['B'], statement: 'Every even integer >= 4 has a clean decomposition.' },
    { key: 'I_old', preds: ['B'], statement: 'Independent corollary I.' },
  ], { state: 'completed', completionFactKeys: ['G_old'] });

  try {
    const { ids, proofArtifacts, proofRefinement, sharedRoot, dataDir } = env;

    // 1. Goal Proof v1.0 & Independent Result v1.0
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

    // 2. Goal Proof Merge & Promote: unrelated statement MUST be rejected even during refinement merge!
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
    await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bGoal.branchId,
      taskId: tGoalBad.taskId,
      candidateRootFactIds: [extra.G_unrelated],
    });
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: tGoalBad.taskId,
        decision: 'merge_promote',
        confirmed: true,
        promoteCanonical: true,
      }),
      (err) => err?.code === 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    );

    // Continue -> Pause -> Running -> Valid exact-statement Goal Proof merge succeeds!
    const contRes = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tGoalBad.taskId,
      decision: 'continue',
      confirmed: true,
      reason: 'Need exact goal statement',
    });
    assert.equal(contRes.task.status, 'running');
    const pauseRes = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tGoalBad.taskId,
      decision: 'pause',
      confirmed: true,
    });
    assert.equal(pauseRes.task.status, 'paused');
    await proofRefinement.transitionTask({ projectId, taskId: tGoalBad.taskId, toStatus: 'running' });
    await proofRefinement.recordBranchFact({ projectId, branchId: bGoal.branchId, taskId: tGoalBad.taskId, factId: extra.G_new });
    await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bGoal.branchId,
      taskId: tGoalBad.taskId,
      candidateRootFactIds: [extra.G_new],
      replacementMap: [{ oldFactId: ids.G_old, newFactId: extra.G_new, relation: 'exact' }],
    });

    // Confirmation required gate
    await assert.rejects(
      () => proofRefinement.applyUserDecision({
        projectId,
        taskId: tGoalBad.taskId,
        decision: 'merge_promote',
        confirmed: false,
      }),
      (err) => err?.code === 'REFINEMENT_CONFIRMATION_REQUIRED',
    );

    const mergedGoal = await proofRefinement.applyUserDecision({
      projectId,
      taskId: tGoalBad.taskId,
      decision: 'merge_promote',
      confirmed: true,
      promoteCanonical: true,
    });
    assert.equal(mergedGoal.artifact.displayVersion, 'v1.1');
    assert.equal(mergedGoal.artifact.coversOriginalGoal, true);
    assert.equal(mergedGoal.artifact.isCanonical, true);
    assert.equal(mergedGoal.branch.status, 'merged');
    assert.equal(mergedGoal.task.status, 'merged');
    assert.equal(mergedGoal.artifact.proofManifest.factCount, 2);

    // 3. Save Alternative on independent_result: Canonical Pointer & base family head MUST stay untouched!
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
    await proofRefinement.prepareCandidateReview({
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
    });
    assert.equal(altRes.artifact.isCanonical, false);
    assert.equal(altRes.task.status, 'saved_alternative');
    const afterAltList = await proofArtifacts.list({ projectId });
    assert.equal(afterAltList.canonicalArtifactId, mergedGoal.artifact.artifactId, 'Save Alternative must not alter Canonical Pointer');
    assert.equal(afterAltList.families[indV1.artifactFamilyId].currentArtifactId, indV1.artifactId, 'Save Alternative must not alter base family head');

    // 4. Atomic switch fault-injection test: simulate write failure in artifacts directory during merge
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
    await proofRefinement.prepareCandidateReview({
      projectId,
      branchId: bFault.branchId,
      taskId: tFault.taskId,
      candidateRootFactIds: [extra.I_new],
    });

    const artifactsDir = path.join(dataDir, 'proof-artifacts', projectId);
    await fs.chmod(artifactsDir, 0o555);
    try {
      await assert.rejects(
        () => proofRefinement.applyUserDecision({
          projectId,
          taskId: tFault.taskId,
          decision: 'merge_promote',
          confirmed: true,
          promoteCanonical: true,
        }),
      );
    } finally {
      await fs.chmod(artifactsDir, 0o755);
    }

    // Verify original pointers & artifacts remain 100% intact and readable after fault!
    const afterFault = await proofArtifacts.list({ projectId });
    assert.equal(afterFault.canonicalArtifactId, mergedGoal.artifact.artifactId);
    assert.equal(afterFault.families[indV1.artifactFamilyId].currentArtifactId, indV1.artifactId);
    const readV1 = await proofArtifacts.get({ projectId, artifactId: indV1.artifactId });
    assert.equal(readV1.artifact.currentValidity.status, 'valid');
  } finally {
    await env.cleanup();
  }
});

test('Phase 3C: Dashboard 5 local-host routes + Refinement UI controller (Proof Diff, inline confirm, Refinement Graph overlay, strict Prune vs Revoke isolation)', async () => {
  const projectId = 'project-ref3c-ui';
  const env = await setupWorkspace(projectId, [
    { key: 'A', statement: 'Base lemma $A$.' },
    { key: 'B', preds: ['A'], statement: 'Heavy lemma $B$.' },
    { key: 'C_old', preds: ['B'], statement: 'Main theorem $\\theta$.' },
  ], { state: 'paused' });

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

    // 1. Auth gate: non-local connection rejected 403 on GET & POST
    const nonLocalStamp = requestStamp({ connectionKind: 'remote' });
    const r403 = await invoke('GET', `${PREFIX}/api/proof-refinement`, { stamp: nonLocalStamp });
    assert.equal(r403.status, 403);
    const r403Post = await invoke('POST', `${PREFIX}/api/proof-refinement/branches`, {
      body: { baseArtifactId: v1.artifactId, name: 'x', objective: 'y' },
      stamp: nonLocalStamp,
    });
    assert.equal(r403Post.status, 403);

    // 2. Unknown fields rejected 400
    const r400Unknown = await invoke('POST', `${PREFIX}/api/proof-refinement/branches`, {
      body: { baseArtifactId: v1.artifactId, name: 'x', objective: 'y', projectId: 'spoof' },
    });
    assert.equal(r400Unknown.status, 400);

    // 3. Create branch & task through real HTTP routes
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

    // 4. Also create a frozen branch to test Revoke vs Prune visual & semantic separation simultaneously!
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

    // 5. Mount Refinement UI controller on fake DOM wired directly to the HTTP routes!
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
    assert.ok(fullText.includes('Proof Diff'));
    assert.ok(fullText.includes('3 → 2 (-1)'));
    assert.ok(fullText.includes('Direct proof removes heavy lemma B cleanly.'));
    assert.ok(fullText.includes('Main 定性说明'));

    // Verify STRICT visual & semantic isolation between Prune and Revoke!
    const pruneBoxes = host.findAll((n) => n.dataset?.semantic === 'prune-non-destructive');
    const revokeBoxes = host.findAll((n) => n.dataset?.semantic === 'revoke-error-freeze');
    assert.equal(pruneBoxes.length, 1);
    assert.ok(revokeBoxes.length >= 1, 'Expected at least one Revoke freeze banner');
    assert.ok(pruneBoxes[0].className.includes('pr-prune-box'));
    assert.ok(pruneBoxes[0].allText().includes('并非数学错误撤销'));
    assert.ok(revokeBoxes[0].className.includes('pr-revoke-box'));
    assert.ok(revokeBoxes[0].allText().includes('Revoke · 原证明疑错冻结'));

    // Test inline two-step confirmation for unfreezing frozenBr (no_error)
    const noErrBtn = host.findAll((n) => n.dataset?.action === 'resolve-no-error')[0];
    assert.ok(noErrBtn);
    noErrBtn.onclick();
    const confirmErrBtn = host.findAll((n) => n.dataset?.action === 'confirm-resolve-error')[0];
    assert.ok(confirmErrBtn);
    await confirmErrBtn.onclick();

    // Now test inline two-step confirmation for Merge & Promote (no window.confirm!)
    const mergeBtn = host.findAll((n) => n.dataset?.action === 'decision-merge_promote')[0];
    assert.ok(mergeBtn);
    assert.equal(mergeBtn.disabled, false);
    mergeBtn.onclick();
    const confirmDecisionBtn = host.findAll((n) => n.dataset?.action === 'confirm-refinement-decision')[0];
    assert.ok(confirmDecisionBtn);
    await confirmDecisionBtn.onclick();

    assert.equal(artifactsRefreshed, 1);
    const finalArtifacts = await proofArtifacts.list({ projectId });
    assert.equal(finalArtifacts.artifacts.length, 2);
    const promoted = finalArtifacts.artifacts.find((a) => a.artifactId === finalArtifacts.canonicalArtifactId);
    assert.equal(promoted.displayVersion, 'v1.1');
    assert.equal(promoted.factCount, 2);
  } finally {
    globalThis.document = prevDoc;
    await env.cleanup();
  }
});

test('Phase 3C: math_proof_refinement tool surface exposes prepare_review/report_error/resolve_error with strict closed replacementMap schema and blocks merge_promote from model tools', async (t) => {
  const registered = new Map();
  const forwarded = [];
  const fakeSdk = {
    dataDir: '/tmp/hana-ref3c-tools',
    tools: {
      register: async (def) => {
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
  };
  const noop = async () => ({});
  const fakeResearch = {
    run: noop, status: noop, setupStatus: noop, setToolMode: noop,
    result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop,
  };
  const fakeProjects = {
    create: noop, list: noop, status: noop, assign: noop, start: noop,
    stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, mainGoal: noop,
    refinement: async (args) => {
      forwarded.push(args);
      return { ok: true, action: args.action };
    },
  };
  const reg = await registerMathResearch(fakeSdk, fakeResearch, fakeProjects);
  t.after(() => reg.dispose());

  const tool = registered.get('math_proof_refinement');
  assert.ok(tool, 'math_proof_refinement must be registered');
  const actions = tool.parameters.properties.action.enum;
  assert.ok(actions.includes('prepare_review'));
  assert.ok(actions.includes('report_error'));
  assert.ok(actions.includes('resolve_error'));
  assert.equal(actions.includes('merge_promote'), false, 'merge_promote must NEVER be exposed on model tool');
  assert.equal(actions.includes('save_alternative'), false, 'save_alternative must NEVER be exposed on model tool');

  // Strict closed replacementMap item schema check (OpenAI/GPT strict-mode compatible)
  const replProp = tool.parameters.properties.replacementMap;
  const arrSchema = replProp.anyOf.find((s) => s.type === 'array');
  assert.ok(arrSchema);
  assert.equal(arrSchema.items.additionalProperties, false);
  const itemKeys = Object.keys(arrSchema.items.properties);
  assert.deepEqual(new Set(arrSchema.items.required), new Set(itemKeys));

  // Normalizer aliases for Phase 3 actions
  const normPrep = normalizeToolInput('math_proof_refinement', {
    action: 'prepare_review',
    project_id: 'project-abc',
    branch_id: 'rb-0123456789ab',
    task_id: 'rt-0123456789ab',
    candidate_root_fact_ids: ['0123456789abcdef'],
    target_statement: 'Theorem X',
    replacement_map: [{
      oldFactId: '1111111111111111',
      newFactId: '0123456789abcdef',
      relation: 'exact',
      newAssumptions: null,
      assumptionsConfirmed: null,
      downstreamRebuiltFactIds: null,
      note: null,
    }],
  });
  assert.deepEqual(normPrep.factIds, ['0123456789abcdef']);
  assert.equal(normPrep.targetStatement, 'Theorem X');

  // Execute prepare_review with nullable fields cleanly stripped
  const ctx = { sessionId: 'sess-main', agentId: 'main-agent' };
  const prepOut = await tool.execute({ ...normPrep, context: ctx });
  assert.equal(prepOut.isError, false);
  assert.equal(forwarded.at(-1).action, 'prepare_review');

  // Execute report_error & resolve_error
  const repOut = await tool.execute({
    action: 'report_error',
    projectId: 'project-abc',
    branchId: 'rb-0123456789ab',
    suspect_fact_ids: ['0123456789abcdef'],
    reason: 'Suspected sign gap',
    context: ctx,
  });
  assert.equal(repOut.isError, false);
  assert.equal(forwarded.at(-1).action, 'report_error');

  const resOut = await tool.execute({
    action: 'resolve_error',
    projectId: 'project-abc',
    branchId: 'rb-0123456789ab',
    outcome: 'no_error',
    reason: 'Confirmed correct',
    context: ctx,
  });
  assert.equal(resOut.isError, false);
  assert.equal(forwarded.at(-1).action, 'resolve_error');
});
