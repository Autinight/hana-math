import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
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

  const norm = normalizeToolInput('math_project', {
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
    formatToolUiSummary('math_project', { action: 'configure_workers', projectId: 'project-8f3ca12b', workers: 4 }, { workerCount: 4 }, false),
    'math_project · 配置 Worker (4 槽位) · #8f3ca12b',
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

test('math_project tool routes configure_workers and math_project_main rejects configure_workers', async () => {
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
    const res = await tools.get('math_project').execute({
      action: 'configure_workers',
      projectId: 'project-01',
      workers: 3,
      workerLabels: ['主攻', '反例', '补漏'],
      context: origin,
    });
    assert.equal(res.isError, false);
    assert.deepEqual(calls, [{ projectId: 'project-01', workers: 3, workerLabels: ['主攻', '反例', '补漏'] }]);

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
