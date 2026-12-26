// Full-stack synthetic E2E integration test for Proof Refinement Phase 2:
// Real createProjectService + real createResearchService + real createResearchRuntime + real Python Core.
// Proves:
//   1. Blocker 1 fix: createProjectService initializes cleanly with sdk+createCore and runs extract/import/L4.
//   2. Blocker 2 fix: Scoped Worker fact_submit -> Verifier accept -> Core write -> canonical fact_get readback
//      -> verifiedFactIds settlement -> fact_accepted event -> branch.newFactIds recorded exactly once!
//   3. Major 1 fix: importProjectFacts while a refinement Worker is RUNNING immediately syncs into the live
//      Worker's refinementScope so the next round reads & cites the newly imported fact without restart!
//   4. Lifecycle isolation across paused & completed projects: zero original Goal wakeups, zero original GM
//      writes, byte-identical goal file, untouched Canonical Proof hash/closure across run/exit/stop/abandon.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createContextService } from '../packages/hana-math/context-service.mjs';
import { createResearchSessions } from '../packages/hana-math/research-sessions.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { createResearchService } from '../packages/hana-math/research-service.mjs';
import { createProjectService } from '../packages/hana-math/project-service.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { installResearcherFixture } from './helpers/researcher-sdk.mjs';
import { createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { packagedProofCore } from './helpers/proof-runtime-fixture.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

const APP = 'hana-math';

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

async function createFullStackFixture(t, { onWorkerSend, onVerifierSend } = {}) {
  const { dataDir, packageRoot, runtime } = await packagedProofCore(t);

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
  const tools = new Map();
  const toolSelections = new Map();
  const mainSessionSends = [];
  const refinerSessionSends = [];
  let seq = 0;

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
    resources: {},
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
      async register(spec) {
        assert.equal(tools.has(spec.name), false);
        tools.set(spec.name, spec);
        return () => tools.delete(spec.name);
      },
      async list() {
        return [...tools.keys()].map(name => ({ name, source: { kind: 'app', appId: APP }, availability: { registered: true } }));
      },
    },
    runtime,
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
        const allByPath = q.scope === 'all' && q.sessionId === undefined && row?.path === q.sessionPath;
        if (!row || (!allByPath && row.ownerPluginId !== APP)) {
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
      async tools({ sessionId }) {
        return { sessionId, toolNames: [...toolSelections.get(sessionId).toolNames] };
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
            if (privateSdk.configs.has(row.agentId) && onWorkerSend) {
              await onWorkerSend({ row, req, ctx, researchSvc, projectSvc });
            } else if (row.agentId === verifierAgent.id && onVerifierSend) {
              await onVerifierSend({ row, req, ctx, researchSvc, projectSvc, tools });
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

  const privateSdk = installResearcherFixture(sdk, allAgents);
  const pool = createPrivatePool(sdk);
  const { profileId } = await pool.saveProfile({ expectedRevision: 0, changes: {
    romanName: 'Iris', displayName: 'Private Iris', cost: 1, model,
  } }, { actor: 'operator', guard() {} });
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
  projectSvc = await createProjectService(sdk, {
    directorAccess: { withStaffingDirector(ctx, run) {
      assert.equal(ctx, creatorOrigin);
      return run({ agentId: 'director', revision: 1 }, async () => true);
    } },
    contexts,
    profiles,
    research: researchSvc,
    createCore,
    literature: { async search() { return { results: [] }; } },
  });

  const registration = await registerMathResearch(sdk, researchSvc, projectSvc);
  t.after(async () => {
    await registration.dispose();
    await projectSvc.dispose();
    await researchSvc.dispose();
  });

  async function createReadyProject({ problem, state = 'paused', completionFactsFn = null, specs = [] }) {
    const queued = await projectSvc.create({
      problem,
      researchers: ['Iris'], capacity: 1,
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
    const ids = seedFacts(sharedRoot, queued.projectId, specs.map(spec => ({ ...spec, author: 'Iris' })));

    // Legacy GM is accessible to the Python fixture, not on the App runtime allowlist.
    const seedMemory = proofCoreCaller(dataDir, 'control-seed-gm', 'saved-main');
    await seedMemory(queued.projectId, 'gm_add', { kind: 'direction', claim: 'Original project GM note before refinement.' });

    const main = [...sessionMap.values()].find(row => row.agentId === mainAgent.id);
    const goal = state === 'completed'
      ? await projectSvc.invokeObjective('goal', { action: 'complete', factIds: completionFactsFn(ids) },
        { callToken: 'main-e2e-token', sessionId: main.sessionId, sessionPath: main.path })
      : await projectSvc.goal('pause', { projectId: queued.projectId }, creatorOrigin);
    assert.equal(goal.state, state);
    const goalPath = path.join(dataDir, 'research', 'main-controls', `${queued.projectId}.json`);
    return { projectId: queued.projectId, ids, goalPath, mainTools: toolSelections.get(main.sessionId).toolNames };
  }

  async function refinerContext(projectId, branchId) {
    const { branch: { leadSession } } = await projectSvc.proofRefinement.getBranch({ projectId, branchId });
    return { callToken: 'refiner-e2e-token', sessionId: leadSession.sessionId, sessionPath: leadSession.sessionPath };
  }

  async function launchScheduledWorkerRun(runId) {
    const sched = [...schedStore.values()].find((s) => s.handlerKey === 'math-research-once' && s.payload?.runId === runId);
    assert.ok(sched, `worker schedule exists for ${runId}`);
    return await handlers.get('math-research-once').run({ kind: 'schedule', scheduleId: sched.scheduleId, input: sched.payload });
  }

  return {
    dataDir, sdk, researchSvc, projectSvc, creatorOrigin, refinerContext, profileId,
    mainSessionSends, refinerSessionSends, toolSelections, createReadyProject, launchScheduledWorkerRun,
  };
}

test('coverage: registered verifier report delivers a review without confirmation, reintroducing old dependencies or switching proofs', { timeout: 30000 }, async t => {
  const delivered = Promise.withResolvers();
  const target = 'For every real x, S(x) is nonnegative.';
  const stronger = 'For real x, x² is nonnegative and vanishes exactly at zero.';
  const f = await createFullStackFixture(t, {
    async onVerifierSend({ ctx, tools }) {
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
  const { projectId, ids } = await f.createReadyProject({
    problem: target, state: 'completed', completionFactsFn: facts => [facts.root],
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
    await f.refinerContext(projectId, scope.branchId));
  assert.equal(result.status, 'verifying_coverage');
  const receipt = await delivered.promise;
  assert.equal(receipt.taskId, result.coverageTaskId);
  assert.equal(receipt.status, 'completed', receipt.error);
  assert.equal(receipt.result.status, 'review_ready');
  assert.equal(receipt.result.requiresUserApproval, false);
  assert.equal((await f.projectSvc.proofArtifacts.list({ projectId })).canonicalArtifactId, artifact.artifactId);
});

test('Refinement: live import, verified Fact and automatic Worker exit notify only the Refiner', { timeout: 30000 }, async t => {
  let workerRound = 0;
  let submissionId;
  const statement = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.';
  const proof = 'First step.\n\n## Second step\nLast step.';
  const intuition = 'A geometric illustration is not evidence.';
  const f = await createFullStackFixture(t, {
    async onWorkerSend({ row, ctx, researchSvc, projectSvc }) {
      const tools = f.toolSelections.get(row.sessionId).toolNames;
      for (const required of ['math_material_read', 'fact_get', 'fact_submit']) assert.ok(tools.includes(required));
      for (const stripped of ['read', 'gm_add', 'gm_search', 'gm_recent', 'gm_get', 'math_subgoal_read', 'math_worker_handoff']) {
        assert.equal(tools.includes(stripped), false, `Refinement worker must not receive ${stripped}`);
      }
      const readExternal = () => researchSvc.invoke('fact_get', { factId: ids.ext1 }, ctx);
      if (++workerRound === 1) {
        for (const path of ['TASK.md', 'PATHS.json', `facts/${ids.ext1}.md`]) {
          await assert.rejects(researchSvc.invoke('math_material_read', { path }, ctx), { code: 'ROLE_DENIED' });
        }
        await assert.rejects(readExternal, error => error.coreError?.code === 'fact_out_of_refinement_scope');
        const imp = await projectSvc.refinement({
          action: 'import_facts', projectId, branchId: branch.branchId, taskId: task.taskId,
          factIds: [ids.ext1], reason: 'Live mid-run import of external geometric lemma',
        }, refinerCtx);
        assert.ok(imp.importedClosureFactIds.includes(ids.ext0));
        assert.ok(imp.importedClosureFactIds.includes(ids.ext1));
        return;
      }

      // The next round of the same assignment may now read and cite the imported closure.
      assert.equal(workerRound, 2);
      assert.equal((await readExternal()).factId, ids.ext1);
      await assert.rejects(researchSvc.invoke('fact_submit', {
        statement: 'Forbidden bypass attempt.', proof: 'Cites forbidden heavy lemma.', predecessors: [ids.heavy],
      }, ctx), error => error.coreError?.code === 'predecessor_forbidden_in_refinement');
      const pending = await researchSvc.invoke('fact_submit', {
        statement, proof, intuition, predecessors: [ids.base, ids.ext1],
      }, ctx);
      assert.equal(pending.pending, true);
      submissionId = pending.submissionId;
    },
    async onVerifierSend({ ctx, researchSvc }) {
      const read = id => researchSvc.invoke('math_material_read', { path: `facts/${id}.md` }, ctx);
      assert.ok((await read(ids.ext1)).content.includes(ids.ext1));
      await assert.rejects(read(ids.heavy), { code: 'ROLE_DENIED' });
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

  const { projectId, ids, goalPath, mainTools } = await f.createReadyProject({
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
  assert.ok(mainTools.includes('fact_prune') && mainTools.includes('team'));
  assert.ok(!mainTools.includes('math_proof_refinement') && !mainTools.includes('math_team_refinement'));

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
  const refinerCtx = await f.refinerContext(projectId, branch.branchId);
  assert.doesNotMatch(JSON.stringify(started), /leadSession|refinerSession/);
  assert.equal(f.refinerSessionSends.length, 1, 'Refiner must receive kickoff turn');

  // Verify L4 original-project search works through real ProjectService sdk+createCore (Blocker 1!)
  const l4 = await f.projectSvc.refinement({
    action: 'context_layer',
    projectId,
    branchId: branch.branchId,
    layer: 'L4',
    query: 'External Geometric Helper',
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

  const launched = await f.projectSvc.refinement({
    action: 'run_worker', researcher: 'Iris',
    projectId,
    branchId: branch.branchId,
    taskId: task.taskId,
    workerTask: 'Prove Target Theorem without Heavy Spectral Lemma.',
  }, refinerCtx);
  assert.equal(launched.researcher, 'Iris');
  assert.ok(launched.run, JSON.stringify(launched));
  const capturedRunId = launched.run.runId;
  assert.equal(launched.originalGoalUntouched, true);
  const assignment = path.join(f.dataDir, 'context', 'projects', projectId, 'workers', f.profileId, 'TASK.md');
  const { privateAssignment: lease } = JSON.parse(await fs.readFile(
    path.join(f.dataDir, 'research', 'runs', capturedRunId, 'run.json'), 'utf8'));
  const request = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/private-pool/requests', projectId, lease.id + '.json'), 'utf8'));
  const workerTaskMd = await fs.readFile(assignment, 'utf8');
  assert.equal(workerTaskMd, request.assignment.endsWith('\n') ? request.assignment : request.assignment + '\n');
  assert.doesNotMatch(workerTaskMd, /undefined/);
  assert.match(workerTaskMd, /bypass · Bypass Heavy Spectral Lemma\./);
  assert.doesNotMatch(workerTaskMd, /Heavy Spectral Lemma to bypass\./);
  assert.ok(workerTaskMd.includes(ids.heavy));
  assert.match(workerTaskMd, /Preferred methods: pure-geometry/);
  assert.match(workerTaskMd, /Excluded methods: spectral-theory/);
  assert.match(workerTaskMd, /Target Theorem \(via Heavy Spectral Lemma\)\./);

  const taskQuery = { action: 'task_get', projectId, taskId: task.taskId };
  const active = await f.projectSvc.refinement(taskQuery, refinerCtx);
  assert.deepEqual(active.task.activeWorkerRuns.map(({ researcher, runId }) => [researcher, runId]), [['Iris', capturedRunId]]);
  assert.equal(active.team.occupied, 1);
  assert.equal(active.team.remaining, 0);

  // One accepted Fact ends the assignment automatically, with no further Worker turn.
  const events = [];
  t.after(f.researchSvc.subscribeProjectWorkerEvents(event => {
    if (event.runId === capturedRunId) events.push(event);
  }));
  await f.launchScheduledWorkerRun(capturedRunId);
  const finalRun = await t.waitFor(async () => {
    const run = await f.researchSvc.projectWorkerStatus(projectId, capturedRunId);
    assert.ok(!['queued', 'running'].includes(run.state) && !run.coordinatorActive);
    return run;
  }, { timeout: 25000 });
  assert.equal(finalRun.state, 'finished', JSON.stringify(finalRun));
  assert.equal(workerRound, 2);
  assert.equal(finalRun.cleanupPending, false);
  assert.equal(finalRun.coreTaskSettlementPending, false);
  assert.equal(finalRun.candidateSettlement, null);
  const root = await f.sdk.tasks.get(finalRun.taskId);
  assert.equal(root.parentSessionId, refinerCtx.sessionId);
  assert.equal(root.status, 'completed');
  assert.deepEqual(root.result, { state: 'finished', assignmentVersion: lease.version, settlement: 'pending' });
  assert.equal((await f.sdk.tasks.get(finalRun.coreTaskId)).status, 'completed');
  assert.equal(finalRun.verifiedFactIds.length, 1);
  const [submittedFactId] = finalRun.verifiedFactIds;
  assert.deepEqual(finalRun.submissions, [{ submissionId, state: 'accepted', factId: submittedFactId }]);

  await t.waitFor(() => assert.equal(f.refinerSessionSends.length, 2));
  assert.deepEqual(events.map(event => event.kind), ['fact_accepted', 'worker_exited']);
  assert.equal(events[0].factId, submittedFactId);
  const wake = f.refinerSessionSends[1];
  assert.equal(wake.sessionId, refinerCtx.sessionId);
  assert.ok(wake.text.startsWith(`Refinement run ${capturedRunId} for task ${task.taskId} on branch ${branch.branchId} ended in state finished`), wake.text);
  assert.ok(wake.text.includes('Shared points available: 1 / 1.'), wake.text);

  const branchFinal = await f.projectSvc.refinement({ action: 'branch_get', projectId, branchId: branch.branchId }, f.creatorOrigin);
  assert.deepEqual(branchFinal.branch.newFactIds, [submittedFactId], 'newFactIds must record accepted fact exactly once');
  const [recorded] = branchFinal.branch.newFactRecords;
  assert.equal(recorded.statement, statement);
  assert.equal(recorded.proof, proof);
  assert.equal(recorded.intuition, intuition);
  assert.equal(recorded.factId, submittedFactId);
  assert.deepEqual(recorded.predecessors, [ids.base, ids.ext1]);

  const settled = await f.projectSvc.refinement(taskQuery, refinerCtx);
  assert.deepEqual(settled.task.activeWorkerRuns, []);
  assert.equal(settled.team.occupied, 0);
  assert.equal(settled.team.remaining, 1);
  const taskFinal = await f.projectSvc.refinement(taskQuery, f.creatorOrigin);
  const exit = taskFinal.task.lastWorkerExit;
  assert.equal(exit.runId, capturedRunId);
  assert.equal(exit.state, 'finished');
  assert.equal(exit.researcher, 'Iris');
  assert.deepEqual(settled.task.lastWorkerExit, exit);
  assert.doesNotMatch(JSON.stringify([launched, active, branchFinal, taskFinal, settled]), /person-|workerId|hmr-|leadSession|refinerSession/);
  assert.equal(taskFinal.task.metrics.workerRuns, 1);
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

  const checkMemory = proofCoreCaller(f.dataDir, 'control-check-gm', 'saved-main');
  const gmLeak = await checkMemory(projectId, 'gm_search', { query: 'PRIVATE_BRANCH_NOTE_E2E' });
  for (const channel of Object.values(gmLeak.results_by_kind)) assert.deepEqual(channel.results, []);

  // (c) Original Canonical Proof closure & contentHash untouched
  const canonicalAfter = await f.projectSvc.proofArtifacts.get({ projectId, artifactId: extracted.artifact.artifactId });
  assert.equal(canonicalAfter.artifact.contentHash, canonicalHashBefore);
  assert.deepEqual(canonicalAfter.artifact.proofManifest.closureFactIds, canonicalClosureBefore);
  assert.equal(canonicalAfter.artifact.proofManifest.closureFactIds.includes(submittedFactId), false);
});

test('Phase 2 E2E: completed project refinement stop_worker & abandon leave original Goal & Canonical Proof untouched', async (t) => {
  let entered, release;
  const f = await createFullStackFixture(t, {
    async onWorkerSend() {
      entered.resolve();
      await release.promise;
    },
  });

  const target = 'Completed Main Theorem.';
  const { projectId, ids, goalPath } = await f.createReadyProject({
    problem: target,
    state: 'completed',
    completionFactsFn: (m) => [m.root],
    specs: [
      { key: 'base', statement: 'Completed Base Axiom.' },
      { key: 'root', preds: ['base'], statement: target },
    ],
  });

  const goalShaBefore = sha256(await fs.readFile(goalPath));
  const sendsBefore = f.mainSessionSends.length;

  const extracted = await f.projectSvc.proofArtifacts.extract({
    projectId,
    rootFactIds: [ids.root],
    artifactKind: 'goal_proof',
    targetStatement: target,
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
  const refinerCtx2 = await f.refinerContext(projectId, branch.branchId);

  const dashboard = f.projectSvc.workspaceDashboard, guard = () => true;
  await dashboard.select(projectId, guard);
  const targetTask = { projectId, taskId: task.taskId };
  const transition = toStatus => f.projectSvc.refinement({ action: 'task_transition', ...targetTask, toStatus }, refinerCtx2);
  const activeRuns = view => view.activeWorkerRuns.map(({ researcher, runId }) => [researcher, runId]);
  async function checkPausedViews(label, expected) {
    const { tasks } = await dashboard.getProofRefinementState(guard);
    const paused = await transition('paused');
    await t.test(label, () => {
      const shown = activeRuns(tasks.find(row => row.taskId === task.taskId));
      assert.deepEqual({ dashboard: shown, transition: activeRuns(paused.task) }, { dashboard: expected, transition: expected });
    });
  }

  let previousRunId, settledProject;
  t.after(f.researchSvc.subscribeProjectWorkerSettlement(id => { settledProject = id; }));
  for (const force of [false, true]) {
    settledProject = null;
    entered = Promise.withResolvers();
    release = Promise.withResolvers();
    const { run: { runId } } = await f.projectSvc.refinement({
      action: 'run_worker', researcher: 'Iris', ...targetTask,
      branchId: branch.branchId, workerTask: 'Explore alternate derivation.',
    }, refinerCtx2);
    assert.notEqual(runId, previousRunId);
    previousRunId = runId;
    const runPromise = f.launchScheduledWorkerRun(runId);
    try {
      await entered.promise;
      if (force) {
        // Pausing the task does not stop its new Worker or revive the previous run.
        await checkPausedViews('redispatch shows only the new run', [['Iris', runId]]);
        await transition('running');
      }
      const stopRes = await f.projectSvc.refinement({
        action: 'stop_worker', ...targetTask, force,
      }, f.creatorOrigin);
      assert.equal(stopRes.runId, runId);
      assert.equal(stopRes.originalGoalUntouched, true);
    } finally {
      release.resolve();
      await runPromise;
    }
    await t.waitFor(() => assert.equal(settledProject, projectId), { timeout: 10000 });
    const run = await f.researchSvc.projectWorkerStatus(projectId, runId);
    assert.equal(run.state, 'stopped');
    assert.equal(run.coordinatorActive, false);
    assert.equal((await f.sdk.tasks.get(run.taskId)).status, 'canceled');

    // Neither surface should need a task_get to reconcile a settled stop.
    await checkPausedViews(`settled stop_worker (force=${force}) leaves no active run`, []);
    const settled = await f.projectSvc.refinement({ action: 'task_get', ...targetTask }, refinerCtx2);
    assert.deepEqual(settled.task.activeWorkerRuns, []);
    assert.equal(settled.team.occupied, 0);
    assert.equal(settled.team.remaining, 1);
  }
  assert.deepEqual(f.refinerSessionSends.map(send => send.sessionId), [refinerCtx2.sessionId]);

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
