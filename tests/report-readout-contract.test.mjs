// Registered tool contract matrix; project DTOs here are MOCKS, not real report archives.
import test from 'node:test';
import assert from 'node:assert/strict';
import { reportReadoutTool } from './helpers/report-readout-tool-fixture.mjs';

const projectId = 'project-readout', reportId = 'report-01234567-89ab-cdef-0123-456789abcdef';
const context = { callToken: 'readout-mock-token', sessionPath: '/fixture/readout.jsonl' };
const identity = { projectId, reportId, taskId: 'task-readout' };
const fault = code => Object.assign(new Error(code), { code });
const terminal = [['failed', 'RESEARCH_RUNTIME_CAPACITY'], ['stopped', null], ['interrupted', 'PROJECT_REPORT_INTERRUPTED']];
const report = (state, error, extra = {}) => ({ ...identity, state, error, cleanupPending: state === 'interrupted',
  taskSettlement: state === 'interrupted' ? 'unknown' : 'confirmed', ...extra });

async function read(t, action, method) {
  let current, calls = 0;
  const tool = await reportReadoutTool(t, { [method]: async (args, ctx) => {
    assert.deepEqual(args, { projectId, reportId }); assert.equal(ctx, context); calls++;
    if (current instanceof Error) throw current;
    return current;
  } });
  assert.ok(tool.parameters.properties.action.enum.includes(action));
  return async row => {
    current = row; const before = calls;
    const reply = await tool.execute({ action, projectId, reportId, context });
    assert.equal(calls, before + 1, 'fixture did not reach the expected authorized adapter route');
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.details);
    return reply;
  };
}

test('mock report readout summary_status: historical terminal states are not tool errors', async t => {
  const call = await read(t, 'summary_status', 'summaryStatus');
  const outcomes = [];
  for (const [state, error] of terminal) {
    const row = report(state, error);
    const out = await call(row);
    assert.deepEqual(out.details, row, 'public report DTO must not be rewritten');
    outcomes.push({ state, isError: out.isError });
  }
  t.diagnostic(JSON.stringify(outcomes));
  assert.deepEqual(outcomes.filter(out => out.isError), [], 'historical summary status reads must not be tool errors');
});

test('mock report readout summary_result: not-ready errors stay tool errors while leak passes through', async t => {
  const call = await read(t, 'summary_result', 'summaryResult');
  const rejected = await call(fault('PROJECT_REPORT_NOT_READY'));
  assert.equal(rejected.isError, true); assert.equal(rejected.details.error.code, 'PROJECT_REPORT_NOT_READY');
  const leak = { ...report('leak', null), saved: true, status: 'leak' };
  const out = await call(leak);
  assert.deepEqual(out.details, leak); assert.equal(out.isError, false);
  const deliveryFailed = { ...report('completed', null), saved: true, status: 'delivery-failed' };
  assert.equal((await call(deliveryFailed)).isError, true);
});

test('mock report readout: denied, wrong-kind, not-ready, not-found and ordinary error objects are not historical data', async t => {
  const call = await read(t, 'summary_status', 'summaryStatus');
  for (const code of ['PROJECT_CREATOR_REQUIRED', 'PROJECT_REPORT_KIND_MISMATCH', 'PROJECT_REPORT_NOT_READY', 'PROJECT_REPORT_NOT_FOUND']) {
    const out = await call(fault(code)); assert.equal(out.isError, true); assert.equal(out.details.error.code, code);
  }
  const failed = report('failed', 'REPORT_FAILURE');
  const cases = [{ error: { code: 'BACKEND_ERROR' } }, { ...failed, error: { code: 'BACKEND_ERROR' } },
    ...[{ ok: false }, { success: false }, { failed: true }, { indeterminate: true }, { write_error: 'WRITE_FAILED' }, { status: 'invalid' }, { verdict: 'error' }].map(a => ({ ...failed, ...a }))];
  for (const row of cases) { const out = await call(row); assert.equal(out.isError, true); assert.deepEqual(out.details, row); }
});

test('mock report readout: foreign identity or malformed lifecycle is never a readable historical DTO', async t => {
  const call = await read(t, 'summary_status', 'summaryStatus');
  const row = report('stopped', null);
  const bad = [{ projectId: 'project-other' }, { reportId: 'report-other' }, { kind: 'paper-source' }, { kind: null },
    { taskId: 1 }, { taskSettlement: 'guessed' }, { cleanupPending: 'false' }];
  const actual = [];
  for (const change of bad) actual.push({ change, isError: (await call({ ...row, ...change })).isError });
  t.diagnostic(JSON.stringify(actual)); assert.ok(actual.every(x => x.isError));
});

test('mock report readout: strict response JSON validation runs before report classification', async t => {
  const call = await read(t, 'summary_status', 'summaryStatus');
  const row = report('failed', 'REPORT_FAILURE');
  let getterCalls = 0;
  const accessor = Object.defineProperty({ ...row }, 'hidden', { enumerable: true, get() { getterCalls++; return 'must not read'; } });
  const cyclic = { ...row }; cyclic.self = cyclic;
  for (const invalid of [null, 5, [], { ...row, nested: undefined }, { ...row, nested: new Array(1) }, { ...row, nested: Infinity }, cyclic, accessor]) {
    const out = await call(invalid); assert.equal(out.isError, true); assert.equal(typeof out.details.error.code, 'string');
    assert.equal(out.details.reportId, undefined);
  }
  assert.equal(getterCalls, 0);
});

test('mock report stop and ordinary project actions retain their existing error classification', async t => {
  const stop = await read(t, 'summary_stop', 'summaryStop');
  const stoppedRow = report('stopped', 'PROJECT_REPORT_STOPPED');
  const out = await stop(stoppedRow); assert.equal(out.isError, true); assert.deepEqual(out.details, stoppedRow);

  const failed = { projectId, state: 'failed', error: 'FIXTURE_FAILURE' };
  const tool = await reportReadoutTool(t, { status: async () => failed, doctor: async () => failed, result: async () => failed });
  for (const [action, isError, args] of [['status', false, {}], ['doctor', false, {}], ['result', true, {}]]) {
    const res = await tool.execute({ action, projectId, ...args, context }); assert.equal(res.isError, isError, action); assert.deepEqual(res.details, failed, action);
  }
  const input = { action: 'start', projectId, context };
  assert.equal((await tool.execute(input)).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  const goal = await reportReadoutTool(t, { goal: async () => failed }, 'math_goal');
  const res = await goal.execute({ action: 'start', authorized: true, projectId, context });
  assert.equal(res.isError, true);
  assert.deepEqual(res.details, failed);
});

test('retired legacy paper actions are rejected on math_project', async t => {
  const tool = await reportReadoutTool(t, {});
  for (const action of ['paper', 'paper_subgraph', 'paper_plan', 'paper_section', 'paper_stitch', 'paper_audit', 'paper_verify', 'paper_revise', 'paper_verify_math', 'paper_compile', 'paper_deliver', 'paper_chapter_tree_stitch']) {
    const out = await tool.execute({ action, projectId, context });
    assert.equal(out.isError, true, action);
    assert.equal(out.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT', action);
  }
});
