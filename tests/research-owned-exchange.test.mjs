import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import filesystem from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createProjectCoreAccess } from '../packages/hana-math/project-core-access.mjs';
import { createAppResearchCore, createResearchRuntime, projectExchangeOptions, takeSettledCoreExchange,
  CORE_CALLS_MAX_DIRECTORIES } from '../packages/hana-math/runtime/research-runtime.mjs';

const supported = process.platform === 'darwin' && process.arch === 'arm64';
const control = () => ({ projectId: 'fixture', author: 'fixture', role: 'main', runId: `control-${randomUUID()}` });
const payload = { results: [{ claim: 'synthetic research note' }] };
const absent = p => assert.rejects(fs.lstat(p), { code: 'ENOENT' });
const present = async p => assert.equal((await fs.lstat(p)).isDirectory(), true);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const read = async p => JSON.parse(await fs.readFile(p, 'utf8'));

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'owned-core-fixture-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data'), packageRoot = path.join(root, 'package');
  const ipc = path.join(dataDir, 'research/core-calls'), audit = path.join(dataDir, 'audit');
  await fs.mkdir(ipc, { recursive: true, mode: 0o700 }); await fs.mkdir(audit);
  const executable = 'dependencies/python/bin/python3';
  for (const [name, content] of Object.entries({
    [executable]: 'stub', 'dependencies/runtime.json': JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable }),
    'runtime/research_entry.py': '# stub entry', 'engine/src/hana_math_engine/research.py': '# stub core',
  })) {
    const p = path.join(packageRoot, name);
    await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, content, { mode: 0o700 });
  }
  const starts = [], tasks = new Map(), runtimes = new Map(), hooks = {};
  const sdk = { dataDir, tasks: {
    async create({ metadata }) {
      const task = { taskId: `task-${tasks.size}`, pluginId: 'hana-math', scope: 'app', delivery: 'none', status: 'pending',
        parentSessionId: null, parentSessionPath: null, metadata };
      tasks.set(task.taskId, task); return { ...task };
    },
    async get(id) { return { ...tasks.get(id) }; },
    async complete(id) { await hooks.complete?.(); tasks.get(id).status = 'completed'; return { ...tasks.get(id) }; },
    async fail(id) { tasks.get(id).status = 'failed'; return { ...tasks.get(id) }; },
  }, runtime: {
    async start(input) {
      const request = await read(input.args.at(-2));
      const record = { input, request, runtime: { runtimeId: request.requestId, runtime: 'command', profile: 'scoped', network: 'none', state: 'exited', exitCode: 0 } };
      starts.push(record); runtimes.set(request.requestId, record);
      const envelope = { schemaVersion: 1, requestId: request.requestId, ok: true, result: payload };
      await fs.writeFile(input.args.at(-1), JSON.stringify(hooks.envelope?.(envelope) ?? envelope), { mode: 0o600 });
      await hooks.start?.(record);
      return record.runtime;
    },
    async get(id) { const r = runtimes.get(id); return hooks.get ? hooks.get(r) : r.runtime; },
    async watch(id) { return hooks.watch(id); },
    async stop() { assert.fail('Unexpected stop'); },
  } };
  const app = () => {
    const owner = createAppResearchCore(sdk, { packageRoot }); t.after(() => owner.dispose()); return owner;
  };
  const owner = app();
  const access = (instance = owner) => {
    const value = createProjectCoreAccess(sdk, { projectId: 'fixture', author: 'fixture', createCore: instance.createCore,
      async onState(row) {
        await hooks.state?.(row);
        await fs.writeFile(path.join(audit, row.operationId + '.json'), JSON.stringify(row));
      } });
    t.after(() => value.dispose().catch(() => {})); return value;
  };
  return { hooks, sdk, app, owner, ipc, audit, starts, tasks, access, packageRoot };
}

test('one last slot supports repeated new Project exchanges without changing historical files or settled results', { skip: !supported, timeout: 90000 }, async t => {
  const f = await setup(t), p = f.access(), count = CORE_CALLS_MAX_DIRECTORIES - 1;
  const history = i => path.join(f.ipc, `historic-${i}`);
  for (let i = 0; i < count; i += 96) await Promise.all(Array.from({ length: Math.min(96, count - i) }, async (_, offset) => {
    await fs.mkdir(history(i + offset), { mode: 0o700 });
    if (i + offset !== 0) await fs.writeFile(path.join(history(i + offset), '.complete'), '', { mode: 0o600 });
  }));
  for (let i = 0; i < 2; i++) await fs.writeFile(path.join(history(i), 'request.json'), `historical-${i}`, { mode: 0o600 });
  const inventory = (await fs.readdir(f.ipc)).sort();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await p.call('objective_fact_search', { query: 'synthetic' }), payload);
    const { input, request } = f.starts.at(-1);
    assert.equal(f.tasks.get(input.taskId).status, 'completed');
    const row = await read(path.join(f.audit, request.context.runId + '.json'));
    assert.partialDeepStrictEqual(row, { phase: 'finished', pending: false, settlement: { confirmed: true }, outcome: { state: 'succeeded', result: payload } });
    await absent(input.cwd);
  }
  assert.deepEqual((await fs.readdir(f.ipc)).sort(), inventory);
  assert.notEqual(f.starts[0].input.cwd, f.starts[1].input.cwd);
  for (let i = 0; i < 2; i++) assert.equal(await fs.readFile(path.join(history(i), 'request.json'), 'utf8'), `historical-${i}`);
  await absent(path.join(history(0), '.complete'));
  await fs.mkdir(history(count), { mode: 0o700 });
  const full = f.owner.createCore({ taskId: 'full' });
  t.after(() => full.dispose());
  await assert.rejects(full.call(control(), 'fact_list'), { code: 'RESEARCH_RUNTIME_CAPACITY' });
  assert.equal(f.starts.length, 2);
  assert.equal((await fs.readdir(f.ipc)).length, CORE_CALLS_MAX_DIRECTORIES);
});

test('only the original once-only evidence releases its directory, across overlapping owners and a live exchange', { skip: !supported }, async t => {
  const f = await setup(t), next = f.app(), binding = control();
  const a = f.owner.createCore({ taskId: 'one' }), b = next.createCore({ taskId: 'two' });
  const low = createResearchRuntime(f.sdk, { packageRoot: f.packageRoot, taskId: 'low' });
  const op = 'fact_list', opts = projectExchangeOptions();
  const rawOld = await a.call(binding, op, {}, undefined, { ...opts });
  const historical = f.starts.at(-1).input.cwd;
  const lowAttempt = low.call(binding, op, {}, undefined, opts), lowValue = await lowAttempt;
  assert.equal(takeSettledCoreExchange(low, lowAttempt, op, lowValue), null);
  const oldLow = f.starts.at(-1).input.cwd;
  const entered = deferred(), resume = deferred();
  f.hooks.start = async record => {
    if (record.input.taskId === 'one') { entered.resolve(record); await resume.promise; }
  };
  const ongoing = a.call(binding, op, {}, undefined, opts);
  const live = (await entered.promise).input.cwd;
  assert.equal(takeSettledCoreExchange(a, ongoing, op, rawOld), null);
  const exact = b.call(binding, op, {}, undefined, opts), value = await exact;
  const completed = f.starts.at(-1).input.cwd;
  for (const args of [[a, exact, op, value], [b, exact.then(x => x), op, value], [b, exact, 'objective_fact_search', value], [b, exact, op, { ...value }]])
    assert.equal(takeSettledCoreExchange(...args), null);
  const retire = takeSettledCoreExchange(b, exact, op, value);
  assert.equal(typeof retire, 'function'); assert.equal(takeSettledCoreExchange(b, exact, op, value), null);
  await retire(() => true); await absent(completed); assert.equal(retire(() => true), undefined);
  await present(historical); await present(live); await present(oldLow);
  resume.resolve();
  const oldValue = await ongoing, retireOld = takeSettledCoreExchange(a, ongoing, op, oldValue);
  await f.owner.dispose(); await retireOld(() => true);
  await present(live);
  await Promise.all([a.dispose(), b.dispose(), low.dispose()]);
});

for (const kind of ['unknown-start', 'rejected', 'stale-get', 'task-unsettled', 'audit-failed', 'invalid-fact', 'request-replaced', 'result-replaced', 'exchange-replaced', 'parent-replaced', 'unexpected-child', 'preexisting-marker']) {
  test(`${kind}: no one-shot retirement`, { skip: !supported }, async t => {
    const f = await setup(t), p = f.access();
    let moved;
    if (kind === 'unknown-start') f.hooks.start = () => { throw Error('lost create receipt'); };
    if (kind === 'rejected') f.hooks.envelope = ({ result, ...e }) => ({ ...e, ok: false, error: { code: 'busy', message: 'project is busy' } });
    if (kind === 'stale-get') f.hooks.get = ({ runtime }) => ({ ...runtime, state: 'ready' });
    if (kind === 'task-unsettled') f.hooks.complete = () => { throw Error('synthetic task settlement failure'); };
    if (kind === 'preexisting-marker') f.hooks.start = ({ input }) => fs.writeFile(path.join(input.cwd, '.complete'), '', { mode: 0o600 });
    f.hooks.state = async row => {
      if (row.phase !== 'finished') return;
      const { input } = f.starts[0];
      if (kind === 'audit-failed') throw Error('synthetic persistence failure');
      if (kind === 'request-replaced' || kind === 'result-replaced') {
        const target = input.args.at(kind === 'request-replaced' ? -2 : -1);
        moved = path.join(f.sdk.dataDir, 'original-file');
        await fs.rename(target, moved); await fs.copyFile(moved, target);
      }
      if (kind === 'parent-replaced' || kind === 'exchange-replaced') {
        const target = kind === 'parent-replaced' ? f.ipc : input.cwd;
        moved = path.join(f.sdk.dataDir, 'original-tree');
        await fs.rename(target, moved); await fs.cp(moved, target, { recursive: true });
      }
      if (kind === 'unexpected-child') await fs.writeFile(path.join(input.cwd, 'unowned'), 'retain');
    };
    const invoking = kind === 'invalid-fact' ? p.call('fact_get', { fact_id: 'a'.repeat(16) }) : p.call('fact_list');
    const error = { 'unknown-start': 'RESEARCH_RUNTIME_FAILED', rejected: 'RESEARCH_RUNTIME_REJECTED',
      'task-unsettled': 'PROJECT_CORE_CLEANUP_FAILED', 'audit-failed': 'PROJECT_CORE_PERSISTENCE_FAILED' }[kind];
    if (error) await assert.rejects(invoking, e => {
      assert.equal(e.code, error);
      if (kind === 'task-unsettled') {
        assert.equal(e.state.current.settlement.confirmed, false);
        assert.equal(e.state.current.settlement.failure?.code, 'PROJECT_CORE_SETTLEMENT_FAILED');
      }
      return true;
    });
    else assert.deepEqual(await invoking, payload);
    const cwd = f.starts[0].input.cwd;
    await present(cwd);
    assert.deepEqual(await read(path.join(cwd, 'result.json')), f.hooks.envelope
      ? { schemaVersion: 1, requestId: f.starts[0].request.requestId, ok: false, error: { code: 'busy', message: 'project is busy' } }
      : { schemaVersion: 1, requestId: f.starts[0].request.requestId, ok: true, result: payload });
    if (moved) await fs.lstat(moved);
    if (kind === 'unexpected-child') assert.equal(await fs.readFile(path.join(cwd, 'unowned'), 'utf8'), 'retain');
    if (kind === 'unknown-start') await absent(path.join(cwd, '.complete'));
    else assert.equal((await fs.stat(path.join(cwd, '.complete'))).size, 0);
  });
}

test('identity drift after detachment leaves the detached tree untouched', { skip: !supported }, async t => {
  const f = await setup(t), p = f.access(), rename = filesystem.renameSync;
  let detached;
  t.mock.method(filesystem, 'renameSync', (from, to) => {
    rename(from, to);
    if (from !== f.starts[0]?.input.cwd) return;
    detached = to;
    const result = path.join(to, 'result.json');
    rename(result, path.join(f.sdk.dataDir, 'original-result'));
    filesystem.copyFileSync(path.join(f.sdk.dataDir, 'original-result'), result);
  });
  assert.deepEqual(await p.call('fact_list'), payload);
  assert.ok(detached);
  assert.deepEqual((await fs.readdir(detached)).sort(), ['.complete', 'request.json', 'result.json']);
  assert.deepEqual(await read(path.join(detached, 'result.json')), await read(path.join(f.sdk.dataDir, 'original-result')));
});

test('watch reader and final GET settle before task completion, and final audit before detach', { skip: !supported }, async t => {
  const f = await setup(t), p = f.access();
  const pendingGet = deferred(), getEntered = deferred(), cancel = deferred(), cancelEntered = deferred();
  const auditGate = deferred(), auditEntered = deferred();
  f.hooks.start = ({ runtime }) => { runtime.state = 'ready'; };
  f.hooks.watch = id => {
    const exited = { ...f.starts[0].runtime, runtimeId: id, state: 'exited' };
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'state', runtime: exited }) + '\n')); },
      async cancel() { cancelEntered.resolve(); await cancel.promise; } }));
  };
  f.hooks.get = async ({ runtime }) => { getEntered.resolve(); await pendingGet.promise; return { ...runtime, state: 'exited' }; };
  f.hooks.state = async row => { if (row.phase === 'finished') { auditEntered.resolve(); await auditGate.promise; } };
  const call = p.call('fact_list');
  await getEntered.promise; const { input } = f.starts[0]; await present(input.cwd);
  assert.equal(f.tasks.get(input.taskId).status, 'pending');
  pendingGet.resolve(); await cancelEntered.promise;
  await present(input.cwd); await absent(path.join(input.cwd, '.complete'));
  assert.equal(f.tasks.get(input.taskId).status, 'pending');
  cancel.resolve(); await auditEntered.promise;
  assert.equal(f.tasks.get(input.taskId).status, 'completed'); await present(input.cwd);
  auditGate.resolve(); assert.deepEqual(await call, payload); await absent(input.cwd);
});
