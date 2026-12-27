import { createPackagedRuntime } from './helpers/proof-runtime-fixture.mjs';
import { workerObservationMatches } from '../packages/hana-math/research/primitives.mjs';
import test from 'node:test';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { AppSdkError } from '../packages/hana-math/sdk/app-contract/sdk-error.js';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
const FID = '0123456789abcdef', PRED = 'fedcba9876543210';
const RUN = 'run-fixture', PROJECT = 'project-fixture';
const TEXT = 256 * 1024, TOTAL = 1024 * 1024;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const context = { sessionPath: '/fixture/origin-a.jsonl', messageId: null, messageText: null, callToken: 'host-token-fixture-a' };
const other = { ...context, sessionPath: '/fixture/origin-b.jsonl', callToken: 'host-token-fixture-b' };
const correct = { verification_report: { summary: 'Software fixture report', critical_errors: [], gaps: [] }, verdict: 'correct', repair_hints: '' };
const valid = {
  math_material_read: { path: 'PROBLEM.md' },
  math_research: { action: 'run', problem: 'Software fixture only; no mathematics.' },
  fact_submit: { title: 'Fixture', statement: 'Fixture statement', proof: 'Fixture proof only' },
  fact_search: { query: 'Fixture' }, fact_get: { factId: FID }, verifier_fact_get: { factId: FID },
  search_arxiv_theorems: { query: 'Software fixture only' }, math_verification_report: correct, math_coverage_report: correct,
};
const request = { action: 'result', runId: RUN, factId: FID };
const markdown = (body = 'Fixture proof only.\r\nOriginal bytes remain unchanged.\n') => `---\nfact_id: ${FID}\nproblem_id: ${PROJECT}\nauthor: fixture-author\npredecessors: [${PRED}]\n---\n\n## statement\nFixture statement only.\n\n## proof\n${body}`;
function deferred() { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; }
const turn = () => new Promise(setImmediate);
async function until(predicate) { for (let n = 0; n < 5000; n++) { if (predicate()) return; await turn(); } assert.fail('Fixture did not settle'); }
async function fixture(t, { nativeProjects = false } = {}) {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-research-tools-')));
  const tools = new Map(), removed = [], calls = [], stages = [], host = new AsyncLocalStorage();
  // Business calls remain separate from the code-only rejection metadata hook.
  const rejectionCalls = [], rejectionRecords = [];
  const controls = { replies: {}, stageError: null, stageReceipt: null, stageGate: null,
    rejectionAuthorized: false, rejectionError: null, rejectionGate: null };
  let registration;
  t.after(async () => { await registration?.dispose(); await fs.rm(dataDir, { recursive: true, force: true }); });
  const value = { runId: RUN, projectId: PROJECT, fact: { fact_id: FID, markdown: markdown(), predecessors: [PRED] }, metadata: { state: 'finished', wholeProblemVerified: false } };
  function record(method, args, ctx, fallback) {
    calls.push({ method, args: structuredClone(args), context: ctx });
    if (controls.serviceError) throw controls.serviceError;
    return Object.hasOwn(controls.replies, method) ? structuredClone(controls.replies[method]) : structuredClone(fallback);
  }
  const service = {
    async recordSubmissionInputRejection(...args) {
      assert.equal(args.length, 2); const [ctx, code] = args;
      assert.match(code, /^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
      rejectionCalls.push({ context: ctx, code });
      if (controls.rejectionGate) await controls.rejectionGate;
      if (controls.rejectionError) throw controls.rejectionError;
      if (!controls.rejectionAuthorized) return false;
      rejectionRecords.push({ code }); return true;
    },
    async run(input, ctx) { return record('run', input, ctx, { runId: RUN, projectId: null, state: 'queued', pending: true }); },
    async setupStatus(runId, ctx) { return record('setupStatus', { runId }, ctx, { runId, roles: [], capabilities: [] }); },
    async setToolMode(runId, role, toolMode, ctx) { return record('setToolMode', { runId, role, toolMode }, ctx, { runId, saved: true }); },
    async status(runId, ctx) { return record('status', { runId }, ctx, { runId, state: 'running' }); },
    async result(runId, factId, ctx, options = {}) { return record('result', { runId, factId, ...(Object.keys(options).length ? { options } : {}) }, ctx, factId ? value : { runId, projectId: PROJECT, ...fixtureFactPage([{ fact_id: FID, predecessors: [PRED] }], options, PROJECT) }); },
    async stop(runId, ctx) { return record('stop', { runId }, ctx, { runId, state: 'stopped', abortOutcome: 'aborted' }); },
    async invoke(name, input, ctx) { return record(name, input, ctx, name === 'fact_submit' ? { pending: true, accepted: false, submissionId: 'submission-fixture' } : { applied: true }); },
  };
  // Routing fixtures only: these stubs do not prove ProjectService authorization.
  const projectValue = { projectId: PROJECT, fact: value.fact };
  const projects = {
    async handlesRefiner() { return false; },
    async handles(ctx) {
      calls.push({ method: 'project.handles', args: {}, context: ctx });
      if (controls.routeError) throw controls.routeError;
      if (controls.routeGate) await controls.routeGate;
      return Object.hasOwn(controls, 'handled') ? controls.handled : true;
    },
    async create(input, ctx) { return record('project.create', input, ctx, { projectId: PROJECT, state: 'ready' }); },
    async list(ctx) { return record('project.list', {}, ctx, { projects: [] }); },
    async status(projectId, ctx) { return record('project.status', { projectId }, ctx, { projectId, state: 'ready' }); },
    async stop(input, ctx) { return record('project.stop', input, ctx, { projectId: PROJECT, state: 'stopped' }); },
    async recheck(input, ctx) { return record('project.recheck', input, ctx, { ...input, state: 'unknown', code: 'RECHECK_NOT_NEEDED' }); },
    async result(input, ctx) { return record('project.result', input, ctx, input.factId ? projectValue : { projectId: PROJECT, ...fixtureFactPage([{ fact_id: FID, predecessors: [PRED] }], Object.fromEntries(['cursor', 'limit'].filter(k => Object.hasOwn(input, k)).map(k => [k, input[k]])), PROJECT) }); },
    async graph(input, ctx) { return record('project.graph', input, ctx, { projectId: PROJECT, capturedAt: 123456,
      asOf: fixtureFactPage([], {}, PROJECT).page.asOf, private: 'PRIVATE_BODY',
      facts: [{ ...fixtureFactPage([{ fact_id: FID, predecessors: [PRED] }], {}, PROJECT).facts[0], proof: 'PRIVATE_PROOF' }] }); },
    async summary(input, ctx) { return record('project.summary', input, ctx, { projectId: PROJECT, language: input.language ?? 'English', state: 'queued', reportId: 'report-01234567-89ab-cdef-0123-456789abcdef', taskId: 'task-fixture' }); },
    async summaryStatus(input, ctx) { return record('project.summary_status', input, ctx, { projectId: PROJECT, reportId: input.reportId, state: 'queued' }); },
    async summaryResult(input, ctx) { return record('project.summary_result', input, ctx, { saved: true, state: 'completed', report: '# Fixture' }); },
    async summaryStop(input, ctx) { return record('project.summary_stop', input, ctx, { reportId: input.reportId, state: 'stopped' }); },
    async verificationReads(input, ctx) { return record('project.verification_reads', input, ctx, { schemaVersion: 1, action: 'verification_reads', kind: 'verification_reads', ...input,
      source: 'host-session-entries', coverage: 'unavailable', coverageScope: 'returned-active-branch', verifierSessionId: null, predecessors: [], reasons: ['ENTRIES_UNSUPPORTED'], verdictTiming: 'not-established', currentGraphValidity: 'not-queried', hostMaterializationBounded: false }); },
    async invoke(name, input, ctx) { return record(`project.${name}`, input, ctx, { applied: true }); },
    async goal(action, input, ctx) { return record(`goal.${action}`, input, ctx, { projectId: PROJECT, managed: true, state: 'active' }); },
    async invokeObjective(name, input, ctx) { return record(`objective.${name}`, input, ctx, { applied: true }); },
  };
  const sdk = { dataDir,
    tools: { async register(tool) { assert.equal(tools.has(tool.name), false); tools.set(tool.name, tool); return () => { removed.push(tool.name); }; } },
    resources: { async stage(input) {
      const ctx = host.getStore(); assert.ok(ctx?.callToken); assert.equal(Object.hasOwn(input, 'callToken'), false);
      assert.deepEqual(Object.keys(input).sort(), ['deliverAs', 'mime', 'name', 'path']);
      const bytes = await fs.readFile(input.path); const index = stages.length + 1;
      stages.push({ input, bytes, context: ctx });
      if (controls.stageGate) await controls.stageGate;
      if (controls.stageError) throw controls.stageError;
      return controls.stageReceipt ?? { file: { id: `file-${index}`, size: bytes.length, sha256: sha(bytes) }, mediaItem: null,
        resource: { kind: 'session-file', fileId: `file-${index}`, sessionId: ctx.sessionPath === context.sessionPath ? 'session-a' : 'session-b' } };
    } },
  };
  registration = await registerMathResearch(sdk, service, nativeProjects ? projects : undefined);
  const execute = (name, input, ctx = context) => host.run(ctx, () => tools.get(name).execute({ ...input, context: ctx }));
  return { sdk, service, projects, projectValue, registration, tools, removed, calls, stages, controls, dataDir, value, execute, rejectionCalls, rejectionRecords };
}
function resultText(reply) { assert.deepEqual(reply.content.map((part) => part.type), ['text']); return JSON.parse(reply.content[0].text); }

test('native graph exports an offline HTML index using real invocation context and never asks for proofs', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const result = await f.execute('math_project', { action: 'graph', projectId: PROJECT });
  assert.equal(result.isError, false, JSON.stringify(result.details));
  assert.equal(result.details.previewOnly, true); assert.equal(result.details.facts, 1); assert.equal(result.details.edges, 1);
  assert.equal(result.details.fileId, 'file-1'); assert.equal(f.stages.length, 1);
  assert.equal(f.stages[0].input.mime, 'text/html'); assert.equal(f.stages[0].context, context);
  assert.equal(f.calls.at(-1).method, 'project.graph'); assert.equal(f.calls.at(-1).context, context);
  assert.equal(f.calls.some(c => c.method === 'result' || c.method === 'project.result'), false);
  const html = f.stages[0].bytes.toString();
  assert.ok(html.includes(FID) && html.includes(PRED));
  assert.doesNotMatch(html, /PRIVATE_BODY|PRIVATE_PROOF/);
  assert.match(html, /connect-src 'none'/);

});
test('graph permission denial or unknown attachment receipt remains failure with no mutation fallback', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.controls.serviceError = Object.assign(new Error('opaque denied'), { code: 'PROJECT_OWNER_DENIED' });
  const denied = await f.execute('math_project', { action: 'graph', projectId: PROJECT });
  assert.equal(denied.isError, true); assert.equal(denied.details.error.code, 'PROJECT_OWNER_DENIED'); assert.equal(f.stages.length, 0);
  f.controls.serviceError = null; f.controls.stageReceipt = { ok: true };
  const unknown = await f.execute('math_project', { action: 'graph', projectId: PROJECT });
  assert.equal(unknown.isError, true); assert.equal(unknown.details.error.code, 'PROJECT_GRAPH_STAGE_UNCONFIRMED');
  assert.equal(Object.hasOwn(unknown.details, 'fileId'), false);
});

test('researcher failures direct the caller to the Director or to check an uncertain save', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const args = { action: 'update', romanName: 'Iris', expectedRevision: 1, cost: 2 };
  f.projects.researcher = async () => { throw Object.assign(new Error('PRIVATE'), { code: 'CALLER_UNBOUND' }); };
  const unbound = (await f.execute('math_researcher', args)).details.error;
  assert.equal(unbound.category, 'permission_denied');
  assert.match(unbound.message, /Director/);
  for (const code of ['MODEL_CATALOG_INVALID', 'INVALID_MODEL_CATALOG']) {
    f.projects.researcher = async () => { throw Object.assign(new Error('PRIVATE'), { code }); };
    const error = (await f.execute('math_researcher', { ...args, model: { provider: 'p', id: 'm' } })).details.error;
    assert.equal(error.code, code);
    assert.equal(error.category, 'invalid_input');
    assert.match(error.message, /model/i);
    assert.doesNotMatch(error.message, /could not be confirmed|PRIVATE/);
  }
  f.projects.researcher = async () => { throw new Error('PRIVATE'); };
  const lost = (await f.execute('math_researcher', args)).details.error;
  assert.match(lost.message, /save could not be confirmed.*check/i);
  assert.doesNotMatch(JSON.stringify(lost), /PRIVATE/);
});

test('Refiner recovery stays on the bound task and never sends the caller to project status', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const run = { action: 'run_worker', branchId: 'rb-1', taskId: 'rt-1', workerTask: 'Check', researcher: 'Iris' };
  for (const code of ['PROJECT_WORKER_UNSETTLED', 'PROJECT_HISTORY_UNCONFIRMED']) {
    f.projects.refinement = async () => { throw Object.assign(new Error(code), { code }); };
    const { error } = (await f.execute('math_team_refinement', run)).details;
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /project status|doctor/i);
    assert.equal(error.recovery.tool, 'math_team_refinement');
    assert.equal(error.recovery.action, 'task_get');
    assert.deepEqual(error.recovery.arguments, { taskId: run.taskId });
  }
});

test('Objective Main recovery uses the bound Goal and team without a caller project ID', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const [code, control] of [['MAIN_CONTROL_INACTIVE', 'goal'], ['PROJECT_WORKER_UNSETTLED', 'team']]) {
    f.controls.serviceError = Object.assign(new Error(code), { code });
    const { error } = (await f.execute('main_objective', { action: 'create', title: 'A', statement: 'B' })).details;
    assert.deepEqual(error.recovery.arguments, {});
    assert.equal(error.recovery.tool, control);
    assert.ok(f.tools.get(control).parameters.properties.action.enum.includes(error.recovery.action));
  }
});

test('recovery points to the matching reference reader and a usable Main restore request', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.controls.serviceError = Object.assign(new Error(), { code: 'PROJECT_REFERENCE_NOT_MOUNTED' });
  const reference = (await f.execute('math_reference_read', { action: 'list' })).details.error;
  assert.equal(reference.recovery.tool, 'math_reference_read');
  assert.equal(reference.recovery.action, 'list');
  f.controls.serviceError = Object.assign(new Error(), { code: 'PROOF_FACT_PRUNED', prunedFactIds: [FID, 'PRIVATE'] });
  const { recovery } = (await f.execute('math_project', projectRequest)).details.error;
  assert.equal(recovery.tool, 'fact_prune');
  assert.equal(recovery.action, 'restore');
  assert.deepEqual(recovery.arguments, { factIds: [FID] });
  delete f.controls.serviceError;
  assert.equal((await f.execute(recovery.tool, { action: recovery.action, ...recovery.arguments })).isError, false);
});

test('invalid project and team arguments explain the error without dispatching', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const ambiguous = await f.execute('math_project', { action: 'status', projectId: PROJECT, project_id: 'other-project' });
  assert.equal(ambiguous.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  const missing = await f.execute('team', { action: 'guide', researcher: 'Iris' });
  assert.equal(missing.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.match(missing.details.error.message, /guidance/);
  assert.deepEqual(f.calls, []);
  const example = ambiguous.details.error.example;
  assert.equal(example.action, 'status');
  assert.equal((await f.execute('math_project', example)).isError, false);
  const retry = await f.execute('team', { action: 'guide', researcher: 'Iris', guidance: 'Check the edge case.' });
  assert.equal(retry.isError, false, JSON.stringify(retry.details));
  assert.equal(f.calls.at(-1).method, 'objective.team');
});

test('team optionals accept the same nulls at registration and execution without dropping explicit rosters', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.projects.staffing = async (action, args) => ({ action, ...args });
  for (const [name, input] of [
    ['math_staffing', { action: 'read', projectId: PROJECT, capacity: null }],
    ['math_staffing', { action: 'authorize', projectId: PROJECT, researchers: [], expectedRevision: 1 }],
  ]) {
    const validation = validateStrictJsonSchemaValue(input, f.tools.get(name).parameters);
    assert.ok(validation.ok, validation.errors.join(', '));
    const reply = await f.execute(name, input);
    assert.equal(reply.isError, false, JSON.stringify(reply.details));
    if (input.action === 'authorize') assert.deepEqual(reply.details.researchers, []);
    else assert.equal('capacity' in reply.details, false);
  }
});

test('only read operations can be exposed in a read-only session', async t => {
  const { tools } = await fixture(t, { nativeProjects: true });
  for (const name of ['fact_get', 'verifier_fact_get', 'math_material_read', 'search_arxiv_theorems']) {
    assert.equal(tools.get(name).sessionPermission?.readOnly, true, name);
  }
  for (const name of ['fact_submit', 'math_goal', 'team', 'fact_prune', 'math_verification_report', 'main_project_notes']) {
    assert.notEqual(tools.get(name).sessionPermission?.readOnly, true, name);
  }
});

test('a continuation still selects the same Fact and proof', async t => {
  const f = await fixture(t);
  const args = { factId: FID, section: 'proof', proofId: 'P2', cursor: 'r1_next' };
  assert.equal((await f.execute('fact_get', args)).isError, false);
  assert.deepEqual(f.calls.at(-1).args, args);
});

for (const name of ['math_research', 'math_project']) test(`${name} returns paged previews and rejects inconsistent or private service results`, async t => {
  const f = await fixture(t, { nativeProjects: true }), native = name === 'math_project';
  const query = { action: 'result', [native ? 'projectId' : 'runId']: native ? PROJECT : RUN };
  const result = await f.execute(name, { ...query, limit: 1 }); assert.equal(result.isError, false, JSON.stringify(result.details));
  assert.equal(result.details.page.limit, 1); assert.equal(result.details.page.allFactsIncluded, true);
  assert.equal(f.calls.at(-1).context, context);
  assert.deepEqual(native ? f.calls.at(-1).args : f.calls.at(-1).args.options, native ? { projectId: PROJECT, limit: 1 } : { limit: 1 });
  const before = f.calls.length;
  for (const patch of [{ factId: FID, limit: 1 }, { factId: FID, cursor: 'bad' }, { limit: 0 }, { limit: 65 }, { cursor: null }])
    assert.equal((await f.execute(name, { ...query, ...patch })).isError, true);
  assert.equal(f.calls.length, before);
  const key = native ? 'project.result' : 'result';
  const valid = { ...(native ? {} : { runId: RUN }), projectId: PROJECT, ...fixtureFactPage([{ fact_id: FID, predecessors: [PRED] }], {}, PROJECT) };
  for (const alter of [v => delete v.page, v => v.page.returned++, v => { v.page.allFactsIncluded = false; }, v => { v.facts[0].markdown = 'PRIVATE'; }]) {
    const value = structuredClone(valid); alter(value); f.controls.replies[key] = value;
    const reply = await f.execute(name, query); assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_RESULT_INVALID'); assert.ok(!JSON.stringify(reply).includes('PRIVATE'));
  }
});

test('setup and tool-mode changes carry the caller context', async (t) => {
  const f = await fixture(t);
  await f.execute('math_research', { action: 'setup_status', runId: RUN });
  await f.execute('math_research', { action: 'set_tool_mode', runId: RUN, role: 'main', toolMode: 'full' });
  assert.deepEqual(f.calls.map((c) => c.method), ['setupStatus', 'setToolMode']); assert.equal(f.calls[1].context, context);
});

test('failed historical status is a successful query but a failed explicit mode save is an error', async (t) => {
  const f = await fixture(t);
  f.controls.replies.status = { runId: RUN, state: 'failed', indeterminate: true, error: { code: 'SESSION_NOT_COMPLETED' } };
  assert.equal((await f.execute('math_research', { action: 'status', runId: RUN })).isError, false);
  for (const fields of [{ error: { code: 'SAVE_NOT_CONFIRMED' } }, {}]) {
    f.controls.replies.setToolMode = { runId: RUN, saved: false, writeState: 'unconfirmed', ...fields };
    const result = await f.execute('math_research', { action: 'set_tool_mode', runId: RUN, role: 'main', toolMode: 'full' });
    assert.equal(result.isError, true);
    assert.equal(result.details.writeState, 'unconfirmed');
    assert.equal(result.details.error.code, 'SAVE_NOT_CONFIRMED');
    assert.equal(result.details.error.category, 'recoverable_state');
  }
});

test('a failed Core call reports the request and failed cleanup without private details', async (t) => {
  const f = await fixture(t);
  const primary = { code: 'RESEARCH_RUNTIME_FAILED', phase: 'watch', runtimeId: 'runtime-fixture', operation: 'fact_list',
    requestId: '12345678-1234-1234-1234-123456789abc', startOutcome: 'acknowledged', processTerminalConfirmed: false,
    cause: { code: 'APP_HOST_ERROR', operation: 'runtime.watch', kind: 'host', capability: 'app/runtime.execute', message: 'PRIVATE_SDK' },
    cleanup: { confirmed: false, errors: [{ code: 'RPC_TIMEOUT', phase: 'cleanup-stop', message: 'PRIVATE_CLEANUP' }] } };
  f.controls.serviceError = Object.assign(new Error('PRIVATE_MESSAGE'), primary, { coreError: 'PRIVATE_CORE', coreResult: 'PRIVATE_RESULT', path: '/PRIVATE_PATH',
    runtime: { code: 'APP_RUNTIME_SANDBOX_UNAVAILABLE', path: 'PRIVATE_INVALID_DTO' },
    resultCleanup: { confirmed: false, error: { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', runtime: { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', phase: 'dispose',
      sdk: { code: 'RPC_TIMEOUT', operation: 'runtime.stop', kind: 'timeout', capability: 'app/runtime.execute' }, details: 'PRIVATE_DETAIL' } } } });
  const response = await f.execute('math_research', { action: 'result', runId: RUN });
  assert.equal(response.isError, true); const error = response.details.error;
  assert.equal(error.code, 'RESEARCH_RUNTIME_FAILED'); assert.equal(error.runtime.requestId, primary.requestId);
  assert.equal(error.runtime.sdk.operation, 'runtime.watch');
  assert.equal(error.resultCleanup.confirmed, false);
  assert.equal(error.runtime.cleanup.confirmed, false);
  assert.equal(error.resultCleanup.error.runtime.sdk.operation, 'runtime.stop');
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE|coreError|coreResult|details.*PRIVATE/);
  f.controls.serviceError = Object.assign(new Error('PRIVATE_OTHER'), { code: 'OWNER_DENIED', phase: 'start', runtimeId: 'not-runtime', runtime: { code: 'APP_RUNTIME_SANDBOX_UNAVAILABLE' } });
  const other = await f.execute('math_research', { action: 'result', runId: RUN });
  assert.equal(Object.hasOwn(other.details.error, 'runtime'), false);
});

test('forwards original research text and bibliographic data with the actual host context', async (t) => {
  const f = await fixture(t);
  const originals = {
    fact_submit: { title: 'Fixture', statement: '  Original statement  ', proof: 'Original\r\nproof\n',
      external_refs: [{ authors: ['fixture'], year: 2020, custom: { unrecognized: [null, true] }, author: 'bibliography field',
        path: 'bibliographic locator', context: { role: 'not authority' } }] },
    fact_search: { query: '  original  ', limit: 1 }, fact_get: valid.fact_get, verifier_fact_get: valid.verifier_fact_get,
    math_material_read: valid.math_material_read, search_arxiv_theorems: { query: '  fixture query  ', num_results: 100 },
    math_verification_report: correct,
  };
  for (const [name, input] of Object.entries(originals)) {
    const reply = await f.execute(name, input); assert.equal(reply.isError, false);
    assert.equal(f.calls.at(-1).method, name); assert.deepEqual(f.calls.at(-1).args, input); assert.strictEqual(f.calls.at(-1).context, context);
  }
  const run = { action: 'run', problem: '  Fixture problem  ', operatorProfile: 'Fixture operator', workerTask: 'Fixture task', timeoutSeconds: 60 };
  await f.execute('math_research', run); const { action, ...args } = run;
  assert.equal(f.calls.at(-1).method, 'run'); assert.deepEqual(f.calls.at(-1).args, args);
  for (const action of ['status', 'result', 'stop']) {
    const reply = await f.execute('math_research', { action, runId: RUN }); assert.equal(reply.isError, false);
    assert.equal(f.calls.at(-1).method, action); assert.equal(f.calls.at(-1).args.runId, RUN);
  }
  assert.equal(f.stages.length, 0);
  await f.execute('fact_get', { ...valid.fact_get, section: null });
  assert.deepEqual(f.calls.at(-1).args, valid.fact_get);
});

test('an array cannot be coerced to a proof export action', async (t) => {
  const f = await fixture(t);
  const reply = await f.execute('math_research', { ...request, action: ['result'] });
  assert.equal(reply.isError, true);
  assert.equal(f.calls.length, 0);
  assert.equal(f.stages.length, 0);
});

test('dispatch requires the Host session and ignores a forged identity', async (t) => {
  const f = await fixture(t);
  await f.execute('fact_search', { ...valid.fact_search, context: { sessionPath: '/victim', callToken: 'forged' } });
  assert.strictEqual(f.calls[0].context, context);
  const tool = f.tools.get('fact_search');
  assert.equal((await tool.execute({ ...valid.fact_search, context: null })).isError, true);
  assert.equal(f.calls.length, 1);
  f.controls.serviceError = Object.assign(new Error('private host token should not leak'), { code: 'ROLE_DENIED' });
  const denied = await f.execute('fact_submit', valid.fact_submit, other);
  assert.equal(denied.isError, true); assert.equal(denied.details.error.code, 'ROLE_DENIED'); assert.strictEqual(f.calls.at(-1).context, other);
  assert.doesNotMatch(denied.content[0].text, /private host token/);
});

test('a rejected submission records the reason under the real Host identity without the proof', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.controls.rejectionAuthorized = true;
  // Authorization is a fixture here, not a claim that this context has real worker authority.
  const ctx = Object.freeze({ ...context, messageText: 'OPAQUE_HOST_MESSAGE' });
  const invalid = { statement: 'PRIVATE_STATEMENT', proof: 'PRIVATE_PROOF', predecessors: [42] };
  const response = await f.execute('fact_submit', invalid, ctx);
  assert.equal(response.isError, true); assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.rejectionCalls.length, 1); assert.strictEqual(f.rejectionCalls[0].context, ctx);
  assert.equal(f.rejectionCalls[0].code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.deepEqual(f.rejectionRecords, [{ code: 'RESEARCH_TOOL_INVALID_INPUT' }]);
  assert.doesNotMatch(JSON.stringify(f.rejectionRecords), /PRIVATE_|OPAQUE_HOST_MESSAGE|statement|proof|source_id/);
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE_|OPAQUE_HOST_MESSAGE/);
  assert.equal(f.calls.length, 0); assert.equal(f.stages.length, 0);
});

test('forged identity arguments cannot replace the Host context supplied to rejection recording', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true;
  const response = await f.execute('fact_submit', { ...valid.fact_submit, runId: 'forged-run', role: 'worker', author: 'forged-author',
    callToken: 'forged-token', context: { sessionPath: '/forged', callToken: 'forged-token' } });
  assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.rejectionCalls.length, 1); assert.strictEqual(f.rejectionCalls[0].context, context);
  assert.deepEqual(f.rejectionRecords, [{ code: 'RESEARCH_TOOL_INVALID_INPUT' }]); assert.equal(f.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(f.rejectionRecords), /forged|worker|author|runId/);
});

test('failure to record a rejection preserves the input error without disclosing the storage error', async t => {
  const f = await fixture(t);
  f.controls.rejectionAuthorized = true;
  f.controls.rejectionError = Object.assign(new Error('PRIVATE_PERSISTENCE_MESSAGE'), { code: 'PERSISTENCE_FAILED' });
  const response = await f.execute('fact_submit', { statement: 'PRIVATE_STATEMENT', proof: '' });
  assert.equal(response.isError, true); assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE|PERSISTENCE_FAILED/);
  assert.equal(f.rejectionCalls.length, 1); assert.equal(f.rejectionRecords.length, 0); assert.equal(f.calls.length, 0);
});

test('other tool validation and post-disposal rejection do not call the submission hook', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true;
  assert.equal((await f.execute('fact_search', { query: '' })).isError, true);
  assert.equal((await f.execute('math_verification_report', { ...correct, verdict: 'wrong' })).isError, true);
  await f.registration.dispose();
  assert.equal((await f.execute('fact_submit', { statement: 'PRIVATE_STATEMENT' })).details.error.code, 'RESEARCH_TOOLS_DISPOSED');
  assert.equal(f.rejectionCalls.length, 0); assert.equal(f.calls.length, 0);
});

test('valid submission, invoke failure and malformed service result never double-count through the front hook', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true;
  const input = { title: 'Original', statement: '  Original fixture\r\n', proof: 'Original opaque proof\n' };
  const validReply = await f.execute('fact_submit', input);
  assert.equal(validReply.isError, false); assert.equal(validReply.details.pending, true);
  assert.deepEqual(f.calls[0].args, input); assert.strictEqual(f.calls[0].context, context);
  f.controls.serviceError = Object.assign(new Error('PRIVATE_CORE_FAILURE'), { code: 'RESEARCH_TOOL_INVALID_INPUT' });
  const failed = await f.execute('fact_submit', input);
  assert.equal(failed.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_CORE_FAILURE/);
  delete f.controls.serviceError;
  f.controls.replies.fact_submit = undefined;
  assert.equal((await f.execute('fact_submit', input)).isError, true);
  f.controls.replies.fact_submit = { ok: false, error: { code: 'FIXTURE_INVOKE_FAILURE' } };
  assert.equal((await f.execute('fact_submit', input)).isError, true);
  assert.equal(f.calls.length, 4); assert.equal(f.rejectionCalls.length, 0); assert.equal(f.rejectionRecords.length, 0);
});

test('verifier report shape and bidirectional consistency are checked without making the wrapper a verifier', async (t) => {
  const f = await fixture(t);
  const wrong = { verification_report: { summary: '', critical_errors: [], gaps: [{ location: 'Fixture section', issue: 'Missing fixture data' }] }, verdict: 'wrong', repair_hints: 'Provide fixture data' };
  assert.equal((await f.execute('math_verification_report', wrong)).isError, false);
  for (const input of [{ ...wrong, verdict: 'correct' }, { ...wrong, repair_hints: '' }, { ...correct, verdict: 'wrong' }, { ...correct, repair_hints: 'unexpected' },
    { ...correct, verification_report: { ...correct.verification_report, summary: null } },
    { ...wrong, verification_report: { ...wrong.verification_report, gaps: [{ location: 'x', issue: 'fixture', author: 'override' }] } }]) assert.equal((await f.execute('math_verification_report', input)).isError, true);
  assert.equal(f.calls.length, 1);
});

test('verification dispatch normalizes only nullable issue reasons and rejects non-issue classifications', async t => {
  const f = await fixture(t), name = 'math_verification_report';
  const item = { location: 'S', issue: '  Check §3\n', reason: 'unresolved' };
  const body = { summary: '', critical_errors: [{ ...item, reason: null }], gaps: [item] };
  const report = { verdict: 'wrong', repair_hints: 'Check the source', verification_report: body };
  assert.equal((await f.execute(name, report)).isError, false);
  assert.deepEqual(f.calls[0].args.verification_report, { ...body, critical_errors: [{ location: 'S', issue: item.issue }] });
  assert.equal(body.critical_errors[0].reason, null);
  for (const invalid of [{ ...report, reason: 'incorrect' }, { ...report, verdict: 'unresolved' },
    { ...report, verification_report: { ...body, reason: 'incomplete' } },
    { ...report, verdict: 'correct', repair_hints: '' },
    ...['', 'error', 'timeout', 'Incorrect', false, {}, []].map(reason => ({ ...report,
      verification_report: { ...body, gaps: [{ ...item, reason }] } }))]) {
    assert.equal((await f.execute(name, invalid)).isError, true);
  }
  assert.equal(f.calls.length, 1);
});

test('a long UTF-8 proof arrives intact or fails without writing a truncated proof', async (t) => {
  const f = await fixture(t);
  const proof = '界'.repeat(Math.floor(TEXT / 3));
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, proof })).isError, false);
  assert.equal(f.calls.at(-1).args.proof, proof);
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, proof: proof + '界' })).isError, true);
});

test('fact_search preserves complete statements and low scores across real Core and serialized tool pages', async t => {
  const { bridge, dataDir } = await createPackagedRuntime(t);
  const f = await fixture(t);
  const worker = { role: 'worker', author: 'worker-1', workerId: 'worker-1', runId: 'run-worker' };
  f.service.invoke = async (op, input) => {
    assert.equal(op, 'fact_search');
    const result = await bridge.call(worker, op, input);
    assert.equal(workerObservationMatches(op, input, result), true);
    assert.equal(workerObservationMatches(op, input, { ...result, extra: true }), false);
    return result;
  };
  async function search(query, statements) {
    worker.projectId = 'project-' + query;
    const facts = path.join(dataDir, 'context/projects', worker.projectId, 'shared/fact_graph/facts');
    await fs.mkdir(facts, { recursive: true });
    for (const [id, statement] of statements) {
      await fs.writeFile(path.join(facts, id + '.md'),
        `---\nfact_id: ${id}\npredecessors: []\n---\n\n## statement\n${statement}\n\n## proof\nPRIVATE_PROOF\n`);
    }
    const pages = [];
    let cursor;
    do {
      const response = await f.execute('fact_search', { query, limit: statements.size, ...(cursor && { cursor }) });
      const text = response.content[0].text;
      assert.equal(response.isError, false, text.slice(0, 240));
      assert.ok(Buffer.byteLength(text) <= 32768);
      assert.doesNotMatch(text, /PRIVATE_PROOF/);
      const page = resultText(response);
      assert.deepEqual(page, response.details);
      assert.equal(page.complete, false);
      assert.equal(page.hasMore, page.nextCursor !== null);
      if (pages.length) assert.equal(page.version, pages[0].version);
      assert.notEqual(page.nextCursor, cursor);
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);
    return pages;
  }

  const ids = Array.from({ length: 128 }, (_, i) => i.toString(16).padStart(16, '0'));
  const originals = new Map(ids.slice(0, 10).map(id => [id, 'conormal ' + 'a'.repeat(3240) + '\n## Hypotheses\ncondition ' + id]));
  const rows = (await search('conormal', originals)).flatMap(page => page.results);
  assert.equal(rows.length, originals.size);
  assert.deepEqual(new Map(rows.map(row => [row.fact_id, row.statement])), originals);

  const last = 'needle' + ' x'.repeat(20000);
  const ranked = await search('needle', new Map(ids.map(id => [id, id === ids.at(-1) ? last : 'needle'])));
  assert.deepEqual(ranked.flatMap(p => p.results.map(r => r.fact_id)), ids.slice(0, -1));
  const fragments = ranked.filter(p => p.fragment).map(p => p.fragment);
  assert.equal(fragments[0].fields.fact_id, ids.at(-1));
  assert.ok(fragments[0].fields.score > 0 && fragments[0].fields.score < 0.0001);
  assert.equal(fragments.map(f => f.text).join(''), last);
});

test('JSON limits distinguish oversized caller arguments from oversized service results', async t => {
  const f = await fixture(t);
  const input = await f.execute('fact_submit', { ...valid.fact_submit, predecessors: Array(129).fill(PRED) });
  assert.equal(input.details.error.code, 'RESEARCH_TOOL_INPUT_LIMIT');
  assert.equal(input.details.error.category, 'invalid_input');
  assert.equal(f.calls.length, 0);
  for (const oversized of [Array(16385).fill(0), 'x'.repeat(TOTAL + 1)]) {
    f.controls.replies.fact_search = { items: oversized };
    const output = await f.execute('fact_search', { query: 'x' });
    assert.equal(output.details.error.code, 'RESEARCH_TOOL_RESULT_LIMIT');
    assert.equal(output.details.error.category, 'internal_error');
  }
});

test('errors and accepted-without-write are never successful; pending and wrong verdict preserve their business meaning', async (t) => {
  const f = await fixture(t);
  for (const value of [{ error: 'fixture error' }, { error: { code: 'FORBIDDEN' } }, { ok: false }, { success: false }, { failed: true }, { state: 'failed' }, { status: 'timed-out' },
    { accepted: false, verdict: 'error' }, { accepted: true, fact_id: null, write_error: 'fixture' }, { accepted: true, fact_id: null },
    { accepted: true, fact_id: FID, write_error: 'not settled' }, { accepted: true, fact_id: FID, pending: true }, { indeterminate: true }]) {
    f.controls.replies.fact_submit = value; const reply = await f.execute('fact_submit', valid.fact_submit);
    assert.equal(reply.isError, true); assert.deepEqual(resultText(reply), value);
  }
  for (const value of [{ pending: true, accepted: false, submissionId: 'submission-fixture' }, { accepted: false, verdict: 'wrong', repair_hints: 'Fixture repair' }, { accepted: true, fact_id: FID }]) {
    f.controls.replies.fact_submit = value; const reply = await f.execute('fact_submit', valid.fact_submit);
    assert.equal(reply.isError, false); assert.deepEqual(reply.details, value);
  }
  f.controls.replies.status = { runId: RUN, state: 'finished' };
  const finished = await f.execute('math_research', { action: 'status', runId: RUN }); assert.deepEqual(finished.details, f.controls.replies.status);
  f.controls.replies.fact_search = undefined; assert.equal((await f.execute('fact_search', valid.fact_search)).isError, true);
});

test('small proof is preserved in chat and exported whole as a 0600 file with a validated session-file receipt', async (t) => {
  const f = await fixture(t); const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, false); assert.equal(reply.details.fact.markdown, f.value.fact.markdown);
  assert.deepEqual(reply.details.predecessors, [PRED]); assert.equal(reply.details.fact_id, FID); assert.equal(reply.details.fullTextInFile, true);
  assert.deepEqual(reply.details.metadata, f.value.metadata); assert.equal(reply.details.fileId, 'file-1');
  assert.deepEqual(reply.details.resource, { kind: 'session-file', fileId: 'file-1', sessionId: 'session-a' });
  const stage = f.stages[0]; assert.strictEqual(stage.context, context); assert.equal(stage.input.mime, 'text/markdown'); assert.equal(stage.input.deliverAs, 'attachment');
  assert.ok(stage.input.path.startsWith(path.join(f.dataDir, 'research/exports') + path.sep));
  assert.equal((await fs.stat(stage.input.path)).mode & 0o777, 0o600);
  assert.deepEqual(stage.bytes, Buffer.from(f.value.fact.markdown)); assert.equal(reply.details.sha256, sha(stage.bytes)); assert.equal(reply.details.bytes, stage.bytes.length);
  assert.deepEqual(await fs.readFile(stage.input.path), stage.bytes); assert.doesNotMatch(stage.bytes.toString(), /host-token-fixture/);
  assert.deepEqual(resultText(reply), reply.details);
});

test('long proof is delivered completely, with no truncated markdown masquerading as the full proof', async (t) => {
  const f = await fixture(t); f.value.fact.markdown = markdown('Unicode fixture 字'.repeat(3000));
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, false); assert.equal(Object.hasOwn(reply.details.fact, 'markdown'), false); assert.equal(reply.details.fullTextInFile, true);
  assert.deepEqual(f.stages[0].bytes, Buffer.from(f.value.fact.markdown)); assert.equal(reply.details.sha256, sha(f.stages[0].bytes));
  assert.ok(Buffer.byteLength(reply.content[0].text) < 16384); assert.equal(reply.content[0].text.includes('Unicode fixture'), false);
});

test('lists facts without staging, including an empty pending project; validates result identity and canonical headers', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.execute('math_research', { action: 'result', runId: RUN })).isError, false); assert.equal(f.stages.length, 0);
  f.controls.replies.result = { runId: RUN, projectId: null, facts: [], page: null, state: 'queued' };
  assert.equal((await f.execute('math_research', { action: 'result', runId: RUN })).isError, false); delete f.controls.replies.result;
  const bad = [
    { ...f.value, runId: 'another-run' }, { ...f.value, projectId: '../outside' },
    { ...f.value, fact: { ...f.value.fact, fact_id: PRED } }, { ...f.value, fact: { ...f.value.fact, predecessors: [] } },
    { ...f.value, fact: { ...f.value.fact, predecessors: [PRED, PRED] } },
    { ...f.value, fact: { ...f.value.fact, markdown: f.value.fact.markdown.replace(`fact_id: ${FID}`, `fact_id: ${PRED}`) } },
    { ...f.value, fact: { ...f.value.fact, markdown: f.value.fact.markdown.replace('predecessors: [', `fact_id: ${FID}\npredecessors: [`) } },
    { ...f.value, fact: { ...f.value.fact, markdown: f.value.fact.markdown.replace('---\n', '---\r\n') } },
    { ...f.value, fact: { ...f.value.fact, markdown: f.value.fact.markdown.replace('predecessors: [', '  predecessors: []\npredecessors: [') } },
    { ...f.value, fact: { ...f.value.fact, markdown: f.value.fact.markdown.replace('predecessors: [', ' ---\npredecessors: [') } },
  ];
  for (const value of bad) { f.controls.replies.result = value; assert.equal((await f.execute('math_research', request)).isError, true); }
  assert.equal(f.stages.length, 0);
});

for (const [label, receipt] of [
  ['wrong kind', { resource: { kind: 'local-file', fileId: 'x', sessionId: 'session-a' } }],
  ['missing fileId', { resource: { kind: 'session-file', sessionId: 'session-a' } }],
  ['ok false', { ok: false, resource: { kind: 'session-file', fileId: 'x', sessionId: 'session-a' } }],
]) test(`invalid stage receipt ${label} is an error, not a delivered proof`, async (t) => {
  const f = await fixture(t); f.controls.stageReceipt = receipt;
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_EXPORT_FAILED'); assert.equal(reply.details.delivery, 'failed');
  assert.equal(reply.details.error.category, 'recoverable_state');
  assert.equal(Object.hasOwn(reply.details, 'resource'), false); assert.equal(Object.hasOwn(reply.details, 'fileId'), false);
  assert.equal(reply.details.factUnchanged, true); assert.deepEqual(f.stages[0].bytes, Buffer.from(f.value.fact.markdown));
});

test('a denied stage-file grant names the permission and allows explicit retry without changing the proof', async t => {
  const f = await fixture(t); const original = structuredClone(f.value);
  f.controls.stageError = new AppSdkError({ operation: 'resources.stage', code: 'APP_CAPABILITY_DENIED',
    kind: 'permission', capability: 'app/session.stage-file', message: 'PRIVATE_STAGE_ERROR' });
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_EXPORT_FAILED');
  assert.equal(reply.details.error.category, 'permission_denied');
  assert.equal(reply.details.error.requiredCapability, 'app/session.stage-file');
  assert.doesNotMatch(reply.content[0].text, /PRIVATE_STAGE_ERROR/);
  assert.equal(reply.details.factUnchanged, true); assert.equal(reply.details.delivery, 'failed');
  assert.equal(Object.hasOwn(reply.details, 'fileId'), false); assert.equal(Object.hasOwn(reply.details, 'resource'), false);
  assert.deepEqual(f.value, original); assert.deepEqual(f.calls.map((call) => call.method), ['result']);
  assert.equal(f.stages.length, 1); assert.deepEqual(f.stages[0].bytes, Buffer.from(original.fact.markdown));
  // Clearing the fixture rejection simulates a later user decision, not an
  // authorization API call or an automatic retry from this tool.
  f.controls.stageError = null;
  const retried = await f.execute('math_research', request);
  assert.equal(retried.isError, false); assert.equal(f.stages.length, 2); assert.deepEqual(f.value, original);
});

for (const [label, metadata] of [
  ['file-copy EACCES', { code: 'EACCES', capability: 'app/session.stage-file', message: 'EACCES: file write denied near app/session.stage-file; PRIVATE_STAGE_ERROR' }],
  ['transport timeout', { code: 'RPC_TIMEOUT', kind: 'timeout', capability: 'app/session.stage-file', message: 'Timed out checking app/session.stage-file; PRIVATE_STAGE_ERROR' }],
  ['different named capability', { code: 'APP_CAPABILITY_DENIED', kind: 'permission', capability: 'app/resources.write', message: 'Denied source permission before app/session.stage-file; PRIVATE_STAGE_ERROR' }],
]) test(`${label} does not misreport a missing stage-file grant`, async (t) => {
  const f = await fixture(t); const original = structuredClone(f.value);
  f.controls.stageError = new AppSdkError({ operation: 'resources.stage', ...metadata });
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_EXPORT_FAILED');
  assert.equal(reply.details.error.cause, metadata.code);
  assert.equal(Object.hasOwn(reply.details.error, 'requiredCapability'), false);
  assert.doesNotMatch(reply.content[0].text, /PRIVATE_STAGE_ERROR/);
  assert.deepEqual(f.value, original); assert.equal(f.stages.length, 1);
});

test('same-origin concurrent and repeated queries reuse only confirmed delivery, reauthorize each call, and do not cross origins', async (t) => {
  const gate = deferred(); t.after(() => gate.resolve()); const f = await fixture(t); f.controls.stageGate = gate.promise;
  const pending = Array.from({ length: 5 }, (_, i) => f.execute('math_research', request, { ...context, callToken: `ephemeral-${i}` }));
  await until(() => f.stages.length === 1); gate.resolve(); const replies = await Promise.all(pending);
  assert.equal(f.stages.length, 1); assert.equal(f.calls.length, 5); assert.ok(replies.every((reply) => reply.details.fileId === 'file-1'));
  replies[0].details.resource.fileId = 'mutated';
  assert.equal((await f.execute('math_research', request)).details.resource.fileId, 'file-1'); assert.equal(f.stages.length, 1);
  const secondOrigin = await f.execute('math_research', request, other);
  assert.equal(secondOrigin.details.resource.sessionId, 'session-b'); assert.equal(secondOrigin.details.fileId, 'file-2');
  assert.equal(f.stages.length, 2);
  f.controls.serviceError = Object.assign(new Error('no longer authorized'), { code: 'OWNER_DENIED' });
  assert.equal((await f.execute('math_research', request)).isError, true); assert.equal(f.stages.length, 2);
});

test('missing current callToken cannot stage using a forged sessionId or an old cached receipt', async (t) => {
  const f = await fixture(t); await f.execute('math_research', request);
  const reply = await f.execute('math_research', request, { sessionPath: context.sessionPath, sessionId: 'forged' });
  assert.equal(reply.isError, true); assert.equal(f.stages.length, 1);
});

for (const conflict of ['directory-symlink', 'file-symlink', 'existing-content']) test(`export refuses ${conflict} without overwriting existing content`, async (t) => {
  const f = await fixture(t); const outside = path.join(f.dataDir, 'outside-fixture'); await fs.mkdir(outside);
  const protectedFile = path.join(outside, 'protected.txt'); await fs.writeFile(protectedFile, 'Protected fixture content');
  const directory = path.join(f.dataDir, 'research/exports', PROJECT, RUN);
  if (conflict === 'directory-symlink') {
    await fs.mkdir(path.join(f.dataDir, 'research')); await fs.symlink(outside, path.join(f.dataDir, 'research/exports'));
  } else {
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, `${FID}-${sha(Buffer.from(f.value.fact.markdown))}.md`);
    if (conflict === 'file-symlink') await fs.symlink(protectedFile, target);
    else await fs.writeFile(target, 'Existing export must not be overwritten', { mode: 0o600 });
  }
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(f.stages.length, 0);
  assert.equal(Object.hasOwn(reply.details.error, 'requiredCapability'), false);
  assert.equal(await fs.readFile(protectedFile, 'utf8'), 'Protected fixture content');
  if (conflict === 'existing-content') assert.equal(await fs.readFile(path.join(directory, `${FID}-${sha(Buffer.from(f.value.fact.markdown))}.md`), 'utf8'), 'Existing export must not be overwritten');
});

test('proof export works with Node filesystem grants limited to the App and its data root', async (t) => {
  const f = await fixture(t);
  const appRoot = new URL('../packages/hana-math/', import.meta.url);
  const moduleUrl = new URL('research-tools.mjs', appRoot);
  const source = `import {registerMathResearch} from ${JSON.stringify(moduleUrl.href)};
    import * as fs from 'node:fs/promises';
    let control;
    const service = {async recordSubmissionInputRejection(){throw Error('unused')},setupStatus(){throw Error('unused')},setToolMode(){throw Error('unused')},run(){throw Error('unused')},status(){throw Error('unused')},stop(){throw Error('unused')},invoke(){throw Error('unused')},result:async()=>(${JSON.stringify(f.value)})};
    const sdk = {dataDir:${JSON.stringify(f.dataDir)},tools:{register:async(tool)=>{if(tool.name==='math_research')control=tool;return ()=>{};}},resources:{stage:async(input)=>{
      const body=await fs.readFile(input.path,'utf8');if(body!==${JSON.stringify(f.value.fact.markdown)})throw Error('fixture bytes changed');
      return {file:{},mediaItem:null,resource:{kind:'session-file',fileId:'permission-fixture',sessionId:'fixture-session'}};
    }}};
    const registration=await registerMathResearch(sdk,service);
    console.log(JSON.stringify(await control.execute({...${JSON.stringify(request)},context:${JSON.stringify(context)}})));
    await registration.dispose();`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--permission',
    `--allow-fs-read=${fileURLToPath(appRoot)}`,
    `--allow-fs-read=${f.dataDir}`, `--allow-fs-write=${f.dataDir}`, '--input-type=module', '-e', source], { timeout: 20000 });
  const reply = JSON.parse(stdout); assert.equal(reply.isError, false); assert.equal(reply.details.fileId, 'permission-fixture');
  assert.equal(reply.details.sha256, sha(Buffer.from(f.value.fact.markdown)));
});

const projectRequest = { action: 'result', projectId: PROJECT, factId: FID };
const projectInputs = [
  { action: 'create', problem: '  Original software fixture\r\n', operatorProfile: '  Original operator fixture  ' },
  { action: 'list' }, { action: 'status', projectId: PROJECT },
  { action: 'stop', projectId: PROJECT, researcher: 'Iris' }, { action: 'result', projectId: PROJECT },
];

test('busy submission returns its phase without replaying or disclosing private details', async t => {
  const f = await fixture(t);
  f.controls.serviceError = Object.assign(new Error('PRIVATE source message'), { code: 'SUBMISSION_CORE_BUSY',
    coreError: { code: 'busy', message: '/PRIVATE/core/path' }, context: { callToken: 'PRIVATE token' },
    runtime: { code: 'RESEARCH_RUNTIME_REJECTED', requestId: 'a9ce7831-83e1-45af-8a5f-3fe37dd72af8', operation: 'prepare_submission',
      phase: 'result', startOutcome: 'acknowledged', processTerminalConfirmed: true, indeterminate: false, cleanup: { confirmed: true, errors: [] } } });
  const result = await f.execute('fact_submit', valid.fact_submit);
  assert.equal(result.isError, true); assert.equal(result.details.error.code, 'SUBMISSION_CORE_BUSY');
  assert.equal(result.details.error.runtime.operation, 'prepare_submission'); assert.equal(result.details.error.runtime.cleanup.confirmed, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|coreError|callToken/); assert.equal(f.calls.length, 1);
});

test('Main can read and complete its Goal but cannot stop or resume it', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const goal = f.tools.get('goal');
  assert.equal(goal.sessionPermission.auto, 'allow');
  assert.equal(Object.hasOwn(f.tools.get('math_goal'), 'sessionPermission'), false);
  for (const request of [{ action: 'status' },
    { action: 'complete', factIds: [FID], narrative: 'Original result' }]) {
    assert.equal((await f.execute('goal', { narrative: '', factIds: [], ...request })).isError, false);
    assert.deepEqual(f.calls.at(-1), { method: 'objective.goal', args: request, context });
    assert.strictEqual(f.calls.at(-1).context, context);
  }
  for (const request of [{ action: 'stop', force: true }, { action: 'resume' }, { action: 'complete', factIds: [] }]) {
    assert.equal((await f.execute('goal', request)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(f.calls.length, 2);
});

test('external Goal commands use the Host identity and require explicit start authorization', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const requests = [{ action: 'start', projectId: PROJECT, authorized: true }, ...['resume', 'status', 'pause', 'stop'].map(action => ({ action, projectId: PROJECT })),
    { action: 'resume', projectId: PROJECT, newMain: true }, { action: 'stop', projectId: PROJECT, force: true }];
  for (const request of requests) {
    const validation = validateStrictJsonSchemaValue(request, f.tools.get('math_goal').parameters);
    assert.ok(validation.ok, validation.errors.join(', '));
    assert.equal((await f.execute('math_goal', request)).isError, false);
    const { action, ...args } = request; assert.deepEqual(f.calls.at(-1).args, args); assert.equal(f.calls.at(-1).method, `goal.${action}`); assert.equal(f.calls.at(-1).context, context);
  }
  f.controls.replies['goal.status'] = { projectId: PROJECT, managed: true, state: 'blocked', error: 'OPAQUE_ERROR' };
  assert.equal((await f.execute('math_goal', { action: 'status', projectId: PROJECT })).isError, false);
  const before = f.calls.length;
  for (const request of [
    { action: 'start', projectId: PROJECT },
    { action: 'start', projectId: PROJECT, authorized: 'true' },
    { action: 'status', projectId: PROJECT, callToken: 'spoof' },
    { action: 'stop', projectId: PROJECT, force: 'false' },
  ]) {
    const denied = await f.execute('math_goal', request);
    assert.equal(denied.isError, true, JSON.stringify(request));
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(f.calls.length, before);
});

test('project creation preserves operator input and stop forwards explicit force', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const input = { action: 'create', problem: '  opaque original\r\n', operatorProfile: 'opaque operator\t' };
  assert.equal((await f.execute('math_project', input)).isError, false);
  const { action, ...args } = input;
  assert.deepEqual(f.calls.at(-1).args, args);
  assert.equal(f.calls.at(-1).context, context);
  for (const force of [true, false]) {
    assert.equal((await f.execute('math_project', { action: 'stop', projectId: PROJECT, force })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, { projectId: PROJECT, force }); assert.equal(f.calls.at(-1).context, context);
  }
  assert.equal((await f.execute('math_project', { action: 'create', problem: 'opaque idle', startGoal: false })).isError, false);
  assert.deepEqual(f.calls.at(-1).args, { problem: 'opaque idle', startGoal: false });
  assert.equal((await f.execute('math_project', { action: 'create', problem: 'opaque bad', startGoal: 'false' })).isError, true);
});

test('the operator can stop a researcher by name', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const args = { projectId: PROJECT, researcher: 'Iris' };
  assert.equal((await f.execute('math_project', { action: 'stop', ...args })).isError, false);
  assert.deepEqual(f.calls.at(-1).args, args);
});

test('Goal resume reports the blocked Worker and run without leaking Host context or requesting a new Main', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const resume = () => f.execute('math_goal', { action: 'resume', projectId: PROJECT });
  for (const code of ['PROJECT_WORKER_UNSETTLED', 'PROJECT_RECOVERY_RUN_UNKNOWN']) {
    f.controls.serviceError = Object.assign(new Error('PRIVATE'), { code, workerId: 'person-' + 'a'.repeat(32), runId: RUN, callToken: 'PRIVATE' });
    const { error } = (await resume()).details;
    assert.deepEqual(error.details, { workerId: 'person-' + 'a'.repeat(32), runId: RUN });
    assert.equal(error.recovery.action, 'status');
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE/);
    f.controls.serviceError.runId = '/PRIVATE';
    assert.equal((await resume()).details.error.details, undefined);
  }
  f.controls.serviceError = Object.assign(new Error('PRIVATE'), { code: 'PROJECT_MAIN_HANDOFF_PENDING' });
  const { error } = (await resume()).details;
  assert.equal(error.recovery.tool, 'math_goal');
  assert.deepEqual(error.recovery.arguments, { projectId: PROJECT });
});

test('Main run blockers point to read-only project diagnostics, not manual recovery', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const code of ['PROJECT_HISTORY_UNCONFIRMED', 'PROJECT_RUN_HISTORY_UNCONFIRMED', 'PROJECT_WORKER_UNSETTLED', 'PROJECT_CORE_UNSETTLED']) {
    f.controls.serviceError = Object.assign(new Error(code), { code });
    for (const [tool, args] of [['team', { action: 'withdraw', researcher: 'Iris' }], ['goal', { action: 'complete', factIds: [FID] }]]) {
      const reply = await f.execute(tool, args);
      const { error } = reply.details;
      assert.equal(error.code, code);
      assert.doesNotMatch(JSON.stringify(error), /recheck|reconcil|apply/i);
      if (code !== 'PROJECT_CORE_UNSETTLED') assert.deepEqual(error.recovery, {
        tool: 'team', action: 'status', arguments: {}, requiresUserApproval: false,
      });
    }
  }
});

test('recheck must name the project, researcher and original run', async t => {
  const f = await fixture(t, { nativeProjects: true }), args = { projectId: PROJECT, researcher: 'Iris', runId: RUN };
  for (const key of Object.keys(args)) {
    const input = { action: 'recheck', ...args }; delete input[key];
    assert.equal((await f.execute('math_project', input)).isError, true);
  }
  assert.equal(f.calls.length, 0);
  const reply = await f.execute('math_project', { action: 'recheck', ...args });
  assert.equal(reply.isError, false); assert.equal(reply.details.code, 'RECHECK_NOT_NEEDED');
  assert.deepEqual(f.calls, [{ method: 'project.recheck', args, context }]); assert.equal(f.stages.length, 0);
});

test('verification_reads is an explicit read-only dispatch, unavailable coverage is not a tool error', async t => {
  const f = await fixture(t, { nativeProjects: true }), args = { projectId: PROJECT, runId: RUN, submissionId: 'submission-fixture' };
  const reply = await f.execute('math_project', { action: 'verification_reads', ...args });
  assert.equal(reply.isError, false); assert.equal(reply.details.coverage, 'unavailable');
  assert.deepEqual(f.calls, [{ method: 'project.verification_reads', args, context }]); assert.equal(f.stages.length, 0);
  f.controls.serviceError = Object.assign(new Error('opaque permission'), { code: 'PROJECT_OWNER_DENIED' });
  const denied = await f.execute('math_project', { action: 'verification_reads', ...args }); assert.equal(denied.isError, true); assert.equal(denied.details.error.code, 'PROJECT_OWNER_DENIED');
});
test('verification_reads requires all three IDs and refuses caller identity/locator selectors before dispatch', async t => {
  const f = await fixture(t, { nativeProjects: true }), input = { action: 'verification_reads', projectId: PROJECT, runId: RUN, submissionId: 'submission-fixture' };
  for (const key of ['projectId', 'runId', 'submissionId']) {
    const missing = { ...input }; delete missing[key]; assert.equal((await f.execute('math_project', missing)).isError, true);
  }
  assert.equal((await f.execute('math_project', { ...input, sessionId: 'spoof' })).isError, true);
  assert.equal(f.calls.length, 0); assert.equal(f.stages.length, 0);
});

test('project actions forward original bytes and the exact Host context without inferred IDs/defaults', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  for (const input of projectInputs) {
    assert.equal((await f.execute('math_project', input)).isError, false);
    const call = f.calls.at(-1), { action, ...args } = input;
    assert.equal(call.method, `project.${action}`); assert.deepEqual(call.args, args); assert.equal(call.context, context);
  }
  assert.equal(f.calls.some((call) => call.method === 'project.handles'), false);
  assert.equal(f.stages.length, 0);
});

test('doctor returns an invalid project as a diagnostic result', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const calls = [];
  f.projects.doctor = async (args, ctx) => { calls.push({ args, ctx }); return { projectId: args.projectId, state: 'invalid', error: { code: 'PROJECT_RECORD_INVALID' } }; };
  const result = await f.execute('math_project', { action: 'doctor', projectId: PROJECT });
  assert.equal(result.isError, false); assert.equal(result.details.error.code, 'PROJECT_RECORD_INVALID');
  assert.deepEqual(calls, [{ args: { projectId: PROJECT }, ctx: context }]);
});

test('the operator can read complete run diagnostics in order', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const runs = Array.from({ length: 450 }, (_, i) => ({
    researcher: 'Iris', runId: 'run-history-' + i, state: 'completed', cleanupPending: false,
  }));
  f.projects.doctor = async args => {
    assert.deepEqual(args, { projectId: PROJECT });
    return { projectId: PROJECT, runs };
  };
  const records = [];
  let cursor;
  do {
    const response = await f.execute('math_project', { action: 'doctor', projectId: PROJECT, ...(cursor && { cursor }) });
    assert.equal(response.isError, false);
    assert.ok(Buffer.byteLength(response.content[0].text) <= 32768);
    records.push(...resultText(response).runs);
    cursor = response.details.nextCursor;
  } while (cursor);
  assert.deepEqual(records, runs);
});

test('only arXiv probes the Main route; shared research reads use Refiner or research bindings', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const name = 'search_arxiv_theorems', gate = deferred();
  f.controls.routeGate = gate.promise;
  const pending = f.execute(name, valid[name]);
  await until(() => f.calls.length === 1);
  assert.deepEqual(f.calls, [{ method: 'project.handles', args: {}, context }]);
  gate.resolve();
  assert.equal((await pending).isError, false);
  assert.deepEqual(f.calls.at(-1), { method: 'project.' + name, args: valid[name], context });
  f.controls.handled = false;
  assert.equal((await f.execute(name, valid[name])).isError, false);
  assert.deepEqual(f.calls.slice(-2).map(c => c.method), ['project.handles', name]);
  f.controls.handled = true;
  f.service.handlesSession = () => true;
  for (const tool of Object.keys(valid).filter(key => !['math_research', name].includes(key))) {
    const before = f.calls.length;
    assert.equal((await f.execute(tool, valid[tool])).isError, false, tool);
    assert.deepEqual(f.calls.slice(before).map(c => c.method), [tool]);
  }
  f.service.handlesSession = () => false;
  f.projects.handlesRefiner = async () => true;
  f.projects.invokeRefiner = async (tool, args, ctx) => { f.calls.push({ method: 'refiner.' + tool, args, context: ctx }); return {}; };
  for (const tool of ['fact_get', 'fact_search', 'math_material_read', name]) {
    const before = f.calls.length;
    assert.equal((await f.execute(tool, valid[tool])).isError, false);
    assert.deepEqual(f.calls.slice(before), [{ method: 'refiner.' + tool, args: valid[tool], context }]);
  }
  const before = f.calls.length;
  f.projects.handlesRefiner = async () => null;
  assert.equal((await f.execute('fact_get', valid.fact_get)).details.error.code, 'REFINER_ROUTE_INVALID');
  assert.equal(f.calls.length, before);
});

test('Objective shared reads use the research binding or Main directly, never the arXiv route', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.service.handlesSession = path => path === other.sessionPath;
  for (const [name, args] of [['fact_get', { factId: FID }], ['fact_search', { query: 'Q' }],
    ['math_reference_read', { action: 'list' }]]) {
    for (const ctx of [context, other]) {
      const before = f.calls.length;
      assert.equal((await f.execute(name, args, ctx)).isError, false);
      assert.deepEqual(f.calls.slice(before), [{ method: ctx === context ? 'objective.' + name : name, args, context: ctx }]);
    }
  }
  const name = 'search_arxiv_theorems';
  const before = f.calls.length;
  assert.equal((await f.execute(name, valid[name], other)).isError, false);
  assert.deepEqual(f.calls.slice(before), [{ method: name, args: valid[name], context: other }]);
});

test('unknown route and native authorization failures never fall back to another authority', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  for (const handled of [null, undefined, {}, 'true', 1]) {
    f.controls.handled = handled; const before = f.calls.length;
    const response = await f.execute('search_arxiv_theorems', valid.search_arxiv_theorems);
    assert.equal(response.details.error.code, 'PROJECT_ROUTE_INVALID');
    assert.deepEqual(f.calls.slice(before).map((call) => call.method), ['project.handles']);
  }
  f.controls.handled = true; f.controls.routeError = Object.assign(new Error('fixture route failure'), { code: 'PROJECT_AUTHORITY_UNAVAILABLE' });
  assert.equal((await f.execute('search_arxiv_theorems', valid.search_arxiv_theorems)).details.error.code, 'PROJECT_AUTHORITY_UNAVAILABLE');
  delete f.controls.routeError; f.controls.serviceError = Object.assign(new Error('fixture denial'), { code: 'PROJECT_AUTHORITY_DENIED' });
  for (const [name, args, methods] of [
    ['search_arxiv_theorems', valid.search_arxiv_theorems, ['project.handles', 'project.search_arxiv_theorems']],
    ['team', { action: 'assign', objectiveId: 'obj-1', researchers: ['Iris'] }, ['objective.team']],
    ['fact_search', valid.fact_search, ['objective.fact_search']],
    ['verifier_fact_get', valid.verifier_fact_get, ['verifier_fact_get']],
  ]) {
    const before = f.calls.length; const response = await f.execute(name, args);
    assert.equal(response.details.error.code, 'PROJECT_AUTHORITY_DENIED');
    assert.deepEqual(f.calls.slice(before).map(call => call.method), methods);
  }
});

test('foreign/worker/verifier fixture denials pass through without legacy bypass; not a service security proof', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  f.controls.handled = false;
  f.controls.serviceError = Object.assign(new Error('fixture authorization denial'), { code: 'PROJECT_AUTHORITY_DENIED' });
  for (const label of ['foreign', 'worker', 'verifier']) {
    const ctx = { sessionPath: `/fixture/${label}.jsonl`, callToken: `opaque-${label}` };
    for (const input of projectInputs) {
      const before = f.calls.length; const response = await f.execute('math_project', input, ctx);
      assert.equal(response.isError, true); assert.equal(response.details.error.code, 'PROJECT_AUTHORITY_DENIED');
      assert.deepEqual(f.calls.slice(before).map((call) => call.method), [`project.${input.action}`]);
      assert.equal(f.calls.at(-1).context, ctx);
    }
  }
});

test('failed project status remains a successful query, never a restart or automatic recovery', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  f.controls.replies['project.status'] = { projectId: PROJECT, state: 'failed', indeterminate: true, error: { code: 'MAIN_UNCONFIRMED' } };
  const response = await f.execute('math_project', { action: 'status', projectId: PROJECT });
  assert.equal(response.isError, false); assert.deepEqual(response.details, f.controls.replies['project.status']);
  assert.deepEqual(f.calls.map((call) => call.method), ['project.status']);
});

test('project proof export needs no runId, preserves full canonical bytes and isolates legacy delivery caches', async (t) => {
  const f = await fixture(t, { nativeProjects: true }); f.projectValue.fact.markdown = markdown('Opaque fixture proof 字\r\n'.repeat(4000));
  const response = await f.execute('math_project', projectRequest);
  assert.equal(response.isError, false); assert.equal(response.details.fullTextInFile, true);
  assert.equal(Object.hasOwn(response.details, 'runId'), false); assert.equal(Object.hasOwn(response.details.fact, 'markdown'), false);
  assert.deepEqual(f.stages[0].bytes, Buffer.from(f.projectValue.fact.markdown));
  assert.equal(response.details.sha256, sha(f.stages[0].bytes)); assert.equal(response.details.bytes, f.stages[0].bytes.length);
  assert.ok(f.stages[0].input.path.startsWith(path.join(f.dataDir, 'research/project-exports', PROJECT) + path.sep));
  assert.equal((await fs.stat(f.stages[0].input.path)).mode & 0o777, 0o600);
  assert.equal((await f.execute('math_project', projectRequest)).details.fileId, response.details.fileId);
  assert.equal(f.stages.length, 1); assert.equal(f.calls.filter((call) => call.method === 'project.result').length, 2);
  assert.equal((await f.execute('math_research', request)).isError, false);
  assert.equal(f.stages.length, 2); assert.notEqual(f.stages[0].input.path, f.stages[1].input.path);
  assert.deepEqual(f.stages[0].bytes, f.stages[1].bytes);
  assert.equal((await f.execute('math_project', projectRequest, other)).details.resource.sessionId, 'session-b');
  assert.equal(f.stages.length, 3);
  f.controls.serviceError = Object.assign(new Error('fixture revocation'), { code: 'PROJECT_AUTHORITY_DENIED' });
  assert.equal((await f.execute('math_project', projectRequest)).isError, true); assert.equal(f.stages.length, 3);
});

test('project result lists without staging and rejects mismatched IDs, fake runId and invalid canonical headers', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  assert.equal((await f.execute('math_project', { action: 'result', projectId: PROJECT })).isError, false);
  f.controls.replies['project.result'] = { projectId: PROJECT, ...fixtureFactPage([], {}, PROJECT) };
  assert.equal((await f.execute('math_project', { action: 'result', projectId: PROJECT })).isError, false);
  for (const value of [
    { ...f.projectValue, projectId: 'other-project' }, { ...f.projectValue, runId: RUN }, { ...f.projectValue, projectId: null },
    { ...f.projectValue, fact: { ...f.projectValue.fact, fact_id: PRED } },
    { ...f.projectValue, fact: { ...f.projectValue.fact, markdown: 'Not canonical' } },
    { ...f.projectValue, fact: { ...f.projectValue.fact, predecessors: [] } },
  ]) {
    f.controls.replies['project.result'] = value;
    assert.equal((await f.execute('math_project', projectRequest)).isError, true);
  }
  assert.equal(f.stages.length, 0);
});

test('project attachment failure has project identity only and preserves complete proof for explicit retry', async (t) => {
  const f = await fixture(t, { nativeProjects: true }), original = structuredClone(f.projectValue);
  f.controls.stageError = new AppSdkError({ code: 'APP_CAPABILITY_DENIED', kind: 'permission', capability: 'app/session.stage-file', operation: 'resources.stage', message: 'PRIVATE_DETAIL' });
  const response = await f.execute('math_project', projectRequest);
  assert.equal(response.isError, true); assert.equal(response.details.factUnchanged, true);
  assert.equal(response.details.projectId, PROJECT); assert.equal(Object.hasOwn(response.details, 'runId'), false);
  assert.equal(response.details.error.requiredCapability, 'app/session.stage-file');
  assert.deepEqual(f.stages[0].bytes, Buffer.from(original.fact.markdown)); assert.deepEqual(f.projectValue, original);
  f.controls.stageError = null;
  assert.equal((await f.execute('math_project', projectRequest)).isError, false); assert.equal(f.stages.length, 2);
  assert.equal(f.stages[0].input.path, f.stages[1].input.path);
});

test('partial registration failure removes only its own installed handles and never owns service lifetime', async (t) => {
  const f = await fixture(t); const installed = [], removed = [];
  const sdk = { ...f.sdk, tools: { async register(tool) { if (installed.length === 3) throw new Error('registration fixture'); installed.push(tool.name); return () => removed.push(tool.name); } } };
  await assert.rejects(registerMathResearch(sdk, f.service), /registration fixture/); assert.deepEqual(removed, installed);
  assert.equal(f.calls.length, 0);
});

test('summary is an explicit creator dispatch with projectId and optional language only', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const input of [{ action: 'summary', projectId: PROJECT }, { action: 'summary', projectId: PROJECT, language: 'Simplified Chinese' }, { action: 'summary', projectId: PROJECT, language: '中文' }]) {
    const reply = await f.execute('math_project', input); assert.equal(reply.isError, false);
    const { action, ...args } = input; assert.deepEqual(f.calls.at(-1), { method: 'project.summary', args, context });
  }
  const before = f.calls.length;
  for (const input of [{ action: 'summary' }, { action: 'summary', projectId: '../x' }, { action: 'summary', projectId: PROJECT, language: '' },
    { action: 'summary', projectId: PROJECT, language: 'x'.repeat(65) }, { action: 'summary', projectId: PROJECT, language: 'English\nBad' },
    { action: 'summary', projectId: PROJECT, paperId: 'main' }, { action: 'summary', projectId: PROJECT, factIds: ['a'.repeat(16)] },
    { action: 'finalize', projectId: PROJECT, language: 'English' }]) assert.equal((await f.execute('math_project', input)).isError, true, JSON.stringify(input));
  assert.equal(f.calls.length, before);
});

test('research mode is optional at creation and only math_project can route an explicit change', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const action = 'set_research_mode', projectId = PROJECT;
  f.projects.setResearchMode = async (args, ctx) => {
    f.calls.push({ method: 'project.setResearchMode', args, context: ctx });
    return { ...args, changed: true, notificationQueued: false };
  };
  for (const researchMode of ['default', 'focused']) {
    const created = await f.execute('math_project', { action: 'create', problem: 'test', researchMode });
    assert.equal(created.isError, false);
    assert.deepEqual(f.calls.at(-1).args, { problem: 'test', researchMode });
    const result = await f.execute('math_project', { action, project_id: projectId, research_mode: researchMode });
    assert.equal(result.isError, false);
    assert.equal(result.details.notificationQueued, false);
    assert.deepEqual(f.calls.at(-1), { method: 'project.setResearchMode', args: { projectId, researchMode }, context });
  }
  const before = f.calls.length;
  const validChange = { action, projectId, researchMode: 'focused' };
  for (const input of [{ action, projectId }, { action, researchMode: 'focused' }, { ...validChange, projectId: '../bad' },
    { ...validChange, researchMode: 'other' }, { ...validChange, researchMode: null }, { ...validChange, research_mode: 'default' },
    { action: 'create', problem: 'test', researchMode: false }, { ...validChange, action: 'status' }]) {
    assert.equal((await f.execute('math_project', input)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal((await f.execute('team', validChange)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.calls.length, before);
});

test('Main graph queries and archival actions dispatch through Objective tools only', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const [name, args] of [
    ['main_fact_graph', { action: 'frontier' }], ['main_fact_graph', { action: 'closure', factIds: [FID] }],
    ['main_fact_graph', { action: 'diff', left: [FID], right: [PRED] }],
    ['fact_prune', { action: 'preview', factIds: [FID] }],
    ['fact_prune', { action: 'archive', factIds: [FID], reason: 'Superseded' }],
    ['fact_prune', { action: 'restore', factIds: [FID] }],
    ['fact_prune', { action: 'search', query: 'Lemma' }],
  ]) {
    const before = f.calls.length;
    assert.equal((await f.execute(name, args)).isError, false);
    assert.deepEqual(f.calls.slice(before), [{ method: 'objective.' + name.replace(/^main_/, ''), args, context }]);
  }
  for (const [name, args] of [['worker_fact_graph', { action: 'switch_proof', factId: FID, proofId: 'p' }],
    ['fact_prune', { action: 'archive', factIds: [FID] }]]) {
    assert.equal((await f.execute(name, args)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
});

test('reconciliation dispatches inspection or an explicit repair under the creator identity', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.projects.reconcileRuns = async (args, ctx) => {
    f.calls.push({ method: 'project.reconcileRuns', args, context: ctx });
    return { projectId: args.projectId, mode: args.mode, projectUpdated: false, allSettled: true, runs: [] };
  };
  for (const input of [
    { action: 'reconcile_runs', projectId: PROJECT, mode: 'inspect' },
    { action: 'reconcile_runs', projectId: PROJECT, mode: 'apply', runIds: [RUN] },
  ]) {
    const reply = await f.execute('math_project', input);
    assert.equal(reply.isError, false, JSON.stringify(reply.details));
    const { action, ...args } = input;
    assert.deepEqual(f.calls.at(-1), { method: 'project.reconcileRuns', args, context });
  }
  const before = f.calls.length;
  for (const input of [
    { action: 'reconcile_runs', projectId: PROJECT },
    { action: 'reconcile_runs', projectId: PROJECT, mode: 'force' },
    { action: 'reconcile_runs', projectId: PROJECT, mode: 'inspect', runIds: [] },
    { action: 'reconcile_runs', projectId: PROJECT, mode: 'inspect', runIds: ['not-a-run'] },
  ]) assert.equal((await f.execute('math_project', input)).isError, true, JSON.stringify(input));
  assert.equal(f.calls.length, before);
});

test('the tool reply identifies the failed Host operation without returning the private message', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.projects.goal = async () => {
    throw Object.assign(new Error('PRIVATE_HOST_MESSAGE /secret/path'), { code: 'APP_HOST_ERROR', operation: 'session:tool-selection', kind: 'host' });
  };
  const reply = await f.execute('math_goal', { action: 'resume', projectId: PROJECT });
  assert.equal(reply.isError, true);
  assert.equal(reply.details.error.code, 'APP_HOST_ERROR');
  assert.equal(reply.details.error.hostOperation, 'session:tool-selection');
  assert.equal(reply.details.error.hostKind, 'host');
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE_HOST_MESSAGE|\/secret\/path/);
});

test('MAIN_CONTROL_WORK_DENIED and MAIN_CONTROL_INACTIVE direct Main to status and preserve external recovery', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const [code, tool, args] of [
    ['MAIN_CONTROL_WORK_DENIED', 'team', { action: 'assign', researchers: ['Iris'], objectiveId: 'obj-1' }],
    ['MAIN_CONTROL_INACTIVE', 'goal', { action: 'complete', factIds: [FID] }],
  ]) {
    f.controls.serviceError = Object.assign(new Error('opaque'), { code });
    const denied = await f.execute(tool, args);
    assert.equal(denied.isError, true);
    assert.equal(denied.details.error.code, code);
    assert.deepEqual(denied.details.error.recovery, { tool: 'goal', action: 'status', arguments: {}, requiresUserApproval: false });
  }
  const external = await f.execute('math_goal', { action: 'resume', projectId: PROJECT });
  assert.deepEqual(external.details.error.recovery, { tool: 'math_goal', action: 'resume', arguments: { projectId: PROJECT }, requiresUserApproval: false });
});

test('search_arxiv_theorems delivers every index ID and exact theorem with a stable query', async t => {
  const f = await fixture(t), name = 'search_arxiv_theorems';
  const results = Array.from({ length: 10 }, (_, i) => ({
    theorem_id: 'Lemma ' + i, arxiv_id: '2301.' + i, title: 'Source ' + i,
    theorem: 'Σ\\alpha\n' + 'a'.repeat(3250) + '\n## Assumptions\ncondition ' + i,
  }));
  const response = { query: 'boundary', count: 10, results };
  f.controls.replies[name] = response;
  const first = await f.execute(name, { query: 'boundary' });
  assert.equal(first.isError, false);
  let page = first, all = [];
  do {
    assert.ok(Buffer.byteLength(page.content[0].text) <= 32768);
    assert.equal(page.details.complete, false);
    all.push(...page.details.results);
    if (!page.details.hasMore) break;
    page = await f.execute(name, { query: 'boundary', num_results: 10, cursor: page.details.nextCursor });
  } while (true);
  assert.deepEqual(all, results);
  const cursor = first.details.nextCursor;
  assert.equal((await f.execute(name, { query: 'changed', cursor })).details.error.code, 'READ_POSITION_INVALID');
  response.results[0].theorem += ' altered';
  assert.equal((await f.execute(name, { query: 'boundary', cursor })).details.error.code, 'READ_POSITION_INVALID');
});

test('malformed service results classify RESEARCH_RESULT_INVALID and sibling internal *_INVALID codes as internal_error', async t => {
  const f = await fixture(t);
  f.controls.replies.fact_search = { broken: NaN };
  const bad = await f.execute('fact_search', { query: 'x' });
  assert.equal(bad.isError, true);
  assert.equal(bad.details.error.code, 'RESEARCH_RESULT_INVALID');
  assert.equal(bad.details.error.category, 'internal_error');
  f.controls.replies.fact_search = 'not-an-object';
  const nonPlain = await f.execute('fact_search', { query: 'x' });
  assert.equal(nonPlain.isError, true);
  assert.equal(nonPlain.details.error.code, 'RESEARCH_RESULT_INVALID');
  assert.equal(nonPlain.details.error.category, 'internal_error');
});
