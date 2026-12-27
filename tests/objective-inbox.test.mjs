import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createObjectiveInbox } from '../packages/hana-math/research/objective-inbox.mjs';

test('confirming an in-flight message leaves later guidance for the next delivery', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'math-inbox-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const r = { meta: { projectId: 'p', runId: 'run-a', privateAssignment: { objectiveId: 'obj-1' },
    state: 'running', inbox: [] }, controller: new AbortController() };
  const store = createContextStore(dir);
  const inbox = createObjectiveInbox({ store, runs: new Map([[r.meta.runId, r]]),
    persist: async (run, { commit }) => commit(run.meta) });
  const send = text => inbox.deliver('p', 'run-a', text);
  await send('First guidance');
  const first = await inbox.next(r);
  assert.equal(first.text, 'First guidance');
  await assert.rejects(inbox.next(r), { code: 'WORKER_DELIVERY_UNCONFIRMED' });
  await send('Later guidance');
  await first.accepted();
  assert.equal((await inbox.next(r)).text, 'Later guidance');
});
