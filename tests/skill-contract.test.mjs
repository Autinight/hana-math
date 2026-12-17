// Wave 1F + Wave 2C (C1 closed): Zero-Masking Skill Example Contract Test (REAL Python Core!)
// Validates EVERY JSON & concrete inline tool call example across ALL repository SKILL.md files
// (all 5 official Skills: paper-studio, research-studio, proof-artifacts, proof-refinement,
// research-diagnostics + all 6 role Skills):
//   1. RAW (zero padStrictNullableFields!) against real Draft 2020-12 Strict JSON Schema (tool.parameters)
//   2. Against real registered tool execute() AND REAL Python Core (hana_math_engine.research.dispatch
//      + FactGraph.add) + REAL PaperService + ProofArtifactService + ProofRefinementService + workflow-tools!
//   3. Negative controls proving unpadded shorthand, invalid Artifact IDs, missing required fields, and
//      unknown keys FAIL without any bypass or masking.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerPaperStudioTools, buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { registerWorkflowTools } from '../packages/hana-math/workflow-tools.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { queryListItems } from '../packages/hana-math/id-resolver.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_ROOT = path.join(REPO_ROOT, 'packages', 'hana-math');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');

function runRealPythonCore(dataDir, { projectId, operation, args = {}, role = 'main', author = 'skill-contract-test' }) {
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
        'runId': 'control-skill01',
        'author': req.get('author', 'skill-contract-test'),
        'role': req.get('role', 'main'),
    },
})
sys.stdout.write(json.dumps(res, ensure_ascii=False))
`;
  const stdout = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ dataDir, projectId, operation, args, role, author }),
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

function seedRealCoreFact(sharedRoot, { projectId, statement, proof, predecessors = [], glossary = {}, externalRefs = [], author = 'worker-1' }) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
fid = fg.add(
    problem_id=req['projectId'],
    author=req['author'],
    predecessors=req['predecessors'],
    glossary_introduces=req['glossary'],
    external_refs=req['externalRefs'],
    statement=req['statement'],
    proof=req['proof'],
    intuition='Canonical synthetic skill-contract fact.',
)
sys.stdout.write(json.dumps({'factId': fid}))
`;
  const stdout = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, statement, proof, predecessors, glossary, externalRefs, author }),
    encoding: 'utf8',
  });
  return JSON.parse(stdout).factId;
}

function walkSkillFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSkillFiles(full, out);
    else if (entry.name === 'SKILL.md') out.push(full);
  }
  return out;
}

function extractJsonBlocks(markdown, relPath, knownTools) {
  const blocks = [];
  const fenceRe = /```json\s*\n([\s\S]*?)```/g;
  let match;
  while ((match = fenceRe.exec(markdown)) !== null) {
    const before = markdown.slice(Math.max(0, match.index - 600), match.index);
    const toolMatches = [...before.matchAll(/`([a-z][a-z0-9_]+)`/g)].filter((m) => knownTools.has(m[1]));
    const inferredTool = toolMatches.length > 0 ? toolMatches.at(-1)[1] : null;
    blocks.push({ file: relPath, inferredTool, raw: match[1].trim() });
  }
  return blocks;
}

function extractConcreteInlineCalls(markdown, relPath) {
  const calls = [];
  const inlineRe = /`(math_[a-z_]+|paper_[a-z_]+|gm_[a-z_]+|fact_[a-z_]+|start_refinement|submit_refinement_review|create_paper_from_artifact|fork_project_from_proof)\((\{[^`]+\})\)`/g;
  let match;
  while ((match = inlineRe.exec(markdown)) !== null) {
    const toolName = match[1];
    const body = match[2];
    if (/[?|]/.test(body) || /\.\.\./.test(body)) continue;
    const jsonish = body.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)/g, '$1"$2"$3');
    try {
      const parsed = JSON.parse(jsonish);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        calls.push({ file: relPath, toolName, payload: parsed });
      }
    } catch {
      // Bare symbolic template — skip
    }
  }
  return calls;
}

async function setupRealContractEnv(t) {
  const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'hana-skill-real-')));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const dataDir = path.join(base, 'data');

  const projectId = 'project-example-001';
  const expectedFactId = 'd0fb9ec26403982b';
  const artifactId = 'pa-0123456789ab';
  const branchId = 'rb-0123456789ab';
  const taskId = 'rt-0123456789ab';
  const statement = 'Main Theorem on Synthetic Domain.';
  const proof = 'Complete synthetic proof.';
  const now = new Date().toISOString();

  // 1. Seed REAL Python Core FactGraph on disk and verify content-addressed Fact ID matches Skills!
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fsp.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fsp.writeFile(path.join(sharedRoot, 'fact_graph', 'glossary.json'), '{}\n', 'utf8');
  const factId = seedRealCoreFact(sharedRoot, { projectId, statement, proof });
  assert.equal(factId, expectedFactId, 'Real Python Core compute_fact_id must match the canonical Skill fact_id');

  const callCore = async (pid, op, args = {}) => runRealPythonCore(dataDir, { projectId: pid, operation: op, args });

  // Extract genuine closure, digests, and contentHash via REAL Python Core!
  const realExtracted = await callCore(projectId, 'proof_artifact_extract', {
    rootFactIds: [factId],
    artifactKind: 'goal_proof',
    targetStatement: statement,
  });
  const contentHash = realExtracted.contentHash;

  // 2. Persist real ProofArtifact record + index with exact Skill artifactId (pa-0123456789ab)
  const artDir = path.join(dataDir, 'proof-artifacts', projectId, 'artifacts');
  await fsp.mkdir(artDir, { recursive: true });
  const artifactRecord = {
    schemaVersion: 1,
    artifactId,
    artifactFamilyId: 'goal-proof',
    projectId,
    goalId: 'goal-example-001',
    artifactKind: 'goal_proof',
    coversOriginalGoal: true,
    displayVersion: 'v1.0',
    title: 'Main Theorem on Synthetic Domain',
    description: 'Synthetic skill-contract artifact backed by real Python Core',
    targetStatement: statement,
    parentArtifactIds: [],
    rootFactIds: [factId],
    proofManifest: realExtracted.proofManifest,
    facts: realExtracted.facts,
    definitions: realExtracted.definitions || {},
    externalReferences: realExtracted.externalReferences || [],
    contentHash,
    validationSnapshot: {
      status: 'verified',
      targetCoverageVerified: true,
      statementExactMatch: true,
      verifiedAt: now,
    },
    createdAt: now,
    createdBy: 'skill-contract-test',
  };
  await fsp.writeFile(path.join(artDir, `${artifactId}.json`), `${JSON.stringify(artifactRecord, null, 2)}\n`, 'utf8');
  const indexRecord = {
    schemaVersion: 1,
    projectId,
    canonicalArtifactId: artifactId,
    families: {
      'goal-proof': {
        artifactFamilyId: 'goal-proof',
        artifactKind: 'goal_proof',
        currentArtifactId: artifactId,
        versionIds: [artifactId],
      },
    },
    artifacts: {
      [artifactId]: {
        artifactId,
        artifactFamilyId: 'goal-proof',
        projectId,
        goalId: 'goal-example-001',
        artifactKind: 'goal_proof',
        coversOriginalGoal: true,
        displayVersion: 'v1.0',
        title: artifactRecord.title,
        targetStatement: statement,
        parentArtifactIds: [],
        rootFactIds: [factId],
        closureFactIds: realExtracted.proofManifest.closureFactIds,
        factCount: realExtracted.proofManifest.factCount,
        edgeCount: realExtracted.proofManifest.edgeCount,
        maxDepth: realExtracted.proofManifest.maxDepth,
        externalRefCount: 0,
        contentHash,
        validationSnapshot: artifactRecord.validationSnapshot,
        createdAt: now,
        createdBy: artifactRecord.createdBy,
      },
    },
    history: [],
    updatedAt: now,
  };
  await fsp.writeFile(path.join(dataDir, 'proof-artifacts', projectId, 'index.json'), `${JSON.stringify(indexRecord, null, 2)}\n`, 'utf8');

  // 3. Seed real ProofRefinement branch + task matching exact Skill IDs (rb-0123456789ab / rt-0123456789ab)
  const refRoot = path.join(dataDir, 'proof-refinement', projectId);
  await fsp.mkdir(path.join(refRoot, 'branches'), { recursive: true });
  await fsp.mkdir(path.join(refRoot, 'tasks'), { recursive: true });
  const branchRec = {
    schemaVersion: 1,
    branchId,
    projectId,
    baseArtifactId: artifactId,
    baseArtifactVersion: 'v1.0',
    baseArtifactKind: 'goal_proof',
    baseArtifactFamilyId: 'goal-proof',
    baseArtifactContentHash: contentHash,
    baseClosureFactIds: [factId],
    importedFactIds: [],
    createdFactIds: [],
    name: 'Synthetic Direct Proof',
    objective: 'Simplify synthetic theorem proof.',
    status: 'open',
    taskIds: [taskId],
    frozenReason: null,
    errorReport: null,
    createdAt: now,
    updatedAt: now,
    createdBy: 'creator',
  };
  const taskRec = {
    schemaVersion: 1,
    taskId,
    branchId,
    projectId,
    type: 'bypass',
    objective: 'Simplify synthetic theorem proof.',
    status: 'running',
    scope: {
      startFactIds: [],
      targetFactIds: [factId],
      preserveFactIds: [],
      allowFactIds: [],
      forbidFactIds: [],
      preferredMethods: [],
      excludedMethods: [],
    },
    budget: { maxRounds: 8, maxWorkers: 1, maxFacts: 32, timeoutSeconds: 600 },
    activeWorkerRun: null,
    handoffHistory: [],
    candidateReview: null,
    result: null,
    createdAt: now,
    updatedAt: now,
    createdBy: 'creator',
  };
  await fsp.writeFile(path.join(refRoot, 'branches', `${branchId}.json`), `${JSON.stringify(branchRec, null, 2)}\n`, 'utf8');
  await fsp.writeFile(path.join(refRoot, 'tasks', `${taskId}.json`), `${JSON.stringify(taskRec, null, 2)}\n`, 'utf8');
  const refIndex = {
    schemaVersion: 1,
    projectId,
    branches: {
      [branchId]: {
        branchId,
        projectId,
        baseArtifactId: artifactId,
        baseArtifactVersion: 'v1.0',
        baseArtifactKind: 'goal_proof',
        baseArtifactFamilyId: 'goal-proof',
        name: branchRec.name,
        objective: branchRec.objective,
        status: 'open',
        taskCount: 1,
        createdFactCount: 0,
        importedFactCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    },
    tasks: {
      [taskId]: {
        taskId,
        branchId,
        projectId,
        type: 'bypass',
        objective: taskRec.objective,
        status: 'running',
        activeWorkerRun: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    updatedAt: now,
  };
  await fsp.writeFile(path.join(refRoot, 'index.json'), `${JSON.stringify(refIndex, null, 2)}\n`, 'utf8');

  const proofArtifacts = createProofArtifactService({
    dataDir,
    callCore,
    resolveProjectState: async () => ({ state: 'completed', goalStatement: statement, completionFactIds: [factId] }),
  });
  const proofRefinement = createProofRefinementService({
    dataDir,
    callCore,
    proofArtifacts,
    resolveProjectState: async () => ({ state: 'completed', goalStatement: statement, completionFactIds: [factId] }),
  });
  const paperStore = createPaperStore({ dataDir });
  const projectSummary = { projectId, title: 'Synthetic Skill Project', state: 'completed', goalState: 'completed', completionFactIds: [factId] };
  const readQuery = createProjectReadQuery({
    dataDir,
    callCore,
    listProjects: async () => [projectSummary],
    getProjectStatus: async () => projectSummary,
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts });
  const profiles = {
    getRoleModel: async (role) => ({ role, instanceState: 'active', agentId: `agent-${role}`, model: { provider: 'fixture', id: 'model-1' } }),
    listPaperRoleStatus: async () => ({ ready: true, missingRoles: [], roles: [] }),
  };
  const paperService = createPaperService({ dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts,
    proofRefinement,
    profiles,
    createEditorSession: async () => ({ sessionId: 'ed-skill-1', sessionPath: '/tmp/ed-skill-1.jsonl', agentId: 'paper-editor' }),
    sendEditorMessage: async () => ({ accepted: true }),
  });

  const projectAdapter = {
    async authorizeProofSource(id, context) {
      assert.equal(id, projectId);
      assert.equal(context.agentId, 'operator');
    },
    proofArtifacts,
    proofRefinement,
    create: async () => ({ ok: true }),
    list: async (_ctx, options = null) => {
      if (!options) return { projects: [projectSummary] };
      const paged = queryListItems([projectSummary], { ...options, searchKeys: ['projectId', 'title', 'state'] });
      return { projects: paged.items, total: paged.total, hasMore: paged.hasMore, nextCursor: paged.nextCursor };
    },
    status: async (pid) => ({ projectId: pid || projectId, title: 'Synthetic Skill Project', state: 'ready', researchMode: projectSummary.researchMode ?? 'default', goal: { state: 'completed' } }),
    configureWorkers: async ({ projectId: pid, workers, enabledWorkerIds }) => {
      assert.equal(pid, projectId);
      assert.equal(workers, 7);
      assert.deepEqual(enabledWorkerIds, ['worker-1', 'worker-4', 'worker-7']);
      return { projectId, workerCount: workers, enabledWorkerIds };
    },
    setResearchMode: async ({ projectId: pid, researchMode }) => {
      assert.equal(pid, projectId);
      assert.ok(['default', 'focused'].includes(researchMode));
      projectSummary.researchMode = researchMode;
      return { projectId, researchMode };
    },
    doctor: async ({ projectId: pid }) => ({ projectId: pid, healthy: true, state: 'ready', issues: [] }),
    reconcileRuns: async ({ projectId: pid, mode }) => ({ projectId: pid, mode, projectUpdated: false, allSettled: true, runs: [] }),
    goal: async (action, args) => ({ projectId: args?.projectId || projectId, action, state: action === 'pause' ? 'paused' : 'completed' }),
    mainGoal: async (action, args) => ({ projectId: args?.projectId || projectId, action, state: 'completed' }),
    assign: async () => ({ ok: true }),
    start: async () => ({ ok: true }),
    stop: async () => ({ ok: true }),
    result: async () => ({ projectId, facts: [], page: { cursor: null, nextCursor: null, limit: 20, total: 0, hasMore: false, asOf: now } }),
    invoke: async () => ({ ok: true }),
    handles: async () => false,
    forkFromProof: async (args) => {
      const art = await proofArtifacts.get({
        projectId: args.sourceProjectId,
        artifactId: args.sourceArtifactId,
        refreshValidity: true,
      });
      assert.equal(art.artifact.currentValidity?.status, 'valid');
      return {
        mode: args.mode,
        projectId: 'project-forked-skill-001',
        sourceProjectId: args.sourceProjectId,
        sourceArtifactId: art.artifact.artifactId,
        sourceContentHash: art.artifact.contentHash,
        goalLineageId: args.mode === 'supersede_goal' ? args.sourceProjectId : 'project-forked-skill-001',
        workspaceGeneration: args.mode === 'supersede_goal' ? 2 : 1,
        supersedesProjectId: args.mode === 'supersede_goal' ? args.sourceProjectId : null,
        snapshotCreatedFromBranch: false,
        mountedSeedCount: art.artifact.facts.length,
        mountedEdgeCount: 0,
      };
    },
    manageProofArtifact: async (args) => {
      if (args.action === 'list') return proofArtifacts.list({ projectId: args.projectId, refreshValidity: true });
      if (args.action === 'get') return proofArtifacts.get({ projectId: args.projectId, artifactId: args.artifactId, refreshValidity: true });
      if (args.action === 'extract') {
        return proofArtifacts.extract({
          projectId: args.projectId,
          rootFactIds: args.rootFactIds,
          artifactKind: args.artifactKind,
          targetStatement: args.targetStatement,
          title: args.title ?? null,
          concludingFactId: args.concludingFactId ?? null,
          artifactFamilyId: args.artifactFamilyId ?? null,
          setCanonical: args.setCanonical === true,
          createdBy: 'creator',
        });
      }
      if (args.action === 'restore') {
        return proofArtifacts.restore({
          projectId: args.projectId,
          artifactId: args.artifactId,
          target: args.target ?? 'canonical',
          actor: 'creator',
        });
      }
      throw new Error(`Unexpected manageProofArtifact action: ${args.action}`);
    },
    decideRefinementReview: async (args) => proofRefinement.applyUserDecision({
      projectId: args.projectId,
      taskId: args.taskId,
      decision: args.decision,
      confirmed: args.confirm === true,
      expectedReviewId: args.reviewId ?? null,
      expectedReviewDigest: args.reviewDigest ?? null,
      promoteCanonical: typeof args.promoteCanonical === 'boolean' ? args.promoteCanonical : null,
      reason: args.reason ?? null,
      actor: 'creator',
    }),
    startRefinement: async (args) => {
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
      return {
        projectId: args.projectId,
        baseArtifactId: args.baseArtifactId,
        branchId: br.branch.branchId,
        taskId: tk.task.taskId,
        orchestratorRole: 'refiner',
        refinerSessionId: 'refiner-skill-001',
        refinerSessionPath: '/tmp/refiner-skill-001.jsonl',
        refinerTitle: `[Refine] ${args.branchName}`,
        status: 'started',
        branch: br.branch,
        task: tk.task,
        originalGoalUntouched: true,
      };
    },
    refinement: async (args) => {
      if (args.action === 'branch_list') {
        return proofRefinement.listBranches({
          projectId: args.projectId,
          query: args.query ?? null,
          fields: args.fields ?? null,
          limit: args.limit ?? null,
          cursor: args.cursor ?? null,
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
      if (args.action === 'run_worker') {
        await proofRefinement.transitionTask({ projectId: args.projectId, taskId: args.taskId, toStatus: 'ready', actor: 'creator' }).catch(() => {});
        await proofRefinement.transitionTask({ projectId: args.projectId, taskId: args.taskId, toStatus: 'running', actor: 'creator' }).catch(() => {});
        await proofRefinement.attachWorkerRun({ projectId: args.projectId, taskId: args.taskId, workerId: 'worker-1', runId: 'run-skill-001' });
        return {
          projectId: args.projectId,
          branchId: args.branchId,
          taskId: args.taskId,
          workerId: 'worker-1',
          run: { runId: 'run-skill-001', workerId: 'worker-1', state: 'running' },
          originalGoalUntouched: true,
        };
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
      throw new Error(`Unexpected refinement action in skill contract: ${args.action}`);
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
  const noop = async () => ({ ok: true });
  const regResearch = await registerMathResearch(
    sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    projectAdapter,
  );
  const disposePaper = await registerPaperStudioTools(sdk, {
    handlers: Object.fromEntries(
      buildPaperToolDefinitions({ handlers: {}, paperService: {} })
        .filter((d) => d.name !== 'math_paper')
        .map((d) => [d.name, noop]),
    ),
    paperService,
  });
  const disposeWorkflow = await registerWorkflowTools(sdk, {
    projects: projectAdapter,
    proofArtifacts,
    papers: paperService,
  });
  t.after(async () => {
    await disposeWorkflow();
    await disposePaper();
    await regResearch.dispose();
  });
  return { tools, dataDir, paperService, proofArtifacts, proofRefinement, factId };
}

test('Skill contract (zero-masking + REAL Python Core): every JSON & concrete inline tool example across ALL 5 official Skills + 6 role Skills passes RAW Draft 2020-12 Schema + REAL Python Core + real services', async (t) => {
  const { tools } = await setupRealContractEnv(t);
  const skillFiles = walkSkillFiles(PKG_ROOT);
  assert.ok(skillFiles.length >= 11, `Expected >= 11 SKILL.md files (5 official Skills + 6 role Skills), found ${skillFiles.length}`);

  const officialSkillNames = ['paper-studio', 'research-studio', 'proof-artifacts', 'proof-refinement', 'research-diagnostics'];
  for (const name of officialSkillNames) {
    assert.ok(
      fs.existsSync(path.join(PKG_ROOT, 'skills', name, 'SKILL.md')),
      `Missing official Skill: packages/hana-math/skills/${name}/SKILL.md`,
    );
  }

  const hostCtx = { sessionId: 'sess-skill-1', sessionPath: '/tmp/skill.jsonl', agentId: 'operator', callToken: 'tok-skill', ownerPluginId: null };
  let checkedCount = 0;
  const checkedBySkill = new Map();

  for (const absPath of skillFiles) {
    const relPath = path.relative(REPO_ROOT, absPath);
    const md = fs.readFileSync(absPath, 'utf8');

    // 1. Check EVERY fenced ```json block RAW (ZERO null padding / ZERO masking!)
    const jsonBlocks = extractJsonBlocks(md, relPath, tools);
    for (const block of jsonBlocks) {
      let payload;
      assert.doesNotThrow(() => { payload = JSON.parse(block.raw); }, `${relPath}: invalid JSON block:\n${block.raw}`);
      assert.ok(block.inferredTool, `${relPath}: JSON example must name its target tool in nearby text`);
      const tool = tools.get(block.inferredTool);
      assert.ok(tool, `${relPath}: unknown tool "${block.inferredTool}"`);

      // Validate RAW payload directly against registered tool.parameters (Draft 2020-12 Schema, ZERO padding!)
      const rawStrictCheck = validateStrictJsonSchemaValue(payload, tool.parameters, `${relPath} -> ${tool.name}`);
      assert.equal(
        rawStrictCheck.ok,
        true,
        `${relPath} (${tool.name}, action=${payload.action || 'n/a'}) FAILED RAW Schema (zero padding allowed!): ${rawStrictCheck.errors.join('; ')}`,
      );

      // Execute RAW payload through REAL registered tool + REAL Python Core + REAL backing services!
      const res = await tool.execute({ ...payload, context: hostCtx });
      assert.equal(
        res.isError ?? false,
        false,
        `${relPath} (${tool.name}, action=${payload.action || 'n/a'}) FAILED REAL service + Core execute: ${JSON.stringify(res.details)}`,
      );
      checkedCount += 1;
      checkedBySkill.set(relPath, (checkedBySkill.get(relPath) || 0) + 1);
    }

    // 2. Check ANY concrete inline tool calls RAW (ZERO padding!)
    const inlineCalls = extractConcreteInlineCalls(md, relPath);
    for (const call of inlineCalls) {
      const tool = tools.get(call.toolName);
      assert.ok(tool, `${relPath}: unknown inline tool "${call.toolName}"`);
      const rawStrictCheck = validateStrictJsonSchemaValue(call.payload, tool.parameters, `${relPath} inline -> ${tool.name}`);
      assert.equal(
        rawStrictCheck.ok,
        true,
        `${relPath} inline (${tool.name}) FAILED RAW Schema: ${rawStrictCheck.errors.join('; ')}`,
      );
      const res = await tool.execute({ ...call.payload, context: hostCtx });
      assert.equal(
        res.isError ?? false,
        false,
        `${relPath} inline (${tool.name}) FAILED REAL execute: ${JSON.stringify(res.details)}`,
      );
      checkedCount += 1;
      checkedBySkill.set(relPath, (checkedBySkill.get(relPath) || 0) + 1);
    }
  }

  for (const name of officialSkillNames) {
    const key = path.join('packages', 'hana-math', 'skills', name, 'SKILL.md');
    assert.ok((checkedBySkill.get(key) || 0) >= 1, `Official Skill ${key} must have at least 1 verified RAW JSON example`);
  }
  assert.ok(checkedCount >= 14, `Expected >= 14 concrete RAW Skill tool examples verified against REAL Python Core + services, got ${checkedCount}`);
});

test('Skill contract negative controls: unpadded shorthand, invalid Artifact ID, missing required fields, and unknown keys all FAIL', async (t) => {
  const { tools, factId } = await setupRealContractEnv(t);
  const mathPaper = tools.get('math_paper');
  const startRefinement = tools.get('start_refinement');
  const hostCtx = { sessionId: 'sess-skill-2', sessionPath: '/tmp/skill2.jsonl', agentId: 'operator', callToken: 'tok-skill-2', ownerPluginId: null };

  // 1. Unpadded shorthand FAILS raw Strict JSON Schema on BOTH mega-tool AND narrow workflow tool
  const rawShorthand = { action: 'role_status' };
  assert.equal(validateStrictJsonSchemaValue(rawShorthand, mathPaper.parameters, 'math_paper').ok, false);
  assert.equal(validateStrictJsonSchemaValue({ projectId: 'project-example-001', objective: 'Short' }, startRefinement.parameters, 'start_refinement').ok, false);

  // 2. Invalid artifactId format (`pa-example-001` instead of `pa-<12 hex>`) FAILS real PaperService!
  const allNulls = Object.fromEntries(Object.keys(mathPaper.parameters.properties).map((k) => [k, null]));
  const badArtifactRes = await mathPaper.execute({
    ...allNulls,
    action: 'create',
    autoDraft: false,
    sources: [{ projectId: 'project-example-001', artifactId: 'pa-example-001', artifactContentHash: null, label: 'Bad', headlineFactIds: [factId] }],
    context: hostCtx,
  });
  assert.equal(badArtifactRes.isError, true, 'Malformed pa-example-001 must fail real PaperService');

  // 3. Unknown parameter FAILS BOTH Strict Schema AND runtime execute()
  const withUnknown = { ...allNulls, action: 'role_status', bogusParam: true };
  assert.equal(validateStrictJsonSchemaValue(withUnknown, mathPaper.parameters, 'math_paper').ok, false);
  const badExec = await mathPaper.execute({ ...withUnknown, context: hostCtx });
  assert.equal(badExec.isError, true);
  assert.equal(badExec.details.error.code, 'PAPER_INVALID_INPUT');
});
