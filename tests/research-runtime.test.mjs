// Software fixtures only: no Python, model, network, or managed processes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as runtime from '../packages/hana-math/runtime/research-runtime.mjs';
import { createManagedReadOwner } from '../packages/hana-math/runtime/managed-read-owner.mjs';
const { createResearchRuntime, CORE_CALLS_MAX_BYTES, CORE_CALL_RESERVATION_BYTES, runtimeManagedIpcRefusal } = runtime;
const binding = { projectId: 'project', runId: 'run', role: 'worker', author: 'fixture' };
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
async function fixture(t, behavior = {}, options = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'research-fixture-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'install'), dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir);
  const metadata = { schemaVersion: 1, pythonVersion: '3.12.14', ...behavior.windows
    ? { platform: 'win32', arch: 'x64', executable: 'dependencies/python/python.exe' }
    : { platform: 'darwin', arch: 'arm64', executable: 'dependencies/python/bin/python3' } };
  for (const [name, data] of Object.entries({ 'dependencies/runtime.json': JSON.stringify(metadata), [metadata.executable]: 'never executed', 'runtime/research_entry.py': '# fixture', 'engine/src/hana_math_engine/research.py': '# fixture' })) {
    const target = path.join(packageRoot, name); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, data);
  }
  await fs.chmod(path.join(packageRoot, metadata.executable), 0o700);
  const starts = [], stops = [], states = new Map(); let cancellations = 0;
  const started = deferred(), watched = deferred();
  const sdk = { dataDir, runtime: {
    async start(input) {
      starts.push(input);
      if (behavior.sdkStartError) throw behavior.sdkStartError;
      const request = JSON.parse(await fs.readFile(input.args[4], 'utf8'));
      const info = { runtimeId: request.requestId, state: behavior.exited ? 'exited' : 'ready', exitCode: 0, runtime: 'command',
        ...(behavior.windows ? { profile: 'native', network: 'external', enforcement: 'partial' } : { profile: 'scoped', network: 'none' }) };
      states.set(info.runtimeId, info);
      const envelope = { schemaVersion: 1, requestId: request.requestId, ok: true, result: { text: 'verbatim', id: request.requestId } };
      if (behavior.write) await behavior.write(input, envelope);
      else await fs.writeFile(input.args[5], JSON.stringify(behavior.result ? behavior.result(envelope) : envelope), { mode: 0o600 });
      started.resolve(info);
      if (behavior.startError) throw new Error('start failed after effect');
      if (behavior.start) return behavior.start.promise;
      return info;
    },
    async get(id) { return states.get(id); },
    async watch(id) {
      watched.resolve();
      return new Response(new ReadableStream({
        start(controller) {
          if (behavior.hang) return;
          const info = { ...states.get(id), state: 'exited', exitCode: behavior.exitCode ?? 0 };
          states.set(id, info);
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: 'state', runtime: { ...info, ...behavior.watchStatus } }) + '\n')); controller.close();
        }, cancel() { cancellations++; },
      }));
    },
    async stop(id) {
      stops.push(id);
      const info = { ...states.get(id), state: 'stopped' }; states.set(id, info); return info;
    },
  } };
  const bridge = createResearchRuntime(sdk, { packageRoot, platform: metadata.platform, arch: metadata.arch, timeoutMs: 1000, ...options });
  return { bridge, sdk, packageRoot, starts, stops, started, watched, get cancellations() { return cancellations; } };
}
const rejects = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, `RESEARCH_RUNTIME_${code}`); assert.match(e.requestId, /^[a-f0-9-]{36}$/); assert.equal(typeof e.indeterminate, 'boolean'); assert.ok(e.cleanup); return true; });
test('fixed isolated command, private request, Python envelope and concurrent call isolation', async (t) => {
  const f = await fixture(t);
  const results = await Promise.all([f.bridge.call(binding, 'fact_list'), f.bridge.call(binding, 'fact_search', { query: 'original' })]);
  assert.notEqual(results[0].id, results[1].id);
  for (const input of f.starts) {
    assert.deepEqual(input.args.slice(0, 4), ['-I', '-S', '-B', path.join(f.packageRoot, 'runtime/research_entry.py')]);
    assert.equal(input.command, path.join(f.packageRoot, 'dependencies/python/bin/python3'));
    assert.equal(input.profile, 'scoped'); assert.equal(input.network, 'none');
    const request = JSON.parse(await fs.readFile(input.args[4], 'utf8'));
    assert.equal(input.cwd, path.join(f.sdk.dataDir, 'research/core-calls', request.requestId));
    assert.deepEqual(request.context, binding); assert.equal(request.schemaVersion, 1);
    assert.equal((await fs.stat(input.args[4])).mode & 0o777, 0o600);
  }
  await f.bridge.dispose(); await rejects(f.bridge.call(binding, 'fact_list'), 'DISPOSED');
});
test('Windows x64 fixes native/external Python launch to the original task and retains the IPC budget', async t => {
  const taskId = 'fixture-app-task';
  const f = await fixture(t, { windows: true }, { taskId });
  const a = await f.bridge.call(binding, 'fact_list');
  const b = await f.bridge.call(binding, 'fact_search', { query: 'synthetic' });
  assert.equal(f.starts.length, 2);
  for (const [input, result] of [[f.starts[0], a], [f.starts[1], b]]) {
    const cwd = path.join(f.sdk.dataDir, 'research/core-calls', result.id);
    assert.deepEqual(input, { runtime: 'command', command: path.join(f.packageRoot, 'dependencies/python/python.exe'),
      args: ['-I', '-S', '-B', path.join(f.packageRoot, 'runtime/research_entry.py'), path.join(cwd, 'request.json'), path.join(cwd, 'result.json')],
      cwd, profile: 'native', network: 'external', taskId });
    assert.equal((await fs.stat(path.join(cwd, '.complete'))).size, 0);
  }
  const usage = await runtime.readManagedIpcUsage(f.sdk.dataDir);
  assert.equal(usage.directories.used, 2); assert.equal(usage.chargedBytes.used, usage.logicalBytes);
  await rejects(f.bridge.call(binding, 'fact_list', {}, undefined, { profile: 'local-machine' }), 'INVALID_REQUEST');
  assert.equal(f.starts.length, 2);
  await f.bridge.dispose();
});

test('Windows refuses unmatched native/helper grants and never issues a fallback start', async t => {
  for (const code of ['APP_CAPABILITY_DENIED', 'APP_RUNTIME_NATIVE_DENIED', 'APP_RUNTIME_NETWORK_DENIED', 'APP_RUNTIME_SANDBOX_UNAVAILABLE']) {
    const sdkStartError = Object.assign(new Error('fixture Host refusal'), { code, operation: 'runtime.start',
      ...(code === 'APP_CAPABILITY_DENIED' ? { capability: 'app/runtime.execute' } : {}) });
    const f = await fixture(t, { windows: true, sdkStartError });
    const guaranteed = code === 'APP_CAPABILITY_DENIED';
    await assert.rejects(f.bridge.call(binding, 'fact_list'), error => {
      assert.equal(error.cause, sdkStartError);
      assert.equal(runtime.runtimeFailureInfo(error).sdk.code, code);
      assert.equal(error.cleanup.confirmed, guaranteed);
      return true;
    });
    assert.deepEqual(f.starts.map(({ profile, network }) => [profile, network]), [['native', 'external']]);
    assert.deepEqual(f.stops, []);
    if (guaranteed) await f.bridge.dispose();
    else await assert.rejects(f.bridge.dispose(), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED' });
  }
});

test('Windows rejects foreign runtime status, wrong package target, and aliased executable or result', async t => {
  for (const watchStatus of [{ profile: 'local-machine' }, { network: 'none' }, { enforcement: 'none' }]) {
    const f = await fixture(t, { windows: true, watchStatus });
    await rejects(f.bridge.call(binding, 'fact_list'), 'INVALID_RESULT');
    assert.equal(f.starts.length, 1);
    await f.bridge.dispose();
  }
  const wrong = await fixture(t, {}, { platform: 'win32', arch: 'x64' });
  await rejects(wrong.bridge.call(binding, 'fact_list'), 'UNSUPPORTED'); assert.deepEqual(wrong.starts, []);
  const f = await fixture(t, { windows: true });
  const executable = path.join(f.packageRoot, 'dependencies/python/python.exe');
  await fs.rename(executable, `${executable}.real`); await fs.symlink('python.exe.real', executable);
  await rejects(f.bridge.call(binding, 'fact_list'), 'PATH_INVALID'); assert.deepEqual(f.starts, []);
  const linked = await fixture(t, { windows: true, async write(input, envelope) {
    const other = path.join(path.dirname(input.cwd), '..', 'other-result');
    await fs.writeFile(other, JSON.stringify(envelope), { mode: 0o600 }); await fs.link(other, input.args[5]);
  } });
  await rejects(linked.bridge.call(binding, 'fact_list'), 'PATH_INVALID'); assert.equal(linked.starts.length, 1);
});

test('Windows controlled project reads refuse before IPC allocation without an enabled frame owner', async t => {
  const f = await fixture(t, { windows: true });
  const owner = createManagedReadOwner(f.sdk);
  const bridge = createResearchRuntime(f.sdk, { packageRoot: f.packageRoot, platform: 'win32', arch: 'x64', taskId: 'view-task', managedReadOwner: owner });
  const control = { ...binding, role: 'main', runId: 'control-00000000-0000-4000-8000-000000000001' };
  for (const [operation, args, options] of [
    ['fact_get', { fact_id: 'a'.repeat(16) }, {}],
    ['fact_list_page', {}, runtime.projectReadScratchOptions(undefined)],
    ['dashboard_factgraph', {}, runtime.projectDashboardFactgraphOptions(undefined)],
    ['dashboard_memory', { view: 'overview' }, runtime.projectDashboardMemoryOptions(undefined)],
    ['dashboard_memory', { view: 'overview' }, runtime.projectDashboardViewOptions('dashboard_memory', undefined, () => {})],
  ]) await rejects(bridge.call(control, operation, args, undefined, options), 'UNSUPPORTED');
  assert.deepEqual(f.starts, []);
  await assert.rejects(fs.stat(path.join(f.sdk.dataDir, 'research')), { code: 'ENOENT' });
  await bridge.dispose(); await owner.dispose();
});

test('invalid authority, operations and oversized input fail before launch', async (t) => {
  const f = await fixture(t);
  for (const args of [
    [{ ...binding, role: 'admin' }, 'fact_list'],
    [{ ...binding, projectId: '../bad' }, 'fact_list'],
    [binding, 'spawn'],
    [binding, 'fact_submit', { x: 'a'.repeat(1 << 20) }],
    [binding, 'fact_list', {}, {}],
  ]) await rejects(f.bridge.call(...args), 'INVALID_REQUEST');
  assert.equal(f.starts.length, 0);
});
test('optional trusted workerId is transported unchanged with independent run identity', async (t) => {
  const f = await fixture(t);
  for (const context of [{ ...binding, workerId: 'logical-worker' }, { ...binding, runId: 'run-b', workerId: 'logical-worker' }]) {
    await f.bridge.call(context, 'fact_list');
    const request = JSON.parse(await fs.readFile(f.starts.at(-1).args[4], 'utf8'));
    assert.deepEqual(request.context, context);
    assert.equal(request.operation, 'fact_list'); assert.deepEqual(request.arguments, {});
  }
  assert.notEqual(f.starts[0].cwd, f.starts[1].cwd);
  await f.bridge.dispose();
});

test('only workers may supply a workerId and it cannot select a path', async (t) => {
  const f = await fixture(t);
  for (const workerId of ['../outside', '/absolute', 'a/b', 'a\\b']) {
    await rejects(f.bridge.call({ ...binding, workerId }, 'fact_list'), 'INVALID_REQUEST');
  }
  for (const role of ['main', 'verifier']) await rejects(f.bridge.call({ ...binding, role, workerId: 'logical-worker' }, 'fact_list'), 'INVALID_REQUEST');
  assert.equal(f.starts.length, 0); await f.bridge.dispose();
});

test('trusted verification is transmitted unchanged only to fact_submit', async (t) => {
  const f = await fixture(t);
  const verification = { candidateDigest: 'a'.repeat(64), predecessorDigests: { ['b'.repeat(16)]: 'c'.repeat(64) }, verifierSessionId: 'verifier-1', report: { verdict: 'correct' } };
  await f.bridge.call(binding, 'fact_submit', { statement: 'fixture text' }, verification);
  assert.deepEqual(JSON.parse(await fs.readFile(f.starts[0].args[4], 'utf8')).verification, verification);
});
test('identity mismatch, missing result, false envelope and failed exit cannot succeed', async (t) => {
  for (const [behavior, code] of [
    [{ result: (x) => ({ ...x, requestId: 'wrong' }) }, 'INVALID_RESULT'],
    [{ result: (x) => { delete x.result; return x; } }, 'INVALID_RESULT'],
    [{ result: (x) => ({ ...x, ok: false, error: { code: 'io_error', message: 'write failed', mutationState: 'indeterminate' } }) }, 'REJECTED'],
    [{ exitCode: 1 }, 'FAILED'],
  ]) { const f = await fixture(t, behavior); await rejects(f.bridge.call(binding, 'fact_list'), code); }
});
test('partial core fact write rejects and preserves the full original result on the error', async (t) => {
  const coreResult = { accepted: true, fact_id: null, write_error: 'opaque glossary failure', undefined_symbols: ['opaque'] };
  const coreError = { code: 'fact_write_failed', message: 'opaque glossary failure', mutationState: 'indeterminate' };
  const f = await fixture(t, { result: (envelope) => ({ ...envelope, ok: false, error: coreError, result: coreResult }) });
  await assert.rejects(f.bridge.call(binding, 'fact_submit', { statement: 'opaque fixture', proof: 'opaque fixture' }), (error) => {
    assert.equal(error.code, 'RESEARCH_RUNTIME_REJECTED');
    assert.equal(error.indeterminate, true);
    assert.deepEqual(error.coreError, coreError);
    assert.deepEqual(error.coreResult, coreResult);
    assert.equal(error.cleanup.confirmed, true);
    return true;
  });
});

test('unsafe result permissions, symlink and oversized result are rejected', async (t) => {
  for (const write of [
    async (i, e) => fs.writeFile(i.args[5], JSON.stringify(e), { mode: 0o644 }),
    async (i) => fs.symlink(i.args[4], i.args[5]),
    async (i) => fs.writeFile(i.args[5], ' '.repeat((1 << 20) + 1), { mode: 0o600 }),
  ]) { const f = await fixture(t, { write }); await assert.rejects(f.bridge.call(binding, 'fact_list')); }
});
test('timeout and host cancellation stop the owned process and close its watcher', async t => {
  const timeoutMs = 40;
  const f = await fixture(t, { hang: true }, { timeoutMs });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const timeout = rejects(f.bridge.call(binding, 'fact_submit'), 'TIMEOUT');
  await f.watched.promise;
  await new Promise(setImmediate);
  t.mock.timers.tick(timeoutMs);
  await timeout;
  assert.equal(f.stops.length, 1);
  assert.equal(f.cancellations, 1);
  await f.bridge.dispose();

  const g = await fixture(t, { hang: true });
  const controller = new AbortController();
  const cancelled = rejects(g.bridge.call(binding, 'fact_search', {}, undefined, { signal: controller.signal }), 'CANCELLED');
  await g.watched.promise;
  controller.abort();
  await cancelled;
  assert.equal(g.stops.length, 1);
  await g.bridge.dispose();
});

const callsRoot = (f) => path.join(f.sdk.dataDir, 'research/core-calls');
async function retained(f, name, { complete = false, bytes = 0 } = {}) {
  const directory = path.join(callsRoot(f), name);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (bytes) {
    const handle = await fs.open(path.join(directory, 'request.json'), 'w', 0o600);
    try { await handle.truncate(bytes); } finally { await handle.close(); }
  }
  if (complete) await fs.writeFile(path.join(directory, '.complete'), '', { mode: 0o600 });
  return directory;
}
function anotherBridge(f) {
  return createResearchRuntime(f.sdk, { packageRoot: f.packageRoot, platform: 'darwin', arch: 'arm64', timeoutMs: 20000 });
}
const capacityRejected = (promise, check) => assert.rejects(promise, (error) => {
  assert.equal(error.code, 'RESEARCH_RUNTIME_CAPACITY');
  assert.equal(error.indeterminate, false);
  assert.equal(error.cleanup.confirmed, true);
  check?.(error);
  return true;
});
async function capacityReason(bridge, operation, args, reason) {
  const pending = bridge.call(binding, operation, args); let caught;
  await capacityRejected(pending, e => { caught = e; });
  assert.equal(caught.phase, 'request'); assert.equal(caught.startOutcome, 'not-attempted');
  assert.equal(runtimeManagedIpcRefusal(bridge, pending, caught, operation), reason);
  return { pending, caught };
}

test('disk byte capacity rejects before runtime.start and does not delete retained IPC', async (t) => {
  const f = await fixture(t);
  const retainedDir = await retained(f, 'completed-fixture', { complete: true, bytes: CORE_CALLS_MAX_BYTES - CORE_CALL_RESERVATION_BYTES + 1 });
  await capacityReason(f.bridge, 'fact_submit', { statement: 'Synthetic fact', proof: 'Opaque proof.' }, 'byte-limit');
  assert.equal(f.starts.length, 0);
  assert.deepEqual(await fs.readdir(callsRoot(f)), ['completed-fixture']);
  assert.equal((await fs.stat(path.join(retainedDir, 'request.json'))).size, CORE_CALLS_MAX_BYTES - CORE_CALL_RESERVATION_BYTES + 1);
});

test('restart conservatively reserves unfinished directories but completed small calls use actual bytes', async (t) => {
  const f = await fixture(t, {}, { timeoutMs: 20000 });
  const count = CORE_CALLS_MAX_BYTES / CORE_CALL_RESERVATION_BYTES;
  for (let index = 0; index < count; index++) await retained(f, `unfinished-${index}`);
  const recovered = anotherBridge(f);
  await capacityReason(recovered, 'fact_submit', { statement: 'Synthetic fact', proof: 'Opaque proof.' }, 'byte-limit');
  assert.equal(f.starts.length, 0);
  assert.equal((await fs.readdir(callsRoot(f))).length, count);
  // Separate fixture emulates disk records whose cleanup was confirmed before restart.
  const g = await fixture(t, {}, { timeoutMs: 20000 });
  for (let index = 0; index <= count; index++) await retained(g, `complete-${index}`, { complete: true, bytes: 32 });
  const restarted = anotherBridge(g);
  await restarted.call(binding, 'fact_list');
  assert.equal(g.starts.length, 1);
  for (const call of g.starts) assert.equal((await fs.stat(path.join(call.cwd, '.complete'))).size, 0);
  await recovered.dispose(); await restarted.dispose();
});

test('an invalid marker stops the call and its capacity evidence cannot transfer to another bridge', async t => {
  const f = await fixture(t, { exited: true });
  const dir = await retained(f, 'history', { complete: true }), marker = path.join(dir, '.complete');
  await fs.chmod(marker, 0o644);
  const { pending, caught } = await capacityReason(f.bridge, 'fact_list', {}, 'invalid-completion-marker');
  const other = anotherBridge(f);
  assert.equal(runtimeManagedIpcRefusal(other, pending, caught, 'fact_list'), null);
  assert.equal(runtimeManagedIpcRefusal(f.bridge, pending, { ...caught }, 'fact_list'), null);
  assert.equal(f.starts.length, 0);
  await f.bridge.dispose();
  await other.dispose();
});

test('two bridge instances serialize disk reservation; confirmed cleanup releases only the byte reserve', async (t) => {
  const gate = deferred(); const behavior = { exited: true, start: gate };
  const f = await fixture(t, behavior, { timeoutMs: 20000 });
  await retained(f, 'near-capacity', { complete: true, bytes: CORE_CALLS_MAX_BYTES - CORE_CALL_RESERVATION_BYTES - 1024 });
  const second = anotherBridge(f);
  const firstCall = f.bridge.call(binding, 'fact_list').then((value) => ({ value }), (error) => ({ error }));
  const secondCall = second.call(binding, 'fact_list').then((value) => ({ value }), (error) => ({ error }));
  const info = await f.started.promise;
  const refusal = await Promise.race([firstCall, secondCall]);
  assert.equal(refusal.error.code, 'RESEARCH_RUNTIME_CAPACITY');
  assert.equal(refusal.error.indeterminate, false);
  assert.equal(f.starts.length, 1);
  delete behavior.start;
  gate.resolve(info);
  const results = await Promise.all([firstCall, secondCall]);
  assert.equal(results.filter((item) => item.value).length, 1);
  await second.call(binding, 'fact_list');
  assert.equal(f.starts.length, 2);
  await second.dispose();
});

test('unconfirmed cleanup retains disk reservation across a new bridge', async (t) => {
  const f = await fixture(t, { startError: true }, { timeoutMs: 20000 });
  await retained(f, 'near-capacity', { complete: true, bytes: CORE_CALLS_MAX_BYTES - CORE_CALL_RESERVATION_BYTES - 1024 });
  await assert.rejects(f.bridge.call(binding, 'fact_submit'), (error) => error.indeterminate && !error.cleanup.confirmed);
  assert.equal(f.starts.length, 1);
  await assert.rejects(fs.stat(path.join(f.starts[0].cwd, '.complete')), { code: 'ENOENT' });
  await assert.rejects(f.bridge.dispose(), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED' });
  const recovered = anotherBridge(f);
  await capacityRejected(recovered.call(binding, 'fact_submit'));
  assert.equal(f.starts.length, 1);
});

test('dispose during request preparation cannot release a reservation while file writes remain pending', async (t) => {
  const cleanupTimeoutMs = 30;
  const f = await fixture(t, {}, { cleanupTimeoutMs });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const entered = deferred(), release = deferred(); const original = fs.open;
  fs.open = async (file, ...args) => {
    if (String(file).startsWith(callsRoot(f)) && path.basename(file) === 'request.json') {
      entered.resolve(path.dirname(file)); await release.promise;
    }
    return original(file, ...args);
  };
  t.after(() => { fs.open = original; release.resolve(); });
  const pending = f.bridge.call(binding, 'fact_submit').catch((error) => error);
  const directory = await entered.promise;
  const disposing = assert.rejects(f.bridge.dispose(), { code: 'RESEARCH_RUNTIME_CLEANUP_FAILED' });
  t.mock.timers.tick(cleanupTimeoutMs);
  await disposing;
  await assert.rejects(fs.stat(path.join(directory, '.complete')), { code: 'ENOENT' });
  release.resolve();
  const error = await pending;
  assert.equal(error.code, 'RESEARCH_RUNTIME_DISPOSED');
  assert.equal(error.cleanup.confirmed, true);
  assert.equal(f.starts.length, 0);
  assert.equal((await fs.stat(path.join(directory, '.complete'))).size, 0);
});

test('unsupported installation and symlink data root never start', async (t) => {
  const f = await fixture(t, {}, { platform: 'linux' }); await rejects(f.bridge.call(binding, 'fact_list'), 'UNSUPPORTED'); assert.equal(f.starts.length, 0);
  const g = await fixture(t); const target = g.sdk.dataDir + '-link'; await fs.symlink(g.sdk.dataDir, target); g.sdk.dataDir = target;
  await rejects(g.bridge.call(binding, 'fact_list'), 'PATH_INVALID'); assert.equal(g.starts.length, 0);
});
