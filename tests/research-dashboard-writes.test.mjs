import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { runtime } from '../packages/hana-math/research/primitives.mjs';
import { createResearchRuntime } from '../packages/hana-math/research/run-runtime.mjs';
import { createResearchRunStore } from '../packages/hana-math/research/run-store.mjs';

const projectId = 'fixture-project';
const error = code => Object.assign(new Error(code), { code });

// Gate the verified registration itself, not the earlier Worker proposal.
function fixture(t) {
  let holdIntent, disposed = false;
  const requests = [];
  const store = {
    async write(file, value) {
      if (holdIntent && file.endsWith('/run.json') && JSON.parse(value).pendingMutations?.some(row => row.operation === 'fact_submit')) {
        const gate = holdIntent; holdIntent = undefined; gate.entered.resolve(); await gate.release.promise;
      }
    },
  };
  function gate() { const value = Promise.withResolvers(); t.after(() => value.resolve()); return value; }
  const runStore = createResearchRunStore({ store, isDisposed: () => disposed });
  const { coreCall } = createResearchRuntime({ store, runStore, bindings: { closeRun() {} }, sessionCleanup: { retireEntries() {} } });
  function start(workerId) {
    const binding = { projectId, workerId, runId: 'run-' + workerId, role: 'worker', author: workerId };
    const r = runtime({ ...binding, mode: 'project-worker', state: 'running', deadlineAt: null, cleanupErrors: [],
      sessions: [], submissions: [], refinementScope: { branchId: 'branch-a', taskId: 'task-a', allowedFactIds: [] } });
    runStore.runs.set(binding.runId, r);
    r.core = { async call(binding, operation) {
      const reply = gate(); requests.push({ binding, operation, reply }); return reply.promise;
    }, async dispose() {} };
    return (operation, args) => coreCall(r, binding, operation, args);
  }
  async function until(read) {
    for (let attempt = 0; attempt < 100; attempt++) { const result = read(); if (result) return result; await tick(); }
    assert.fail('synthetic gate was not reached');
  }
  async function dispose() {
    await Promise.all([...runStore.runs.values()].map(r => r.finishing));
    disposed = true;
  }
  return { runStore, start, gate, requests, until, dispose, holdIntent(value) { holdIntent = value; } };
}

test('project shared-write ledger fences durable intent and overlapping workers before any dashboard opens', async t => {
  const f = fixture(t), a = f.start('worker-a'), b = f.start('worker-b');
  const state = (id = projectId) => f.runStore.projectDashboardWriteState(id);
  const clock = { now: 1760000000000 };
  t.mock.method(Date, 'now', () => clock.now);
  const intent = { entered: f.gate(), release: f.gate() };
  f.holdIntent(intent);
  const first = a('fact_submit', { statement: 'fixture' });
  await intent.entered.promise;
  const pending = state(); // The first observation is after dispatch admission, before any Core call.
  assert.equal(Object.isFrozen(pending), true);
  assert.deepEqual(pending, { pending: true, endedAt: 0 });
  assert.equal(f.requests.length, 0);
  intent.release.resolve();
  await f.until(() => f.requests[0]);
  const second = b('fact_submit', { statement: 'sibling' });
  await f.until(() => f.requests[1]);
  assert.deepEqual(state('other-project'), { pending: false, endedAt: 0 });
  // Reverse issue order. The failed sibling still advances the last completion
  // time, since a confirmed failure may have written a verification trace.
  clock.now += 10;
  f.requests[1].reply.resolve({ accepted: true }); await second;
  assert.deepEqual(state(), { pending: true, endedAt: clock.now });
  clock.now += 10;
  f.requests[0].reply.reject(Object.assign(error('FIXTURE_FAILED'), { indeterminate: false }));
  await assert.rejects(first, { code: 'FIXTURE_FAILED' });
  const sealed = state();
  assert.deepEqual(sealed, { pending: false, endedAt: clock.now });
  assert.deepEqual(pending, { pending: true, endedAt: 0 });

  const privateWrite = b('local_memory_append', { text: 'fixture' });
  await f.until(() => f.requests[2]);
  assert.equal(f.requests[2].operation, 'local_memory_append');
  assert.deepEqual(state(), sealed);
  clock.now += 10;
  f.requests[2].reply.resolve({ appended: true }); await privateWrite;
  assert.deepEqual(state(), sealed);

  const unknown = b('fact_submit', { statement: 'unconfirmed' });
  await f.until(() => f.requests[3]);
  f.requests[3].reply.reject(error('UNKNOWN_WRITE'));
  await assert.rejects(unknown, { code: 'UNKNOWN_WRITE', indeterminate: true });
  assert.equal(state(), null);
  assert.deepEqual(state('other-project'), { pending: false, endedAt: 0 });
  await f.dispose();
  assert.equal(state('other-project'), null);
});
