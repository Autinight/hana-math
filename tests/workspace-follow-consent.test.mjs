import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { createWorkspaceFollowConsent, workspaceFollowBinding } from '../packages/hana-math/workspace-follow-consent.mjs';

const storedPath = (f, projectId) => path.join(f.dataDir, 'research/projects', projectId, 'project.json');
const metadata = async (f, projectId) => JSON.parse(await fs.readFile(storedPath(f, projectId)));
const calls = f => Object.fromEntries(['tasks', 'schedules', 'sessions', 'sends', 'starts', 'stops', 'core', 'factories'].map(k => [k, f.calls[k].length]));
async function settled(f, projectId) {
  for (let i = 0; i < 100; i++) {
    if ((await metadata(f, projectId)).taskSettlement === 'confirmed') return;
    await delay(5);
  }
  assert.fail('setup receipt did not persist');
}

test('pending and failed consent cannot grant access', async () => {
  const p = { meta: { projectId: 'fixture-project', creator: { sessionId: 'fixture-creator', sessionPath: '/opaque/creator' },
    taskId: 'fixture-task', main: { sessionId: 'fixture-main' } } };
  const entered = defer(), release = defer();
  let fail = false;
  const policy = createWorkspaceFollowConsent({
    binding: p => workspaceFollowBinding(p.meta, ['sessionId']), authorize: async () => ({ guard() {} }),
    async save(p, record, guard) {
      guard();
      entered.resolve();
      await release.promise;
      if (fail) throw new Error('fixture persistence failed');
      p.meta.workspaceFollow = record;
    },
    changed() {},
  });
  const first = policy.set(p, true); await entered.promise;
  assert.notEqual(policy.getState(p), 'enabled');
  release.resolve(); await first;
  assert.equal(policy.getState(p), 'enabled');
  p.meta.main.sessionId = 'replacement-main';
  assert.equal(policy.getState(p), 'invalid');
  p.meta.main.sessionId = 'fixture-main';
  await policy.set(p, false);
  fail = true;
  await assert.rejects(policy.set(p, true), /fixture persistence failed/);
  assert.notEqual(policy.getState(p), 'enabled');
  assert.equal(p.meta.workspaceFollow.enabled, false);
});

test('dashboard follow can be the first authorized action after a lost setup receipt', async t => {
  const f = await fixture(t, { completeUnconfirmed: true });
  const { projectId, queued, context } = await f.create();
  const task = f.tasks.get(queued.taskId);
  await f.service.dispose();
  await f.open();
  const before = await metadata(f, projectId);
  assert.equal(before.taskSettlement, 'unknown');
  const follow = ctx => f.service.dashboardFollow({ projectId }, ctx);
  await assert.rejects(follow(origin), { code: 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE' });
  task.status = 'completed';
  await assert.rejects(follow(context), { code: 'PROJECT_OWNER_DENIED' });
  assert.deepEqual(await metadata(f, projectId), before);
  assert.deepEqual(await follow(origin), { projectId, enabled: true });
  const saved = await metadata(f, projectId);
  assert.equal(saved.taskSettlement, 'confirmed');
  assert.equal(saved.taskError, undefined);
  assert.equal(saved.workspaceFollow.enabled, true);
  assert.equal(f.calls.sends.length, 0);
});

test('explicit creator consent and tombstone persist only for the selected project; no business work', async t => {
  const f = await fixture(t), { projectId } = await f.create(), other = (await f.create()).projectId;
  const args = { projectId }, before = calls(f);
  assert.equal((await metadata(f, projectId)).workspaceFollow, undefined);
  await f.service.dispose(); await f.open(); // No setup grant from this instance.
  assert.deepEqual(await f.service.dashboardFollow(args, origin), { projectId, enabled: true });
  assert.equal((await metadata(f, projectId)).workspaceFollow.enabled, true);
  await f.service.dispose();
  await f.open();
  assert.deepEqual(await f.service.dashboardUnfollow(args, origin), { projectId, enabled: false });
  assert.equal((await metadata(f, projectId)).workspaceFollow.enabled, false);
  assert.equal((await metadata(f, other)).workspaceFollow, undefined);
  assert.deepEqual(calls(f), before);
});

test('main, worker, page, app principal and arguments carrying extra authority cannot enroll or revoke, while another external assistant can', async t => {
  const f = await fixture(t), { projectId, context } = await f.create();
  const args = { projectId }, file = storedPath(f, projectId), before = await fs.readFile(file);
  const worker = { sessionPath: '/fixture/worker.jsonl', callToken: 'worker-token' };
  f.host.set(worker.sessionPath, { sessionId: 'worker-fixture-id', path: worker.sessionPath, agentId: 'worker', namespace: 'app', visibility: 'plugin_private', ownerPluginId: 'hana-math', lifecycle: 'active' });
  for (const method of ['dashboardFollow', 'dashboardUnfollow']) {
    for (const ctx of [context, worker]) {
      await assert.rejects(f.service[method](args, ctx), { code: 'PROJECT_OWNER_DENIED' });
    }
    await assert.rejects(f.service[method](args, { principal: { kind: 'app', appId: 'hana-math' } }), { code: 'CALLER_UNBOUND' });
    await assert.rejects(f.service[method](args, { ...origin, document: { id: 'doc' } }), { code: 'PROJECT_OWNER_DENIED' });
    await assert.rejects(f.service[method]({ ...args, creator: origin.sessionPath }, origin), { code: 'PROJECT_INVALID_INPUT' });
  }
  assert.deepEqual(await fs.readFile(file), before);
  const otherAssistant = { sessionPath: '/fixture/other-assistant.jsonl', callToken: 'assistant-token' };
  assert.deepEqual(await f.service.dashboardFollow(args, otherAssistant), { projectId, enabled: true });
  assert.deepEqual(await f.service.dashboardUnfollow(args, otherAssistant), { projectId, enabled: false });
});

test('creator path alone is insufficient when the Host setup receipt, creator isolation or main identity fails', async t => {
  const f = await fixture(t), { projectId, queued, main: binding } = await f.create();
  const before = await fs.readFile(storedPath(f, projectId));
  const setup = f.tasks.get(queued.taskId), main = f.host.get(binding.sessionPath), role = f.agents[0];
  const creator = f.host.get(origin.sessionPath), failures = [
    [setup, 'parentSessionId', 'other-creator', 'PROJECT_TASK_UNCONFIRMED'],
    [setup, 'status', 'failed', 'PROJECT_OWNER_DENIED'],
    [creator, 'ownerPluginId', 'hana-math', 'PROJECT_OWNER_DENIED'],
    [main, 'lifecycle', 'archived', 'PROJECT_MAIN_DENIED'],
    [role, 'deletedAt', 1, 'PROJECT_MAIN_DENIED'],
  ];
  for (const [row, key, value, code] of failures) {
    const previous = row[key]; row[key] = value;
    try { await assert.rejects(f.service.dashboardFollow({ projectId }, origin), { code }); }
    finally { row[key] = previous; }
  }
  assert.deepEqual(await fs.readFile(storedPath(f, projectId)), before);
  assert.deepEqual(await f.service.dashboardFollow({ projectId }, origin), { projectId, enabled: true });
});

test('original creator can revoke with an archived main and unavailable roster, but cannot follow', async t => {
  const f = await fixture(t), { projectId, queued, main: binding, context } = await f.create(), args = { projectId };
  await settled(f, projectId);
  await f.service.dashboardFollow(args, origin);
  f.host.get(binding.sessionPath).lifecycle = 'archived';
  let rosterReads = 0;
  f.sdk.agents.list = async () => { rosterReads++; throw new Error('fixture roster unavailable'); };
  const original = await fs.readFile(storedPath(f, projectId));
  const setup = f.tasks.get(queued.taskId);
  setup.status = 'failed';
  await assert.rejects(f.service.dashboardUnfollow(args, origin), { code: 'PROJECT_OWNER_DENIED' });
  setup.status = 'completed';
  await assert.rejects(f.service.dashboardUnfollow(args, context), { code: 'PROJECT_OWNER_DENIED' });
  assert.deepEqual(await fs.readFile(storedPath(f, projectId)), original);
  assert.deepEqual(await f.service.dashboardUnfollow(args, origin), { projectId, enabled: false });
  assert.equal(rosterReads, 0, 'revocation does not consult the main roster');
  const tombstone = await fs.readFile(storedPath(f, projectId));
  assert.equal(JSON.parse(tombstone).workspaceFollow.enabled, false);
  await f.service.dispose(); await f.open();
  await assert.rejects(f.service.dashboardFollow(args, origin), { code: 'PROJECT_MAIN_DENIED' });
  f.host.get(binding.sessionPath).lifecycle = 'active';
  await assert.rejects(f.service.dashboardFollow(args, origin), /fixture roster unavailable/);
  assert.equal(rosterReads, 1);
  assert.deepEqual(await f.service.dashboardUnfollow(args, origin), { projectId, enabled: false });
  assert.equal(rosterReads, 1);
  assert.deepEqual(await fs.readFile(storedPath(f, projectId)), tombstone);
});

test('an identity change during authorization cannot enable a revoked follow', async t => {
  const f = await fixture(t), { projectId } = await f.create();
  await settled(f, projectId);
  const ctx = { ...origin };
  await f.service.dashboardUnfollow({ projectId }, origin);
  const get = f.sdk.sessions.get;
  t.mock.method(f.sdk.sessions, 'get', async input => {
    const result = await get(input);
    if (input.sessionPath === origin.sessionPath) ctx.sessionPath = '/fixture/other.jsonl';
    return result;
  });
  await assert.rejects(f.service.dashboardFollow({ projectId }, ctx));
  assert.equal((await metadata(f, projectId)).workspaceFollow.enabled, false);
});

test('an immediate revoke wins over an in-flight follow and persists after reopening', async t => {
  const f = await fixture(t), { projectId } = await f.create();
  await settled(f, projectId);
  await Promise.all([f.service.dashboardFollow({ projectId }, origin), f.service.dashboardUnfollow({ projectId }, origin)]);
  await f.service.dispose();
  await f.open();
  assert.equal((await metadata(f, projectId)).workspaceFollow.enabled, false);
});
