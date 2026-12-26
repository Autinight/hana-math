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

test('flat tools describe the operations they publish and omit unlisted actions', async t => {
  const { tools } = await fixture(t);
  for (const name of ['math_research', 'math_project', 'team', 'main_objective', 'math_goal']) {
    const { parameters } = tools.get(name);
    assert.equal(parameters.additionalProperties, false, name);
    assert.equal(Object.hasOwn(parameters, 'oneOf'), false, name);
    const action = parameters.properties.action;
    const described = [...action.description.matchAll(/^([a-z_]+) — .+/gm)].map(match => match[1]);
    assert.deepEqual(described, action.enum, name);
  }
});

test('reads discard unrelated payload but forward selected scope and Host context unchanged', async t => {
  const { calls, execute } = await fixture(t);
  for (const [name, input, expected] of [
    ['math_research', { action: 'status', runId: RUN, problem: 'Example problem', workerTask: 'Example task', factId: '' }, ['research.status', RUN]],
    ['math_project', { action: 'status', projectId: PROJECT, problem: 'Example problem', researcher: null, answers: {} }, ['project.status', PROJECT]],
    ['main_objective', { action: 'list', cursor: 'next', title: '' }, ['project.invokeObjective', 'objective', { action: 'list', cursor: 'next' }]],
  ]) {
    const snapshot = structuredClone(input);
    assert.equal((await execute(name, input)).isError, false, name);
    assert.deepEqual(calls.at(-1), [...expected, context]);
    assert.strictEqual(calls.at(-1).at(-1), context);
    assert.deepEqual(input, snapshot);
  }
});

test('writes discard only neutral extras and preserve fields used by the action', async t => {
  const { calls, execute } = await fixture(t);
  for (const [name, input, expected] of [
    ['math_research', { action: 'run', problem: 'Fixture', runId: '', limit: null }, ['research.run', { problem: 'Fixture' }]],
    ['math_project', { action: 'create', problem: 'Fixture', startGoal: false, force: false, answers: {}, runIds: [] }, ['project.create', { problem: 'Fixture', startGoal: false }]],
    ['main_objective', { action: 'update', objectiveId: 'obj-fixture', title: 'New title', cursor: '' }, ['project.invokeObjective', 'objective', { action: 'update', objectiveId: 'obj-fixture', title: 'New title' }]],
    ['math_project', { action: 'reconcile_runs', projectId: PROJECT, mode: 'apply', runIds: [RUN], operatorProfile: '' }, ['project.reconcileRuns', { projectId: PROJECT, mode: 'apply', runIds: [RUN] }]],
  ]) {
    assert.equal((await execute(name, input)).isError, false, name);
    assert.deepEqual(calls.at(-1), [...expected, context]);
  }
});

test('flat action fields: math_goal strips only declared placeholders, never unknown controls', async t => {
  const { calls, execute } = await fixture(t);
  for (const input of [
    { action: 'status', workerId: null }, { action: 'status', generation: 1 },
    { action: 'start', force: false }, { action: 'start', authorized: false },
    { action: 'status', restartAuthorization: null }, { action: 'resume', restart_authorization: null },
    ...[{ newMain: true }, { authorized: true }, { restartAuthorization: { resume: 'none' } }, { goalId: 'goal-fixture' }]
      .map(extra => ({ action: 'pause', ...extra })),
  ]) {
    const denied = await execute('math_goal', { projectId: PROJECT, ...input });
    assert.equal(denied.isError, true, JSON.stringify(input));
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  }
  assert.deepEqual(calls, []);
  for (const [input, expected] of [
    [{ action: 'status', projectId: PROJECT, newMain: false, force: false }, { projectId: PROJECT }],
    [{ action: 'start', project_id: PROJECT, authorized: true, newMain: null, force: false }, { projectId: PROJECT, authorized: true }],
    [{ action: 'resume', projectId: PROJECT, new_main: true, authorized: false, force: false }, { projectId: PROJECT, newMain: true }],
  ]) {
    const snapshot = structuredClone(input);
    assert.equal((await execute('math_goal', input)).isError, false, input.action);
    assert.deepEqual(calls.at(-1), ['project.goal', input.action, expected, context]);
    assert.strictEqual(calls.at(-1).at(-1), context);
    assert.deepEqual(input, snapshot);
  }
});

test('Main rejects complete recovery requests without suggesting them; math_project retains the external route', async t => {
  const { tools, calls, execute } = await fixture(t);
  for (const [action, method, args] of [
    ['recheck', 'project.recheck', { projectId: PROJECT, researcher: 'Iris', runId: RUN }],
    ['reconcile_runs', 'project.reconcileRuns', { projectId: PROJECT, mode: 'inspect' }],
    ['reconcile_runs', 'project.reconcileRuns', { projectId: PROJECT, mode: 'apply', runIds: [RUN] }],
  ]) {
    const before = calls.length;
    const denied = await execute('team', { action, ...args });
    assert.equal(denied.isError, true);
    assert.equal(denied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    assert.equal(tools.get('team').parameters.properties.action.enum.includes(action), false);
    assert.doesNotMatch(JSON.stringify(denied.details.error), /recheck|reconcile_runs|runIds?|"mode"/);
    assert.equal(calls.length, before);
    assert.ok(tools.get('math_project').parameters.properties.action.enum.includes(action));
    assert.equal((await execute('math_project', { action, ...args })).isError, false);
    assert.deepEqual(calls.at(-1), [method, args, context]);
  }
});

test('unknown keys, missing requirements, and explicit scope or write conflicts fail before dispatch', async t => {
  const { calls, execute } = await fixture(t);
  for (const [name, input] of [
    ['math_research', { action: 'status', runId: RUN, workerId: null }],
    ['math_project', { action: 'status', projectId: PROJECT, callToken: '' }],
    ...['runId', 'runIds', 'mode', 'run_id', 'run_ids'].map(field => ['team', { action: 'status', [field]: null }]),
    ['main_objective', { action: 'list', parentSubgoalId: null }],
    ['math_research', { action: 'status', problem: 'Not a runId' }],
    ['math_project', { action: 'start', runId: null }],
    ['math_project', { action: 'status', problem: 'Example problem' }],
    ['main_objective', { action: 'get', title: 'Not an objectiveId' }],
    ['math_research', { action: 'status', runId: RUN, factId: FID }],
    ['math_project', { action: 'status', projectId: PROJECT, workerId: 'worker-1' }],
    ['math_project', { action: 'status', workerId: 'worker-1' }],
    ['math_project', { action: 'operator_read', answers: { name: 'Not a read argument' } }],
    ['main_objective', { action: 'list', objectiveId: 'obj-fixture' }],
    ['math_research', { action: 'run', problem: 'Fixture', runId: RUN }],
    ...[
      { force: true }, { startGoal: false }, { startGoal: true }, { mode: 'apply' }, { maxRounds: 0 }, { workerPolicy: {} },
      { operatorProfile: 'Fixture profile' }, { answers: { name: null } }, { runIds: [RUN] },
      { submissionId: 'submission-fixture' }, { reportId: 'report-fixture' }, { paperId: 'paper-fixture' },
      { referenceProjects: [{ projectId: 'project-reference' }] }, { referenceProjectIds: ['project-reference'] },
    ].map(extra => ['math_project', { action: 'resume_setup', projectId: PROJECT, ...extra }]),
    ['main_objective', { action: 'update', objectiveId: 'obj-fixture', title: 'Title', force: true }],
  ]) {
    const reply = await execute(name, input);
    assert.equal(reply.isError, true, `${name} ${JSON.stringify(input)}`);
    assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT', `${name} ${JSON.stringify(input)}`);
  }
  assert.deepEqual(calls, []);
});
