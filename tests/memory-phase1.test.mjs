import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { RESEARCH_ROLE_TOOLS, researchAppToolNames } from '../packages/hana-math/research-bindings.mjs';
import { normalizeProjectCoreArguments } from '../packages/hana-math/project-core-access.mjs';
import { ensureProjectMainGoalTools, readProjectMainRecoveryReadiness } from '../packages/hana-math/project-main-session.mjs';
import { workerObservationMatches } from '../packages/hana-math/research/primitives.mjs';
import { createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';

const executeFile = promisify(execFile);
const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const FID = '0123456789abcdef';
const CTX = { sessionPath: '/fixture/origin.jsonl', messageId: null, messageText: null, callToken: 'tok-fixture' };

async function toolsFixture(t, { nativeProjects = true } = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-phase1-tools-')));
  const tools = new Map(), calls = [];
  const replies = {};
  let registration;
  t.after(async () => { await registration?.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const record = (method, args, ctx, fallback = { ok: true }) => {
    calls.push({ method, args: structuredClone(args), context: ctx });
    return Object.hasOwn(replies, method) ? structuredClone(replies[method]) : structuredClone(fallback);
  };
  const service = {
    async recordSubmissionInputRejection() { return false; },
    async run(a, c) { return record('run', a, c); },
    async status(a, c) { return record('status', a, c); },
    async setupStatus(a, c) { return record('setupStatus', a, c); },
    async setToolMode(a, b, d, c) { return record('setToolMode', { a, b, d }, c); },
    async result(a, b, c) { return record('result', { a, b }, c); },
    async stop(a, c) { return record('stop', a, c); },
    async invoke(name, args, ctx) { return record(name, args, ctx, { applied: true }); },
  };
  const projects = {
    async handles() { return true; },
    async create(a, c) { return record('project.create', a, c); },
    async list(c) { return record('project.list', {}, c); },
    async status(a, c) { return record('project.status', a, c); },
    async assign(a, c) { return record('project.assign', a, c); },
    async start(a, c) { return record('project.start', a, c); },
    async stop(a, c) { return record('project.stop', a, c); },
    async result(a, c) { return record('project.result', a, c); },
    async invoke(name, args, ctx) { return record(`project.${name}`, args, ctx, { applied: true }); },
    async goal(a, b, c) { return record('goal', { a, b }, c); },
    async mainGoal(a, b, c) { return record('mainGoal', { a, b }, c); },
  };
  const sdk = {
    dataDir,
    tools: { async register(tool) { tools.set(tool.name, tool); return () => {}; } },
    resources: { async stage() { assert.fail('unexpected stage'); } },
  };
  registration = await registerMathResearch(sdk, service, nativeProjects ? projects : undefined);
  const execute = (name, input, ctx = CTX) => tools.get(name).execute({ ...input, context: ctx });
  return { tools, calls, replies, execute };
}

test('Phase 1 tool schemas, validation, routing, and 32 KiB gm_get guardrail', async (t) => {
  const f = await toolsFixture(t, { nativeProjects: true });

  // verification is excluded from gm_add, gm_search, gm_recent
  for (const [tool, input] of [
    ['gm_add', { kind: 'verification', claim: 'cannot add verification' }],
    ['gm_search', { query: 'test', kinds: ['verification'] }],
    ['gm_recent', { kinds: ['verification'] }],
  ]) {
    const res = await f.execute(tool, input);
    assert.equal(res.isError, true, `${tool} should reject verification`);
    assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(f.calls.length, 0);

  // gm_recent and gm_get route through PROJECT_MAIN_TOOLS and carry readOnly sessionPermission
  assert.deepEqual(f.tools.get('gm_recent').sessionPermission, { readOnly: true });
  assert.deepEqual(f.tools.get('gm_get').sessionPermission, { readOnly: true });
  assert.equal((await f.execute('gm_recent', { limit: 15, author: 'worker-1', subgoal: 'sg-1', before_id: FID, include_verified: true })).isError, false);
  assert.equal(f.calls.at(-1).method, 'project.gm_recent');
  assert.deepEqual(f.calls.at(-1).args, { limit: 15, author: 'worker-1', subgoal: 'sg-1', before_id: FID, include_verified: true });

  // gm_recent clamps oversized limit (51 -> 50) via tool-normalizer and rejects malformed inputs
  assert.equal((await f.execute('gm_recent', { limit: 51 })).isError, false);
  assert.deepEqual(f.calls.at(-1).args, { limit: 50 });
  for (const bad of [{ limit: 0 }, { before_id: 'not-hex' }, { author: '   ' }, { include_verified: 'yes' }]) {
    const res = await f.execute('gm_recent', bad);
    assert.equal(res.isError, true);
    assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }

  // gm_get enforces 16-hex ID and 32 KiB response limit
  assert.equal((await f.execute('gm_get', { id: 'bad' })).isError, true);
  f.replies['project.gm_get'] = { entry: { id: FID, kind: 'direction', claim: 'ok', evidence: 'short' } };
  assert.equal((await f.execute('gm_get', { id: FID })).isError, false);
  f.replies['project.gm_get'] = { entry: { id: FID, kind: 'direction', claim: 'big', evidence: 'X'.repeat(33000) } };
  const tooBig = await f.execute('gm_get', { id: FID });
  assert.equal(tooBig.isError, true);
  assert.equal(tooBig.details.error.code, 'GM_GET_TEXT_LIMIT');
  assert.match(tooBig.details.error.message, /32 KiB/);

  // math_local_memory supports paginated read and search
  const fWorker = await toolsFixture(t, { nativeProjects: false });
  assert.equal((await fWorker.execute('math_local_memory', { action: 'read', limit: 25, offset: 5 })).isError, false);
  assert.deepEqual(fWorker.calls.at(-1), { method: 'math_local_memory', args: { action: 'read', limit: 25, offset: 5 }, context: CTX });
  assert.equal((await fWorker.execute('math_local_memory', { action: 'search', query: '筛法 \\zeta', limit: 10 })).isError, false);
  assert.deepEqual(fWorker.calls.at(-1), { method: 'math_local_memory', args: { action: 'search', query: '筛法 \\zeta', limit: 10 }, context: CTX });
  for (const action of ['read', 'search']) for (const limit of [undefined, null, 0, 50, 51, 100, 101]) {
    const result = await fWorker.execute('math_local_memory', { action, ...(action === 'search' ? { query: 'x' } : {}),
      ...(limit === undefined ? {} : { limit }) });
    assert.equal(result.isError, limit != null && (limit < 1 || limit > (action === 'read' ? 100 : 50)));
    if (!result.isError) assert.equal(fWorker.calls.at(-1).args.limit, limit ?? undefined);
  }
  for (const bad of [
    { action: 'read', query: 'progress' }, { action: 'search', query: 'ok', text: 'unused' },
    { action: 'append', text: 'ok', offset: 0 },
    { action: 'read', cursor: 'n1_0_' + 'a'.repeat(64), limit: 20 },
    { action: 'read', limit: 0 },
    { action: 'read', offset: -1 },
    { action: 'read', path: 'foreign' },
    { action: 'search' },
    { action: 'search', query: '   ' },
    { action: 'search', query: 'ok', limit: 51 },
    { action: 'append', query: 'unused', limit: 5, offset: 0 },
  ]) {
    const res = await fWorker.execute('math_local_memory', bad);
    assert.equal(res.isError, true, JSON.stringify(bad));
    assert.equal(res.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
});

test('Phase 1 role table and project-core-access isolate verifier and allow main/worker gm_recent & gm_get', () => {
  assert.ok(RESEARCH_ROLE_TOOLS.main.includes('gm_recent'));
  assert.ok(RESEARCH_ROLE_TOOLS.main.includes('gm_get'));
  assert.ok(RESEARCH_ROLE_TOOLS.worker.includes('gm_recent'));
  assert.ok(RESEARCH_ROLE_TOOLS.worker.includes('gm_get'));
  assert.equal(researchAppToolNames('verifier').includes('gm_recent'), false);
  assert.equal(researchAppToolNames('verifier').includes('gm_get'), false);

  assert.deepEqual(normalizeProjectCoreArguments('gm_recent', { limit: 10, kinds: ['direction'] }), { limit: 10, kinds: ['direction'] });
  assert.deepEqual(normalizeProjectCoreArguments('gm_get', { id: FID }), { id: FID });
  assert.deepEqual(normalizeProjectCoreArguments('gm_search', { query: 'q', include_verified: true }), { query: 'q', include_verified: true });
  assert.throws(() => normalizeProjectCoreArguments('local_memory_search', { query: 'q' }), { code: 'PROJECT_CORE_FORBIDDEN_OPERATION' });
});

test('Legacy Main sessions recover after replacing unrestricted read and upgrading memory tools', async () => {
  const model = { provider: 'fixture-provider', id: 'fixture-model' };
  const builtins = ['read', 'web_search', 'web_fetch', 'subagent', 'subagent_reply', 'subagent_message', 'subagent_close', 'wait_for_tasks', 'current_status', 'loop_control'];
  const legacyApp = ['gm_add', 'gm_search', 'fact_search', 'fact_revoke', 'search_arxiv_theorems', 'math_assign', 'math_project', 'math_goal_main'];
  const currentApp = [...researchAppToolNames('main'), 'math_project_main', 'math_goal_main'];
  const legacyRequested = [...builtins, ...legacyApp];
  const currentRequested = [...builtins.filter(name => name !== 'read'), ...currentApp];
  let liveTools = [...legacyRequested];
  const setCalls = [];
  const identity = {
    sessionId: 'legacy-main-1', path: '/fixture/legacy-main.jsonl', agentId: 'hana-math-main',
    cwd: '/fixture/projects/legacy/main', namespace: 'home', ownerPluginId: 'hana-math', visibility: 'public',
  };
  const profiles = {
    async getRoleModel() { return { role: 'main', agentId: identity.agentId, model, source: 'saved-role', instanceState: 'active' }; },
    async getRoleToolStatus() { return { role: 'main', agentId: identity.agentId, resolvedMode: 'full', appEnabled: true, disabledTools: [] }; },
  };
  const sdk = createAppSdk({
    dataDir: '/fixture/data', models: {}, hooks: {}, media: {}, providers: {}, storage: { global: {}, agent: () => ({}) },
    tools: { async list() { return currentApp.map(name => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } })); } },
    bus: {
      async request(verb, input) {
        if (verb === 'model:list') return { models: [model] };
        if (verb === 'session:get') return { session: { ...identity, modelId: null, sessionKind: 'math-project:legacy' } };
        if (verb === 'session:list') {
          const { namespace: _, ...row } = identity;
          return { sessions: [{ ...row, modelId: null, kind: 'math-project:legacy', lifecycle: 'active' }] };
        }
        if (verb === 'session:context') return { sessionId: identity.sessionId, model, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
        if (verb === 'session:tool-selection') return { sessionId: identity.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
        if (verb === 'session:set-active-tools') {
          setCalls.push([...input.toolNames]);
          liveTools = [...input.toolNames];
          return { sessionId: identity.sessionId, toolNames: [...liveTools], effective: 'current', pendingToolNames: null };
        }
        assert.fail(`Unexpected bus verb: ${verb}`);
      },
    },
  });
  const legacyBinding = {
    ...identity, state: 'ready', identityConfirmed: true, sessionPath: identity.path, kind: 'math-project:legacy',
    model, sessionModel: model,
    toolSelection: { sessionId: identity.sessionId, requested: legacyRequested, resolved: [...legacyRequested], effective: 'current', pendingToolNames: null },
  };

  // Observation cannot replace a legacy file tool or authorize a new turn.
  await assert.rejects(readProjectMainRecoveryReadiness(sdk, { profiles, binding: legacyBinding }), { code: 'TOOL_SELECTION_UNCONFIRMED' });
  assert.equal(setCalls.length, 0);

  // ensureProjectMainGoalTools upgrades the session to include gm_recent & gm_get
  const ensured = await ensureProjectMainGoalTools(sdk, { profiles, binding: legacyBinding });
  assert.equal(ensured.state, 'ready');
  assert.equal(setCalls.length, 1);
  assert.deepEqual(setCalls[0], currentRequested);
  assert.deepEqual(await readProjectMainRecoveryReadiness(sdk, {
    profiles, binding: { ...legacyBinding, toolSelection: ensured.selection },
  }), { ready: true });
  assert.ok(ensured.selection.requested.includes('gm_recent'));
  assert.ok(ensured.selection.requested.includes('gm_get'));
});

test('Phase 1 end-to-end through Node research-runtime -> real Python Core research_entry.py', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-phase1-core-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'install'), dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir);
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  await fs.copyFile(path.join(REPO, 'packages/hana-math/runtime/research_entry.py'), path.join(packageRoot, 'runtime/research_entry.py'));
  await fs.cp(path.join(REPO, 'engine/src'), path.join(packageRoot, 'engine/src'), {
    recursive: true, filter: src => !src.includes('__pycache__') && !src.endsWith('.pyc'),
  });
  await fs.mkdir(path.join(packageRoot, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'dependencies/python/bin/python3'), 'placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3',
  }));
  const states = new Map();
  const sdk = {
    dataDir,
    runtime: {
      async start(input) {
        const request = JSON.parse(await fs.readFile(input.args[4], 'utf8'));
        const { code } = await executeFile('python3.12', input.args, { cwd: input.cwd }).then(() => ({ code: 0 }), err => ({ code: err.code ?? 1 }));
        const info = { runtimeId: request.requestId, state: 'exited', exitCode: code, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
        states.set(info.runtimeId, info);
        return info;
      },
      async get(id) { return states.get(id); },
      async watch(id) {
        const info = states.get(id);
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'state', runtime: info }) + '\n'));
            controller.close();
          },
        }));
      },
      async stop(id) { return states.get(id); },
    },
  };
  const bridge = createResearchRuntime(sdk, { packageRoot, platform: 'darwin', arch: 'arm64', timeoutMs: 20000, cleanupTimeoutMs: 5000 });
  t.after(() => bridge.dispose());

  const mainBinding = { projectId: 'project-p1', runId: 'run-main', role: 'main', author: 'main' };
  const w1Binding = { projectId: 'project-p1', runId: 'run-w1', role: 'worker', author: 'worker-1', workerId: 'worker-1' };
  const w2Binding = { projectId: 'project-p1', runId: 'run-w2', role: 'worker', author: 'worker-2', workerId: 'worker-2' };

  // 1. Overwrite kinds expose only latest 1; gm_search returns compact summary (Chinese + LaTeX, no evidence, no JSON key noise)
  await bridge.call(mainBinding, 'gm_add', { kind: 'master_guidance', claim: '旧策略指导 oldpolicyv1' });
  const latestG = await bridge.call(mainBinding, 'gm_add', { kind: 'master_guidance', claim: '新策略指导 newpolicyv2' });
  const draft = await bridge.call(w1Binding, 'gm_add', {
    kind: 'conclusion',
    claim: '关于大筛法与 \\zeta(s) 的候选引理',
    evidence: '完整证明正文，包含 uniquedetailtoken 与 λ ∈ ℝ 的精细估计。',
    links: { subgoal: 'sg-demo' },
  });

  const searchHit = await bridge.call(w1Binding, 'gm_search', { query: '大筛法 \\zeta uniquedetailtoken' });
  assert.equal(Object.hasOwn(searchHit.results_by_kind, 'verification'), false);
  assert.equal(searchHit.results_by_kind.conclusion.count, 1);
  const summary = searchHit.results_by_kind.conclusion.results[0].entry;
  assert.equal(summary.id, draft.id);
  assert.equal(Object.hasOwn(summary, 'evidence'), false);
  assert.match(summary.claim_preview, /大筛法/);
  assert.equal((await bridge.call(w1Binding, 'gm_search', { query: 'oldpolicyv1' })).results_by_kind.master_guidance.count, 0);
  assert.equal((await bridge.call(w1Binding, 'gm_search', { query: 'timestamp_utc' })).results_by_kind.conclusion.count, 0);

  // 2. gm_recent pagination & subgoal filter + gm_get full read
  const r1 = await bridge.call(mainBinding, 'gm_recent', { limit: 1 });
  assert.equal(r1.total, 2); // draft + latest master_guidance only
  assert.equal(r1.has_more, true);
  assert.equal(r1.entries[0].id, draft.id);
  const r2 = await bridge.call(mainBinding, 'gm_recent', { limit: 1, before_id: r1.next_before_id });
  assert.deepEqual(r2.entries.map(e => e.id), [latestG.id]);
  assert.equal(r2.has_more, false);
  assert.deepEqual((await bridge.call(mainBinding, 'gm_recent', { subgoal: 'sg-demo' })).entries.map(e => e.id), [draft.id]);

  const full = await bridge.call(mainBinding, 'gm_get', { id: draft.id });
  assert.match(full.entry.evidence, /uniquedetailtoken/);

  // 3. Rejected fact_submit logs verification on disk (hidden from gm_*), auto-records to submitter local_memory
  const cand = {
    statement: '关于大筛法与 \\zeta(s) 的候选引理',
    proof: 'Opaque synthetic proof payload with distinct software fixture tokens for verification.',
    source_id: draft.id,
  };
  const prepWrong = await bridge.call(w1Binding, 'prepare_submission', cand);
  const wrongRes = await bridge.call(w1Binding, 'fact_submit', cand, {
    candidateDigest: prepWrong.candidateDigest,
    predecessorDigests: prepWrong.predecessorDigests,
    verifierSessionId: 'verifier-fixture',
    report: {
      verdict: 'wrong',
      verification_report: { summary: '边界条件缺失', critical_errors: [{ location: 'step 1', issue: '缺少收敛性假设' }], gaps: [] },
      repair_hints: '补充 \\zeta(s) 收敛性边界估计',
    },
  });
  assert.equal(wrongRes.accepted, false);
  const w1Notes = await bridge.call(w1Binding, 'local_memory_read', { limit: 10, offset: 0 });
  assert.equal(w1Notes.total, 1);
  assert.equal(w1Notes.entries[0].kind, 'verification_wrong');
  assert.equal((await bridge.call(w2Binding, 'local_memory_read', {})).total, 0);
  const w1Search = await bridge.call(w1Binding, 'local_memory_search', { query: '收敛性 \\zeta' });
  assert.equal(w1Search.count, 1);

  // 4. Accepted fact_submit with source_id auto-marks verified and folds from default gm_search/gm_recent
  const prepOk = await bridge.call(w1Binding, 'prepare_submission', cand);
  const okRes = await bridge.call(w1Binding, 'fact_submit', cand, {
    candidateDigest: prepOk.candidateDigest,
    predecessorDigests: prepOk.predecessorDigests,
    verifierSessionId: 'verifier-fixture',
    report: {
      verdict: 'correct',
      verification_report: { summary: 'verified synthetic fixture', critical_errors: [], gaps: [] },
      repair_hints: '',
    },
  });
  assert.equal(okRes.accepted, true);
  assert.equal((await bridge.call(mainBinding, 'gm_search', { query: '大筛法' })).results_by_kind.conclusion.count, 0);
  assert.equal((await bridge.call(mainBinding, 'gm_recent', { subgoal: 'sg-demo' })).entries.length, 0);
  const promoted = await bridge.call(mainBinding, 'gm_get', { id: draft.id });
  assert.equal(promoted.entry.status, 'verified');
  assert.equal(promoted.entry.fact_id, okRes.fact_id);
  const incRecent = await bridge.call(mainBinding, 'gm_recent', { subgoal: 'sg-demo', include_verified: true });
  assert.equal(incRecent.entries.length, 1);
  assert.equal(incRecent.entries[0].status, 'verified');

  // Exercise actual App schemas, Core dispatch, readback validation and serialized tool text.
  const bridgeTools = new Map();
  let reader = w1Binding;
  const api = await registerMathResearch({ dataDir,
    tools: { async register(tool) { bridgeTools.set(tool.name, tool); return () => {}; } },
  }, {
    ...Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection']
      .map(name => [name, () => assert.fail('unexpected ' + name)])),
    async invoke(name, input) {
      const { action, ...rest } = input;
      const op = name === 'math_local_memory' ? 'local_memory_' + action : name;
      const result = await bridge.call(reader, op, rest);
      if (reader.role === 'worker' && op !== 'local_memory_append') {
        assert.ok(workerObservationMatches(op, rest, result), op);
        assert.equal(workerObservationMatches(op, rest, { ...result, unrelated: 'field' }), false);
      }
      return result;
    },
  });
  t.after(() => api.dispose());
  const read = async (name, args) => {
    const result = await bridgeTools.get(name).execute({ context: CTX, ...args });
    const payload = result.content[0].text;
    assert.ok(Buffer.byteLength(payload) <= 32768, name);
    assert.equal(result.isError, false, payload.slice(0, 300));
    assert.deepEqual(JSON.parse(payload), result.details);
    return result.details;
  };
  const collect = async (name, args) => {
    const pages = [];
    let cursor = null;
    do {
      const value = await read(name, name === 'math_local_memory' && cursor ? { action: 'read', cursor } : { ...args, cursor });
      assert.equal(value.complete, false);
      assert.equal(value.hasMore, value.nextCursor !== null);
      if (pages.length) assert.equal(value.version, pages[0].version);
      pages.push(value);
      cursor = value.nextCursor;
    } while (cursor);
    return pages;
  };
  const long = 'START\n' + '"Σ\\Gamma 中文"\n'.repeat(1800) + 'condition H\u2028and K\u2029' + 'a'.repeat(40000) + 'END';
  const id = (await bridge.call(w1Binding, 'gm_add', { kind: 'proof_attempt', claim: 'claim', evidence: long })).id;
  for (reader of [mainBinding, w2Binding]) {
    const pages = await collect('gm_get', { id });
    assert.equal(pages[0].fragment.fields.claim, 'claim');
    assert.equal(pages.map(p => p.fragment.text).join(''), long);
  }
  reader = w1Binding;
  await read('math_local_memory', { action: 'append', text: long });
  const hits = await read('math_local_memory', { action: 'search', query: 'condition' });
  assert.ok(hits.results[0].excerptOnly);
  assert.match(hits.results[0].matchExcerpt, /condition H/);
  const pages = await collect('math_local_memory', { action: 'read', limit: 10 });
  assert.equal(pages[0].nextOffset, 1);
  assert.equal(pages.map(p => p.fragment.text).join(''), long);
  const startCursor = hits.results[0].startCursor;
  await read('math_local_memory', { action: 'append', text: 'next round' });
  const resumed = await read('math_local_memory', { action: 'read', cursor: startCursor });
  assert.equal(resumed.version, pages[0].version);
  assert.ok(resumed.fragment.text.startsWith('START'));
  reader = w2Binding;
  const denied = await bridgeTools.get('math_local_memory').execute({ action: 'read', cursor: startCursor, context: CTX });
  assert.equal(denied.isError, true);
  assert.doesNotMatch(denied.content[0].text, /condition H/);

  const facts = path.join(dataDir, 'context/projects/project-p1/shared/fact_graph/facts');
  const originals = new Map();
  for (let i = 0; i < 10; i++) {
    const fid = i.toString(16).padStart(16, '0');
    const body = 'conormal ' + 'a'.repeat(3240) + '\n## Hypotheses\ncondition ' + i;
    originals.set(fid, body);
    await fs.writeFile(path.join(facts, fid + '.md'), '---\nfact_id: ' + fid + '\npredecessors: []\n---\n\n## statement\n' + body + '\n\n## proof\nPRIVATE_PROOF_' + fid + '\n');
  }
  const found = await collect('fact_search', { query: 'conormal', limit: 10 });
  assert.equal(found.flatMap(p => p.results).length, 10);
  assert.deepEqual(new Map(found.flatMap(p => p.results).map(r => [r.fact_id, r.statement])), originals);
  const roots = [...originals.keys()];
  const structure = await read('fact_closure', { fact_ids: roots });
  assert.deepEqual(structure.closure, roots);
  assert.ok(structure.nodes.every(n => !('statement' in n) && !('statement_preview' in n)));
  const complete = await collect('fact_closure', { fact_ids: roots, mode: 'full' });
  assert.deepEqual(complete.flatMap(p => p.closure), roots);
  assert.deepEqual(complete.flatMap(p => p.nodes.map(n => n.statement)), [...originals.values()]);
  const comparison = await read('fact_diff', { left: roots, right: roots.slice(1) });
  assert.deepEqual(comparison.left_only, [roots[0]]);
  const maps = await collect('fact_graph_map', { mode: 'full' });
  assert.equal(maps.flatMap(p => p.facts).length, 11);
  assert.doesNotMatch(JSON.stringify(maps), /PRIVATE_PROOF/);
  const near = await read('graph_neighbors', { anchorId: roots[0], view: 'dependencies', depth: 3000 });
  assert.equal(near.anchor.node.hop, 0);
  assert.equal(near.anchor.node.statement, originals.get(roots[0]));
  assert.deepEqual(near.facts, []);

  reader = { ...w2Binding, projectId: 'project-scores' };
  const dir = path.join(dataDir, 'context/projects/project-scores/shared/fact_graph/facts');
  await fs.mkdir(dir, { recursive: true });
  const ids = Array.from({ length: 128 }, (_, i) => i.toString(16).padStart(16, '0'));
  const last = 'needle' + ' x'.repeat(20000);
  for (const id of ids) {
    const statement = id === ids.at(-1) ? last : 'needle';
    await fs.writeFile(path.join(dir, id + '.md'),
      `---\nfact_id: ${id}\npredecessors: []\n---\n\n## statement\n${statement}\n\n## proof\nfixture\n`);
  }
  const ranked = await collect('fact_search', { query: 'needle', limit: 128 });
  assert.deepEqual(ranked.flatMap(p => p.results.map(r => r.fact_id)), ids.slice(0, -1));
  const fragments = ranked.filter(p => p.fragment).map(p => p.fragment);
  assert.equal(fragments[0].fields.fact_id, ids.at(-1));
  assert.ok(fragments[0].fields.score > 0 && fragments[0].fields.score < 0.0001);
  assert.equal(fragments.map(f => f.text).join(''), last);
});
