import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createPrivatePool, POOL_ROOT } from '../packages/hana-math/private-pool.mjs';
import { createMainResults } from '../packages/hana-math/main-events.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createPrivateDispatch } from '../packages/hana-math/project/private-dispatch.mjs';
import { objectiveInput } from '../packages/hana-math/objective-tools.mjs';
import { createRunMonitor } from '../packages/hana-math/research/run-monitor.mjs';
import { createResearchRunStore } from '../packages/hana-math/research/run-store.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';
import { fixture, defer, origin } from './helpers/project-service-fixture.mjs';

const directorAccess = { withStaffingDirector(ctx, run) {
  assert.equal(ctx.sessionPath, origin.sessionPath);
  return run({ agentId: 'director', revision: 1 }, async () => true);
} };
const operator = { actor: 'operator', guard() {} };
const task = 'Check $P(x)$ for all $x$ such that $x\\ne 0$.\n  末句　\n';
const model = { provider: 'fixture-provider', id: 'fixture-model' };
async function setup(t, behavior = {}, capacity = 4) {
  const f = await fixture(t, { recoveryIdle: true, directorAccess, ...behavior });
  const pool = createPrivatePool(f.sdk);
  const profiles = {};
  for (const [romanName, cost] of Object.entries({ Talent: 3, Iris: 1, Rowan: 1, Sage: 1 })) {
    profiles[romanName] = await pool.saveProfile({ expectedRevision: 0,
      changes: { romanName, displayName: '不公开', model, cost } }, operator);
  }
  const { projectId, context, status: created } = await f.create({ problem: 'Research $P$.', startGoal: true, researchers: Object.keys(profiles), capacity });
  assert.equal(created.startup.state, 'accepted', JSON.stringify(created));
  assert.ok(context, JSON.stringify(created));
  const messages = [];
  f.research.deliverObjective = async (pid, runId, text) => {
    assert.equal(pid, projectId);
    messages.push({ runId, text });
    return true;
  };
  if (behavior.graceful) {
    // Objective jobs have no round policy. Simulate a delivered stop with work still draining.
    const stop = f.research.stopProjectWorker;
    f.research.stopProjectWorker = async (projectId, runId, options) => {
      if (options.force) return stop(projectId, runId, options);
      f.calls.stops.push({ projectId, runId, options });
      const job = f.jobs.get(runId);
      job.stopRequested = true;
      return structuredClone(job);
    };
  }
  const objective = args => f.service.invokeObjective('objective', args, context);
  const { objectiveId } = await objective({ action: 'create', title: 'Bounds', statement: task });
  const team = args => f.service.invokeObjective('team', args, context);
  const assign = (researchers, extra = {}) => team({ action: 'assign', objectiveId, researchers, ...extra });
  const withdraw = researcher => team({ action: 'withdraw', researcher });
  const status = () => team({ action: 'status' });
  const member = async name => (await status()).researchers.find(r => r.romanName === name);
  const read = async name => JSON.parse(await fs.readFile(path.join(f.dataDir, name)));
  const meta = () => read('research/projects/' + projectId + '/project.json');
  const ledger = () => read(POOL_ROOT + '/index.json');
  const file = name => path.join(f.dataDir, 'context/projects', projectId, 'workers', profiles[name].profileId, 'TASK.md');
  const leases = async () => Object.values((await ledger()).reservations);
  const requestFile = lease => path.join(f.dataDir, POOL_ROOT, 'requests', projectId, lease.id + '.json');
  return { f, pool, profiles, projectId, context, objective, objectiveId, team, assign, withdraw, status, member,
    messages, meta, ledger, leases, requestFile, file };
}

test('D11–14 a concurrent Objective assignment starts once and exposes only its public receipt', async t => {
  const h = await setup(t);
  const { f, projectId, context, profiles, status, assign, objectiveId } = h;
  const input = { action: 'assign', objectiveId, researchers: ['Iris'] };
  await assert.rejects(f.service.invokeObjective('team', input, origin), { code: 'PROJECT_MAIN_DENIED' });
  for (const extra of [{ model }, { thinkingLevel: 'low' }, { workerId: 'worker-1' }, { decision: 'previous' }]) {
    assert.throws(() => objectiveInput('team', { ...input, ...extra }));
  }
  const results = await Promise.allSettled([assign(['Iris']), assign(['Iris'])]);
  assert.equal(f.calls.starts.length, 1, JSON.stringify(results));
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'POOL_UNAVAILABLE');
  const [lease] = await h.leases();
  assert.deepEqual(results.find(r => r.status === 'fulfilled').value, { objectiveId, capacity: 4, remaining: 3,
    researchers: [{ researcher: 'Iris', state: 'started', runId: lease.attempt }] });
  assert.equal(await fs.readFile(h.file('Iris'), 'utf8'), task);
  assert.equal(JSON.parse(await fs.readFile(h.requestFile(lease))).assignment, task);
  await assert.rejects(f.service.stop({ projectId }, context), { code: 'PROJECT_OWNER_DENIED' });
  const ledger = await h.ledger(), meta = await h.meta();
  assert.equal(lease.person, profiles.Iris.profileId);
  assert.equal(lease.attempt, meta.researchers[0].lastRun);
  assert.equal(lease.sha256, meta.researchers[0].assignment.sha256);
  const withdrawn = await h.withdraw('Iris');
  assert.deepEqual(withdrawn, { objectiveId, capacity: 4, remaining: 4,
    researchers: [{ researcher: 'Iris', state: 'settled', runId: lease.attempt }] });
  assert.doesNotMatch(JSON.stringify([await status(), results, withdrawn, await f.service.list(origin)]),
    /不公开|person-|worker-1|fixture-provider|fixture-model|thinkingLevel|enabledWorkerIds|saved-main|"lease"|"decision"/);
  assert.doesNotMatch(JSON.stringify([ledger, meta]), /opaque-main-token/);
  await assign(['Iris']);
  const [next] = await h.leases();
  assert.equal(next.version, 2);
  assert.notEqual(next.attempt, lease.attempt);
  assert.equal(f.calls.starts.length, 2);
});

test('A06 dispatch checks the selected model, not another researcher’s unavailable model', async t => {
  const h = await setup(t), { sdk } = h.f;
  const catalog = sdk.models.listAvailable;
  const other = { ...model, id: 'retired' };
  sdk.models.listAvailable = async () => ({ models: [model, other] });
  const talent = h.profiles.Talent;
  await h.pool.saveProfile({ profileId: talent.profileId, expectedRevision: talent.revision, changes: { model: other } }, operator);
  sdk.models.listAvailable = catalog;
  const { revision } = await h.status();
  await h.f.service.privateProjectSettings('authorize', { projectId: h.projectId, researchers: ['Iris', 'Talent'],
    capacity: 4, expectedRevision: revision }, () => {});
  await assert.rejects(h.assign(['Iris', 'Talent']), { code: 'MODEL_NOT_AVAILABLE' });
  assert.deepEqual(await h.leases(), []);
  assert.equal((await h.assign(['Iris'])).researchers[0].state, 'started');
  assert.equal((await h.status()).remaining, 3);
  assert.equal(h.f.calls.starts.length, 1);
});

test('A06 display edits do not change authorization or invalidate an assignment or stop', async t => {
  const h = await setup(t), { profileId } = h.profiles.Iris;
  const rename = (expectedRevision, displayName) => h.pool.saveProfile({ profileId, expectedRevision, changes: { displayName } }, operator);
  const before = await h.status();
  const edited = await rename(1, '本地显示名');
  assert.equal((await h.status()).revision, before.revision);
  assert.equal((await h.assign(['Iris'])).researchers[0].state, 'started');
  await rename(edited.revision, '另一个显示名');
  assert.equal((await h.withdraw('Iris')).researchers[0].state, 'settled');
  assert.equal(h.f.calls.stops.length, 1);
});

test('D21–24 J01 verification, guidance, standby, delivery and cleanup do not mint points', async t => {
  const { f, assign, status, member, team, withdraw, objectiveId, messages, file, context } = await setup(t);
  const batch = await assign(['Iris', 'Rowan'], { leader: 'Iris' });
  assert.equal(batch.remaining, 2);
  await assert.rejects(assign(['Talent']), { code: 'POOL_INSUFFICIENT_CAPACITY' });
  await assert.rejects(fs.stat(file('Talent')), { code: 'ENOENT' });
  assert.equal(f.calls.starts.length, 2);
  assert.equal((await team({ action: 'guide', researcher: 'Iris', guidance: 'Test $x=0$.' })).queued, true);
  const iris = f.jobs.get(batch.researchers[0].runId);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].runId, iris.runId);
  assert.ok(messages[0].text.includes('Test $x=0$.'));
  assert.equal(await fs.readFile(file('Iris'), 'utf8'), task);
  Object.assign(iris, { verifiedFactIds: ['0123456789abcdef'], standby: true, phase: 'standby' });
  assert.equal((await member('Iris')).status, 'standby');
  assert.equal((await status()).remaining, 2);
  // A pending review does not switch autonomous research back on.
  Object.assign(iris, { phase: 'verifying', verifying: true });
  assert.equal((await member('Iris')).status, 'standby');
  Object.assign(iris, { standby: false, recoveryUnsettled: true, cleanupPending: true });
  assert.equal((await member('Iris')).status, 'verifying');
  assert.equal((await status()).remaining, 2);
  assert.equal((await withdraw('Iris')).researchers[0].state, 'cleanup');
  assert.equal(f.calls.stops.length, 1);
  assert.equal((await status()).remaining, 2);
  iris.recoveryUnsettled = false;
  assert.equal((await status()).remaining, 2);
  iris.cleanupPending = false;
  assert.equal((await status()).remaining, 3);
  assert.equal((await assign(['Talent'])).remaining, 0);
  assert.equal((await withdraw('Rowan')).remaining, 1);
  assert.equal((await team({ action: 'disband', objectiveId })).remaining, 4);
  assert.equal((await f.service.invokeObjective('goal', { action: 'status' }, context)).state, 'active');
});

test('Leader handover addresses the prior and new leader; one refused launch vacates only its own seat', async t => {
  const h = await setup(t), { assign, messages, team, objectiveId, f } = h;
  const first = await assign(['Iris', 'Rowan'], { leader: 'Iris' });
  const [iris, rowan] = first.researchers;
  await team({ action: 'set_leader', objectiveId, researcher: 'Rowan' });
  assert.equal(messages.length, 2);
  assert.match(messages.find(m => m.runId === iris.runId).text, /Leader: Rowan.*no longer the leader/s);
  assert.match(messages.find(m => m.runId === rowan.runId).text, /Leader: Rowan.*You are the leader/s);
  assert.equal((await h.member('Rowan')).leader, true);
  await h.withdraw('Iris');
  f.behavior.prepareResearcher = async ({ profile }) => {
    if (profile.romanName === 'Sage') throw Object.assign(new Error('Unavailable'), { code: 'WORKER_BUSY' });
  };
  const batch = await assign(['Iris', 'Sage'], { leader: 'Sage' });
  assert.deepEqual(batch.researchers.map(({ researcher, state, code }) => [researcher, state, code]),
    [['Iris', 'started', undefined], ['Sage', 'not-started', 'WORKER_BUSY']]);
  assert.equal(batch.remaining, 2);
  assert.equal(f.calls.starts.length, 3);
  await t.waitFor(() => assert.ok(messages.some(m => m.runId === rowan.runId && /Left: Sage.*Leader: None/s.test(m.text))));
  assert.equal((await h.member('Rowan')).leader, false);
  assert.equal((await h.member('Iris')).leader, false);
  assert.ok(messages.some(m => m.runId === rowan.runId && m.text.includes('Leader: Sage')));
  assert.ok(!messages.some(m => m.runId === iris.runId && m.text.includes('Sage')));
  await t.waitFor(async () => {
    const status = await h.status();
    assert.ok(status.outstanding.some(row => row.text.includes('currently has no leader')));
    assert.doesNotMatch(JSON.stringify(status), /vacancy-d[0-9a-f]{20}|person-/);
  });
  await assert.rejects(assign(['Iris', 'Sage']), { code: 'POOL_UNAVAILABLE' });
  assert.equal(f.calls.starts.length, 3);
});

test('D23 an older recovery cannot clear a newer failed settlement on a fresh project', async t => {
  const h = await setup(t), { f, projectId } = h;
  await h.assign(['Iris']);
  const [iris] = await h.leases();
  const [first] = f.jobs.values();
  const end = run => Object.assign(run, { state: 'finished', coordinatorActive: false });
  end(first);
  assert.ok((await h.status()).unconfirmedResults);
  const dir = path.join(f.dataDir, 'research/runs', first.runId);
  const request = JSON.parse(await fs.readFile(h.requestFile(iris)));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify({ ...first, schemaVersion: 2, assignmentVersion: 1,
    privateAssignment: { ...request.snapshot, goalId: request.goalId, romanName: 'Iris' }, submissions: [] }));
  const entered = defer(), release = defer();
  const readDiagnostic = f.research.readProjectWorkerDiagnostic;
  f.research.readProjectWorkerDiagnostic = async (...args) => {
    f.research.readProjectWorkerDiagnostic = readDiagnostic;
    entered.resolve(); await release.promise;
    return readDiagnostic(...args);
  };
  const onlyTeamMessages = status => assert.ok(status.outstanding.every(
    row => row.kind === 'objective_message' && row.objectiveId === h.objectiveId));
  const earlier = h.status();
  try {
    await entered.promise;
    await h.assign(['Rowan']);
    const repaired = await h.status();
    onlyTeamMessages(repaired);
    assert.equal(repaired.unconfirmedResults, undefined);
    end([...f.jobs.values()][1]);
    assert.ok((await h.status()).unconfirmedResults);
  } finally { release.resolve(); }
  const state = await earlier;
  onlyTeamMessages(state);
  assert.ok(state.unconfirmedResults);
  assert.ok((await h.status()).unconfirmedResults);
});

test('D12 D24 concurrent claims for the last point have one winner even before TASK write', async t => {
  const gate = defer(), entering = defer();
  const h = await setup(t, { prepareResearcher: async () => { entering.resolve(); await gate.promise; } }, 1);
  const intent = h.assign(['Iris']);
  try {
    await entering.promise;
    await h.pool.saveProfile({ profileId: h.profiles.Iris.profileId, expectedRevision: 1, changes: { displayName: '启动中更名' } }, operator);
    await assert.rejects(h.assign(['Sage']), { code: 'POOL_INSUFFICIENT_CAPACITY' });
    await assert.rejects(h.assign(['Iris']), { code: 'POOL_UNAVAILABLE' });
    assert.equal(h.f.calls.starts.length, 0);
    await assert.rejects(fs.stat(h.file('Sage')), { code: 'ENOENT' });
  } finally { gate.resolve(); }
  assert.equal((await intent).researchers[0].state, 'started');
  assert.equal((await h.status()).remaining, 0);
  assert.equal(await fs.readFile(h.file('Iris'), 'utf8'), task);
});

test('D41–43 exact private withdrawal and wait reject forged targets, replay only the original attempts', async t => {
  const h = await setup(t), { f, projectId, context } = h;
  await h.assign(['Iris', 'Rowan']);
  const original = await h.leases(), [iris, rowan] = original;
  const p = { meta: await h.meta() };
  const sent = [];
  const dispatch = createPrivateDispatch({ pool: h.pool, store: createContextStore(f.dataDir), research: f.research,
    getGoals: () => ({ peekState: () => ({ state: 'active' }) }), ready() {}, authorize: async () => 'main',
    workerControl: { async requestWorkerStops(_, workers, force) {
      for (const w of workers) {
        sent.push([w.start.runId, force]);
        if (w.start.runId === rowan.attempt && sent.length === 2) continue;
        await f.research.stopProjectWorker(projectId, w.start.runId, { force });
      }
    } } });
  const stop = targets => dispatch.withdrawObjective(p, context, targets, { force: true });
  for (const invalid of [{ version: 2 }, { person: iris.person }, { attempt: iris.attempt }, { projectId: 'elsewhere' },
    { membership: iris.membership }, { objectiveId: 'obj-0' }]) {
    await assert.rejects(stop([iris, { ...rowan, ...invalid }]), { code: 'POOL_DECISION_STALE' });
  }
  await assert.rejects(stop([iris, iris]), { code: 'POOL_INVALID_INPUT' });
  assert.equal(sent.length, 0);
  assert.ok((await h.leases()).every(l => !l.stopping));
  assert.deepEqual((await stop(original)).researchers.map(r => r.state), ['settled', 'stop-requested']);
  const pending = await dispatch.waitObjectiveSettlement(p, original, { timeoutMs: 20 });
  assert.equal(pending.state, 'unknown');
  await h.assign(['Iris']);
  p.meta = await h.meta();
  const waiting = dispatch.waitObjectiveSettlement(p, original, { timeoutMs: 1000 });
  const retried = await stop(original);
  const settled = await waiting;
  assert.equal(settled.state, 'settled');
  assert.equal(retried.remaining, 3);
  assert.deepEqual(retried.researchers, settled.researchers);
  assert.doesNotMatch(JSON.stringify([pending, retried, settled]), /person-|"lease"|"target"/);
  assert.deepEqual(sent, [[iris.attempt, true], [rowan.attempt, true], [rowan.attempt, true]]);
  assert.equal((await h.member('Iris')).status, 'started');
  const receipt = JSON.parse(await fs.readFile(h.requestFile(iris)));
  receipt.result.runId = rowan.attempt;
  await fs.writeFile(h.requestFile(iris), JSON.stringify(receipt));
  await assert.rejects(stop(original), { code: 'POOL_LEDGER_INVALID' });
  assert.equal((await dispatch.waitObjectiveSettlement(p, original)).state, 'unknown');
  assert.equal(sent.length, 3);
});

test('D43 Main withdraw and trusted stop retry unconfirmed delivery but not delivered ones', async t => {
  const h = await setup(t, { graceful: true });
  const { f, projectId } = h;
  await h.assign(['Iris', 'Rowan']);
  const [run] = f.jobs.values();
  const stop = f.research.stopProjectWorker;
  let attempts = 0;
  f.research.stopProjectWorker = async (pid, id, options) => {
    assert.equal(id, run.runId);
    attempts++;
    if (attempts === 1) throw new Error('Stop was not received');
    if (attempts === 2) {
      run.stopRequested = true;
      throw Object.assign(new Error('Stop persistence timed out'), { code: 'CONTROL_TIMEOUT' });
    }
    return stop(pid, id, options);
  };
  const send = () => f.service.stop({ projectId, researcher: 'Iris' }, origin);
  await h.withdraw('Iris');
  assert.equal((await h.member('Iris')).stop, 'requested');
  await assert.rejects(h.team({ action: 'guide', researcher: 'Iris', guidance: 'Too late.' }), { code: 'OBJECTIVE_MEMBER_REQUIRED' });
  assert.equal(h.messages.length, 0);
  await send();
  assert.equal(attempts, 2);
  assert.equal((await h.member('Iris')).stop, 'requested');
  await send();
  assert.equal((await h.member('Iris')).stop, 'delivered');
  await send();
  assert.equal(attempts, 3);
  f.research.stopProjectWorker = stop;
  const all = await f.service.stop({ projectId }, origin);
  assert.equal(all.remaining, 2);
  assert.equal(f.calls.stops.length, 2);
  assert.ok(all.researchers.filter(r => r.stop === 'delivered').length === 2);
  f.research.stopProjectWorker = async () => { throw new Error('Force not received'); };
  const force = () => f.service.stop({ projectId, researcher: 'Iris', force: true }, origin);
  await force();
  assert.equal((await h.member('Iris')).stop, 'requested');
  f.research.stopProjectWorker = stop;
  await force();
  assert.equal((await h.status()).remaining, 3);
  assert.deepEqual(f.calls.stops.map(s => s.options.force), [false, false, true]);
});

for (const fault of ['archived', 'SESSION_NOT_FOUND']) {
  test('H4 Main authority lost after reservation refuses launch: ' + fault, async t => {
    const h = await setup(t), { f } = h;
    const main = f.host.get(h.context.sessionPath), get = f.sdk.sessions.get;
    let prepared;
    f.behavior.prepareResearcher = async () => {
      prepared = await fs.readFile(h.file('Iris'));
      if (fault === 'archived') main.lifecycle = 'archived';
      else f.sdk.sessions.get = async () => { throw Object.assign(new Error('Gone'), { code: fault }); };
    };
    try {
      const refused = await h.assign(['Iris']);
      assert.equal(refused.researchers[0].state, 'not-started');
      assert.equal(refused.remaining, 4);
      assert.equal(f.calls.starts.length, 0);
      assert.ok(prepared);
      assert.deepEqual(await fs.readFile(h.file('Iris')), prepared);
      assert.equal((await h.meta()).assignmentHistory.total, 0);
    } finally { main.lifecycle = 'active'; f.sdk.sessions.get = get; }
  });
}

test('a refused batch commit preserves both assignments and reserves neither member', async t => {
  const h = await setup(t);
  await h.assign(['Iris']);
  await h.withdraw('Iris');
  const files = [h.file('Iris'), path.join(path.dirname(h.file('Iris')), 'project-workspace.json')];
  const identities = () => Promise.all(files.map(async file => (await fs.stat(file)).ino));
  const before = await identities();
  const first = await h.meta();
  const rename = syncFs.renameSync;
  let failed = false;
  const hook = t.mock.method(syncFs, 'renameSync', (from, to) => {
    if (to.endsWith(POOL_ROOT + '/index.json') && Object.keys(JSON.parse(syncFs.readFileSync(from)).reservations).length === 2) {
      failed = true;
      throw Object.assign(new Error('Stopped at commit'), { code: 'POOL_DECISION_STALE' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try { await assert.rejects(h.assign(['Iris', 'Sage']), { code: 'POOL_DECISION_STALE' }); }
  finally { hook.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(failed);
  assert.deepEqual(await identities(), before);
  const current = await h.meta();
  assert.deepEqual(current.researchers, first.researchers);
  assert.deepEqual(current.assignmentHistory, first.assignmentHistory);
  assert.deepEqual(await h.leases(), []);
  await assert.rejects(fs.stat(h.file('Sage')), { code: 'ENOENT' });
  assert.equal(h.f.calls.starts.length, 1);
  assert.equal((await h.assign(['Iris', 'Sage'])).remaining, 2);
  assert.equal((await h.member('Iris')).version, 2);
});

test('D43 operator stop targets the queued assignment without stopping its settled predecessor', async t => {
  const h = await setup(t);
  await h.assign(['Iris']);
  const [first] = h.f.jobs.values();
  Object.assign(first, { state: 'finished', coordinatorActive: false });
  const entered = defer(), release = defer();
  h.f.behavior.prepareResearcher = async ({ profile }) => {
    if (profile.romanName === 'Rowan') { entered.resolve(); await release.promise; }
  };
  const other = h.assign(['Rowan']);
  await entered.promise;
  const queued = h.assign(['Iris']);
  try {
    await t.waitFor(async () => assert.ok((await h.leases()).some(l => l.romanName === 'Iris' && l.attempt !== first.runId)));
    const stopped = await h.f.service.stop({ projectId: h.projectId, researcher: 'Iris' }, origin);
    assert.equal(stopped.remaining, 2);
    assert.equal(stopped.researchers.find(r => r.romanName === 'Iris').status, 'stopping');
    assert.equal(h.f.calls.stops.length, 0);
  } finally { release.resolve(); }
  assert.equal((await other).researchers[0].state, 'started');
  assert.equal((await queued).researchers[0].state, 'not-started');
  assert.equal(h.f.calls.starts.length, 2);
  assert.equal((await h.status()).remaining, 3);
});

test('D43 a revoked assignment receives the operator stop at late publication, despite a new namesake', async t => {
  const gate = defer(), started = defer();
  const h = await setup(t, { onStart: started.resolve, startGate: gate, graceful: true });
  const { f, pool, projectId, profiles } = h;
  const launch = h.assign(['Iris']);
  const runId = await started.promise;
  try {
    await pool.saveProfile({ profileId: profiles.Iris.profileId, expectedRevision: 1, changes: { romanName: 'June' } }, operator);
    await pool.saveProfile({ expectedRevision: 0, changes: { displayName: '新成员', romanName: 'Iris', model } }, operator);
    await f.service.privateProjectSettings('authorize', { projectId, researchers: ['Iris'], expectedRevision: 2, capacity: 4 }, () => {});
    const stopped = await f.service.stop({ projectId, researcher: 'Iris' }, origin);
    assert.equal(stopped.remaining, 3);
    assert.equal(stopped.researchers[0].status, 'available');
    assert.equal(f.calls.stops.length, 0);
  } finally { gate.resolve(); }
  assert.equal((await launch).researchers[0].state, 'stop-requested');
  assert.deepEqual(f.calls.stops.map(x => x.runId), [runId]);
  assert.equal((await h.assign(['Iris'])).researchers[0].state, 'started');
  assert.equal((await h.status()).remaining, 2);
  Object.assign(f.jobs.get(runId), { state: 'stopped', coordinatorActive: false });
  assert.equal((await h.status()).remaining, 3);
  assert.equal((await h.member('Iris')).status, 'started');
  assert.equal(f.calls.stops.length, 1);
  assert.equal((await f.service.stop({ projectId, force: true }, origin)).remaining, 4);
  assert.equal(f.calls.stops.length, 2);
  assert.notEqual(f.calls.stops[1].runId, runId);
});

test('D44 completed Goal retains its proof and refunds the worker only after cleanup is confirmed', async t => {
  const { f, assign, context, projectId } = await setup(t, { graceful: true,
    coreCall: (binding, op, args, root) => proofCoreCaller(root, 'control-settlement')(binding.projectId, op, args),
  });
  await assign(['Iris']);
  const { root } = seedFacts(path.join(f.dataDir, 'context', 'projects', projectId, 'shared'), projectId,
    [{ key: 'root', statement: 'A verified result.' }]);
  const completed = await f.service.invokeObjective('goal', { action: 'complete', factIds: [root] }, context);
  assert.equal(completed.state, 'completed');
  await f.service.stop({ projectId, researcher: 'Iris' }, origin);
  assert.equal(f.calls.stops.length, 1);
  const [run] = f.jobs.values();
  Object.assign(run, { state: 'stopped', coordinatorActive: false });
  delete run.cleanupPending;
  const goal = () => f.service.goal('status', { projectId }, origin);
  const unknown = await goal();
  assert.equal(unknown.workerStopReconciliation.state, 'unknown');
  assert.equal(unknown.remaining, 3);
  run.cleanupPending = false;
  const settled = await goal();
  assert.equal(settled.workerStopReconciliation.state, 'settled');
  assert.equal(settled.remaining, 4);
  assert.deepEqual(settled.completion.factIds, [root]);
  assert.deepEqual(settled.workerStop, completed.workerStop);
  const doctor = await f.service.doctor({ projectId }, origin);
  assert.ok(!doctor.issues.includes('PROJECT_DOCTOR_GOAL_UNSETTLED'));
  assert.equal(doctor.goal.state, 'completed');
  assert.equal(doctor.goal.cleanupPending, false);
});

test('messages to a reserved member wait for the original run, not a future assignment', async t => {
  const gate = defer(), preparing = defer();
  const h = await setup(t, { prepareResearcher: async () => { preparing.resolve(); await gate.promise; } });
  const assign = h.assign(['Iris']);
  await preparing.promise;
  const send = h.team({ action: 'guide', researcher: 'Iris', guidance: 'Consider the endpoint.' });
  await h.status();
  assert.equal(h.messages.length, 0);
  gate.resolve();
  const { researchers: [started] } = await assign;
  assert.equal((await send).queued, true);
  assert.deepEqual(h.messages.map(m => m.runId), [started.runId]);
});

test('D14 team publication timeout holds the entire reservation until the original launch continues', async t => {
  const h = await setup(t, { timeouts: { controlMs: 500 } });
  await h.assign(['Iris'], { leader: 'Iris' });
  const gate = defer();
  h.f.research.deliverObjective = () => gate.promise;
  let batch;
  try {
    batch = await h.assign(['Rowan', 'Sage']);
    assert.equal(batch.remaining, 1);
    assert.deepEqual(batch.researchers.map(row => [row.state, row.code]),
      [['unknown', 'PROJECT_CONTROL_TIMEOUT'], ['unknown', 'PROJECT_CONTROL_TIMEOUT']]);
    assert.equal((await h.status()).remaining, 1);
    await assert.rejects(h.assign(['Rowan']), { code: 'POOL_UNAVAILABLE' });
    assert.equal(h.f.calls.starts.length, 1);
  } finally { gate.resolve(true); }
  await t.waitFor(() => assert.ok(batch.researchers.every(row => h.f.jobs.has(row.runId))));
  assert.equal(h.f.calls.starts.length, 3);
  assert.equal((await h.status()).remaining, 1);
});

test('D14 D43 late run receipt inherits exactly the requested stop after acceptance timeout', async t => {
  const gate = defer(), started = defer();
  const h = await setup(t, { timeouts: { controlMs: 500 }, onStart: id => started.resolve(id), startGate: gate });
  const intent = h.assign(['Iris']);
  const id = await started.promise;
  try {
    assert.deepEqual((await intent).researchers, [{ researcher: 'Iris', runId: id, state: 'started', code: 'PROJECT_CONTROL_TIMEOUT' }]);
    await assert.rejects(h.assign(['Iris']), { code: 'POOL_UNAVAILABLE' });
    assert.equal((await h.withdraw('Iris')).researchers[0].state, 'stop-requested');
    assert.equal((await h.status()).remaining, 3);
    assert.equal(h.f.calls.stops.length, 0);
  } finally { gate.resolve(); }
  await t.waitFor(async () => assert.ok((await h.status()).remaining === 4), { timeout: 3000 });
  assert.deepEqual(h.f.calls.stops.map(x => x.runId), [id]);
  assert.equal(h.f.calls.starts.length, 1);
});

for (const checkpointKind of ['reserved', 'dispatching', 'declined before release', 'retire before status']) {
  test('D14 D23 restart at the Host dispatch boundary, ' + checkpointKind, async t => {
    const declined = checkpointKind === 'declined before release';
    const sent = checkpointKind === 'dispatching' || declined;
    const entered = defer(), release = defer();
    const obstacle = sent
      ? { onAdmission: entered.resolve, admissionGate: release, admissionError: 'WORKER_BUSY' }
      : { prepareResearcher: async () => { entered.resolve(); await release.promise; throw new Error('Interrupted before dispatch'); } };
    const h = await setup(t, obstacle);
    const { f, projectId } = h;
    let files, lease, checkpoint;
    const retire = () => f.service.researcher('retire', { romanName: 'Iris', expectedRevision: 1 }, origin);
    const launch = h.assign(['Iris']);
    try {
      await entered.promise;
      await assert.rejects(retire(), { code: 'POOL_PROFILE_BUSY' });
      if (sent) await assert.rejects(h.assign(['Iris']), { code: 'POOL_UNAVAILABLE' });
      [lease] = await h.leases();
      files = [path.join(f.dataDir, 'research/projects', projectId, 'project.json'),
        path.join(f.dataDir, POOL_ROOT, 'index.json'), h.requestFile(lease)];
      checkpoint = await Promise.all(files.map(file => fs.readFile(file)));
    } finally { release.resolve(); }
    const receipt = await launch;
    await f.service.dispose();
    assert.equal(receipt.researchers[0].state, 'not-started');
    const refusal = sent && await Promise.all([fs.readFile(files[0]), fs.readFile(files[2])]);
    if (declined) checkpoint[2] = refusal[1];
    await Promise.all(files.map((file, i) => fs.writeFile(file, checkpoint[i])));
    for (const key of Object.keys(obstacle)) delete f.behavior[key];
    await f.open();
    if (declined || checkpointKind === 'retire before status') {
      assert.equal((await retire()).retired, true);
      assert.equal((await h.pool.roster(projectId)).remaining, 4);
      assert.deepEqual((await h.ledger()).reservations, {});
      if (declined) assert.deepEqual(await fs.readFile(files[2]), checkpoint[2]);
      return;
    }
    if (sent) await assert.rejects(retire(), { code: 'POOL_PROFILE_BUSY' });
    const state = await h.status();
    assert.equal(state.remaining, sent ? 3 : 4);
    assert.equal(state.researchers.find(row => row.romanName === 'Iris').status, sent ? 'unconfirmed' : 'available');
    if (sent) {
      // A historical Goal cannot resume with a pending start and no Host receipt.
      await assert.rejects(f.service.goal('resume', { projectId }, origin), { code: 'PROJECT_WORKER_UNSETTLED' });
      assert.equal(f.calls.starts.length, 1);
      assert.deepEqual(await h.leases(), [lease]);
      // Replay the actual refusal and restored start, leaving the reservation for reconciliation.
      await f.service.dispose();
      await fs.writeFile(files[0], refusal[0]);
      await fs.writeFile(files[2], refusal[1]);
      await f.open();
      assert.equal((await h.status()).remaining, 4);
      assert.deepEqual(await h.leases(), []);
    }
    await f.service.goal('resume', { projectId }, origin);
    assert.equal(f.calls.starts.length, Number(sent));
    const fresh = await h.assign([sent ? 'Sage' : 'Iris']);
    assert.notEqual(fresh.researchers[0].runId, lease.attempt);
    assert.equal(fresh.researchers[0].state, 'started');
    assert.equal(f.calls.starts.length, Number(sent) + 1);
    assert.equal((await h.status()).remaining, 3);
  });
}

test('D23 status recovers the project balance across concurrent Objectives after restart', async t => {
  const h = await setup(t);
  const { f, projectId } = h;
  await h.pool.saveProfile({
    profileId: h.profiles.Iris.profileId, expectedRevision: h.profiles.Iris.revision, changes: { cost: 2 },
  }, operator);
  assert.equal((await h.assign(['Iris'])).remaining, 2);
  const { objectiveId } = await h.objective({ action: 'create', title: 'Other task.', statement: 'Other task.' });
  const started = await h.assign(['Sage'], { objectiveId });
  assert.equal(started.remaining, 1);
  const [first, second] = [...f.jobs.values()];
  first.cleanupPending = second.cleanupPending = true;
  await f.service.dispose();
  await f.open();
  assert.equal((await h.status()).remaining, 1);
  assert.equal(f.calls.starts.length, 2);
  Object.assign(second, { state: 'stopped', coordinatorActive: false, cleanupPending: false });
  assert.equal((await h.status()).remaining, 2);
  assert.equal((await f.service.status(projectId, origin)).remaining, 2);
  Object.assign(first, { state: 'stopped', coordinatorActive: false, cleanupPending: false });
  assert.equal((await f.service.status(projectId, origin)).remaining, 4);
});

test('D12–24 admission rejection releases; same code after dispatch retains the original reservation', async t => {
  const h = await setup(t, { admissionError: 'WORKER_BUSY' });
  const [refused] = (await h.assign(['Iris'])).researchers;
  assert.equal(refused.state, 'not-started');
  assert.equal(refused.code, 'WORKER_BUSY');
  assert.equal((await h.status()).remaining, 4);
  h.f.behavior.admissionError = null;
  h.f.behavior.startError = true;
  h.f.behavior.startErrorCode = 'WORKER_BUSY';
  const [uncertain] = (await h.assign(['Iris'])).researchers;
  assert.notEqual(uncertain.runId, refused.runId);
  assert.notEqual(uncertain.state, 'not-started');
  assert.equal(uncertain.code, 'WORKER_BUSY');
  assert.equal((await h.status()).remaining, 3);
  await assert.rejects(h.assign(['Iris']), { code: 'POOL_UNAVAILABLE' });
  assert.equal(h.f.calls.starts.length, 2);
});

test('refinement retries preserve the original refusal and reject a reused key with changed content or owner', async t => {
  const h = await setup(t, {}, 1), { f, projectId } = h;
  await f.service.goal('stop', { projectId, force: true }, origin);
  const p = { meta: await h.meta() };
  const dispatch = createPrivateDispatch({ pool: h.pool, store: createContextStore(f.dataDir), research: f.research });
  const scope = { taskId: 'task-one', branchId: 'branch-one' };
  const run = (workerTask, sessionId = 'refiner-one') => dispatch.runRefinement(p, h.context, {
    guard() {}, async recheck() {}, refinement: { scope, sessionId, assignment: workerTask,
      task: { ...scope, budget: { maxWorkers: 1 } }, input: { researcher: 'Talent', workerTask, idempotencyKey: 'retry' } },
  });
  const first = await run(task);
  assert.equal(first.code, 'POOL_INSUFFICIENT_CAPACITY');
  assert.equal(first.remaining, 1);
  assert.deepEqual(await run(task), { ...first, replayed: true, idempotentReplay: true });
  await assert.rejects(run('Changed task.'), { code: 'POOL_DECISION_CONFLICT' });
  await assert.rejects(run(task, 'another-refiner'), { code: 'POOL_DECISION_STALE' });
  assert.deepEqual(await h.leases(), []);
  assert.equal(f.calls.starts.length, 0);
});

test('D23 a mismatched terminal diagnostic or release receipt cannot refund a lease', async t => {
  const h = await setup(t);
  await h.assign(['Iris']);
  const [lease] = await h.leases(), job = h.f.jobs.get(lease.attempt);
  Object.assign(job, { state: 'finished', coordinatorActive: false, objectiveId: 'obj-0' });
  assert.equal((await h.status()).remaining, 3);
  job.objectiveId = h.objectiveId;
  const file = h.requestFile(lease), receipt = JSON.parse(await fs.readFile(file));
  const mismatched = { ...receipt, snapshot: { ...receipt.snapshot, membership: 'wrong' } };
  await fs.writeFile(file, JSON.stringify(mismatched));
  // A bad receipt holds its own lease, not another researcher's refund.
  const other = (await h.assign(['Rowan'])).researchers[0];
  Object.assign(h.f.jobs.get(other.runId), { state: 'finished', coordinatorActive: false });
  assert.equal((await h.status()).remaining, 3);
  assert.deepEqual(await h.leases(), [lease]);
  assert.deepEqual(JSON.parse(await fs.readFile(file)), mismatched);
  assert.equal((await h.pool.roster(h.projectId)).remaining, 3);
  await fs.writeFile(file, JSON.stringify(receipt));
  assert.equal((await h.status()).remaining, 4);
});

test('D23 settlement receipt EIO holds only the failed lease across a sibling commit', async t => {
  const h = await setup(t), { f, pool, projectId, objectiveId } = h;
  assert.equal((await h.assign(['Talent', 'Iris'])).remaining, 0);
  const [first, second] = await h.leases();
  for (const lease of [first, second]) Object.assign(f.jobs.get(lease.attempt), { state: 'finished', coordinatorActive: false });
  const receipt = async lease => JSON.parse(await fs.readFile(h.requestFile(lease)));
  const original = await receipt(first);
  assert.equal(original.result.state, 'unconfirmed');
  const store = createContextStore(f.dataDir), { write } = store;
  const writes = [];
  let failing = true;
  store.write = async (name, bytes, ...args) => {
    if (JSON.parse(bytes).result?.state === 'settled') {
      writes.push(store.absolute(name));
      if (failing && store.absolute(name) === h.requestFile(first)) throw Object.assign(new Error('Receipt EIO'), { code: 'EIO' });
    }
    return write(name, bytes, ...args);
  };
  const dispatch = createPrivateDispatch({ pool, store, research: f.research });
  const settled = (lease, remaining) => ({ state: 'settled', runId: lease.attempt, objectiveId, capacity: 4, remaining, outcome: 'finished' });
  assert.equal(await dispatch.reconcile(projectId), false);
  assert.deepEqual(writes, [h.requestFile(first), h.requestFile(second)]);
  assert.deepEqual(await receipt(first), original);
  const refunded = await receipt(second);
  assert.deepEqual(refunded.result, settled(second, second.cost));
  assert.deepEqual(await h.leases(), [first]);
  assert.equal((await pool.roster(projectId)).remaining, second.cost);

  failing = false;
  writes.length = 0;
  assert.equal(await dispatch.reconcile(projectId), true);
  assert.deepEqual(writes, [h.requestFile(first)]);
  assert.deepEqual((await receipt(first)).result, settled(first, 4));
  assert.deepEqual(await receipt(second), refunded);
  assert.deepEqual(await h.leases(), []);
  assert.equal((await pool.roster(projectId)).remaining, 4);
});

test('main-events recovers after a transient first-load failure', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-main-events-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createContextStore(dataDir);
  const realMkdir = store.mkdir;
  let failOnce = true;
  store.mkdir = async (...args) => {
    if (failOnce) { failOnce = false; throw Object.assign(new Error('Transient EIO'), { code: 'EIO' }); }
    return realMkdir(...args);
  };
  const results = createMainResults({ store, meta: { projectId: 'project-1', goalId: 'goal-1', main: { sessionId: 'm1', sessionPath: '/m1' } }, now: () => 1 });
  const event = { kind: 'objective_message', projectId: 'project-1', objectiveId: 'obj-1', eventId: 'report', text: 'Claim.' };
  await assert.rejects(results.register(event), { code: 'EIO' });
  const registered = await results.register(event);
  assert.equal(registered.row.source.text, event.text);
});

test('transfer waits for exact cleanup and starts a fresh run with the new statement', async t => {
  const h = await setup(t);
  const { objectiveId } = await h.objective({ action: 'create', title: 'Second', statement: 'Second task.' });
  const first = (await h.assign(['Iris'])).researchers[0];
  const job = h.f.jobs.get(first.runId);
  job.cleanupPending = true;
  const pending = h.team({ action: 'transfer', researcher: 'Iris', objectiveId, guidance: 'Try a different approach.' });
  await t.waitFor(() => assert.equal(h.f.calls.stops.length, 1));
  assert.equal((await h.status()).remaining, 3);
  assert.equal(h.f.calls.starts.length, 1);
  job.cleanupPending = false;
  await h.status();
  const next = await pending;
  assert.equal(next.withdrawn, h.objectiveId);
  assert.equal(next.objectiveId, objectiveId);
  assert.equal(next.remaining, 3);
  assert.equal(next.researchers[0].state, 'started');
  assert.notEqual(next.researchers[0].runId, first.runId);
  assert.equal(await fs.readFile(h.file('Iris'), 'utf8'), 'Second task.\n');
  assert.deepEqual(h.f.calls.stops.map(s => s.runId), [first.runId]);
  assert.equal(h.f.calls.starts.length, 2);
});

test('project store staged save and worker control never leak uncommitted mutations into earlier queued saves', async t => {
  const { createProjectStore } = await import('../packages/hana-math/project/store.mjs');
  const { createProjectWorkerControl } = await import('../packages/hana-math/project/worker-control.mjs');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-store-staged-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const baseStore = createContextStore(dataDir);
  const firstWrite = defer();
  let calls = 0;
  const flakyStore = {
    ...baseStore,
    async write(name, bytes, replace, mode) {
      if (name.endsWith('/project.json')) {
        calls++;
        if (calls === 1) await firstWrite.promise;
        if (calls === 3) throw Object.assign(new Error('Transient write failure'), { code: 'EIO' });
      }
      return baseStore.write(name, bytes, replace, mode);
    },
  };
  const ps = createProjectStore({ store: flakyStore, dataDir, lineages: { reconcile: async () => {} } });
  const workerId = 'person-' + '1'.repeat(32);
  const worker = { workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null };
  const p = ps.wrap({
    projectId: 'project-staged', revision: 1, schemaVersion: 2, collaboration: 'objective', state: 'ready',
    researchers: [worker], researchMode: 'default',
  });
  await baseStore.write(ps.location(p), JSON.stringify(p.meta, null, 2) + '\n', true);

  // Partial guard on staged save must throw instead of silently ignoring guard/recheck.
  assert.throws(() => ps.save(p, () => {}, () => {}), { code: 'PROJECT_INVALID_INPUT' });

  const w1 = ps.save(p);
  const w2 = ps.save(p);
  const w3 = ps.save(p, meta => { meta.researchMode = 'focused'; });
  firstWrite.resolve();
  await Promise.all([w1, w2]);
  await assert.rejects(w3, { code: 'EIO' });
  assert.equal(p.meta.researchMode, 'default');
  assert.equal((await baseStore.readJson(ps.location(p))).researchMode, 'default');

  // Guarded staged save enforces guard/recheck without latching persistenceFailed on refusal, and commits on success.
  flakyStore.write = baseStore.write.bind(baseStore);
  flakyStore.writeGuarded = baseStore.writeGuarded.bind(baseStore);
  p.persistenceFailed = false;
  await assert.rejects(
    ps.save(p, meta => { meta.researchMode = 'focused'; }, () => { throw Object.assign(new Error('Refused'), { code: 'GUARD_REFUSED' }); }, async () => {}),
    { code: 'GUARD_REFUSED' },
  );
  assert.equal(p.persistenceFailed, false);
  assert.equal(p.meta.researchMode, 'default');
  let rechecked = 0;
  await ps.save(p, meta => { meta.researchMode = 'focused'; }, () => {}, async () => { rechecked++; });
  assert.equal(rechecked, 1);
  assert.equal(p.meta.researchMode, 'focused');
  assert.equal((await baseStore.readJson(ps.location(p))).researchMode, 'focused');

  // Guarded refusal keeps revision unchanged; concurrent saves write strictly monotonic distinct revisions;
  // pre-write staged throws never touch disk or latch persistenceFailed.
  const revBefore = p.meta.revision;
  await assert.rejects(
    ps.save(p, meta => { meta.researchMode = 'default'; }, () => { throw Object.assign(new Error('Refused'), { code: 'GUARD_REFUSED' }); }, async () => {}),
    { code: 'GUARD_REFUSED' },
  );
  assert.equal(p.meta.revision, revBefore);
  assert.equal((await baseStore.readJson(ps.location(p))).revision, revBefore);
  assert.equal(p.persistenceFailed, false);

  const writtenRevisions = [];
  flakyStore.write = async (name, bytes, replace, mode) => {
    if (name.endsWith('/project.json')) writtenRevisions.push(JSON.parse(bytes).revision);
    return baseStore.write(name, bytes, replace, mode);
  };
  await Promise.all([ps.save(p), ps.save(p)]);
  assert.deepEqual(writtenRevisions, [revBefore + 1, revBefore + 2]);
  assert.equal(p.meta.revision, revBefore + 2);

  let preThrowWrites = 0;
  flakyStore.write = async (name, bytes, replace, mode) => {
    if (name.endsWith('/project.json')) preThrowWrites++;
    return baseStore.write(name, bytes, replace, mode);
  };
  await assert.rejects(
    ps.save(p, () => { throw Object.assign(new Error('Limit'), { code: 'PROJECT_REFERENCE_LIMIT_EXCEEDED' }); }),
    { code: 'PROJECT_REFERENCE_LIMIT_EXCEEDED' },
  );
  assert.equal(preThrowWrites, 0);
  assert.equal(p.persistenceFailed, false);
  assert.equal(p.meta.revision, revBefore + 2);
  // Pre-write rejection must not poison p.writes for dispose/recovery consumers.
  await p.writes;

  // Bare save exceeding 2 MiB mutates memory first and must latch persistenceFailed, matching MAX_FILE strictly.
  const hugePayload = 'x'.repeat(2 * 1024 * 1024);
  const pHuge = ps.wrap({ ...p.meta, projectId: 'project-huge' });
  pHuge.meta.extraBlob = hugePayload;
  await assert.rejects(ps.save(pHuge), { code: 'PROJECT_RECORD_TOO_LARGE' });
  assert.equal(pHuge.persistenceFailed, true);

  // Earlier stop(all, force:false) finishing after a newer stop(force:true) must never downgrade workerStopVersion.
  const stopGate = defer();
  const stopDelivered = [];
  flakyStore.write = async (name, bytes, replace, mode) => {
    if (name.endsWith('/project.json') && JSON.parse(bytes).researchers[0].stopForce === false) await stopGate.promise;
    return baseStore.write(name, bytes, replace, mode);
  };
  worker.start = { state: 'started', runId: 'run-stop-1' };
  worker.lastRun = 'run-stop-1';
  worker.stopRequested = false;
  worker.stopForce = false;
  const control = createProjectWorkerControl({
    research: {
      stopProjectWorker: async (_pid, _rid, opts) => {
        stopDelivered.push(opts?.force === true);
        return { projectId: 'project-staged', runId: 'run-stop-1', workerId, mode: 'project-worker', state: 'stopped' };
      },
    },
    projects: new Map([['project-staged', p]]),
    save: ps.save,
    view: ps.view,
    bounded: promise => promise,
    isClosing: () => false,
  });
  const firstStop = control.stopWorkersInternal('project-staged', false);
  await new Promise(resolve => setImmediate(resolve));
  const secondStop = control.stopWorkersInternal('project-staged', true);
  stopGate.resolve();
  await Promise.all([firstStop, secondStop]);
  assert.deepEqual(stopDelivered, [true]);
  assert.equal(p.meta.researchers[0], worker);
  assert.equal((await baseStore.readJson(ps.location(p))).researchers[0].stopForce, true);
});

test('Objective assignment EIO cannot publish a pending start or leak it into a concurrent project save', async t => {
  const h = await setup(t), { f, projectId } = h;
  const projectFile = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const gate = defer(), entered = defer();
  const realRename = fs.rename;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === projectFile) {
      const content = JSON.parse(await fs.readFile(from, 'utf8'));
      if (content.researchers.some(w => w.start.state === 'pending')) {
        entered.resolve();
        await gate.promise;
        throw Object.assign(new Error('Assign commit EIO'), { code: 'EIO' });
      }
    }
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const assigning = h.assign(['Iris']);
    await entered.promise;
    const change = assert.rejects(f.service.setResearchMode({ projectId, researchMode: 'focused' }, origin),
      { code: 'PROJECT_PERSISTENCE_FAILED' });
    await new Promise(resolve => setImmediate(resolve));
    gate.resolve();
    const [batch] = await Promise.all([assigning, change]);
    assert.equal(batch.researchers[0].state, 'not-started');
    assert.equal(batch.researchers[0].code, 'EIO');
    assert.equal(batch.remaining, 4);
    assert.equal(f.calls.starts.length, 0);
    const onDisk = await h.meta();
    assert.deepEqual(onDisk.researchers, []);
    assert.equal(onDisk.assignmentHistory.total, 0);
    assert.equal(onDisk.researchMode, 'default');
    await f.service.dispose();
    await f.open();
    await f.service.setResearchMode({ projectId, researchMode: 'focused' }, origin);
    const recovered = await h.meta();
    assert.equal(recovered.researchMode, 'focused');
    assert.deepEqual(recovered.researchers, []);
  } finally {
    gate.resolve();
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});


test('concurrent goal(stop) during private launch save never loses stopRequested or degrades workerStop to unknown', async t => {
  const h = await setup(t);
  const { f, projectId } = h;
  // Run once so Iris is already present in p.meta.researchers.
  assert.equal((await h.assign(['Iris'])).researchers[0].state, 'started');
  assert.equal((await h.withdraw('Iris')).remaining, 4);
  const gate = defer();
  const projectFile = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const realRename = fs.rename;
  let caughtLaunchWrite = false;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (!caughtLaunchWrite && to === projectFile) {
      const content = JSON.parse(await fs.readFile(from, 'utf8'));
      if (content.researchers?.some(w => w.assignment.version === 2 && w.start?.state === 'pending')) {
        caughtLaunchWrite = true;
        await gate.promise;
      }
    }
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const launching = h.assign(['Iris']);
    await t.waitFor(() => assert.equal(caughtLaunchWrite, true));
    const stopping = f.service.goal('stop', { projectId, force: true }, origin);
    await new Promise(resolve => setImmediate(resolve));
    gate.resolve();
    const [launchResult, stopResult] = await Promise.all([launching, stopping]);
    assert.notEqual(stopResult.workerStop?.state, 'unknown', JSON.stringify(stopResult));
    assert.equal(launchResult.researchers[0].state, 'not-started');
    const onDisk = await h.meta();
    const iris = onDisk.researchers.find(w => w.workerId === h.profiles.Iris.profileId);
    assert.equal(iris.stopRequested, true);
    assert.equal(iris.stopForce, true);
  } finally {
    gate.resolve();
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('run-runtime coreCall clears pendingMutations via write-then-commit so concurrent persist never drops marker on EIO', async t => {
  const { createResearchRuntime } = await import('../packages/hana-math/research/run-runtime.mjs');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-corecall-commit-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const baseStore = createContextStore(dataDir);
  const clearGate = defer();
  let runWrites = 0;
  const flakyStore = {
    ...baseStore,
    async write(name, bytes, replace, mode) {
      if (name.endsWith('/run.json')) {
        runWrites++;
        // Write 1: durable pendingMutations intent; Write 2: queued in-flight persist; Write 3: concurrent persist; Write 4: clear fails EIO.
        if (runWrites === 2) await clearGate.promise;
        if (runWrites === 4) throw Object.assign(new Error('Clear EIO'), { code: 'EIO' });
      }
      return baseStore.write(name, bytes, replace, mode);
    },
  };
  const runStore = createResearchRunStore({ store: flakyStore, isDisposed: () => false });
  const r = {
    writes: Promise.resolve(),
    controller: new AbortController(),
    core: { call: async () => ({ ok: true }), dispose: async () => {} },
    handles: [],
    operations: new Set(),
    pending: new Set(),
    readCores: new Set(),
    scheduleIds: new Set(),
    jobs: new Set(),
    meta: {
      runId: 'run-core-1', projectId: 'project-1', mode: 'project-worker', workerId: 'person-' + '1'.repeat(32),
      state: 'running', deadlineAt: null, pendingMutations: [], cleanupErrors: [], sessions: [],
      verifiedFactIds: [],
    },
  };
  await baseStore.write('research/runs/run-core-1/run.json', JSON.stringify(r.meta, null, 2) + '\n', true);
  let w2, w3;
  const origWrite = flakyStore.write;
  flakyStore.write = async (name, bytes, replace, mode) => {
    const res = await origWrite(name, bytes, replace, mode);
    // Right after receipt.json writes, queue an in-flight persist (write 2) and concurrent persist (write 3) ahead of clear (write 4).
    if (name.endsWith('/receipt.json')) {
      w2 = runStore.persist(r);
      w3 = runStore.persist(r);
    }
    return res;
  };
  const { beginSharedWrite, notifyIfSettled } = createRunMonitor({ isDisposed: () => false,
    runs: runStore.runs, projectWorker: runStore.projectWorker });
  const runtime = createResearchRuntime({
    store: flakyStore, persist: runStore.persist, ensure: runStore.ensure, beginSharedWrite, notifyIfSettled,
    bindings: { closeRun() {} },
    sessionCleanup: { closeRun: async () => {}, retireEntries: async () => {} },
    sessions: { stop: async () => {} },
  });
  const callPromise = runtime.coreCall(r, { role: 'worker', projectId: r.meta.projectId, runId: r.meta.runId,
    workerId: r.meta.workerId, author: 'Iris' }, 'fact_submit', { objective_id: 'obj-1', statement: 'A.', proof: 'Fixture.' });
  await t.waitFor(() => assert.ok(w2 && w3));
  await new Promise(resolve => setImmediate(resolve));
  clearGate.resolve();
  await w2;
  await w3;
  await assert.rejects(callPromise, { code: 'EIO' });
  await r.finishing?.catch(() => {});
  const disk = await baseStore.readJson('research/runs/run-core-1/run.json');
  assert.equal(disk.pendingMutations.length, 1);
  assert.equal(r.meta.pendingMutations.length, 1);
});
