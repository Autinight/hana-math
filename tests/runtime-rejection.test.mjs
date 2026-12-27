// Isolated Runtime/Project protocol fixtures only; no live Host or mathematical work.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import * as runtime from '../packages/hana-math/runtime/research-runtime.mjs';
import { createProjectCoreAccess } from '../packages/hana-math/project-core-access.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { refusalFixture, refusalDiagnostic, captureRefusal, fixtureBinding } from './rejection-fixture.mjs';
const { runtimeFailureInfo: info, runtimeRejectionInfo: rejection } = runtime;
const context = { sessionPath: '/fixture/creator.jsonl', callToken: 'opaque-fixture' };
async function toolsFor(t, f, result, projects) {
  const tools = new Map(), unused = async () => { throw new Error('unused fixture business operation'); };
  const service = Object.fromEntries(['run','status','stop','setupStatus','setToolMode','invoke','recordSubmissionInputRejection'].map(k => [k, unused]));
  service.result = result;
  const registration = await registerMathResearch({ dataDir: f.dataDir, tools: { register: async tool => { tools.set(tool.name, tool); return () => {}; } } }, service, projects);
  t.after(() => registration.dispose());
  return (name = 'math_research', args = {}) => tools.get(name).execute({ action: 'result', [name === 'math_project' ? 'projectId' : 'runId']: name === 'math_project' ? fixtureBinding.projectId : fixtureBinding.runId, ...args, context });
}
for (const [reason, code, suggestedAction] of [
  ['fact-page-changed', 'fact_page_changed', 'restart-enumeration'],
  ['invalid-cursor', 'invalid_cursor', 'fix-request'],
  ['response-bytes', 'size_limit', 'reduce-response-scope'],
]) test(`the tool recommends ${suggestedAction} for ${reason}`, async t => {
  const diagnostic = reason === 'response-bytes' ? refusalDiagnostic(reason)
    : refusalDiagnostic(reason, { observed: null, observedLowerBound: null, limit: null, reserve: null });
  const f = await refusalFixture(t, { diagnostic, error: { code, message: 'PRIVATE' } });
  const call = await toolsFor(t, f, async () => { throw await captureRefusal(f.bridge, 'fact_list_page'); });
  const reply = await call();
  assert.equal(reply.details.error.rejection.suggestedAction, suggestedAction);
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE/);
  await f.bridge.dispose();
});

test('a contradictory capacity diagnostic cannot change the advice for a failed request', async t => {
  const f = await refusalFixture(t, { error: { code: 'invalid_cursor', message: 'PRIVATE' }, diagnostic: refusalDiagnostic('response-bytes') });
  const call = await toolsFor(t, f, async () => { throw await captureRefusal(f.bridge, 'fact_list_page'); });
  const reply = await call();
  assert.equal(reply.isError, true);
  assert.equal(reply.details.error.rejection, undefined);
  assert.doesNotMatch(JSON.stringify(reply), /PRIVATE/);
  await f.bridge.dispose();
});

test('only validated terminal/schema/request ok=false branch grants; SDK prefixed errors never do', async t => {
  for (const mode of ['exit', 'request', 'schema', 'success', 'sdk']) {
    const fake = Object.assign(new Error('/PRIVATE SDK'), { code: 'RESEARCH_RUNTIME_REJECTED', coreError: { code: 'size_limit' }, diagnostic: refusalDiagnostic() });
    const hooks = mode === 'sdk' ? { startError: fake } : mode === 'exit' ? { exitCode: 1 } : { envelope: e => {
      if (mode === 'request') e.requestId = '11111111-1111-1111-1111-111111111111';
      if (mode === 'schema') e.schemaVersion = 2;
      if (mode === 'success') { e.ok = true; e.result = { opaque: true }; }
    } };
    const f = await refusalFixture(t, hooks); let result;
    try { result = await f.bridge.call(fixtureBinding, 'fact_list_page'); } catch (e) { result = e; }
    assert.equal(rejection(result), null); assert.equal(rejection(info(result)), null);
    if (mode === 'sdk') {
      assert.equal(result.startOutcome, 'unknown'); assert.equal(result.cleanup.confirmed, false);
      await assert.rejects(f.bridge.dispose(), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED' });
    } else await f.bridge.dispose();
  }
});
test('Project failures carry live Core diagnostics without persisting the private message', async t => {
  const f = await refusalFixture(t), tasks = new Map(), packets = [];
  f.sdk.tasks = {
    async create(input) { const taskId = `task-${tasks.size + 1}`, row = { ...input, taskId, pluginId: 'hana-math', parentSessionId: null, parentSessionPath: null, status: 'pending' }; tasks.set(taskId, row); return structuredClone(row); },
    async get(id) { return structuredClone(tasks.get(id)); },
    async fail(id) { const row = tasks.get(id); row.status = 'failed'; return structuredClone(row); },
    async complete() { assert.fail('refusal must not complete as success'); },
  };
  const access = createProjectCoreAccess(f.sdk, { projectId: fixtureBinding.projectId, author: fixtureBinding.author,
    createCore: options => f.create(options), onState: async packet => { packets.push(JSON.parse(JSON.stringify(packet))); } });
  t.after(() => access.dispose()); let wrapped;
  const unused = async () => { throw new Error('unused project operation'); };
  const projects = Object.fromEntries(['create','list','status','stop','invoke','handles','goal','invokeObjective'].map(k => [k, unused]));
  projects.result = async (_args, ctx) => { assert.equal(ctx, context); try { return await access.call('fact_list_page', {}); } catch (e) { wrapped = e; throw e; } };
  const call = await toolsFor(t, f, unused, projects), reply = await call('math_project');
  assert.equal(reply.isError, true); assert.equal(reply.details.error.rejection.reason, 'response-bytes');
  assert.equal(wrapped.code, 'RESEARCH_RUNTIME_REJECTED'); assert.equal(rejection(wrapped), null);
  assert.ok(rejection(wrapped.runtime)); assert.equal(rejection(JSON.parse(JSON.stringify(wrapped.runtime))), null);
  assert.equal(reply.details.error.runtime.cleanup.confirmed, true); assert.equal(reply.details.error.runtime.indeterminate, false);
  assert.ok(!JSON.stringify(reply).includes('PRIVATE')); assert.ok(!JSON.stringify(packets).includes('checked-facade-result'));
  assert.ok(packets.some(p => p.outcome?.failure)); assert.equal(access.snapshot().pending, false);
});
test('fake runtime/cause, JSON reload, aggregate and earlier primary do not acquire rejection', async t => {
  const f = await refusalFixture(t), actual = await captureRefusal(f.bridge), dto = info(actual), fakeDTO = JSON.parse(JSON.stringify(dto));
  const candidates = [
    Object.assign(new Error('PRIVATE'), { code: 'RESEARCH_RUNTIME_REJECTED', requestId: actual.requestId, operation: actual.operation, coreError: actual.coreError }),
    Object.assign(new Error('PRIVATE'), { code: 'RESEARCH_RUNTIME_REJECTED', runtime: fakeDTO }),
    Object.assign(new Error('PRIVATE'), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED', errors: [{ primary: actual }] }),
    Object.assign(new Error('PRIVATE'), { code: 'RESEARCH_RUNTIME_TIMEOUT', runtime: dto, cause: actual }),
  ];
  let current; const call = await toolsFor(t, f, async () => { throw current; });
  for (const e of candidates) {
    current = e; const projected = info(e); assert.equal(rejection(projected), null);
    for (const child of projected.requests) assert.equal(rejection(child.primary), null);
    const result = await call(); assert.equal(result.isError, true); assert.equal(result.details.error.rejection, undefined);
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
});
test('late checked-envelope availability cannot override an earlier Runtime timeout', async t => {
  let release, entered; const gate = new Promise(r => { release = r; }), started = new Promise(r => { entered = r; });
  const f = await refusalFixture(t, { get: async value => { entered(); await gate; return value; }, release });
  const bridge = f.create({ timeoutMs: 20, cleanupTimeoutMs: 20 });
  // Expire only after get is entered, never during OS fixture startup.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const pending = bridge.call(fixtureBinding, 'fact_list_page').catch(e => e); await started;
    t.mock.timers.tick(20); release();
    const error = await pending; assert.equal(error.code, 'RESEARCH_RUNTIME_TIMEOUT'); assert.equal(rejection(info(error)), null);
    await bridge.dispose(); assert.equal(error.code, 'RESEARCH_RUNTIME_TIMEOUT'); assert.equal(rejection(info(error)), null);
  } finally { release(); t.mock.timers.reset(); }
});
test('unknown cleanup stays visible beside checked rejection; aggregate disposal never promotes it', async t => {
  const f = await refusalFixture(t), open = fs.open;
  fs.open = async (...args) => { if (String(args[0]).endsWith('/.complete')) throw Object.assign(new Error('PRIVATE marker'), { code: 'EACCES' }); return open(...args); };
  syncBuiltinESMExports();
  try {
    const error = await captureRefusal(f.bridge); assert.equal(error.cleanup.confirmed, false);
    const frozen = info(error); assert.ok(rejection(frozen));
    let aggregate; try { await f.bridge.dispose(); } catch (e) { aggregate = e; }
    assert.equal(aggregate.code, 'RESEARCH_RUNTIME_CLEANUP_FAILED'); assert.equal(rejection(info(aggregate)), null);
    error.runtime = frozen; error.resultCleanup = { confirmed: false, error: info(aggregate) };
    const call = await toolsFor(t, f, async () => { throw error; }), reply = await call();
    assert.equal(reply.details.error.rejection.reason, 'response-bytes'); assert.equal(reply.details.error.runtime.cleanup.confirmed, false);
    assert.equal(reply.details.error.resultCleanup.confirmed, false); assert.ok(!JSON.stringify(reply).includes('PRIVATE'));
  } finally { fs.open = open; syncBuiltinESMExports(); }
});
test('the tool distinguishes an uncertain write from a clean capacity refusal', async t => {
  for (const indeterminate of [true, false]) {
    const error = { code: 'size_limit', message: 'PRIVATE', ...(indeterminate ? { mutationState: 'indeterminate' } : {}) };
    const f = await refusalFixture(t, { error, diagnostic: refusalDiagnostic('shared-fact-bytes') });
    const cause = await captureRefusal(f.bridge); assert.equal(cause.indeterminate, indeterminate);
    const reply = await (await toolsFor(t, f, async () => { throw cause; }))();
    assert.equal(reply.details.error.rejection.suggestedAction, 'report-capacity');
    assert.equal(reply.details.error.runtime.indeterminate, indeterminate);
    assert.ok(!JSON.stringify(reply).includes('PRIVATE'));
    await f.bridge.dispose();
  }
});
