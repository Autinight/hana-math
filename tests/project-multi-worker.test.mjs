// Multi-worker software fixtures. No real model, network or private data.
import test from 'node:test';
import { fixtureFactPage } from './fact-page-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture, origin } from './helpers/project-service-fixture.mjs';
import { fixtureFactDigestBatch } from './helpers/project-fact-digest-fixture.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createProjectStore } from '../packages/hana-math/project/store.mjs';
const multiWorkerFixture = (t, behavior = {}) => fixture(t, { ...behavior, multiWorker: true });

const projectFile = (f, id) => path.join(f.dataDir, 'research/projects', id, 'project.json');
const readMeta = async (f, id) => JSON.parse(await fs.readFile(projectFile(f, id)));
async function loadStore(f) {
  const store = createProjectStore({ dataDir: f.dataDir, store: createContextStore(f.dataDir), lineages: { async reconcile() {} } });
  await store.loadAll();
  return store;
}
async function projectView(f, projectId) {
  const store = await loadStore(f);
  const project = store.get(projectId);
  await store.ensureProjectDetails(project);
  return store.view(project);
}

async function createTwo(t) {
  const f = await multiWorkerFixture(t, { recoveryIdle: true });
  const pool = createPrivatePool(f.sdk), researchers = ['Iris', 'Rowan'];
  for (const romanName of researchers) {
    await pool.saveProfile({ expectedRevision: 0, changes: { romanName, displayName: 'Same', cost: 1,
      model: { provider: 'fixture-provider', id: 'fixture-model' } } }, { actor: 'operator', guard() {} });
  }
  const { projectId, context } = await f.create({ problem: 'Two researchers', startGoal: false });
  await f.service.privateProjectSettings('authorize', { projectId, researchers, capacity: 2, expectedRevision: 0 }, () => {});
  await f.service.goal('start', { projectId, authorized: true }, origin);
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Bounds', statement: 'Check A.' }, context);
  const listsBefore = f.calls.lists.length;
  const result = await f.service.invokeObjective('team', { action: 'assign', objectiveId, researchers }, context);
  assert.deepEqual(result.researchers.map(r => [r.researcher, r.state]), [['Iris', 'started'], ['Rowan', 'started']]);
  assert.ok(f.calls.lists.slice(listsBefore).every(req => req.agentId));
  return { f, projectId, context, runs: result.researchers.map(r => r.runId) };
}

test('store ignores non-Objective projects even for proof evidence and isolates damaged current records', async t => {
  const f = await multiWorkerFixture(t);
  const { projectId } = await f.create();
  const original = await readMeta(f, projectId);
  assert.equal(original.schemaVersion, 2);
  assert.equal(original.collaboration, 'objective');
  assert.deepEqual(original.researchers, []);
  const ignored = { 'project-old': { schemaVersion: 1 }, 'project-other': { collaboration: 'other' }, 'project-child': { parentProjectId: projectId } };
  const records = { ...ignored, 'project-bad': { researchers: [{}] } };
  for (const [id, fields] of Object.entries(records)) {
    await fs.mkdir(path.dirname(projectFile(f, id)));
    await fs.writeFile(projectFile(f, id), JSON.stringify({ ...original, projectId: id, ...fields }));
  }
  const store = await loadStore(f);
  for (const id of Object.keys(ignored)) {
    assert.throws(() => store.get(id), { code: 'PROJECT_NOT_FOUND' });
    assert.deepEqual(await store.resolveProofProjectState(id), { exists: false });
    assert.deepEqual(await readMeta(f, id), { ...original, projectId: id, ...ignored[id] });
  }
  assert.throws(() => store.get('project-bad'), { code: 'PROJECT_RECORD_INVALID' });
  assert.equal(store.get(projectId).meta.state, 'ready');
  assert.equal((await store.resolveProofProjectState(projectId)).exists, true);
});

test('verification reads use the second researcher’s persisted run owner after reload and refuse unknown runs', async t => {
  const { f, projectId, runs } = await createTwo(t);
  const expected = f.jobs.get(runs[1]).workerId;
  await f.service.dispose(); await f.open();
  const args = { projectId, submissionId: 'submission-1', runId: runs[1] };
  await f.service.verificationReads(args, origin);
  assert.deepEqual(f.calls.readAudits, [{ ...args, workerId: expected }]);
  await assert.rejects(f.service.verificationReads({ ...args, runId: 'run-unknown' }, origin), { code: 'PROJECT_WORKER_MISMATCH' });
  assert.equal(f.calls.readAudits.length, 1);
});

for (const unsettled of [false, true]) test(`goal stop aggregates both researchers with cleanupPending=${unsettled}`, async t => {
  const { f, projectId, runs } = await createTwo(t);
  if (unsettled) {
    const stop = f.research.stopProjectWorker;
    f.research.stopProjectWorker = async (id, runId, options) => {
      if (runId !== runs[1] || options.force) return stop(id, runId, options);
      f.calls.stops.push({ projectId: id, runId, options });
      return structuredClone(f.jobs.get(runId));
    };
  }
  const stopped = await f.service.goal('stop', { projectId }, origin);
  assert.equal(stopped.workerStop.state, 'requested'); assert.equal(stopped.workerStop.cleanupPending, unsettled);
  assert.deepEqual(f.calls.stops.map(s => s.runId).sort(), [...runs].sort());
  assert.equal(f.jobs.get(runs[0]).state, 'stopped');
  assert.equal(f.jobs.get(runs[1]).state, unsettled ? 'running' : 'stopped');
  assert.equal((await f.service.status(projectId, origin)).remaining, unsettled ? 1 : 2);
});

// Operator finalize (docs/design/finalize.md). Software graph: B depends on A; C is independent.
const FA = 'a'.repeat(16), FB = 'b'.repeat(16), FC = 'c'.repeat(16);
function graphCore({ drift = 0, missing = new Set() } = {}) {
  const state = { drift, lists: 0 };
  const coreCall = async (binding, operation, args) => {
    if (operation === 'fact_list_page') {
      state.lists++;
      if (state.drift > 0) { state.drift--; throw Object.assign(new Error('opaque drift'), { code: 'PROJECT_CORE_FAILED', coreError: { code: 'fact_page_changed', message: 'opaque' } }); }
      return { facts: [{ fact_id: FA, predecessors: [] }, { fact_id: FB, predecessors: [FA] }, { fact_id: FC, predecessors: [] }] };
    }
    if (operation === 'fact_digest_batch') return fixtureFactDigestBatch(args, id => missing.has(id) ? undefined : `opaque canonical ${id}`);
    if (operation === 'fact_get') {
      if (missing.has(args.fact_id)) throw Object.assign(new Error('opaque missing'), { code: 'PROJECT_CORE_FAILED', coreError: { code: 'not_found', message: 'opaque' } });
      return { fact_id: args.fact_id, markdown: `opaque canonical ${args.fact_id}`, predecessors: args.fact_id === FB ? [FA] : [] };
    }
    return { opaque: operation };
  };
  return { state, coreCall };
}
const targetFile = (f, id, paper = 'main') => path.join(f.dataDir, 'research/projects', id, 'targets', `${paper}.json`);

test('finalize without factIds suggests terminal facts and writes nothing', async t => {
  const g = graphCore(), f = await multiWorkerFixture(t, { coreCall: g.coreCall }), p = await f.create();
  const reply = await f.service.finalize({ projectId: p.projectId }, origin);
  assert.deepEqual(reply, { projectId: p.projectId, paperId: 'main', suggested: [FB, FC] });
  await assert.rejects(fs.stat(path.join(f.dataDir, 'research/projects', p.projectId, 'targets')), { code: 'ENOENT' });
});

test('finalize suggestion restarts once on fact_page_changed, then propagates', async t => {
  const once = graphCore({ drift: 1 }), f = await multiWorkerFixture(t, { coreCall: once.coreCall }), p = await f.create();
  assert.deepEqual((await f.service.finalize({ projectId: p.projectId }, origin)).suggested, [FB, FC]);
  assert.equal(once.state.lists, 2);
  once.state.drift = 2; once.state.lists = 0;
  await assert.rejects(f.service.finalize({ projectId: p.projectId }, origin));
  assert.equal(once.state.lists, 2);
});

test('creator finalize writes a deduplicated record with sha256 digests; main is denied', async t => {
  const g = graphCore(), f = await multiWorkerFixture(t, { coreCall: g.coreCall }), p = await f.create();
  await assert.rejects(f.service.finalize({ projectId: p.projectId, factIds: [FB] }, p.context), { code: 'PROJECT_FINALIZE_DENIED' });
  await assert.rejects(fs.stat(targetFile(f, p.projectId)), { code: 'ENOENT' });
  const record = await f.service.finalize({ projectId: p.projectId, factIds: [FB, FC, FB] }, origin);
  assert.deepEqual(record.factIds, [FB, FC]); assert.equal(record.paperId, 'main');
  const { createHash } = await import('node:crypto');
  assert.equal(record.finalizedBy, 'operator:session-' + createHash('sha256').update(origin.sessionPath).digest('hex').slice(0, 24));
  for (const id of [FB, FC]) assert.equal(record.factDigests[id], createHash('sha256').update(`opaque canonical ${id}`).digest('hex'));
  assert.deepEqual(JSON.parse(await fs.readFile(targetFile(f, p.projectId))), record);
  const view = await projectView(f, p.projectId);
  assert.equal(view.targets.length, 1); assert.deepEqual(view.targets[0].factIds, [FB, FC]); assert.equal(view.targets[0].valid, true);
});

test('finalize rejects the whole call when any fact is missing and writes nothing', async t => {
  const g = graphCore({ missing: new Set([FC]) }), f = await multiWorkerFixture(t, { coreCall: g.coreCall }), p = await f.create();
  await assert.rejects(f.service.finalize({ projectId: p.projectId, factIds: [FB, FC] }, origin));
  await assert.rejects(fs.stat(targetFile(f, p.projectId)), { code: 'ENOENT' });
  assert.deepEqual((await projectView(f, p.projectId)).targets, []);
});

test('finalize validates paperId and factIds, overwrites per paper, and survives reload', async t => {
  const g = graphCore(), f = await multiWorkerFixture(t, { coreCall: g.coreCall }), p = await f.create();
  for (const bad of [{ paperId: '' }, { paperId: 'A' }, { paperId: '../x' }, { paperId: 'a/b' }, { factIds: [] }, { factIds: ['xyz'] }, { factIds: 'a' }, { other: 1 }]) {
    await assert.rejects(f.service.finalize({ projectId: p.projectId, ...bad }, origin), { code: 'PROJECT_INVALID_INPUT' });
  }
  await f.service.finalize({ projectId: p.projectId, factIds: [FB] }, origin);
  await f.service.finalize({ projectId: p.projectId, factIds: [FC] }, origin);
  await f.service.finalize({ projectId: p.projectId, paperId: 'note-1', factIds: [FA] }, origin);
  const file = targetFile(f, p.projectId);
  const record = JSON.parse(await fs.readFile(file));
  assert.deepEqual(record.factIds, [FC]);
  const legacy = JSON.stringify({ ...record, finalizedBy: 'creator' });
  await fs.writeFile(file, legacy);
  await f.service.dispose(); await f.open();
  assert.equal(await fs.readFile(file, 'utf8'), legacy);
  const targets = (await projectView(f, p.projectId)).targets;
  assert.deepEqual(targets.map(r => [r.paperId, r.factIds, r.valid]), [['main', [FC], true], ['note-1', [FA], true]]);
});

test('a damaged target record is reported invalid without breaking project load', async t => {
  const g = graphCore(), f = await multiWorkerFixture(t, { coreCall: g.coreCall }), p = await f.create();
  await f.service.finalize({ projectId: p.projectId, factIds: [FB] }, origin);
  await fs.writeFile(targetFile(f, p.projectId), '{"schemaVersion":1}\n');
  await f.service.dispose(); await f.open();
  const view = await projectView(f, p.projectId);
  assert.equal(view.state, 'ready'); assert.deepEqual(view.targets, [{ paperId: 'main', valid: false, error: 'PROJECT_TARGET_RECORD_INVALID' }]);
});

test('background report reads canonical facts through the actual project FIFO without a retained caller token', async t => {
  const requests = [];
  const summaryWriter = {
    async start(input) {
      requests.push(input); input.assertActive();
      return { done: Promise.resolve({ state: 'completed', modelStopReason: 'stop', finalText: '# Report\n\nAn opaque complete result.\n', cleanupPending: false }),
        stop: async () => ({ state: 'stopped', cleanupPending: false }) };
    },
    async dispose() { return { cleanupPending: false, errors: [] }; },
  };

  const f = await multiWorkerFixture(t, { summaryWriter }), p = await f.create();
  const queued = await f.service.summary({ projectId: p.projectId }, origin);
  assert.equal(queued.state, 'queued'); assert.equal(requests.length, 0);
  const reportSchedule = [...f.schedules.values()].find(row => row.handlerKey === 'math-project-report');
  assert.ok(reportSchedule); assert.notEqual(reportSchedule.handlerKey, 'math-project-setup');
  await f.handlers.get(reportSchedule.handlerKey).run({ kind: 'schedule', scheduleId: reportSchedule.scheduleId, input: reportSchedule.payload });
  const status = await f.service.summaryStatus({ projectId: p.projectId, reportId: queued.reportId }, origin);
  assert.equal(status.state, 'completed', JSON.stringify(status)); assert.equal(status.cleanupPending, false); assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0].prompt, /opaque-origin-token/);
  assert.ok(f.calls.core.some(row => row.operation === 'fact_get'));
  assert.ok(f.calls.core.filter(row => row.operation === 'fact_list_page').length >= 3);
  await assert.rejects(f.service.summaryStatus({ projectId: p.projectId, reportId: queued.reportId }, p.context), { code: 'PROJECT_SUMMARY_DENIED' });
});

test('publication rechecks through the actual FIFO retry one fact addition but refuse continued drift', async t => {
  for (const continuous of [false, true]) await t.test(continuous ? 'continued drift' : 'one addition', async t => {
    const initial = [{ fact_id: FA, predecessors: [], markdown: '## statement\nOpaque captured result.\n## proof\nOpaque proof.\n' }];
    let facts = [...initial], writing = false, added = 0;
    const summaryWriter = {
      async start() { writing = true; return {
        done: Promise.resolve({ state: 'completed', modelStopReason: 'stop', finalText: '# Report\n\nAn opaque captured result.\n', cleanupPending: false }),
        stop: async () => ({ state: 'stopped', cleanupPending: false }),
      }; }, async dispose() { return { cleanupPending: false, errors: [] }; },
    };
    const coreCall = async (binding, operation, args) => {
      if (operation === 'fact_list_page') return fixtureFactPage(facts, args, binding.projectId);
      assert.equal(operation, 'fact_get');
      const row = facts.find(fact => fact.fact_id === args.fact_id); assert.ok(row);
      if (writing && (continuous || added === 0)) {
        added++;
        facts = [...facts, { fact_id: added.toString(16).padStart(16, '0'), predecessors: [], markdown: '## statement\nOpaque new result.\n' }];
      }
      return structuredClone(row);
    };
    const f = await multiWorkerFixture(t, { summaryWriter, coreCall }), p = await f.create();
    const q = await f.service.summary({ projectId: p.projectId }, origin);
    const scheduled = [...f.schedules.values()].find(row => row.handlerKey === 'math-project-report');
    await f.handlers.get(scheduled.handlerKey).run({ kind: 'schedule', scheduleId: scheduled.scheduleId, input: scheduled.payload });
    const status = await f.service.summaryStatus({ projectId: p.projectId, reportId: q.reportId }, origin);
    assert.equal(status.state, continuous ? 'failed' : 'completed', JSON.stringify(status));
    assert.equal(status.cleanupPending, false);
    const root = path.join(f.dataDir, 'research/projects', p.projectId);
    assert.match(await fs.readFile(path.join(root, 'reports', q.reportId, 'report.md'), 'utf8'), /opaque captured result/);
    if (continuous) {
      assert.equal(status.error, 'PROJECT_SUMMARY_GRAPH_CHANGED');
      assert.equal(f.calls.core.filter(row => row.operation === 'fact_list_page').length, 6);
      await assert.rejects(fs.readFile(path.join(root, 'report/report.md')), { code: 'ENOENT' });
    } else {
      assert.equal(status.snapshotAdvancedDuringWriting, true); assert.equal(added, 1);
      const published = await fs.readFile(path.join(root, 'report/report.md'), 'utf8');
      assert.equal(published, '# Report\n\nAn opaque captured result.\n');
    }
  });
});

test('dispose reports pending cleanup when an Objective stop still has an unsettled run', async t => {
  const { f, projectId, runs } = await createTwo(t);
  const stop = f.research.stopProjectWorker;
  f.research.stopProjectWorker = async (id, runId, options) => {
    if (runId !== runs[1]) return stop(id, runId, options);
    f.calls.stops.push({ projectId: id, runId, options });
    return structuredClone(f.jobs.get(runId));
  };
  await f.service.goal('stop', { projectId }, origin);
  f.calls.stops.length = 0;
  const disposed = await f.service.dispose();
  assert.equal(disposed.cleanupPending, true);
  assert.ok(f.calls.stops.some(s => s.runId === runs[1] && s.options.force));
});
