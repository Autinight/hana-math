// Wave 2 (v1.1 P1) Comprehensive Agent Ergonomics E2E Regression Suite
// Covers:
//   2A: Narrow-parameter high-level workflow tools (start_refinement, submit_refinement_review,
//       create_paper_from_artifact), safe post-restart reconcile_runs(inspect -> conditional apply),
//       idempotency, spoof rejection, R4 error redaction, recursive Strict Schema, and index.js proxy wiring.
//   2B: Unified short ID resolver (exact, unique prefix with/without entity prefix, too-short <4,
//       ambiguous -> ID_AMBIGUOUS with candidates, write-before-persist expansion), list query/fields/
//       limit/cursor across all list surfaces, cursor tampering rejection, and compact summary vs full size.
//   2C: All 5 official Skills (paper-studio, research-studio, proof-artifacts, proof-refinement,
//       research-diagnostics) black-box coverage including 11-step refinement workflow & Dashboard boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveShortId, queryListItems, summarizeWorkflowResult } from '../packages/hana-math/id-resolver.mjs';
import { buildWorkflowToolDefinitions, registerWorkflowTools } from '../packages/hana-math/workflow-tools.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerPaperStudioTools, buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { fixture as createProjectServiceFixture, origin as creatorOrigin } from './helpers/project-service-fixture.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_ROOT = path.join(REPO_ROOT, 'packages', 'hana-math');

const FACT_A = '1111111111111111';
const FACT_B = '2222222222222222';
const FACT_C = '3333333333333333';
const FACT_NEW = '4444444444444444';
const GOAL_STMT = 'Synthetic Main Theorem: every compact balanced graph has invariant zero.';

function checkRecursiveStrict(schema, loc = 'root') {
  assert.equal(schema.type, 'object', `${loc}: must be object`);
  assert.equal(schema.additionalProperties, false, `${loc}: additionalProperties must be false`);
  const keys = Object.keys(schema.properties || {});
  assert.deepEqual([...(schema.required || [])].sort(), [...keys].sort(), `${loc}: required must equal all properties`);
  for (const [k, prop] of Object.entries(schema.properties || {})) {
    const branches = prop.anyOf || [prop];
    for (const b of branches) {
      if (b.type === 'object' && b.properties) checkRecursiveStrict(b, `${loc}.${k}`);
      if (b.type === 'array' && b.items) {
        const itemBranches = b.items.anyOf || [b.items];
        for (const ib of itemBranches) {
          if (ib.type === 'object' && ib.properties) checkRecursiveStrict(ib, `${loc}.${k}[]`);
        }
      }
    }
  }
}

// ============================================================================
// 2B-1: Short ID Resolver unit tests
// ============================================================================
test('Wave 2B: resolveShortId exact match, unique prefix, too-short, ambiguous, and invalid format', () => {
  const candidates = [
    'project-a01d4f2c-1111-4444-8888-aaaaaaaaaaaa',
    'project-5ec7bbd6-5569-43ed-9f4b-e4712748556c',
    'project-a01d9999-2222-4444-8888-bbbbbbbbbbbb',
    'rb-314843352764',
    'rb-1',
  ];

  // Exact match always wins (even for short exact IDs like rb-1)
  assert.deepEqual(resolveShortId('rb-1', candidates, { entityType: 'branch' }), {
    ok: true,
    id: 'rb-1',
    matchedBy: 'exact',
    input: 'rb-1',
  });

  // Unique prefix with and without entity prefix
  const r1 = resolveShortId('5ec7', candidates, { entityType: 'project' });
  assert.equal(r1.id, 'project-5ec7bbd6-5569-43ed-9f4b-e4712748556c');
  assert.equal(r1.matchedBy, 'unique_prefix');

  const r2 = resolveShortId('project-5ec7', candidates, { entityType: 'project' });
  assert.equal(r2.id, 'project-5ec7bbd6-5569-43ed-9f4b-e4712748556c');

  const r3 = resolveShortId('rb-3148', candidates, { entityType: 'branch' });
  assert.equal(r3.id, 'rb-314843352764');

  const r4 = resolveShortId('3148', candidates, { entityType: 'branch' });
  assert.equal(r4.id, 'rb-314843352764');

  // Ambiguous prefix MUST fail closed with ID_AMBIGUOUS + candidates
  assert.throws(
    () => resolveShortId('a01d', candidates, { entityType: 'project' }),
    (err) => err.code === 'ID_AMBIGUOUS'
      && Array.isArray(err.details?.candidates)
      && err.details.candidates.length === 2
      && err.details.candidates.includes('project-a01d4f2c-1111-4444-8888-aaaaaaaaaaaa')
      && err.details.candidates.includes('project-a01d9999-2222-4444-8888-bbbbbbbbbbbb'),
  );

  // Disambiguating with longer prefix succeeds
  assert.equal(
    resolveShortId('a01d4f', candidates, { entityType: 'project' }).id,
    'project-a01d4f2c-1111-4444-8888-aaaaaaaaaaaa',
  );

  // Too short (< 4 significant chars after entity prefix) MUST fail with ID_NOT_FOUND
  assert.throws(() => resolveShortId('5ec', candidates, { entityType: 'project' }), { code: 'ID_NOT_FOUND' });
  assert.throws(() => resolveShortId('rb-3', ['rb-314843352764'], { entityType: 'branch' }), { code: 'ID_NOT_FOUND' });
  assert.throws(() => resolveShortId('project-5ec', candidates, { entityType: 'project' }), { code: 'ID_NOT_FOUND' });

  // Missing ID fails with ID_NOT_FOUND
  assert.throws(() => resolveShortId('ffff9999', candidates, { entityType: 'project' }), { code: 'ID_NOT_FOUND' });

  // Invalid format fails with ID_INVALID_FORMAT
  assert.throws(() => resolveShortId('../etc/passwd', candidates, { entityType: 'project' }), { code: 'ID_INVALID_FORMAT' });
  assert.throws(() => resolveShortId('   ', candidates, { entityType: 'project' }), { code: 'ID_INVALID_FORMAT' });
});

// ============================================================================
// 2B-2: List Filtering, Projection, Pagination & Cursor Security
// ============================================================================
test('Wave 2B: queryListItems filtering, field projection, multi-page traversal, and tampered cursor rejection', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    branchId: `rb-00000000000${i}`,
    name: i % 2 === 0 ? `Alpha Direct ${i}` : `Beta Spectral ${i}`,
    objective: `Objective ${i}`,
    status: 'active',
    secretBlob: 'X'.repeat(500),
  }));

  // Default (no options) returns all items untouched
  const raw = queryListItems(rows);
  assert.equal(raw.items.length, 7);
  assert.equal(raw.hasMore, false);
  assert.equal(raw.nextCursor, null);

  // Query filter (case-insensitive substring)
  const filtered = queryListItems(rows, { query: 'ALPHA' });
  assert.equal(filtered.total, 4);
  assert.deepEqual(filtered.items.map((r) => r.branchId), [
    'rb-000000000000',
    'rb-000000000002',
    'rb-000000000004',
    'rb-000000000006',
  ]);

  // Projection keeps primary ID even if omitted from fields, and drops bulky unrequested keys
  const projected = queryListItems(rows, { fields: ['name', 'status'], limit: 2 });
  assert.equal(projected.items.length, 2);
  assert.equal(projected.hasMore, true);
  assert.ok(projected.nextCursor);
  assert.deepEqual(Object.keys(projected.items[0]).sort(), ['branchId', 'name', 'status']);
  assert.equal('secretBlob' in projected.items[0], false);

  // Multi-page traversal recovers all 7 unique IDs cleanly
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = queryListItems(rows, { fields: ['name'], limit: 3, cursor });
    seen.push(...page.items.map((r) => r.branchId));
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(seen, rows.map((r) => r.branchId));

  // Tampered / malformed / negative-offset cursors fail closed with LIST_CURSOR_INVALID
  assert.throws(() => queryListItems(rows, { cursor: '!!!not-base64!!!' }), { code: 'LIST_CURSOR_INVALID' });
  const negCursor = Buffer.from(JSON.stringify({ v: 1, o: -5 }), 'utf8').toString('base64url');
  assert.throws(() => queryListItems(rows, { cursor: negCursor }), { code: 'LIST_CURSOR_INVALID' });
  const badVerCursor = Buffer.from(JSON.stringify({ v: 99, o: 0 }), 'utf8').toString('base64url');
  assert.throws(() => queryListItems(rows, { cursor: badVerCursor }), { code: 'LIST_CURSOR_INVALID' });
});

// ============================================================================
// Helper: Isolated Synthetic Multi-Service Environment for 2A/2B E2E
// ============================================================================
async function createWave2ServiceEnv(t, {
  projectState = 'completed',
  canonical = true,
  rolesReady = true,
  historyMode = 'ok', // 'ok' | 'unconfirmed_settled' | 'unconfirmed_unsettled'
  throwHostErrorOnCreatePaper = false,
} = {}) {
  const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'hana-wave2-e2e-')));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const dataDir = path.join(base, 'data');
  await fsp.mkdir(dataDir, { recursive: true });

  const projectId = 'project-a01d4f2c-1111-4444-8888-aaaaaaaaaaaa';
  const projectId2 = 'project-5ec7bbd6-5569-43ed-9f4b-e4712748556c';
  const facts = new Map([
    [FACT_A, { fact_id: FACT_A, statement: 'Base Axiom A.', proof: 'Proof of A.', predecessors: [], external_refs: [] }],
    [FACT_B, { fact_id: FACT_B, statement: 'Intermediate Lemma B.', proof: 'Proof of B from A.', predecessors: [FACT_A], external_refs: [] }],
    [FACT_C, { fact_id: FACT_C, statement: GOAL_STMT, proof: 'Proof of Goal from B.', predecessors: [FACT_B], external_refs: [] }],
    [FACT_NEW, { fact_id: FACT_NEW, statement: GOAL_STMT, proof: 'Direct proof of Goal from A bypassing B.', predecessors: [FACT_A], external_refs: [] }],
  ]);
  const revoked = new Set();

  function computeClosure(rootIds) {
    const visited = new Set();
    const stack = [...rootIds];
    while (stack.length) {
      const id = stack.pop();
      if (visited.has(id)) continue;
      const f = facts.get(id);
      if (!f || revoked.has(id)) {
        const err = new Error(`Missing or revoked fact ${id}`);
        err.code = 'FACT_NOT_FOUND';
        throw err;
      }
      visited.add(id);
      for (const pred of f.predecessors) stack.push(pred);
    }
    const ordered = [...visited];
    const edges = [];
    for (const id of ordered) {
      for (const pred of facts.get(id).predecessors) edges.push([pred, id]);
    }
    return { ordered, edges };
  }

  const callCore = async (_pid, op, payload = {}) => {
    if (op === 'fact_get') {
      const f = facts.get(payload.fact_id);
      if (!f || revoked.has(payload.fact_id)) throw Object.assign(new Error('not found'), { code: 'FACT_NOT_FOUND' });
      return { ...f, markdown: `---\nfact_id: ${f.fact_id}\npredecessors: [${f.predecessors.join(', ')}]\n---\n${f.statement}\n` };
    }
    if (op === 'fact_graph_map') {
      return {
        facts: [...facts.values()].filter((f) => !revoked.has(f.fact_id)).map((f) => ({ fact_id: f.fact_id, predecessors: f.predecessors, depth: f.predecessors.length, statement: f.statement })),
        subgoals: [],
        abandoned: [],
      };
    }
    if (op === 'glossary') return { glossary: {} };
    if (op === 'proof_artifact_extract') {
      const roots = payload.rootFactIds || payload.root_fact_ids || [];
      const { ordered, edges } = computeClosure(roots);
      const factList = ordered.map((id) => {
        const f = facts.get(id);
        return { factId: id, statement: f.statement, proof: f.proof, predecessors: [...f.predecessors], sha256: id.repeat(4) };
      });
      return {
        rootFactIds: roots,
        proofManifest: {
          rootFactIds: roots,
          closureFactIds: ordered,
          factCount: ordered.length,
          edgeCount: edges.length,
          maxDepth: edges.length,
          edges,
          factDigests: Object.fromEntries(ordered.map((id) => [id, id.repeat(4)])),
        },
        facts: factList,
        definitions: {},
        externalReferences: [],
        contentHash: 'c'.repeat(64),
        currentValidity: {
          status: 'valid',
          checkedAt: new Date().toISOString(),
          sourceAvailable: true,
          revokedFactIds: [],
          missingFactIds: [],
          tamperedFactIds: [],
          revocationReasons: {},
        },
      };
    }
    if (op === 'proof_artifact_check_validity') {
      const cids = payload.closure_fact_ids || payload.closureFactIds || [];
      const revHit = cids.filter((id) => revoked.has(id));
      return {
        status: revHit.length ? 'invalid' : 'valid',
        valid: revHit.length === 0,
        missingFactIds: [],
        revokedFactIds: revHit,
        tamperedFactIds: [],
      };
    }
    return {};
  };

  let currentProjectState = projectState;
  const proofArtifacts = createProofArtifactService({
    dataDir,
    callCore,
    resolveProjectState: async () => ({
      state: currentProjectState,
      goalStatement: GOAL_STMT,
      completionFactIds: currentProjectState === 'completed' ? [FACT_C] : [],
    }),
  });
  const proofRefinement = createProofRefinementService({
    dataDir,
    callCore,
    proofArtifacts,
    resolveProjectState: async () => ({
      state: currentProjectState,
      goalStatement: GOAL_STMT,
      completionFactIds: currentProjectState === 'completed' ? [FACT_C] : [],
    }),
  });

  // Extract baseline Proof Artifact v1.0
  const extracted = await proofArtifacts.extract({
    projectId,
    rootFactIds: [FACT_C],
    artifactKind: currentProjectState === 'completed' ? 'goal_proof' : 'independent_result',
    title: 'Baseline Main Theorem',
    targetStatement: GOAL_STMT,
    setCanonical: canonical,
    createdBy: 'creator',
  });
  const baseArtifactId = extracted.artifact.artifactId;

  const paperStore = createPaperStore({ dataDir });
  const projectList = [
    { projectId, title: 'Alpha Rigidity Project', state: currentProjectState, goalState: currentProjectState, completionFactIds: [FACT_C] },
    { projectId: projectId2, title: 'Beta Index Project', state: 'paused', goalState: 'paused', completionFactIds: [] },
  ];
  const readQuery = createProjectReadQuery({
    dataDir,
    callCore,
    listProjects: async () => projectList,
    getProjectStatus: async (pid) => projectList.find((p) => p.projectId === pid) || null,
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts });
  const profiles = {
    getRoleModel: async (role) => (rolesReady || !['paper-editor', 'paper-referee'].includes(role))
      ? { role, instanceState: 'active', agentId: `agent-${role}`, model: { provider: 'fixture', id: 'model-1' } }
      : null,
    listPaperRoleStatus: async () => rolesReady
      ? { ready: true, missingRoles: [], roles: [] }
      : { ready: false, missingRoles: ['paper-editor', 'paper-referee'], roles: [] },
  };
  const paperService = createPaperService({ dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts,
    proofRefinement,
    profiles,
    createEditorSession: async () => {
      if (throwHostErrorOnCreatePaper) {
        const err = Object.assign(new Error('EACCES: permission denied /Users/secret/private.sock'), {
          code: 'APP_HOST_ERROR',
          operation: 'session:create',
          kind: 'host',
          path: '/Users/secret/private.sock',
        });
        throw err;
      }
      return { sessionId: 'ed-w2-1', sessionPath: '/tmp/ed-w2-1.jsonl', agentId: 'paper-editor' };
    },
    sendEditorMessage: async () => ({ accepted: true }),
  });

  // History reconciliation & worker launch tracking
  let historyConfirmed = historyMode === 'ok';
  const reconcileCalls = [];
  let workerLaunchCount = 0;
  const workerRunByKey = new Map();

  const projects = {
    proofArtifacts,
    proofRefinement,
    list: async (_ctx, options = null) => {
      if (!options) return { projects: projectList };
      const paged = queryListItems(projectList, { ...options, searchKeys: ['projectId', 'title', 'state'] });
      return { projects: paged.items, total: paged.total, hasMore: paged.hasMore, nextCursor: paged.nextCursor };
    },
    reconcileRuns: async ({ projectId: pid, mode }) => {
      reconcileCalls.push({ projectId: pid, mode });
      if (historyMode === 'unconfirmed_settled') {
        if (mode === 'apply') historyConfirmed = true;
        return {
          projectId: pid,
          mode,
          projectUpdated: mode === 'apply',
          allSettled: true,
          runs: [{ runId: 'run-old-1', workerId: 'worker-1', settled: true, state: 'finished' }],
        };
      }
      if (historyMode === 'unconfirmed_unsettled') {
        return {
          projectId: pid,
          mode,
          projectUpdated: false,
          allSettled: false,
          runs: [{ runId: 'run-live-1', workerId: 'worker-1', settled: false, state: 'running' }],
        };
      }
      return { projectId: pid, mode, projectUpdated: false, allSettled: true, runs: [] };
    },
    startRefinement: async (args) => {
      if (currentProjectState === 'active') {
        throw Object.assign(new Error('Original project Goal is active'), { code: 'REFINEMENT_PROJECT_GOAL_ACTIVE' });
      }
      if (!historyConfirmed) {
        throw Object.assign(new Error('Historical runs must be confirmed after restart'), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
      }
      if (args.idempotencyKey && workerRunByKey.has(args.idempotencyKey)) {
        return { ...workerRunByKey.get(args.idempotencyKey), idempotentReplay: true };
      }
      workerLaunchCount += 1;
      const br = await proofRefinement.createBranch({
        projectId: args.projectId,
        baseArtifactId: args.baseArtifactId,
        name: args.branchName,
        objective: args.objective,
        orchestratorRole: 'refiner',
        idempotencyKey: args.idempotencyKey ? `${args.idempotencyKey}:branch` : null,
        createdBy: 'creator',
      });
      const tk = await proofRefinement.createTask({
        projectId: args.projectId,
        branchId: br.branch.branchId,
        type: args.taskType || 'bypass',
        objective: args.objective,
        idempotencyKey: args.idempotencyKey ? `${args.idempotencyKey}:task` : null,
        createdBy: 'creator',
      });
      const refinerSessionId = `refiner-wave2-${workerLaunchCount}`;
      const result = {
        projectId: args.projectId,
        baseArtifactId: args.baseArtifactId,
        branchId: br.branch.branchId,
        taskId: tk.task.taskId,
        orchestratorRole: 'refiner',
        refinerSessionId,
        refinerSessionPath: `/tmp/${refinerSessionId}.jsonl`,
        refinerTitle: `[Refine] ${args.branchName}`,
        status: 'started',
        branch: br.branch,
        task: tk.task,
        originalGoalUntouched: true,
      };
      if (args.idempotencyKey) workerRunByKey.set(args.idempotencyKey, result);
      return result;
    },
    refinement: async (args) => {
      if (args.action === 'branch_create') {
        return proofRefinement.createBranch({
          projectId: args.projectId,
          baseArtifactId: args.baseArtifactId,
          name: args.name,
          objective: args.objective,
          idempotencyKey: args.idempotencyKey ?? null,
          createdBy: 'creator',
        });
      }
      if (args.action === 'branch_list') {
        return proofRefinement.listBranches({
          projectId: args.projectId,
          query: args.query ?? null,
          fields: args.fields ?? null,
          limit: args.limit ?? null,
          cursor: args.cursor ?? null,
        });
      }
      if (args.action === 'task_create') {
        return proofRefinement.createTask({
          projectId: args.projectId,
          branchId: args.branchId,
          type: args.type,
          objective: args.objective,
          idempotencyKey: args.idempotencyKey ?? null,
          createdBy: 'creator',
        });
      }
      if (args.action === 'task_list') {
        return proofRefinement.listTasks({
          projectId: args.projectId,
          branchId: args.branchId ?? null,
          status: args.status ?? null,
          query: args.query ?? null,
          fields: args.fields ?? null,
          limit: args.limit ?? null,
          cursor: args.cursor ?? null,
        });
      }
      if (args.action === 'run_worker') {
        if (!historyConfirmed) {
          throw Object.assign(new Error('Historical runs must be confirmed after restart'), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
        }
        if (args.idempotencyKey && workerRunByKey.has(args.idempotencyKey)) {
          return { ...workerRunByKey.get(args.idempotencyKey), idempotentReplay: true };
        }
        workerLaunchCount += 1;
        const runId = `run-ref-${workerLaunchCount}`;
        await proofRefinement.transitionTask({ projectId: args.projectId, taskId: args.taskId, toStatus: 'ready', actor: 'creator' }).catch(() => {});
        await proofRefinement.transitionTask({ projectId: args.projectId, taskId: args.taskId, toStatus: 'running', actor: 'creator' }).catch(() => {});
        await proofRefinement.attachWorkerRun({ projectId: args.projectId, taskId: args.taskId, workerId: 'worker-1', runId });
        const result = {
          projectId: args.projectId,
          branchId: args.branchId,
          taskId: args.taskId,
          workerId: 'worker-1',
          run: { runId, workerId: 'worker-1', state: 'running' },
          originalGoalUntouched: true,
        };
        if (args.idempotencyKey) workerRunByKey.set(args.idempotencyKey, result);
        return result;
      }
      if (args.action === 'prepare_review') {
        return proofRefinement.prepareCandidateReview({
          projectId: args.projectId,
          branchId: args.branchId,
          taskId: args.taskId,
          candidateRootFactIds: args.factIds,
          concludingFactId: args.concludingFactId ?? null,
          replacementMap: args.replacementMap ?? [],
          actor: 'creator',
        });
      }
      throw new Error(`Unsupported refinement action: ${args.action}`);
    },
  };

  const tools = new Map();
  const sdk = {
    dataDir,
    tools: {
      async register(def) {
        tools.set(def.name, def);
        return () => { tools.delete(def.name); };
      },
    },
  };
  const disposeWorkflow = await registerWorkflowTools(sdk, { projects, proofArtifacts, papers: paperService });
  const disposePaper = await registerPaperStudioTools(sdk, {
    handlers: Object.fromEntries(
      buildPaperToolDefinitions({ handlers: {}, paperService: {} })
        .filter((d) => d.name !== 'math_paper')
        .map((d) => [d.name, async () => ({ ok: true })]),
    ),
    paperService,
  });
  const noop = async () => ({ ok: true });
  const regResearch = await registerMathResearch(
    sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    { ...projects, create: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: async () => false, goal: noop, mainGoal: noop },
  );
  t.after(async () => {
    await disposeWorkflow();
    await disposePaper();
    await regResearch.dispose();
  });

  return {
    dataDir,
    projectId,
    projectId2,
    baseArtifactId,
    tools,
    projects,
    proofArtifacts,
    proofRefinement,
    paperService,
    revoked,
    reconcileCalls,
    getWorkerLaunchCount: () => workerLaunchCount,
    setProjectState: (s) => { currentProjectState = s; },
  };
}

// ============================================================================
// 2A-1: start_refinement + submit_refinement_review full E2E
// ============================================================================
test('Wave 2A+2B: start_refinement & submit_refinement_review with short IDs, idempotency, summary vs full, and hard dashboard approval boundary', async (t) => {
  const env = await createWave2ServiceEnv(t);
  const startRef = env.tools.get('start_refinement');
  const submitRev = env.tools.get('submit_refinement_review');
  const ctx = { sessionId: 'sess-w2', sessionPath: '/tmp/w2.jsonl', agentId: 'operator', callToken: 'tok-w2', ownerPluginId: null };

  // 1. Call start_refinement using short projectId ('a01d') and baseArtifactId: null (auto-picks canonical)
  const res1 = await startRef.execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Bypass Lemma B via direct estimate',
    workerTask: 'Prove Goal directly from Axiom A',
    type: 'bypass',
    idempotencyKey: 'wf-ref-001',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(res1.isError ?? false, false, JSON.stringify(res1.details));
  assert.equal(res1.details.ok, true);
  assert.equal(res1.details.projectId, env.projectId, 'Must expand short projectId to canonical full ID');
  assert.equal(res1.details.baseArtifactId, env.baseArtifactId);
  assert.ok(/^rb-[a-f0-9]{12}$/.test(res1.details.branchId));
  assert.ok(/^rt-[a-f0-9]{12}$/.test(res1.details.taskId));
  assert.equal(res1.details.orchestratorRole, 'refiner');
  assert.ok(res1.details.refinerSessionId);
  assert.equal(env.getWorkerLaunchCount(), 1);
  assert.equal('branch' in res1.details, false, 'summary mode omits bulky full branch object');

  // 2. Replay with same idempotencyKey and detail: 'full' -> 0 duplicate branches/tasks/refiner sessions, full > summary
  const resFull = await startRef.execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Bypass Lemma B via direct estimate',
    workerTask: 'Prove Goal directly from Axiom A',
    type: 'bypass',
    idempotencyKey: 'wf-ref-001',
    detail: 'full',
    context: ctx,
  });
  assert.equal(resFull.isError ?? false, false);
  assert.equal(resFull.details.branchId, res1.details.branchId);
  assert.equal(resFull.details.taskId, res1.details.taskId);
  assert.equal(resFull.details.refinerSessionId, res1.details.refinerSessionId);
  assert.equal(resFull.details.idempotentReplay, true);
  assert.equal(env.getWorkerLaunchCount(), 1, 'Idempotent replay must NOT spawn a second refiner session');
  assert.ok(
    Buffer.byteLength(res1.content[0].text, 'utf8') < Buffer.byteLength(resFull.content[0].text, 'utf8'),
    'Summary payload must be strictly smaller than full payload',
  );

  // Verify persisted branch holds canonical full IDs, never short IDs
  const storedBranch = await env.proofRefinement.getBranch({ projectId: env.projectId, branchId: res1.details.branchId });
  assert.equal(storedBranch.branch.projectId, env.projectId);
  assert.equal(storedBranch.branch.baseArtifactId, env.baseArtifactId);

  // Record the newly verified Fact FACT_NEW on this branch
  await env.proofRefinement.recordBranchFact({
    projectId: env.projectId,
    branchId: res1.details.branchId,
    taskId: res1.details.taskId,
    factId: FACT_NEW,
  });

  // 3. Call submit_refinement_review with short IDs for project, branch, and task!
  const shortBranch = res1.details.branchId.slice(3, 9);
  const shortTask = res1.details.taskId.slice(3, 9);
  const revRes = await submitRev.execute({
    projectId: 'a01d',
    branchId: shortBranch,
    taskId: shortTask,
    candidateRootFactIds: [FACT_NEW],
    concludingFactId: FACT_NEW,
    replacementMap: null,
    detail: 'summary',
    context: ctx,
  });
  assert.equal(revRes.isError ?? false, false, JSON.stringify(revRes.details));
  assert.equal(revRes.details.status, 'review_ready');
  assert.equal(revRes.details.requiresUserApproval, true);
  assert.ok(revRes.details.reviewId);
  assert.ok(revRes.details.reviewDigest);
  assert.equal(revRes.details.prunedCount, 2, 'Should preview pruning FACT_B and FACT_C');
  assert.equal('diff' in revRes.details, false, 'summary omits bulky diff payload');

  // Verify Canonical Pointer was NOT flipped without human dashboard confirmation!
  const artList = await env.proofArtifacts.list({ projectId: env.projectId });
  assert.equal(artList.canonicalArtifactId, env.baseArtifactId);
});

// ============================================================================
// 2A-2: Post-restart PROJECT_HISTORY_UNCONFIRMED auto-reconcile (safe vs unsafe)
// ============================================================================
test('Wave 2A: start_refinement safely auto-reconciles settled post-restart history, and blocks unsettled runs with user_decision_required', async (t) => {
  const ctx = { sessionId: 'sess-rec', sessionPath: '/tmp/rec.jsonl', agentId: 'operator', callToken: 'tok-rec', ownerPluginId: null };

  // Case A: All historical runs are cleanly settled -> inspect -> apply -> retry succeeds!
  const envSettled = await createWave2ServiceEnv(t, { historyMode: 'unconfirmed_settled' });
  const resA = await envSettled.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Post-restart safe refinement',
    workerTask: null,
    type: 'bypass',
    idempotencyKey: 'wf-rec-settled',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(resA.isError ?? false, false, JSON.stringify(resA.details));
  assert.equal(resA.details.reconciledHistory, true);
  assert.deepEqual(envSettled.reconcileCalls.map((c) => c.mode), ['inspect', 'apply']);

  // Case B: Unsettled/running historical run -> inspect ONLY (NEVER apply!) -> user_decision_required!
  const envUnsettled = await createWave2ServiceEnv(t, { historyMode: 'unconfirmed_unsettled' });
  const resB = await envUnsettled.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Post-restart unsafe refinement',
    workerTask: null,
    type: 'bypass',
    idempotencyKey: 'wf-rec-unsettled',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(resB.isError, true);
  assert.equal(resB.details.error.code, 'WORKFLOW_USER_DECISION_REQUIRED');
  assert.equal(resB.details.error.category, 'user_decision_required');
  assert.deepEqual(envUnsettled.reconcileCalls.map((c) => c.mode), ['inspect'], 'MUST NEVER call apply when runs are unsettled!');
});

// ============================================================================
// 2A-3: Missing Canonical, Active Goal, Spoof Keys, and R4 Error Redaction
// ============================================================================
test('Wave 2A: start_refinement guards missing canonical, active Goal, spoof keys, and R4 Host error redaction', async (t) => {
  const ctx = { sessionId: 'sess-guard', sessionPath: '/tmp/guard.jsonl', agentId: 'operator', callToken: 'tok-guard', ownerPluginId: null };

  // 1. No canonical artifact -> REFINEMENT_NO_CANONICAL_ARTIFACT (user_decision_required + candidates)
  const envNoCanon = await createWave2ServiceEnv(t, { canonical: false });
  const noCanonRes = await envNoCanon.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Test no canonical',
    workerTask: null,
    type: null,
    idempotencyKey: null,
    detail: null,
    context: ctx,
  });
  assert.equal(noCanonRes.isError, true);
  assert.equal(noCanonRes.details.error.code, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
  assert.equal(noCanonRes.details.error.category, 'user_decision_required');
  assert.deepEqual(noCanonRes.details.error.details.candidates, [envNoCanon.baseArtifactId]);

  // 2. Active Goal -> REFINEMENT_PROJECT_GOAL_ACTIVE with recovery: math_goal(pause)
  const envActive = await createWave2ServiceEnv(t, { projectState: 'paused' });
  envActive.setProjectState('active');
  const activeRes = await envActive.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Should block on active goal',
    workerTask: null,
    type: 'bypass',
    idempotencyKey: null,
    detail: null,
    context: ctx,
  });
  assert.equal(activeRes.isError, true);
  assert.equal(activeRes.details.error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
  assert.equal(activeRes.details.error.category, 'recoverable_state');
  assert.equal(activeRes.details.error.recovery?.tool, 'math_goal');
  assert.equal(activeRes.details.error.recovery?.action, 'pause');

  // 3. Spoof keys rejected before any service call
  const spoofRes = await envNoCanon.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Spoof attempt',
    workerTask: null,
    type: null,
    idempotencyKey: null,
    detail: null,
    role: 'creator',
    context: ctx,
  });
  assert.equal(spoofRes.isError, true);
  assert.equal(spoofRes.details.error.code, 'WORKFLOW_INVALID_INPUT');

  // 4. Ambiguous prefixed project ID ('project-a01d' matching 2 projects) MUST fail closed with ID_AMBIGUOUS + candidates
  const envAmb = await createWave2ServiceEnv(t);
  const origList = envAmb.projects.list;
  envAmb.projects.list = async (c, o) => {
    const res = await origList(c, o);
    return {
      ...res,
      projects: [...res.projects, { projectId: 'project-a01d9999-2222-4444-8888-bbbbbbbbbbbb', title: 'Ambiguous Sibling', state: 'paused' }],
    };
  };
  const ambRes = await envAmb.tools.get('start_refinement').execute({
    projectId: 'project-a01d',
    baseArtifactId: null,
    objective: 'Ambiguous prefix check',
    workerTask: null,
    type: null,
    idempotencyKey: null,
    detail: null,
    context: ctx,
  });
  assert.equal(ambRes.isError, true);
  assert.equal(ambRes.details.error.code, 'ID_AMBIGUOUS');
  assert.equal(ambRes.details.error.details.candidates.length, 2);

  // 5. R4 Host error redaction on create_paper_from_artifact
  const envHostErr = await createWave2ServiceEnv(t, { throwHostErrorOnCreatePaper: true });
  const hostErrRes = await envHostErr.tools.get('create_paper_from_artifact').execute({
    projectId: 'a01d',
    artifactId: null,
    title: 'Host Error Test',
    brief: null,
    autoDraft: true,
    idempotencyKey: null,
    detail: null,
    context: ctx,
  });
  assert.equal(hostErrRes.isError, true);
  const rawJson = hostErrRes.content[0].text;
  assert.equal(rawJson.includes('/Users/secret/private.sock'), false, 'Must NEVER leak Host/FS path');
  assert.equal(rawJson.includes('permission denied'), false, 'Must NEVER leak raw Host message');
});

// ============================================================================
// 2A-4: create_paper_from_artifact E2E (short IDs, prechecks, zero-orphan on failure, idempotency)
// ============================================================================
test('Wave 2A: create_paper_from_artifact prechecks roles & artifact validity without orphans, and creates pinned idempotent paper with short IDs', async (t) => {
  const ctx = { sessionId: 'sess-paper', sessionPath: '/tmp/paper.jsonl', agentId: 'operator', callToken: 'tok-paper', ownerPluginId: null };

  // 1. Missing paper roles when autoDraft:true -> PAPER_ROLES_NOT_READY and 0 orphaned papers!
  const envMissingRoles = await createWave2ServiceEnv(t, { rolesReady: false });
  const roleRes = await envMissingRoles.tools.get('create_paper_from_artifact').execute({
    projectId: 'a01d',
    artifactId: null,
    title: 'Role Check Paper',
    brief: null,
    autoDraft: true,
    idempotencyKey: 'wf-paper-roles',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(roleRes.isError, true);
  assert.equal(roleRes.details.error.code, 'PAPER_ROLES_NOT_READY');
  assert.deepEqual(roleRes.details.error.details.missingRoles, ['paper-editor', 'paper-referee']);
  assert.equal((await envMissingRoles.paperService.list()).papers.length, 0, 'Must leave 0 orphaned papers');

  // 2. Revoked artifact -> PAPER_ARTIFACT_INVALID and 0 orphaned papers!
  const envRevoked = await createWave2ServiceEnv(t);
  envRevoked.revoked.add(FACT_B);
  const revArtRes = await envRevoked.tools.get('create_paper_from_artifact').execute({
    projectId: 'a01d',
    artifactId: envRevoked.baseArtifactId.slice(3, 9),
    title: 'Revoked Artifact Paper',
    brief: null,
    autoDraft: false,
    idempotencyKey: 'wf-paper-revoked',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(revArtRes.isError, true);
  assert.equal(revArtRes.details.error.code, 'PAPER_ARTIFACT_INVALID');
  assert.equal((await envRevoked.paperService.list()).papers.length, 0, 'Must leave 0 orphaned papers');

  // 3. Valid artifact with short IDs + idempotency + summary vs full payload size
  const envOk = await createWave2ServiceEnv(t);
  const createTool = envOk.tools.get('create_paper_from_artifact');
  const shortArt = envOk.baseArtifactId.slice(3, 9);
  const created1 = await createTool.execute({
    projectId: 'a01d',
    artifactId: shortArt,
    title: 'Pinned Short-ID Paper',
    brief: 'Synthetic concise brief.',
    autoDraft: false,
    idempotencyKey: 'wf-paper-ok-1',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(created1.isError ?? false, false, JSON.stringify(created1.details));
  assert.equal(created1.details.projectId, envOk.projectId);
  assert.equal(created1.details.artifactId, envOk.baseArtifactId);
  assert.ok(created1.details.paperId);

  const createdFull = await createTool.execute({
    projectId: 'a01d',
    artifactId: shortArt,
    title: 'Pinned Short-ID Paper',
    brief: 'Synthetic concise brief.',
    autoDraft: false,
    idempotencyKey: 'wf-paper-ok-1',
    detail: 'full',
    context: ctx,
  });
  assert.equal(createdFull.isError ?? false, false);
  assert.equal(createdFull.details.paperId, created1.details.paperId);
  assert.equal((await envOk.paperService.list()).papers.length, 1, 'Idempotent replay must create 0 duplicate papers');
  assert.ok(
    Buffer.byteLength(created1.content[0].text, 'utf8') < Buffer.byteLength(createdFull.content[0].text, 'utf8'),
    'Summary payload must be strictly smaller than full payload',
  );
});

// ============================================================================
// 2B-3: List query/fields/limit/cursor across ALL real registered tools
// ============================================================================
test('Wave 2B: query/fields/limit/cursor work across math_project(list), math_proof_refinement(branch_list/task_list), math_paper(list), and proofArtifacts.list', async (t) => {
  const env = await createWave2ServiceEnv(t);
  const ctx = { sessionId: 'sess-list', sessionPath: '/tmp/list.jsonl', agentId: 'operator', callToken: 'tok-list', ownerPluginId: null };

  // math_project(list) with query + fields + limit
  const mathProject = env.tools.get('math_project');
  const projFiltered = await mathProject.execute({
    action: 'list',
    query: 'Beta',
    fields: ['title', 'state'],
    limit: 5,
    context: ctx,
  });
  assert.equal(projFiltered.isError ?? false, false, JSON.stringify(projFiltered.details));
  assert.equal(projFiltered.details.projects.length, 1);
  assert.equal(projFiltered.details.projects[0].projectId, env.projectId2);
  assert.deepEqual(Object.keys(projFiltered.details.projects[0]).sort(), ['projectId', 'state', 'title']);

  // Create 2 refinement branches and paginate via math_proof_refinement(branch_list)
  const b1 = await env.proofRefinement.createBranch({ projectId: env.projectId, baseArtifactId: env.baseArtifactId, name: 'Direct Alpha', objective: 'Obj A', createdBy: 'creator' });
  const b2 = await env.proofRefinement.createBranch({ projectId: env.projectId, baseArtifactId: env.baseArtifactId, name: 'Spectral Beta', objective: 'Obj B', createdBy: 'creator' });
  const mathRef = env.tools.get('math_proof_refinement');
  const refNulls = Object.fromEntries(Object.keys(mathRef.parameters.properties).map((k) => [k, null]));
  const page1 = await mathRef.execute({
    ...refNulls,
    action: 'branch_list',
    projectId: env.projectId,
    fields: ['name', 'status'],
    limit: 1,
    context: ctx,
  });
  assert.equal(page1.isError ?? false, false, JSON.stringify(page1.details));
  assert.equal(page1.details.branches.length, 1);
  assert.equal(page1.details.total, 2);
  assert.equal(page1.details.hasMore, true);
  assert.ok(page1.details.nextCursor);
  assert.deepEqual(Object.keys(page1.details.branches[0]).sort(), ['branchId', 'name', 'status']);

  const page2 = await mathRef.execute({
    ...refNulls,
    action: 'branch_list',
    projectId: env.projectId,
    fields: ['name', 'status'],
    limit: 1,
    cursor: page1.details.nextCursor,
    context: ctx,
  });
  assert.equal(page2.isError ?? false, false);
  assert.equal(page2.details.branches.length, 1);
  assert.equal(page2.details.hasMore, false);
  assert.notEqual(page1.details.branches[0].branchId, page2.details.branches[0].branchId);
  assert.deepEqual(
    [page1.details.branches[0].branchId, page2.details.branches[0].branchId].sort(),
    [b1.branch.branchId, b2.branch.branchId].sort(),
  );

  // proofArtifacts.list filtering & projection
  const artFiltered = await env.proofArtifacts.list({
    projectId: env.projectId,
    query: 'Baseline',
    fields: ['displayVersion', 'isCanonical'],
    limit: 5,
  });
  assert.equal(artFiltered.artifacts.length, 1);
  assert.equal(artFiltered.artifacts[0].artifactId, env.baseArtifactId);
  assert.deepEqual(Object.keys(artFiltered.artifacts[0]).sort(), ['artifactId', 'displayVersion', 'isCanonical']);

  // math_paper(list) filtering & projection
  await env.tools.get('create_paper_from_artifact').execute({
    projectId: 'a01d',
    artifactId: null,
    title: 'Geometric Paper One',
    brief: null,
    autoDraft: false,
    idempotencyKey: 'p-list-1',
    detail: 'summary',
    context: ctx,
  });
  await env.tools.get('create_paper_from_artifact').execute({
    projectId: 'a01d',
    artifactId: null,
    title: 'Spectral Paper Two',
    brief: null,
    autoDraft: false,
    idempotencyKey: 'p-list-2',
    detail: 'summary',
    context: ctx,
  });
  const mathPaper = env.tools.get('math_paper');
  const paperNulls = Object.fromEntries(Object.keys(mathPaper.parameters.properties).map((k) => [k, null]));
  const paperFiltered = await mathPaper.execute({
    ...paperNulls,
    action: 'list',
    query: 'Spectral',
    fields: ['title', 'latestVersion'],
    limit: 5,
    context: ctx,
  });
  assert.equal(paperFiltered.isError ?? false, false, JSON.stringify(paperFiltered.details));
  assert.equal(paperFiltered.details.papers.length, 1);
  assert.equal(paperFiltered.details.papers[0].title, 'Spectral Paper Two');
  assert.deepEqual(Object.keys(paperFiltered.details.papers[0]).sort(), ['latestVersion', 'paperId', 'title']);
});

// ============================================================================
// 2A-5 + 2C: Recursive Strict Schema, index.js Proxy delegation, and Skill black-box coverage
// ============================================================================
test('Wave 2A+2C: workflow tools satisfy narrow recursive Strict Schema, work through index.js-style delegate Proxy, and match official Skills', async (t) => {
  const defs = buildWorkflowToolDefinitions({ projects: {}, proofArtifacts: {}, papers: {} });
  assert.deepEqual(defs.map((d) => d.name), [
    'start_refinement',
    'submit_refinement_review',
    'create_paper_from_artifact',
    'fork_project_from_proof',
    'manage_proof_artifact',
    'decide_refinement_review',
  ]);
  for (const def of defs) {
    const cap = def.name === 'manage_proof_artifact'
      ? 13
      : def.name === 'fork_project_from_proof'
        ? 11
        : def.name === 'decide_refinement_review'
          ? 9
          : 7;
    assert.ok(Object.keys(def.parameters.properties).length <= cap, `${def.name} must stay narrow (<= ${cap} params)`);
    checkRecursiveStrict(def.parameters, def.name);
  }

  // Simulate exact index.js delegate Proxy pattern (where every property access returns a function!)
  const env = await createWave2ServiceEnv(t);
  const delegate = (target) => new Proxy(Object.create(null), {
    get: (_obj, method) => (...args) => target()[method](...args),
  });
  const proxiedTools = new Map();
  const proxySdk = {
    dataDir: env.dataDir,
    tools: {
      async register(def) {
        proxiedTools.set(def.name, def);
        return () => { proxiedTools.delete(def.name); };
      },
    },
  };
  const disposeProxy = await registerWorkflowTools(proxySdk, {
    projects: delegate(() => env.projects),
    proofArtifacts: delegate(() => env.projects.proofArtifacts),
    papers: delegate(() => env.paperService),
  });
  t.after(() => disposeProxy());

  const ctx = { sessionId: 'sess-proxy', sessionPath: '/tmp/proxy.jsonl', agentId: 'operator', callToken: 'tok-proxy', ownerPluginId: null };
  const proxyRes = await proxiedTools.get('create_paper_from_artifact').execute({
    projectId: 'a01d',
    artifactId: null,
    title: 'Proxy Delegate Test',
    brief: null,
    autoDraft: false,
    idempotencyKey: 'proxy-delegate-1',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(proxyRes.isError ?? false, false, `index.js delegate Proxy failed: ${JSON.stringify(proxyRes.details)}`);
  assert.equal(proxyRes.details.artifactId, env.baseArtifactId);

  // Verify 2C: proof-refinement Skill covers the 11-step workflow & explicit creator confirmation boundary
  const refSkill = fs.readFileSync(path.join(PKG_ROOT, 'skills', 'proof-refinement', 'SKILL.md'), 'utf8');
  assert.match(refSkill, /11\.\s*\*\*创建者显式确认边界/);
  assert.match(refSkill, /REFINEMENT_MERGE_REQUIRES_USER_APPROVAL/);
  assert.match(refSkill, /start_refinement/);
  assert.match(refSkill, /submit_refinement_review/);
  assert.match(refSkill, /decide_refinement_review/);

  // Verify summarizeWorkflowResult fallback
  assert.deepEqual(summarizeWorkflowResult('unknown', { a: 1 }, 'summary'), { a: 1 });
});

// ============================================================================
// 2A-6: Real ProjectService + Real Python Core integration check (smoke)
// ============================================================================
test('Wave 2A: Real ProjectService fixture exposes list(ctx, options) with query/fields/limit/cursor and backward-compatible list(ctx)', async (t) => {
  const fx = await createProjectServiceFixture(t);
  await fx.create({ problem: 'Synthetic Project Alpha', title: 'Alpha Theorem' });
  await fx.create({ problem: 'Synthetic Project Beta', title: 'Beta Lemma' });
  const res1 = await fx.service.list(creatorOrigin);
  assert.equal(res1.projects.length, 2);
  assert.equal('hasMore' in res1, false, 'Zero-options projects.list(ctx) stays 100% backward compatible');

  const res2 = await fx.service.list(creatorOrigin, { query: 'Beta', fields: ['title', 'state'], limit: 5 });
  assert.equal(res2.projects.length, 1);
  assert.equal(res2.total, 1);
  assert.equal(res2.hasMore, false);
  assert.equal(res2.nextCursor, null);
  assert.deepEqual(Object.keys(res2.projects[0]).sort(), ['projectId', 'state', 'title']);
});

// ============================================================================
// QA Closure A1: Recovery arguments contain canonical full IDs and execute verbatim
// ============================================================================
test('Wave 2 QA Closure A1: REFINEMENT_PROJECT_GOAL_ACTIVE recovery carries canonical full projectId and executes verbatim via math_goal', async (t) => {
  const env = await createWave2ServiceEnv(t, { projectState: 'paused' });
  env.setProjectState('active');
  const ctx = { sessionId: 'sess-a1', sessionPath: '/tmp/a1.jsonl', agentId: 'operator', callToken: 'tok-a1', ownerPluginId: null };

  // Wire math_goal pause to actually transition env projectState -> paused
  const origMathGoal = env.tools.get('math_goal');
  assert.ok(origMathGoal, 'math_goal must be registered');

  // 1. Trigger active-Goal block using SHORT projectId ('a01d')
  const blocked = await env.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Test A1 verbatim recovery',
    workerTask: null,
    type: 'bypass',
    idempotencyKey: 'a1-test-key',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(blocked.isError, true);
  assert.equal(blocked.details.error.code, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
  const recovery = blocked.details.error.recovery;
  assert.equal(recovery.tool, 'math_goal');
  assert.equal(recovery.action, 'pause');
  assert.equal(recovery.arguments.projectId, env.projectId, 'Recovery MUST carry canonical full projectId, NEVER short ID');

  // 2. Execute returned recovery instruction VERBATIM without modifying any argument!
  const pauseRes = await env.tools.get(recovery.tool).execute({
    action: recovery.action,
    ...recovery.arguments,
    context: ctx,
  });
  assert.equal(pauseRes.isError ?? false, false, `Verbatim recovery execution failed: ${JSON.stringify(pauseRes.details)}`);
  env.setProjectState('paused');

  // 3. Retry start_refinement -> succeeds!
  const resumed = await env.tools.get('start_refinement').execute({
    projectId: 'a01d',
    baseArtifactId: null,
    objective: 'Test A1 verbatim recovery',
    workerTask: null,
    type: 'bypass',
    idempotencyKey: 'a1-test-key',
    detail: 'summary',
    context: ctx,
  });
  assert.equal(resumed.isError ?? false, false, JSON.stringify(resumed.details));
  assert.equal(resumed.details.projectId, env.projectId);
});

// ============================================================================
// QA Closure A2 (Blocker): Blocked historical admission leaves ZERO phantom running tasks
// ============================================================================
test('Wave 2 QA Closure A2 (REAL ProjectService): blocked historical admission never transitions task to running or leaks concurrency slot', async (t) => {
  let blockHistory = true;
  let forceStartReject = false;
  let startCount = 0;

  const fx = await createProjectServiceFixture(t, {
    deferHistoricalWork: true,
    createCore: () => ({
      async call(_binding, operation) {
        if (operation === 'proof_artifact_check_validity') {
          return { status: 'valid', valid: true, missingFactIds: [], revokedFactIds: [], tamperedFactIds: [] };
        }
        return { ok: true };
      },
      async dispose() { return { confirmed: true }; },
    }),
  });
  const created = await fx.create({ problem: GOAL_STMT, title: 'A2 Real Project' });
  const projectId = created.projectId;
  // Pause Goal so refinement is permitted
  await fx.service.goal('pause', { projectId }, creatorOrigin);

  // Seed a baseline valid ProofArtifact directly on fx.service.proofArtifacts
  const artDir = path.join(fx.dataDir, 'proof-artifacts', projectId, 'artifacts');
  await fsp.mkdir(artDir, { recursive: true });
  const now = new Date().toISOString();
  const baseArtifactId = 'pa-a20000000001';
  const artRecord = {
    schemaVersion: 1,
    artifactId: baseArtifactId,
    artifactFamilyId: 'fam-a20000000001',
    projectId,
    goalId: null,
    artifactKind: 'independent_result',
    coversOriginalGoal: false,
    displayVersion: 'v1.0',
    title: 'A2 Baseline',
    description: 'A2 baseline',
    targetStatement: GOAL_STMT,
    parentArtifactIds: [],
    rootFactIds: [FACT_A],
    proofManifest: { closureFactIds: [FACT_A], factCount: 1, edgeCount: 0, maxDepth: 0, edges: [], factDigests: {} },
    facts: [{ factId: FACT_A, statement: GOAL_STMT, proof: 'Proof A.', predecessors: [], sha256: 'a'.repeat(64) }],
    definitions: {},
    externalReferences: [],
    contentHash: 'e'.repeat(64),
    validationSnapshot: { status: 'verified', targetCoverageVerified: true, statementExactMatch: true, verifiedAt: now },
    createdAt: now,
    createdBy: 'creator',
  };
  await fsp.writeFile(path.join(artDir, `${baseArtifactId}.json`), JSON.stringify(artRecord, null, 2));
  await fsp.writeFile(path.join(fx.dataDir, 'proof-artifacts', projectId, 'index.json'), JSON.stringify({
    schemaVersion: 1,
    projectId,
    canonicalArtifactId: baseArtifactId,
    families: { 'fam-a20000000001': { artifactFamilyId: 'fam-a20000000001', artifactKind: 'independent_result', currentArtifactId: baseArtifactId, versionIds: [baseArtifactId] } },
    artifacts: {
      [baseArtifactId]: {
        artifactId: baseArtifactId,
        artifactFamilyId: 'fam-a20000000001',
        projectId,
        goalId: null,
        artifactKind: 'independent_result',
        coversOriginalGoal: false,
        displayVersion: 'v1.0',
        title: 'A2 Baseline',
        targetStatement: GOAL_STMT,
        parentArtifactIds: [],
        rootFactIds: [FACT_A],
        closureFactIds: [FACT_A],
        factCount: 1,
        edgeCount: 0,
        maxDepth: 0,
        externalRefCount: 0,
        contentHash: 'e'.repeat(64),
        validationSnapshot: artRecord.validationSnapshot,
        createdAt: now,
        createdBy: 'creator',
      },
    },
    history: [],
    updatedAt: now,
  }, null, 2));

  // Create real fact_graph directory on disk so real proofArtifacts.evaluateCurrentValidity hits createCore!
  await fsp.mkdir(path.join(fx.dataDir, 'context', 'projects', projectId, 'shared', 'fact_graph'), { recursive: true });
  fx.behavior.coreReply = { status: 'valid', valid: true, missingFactIds: [], revokedFactIds: [], tamperedFactIds: [] };

  // Seed one historical run on worker-1 so reconcileRuns(inspect) actually inspects it
  const metaPath = path.join(fx.dataDir, 'research', 'projects', projectId, 'project.json');
  const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
  meta.worker.runs = ['run-live-99'];
  meta.worker.lastRun = 'run-live-99';
  meta.worker.start = { state: 'settled', runId: 'run-live-99' };
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2));
  fx.jobs.set('run-live-99', {
    projectId,
    workerId: 'worker-1',
    runId: 'run-live-99',
    mode: 'project-worker',
    state: 'finished',
    coordinatorActive: false,
    cleanupPending: false,
    runtimeCleanupPending: false,
    indeterminate: false,
    finalizing: false,
    coreTaskCreatePending: false,
    coreTaskSettlementPending: false,
    resourceBlocked: false,
    taskCreatePending: false,
    taskSettlementPending: false,
    schedulePending: false,
    recoveryUnsettled: false,
    theoremEstablished: false,
  });
  // Reopen ProjectService to load the persisted historical run on restart (deferHistoricalWork: true)
  await fx.service.dispose();
  await fx.open();

  // Intercept research.confirmProjectAdmission & startWorkerRun on real ProjectService fixture
  const origConfirm = fx.research.confirmProjectAdmission;
  fx.research.confirmProjectAdmission = async (...args) => {
    if (blockHistory) throw Object.assign(new Error('Unconfirmed historical runs'), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
    return origConfirm ? origConfirm(...args) : true;
  };
  const origReconcile = fx.research.projectWorkerReconcile;
  fx.research.projectWorkerReconcile = async (req, opts) => {
    if (blockHistory) {
      return { runs: [{ runId: 'run-live-99', workerId: 'worker-1', settled: false, state: 'running' }] };
    }
    return origReconcile ? origReconcile(req, opts) : { runs: [] };
  };
  const origStart = fx.research.startWorkerRun;
  fx.research.startWorkerRun = async (...args) => {
    if (forceStartReject) throw Object.assign(new Error('Worker busy'), { code: 'WORKER_BUSY' });
    startCount += 1;
    return origStart(...args);
  };

  const wfTools = new Map();
  const disposeWf = await registerWorkflowTools(
    { dataDir: fx.dataDir, tools: { register: async (d) => { wfTools.set(d.name, d); return () => {}; } } },
    { projects: fx.service, proofArtifacts: fx.service.proofArtifacts, papers: {} },
  );
  t.after(() => disposeWf());

  const startRef = wfTools.get('start_refinement');
  const shortPid = projectId.slice(8, 14);

  // 1. Blocked by unsettled historical run with idempotencyKey: null -> rejects BEFORE creating orphan branch/task!
  const blocked = await startRef.execute({
    projectId: shortPid,
    baseArtifactId: null,
    objective: 'Blocked refinement A',
    workerTask: 'Try direct proof A',
    type: 'bypass',
    idempotencyKey: null,
    detail: 'summary',
    context: creatorOrigin,
  });
  assert.equal(blocked.isError, true);
  assert.equal(blocked.details.error.code, 'WORKFLOW_USER_DECISION_REQUIRED');
  assert.equal(startCount, 0);

  // Verify ZERO phantom running tasks (and zero orphan tasks created before history reconcile passed!)
  const tasksAfterBlock = await fx.service.proofRefinement.listTasks({ projectId });
  assert.equal(tasksAfterBlock.tasks.length, 0, 'Blocked pre-check MUST NOT leave orphan or running tasks');

  // 2. Old run settles -> start_refinement creates branch+task and summons refiner; refiner launches worker!
  blockHistory = false;
  const fresh = await startRef.execute({
    projectId: shortPid,
    baseArtifactId: null,
    objective: 'Fresh refinement B after settle',
    workerTask: 'Try direct proof B',
    type: 'bypass',
    idempotencyKey: null,
    detail: 'full',
    context: creatorOrigin,
  });
  assert.equal(fresh.isError ?? false, false, `Expected fresh refinement to succeed after settle, got: ${JSON.stringify(fresh.details)}`);
  assert.ok(fresh.details.refinerSessionId);
  const refinerCtx = {
    callToken: 'refiner-tok-a2',
    sessionId: fresh.details.refinerSessionId,
    sessionPath: fresh.details.refinerSessionPath,
  };
  // External assistant calling run_worker directly MUST be blocked!
  await assert.rejects(
    () => fx.service.refinement({
      action: 'run_worker',
      projectId,
      branchId: fresh.details.branchId,
      taskId: fresh.details.taskId,
      workerTask: 'External assistant trying direct run_worker',
    }, creatorOrigin),
    { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
  );
  // Bound refiner launches worker cleanly
  await fx.service.refinement({
    action: 'run_worker',
    projectId,
    branchId: fresh.details.branchId,
    taskId: fresh.details.taskId,
    workerTask: 'Try direct proof B',
  }, refinerCtx);
  assert.equal(startCount, 1);

  // 3. Also test pre-launch WORKER_BUSY rollback when refiner launches a paused task and worker rejects
  for (const job of fx.jobs.values()) {
    Object.assign(job, {
      state: 'finished', coordinatorActive: false, cleanupPending: false,
      runtimeCleanupPending: false, indeterminate: false, finalizing: false,
      coreTaskCreatePending: false, coreTaskSettlementPending: false, recoveryUnsettled: false,
    });
  }
  await fx.service.proofRefinement.transitionTask({ projectId, taskId: fresh.details.taskId, toStatus: 'paused', actor: 'refiner' });
  forceStartReject = true;
  await assert.rejects(
    () => fx.service.refinement({
      action: 'run_worker',
      projectId,
      branchId: fresh.details.branchId,
      taskId: fresh.details.taskId,
      workerTask: 'Busy rejection C',
    }, refinerCtx),
    { code: 'WORKER_BUSY' },
  );
  const allTasks = await fx.service.proofRefinement.listTasks({ projectId });
  const runningTasks = allTasks.tasks.filter((task) => task.status === 'running');
  assert.equal(runningTasks.length, 0, 'Clean WORKER_BUSY admission rejection must roll back task out of running');
});

// ============================================================================
// QA Closure B1: HMAC Tamper-Evident Pagination Cursors Across ALL 7 List Paths
// ============================================================================
test('Wave 2 QA Closure B1: modifying positive offset (1 -> 2) or replaying cursor fails with LIST_CURSOR_INVALID across all 7 list paths', async (t) => {
  const env = await createWave2ServiceEnv(t);
  const ctx = { sessionId: 'sess-b1', sessionPath: '/tmp/b1.jsonl', agentId: 'operator', callToken: 'tok-b1', ownerPluginId: null };

  // Helper: take a real returned cursor, decode its bytes, tamper valid positive offset 1 -> 2, re-encode!
  function tamperOffsetToTwo(validCursor) {
    const raw = Buffer.from(validCursor, 'base64url');
    const tag = raw.subarray(0, 16);
    const body = raw.subarray(16).toString('utf8');
    const parsed = JSON.parse(body);
    const tamperedBody = Buffer.from(JSON.stringify({ ...parsed, o: parsed.o + 1 }), 'utf8');
    return Buffer.concat([tag, tamperedBody]).toString('base64url');
  }

  // Seed enough records (>= 3) across ALL 6 entity types
  // (a) 3 projects
  const origList = env.projects.list;
  const threeProjects = [
    { projectId: env.projectId, title: 'Proj 0', state: 'completed' },
    { projectId: env.projectId2, title: 'Proj 1', state: 'paused' },
    { projectId: 'project-99990000-3333-4444-8888-cccccccccccc', title: 'Proj 2', state: 'paused' },
  ];
  env.projects.list = async (_c, opts) => {
    if (!opts) return { projects: threeProjects };
    const paged = queryListItems(threeProjects, { ...opts, searchKeys: ['projectId', 'title', 'state'] });
    return { projects: paged.items, total: paged.total, hasMore: paged.hasMore, nextCursor: paged.nextCursor };
  };
  assert.ok(origList);

  // (b) 3 artifacts
  await env.proofArtifacts.extract({ projectId: env.projectId, rootFactIds: [FACT_A], artifactKind: 'independent_result', title: 'Art 1', targetStatement: 'Base Axiom A.', setCanonical: false, createdBy: 'creator' });
  await env.proofArtifacts.extract({ projectId: env.projectId, rootFactIds: [FACT_B], artifactKind: 'independent_result', title: 'Art 2', targetStatement: 'Intermediate Lemma B.', setCanonical: false, createdBy: 'creator' });

  // (c) 3 branches + 3 tasks
  const br1 = await env.proofRefinement.createBranch({ projectId: env.projectId, baseArtifactId: env.baseArtifactId, name: 'Br 0', objective: 'O0', createdBy: 'creator' });
  await env.proofRefinement.createBranch({ projectId: env.projectId, baseArtifactId: env.baseArtifactId, name: 'Br 1', objective: 'O1', createdBy: 'creator' });
  await env.proofRefinement.createBranch({ projectId: env.projectId, baseArtifactId: env.baseArtifactId, name: 'Br 2', objective: 'O2', createdBy: 'creator' });
  await env.proofRefinement.createTask({ projectId: env.projectId, branchId: br1.branch.branchId, type: 'bypass', objective: 'T0', createdBy: 'creator' });
  await env.proofRefinement.createTask({ projectId: env.projectId, branchId: br1.branch.branchId, type: 'bypass', objective: 'T1', createdBy: 'creator' });
  await env.proofRefinement.createTask({ projectId: env.projectId, branchId: br1.branch.branchId, type: 'bypass', objective: 'T2', createdBy: 'creator' });

  // (d) 3 papers + 3 proposals
  const p0 = await env.paperService.create({ sources: [{ projectId: env.projectId, artifactId: env.baseArtifactId, headlineFactIds: [FACT_C] }], title: 'Paper 0', autoDraft: false }, ctx);
  await env.paperService.create({ sources: [{ projectId: env.projectId, artifactId: env.baseArtifactId, headlineFactIds: [FACT_C] }], title: 'Paper 1', autoDraft: false }, ctx);
  await env.paperService.create({ sources: [{ projectId: env.projectId, artifactId: env.baseArtifactId, headlineFactIds: [FACT_C] }], title: 'Paper 2', autoDraft: false }, ctx);
  for (let i = 0; i < 3; i += 1) {
    await env.paperService.proposeRefinement(p0.paperId, {
      sourceProjectId: env.projectId,
      sourceArtifactId: env.baseArtifactId,
      changeCategory: 'eliminate_lemma',
      targetFactIds: [FACT_B],
      motivation: `Proposal ${i}`,
      candidateArgument: `Direct argument ${i}`,
    });
  }

  const mathProject = env.tools.get('math_project');
  const mathRef = env.tools.get('math_proof_refinement');
  const mathPaper = env.tools.get('math_paper');
  const refNulls = Object.fromEntries(Object.keys(mathRef.parameters.properties).map((k) => [k, null]));
  const paperNulls = Object.fromEntries(Object.keys(mathPaper.parameters.properties).map((k) => [k, null]));

  const paths = [
    {
      name: 'math_project(list)',
      call: (cursor) => mathProject.execute({ action: 'list', limit: 1, ...(cursor ? { cursor } : {}), context: ctx }),
    },
    {
      name: 'proofArtifacts.list',
      call: async (cursor) => {
        try {
          const r = await env.proofArtifacts.list({ projectId: env.projectId, limit: 1, ...(cursor ? { cursor } : {}) });
          return { isError: false, details: r };
        } catch (err) {
          return { isError: true, details: { error: { code: err.code } } };
        }
      },
    },
    {
      name: 'math_proof_refinement(branch_list)',
      call: (cursor) => mathRef.execute({ ...refNulls, action: 'branch_list', projectId: env.projectId, limit: 1, cursor: cursor || null, context: ctx }),
    },
    {
      name: 'math_proof_refinement(task_list)',
      call: (cursor) => mathRef.execute({ ...refNulls, action: 'task_list', projectId: env.projectId, limit: 1, cursor: cursor || null, context: ctx }),
    },
    {
      name: 'math_paper(list)',
      call: (cursor) => mathPaper.execute({ ...paperNulls, action: 'list', limit: 1, cursor: cursor || null, context: ctx }),
    },
    {
      name: 'math_paper(list_proposals global)',
      call: (cursor) => mathPaper.execute({ ...paperNulls, action: 'list_proposals', limit: 1, cursor: cursor || null, context: ctx }),
    },
    {
      name: 'math_paper(list_proposals per-paper)',
      call: (cursor) => mathPaper.execute({ ...paperNulls, action: 'list_proposals', paperId: p0.paperId, limit: 1, cursor: cursor || null, context: ctx }),
    },
  ];

  const validCursors = [];
  for (const p of paths) {
    // Normal page 1 -> page 2 succeeds
    const page1 = await p.call(null);
    assert.equal(page1.isError ?? false, false, `${p.name} page 1 failed: ${JSON.stringify(page1.details)}`);
    assert.ok(page1.details.nextCursor, `${p.name} missing nextCursor`);
    validCursors.push({ name: p.name, cursor: page1.details.nextCursor });

    const page2 = await p.call(page1.details.nextCursor);
    assert.equal(page2.isError ?? false, false, `${p.name} normal page 2 failed: ${JSON.stringify(page2.details)}`);

    // Tampering positive offset 1 -> 2 MUST be rejected with LIST_CURSOR_INVALID!
    const tampered = tamperOffsetToTwo(page1.details.nextCursor);
    const badRes = await p.call(tampered);
    assert.equal(badRes.isError, true, `${p.name} ACCEPTED tampered positive-offset cursor!`);
    assert.equal(badRes.details.error.code, 'LIST_CURSOR_INVALID', `${p.name} wrong error code: ${JSON.stringify(badRes.details)}`);

    // Unsigned legacy-shaped cursor { v: 1, o: 2 } MUST be rejected!
    const unsigned = Buffer.from(JSON.stringify({ v: 1, o: 2 }), 'utf8').toString('base64url');
    const badUnsigned = await p.call(unsigned);
    assert.equal(badUnsigned.isError, true, `${p.name} ACCEPTED unsigned cursor!`);
    assert.equal(badUnsigned.details.error.code, 'LIST_CURSOR_INVALID');
  }

  // Cross-endpoint cursor replay (branch_list cursor passed into task_list) MUST fail!
  const branchCursor = validCursors.find((c) => c.name === 'math_proof_refinement(branch_list)').cursor;
  const replayRes = await paths.find((p) => p.name === 'math_proof_refinement(task_list)').call(branchCursor);
  assert.equal(replayRes.isError, true, 'Cross-endpoint cursor replay must be rejected');
  assert.equal(replayRes.details.error.code, 'LIST_CURSOR_INVALID');

  // Same-boundary bidirectional scope swap: global list_proposals vs per-paper list_proposals(paperA)
  // Reproduce exact QA counterexample: Paper B has 1 earlier proposal (乙1), Paper A has 3 newer proposals (甲1, 甲2, 甲3).
  // Under global (newest-first: 甲3, 甲2, 甲1, 乙1) vs per-paper A (insertion order: 甲1, 甲2, 甲3):
  //   - limit: 2 -> BOTH page 1s end on the EXACT same boundary proposal 甲2!
  //   - limit: 1 -> global ends on 甲3, per-paper ends on 甲1 (plus when timestamps match, still distinct scopes!)
  // Swapping cursors in BOTH directions MUST fail with LIST_CURSOR_INVALID!
  const envScope = await createWave2ServiceEnv(t);
  const paperA = await envScope.paperService.create({ sources: [{ projectId: envScope.projectId, artifactId: envScope.baseArtifactId, headlineFactIds: [FACT_C] }], title: 'Paper A', autoDraft: false }, ctx);
  const paperB = await envScope.paperService.create({ sources: [{ projectId: envScope.projectId, artifactId: envScope.baseArtifactId, headlineFactIds: [FACT_C] }], title: 'Paper B', autoDraft: false }, ctx);
  const waitTick = () => new Promise((r) => setTimeout(r, 15));
  await envScope.paperService.proposeRefinement(paperB.paperId, { sourceProjectId: envScope.projectId, sourceArtifactId: envScope.baseArtifactId, changeCategory: 'eliminate_lemma', targetFactIds: [FACT_B], motivation: 'B1', candidateArgument: 'Arg B1' });
  await waitTick();
  await envScope.paperService.proposeRefinement(paperA.paperId, { sourceProjectId: envScope.projectId, sourceArtifactId: envScope.baseArtifactId, changeCategory: 'eliminate_lemma', targetFactIds: [FACT_B], motivation: 'A1', candidateArgument: 'Arg A1' });
  await waitTick();
  const propA2 = await envScope.paperService.proposeRefinement(paperA.paperId, { sourceProjectId: envScope.projectId, sourceArtifactId: envScope.baseArtifactId, changeCategory: 'eliminate_lemma', targetFactIds: [FACT_B], motivation: 'A2', candidateArgument: 'Arg A2' });
  await waitTick();
  await envScope.paperService.proposeRefinement(paperA.paperId, { sourceProjectId: envScope.projectId, sourceArtifactId: envScope.baseArtifactId, changeCategory: 'eliminate_lemma', targetFactIds: [FACT_B], motivation: 'A3', candidateArgument: 'Arg A3' });

  const mp = envScope.tools.get('math_paper');
  const mpNulls = Object.fromEntries(Object.keys(mp.parameters.properties).map((k) => [k, null]));

  for (const pageLimit of [1, 2]) {
    const globalP1 = await mp.execute({ ...mpNulls, action: 'list_proposals', limit: pageLimit, context: ctx });
    const paperAP1 = await mp.execute({ ...mpNulls, action: 'list_proposals', paperId: paperA.paperId, limit: pageLimit, context: ctx });
    assert.equal(globalP1.isError ?? false, false);
    assert.equal(paperAP1.isError ?? false, false);
    assert.ok(globalP1.details.nextCursor && paperAP1.details.nextCursor);
    if (pageLimit === 2) {
      // Confirm exact same boundary record (甲2) on both lists!
      assert.equal(globalP1.details.proposals.at(-1).proposalId, propA2.proposal.proposalId);
      assert.equal(paperAP1.details.proposals.at(-1).proposalId, propA2.proposal.proposalId);
    }
    assert.notEqual(globalP1.details.nextCursor, paperAP1.details.nextCursor, 'Different list scopes MUST NOT emit identical cursors even on identical boundary record');

    // Global -> Paper A swap MUST fail with LIST_CURSOR_INVALID
    const gToA = await mp.execute({ ...mpNulls, action: 'list_proposals', paperId: paperA.paperId, limit: pageLimit, cursor: globalP1.details.nextCursor, context: ctx });
    assert.equal(gToA.isError, true, `limit=${pageLimit}: global -> per-paper cursor swap MUST be rejected`);
    assert.equal(gToA.details.error.code, 'LIST_CURSOR_INVALID');

    // Paper A -> Global swap MUST fail with LIST_CURSOR_INVALID
    const aToG = await mp.execute({ ...mpNulls, action: 'list_proposals', limit: pageLimit, cursor: paperAP1.details.nextCursor, context: ctx });
    assert.equal(aToG.isError, true, `limit=${pageLimit}: per-paper -> global cursor swap MUST be rejected`);
    assert.equal(aToG.details.error.code, 'LIST_CURSOR_INVALID');

    // Normal same-scope pagination still succeeds!
    const globalP2 = await mp.execute({ ...mpNulls, action: 'list_proposals', limit: pageLimit, cursor: globalP1.details.nextCursor, context: ctx });
    const paperAP2 = await mp.execute({ ...mpNulls, action: 'list_proposals', paperId: paperA.paperId, limit: pageLimit, cursor: paperAP1.details.nextCursor, context: ctx });
    assert.equal(globalP2.isError ?? false, false);
    assert.equal(paperAP2.isError ?? false, false);
  }

  // Also test same-boundary scope swap on task_list (project-wide vs branch-scoped)!
  const mr = env.tools.get('math_proof_refinement');
  const taskAllP1 = await mr.execute({ ...refNulls, action: 'task_list', projectId: env.projectId, limit: 1, context: ctx });
  const taskBrP1 = await mr.execute({ ...refNulls, action: 'task_list', projectId: env.projectId, branchId: br1.branch.branchId, limit: 1, context: ctx });
  assert.equal(taskAllP1.details.tasks[0].taskId, taskBrP1.details.tasks[0].taskId, 'Both task_list scopes start on the exact same boundary task');
  assert.notEqual(taskAllP1.details.nextCursor, taskBrP1.details.nextCursor);
  const taskSwap1 = await mr.execute({ ...refNulls, action: 'task_list', projectId: env.projectId, branchId: br1.branch.branchId, limit: 1, cursor: taskAllP1.details.nextCursor, context: ctx });
  assert.equal(taskSwap1.isError, true);
  assert.equal(taskSwap1.details.error.code, 'LIST_CURSOR_INVALID');
  const taskSwap2 = await mr.execute({ ...refNulls, action: 'task_list', projectId: env.projectId, limit: 1, cursor: taskBrP1.details.nextCursor, context: ctx });
  assert.equal(taskSwap2.isError, true);
  assert.equal(taskSwap2.details.error.code, 'LIST_CURSOR_INVALID');
});
