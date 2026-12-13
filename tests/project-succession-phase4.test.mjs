// Phase 4 tests:
//   4A: Narrow high-level workflow tool `fork_project_from_proof` (recursive Strict Schema, short IDs,
//       explicit confirmSupersede gate, active-Goal verbatim recovery, branch snapshot wrapper,
//       idempotency, index.js delegate Proxy, error catalog & Host redaction) + official Skill contract.
//   4B: Clean read-centric Research Dashboard classification (primary list excludes `superseded` & `staging`,
//       preserves subprojects under parent), local-gated `GET /workspace-monitor/api/project-lineage`,
//       read-only historical generations drawer (`Gen N · 历史 M 代`), compact `衍生自` provenance badge,
//       concise top seed-review alert banner, and ZERO embedded heavy text forms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { registerWorkflowTools, buildWorkflowToolDefinitions } from '../packages/hana-math/workflow-tools.mjs';
import { validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createProjectLineageController } from '../packages/hana-math/ui/dashboard/lineage-view.mjs';
import { LIVE_APP } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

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
  throw new Error('Python >= 3.11 required for Phase 4 integration tests');
}

const PYTHON_BIN = await resolvePythonBin();

async function dispatchRealCore(dataDir, { projectId, operation, args = {}, role = 'main', author = 'saved-main', workerId = null, verification = null }) {
  const req = {
    schemaVersion: 1,
    requestId: randomUUID(),
    operation,
    context: {
      projectId,
      runId: 'run-p4-test',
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

async function submitVerifiedFact(dataDir, projectId, { statement, proof, predecessors = [], glossary_introduces = {} }) {
  const args = {
    statement,
    proof,
    predecessors,
    glossary_introduces,
    intuition: 'Phase 4 synthetic verified fact',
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
      verifierSessionId: 'verifier-p4',
      report: {
        verdict: 'correct',
        verification_report: { summary: 'Verified step.', critical_errors: [], gaps: [] },
        repair_hints: '',
      },
    },
  });
  assert.equal(sub.accepted, true);
  return sub.fact_id;
}

async function createFixtureWithRealCore(t) {
  let activeDataDir = null;
  const f = await fixture(t, {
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

async function setupSeededProject(f, svc, { title = 'Index-4 Rigidity Gen 1', problem = 'Prove Theorem C on Sigma.' } = {}) {
  const created = await f.create({
    problem,
    title,
    operatorProfile: 'Synthetic researcher',
    startGoal: false,
  });
  const pid = created.projectId;
  const fidA = await submitVerifiedFact(f.dataDir, pid, {
    statement: 'Base Lemma A: For all real x >= 0, g(x) = x^2 is nonnegative.',
    proof: 'Pointwise nonnegativity of real squares x^2 >= 0 establishes Base Lemma A on [0, infinity).',
    glossary_introduces: { g: 'base quadratic functional' },
  });
  const fidB = await submitVerifiedFact(f.dataDir, pid, {
    statement: 'Intermediate Lemma B: Under Base Lemma A, energy E(u) is strictly convex.',
    proof: 'Integrating the positive second variation guaranteed by Base Lemma A shows strict convexity of E(u).',
    predecessors: [fidA],
  });
  const fidC = await submitVerifiedFact(f.dataDir, pid, {
    statement: 'Main Theorem C: Strict convexity from Lemma B implies uniqueness of minimizers.',
    proof: 'Applying Intermediate Lemma B to any two minimizers shows their midpoint has strictly lower energy unless identical.',
    predecessors: [fidB],
  });
  const extracted = await svc.proofArtifacts.extract({
    projectId: pid,
    rootFactIds: [fidC],
    artifactKind: 'independent_result',
    targetStatement: 'Main Theorem C: Strict convexity from Lemma B implies uniqueness of minimizers.',
    title: 'Uniqueness Theorem C',
    setCanonical: true,
    createdBy: 'creator',
  });
  return {
    projectId: pid,
    fidA,
    fidB,
    fidC,
    artifactId: extracted.artifact.artifactId,
    contentHash: extracted.artifact.contentHash,
  };
}

// Minimal recursive Strict JSON Schema verifier (OpenAI strict mode)
function assertRecursiveStrictSchema(schema, label = 'root') {
  assert.ok(schema && typeof schema === 'object', `${label}: schema must be object`);
  if (schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'))) {
    assert.equal(schema.additionalProperties, false, `${label}: additionalProperties must be false`);
    const props = Object.keys(schema.properties || {});
    assert.deepEqual([...(schema.required || [])].sort(), [...props].sort(), `${label}: every property must be in required`);
    for (const [k, sub] of Object.entries(schema.properties || {})) {
      assertRecursiveStrictSchema(sub, `${label}.${k}`);
    }
  }
  if (schema.items) assertRecursiveStrictSchema(schema.items, `${label}[]`);
}

// Lightweight DOM mock for testing createProjectLineageController without browser runtime
function createMiniDom() {
  class MiniNode {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.textContent = '';
      this.title = '';
      this.type = '';
      this.hidden = false;
      this.dataset = {};
      this.attributes = {};
      this.childNodes = [];
      this.onclick = null;
      this.ownerDocument = doc;
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    appendChild(child) { this.childNodes.push(child); return child; }
    replaceChildren(...children) { this.childNodes = [...children]; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const ch of this.childNodes) ch.findAll(pred, out);
      return out;
    }
  }
  const doc = {
    createElement(tag) { return new MiniNode(tag); },
  };
  return { doc, root: new MiniNode('div') };
}

function createMockHonoApp() {
  const routes = { GET: [], POST: [] };
  const compile = (pattern) => {
    const regexStr = `^${pattern.replace(/:([A-Za-z0-9_]+)/g, '([^/]+)')}$`;
    return new RegExp(regexStr);
  };
  return {
    get(pattern, handler) { routes.GET.push({ pattern, re: compile(pattern), handler }); },
    post(pattern, handler) { routes.POST.push({ pattern, re: compile(pattern), handler }); },
    async request(method, rawUrl, { body = null, stamp = null, headers = {} } = {}) {
      const urlObj = new URL(rawUrl, 'http://localhost');
      const entry = routes[method].find((r) => r.re.test(urlObj.pathname));
      assert.ok(entry, `No route matched ${method} ${urlObj.pathname}`);
      const ac = new AbortController();
      const rawReq = {
        method,
        url: urlObj.toString(),
        signal: ac.signal,
        body: body !== null ? JSON.stringify(body) : null,
        headers: {
          get(k) {
            const key = Object.keys(headers).find((h) => h.toLowerCase() === k.toLowerCase());
            return key ? headers[key] : null;
          },
        },
        async json() { return body; },
      };
      const ctx = {
        req: { raw: rawReq, url: urlObj.toString() },
        get(k) { return k === 'appRequestContext' ? stamp : null; },
      };
      return await entry.handler(ctx);
    },
  };
}

const LOCAL_STAMP = Object.freeze({
  appId: LIVE_APP,
  agentId: null,
  document: null,
  principal: Object.freeze({
    kind: 'app',
    appId: LIVE_APP,
    credentialKind: 'app_surface_session',
    connectionKind: 'local',
    credentialId: 'surface-p4-1',
  }),
});

test('4A: fork_project_from_proof satisfies recursive Strict Schema, enforces confirmSupersede & active-Goal recovery, resolves short IDs, supports branch snapshots, idempotency, index.js delegate Proxy, and Host error redaction', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    const gen1 = await setupSeededProject(f, svc, { title: 'Rigidity Phase 4 Gen 1' });

    // 1. Recursive Strict JSON Schema + zero-masking Draft 2020-12 check
    const defs = buildWorkflowToolDefinitions({ projects: svc, proofArtifacts: svc.proofArtifacts, papers: {} });
    const forkDef = defs.find((d) => d.name === 'fork_project_from_proof');
    assert.ok(forkDef, 'fork_project_from_proof must be registered');
    assertRecursiveStrictSchema(forkDef.parameters, 'fork_project_from_proof');

    const fullNullPayload = {
      sourceProjectId: gen1.projectId,
      mode: 'derive_new_goal',
      sourceArtifactId: gen1.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Schema Valid Derived',
      newProblem: 'Prove extension D.',
      confirmSupersede: null,
      startGoal: false,
      idempotencyKey: 'p4a-schema-ok',
      detail: 'summary',
    };
    assert.equal(validateStrictJsonSchemaValue(fullNullPayload, forkDef.parameters, 'fork_project_from_proof').ok, true);
    // Unpadded shorthand MUST fail strict schema!
    assert.equal(validateStrictJsonSchemaValue({ sourceProjectId: gen1.projectId, mode: 'derive_new_goal' }, forkDef.parameters, 'fork_project_from_proof').ok, false);

    // 2. Register via exact index.js delegate Proxy pattern
    const delegate = (target) => new Proxy(Object.create(null), {
      get: (_obj, method) => (...args) => target()[method](...args),
    });
    const tools = new Map();
    const proxySdk = {
      dataDir: f.dataDir,
      tools: {
        async register(def) { tools.set(def.name, def); return () => { tools.delete(def.name); }; },
      },
    };
    const disposeTools = await registerWorkflowTools(proxySdk, {
      projects: delegate(() => svc),
      proofArtifacts: delegate(() => svc.proofArtifacts),
      papers: delegate(() => ({})),
    });
    t.after(() => disposeTools());
    const forkTool = tools.get('fork_project_from_proof');

    // 3. Negative input guards (spoof key, mutual exclusion, missing newProblem)
    const spoofRes = await forkTool.execute({ ...fullNullPayload, sessionPath: '/etc/passwd' }, origin);
    assert.equal(spoofRes.isError, true);
    assert.equal(spoofRes.details.error.code, 'WORKFLOW_INVALID_INPUT');

    const missingProbRes = await forkTool.execute({ ...fullNullPayload, newProblem: null }, origin);
    assert.equal(missingProbRes.isError, true);
    assert.equal(missingProbRes.details.error.code, 'WORKFLOW_INVALID_INPUT');

    const bothSrcRes = await forkTool.execute({ ...fullNullPayload, sourceBranchId: 'rb-0123456789ab', seedRootFactIds: [gen1.fidC] }, origin);
    assert.equal(bothSrcRes.isError, true);
    assert.equal(bothSrcRes.details.error.code, 'WORKFLOW_INVALID_INPUT');

    // 4. supersede_goal without confirmSupersede: true -> user_decision_required with canonical recovery args
    const shortProj = gen1.projectId.replace(/^project-/, '').slice(0, 6);
    const shortArt = gen1.artifactId.slice(3, 9);
    const unconfirmed = await forkTool.execute({
      sourceProjectId: shortProj,
      mode: 'supersede_goal',
      sourceArtifactId: shortArt,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Rigidity Phase 4 Gen 2',
      newProblem: null,
      confirmSupersede: false,
      startGoal: false,
      idempotencyKey: 'p4a-sup-1',
      detail: 'summary',
    }, origin);
    assert.equal(unconfirmed.isError, true);
    assert.equal(unconfirmed.details.error.code, 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED');
    assert.equal(unconfirmed.details.error.category, 'user_decision_required');
    assert.equal(unconfirmed.details.error.recovery.requiresUserApproval, true);
    assert.equal(unconfirmed.details.error.recovery.arguments.sourceProjectId, gen1.projectId);
    assert.equal(unconfirmed.details.error.recovery.arguments.sourceArtifactId, gen1.artifactId);
    assert.equal(unconfirmed.details.error.recovery.arguments.confirmSupersede, true);

    // 5. supersede_goal while source Goal is active -> recoverable_state with verbatim executable recovery!
    await svc.goal('start', { projectId: gen1.projectId, authorized: true }, origin);
    const activeBlocked = await forkTool.execute({
      sourceProjectId: shortProj,
      mode: 'supersede_goal',
      sourceArtifactId: shortArt,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Rigidity Phase 4 Gen 2',
      newProblem: null,
      confirmSupersede: true,
      startGoal: false,
      idempotencyKey: 'p4a-sup-1',
      detail: 'summary',
    }, origin);
    assert.equal(activeBlocked.isError, true);
    assert.equal(activeBlocked.details.error.code, 'PROJECT_SUCCESSION_GOAL_ACTIVE');
    assert.equal(activeBlocked.details.error.category, 'recoverable_state');
    assert.equal(activeBlocked.details.error.recovery.tool, 'math_goal');
    assert.equal(activeBlocked.details.error.recovery.action, 'pause');
    assert.equal(activeBlocked.details.error.recovery.arguments.projectId, gen1.projectId);

    // Execute recovery verbatim!
    const paused = await svc.goal(activeBlocked.details.error.recovery.action, activeBlocked.details.error.recovery.arguments, origin);
    assert.equal(paused.state, 'paused');

    // 6. Retry supersede_goal with short IDs + confirmSupersede: true -> succeeds, compact summary + idempotent replay
    const supOk = await forkTool.execute({
      sourceProjectId: shortProj,
      mode: 'supersede_goal',
      sourceArtifactId: shortArt,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Rigidity Phase 4 Gen 2',
      newProblem: null,
      confirmSupersede: true,
      startGoal: false,
      idempotencyKey: 'p4a-sup-1',
      detail: 'summary',
    }, origin);
    assert.equal(supOk.isError, undefined);
    assert.equal(supOk.details.ok, true);
    assert.equal(supOk.details.mode, 'supersede_goal');
    assert.equal(supOk.details.sourceProjectId, gen1.projectId);
    assert.equal(supOk.details.sourceArtifactId, gen1.artifactId);
    assert.equal(supOk.details.workspaceGeneration, 2);
    assert.equal(supOk.details.supersedesProjectId, gen1.projectId);
    assert.equal(supOk.details.mountedSeedCount, 3);
    assert.equal(supOk.details.mountedEdgeCount, 2);
    assert.ok(typeof supOk.details.nextStep === 'string');

    // Idempotent replay with same key -> exact same projectId
    const supReplay = await forkTool.execute({
      sourceProjectId: shortProj,
      mode: 'supersede_goal',
      sourceArtifactId: shortArt,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Rigidity Phase 4 Gen 2',
      newProblem: null,
      confirmSupersede: true,
      startGoal: false,
      idempotencyKey: 'p4a-sup-1',
      detail: 'summary',
    }, origin);
    assert.equal(supReplay.isError, undefined);
    assert.equal(supReplay.details.projectId, supOk.details.projectId);
    assert.equal(supReplay.details.idempotentReplay, true);

    // 7. derive_new_goal from superseded Gen 1 omitting sourceArtifactId (auto-picks Canonical)
    const derivedRes = await forkTool.execute({
      sourceProjectId: gen1.projectId,
      mode: 'derive_new_goal',
      sourceArtifactId: null,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Independent Extension from Superseded Gen 1',
      newProblem: 'Extend Uniqueness Theorem C to non-compact manifolds.',
      confirmSupersede: null,
      startGoal: false,
      idempotencyKey: 'p4a-derive-1',
      detail: 'full',
    }, origin);
    assert.equal(derivedRes.isError, undefined);
    assert.equal(derivedRes.details.ok, true);
    assert.equal(derivedRes.details.mode, 'derive_new_goal');
    assert.equal(derivedRes.details.workspaceGeneration, 1);
    assert.equal(derivedRes.details.sourceArtifactId, gen1.artifactId);
    assert.equal(derivedRes.details.mountedSeedCount, 3);

    // 8. Branch-snapshot fork via fork_project_from_proof on active Gen 2 (with short branch ID)
    const gen2Id = supOk.details.projectId;
    const gen2Art = await svc.proofArtifacts.extract({
      projectId: gen2Id,
      rootFactIds: [gen1.fidC],
      artifactKind: 'independent_result',
      targetStatement: 'Main Theorem C: Strict convexity from Lemma B implies uniqueness of minimizers.',
      title: 'Gen 2 Baseline C',
      setCanonical: true,
      createdBy: 'creator',
    });
    const br = await svc.refinement({
      action: 'branch_create',
      projectId: gen2Id,
      baseArtifactId: gen2Art.artifact.artifactId,
      name: 'Simplify C on Gen 2',
      objective: 'Produce clean snapshot for follow-up',
    }, origin);
    const shortBranch = br.branch.branchId.slice(3, 9);
    const branchForkRes = await forkTool.execute({
      sourceProjectId: gen2Id,
      mode: 'derive_new_goal',
      sourceArtifactId: null,
      sourceBranchId: shortBranch,
      seedRootFactIds: [gen1.fidC],
      title: 'Branch Snapshot Derived Project',
      newProblem: 'Build quantitative bounds atop branch snapshot C.',
      confirmSupersede: null,
      startGoal: false,
      idempotencyKey: 'p4a-branch-fork-1',
      detail: 'summary',
    }, origin);
    assert.equal(branchForkRes.isError, undefined);
    assert.equal(branchForkRes.details.ok, true);
    assert.equal(branchForkRes.details.snapshotCreatedFromBranch, true);
    assert.equal(branchForkRes.details.mountedSeedCount, 3);
    // Canonical Pointer on Gen 2 MUST remain untouched!
    const gen2ArtsAfter = await svc.proofArtifacts.list({ projectId: gen2Id });
    assert.equal(gen2ArtsAfter.canonicalArtifactId, gen2Art.artifact.artifactId);

    // 9. Host error redaction on fork_project_from_proof
    const failingDef = buildWorkflowToolDefinitions({
      projects: {
        list: async () => ({ projects: [{ projectId: gen1.projectId }] }),
        forkFromProof: async () => {
          const e = new Error('SECRET_TOKEN=/Users/private/secret.key leaked');
          e.code = 'APP_HOST_ERROR';
          e.operation = 'sessions.create';
          e.kind = 'host';
          throw e;
        },
      },
      proofArtifacts: svc.proofArtifacts,
      papers: {},
    }).find((d) => d.name === 'fork_project_from_proof');
    const redacted = await failingDef.execute({ ...fullNullPayload }, origin);
    assert.equal(redacted.isError, true);
    assert.doesNotMatch(redacted.details.error.message, /SECRET_TOKEN|\/Users\/private/);
    assert.equal(redacted.details.error.hostOperation, 'sessions.create');
  } finally {
    await svc.dispose();
  }
});

test('4B: Dashboard classification excludes superseded from main list, preserves subprojects under parent, serves local-gated /api/project-lineage, and renders clean read-only drawer, derived badge & alert banner with ZERO forms', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    // 1. Create Gen 1 -> pause -> supersede -> Gen 2 (with startGoal: false, then pause so both are catalog-ready)
    const gen1 = await setupSeededProject(f, svc, { title: 'Index-4 Rigidity' });
    await svc.goal('start', { projectId: gen1.projectId, authorized: true }, origin);
    await svc.goal('pause', { projectId: gen1.projectId }, origin);

    const gen2 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      confirmSupersede: true,
      title: 'Index-4 Rigidity',
      startGoal: false,
      idempotencyKey: 'p4b-gen2',
    }, origin);
    await svc.goal('start', { projectId: gen2.projectId, authorized: true }, origin);
    await svc.goal('pause', { projectId: gen2.projectId }, origin);

    // 2. Create independent derived project D1 from superseded Gen 1 + a delegated subproject under D1
    const d1 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'Theta Graph Follow-up',
      newProblem: 'Classify all theta-graph minimal surfaces.',
      startGoal: false,
      idempotencyKey: 'p4b-d1',
    }, origin);
    await svc.goal('start', { projectId: d1.projectId, authorized: true }, origin);
    const d1Status = await svc.status(d1.projectId, origin);
    const d1MainCtx = { callToken: `main-tok-${d1.projectId}`, sessionPath: d1Status.main.sessionPath };
    const sg = await svc.invoke('math_subgoal', {
      action: 'create',
      title: 'Boundary Regularity Subgoal',
      description: 'Verify boundary regularity along triple junctions.',
    }, d1MainCtx);
    const delegated = await svc.invoke('math_subgoal', {
      action: 'delegate',
      subgoalId: sg.subgoal.subgoalId,
      brief: 'Solve boundary regularity locally.',
    }, d1MainCtx);
    const subId = delegated.childProjectId;
    await svc.goal('pause', { projectId: d1.projectId }, origin);

    // 3. Also create an ordinary standalone Gen 1 project (no history, no derivedFrom, no alerts)
    const plainProj = await setupSeededProject(f, svc, { title: 'Standalone Project' });
    await svc.goal('start', { projectId: plainProj.projectId, authorized: true }, origin);
    await svc.goal('pause', { projectId: plainProj.projectId }, origin);

    // Register real Workspace Dashboard routes
    const app = createMockHonoApp();
    registerWorkspaceDashboardRoutes(app, svc.workspaceDashboard);

    // --- Route security checks on GET /workspace-monitor/api/project-lineage ---
    const noStampResp = await app.request('GET', '/workspace-monitor/api/project-lineage');
    assert.equal(noStampResp.status, 403);
    const remoteStampResp = await app.request('GET', '/workspace-monitor/api/project-lineage', {
      stamp: { ...LOCAL_STAMP, principal: { ...LOCAL_STAMP.principal, connectionKind: 'remote' } },
    });
    assert.equal(remoteStampResp.status, 403);
    const queryResp = await app.request('GET', '/workspace-monitor/api/project-lineage?foo=1', { stamp: LOCAL_STAMP });
    assert.equal(queryResp.status, 400);

    // --- Primary list classification check (ZERO superseded duplicates; subproject stays under parent D1!) ---
    const curResp = await app.request('GET', '/workspace-monitor/current', { stamp: LOCAL_STAMP });
    assert.equal(curResp.status, 200);
    const curBody = await curResp.json();
    assert.ok(Array.isArray(curBody.projects));
    const listedIds = curBody.projects.map((p) => p.projectId);
    assert.equal(listedIds.includes(gen1.projectId), false, 'Superseded Gen 1 MUST NOT appear in primary dashboard list');
    assert.equal(listedIds.includes(gen2.projectId), true, 'Active Gen 2 must appear in primary dashboard list');
    assert.equal(listedIds.includes(d1.projectId), true, 'Independent derived D1 must appear in primary dashboard list');
    assert.equal(listedIds.includes(plainProj.projectId), true, 'Standalone project must appear in primary dashboard list');

    // Select D1 -> subproject expands under D1 with role === 'subproject'
    const selD1 = await app.request('POST', '/workspace-monitor/select', {
      stamp: LOCAL_STAMP,
      body: { projectId: d1.projectId },
    });
    assert.equal(selD1.status, 200);
    const selD1Body = await selD1.json();
    assert.equal(selD1Body.projectId, d1.projectId);
    const subRow = selD1Body.projects.find((p) => p.projectId === subId);
    assert.ok(subRow, 'Historical/delegated subproject must remain nested under parent D1');
    assert.equal(subRow.role, 'subproject');
    assert.equal(selD1Body.projects.some((p) => p.projectId === gen1.projectId), false, 'Superseded Gen 1 still excluded');

    // --- File a downstream seed-invalidation alert from D1 targeting Gen 1 ---
    await svc.invalidateProjectSeed({
      projectId: d1.projectId,
      factId: gen1.fidB,
      reason: 'Boundary mode breaks strict convexity in Lemma B',
      evidenceSummary: 'Counterexample constructed on triple junction',
    }, origin);

    // Helper fetch adapter routing createProjectLineageController -> mock Hono app
    const fetchApi = async (urlPath) => app.request('GET', urlPath, { stamp: LOCAL_STAMP });
    const selectedHistory = [];
    const onSelectProject = async (pid) => {
      selectedHistory.push(pid);
      const r = await app.request('POST', '/workspace-monitor/select', { stamp: LOCAL_STAMP, body: { projectId: pid } });
      assert.equal(r.status, 200);
      return true;
    };

    const { root } = createMiniDom();
    const ctrl = createProjectLineageController({ fetchApi, onSelectProject });
    ctrl.mount(root);
    t.after(() => ctrl.dispose());

    // A. Viewing standalone Gen 1 project -> lineage bar stays HIDDEN (zero clutter!)
    await onSelectProject(plainProj.projectId);
    await ctrl.refresh(plainProj.projectId);
    assert.equal(root.hidden, true, 'Standalone Gen 1 with no history/derivedFrom/alerts must stay hidden');

    // B. Viewing Gen 2 -> renders `Gen 2 · 历史 1 代 ▾` collapsible drawer, zero forms
    await onSelectProject(gen2.projectId);
    const gen2Lineage = await ctrl.refresh(gen2.projectId);
    assert.equal(gen2Lineage.workspaceGeneration, 2);
    assert.equal(gen2Lineage.historicalGenerations.length, 1);
    assert.equal(gen2Lineage.historicalGenerations[0].projectId, gen1.projectId);
    assert.equal(root.hidden, false);

    // Strictly ZERO <form>, <input>, <textarea> anywhere!
    assert.equal(root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA'].includes(n.tagName)).length, 0);

    const drawerToggle = root.findAll((n) => n.dataset.action === 'toggle-history-drawer')[0];
    assert.ok(drawerToggle, 'Gen 2 must render collapsible history drawer toggle');
    assert.match(drawerToggle.textContent, /Gen 2 · 历史 1 代/);
    assert.equal(drawerToggle.getAttribute('aria-expanded'), 'false');

    // Expand drawer -> click Gen 1 -> switches read-only to superseded Gen 1!
    drawerToggle.onclick();
    assert.equal(root.findAll((n) => n.dataset.role === 'historical-generations-drawer').length, 1);
    const histBtn = root.findAll((n) => n.dataset.action === 'select-historical-generation')[0];
    assert.ok(histBtn && histBtn.dataset.projectId === gen1.projectId);
    await histBtn.onclick();

    // C. Now viewing superseded Gen 1 read-only:
    //    - `/current` still does NOT pollute main switcher with duplicate Gen 1
    //    - lineage bar shows `历史代际 · Gen 1（只读封存）` + `返回现役 Gen 2`
    //    - top alert banner shows the pending seed-review alert from D1!
    const curOnGen1 = await (await app.request('GET', '/workspace-monitor/current', { stamp: LOCAL_STAMP })).json();
    assert.equal(curOnGen1.projectId, gen1.projectId);
    assert.equal(curOnGen1.projects.some((p) => p.projectId === gen1.projectId), false, 'Viewing historical Gen 1 must NOT add duplicate pill to primary switcher');

    const gen1Lineage = await ctrl.refresh(gen1.projectId);
    assert.equal(gen1Lineage.isSuperseded, true);
    assert.equal(gen1Lineage.seedReviewAlerts.pendingCount, 1);
    assert.equal(root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA'].includes(n.tagName)).length, 0);

    const supBadge = root.findAll((n) => n.className.includes('lineage-pill-superseded'))[0];
    assert.ok(supBadge && /历史代际 · Gen 1（只读封存）/.test(supBadge.textContent));
    const returnBtn = root.findAll((n) => n.dataset.action === 'return-active-generation')[0];
    assert.ok(returnBtn && returnBtn.dataset.projectId === gen2.projectId);
    assert.match(returnBtn.textContent, /返回现役 Gen 2/);

    const alertBanner = root.findAll((n) => n.dataset.role === 'seed-review-alert-banner')[0];
    assert.ok(alertBanner, 'Source project with pending seed alert must render top read-only alert banner');
    const alertText = alertBanner.findAll((n) => n.className === 'lineage-alert-text')[0].textContent;
    assert.match(alertText, /待复核基座告警（1）/);
    assert.match(alertText, /Theta Graph Follow-up/);
    assert.match(alertText, new RegExp(gen1.fidB.slice(0, 10)));
    assert.match(alertText, /Agent/);

    // Attempting to POST a refinement branch while viewing superseded Gen 1 MUST return HTTP 403 PROJECT_SUPERSEDED_READONLY
    const postBlocked = await app.request('POST', '/workspace-monitor/api/proof-refinement/branches', {
      stamp: LOCAL_STAMP,
      body: { baseArtifactId: gen1.artifactId, name: 'Blocked UI branch', objective: 'Must fail with 403' },
    });
    assert.equal(postBlocked.status, 403);
    assert.equal((await postBlocked.json()).error?.code, 'PROJECT_SUPERSEDED_READONLY');

    // Clicking `返回现役 Gen 2` switches right back to Gen 2!
    await returnBtn.onclick();
    const curBack = await (await app.request('GET', '/workspace-monitor/current', { stamp: LOCAL_STAMP })).json();
    assert.equal(curBack.projectId, gen2.projectId);

    // D. Viewing derived D1 -> renders compact `衍生自：<源项目> · <Artifact>` badge and jumps read-only to Gen 1!
    await onSelectProject(d1.projectId);
    const d1Lineage = await ctrl.refresh(d1.projectId);
    assert.equal(d1Lineage.derivedFrom.sourceProjectId, gen1.projectId);
    assert.equal(d1Lineage.derivedFrom.sourceArtifactId, gen1.artifactId);
    assert.equal(root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA'].includes(n.tagName)).length, 0);

    const derivedBtn = root.findAll((n) => n.dataset.action === 'jump-derived-source')[0];
    assert.ok(derivedBtn, 'Derived project must render clickable 衍生自 provenance badge');
    assert.match(derivedBtn.textContent, /衍生自：Index-4 Rigidity · Uniqueness Theorem C/);
    await derivedBtn.onclick();
    assert.equal(selectedHistory.at(-1), gen1.projectId);
  } finally {
    await svc.dispose();
  }
});
