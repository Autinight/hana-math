// Full-stack synthetic E2E integration test for Proof Refinement Phase 2:
// Real createProjectService + real createResearchService + real createResearchRuntime + real Python Core.
// Proves:
//   1. Blocker 1 fix: createProjectService initializes cleanly with sdk+createCore and runs extract/import/L4.
//   2. Blocker 2 fix: Scoped Worker fact_submit -> Verifier accept -> Core write -> canonical fact_get readback
//      -> verifiedFactIds settlement -> fact_accepted event -> branch.newFactIds recorded exactly once!
//   3. Major 1 fix: importProjectFacts while a refinement Worker is RUNNING immediately syncs into the live
//      Worker's refinementScope so the next round reads & cites the newly imported fact without restart!
//   4. Lifecycle isolation across paused & completed projects: zero original Goal wakeups, zero original GM
//      writes, byte-identical goal file, untouched Canonical Proof hash/closure across run/handoff/stop/abandon.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const APP = 'hana-math';
const PYTHON = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';
const runFile = promisify(execFile);

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function snapshotDir(dirPath) {
  const out = {};
  let entries = [];
  try { entries = await fs.readdir(dirPath); } catch (e) { if (e?.code === 'ENOENT') return out; throw e; }
  for (const name of entries.sort()) {
    const full = path.join(dirPath, name);
    const st = await fs.stat(full);
    if (st.isFile()) out[name] = { bytes: st.size, sha256: sha256(await fs.readFile(full)) };
  }
  return out;
}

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

async function createFullStackFixture(t, { onWorkerSend, onVerifierSend } = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-ref-e2e-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'package');
  const dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.cp(ENGINE_SRC, path.join(packageRoot, 'engine', 'src'), {
    recursive: true,
    filter: (src) => !src.includes('__pycache__') && !src.endsWith('.pyc'),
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

  const model = { provider: 'fixture', id: 'scripted' };
  const mainAgent = {
    id: 'saved-main', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'main' },
  };
  const refinerAgent = {
    id: 'saved-refiner', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'refiner' },
  };
  const workerAgent = {
    id: 'math-worker', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'worker' },
  };
  const verifierAgent = {
    id: 'math-verifier', state: 'active', deletedAt: null, ownerPluginId: APP, visibility: 'plugin_private',
    plugin: { ownerPluginId: APP, visibility: 'plugin_private', kind: 'role', roleId: 'verifier' },
  };
  const allAgents = [mainAgent, refinerAgent, workerAgent, verifierAgent];

  const creatorOrigin = { callToken: 'creator-call-token', sessionPath: path.join(dataDir, 'creator.jsonl') };
  const sessionMap = new Map();
  const creatorRow = {
    sessionId: 'creator-stable', path: creatorOrigin.sessionPath, sessionPath: creatorOrigin.sessionPath,
    agentId: 'ordinary-user-agent', namespace: 'home', visibility: 'public', ownerPluginId: null, lifecycle: 'active',
  };
  sessionMap.set(creatorRow.sessionId, creatorRow);
  sessionMap.set(creatorRow.path, creatorRow);

  const busSubs = new Map();
  const taskStore = new Map();
  const schedStore = new Map();
  const handlers = new Map();
  const completions = new Map();
  const toolSelections = new Map();
  const runtimeStates = new Map();
  const mainSessionSends = [];
  const refinerSessionSends = [];
  let seq = 0;
  let rtSeq = 0;

  function emitBus(event, sessionPath) {
    for (const [id, entry] of busSubs) {
      void id;
      if (entry.sessionPath && sessionPath && entry.sessionPath !== sessionPath) continue;
      entry.fn(event, sessionPath);
    }
  }

  let researchSvc;
  let projectSvc;

  const sdk = {
    dataDir,
    models: { async listAvailable() { return { ok: true, models: [model] }; } },
    agents: { async list() { return { agents: structuredClone(allAgents) }; } },
    capabilities: {
      async get() {
        return {
          ok: true,
          capabilities: [
            { capability: 'app/tools.expose-to-model', status: 'always', enforcement: 'hard' },
            { capability: 'app/session.thinking-level', status: 'always', enforcement: 'hard' },
          ],
        };
      },
    },
    tools: {
      async list() {
        return [
          'gm_add', 'gm_search', 'gm_recent', 'gm_get',
          'fact_submit', 'fact_search', 'fact_get', 'fact_revoke', 'fact_prune', 'fact_unprune', 'fact_graph_map', 'graph_neighbors',
          'fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search',
          'math_subgoal', 'math_subgoal_read', 'math_reference_read', 'math_explore', 'search_arxiv_theorems',
          'math_coverage_report', 'math_timed_assign', 'math_timed_subgoal', 'math_timed_memory', 'math_branch_context', 'math_branch_memory', 'branch_fact_submit', 'branch_fact_graph_map', 'branch_graph_neighbors',
          'math_assign', 'math_material_read', 'math_local_memory', 'math_worker_context', 'math_worker_handoff', 'math_verification_report',
          'math_project', 'math_project_main', 'math_goal', 'math_goal_main', 'math_proof_refinement', 'math_refiner', 'math_team_refinement', 'submit_refinement_review',
        ].map((name) => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
      },
    },
    runtime: {
      async start(input) {
        await runFile(PYTHON, input.args, { cwd: input.cwd, timeout: 20000, maxBuffer: 2 << 20 });
        const runtimeId = String(++rtSeq).padStart(8, '0');
        const info = { runtimeId, state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
        runtimeStates.set(runtimeId, info);
        return { ...info };
      },
      async get(id) { return { ...runtimeStates.get(id) }; },
      async watch() { throw new Error('exited fixture must not watch'); },
      async stop(id) { return { ...runtimeStates.get(id) }; },
    },
    sessions: {
      async create(opts) {
        const id = `sess-${++seq}`;
        const p = path.join(dataDir, `${id}.jsonl`);
        const row = {
          ...opts,
          sessionId: id,
          path: p,
          sessionPath: p,
          agentId: opts.agentId,
          cwd: opts.cwd,
          lifecycle: 'active',
          kind: opts.kind || 'math',
          namespace: opts.namespace || 'home',
          ownerPluginId: APP,
          visibility: opts.visibility || (opts.agentId === mainAgent.id || opts.agentId === refinerAgent.id ? 'public' : 'plugin_private'),
          modelId: model.id,
          modelProvider: model.provider,
          sessionRef: { sessionId: id, sessionPath: p },
        };
        sessionMap.set(id, row);
        sessionMap.set(p, row);
        return { ok: true, ...structuredClone(row) };
      },
      async get(q) {
        const row = sessionMap.get(q.sessionId) || sessionMap.get(q.sessionPath);
        if (!row || row.ownerPluginId !== APP) {
          throw Object.assign(new Error('own access cannot read external sessions'), { code: 'SESSION_ACCESS_DENIED' });
        }
        return { session: structuredClone(row) };
      },
      async list(q = {}) {
        const all = [...new Set(sessionMap.values())].filter((r) => r.ownerPluginId === APP && (!q.agentId || r.agentId === q.agentId));
        return { sessions: all.map((r) => structuredClone(r)) };
      },
      async context(q) {
        const row = sessionMap.get(q.sessionId);
        return { sessionId: q.sessionId, model: structuredClone(row?.model || model), isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
      },
      async setActiveTools(q) {
        const rec = { sessionId: q.sessionId, toolNames: [...q.toolNames], pendingToolNames: null, effective: 'current' };
        toolSelections.set(q.sessionId, rec);
        return structuredClone(rec);
      },
      async getToolSelection(q) {
        return structuredClone(toolSelections.get(q.sessionId) || { sessionId: q.sessionId, toolNames: [], pendingToolNames: null, effective: 'current' });
      },
      async update() { return { ok: true }; },
      async abort(q) { return { ok: true, aborted: true, sessionId: q.sessionId }; },
      async send(req) {
        const row = sessionMap.get(req.sessionId);
        if (row.agentId === mainAgent.id) {
          mainSessionSends.push(req);
          return { accepted: true, ok: true, sessionId: row.sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
        }
        if (row.agentId === refinerAgent.id) {
          refinerSessionSends.push(req);
          return { accepted: true, ok: true, sessionId: row.sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
        }
        setImmediate(async () => {
          const ctx = { sessionPath: row.path, callToken: `tok-${row.sessionId}` };
          emitBus({ type: 'agent_start', sessionId: row.sessionId }, row.path);
          try {
            if (row.agentId === workerAgent.id && onWorkerSend) {
              await onWorkerSend({ row, req, ctx, researchSvc, projectSvc });
            } else if (row.agentId === verifierAgent.id && onVerifierSend) {
              await onVerifierSend({ row, req, ctx, researchSvc, projectSvc });
            }
          } finally {
            const msg = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Completed round.' }] };
            emitBus({ type: 'turn_end', sessionId: row.sessionId, message: msg }, row.path);
            emitBus({ type: 'agent_end', sessionId: row.sessionId, messages: [msg] }, row.path);
          }
        });
        return { accepted: true, ok: true, sessionId: row.sessionId, sessionPath: row.path, sessionRef: row.sessionRef };
      },
    },
    bus: {
      async subscribe(fn, options = {}) {
        const id = Symbol();
        busSubs.set(id, { fn, sessionPath: options.sessionPath || null });
        const off = () => busSubs.delete(id);
        off.ready = Promise.resolve();
        return off;
      },
      async request(verb, input) {
        if (verb === 'session:get') {
          const row = sessionMap.get(input?.sessionId) || sessionMap.get(input?.sessionPath);
          return row ? { session: structuredClone(row) } : {};
        }
        if (verb === 'session:list') {
          return { sessions: [...new Set(sessionMap.values())].filter((r) => r.ownerPluginId === APP).map((r) => structuredClone(r)) };
        }
        if (verb === 'agent:list') return { agents: structuredClone(allAgents) };
        if (verb === 'session:context') {
          const row = sessionMap.get(input?.sessionId) || sessionMap.get(input?.sessionPath);
          return row ? { sessionId: row.sessionId, model, isStreaming: false, isCompacting: false } : {};
        }
        return {};
      },
    },
    tasks: {
      async registerHandler(key, handler) {
        handlers.set(key, handler);
        const dispose = Object.assign(() => handlers.delete(key), { ready: Promise.resolve() });
        return dispose;
      },
      async create(spec) {
        const id = `task-${++seq}`;
        const isApp = spec.scope === 'app';
        const isCreator = spec.callToken === creatorOrigin.callToken;
        const isRefinerToken = typeof spec.callToken === 'string' && spec.callToken.startsWith('refiner-e2e-token');
        const parentRow = isApp
          ? null
          : isCreator
            ? creatorRow
            : isRefinerToken
              ? [...sessionMap.values()].findLast((r) => r.agentId === refinerAgent.id) || creatorRow
              : [...sessionMap.values()].find((r) => r.agentId === mainAgent.id) || creatorRow;
        const rec = {
          ...spec,
          taskId: id,
          pluginId: APP,
          scope: spec.scope || 'session',
          delivery: spec.delivery || (isApp ? 'none' : 'next-step'),
          parentSessionId: isApp ? null : parentRow.sessionId,
          parentSessionPath: isApp ? null : parentRow.path,
          handlerKey: isApp ? (spec.handlerKey ?? null) : (spec.handlerKey ?? null),
          status: 'pending',
        };
        if (isApp) {
          delete rec.externalId;
          rec.metadata = { ...(spec.metadata || {}), ...(spec.externalId ? { externalId: spec.externalId } : {}) };
          rec.retryable = typeof spec.handlerKey === 'string' && Object.hasOwn(spec, 'input');
        }
        taskStore.set(id, rec);
        return structuredClone(rec);
      },
      async schedule(spec) {
        const id = `sched-${++seq}`;
        const rec = { ...structuredClone(spec), scheduleId: id, pluginId: APP, enabled: true, intervalMs: spec.intervalMs ?? null };
        schedStore.set(id, rec);
        return structuredClone(rec);
      },
      async getSchedule(id) { return structuredClone(schedStore.get(id) ?? null); },
      async unschedule(id) { schedStore.delete(id); return { ok: true }; },
      async get(id) { return taskStore.has(id) ? structuredClone(taskStore.get(id)) : null; },
      async list() { return { tasks: [...taskStore.values()].map((x) => structuredClone(x)) }; },
      async listSchedules() { return { schedules: [...schedStore.values()].map((x) => structuredClone(x)) }; },
      async complete(id, result) {
        const rec = taskStore.get(id);
        if (rec) {
          rec.status = 'completed';
          rec.result = result;
          if (rec.scope === 'session' && rec.metadata?.projectId) {
            completions.get(rec.metadata.projectId)?.resolve?.();
          }
        }
        return rec ? structuredClone(rec) : { taskId: id, status: 'completed' };
      },
      async fail(id, error) {
        const rec = taskStore.get(id);
        if (rec) {
          rec.status = 'failed';
          rec.error = String(error);
          if (rec.scope === 'session' && rec.metadata?.projectId) {
            completions.get(rec.metadata.projectId)?.resolve?.();
          }
        }
        return rec ? structuredClone(rec) : { taskId: id, status: 'failed' };
      },
      async cancel(id, reason) {
        const rec = taskStore.get(id);
        if (rec) { rec.status = 'canceled'; rec.reason = String(reason ?? ''); }
        return rec ? structuredClone(rec) : { taskId: id, status: 'canceled' };
      },
      async getDelivery() { return { state: 'published', delivered: false }; },
    },
  };

  const contexts = createContextService(sdk);
  const profiles = {
    async getRoleModel(role) {
      const a = role === 'main' ? mainAgent : role === 'refiner' ? refinerAgent : role === 'worker' ? workerAgent : verifierAgent;
      return { role, source: 'saved-role', instanceState: 'active', agentId: a.id, model };
    },
    async ensureRefinerProfile() {
      return { role: 'refiner', source: 'saved-role', instanceState: 'active', agentId: refinerAgent.id, model };
    },
    async getRoleToolStatus(role) {
      const a = role === 'main' ? mainAgent : role === 'refiner' ? refinerAgent : role === 'worker' ? workerAgent : verifierAgent;
      return { role, agentId: a.id, resolvedMode: 'full', appEnabled: true, disabledTools: [] };
    },
    async setRoleToolMode() { return { saved: true }; },
    async listRoleModels() { return []; },
  };
  const createCore = (options = {}) => createResearchRuntime(sdk, {
    packageRoot,
    platform: 'darwin',
    arch: 'arm64',
    timeoutMs: 20000,
    cleanupTimeoutMs: 2000,
    ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
  });

  const sessions = createResearchSessions(sdk);
  researchSvc = await createResearchService(sdk, {
    contexts,
    profiles,
    sessions,
    createCore,
    literature: { async search() { return { results: [] }; } },
  });
  projectSvc = await createProjectService(sdk, { pool: null,
    contexts,
    profiles,
    research: researchSvc,
    createCore,
    literature: { async search() { return { results: [] }; } },
  });

  t.after(async () => {
    await projectSvc.dispose();
    await researchSvc.dispose();
  });

  async function createReadyProject({ problem, state = 'paused', completionFactsFn = null, specs = [] }) {
    const queued = await projectSvc.create({
      problem,
      startGoal: false,
      workerPolicy: { maxRounds: 4, roundTimeoutSeconds: 60, roundDelaySeconds: 0, maxConsecutiveFailures: 2 },
    }, creatorOrigin);
    const setupSched = [...schedStore.values()].find((s) => s.handlerKey === 'math-project-setup' && s.payload?.projectId === queued.projectId);
    assert.ok(setupSched, 'setup schedule created');
    let resolveDone;
    const donePromise = new Promise((r) => { resolveDone = r; });
    completions.set(queued.projectId, { resolve: resolveDone });
    await handlers.get('math-project-setup').run({ kind: 'schedule', scheduleId: setupSched.scheduleId, input: setupSched.payload });
    await donePromise;
    const status = await projectSvc.status(queued.projectId, creatorOrigin);
    assert.equal(status.state, 'ready', JSON.stringify(status));

    const sharedRoot = path.join(dataDir, 'context', 'projects', queued.projectId, 'shared');
    const ids = seedFacts(sharedRoot, queued.projectId, specs);

    // Seed original project Global Memory through real Core
    const core = createCore();
    try {
      await core.call(
        { projectId: queued.projectId, runId: 'control-seed-gm', role: 'main', author: 'saved-main' },
        'gm_add',
        { kind: 'direction', claim: 'Original project GM note before refinement.' },
      );
    } finally {
      await core.dispose();
    }

    // Write explicit original Goal record on disk ('paused' or 'completed')
    const goalPath = path.join(dataDir, 'research', 'main-controls', `${queued.projectId}.json`);
    await fs.mkdir(path.dirname(goalPath), { recursive: true });
    const completionFactIds = completionFactsFn ? completionFactsFn(ids) : [];
    const goalObj = {
      schemaVersion: 1,
      projectId: queued.projectId,
      goalId: `goal-${queued.projectId.slice(-8)}`,
      state,
      generation: 2,
      ...(state === 'completed' ? { completion: { factIds: completionFactIds, at: 1700000000000 } } : {}),
    };
    await fs.writeFile(goalPath, JSON.stringify(goalObj, null, 2), 'utf8');
    return { projectId: queued.projectId, ids, goalPath, status };
  }

  async function launchScheduledWorkerRun(runId) {
    const sched = [...schedStore.values()].find((s) => s.handlerKey === 'math-research-once' && s.payload?.runId === runId);
    assert.ok(sched, `worker schedule exists for ${runId}`);
    return await handlers.get('math-research-once').run({ kind: 'schedule', scheduleId: sched.scheduleId, input: sched.payload });
  }

  return {
    dataDir, sdk, handlers, schedStore, researchSvc, projectSvc, creatorOrigin,
    mainSessionSends, refinerSessionSends, toolSelections, createReadyProject, launchScheduledWorkerRun, createCore,
  };
}

test('coverage: registered verifier report delivers a review without confirmation, reintroducing old dependencies or switching proofs', { timeout: 30000 }, async t => {
  const tools = new Map();
  const delivered = Promise.withResolvers();
  const target = 'For every real x, S(x) is nonnegative.';
  const stronger = 'For real x, x² is nonnegative and vanishes exactly at zero.';
  const f = await createFullStackFixture(t, {
    async onVerifierSend({ ctx, row }) {
      try {
        const read = async path => {
          const result = await tools.get('math_material_read').execute({ context: ctx, path });
          assert.equal(result.isError, false, JSON.stringify(result.details.error));
          return result.details.content;
        };
        assert.equal(await read('STATEMENT.md'), target);
        assert.equal(await read('PROOF.md'), stronger);
        const index = JSON.parse(await read('DEFINITIONS.json'));
        assert.ok(index.base.facts.some(item => item.factId === ids.definition && item.statement.includes('S(x) = x²')));
        assert.deepEqual(index.candidate.facts.map(item => item.factId), [ids.newRoot]);
        const report = await tools.get('math_coverage_report').execute({ context: ctx, verdict: 'correct', repair_hints: '',
          verification_report: { summary: 'Substitute S(x) = x² and retain the bound for every real x.', critical_errors: [], gaps: [] } });
        assert.equal(report.details.written, true, JSON.stringify(report.details.error));
      } catch (error) { delivered.reject(error); }
    },
  });
  f.sdk.tools.register = async spec => { tools.set(spec.name, spec); return () => tools.delete(spec.name); };
  const registration = await registerMathResearch(f.sdk, f.researchSvc, f.projectSvc);
  t.after(() => registration.dispose());
  const { projectId, ids } = await f.createReadyProject({
    problem: 'Prove the bound for S.', state: 'completed', completionFactsFn: facts => [facts.root],
    specs: [{ key: 'definition', statement: 'Define S(x) = x² for real x.' },
      { key: 'root', statement: target, preds: ['definition'] }, { key: 'newRoot', statement: stronger }],
  });
  const { artifact } = await f.projectSvc.proofArtifacts.extract({ projectId, rootFactIds: [ids.root],
    artifactKind: 'goal_proof', targetStatement: target, setCanonical: true });
  const start = await f.projectSvc.startRefinement({ projectId, baseArtifactId: artifact.artifactId,
    branchName: 'Self-contained bound', objective: 'Eliminate the auxiliary notation.', taskType: 'bypass',
    constraints: { targetFactIds: [ids.root], forbidFactIds: [ids.definition] } }, f.creatorOrigin);
  const scope = { projectId, branchId: start.branch.branchId, taskId: start.task.taskId };
  await f.projectSvc.proofRefinement.recordBranchFact({ ...scope, factId: ids.newRoot });
  for (const method of ['complete', 'fail']) {
    const settle = f.sdk.tasks[method];
    f.sdk.tasks[method] = async (...args) => {
      const receipt = await settle(...args);
      if (receipt.metadata?.role === 'goal-coverage') delivered.resolve(receipt);
      return receipt;
    };
  }
  const result = await f.projectSvc.refinement({ ...scope, action: 'prepare_review', factIds: [ids.newRoot] },
    { callToken: 'refiner-e2e-token', sessionId: start.refinerSessionId, sessionPath: start.refinerSessionPath });
  assert.equal(result.status, 'verifying_coverage');
  const receipt = await delivered.promise;
  assert.equal(receipt.taskId, result.coverageTaskId);
  assert.equal(receipt.status, 'completed', receipt.error);
  assert.equal(receipt.result.status, 'review_ready');
  assert.equal(receipt.result.requiresUserApproval, false);
  assert.equal((await f.projectSvc.proofArtifacts.list({ projectId })).canonicalArtifactId, artifact.artifactId);
});

test('Phase 2 E2E (Blocker 1 + Blocker 2 + Major 1): real ProjectService + ResearchService + Python Core full refinement flow & live scope sync', async (t) => {
  let workerRound = 0;
  let capturedProjectId = null;
  let capturedBranchId = null;
  let capturedRefinerCtx = null;
  let capturedIds = null;
  let submittedFactId = null;
  const statement = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.';
  const proof = 'First step.\n\n## Second step\nLast step.';
  const intuition = 'A geometric illustration is not evidence.';
  const report = 'Proved direct bypass theorem using base + live-imported ext1.\n' + 'x'.repeat(1300)
    + '\n  Only under condition $H$. {{factId}}  ';
  let round1OutOfScopeError = null;
  let round2ImportedFactId = null;
  let liveImportDone = false;
  let capturedWorkerTools = null;

  const f = await createFullStackFixture(t, {
    async onWorkerSend({ row, ctx, researchSvc, projectSvc }) {
      workerRound += 1;
      if (workerRound === 1) {
        capturedWorkerTools = f.toolSelections.get(row.sessionId)?.toolNames || [];
        assert.ok(capturedWorkerTools.includes('math_material_read') && !capturedWorkerTools.includes('read'));
        for (const path of ['TASK.md', 'PATHS.json', `facts/${capturedIds.ext1}.md`]) {
          await assert.rejects(researchSvc.invoke('math_material_read', { path }, ctx), { code: 'ROLE_DENIED' });
        }
        // Round 1: Verify ext1 is blocked BEFORE import, then trigger LIVE import while Worker is still running!
        try {
          await researchSvc.invoke('fact_get', { fact_id: capturedIds.ext1 }, ctx);
          assert.fail('Round 1 must reject unimported ext1');
        } catch (err) {
          round1OutOfScopeError = err?.coreError?.code || err?.code;
        }
        // Trigger live importProjectFacts as bound Refiner WITHOUT restarting the Worker!
        const imp = await projectSvc.refinement({
          action: 'import_facts',
          projectId: capturedProjectId,
          branchId: capturedBranchId,
          factIds: [capturedIds.ext1],
          reason: 'Live mid-run import of external geometric lemma',
        }, capturedRefinerCtx);
        assert.ok(imp.importedClosureFactIds.includes(capturedIds.ext0));
        assert.ok(imp.importedClosureFactIds.includes(capturedIds.ext1));
        liveImportDone = true;
        // End round 1 cleanly without submission so round 2 runs on the SAME Worker session
        return;
      }

      if (workerRound === 2) {
        // Round 2 (SAME running Worker, NO restart!): ext1 MUST now be readable AND citable in fact_submit!
        const fetchedExt = await researchSvc.invoke('fact_get', { fact_id: capturedIds.ext1 }, ctx);
        round2ImportedFactId = fetchedExt.fact_id;

        // Also confirm forbidden heavy lemma is STILL blocked
        await assert.rejects(
          () => researchSvc.invoke('branch_fact_submit', {
            statement: 'Forbidden bypass attempt.',
            proof: 'Cites forbidden heavy lemma.',
            predecessors: [capturedIds.heavy],
          }, ctx),
          (err) => err?.coreError?.code === 'predecessor_forbidden_in_refinement',
        );

        // Submit clean bypass theorem citing [base, ext1] -> goes to Verifier -> Core write -> canonical readback!
        const pending = await researchSvc.invoke('branch_fact_submit', {
          statement, proof, intuition,
          predecessors: [capturedIds.base, capturedIds.ext1],
        }, ctx);
        assert.equal(pending.pending, true);
        return;
      }

      if (workerRound === 3) {
        // Round 3: Worker receives accepted feedback, reads its OWN newly accepted fact, and calls handoff!
        const status = await researchSvc.projectWorkerStatus(capturedProjectId, capturedRunId);
        assert.equal(status.verifiedFactIds.length, 1, 'Blocker 2: Worker must settle with verifiedFactIds=[newFactId]');
        submittedFactId = status.verifiedFactIds[0];

        // Worker can immediately read back its newly accepted branch fact too!
        const selfRead = await researchSvc.invoke('fact_get', { fact_id: submittedFactId }, ctx);
        assert.equal(selfRead.fact_id, submittedFactId);

        // Finish cleanly via math_worker_handoff
        const handoff = await researchSvc.invoke('math_worker_handoff', {
          status: 'completed',
          summary: report,
          fact_ids: [submittedFactId],
        }, ctx);
        assert.equal(handoff.ok, true);
      }
    },
    async onVerifierSend({ ctx, researchSvc }) {
      const read = id => researchSvc.invoke('math_material_read', { path: `facts/${id}.md` }, ctx);
      assert.ok((await read(capturedIds.ext1)).content.includes(capturedIds.ext1));
      await assert.rejects(read(capturedIds.heavy), { code: 'ROLE_DENIED' });
      await researchSvc.invoke('math_verification_report', {
        verdict: 'correct',
        verification_report: {
          summary: 'Direct bypass proof is complete and mathematically valid.',
          critical_errors: [],
          gaps: [],
        },
        repair_hints: '',
      }, ctx);
    },
  });

  const { projectId, ids, goalPath, status: readyStatus } = await f.createReadyProject({
    problem: '# Synthetic E2E Rigidity\nProve Target Theorem cleanly without heavy spectral lemma.',
    state: 'paused',
    specs: [
      { key: 'base', statement: 'Base Geometric Axiom.' },
      { key: 'heavy', preds: ['base'], statement: 'Heavy Spectral Lemma to bypass.' },
      { key: 'root', preds: ['heavy'], statement: 'Target Theorem (via Heavy Spectral Lemma).' },
      { key: 'ext0', statement: 'External Geometric Foundation X0.' },
      { key: 'ext1', preds: ['ext0'], statement: 'External Geometric Helper X1.' },
    ],
  });
  capturedProjectId = projectId;
  capturedIds = ids;

  // Verify bound Main's active tool selection includes fact_prune/fact_unprune and does NOT include math_proof_refinement!
  assert.ok(
    Array.isArray(readyStatus.main?.toolSelection?.resolved)
    && readyStatus.main.toolSelection.resolved.includes('fact_prune')
    && readyStatus.main.toolSelection.resolved.includes('fact_unprune')
    && !readyStatus.main.toolSelection.resolved.includes('math_proof_refinement'),
    'Bound Main active tool selection must include fact_prune/fact_unprune and exclude math_proof_refinement',
  );

  const gmDir = path.join(f.dataDir, 'context', 'projects', projectId, 'shared', 'global_memory');
  const gmDiskBefore = await snapshotDir(gmDir);
  const goalShaBefore = sha256(await fs.readFile(goalPath));
  const sendsBefore = f.mainSessionSends.length;

  // 1. Extract independent_result and promote to Canonical on paused project (v2.2)
  const extracted = await f.projectSvc.proofArtifacts.extract({
    projectId,
    rootFactIds: [ids.root],
    artifactKind: 'independent_result',
    targetStatement: 'Target Theorem (via Heavy Spectral Lemma).',
    title: 'Target Closure v1.0',
    setCanonical: true,
  });
  const canonicalHashBefore = extracted.artifact.contentHash;
  const canonicalClosureBefore = [...extracted.artifact.proofManifest.closureFactIds];

  // 2. Creator summons dedicated Refiner via startRefinement (external assistant direct task_create/run_worker is blocked, branch_create is removed!)
  await assert.rejects(
    () => f.projectSvc.refinement({
      action: 'task_create',
      projectId,
      branchId: 'rb-missing',
      type: 'bypass',
      objective: 'Should fail for external assistant',
    }, f.creatorOrigin),
    { code: 'REFINEMENT_ORCHESTRATOR_ONLY' },
  );
  await assert.rejects(
    () => f.projectSvc.refinement({
      action: 'branch_create',
      projectId,
      baseArtifactId: extracted.artifact.artifactId,
      name: 'Removed External Branch',
      objective: 'Removed action',
    }, f.creatorOrigin),
    { code: 'INVALID_INPUT' },
  );
  const started = await f.projectSvc.startRefinement({
    projectId,
    baseArtifactId: extracted.artifact.artifactId,
    branchName: 'Direct Geometry',
    objective: 'Bypass Heavy Spectral Lemma.',
    taskType: 'bypass',
    constraints: {
      startFactIds: [ids.base],
      targetFactIds: [ids.root],
      forbidFactIds: [ids.heavy],
      preferredMethods: ['pure-geometry'],
      excludedMethods: ['spectral-theory'],
    },
    taskBudget: { maxRounds: 4, maxWorkers: 2, maxFacts: 7, timeoutSeconds: 180 },
  }, f.creatorOrigin);
  const { branch, task } = started;
  capturedBranchId = branch.branchId;
  const refinerCtx = {
    callToken: 'refiner-e2e-token',
    sessionId: started.refinerSessionId,
    sessionPath: started.refinerSessionPath,
  };
  capturedRefinerCtx = refinerCtx;
  assert.equal(f.refinerSessionSends.length, 1, 'Refiner must receive kickoff turn');

  // Verify L4 original-project search works through real ProjectService sdk+createCore (Blocker 1!)
  const l4 = await f.projectSvc.refinement({
    action: 'context_layer',
    projectId,
    branchId: branch.branchId,
    layer: 'L4',
    query: 'External Geometric Helper',
    searchKind: 'facts',
  }, refinerCtx);
  assert.ok(l4.results.some((r) => (r.fact_id || r.factId) === ids.ext1 && r.inBranchScope === false));

  // Verify non-null constraints & taskBudget round-trip faithfully!
  assert.deepEqual(task.scope.preferredMethods, ['pure-geometry']);
  assert.deepEqual(task.scope.excludedMethods, ['spectral-theory']);
  assert.deepEqual(task.budget, { maxRounds: 4, maxWorkers: 2, maxFacts: 7, timeoutSeconds: 180 });

  // Verify Prefer ∩ Avoid conflict is rejected cleanly (called by Refiner)
  await assert.rejects(
    () => f.projectSvc.refinement({
      action: 'task_create',
      projectId,
      branchId: branch.branchId,
      type: 'bypass',
      objective: 'Conflicting methods',
      constraints: { preferMethods: ['pure-geometry'], avoidMethods: ['pure-geometry'] },
    }, refinerCtx),
    { code: 'REFINEMENT_SCOPE_METHOD_CONFLICT' },
  );

  // Add branch-private memory as Refiner (must NEVER enter original GM)
  await f.projectSvc.refinement({
    action: 'branch_memory_add',
    projectId,
    branchId: branch.branchId,
    kind: 'insight',
    claim: 'PRIVATE_BRANCH_NOTE_E2E',
  }, refinerCtx);

  const mainTaskPath = path.join(f.dataDir, 'context', 'projects', projectId, 'workers', 'worker-1', 'TASK.md');
  const mainTask = await fs.readFile(mainTaskPath, 'utf8');
  // 3. Launch REAL scoped Worker via ProjectService.refinement({ action: 'run_worker' }) as bound Refiner
  const launched = await f.projectSvc.refinement({
    action: 'run_worker',
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    workerTask: 'Prove Target Theorem without Heavy Spectral Lemma.',
  }, refinerCtx);
  const capturedRunId = launched.run.runId;
  assert.equal(launched.originalGoalUntouched, true);

  // The run owns its L0/L1 brief. The reusable Main slot still owns its original assignment.
  assert.equal(await fs.readFile(mainTaskPath, 'utf8'), mainTask);
  const { workerTask: workerTaskMd } = JSON.parse(await fs.readFile(
    path.join(f.dataDir, 'research', 'runs', capturedRunId, 'input.json'), 'utf8'));
  assert.doesNotMatch(workerTaskMd, /undefined/);
  assert.match(workerTaskMd, /bypass · Bypass Heavy Spectral Lemma\./);
  assert.doesNotMatch(workerTaskMd, /Heavy Spectral Lemma to bypass\./);
  assert.ok(workerTaskMd.includes(ids.heavy));
  assert.match(workerTaskMd, /Preferred methods: pure-geometry/);
  assert.match(workerTaskMd, /Excluded methods: spectral-theory/);
  assert.match(workerTaskMd, /Target Theorem \(via Heavy Spectral Lemma\)\./);

  // Execute the scheduled Worker run to completion (Rounds 1 -> live import -> Round 2 verify/readback -> Round 3 handoff!)
  await f.launchScheduledWorkerRun(capturedRunId);

  // Wait for worker run to settle AND setImmediate worker event observers (fact_accepted / worker_handoff) to flush
  for (let i = 0; i < 80; i += 1) {
    const runNow = await f.researchSvc.projectWorkerStatus(projectId, capturedRunId);
    const bNow = await f.projectSvc.refinement({ action: 'branch_get', projectId, branchId: branch.branchId }, f.creatorOrigin);
    const tNow = await f.projectSvc.refinement({ action: 'task_get', projectId, taskId: task.taskId }, f.creatorOrigin);
    if (runNow.state === 'finished' && bNow.branch.newFactIds.length > 0 && tNow.task.lastWorkerHandoff) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  // === ASSERT ALL FIXES ===
  // Narrowed refinement Worker tools: zero GM and zero subgoal tools exposed to Worker!
  assert.ok(Array.isArray(capturedWorkerTools) && capturedWorkerTools.includes('branch_fact_submit'));
  for (const stripped of ['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'math_subgoal_read']) {
    assert.equal(capturedWorkerTools.includes(stripped), false, `Refinement worker must not receive ${stripped}`);
  }
  // Refiner received automatic wakeup after worker handoff/exit (while Main received ZERO wakeups)
  assert.ok(
    f.refinerSessionSends.some((s) => s.text?.startsWith('Refinement handoff · branch ') && s.text.endsWith(report)),
    'Refiner session must be woken automatically on worker handoff',
  );
  // Major 1: Round 1 blocked ext1 -> live import synced -> Round 2 read & cited ext1 on SAME Worker!
  assert.equal(round1OutOfScopeError, 'fact_out_of_refinement_scope');
  assert.equal(liveImportDone, true);
  assert.equal(round2ImportedFactId, ids.ext1);

  // Blocker 2: Worker settled cleanly, verifiedFactIds matches Core & branch.newFactIds recorded EXACTLY ONCE!
  const finalRun = await f.researchSvc.projectWorkerStatus(projectId, capturedRunId);
  assert.equal(finalRun.state, 'finished', JSON.stringify(finalRun));
  assert.equal(finalRun.verifiedFactIds.length, 1);
  assert.equal(finalRun.verifiedFactIds[0], submittedFactId);

  const branchFinal = await f.projectSvc.refinement({ action: 'branch_get', projectId, branchId: branch.branchId }, f.creatorOrigin);
  assert.deepEqual(branchFinal.branch.newFactIds, [submittedFactId], 'newFactIds must record accepted fact exactly once');
  const [recorded] = branchFinal.branch.newFactRecords;
  assert.equal(recorded.statement, statement);
  assert.equal(recorded.proof, proof);
  assert.equal(recorded.intuition, intuition);

  const taskFinal = await f.projectSvc.refinement({ action: 'task_get', projectId, taskId: task.taskId }, f.creatorOrigin);
  assert.equal(taskFinal.task.lastWorkerHandoff?.status, 'completed');
  assert.deepEqual(taskFinal.task.lastWorkerHandoff?.factIds, [submittedFactId]);
  assert.equal(taskFinal.task.metrics.newFactsAdded, 1);
  assert.equal(taskFinal.task.metrics.importedFactsCount, 2, 'importedFactsCount must track both ext0 and ext1');

  // Lifecycle isolation assertions:
  // (a) Original Goal file SHA-256 unchanged, zero wakeups sent to Main session
  assert.equal(sha256(await fs.readFile(goalPath)), goalShaBefore);
  assert.equal(f.mainSessionSends.length, sendsBefore);

  // (b) Original project shared/global_memory/ directory is 100% PHYSICALLY UNTOUCHED (zero bytes written!)
  //     while verification audit is durably stored in shared/refinement_audit/<branchId>/global_memory/verification.jsonl
  const gmDiskAfter = await snapshotDir(gmDir);
  assert.deepEqual(gmDiskAfter, gmDiskBefore, 'Original project shared/global_memory/ must receive zero writes during refinement');
  const branchAuditPath = path.join(f.dataDir, 'context', 'projects', projectId, 'shared', 'refinement_audit', branch.branchId, 'global_memory', 'verification.jsonl');
  const branchAuditText = await fs.readFile(branchAuditPath, 'utf8');
  assert.match(branchAuditText, new RegExp(submittedFactId));

  const coreCheck = f.createCore();
  try {
    const gmLeak = await coreCheck.call(
      { projectId, runId: 'control-check-gm', role: 'main', author: 'saved-main' },
      'gm_search',
      { query: 'PRIVATE_BRANCH_NOTE_E2E' },
    );
    const byKind = gmLeak.results_by_kind || gmLeak.results || {};
    const totalHits = Object.values(byKind).reduce((n, v) => n + (Array.isArray(v?.results) ? v.results.length : Array.isArray(v) ? v.length : 0), 0);
    assert.equal(totalHits, 0);
  } finally {
    await coreCheck.dispose();
  }

  // (c) Original Canonical Proof closure & contentHash untouched
  const canonicalAfter = await f.projectSvc.proofArtifacts.get({ projectId, artifactId: extracted.artifact.artifactId });
  assert.equal(canonicalAfter.artifact.contentHash, canonicalHashBefore);
  assert.deepEqual(canonicalAfter.artifact.proofManifest.closureFactIds, canonicalClosureBefore);
  assert.equal(canonicalAfter.artifact.proofManifest.closureFactIds.includes(submittedFactId), false);
});

test('Phase 2 E2E: completed project refinement stop_worker & abandon leave original Goal & Canonical Proof untouched', async (t) => {
  let workerEntered = null;
  let releaseWorker = null;
  const enteredPromise = new Promise((r) => { workerEntered = r; });
  const gatePromise = new Promise((r) => { releaseWorker = r; });

  const f = await createFullStackFixture(t, {
    async onWorkerSend() {
      workerEntered();
      await gatePromise;
    },
  });

  const { projectId, ids, goalPath } = await f.createReadyProject({
    problem: '# Completed Theorem\nProve Completed Main Theorem.',
    state: 'completed',
    completionFactsFn: (m) => [m.root],
    specs: [
      { key: 'base', statement: 'Completed Base Axiom.' },
      { key: 'root', preds: ['base'], statement: 'Completed Main Theorem.' },
    ],
  });

  const goalShaBefore = sha256(await fs.readFile(goalPath));
  const sendsBefore = f.mainSessionSends.length;

  const extracted = await f.projectSvc.proofArtifacts.extract({
    projectId,
    rootFactIds: [ids.root],
    artifactKind: 'goal_proof',
    targetStatement: 'Completed Main Theorem.',
    title: 'Completed Canonical v1.0',
    setCanonical: true,
  });
  assert.equal(extracted.artifact.coversOriginalGoal, true);
  assert.equal(extracted.artifact.isCanonical, true);
  assert.equal(extracted.permissions.canRefineGoalProof, true);

  const started2 = await f.projectSvc.startRefinement({
    projectId,
    baseArtifactId: extracted.artifact.artifactId,
    branchName: 'Abandonable Attempt',
    objective: 'Try alternate proof and stop/abandon cleanly.',
    taskType: 'rebuild',
  }, f.creatorOrigin);
  const { branch, task } = started2;
  const refinerCtx2 = {
    callToken: 'refiner-e2e-token-2',
    sessionId: started2.refinerSessionId,
    sessionPath: started2.refinerSessionPath,
  };

  const launched = await f.projectSvc.refinement({
    action: 'run_worker',
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    workerTask: 'Explore alternate derivation.',
  }, refinerCtx2);

  const runPromise = f.launchScheduledWorkerRun(launched.run.runId);
  await enteredPromise;

  const stopRes = await f.projectSvc.refinement({
    action: 'stop_worker',
    projectId,
    taskId: task.taskId,
    force: true,
  }, f.creatorOrigin);
  releaseWorker();
  await runPromise;

  assert.equal(stopRes.originalGoalUntouched, true);
  const decision = { projectId, taskId: task.taskId, decision: 'abandon', reason: 'Alternate route not shorter' };
  await assert.rejects(f.projectSvc.refinement({
    action: 'task_transition', taskId: task.taskId, toStatus: 'abandoned',
  }, refinerCtx2), { code: 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED' });
  await assert.rejects(f.projectSvc.decideRefinementReview(decision, f.creatorOrigin),
    { code: 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED' });
  const abandoned = await f.projectSvc.decideRefinementReview({ ...decision, confirm: true }, f.creatorOrigin);
  assert.equal(abandoned.task.status, 'abandoned');
  assert.equal(abandoned.branchStatus, 'abandoned');

  // Original completed Goal file & Canonical Proof are byte-identical and never woken!
  assert.equal(sha256(await fs.readFile(goalPath)), goalShaBefore);
  assert.equal(f.mainSessionSends.length, sendsBefore);
  const canonicalAfter = await f.projectSvc.proofArtifacts.get({ projectId, artifactId: extracted.artifact.artifactId });
  assert.equal(canonicalAfter.artifact.contentHash, extracted.artifact.contentHash);
  assert.equal(canonicalAfter.artifact.isCanonical, true);
});
