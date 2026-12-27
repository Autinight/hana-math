import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeResearchWorkerPolicy, readResearchExecutionPolicy } from '../packages/hana-math/worker-policy.mjs';

test('a saved run keeps its explicit limits and cannot become unlimited through a missing field', () => {
  const workerPolicy = normalizeResearchWorkerPolicy({ maxRounds: 3, roundDelaySeconds: 0, maxConsecutiveFailures: 0 });
  const saved = { mode: 'research-rounds', workerPolicy, totalTimeoutSeconds: 900 };
  const restored = readResearchExecutionPolicy(saved);
  assert.equal(restored.totalTimeoutSeconds, 900);
  assert.partialDeepStrictEqual(restored.workerPolicy, { maxRounds: 3, roundDelaySeconds: 0, maxConsecutiveFailures: 0 });
  const damaged = structuredClone(saved);
  delete damaged.workerPolicy.maxRounds;
  assert.throws(() => readResearchExecutionPolicy(damaged), { code: 'WORKER_EXECUTION_POLICY_INVALID' });
});
