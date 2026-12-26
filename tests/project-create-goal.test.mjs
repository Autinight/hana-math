import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

const directorAccess = { withStaffingDirector(ctx, fn) {
  assert.equal(ctx.sessionPath, origin.sessionPath);
  return fn({ agentId: 'director-a', revision: 3 }, async () => true);
} };
const team = { researchers: [], capacity: 2 };
const setup = (t, options) => fixture(t, { privatePool: true, directorAccess, recoveryIdle: true, ...options });

function checkKickoff(text, projectId, problem) {
  assert.ok(text.includes(`Project ${projectId} · Goal\n${problem}`));
  assert.match(text, /Research team/);
  assert.match(text, /math_material_read: PROBLEM\.md, OPERATOR\.md, skills/);
  assert.doesNotMatch(text, /math_subgoal|math_assign|acknowledge|math_goal_main|controlAt|auditAt/i);
}

test('math_project create activates Goal by default and sends one combined kickoff message to main', async t => {
  const f = await setup(t);
  const p = await f.create({ ...team, problem: 'opaque default goal problem' });
  assert.equal(p.status.state, 'ready');
  assert.equal(p.status.startup.state, 'accepted');

  // Goal is already active on generation 1 without a separate math_goal start call.
  const goal = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.equal(goal.managed, true);
  assert.equal(goal.state, 'active');
  assert.equal(goal.generation, 1);
  assert.equal('due' in goal || 'ack' in goal, false);
  assert.equal(goal.nextAuditAt - goal.nextControlAt, 3.5 * 60 * 60 * 1000);
  assert.equal(goal.lastAuditAt, null);
  assert.equal(f.calls.sends.length, 1);
  assert.equal(f.calls.sends[0].sessionId, f.host.get(p.context.sessionPath).sessionId);
  checkKickoff(f.calls.sends[0].text, p.projectId, 'opaque default goal problem');

  // A duplicate math_goal start is rejected cleanly.
  await assert.rejects(f.service.goal('start', { projectId: p.projectId, authorized: true }, origin), { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
});

test('math_project create with startGoal:false leaves main idle (0 messages) and prepends kickoff on later math_goal start', async t => {
  const f = await setup(t);
  const p = await f.create({ problem: 'opaque idle project', startGoal: false });
  assert.equal(p.status.state, 'ready');
  assert.equal(p.status.startup.state, 'skipped');

  // Zero messages sent to main (0 tokens), no Goal started.
  assert.equal(f.calls.sends.length, 0);
  const before = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.deepEqual(before, { projectId: p.projectId, managed: false, state: 'unmanaged',
    authorized: false, researchers: null, inFlight: false });

  // Doctor treats skipped startup as settled and ready (once setup job exits).
  await t.waitFor(async () => {
    const doc = await f.service.doctor({ projectId: p.projectId }, origin);
    assert.equal(doc.ready, true);
  });

  await assert.rejects(f.service.goal('start', { projectId: p.projectId, authorized: true }, origin), { code: 'POOL_ROSTER_REQUIRED' });
  await f.service.privateProjectSettings('authorize', { projectId: p.projectId, expectedRevision: 0, ...team }, () => {});
  const started = await f.service.goal('start', { projectId: p.projectId, authorized: true }, origin);
  assert.equal(started.managed, true);
  assert.equal(started.state, 'active');
  // Allow async kick send to settle.
  for (let i = 0; i < 40 && f.calls.sends.length === 0; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(f.calls.sends.length, 1);
  checkKickoff(f.calls.sends[0].text, p.projectId, 'opaque idle project');
  await t.waitFor(async () => assert.equal((await f.service.status(p.projectId, origin)).startup.state, 'accepted'));
});

test('math_project create blocks setup Goal if initial kickoff send fails and rejects non-boolean startGoal', async t => {
  const f = await setup(t, { sendError: true });
  await assert.rejects(f.service.create({ ...team, problem: 'bad', startGoal: 'false' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  const p = await f.create({ ...team, problem: 'opaque send failure' });
  assert.equal(p.status.startup.state, 'unknown');
  const goal = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.equal(goal.managed, true);
  assert.equal(goal.state, 'blocked');
});

test('math_project create refuses to send kickoff if setup Goal alarm arming fails', async t => {
  const f = await setup(t, { scheduleError: true });
  const p = await f.create({ ...team, problem: 'opaque alarm failure' });
  assert.equal(f.calls.sends.length, 0);
  const goal = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.equal(goal.managed, true);
  assert.equal(goal.state, 'blocked');
});
