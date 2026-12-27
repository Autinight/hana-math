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


test('reading a failed or interrupted report succeeds, but access and delivery failures reach the caller', async t => {
  let status, result;
  const tool = await reportReadoutTool(t, {
    async summaryStatus() { return status; },
    async summaryResult() {
      if (result instanceof Error) throw result;
      return result;
    },
  });
  const read = action => tool.execute({ action, projectId, reportId, context });
  for (const [state, error] of terminal) {
    status = report(state, error);
    const reply = await read('summary_status');
    assert.equal(reply.isError, false);
    assert.deepEqual(reply.details, status);
  }
  status = report('failed', 'REPORT_FAILURE', { reportId: 'other' });
  assert.equal((await read('summary_status')).isError, true);

  for (const code of ['PROJECT_REPORT_NOT_READY', 'PROJECT_SUMMARY_DENIED']) {
    result = fault(code);
    const reply = await read('summary_result');
    assert.equal(reply.isError, true);
    assert.equal(reply.details.error.code, code);
  }
  result = report('leak', null, { saved: true, status: 'leak' });
  const withheld = await read('summary_result');
  assert.equal(withheld.isError, false);
  assert.deepEqual(withheld.details, result);
  result = report('completed', null, { saved: true, status: 'delivery-failed' });
  assert.equal((await read('summary_result')).isError, true);
});
