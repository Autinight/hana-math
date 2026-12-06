import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionCleanup, retireResearchSession, DEFAULT_RETAIN_VERIFIER_SESSIONS } from '../packages/hana-math/session-cleanup.mjs';

test('retireResearchSession archives then deletes own session and tolerates already-archived or missing APIs', async () => {
  const calls = [];
  const sdk = {
    sessions: {
      async archive(input) { calls.push(['archive', input]); return { ok: true, sessionId: input.sessionId }; },
      async delete(input) { calls.push(['delete', input]); return { ok: true, sessionId: input.sessionId }; },
    },
  };
  assert.equal(await retireResearchSession(sdk, 'sess-1'), true);
  assert.deepEqual(calls, [
    ['archive', { sessionId: 'sess-1', scope: 'own' }],
    ['delete', { sessionId: 'sess-1', scope: 'own' }],
  ]);

  // Already archived: archive throws, delete still runs and succeeds.
  calls.length = 0;
  const alreadyArchivedSdk = {
    sessions: {
      async archive() { throw Object.assign(new Error('already archived'), { code: 'ALREADY_ARCHIVED' }); },
      async delete(input) { calls.push(['delete', input]); return { ok: true, sessionId: input.sessionId }; },
    },
  };
  assert.equal(await retireResearchSession(alreadyArchivedSdk, 'sess-2'), true);
  assert.deepEqual(calls, [['delete', { sessionId: 'sess-2', scope: 'own' }]]);

  // Missing APIs or delete error: returns false without throwing.
  assert.equal(await retireResearchSession({ sessions: {} }, 'sess-3'), false);
  const warnings = [];
  const failingSdk = {
    sessions: {
      async archive() { return { ok: true }; },
      async delete() { throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' }); },
    },
    logger: { warn(msg, meta) { warnings.push({ msg, meta }); } },
  };
  assert.equal(await retireResearchSession(failingSdk, 'sess-4'), false);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].meta.code, 'NOT_FOUND');
});

test('createSessionCleanup retires worker/probe immediately, retains newest verifiers, ignores main and pending entries', async () => {
  assert.equal(DEFAULT_RETAIN_VERIFIER_SESSIONS, 10);
  const deleted = [];
  const sdk = {
    sessions: {
      async archive({ sessionId }) { return { ok: true, sessionId }; },
      async delete({ sessionId }) { deleted.push(sessionId); return { ok: true, sessionId }; },
    },
  };
  const cleanup = createSessionCleanup(sdk, { retainVerifierSessions: 2 });

  // Main and active/unsettled entries are never retired.
  cleanup.retire('main', 'main-1');
  cleanup.retireEntries([
    { role: 'main', sessionId: 'main-2', active: false, cleanupPending: false },
    { role: 'worker', sessionId: 'worker-active', active: true, cleanupPending: false },
    { role: 'worker', sessionId: 'worker-pending', active: false, cleanupPending: true },
    { role: 'worker', sessionId: 'worker-finalizing', active: false, finalizing: true },
    { role: 'worker', sessionId: 'worker-send', active: false, sendPending: true },
    { role: 'worker', sessionId: 'worker-setup', active: false, setupPending: true },
    { role: 'worker', sessionId: 'worker-done-1', active: false, cleanupPending: false },
    { role: 'worker', sessionId: 'worker-done-1', active: false, cleanupPending: false }, // duplicate
    { role: 'probe', sessionId: 'probe-done-1', active: false, cleanupPending: false },
  ]);

  // Verifiers keep the 2 newest, retiring older ones FIFO.
  cleanup.retire('verifier', 'ver-1');
  cleanup.retire('verifier', 'ver-2');
  cleanup.retire('verifier', 'ver-2'); // duplicate must not evict ver-1
  await cleanup.drain();
  assert.deepEqual(deleted, ['worker-done-1', 'probe-done-1']);

  cleanup.retire('verifier', 'ver-3');
  cleanup.retire('verifier', 'ver-4');
  await cleanup.drain();
  assert.deepEqual(deleted, ['worker-done-1', 'probe-done-1', 'ver-1', 'ver-2']);
});
