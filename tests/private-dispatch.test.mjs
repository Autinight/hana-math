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
import { createDirections } from '../packages/hana-math/research/directions.mjs';
import { createResearchRunStore } from '../packages/hana-math/research/run-store.mjs';
import { fixture, defer, origin } from './helpers/project-service-fixture.mjs';

const directorAccess = { withStaffingDirector(ctx, run) {
  assert.equal(ctx.sessionPath, origin.sessionPath);
  return run({ agentId: 'director', revision: 1 }, async () => true);
} };
const operator = { actor: 'operator', guard() {} };
const task = 'Check $P(x)$ for all $x$ such that $x\\ne 0$.\n  末句　\n';
const model = { provider: 'fixture-provider', id: 'fixture-model' };
async function setup(t, behavior = {}, capacity = 4) {
  const f = await fixture(t, { privatePool: true, recoveryIdle: true, directorAccess, ...behavior });
  const pool = createPrivatePool(f.sdk);
  const profiles = {};
  for (const [romanName, cost] of Object.entries({ Talent: 3, Iris: 1, Rowan: 1, Sage: 1 })) {
    profiles[romanName] = await pool.saveProfile({ expectedRevision: 0,
      changes: { romanName, displayName: '不公开', model, cost } }, operator);
  }
  const { projectId, context } = await f.create({ problem: 'Research $P$.', researchers: Object.keys(profiles), capacity });
  const command = args => f.service.teamCommand(args, context);
  const status = () => f.service.status(projectId, context);
  const member = async name => (await status()).researchers.find(r => r.romanName === name);
  const spawn = async (name, extra = {}) => ({ action: 'spawn', researcher: name, decision: (await member(name)).decision, task, ...extra });
  const stop = async name => ({ action: 'stop', ...(name ? { researcher: name, decision: (await member(name)).stopDecision }
    : { all: true, decision: (await status()).stopAllDecision }) });
  const read = async name => JSON.parse(await fs.readFile(path.join(f.dataDir, name)));
  const meta = () => read('research/projects/' + projectId + '/project.json');
  const ledger = () => read(POOL_ROOT + '/index.json');
  const file = name => path.join(f.dataDir, 'context/projects', projectId, 'workers', profiles[name].profileId, 'TASK.md');
  return { f, pool, profiles, projectId, context, command, status, member, spawn, stop, meta, ledger, file };
}

test('D11–14 one decision starts once, preserves the exact task and rejects conflicting content and legacy authority', async t => {
  const h = await setup(t);
  const { f, projectId, context, profiles, spawn, status, command, stop } = h;
  const input = await spawn('Iris');
  assert.ok(input.decision);
  await assert.rejects(f.service.teamCommand(input, origin), { code: 'PROJECT_MAIN_DENIED' });
  for (const extra of [{ model }, { thinkingLevel: 'low' }, { workerId: 'worker-1' }]) {
    await assert.rejects(command({ ...input, ...extra }), { code: 'PROJECT_INVALID_INPUT' });
  }
  const results = await Promise.all([command(input), command(input)]);
  assert.equal(f.calls.starts.length, 1, JSON.stringify(results));
  assert.equal(results.filter(x => x.replayed === true).length, 1);
  assert.equal(results.find(x => !x.replayed).state, 'started');
  assert.equal((await status()).remaining, 3);
  assert.equal(await fs.readFile(h.file('Iris'), 'utf8'), task);
  await assert.rejects(command({ ...input, task: 'Other' }), { code: 'POOL_DECISION_CONFLICT' });
  await assert.rejects(f.service.start({ projectId }, context), { code: 'POOL_LEGACY_DENIED' });
  await assert.rejects(f.service.assign({ task }, context), { code: 'POOL_LEGACY_DENIED' });
  await assert.rejects(f.service.stop({ projectId }, context), { code: 'POOL_LEGACY_DENIED' });
  for (const action of ['wait', 'continue_work']) await assert.rejects(f.service.mainGoal(action, { projectId }, context), { code: 'PROJECT_TOOL_DENIED' });
  const ledger = await h.ledger(), meta = await h.meta(), lease = ledger.reservations[input.decision];
  assert.equal(lease.person, profiles.Iris.profileId);
  assert.equal(lease.attempt, meta.researchers[0].lastRun);
  assert.equal(lease.sha256, meta.researchers[0].assignment.sha256);
  assert.doesNotMatch(JSON.stringify([await status(), results, await f.service.list(origin)]), /不公开|person-|worker-1|fixture-provider|fixture-model|thinkingLevel|enabledWorkerIds|saved-main/);
  assert.doesNotMatch(JSON.stringify([ledger, meta]), /opaque-main-token/);
  assert.equal((await command(await stop('Iris'))).remaining, 4);
  assert.equal((await command(input)).state, 'settled');
  assert.equal((await command(await spawn('Iris'))).version, 2);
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
  const input = await h.spawn('Iris');
  const { revision } = await h.status();
  await h.f.service.privateProjectSettings('authorize', { projectId: h.projectId, researchers: ['Iris', 'Talent'],
    capacity: 4, expectedRevision: revision }, () => {});
  assert.equal((await h.command(input)).state, 'started');
  await assert.rejects(h.command(await h.spawn('Talent')), { code: 'MODEL_NOT_AVAILABLE' });
  assert.equal((await h.status()).remaining, 3);
  assert.equal(h.f.calls.starts.length, 1);
});

test('A06 display edits do not change authorization or invalidate a spawn or a stop', async t => {
  const h = await setup(t), { profileId } = h.profiles.Iris;
  const rename = (expectedRevision, displayName) => h.pool.saveProfile({ profileId, expectedRevision, changes: { displayName } }, operator);
  const before = await h.status();
  const spawn = await h.spawn('Iris');
  const edited = await rename(1, '本地显示名');
  assert.equal((await h.status()).revision, before.revision);
  assert.equal((await h.command(spawn)).state, 'started');
  const stop = await h.stop('Iris');
  await rename(edited.revision, '另一个显示名');
  assert.equal((await h.command(stop)).state, 'settled');
  assert.equal(h.f.calls.stops.length, 1);
});

test('D21–24 J01 reservations charge once, delivery, pending verifier and cleanup never mint capacity', async t => {
  const h = await setup(t);
  const { f, spawn, command, status, stop, member } = h;
  assert.equal((await command(await spawn('Iris'))).remaining, 3);
  const oldStop = await stop('Iris');
  assert.equal((await command(await spawn('Rowan'))).remaining, 2);
  const rejected = await spawn('Talent');
  const refusal = await command(rejected);
  assert.deepEqual(refusal, { researcher: 'Talent', state: 'refused', code: 'POOL_INSUFFICIENT_CAPACITY', remaining: 2, cost: 3, capacity: 4 });
  await assert.rejects(fs.stat(h.file('Talent')), { code: 'ENOENT' });
  assert.equal(f.calls.starts.length, 2);
  const advice = { action: 'steer', researcher: 'Iris', decision: (await member('Iris')).decision, guidance: 'Test $x=0$.' };
  assert.equal((await command(advice)).state, 'accepted');
  assert.equal((await command(advice)).replayed, true);
  assert.equal(f.calls.guidance.length, 1);
  assert.equal((await member('Iris')).version, 1);
  assert.equal(await fs.readFile(h.file('Iris'), 'utf8'), task);
  const iris = [...f.jobs.values()][0];
  iris.verifiedFactIds = ['0123456789abcdef'];
  iris.candidateSettlement = { state: 'pending' };
  iris.cleanupPending = true;
  assert.equal((await status()).remaining, 2);
  assert.equal((await command(oldStop)).state, 'stop-requested');
  assert.equal(f.calls.stops.length, 1);
  assert.equal((await status()).remaining, 2);
  iris.candidateSettlement = null;
  assert.equal((await status()).remaining, 2);
  iris.cleanupPending = false;
  assert.equal((await status()).remaining, 3);
  assert.deepEqual(await command(rejected), { ...refusal, replayed: true });
  assert.equal((await command(await spawn('Talent'))).remaining, 0);
  assert.equal((await command(await stop('Rowan'))).remaining, 1);
  assert.equal((await command(await stop())).remaining, 4);
  assert.equal((await f.service.mainGoal('status', {}, h.context)).state, 'active');
});

test('D23 an older recovery cannot clear a newer failed settlement on a fresh project', async t => {
  const h = await setup(t), { f, projectId } = h;
  const iris = await h.spawn('Iris'), rowan = await h.spawn('Rowan');
  await h.command(iris);
  const [first] = f.jobs.values();
  const end = run => Object.assign(run, { state: 'finished', coordinatorActive: false });
  end(first);
  assert.ok((await h.status()).unconfirmedResults);
  const dir = path.join(f.dataDir, 'research/runs', first.runId);
  const request = JSON.parse(await fs.readFile(path.join(f.dataDir, POOL_ROOT, 'requests', projectId, iris.decision + '.json')));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'run.json'), JSON.stringify({ ...first, schemaVersion: 2, assignmentVersion: 1,
    privateAssignment: { ...request.snapshot, goalId: request.goalId, romanName: 'Iris' }, submissions: [] }));
  const entered = defer(), release = defer();
  f.research.readProjectWorkerDiagnostic = async (...args) => {
    delete f.research.readProjectWorkerDiagnostic;
    entered.resolve(); await release.promise;
    return f.research.projectWorkerDiagnostic(...args);
  };
  const earlier = h.status();
  try {
    await entered.promise;
    await h.command(rowan);
    const repaired = await h.status();
    assert.equal(repaired.outstanding?.[0].researcher, 'Iris');
    assert.equal(repaired.unconfirmedResults, undefined);
    end([...f.jobs.values()][1]);
    assert.ok((await h.status()).unconfirmedResults);
  } finally { release.resolve(); }
  const state = await earlier;
  assert.equal(state.outstanding?.[0].researcher, 'Iris');
  assert.ok(state.unconfirmedResults);
  assert.ok((await h.status()).unconfirmedResults);
});

test('D12 D24 concurrent claims for the last point have one winner even before TASK write', async t => {
  const gate = defer(), entering = defer();
  const h = await setup(t, { prepareResearcher: async () => { entering.resolve(); await gate.promise; } }, 1);
  const [a, b] = await Promise.all([h.spawn('Iris'), h.spawn('Sage')]);
  const intent = h.command(a);
  try {
    await entering.promise;
    await h.pool.saveProfile({ profileId: h.profiles.Iris.profileId, expectedRevision: 1, changes: { displayName: '启动中更名' } }, operator);
    assert.equal((await h.command(b)).code, 'POOL_INSUFFICIENT_CAPACITY');
    assert.equal((await h.command(a)).replayed, true);
    assert.equal(h.f.calls.starts.length, 0);
    await assert.rejects(fs.stat(h.file('Sage')), { code: 'ENOENT' });
    await assert.rejects(h.command({ ...a, task: 'Substitute' }), { code: 'POOL_DECISION_CONFLICT' });
  } finally { gate.resolve(); }
  assert.equal((await intent).state, 'started');
  assert.equal((await h.status()).remaining, 0);
  assert.equal(await fs.readFile(h.file('Iris'), 'utf8'), task);
});

test('D41–43 invalid scopes never stop work, one delayed command cannot affect a later run', async t => {
  const h = await setup(t);
  await h.command(await h.spawn('Iris'));
  await h.command(await h.spawn('Rowan'));
  const stop = await h.stop('Rowan'), all = await h.stop();
  const advice = { action: 'steer', researcher: 'Rowan', decision: (await h.member('Rowan')).decision, guidance: 'Earlier task.' };
  for (const extra of [{ researcher: null }, { researcher: '' }, { researcher: 'Ghost' }, { all: true }, { all: false },
    { researcher: undefined, force: true }, { researcher: null, all: null }, { researcher: 'Iris' }]) {
    await assert.rejects(h.command({ ...stop, ...extra }));
  }
  assert.equal(h.f.calls.stops.length, 0);
  const prior = [...h.f.jobs.values()][1];
  Object.assign(prior, { state: 'finished', coordinatorActive: false });
  assert.equal((await h.command(await h.spawn('Rowan'))).version, 2);
  for (const late of [stop, all, advice]) await assert.rejects(h.command(late), { code: 'POOL_DECISION_STALE' });
  assert.equal(h.f.calls.guidance?.length ?? 0, 0);
  assert.equal(h.f.calls.stops.length, 0);
  const next = await h.stop('Iris');
  await h.command(next); await h.command(next);
  assert.equal(h.f.calls.stops.length, 1);
  assert.equal((await h.member('Rowan')).status, 'started');
});

for (const actor of ['operator', 'Main']) {
  test(`D43 ${actor} retries unconfirmed stops but not delivered ones`, async t => {
    const h = await setup(t, { roundBoundaryStop: true });
    const { f, projectId } = h;
    await h.command(await h.spawn('Iris'));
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
    const request = await h.stop('Iris');
    const send = input => actor === 'Main' ? h.command(input) : f.service.stop({ projectId, researcher: 'Iris' }, origin);
    await send(request);
    assert.equal((await h.member('Iris')).stop, 'requested');
    await send(request);
    assert.equal(attempts, 2);
    assert.equal((await h.member('Iris')).stop, 'requested');
    const retry = await h.stop('Iris');
    await send(retry);
    assert.equal((await h.member('Iris')).stop, 'delivered');
    await send(retry);
    await send(await h.stop('Iris'));
    assert.equal(attempts, 3);
    assert.equal((await h.status()).remaining, 3);
  });

  test(`D43 ${actor} retries a failed force escalation despite a graceful receipt`, async t => {
    const h = await setup(t, { roundBoundaryStop: true });
    const { f, projectId } = h;
    await h.command(await h.spawn('Iris'));
    await h.command(await h.stop('Iris'));
    const stop = f.research.stopProjectWorker;
    f.research.stopProjectWorker = async () => { throw new Error('Force not received'); };
    const force = async () => actor === 'Main' ? h.command({ ...await h.stop('Iris'), force: true })
      : f.service.stop({ projectId, researcher: 'Iris', force: true }, origin);
    await force();
    assert.equal((await h.member('Iris')).stop, 'requested');
    f.research.stopProjectWorker = stop;
    await force();
    assert.equal((await h.status()).remaining, 4);
    assert.deepEqual(f.calls.stops.map(s => s.options.force), [false, true]);
  });
}

test('D43 retrying stop all only reaches the unconfirmed original attempt', async t => {
  const h = await setup(t), { f } = h;
  await h.command(await h.spawn('Iris'));
  await h.command(await h.spawn('Rowan'));
  const [iris, rowan] = f.jobs.values();
  const stop = f.research.stopProjectWorker;
  f.research.stopProjectWorker = (pid, id, options) => {
    if (id === rowan.runId) throw new Error('Not received');
    return stop(pid, id, options);
  };
  const request = { ...await h.stop(), force: true };
  assert.deepEqual((await h.command(request)).pending, [{ researcher: 'Rowan', state: 'requested' }]);
  f.research.stopProjectWorker = stop;
  await h.command(await h.spawn('Iris'));
  const retried = await h.command(request);
  assert.equal(retried.replayed, true);
  assert.equal(retried.state, 'settled');
  assert.deepEqual(f.calls.stops.map(s => s.runId), [iris.runId, rowan.runId]);
  assert.equal((await h.member('Iris')).status, 'started');
});

test('D22 D44 stop all includes pending targets without sending the same stop again', async t => {
  const h = await setup(t, { roundBoundaryStop: true });
  await h.command(await h.spawn('Iris'));
  await h.command(await h.spawn('Rowan'));
  const stop = await h.stop('Iris');
  const advice = { action: 'steer', researcher: 'Iris', decision: (await h.member('Iris')).decision, guidance: 'Earlier task.' };
  await h.command(stop);
  await assert.rejects(h.command(advice), { code: 'POOL_STOP_REQUESTED' });
  assert.equal(h.f.calls.guidance?.length ?? 0, 0);
  const all = await h.stop();
  assert.equal((await h.command(all)).pending.length, 2);
  assert.equal(h.f.calls.stops.length, 2);
  const [iris, rowan] = [...h.f.jobs.values()];
  Object.assign(iris, { state: 'stopped', coordinatorActive: false, handoffRecorded: true });
  assert.equal((await h.status()).remaining, 3);
  assert.deepEqual(await h.command(stop), {
    researcher: 'Iris', settled: ['Iris'], pending: [], state: 'settled', replayed: true,
  });
  const partial = await h.command(all);
  assert.deepEqual(partial.settled, ['Iris']);
  assert.deepEqual(partial.pending, [{ researcher: 'Rowan', state: 'delivered' }]);
  Object.assign(rowan, { state: 'stopped', coordinatorActive: false });
  assert.equal((await h.status()).remaining, 4);
  const completed = await h.command(all);
  assert.deepEqual(completed.settled, ['Iris', 'Rowan']);
  assert.equal(completed.remaining, 4);
  await h.command(await h.spawn('Rowan'));
  assert.deepEqual(await h.command(all), completed);
  assert.equal(h.f.calls.stops.length, 2);
  assert.equal((await h.status()).remaining, 3);
});

test('H4 steering rejects a stale run before admission, not a lost reply after admission', async t => {
  const h = await setup(t);
  await h.command(await h.spawn('Iris'));
  const [job] = h.f.jobs.values();
  const store = createResearchRunStore({ isDisposed: () => false });
  const { steerProjectWorker } = createDirections(store);
  h.f.research.steerProjectWorker = steerProjectWorker;
  const steer = async () => h.command({ action: 'steer', researcher: 'Iris', decision: (await h.member('Iris')).decision, guidance: 'Check equality.' });
  const stale = { researcher: 'Iris', state: 'undelivered', code: 'POOL_DECISION_STALE' };
  assert.deepEqual(await steer(), stale);
  const meta = { ...job, privateAssignment: { kind: 'goal', attempt: job.runId }, assignmentVersion: 1, deadlineAt: null };
  const run = { meta, controller: new AbortController(), acceptingDirections: true };
  for (const blocked of [{ projectId: 'another' }, { finalizing: true }, { state: 'finished' }, { deadlineAt: 0 },
    { resourceBlocked: true }, { runtimeCleanupPending: true }]) {
    store.runs.set(job.runId, { ...run, meta: { ...meta, ...blocked } });
    assert.deepEqual(await steer(), stale);
  }
  for (const blocked of [{ persistenceFailed: true }, { roundScope: { controller: { signal: AbortSignal.abort() } } }]) {
    store.runs.set(job.runId, { ...run, ...blocked });
    assert.deepEqual(await steer(), stale);
  }
  for (const code of ['RUN_INACTIVE', 'PROJECT_MAIN_DENIED']) {
    store.runs.set(job.runId, { ...run });
    h.f.research.steerProjectWorker = (input, options) => {
      steerProjectWorker(input, options);
      throw Object.assign(new Error('Reply lost'), { code });
    };
    assert.equal((await steer()).state, 'unconfirmed');
    h.f.research.steerProjectWorker = steerProjectWorker;
    assert.equal((await steer()).code, 'POOL_GUIDANCE_PENDING');
  }
});

test('H4 Main losing authority after the claim rejects steering without sending', async t => {
  const h = await setup(t);
  const spawn = await h.spawn('Iris');
  await h.command(spawn);
  const change = { action: 'steer', researcher: 'Iris', decision: (await h.member('Iris')).decision, reassign: true, task: 'Next task.' };
  const { sessions } = h.f.sdk, main = h.f.host.get(h.context.sessionPath);
  const get = sessions.get;
  sessions.get = async input => {
    if ((await h.ledger()).reservations[spawn.decision].change === change.decision) main.lifecycle = 'archived';
    return get(input);
  };
  const result = await h.command(change);
  sessions.get = get; main.lifecycle = 'active';
  assert.deepEqual(result, { researcher: 'Iris', state: 'undelivered', code: 'POOL_DECISION_STALE' });
  assert.deepEqual(await h.command(change), { ...result, replayed: true });
  assert.equal(h.f.calls.guidance?.length ?? 0, 0);
});

test('H4 a failed steering admission cannot strand a pending switch or obscure an earlier confirmation', async t => {
  const h = await setup(t);
  await h.command(await h.spawn('Iris'));
  const change = async task => ({ action: 'steer', researcher: 'Iris', decision: (await h.member('Iris')).decision, reassign: true, task });
  const first = await change('Never confirmed.');
  h.f.research.steerProjectWorker = async () => { throw new Error('Lost admission receipt'); };
  assert.equal((await h.command(first)).state, 'unconfirmed');
  assert.equal((await h.member('Iris')).reassignment, undefined);
  assert.equal((await h.command(first)).replayed, true);
  h.f.research.steerProjectWorker = async (_input, options) => {
    await options.switchTask(() => true);
    await options.confirm('delivered');
    return { state: 'pending' };
  };
  const second = await change('New objective.');
  const result = await h.command(second);
  assert.deepEqual([result.state, result.version], ['delivered', 2]);
  assert.deepEqual(await h.command(second), { ...result, replayed: true });
  assert.equal((await h.member('Iris')).version, 2);
  assert.equal((await h.command(first)).state, 'unconfirmed');

  let receipt;
  h.f.research.steerProjectWorker = async (_input, options) => {
    await options.switchTask(() => true);
    receipt = options.confirm;
    throw new Error('Reply lost after installing the task');
  };
  const third = await change('Final objective.');
  const late = await h.command(third);
  assert.deepEqual([late.state, late.version], ['unconfirmed', 3]);
  assert.equal((await h.member('Iris')).version, 3);
  await receipt('delivered');
  assert.deepEqual(await h.command(third), { ...late, state: 'delivered', replayed: true });
});

test('a refused lease commit leaves the assigned files and version available to the next decision', async t => {
  const h = await setup(t);
  await h.command(await h.spawn('Iris'));
  const files = [h.file('Iris'), path.join(path.dirname(h.file('Iris')), 'project-workspace.json')];
  const identities = () => Promise.all(files.map(async file => (await fs.stat(file)).ino));
  const before = await identities();
  const first = await h.meta();
  const change = async task => h.command({ action: 'steer', researcher: 'Iris',
    decision: (await h.member('Iris')).decision, reassign: true, task });
  h.f.research.steerProjectWorker = async (_, options) => {
    await options.switchTask(() => true);
    return options.confirm('delivered');
  };
  const rename = syncFs.renameSync;
  let failed = false;
  const hook = t.mock.method(syncFs, 'renameSync', (from, to) => {
    if (!failed && to.endsWith(POOL_ROOT + '/index.json') && Object.values(JSON.parse(syncFs.readFileSync(from)).reservations)[0]?.switching) {
      failed = true;
      throw Object.assign(new Error('Stopped at commit'), { code: 'POOL_DECISION_STALE' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try { assert.equal((await change('Rejected.')).state, 'undelivered'); }
  finally { hook.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(failed);
  assert.deepEqual(await identities(), before);
  const current = await h.meta();
  assert.deepEqual(current.researchers, first.researchers);
  assert.deepEqual(current.assignmentHistory, first.assignmentHistory);
  assert.equal((await change('Accepted.')).version, 2);
});

test('D43 operator stop targets the queued assignment without stopping its settled predecessor', async t => {
  const h = await setup(t);
  await h.command(await h.spawn('Iris'));
  const [first] = h.f.jobs.values();
  Object.assign(first, { state: 'finished', coordinatorActive: false });
  const iris = await h.spawn('Iris'), rowan = await h.spawn('Rowan');
  const entered = defer(), release = defer();
  h.f.behavior.prepareResearcher = async ({ profile }) => {
    if (profile.romanName === 'Rowan') { entered.resolve(); await release.promise; }
  };
  const other = h.command(rowan);
  await entered.promise;
  const queued = h.command(iris);
  try {
    await t.waitFor(async () => assert.ok((await h.ledger()).reservations[iris.decision]));
    const stopped = await h.f.service.stop({ projectId: h.projectId, researcher: 'Iris' }, origin);
    assert.equal(stopped.remaining, 2);
    assert.equal(stopped.researchers.find(r => r.romanName === 'Iris').status, 'stopping');
    assert.equal(h.f.calls.stops.length, 0);
  } finally { release.resolve(); }
  assert.equal((await other).state, 'started');
  assert.equal((await queued).state, 'not-started');
  assert.equal(h.f.calls.starts.length, 2);
  assert.equal((await h.status()).remaining, 3);
});

test('D43 a revoked assignment receives the operator stop at late publication, despite a new namesake', async t => {
  const gate = defer(), started = defer();
  const h = await setup(t, { onStart: started.resolve, startGate: gate, roundBoundaryStop: true });
  const { f, pool, projectId, profiles } = h;
  const launch = h.command(await h.spawn('Iris'));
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
  assert.equal((await launch).state, 'stop-requested');
  assert.deepEqual(f.calls.stops.map(x => x.runId), [runId]);
  assert.equal((await h.command(await h.spawn('Iris'))).state, 'started');
  assert.equal((await h.status()).remaining, 2);
  Object.assign(f.jobs.get(runId), { state: 'stopped', coordinatorActive: false });
  assert.equal((await h.status()).remaining, 3);
  assert.equal((await h.member('Iris')).status, 'started');
  assert.equal(f.calls.stops.length, 1);
  assert.equal((await f.service.stop({ projectId, force: true }, origin)).remaining, 4);
  assert.equal(f.calls.stops.length, 2);
  assert.notEqual(f.calls.stops[1].runId, runId);
});

test('D44 completed Goal cleanup and automatic restart permission are independent', async t => {
  const { f, command, spawn, context, projectId } = await setup(t, { roundBoundaryStop: true });
  await command(await spawn('Iris'));
  const { goalId, generation } = await f.service.mainGoal('status', {}, context);
  const completed = await f.service.mainGoal('complete', { projectId, goalId, generation, factIds: ['a'.repeat(16)] }, context);
  assert.equal(completed.state, 'completed');
  await f.service.stop({ projectId, researcher: 'Iris' }, origin);
  assert.equal(f.calls.stops.length, 1);
  const [run] = f.jobs.values();
  Object.assign(run, { state: 'stopped', coordinatorActive: false });
  delete run.cleanupPending;
  const goal = () => f.service.goal('status', { projectId }, origin);
  assert.equal((await goal()).workerStopReconciliation?.state, 'unknown');
  run.cleanupPending = false;
  assert.equal((await goal()).workerStopReconciliation.state, 'settled');
  const doctor = await f.service.doctor({ projectId }, origin);
  assert.ok(!doctor.issues.includes('PROJECT_DOCTOR_GOAL_UNSETTLED'));
  assert.equal(doctor.goal.state, 'completed');
  assert.equal(doctor.goal.cleanupPending, false);
  assert.equal(doctor.goal.restartAuthorization, 'none');
});

test('D14 D43 late run receipt inherits exactly the requested stop after acceptance timeout', async t => {
  const gate = defer(), started = defer();
  const h = await setup(t, { timeouts: { controlMs: 500 }, onStart: id => started.resolve(id), startGate: gate });
  const input = await h.spawn('Iris'), intent = h.command(input);
  const id = await started.promise;
  try {
    assert.equal((await intent).state, 'started');
    assert.equal((await h.command(input)).replayed, true);
    assert.equal((await h.command(await h.stop('Iris'))).state, 'stop-requested');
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
    const request = await h.spawn('Iris');
    const files = ['research/projects/' + projectId + '/project.json', POOL_ROOT + '/index.json',
      POOL_ROOT + '/requests/' + projectId + '/' + request.decision + '.json'].map(name => path.join(f.dataDir, name));
    const retire = () => f.service.researcher('retire', { romanName: 'Iris', expectedRevision: 1 }, origin);
    const launch = h.command(request);
    let checkpoint;
    try {
      await entered.promise;
      await assert.rejects(retire(), { code: 'POOL_PROFILE_BUSY' });
      checkpoint = await Promise.all(files.map(file => fs.readFile(file)));
    } finally { release.resolve(); }
    const receipt = await launch;
    await f.service.dispose();
    if (declined) {
      assert.equal(receipt.state, 'not-started');
      checkpoint[2] = await fs.readFile(files[2]);
    }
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
    await f.service.goal('resume', { projectId }, origin);
    assert.equal(f.calls.starts.length, Number(sent));
    const fresh = await h.spawn(sent ? 'Sage' : 'Iris', { task: 'Fresh task.' });
    assert.notEqual(fresh.decision, request.decision);
    assert.equal((await h.command(fresh)).state, 'started');
    assert.equal(f.calls.starts.length, Number(sent) + 1);
    assert.equal((await h.status()).remaining, state.remaining - 1);
  });
}

test('D23 parent and child recover the shared balance even if only the parent is queried', async t => {
  const h = await setup(t);
  const { f, projectId } = h;
  await h.pool.saveProfile({
    profileId: h.profiles.Iris.profileId, expectedRevision: h.profiles.Iris.revision, changes: { cost: 2 },
  }, operator);
  const child = await f.create({ problem: 'Child', startGoal: false });
  await h.pool.authorize({ projectId: child.projectId, expectedRevision: 0, researchers: ['Sage'] },
    { ...operator, actor: 'delegate', parentProjectId: projectId, async recheck() {} });
  await f.service.goal('start', { projectId: child.projectId, authorized: true }, origin);
  assert.equal((await h.command(await h.spawn('Iris'))).remaining, 2);
  const row = (await f.service.status(child.projectId, child.context)).researchers[0];
  const started = await f.service.teamCommand({
    action: 'spawn', researcher: 'Sage', decision: row.decision, task: 'Child task.',
  }, child.context);
  assert.equal(started.remaining, 1);
  const [parentRun, childRun] = [...f.jobs.values()];
  parentRun.cleanupPending = childRun.cleanupPending = true;
  await f.service.dispose();
  await f.open();
  const restored = await h.status();
  assert.equal(restored.remaining, 1);
  assert.ok(!JSON.stringify(restored).includes('Child task.'));
  assert.equal(f.calls.starts.length, 2);
  childRun.cleanupPending = false;
  assert.equal((await h.status()).remaining, 2);
  assert.equal((await f.service.status(child.projectId, child.context)).remaining, 2);
  parentRun.cleanupPending = false;
  assert.equal((await f.service.status(child.projectId, child.context)).remaining, 4);
});

test('D12–24 pre-admission rejection releases, unknown startup keeps its reservation across replay', async t => {
  const h = await setup(t, { admissionError: 'WORKER_BUSY' });
  const a = await h.spawn('Iris');
  assert.equal((await h.command(a)).state, 'not-started');
  assert.equal((await h.status()).remaining, 4);
  h.f.behavior.admissionError = null;
  h.f.behavior.startError = true;
  h.f.behavior.startErrorCode = 'WORKER_BUSY';
  const b = await h.spawn('Iris');
  assert.notEqual(b.decision, a.decision);
  assert.notEqual((await h.command(b)).state, 'not-started');
  assert.equal((await h.status()).remaining, 3);
  assert.equal((await h.command(b)).replayed, true);
  assert.equal(h.f.calls.starts.length, 2);
});

test('H4 authority.recheck non-allowlisted failure still returns undelivered before steer admission', async t => {
  const h = await setup(t);
  const spawn = await h.spawn('Iris');
  await h.command(spawn);
  const change = { action: 'steer', researcher: 'Iris', decision: (await h.member('Iris')).decision, reassign: true, task: 'Next task.' };
  const { sessions } = h.f.sdk, get = sessions.get;
  sessions.get = async input => {
    if ((await h.ledger()).reservations[spawn.decision].change === change.decision) {
      throw Object.assign(new Error('Gone'), { code: 'SESSION_NOT_FOUND' });
    }
    return get(input);
  };
  const result = await h.command(change);
  sessions.get = get;
  assert.deepEqual(result, { researcher: 'Iris', state: 'undelivered', code: 'POOL_DECISION_STALE' });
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
  const event = { kind: 'fact_accepted', projectId: 'project-1', runId: 'run-00000000-0000-0000-0000-000000000001', factId: '0123456789abcdef', statement: 'Claim.' };
  await assert.rejects(results.register(event), { code: 'EIO' });
  const registered = await results.register(event);
  assert.equal(registered.row.source.factId, '0123456789abcdef');
});

test('directions.replace commits run.json via write-then-commit so concurrent persist never leaks v2 on failure', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-directions-commit-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const baseStore = createContextStore(dataDir);
  const firstWrite = defer();
  let calls = 0;
  const flakyStore = {
    ...baseStore,
    async write(name, bytes, replace, mode) {
      if (name.endsWith('/run.json')) {
        calls++;
        if (calls === 1) await firstWrite.promise;
        if (calls === 3) throw Object.assign(new Error('Disk EIO'), { code: 'EIO' });
      }
      return baseStore.write(name, bytes, replace, mode);
    },
  };
  const runStore = createResearchRunStore({ store: flakyStore, isDisposed: () => false });
  const current = {
    id: 'd00000000000000000001', attempt: 'run-1', person: 'person-1', projectId: 'project-1',
    membership: 1, version: 1, taskKey: 'd00000000000000000001', taskSha: 'a'.repeat(64), sha256: 'b'.repeat(64),
  };
  const r = {
    writes: Promise.resolve(),
    meta: {
      runId: 'run-1', projectId: 'project-1', state: 'running',
      privateAssignment: current, assignmentVersion: 1, subgoalId: 'sg-old',
      taskPreview: 'Old task', displayTitle: 'Old display', stopRequested: false, pendingMutations: [],
    },
    current: null, roundSubmission: null, roundFeedback: { note: 'keep' },
    handoffRequested: false, handoffPending: false, operations: new Set(),
  };
  await baseStore.write('research/runs/run-1/run.json', JSON.stringify(r.meta, null, 2) + '\n', true);
  const next = {
    ...current, version: 2, taskKey: 'd00000000000000000002', title: 'New task', subgoalId: 'sg-new',
  };
  const directions = createDirections({
    projectWorker: () => r,
    persist: runStore.persist,
    ensure: () => {},
    coreCall: async () => ({}),
  });

  // Queue w1 (in-flight), then during switchTask a concurrent stop persist w2 queues ahead of failing replace w3.
  const w1 = runStore.persist(r);
  let w2;
  const replacing = directions.replace(r, {
    input: { key: next.taskKey, version: 1, task: 'New task.' },
    assertCurrent: () => {},
    switchTask: async () => {
      r.meta.stopRequested = true;
      w2 = runStore.persist(r);
      return next;
    },
  }, [], () => {});
  await new Promise(resolve => setImmediate(resolve));
  firstWrite.resolve();
  await w1;
  await w2;
  await assert.rejects(replacing, { code: 'EIO' });
  const diskAfterFail = await baseStore.readJson('research/runs/run-1/run.json');
  assert.equal(diskAfterFail.assignmentVersion, 1);
  assert.equal(diskAfterFail.privateAssignment.version, 1);
  assert.equal(diskAfterFail.stopRequested, true);
  assert.equal(r.meta.assignmentVersion, 1);
  assert.equal(r.meta.privateAssignment, current);
  assert.equal(r.meta.subgoalId, 'sg-old');
  assert.equal(r.meta.taskPreview, 'Old task');
  assert.equal(r.meta.displayTitle, 'Old display');
  assert.deepEqual(r.roundFeedback, { note: 'keep' });

  // Succeeding directions.replace commits v2 to both disk and memory.
  r.meta.stopRequested = false;
  await directions.replace(r, {
    input: { key: next.taskKey, version: 1, task: 'New task.' },
    assertCurrent: () => {},
    switchTask: async () => next,
  }, [], () => {});
  const diskAfterOk = await baseStore.readJson('research/runs/run-1/run.json');
  assert.equal(diskAfterOk.assignmentVersion, 2);
  assert.equal(diskAfterOk.privateAssignment.version, 2);
  assert.equal(r.meta.assignmentVersion, 2);
  assert.equal(r.meta.subgoalId, 'sg-new');
  assert.equal(r.roundFeedback, null);
});

test('project store staged save and worker-slots never leak uncommitted mutations into earlier queued saves', async t => {
  const { createProjectStore } = await import('../packages/hana-math/project/store.mjs');
  const { createProjectWorkerSlots } = await import('../packages/hana-math/project/worker-slots.mjs');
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
  const p = ps.wrap({
    projectId: 'project-staged', revision: 1, schemaVersion: 1, state: 'ready',
    worker: { workerId: 'worker-1', assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null },
    workerPolicy: { maxRounds: 3, roundTimeoutSeconds: 600, maxConsecutiveFailures: 2, roundDelaySeconds: 5 },
  });
  await baseStore.write(ps.location(p), JSON.stringify(p.meta, null, 2) + '\n', true);

  // Partial guard on staged save must throw instead of silently ignoring guard/recheck.
  assert.throws(() => ps.save(p, () => {}, () => {}), { code: 'PROJECT_INVALID_INPUT' });

  const slots = createProjectWorkerSlots({
    store: flakyStore,
    contexts: { prepareProjectWorkspace: async () => ({ state: 'ready' }) },
    get: () => p,
    save: ps.save,
    authorize: async () => 'creator',
    live: () => {},
    ready: () => {},
    bounded: promise => promise,
  });

  // w1 in-flight, w2 queued ahead of w3 (setMaxRounds failing with EIO).
  const w1 = ps.save(p);
  const w2 = ps.save(p);
  const w3 = slots.setMaxRounds({ projectId: 'project-staged', maxRounds: 99 }, {});
  firstWrite.resolve();
  await w1;
  await w2;
  await assert.rejects(w3, { code: 'EIO' });
  assert.equal(p.meta.workerPolicy.maxRounds, 3);
  assert.equal((await baseStore.readJson(ps.location(p))).workerPolicy.maxRounds, 3);

  // Same test for configureWorkers: earlier queued save must not write uncommitted worker label.
  const secondGate = defer();
  let cfgCalls = 0;
  flakyStore.write = async (name, bytes, replace, mode) => {
    if (name.endsWith('/project.json')) {
      cfgCalls++;
      if (cfgCalls === 1) await secondGate.promise;
      if (cfgCalls === 3) throw Object.assign(new Error('Transient write failure'), { code: 'EIO' });
    }
    return baseStore.write(name, bytes, replace, mode);
  };
  const c1 = ps.save(p);
  const c2 = ps.save(p);
  const c3 = slots.configureWorkers({ projectId: 'project-staged', workerLabels: { 'worker-1': 'Uncommitted' } }, {});
  secondGate.resolve();
  await c1;
  await c2;
  await assert.rejects(c3, { code: 'EIO' });
  assert.equal(p.meta.worker.label, undefined);
  assert.equal((await baseStore.readJson(ps.location(p))).worker.label, undefined);

  // Guarded staged save enforces guard/recheck without latching persistenceFailed on refusal, and commits on success.
  flakyStore.write = baseStore.write.bind(baseStore);
  flakyStore.writeGuarded = baseStore.writeGuarded.bind(baseStore);
  p.persistenceFailed = false;
  await assert.rejects(
    ps.save(p, meta => { meta.workerPolicy.maxRounds = 12; }, () => { throw Object.assign(new Error('Refused'), { code: 'GUARD_REFUSED' }); }, async () => {}),
    { code: 'GUARD_REFUSED' },
  );
  assert.equal(p.persistenceFailed, false);
  assert.equal(p.meta.workerPolicy.maxRounds, 3);
  let rechecked = 0;
  await ps.save(p, meta => { meta.workerPolicy.maxRounds = 7; }, () => {}, async () => { rechecked++; });
  assert.equal(rechecked, 1);
  assert.equal(p.meta.workerPolicy.maxRounds, 7);
  assert.equal((await baseStore.readJson(ps.location(p))).workerPolicy.maxRounds, 7);

  // Succeeding configureWorkers preserves live worker object identity while updating label.
  const liveWorker = p.meta.worker;
  await slots.configureWorkers({ projectId: 'project-staged', workerLabels: { 'worker-1': 'Algebra' } }, {});
  assert.equal(p.meta.worker, liveWorker);
  assert.equal(p.meta.worker.label, 'Algebra');
  assert.equal((await baseStore.readJson(ps.location(p))).worker.label, 'Algebra');

  // Guarded refusal keeps revision unchanged; concurrent saves write strictly monotonic distinct revisions;
  // pre-write staged throws never touch disk or latch persistenceFailed.
  const revBefore = p.meta.revision;
  await assert.rejects(
    ps.save(p, meta => { meta.workerPolicy.maxRounds = 20; }, () => { throw Object.assign(new Error('Refused'), { code: 'GUARD_REFUSED' }); }, async () => {}),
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
  const pHuge = ps.wrap({
    projectId: 'project-huge', revision: 1, schemaVersion: 1, state: 'ready',
    worker: { workerId: 'worker-1', assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null },
  });
  pHuge.meta.extraBlob = hugePayload;
  await assert.rejects(ps.save(pHuge), { code: 'PROJECT_RECORD_TOO_LARGE' });
  assert.equal(pHuge.persistenceFailed, true);

  // Concurrent setMaxRounds serialize so each call returns the true previousMaxRounds it replaced.
  flakyStore.write = baseStore.write.bind(baseStore);
  const [mr1, mr2] = await Promise.all([
    slots.setMaxRounds({ projectId: 'project-staged', maxRounds: 5 }, {}),
    slots.setMaxRounds({ projectId: 'project-staged', maxRounds: 9 }, {}),
  ]);
  assert.equal(mr1.previousMaxRounds, 7);
  assert.equal(mr2.previousMaxRounds, 5);
  assert.equal(p.meta.workerPolicy.maxRounds, 9);

  // Earlier stop(all, force:false) finishing after a newer stop(force:true) must never downgrade workerStopVersion.
  const stopGate = defer();
  const stopDelivered = [];
  flakyStore.write = async (name, bytes, replace, mode) => {
    if (name.endsWith('/project.json') && JSON.parse(bytes).worker?.stopForce === false) await stopGate.promise;
    return baseStore.write(name, bytes, replace, mode);
  };
  p.meta.worker.start = { state: 'started', runId: 'run-stop-1' };
  p.meta.worker.lastRun = 'run-stop-1';
  p.meta.worker.stopRequested = false;
  p.meta.worker.stopForce = false;
  const stopSlots = createProjectWorkerSlots({
    store: flakyStore,
    research: {
      stopProjectWorker: async (_pid, _rid, opts) => {
        stopDelivered.push(opts?.force === true);
        return { projectId: 'project-staged', runId: 'run-stop-1', workerId: 'worker-1', mode: 'project-worker', state: 'stopped' };
      },
      readProjectWorkerStatus: async () => ({ projectId: 'project-staged', runId: 'run-stop-1', workerId: 'worker-1', mode: 'project-worker', state: 'stopped' }),
    },
    get: () => p,
    projects: new Map([['project-staged', p]]),
    save: ps.save,
    view: () => ({ persistenceFailed: p.persistenceFailed, coreUnsettled: false, workers: [p.meta.worker] }),
    authorize: async () => 'creator',
    openForBusiness: () => {},
    live: () => {},
    ready: () => {},
    bounded: promise => promise,
    isClosing: () => false,
  });
  const firstStop = stopSlots.stopWorkersInternal('project-staged', false);
  await new Promise(resolve => setImmediate(resolve));
  const secondStop = stopSlots.stopWorkersInternal('project-staged', true);
  stopGate.resolve();
  await Promise.all([firstStop, secondStop]);
  assert.deepEqual(stopDelivered, [true]);
});

test('assign commit EIO never leaks assigned state into an earlier queued save', async t => {
  const f = await fixture(t, { workerPolicy: { maxRounds: 3 } });
  const { projectId, context } = await f.create({ problem: 'Assign rollback isolation.', startGoal: true });
  const projectFile = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const gate = defer();
  const realRename = fs.rename;
  let pendingHit = false;
  let commitFailed = false;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === projectFile) {
      const content = JSON.parse(await fs.readFile(from, 'utf8'));
      if (!pendingHit && content.worker?.assignment?.state === 'pending') {
        pendingHit = true;
        await gate.promise;
      } else if (pendingHit && !commitFailed && content.worker?.assignment?.state === 'assigned') {
        commitFailed = true;
        throw Object.assign(new Error('Assign commit EIO'), { code: 'EIO' });
      }
    }
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const assigning = f.service.assign({ task: 'Prove lemma X.' }, context);
    await t.waitFor(() => assert.equal(pendingHit, true));
    const settingRounds = f.service.setMaxRounds({ projectId, maxRounds: 5 }, origin);
    await new Promise(resolve => setImmediate(resolve));
    gate.resolve();
    await settingRounds;
    await assert.rejects(assigning, { code: 'EIO' });
    assert.equal(commitFailed, true);
    const onDisk = JSON.parse(await fs.readFile(projectFile, 'utf8'));
    assert.notEqual(onDisk.worker.assignment.state, 'assigned');
    assert.equal(onDisk.assignmentHistory?.total ?? 0, 0);
    assert.equal(onDisk.workerPolicy.maxRounds, 5);
    const st = await f.service.status(projectId, origin);
    assert.equal(st.worker.assignment.state, 'unknown');
    assert.equal(st.assignmentHistory.recordingComplete, false);
  } finally {
    gate.resolve();
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('concurrent goal(stop) during private launch save never loses stopRequested or degrades workerStop to unknown', async t => {
  const h = await setup(t);
  const { f, projectId, command, spawn, stop } = h;
  // Run once so Iris is already present in p.meta.researchers.
  const first = await spawn('Iris');
  assert.equal((await command(first)).state, 'started');
  assert.equal((await command(await stop('Iris'))).remaining, 4);

  const second = await spawn('Iris');
  const gate = defer();
  const projectFile = path.join(f.dataDir, 'research/projects', projectId, 'project.json');
  const realRename = fs.rename;
  let caughtLaunchWrite = false;
  const hook = t.mock.method(fs, 'rename', async (from, to) => {
    if (!caughtLaunchWrite && to === projectFile) {
      const content = JSON.parse(await fs.readFile(from, 'utf8'));
      if (content.researchers?.some(w => w.start?.decision === second.decision && w.start?.state === 'pending')) {
        caughtLaunchWrite = true;
        await gate.promise;
      }
    }
    return realRename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const launching = command(second);
    await t.waitFor(() => assert.equal(caughtLaunchWrite, true));
    const stopping = f.service.goal('stop', { projectId, force: true }, origin);
    await new Promise(resolve => setImmediate(resolve));
    gate.resolve();
    const [launchResult, stopResult] = await Promise.all([launching, stopping]);
    assert.notEqual(stopResult.workerStop?.state, 'unknown', JSON.stringify(stopResult));
    assert.equal(launchResult.state, 'not-started');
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
      runId: 'run-core-1', projectId: 'project-1', mode: 'project-worker', workerId: 'worker-1',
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
  const runtime = createResearchRuntime({
    store: flakyStore,
    runStore,
    bindings: { closeRun() {} },
    sessionCleanup: { closeRun: async () => {}, retireEntries: async () => {} },
    sessions: { stop: async () => {} },
  });
  const callPromise = runtime.coreCall(r, { role: 'worker', projectId: 'project-1', runId: 'run-core-1', workerId: 'worker-1', author: 'worker-1' }, 'gm_add', { content: 'x' });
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
