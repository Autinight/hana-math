import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { runtime } from '../packages/hana-math/research/primitives.mjs';
import { createRunMonitor } from '../packages/hana-math/research/run-monitor.mjs';

test('a refinement exit waits for settlement, notifies once and never doubles as a stop receipt', async () => {
  const monitor = createRunMonitor({ isDisposed: () => false });
  const events = [], settlements = [];
  monitor.subscribeProjectWorkerEvents(event => events.push(event));
  monitor.subscribeProjectWorkerSettlement(id => settlements.push(id));
  const projectId = 'project-refinement', workerId = 'person-' + 'a'.repeat(32);
  for (const state of ['finished', 'failed', 'stopped']) {
    const runId = `run-${state}`;
    const run = runtime({ projectId, workerId, runId, mode: 'project-worker', state,
      refinementScope: { branchId: 'rb-1', taskId: 'rt-1' }, stopRequested: state === 'stopped',
      finalizing: false, cleanupPending: false, indeterminate: false, schedulePending: false,
      taskCreatePending: false, taskSettlementPending: true });
    monitor.notifyIfSettled(run);
    await setImmediate();
    assert.deepEqual(events, []);
    assert.deepEqual(settlements, []);
    run.meta.taskSettlementPending = false;
    monitor.notifyIfSettled(run);
    monitor.notifyIfSettled(run);
    await setImmediate();
    assert.deepEqual(settlements.splice(0), [projectId]);
    assert.deepEqual(events.splice(0).map(({ at, ...event }) => event), state === 'stopped' ? [] : [{
      kind: 'worker_exited', projectId, workerId, runId, state,
      refinementBranchId: 'rb-1', refinementTaskId: 'rt-1',
    }]);
  }
});
