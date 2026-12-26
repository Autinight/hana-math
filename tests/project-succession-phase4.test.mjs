// Phase 4 tests:
//   4A: Narrow high-level workflow tool `fork_project_from_proof` (recursive Strict Schema, short IDs,
//       explicit confirmSupersede gate, active-Goal verbatim recovery, branch snapshot wrapper,
//       idempotency, index.js delegate Proxy, error catalog & Host redaction) + official Skill contract.
//   4B: Clean read-centric Research Dashboard classification (primary list excludes `superseded` & `staging`,
//       keeps Objectives inside the project), local-gated `GET /workspace-monitor/api/project-lineage`,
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
import { appendSeedReviewAlert } from '../packages/hana-math/seed-provenance.mjs';
import { registerWorkflowTools, buildWorkflowToolDefinitions } from '../packages/hana-math/workflow-tools.mjs';
import { validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createProjectLineageController } from '../packages/hana-math/ui/dashboard/lineage-view.mjs';
import { createProofRefinementController } from '../packages/hana-math/ui/dashboard/refinement-view.mjs';
import { createWorkspaceMonitor } from '../packages/hana-math/ui/dashboard/workspace-monitor.mjs';
import { LIVE_APP } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { fixture, origin, initialCollaboration } from './helpers/project-service-fixture.mjs';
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
  throw new Error('Python >= 3.11 required for Phase 4 integration tests');
}

const PYTHON_BIN = await resolvePythonBin();

async function dispatchRealCore(dataDir, { projectId, operation, args = {}, role = 'main', author = 'saved-main', runId = 'run-p4-test', workerId = null, verification = null }) {
  const req = {
    schemaVersion: 1,
    requestId: randomUUID(),
    operation,
    context: {
      projectId,
      runId,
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

async function submitVerifiedFact(dataDir, projectId, { statement, proof, predecessors = [], glossary_introduces = {}, external_refs = [] }) {
  const args = {
    statement,
    proof,
    predecessors,
    glossary_introduces,
    intuition: 'Phase 4 synthetic verified fact',
    external_refs,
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
          runId: binding.runId || 'run-p4-test',
          role: binding.role || 'main',
          author: binding.author || 'saved-main',
        });
      },
      async dispose() { return { confirmed: true }; },
    }),
  });
  activeDataDir = f.dataDir;
  f.research.projectDashboardWriteState = () => Object.freeze({ pending: false, endedAt: 0 });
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
    mainCtx: created.context,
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
      this.value = '';
      this.placeholder = '';
      this.rows = 0;
      this.disabled = false;
      this.selected = false;
      this.hidden = false;
      this.dataset = {};
      this.attributes = {};
      this.childNodes = [];
      this.onclick = null;
      this.onchange = null;
      this.oninput = null;
      this.ownerDocument = doc;
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    appendChild(child) { this.childNodes.push(child); return child; }
    append(...children) { this.childNodes.push(...children); }
    replaceChildren(...children) { this.childNodes = [...children]; }
    allText() {
      return `${this.textContent || ''}${this.childNodes.map((ch) => (typeof ch === 'string' ? ch : ch.allText())).join('')}`;
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const ch of this.childNodes) {
        if (ch && typeof ch.findAll === 'function') ch.findAll(pred, out);
      }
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
    const shortProject = await forkTool.execute({ ...fullNullPayload, sourceProjectId: gen1.projectId.slice(8, 14) }, origin);
    assert.equal(shortProject.details.error.code, 'WORKFLOW_INVALID_INPUT');
    const shortArt = gen1.artifactId.slice(3, 9);
    const unconfirmed = await forkTool.execute({
      sourceProjectId: gen1.projectId,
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
    assert.equal(unconfirmed.details.error.recovery.requiresExplicitDecision, true);
    assert.equal(unconfirmed.details.error.recovery.arguments.sourceProjectId, gen1.projectId);
    assert.equal(unconfirmed.details.error.recovery.arguments.sourceArtifactId, gen1.artifactId);
    assert.equal(unconfirmed.details.error.recovery.arguments.confirmSupersede, true);

    // Duplicate seedRootFactIds rejected before confirmation gate; recovery.arguments satisfies strict schema directly.
    const dupSeeds = await forkTool.execute({
      sourceProjectId: gen1.projectId,
      mode: 'supersede_goal',
      sourceArtifactId: null,
      sourceBranchId: 'rb-any',
      seedRootFactIds: ['0123456789abcdef', '0123456789abcdef'],
      title: null,
      newProblem: null,
      confirmSupersede: false,
      startGoal: false,
      idempotencyKey: null,
      detail: 'summary',
    }, origin);
    assert.equal(dupSeeds.isError, true);
    assert.equal(dupSeeds.details.error.code, 'WORKFLOW_INVALID_INPUT');
    assert.equal(Object.keys(unconfirmed.details.error.recovery.arguments).length, 11);

    // 5. supersede_goal while source Goal is active -> recoverable_state with verbatim executable recovery!
    await startGoal(f, gen1.projectId);
    const activeBlocked = await forkTool.execute({
      sourceProjectId: gen1.projectId,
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

    // 6. Retry supersede_goal with a short artifact ID + confirmSupersede: true -> succeeds, compact summary + idempotent replay
    const supOk = await forkTool.execute({
      sourceProjectId: gen1.projectId,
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
      sourceProjectId: gen1.projectId,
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
    const startedGen2 = await svc.startRefinement({
      projectId: gen2Id,
      baseArtifactId: gen2Art.artifact.artifactId,
      branchName: 'Simplify C on Gen 2',
      objective: 'Produce clean snapshot for follow-up',
      taskType: 'consolidate',
    }, origin);
    const shortBranch = startedGen2.branchId.slice(3, 9);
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

test('4B: Dashboard classification excludes superseded from main list, keeps Objectives inside the project, serves local-gated /api/project-lineage, and renders clean read-only drawer, derived badge & alert banner with ZERO forms', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    // 1. Create Gen 1 -> pause -> supersede -> Gen 2 (with startGoal: false, then pause so both are catalog-ready)
    const gen1 = await setupSeededProject(f, svc, { title: 'Index-4 Rigidity' });
    await startGoal(f, gen1.projectId);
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
    await startGoal(f, gen2.projectId);
    await svc.goal('pause', { projectId: gen2.projectId }, origin);

    // 2. Create independent derived project D1 from superseded Gen 1 and add an Objective inside D1
    const d1 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'Theta Graph Follow-up',
      newProblem: 'Classify all theta-graph minimal surfaces.',
      startGoal: false,
      idempotencyKey: 'p4b-d1',
    }, origin);
    await startGoal(f, d1.projectId);
    const d1MainCtx = await forkMain(f, d1.projectId);
    const initial = await initialCollaboration(f, d1.projectId);
    const { objectiveId } = await svc.invokeObjective('objective', {
      action: 'create', title: 'Boundary Regularity', statement: 'Verify boundary regularity along triple junctions.',
    }, d1MainCtx);
    await svc.goal('pause', { projectId: d1.projectId }, origin);

    // 3. Also create an ordinary standalone Gen 1 project (no history, no derivedFrom, no alerts)
    const plainProj = await setupSeededProject(f, svc, { title: 'Standalone Project' });
    await startGoal(f, plainProj.projectId);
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

    // --- Primary list classification check (ZERO superseded duplicates; no extra project for the Objective) ---
    const curResp = await app.request('GET', '/workspace-monitor/current', { stamp: LOCAL_STAMP });
    assert.equal(curResp.status, 200);
    const curBody = await curResp.json();
    assert.ok(Array.isArray(curBody.projects));
    const listedIds = curBody.projects.map((p) => p.projectId);
    assert.equal(listedIds.includes(gen1.projectId), false, 'Superseded Gen 1 MUST NOT appear in primary dashboard list');
    assert.equal(listedIds.includes(gen2.projectId), true, 'Active Gen 2 must appear in primary dashboard list');
    assert.equal(listedIds.includes(d1.projectId), true, 'Independent derived D1 must appear in primary dashboard list');
    assert.equal(listedIds.includes(plainProj.projectId), true, 'Standalone project must appear in primary dashboard list');

    // Selecting D1 does not turn its Objective into a separate project.
    const selD1 = await app.request('POST', '/workspace-monitor/select', {
      stamp: LOCAL_STAMP,
      body: { projectId: d1.projectId },
    });
    assert.equal(selD1.status, 200);
    const selD1Body = await selD1.json();
    assert.equal(selD1Body.projectId, d1.projectId);
    assert.deepEqual(new Set(selD1Body.projects.map(p => p.projectId)), new Set([gen2.projectId, d1.projectId, plainProj.projectId]));
    const { objectives } = await svc.invokeObjective('objective', { action: 'list' }, d1MainCtx);
    assert.deepEqual(objectives.map(row => [row.objectiveId, row.title]), [
      [initial.objectives[0].objectiveId, 'Free Exploration'], [objectiveId, 'Boundary Regularity'],
    ].sort(([a], [b]) => a.localeCompare(b)));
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
    const alertTextEl = alertBanner.findAll((n) => n.className === 'lineage-alert-text')[0];
    const alertText = alertTextEl.allText();
    assert.match(alertText, /待复核基座告警（1）/);
    assert.match(alertText, /Theta Graph Follow-up/);
    assert.ok(alertText.includes(gen1.fidB), `Alert banner must expose full 16-char Fact ID ${gen1.fidB}`);
    const fidCode = alertBanner.findAll((n) => n.tagName === 'CODE' && n.className === 'lineage-fact-id')[0];
    assert.ok(fidCode, 'Alert banner must render copyable <code class="lineage-fact-id">');
    assert.equal(fidCode.textContent, gen1.fidB);
    assert.equal(fidCode.dataset.factId, gen1.fidB);
    assert.match(alertText, /Boundary mode breaks strict convexity in Lemma B/);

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

// =========================================================================
// Phase 4 QA Closure Regressions (P4-1 .. P4-5)
// =========================================================================

test('P4-1: Unmanaged forked primary projects (startGoal=false) are immediately navigable in /current and /select', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    // Gen 1 starts & pauses (so baseWorkspaceDashboard has a saved publication for Gen 1)
    const gen1 = await setupSeededProject(f, svc, { title: 'P4-1 Gen 1' });
    await startGoal(f, gen1.projectId);
    await svc.goal('pause', { projectId: gen1.projectId }, origin);

    // 1. supersede_goal with DEFAULT startGoal=false (NEVER start Gen 2's Goal!)
    const sup = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      title: 'P4-1 Gen 2 Unmanaged',
      confirmSupersede: true,
      idempotencyKey: 'p4-1-sup',
    }, origin);
    const gen2Id = sup.projectId;
    const gen2Goal = await svc.goal('status', { projectId: gen2Id }, origin);
    assert.equal(gen2Goal.managed, false, 'Gen 2 Goal must remain unmanaged');

    const app = createMockHonoApp();
    registerWorkspaceDashboardRoutes(app, svc.workspaceDashboard);

    // Even when Gen 2 is the ONLY active primary project and Gen 1 had a saved snapshot,
    // /current MUST default to active Gen 2 (not superseded Gen 1!) and allow navigating to Gen 1!
    const curSingleResp = await app.request('GET', '/workspace-monitor/current', { stamp: LOCAL_STAMP });
    assert.equal(curSingleResp.status, 200);
    const curSingle = await curSingleResp.json();
    assert.equal(curSingle.projectId, gen2Id, 'Default dashboard view must land on active unmanaged Gen 2, not superseded Gen 1');

    const linSingleResp = await app.request('GET', '/workspace-monitor/api/project-lineage', { stamp: LOCAL_STAMP });
    assert.equal(linSingleResp.status, 200);
    const linSingle = await linSingleResp.json();
    assert.equal(linSingle.workspaceGeneration, 2);
    assert.equal(linSingle.historicalGenerations.length, 1);
    assert.equal(linSingle.historicalGenerations[0].projectId, gen1.projectId);
    assert.equal(linSingle.historicalGenerations[0].selectable, true);

    // 2. derive_new_goal with explicit startGoal=false (NEVER start D1's Goal!)
    const der = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'P4-1 Derived Unmanaged',
      newProblem: 'Explore downstream corollary without starting Goal yet.',
      startGoal: false,
      idempotencyKey: 'p4-1-der',
    }, origin);
    const d1Id = der.projectId;
    const d1Goal = await svc.goal('status', { projectId: d1Id }, origin);
    assert.equal(d1Goal.managed, false, 'D1 Goal must remain unmanaged');

    // /current MUST list BOTH unmanaged primary projects (Gen 2 & D1) while excluding superseded Gen 1
    const curMultiResp = await app.request('GET', '/workspace-monitor/current', { stamp: LOCAL_STAMP });
    assert.equal(curMultiResp.status, 200);
    const curMulti = await curMultiResp.json();
    assert.ok(Array.isArray(curMulti.projects), 'Multi-root primary list must be present');
    const listedIds = curMulti.projects.map((p) => p.projectId);
    assert.equal(listedIds.includes(gen2Id), true, 'Unmanaged Gen 2 must appear in /current primary list');
    assert.equal(listedIds.includes(d1Id), true, 'Unmanaged derived D1 must appear in /current primary list');
    assert.equal(listedIds.includes(gen1.projectId), false, 'Superseded Gen 1 must remain excluded from primary list');

    // /select MUST return 200 (never 403) for BOTH unmanaged Gen 2 and unmanaged D1, AND read-only Gen 1!
    for (const targetId of [d1Id, gen2Id, gen1.projectId, d1Id]) {
      const selResp = await app.request('POST', '/workspace-monitor/select', {
        stamp: LOCAL_STAMP,
        body: { projectId: targetId },
      });
      assert.equal(selResp.status, 200, `POST /select must return 200 for ${targetId}`);
      const selBody = await selResp.json();
      assert.equal(selBody.projectId, targetId);
    }

    // Verify D1 lineage metadata is readable without starting research
    const d1Lin = await (await app.request('GET', '/workspace-monitor/api/project-lineage', { stamp: LOCAL_STAMP })).json();
    assert.equal(d1Lin.projectId, d1Id);
    assert.equal(d1Lin.derivedFrom?.sourceProjectId, gen1.projectId);
    assert.equal(d1Lin.derivedFrom?.sourceSelectable, true);
  } finally {
    await svc.dispose();
  }
});

test('P4-2 & P4-4: Same-project polling keeps pending seed alerts visible across the preview limit with full 16-char copyable Fact IDs', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    const gen1 = await setupSeededProject(f, svc, { title: 'P4-2 Source Gen 1' });
    await startGoal(f, gen1.projectId);
    await svc.goal('pause', { projectId: gen1.projectId }, origin);

    const d1 = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'derive_new_goal',
      title: 'P4-2 Downstream D1',
      newProblem: 'Check stability of Lemma B and Lemma A.',
      startGoal: false,
      idempotencyKey: 'p4-2-d1',
    }, origin);

    const app = createMockHonoApp();
    registerWorkspaceDashboardRoutes(app, svc.workspaceDashboard);

    // Select Gen 1 and keep staying on Gen 1 across all poll cycles (NO project switch!)
    const selGen1 = await app.request('POST', '/workspace-monitor/select', {
      stamp: LOCAL_STAMP,
      body: { projectId: gen1.projectId },
    });
    assert.equal(selGen1.status, 200);

    const { root } = createMiniDom();
    let lastLineageRefreshPromise = Promise.resolve();
    const fetchApi = async (urlPath) => app.request('GET', urlPath, { stamp: LOCAL_STAMP });
    const lineageCtrl = createProjectLineageController({ fetchApi });
    lineageCtrl.mount(root);
    t.after(() => lineageCtrl.dispose());

    // Wire real createWorkspaceMonitor -> synced callback -> lineageCtrl.refresh
    // /current and /api/project-lineage execute through real registerWorkspaceDashboardRoutes;
    // /api/overview reads real Python Core dashboard_memory with stabilized timestamp so overview stays identical across same-project polls.
    const transport = {
      async ready() { return true; },
      async fetch(urlPath, opts = {}) {
        if (urlPath === '/workspace-monitor/api/overview') {
          const coreRes = await dispatchRealCore(f.dataDir, {
            projectId: gen1.projectId,
            operation: 'dashboard_memory',
            runId: `control-${randomUUID()}`,
            args: { view: 'overview' },
          });
          const payload = { ...coreRes.data, updated_at: 1700000000 };
          const text = JSON.stringify(payload);
          return { ok: true, status: 200, text: async () => text, json: async () => payload };
        }
        const resp = await app.request(opts.method || 'GET', urlPath, {
          stamp: LOCAL_STAMP,
          headers: opts.headers || {},
        });
        const text = await resp.text();
        return {
          ok: resp.ok,
          status: resp.status,
          text: async () => text,
          json: async () => JSON.parse(text),
        };
      },
    };
    const timers = [];
    let pollWaiter = null;
    const notifyPollScheduled = () => {
      if (pollWaiter) {
        const resolve = pollWaiter;
        pollWaiter = null;
        resolve();
      }
    };
    const waitForPollScheduled = async () => {
      const deadlineAt = Date.now() + 5000;
      while (Date.now() < deadlineAt) {
        const found = [...timers].reverse().find((x) => !x.cleared && x.ms === 5000);
        if (found) return found;
        await new Promise((resolve) => {
          pollWaiter = resolve;
          setTimeout(resolve, 25);
        });
      }
      throw new Error('Timed out waiting for workspace monitor poll timer');
    };
    let renderCount = 0;
    const monitor = createWorkspaceMonitor(transport, {
      clear() { lineageCtrl.clear(); },
      render() { renderCount += 1; },
      status() {},
      graphValidated() {},
      projects() {},
      synced(scope) {
        if (scope?.projectId) {
          lastLineageRefreshPromise = lineageCtrl.refresh(scope.projectId);
        }
      },
    }, {
      visibility: { hidden: false, addEventListener() {}, removeEventListener() {} },
      lifecycle: { addEventListener() {}, removeEventListener() {} },
      setTimer(fn, ms) {
        const id = timers.length + 1;
        timers.push({ id, fn, ms, cleared: false });
        if (ms === 5000) notifyPollScheduled();
        return id;
      },
      clearTimer(id) { const item = timers.find((x) => x.id === id); if (item) item.cleared = true; },
      interval: 5000,
      deadline: 30000,
      initialTab: 'overview',
    });
    t.after(() => monitor.dispose());

    const runOnePollCycle = async () => {
      const pending = await waitForPollScheduled();
      pending.cleared = true;
      pending.fn();
      await waitForPollScheduled();
      await lastLineageRefreshPromise;
    };

    // Cycle 0: monitor auto-starts -> initial poll on Gen 1 (0 pending alerts -> hidden)
    await waitForPollScheduled();
    await lastLineageRefreshPromise;
    const initialRenderCount = renderCount;
    assert.equal(initialRenderCount, 1, 'Initial poll renders overview once');
    assert.equal(root.hidden, true, 'Initially Gen 1 has 0 alerts -> strip hidden');
    assert.equal(root.findAll((n) => n.dataset.role === 'seed-review-alert-banner').length, 0);

    // Cycle 1: Downstream D1 invalidates Lemma B -> pendingCount becomes 1
    // Stay on Gen 1 (same project, overview data unchanged!) -> single poll MUST render banner!
    await svc.invalidateProjectSeed({
      projectId: d1.projectId,
      factId: gen1.fidB,
      reason: 'Lemma B convexity counterexample found',
      evidenceSummary: 'Boundary singularity',
    }, origin);

    await runOnePollCycle();
    assert.equal(renderCount, initialRenderCount, 'Overview data did NOT change (same project, unchanged overview)');
    assert.equal(root.hidden, false, 'Alert banner must appear dynamically on same-project poll without remount');
    let banners = root.findAll((n) => n.dataset.role === 'seed-review-alert-banner');
    assert.equal(banners.length, 1);
    let codes = banners[0].findAll((n) => n.tagName === 'CODE' && n.className === 'lineage-fact-id');
    assert.equal(codes.length, 1);
    assert.equal(codes[0].textContent, gen1.fidB, 'P4-4: must expose full 16-char Fact ID');
    assert.equal(codes[0].dataset.factId, gen1.fidB);
    assert.equal(root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA'].includes(n.tagName)).length, 0);

    // Newer reports may fill the entire preview. Revoking C should reveal B again.
    for (let i = 0; i < 20; i++) {
      await appendSeedReviewAlert(f.dataDir, gen1.projectId, {
        reporterProjectId: `project-reporter-${i}`, sourceFactId: gen1.fidC, reason: 'Check Theorem C',
      });
    }
    await runOnePollCycle();
    assert.match(root.allText(), /待复核基座告警（21）/);
    assert.match(root.allText(), /查看最近 20 条/);
    await dispatchRealCore(f.dataDir, {
      projectId: gen1.projectId, operation: 'fact_revoke',
      args: { fact_id: gen1.fidC, reason: 'Confirmed issue in C alone' },
    });
    await runOnePollCycle();
    assert.match(root.allText(), /待复核基座告警（1）/);
    assert.ok(root.allText().includes(gen1.fidB));

    // Cycle 2: Downstream D1 also invalidates Lemma A. Expand the two remaining alerts.
    await svc.invalidateProjectSeed({
      projectId: d1.projectId,
      factId: gen1.fidA,
      reason: 'Lemma A boundary sign failure',
      evidenceSummary: 'Negative test vector',
    }, origin);

    await runOnePollCycle();
    const toggleAlertsBtn = root.findAll((n) => n.dataset.action === 'toggle-alerts-list')[0];
    assert.ok(toggleAlertsBtn, '2 alerts must show toggle button');
    toggleAlertsBtn.onclick();
    const listCodes = root.findAll((n) => n.className === 'lineage-alert-list')[0]
      .findAll((n) => n.tagName === 'CODE' && n.className === 'lineage-fact-id')
      .map((c) => c.textContent);
    assert.equal(listCodes.includes(gen1.fidB), true, 'Expanded list must include full 16-char fidB');
    assert.equal(listCodes.includes(gen1.fidA), true, 'Expanded list must include full 16-char fidA');

    // Cycle 3: Source Gen 1 formally revokes fidA (which cascades to fidB) -> pendingCount becomes 0
    // Single same-project poll MUST immediately clear the old alert banner!
    await dispatchRealCore(f.dataDir, {
      projectId: gen1.projectId,
      operation: 'fact_revoke',
      args: { fact_id: gen1.fidA, reason: 'Confirmed error via downstream review' },
    });

    await runOnePollCycle();
    assert.equal(root.findAll((n) => n.dataset.role === 'seed-review-alert-banner').length, 0, 'Banner must clear immediately on same-project poll once pendingCount returns to 0');
    assert.equal(root.hidden, true, 'Strip must hide cleanly again when Gen 1 has no history/derivedFrom/alerts');
  } finally {
    await svc.dispose();
  }
});

test('P4-3: Superseded project refinement panel displays read-only superseded status instead of active Goal message', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  const prevDoc = globalThis.document;
  try {
    const gen1 = await setupSeededProject(f, svc, { title: 'P4-3 Gen 1' });
    await startGoal(f, gen1.projectId);
    await svc.goal('pause', { projectId: gen1.projectId }, origin);

    const sup = await svc.forkFromProof({
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      mode: 'supersede_goal',
      title: 'P4-3 Gen 2',
      confirmSupersede: true,
      idempotencyKey: 'p4-3-sup',
    }, origin);

    const app = createMockHonoApp();
    registerWorkspaceDashboardRoutes(app, svc.workspaceDashboard);

    // Select superseded Gen 1 read-only
    const selGen1 = await app.request('POST', '/workspace-monitor/select', {
      stamp: LOCAL_STAMP,
      body: { projectId: gen1.projectId },
    });
    assert.equal(selGen1.status, 200);

    const { doc, root } = createMiniDom();
    globalThis.document = doc;

    const fetchApi = async (urlPath, opts = {}) => app.request(opts.method || 'GET', urlPath, { stamp: LOCAL_STAMP });
    const prCtrl = createProofRefinementController({ fetchApi });
    prCtrl.mount(root);
    t.after(() => prCtrl.dispose());

    const data = await prCtrl.refresh(gen1.projectId);
    assert.equal(data.isSuperseded, true);
    assert.equal(data.projectState, 'paused');
    assert.equal(data.canRefine, false);

    const banner = root.findAll((n) => n.className.includes('pa-perm-banner'))[0];
    assert.ok(banner, 'Refinement panel must render status banner');
    assert.ok(banner.className.includes('is-superseded'), 'Status banner must carry is-superseded class');
    assert.match(banner.textContent, /已换代旧代际（只读封存）/, 'Must explain superseded read-only status');
    assert.equal(/原 Goal 正在运行/.test(banner.textContent), false, 'Must NOT falsely say 原 Goal 正在运行');

    // Dashboard is strictly pure read-only: ZERO forms/inputs/selects and NO create-branch button!
    assert.equal(root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)).length, 0);
    assert.equal(root.findAll((n) => n.dataset.action === 'create-branch').length, 0);

    // Switching to active Gen 2 resets isSuperseded cleanly
    const selGen2 = await app.request('POST', '/workspace-monitor/select', {
      stamp: LOCAL_STAMP,
      body: { projectId: sup.projectId },
    });
    assert.equal(selGen2.status, 200);
    await prCtrl.refresh(sup.projectId);
    assert.equal(prCtrl.getState().isSuperseded, false);
  } finally {
    globalThis.document = prevDoc;
    await svc.dispose();
  }
});

test('P4-5: fork_project_from_proof direct execute() rejects missing strict keys identically to Strict Schema without side effects', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    const gen1 = await setupSeededProject(f, svc, { title: 'P4-5 Strict Parity' });
    await startGoal(f, gen1.projectId);
    await svc.goal('pause', { projectId: gen1.projectId }, origin);

    const registered = new Map();
    await registerWorkflowTools(
      { tools: { register(def) { registered.set(def.name, def); return () => {}; } } },
      { projects: svc, proofArtifacts: svc.proofArtifacts, papers: {} },
    );
    const forkTool = registered.get('fork_project_from_proof');
    assert.ok(forkTool);

    const basePayload = {
      sourceProjectId: gen1.projectId,
      sourceArtifactId: gen1.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      mode: 'derive_new_goal',
      title: 'P4-5 Derived Child',
      newProblem: 'Prove corollary from Theorem C.',
      startGoal: false,
      confirmSupersede: null,
      idempotencyKey: 'p4-5-key-1',
      detail: null,
    };

    const beforeCount = (await svc.list(origin)).projects.length;

    // 1. Delete `detail` -> BOTH Strict Schema AND direct execute() MUST reject, creating ZERO projects!
    const missingDetail = { ...basePayload };
    delete missingDetail.detail;
    assert.equal(validateStrictJsonSchemaValue(missingDetail, forkTool.parameters, 'fork_project_from_proof').ok, false);

    const resMissingDetail = await forkTool.execute(missingDetail, origin);
    assert.equal(resMissingDetail.isError, true, 'Direct execute() must reject payload missing `detail`');
    assert.equal(resMissingDetail.details?.error?.code, 'WORKFLOW_INVALID_INPUT');
    assert.equal((await svc.list(origin)).projects.length, beforeCount, 'Rejected call must create ZERO projects');

    // 2. Delete another optional key (`sourceBranchId`) -> also rejected with ZERO projects created!
    const missingBranchId = { ...basePayload, idempotencyKey: 'p4-5-key-2' };
    delete missingBranchId.sourceBranchId;
    assert.equal(validateStrictJsonSchemaValue(missingBranchId, forkTool.parameters, 'fork_project_from_proof').ok, false);

    const resMissingBranch = await forkTool.execute(missingBranchId, origin);
    assert.equal(resMissingBranch.isError, true);
    assert.equal(resMissingBranch.details?.error?.code, 'WORKFLOW_INVALID_INPUT');
    assert.equal((await svc.list(origin)).projects.length, beforeCount);

    // 3. Positive control: full strict payload with `detail: null` succeeds cleanly!
    assert.equal(validateStrictJsonSchemaValue(basePayload, forkTool.parameters, 'fork_project_from_proof').ok, true);
    const resOk = await forkTool.execute(basePayload, origin);
    assert.notEqual(resOk.isError, true);
    assert.equal((await svc.list(origin)).projects.length, beforeCount + 1);
  } finally {
    await svc.dispose();
  }
});

test('Agent-First Workflow Tools: manage_proof_artifact & decide_refinement_review (creator-only, strict schema, confirm gates, snapshot binding, Main blocked)', async (t) => {
  const f = await createFixtureWithRealCore(t);
  const svc = f.service;
  try {
    const gen1 = await setupSeededProject(f, svc, { title: 'Agent-First Proof Project' });
    await startGoal(f, gen1.projectId);
    await svc.goal('pause', { projectId: gen1.projectId }, origin);

    const { mainCtx } = gen1;

    const registered = new Map();
    await registerWorkflowTools(
      { tools: { register(def) { registered.set(def.name, def); return () => {}; } } },
      { projects: svc, proofArtifacts: svc.proofArtifacts, papers: {} },
    );
    const manageTool = registered.get('manage_proof_artifact');
    const decideTool = registered.get('decide_refinement_review');
    assert.ok(manageTool && decideTool);
    assertRecursiveStrictSchema(manageTool.parameters, 'manage_proof_artifact');
    assertRecursiveStrictSchema(decideTool.parameters, 'decide_refinement_review');

    // 1. manage_proof_artifact: list + extract (strict missing key rejected, Main rejected, Creator succeeds!)
    const badMissingKey = { action: 'list', projectId: gen1.projectId };
    const badRes = await manageTool.execute(badMissingKey, origin);
    assert.equal(badRes.isError, true);
    assert.equal(badRes.details?.error?.code, 'WORKFLOW_INVALID_INPUT');

    const nullManageBase = {
      action: 'list',
      projectId: gen1.projectId,
      artifactId: null,
      rootFactIds: null,
      artifactKind: null,
      targetStatement: null,
      title: null,
      concludingFactId: null,
      artifactFamilyId: null, cursor: null,
      setCanonical: null,
      target: null,
      confirm: null,
      detail: 'summary',
    };
    const listRes = await manageTool.execute(nullManageBase, origin);
    assert.notEqual(listRes.isError, true);
    assert.equal(listRes.details.count, 1);

    // Main MUST be denied on extract (PROJECT_OWNER_DENIED)
    const mainExtract = await manageTool.execute({
      ...nullManageBase,
      action: 'extract',
      rootFactIds: [gen1.fidB],
      artifactKind: 'independent_result',
      targetStatement: 'Intermediate Lemma B: Under Base Lemma A, energy E(u) is strictly convex.',
      title: 'Main Blocked Extract',
    }, mainCtx);
    assert.equal(mainExtract.isError, true);
    assert.equal(mainExtract.details?.error?.code, 'PROJECT_OWNER_DENIED');

    // Creator extracts a 2nd independent artifact cleanly
    const creatorExtract = await manageTool.execute({
      ...nullManageBase,
      action: 'extract',
      rootFactIds: [gen1.fidB],
      artifactKind: 'independent_result',
      targetStatement: 'Intermediate Lemma B: Under Base Lemma A, energy E(u) is strictly convex.',
      title: 'Strict Convexity Lemma B',
      setCanonical: false,
    }, origin);
    assert.notEqual(creatorExtract.isError, true);
    const art2Id = creatorExtract.details.artifactId;
    assert.ok(art2Id && art2Id !== gen1.artifactId);

    // Main MUST be denied on restore even when confirm is false (auth precedes confirm gate)
    const mainRestoreNoConfirm = await manageTool.execute({
      ...nullManageBase,
      action: 'restore',
      artifactId: art2Id.slice(0, 8),
      target: 'canonical',
      confirm: false,
    }, mainCtx);
    assert.equal(mainRestoreNoConfirm.isError, true);
    assert.equal(mainRestoreNoConfirm.details?.error?.code, 'PROJECT_OWNER_DENIED');

    // restore without confirm: true MUST be rejected with PROOF_RESTORE_CONFIRMATION_REQUIRED
    const restoreNoConfirm = await manageTool.execute({
      ...nullManageBase,
      action: 'restore',
      artifactId: art2Id.slice(0, 8),
      target: 'canonical',
      confirm: false,
    }, origin);
    assert.equal(restoreNoConfirm.isError, true);
    assert.equal(restoreNoConfirm.details?.error?.code, 'PROOF_RESTORE_CONFIRMATION_REQUIRED');

    // restore with confirm: true succeeds via short ID and switches Canonical cleanly (then switch back to gen1.artifactId)
    const restoreOk = await manageTool.execute({
      ...nullManageBase,
      action: 'restore',
      artifactId: art2Id.slice(0, 8),
      target: 'canonical',
      confirm: true,
    }, origin);
    assert.notEqual(restoreOk.isError, true);
    assert.equal(restoreOk.details.canonicalArtifactId, art2Id);

    await manageTool.execute({
      ...nullManageBase,
      action: 'restore',
      artifactId: gen1.artifactId,
      target: 'canonical',
      confirm: true,
    }, origin);

    // 2. decide_refinement_review: startRefinement summons refiner -> submit refined fact -> refiner prepares review -> Creator decides!
    // External assistant calling refiner-only write actions directly MUST be rejected with REFINEMENT_ORCHESTRATOR_ONLY,
    // and removed branch_create MUST be rejected with INVALID_INPUT.
    await assert.rejects(
      () => svc.refinement({
        action: 'task_create',
        projectId: gen1.projectId,
        branchId: 'rb-missing',
        type: 'bypass',
        objective: 'Should be rejected for creator',
      }, origin),
      { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
    );
    await assert.rejects(
      () => svc.refinement({
        action: 'branch_create',
        projectId: gen1.projectId,
        baseArtifactId: gen1.artifactId,
        name: 'Direct External Branch',
        objective: 'Removed action',
      }, origin),
      { code: 'INVALID_INPUT' },
    );
    const started = await svc.startRefinement({
      projectId: gen1.projectId,
      baseArtifactId: gen1.artifactId,
      branchName: 'Direct Proof Branch',
      objective: 'Bypass Lemma B directly from Lemma A',
      taskType: 'bypass',
    }, origin);
    const refinerCtx = await branchRefiner(f, gen1.projectId, started.branchId);
    const directFact = await submitVerifiedFact(f.dataDir, gen1.projectId, {
      statement: 'Main Theorem C: Strict convexity from Lemma B implies uniqueness of minimizers.',
      proof: 'Direct variational proof straight from Base Lemma A without needing intermediate Lemma B.',
      predecessors: [gen1.fidA],
    });
    await svc.proofRefinement.recordBranchFact({
      projectId: gen1.projectId,
      branchId: started.branchId,
      taskId: started.taskId,
      factId: directFact,
    });
    const prep = await svc.refinement({
      action: 'prepare_review',
      projectId: gen1.projectId,
      branchId: started.branchId,
      taskId: started.taskId,
      factIds: [directFact],
      replacementMap: [{ oldFactId: gen1.fidC, newFactId: directFact, relation: 'exact' }],
    }, refinerCtx, 'math_team_refinement');
    assert.equal(prep.task.status, 'review_ready');

    const decideBase = {
      projectId: gen1.projectId,
      taskId: started.taskId.slice(0, 8),
      decision: 'merge_promote',
      reviewId: prep.reviewId,
      reviewDigest: prep.reviewDigest,
      promoteCanonical: true,
      confirm: true,
      reason: 'User confirmed cleaner direct proof in chat',
      detail: 'summary',
    };

    // Main MUST be blocked from decide_refinement_review (PROJECT_OWNER_DENIED) even when confirm is false
    const mainDecide = await decideTool.execute(decideBase, mainCtx);
    assert.equal(mainDecide.isError, true);
    assert.equal(mainDecide.details?.error?.code, 'PROJECT_OWNER_DENIED');
    const mainDecideNoConfirm = await decideTool.execute({ ...decideBase, confirm: false }, mainCtx);
    assert.equal(mainDecideNoConfirm.isError, true);
    assert.equal(mainDecideNoConfirm.details?.error?.code, 'PROJECT_OWNER_DENIED');

    // Missing confirm: true MUST be rejected (REFINEMENT_DECISION_CONFIRMATION_REQUIRED)
    const noConfirmDecide = await decideTool.execute({ ...decideBase, confirm: false }, origin);
    assert.equal(noConfirmDecide.isError, true);
    assert.equal(noConfirmDecide.details?.error?.code, 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED');

    // Stale reviewId MUST be rejected (REFINEMENT_REVIEW_STALE)
    const staleDecide = await decideTool.execute({ ...decideBase, reviewId: 'rev-000000000000' }, origin);
    assert.equal(staleDecide.isError, true);
    assert.equal(staleDecide.details?.error?.code, 'REFINEMENT_REVIEW_STALE');

    // Creator with confirm: true + exact reviewId atomically merges & promotes!
    const okDecide = await decideTool.execute(decideBase, origin);
    assert.notEqual(okDecide.isError, true);
    assert.equal(okDecide.details.decision, 'merge_promote');
    assert.equal(okDecide.details.taskStatus, 'merged');
    assert.equal(okDecide.details.publishedVersion, 'v1.1');
    assert.equal(okDecide.details.isCanonical, true);
  } finally {
    await svc.dispose();
  }
});

test('4E: fork_project_from_proof mounts closures with multi-author array and string externalRefs across supersede_goal and derive_new_goal, and preserves safe Core errors with atomic rollback on failure', async (t) => {
  let injectMountError = null;
  let activeDataDir = null;
  const f = await fixture(t, {
    createCore: () => ({
      async call(binding, operation, args) {
        if (operation === 'seed_mount_closure' && injectMountError) {
          const factory = injectMountError;
          injectMountError = null;
          throw factory();
        }
        return dispatchRealCore(activeDataDir, {
          projectId: binding.projectId,
          operation,
          args,
          runId: binding.runId || 'run-p4e-test',
          role: binding.role || 'main',
          author: binding.author || 'saved-main',
        });
      },
      async dispose() { return { confirmed: true }; },
    }),
  });
  activeDataDir = f.dataDir;
  f.research.projectDashboardWriteState = () => Object.freeze({ pending: false, endedAt: 0 });
  const svc = f.service;
  try {
    const created = await f.create({
      problem: 'Prove index rigidity using multi-author literature references.',
      title: 'Multi-Author Refs Gen 1',
      operatorProfile: 'Synthetic researcher',
      startGoal: false,
    });
    const srcId = created.projectId;
    const fid1 = await submitVerifiedFact(f.dataDir, srcId, {
      statement: 'Lemma 1: Compact minimal surface has finite genus.',
      proof: 'Standard surface classification citing SingleRef2020 establishes finite genus.',
      glossary_introduces: { Sigma_0: 'compact free-boundary minimal surface' },
      external_refs: [{ key: 'SingleRef2020', authors: 'Classic Author', title: 'Minimal Surfaces', year: 2020 }],
    });
    const fid2 = await submitVerifiedFact(f.dataDir, srcId, {
      statement: 'Lemma 2: Boundary length bound on Sigma_0.',
      proof: 'Combining Lemma 1 with MultiTwo2014 yields the boundary length bound.',
      predecessors: [fid1],
      external_refs: [{
        key: 'MultiTwo2014',
        authors: ['Author One', 'Author Two'],
        title: 'Boundary Bounds',
        year: 2014,
      }],
    });
    const fid3 = await submitVerifiedFact(f.dataDir, srcId, {
      statement: 'Theorem 3: Index rigidity on Sigma_0.',
      proof: 'Applying Lemma 2 and MultiThree2023 establishes index rigidity on Sigma_0.',
      predecessors: [fid2],
      external_refs: [{
        key: 'MultiThree2023',
        authors: ['Author Alpha', 'Author Beta', 'Author Gamma'],
        title: 'Morse Index Estimates',
        year: 2023,
      }],
    });
    const extracted = await svc.proofArtifacts.extract({
      projectId: srcId,
      rootFactIds: [fid3],
      artifactKind: 'independent_result',
      targetStatement: 'Theorem 3: Index rigidity on Sigma_0.',
      title: 'Index Rigidity Closure',
      setCanonical: true,
      createdBy: 'creator',
    });
    const artifact = extracted.artifact;

    const defs = buildWorkflowToolDefinitions({ projects: svc, proofArtifacts: svc.proofArtifacts, papers: {} });
    const forkTool = defs.find((d) => d.name === 'fork_project_from_proof');

    // 1. Failing seed_mount_closure (safe invalid_request reason) rolls back atomically and surfaces Core code + reason
    const srcFactsDir = path.join(f.dataDir, 'context', 'projects', srcId, 'shared', 'fact_graph', 'facts');
    const srcFilesBefore = (await fs.readdir(srcFactsDir)).sort();
    injectMountError = () => Object.assign(new Error('object nesting limit'), {
      code: 'RESEARCH_RUNTIME_REJECTED',
      operation: 'seed_mount_closure',
      coreError: { code: 'invalid_request', message: 'object nesting limit' },
    });
    const rejectedNesting = await forkTool.execute({
      sourceProjectId: srcId,
      mode: 'supersede_goal',
      sourceArtifactId: artifact.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Failed Gen 2',
      newProblem: null,
      confirmSupersede: true,
      startGoal: false,
      idempotencyKey: 'p4e-fail-nesting',
      detail: 'summary',
    }, origin);
    assert.equal(rejectedNesting.isError, true);
    assert.equal(rejectedNesting.details.error.code, 'FORK_SEED_MOUNT_INVALID_REQUEST');
    assert.equal(rejectedNesting.details.error.category, 'invalid_input');
    assert.equal(rejectedNesting.details.error.details?.coreCode, 'invalid_request');
    assert.equal(rejectedNesting.details.error.details?.coreOperation, 'seed_mount_closure');
    assert.match(rejectedNesting.details.error.message, /invalid_request/);
    assert.match(rejectedNesting.details.error.message, /object nesting limit/);
    assert.doesNotMatch(JSON.stringify(rejectedNesting), /coreError/);

    // Atomic rollback check: source project still active/unmodified, zero lineage or disk leftovers
    const srcAfterFail = await svc.lineageInfo(srcId, origin);
    assert.notEqual(srcAfterFail.lifecycle, 'superseded');
    assert.equal(srcAfterFail.supersededByProjectId ?? null, null);
    assert.deepEqual((await fs.readdir(srcFactsDir)).sort(), srcFilesBefore);
    assert.equal(await svc.lineages.read(srcId), null);
    assert.deepEqual((await fs.readdir(path.join(f.dataDir, 'research', 'projects'))).sort(), [srcId]);
    assert.deepEqual((await fs.readdir(path.join(f.dataDir, 'context', 'projects'))).sort(), [srcId]);
    assert.deepEqual((await svc.list(origin)).projects.map((p) => p.projectId), [srcId]);

    // 2. Failing seed_mount_closure with io_error preserves coreCode while redacting raw OS path/message
    injectMountError = () => Object.assign(new Error('EACCES /Users/private/secret.db'), {
      code: 'RESEARCH_RUNTIME_REJECTED',
      operation: 'seed_mount_closure',
      coreError: { code: 'io_error', message: 'PermissionError: /Users/private/secret.db' },
    });
    const rejectedIo = await forkTool.execute({
      sourceProjectId: srcId,
      mode: 'derive_new_goal',
      sourceArtifactId: artifact.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Failed Derived',
      newProblem: 'Follow-up problem after IO failure.',
      confirmSupersede: null,
      startGoal: false,
      idempotencyKey: 'p4e-fail-io',
      detail: 'summary',
    }, origin);
    assert.equal(rejectedIo.isError, true);
    assert.equal(rejectedIo.details.error.code, 'FORK_SEED_MOUNT_IO_ERROR');
    assert.equal(rejectedIo.details.error.category, 'internal_error');
    assert.equal(rejectedIo.details.error.details?.coreCode, 'io_error');
    assert.equal(rejectedIo.details.error.details?.coreOperation, 'seed_mount_closure');
    assert.doesNotMatch(JSON.stringify(rejectedIo), /\/Users\/private|secret\.db|PermissionError|coreError/);
    assert.deepEqual((await fs.readdir(path.join(f.dataDir, 'research', 'projects'))).sort(), [srcId]);
    assert.deepEqual((await fs.readdir(path.join(f.dataDir, 'context', 'projects'))).sort(), [srcId]);
    assert.deepEqual((await svc.list(origin)).projects.map((p) => p.projectId), [srcId]);

    for (const [category, codes] of [
      ['invalid_input', ['invalid_request', 'missing_root', 'dangling_predecessor', 'dependency_cycle', 'unreachable_fact',
        'fact_tampered', 'digest_mismatch', 'invalid_fact', 'invalid_glossary']],
      ['recoverable_state', ['size_limit', 'capacity_exceeded', 'already_mounted', 'conflict', 'busy']],
      ['internal_error', ['unsafe_path', 'io_error', 'internal_error', 'unknown_reason']],
    ]) {
      for (const code of codes) {
        injectMountError = () => Object.assign(new Error('PRIVATE HOST'), {
          code: 'RESEARCH_RUNTIME_REJECTED', operation: 'seed_mount_closure',
          coreError: { code, message: code === 'fact_tampered'
            ? 'fixture reason /Users/机密/私人 项目/seed.md' : 'fixture reason /Users/private/seed.md' },
        });
        const response = await forkTool.execute({
          sourceProjectId: srcId, mode: 'supersede_goal', sourceArtifactId: artifact.artifactId,
          sourceBranchId: null, seedRootFactIds: null, title: null, newProblem: null, confirmSupersede: true,
          startGoal: false, idempotencyKey: 'mount-' + code, detail: 'summary',
        }, origin);
        const { error } = response.details;
        assert.equal(error.code, 'FORK_SEED_MOUNT_' + (code === 'unknown_reason' ? 'REJECTED' : code.toUpperCase()));
        assert.equal(error.category, category, code);
        assert.equal(error.retryable, code === 'busy', code);
        assert.equal(error.details.coreCode, code);
        assert.match(error.message, /closure seed/i);
        assert.doesNotMatch(JSON.stringify(response), /PRIVATE HOST|private|机密|私人|项目|seed\.md|rolled back/);
        if (category === 'internal_error' || code === 'capacity_exceeded') assert.doesNotMatch(error.message, /fixture reason/);
        else assert.match(error.message, /fixture reason/);
        assert.equal(await svc.lineages.read(srcId), null);
        for (const root of ['research', 'context'])
          assert.deepEqual(await fs.readdir(path.join(f.dataDir, root, 'projects')), [srcId]);
      }
    }

    // 3. Real derive_new_goal with multi-author array + single-author string externalRefs succeeds losslessly
    const derivedOk = await forkTool.execute({
      sourceProjectId: srcId,
      mode: 'derive_new_goal',
      sourceArtifactId: artifact.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Multi-Author Derived Goal',
      newProblem: 'Extend index rigidity to higher codimension.',
      confirmSupersede: null,
      startGoal: false,
      idempotencyKey: 'p4e-derive-multi',
      detail: 'full',
    }, origin);
    assert.equal(derivedOk.isError, undefined, JSON.stringify(derivedOk));
    assert.equal(derivedOk.details.ok, true);
    assert.equal(derivedOk.details.mountedSeedCount, 3);
    assert.equal(derivedOk.details.mountedEdgeCount, 2);
    const derivedArt = await svc.proofArtifacts.extract({
      projectId: derivedOk.details.projectId,
      rootFactIds: [fid3],
      artifactKind: 'independent_result',
      targetStatement: 'Theorem 3: Index rigidity on Sigma_0.',
      title: 'Derived Re-extracted Closure',
      setCanonical: false,
      createdBy: 'creator',
    });
    assert.equal(derivedArt.artifact.contentHash, artifact.contentHash);

    // 4. Real supersede_goal with multi-author array externalRefs succeeds cleanly at Gen 2 (no duplicate generations)
    const supersedeOk = await forkTool.execute({
      sourceProjectId: srcId,
      mode: 'supersede_goal',
      sourceArtifactId: artifact.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Multi-Author Refs Gen 2',
      newProblem: null,
      confirmSupersede: true,
      startGoal: false,
      idempotencyKey: 'p4e-supersede-multi',
      detail: 'full',
    }, origin);
    assert.equal(supersedeOk.isError, undefined, JSON.stringify(supersedeOk));
    assert.equal(supersedeOk.details.ok, true);
    assert.equal(supersedeOk.details.workspaceGeneration, 2);
    assert.equal(supersedeOk.details.mountedSeedCount, 3);
    assert.equal(supersedeOk.details.mountedEdgeCount, 2);
    const gen2Art = await svc.proofArtifacts.extract({
      projectId: supersedeOk.details.projectId,
      rootFactIds: [fid3],
      artifactKind: 'independent_result',
      targetStatement: 'Theorem 3: Index rigidity on Sigma_0.',
      title: 'Gen 2 Re-extracted Closure',
      setCanonical: false,
      createdBy: 'creator',
    });
    assert.equal(gen2Art.artifact.contentHash, artifact.contentHash);
    const gen2F1 = await dispatchRealCore(f.dataDir, {
      projectId: supersedeOk.details.projectId,
      operation: 'fact_get',
      args: { fact_id: fid1 },
    });
    assert.match(gen2F1.markdown, /"authors": "Classic Author"/);
    const gen2F2 = await dispatchRealCore(f.dataDir, {
      projectId: supersedeOk.details.projectId,
      operation: 'fact_get',
      args: { fact_id: fid2 },
    });
    assert.match(gen2F2.markdown, /\["Author One", "Author Two"\]/);
    const gen2F3 = await dispatchRealCore(f.dataDir, {
      projectId: supersedeOk.details.projectId,
      operation: 'fact_get',
      args: { fact_id: fid3 },
    });
    assert.match(gen2F3.markdown, /\["Author Alpha", "Author Beta", "Author Gamma"\]/);
    const lineageAfterSuccess = await svc.lineages.read(srcId);
    assert.equal(lineageAfterSuccess.activeProjectId, supersedeOk.details.projectId);
    assert.equal(lineageAfterSuccess.activeWorkspaceGeneration, 2);
    assert.equal(lineageAfterSuccess.generations.length, 2);
    assert.deepEqual(lineageAfterSuccess.staging, []);

    // 5. Fallback: unmapped RESEARCH_RUNTIME_REJECTED in workflowErrorReply preserves safe coreCode + coreOperation
    const unmappedTool = buildWorkflowToolDefinitions({
      projects: {
        list: async () => ({ projects: [{ projectId: srcId }] }),
        forkFromProof: async () => {
          const inner = Object.assign(new Error('list limit'), {
            code: 'RESEARCH_RUNTIME_REJECTED',
            operation: 'fact_list',
            coreError: { code: 'invalid_request', message: 'list limit' },
          });
          throw Object.assign(new Error('RESEARCH_RUNTIME_REJECTED', { cause: inner }), {
            code: 'RESEARCH_RUNTIME_REJECTED',
            runtime: { code: 'RESEARCH_RUNTIME_REJECTED', operation: 'fact_list' },
          });
        },
      },
      proofArtifacts: svc.proofArtifacts,
      papers: {},
    }).find((d) => d.name === 'fork_project_from_proof');
    const unmappedRes = await unmappedTool.execute({
      sourceProjectId: srcId,
      mode: 'derive_new_goal',
      sourceArtifactId: artifact.artifactId,
      sourceBranchId: null,
      seedRootFactIds: null,
      title: 'Unmapped Core Reject',
      newProblem: 'Check fallback error mapping.',
      confirmSupersede: null,
      startGoal: false,
      idempotencyKey: 'p4e-unmapped',
      detail: 'summary',
    }, origin);
    assert.equal(unmappedRes.isError, true);
    assert.equal(unmappedRes.details.error.code, 'RESEARCH_RUNTIME_REJECTED');
    assert.equal(unmappedRes.details.error.category, 'invalid_input');
    assert.equal(unmappedRes.details.error.details?.coreCode, 'invalid_request');
    assert.equal(unmappedRes.details.error.details?.coreOperation, 'fact_list');
    assert.match(unmappedRes.details.error.message, /fact_list.*invalid_request.*list limit/);
  } finally {
    await svc.dispose();
  }
});
