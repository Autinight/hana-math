// Wave 3A (v1.1 P2): Sanitized Tool Call Quality Telemetry Tests
// Verifies strict 8-field allowlist privacy (zero math/path/token/message leakage),
// real tool boundary wrapping (idempotentHit, errorCategory, errorCode, latencyMs),
// bounded ring buffer + JSONL rotation + restart hydration + symlink refusal,
// read-only diagnostic surfaces (math_context tool_metrics + local-only GET /api/tool-metrics),
// and sub-millisecond hot-path overhead.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { createToolMetrics, sanitizeMetricEvent, ALLOWED_ERROR_CATEGORIES } from '../packages/hana-math/tool-metrics.mjs';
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

test('Wave 3A: sanitizeMetricEvent & JSONL persistence strictly enforce 8-field allowlist with zero secret/math/path leakage', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: true });
  t.after(() => metrics.dispose());

  // Attempt to smuggle math text, private paths, tokens, and arbitrary error messages
  const sanitized = sanitizeMetricEvent({
    tool: '/Users/alice/secret/tool',
    action: 'Theorem: every compact manifold has SECRET_MATH_PROOF',
    ok: false,
    errorCategory: 'bogus_category_with_SECRET_TOKEN',
    errorCode: 'EACCES /private/host/sock',
    latencyMs: -42,
    idempotentHit: 'truthy-string',
    problem: 'SECRET_PROBLEM_STATEMENT',
    callToken: 'SECRET_CALL_TOKEN_999',
    sessionPath: '/Users/alice/.hanako/session.jsonl',
    rawMessage: 'RAW_HOST_EXCEPTION_MESSAGE',
  });
  assert.deepEqual(Object.keys(sanitized).sort(), ALLOWED_KEYS);
  assert.equal(sanitized.tool, 'unknown');
  assert.equal(sanitized.action, null);
  assert.equal(sanitized.ok, false);
  assert.equal(sanitized.errorCategory, null);
  assert.equal(sanitized.errorCode, null);
  assert.equal(sanitized.latencyMs, 0);
  assert.equal(sanitized.idempotentHit, false);

  // Wrap a mock tool whose input/output contains sensitive math prose, paths, and tokens
  const tools = new Map();
  const wrappedSdk = metrics.wrapSdk({
    tools: {
      async register(def) {
        tools.set(def.name, def);
        return () => { tools.delete(def.name); };
      },
    },
  });
  await wrappedSdk.tools.register({
    name: 'start_refinement',
    description: 'test tool',
    parameters: { type: 'object' },
    async execute(args) {
      if (args.objective === 'fail') {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'REFINEMENT_PROJECT_GOAL_ACTIVE', category: 'recoverable_state', message: 'PRIVATE_PROOF_LEAK /Users/alice/secret.tex' } }) }],
          details: { ok: false, error: { code: 'REFINEMENT_PROJECT_GOAL_ACTIVE', category: 'recoverable_state', message: 'PRIVATE_PROOF_LEAK /Users/alice/secret.tex' } },
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, idempotentReplay: args.replay === true, statement: 'PRIVATE_THEOREM_BODY' }) }],
        details: { ok: true, idempotentReplay: args.replay === true, statement: 'PRIVATE_THEOREM_BODY' },
      };
    },
  });

  const tool = tools.get('start_refinement');
  await tool.execute({ objective: 'SECRET_MATH_OBJECTIVE', context: { callToken: 'SECRET_TOKEN_XYZ', sessionPath: '/Users/alice/private.jsonl' } });
  await tool.execute({ objective: 'SECRET_MATH_OBJECTIVE', replay: true, context: { callToken: 'SECRET_TOKEN_XYZ' } });
  await tool.execute({ objective: 'fail', context: { callToken: 'SECRET_TOKEN_XYZ' } });
  await metrics.flush();

  const filePath = path.join(dataDir, 'telemetry', 'tool-metrics.jsonl');
  const st = await fs.stat(filePath);
  if (process.platform !== 'win32') {
    assert.equal(st.mode & 0o777, 0o600, 'Persisted telemetry file must be 0o600');
  }
  const diskRaw = await fs.readFile(filePath, 'utf8');
  for (const forbidden of ['SECRET_MATH', 'SECRET_TOKEN', 'PRIVATE_PROOF', 'PRIVATE_THEOREM', '/Users/alice', 'private.jsonl']) {
    assert.equal(diskRaw.includes(forbidden), false, `Disk JSONL must NEVER contain "${forbidden}"`);
  }
  const lines = diskRaw.trim().split('\n');
  assert.equal(lines.length, 3);
  for (const line of lines) {
    const obj = JSON.parse(line);
    assert.deepEqual(Object.keys(obj).sort(), ALLOWED_KEYS);
  }

  const report = metrics.query();
  const reportText = JSON.stringify(report);
  for (const forbidden of ['SECRET_MATH', 'SECRET_TOKEN', 'PRIVATE_PROOF', 'PRIVATE_THEOREM', '/Users/alice']) {
    assert.equal(reportText.includes(forbidden), false, `Query output must NEVER contain "${forbidden}"`);
  }
  assert.equal(report.summary.totalCalls, 3);
  assert.equal(report.summary.successCount, 2);
  assert.equal(report.summary.errorCount, 1);
  assert.equal(report.summary.idempotentHitCount, 1);
  assert.equal(report.byErrorCategory.recoverable_state, 1);
  assert.equal(report.recentErrors.length, 1);
  assert.equal(report.recentErrors[0].errorCode, 'REFINEMENT_PROJECT_GOAL_ACTIVE');
});

test('Wave 3A: query ranks highest error-rate (tool, action) pairs first, supports filtering, and enforces ring/rotation/hydration/symlink safety', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: true, maxMemoryEvents: 20, maxFileBytes: 4096 });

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

  // Invalid filter throws TOOL_METRICS_INVALID_INPUT
  assert.throws(() => metrics.query({ tool: 'BAD TOOL!' }), { code: 'TOOL_METRICS_INVALID_INPUT' });
  assert.throws(() => metrics.query({ errorCategory: 'not_a_category' }), { code: 'TOOL_METRICS_INVALID_INPUT' });
  assert.throws(() => metrics.query({ limit: 500 }), { code: 'TOOL_METRICS_INVALID_INPUT' });

  // Bounded ring buffer + file rotation (> 4096 bytes across 2 flushed batches)
  for (let i = 0; i < 40; i += 1) {
    metrics.record({ tool: 'math_project', action: 'status', ok: true, latencyMs: i });
  }
  await metrics.flush();
  for (let i = 40; i < 60; i += 1) {
    metrics.record({ tool: 'math_project', action: 'status', ok: true, latencyMs: i });
  }
  await metrics.flush();
  assert.equal(metrics.query().summary.bufferSize, 20, 'In-memory ring buffer must remain strictly bounded at cap');

  const files = await fs.readdir(path.join(dataDir, 'telemetry'));
  assert.ok(files.includes('tool-metrics.jsonl'));
  assert.ok(files.includes('tool-metrics.1.jsonl'), 'Log file exceeding maxFileBytes must rotate cleanly');

  // Inject a malformed line and an extra-field line into JSONL, then hydrate in a fresh instance
  await fs.appendFile(path.join(dataDir, 'telemetry', 'tool-metrics.jsonl'), 'NOT_JSON\n{"tool":"math_goal","action":"pause","ok":false,"errorCategory":"recoverable_state","errorCode":"PROJECT_BUSY","latencyMs":12,"idempotentHit":false,"secret":"LEAK"}\n');
  await metrics.dispose();

  const metrics2 = createToolMetrics({ dataDir, persist: true, maxMemoryEvents: 20 });
  t.after(() => metrics2.dispose());
  const loaded = await metrics2.hydrateFromDisk();
  assert.ok(loaded > 0 && loaded <= 20);
  const q2 = metrics2.query();
  assert.equal(JSON.stringify(q2).includes('LEAK'), false, 'Hydration must strip non-allowlisted fields');
  assert.equal(q2.recentErrors[0].errorCode, 'PROJECT_BUSY');

  // Symlink refusal: a symlinked telemetry dir must be ignored silently without following or throwing
  const symDataDir = await makeTempDir(t);
  const outsideTarget = await makeTempDir(t);
  await fs.symlink(outsideTarget, path.join(symDataDir, 'telemetry'));
  const symMetrics = createToolMetrics({ dataDir: symDataDir, persist: true });
  symMetrics.record({ tool: 'math_project', action: 'list', ok: true, latencyMs: 3 });
  await symMetrics.flush();
  await symMetrics.dispose();
  assert.deepEqual(await fs.readdir(outsideTarget), [], 'Symlinked telemetry dir must NEVER be written to');
});

test('Wave 3A: read-only diagnostic surfaces (math_context tool_metrics + local-only GET /api/tool-metrics)', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: false });
  t.after(() => metrics.dispose());
  metrics.record({ tool: 'start_refinement', action: null, ok: true, latencyMs: 22, idempotentHit: true });
  metrics.record({ tool: 'start_refinement', action: null, ok: false, errorCategory: 'recoverable_state', errorCode: 'REFINEMENT_PROJECT_GOAL_ACTIVE', latencyMs: 8 });

  // 1. math_context(action: 'tool_metrics')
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

  // 2. Local-only HTTP route GET /api/tool-metrics via registerPanel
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

  // Non-local / missing stamp -> HTTP 403 TOOL_METRICS_FORBIDDEN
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

  // Valid local App surface -> HTTP 200 with filtered metrics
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

  // Invalid & unknown query params -> HTTP 400 TOOL_METRICS_INVALID_INPUT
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

test('Wave 3A: wrapSdk instruments real research, paper, and workflow tool registrations end-to-end without leaking arguments', async (t) => {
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
    { create: noop, list: async () => ({ projects: [] }), status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: async () => false, goal: noop, mainGoal: noop, refinement: noop },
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
  // 1. Research tool success
  const pRes = await tools.get('math_project').execute({ action: 'list', context: ctx });
  assert.equal(pRes.isError ?? false, false);
  // 2. Paper tool validation error
  const badPaper = await tools.get('math_paper').execute({ action: 'role_status', bogusSecret: 'TOP_SECRET_MATH_PROOF', context: ctx });
  assert.equal(badPaper.isError, true);
  // 3. Workflow tool user_decision_required / invalid_input error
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

test('Main can distinguish queued guidance, stale assignments, stops and failed delivery without logging advice', async t => {
  const dataDir = await makeTempDir(t), metrics = createToolMetrics({ dataDir, persist: true });
  t.after(() => metrics.dispose());
  const tools = new Map(), noop = async () => {};
  const sdk = metrics.wrapSdk({ dataDir, tools: { async register(def) { tools.set(def.name, def); return noop; } } });
  let result;
  const reg = await registerMathResearch(sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    { create: noop, list: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: noop,
      goal: noop, mainGoal: noop, checkMainMode: noop, refinement: async () => result, teamCommand() {
        if (!result) throw new Error('private exception');
        return { researcher: 'Iris', ...result };
      } });
  t.after(() => reg.dispose());
  const context = { agentId: 'op', sessionId: 's', sessionPath: '/private/session', callToken: 'private-token' };
  const steer = async response => {
    result = response;
    return tools.get('math_team_main').execute({ action: 'steer', researcher: 'Iris', decision: 'd' + '0'.repeat(20),
      guidance: 'Private advice', context });
  };
  for (const [tool, args] of [
    ['math_team_main', { action: 'spawn', task: 'Private work', decision: 'd' + '1'.repeat(20) }],
    ['math_team_refinement', { action: 'run_worker', branchId: 'rb-1', taskId: 'rt-1', workerTask: 'Private work' }],
  ]) {
    for (const state of ['refused', 'not-started']) {
      const code = state === 'refused' ? 'POOL_INSUFFICIENT_CAPACITY' : 'POOL_NOT_STARTED';
      result = { state, remaining: 1, capacity: 3, cost: 2, ...(state === 'refused' && { code }) };
      const res = await tools.get(tool).execute({ ...args, researcher: 'Iris', context });
      assert.equal(res.isError, true);
      assert.equal(res.details.state, state);
      assert.equal(res.details.remaining, 1);
      assert.equal(res.details.error?.code, code);
      assert.equal(res.details.error.category, 'recoverable_state');
      assert.deepEqual(JSON.parse(res.content[0].text), res.details);
    }
    const { recentErrors } = metrics.query({ tool, action: args.action });
    assert.deepEqual(recentErrors.map(e => [e.errorCode, e.errorCategory]).sort(), [
      ['POOL_INSUFFICIENT_CAPACITY', 'recoverable_state'], ['POOL_NOT_STARTED', 'recoverable_state'],
    ]);
  }
  const accepted = await steer({ state: 'accepted' });
  assert.equal(accepted.isError, false);
  assert.match(accepted.details.message, /delivery is unconfirmed/i);
  const reasons = [
    ['POOL_GUIDANCE_PENDING', /earlier guidance.*wait/i],
    ['POOL_DECISION_STALE', /assignment.*status/i],
    ['POOL_STOP_REQUESTED', /stop.*wait/i],
    ['POOL_STEER_UNDELIVERED', /not delivered.*status/i],
  ];
  for (const [code, next] of reasons) {
    const res = await steer({ state: 'undelivered', ...(code !== 'POOL_STEER_UNDELIVERED' && { code }) });
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, code);
    assert.equal(res.details.error.category, 'recoverable_state');
    assert.match(res.details.error.message, next);
  }
  const unknown = await steer({ state: 'unconfirmed' });
  assert.match(unknown.details.message, /unconfirmed.*do not resend/i);
  assert.equal((await steer()).details.error.category, 'internal_error');
  await metrics.flush();
  const q = metrics.query({ tool: 'math_team_main', action: 'steer' });
  assert.equal(q.summary.successCount, 2);
  assert.equal(q.byErrorCategory.recoverable_state, reasons.length);
  assert.equal(q.byErrorCategory.internal_error, 1);
  const expected = [...reasons.map(([code]) => [code, 'recoverable_state']), ['RESEARCH_TOOL_FAILED', 'internal_error']].sort();
  assert.deepEqual(q.recentErrors.map(e => [e.errorCode, e.errorCategory]).sort(), expected);
  assert.deepEqual(q.byToolAction[0].topErrors.map(e => [e.code, e.category, e.count]).sort(), expected.map(row => [...row, 1]));
  const file = await fs.readFile(path.join(dataDir, 'telemetry/tool-metrics.jsonl'), 'utf8');
  assert.doesNotMatch(file, /private|Iris/i);
  for (const line of file.trim().split('\n')) assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ALLOWED_KEYS);
});

test('Wave 3A: low-overhead hot path handles 2,000 events non-blockingly under 500ms', async (t) => {
  const dataDir = await makeTempDir(t);
  const metrics = createToolMetrics({ dataDir, persist: true, maxMemoryEvents: 2000 });
  t.after(() => metrics.dispose());

  const start = performance.now();
  for (let i = 0; i < 2000; i += 1) {
    const ok = i % 10 !== 0;
    metrics.record({
      tool: i % 2 === 0 ? 'math_project' : 'math_paper',
      action: i % 2 === 0 ? 'status' : 'list',
      ok,
      errorCategory: ok ? null : ALLOWED_ERROR_CATEGORIES[i % ALLOWED_ERROR_CATEGORIES.length],
      errorCode: ok ? null : 'SYNTHETIC_BENCH_ERR',
      latencyMs: i % 50,
      idempotentHit: i % 5 === 0,
    });
  }
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 500, `2,000 metric records took ${elapsedMs.toFixed(1)}ms (expected < 500ms non-blocking hot path)`);

  await metrics.flush();
  const q = metrics.query();
  assert.equal(q.summary.totalCalls, 2000);
  assert.equal(q.summary.errorCount, 200);
  assert.equal(q.summary.idempotentHitCount, 400);
});

test('Wave 3A QA Closure R1: single over-threshold batch rotates mid-batch (both 4KB and default 2MiB) with exact order and 0o600 permissions', async (t) => {
  // 1. Small threshold (4,096 B) single batch of 32 events (~5,399 B)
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

  // 2. Default 2 MiB threshold with 16,000 events in one single batch (~2.4 MiB > 2,097,152 B)
  const dirDefault = await makeTempDir(t);
  const mDef = createToolMetrics({ dataDir: dirDefault, persist: true });
  t.after(() => mDef.dispose());
  for (let i = 0; i < 16_000; i += 1) {
    mDef.record({
      tool: 'math_paper',
      action: 'list',
      ok: i % 10 !== 0,
      errorCategory: i % 10 === 0 ? 'invalid_input' : null,
      errorCode: i % 10 === 0 ? 'PAPER_INVALID_INPUT' : null,
      latencyMs: i % 100,
      idempotentHit: false,
      ts: 1_700_000_100_000 + i,
    });
  }
  await mDef.flush();
  const defActive = path.join(dirDefault, 'telemetry', 'tool-metrics.jsonl');
  const defBackup = path.join(dirDefault, 'telemetry', 'tool-metrics.1.jsonl');
  const stDefActive = await fs.stat(defActive);
  const stDefBackup = await fs.stat(defBackup);
  assert.ok(stDefActive.size > 0 && stDefActive.size <= 2 * 1024 * 1024);
  assert.ok(stDefBackup.size > 0 && stDefBackup.size <= 2 * 1024 * 1024);
  const defTotalLines = (await fs.readFile(defBackup, 'utf8')).trim().split('\n').length
    + (await fs.readFile(defActive, 'utf8')).trim().split('\n').length;
  assert.equal(defTotalLines, 16_000, 'Default 2MiB rotation must retain all 16,000 complete lines');
});

test('Wave 3A QA Closure R2: hydrateFromDisk recovers exact min(N_valid, cap) events across trailing newlines, corrupt lines, and rotation', async (t) => {
  // 1. Default 2,000 capacity with event #0 as error -> pre-restart and post-restart stats identical!
  const dir2k = await makeTempDir(t);
  const m1 = createToolMetrics({ dataDir: dir2k, persist: true, maxMemoryEvents: 2000 });
  for (let i = 0; i < 2000; i += 1) {
    const isErr = i % 10 === 0; // Event #0 is an error!
    m1.record({
      tool: 'math_project',
      action: 'status',
      ok: !isErr,
      errorCategory: isErr ? 'recoverable_state' : null,
      errorCode: isErr ? 'PROJECT_HISTORY_UNCONFIRMED' : null,
      latencyMs: (i % 100) + 1,
      idempotentHit: i % 5 === 0,
      ts: 1_700_000_200_000 + i,
    });
  }
  await m1.flush();
  const before = m1.query().summary;
  await m1.dispose();

  const m2 = createToolMetrics({ dataDir: dir2k, persist: true, maxMemoryEvents: 2000 });
  t.after(() => m2.dispose());
  const loaded2k = await m2.hydrateFromDisk();
  assert.equal(loaded2k, 2000, 'Must hydrate all 2,000 valid events without trailing newline stealing a slot');
  const after = m2.query().summary;
  assert.deepEqual(after, before, 'Post-restart statistics must match pre-restart statistics identically');

  // 2. Capacity=16 controlled matrix: N = 15, 16, 17, 32 (normal trailing newline) + corrupt tail line
  for (const count of [15, 16, 17, 32]) {
    const dirN = await makeTempDir(t);
    const writer = createToolMetrics({ dataDir: dirN, persist: true, maxMemoryEvents: 16 });
    for (let i = 0; i < count; i += 1) {
      writer.record({ tool: 'math_goal', action: 'status', ok: true, latencyMs: i + 1, ts: 1_700_000_300_000 + i });
    }
    await writer.flush();
    await writer.dispose();

    const reader = createToolMetrics({ dataDir: dirN, persist: true, maxMemoryEvents: 16 });
    t.after(() => reader.dispose());
    const loaded = await reader.hydrateFromDisk();
    assert.equal(loaded, Math.min(count, 16), `count=${count} with cap=16 must recover ${Math.min(count, 16)}`);
    const q = reader.query();
    assert.equal(q.summary.windowStartTs, 1_700_000_300_000 + Math.max(0, count - 16));
    assert.equal(q.summary.windowEndTs, 1_700_000_300_000 + count - 1);
  }

  // 3. 17 valid events + 1 corrupt line near tail with cap=16 -> must STILL recover 16 valid events!
  const dirCorrupt = await makeTempDir(t);
  await fs.mkdir(path.join(dirCorrupt, 'telemetry'), { recursive: true });
  const corruptLines = [];
  for (let i = 0; i < 17; i += 1) {
    if (i === 15) corruptLines.push('CORRUPT_NON_JSON_LINE');
    corruptLines.push(JSON.stringify({
      ts: 1_700_000_400_000 + i,
      tool: 'math_project',
      action: 'list',
      ok: true,
      errorCategory: null,
      errorCode: null,
      latencyMs: i,
      idempotentHit: false,
    }));
  }
  await fs.writeFile(path.join(dirCorrupt, 'telemetry', 'tool-metrics.jsonl'), `${corruptLines.join('\n')}\n`, 'utf8');
  const mCorrupt = createToolMetrics({ dataDir: dirCorrupt, persist: true, maxMemoryEvents: 16 });
  t.after(() => mCorrupt.dispose());
  assert.equal(await mCorrupt.hydrateFromDisk(), 16, 'Corrupt lines must not consume capacity slots');
  assert.equal(mCorrupt.query().summary.windowStartTs, 1_700_000_400_001);
  assert.equal(mCorrupt.query().summary.windowEndTs, 1_700_000_400_016);

  // 4. Hydration across rotated backup + active file preserves full window in chronological order!
  const dirRot = await makeTempDir(t);
  const mRot1 = createToolMetrics({ dataDir: dirRot, persist: true, maxMemoryEvents: 32, maxFileBytes: 4096 });
  for (let i = 0; i < 32; i += 1) {
    mRot1.record({ tool: 'math_paper', action: 'status', ok: true, latencyMs: i + 1, ts: 1_700_000_500_000 + i });
  }
  await mRot1.flush();
  const beforeRot = mRot1.query().summary;
  await mRot1.dispose();

  const mRot2 = createToolMetrics({ dataDir: dirRot, persist: true, maxMemoryEvents: 32, maxFileBytes: 4096 });
  t.after(() => mRot2.dispose());
  assert.equal(await mRot2.hydrateFromDisk(), 32);
  assert.deepEqual(mRot2.query().summary, beforeRot);
});
