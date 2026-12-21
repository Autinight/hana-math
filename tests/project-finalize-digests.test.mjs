// Software-only Project Host receipts; the managed runtime fixture runs the real isolated Python entry on temporary files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { fixtureFactDigestBatch } from './helpers/project-fact-digest-fixture.mjs';
import { normalizeProjectCoreArguments } from '../packages/hana-math/project-core-access.mjs';
import { createAppResearchCore, createResearchRuntime, projectExchangeOptions, projectFactDigestBatchArguments } from '../packages/hana-math/runtime/research-runtime.mjs';

const op = 'fact_digest_batch';
const ids = Array.from({ length: 16 }, (_, i) => (i + 1).toString(16).padStart(16, '0')).reverse();
const markdown = id => `---\nfact_id: ${id}\npredecessors: []\n---\n## proof\nOpaque 合成 body for ${id}\r\n`;
const proof = args => fixtureFactDigestBatch(args, markdown);
const sha = raw => createHash('sha256').update(raw).digest('hex');
const absent = filename => assert.rejects(fs.lstat(filename), { code: 'ENOENT' });
const readJson = async filename => JSON.parse(await fs.readFile(filename, 'utf8'));
const exec = promisify(execFile);
async function setup(t, options = {}) {
  const f = await fixture(t, options), p = await f.create();
  const dir = path.join(f.dataDir, 'research/projects', p.projectId);
  return { f, p, dir, target: path.join(dir, 'targets/main.json'), input: { projectId: p.projectId, factIds: ids },
    audit: runId => readJson(path.join(dir, 'core', `${runId}.json`)) };
}

test('explicit 16-fact finalize creates one task and stores the same digests as 16 detail reads', async t => {
  const { f, p, input, audit, target } = await setup(t, { async coreCall(_binding, operation, args) {
    if (operation === op) return proof(args);
    assert.equal(operation, 'fact_get');
    return { fact_id: args.fact_id, predecessors: [], markdown: markdown(args.fact_id) };
  } });
  const first = f.calls.tasks.length, expected = {};
  for (const id of ids) expected[id] = sha((await f.service.result({ projectId: p.projectId, factId: id }, origin)).fact.markdown);
  assert.equal(f.calls.tasks.length - first, 16);
  const before = f.calls.tasks.length, beforeCore = f.calls.core.length;
  const recycled = []; f.sdk.tasks.recycle = async id => { recycled.push(id); return { ok: true }; };
  const record = await f.service.finalize({ ...input, factIds: [...ids, ids[0]] }, origin);
  assert.deepEqual(record.factIds, ids); assert.deepEqual(record.factDigests, expected);
  assert.deepEqual(await readJson(target), record);
  assert.equal(f.calls.tasks.length - before, 1);
  const [call] = f.calls.core.slice(beforeCore); assert.equal(f.calls.core.length - beforeCore, 1);
  assert.deepEqual({ operation: call.operation, args: call.args }, { operation: op, args: { fact_ids: ids } });
  const operation = await audit(call.binding.runId);
  assert.partialDeepStrictEqual(operation, { role: 'main', operation: op, phase: 'finished', pending: false,
    argumentsDigest: sha(JSON.stringify(call.args)), outcome: { state: 'succeeded', result: { factDigests: expected } },
    settlement: { confirmed: true }, mathematicalUnsettled: false });
  assert.equal(f.tasks.get(operation.taskId).status, 'completed');
  assert.deepEqual(recycled, [], 'the explicit finalize task stays in Host history');
});

test('one fact (including duplicates of it) still uses detail read, and Main or a generic operation cannot enter the batch', async t => {
  const { f, p, target, input } = await setup(t);
  const before = f.calls.tasks.length;
  await assert.rejects(f.service.finalize(input, p.context), { code: 'PROJECT_FINALIZE_DENIED' });
  await assert.rejects(f.service.invokeObjective(op, { fact_ids: ids }, p.context), { code: 'ROLE_DENIED' });
  await assert.rejects(f.service.result({ projectId: p.projectId, fact_ids: ids }, origin), { code: 'PROJECT_INVALID_INPUT' });
  assert.throws(() => normalizeProjectCoreArguments(op, { fact_ids: ids }), { code: 'PROJECT_CORE_FORBIDDEN_OPERATION' });
  await absent(target); assert.equal(f.calls.tasks.length, before);
  await f.service.finalize({ ...input, factIds: [ids[0], ids[0]] }, origin);
  assert.deepEqual(f.calls.core.map(call => call.operation), ['fact_get']);
  assert.equal(f.calls.tasks.length - before, 1);
});

for (const mode of ['missing-key', 'extra-key', 'bad-sha', 'extra-field', 'capacity', 'grant']) test(`${mode}: no target overwrite or detail fallback`, async t => {
  const { f, input, target, audit } = await setup(t, { async coreCall(_binding, operation, args) {
    if (operation === 'fact_get') return { fact_id: args.fact_id, predecessors: [], markdown: markdown(args.fact_id) };
    assert.equal(operation, op);
    if (mode === 'capacity' || mode === 'grant') throw Object.assign(new Error('opaque refusal'), { code: mode === 'capacity' ? 'RESEARCH_RUNTIME_CAPACITY' : 'RESEARCH_RUNTIME_DENIED' });
    const out = proof(args);
    if (mode === 'missing-key') delete out.factDigests[ids[0]];
    if (mode === 'extra-key') out.factDigests['f'.repeat(16)] = '0'.repeat(64);
    if (mode === 'bad-sha') out.factDigests[ids[0]] = 'z'.repeat(64);
    if (mode === 'extra-field') out.markdown = 'unexpected';
    return out;
  } });
  const first = await f.service.finalize({ ...input, factIds: [ids[0]] }, origin);
  await assert.rejects(f.service.finalize(input, origin), { code: mode === 'capacity' ? 'RESEARCH_RUNTIME_CAPACITY'
    : mode === 'grant' ? 'RESEARCH_RUNTIME_DENIED' : 'PROJECT_CORE_INVALID_RESULT' });
  assert.deepEqual(await readJson(target), first);
  assert.deepEqual(f.calls.core.map(call => call.operation), ['fact_get', op]);
  const operation = await audit(f.calls.core.at(-1).binding.runId);
  assert.equal(operation.outcome.state, 'failed'); assert.equal(f.tasks.get(operation.taskId).status, 'failed');
});

for (const cancel of ['creator-lost', 'host-cancelled']) test(`${cancel} while batch is in the Project FIFO prevents target publication`, async t => {
  const entered = defer(), proceed = defer();
  const { f, input, target, audit } = await setup(t, { async coreCall(_binding, operation, args) {
    assert.equal(operation, op); entered.resolve(); await proceed.promise; return proof(args);
  } });
  const pending = f.service.finalize(input, origin); pending.catch(() => {});
  await entered.promise;
  const { binding } = f.calls.core.at(-1), operation = await audit(binding.runId);
  try {
    if (cancel === 'host-cancelled') f.tasks.get(operation.taskId).status = 'canceled';
    else f.host.get(origin.sessionPath).ownerPluginId = 'hana-math';
  } finally { proceed.resolve(); }
  await assert.rejects(pending, { code: cancel === 'host-cancelled' ? 'PROJECT_CORE_SETTLEMENT_FAILED' : 'PROJECT_OWNER_DENIED' });
  await absent(target);
  assert.deepEqual(f.calls.core.map(call => call.operation), [op]);
});

for (const [factIds, status] of [[ids, 'canceled'], [[ids[0]], 'canceled'], [ids, 'failed'], [[ids[0]], 'pruned']]) {
  test(`${factIds.length}-fact finalize: ${status} releases the task but preserves the previous target until a fresh read`, async t => {
    const { f, input, target, audit } = await setup(t, { async coreCall(binding, operation, args) {
      if (f.calls.core.length === 2) {
        const { taskId } = await audit(binding.runId);
        if (status === 'pruned') {
          const get = f.sdk.tasks.get;
          f.sdk.tasks.get = id => id === taskId ? null : get(id);
        } else if (status === 'canceled') await f.sdk.tasks.cancel(taskId);
        else await f.sdk.tasks.fail(taskId, 'Host refusal');
      }
      return operation === op ? proof(args) : { fact_id: args.fact_id, predecessors: [], markdown: markdown(args.fact_id) };
    } });
    const first = await f.service.finalize({ ...input, factIds: [ids[1]] }, origin);
    const before = await fs.readFile(target), request = { ...input, factIds };
    await assert.rejects(f.service.finalize(request, origin), { code: 'PROJECT_CORE_SETTLEMENT_FAILED' });
    assert.deepEqual(await fs.readFile(target), before);
    assert.deepEqual(await readJson(target), first);
    const view = await f.service.doctor({ projectId: input.projectId }, origin);
    assert.equal(view.ready, true, JSON.stringify(view));
    const operation = factIds.length === 1 ? 'fact_get' : op;
    const record = await audit(f.calls.core[1].binding.runId);
    assert.partialDeepStrictEqual(record, { operation, phase: 'finished', pending: false, taskStatus: status,
      outcome: { state: 'succeeded' }, cleanup: { confirmed: true }, settlement: { expected: 'completed', confirmed: true }, mathematicalUnsettled: false });
    const next = await f.service.finalize(request, origin);
    assert.deepEqual(next.factIds, factIds); assert.deepEqual(await readJson(target), next);
    assert.deepEqual(f.calls.core.map(call => call.operation), ['fact_get', operation, operation]);
  });
}

test('a terminal abort returned by complete settles the batch without authorizing publication', async t => {
  const { f, input, audit, target } = await setup(t, { coreCall: (_binding, _operation, args) => proof(args) });
  const complete = f.sdk.tasks.complete;
  f.sdk.tasks.complete = async id => {
    f.sdk.tasks.complete = complete;
    f.tasks.get(id).status = 'aborted';
    return f.sdk.tasks.get(id);
  };
  await assert.rejects(f.service.finalize(input, origin), { code: 'PROJECT_CORE_SETTLEMENT_FAILED' });
  await absent(target);
  assert.partialDeepStrictEqual(await audit(f.calls.core[0].binding.runId), { taskStatus: 'aborted', phase: 'finished', pending: false,
    outcome: { state: 'succeeded' }, settlement: { expected: 'completed', confirmed: true } });
  assert.deepEqual((await f.service.finalize(input, origin)).factIds, ids);
});

test('the digest batch shares the existing Project FIFO with ordinary detail reads', async t => {
  const entered = defer(), proceed = defer();
  const { f, input, audit } = await setup(t, { async coreCall(_binding, operation, args) {
    if (operation === op) { entered.resolve(); await proceed.promise; return proof(args); }
    assert.equal(operation, 'fact_get');
    const [batch] = f.calls.core;
    assert.equal((await audit(batch.binding.runId)).settlement.confirmed, true);
    return { fact_id: args.fact_id, predecessors: [], markdown: markdown(args.fact_id) };
  } });
  const pending = f.service.finalize(input, origin); pending.catch(() => {});
  await entered.promise;
  const ordinary = f.service.result({ projectId: input.projectId, factId: ids[0] }, origin); ordinary.catch(() => {});
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.calls.core.map(call => call.operation), [op]);
  } finally { proceed.resolve(); }
  await Promise.all([pending, ordinary]);
  assert.deepEqual(f.calls.core.map(call => call.operation), [op, 'fact_get']);
});

test('runtime rejects a missing brand, copied options, another project, non-control binding, and Windows before starting', async () => {
  const binding = { projectId: 'fixture', runId: 'control-00000000-0000-4000-8000-000000000001', role: 'main', author: 'fixture' };
  const args = projectFactDigestBatchArguments(binding.projectId, ids), options = projectExchangeOptions();
  const sdk = { runtime: { start() { assert.fail('no runtime launch'); } } };
  const runtime = createResearchRuntime(sdk, { taskId: 'fixture-task' });
  const reject = call => assert.rejects(call, { code: 'RESEARCH_RUNTIME_INVALID_REQUEST', startOutcome: 'not-attempted' });
  await reject(runtime.call(binding, op, { fact_ids: ids }, undefined, options));
  await reject(runtime.call(binding, op, args, undefined, { ...options }));
  await reject(runtime.call({ ...binding, projectId: 'other' }, op, args, undefined, options));
  await reject(runtime.call({ ...binding, runId: 'fixture-run' }, op, args, undefined, options));
  await reject(runtime.call({ ...binding, role: 'worker' }, op, args, undefined, options));
  await reject(createResearchRuntime(sdk).call(binding, op, args, undefined, options));
  const windows = createResearchRuntime(sdk, { taskId: 'fixture-task', platform: 'win32', arch: 'x64' });
  await assert.rejects(windows.call(binding, op, args, undefined, options), { code: 'RESEARCH_RUNTIME_UNSUPPORTED', startOutcome: 'not-attempted' });
  await runtime.dispose(); await windows.dispose();
});

test('managed one-shot finalize dispatches real Python, validates the result, and retires only the successful exchange',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 30000 }, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'finalize-package-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const executable = 'dependencies/python/bin/python3';
    for (const [name, data] of Object.entries({ [executable]: 'unexecuted Host stub',
      'dependencies/runtime.json': JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable }) })) {
      const target = path.join(root, name); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, data, { mode: 0o700 });
    }
    await fs.mkdir(path.join(root, 'runtime'));
    await fs.copyFile(new URL('../packages/hana-math/runtime/research_entry.py', import.meta.url), path.join(root, 'runtime/research_entry.py'));
    await fs.cp(new URL('../engine/src/', import.meta.url), path.join(root, 'engine/src'), { recursive: true,
      filter: source => !source.includes('__pycache__') && !source.endsWith('.pyc') });
    let owner; const calls = [], runtimes = new Map();
    const { f, p, input, target, audit } = await setup(t, { createCore(options) { return owner.createCore(options); } });
    f.sdk.runtime = {
      async start(options) {
        const request = await readJson(options.args.at(-2));
        calls.push({ request, options }); assert.equal(f.tasks.get(options.taskId).status, 'pending');
        assert.equal(options.command, path.join(root, executable));
        assert.deepEqual(options.args.slice(0, 4), ['-I', '-S', '-B', path.join(root, 'runtime/research_entry.py')]);
        assert.equal(options.profile, 'scoped'); assert.equal(options.network, 'none');
        await exec('python3.12', options.args, { cwd: options.cwd, timeout: 10000 });
        const result = { runtimeId: request.requestId, runtime: 'command', profile: 'scoped', network: 'none', state: 'exited', exitCode: 0, signal: null };
        runtimes.set(result.runtimeId, result); return result;
      },
      async get(id) { return runtimes.get(id); },
      async watch() { assert.fail('already exited'); },
      async stop() { assert.fail('already exited'); },
    };
    owner = createAppResearchCore(f.sdk, { packageRoot: root }); t.after(() => owner.dispose());
    const facts = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts');
    await fs.mkdir(facts, { recursive: true });
    for (const id of ids) await fs.writeFile(path.join(facts, id + '.md'), markdown(id));
    const result = await f.service.finalize(input, origin);
    assert.deepEqual(result.factDigests, proof({ fact_ids: ids }).factDigests);
    assert.equal(calls.length, 1); const [good] = calls;
    assert.deepEqual(good.request.arguments, { fact_ids: ids }); assert.equal(good.request.operation, op);
    assert.equal((await audit(good.request.context.runId)).settlement.confirmed, true);
    await absent(good.options.cwd);
    // The subsequent missing fact is a real facade refusal, not a fallback or successful retirement.
    await fs.unlink(path.join(facts, ids[0] + '.md'));
    await assert.rejects(f.service.finalize(input, origin), { code: 'RESEARCH_RUNTIME_REJECTED' });
    assert.equal(calls.length, 2); assert.equal(calls[1].request.operation, op);
    assert.equal((await readJson(calls[1].options.args.at(-1))).error.code, 'not_found');
    assert.equal((await audit(calls[1].request.context.runId)).outcome.state, 'failed');
    assert.deepEqual(await readJson(target), result);
  });
