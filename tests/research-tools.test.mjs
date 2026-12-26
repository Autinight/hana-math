import { createPackagedRuntime } from './helpers/proof-runtime-fixture.mjs';
import { workerObservationMatches } from '../packages/hana-math/research/primitives.mjs';
import { runtimeModules } from './helpers/research-runtime-package-fixture.mjs';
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
import { formatToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';
import { projectResearchTools, standaloneResearchTools } from './helpers/research-tool-names.mjs';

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
      asOf: fixtureFactPage([], {}, PROJECT).page.asOf, facts: fixtureFactPage([{ fact_id: FID, predecessors: [PRED] }], {}, PROJECT).facts }); },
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
  assert.match(f.stages[0].bytes.toString(), /<!doctype html>/i);
  const calls = f.calls.length;
  for (const extra of [{ factId: FID }, { cursor: 'opaque' }, { limit: 1 }, { workerId: 'worker-1' }, { callToken: 'spoof' }]) {
    assert.equal((await f.execute('math_project', { action: 'graph', projectId: PROJECT, ...extra })).isError, true);
  }
  assert.equal(f.calls.length, calls);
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

function wireShape(schema) {
  const { description, ...shape } = schema;
  if (shape.properties) shape.properties = Object.fromEntries(Object.entries(shape.properties)
    .map(([name, field]) => [name, wireShape(field)]));
  return shape;
}
test('the registered role schema rejects excluded choices before dispatch and accepts optional nulls', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const [name, args, field, excluded] of [
    ['worker_fact_graph', { action: 'map' }, 'mode', 'notes'],
    ['fact_get', { factId: FID }, 'section', 'glossary'],
  ]) {
    const before = f.calls.length;
    const bad = await f.execute(name, { ...args, [field]: excluded });
    assert.equal(bad.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT', name);
    assert.equal(f.calls.length, before);
    assert.equal((await f.execute(name, { ...args, [field]: null })).isError, false, name);
    assert.deepEqual(f.calls.at(-1).args, args);
  }
  const reply = await f.execute('math_reference_read', { action: 'gm_search', query: 'Q' });
  assert.equal(reply.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT');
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

test('Fact selection preserves proof IDs and rejects legacy aliases and out-of-scope fields', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const name = 'fact_get', args = { factId: FID, section: 'proof', proofId: 'P2' };
  assert.equal((await f.execute(name, args)).isError, false);
  assert.deepEqual(f.calls.at(-1).args, args);
  for (const wrong of [{ fact_id: PRED }, { proof_id: 'P1' }, { researchers: ['Iris'] }, { add_continues: 1 }]) {
    assert.equal((await f.execute(name, { ...args, ...wrong })).isError, true);
  }
  assert.equal(f.calls.length, 1);
});

test('registers the exact formal tool surface with strict schemas and one-argument execution, without visibility-based authorization', async (t) => {
  const f = await fixture(t); assert.deepEqual([...f.tools.keys()], standaloneResearchTools);
  for (const tool of f.tools.values()) {
    assert.equal(tool.execute.length, 1); assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(Object.hasOwn(tool.parameters.properties, 'context'), false); assert.equal(Object.hasOwn(tool, 'isEnabledForAgentConfig'), false);
  }
  const parameters = name => f.tools.get(name).parameters.properties;
  assert.equal(parameters('fact_submit').source_id, undefined);
  assert.equal(parameters('fact_submit').glossary_introduces, undefined);
  for (const name of ['fact_get', 'fact_search', 'verifier_fact_get', 'math_material_read', 'search_arxiv_theorems']) {
    assert.deepEqual(f.tools.get(name).sessionPermission, { readOnly: true });
  }
  assert.equal(Object.hasOwn(f.tools.get('fact_submit'), 'sessionPermission'), false);
  const lookup = f.tools.get('fact_get');
  assert.deepEqual(lookup.parameters.required, ['factId']);
  assert.deepEqual(parameters('fact_get').section.anyOf[0].enum, ['statement', 'proof', 'intuition', 'proofs', 'full']);
  assert.deepEqual(parameters('fact_get').cursor.anyOf.map(s => s.type), ['string', 'null']);
  assert.deepEqual(Object.keys(parameters('verifier_fact_get')), ['factId', 'cursor']);
  for (const tool of f.tools.values()) assert.doesNotMatch(JSON.stringify({ description: tool.description, parameters: tool.parameters }), /\p{Script=Han}/u);
  const study = f.tools.get('math_research');
  assert.match(study.description, /authorized, time-limited/);
  assert.match(study.parameters.properties.action.description, /up to three Worker turns/);
  assert.equal(study.parameters.properties.timeoutSeconds.maximum, 900);
  const submission = f.tools.get('fact_submit');
  assert.match(submission.description, /independent verification/);
  assert.deepEqual(submission.parameters.required, ['proof']);
  assert.deepEqual(parameters('fact_submit').external_refs.anyOf[0].items, { type: 'object' });
  const indexSearch = f.tools.get('search_arxiv_theorems');
  assert.match(indexSearch.description, /semantic search.*arXiv.*theorems.*lemmas.*definitions/i);
  assert.match(indexSearch.description, /mathematical statements.*available arXiv and theorem IDs/);
  const indexFields = indexSearch.parameters.properties;
  assert.match(indexFields.query.description, /natural language or LaTeX/);
  assert.match(indexFields.num_results.description, /1–100.*default 10/);
  assert.match(indexFields.cursor.description, /same search results/);
  await f.registration.dispose(); await f.registration.dispose(); assert.deepEqual(f.removed, standaloneResearchTools);
  assert.equal((await f.execute('fact_search', valid.fact_search)).isError, true);
});

test('fact_get forwards opaque continuation cursors with the Fact and rejects offsets or caller identity', async t => {
  const f = await fixture(t);
  for (const cursor of [false, 1, {}, []]) {
    const res = await f.execute('fact_get', { factId: FID, cursor });
    assert.equal(res.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.match(res.details.error.message, /cursor/);
  }
  for (const extra of [{ offset: 2 }, { projectId: PROJECT }, { factId: null }]) {
    assert.equal((await f.execute('fact_get', { factId: FID, cursor: 'r1_next', ...extra })).isError, true);
  }
  assert.equal(f.calls.length, 0);
  for (const cursor of [null, '', 'r1_next']) {
    assert.equal((await f.execute('fact_get', { factId: FID, cursor })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, cursor ? { factId: FID, cursor } : { factId: FID });
  }
});

for (const name of ['math_research', 'math_project']) test(`${name} pagination schema, forwarding, DTO checks and full-get separation`, async t => {
  const f = await fixture(t, { nativeProjects: true }), native = name === 'math_project';
  const query = { action: 'result', [native ? 'projectId' : 'runId']: native ? PROJECT : RUN };
  const schema = f.tools.get(name).parameters;
  assert.ok(schema.properties.action.enum.includes('result')); assert.equal(schema.properties.factId.type, 'string');
  assert.equal(schema.properties.limit.maximum, 64); assert.equal(schema.properties.cursor.maxLength, 1024);
  assert.match(schema.properties.action.description, /result .*Fact previews/);
  assert.match(schema.properties.cursor.description, /same .*nextCursor/);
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

for (const name of ['math_research', 'math_project']) test(`${name} rejects noncanonical cursor before any service/Core admission`, async t => {
  const f = await fixture(t, { nativeProjects: true }), native = name === 'math_project';
  const frame = fixtureFactPage([{ fact_id: FID, predecessors: [PRED] }], {}, PROJECT);
  const raw = JSON.stringify({ asOf: frame.page.asOf, limit: 64, offset: 0, projectId: PROJECT, v: 1 });
  const variants = [raw.slice(0, -1) + ',"\\u0076":1}', raw.replace('"v":1', '"\\u0076":1,"v":1'),
    raw.replace('"v":1', '"\\u0076":1'), raw.replace('"projectId"', '"project\\u0049d"'),
    raw.replace('project-fixture', 'project\\u002dfixture'), raw.replace(frame.page.asOf, '\\u' + frame.page.asOf.charCodeAt(0).toString(16).padStart(4, '0') + frame.page.asOf.slice(1)),
    ' ' + raw, raw + '\n', raw.replace(/,/g, ', '),
    JSON.stringify({ v: 1, projectId: PROJECT, offset: 0, limit: 64, asOf: frame.page.asOf }),
    ...[['v', 1, '1e0'], ['v', 1, '1.0'], ['limit', 64, '64e0'], ['limit', 64, '64.0'], ['offset', 0, '0e0'], ['offset', 0, '0.0'], ['offset', 0, '-0']]
      .map(([key, original, value]) => raw.replace(`"${key}":${original}`, `"${key}":${value}`))];
  const query = { action: 'result', [native ? 'projectId' : 'runId']: native ? PROJECT : RUN };
  const before = f.calls.length;
  for (const text of variants) {
    const reply = await f.execute(name, { ...query, cursor: Buffer.from(text).toString('base64url') });
    assert.equal(reply.isError, true, text); assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT', text);
    assert.equal(f.calls.length, before, 'invalid cursor must not invoke the service and therefore cannot reach Core');
  }
  const canonical = await f.execute(name, { ...query, cursor: Buffer.from(raw).toString('base64url') });
  assert.equal(canonical.isError, false, JSON.stringify(canonical.details)); assert.equal(f.calls.length, before + 1);
  assert.equal(canonical.details.page.asOf, frame.page.asOf); assert.equal(canonical.details.page.startIndex, 0);
});

test('setup and tool-mode actions have strict schemas and preserve host owner context', async (t) => {
  const f = await fixture(t), schema = f.tools.get('math_research').parameters;
  for (const action of ['setup_status', 'set_tool_mode']) assert.ok(schema.properties.action.enum.includes(action));
  assert.equal(schema.properties.runId.type, 'string');
  assert.deepEqual(schema.properties.role.enum, ['main', 'worker', 'verifier']);
  assert.deepEqual(schema.properties.toolMode.enum, ['minimal', 'light', 'standard', 'full']);
  await f.execute('math_research', { action: 'setup_status', runId: RUN });
  await f.execute('math_research', { action: 'set_tool_mode', runId: RUN, role: 'main', toolMode: 'full' });
  assert.deepEqual(f.calls.map((c) => c.method), ['setupStatus', 'setToolMode']); assert.equal(f.calls[1].context, context);
  for (const input of [
    { action: 'setup_status' }, { action: 'setup_status', runId: RUN, role: 'main' },
    ...[null, 'inherit', {}, 'FULL'].map((toolMode) => ({ action: 'set_tool_mode', runId: RUN, role: 'main', toolMode })),
    { action: 'set_tool_mode', runId: RUN, toolMode: 'full' },
    ...['agentId', 'partial', 'sessionPath'].map((key) => ({ action: 'set_tool_mode', runId: RUN, role: 'main', toolMode: 'full', [key]: 'foreign' })),
  ]) assert.equal((await f.execute('math_research', input)).isError, true);
  assert.equal(f.calls.length, 2);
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

test('runtime catch keeps bounded primary and secondary diagnostics without internal error content', async (t) => {
  const f = await fixture(t);
  const primary = { code: 'RESEARCH_RUNTIME_FAILED', phase: 'watch', runtimeId: 'runtime-fixture', operation: 'fact_list',
    requestId: '12345678-1234-1234-1234-123456789abc', startOutcome: 'acknowledged', processTerminalConfirmed: false,
    cause: { code: 'APP_HOST_ERROR', operation: 'runtime.watch', kind: 'host', capability: 'app/runtime.execute', message: 'PRIVATE_SDK' },
    cleanup: { confirmed: false, errors: Array.from({ length: 40 }, () => ({ code: 'RPC_TIMEOUT', phase: 'cleanup-stop', message: 'PRIVATE_CLEANUP' })) } };
  f.controls.serviceError = Object.assign(new Error('PRIVATE_MESSAGE'), primary, { coreError: 'PRIVATE_CORE', coreResult: 'PRIVATE_RESULT', path: '/PRIVATE_PATH',
    runtime: { code: 'APP_RUNTIME_SANDBOX_UNAVAILABLE', path: 'PRIVATE_INVALID_DTO' },
    errors: Array.from({ length: 60 }, () => ({ primary })),
    resultCleanup: { confirmed: false, error: { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', runtime: { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', phase: 'dispose',
      sdk: { code: 'RPC_TIMEOUT', operation: 'runtime.stop', kind: 'timeout', capability: 'app/runtime.execute' }, details: 'PRIVATE_DETAIL' } } } });
  const response = await f.execute('math_research', { action: 'result', runId: RUN });
  assert.equal(response.isError, true); const error = response.details.error;
  assert.equal(error.code, 'RESEARCH_RUNTIME_FAILED'); assert.equal(error.runtime.requestId, primary.requestId);
  assert.equal(error.runtime.sdk.operation, 'runtime.watch'); assert.equal(error.runtime.requests.length, 32);
  assert.equal(error.runtime.cleanup.errors.length, 16); assert.equal(error.resultCleanup.confirmed, false);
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

test('unknown identity/receipt/path fields are rejected for every tool and each control action', async (t) => {
  const f = await fixture(t);
  const forbidden = ['role', 'model', 'path', 'projectId', 'author', 'verification', 'sessionId', 'scope', 'callToken', 'unknown'];
  for (const [name, input] of Object.entries(valid)) for (const key of forbidden) {
    if (name === 'math_material_read' && key === 'path') continue;
    assert.equal((await f.execute(name, { ...input, [key]: 'spoof' })).isError, true, `${name}.${key}`);
  }
  for (const action of ['status', 'result', 'stop']) for (const key of forbidden) assert.equal((await f.execute('math_research', { action, runId: RUN, [key]: 'spoof' })).isError, true);
  for (const input of [{ action: 'run', problem: 'fixture', runId: RUN }, { action: 'status', runId: RUN, factId: FID }, { action: 'stop', runId: RUN, problem: 'extra' }, { action: 'result', runId: RUN, timeoutSeconds: 90 }]) {
    assert.equal((await f.execute('math_research', input)).isError, true);
  }
  assert.equal(f.calls.length, 0);
});

test('array and non-string research actions cannot coerce into dispatch or bypass proof export', async (t) => {
  const f = await fixture(t); f.value.fact.markdown = markdown('Long software fixture only. '.repeat(1000));
  const inputs = [
    { ...request, action: ['result'] }, { ...request, action: [['result']] },
    { action: ['status'], runId: RUN }, { action: ['stop'], runId: RUN },
    { ...valid.math_research, action: ['run'] },
    ...[[], ['result', 'status'], null, undefined, false, true, 0, 1, {}, { 0: 'result', length: 1 }, { toString: 'result' }]
      .map((action) => ({ ...request, action })),
  ];
  for (const input of inputs) {
    const reply = await f.execute('math_research', input);
    assert.equal(reply.isError, true);
    assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.equal(f.calls.length, 0, 'invalid action must not reach any service method');
    assert.equal(f.stages.length, 0, 'invalid action must not create a delivery');
    assert.equal(reply.content[0].text.includes('Long software fixture'), false);
  }
});

test('the host stamps context last; absent context or old two-argument execute cannot manufacture identity', async (t) => {
  const f = await fixture(t);
  await f.execute('fact_search', { ...valid.fact_search, context: { sessionPath: '/victim', callToken: 'forged' } });
  assert.strictEqual(f.calls[0].context, context);
  const tool = f.tools.get('fact_search');
  assert.equal((await tool.execute(valid.fact_search, context)).isError, true);
  assert.equal((await tool.execute({ ...valid.fact_search, context: null })).isError, true);
  assert.equal(f.calls.length, 1);
  f.controls.serviceError = Object.assign(new Error('private host token should not leak'), { code: 'ROLE_DENIED' });
  const denied = await f.execute('fact_submit', valid.fact_submit, other);
  assert.equal(denied.isError, true); assert.equal(denied.details.error.code, 'ROLE_DENIED'); assert.strictEqual(f.calls.at(-1).context, other);
  assert.doesNotMatch(denied.content[0].text, /private host token/);
});

test('registration requires the internal input-rejection contract before registering any tool', async (t) => {
  const f = await fixture(t); let registrations = 0;
  const sdk = { ...f.sdk, tools: { async register() { registrations++; assert.fail('Incomplete service registered a tool'); } } };
  for (const hook of [undefined, null, false, {}]) {
    const service = { ...f.service, recordSubmissionInputRejection: hook };
    await assert.rejects(registerMathResearch(sdk, service), { code: 'RESEARCH_SERVICE_REQUIRED' });
  }
  assert.equal(registrations, 0); assert.equal(f.rejectionCalls.length, 0);
});

for (const nativeProjects of [false, true]) test(`fact_submit validation records only code with original Host context (projects=${nativeProjects})`, async (t) => {
  const f = await fixture(t, { nativeProjects }); f.controls.rejectionAuthorized = true;
  // Authorization is a fixture here, not a claim that this context has real worker authority.
  const ctx = Object.freeze({ ...context, messageText: 'OPAQUE_HOST_MESSAGE' });
  const invalid = { statement: 'PRIVATE_STATEMENT', proof: 'PRIVATE_PROOF', source_id: 'PRIVATE_SOURCE'.repeat(400) };
  const response = await f.execute('fact_submit', invalid, ctx);
  assert.equal(response.isError, true); assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.rejectionCalls.length, 1); assert.strictEqual(f.rejectionCalls[0].context, ctx);
  assert.deepEqual(Object.keys(f.rejectionCalls[0]), ['context', 'code']);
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

test('unauthorized false is not a record, success, retry or fallback', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = false;
  const response = await f.execute('fact_submit', { statement: 'PRIVATE_STATEMENT', proof: '' }, other);
  assert.equal(response.isError, true); assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.rejectionCalls.length, 1); assert.strictEqual(f.rejectionCalls[0].context, other);
  assert.deepEqual(f.rejectionRecords, []); assert.equal(f.calls.length, 0); assert.equal(f.stages.length, 0);
  assert.equal(Object.hasOwn(response.details, 'recorded'), false);
});

test('rejection hook is awaited once, without invoking the submission pipeline', async (t) => {
  const f = await fixture(t), gate = deferred(); t.after(() => gate.resolve());
  f.controls.rejectionAuthorized = true; f.controls.rejectionGate = gate.promise;
  let settled = false;
  const pending = f.execute('fact_submit', { statement: 'PRIVATE_STATEMENT' }).then(value => { settled = true; return value; });
  await until(() => f.rejectionCalls.length === 1);
  assert.equal(settled, false); assert.equal(f.rejectionRecords.length, 0); assert.equal(f.calls.length, 0);
  gate.resolve(); const response = await pending;
  assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.rejectionCalls.length, 1); assert.deepEqual(f.rejectionRecords, [{ code: 'RESEARCH_TOOL_INVALID_INPUT' }]);
});

for (const kind of ['sync', 'async', 'opaque-error']) test(`recording ${kind} failure never masks the original parameter error or retries`, async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true;
  const secondary = kind === 'opaque-error' ? {
    get code() { assert.fail('Secondary private error code read'); },
    get message() { assert.fail('Secondary private error message read'); },
  } : Object.assign(new Error('PRIVATE_PERSISTENCE_MESSAGE'), { code: 'PERSISTENCE_FAILED' });
  if (kind === 'sync') f.service.recordSubmissionInputRejection = (...args) => {
    assert.equal(args.length, 2); f.rejectionCalls.push({ context: args[0], code: args[1] }); throw secondary;
  };
  else f.controls.rejectionError = secondary;
  const response = await f.execute('fact_submit', { statement: 'PRIVATE_STATEMENT', proof: '' });
  assert.equal(response.isError, true); assert.equal(response.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE|PERSISTENCE_FAILED/);
  assert.equal(f.rejectionCalls.length, 1); assert.equal(f.rejectionRecords.length, 0); assert.equal(f.calls.length, 0);
});

test('failed invocation cannot manufacture an attributable rejection, even when a context property exists', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true; let getterReads = 0;
  const tool = f.tools.get('fact_submit');
  const getter = { context, statement: 'PRIVATE_STATEMENT' };
  Object.defineProperty(getter, 'proof', { enumerable: true, get() { getterReads++; return 'PRIVATE_PROOF'; } });
  const cycle = {}; cycle.self = cycle;
  for (const raw of [
    { statement: 'PRIVATE_STATEMENT' }, { statement: 'PRIVATE_STATEMENT', context: null },
    { ...valid.fact_submit, context: [] }, getter,
    { statement: 'PRIVATE_STATEMENT', proof: undefined, context },
    { statement: 'PRIVATE_STATEMENT', proof: 'x'.repeat(TEXT + 1), context },
    { ...valid.fact_submit, external_refs: [cycle], context },
    new Proxy({ ...valid.fact_submit, context }, {}),
  ]) assert.equal((await tool.execute(raw)).isError, true);
  assert.equal(getterReads, 0); assert.equal(f.rejectionCalls.length, 0); assert.equal(f.calls.length, 0);
  assert.equal((await tool.execute({ statement: 'PRIVATE_STATEMENT' }, context)).isError, true);
  assert.equal(f.rejectionCalls.length, 0);
});

test('other tool validation and post-disposal rejection do not call the submission hook', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true;
  assert.equal((await f.execute('fact_get', { fact_id: FID })).isError, true);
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
  assert.equal((await f.execute('fact_submit', input)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  delete f.controls.serviceError;
  f.controls.replies.fact_submit = undefined;
  assert.equal((await f.execute('fact_submit', input)).isError, true);
  f.controls.replies.fact_submit = { ok: false, error: { code: 'FIXTURE_INVOKE_FAILURE' } };
  assert.equal((await f.execute('fact_submit', input)).isError, true);
  assert.equal(f.calls.length, 4); assert.equal(f.rejectionCalls.length, 0); assert.equal(f.rejectionRecords.length, 0);
});

test('runtime validation does not trust mutable registration schemas', async (t) => {
  const f = await fixture(t); const tool = f.tools.get('fact_get');
  tool.parameters.additionalProperties = true; tool.parameters.properties.section.anyOf[0].enum.push('forged');
  assert.equal((await f.execute('fact_get', { ...valid.fact_get, section: 'forged' })).isError, true);
  assert.equal((await f.execute('fact_get', { ...valid.fact_get, role: 'main' })).isError, true); assert.equal(f.calls.length, 0);
});

test('nullable/default fields accept null cleanly on optional fields while rejecting invalid types', async (t) => {
  const f = await fixture(t);
  for (const [name, input] of [
    ['fact_get', { ...valid.fact_get, section: 'notes' }],
    ['fact_get', { ...valid.fact_get, proofId: 'P1' }],
    ['fact_search', { query: 'Q', limit: true }], ['fact_search', { query: 'Q', limit: 0 }],
    ['fact_submit', { ...valid.fact_submit, external_refs: ['citation'] }],
    ['fact_submit', { ...valid.fact_submit, predecessors: ['  '] }],
    ['search_arxiv_theorems', { query: 'fixture', num_results: 0 }],
  ]) assert.equal((await f.execute(name, input)).isError, true, `${name}: ${JSON.stringify(input)}`);
  assert.equal(f.calls.length, 0);
  for (const [name, input] of [
    ['fact_get', { ...valid.fact_get, section: null }],
    ['fact_search', { ...valid.fact_search, limit: null }],
    ['fact_submit', { ...valid.fact_submit, intuition: null, predecessors: [PRED] }],
    ['search_arxiv_theorems', { query: 'fixture', num_results: null }],
  ]) assert.equal((await f.execute(name, input)).isError, false, `${name}: ${JSON.stringify(input)}`);
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, external_refs: null })).isError, false);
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

test('UTF-8, small text, per-tool limits, item counts, depth and total JSON bytes are enforced without truncation', async (t) => {
  const f = await fixture(t);
  const proof = '界'.repeat(Math.floor(TEXT / 3));
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, proof })).isError, false);
  assert.equal(f.calls.at(-1).args.proof, proof);
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, proof: proof + '界' })).isError, true);
  for (const [name, key, maximum, base] of [['search_arxiv_theorems', 'query', 16384, {}], ['math_research', 'problem', 128 * 1024, { action: 'run' }]]) {
    assert.equal((await f.execute(name, { ...base, [key]: 'x'.repeat(maximum) })).isError, false);
    assert.equal((await f.execute(name, { ...base, [key]: 'x'.repeat(maximum + 1) })).isError, true);
  }
  for (const timeoutSeconds of [60, 900]) assert.equal((await f.execute('math_research', { ...valid.math_research, timeoutSeconds })).isError, false);
  for (const timeoutSeconds of [59, 901, 90.5, null, 'abc']) assert.equal((await f.execute('math_research', { ...valid.math_research, timeoutSeconds })).isError, true);
  const reference = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`key${i}`, 'fixture']));
  const submit = external_refs => f.execute('fact_submit', { ...valid.fact_submit, external_refs });
  assert.equal((await submit([reference])).isError, false);
  assert.equal((await submit([{ ...reference, excess: true }])).isError, true);
  assert.equal((await submit(Array.from({ length: 128 }, () => ({})))).isError, false);
  assert.equal((await submit(Array.from({ length: 129 }, () => ({})))).isError, true);
  assert.equal((await submit([{ a: { b: { c: { d: 'leaf' } } } }])).isError, false);
  assert.equal((await submit([{ a: { b: { c: { d: { e: 'leaf' } } } } }])).isError, true);
  const exact = { ...valid.fact_submit, external_refs: [{ a: 'x'.repeat(TEXT), b: 'x'.repeat(TEXT), c: 'x'.repeat(TEXT), d: '' }] };
  exact.external_refs[0].d = 'x'.repeat(TOTAL - Buffer.byteLength(JSON.stringify(exact)));
  assert.equal(Buffer.byteLength(JSON.stringify(exact)), TOTAL);
  assert.equal((await f.execute('fact_submit', exact)).isError, false);
  exact.external_refs[0].d += 'x'; assert.equal((await f.execute('fact_submit', exact)).isError, true);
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

test('NUL, invalid Unicode and non-JSON values are rejected without invoking getters', async (t) => {
  const f = await fixture(t); let getterReads = 0;
  const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { getterReads++; return 'fixture'; } });
  const hidden = Object.defineProperty({}, 'hidden', { value: 'hidden' }); const cycle = {}; cycle.self = cycle;
  const withSymbol = { [Symbol('not JSON')]: true }; const extraArray = []; extraArray.extra = true;
  const bad = [undefined, NaN, Infinity, 1n, () => {}, new Date(), new Map(), new Set(), Buffer.from('fixture'), new Proxy({}, {}), getter, hidden, cycle, withSymbol, new Array(1), extraArray, { toJSON() { getterReads++; return {}; } }, { value: '\0' }, { value: '\ud800' }, { ['bad\0key']: true }];
  for (const value of bad) assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, external_refs: [{ value }] })).isError, true);
  assert.equal(getterReads, 0); assert.equal(f.calls.length, 0);
});

test('a public submission cannot set retired glossary or source metadata', async t => {
  const f = await fixture(t);
  for (const extra of [{ glossary_introduces: { '\\alpha': 'Fixture symbol' } }, { source_id: null }]) {
    const reply = await f.execute('fact_submit', { ...valid.fact_submit, ...extra });
    assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.match(reply.details.error.message, new RegExp(Object.keys(extra)[0]));
  }
  assert.equal(f.calls.length, 0);
});

test('worker input validation errors return actionable static hints without leaking service error messages', async (t) => {
  const f = await fixture(t);
  const cases = [
    ['fact_submit', { ...valid.fact_submit, intuition: 123 }, /intuition/i],
    ['fact_submit', { ...valid.fact_submit, predecessors: [42] }, /predecessors/i],
    ['fact_submit', { ...valid.fact_submit, external_refs: ['arXiv:2301.00001'] }, /external_refs|bibliographic records/i],
    ['fact_submit', { proof: 'Missing statement.' }, /title and statement/i],
    ['fact_get', { factId: FID, proofId: 'P1' }, /select proof/i],
    ['fact_search', { query: ' ' }, /query/i],
  ];
  for (const [tool, input, pattern] of cases) {
    const reply = await f.execute(tool, input);
    assert.equal(reply.isError, true);
    assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.match(reply.details.error.message, pattern, `${tool}: ${reply.details.error.message}`);
  }
  // Service-thrown RESEARCH_TOOL_INVALID_INPUT must NEVER leak raw cause.message
  f.controls.serviceError = Object.assign(new Error('PRIVATE_CORE_FAILURE'), { code: 'RESEARCH_TOOL_INVALID_INPUT' });
  const leaked = await f.execute('fact_submit', valid.fact_submit);
  assert.equal(leaked.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.doesNotMatch(leaked.details.error.message, /PRIVATE_CORE_FAILURE/);
  delete f.controls.serviceError;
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

test('16 KiB chat boundary uses UTF-8 bytes, not character count', async (t) => {
  const f = await fixture(t); const header = markdown('');
  f.value.fact.markdown = header + 'x'.repeat(16384 - Buffer.byteLength(header));
  const small = await f.execute('math_research', request); assert.equal(Buffer.byteLength(small.details.fact.markdown), 16384);
  f.value.fact.markdown = header + '字'.repeat(6000);
  const large = await f.execute('math_research', request); assert.equal(Object.hasOwn(large.details.fact, 'markdown'), false); assert.equal(f.stages.length, 2);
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
  ['missing sessionId', { resource: { kind: 'session-file', fileId: 'x' } }],
  ['numeric fileId', { resource: { kind: 'session-file', fileId: 1, sessionId: 'session-a' } }],
  ['ok false', { ok: false, resource: { kind: 'session-file', fileId: 'x', sessionId: 'session-a' } }],
  ['error', { error: 'denied', resource: { kind: 'session-file', fileId: 'x', sessionId: 'session-a' } }],
]) test(`invalid stage receipt ${label} is an error, not a delivered proof`, async (t) => {
  const f = await fixture(t); f.controls.stageReceipt = receipt;
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_EXPORT_FAILED'); assert.equal(reply.details.delivery, 'failed');
  assert.equal(reply.details.error.category, 'recoverable_state');
  assert.equal(Object.hasOwn(reply.details, 'resource'), false); assert.equal(Object.hasOwn(reply.details, 'fileId'), false);
  assert.equal(reply.details.factUnchanged, true); assert.deepEqual(f.stages[0].bytes, Buffer.from(f.value.fact.markdown));
});

for (const [label, metadata] of [
  ['SDK capability field', { code: 'APP_CAPABILITY_DENIED', kind: 'permission', capability: 'app/session.stage-file', message: 'PRIVATE_STAGE_ERROR' }],
  ['SDK capability field without a specialized code', { code: 'APP_HOST_ERROR', capability: 'app/session.stage-file', message: 'PRIVATE_STAGE_ERROR' }],
  ['permission code plus capability name', { code: 'CAPABILITY_DENIED', kind: 'permission', message: 'Denied app/session.stage-file; PRIVATE_STAGE_ERROR' }],
  ['legacy named denial', { code: 'APP_HOST_ERROR', message: 'App requires app/session.stage-file permission. PRIVATE_STAGE_ERROR' }],
]) test(`stage-file denial via ${label} names the required capability without exposing the host error or changing facts`, async (t) => {
  const f = await fixture(t); const original = structuredClone(f.value);
  f.controls.stageError = new AppSdkError({ operation: 'resources.stage', ...metadata });
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_EXPORT_FAILED');
  assert.equal(reply.details.error.category, 'permission_denied');
  assert.equal(reply.details.error.requiredCapability, 'app/session.stage-file');
  assert.match(reply.details.error.message, /App Capabilities page in Hana settings/);
  assert.match(reply.details.error.message, /user to authorize app\/session\.stage-file for Hana Math/);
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
  ['file-copy EPERM', { code: 'EPERM', message: 'Permission denied; PRIVATE_STAGE_ERROR' }],
  ['filesystem permission model', { code: 'ERR_ACCESS_DENIED', message: 'File write access denied; PRIVATE_STAGE_ERROR' }],
  ['transport timeout', { code: 'RPC_TIMEOUT', kind: 'timeout', capability: 'app/session.stage-file', message: 'Timed out checking app/session.stage-file; PRIVATE_STAGE_ERROR' }],
  ['different named capability', { code: 'APP_CAPABILITY_DENIED', kind: 'permission', capability: 'app/resources.write', message: 'Denied source permission before app/session.stage-file; PRIVATE_STAGE_ERROR' }],
  ['unnamed capability denial', { code: 'CAPABILITY_DENIED', kind: 'permission', message: 'PRIVATE_STAGE_ERROR' }],
  ['similar capability name', { code: 'CAPABILITY_DENIED', kind: 'permission', message: 'Denied app/session.stage-files; PRIVATE_STAGE_ERROR' }],
  ['ordinary named stage exception', { code: 'APP_HOST_ERROR', message: 'Unexpected exception while handling app/session.stage-file; PRIVATE_STAGE_ERROR' }],
]) test(`${label} does not misreport a missing stage-file grant`, async (t) => {
  const f = await fixture(t); const original = structuredClone(f.value);
  f.controls.stageError = new AppSdkError({ operation: 'resources.stage', ...metadata });
  const reply = await f.execute('math_research', request);
  assert.equal(reply.isError, true); assert.equal(reply.details.error.code, 'FACT_EXPORT_FAILED');
  assert.equal(reply.details.error.cause, metadata.code);
  assert.equal(Object.hasOwn(reply.details.error, 'requiredCapability'), false);
  assert.doesNotMatch(reply.details.error.message, /应用能力|stage-file|授权/);
  assert.doesNotMatch(reply.content[0].text, /PRIVATE_STAGE_ERROR/);
  assert.deepEqual(f.value, original); assert.equal(f.stages.length, 1);
});

test('stage failure leaves the canonical result intact and can retry without overwriting exports or caching failure', async (t) => {
  const f = await fixture(t); const original = structuredClone(f.value);
  f.controls.stageError = Object.assign(new Error('host-token-fixture-secret'), { code: 'FORBIDDEN' });
  const failed = await f.execute('math_research', request);
  assert.equal(failed.isError, true); assert.equal(failed.details.error.cause, 'FORBIDDEN'); assert.doesNotMatch(failed.content[0].text, /host-token-fixture-secret/);
  assert.deepEqual(f.value, original); assert.deepEqual(f.calls.map((call) => call.method), ['result']);
  f.controls.stageError = null; const success = await f.execute('math_research', request);
  assert.equal(success.isError, false); assert.equal(f.stages.length, 2); assert.equal(f.stages[0].input.path, f.stages[1].input.path);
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
  assert.doesNotMatch(reply.details.error.message, /应用能力|stage-file|授权/);
  assert.equal(await fs.readFile(protectedFile, 'utf8'), 'Protected fixture content');
  if (conflict === 'existing-content') assert.equal(await fs.readFile(path.join(directory, `${FID}-${sha(Buffer.from(f.value.fact.markdown))}.md`), 'utf8'), 'Existing export must not be overwritten');
});

test('proof export works with Node filesystem grants limited to the module files and App data root', async (t) => {
  const f = await fixture(t);
  const appRoot = new URL('../packages/hana-math/', import.meta.url);
  const moduleUrl = new URL('research-tools.mjs', appRoot);
  const modules = [
    'action-registry', 'context-service', 'data-compat', 'error-catalog',
    'fact-sections', 'idempotency-store', 'lines.generated', 'material-read', 'messages.generated', 'messages',
    'native-literature', 'objective-tools', 'objective-prompts.generated', 'operator-interview', 'paper-studio/project-read-query', 'prepared-tool-selection',
    'project-core-access', 'project-graph', 'project-references',
    'refinement/primitives', 'refiner-session', 'research-bindings', 'research-session-info', 'research-tools',
    'research/tool-declarations', 'research/tool-input', 'research/tool-values', 'research/tool-replies', 'research/tool-delivery',
    ...runtimeModules.map(file => file.slice(0, -4)), 'runtime/settled-read-delivery', 'session-naming', 'team-tools', 'tool-contracts',
    'tool-normalizer', 'tool-text.generated', 'tool-text', 'ui/dashboard/graph-provenance', 'ui/dashboard/snapshot',
    'verification-report', 'worker-policy',
  ];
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
    ...modules.map(name => `--allow-fs-read=${fileURLToPath(new URL(name + '.mjs', appRoot))}`),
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

test('SUBMISSION_CORE_BUSY projects static explicit-retry guidance and only safe Runtime diagnostics', async t => {
  const f = await fixture(t);
  f.controls.serviceError = Object.assign(new Error('PRIVATE source message'), { code: 'SUBMISSION_CORE_BUSY',
    coreError: { code: 'busy', message: '/PRIVATE/core/path' }, context: { callToken: 'PRIVATE token' },
    runtime: { code: 'RESEARCH_RUNTIME_REJECTED', requestId: 'a9ce7831-83e1-45af-8a5f-3fe37dd72af8', operation: 'prepare_submission',
      phase: 'result', startOutcome: 'acknowledged', processTerminalConfirmed: true, indeterminate: false, cleanup: { confirmed: true, errors: [] } } });
  const result = await f.execute('fact_submit', valid.fact_submit);
  assert.equal(result.isError, true); assert.equal(result.details.error.code, 'SUBMISSION_CORE_BUSY');
  assert.match(result.details.error.message, /did not execute in Core and did not register a candidate/);
  assert.match(result.details.error.message, /same worker, if still active, may explicitly retry/);
  assert.match(result.details.error.message, /No automatic replay/);
  assert.equal(result.details.error.runtime.operation, 'prepare_submission'); assert.equal(result.details.error.runtime.cleanup.confirmed, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|coreError|callToken/); assert.equal(f.calls.length, 1);
});

test('Main goal receives the original Host context without caller-selected identity, budgets or review points', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const goal = f.tools.get('goal');
  assert.deepEqual(goal.parameters.properties.action.enum, ['status', 'complete']);
  assert.equal(Object.hasOwn(goal.parameters.properties, 'force'), false);
  assert.equal(goal.sessionPermission.auto, 'allow');
  assert.equal(Object.hasOwn(f.tools.get('math_goal'), 'sessionPermission'), false);
  for (const request of [{ action: 'status' },
    { action: 'complete', factIds: [FID], narrative: 'Original result' }]) {
    assert.equal((await f.execute('goal', { narrative: '', factIds: [], ...request })).isError, false);
    assert.deepEqual(f.calls.at(-1), { method: 'objective.goal', args: request, context });
    assert.strictEqual(f.calls.at(-1).context, context);
  }
  for (const request of [...['start', 'acknowledge', 'wait', 'continue_work', 'pause', 'stop', 'resume'].map(action => ({ action })),
    { action: 'complete', factIds: [] }, { action: 'stop', force: true }, { action: 'status', maxAutomaticContinues: 5 },
    ...['actor', 'sessionId', 'projectId', 'goalId', 'generation', 'controlAt', 'auditAt', 'authorized'].map(key => ({ action: 'status', [key]: null }))]) {
    assert.equal((await f.execute('goal', request)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(f.calls.length, 2);
});

test('math_goal registers strict action shapes and forwards the genuine context without legacy routing', async t => {
  const f = await fixture(t, { nativeProjects: true }), identity = { projectId: PROJECT, goalId: 'goal-fixture', generation: 1 };
  const requests = [{ action: 'start', projectId: PROJECT, authorized: true }, ...['resume', 'status', 'pause', 'stop'].map(action => ({ action, projectId: PROJECT })),
    { action: 'resume', projectId: PROJECT, newMain: true }, { action: 'stop', projectId: PROJECT, force: true }];
  for (const request of requests) {
    const validation = validateStrictJsonSchemaValue(request, f.tools.get('math_goal').parameters);
    assert.ok(validation.ok, validation.errors.join(', '));
    assert.equal((await f.execute('math_goal', request)).isError, false);
    const { action, ...args } = request; assert.deepEqual(f.calls.at(-1).args, args); assert.equal(f.calls.at(-1).method, `goal.${action}`); assert.equal(f.calls.at(-1).context, context);
  }
  assert.equal(f.calls.some(c => c.method === 'project.handles'), false);
  f.controls.replies['goal.status'] = { projectId: PROJECT, managed: true, state: 'blocked', error: 'OPAQUE_ERROR' };
  assert.equal((await f.execute('math_goal', { action: 'status', projectId: PROJECT })).isError, false);
  const before = f.calls.length;
  for (const request of [{ action: 'acknowledge', ...identity, controlAt: 0, auditAt: 1 },
    ...['wait', 'continue_work'].map(action => ({ action, ...identity })), { action: 'complete', ...identity, factIds: [FID] },
    { action: 'start', authorized: true }, { action: 'start', projectId: 'project-', authorized: true },
    { action: 'start', projectId: PROJECT }, { action: 'start', projectId: PROJECT, authorized: false },
    ...[{ authorized: 'true' }, { authorized: null }, { actor: 'creator' }, { creator: true }, { sessionId: 'spoof' }, { callToken: 'spoof' }]
      .map(extra => ({ action: 'start', projectId: PROJECT, authorized: true, ...extra })),
    { action: 'resume', ...identity }, { action: 'acknowledge', ...identity }, { action: 'acknowledge', ...identity, controlAt: -1 },
    { action: 'acknowledge', ...identity, auditAt: 1.5 }, { action: 'wait', ...identity, generation: 0 }, { action: 'wait', ...identity, goalId: '../goal' },
    { action: 'wait', ...identity, generation: Number.MAX_SAFE_INTEGER + 1 }, { action: 'stop', projectId: PROJECT, force: 'true' },
    { action: 'complete', ...identity, factIds: [] },
    { action: 'complete', ...identity, factIds: Array.from({ length: 65 }, (_, i) => i.toString(16).padStart(16, '0')) },
    { action: 'start', projectId: PROJECT, authorized: true, maxAutomaticContinues: 0 },
    { action: 'resume', projectId: PROJECT, maxAutomaticContinues: 2 },
    { action: 'status', projectId: 'not-project' }, { action: 'status', projectId: PROJECT, callToken: 'spoof' }, { action: 'finalize', projectId: PROJECT }]) {
    const denied = await f.execute('math_goal', request);
    assert.equal(denied.isError, true, JSON.stringify(request));
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(f.calls.length, before);
  const goal = f.tools.get('math_goal'); assert.equal(goal.parameters.additionalProperties, false);
  assert.deepEqual(goal.parameters.properties.action.enum, ['start', 'resume', 'status', 'pause', 'stop']);
  for (const key of ['goalId', 'generation', 'controlAt', 'auditAt', 'factIds', 'narrative', 'maxAutomaticContinues'])
    assert.ok(!Object.hasOwn(goal.parameters.properties, key), key);
  assert.match(goal.parameters.properties.action.description, /pause .*without stopping Worker runs[\s\S]*stop .*stop for all project Workers/);
  assert.match(goal.parameters.properties.authorized.description, /true only with explicit permission/);
  assert.deepEqual(goal.parameters.required, ['action', 'projectId']);
  assert.equal((await fixture(t)).tools.has('math_goal'), false);
});

test('D04 external and Main Goal tools reject retired restart permissions before dispatch', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const start = { action: 'start', projectId: PROJECT, authorized: true };
  for (const [name, request] of [['math_goal', start], ['goal', { action: 'status' }]]) {
    const schema = f.tools.get(name).parameters;
    for (const key of ['restartAuthorization', 'restart_authorization']) {
      assert.equal(Object.hasOwn(schema.properties, key), false);
      for (const value of [null, {}, { resume: 'none' }, { resume: 'preserve-budget' }]) {
        const input = { ...request, [key]: value };
        assert.equal(validateStrictJsonSchemaValue(input, schema).ok, false);
        const denied = await f.execute(name, input);
        assert.equal(denied.isError, true, JSON.stringify(input));
        assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
        assert.ok(denied.details.error.message.includes(key), denied.details.error.message);
      }
    }
  }
  assert.deepEqual(f.calls, []);
  assert.equal((await f.execute('math_goal', start)).isError, false);
  assert.deepEqual(f.calls, [{ method: 'goal.start', args: { projectId: PROJECT, authorized: true }, context }]);
});

test('project policy and force schemas opt in explicitly without changing timed controls', async t => {
  const f = await fixture(t, { nativeProjects: true }), schema = f.tools.get('math_project').parameters;
  assert.equal('workerPolicy' in schema.properties, false);
  assert.equal(schema.properties.force.type, 'boolean');
  assert.equal(Object.hasOwn(f.tools.get('math_research').parameters.properties, 'workerPolicy'), false);
  assert.equal(Object.hasOwn(f.tools.get('math_research').parameters.properties, 'force'), false);
  const input = { action: 'create', problem: '  opaque original\r\n', operatorProfile: 'opaque operator\t' };
  assert.equal((await f.execute('math_project', input)).isError, false);
  const { action, ...args } = input;
  assert.deepEqual(f.calls.at(-1).args, args);
  assert.equal(f.calls.at(-1).context, context);
  for (const force of [true, false]) {
    assert.equal((await f.execute('math_project', { action: 'stop', projectId: PROJECT, force })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, { projectId: PROJECT, force }); assert.equal(f.calls.at(-1).context, context);
  }
  assert.match(schema.properties.startGoal.description, /when ready unless false/);
  assert.match(schema.properties.operatorProfile.description, /cannot grant permissions/);
  assert.match(f.tools.get('math_goal').parameters.properties.action.description, /ready project.*explicit permission.*roster and Capacity/);
  assert.equal((await f.execute('math_project', { action: 'create', problem: 'opaque idle', startGoal: false })).isError, false);
  assert.deepEqual(f.calls.at(-1).args, { problem: 'opaque idle', startGoal: false });
  assert.equal((await f.execute('math_project', { action: 'create', problem: 'opaque bad', startGoal: 'false' })).isError, true);
});

test('invalid project policies and per-start overrides are rejected before any service call', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const workerPolicy of [null, [], 'research', { maxRounds: -1 }, { maxRounds: 0.5 }, { roundTimeoutSeconds: 0 },
    { roundDelaySeconds: -1 }, { roundTimeoutSeconds: 2147484 }, { maxConsecutiveFailures: -1 }, { unknown: true }]) {
    assert.equal((await f.execute('math_project', { action: 'create', problem: 'opaque', workerPolicy })).isError, true);
  }
  for (const input of [{ action: 'start', projectId: PROJECT, workerPolicy: {} }, { action: 'start', projectId: PROJECT, force: true },
    { action: 'stop', projectId: PROJECT, workerPolicy: {} }, { action: 'stop', projectId: PROJECT, force: 'true' },
    { action: 'create', problem: 'opaque', force: true }, { action: 'create', problem: 'opaque', timeoutSeconds: 14400 }]) {
    assert.equal((await f.execute('math_project', input)).isError, true);
  }
  assert.equal(f.calls.length, 0);
});

test('operator addresses a researcher by name, and cannot restore numbered slots', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const project = f.tools.get('math_project').parameters.properties;
  for (const key of ['workers', 'workerLabels', 'enabledWorkerIds', 'workerId', 'model', 'thinkingLevel', 'timeoutSeconds', 'offset']) {
    assert.equal(Object.hasOwn(project, key), false, key);
  }
  for (const action of ['start', 'worker_models', 'configure_workers']) {
    assert.equal((await f.execute('math_project', { action, projectId: PROJECT })).isError, true);
  }
  assert.equal((await f.execute('math_project', { action: 'create', problem: 'opaque', workers: 2 })).isError, true);
  assert.equal((await f.execute('math_project', { action: 'stop', projectId: PROJECT, workerId: 'worker-1' })).isError, true);
  assert.equal(f.calls.length, 0);
  for (const action of ['stop', 'recheck']) {
    const args = { projectId: PROJECT, researcher: 'Iris', ...(action === 'recheck' && { runId: RUN }) };
    assert.equal((await f.execute('math_project', { action, ...args })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, args);
  }
});

test('optional projects register English strict tools without changing the timed schemas', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  assert.deepEqual([...f.tools.keys()], projectResearchTools);
  const project = f.tools.get('math_project');
  assert.equal(project.execute.length, 1); assert.equal(project.parameters.additionalProperties, false);
  assert.deepEqual(project.parameters.properties.action.enum, ['operator_read', 'operator_save', 'ipc_usage', 'set_research_mode', 'attach_reference', 'detach_reference', 'create', 'resume_setup', 'list', 'status', 'stop', 'result', 'graph', 'dashboard_snapshot', 'dashboard_overview', 'dashboard_follow', 'dashboard_unfollow', 'doctor', 'recheck', 'reconcile_runs', 'verification_reads', 'finalize', 'summary', 'summary_status', 'summary_result', 'summary_stop']);
  assert.deepEqual(project.parameters.required, ['action']);
  assert.equal(project.parameters.properties.problem.type, 'string'); assert.equal(project.parameters.properties.projectId.type, 'string');
  for (const [name, tool] of f.tools) assert.equal(Object.hasOwn(tool.parameters, 'oneOf'), false, name);
  for (const tool of f.tools.values()) assert.doesNotMatch(JSON.stringify({ description: tool.description, parameters: tool.parameters }), /\p{Script=Han}/u);
  const timed = await fixture(t);
  for (const name of standaloneResearchTools) assert.deepEqual(f.tools.get(name).parameters, timed.tools.get(name).parameters, name);
  for (const key of ['workerId', 'worker_id', 'model', 'thinkingLevel', 'displayTitle', 'subgoalId', 'idempotencyKey']) {
    for (const source of [f, timed]) {
      assert.equal((await source.execute('fact_submit', { ...valid.fact_submit, [key]: null })).isError, true, key);
      assert.equal(source.calls.length, 0);
    }
  }
  await f.registration.dispose(); assert.deepEqual(f.removed, projectResearchTools);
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
  assert.match(error.message, /without newMain/);
  assert.equal(error.recovery.tool, 'math_goal');
  assert.deepEqual(error.recovery.arguments, { projectId: PROJECT });
});

test('Main delivery recovery explains receipt, interrupted execution and missing idle evidence separately', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const [code, hint] of [
    ['MAIN_CONTROL_SEND_UNSETTLED', /mainDelivery/],
    ['MAIN_CONTROL_SEND_COMPLETION_FAILED', /execution/i],
    ['MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED', /queue/i],
    ['MAIN_CONTROL_MAIN_NOT_IDLE', /busy/i],
  ]) {
    f.controls.serviceError = Object.assign(new Error('PRIVATE'), { code });
    const { error } = (await f.execute('math_goal', { action: 'resume', projectId: PROJECT, newMain: true })).details;
    assert.equal(error.code, code);
    assert.match(error.message, hint);
    assert.equal(error.recovery.action, 'status');
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE|reconcile_runs/);
  }
});

test('Main run blockers point to read-only project diagnostics, not manual recovery', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const code of ['PROJECT_HISTORY_UNCONFIRMED', 'PROJECT_RUN_HISTORY_UNCONFIRMED', 'PROJECT_WORKER_UNSETTLED', 'PROJECT_CORE_UNSETTLED']) {
    f.controls.serviceError = Object.assign(new Error(code), { code });
    for (const [tool, args] of [['team', { action: 'withdraw', researcher: 'Iris' }], ['goal', { action: 'complete', factIds: [FID] }]]) {
      const reply = await f.execute(tool, args);
      const { error } = reply.details;
      assert.equal(error.code, code);
      assert.match(error.message, /status|doctor/i);
      assert.doesNotMatch(JSON.stringify(error), /recheck|reconcil|apply/i);
      if (code !== 'PROJECT_CORE_UNSETTLED') assert.deepEqual(error.recovery, {
        tool: 'team', action: 'status', arguments: {}, requiresUserApproval: false,
      });
    }
  }
});

test('recheck strictly requires an explicit project, researcher and run, declares Host mutations and forwards the genuine context', async t => {
  const f = await fixture(t, { nativeProjects: true }), args = { projectId: PROJECT, researcher: 'Iris', runId: RUN };
  const tool = f.tools.get('math_project');
  for (const key of Object.keys(args)) assert.equal(tool.parameters.properties[key].type, 'string');
  assert.match(tool.parameters.properties.action.description, /recheck .*authorized repair.*cancel schedules, abort sessions or mark tasks failed/);
  assert.equal(tool.autoAllow, undefined);
  for (const key of Object.keys(args)) {
    const input = { action: 'recheck', ...args }; delete input[key];
    assert.equal((await f.execute('math_project', input)).isError, true);
    for (const value of [null, 1, '', ...(key === 'researcher' ? [' '.repeat(3), 'A'.repeat(65)] : ['../escape'])]) assert.equal((await f.execute('math_project', { action: 'recheck', ...args, [key]: value })).isError, true);
  }
  for (const key of ['all', 'force', 'timeoutSeconds', 'sessionPath', 'callToken', 'guard', 'role', 'readOnly', 'worker', 'workerId'])
    assert.equal((await f.execute('math_project', { action: 'recheck', ...args, [key]: true })).isError, true);
  assert.equal(f.calls.length, 0);
  const reply = await f.execute('math_project', { action: 'recheck', ...args });
  assert.equal(reply.isError, false); assert.equal(reply.details.code, 'RECHECK_NOT_NEEDED');
  assert.deepEqual(f.calls, [{ method: 'project.recheck', args, context }]); assert.equal(f.stages.length, 0);
});

test('verification_reads is an explicit read-only dispatch, unavailable coverage is not a tool error', async t => {
  const f = await fixture(t, { nativeProjects: true }), args = { projectId: PROJECT, runId: RUN, submissionId: 'submission-fixture' };
  const { properties } = f.tools.get('math_project').parameters;
  for (const key of Object.keys(args)) assert.equal(properties[key].type, 'string');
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
    assert.equal((await f.execute('math_project', { ...input, [key]: '../escape' })).isError, true);
  }
  for (const key of ['sessionId', 'sessionPath', 'path', 'scope', 'role', 'author', 'workerId', 'agentId', 'factId', 'readOnly', 'budget']) assert.equal((await f.execute('math_project', { ...input, [key]: 'spoof' })).isError, true);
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

test('M04 doctor registers a readonly action and keeps coded diagnostic failures as query results', async t => {
  const f = await fixture(t, { nativeProjects: true }), tool = f.tools.get('math_project');
  assert.ok(tool.parameters.properties.action.enum.includes('doctor')); assert.equal(tool.parameters.properties.projectId.type, 'string');
  assert.match(tool.parameters.properties.action.description, /doctor .*diagnostics without repairing/);
  const calls = [];
  f.projects.doctor = async (args, ctx) => { calls.push({ args, ctx }); return { projectId: args.projectId, state: 'invalid', error: { code: 'PROJECT_RECORD_INVALID' } }; };
  const result = await f.execute('math_project', { action: 'doctor', projectId: PROJECT });
  assert.equal(result.isError, false); assert.equal(result.details.error.code, 'PROJECT_RECORD_INVALID');
  assert.deepEqual(calls, [{ args: { projectId: PROJECT }, ctx: context }]);
  for (const extra of [{ action: 'doctor' }, { action: 'doctor', projectId: '../escape' },
    ...['role', 'actor', 'sessionId', 'runId', 'callToken', 'force', 'offset', 'recover'].map(key => ({ action: 'doctor', projectId: PROJECT, [key]: 'spoof' }))]) {
    assert.equal((await f.execute('math_project', extra)).isError, true);
  }
  assert.equal(calls.length, 1);
});

test('G14 the operator can read complete run diagnostics in order', async t => {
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

test('project controls reject unknown, identity and cross-action fields before routing', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  for (const input of projectInputs) for (const name of ['role', 'author', 'agentId', 'model', 'session', 'sessionId', 'sessionPath', 'cwd', 'callToken', 'scope', 'runId', 'unknown']) {
    assert.equal((await f.execute('math_project', { ...input, [name]: 'spoof' })).isError, true, `${input.action}.${name}`);
  }
  for (const input of [
    { action: 'create', problem: 'fixture', projectId: PROJECT }, { action: 'create', problem: 'fixture', timeoutSeconds: 60 },
    { action: 'create', problem: 'fixture', workerTask: 'fixture' }, { action: 'list', projectId: PROJECT },
    { action: 'status', projectId: PROJECT, workerId: 'worker-fixture' }, { action: 'stop', projectId: PROJECT, timeoutSeconds: 60 },
    { action: 'start', projectId: PROJECT, timeoutSeconds: 59 }, { action: 'start', projectId: PROJECT, timeoutSeconds: 2147484 },
    { action: 'start', projectId: PROJECT, timeoutSeconds: 60.5 }, { action: 'start', projectId: PROJECT, workerId: '../worker' },
    { action: 'result', projectId: PROJECT, offset: 0 }, { action: 'list', limit: 65 },
    { action: 'result', projectId: PROJECT, factId: 'not-a-fact' }, { action: 'result', projectId: PROJECT, workerId: 'worker-fixture' },
    { action: ['list'] }, { action: '__proto__' }, { action: 'finalize' },
    ...['start', 'stop', 'result'].map((action) => ({ action })),
    { action: 'create', problem: 'x'.repeat(128 * 1024 + 1) },
  ]) assert.equal((await f.execute('math_project', input)).isError, true);
  assert.equal(f.calls.length, 0);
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
  const { properties } = f.tools.get('math_project').parameters;
  assert.equal(properties.projectId.type, 'string'); assert.equal(properties.language.type, 'string');
  assert.match(properties.action.description, /summary .*progress report/);
  for (const action of ['summary_status', 'summary_result', 'summary_stop']) assert.ok(properties.action.enum.includes(action));
  assert.match(properties.reportId.description, /authorized receipt for this project/);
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
  const project = f.tools.get('math_project'), main = f.tools.get('team');
  assert.deepEqual(project.parameters.properties.researchMode.enum, ['default', 'focused']);
  assert.doesNotMatch(project.description + project.parameters.properties.researchMode.description, /original (?:creator )?chat|creator-only/i);
  assert.match(project.parameters.properties.action.description, /resume_setup .*original task and workspace/);
  assert.equal(Object.hasOwn(main.parameters.properties, 'researchMode'), false);
  assert.equal(main.parameters.properties.action.enum.includes(action), false);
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
  assert.match(formatToolUiSummary('math_project', validChange, {}, false), /设置研究模式：钻研攻坚/);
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
  assert.equal(f.calls.length, 7);
});

test('persistent collaboration has no round policy or round-limit control', async t => {
  const f = await fixture(t, { nativeProjects: true });
  assert.equal('maxRounds' in f.tools.get('math_project').parameters.properties, false);
  for (const input of [
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: 5 },
    { action: 'create', problem: 'opaque', workerPolicy: { maxRounds: 1 } },
    { action: 'create', problem: 'opaque', maxRounds: 5 },
  ]) assert.equal((await f.execute('math_project', input)).isError, true);
  assert.equal(f.calls.length, 0);
});

test('reconcile_runs validates projectId, mode, and optional unique runIds before forwarding creator context', async t => {
  const f = await fixture(t, { nativeProjects: true }), tool = f.tools.get('math_project');
  const { properties } = tool.parameters;
  assert.equal(properties.projectId.type, 'string'); assert.equal(properties.runIds.type, 'array');
  assert.deepEqual(wireShape(properties.mode), { type: 'string', enum: ['inspect', 'apply'] });
  assert.match(properties.action.description, /reconcile_runs .*authorized recovery/);
  assert.match(properties.mode.description, /apply .*authorized.*end sessions, fail tasks/);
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
    { action: 'reconcile_runs', projectId: PROJECT, mode: 'apply', workerId: 'worker-1' },
  ]) assert.equal((await f.execute('math_project', input)).isError, true, JSON.stringify(input));
  assert.equal(f.calls.length, before);
});

test('direct APP_HOST_ERROR exposes allowlisted hostOperation and hostKind without leaking raw host messages', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.projects.goal = async () => {
    throw Object.assign(new Error('PRIVATE_HOST_MESSAGE /secret/path'), { code: 'APP_HOST_ERROR', operation: 'session:tool-selection', kind: 'host' });
  };
  const reply = await f.execute('math_goal', { action: 'resume', projectId: PROJECT });
  assert.equal(reply.isError, true);
  assert.equal(reply.details.error.code, 'APP_HOST_ERROR');
  assert.equal(reply.details.error.hostOperation, 'session:tool-selection');
  assert.equal(reply.details.error.hostKind, 'host');
  assert.match(reply.details.error.message, /session:tool-selection/);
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
    assert.ok(denied.details.error.message.includes('goal({action:"status"})'));
    assert.deepEqual(denied.details.error.recovery, { tool: 'goal', action: 'status', arguments: {}, requiresUserApproval: false });
  }
  const external = await f.execute('math_goal', { action: 'resume', projectId: PROJECT });
  assert.deepEqual(external.details.error.recovery, { tool: 'math_goal', action: 'resume', arguments: { projectId: PROJECT }, requiresUserApproval: false });
});

test('G16 search_arxiv_theorems delivers every index ID and exact theorem with a stable query', async t => {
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
