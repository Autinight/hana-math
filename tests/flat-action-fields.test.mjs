import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { normalize } from 'node:path';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';

const PROJECT = 'project-fixture', RUN = 'run-fixture', FID = 'abcdef0123456789';
const context = Object.freeze({ sessionId: 'fixture', sessionPath: '/fixture/session', callToken: 'fixture-token' });

async function fixture(t) {
  const tools = new Map(), calls = [];
  const method = (name, result = {}) => async (...args) => { calls.push([name, ...args]); return result; };
  const research = Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection']
    .map(name => [name, method(`research.${name}`)]));
  const projects = Object.fromEntries(['create', 'list', 'status', 'stop', 'result', 'invoke', 'goal', 'invokeObjective', 'operatorSave', 'recheck', 'reconcileRuns', 'resumeSetup']
    .map(name => [name, method(`project.${name}`)]));
  projects.handles = method('project.handles', true);
  const registration = await registerMathResearch({ dataDir: normalize(tmpdir()), tools: { async register(tool) {
    tools.set(tool.name, tool); return () => tools.delete(tool.name);
  } } }, research, projects);
  t.after(registration.dispose);
  return { tools, calls, execute: (name, input) => tools.get(name).execute({ ...input, context }) };
}

test('reads discard unrelated payload but forward selected scope and Host context unchanged', async t => {
  const { calls, execute } = await fixture(t);
  for (const [name, input, expected] of [
    ['math_research', { action: 'status', runId: RUN, problem: 'Example problem', workerTask: 'Example task', factId: '' }, ['research.status', RUN]],
    ['math_project', { action: 'status', projectId: PROJECT, problem: 'Example problem', researcher: null, answers: {} }, ['project.status', PROJECT]],
    ['main_objective', { action: 'list', cursor: 'next', title: '' }, ['project.invokeObjective', 'objective', { action: 'list', cursor: 'next' }]],
  ]) {
    assert.equal((await execute(name, input)).isError, false, name);
    assert.deepEqual(calls.at(-1), [...expected, context]);
  }
});

test('a project creation preserves the explicit choice to leave the Goal off', async t => {
  const { calls, execute } = await fixture(t);
  const reply = await execute('math_project', { action: 'create', problem: 'Fixture', startGoal: false, force: false, answers: {}, runIds: [] });
  assert.equal(reply.isError, false);
  assert.deepEqual(calls, [['project.create', { problem: 'Fixture', startGoal: false }, context]]);
});

test('Goal actions accept neutral placeholders without applying controls from other actions', async t => {
  const { calls, execute } = await fixture(t);
  for (const input of [
    { action: 'start', authorized: false },
    { action: 'pause', newMain: true },
    { action: 'pause', goalId: 'goal-fixture' },
  ]) {
    const denied = await execute('math_goal', { projectId: PROJECT, ...input });
    assert.equal(denied.isError, true, JSON.stringify(input));
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.deepEqual(calls, []);
  for (const [input, expected] of [
    [{ action: 'start', projectId: PROJECT, authorized: true, newMain: null, force: false }, { projectId: PROJECT, authorized: true }],
    [{ action: 'resume', projectId: PROJECT, newMain: true, authorized: false, force: false }, { projectId: PROJECT, newMain: true }],
  ]) {
    assert.equal((await execute('math_goal', input)).isError, false, input.action);
    assert.deepEqual(calls.at(-1), ['project.goal', input.action, expected, context]);
  }
});

test('only the external project tool may recheck and reconcile runs', async t => {
  const { tools, calls, execute } = await fixture(t);
  for (const [action, method, args] of [
    ['recheck', 'project.recheck', { projectId: PROJECT, researcher: 'Iris', runId: RUN }],
    ['reconcile_runs', 'project.reconcileRuns', { projectId: PROJECT, mode: 'apply', runIds: [RUN] }],
  ]) {
    const before = calls.length;
    const denied = await execute('team', { action, ...args });
    assert.equal(denied.isError, true);
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.equal(tools.get('team').parameters.properties.action.enum.includes(action), false);
    assert.equal(calls.length, before);
    assert.ok(tools.get('math_project').parameters.properties.action.enum.includes(action));
    assert.equal((await execute('math_project', { action, ...args })).isError, false);
    assert.deepEqual(calls.at(-1), [method, args, context]);
  }
});

test('ambiguous scope, caller impersonation and unintended writes fail before dispatch', async t => {
  const { calls, execute } = await fixture(t);
  for (const [name, input] of [
    ['math_project', { action: 'status', projectId: PROJECT, callToken: '' }],
    ['math_research', { action: 'status', runId: RUN, factId: FID }],
    ['math_project', { action: 'status', projectId: PROJECT, workerId: 'worker-1' }],
    ['main_objective', { action: 'list', objectiveId: 'obj-fixture' }],
    ['math_research', { action: 'run', problem: 'Fixture', runId: RUN }],
    ['math_project', { action: 'resume_setup', projectId: PROJECT, startGoal: true }],
    ['main_objective', { action: 'update', objectiveId: 'obj-fixture', title: 'Title', force: true }],
  ]) {
    const reply = await execute(name, input);
    assert.equal(reply.isError, true, `${name} ${JSON.stringify(input)}`);
    assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT', `${name} ${JSON.stringify(input)}`);
  }
  assert.deepEqual(calls, []);
});
