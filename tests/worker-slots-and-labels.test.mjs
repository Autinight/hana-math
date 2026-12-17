import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { defer, fixture, origin } from './helpers/project-service-fixture.mjs';
import { normalizeWorkerLabel, normalizeWorkerLabelsInput, formatWorkerDisplay } from '../packages/hana-math/project-workers.mjs';
import { formatWorkerSessionTitle } from '../packages/hana-math/session-naming.mjs';
import { formatSubgoalReviewSummary } from '../packages/hana-math/subgoal-telemetry.mjs';
import { normalizeToolInput } from '../packages/hana-math/tool-normalizer.mjs';
import { formatToolUiSummary } from '../packages/hana-math/tool-ui-summary.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';

test('project-workers label helpers normalize maps, arrays, clears, and reject invalid inputs', () => {
  assert.equal(normalizeWorkerLabel('  主攻-GPT5.4  '), '主攻-GPT5.4');
  assert.equal(normalizeWorkerLabel('   '), null);
  assert.equal(normalizeWorkerLabel(null), null);
  assert.throws(() => normalizeWorkerLabel('line1\nline2'), { code: 'INVALID_WORKER_LABEL' });
  assert.throws(() => normalizeWorkerLabel('a'.repeat(49)), { code: 'INVALID_WORKER_LABEL' });

  assert.deepEqual(
    normalizeWorkerLabelsInput(['主攻-GPT5.4', '反例-Gemini'], 2),
    { 'worker-1': '主攻-GPT5.4', 'worker-2': '反例-Gemini' },
  );
  assert.deepEqual(
    normalizeWorkerLabelsInput({ 'worker-1': '主攻-GPT5.4', 'worker-2': null }, 2),
    { 'worker-1': '主攻-GPT5.4', 'worker-2': null },
  );
  assert.throws(() => normalizeWorkerLabelsInput({ 'worker-3': 'Out of bounds' }, 2), { code: 'INVALID_WORKER_LABEL' });
  assert.throws(() => normalizeWorkerLabelsInput(['A', 'B', 'C'], 2), { code: 'INVALID_WORKER_LABEL' });

  assert.equal(formatWorkerDisplay({ workerId: 'worker-1', label: '主攻-GPT5.4' }), 'worker-1 (主攻-GPT5.4)');
  assert.equal(formatWorkerDisplay({ workerId: 'worker-2' }), 'worker-2');
});

test('workerLabel surfaces in session titles, Beat telemetry, normalizer, and UI summaries without breaking unlabeled defaults', () => {
  assert.equal(
    formatWorkerSessionTitle({ projectId: 'project-8f3ca12b', workerId: 'worker-1', workerLabel: '主攻-GPT5.4', subgoalId: 'sg-02', displayTitle: '曲率估计' }),
    '[W1 · 主攻-GPT5.4 · #8f3c · sg-02] 曲率估计',
  );
  assert.equal(
    formatWorkerSessionTitle({ projectId: 'project-8f3ca12b', workerId: 'worker-1', subgoalId: 'sg-02', displayTitle: '曲率估计' }),
    '[W1 · #8f3c · sg-02] 曲率估计',
  );

  const summary = formatSubgoalReviewSummary({
    subgoals: [{ subgoalId: 'sg-01', status: 'active', dependsOnFactIds: [], solvedFactIds: [] }],
    workers: [
      { workerId: 'worker-1', label: '主攻-GPT5.4', subgoalId: 'sg-01', assigned: true, running: true, verifiedFactIds: ['1111111111111111'] },
      { workerId: 'worker-2', label: '反例-Gemini', subgoalId: null, assigned: true, running: false, verifiedFactIds: [] },
    ],
    totalVerifiedFacts: 1,
  });
  assert.match(summary, /sg-01\[worker-1\(主攻-GPT5\.4\), \+1 verified\]/);
  assert.match(summary, /Unbound: worker-2\(反例-Gemini\)/);

  const norm = normalizeToolInput('math_legacy_workers', {
    action: 'configure_workers',
    project_id: 'project-1234',
    workers: 3,
    worker_labels: { 'worker-1': '主攻', 'worker-3': '形式化补漏' },
  });
  assert.deepEqual(norm, {
    action: 'configure_workers',
    projectId: 'project-1234',
    workers: 3,
    workerLabels: { 'worker-1': '主攻', 'worker-3': '形式化补漏' },
  });

  assert.equal(
    formatToolUiSummary('math_legacy_workers', { action: 'configure_workers', projectId: 'project-8f3ca12b', workers: 4 }, { workerCount: 4 }, false),
    'math_legacy_workers · 配置 Worker (4 槽位) · #8f3ca12b',
  );
});

test('create accepts workerLabels (array auto-sizing + map), kickoff shows labels, and configure_workers expands slots & renames live', async t => {
  const f = await fixture(t, { multiWorker: true });
  const p = await f.create({
    problem: 'Prove index-4 rigidity.',
    workerLabels: ['主攻-GPT5.4', '反例-Gemini'],
    startGoal: false,
  });

  // Auto-sized to 2 workers from array and stamped labels in status + Main kickoff
  assert.equal(p.status.workers.length, 2);
  assert.equal(p.status.workers[0].label, '主攻-GPT5.4');
  assert.equal(p.status.workers[1].label, '反例-Gemini');

  // Assign worker-1 and verify existing assignment survives live slot expansion
  await f.service.assign({ workerId: 'worker-1', task: 'Prove main lemma' }, p.context);

  // Bound Main cannot expand slots or rename (creator-only)
  await assert.rejects(
    f.service.configureWorkers({ projectId: p.projectId, workers: 3 }, p.context),
    { code: 'PROJECT_OWNER_DENIED' },
  );

  // Creator cannot shrink slots (2 -> 1)
  await assert.rejects(
    f.service.configureWorkers({ projectId: p.projectId, workers: 1 }, origin),
    { code: 'PROJECT_INVALID_INPUT' },
  );

  // Creator expands 2 -> 4, renames worker-2, names worker-3 & worker-4
  const configured = await f.service.configureWorkers({
    projectId: p.projectId,
    workers: 4,
    workerLabels: { 'worker-2': '文献检索-Flash', 'worker-3': '形式化补漏', 'worker-4': '边界反例' },
  }, origin);
  assert.equal(configured.previousWorkerCount, 2);
  assert.equal(configured.workerCount, 4);
  assert.deepEqual(configured.addedWorkers, ['worker-3', 'worker-4']);
  assert.deepEqual(configured.workers, [
    { workerId: 'worker-1', label: '主攻-GPT5.4' },
    { workerId: 'worker-2', label: '文献检索-Flash' },
    { workerId: 'worker-3', label: '形式化补漏' },
    { workerId: 'worker-4', label: '边界反例' },
  ]);

  // New worker workspace directories were prepared on disk
  for (const wid of ['worker-3', 'worker-4']) {
    const receipt = JSON.parse(await fs.readFile(
      path.join(f.dataDir, 'context/projects', p.projectId, 'workers', wid, 'project-workspace.json'),
      'utf8',
    ));
    assert.equal(receipt.state, 'ready');
    assert.equal(receipt.workerId, wid);
  }

  // Existing worker-1 assignment is untouched, and Main can immediately assign + start newly added worker-3
  const statusAfter = await f.service.status(p.projectId, p.context);
  assert.equal(statusAfter.workers.length, 4);
  assert.equal(statusAfter.workers[0].assignment.state, 'assigned');
  await f.service.assign({ workerId: 'worker-3', task: 'Verify boundary inequality' }, p.context);

  // Capture workerLabel passed to research.startWorkerRun options
  let capturedOptions = null;
  const origStart = f.research.startWorkerRun;
  f.research.startWorkerRun = async (input, ctx, options) => {
    capturedOptions = options;
    return origStart(input, ctx, options);
  };
  await f.service.start({ projectId: p.projectId, workerId: 'worker-3' }, p.context);
  assert.equal(capturedOptions?.workerLabel, '形式化补漏');

  // Creator can clear a label with null
  const cleared = await f.service.configureWorkers({
    projectId: p.projectId,
    workerLabels: { 'worker-4': null },
  }, origin);
  assert.deepEqual(cleared.workers[3], { workerId: 'worker-4' });

  // Persists across full ProjectService reload
  await f.service.dispose();
  await f.open();
  const reloaded = await f.service.status(p.projectId, origin);
  assert.equal(reloaded.workers.length, 4);
  assert.equal(reloaded.workers[0].label, '主攻-GPT5.4');
  assert.equal(reloaded.workers[1].label, '文献检索-Flash');
  assert.equal(reloaded.workers[2].label, '形式化补漏');
  assert.equal(Object.hasOwn(reloaded.workers[3], 'label'), false);
});

test('seven slots keep identity, pending TASK, private memory and run ownership across a three-worker roster and restart', async t => {
  const f = await fixture(t, { multiWorker: true });
  const { projectId, context, status } = await f.create({ problem: 'Synthetic roster', workers: 7, startGoal: false });
  const ids = status.workers.map(w => w.workerId);
  assert.deepEqual(status.enabledWorkerIds, ids);
  const workerId = 'worker-6', enabledWorkerIds = ['worker-2', 'worker-4', 'worker-7'];
  const workspace = path.join(f.dataDir, 'context/projects', projectId, 'workers', workerId);
  const note = path.join(workspace, 'local_memory', 'note.txt');
  await fs.writeFile(note, 'private progress');
  await f.service.assign({ workerId, task: 'First' }, context);
  const prior = await f.service.start({ projectId, workerId }, context);
  await f.service.configureWorkers({ projectId, enabledWorkerIds }, origin);
  assert.equal((await f.service.status(projectId, context)).workers[5].status.state, 'running');
  assert.equal(f.calls.stops.length, 0);
  Object.assign(f.jobs.get(prior.runId), { state: 'finished', coordinatorActive: false });
  assert.equal((await f.service.status(projectId, context)).workers[5].start.state, 'settled');
  await f.service.configureWorkers({ projectId, enabledWorkerIds: ids }, origin);
  const assign = { workerId, task: 'Pending', idempotencyKey: 'pending' };
  const pending = await f.service.assign(assign, context);
  const configured = await f.service.configureWorkers({ projectId, enabledWorkerIds, workerLabels: { [workerId]: 'Six' } }, origin);
  assert.equal(configured.workerCount, 7);
  assert.deepEqual(configured.enabledWorkerIds, enabledWorkerIds);
  assert.deepEqual(configured.workers.map(w => w.workerId), ids);
  await f.service.dispose(); await f.open();
  const view = await f.service.status(projectId, context);
  assert.deepEqual(view.enabledWorkerIds, enabledWorkerIds);
  assert.deepEqual(view.workers.map(w => w.workerId), ids);
  assert.equal(view.workers[5].label, 'Six');
  assert.deepEqual(view.workers[5].runs, [prior.runId]);
  assert.equal(view.workers[5].runOwnership[prior.runId].kind, 'goal');
  assert.equal(view.workers[5].assignment.sha256, pending.sha256);
  assert.equal((await f.service.assign(assign, context)).idempotentReplay, true);
  // A rejected new key with identical task bytes must not adopt the old assignment on retry.
  for (let i = 0; i < 2; i++) {
    await assert.rejects(f.service.assign({ ...assign, idempotencyKey: 'another' }, context), { code: 'PROJECT_WORKER_DISABLED' });
  }
  await assert.rejects(f.service.assign({ workerId, task: 'Replace' }, context), { code: 'PROJECT_WORKER_DISABLED', enabledWorkerIds });
  await assert.rejects(f.service.start({ projectId, workerId }, context), { code: 'PROJECT_WORKER_DISABLED' });
  await assert.rejects(f.service.assign({ workerId: 'worker-1', task: 'Idle' }, context), { code: 'PROJECT_WORKER_DISABLED' });
  await f.service.goal('start', { projectId, authorized: true }, origin);
  await t.waitFor(() => assert.equal(f.calls.sends.length, 1));
  assert.match(f.calls.sends[0].text, /enabledWorkerIds: worker-2, worker-4, worker-7\./);
  await f.service.assign({ workerId: 'worker-7', task: 'Allowed' }, context);
  await f.service.configureWorkers({ projectId, enabledWorkerIds: [workerId] }, origin);
  await assert.rejects(f.service.start({ projectId }, context), { code: 'PROJECT_WORKER_REQUIRED' });
  const run = await f.service.start({ projectId, workerId }, context);
  assert.deepEqual((await f.service.status(projectId, context)).workers[5].runs, [prior.runId, run.runId]);
  assert.equal(await fs.readFile(path.join(workspace, 'TASK.md'), 'utf8'), 'Pending\n');
  assert.equal(await fs.readFile(note, 'utf8'), 'private progress');
});

test('empty roster pauses dispatch only; omitted roster preserves choices and enables new slots unless explicitly excluded', async t => {
  const f = await fixture(t, { multiWorker: true });
  const { projectId, context } = await f.create({ problem: 'Pause dispatch', startGoal: false });
  const configure = args => f.service.configureWorkers({ projectId, ...args }, origin);
  await assert.rejects(f.service.configureWorkers({ projectId, enabledWorkerIds: [] }, context), { code: 'PROJECT_OWNER_DENIED' });
  for (const enabledWorkerIds of [['worker-2'], ['worker-1', 'worker-1'], ['bad'], 'worker-1', [null]]) {
    await assert.rejects(configure({ enabledWorkerIds }), { code: 'PROJECT_INVALID_INPUT' });
  }
  assert.match((await configure({ enabledWorkerIds: [] })).dispatchHint, /configure_workers/);
  await f.service.dispose(); await f.open();
  const view = await f.service.status(projectId, context);
  assert.deepEqual(view.enabledWorkerIds, []);
  assert.match(view.dispatchHint, /re-enable/i);
  await f.service.goal('start', { projectId, authorized: true }, origin);
  await t.waitFor(() => assert.equal(f.calls.sends.length, 1));
  assert.match(f.calls.sends[0].text, /dispatch paused.*configure_workers/i);
  await assert.rejects(f.service.assign({ task: 'New' }, context), { code: 'PROJECT_WORKER_DISABLED', enabledWorkerIds: [] });
  await assert.rejects(f.service.start({ projectId }, context), { code: 'PROJECT_WORKER_DISABLED' });
  assert.deepEqual((await configure({ workerLabels: ['Renamed'] })).enabledWorkerIds, []);
  assert.deepEqual((await configure({ workers: 3 })).enabledWorkerIds, ['worker-2', 'worker-3']);
  assert.deepEqual((await configure({ workers: 5, enabledWorkerIds: ['worker-4', 'worker-1'] })).enabledWorkerIds, ['worker-1', 'worker-4']);
  await assert.rejects(configure({ workers: 4, enabledWorkerIds: [] }), { code: 'PROJECT_INVALID_INPUT' });
  assert.equal(f.calls.starts.length, 0);
});

for (const accepted of [false, true]) test(`disable during start ${accepted ? 'after' : 'before'} admission does not stop or lose the assignment`, async t => {
  const entered = defer(), release = defer();
  const f = await fixture(t, { onAdmission: entered.resolve, ...(accepted ? { startGate: release } : { admissionGate: release }) });
  const { projectId, context } = await f.create();
  const assigned = await f.service.assign({ task: 'Queued work' }, context);
  const start = () => f.service.start({ projectId, idempotencyKey: 'launch' }, context);
  const launching = start();
  await entered.promise;
  try { await f.service.configureWorkers({ projectId, enabledWorkerIds: [] }, origin); }
  finally { release.resolve(); }
  if (!accepted) {
    await assert.rejects(launching, { code: 'PROJECT_WORKER_DISABLED' });
    assert.equal(f.jobs.size, 0);
    const view = await f.service.status(projectId, context);
    assert.equal(view.worker.start.state, 'idle');
    assert.equal(view.worker.assignment.sha256, assigned.sha256);
    await f.service.configureWorkers({ projectId, enabledWorkerIds: ['worker-1'] }, origin);
    assert.equal((await start()).state, 'running');
    return;
  }
  const run = await launching;
  assert.equal(run.state, 'running');
  assert.equal((await start()).idempotentReplay, true);
  assert.equal(f.calls.starts.length, 1);
  assert.equal(f.calls.stops.length, 0);
  const { runId, workerId } = run;
  assert.equal((await f.service.verificationReads({ projectId, runId, submissionId: 'submission-fixture' }, origin)).workerId, workerId);
  assert.equal((await f.service.recheck({ projectId, workerId, runId }, origin)).workerId, workerId);
  const stopped = await f.service.stop({ projectId, workerId }, context);
  assert.equal(stopped.worker.start.state, 'settled');
  assert.deepEqual(f.calls.stops.map(s => s.runId), [runId]);
});

test('math_legacy_workers routes configure_workers and math_project_main rejects configure_workers', async () => {
  const tools = new Map();
  const calls = [];
  const noop = async () => ({});
  const researchStub = { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop };
  const projects = {
    create: noop, list: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop,
    handles: async () => false, goal: noop, mainGoal: noop,
    async configureWorkers(args) { calls.push(args); return { projectId: args.projectId, workerCount: args.workers ?? 2 }; },
  };
  const reg = await registerMathResearch({
    dataDir: '/tmp',
    tools: { async register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } },
  }, researchStub, projects);
  try {
    const res = await tools.get('math_legacy_workers').execute({
      action: 'configure_workers',
      projectId: 'project-01',
      workers: 3,
      workerLabels: ['主攻', '反例', '补漏'],
      context: origin,
    });
    assert.equal(res.isError, false);
    assert.deepEqual(calls, [{ projectId: 'project-01', workers: 3, workerLabels: ['主攻', '反例', '补漏'] }]);

    const project = tools.get('math_legacy_workers'), main = tools.get('math_project_main');
    assert.equal(project.parameters.properties.enabledWorkerIds.maxItems, 7);
    assert.equal(main.parameters.properties.enabledWorkerIds, undefined);
    const configure = args => project.execute({ action: 'configure_workers', projectId: 'project-01', context: origin, ...args });
    assert.equal(project.parameters.properties.workers.minimum, 1);
    assert.equal(project.parameters.properties.workers.maximum, 7);
    for (const workers of [0, 8, 1.5, -1, 'bad', null, true, { worker1: 2 }])
      assert.equal((await configure({ workers })).isError, true);
    assert.equal((await configure({ enabledWorkerIds: [] })).isError, false);
    assert.deepEqual(calls.at(-1), { projectId: 'project-01', enabledWorkerIds: [] });
    assert.equal((await configure({ workers: 3, enabled_worker_ids: ['W2'] })).isError, false);
    assert.deepEqual(calls.at(-1), { projectId: 'project-01', workers: 3, enabledWorkerIds: ['worker-2'] });
    for (const enabledWorkerIds of [['worker-3'], ['worker-1', 'worker-1'], 1, ['unknown']]) {
      assert.equal((await configure({ workers: 2, enabledWorkerIds })).details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    }
    for (const enabledWorkerIds of [[], ['worker-1']]) {
      const wronglyScoped = await tools.get('math_project').execute({ action: 'create', problem: 'No roster on create', enabledWorkerIds, context: origin });
      assert.equal(wronglyScoped.details.error?.code, 'RESEARCH_TOOL_INVALID_INPUT');
    }
    assert.equal(calls.length, 3);
    for (const enabledWorkerIds of [[], ['worker-2']]) {
      projects.start = async () => { throw Object.assign(new Error('private failure'), { code: 'PROJECT_WORKER_DISABLED', enabledWorkerIds }); };
      const denied = await main.execute({ action: 'start', projectId: 'project-01', workerId: 'worker-1', context: origin });
      assert.equal(denied.details.error.category, 'recoverable_state');
      assert.deepEqual(denied.details.error.details.enabledWorkerIds, enabledWorkerIds);
      assert.match(denied.details.error.message, enabledWorkerIds.length ? /worker-2/ : /configure_workers/);
      assert.doesNotMatch(denied.content[0].text, /private failure/);
    }

    const mainDenied = await tools.get('math_project_main').execute({
      action: 'configure_workers',
      projectId: 'project-01',
      workers: 3,
      context: origin,
    });
    assert.equal(mainDenied.isError, true);
    assert.equal(mainDenied.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
  } finally {
    await reg.dispose();
  }
});
