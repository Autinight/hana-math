import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createRunMonitor } from '../packages/hana-math/research/run-monitor.mjs';
import { createResearchRunStore } from '../packages/hana-math/research/run-store.mjs';

test('a historical refinement handoff is readable, not a new Fact, exit or settlement', async () => {
  const projectId = 'project-old', workerId = 'person-' + 'a'.repeat(32), runId = 'run-old';
  const branchId = 'rb-1', taskId = 'rt-1';
  const handoff = { status: 'blocked', summary: 'Still assuming $H$.', factIds: [] };
  const record = {
    schemaVersion: 2, projectId, workerId, runId, mode: 'project-worker', assignmentVersion: 1,
    privateAssignment: { projectId, person: workerId, attempt: runId, version: 1, kind: 'refinement', branchId, taskId },
    refinementScope: { branchId, taskId, allowedFactIds: [], forbiddenFactIds: [] },
    state: 'finished', phase: 'finished', endedAt: 1700000000000, abortOutcome: 'confirmed',
    finalizing: false, cleanupPending: false, indeterminate: false, taskCreatePending: false,
    taskSettlementPending: false, schedulePending: false, scheduleIds: [], cleanupErrors: [],
    sessions: [], submissions: [], verifiedFactIds: [], handoff,
  };
  const journal = createResearchRunStore({ isDisposed: () => false,
    store: { async readJson(file) {
      assert.equal(file, `research/runs/${runId}/run.json`);
      return structuredClone(record);
    } },
  });
  const monitor = createRunMonitor({ runs: journal.runs, projectWorker: journal.projectWorker, isDisposed: () => false });
  const notifications = [];
  monitor.subscribeProjectWorkerEvents(event => notifications.push(event));
  monitor.subscribeProjectWorkerSettlement(id => notifications.push(id));
  await journal.prepareProjectWorkerHistory({ projectId, workerId, runId }, () => true);
  const status = await journal.projectWorkerStatus(projectId, runId);
  assert.deepEqual(status.handoff, handoff);
  assert.deepEqual(status.verifiedFactIds, []);
  monitor.notifyIfSettled(journal.runs.get(runId));
  await setImmediate();
  assert.deepEqual(notifications, []);
});
