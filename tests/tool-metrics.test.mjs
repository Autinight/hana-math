import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createToolMetrics } from '../packages/hana-math/tool-metrics.mjs';
import { registerMathContext } from '../packages/hana-math/math-context-tool.mjs';
import { registerPanel } from '../packages/hana-math/panel-service.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerPaperStudioTools, buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { registerWorkflowTools } from '../packages/hana-math/workflow-tools.mjs';
import { LIVE_APP } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';

const ALLOWED_KEYS = ['action', 'errorCategory', 'errorCode', 'idempotentHit', 'latencyMs', 'ok', 'tool', 'ts'];

async function makeTempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-tool-metrics-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('error rates and category filters identify failing tool actions', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: false });
  t.after(() => metrics.dispose());

  // Healthy action: 5/5 ok (0% error)
  for (let i = 0; i < 5; i += 1) {
    metrics.record({ tool: 'math_project', action: 'list', ok: true, latencyMs: 5 + i });
  }
  // Medium error action: 1/4 error (25% error)
  metrics.record({ tool: 'math_paper', action: 'create', ok: true, latencyMs: 40, idempotentHit: true });
  metrics.record({ tool: 'math_paper', action: 'create', ok: true, latencyMs: 30 });
  metrics.record({ tool: 'math_paper', action: 'create', ok: true, latencyMs: 20 });
  metrics.record({ tool: 'math_paper', action: 'create', ok: false, errorCategory: 'invalid_input', errorCode: 'PAPER_INVALID_INPUT', latencyMs: 10 });
  // High error action: 3/4 error (75% error)
  metrics.record({ tool: 'math_proof_refinement', action: 'prepare_review', ok: true, latencyMs: 50 });
  metrics.record({ tool: 'math_proof_refinement', action: 'prepare_review', ok: false, errorCategory: 'user_decision_required', errorCode: 'PROOF_TARGET_COVERAGE_INCOMPLETE', latencyMs: 15 });
  metrics.record({ tool: 'math_proof_refinement', action: 'prepare_review', ok: false, errorCategory: 'user_decision_required', errorCode: 'PROOF_TARGET_COVERAGE_INCOMPLETE', latencyMs: 25 });
  metrics.record({ tool: 'math_proof_refinement', action: 'prepare_review', ok: false, errorCategory: 'recoverable_state', errorCode: 'REFINEMENT_REVIEW_STALE', latencyMs: 35 });

  const q = metrics.query();
  assert.equal(q.byToolAction[0].tool, 'math_proof_refinement');
  assert.equal(q.byToolAction[0].action, 'prepare_review');
  assert.equal(q.byToolAction[0].errorRate, 0.75);
  assert.equal(q.byToolAction[0].topErrors[0].code, 'PROOF_TARGET_COVERAGE_INCOMPLETE');
  assert.equal(q.byToolAction[0].topErrors[0].count, 2);
  assert.equal(q.byToolAction[1].tool, 'math_paper');
  assert.equal(q.byToolAction[1].errorRate, 0.25);
  assert.equal(q.byToolAction[2].tool, 'math_project');
  assert.equal(q.byToolAction[2].errorRate, 0);

  // Filter by tool & errorCategory
  const onlyUserDecision = metrics.query({ errorCategory: 'user_decision_required' });
  assert.equal(onlyUserDecision.summary.totalCalls, 2);
  assert.equal(onlyUserDecision.recentErrors.length, 2);

});

test('a symlinked telemetry directory cannot redirect writes', async t => {
  const symDataDir = await makeTempDir(t);
  const outsideTarget = await makeTempDir(t);
  await fs.symlink(outsideTarget, path.join(symDataDir, 'telemetry'));
  const symMetrics = createToolMetrics({ dataDir: symDataDir, persist: true });
  symMetrics.record({ tool: 'math_project', action: 'list', ok: true, latencyMs: 3 });
  await symMetrics.flush();
  await symMetrics.dispose();
  assert.deepEqual(await fs.readdir(outsideTarget), [], 'Symlinked telemetry dir must NEVER be written to');
});

test('metrics are available to math_context and the local panel only', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: false });
  t.after(() => metrics.dispose());
  metrics.record({ tool: 'start_refinement', action: null, ok: true, latencyMs: 22, idempotentHit: true });
  metrics.record({ tool: 'start_refinement', action: null, ok: false, errorCategory: 'recoverable_state', errorCode: 'REFINEMENT_PROJECT_GOAL_ACTIVE', latencyMs: 8 });

  let ctxTool;
  const ctxSdk = { tools: { async register(def) { ctxTool = def; return { ready: Promise.resolve() }; } } };
  await registerMathContext(ctxSdk, {
    projects: { async authorizeOperator() { return { role: 'operator', agentId: 'session-' + 'f'.repeat(24) }; } },
    contexts: { prepare: async () => ({}), inspect: async () => ({}) },
    core: { check: async () => ({ ok: true }) },
    probes: { start: async () => ({}), get: async () => ({}), stop: async () => ({}) },
    profiles: { getRoleModel: async () => ({}) },
    toolMetrics: metrics,
  });
  const ctxRes = await ctxTool.execute({ action: 'tool_metrics', tool: 'start_refinement', limit: 10 });
  assert.equal(ctxRes.isError, undefined);
  assert.equal(ctxRes.details.result.summary.totalCalls, 2);
  assert.equal(ctxRes.details.result.summary.idempotentHitCount, 1);
  assert.equal(ctxRes.details.result.recentErrors[0].errorCode, 'REFINEMENT_PROJECT_GOAL_ACTIVE');

  const routes = new Map();
  const panelSdk = {
    routes: {
      async register(fn) {
        fn({
          get(route, handler) { routes.set(`GET ${route}`, handler); },
          post(route, handler) { routes.set(`POST ${route}`, handler); },
        });
      },
    },
    roles: { list: async () => ({ roles: [] }) },
    agents: { list: async () => ({ agents: [] }) },
    storage: { global: { get: async () => null } },
  };
  await registerPanel(panelSdk, null, null, null, null, metrics);
  const handler = routes.get('GET /api/tool-metrics');
  assert.ok(handler, 'GET /api/tool-metrics must be registered when toolMetrics is supplied');

  const unauthRes = await handler({
    req: { url: 'http://localhost/api/tool-metrics' },
    get: () => null,
  });
  assert.equal(unauthRes.status, 403);
  assert.equal((await unauthRes.json()).error.code, 'TOOL_METRICS_FORBIDDEN');

  const remoteRes = await handler({
    req: { url: 'http://localhost/api/tool-metrics' },
    get: () => ({
      appId: LIVE_APP,
      agentId: null,
      document: null,
      principal: { kind: 'app', appId: LIVE_APP, credentialKind: 'app_surface_session', connectionKind: 'remote', credentialId: 'cred-1' },
    }),
  });
  assert.equal(remoteRes.status, 403);

  const localStamp = {
    appId: LIVE_APP,
    agentId: null,
    document: null,
    principal: { kind: 'app', appId: LIVE_APP, credentialKind: 'app_surface_session', connectionKind: 'local', credentialId: 'cred-local-1' },
  };
  const okRes = await handler({
    req: { url: 'http://localhost/api/tool-metrics?tool=start_refinement&limit=5' },
    get: (k) => (k === 'appRequestContext' ? localStamp : null),
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.summary.totalCalls, 2);

  const badRes = await handler({
    req: { url: 'http://localhost/api/tool-metrics?limit=9999' },
    get: (k) => (k === 'appRequestContext' ? localStamp : null),
  });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).error.code, 'TOOL_METRICS_INVALID_INPUT');

  const unknownParamRes = await handler({
    req: { url: 'http://localhost/api/tool-metrics?bogus=1' },
    get: (k) => (k === 'appRequestContext' ? localStamp : null),
  });
  assert.equal(unknownParamRes.status, 400);
  assert.equal((await unknownParamRes.json()).error.code, 'TOOL_METRICS_INVALID_INPUT');
});

test('registered tools count successes and failures without recording their arguments', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: true });
  t.after(() => metrics.dispose());

  const tools = new Map();
  const baseSdk = {
    dataDir,
    tools: {
      async register(def) {
        tools.set(def.name, def);
        return () => { tools.delete(def.name); };
      },
    },
  };
  const instrumentedSdk = metrics.wrapSdk(baseSdk);
  const noop = async () => ({ ok: true });
  const regRes = await registerMathResearch(
    instrumentedSdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    { create: noop, list: async () => ({ projects: [] }), status: noop, stop: noop, result: noop, invoke: noop, handles: async () => false, goal: noop, invokeObjective: noop, refinement: noop },
  );
  const dispPaper = await registerPaperStudioTools(instrumentedSdk, {
    handlers: Object.fromEntries(buildPaperToolDefinitions({ handlers: {}, paperService: {} }).filter((d) => d.name !== 'math_paper').map((d) => [d.name, noop])),
    paperService: { invoke: async () => ({ ok: true, ready: true, missingRoles: [] }) },
  });
  const dispWf = await registerWorkflowTools(instrumentedSdk, {
    projects: { list: async () => ({ projects: [] }), refinement: noop },
    proofArtifacts: { list: async () => ({ artifacts: [], canonicalArtifactId: null }) },
    papers: { create: noop },
  });
  t.after(async () => {
    await dispWf();
    await dispPaper();
    await regRes.dispose();
  });

  const ctx = { sessionId: 'sess-m1', sessionPath: '/Users/alice/secret.jsonl', agentId: 'op', callToken: 'tok-secret-m1', ownerPluginId: null };
  const pRes = await tools.get('math_project').execute({ action: 'list', context: ctx });
  assert.equal(pRes.isError ?? false, false);
  const badPaper = await tools.get('math_paper').execute({ action: 'role_status', bogusSecret: 'TOP_SECRET_MATH_PROOF', context: ctx });
  assert.equal(badPaper.isError, true);
  const badWf = await tools.get('start_refinement').execute({
    projectId: 'project-missing-001',
    baseArtifactId: null,
    objective: 'TOP_SECRET_THEOREM_STATEMENT',
    workerTask: null,
    type: null,
    idempotencyKey: null,
    detail: null,
    context: ctx,
  });
  assert.equal(badWf.isError, true);

  await metrics.flush();
  const q = metrics.query();
  assert.equal(q.summary.totalCalls, 3);
  assert.equal(q.summary.successCount, 1);
  assert.equal(q.summary.errorCount, 2);
  const disk = await fs.readFile(path.join(dataDir, 'telemetry', 'tool-metrics.jsonl'), 'utf8');
  for (const secret of ['TOP_SECRET_MATH_PROOF', 'TOP_SECRET_THEOREM_STATEMENT', 'tok-secret-m1', '/Users/alice']) {
    assert.equal(disk.includes(secret), false, `Real wrapped tools must never persist "${secret}"`);
    assert.equal(JSON.stringify(q).includes(secret), false);
  }
});

test('Main sees guidance acceptance and dispatch failures without logging advice', async t => {
  const dataDir = await makeTempDir(t), metrics = createToolMetrics({ dataDir, persist: true });
  t.after(() => metrics.dispose());
  const tools = new Map(), noop = async () => {};
  const sdk = metrics.wrapSdk({ dataDir, tools: { async register(def) { tools.set(def.name, def); return noop; } } });
  let result;
  const reg = await registerMathResearch(sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    { create: noop, list: noop, status: noop, stop: noop, result: noop, invoke: noop, handles: noop,
      goal: noop, refinement: async () => result, invokeObjective() {
        if (!result) throw new Error('private exception');
        if (result.code) throw Object.assign(new Error(result.code), result);
        return { researcher: 'Iris', ...result };
      } });
  t.after(() => reg.dispose());
  const context = { agentId: 'op', sessionId: 's', sessionPath: '/private/session', callToken: 'private-token' };
  const guide = async response => {
    result = response;
    return tools.get('team').execute({ action: 'guide', researcher: 'Iris', guidance: 'Private advice', context });
  };
  const tool = 'math_team_refinement', action = 'run_worker';
  for (const state of ['refused', 'not-started']) {
    const code = state === 'refused' ? 'POOL_INSUFFICIENT_CAPACITY' : 'POOL_NOT_STARTED';
    result = { state, remaining: 1, capacity: 3, cost: 2, ...(state === 'refused' && { code }) };
    const res = await tools.get(tool).execute({ action, branchId: 'rb-1', taskId: 'rt-1', workerTask: 'Private work', researcher: 'Iris', context });
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, code);
    assert.equal(res.details.remaining, 1);
  }
  assert.deepEqual(metrics.query({ tool, action }).recentErrors.map(e => e.errorCode).sort(),
    ['POOL_INSUFFICIENT_CAPACITY', 'POOL_NOT_STARTED']);
  for (const queued of [true, false]) {
    const receipt = await guide({ queued });
    assert.equal(receipt.isError, false);
    assert.equal(receipt.details.queued, queued);
  }
  const reasons = ['POOL_UNAVAILABLE', 'POOL_STOP_REQUESTED'];
  for (const code of reasons) {
    const res = await guide({ code });
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, code);
    assert.equal(res.details.error.category, 'recoverable_state');
  }
  assert.equal((await guide()).details.error.category, 'internal_error');
  await metrics.flush();
  const q = metrics.query({ tool: 'team', action: 'guide' });
  assert.equal(q.summary.successCount, 2);
  assert.equal(q.byErrorCategory.recoverable_state, reasons.length);
  assert.equal(q.byErrorCategory.internal_error, 1);
  const file = await fs.readFile(path.join(dataDir, 'telemetry/tool-metrics.jsonl'), 'utf8');
  assert.doesNotMatch(file, /private|Iris/i);
  for (const line of file.trim().split('\n')) assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ALLOWED_KEYS);
});

test('a large batch rotates and restart recovers the latest valid events across both files', async (t) => {
  const dirSmall = await makeTempDir(t);
  const mSmall = createToolMetrics({ dataDir: dirSmall, persist: true, maxMemoryEvents: 64, maxFileBytes: 4096 });
  t.after(() => mSmall.dispose());
  const expectedSmall = [];
  for (let i = 0; i < 32; i += 1) {
    expectedSmall.push(mSmall.record({
      tool: 'math_project',
      action: 'status',
      ok: i % 4 !== 0,
      errorCategory: i % 4 === 0 ? 'recoverable_state' : null,
      errorCode: i % 4 === 0 ? 'PROJECT_HISTORY_UNCONFIRMED' : null,
      latencyMs: i + 1,
      idempotentHit: i % 3 === 0,
      ts: 1_700_000_000_000 + i,
    }));
  }
  await mSmall.flush();

  const smallActive = path.join(dirSmall, 'telemetry', 'tool-metrics.jsonl');
  const smallBackup = path.join(dirSmall, 'telemetry', 'tool-metrics.1.jsonl');
  const stActive = await fs.stat(smallActive);
  const stBackup = await fs.stat(smallBackup);
  assert.ok(stActive.size > 0 && stActive.size <= 4096, `active size ${stActive.size} must be <= 4096`);
  assert.ok(stBackup.size > 0 && stBackup.size <= 4096, `backup size ${stBackup.size} must be <= 4096`);
  if (process.platform !== 'win32') {
    assert.equal(stActive.mode & 0o777, 0o600);
    assert.equal(stBackup.mode & 0o777, 0o600);
  }
  const combinedSmall = [
    ...(await fs.readFile(smallBackup, 'utf8')).trim().split('\n'),
    ...(await fs.readFile(smallActive, 'utf8')).trim().split('\n'),
  ].map((line) => JSON.parse(line));
  assert.deepEqual(combinedSmall, expectedSmall, 'Backup + active log must contain all 32 events in exact order');

  const options = { dataDir: dirSmall, persist: true, maxMemoryEvents: 24, maxFileBytes: 4096 };
  const restored = createToolMetrics(options);
  t.after(() => restored.dispose());
  await fs.appendFile(smallActive, 'corrupt line\n' + JSON.stringify({ ...expectedSmall.at(-1), secret: 'PRIVATE', action: 'PRIVATE proof', errorCode: '/PRIVATE/message', ts: 1_700_000_000_032 }) + '\n');
  assert.equal(await restored.hydrateFromDisk(), options.maxMemoryEvents);
  const report = restored.query();
  assert.equal(report.summary.windowStartTs, expectedSmall[9].ts);
  assert.equal(report.summary.windowEndTs, 1_700_000_000_032);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
