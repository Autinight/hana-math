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
import { graphReads, graphWrites, projectResearchTools, standaloneResearchTools } from './helpers/research-tool-names.mjs';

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
  gm_add: { kind: 'direction', claim: 'Fixture claim' }, gm_search: { query: '' }, gm_recent: {}, gm_get: { id: FID },
  fact_graph_map: {}, graph_neighbors: { anchorId: FID }, math_subgoal_read: { action: 'list' }, math_subgoal: { action: 'list' }, math_reference_read: { action: 'list' }, math_explore: { action: 'list' },
  fact_submit: { statement: 'Fixture statement', proof: 'Fixture proof only' },
  fact_search: { query: '' }, fact_get: { fact_id: FID }, fact_revoke: { fact_id: FID, reason: 'Fixture reason' }, search_arxiv_theorems: { query: 'Software fixture only' },
  fact_prune: { fact_ids: [FID], reason: 'Fixture prune', replaced_by: [PRED] }, fact_unprune: { fact_ids: [FID], reason: 'Fixture restore' },
  fact_closure: { fact_ids: [FID] }, fact_diff: { left: [FID], right: [PRED] }, fact_prune_preview: { fact_ids: [FID] },
  fact_frontier: { limit: 128 }, fact_pruned_search: { query: 'Fixture', limit: 50 },
  math_assign: { task: 'Fixture assignment' }, math_local_memory: { action: 'read' }, math_worker_context: { section: 'assignment' }, math_worker_handoff: { status: 'blocked', summary: 'Fixture handoff' }, math_verification_report: correct,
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
    async handles(ctx) {
      calls.push({ method: 'project.handles', args: {}, context: ctx });
      if (controls.routeError) throw controls.routeError;
      if (controls.routeGate) await controls.routeGate;
      return Object.hasOwn(controls, 'handled') ? controls.handled : true;
    },
    async create(input, ctx) { return record('project.create', input, ctx, { projectId: PROJECT, state: 'ready' }); },
    async list(ctx) { return record('project.list', {}, ctx, { projects: [] }); },
    async status(projectId, ctx) { return record('project.status', { projectId }, ctx, { projectId, state: 'ready' }); },
    async assign(input, ctx) { return record('project.assign', input, ctx, { projectId: PROJECT, assigned: true }); },
    async start(input, ctx) { return record('project.start', input, ctx, { projectId: PROJECT, state: 'running' }); },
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
    async mainGoal(action, input, ctx) { return record(`mainGoal.${action}`, input, ctx, { projectId: PROJECT, managed: true, state: 'active' }); },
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
  f.projects.checkMainMode = async () => {};
  for (const [name, args, field, excluded] of [
    ['branch_graph_neighbors', { anchorId: FID }, 'view', 'notes'],
    ['math_child_subgoal', { action: 'list' }, 'status', 'delegated'],
    ['math_timed_subgoal', { action: 'list' }, 'status', 'delegated'],
  ]) {
    const before = f.calls.length;
    const bad = await f.execute(name, { ...args, [field]: excluded });
    assert.equal(bad.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT', name);
    assert.equal(f.calls.length, before);
    assert.equal((await f.execute(name, { ...args, [field]: null })).isError, false, name);
    assert.deepEqual(f.calls.at(-1).args, args);
  }
  for (const kind of ['finding', 'idea']) {
    const reply = await f.execute('math_reference_read', { action: 'gm_search', query: 'Q', kinds: [kind] });
    assert.equal(reply.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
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
  const run = { action: 'run_worker', branchId: 'rb-1', taskId: 'rt-1', workerTask: 'Check' };
  for (const code of ['PROJECT_WORKER_UNSETTLED', 'PROJECT_HISTORY_UNCONFIRMED', 'PROJECT_WORKER_REQUIRED', 'PROJECT_WORKER_DISABLED']) {
    f.projects.refinement = async () => { throw Object.assign(new Error(code), { code }); };
    const { error } = (await f.execute('math_refiner', run)).details;
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /project status|doctor/i);
    if (code === 'PROJECT_WORKER_REQUIRED' || code === 'PROJECT_WORKER_DISABLED') {
      assert.match(error.message, /operator/i);
      const team = (await f.execute('math_team_refinement', { ...run, researcher: 'Iris' })).details.error;
      assert.equal(team.code, code);
      assert.match(team.message, /task_get/);
      assert.doesNotMatch(team.message, /workerId|slots/);
    } else {
      assert.equal(error.recovery.tool, 'math_refiner');
      assert.equal(error.recovery.action, 'task_get');
      assert.deepEqual(error.recovery.arguments, { taskId: run.taskId });
    }
  }
});

test('child Main recovery follows the authorized project mode on the shared subgoal tool', async t => {
  const f = await fixture(t, { nativeProjects: true });
  for (const team of [true, false]) {
    f.projects.checkMainMode = async () => team;
    for (const [code, control] of [['MAIN_CONTROL_INACTIVE', 'goal'], ['PROJECT_WORKER_UNSETTLED', 'project']]) {
      f.controls.serviceError = Object.assign(new Error(code), { code });
      const { error } = (await f.execute('math_child_subgoal', { action: 'create', title: 'A' })).details;
      const expected = team ? (control === 'goal' ? 'math_team_goal' : 'math_team_main') : 'math_' + control + '_main';
      assert.equal(error.recovery.tool, expected);
      assert.ok(f.tools.get(expected).parameters.properties.action.enum.includes(error.recovery.action));
    }
  }
});

test('team optionals accept the same nulls at registration and execution without dropping explicit rosters', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.projects.checkMainMode = async () => {};
  f.projects.staffing = async (action, args) => ({ action, ...args });
  for (const [name, input] of [
    ['math_team_main', { action: 'status', projectId: PROJECT, researcher: null }],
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

test('subgoal aliases use the same permissions and units as the named action', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.projects.checkMainMode = async () => {};
  const args = { action: 'subproject_extend', subgoal_id: 'sg-original' };
  for (const name of ['math_subgoal', 'math_team_subgoal']) {
    assert.equal((await f.execute(name, { ...args, add_continues: '2' })).isError, false, name);
    assert.deepEqual(f.calls.at(-1).args, { action: args.action, subgoalId: 'sg-original', addAutomaticContinues: 2 });
    const before = f.calls.length;
    for (const wrong of [{ add_max_rounds: 3 }, { add_continues: 1, addAutomaticContinues: 2 }])
      assert.equal((await f.execute(name, { ...args, ...wrong })).isError, true);
    assert.equal(f.calls.length, before);
  }
  for (const name of ['math_child_subgoal', 'math_timed_subgoal'])
    assert.equal((await f.execute(name, { ...args, add_continues: 1 })).isError, true);
});

test('registers the exact formal tool surface with strict schemas and one-argument execution, without visibility-based authorization', async (t) => {
  const f = await fixture(t); assert.deepEqual([...f.tools.keys()], standaloneResearchTools);
  for (const tool of f.tools.values()) {
    assert.equal(tool.execute.length, 1); assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(Object.hasOwn(tool.parameters.properties, 'context'), false); assert.equal(Object.hasOwn(tool, 'isEnabledForAgentConfig'), false);
  }
  const parameters = name => f.tools.get(name).parameters.properties;
  assert.deepEqual(parameters('math_branch_context').section.enum, ['assignment', 'glossary', 'review']);
  assert.equal(parameters('branch_fact_submit').source_id, undefined);
  assert.equal(parameters('branch_fact_graph_map').include_solved_subgoals, undefined);
  assert.equal(parameters('branch_graph_neighbors').view.enum.includes('notes'), false);
  assert.deepEqual(parameters('math_timed_subgoal').action.enum, ['create', 'update', 'solve', 'abandon', 'reopen', 'list', 'get']);
  assert.equal(f.tools.get('gm_add').parameters.properties.kind.enum.length, 9);
  assert.equal(f.tools.get('gm_add').parameters.properties.kind.enum.includes('plan'), false);
  assert.equal(f.tools.get('gm_add').parameters.properties.kind.enum.includes('verification'), false);
  assert.equal(f.tools.get('gm_search').parameters.properties.kinds.anyOf[0].items.enum.includes('plan'), false);
  assert.equal(f.tools.get('gm_search').parameters.properties.kinds.anyOf[0].items.enum.includes('verification'), false);
  assert.deepEqual(f.tools.get('gm_recent').sessionPermission, { readOnly: true });
  assert.deepEqual(f.tools.get('gm_get').sessionPermission, { readOnly: true });
  assert.deepEqual(f.tools.get('fact_graph_map').sessionPermission, { readOnly: true });
  assert.deepEqual(f.tools.get('graph_neighbors').sessionPermission, { readOnly: true });
  for (const name of graphReads) assert.deepEqual(f.tools.get(name).sessionPermission, { readOnly: true }, name);
  for (const name of graphWrites) {
    assert.equal(Object.hasOwn(f.tools.get(name), 'sessionPermission'), false, name);
    assert.deepEqual(f.tools.get(name).parameters.required, ['fact_ids', 'reason'], name);
  }
  assert.equal(Object.hasOwn(f.tools.get('math_subgoal'), 'sessionPermission'), false);
  const lookup = f.tools.get('fact_get');
  const cursor = lookup.parameters.properties.cursor;
  assert.deepEqual(wireShape(lookup.parameters), { type: 'object', additionalProperties: false, properties: {
    fact_id: { type: 'string', pattern: '^[a-f0-9]{16}$', minLength: 16, maxLength: 16 }, cursor: wireShape(cursor),
  }, required: ['fact_id'] });
  assert.deepEqual(cursor.anyOf.map(s => s.type), ['string', 'null']);
  assert.match(cursor.description, /start.*nextCursor/);
  assert.deepEqual(lookup.sessionPermission, { readOnly: true });
  assert.match(lookup.description, /local Fact.*statement, proof and direct premises/);
  for (const tool of f.tools.values()) assert.doesNotMatch(JSON.stringify({ description: tool.description, parameters: tool.parameters }), /\p{Script=Han}/u);
  const study = f.tools.get('math_research');
  assert.match(study.description, /authorized, time-limited/);
  assert.match(study.parameters.properties.action.description, /up to three Worker turns/);
  assert.equal(study.parameters.properties.timeoutSeconds.maximum, 900);
  const memory = f.tools.get('math_local_memory').description;
  assert.match(memory, /private working notes.*persistent project.*across runs/);
  const submission = f.tools.get('fact_submit');
  assert.match(submission.description, /independent review.*If pending is true, end this turn\. Cite the new Fact only after registration is confirmed\./);
  assert.match(submission.parameters.properties.source_id.description, /shared note ID.*arXiv/);
  assert.match(submission.parameters.properties.external_refs.description, /Bibliographic records.*reviewer sees only citations written into the proof/);
  assert.match(submission.parameters.properties.proof.description, /Justify each application of a theorem and cite nonstandard results precisely/);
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

test('fact_get accepts null and explicit start only alongside a fact ID, never an offset or identity', async t => {
  const f = await fixture(t);
  for (const cursor of ['', ' start', 'start\n', '0', 'wrong', false, 1, {}, [], 'x'.repeat(1025)]) {
    const res = await f.execute('fact_get', { fact_id: FID, cursor });
    assert.equal(res.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.match(res.details.error.message, /cursor/);
  }
  for (const extra of [{ offset: 2 }, { projectId: PROJECT }]) {
    assert.equal((await f.execute('fact_get', { fact_id: FID, cursor: 'start', ...extra })).isError, true);
  }
  assert.equal(f.calls.length, 0);
  for (const cursor of [null, 'start']) {
    assert.equal((await f.execute('fact_get', { fact_id: FID, cursor })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, cursor === null ? { fact_id: FID } : { fact_id: FID, cursor });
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

test('forwards every API with original field names, nulls and original text; the host context is not synthesized', async (t) => {
  const f = await fixture(t);
  const originals = {
    gm_add: { kind: 'direction', claim: '  Original\r\nclaim  ', evidence: '', verifiable: null, glossary: null, links: { author: 'reference data', path: 'bibliographic locator', context: { role: 'not authority' }, extra: [null, 3, false] } },
    gm_search: { query: '  original  ', kinds: null, limit_per_kind: 128 },
    fact_graph_map: { include_solved_subgoals: true },
    graph_neighbors: { anchorId: 'sg-demo', depth: 2, include_folded: true, include_verified: false },
    math_subgoal: { action: 'create', title: 'Fixture subgoal', description: 'Fixture desc' },
    fact_submit: { statement: '  Original statement  ', proof: 'Original\r\nproof\n', predecessors: null, glossary_introduces: null, intuition: '', source_id: null,
      external_refs: [{ authors: ['fixture'], year: 2020, custom: { unrecognized: [null, true] }, author: 'bibliography field' }] },
    fact_search: { query: '', limit: 1 }, fact_get: valid.fact_get, fact_revoke: valid.fact_revoke,
    search_arxiv_theorems: { query: '  fixture query  ', num_results: 100 }, math_assign: valid.math_assign,
    math_local_memory: { action: 'append', text: '  Original note\r\n' }, math_verification_report: correct,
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
  await f.execute('gm_search', valid.gm_search); assert.deepEqual(f.calls.at(-1).args, { query: '' });
});

test('unknown identity/receipt/path fields are rejected for every tool and each control action', async (t) => {
  const f = await fixture(t);
  const forbidden = ['role', 'model', 'path', 'projectId', 'author', 'verification', 'sessionId', 'scope', 'callToken', 'unknown'];
  for (const [name, input] of Object.entries(valid)) for (const key of forbidden) {
    if (name === 'math_material_read' && key === 'path') continue;
    if (name === 'gm_recent' && key === 'author') continue; // Read-only finding-author filter, not caller identity.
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
  const denied = await f.execute('math_assign', valid.math_assign, other);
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
  assert.equal((await f.execute('gm_add', { kind: 'bad-kind', claim: 'PRIVATE' })).isError, true);
  assert.equal((await f.execute('math_assign', { task: '' })).isError, true);
  assert.equal((await f.execute('math_verification_report', { ...correct, verdict: 'wrong' })).isError, true);
  await f.registration.dispose();
  assert.equal((await f.execute('fact_submit', { statement: 'PRIVATE_STATEMENT' })).details.error.code, 'RESEARCH_TOOLS_DISPOSED');
  assert.equal(f.rejectionCalls.length, 0); assert.equal(f.calls.length, 0);
});

test('valid submission, invoke failure and malformed service result never double-count through the front hook', async (t) => {
  const f = await fixture(t); f.controls.rejectionAuthorized = true;
  const input = { statement: '  Original fixture\r\n', proof: 'Original opaque proof\n' };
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
  const f = await fixture(t); const tool = f.tools.get('gm_add');
  tool.parameters.additionalProperties = true; tool.parameters.properties.kind.enum.push('forged-kind');
  assert.equal((await f.execute('gm_add', { kind: 'forged-kind', claim: 'fixture' })).isError, true);
  assert.equal((await f.execute('gm_add', { ...valid.gm_add, role: 'main' })).isError, true); assert.equal(f.calls.length, 0);
});

test('nullable/default fields accept null cleanly on optional fields while rejecting invalid types', async (t) => {
  const f = await fixture(t);
  for (const [name, input] of [
    ['gm_add', { ...valid.gm_add, verifiable: 'false' }],
    ['gm_add', { kind: 'conclusion', claim: 'fixture' }], ['gm_add', { ...valid.gm_add, verifiable: true, evidence: '  ' }],
    ['gm_search', { query: '', kinds: ['invented'] }],
    ['fact_search', { query: '', limit: true }], ['fact_search', { query: '', limit: 0 }],
    ['fact_submit', { ...valid.fact_submit, external_refs: ['citation'] }],
    ['fact_submit', { ...valid.fact_submit, predecessors: [PRED.toUpperCase()] }],
    ['search_arxiv_theorems', { query: 'fixture', num_results: 0 }],
    ['math_local_memory', { action: 'append' }], ['math_local_memory', { action: 'read', text: '' }],
  ]) assert.equal((await f.execute(name, input)).isError, true, `${name}: ${JSON.stringify(input)}`);
  assert.equal(f.calls.length, 0);
  // Optional fields accept null cleanly, duplicate predecessors deduplicate, and read accepts null placeholders
  for (const [name, input] of [
    ['gm_add', { ...valid.gm_add, evidence: null }],
    ['gm_search', { query: '', limit_per_kind: null }],
    ['fact_submit', { ...valid.fact_submit, intuition: null, predecessors: [PRED, PRED] }],
    ['search_arxiv_theorems', { query: 'fixture', num_results: null }],
    ['math_local_memory', { action: 'read', text: null }],
  ]) assert.equal((await f.execute(name, input)).isError, false, `${name}: ${JSON.stringify(input)}`);
  for (const kind of f.tools.get('gm_add').parameters.properties.kind.enum) assert.equal((await f.execute('gm_add', { kind, claim: 'fixture', evidence: 'fixture evidence' })).isError, false);
  assert.equal((await f.execute('gm_add', { kind: 'conclusion', claim: 'fixture', verifiable: false })).isError, false);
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
  const claim = '界'.repeat(Math.floor(TEXT / 3));
  assert.equal((await f.execute('gm_add', { kind: 'direction', claim })).isError, false); assert.equal(f.calls.at(-1).args.claim, claim);
  assert.equal((await f.execute('gm_add', { kind: 'direction', claim: claim + '界' })).isError, true);
  // Retired plan channel and free-text links.subgoal are rejected at tool validation boundary.
  const retiredPlan = await f.execute('gm_add', { kind: 'plan', claim: 'retired' });
  assert.equal(retiredPlan.isError, true);
  assert.match(retiredPlan.details.error.message, /"plan" channel is retired/);
  assert.equal((await f.execute('gm_search', { query: 'x', kinds: ['plan'] })).isError, true);
  assert.equal((await f.execute('gm_recent', { kinds: ['plan'] })).isError, true);
  const badSubgoalLink = await f.execute('gm_add', { kind: 'direction', claim: 'x', links: { subgoal: 'free text subgoal' } });
  assert.equal(badSubgoalLink.isError, true);
  assert.match(badSubgoalLink.content[0].text, /links\.subgoal must be a valid sg-\*/);
  assert.equal((await f.execute('gm_add', { kind: 'direction', claim: 'x', links: { subgoal: 'sg-0001' } })).isError, false);
  assert.equal((await f.execute('gm_add', { kind: 'direction', claim: 'x', links: { subgoal: null } })).isError, false);
  for (const [name, key, maximum, base] of [['gm_search', 'query', 4096, {}], ['search_arxiv_theorems', 'query', 16384, {}], ['math_assign', 'task', 128 * 1024, {}], ['math_research', 'problem', 128 * 1024, { action: 'run' }]]) {
    assert.equal((await f.execute(name, { ...base, [key]: 'x'.repeat(maximum) })).isError, false);
    assert.equal((await f.execute(name, { ...base, [key]: 'x'.repeat(maximum + 1) })).isError, true);
  }
  for (const timeoutSeconds of [60, 900]) assert.equal((await f.execute('math_research', { ...valid.math_research, timeoutSeconds })).isError, false);
  for (const timeoutSeconds of [59, 901, 90.5, null, 'abc']) assert.equal((await f.execute('math_research', { ...valid.math_research, timeoutSeconds })).isError, true);
  const links = Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`key${i}`, 'fixture']));
  assert.equal((await f.execute('gm_add', { ...valid.gm_add, links })).isError, false);
  assert.equal((await f.execute('gm_add', { ...valid.gm_add, links: { ...links, excess: true } })).isError, true);
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, external_refs: Array.from({ length: 128 }, () => ({})) })).isError, false);
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, external_refs: Array.from({ length: 129 }, () => ({})) })).isError, true);
  assert.equal((await f.execute('gm_add', { ...valid.gm_add, links: { a: { b: { c: { d: { e: 'leaf' } } } } } })).isError, false);
  assert.equal((await f.execute('gm_add', { ...valid.gm_add, links: { a: { b: { c: { d: { e: { f: 'leaf' } } } } } } })).isError, true);
  const exact = { statement: 's', proof: 'p', external_refs: [{ a: 'x'.repeat(TEXT), b: 'x'.repeat(TEXT), c: 'x'.repeat(TEXT), d: '' }] };
  exact.external_refs[0].d = 'x'.repeat(TOTAL - Buffer.byteLength(JSON.stringify(exact)));
  assert.equal(Buffer.byteLength(JSON.stringify(exact)), TOTAL);
  assert.equal((await f.execute('fact_submit', exact)).isError, false);
  exact.external_refs[0].d += 'x'; assert.equal((await f.execute('fact_submit', exact)).isError, true);
});

test('JSON limits distinguish oversized caller arguments from oversized service results', async t => {
  const f = await fixture(t);
  const input = await f.execute('gm_search', { query: 'x', kinds: Array(129).fill('note') });
  assert.equal(input.details.error.code, 'RESEARCH_TOOL_INPUT_LIMIT');
  assert.equal(input.details.error.category, 'invalid_input');
  assert.equal(f.calls.length, 0);
  for (const oversized of [Array(16385).fill(0), 'x'.repeat(TOTAL + 1)]) {
    f.controls.replies.gm_search = { items: oversized };
    const output = await f.execute('gm_search', { query: 'x' });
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
  for (const value of bad) assert.equal((await f.execute('gm_add', { ...valid.gm_add, links: { value } })).isError, true);
  assert.equal(getterReads, 0); assert.equal(f.calls.length, 0);
});

test('glossary allows normal mathematical notation while blocking colons in keys and control/newline chars', async (t) => {
  const f = await fixture(t);
  const glossary = { '\\alpha': 'Fixture symbol', 'x_1': 'Original definition', 'f(x, y)': 'map f: X -> Y', 'ℝ': 'real numbers [0, 1]' };
  assert.equal((await f.execute('fact_submit', { ...valid.fact_submit, glossary_introduces: glossary })).isError, false);
  assert.deepEqual(f.calls.at(-1).args.glossary_introduces, glossary);
  for (const value of [{ bad: '' }, { 'bad:key': 'fixture' }, { ' leading': 'fixture' }, { ok: 'line\nbreak' }, { ok: null }, { ok: 'x'.repeat(4097) }]) {
    const reply = await f.execute('fact_submit', { ...valid.fact_submit, glossary_introduces: value });
    assert.equal(reply.isError, true);
    assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.match(reply.details.error.message, /glossary_introduces/);
  }
  const keyReply = await f.execute('gm_add', { ...valid.gm_add, glossary: { 'bad:key': 'map from X to Y' } });
  assert.match(keyReply.details.error.message, /Invalid glossary key/);
});

test('worker input validation errors return actionable static hints without leaking service error messages', async (t) => {
  const f = await fixture(t);
  const cases = [
    ['gm_add', { kind: 'conclusion', claim: 'fixture' }, /verifiable kinds.*require non-empty string evidence/i],
    ['gm_add', { ...valid.gm_add, evidence: 123 }, /evidence must be a string or null/i],
    ['fact_submit', { ...valid.fact_submit, intuition: 123 }, /intuition must be a string or null/i],
    ['fact_submit', { ...valid.fact_submit, predecessors: ['not-hex'] }, /16-character lowercase hex/i],
    ['fact_submit', { ...valid.fact_submit, external_refs: ['arXiv:2301.00001'] }, /array of plain JSON objects/i],
    ['fact_get', { fact_id: 'bad' }, /16-character lowercase hex/i],
    ['math_worker_context', { section: 'glossary', symbol: ' ' }, /math_worker_context/i],
    ['math_local_memory', { action: 'read', workerId: 'unexpected' }, /read.*cursor.*search.*append/i],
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
  // Schema advertises glossary key/value constraints up front
  const glossSchema = f.tools.get('fact_submit').parameters.properties.glossary_introduces;
  assert.match(glossSchema.description, /colons|control characters/i);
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
    'action-registry', 'context-service', 'data-compat', 'error-catalog', 'explorer-service',
    'fact-page', 'idempotency-store', 'lines.generated', 'material-read', 'messages.generated', 'messages',
    'native-literature', 'operator-interview', 'paper-studio/project-read-query', 'prepared-tool-selection',
    'project-core-access', 'project-graph', 'project-references', 'project-workers', 'read-pages',
    'refinement/primitives', 'refiner-session', 'research-bindings', 'research-session-info', 'research-tools',
    'runtime/managed-read-owner', 'runtime/owned-core-exchange', 'runtime/python-launch',
    'runtime/research-runtime', 'runtime/settled-read-delivery', 'session-naming', 'team-tools', 'tool-contracts',
    'tool-normalizer', 'tool-text.generated', 'tool-text', 'ui/dashboard/graph-provenance',
    'verification-report', 'worker-context', 'worker-policy', 'worker-selection',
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
  const result = await f.execute('fact_submit', { statement: 'opaque statement', proof: 'opaque proof' });
  assert.equal(result.isError, true); assert.equal(result.details.error.code, 'SUBMISSION_CORE_BUSY');
  assert.match(result.details.error.message, /did not execute in Core and did not register a candidate/);
  assert.match(result.details.error.message, /same worker, if still active, may explicitly retry/);
  assert.match(result.details.error.message, /No automatic replay/);
  assert.equal(result.details.error.runtime.operation, 'prepare_submission'); assert.equal(result.details.error.runtime.cleanup.confirmed, true);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|coreError|callToken/); assert.equal(f.calls.length, 1);
});

test('math_goal_main forwards the original context without routing, allows resume, and cannot start or replenish budgets', async t => {
  const f = await fixture(t, { nativeProjects: true }), identity = { projectId: PROJECT, goalId: 'goal-fixture', generation: 1 };
  for (const request of [{ action: 'status', projectId: PROJECT }, { action: 'resume', projectId: PROJECT },
    { action: 'acknowledge', ...identity, controlAt: 0 },
    ...['wait', 'continue_work'].map(action => ({ action, ...identity })), { action: 'pause', projectId: PROJECT },
    { action: 'stop', projectId: PROJECT, force: true }, { action: 'complete', ...identity, factIds: [FID] }]) {
    assert.equal((await f.execute('math_goal_main', request)).isError, false);
    const { action, ...args } = request; assert.deepEqual(f.calls.at(-1).args, args);
    assert.equal(f.calls.at(-1).method, `mainGoal.${action}`); assert.equal(f.calls.at(-1).context, context);
  }
  assert.equal(f.calls.some(call => call.method === 'project.handles'), false);
  const full = { ...identity, controlAt: 10, auditAt: 20, force: true, factIds: [FID], narrative: 'fixture' };
  for (const [action, args] of Object.entries({ status: { projectId: PROJECT }, resume: { projectId: PROJECT }, pause: { projectId: PROJECT },
    stop: { projectId: PROJECT, force: true }, acknowledge: { ...identity, controlAt: 10, auditAt: 20 }, wait: identity,
    continue_work: identity, complete: { ...identity, factIds: [FID], narrative: 'fixture' } })) {
    assert.equal((await f.execute('math_goal_main', { action, ...full })).isError, false, action);
    assert.deepEqual(f.calls.at(-1).args, args);
  }
  const before = f.calls.length;
  for (const request of [{ action: 'start', projectId: PROJECT, authorized: true }, { action: 'resume', projectId: PROJECT, maxAutomaticContinues: 5 },
    { action: 'acknowledge', ...identity }, { action: 'wait', ...identity, generation: 0 }, { action: 'complete', ...identity, factIds: [] },
    ...['actor', 'sessionId', 'authorized', 'maxAutomaticContinues'].map(key => ({ action: 'status', projectId: PROJECT, [key]: true }))]) {
    assert.equal((await f.execute('math_goal_main', request)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.equal(f.calls.length, before);
  assert.equal(Object.hasOwn(f.tools.get('math_goal'), 'sessionPermission'), false);
  assert.equal(f.tools.get('math_goal_main').sessionPermission.auto, 'allow');
  assert.equal((await fixture(t)).tools.has('math_goal_main'), false);
});

test('math_goal registers strict action shapes and forwards the genuine context without legacy routing', async t => {
  const f = await fixture(t, { nativeProjects: true }), identity = { projectId: PROJECT, goalId: 'goal-fixture', generation: 1 };
  const requests = [{ action: 'start', projectId: PROJECT, authorized: true }, ...['resume', 'status', 'pause', 'stop'].map(action => ({ action, projectId: PROJECT })),
    ...[0, 2, Number.MAX_SAFE_INTEGER].flatMap(maxAutomaticContinues => [
      { action: 'start', projectId: PROJECT, authorized: true, maxAutomaticContinues }, { action: 'resume', projectId: PROJECT, maxAutomaticContinues }]),
    { action: 'stop', projectId: PROJECT, force: true }];
  for (const request of requests) {
    assert.equal((await f.execute('math_goal', request)).isError, false);
    const { action, ...args } = request; assert.deepEqual(f.calls.at(-1).args, args); assert.equal(f.calls.at(-1).method, `goal.${action}`); assert.equal(f.calls.at(-1).context, context);
  }
  assert.equal(f.calls.some(c => c.method === 'project.handles'), false);
  f.controls.replies['goal.status'] = { projectId: PROJECT, managed: true, state: 'blocked', error: 'OPAQUE_ERROR' };
  assert.equal((await f.execute('math_goal', { action: 'status', projectId: PROJECT })).isError, false);
  const before = f.calls.length;
  for (const request of [{ action: 'acknowledge', ...identity, controlAt: 0, auditAt: 1 },
    ...['wait', 'continue_work'].map(action => ({ action, ...identity })), { action: 'complete', ...identity, factIds: [FID] },
    { action: 'start', projectId: PROJECT }, { action: 'start', projectId: PROJECT, authorized: false },
    { action: 'resume', ...identity }, { action: 'acknowledge', ...identity }, { action: 'acknowledge', ...identity, controlAt: -1 },
    { action: 'acknowledge', ...identity, auditAt: 1.5 }, { action: 'wait', ...identity, generation: 0 }, { action: 'wait', ...identity, goalId: '../goal' },
    { action: 'wait', ...identity, generation: Number.MAX_SAFE_INTEGER + 1 }, { action: 'stop', projectId: PROJECT, force: 'true' },
    { action: 'complete', ...identity, factIds: [] },
    { action: 'complete', ...identity, factIds: Array.from({ length: 65 }, (_, i) => i.toString(16).padStart(16, '0')) },
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null, 'bad', false].flatMap(maxAutomaticContinues => [
      { action: 'start', projectId: PROJECT, authorized: true, maxAutomaticContinues }, { action: 'resume', projectId: PROJECT, maxAutomaticContinues }]),
    ...['status', 'pause', 'stop', 'wait', 'continue_work', 'acknowledge', 'complete'].map(action => ({ action, ...identity, maxAutomaticContinues: 1 })),
    { action: 'status', projectId: 'not-project' }, { action: 'status', projectId: PROJECT, callToken: 'spoof' }, { action: 'finalize', projectId: PROJECT }]) {
    assert.equal((await f.execute('math_goal', request)).isError, true);
  }
  assert.equal(f.calls.length, before);
  const goal = f.tools.get('math_goal'); assert.equal(goal.parameters.additionalProperties, false);
  assert.deepEqual(goal.parameters.properties.action.enum, ['start', 'resume', 'status', 'pause', 'stop']);
  for (const key of ['goalId', 'generation', 'controlAt', 'auditAt', 'factIds', 'narrative'])
    assert.ok(!Object.hasOwn(goal.parameters.properties, key), key);
  assert.match(goal.parameters.properties.action.description, /pause .*without stopping Worker runs[\s\S]*stop .*stop for all project Workers/);
  assert.match(goal.parameters.properties.authorized.description, /true only with explicit permission/);
  assert.deepEqual(wireShape(goal.parameters.properties.maxAutomaticContinues), { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
  assert.equal(goal.parameters.required.includes('maxAutomaticContinues'), false);
  assert.match(goal.parameters.properties.maxAutomaticContinues.description, /reservations.*Zero means unlimited.*reviews are separate/);
  assert.equal((await fixture(t)).tools.has('math_goal'), false);
});

test('D04 only creator Goal start accepts a strict restart authorization in schema and dispatch', async t => {
  const f = await fixture(t, { nativeProjects: true }), schema = f.tools.get('math_goal').parameters;
  assert.deepEqual(wireShape(schema.properties.restartAuthorization), { type: 'object', properties: { resume: { type: 'string', enum: ['none', 'preserve-budget'] } }, required: ['resume'], additionalProperties: false });
  assert.equal(Object.hasOwn(f.tools.get('math_goal_main').parameters.properties, 'restartAuthorization'), false);
  for (const resume of ['none', 'preserve-budget']) {
    assert.equal((await f.execute('math_goal', { action: 'start', projectId: PROJECT, authorized: true, restartAuthorization: { resume } })).isError, false);
    assert.deepEqual(f.calls.at(-1).args.restartAuthorization, { resume });
  }
  const before = f.calls.length;
  for (const restartAuthorization of [null, undefined, {}, { resume: 'auto' }, { resume: 'preserve-budget', extra: true }]) {
    assert.equal((await f.execute('math_goal', { action: 'start', projectId: PROJECT, authorized: true, restartAuthorization })).isError, true);
  }
  for (const action of ['resume', 'status']) assert.equal((await f.execute('math_goal', { action, projectId: PROJECT, restartAuthorization: { resume: 'preserve-budget' } })).isError, true);
  assert.equal((await f.execute('math_goal_main', { action: 'status', projectId: PROJECT, restartAuthorization: { resume: 'preserve-budget' } })).isError, true);
  assert.equal(f.calls.length, before);
});

test('only math_goal_main wait projects a validated same-epoch pending review and fixed corrective guidance', async t => {
  const f = await fixture(t, { nativeProjects: true }), identity = { projectId: PROJECT, goalId: 'goal-fixture', generation: 1 };
  for (const points of [{ controlAt: 0, auditAt: 1 }, { controlAt: 0, auditAt: null }, { controlAt: null, auditAt: Number.MAX_SAFE_INTEGER }]) {
    const pending = { ...identity, ...points }, cause = Object.assign(new Error('PRIVATE_MESSAGE'), { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED', pendingReview: pending });
    for (const key of ['runtime', 'resultCleanup', 'context', 'toJSON']) Object.defineProperty(cause, key, { get() { assert.fail('Private error field read: ' + key); } });
    f.controls.serviceError = cause;
    const response = await f.execute('math_goal_main', { action: 'wait', ...identity });
    assert.equal(response.isError, true); assert.deepEqual(response.details.error.pendingReview, pending);
    assert.deepEqual(Object.keys(response.details.error).sort(), ['category', 'code', 'message', 'pendingReview', 'recovery', 'retryable']);
    assert.equal(response.details.error.category, 'recoverable_state');
    assert.deepEqual(response.details.error.recovery, { tool: 'math_goal_main', action: 'status', arguments: { projectId: PROJECT }, requiresUserApproval: false });
    assert.match(response.details.error.message, /substantive.*acknowledge/); assert.doesNotMatch(JSON.stringify(response), /PRIVATE|host-token|origin-a|context|stack/);
    assert.deepEqual(resultText(response), response.details);
  }
  f.controls.serviceError = Object.assign(new Error('PRIVATE_MESSAGE'), { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED', pendingReview: { ...identity, controlAt: 0, auditAt: null } });
  for (const request of [{ action: 'status', projectId: PROJECT }, { action: 'acknowledge', ...identity, controlAt: 0 }]) {
    assert.equal(Object.hasOwn((await f.execute('math_goal_main', request)).details.error, 'pendingReview'), false);
  }
  assert.equal(Object.hasOwn((await f.execute('gm_add', valid.gm_add)).details.error, 'pendingReview'), false);
  const before = f.calls.length;
  assert.equal(Object.hasOwn((await f.execute('math_goal_main', { action: 'wait', ...identity, generation: 0 })).details.error, 'pendingReview'), false);
  assert.equal(f.calls.length, before);
  const mainFields = f.tools.get('math_goal_main').parameters.properties;
  assert.match(mainFields.action.description, /acknowledge .*after doing the work[\s\S]*wait .*no review remains due/);
  assert.match(mainFields.goalId.description, /exact Goal ID/);
});

test('pending-review projection rejects malformed values, identity mismatch, accessors and proxies without touching private data', async t => {
  const f = await fixture(t, { nativeProjects: true }), identity = { projectId: PROJECT, goalId: 'goal-fixture', generation: 1 };
  const validPending = { ...identity, controlAt: 0, auditAt: null };
  const getter = { ...validPending }; Object.defineProperty(getter, 'controlAt', { enumerable: true, get() { assert.fail('Untrusted point getter'); } });
  const proxy = new Proxy(validPending, { get() { assert.fail('Untrusted point proxy'); }, getOwnPropertyDescriptor() { assert.fail('Untrusted point descriptor'); } });
  for (const pending of [null, [], {}, { ...validPending, projectId: 'project-other' }, { ...validPending, goalId: 'goal-other' },
    { ...validPending, generation: 2 }, { ...validPending, generation: Number.MAX_SAFE_INTEGER + 1 },
    { ...validPending, controlAt: -1 }, { ...validPending, controlAt: 0.5 }, { ...validPending, controlAt: Number.MAX_SAFE_INTEGER + 1 },
    { ...validPending, controlAt: null }, { ...validPending, auditAt: undefined }, { ...validPending, context }, getter, proxy]) {
    const cause = Object.assign(new Error('PRIVATE_ERROR'), { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED', pendingReview: pending });
    Object.defineProperty(cause, 'resultCleanup', { get() { assert.fail('Do not read arbitrary error metadata'); } });
    f.controls.serviceError = cause;
    const response = await f.execute('math_goal_main', { action: 'wait', ...identity });
    assert.equal(response.isError, true); assert.equal(response.details.error.code, 'MAIN_CONTROL_DUE_UNACKNOWLEDGED');
    assert.equal(Object.hasOwn(response.details.error, 'pendingReview'), false); assert.doesNotMatch(JSON.stringify(response), /PRIVATE|host-token|origin-a/);
  }
  const cause = Object.assign(new Error('PRIVATE_ERROR'), { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED' });
  Object.defineProperty(cause, 'pendingReview', { get() { assert.fail('Do not execute an error payload getter'); } }); f.controls.serviceError = cause;
  assert.equal(Object.hasOwn((await f.execute('math_goal_main', { action: 'wait', ...identity })).details.error, 'pendingReview'), false);
});

test('project policy and force schemas opt in explicitly without changing legacy controls', async t => {
  const f = await fixture(t, { nativeProjects: true }), schema = f.tools.get('math_project').parameters;
  assert.equal(schema.required.includes('workerPolicy'), false); assert.deepEqual(schema.properties.workerPolicy.required, []);
  assert.equal(schema.properties.workerPolicy.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties.workerPolicy.properties), ['maxRounds', 'roundTimeoutSeconds', 'roundDelaySeconds', 'maxConsecutiveFailures']);
  assert.equal(schema.properties.force.type, 'boolean');
  assert.equal(Object.hasOwn(f.tools.get('math_research').parameters.properties, 'workerPolicy'), false);
  assert.equal(Object.hasOwn(f.tools.get('math_research').parameters.properties, 'force'), false);
  for (const workerPolicy of [{}, { maxRounds: 2 }, { maxRounds: 0, roundTimeoutSeconds: 14400, roundDelaySeconds: 0.5, maxConsecutiveFailures: 0 }]) {
    const input = { action: 'create', problem: '  opaque original\r\n', operatorProfile: 'opaque operator\t', workerPolicy };
    assert.equal((await f.execute('math_project', input)).isError, false);
    const { action, ...args } = input; assert.deepEqual(f.calls.at(-1).args, args); assert.equal(f.calls.at(-1).context, context);
  }
  await f.execute('math_project', { action: 'create', problem: 'opaque legacy' });
  assert.equal(Object.hasOwn(f.calls.at(-1).args, 'workerPolicy'), false);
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
  assert.match(f.tools.get('math_project_main').parameters.properties.timeoutSeconds.description, /total uncapped/);
  assert.match(schema.properties.force.description, /round boundary/);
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
  assert.equal((await f.execute('math_project_main', { action: 'start', projectId: PROJECT, workerPolicy: {} })).isError, true);
  assert.equal(f.calls.length, 0);
});

test('operator addresses a researcher by name, with numbered slots isolated to older projects', async t => {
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
  assert.equal((await f.execute('math_legacy_workers', { action: 'stop', projectId: PROJECT })).isError, true);
  assert.equal(f.calls.length, 0);
  for (const action of ['stop', 'recheck']) {
    const args = { projectId: PROJECT, researcher: 'Iris', ...(action === 'recheck' && { runId: RUN }) };
    assert.equal((await f.execute('math_project', { action, ...args })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, args);
  }
  assert.match(f.tools.get('math_project_main').parameters.properties.workerId.description, /start when multiple slots/);
  assert.match(f.tools.get('math_assign').parameters.properties.workerId.description, /Required.*multiple slots/);
});

test('project worker selectors advertise exact IDs and reject malformed ones before routing', async t => {
  const f = await fixture(t, { nativeProjects: true }), project = f.tools.get('math_legacy_workers').parameters;
  const assignment = f.tools.get('math_assign').parameters.properties.workerId;
  const accepted = Array.from({ length: 7 }, (_, i) => `worker-${i + 1}`);
  assert.deepEqual(wireShape(assignment), { anyOf: [{ type: 'string', enum: accepted }, { type: 'null' }] });
  assert.deepEqual(wireShape(project.properties.workerId), { type: 'string', enum: accepted });
  const requests = [['math_assign', { task: 'opaque' }]];
  for (const action of ['start', 'stop', 'recheck']) {
    requests.push([action === 'start' ? 'math_project_main' : 'math_legacy_workers', { action, projectId: PROJECT, ...(action === 'recheck' ? { runId: RUN } : {}) }]);
  }
  for (const [tool, input] of requests) {
    for (const workerId of ['worker-0', 'worker-8', 'worker-07', 'prefix-worker-7', 'worker-7-extra', 'worker-7\n', ['worker-7']]) {
      const reply = await f.execute(tool, { ...input, workerId });
      assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT', JSON.stringify({ tool, input, workerId }));
    }
  }
  assert.equal(f.calls.length, 0);
  for (const [tool, input] of requests) {
    assert.equal((await f.execute(tool, { ...input, workerId: 'worker-7' })).isError, false);
    assert.equal(f.calls.at(-1).args.workerId, 'worker-7');
  }
});

test('optional projects register English strict tools without changing the legacy schema', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  assert.deepEqual([...f.tools.keys()], projectResearchTools);
  const project = f.tools.get('math_project');
  assert.equal(project.execute.length, 1); assert.equal(project.parameters.additionalProperties, false);
  assert.deepEqual(project.parameters.properties.action.enum, ['operator_read', 'operator_save', 'ipc_usage', 'set_max_rounds', 'set_research_mode', 'attach_reference', 'detach_reference', 'create', 'resume_setup', 'list', 'status', 'stop', 'result', 'graph', 'dashboard_snapshot', 'dashboard_overview', 'dashboard_follow', 'dashboard_unfollow', 'doctor', 'recheck', 'reconcile_runs', 'verification_reads', 'finalize', 'summary', 'summary_status', 'summary_result', 'summary_stop']);
  assert.deepEqual(project.parameters.required, ['action']);
  assert.deepEqual(f.tools.get('math_project_main').parameters.properties.action.enum, ['status', 'start', 'stop', 'worker_models', 'doctor', 'result', 'horizons_search', 'horizons_nominate', 'horizons_reviews', 'horizons_reply']);
  assert.equal(project.parameters.properties.problem.type, 'string'); assert.equal(project.parameters.properties.projectId.type, 'string');
  for (const [name, tool] of f.tools) assert.equal(Object.hasOwn(tool.parameters, 'oneOf'), false, name);
  assert.deepEqual(f.tools.get('math_assign').parameters.required, ['task']);
  assert.ok(f.tools.get('math_assign').parameters.properties.workerId);
  for (const tool of f.tools.values()) assert.doesNotMatch(JSON.stringify({ description: tool.description, parameters: tool.parameters }), /\p{Script=Han}/u);
  const legacy = await fixture(t);
  assert.deepEqual(f.tools.get('math_research').parameters, legacy.tools.get('math_research').parameters);
  assert.deepEqual(legacy.tools.get('math_assign').parameters.required, ['task']);
  assert.equal(Object.hasOwn(legacy.tools.get('math_assign').parameters.properties, 'workerId'), false);
  assert.equal((await legacy.execute('math_assign', { task: 'fixture', workerId: 'worker-fixture' })).isError, true);
  await f.registration.dispose(); assert.deepEqual(f.removed, projectResearchTools);
});

test('Main declares the Horizons key limit and review list paging', async t => {
  const { tools } = await fixture(t, { nativeProjects: true });
  const main = tools.get('math_project_main');
  const { idempotencyKey, offset, limit } = main.parameters.properties;
  const key = idempotencyKey.anyOf.find(field => field.type === 'string');
  assert.match('a'.repeat(128), new RegExp(key.pattern));
  assert.doesNotMatch('a'.repeat(129), new RegExp(key.pattern));
  assert.match(main.parameters.properties.action.description, /horizons_reviews .*retrospective/);
  for (const field of [offset, limit]) assert.match(field.description, /reviews/);
  assert.match(limit.description, /20 for reviews/);
});

test('Main distinguishes a transferable discovery from the project conclusion, with the action on its tool', async t => {
  const card = JSON.parse(await fs.readFile(new URL('../packages/hana-math/roles/main/card.json', import.meta.url), 'utf8'));
  assert.doesNotMatch(card.prompts.agents, /idempotencyKey|horizons_nominate/);
  const main = (await fixture(t, { nativeProjects: true })).tools.get('math_project_main');
  assert.ok(main.parameters.properties.action.enum.includes('horizons_nominate'));
  assert.match(main.parameters.properties.action.description, /horizons_nominate — .*carries over beyond this project and under which assumptions/);
  assert.ok(main.parameters.properties.idempotencyKey);
});

test('project worker root labels: math_assign advertises an optional project-only displayTitle', async t => {
  const project = (await fixture(t, { nativeProjects: true })).tools.get('math_assign').parameters;
  const legacyFixture = await fixture(t), legacy = legacyFixture.tools.get('math_assign').parameters;
  assert.deepEqual(project.required, ['task']); assert.equal(project.additionalProperties, false);
  assert.ok(project.properties.displayTitle?.anyOf?.some(opt => opt.type === 'string'));
  assert.deepEqual(legacy.required, ['task']); assert.equal(Object.hasOwn(legacy.properties, 'displayTitle'), false);
  assert.equal((await legacyFixture.execute('math_assign', { task: 'Opaque instruction', displayTitle: 'Public title' })).isError, true);
  assert.deepEqual(legacyFixture.calls, []);
});

test('Goal resume reports the blocked Worker and run without leaking Host context or requesting a new Main', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const resume = () => f.execute('math_goal', { action: 'resume', projectId: PROJECT });
  for (const code of ['PROJECT_WORKER_UNSETTLED', 'PROJECT_RECOVERY_RUN_UNKNOWN']) {
    f.controls.serviceError = Object.assign(new Error('PRIVATE'), { code, workerId: 'worker-2', runId: RUN, callToken: 'PRIVATE' });
    const { error } = (await resume()).details;
    assert.deepEqual(error.details, { workerId: 'worker-2', runId: RUN });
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
    f.projects.mainGoal = f.projects.start = async () => { throw Object.assign(new Error(code), { code }); };
    for (const [tool, action] of [['math_project_main', 'start'], ['math_goal_main', 'resume']]) {
      const reply = await f.execute(tool, { action, projectId: PROJECT });
      const { error } = reply.details;
      assert.equal(error.code, code);
      assert.match(error.message, /status|doctor/i);
      assert.doesNotMatch(JSON.stringify(error), /recheck|reconcil|apply/i);
      if (code !== 'PROJECT_CORE_UNSETTLED') assert.deepEqual(error.recovery, {
        tool: 'math_project_main', action: 'status', arguments: { projectId: PROJECT }, requiresUserApproval: false,
      });
    }
  }
});

test('recheck strictly requires three explicit IDs, declares Host mutations and forwards the genuine context', async t => {
  const f = await fixture(t, { nativeProjects: true }), args = { projectId: PROJECT, workerId: 'worker-1', runId: RUN };
  const tool = f.tools.get('math_legacy_workers');
  for (const key of Object.keys(args)) assert.equal(tool.parameters.properties[key].type, 'string');
  assert.match(tool.parameters.properties.action.description, /recheck .*authorized repair.*cancel schedules, abort sessions or mark tasks failed/);
  assert.equal(tool.autoAllow, undefined);
  for (const key of Object.keys(args)) {
    const input = { action: 'recheck', ...args }; delete input[key];
    assert.equal((await f.execute('math_legacy_workers', input)).isError, true);
    for (const value of [null, 1, '', '../escape']) assert.equal((await f.execute('math_legacy_workers', { action: 'recheck', ...args, [key]: value })).isError, true);
  }
  for (const key of ['all', 'force', 'timeoutSeconds', 'sessionPath', 'callToken', 'guard', 'role', 'readOnly', 'worker'])
    assert.equal((await f.execute('math_legacy_workers', { action: 'recheck', ...args, [key]: true })).isError, true);
  assert.equal(f.calls.length, 0);
  const reply = await f.execute('math_legacy_workers', { action: 'recheck', ...args });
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
  for (const action of ['start', 'stop']) {
    assert.equal((await f.execute('math_project_main', { action, projectId: PROJECT, offset: 0 })).isError, false);
    assert.deepEqual(f.calls.at(-1).args, { projectId: PROJECT });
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

test('G14 Main and operator can read complete run diagnostics in order', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const runs = Array.from({ length: 450 }, (_, i) => ({
    workerId: 'worker-1', runId: 'run-history-' + i, state: 'completed', cleanupPending: false,
  }));
  f.projects.doctor = async args => {
    assert.deepEqual(args, { projectId: PROJECT });
    return { projectId: PROJECT, runs };
  };
  for (const name of ['math_project', 'math_project_main']) {
    const records = [];
    let cursor;
    do {
      const response = await f.execute(name, { action: 'doctor', projectId: PROJECT, ...(cursor && { cursor }) });
      assert.equal(response.isError, false);
      assert.ok(Buffer.byteLength(response.content[0].text) <= 32768);
      records.push(...resultText(response).runs);
      cursor = response.details.nextCursor;
    } while (cursor);
    assert.deepEqual(records, runs);
  }
});

test('worker_models is paged only for legacy Main and rejects invalid bounds', async t => {
  const f = await fixture(t, { nativeProjects: true });
  const { properties } = f.tools.get('math_project_main').parameters;
  assert.equal(properties.offset.anyOf[0].minimum, 0); assert.equal(properties.limit.anyOf[0].maximum, 64);
  assert.equal((await f.execute('math_project_main', { action: 'worker_models', projectId: PROJECT })).isError, true);
  f.projects.workerModels = async (args, ctx) => { f.calls.push({ method: 'project.worker_models', args, context: ctx }); return { projectId: args.projectId, models: [], catalogTiming: 'current-read' }; };
  assert.equal((await f.execute('math_project_main', { action: 'worker_models', projectId: PROJECT, offset: 32, limit: 64 })).isError, false);
  assert.deepEqual(f.calls.at(-1), { method: 'project.worker_models', args: { projectId: PROJECT, offset: 32, limit: 64 }, context });
  for (const input of [{ action: 'worker_models', projectId: PROJECT, offset: -1 }, { action: 'worker_models', projectId: PROJECT, offset: 0.5 },
    { action: 'worker_models', projectId: PROJECT, limit: 65 }, { action: 'worker_models', offset: 0 }]) {
    const count = f.calls.length; assert.equal((await f.execute('math_project_main', input)).isError, true); assert.equal(f.calls.length, count);
  }
});

test('project dispatch is exposed only to start and bound project assignment; legacy stays task-only', async t => {
  const f = await fixture(t, { nativeProjects: true }), model = { provider: 'p', id: 'one' };
  assert.equal((await f.execute('math_project_main', { action: 'start', projectId: PROJECT, model, thinkingLevel: 'high' })).isError, false);
  assert.deepEqual(f.calls.at(-1).args, { projectId: PROJECT, model, thinkingLevel: 'high' });
  assert.equal((await f.execute('math_assign', { task: 'dispatch', model, thinkingLevel: 'high' })).isError, false);
  assert.deepEqual(f.calls.at(-1).args, { task: 'dispatch', model, thinkingLevel: 'high' });
  for (const input of [{ action: 'status', projectId: PROJECT, model }, { action: 'create', problem: 'bad', thinkingLevel: 'high' },
    { action: 'start', projectId: PROJECT, model, verifierModel: model },
    { action: 'start', projectId: PROJECT, thinkingLevel: 123 }]) {
    const before = f.calls.length;
    assert.equal((await f.execute(input.action === 'start' ? 'math_project_main' : 'math_project', input)).isError, true);
    assert.equal(f.calls.length, before);
  }
  f.controls.handled = false;
  assert.equal((await f.execute('math_assign', { task: 'legacy', model })).isError, true);
  assert.equal(f.calls.at(-1).method, 'project.handles');
  const legacy = await fixture(t);
  assert.equal((await legacy.execute('math_assign', { task: 'legacy', thinkingLevel: 'high' })).isError, true);
  assert.equal(legacy.calls.length, 0);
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
  ]) assert.equal((await f.execute(input.action === 'start' ? 'math_project_main' : 'math_project', input)).isError, true);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.execute('math_project_main', { action: 'start', projectId: PROJECT, timeoutSeconds: 900 })).isError, false);
});

test('async handles routes assignment and Main tools, including graph reads and writes; every business call is forwarded', async (t) => {
  const f = await fixture(t, { nativeProjects: true }), gate = deferred(); t.after(() => gate.resolve());
  f.controls.routeGate = gate.promise;
  const assignment = { task: '  Original assignment\r\n', workerId: 'worker-7' };
  const pending = f.execute('math_assign', assignment);
  await until(() => f.calls.length === 1); assert.equal(f.calls[0].method, 'project.handles');
  gate.resolve(); assert.equal((await pending).isError, false);
  assert.equal(f.calls[1].method, 'project.assign'); assert.deepEqual(f.calls[1].args, assignment); assert.equal(f.calls[1].context, context);
  for (const name of ['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'fact_search', 'fact_get', 'fact_revoke', ...graphWrites, ...graphReads, 'search_arxiv_theorems']) {
    const before = f.calls.length; assert.equal((await f.execute(name, valid[name])).isError, false);
    assert.deepEqual(f.calls.slice(before).map((call) => call.method), ['project.handles', `project.${name}`]);
    assert.deepEqual(f.calls.at(-1).args, valid[name]); assert.equal(f.calls.at(-1).context, context);
  }
  for (const name of ['fact_submit', 'math_local_memory', 'math_worker_context', 'math_verification_report']) {
    const before = f.calls.length; assert.equal((await f.execute(name, valid[name])).isError, false);
    assert.deepEqual(f.calls.slice(before).map((call) => call.method), [name]);
  }
});

test('an unhandled context retains legacy invocation, but cannot inject native workerId into it', async (t) => {
  const f = await fixture(t, { nativeProjects: true }); f.controls.handled = false;
  for (const name of ['math_assign', 'gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'fact_search', 'fact_get', 'fact_revoke', 'search_arxiv_theorems']) {
    const before = f.calls.length; assert.equal((await f.execute(name, valid[name])).isError, false);
    assert.deepEqual(f.calls.slice(before).map((call) => call.method), ['project.handles', name]);
  }
  const before = f.calls.length;
  assert.equal((await f.execute('math_assign', { task: 'fixture', workerId: 'worker-7' })).isError, true);
  assert.deepEqual(f.calls.slice(before).map((call) => call.method), ['project.handles']);
});

test('unknown route and native authorization failures never fall back to legacy', async (t) => {
  const f = await fixture(t, { nativeProjects: true });
  for (const handled of [null, undefined, {}, 'true', 1]) {
    f.controls.handled = handled; const before = f.calls.length;
    const response = await f.execute('fact_search', valid.fact_search);
    assert.equal(response.details.error.code, 'PROJECT_ROUTE_INVALID');
    assert.deepEqual(f.calls.slice(before).map((call) => call.method), ['project.handles']);
  }
  f.controls.handled = true; f.controls.routeError = Object.assign(new Error('fixture route failure'), { code: 'PROJECT_AUTHORITY_UNAVAILABLE' });
  assert.equal((await f.execute('fact_search', valid.fact_search)).details.error.code, 'PROJECT_AUTHORITY_UNAVAILABLE');
  delete f.controls.routeError; f.controls.serviceError = Object.assign(new Error('fixture denial'), { code: 'PROJECT_AUTHORITY_DENIED' });
  for (const name of ['math_assign', 'fact_search']) {
    const before = f.calls.length; const response = await f.execute(name, valid[name]);
    assert.equal(response.details.error.code, 'PROJECT_AUTHORITY_DENIED');
    assert.deepEqual(f.calls.slice(before).map((call) => call.method), ['project.handles', name === 'math_assign' ? 'project.assign' : 'project.fact_search']);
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
  const project = f.tools.get('math_project'), main = f.tools.get('math_project_main');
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
  assert.equal((await f.execute('math_project_main', validChange)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  assert.equal(f.calls.length, before);
  assert.match(formatToolUiSummary('math_project', validChange, {}, false), /设置研究模式：钻研攻坚/);
});

test('Main can discover tip-first pruning and dependency-safe restoration from tool descriptions', async t => {
  const { tools } = await fixture(t, { nativeProjects: true });
  assert.match(tools.get('fact_frontier').description, /active Facts.*uses directly.*statements.*closure size/);
  assert.doesNotMatch(tools.get('fact_frontier').description, /obsolete/i);
  assert.match(tools.get('fact_prune_preview').description, /premises are shared.*subgoals may change.*makes no changes/);
  assert.match(formatToolUiSummary('fact_prune_preview', {}, { count: 65, blocked_by_dependents: [{}], blocked_seeds: [FID], requires_batching: true, truncated: true }),
    /65 条可折叠.*1 条仍被引用.*1 条只读基座.*需分批.*部分提示已省略/);
  assert.match(tools.get('fact_prune').parameters.properties.fact_ids.description, /64 active non-seed Facts.*Include every active dependent.*start at the tips/);
  assert.match(tools.get('fact_unprune').parameters.properties.fact_ids.description, /required archived premises.*restore those premises first/);
});

test('set_max_rounds validates projectId and nonnegative integer maxRounds before forwarding creator context', async t => {
  const f = await fixture(t, { nativeProjects: true }), tool = f.tools.get('math_project');
  assert.equal(tool.parameters.properties.projectId.type, 'string');
  assert.deepEqual(wireShape(tool.parameters.properties.maxRounds), { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
  assert.match(tool.parameters.properties.action.description, /set_max_rounds .*subsequent Worker starts/);
  f.projects.setMaxRounds = async (args, ctx) => {
    f.calls.push({ method: 'project.setMaxRounds', args, context: ctx });
    return { projectId: args.projectId, previousMaxRounds: 0, workerPolicy: { maxRounds: args.maxRounds, roundTimeoutSeconds: 14400, roundDelaySeconds: 5, maxConsecutiveFailures: 5 }, workerBridge: 'configured-research-rounds', appliesTo: 'subsequent-worker-starts' };
  };
  for (const maxRounds of [0, 1, 12, Number.MAX_SAFE_INTEGER]) {
    const reply = await f.execute('math_project', { action: 'set_max_rounds', projectId: PROJECT, maxRounds });
    assert.equal(reply.isError, false, JSON.stringify(reply.details));
    assert.deepEqual(f.calls.at(-1), { method: 'project.setMaxRounds', args: { projectId: PROJECT, maxRounds }, context });
  }
  const before = f.calls.length;
  for (const input of [
    { action: 'set_max_rounds', projectId: PROJECT },
    { action: 'set_max_rounds', maxRounds: 5 },
    { action: 'set_max_rounds', projectId: '../bad', maxRounds: 5 },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: -1 },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: 1.5 },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: 'bad' },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: null },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: Number.MAX_SAFE_INTEGER + 1 },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: 5, workerPolicy: {} },
    { action: 'set_max_rounds', projectId: PROJECT, maxRounds: 5, workerId: 'worker-1' },
    { action: 'start', projectId: PROJECT, maxRounds: 5 },
  ]) assert.equal((await f.execute('math_project', input)).isError, true, JSON.stringify(input));
  assert.equal(f.calls.length, before);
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

test('MAIN_CONTROL_WORK_DENIED and MAIN_CONTROL_INACTIVE return actionable resume guidance', async t => {
  const f = await fixture(t, { nativeProjects: true });
  f.controls.handled = true;
  f.controls.serviceError = Object.assign(new Error('opaque'), { code: 'MAIN_CONTROL_WORK_DENIED' });
  const denied = await f.execute('math_assign', { task: 'test work' });
  assert.equal(denied.isError, true);
  assert.equal(denied.details.error.code, 'MAIN_CONTROL_WORK_DENIED');
  assert.match(denied.details.error.message, /math_goal_main\(\{action:"status"/);
  assert.match(denied.details.error.message, /math_goal_main\(\{action:"resume"/);

  f.projects.mainGoal = async () => { throw Object.assign(new Error('opaque'), { code: 'MAIN_CONTROL_INACTIVE' }); };
  const inactive = await f.execute('math_goal_main', { action: 'continue_work', projectId: PROJECT, goalId: 'goal-1', generation: 1 });
  assert.equal(inactive.isError, true);
  assert.equal(inactive.details.error.code, 'MAIN_CONTROL_INACTIVE');
  assert.match(inactive.details.error.message, /math_goal_main\(\{action:"resume"/);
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
  f.controls.replies.gm_search = { broken: NaN };
  const bad = await f.execute('gm_search', { query: 'x' });
  assert.equal(bad.isError, true);
  assert.equal(bad.details.error.code, 'RESEARCH_RESULT_INVALID');
  assert.equal(bad.details.error.category, 'internal_error');
  f.controls.replies.gm_search = 'not-an-object';
  const nonPlain = await f.execute('gm_search', { query: 'x' });
  assert.equal(nonPlain.isError, true);
  assert.equal(nonPlain.details.error.code, 'RESEARCH_RESULT_INVALID');
  assert.equal(nonPlain.details.error.category, 'internal_error');
});
