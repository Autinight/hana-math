import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, origin } from './helpers/project-service-fixture.mjs';

function checkKickoff(text) {
  assert.ok(text.includes('Read ./PROBLEM.md, ./OPERATOR.md, and ./PATHS.json.'));
  assert.match(text, /math_subgoal.*dependsOnSubgoalIds.*math_assign\(subgoalId\)/);
  assert.doesNotMatch(text, /\d+\s*[-–]\s*\d+ (?:verified )?facts each/i);
}

test('math_project create activates Goal by default and sends one combined kickoff message to main', async t => {
  const f = await fixture(t);
  const p = await f.create({ problem: 'opaque default goal problem' });
  assert.equal(p.status.state, 'ready');
  assert.equal(p.status.startup.state, 'accepted');

  // Goal is already active on generation 1 without a separate math_goal start call.
  const goal = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.equal(goal.managed, true);
  assert.equal(goal.state, 'active');
  assert.equal(goal.generation, 1);
  assert.ok(goal.due.control && goal.due.control.notified === true);
  assert.ok(goal.due.audit && goal.due.audit.notified === true);

  // Exactly one kickoff message was sent to main (no duplicate kick from Goal).
  assert.equal(f.calls.sends.length, 1);
  assert.equal(f.calls.sends[0].sessionId, p.status.main.sessionId);
  checkKickoff(f.calls.sends[0].text);
  assert.ok(f.calls.sends[0].text.includes(`Active Goal ${goal.goalId} (gen 1)`));
  assert.match(f.calls.sends[0].text, new RegExp(`control=${goal.due.control.at}, audit=${goal.due.audit.at}`));

  // Main can immediately acknowledge due points using math_goal_main.
  const ack = await f.service.mainGoal('acknowledge', {
    projectId: p.projectId, goalId: goal.goalId, generation: 1,
    controlAt: goal.due.control.at, auditAt: goal.due.audit.at,
  }, p.context);
  assert.equal(ack.due.control, null);
  assert.equal(ack.due.audit, null);

  // A duplicate math_goal start is rejected cleanly.
  await assert.rejects(f.service.goal('start', { projectId: p.projectId, authorized: true }, origin), { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
});

test('math_project create with startGoal:false leaves main idle (0 messages) and prepends kickoff on later math_goal start', async t => {
  const f = await fixture(t);
  const p = await f.create({ problem: 'opaque idle project', startGoal: false });
  assert.equal(p.status.state, 'ready');
  assert.equal(p.status.startup.state, 'skipped');

  // Zero messages sent to main (0 tokens), no Goal started.
  assert.equal(f.calls.sends.length, 0);
  const before = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.deepEqual(before, { projectId: p.projectId, managed: false });

  // Doctor treats skipped startup as settled and ready (once setup job exits).
  let doc;
  for (let i = 0; i < 40; i++) {
    doc = await f.service.doctor({ projectId: p.projectId }, p.context);
    if (!doc.project.jobsPending) break;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(doc.project.startup.state, 'skipped');
  assert.equal(doc.ready, true);

  // Later explicit math_goal start activates Goal, delivers combined setupKickoff + Goal review in one send,
  // and promotes startup.state from skipped to accepted.
  const started = await f.service.goal('start', { projectId: p.projectId, authorized: true }, origin);
  assert.equal(started.managed, true);
  assert.equal(started.state, 'active');
  // Allow async kick send to settle.
  for (let i = 0; i < 40 && f.calls.sends.length === 0; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(f.calls.sends.length, 1);
  checkKickoff(f.calls.sends[0].text);
  assert.ok(f.calls.sends[0].text.includes(`Goal ${started.goalId} (gen 1)`));
  const after = await f.service.status(p.projectId, origin);
  assert.equal(after.startup.state, 'accepted');
});

test('math_project create blocks setup Goal if initial kickoff send fails and rejects non-boolean startGoal', async t => {
  const f = await fixture(t, { sendError: true });
  await assert.rejects(f.service.create({ problem: 'bad', startGoal: 'false' }, origin), { code: 'PROJECT_INVALID_INPUT' });
  const p = await f.create({ problem: 'opaque send failure' });
  assert.equal(p.status.startup.state, 'unknown');
  const goal = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.equal(goal.managed, true);
  assert.equal(goal.state, 'blocked');
});

test('math_project create refuses to send kickoff if setup Goal alarm arming fails', async t => {
  const f = await fixture(t, { scheduleError: true });
  const p = await f.create({ problem: 'opaque alarm failure' });
  assert.equal(f.calls.sends.length, 0);
  const goal = await f.service.goal('status', { projectId: p.projectId }, origin);
  assert.equal(goal.managed, true);
  assert.equal(goal.state, 'blocked');
});
