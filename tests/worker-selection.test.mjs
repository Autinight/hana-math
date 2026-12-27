import test from 'node:test';
import assert from 'node:assert/strict';
import { validateWorkerSelection, workerDisplayTitle } from '../packages/hana-math/worker-selection.mjs';

test('a public Worker title does not disclose paths or disguise text direction', () => {
  assert.equal(workerDisplayTitle('悬链面 曲率'), '悬链面 曲率');
  assert.equal(workerDisplayTitle('私有/路径'), undefined);
  assert.equal(workerDisplayTitle('worker\u202e1'), undefined);
});

test('the chosen model must support the requested reasoning level', () => {
  const model = { provider: 'p', id: 'm' };
  const catalog = [{ ...model, customThinkingLevels: ['xhigh'], thinkingLevels: ['low'] },
    { provider: 'other', id: 'm', thinkingLevels: ['high'] }];
  const choice = { model, thinkingLevel: 'xhigh' };
  assert.deepEqual(validateWorkerSelection(choice, catalog), choice);
  assert.throws(() => validateWorkerSelection({ model, thinkingLevel: 'high' }, catalog), { code: 'INVALID_THINKING_LEVEL' });
});
