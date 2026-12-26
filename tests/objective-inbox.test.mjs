import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createObjectiveInbox } from '../packages/hana-math/research/objective-inbox.mjs';
import { objectiveEvent } from '../packages/hana-math/objective-tools.mjs';

async function mailbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'math-inbox-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const r = { meta: { projectId: 'p', runId: 'run-a', privateAssignment: { objectiveId: 'obj-1' },
    state: 'running', standbyReason: 'No new lead', inbox: [] }, controller: new AbortController() };
  const store = createContextStore(dir);
  const inbox = createObjectiveInbox({ store, runs: new Map([[r.meta.runId, r]]),
    persist: async (run, { commit }) => commit(run.meta) });
  return { r, inbox, send: text => inbox.deliver('p', 'run-a', text) };
}

test('standby consumes one message once and keeps waiting until either a message or withdrawal', async t => {
  const { r, inbox, send } = await mailbox(t);
  const awakened = inbox.next(r);
  await send('First message');
  const first = await awakened;
  assert.match(first.text, /on standby.*\n\nFirst message$/s);
  await first.accepted();
  assert.equal(r.meta.standbyReason, 'No new lead');
  const waiting = inbox.next(r);
  await new Promise(setImmediate);
  r.meta.stopRequested = true; r.wakeDelay();
  assert.equal(await waiting, null);
  assert.equal(await send('Too late'), false);
});

test('review precedes queued guidance, an unknown send is not replayed, and auto-continuation only runs when empty', async t => {
  const { r, inbox, send } = await mailbox(t);
  r.meta.standbyReason = null;
  await send('During verification');
  const input = await inbox.next(r, 'Review result');
  assert.equal(input.text, 'Review result\n\nDuring verification');
  await assert.rejects(inbox.next(r), { code: 'WORKER_DELIVERY_UNCONFIRMED' });
  await send('While sending');
  await input.accepted();
  const next = await inbox.next(r);
  assert.equal(next.text, 'While sending');
  await next.accepted();
  assert.equal((await inbox.next(r)).text, objectiveEvent('continue'));
  assert.equal(await inbox.deliver('p', 'run-old', 'Wrong assignment'), false);
  assert.equal(await inbox.deliver('other', 'run-a', 'Wrong project'), false);
});
