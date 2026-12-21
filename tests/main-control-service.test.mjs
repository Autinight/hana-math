import test from 'node:test';
import { createProjectRoster } from '../packages/hana-math/project/roster.mjs';
import assert from 'node:assert/strict';
import { createMainControlService, MAIN_CONTROL_INTERVAL_MS as BEAT, MAIN_CONTROL_AUDIT_MS as AUDIT } from '../packages/hana-math/main-control-service.mjs';

const PROJECT = 'project-opaque', APP = 'hana-math', HANDLER = 'math-project-main-control', BASE = 'research/main-controls';
const PERSON = 'person-' + 'a'.repeat(32);
const BINDING = { privatePool: true, sessionId: 'opaque-main', sessionPath: '/fixture/main.jsonl', agentId: 'saved-main', cwd: '/fixture/project/main', kind: 'math-main', identityConfirmed: true };
const turn = () => new Promise(setImmediate);
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function until(predicate) { for (let i = 0; i < 2000; i++) { if (await predicate()) return; await turn(); } assert.fail('Opaque fixture did not settle'); }
async function flush() { for (let i = 0; i < 12; i++) await turn(); }
function fakeClock(at = 1000000) {
  let value = at, id = 0; const timers = new Map();
  return { now: () => value, setTimeout(fn, ms) { const key = ++id; timers.set(key, { fn, at: value + ms }); return key; }, clearTimeout(key) { timers.delete(key); },
    jump(at) { value = at; }, tick(ms) { value += ms; for (const [key, timer] of [...timers]) if (timer.at <= value && timers.has(key)) { timers.delete(key); timer.fn(); } }, timers };
}
async function fixture(t, behavior = {}, seed = {}) {
  const clock = fakeClock(seed.now), files = new Map(seed.files || []), schedules = new Map(seed.schedules || []), calls = [], callbacks = [], writes = [], releases = [];
  const creator = Object.freeze({ callToken: 'opaque-creator-token', sessionPath: '/fixture/creator.jsonl' });
  const main = Object.freeze({ callToken: 'opaque-main-token', sessionPath: BINDING.sessionPath });
  let listener = null, handler = null, nextSchedule = schedules.size, service;
  const call = (name, input) => { calls.push({ name, input: input === undefined ? undefined : structuredClone(input) }); };
  const directories = [BASE, 'research/main-events/' + PROJECT, 'research/main-events/project-fresh', 'research/main-events/project-second'];
  const store = { async mkdir(name) { assert.ok(directories.includes(name)); },
    async list(name) { assert.ok(directories.includes(name)); return [...files.keys()].filter(k => k.startsWith(name + '/')).map(k => k.slice(name.length + 1)); },
    async readJson(name) { assert.ok(files.has(name)); const record = JSON.parse(files.get(name)); behavior.read?.(record, name); return record; },
    async write(name, packet, replace) { assert.equal(replace, true); const record = JSON.parse(packet); if (behavior.write) await behavior.write(record, name); files.set(name, packet); writes.push(structuredClone(record)); } };
  const row = { ...BINDING, path: BINDING.sessionPath, ownerPluginId: APP, visibility: 'public', namespace: 'home', lifecycle: 'active' };
  const unexpected = name => () => assert.fail('Unexpected live/privileged operation: ' + name);
  const sdk = { dataDir: '/fixture/unused-data',
    sessions: {
      async get(ref) { call('get', ref); assert.equal(ref.sessionId, BINDING.sessionId); if (behavior.get) return behavior.get(ref); return { session: { ...row } }; },
      async list(input) { call('list', input); assert.equal(input.scope, 'own'); return { sessions: [{ ...row }] }; },
      async send(input) { call('send', input); if (behavior.send) return behavior.send(input, calls.filter(c => c.name === 'send').length); return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath }; },
      create: unexpected('sessions.create'), abort: unexpected('sessions.abort'), context: unexpected('sessions.context'), setActiveTools: unexpected('sessions.setActiveTools'),
    },
    tasks: {
      async registerHandler(key, value) { call('registerHandler', { key }); assert.equal(key, HANDLER); handler = value; const dispose = () => call('disposeHandler');
        dispose.ready = Promise.resolve(); dispose.disposeAsync = async () => { await behavior.disposeHandler?.(); dispose(); }; return dispose; },
      async schedule(input) { call('schedule', input); assert.equal(input.scope, 'app'); assert.equal(Object.hasOwn(input, 'callToken'), false); assert.equal(Object.hasOwn(input, 'delivery'), false);
        const record = { ...structuredClone(input), scheduleId: 'alarm-' + (++nextSchedule), pluginId: APP, enabled: true, intervalMs: null };
        schedules.set(record.scheduleId, record); if (behavior.schedule) await behavior.schedule(record); return structuredClone(record); },
      async getSchedule(id) { call('getSchedule', { id }); if (behavior.getSchedule) await behavior.getSchedule(id); return schedules.has(id) ? structuredClone(schedules.get(id)) : null; },
      async unschedule(id) { call('unschedule', { id }); if (behavior.unschedule) await behavior.unschedule(id);
        if (!schedules.delete(id)) throw Object.assign(new Error('Host delete is not idempotent'), { code: 'APP_HOST_ERROR' }); return { ok: true }; },
      create: unexpected('tasks.create'), complete: unexpected('tasks.complete'), fail: unexpected('tasks.fail'),
    },
    bus: { async subscribe(callback, filter) { call('subscribe', filter); assert.equal(filter.sessionPath, BINDING.sessionPath);
      listener = (data, source) => { if (filter.types.includes(data.type)) callback(data, source); };
      if (behavior.subscribe) await behavior.subscribe(callback, filter);
      const dispose = () => { call('unsubscribe'); listener = null; }; dispose.ready = Promise.resolve(); return dispose; } },
  };
  const dependencies = { store, clock,
    captureWorkerStopScope(input) {
      callbacks.push({ name: 'captureWorkerStopScope', input });
      return behavior.capture ? behavior.capture(input) : { targets: [{ workerId: PERSON, runId: null, complete: true }] };
    },
    observeWorkerStopScope(input) {
      callbacks.push({ name: 'observeWorkerStopScope', input });
      if (behavior.observe) return behavior.observe(input);
      return { projectId: input.projectId, targets: input.scope.targets.map(target => ({ ...target, state: 'settled', reasons: [] })) };
    },
    async recoveryReadiness(input) {
      const keys = Object.keys(input).sort();
      assert.ok(
        JSON.stringify(keys) === JSON.stringify(['main', 'projectId'])
        || (input.allowBusyMain === true && JSON.stringify(keys) === JSON.stringify(['allowBusyMain', 'main', 'projectId'])),
      );
      callbacks.push({ name: 'recoveryReadiness', input: structuredClone(input) });
      if (behavior.recoveryReadiness) return behavior.recoveryReadiness(input);
      return { ready: true };
    },
    async authorize(ctx, input) { callbacks.push({ name: 'authorize', ctx, input }); assert.equal(Object.hasOwn(input, 'actor'), false);
      if (behavior.authorize) await behavior.authorize(ctx, input); return ctx === creator ? 'creator' : ctx === main ? 'main' : 'outsider'; },
    async getMainBinding(ctx, input) { callbacks.push({ name: 'binding', ctx, input });
      assert.ok(ctx === creator || ctx === main);
      if (behavior.getMainBinding) await behavior.getMainBinding(input);
      return { ...BINDING, ...behavior.binding }; },
    async verifyCompletion(ctx, input) { callbacks.push({ name: 'verify', ctx, input }); assert.strictEqual(ctx, main);
      return behavior.verify ? behavior.verify(input) : { verified: true, ...input, pin: { projectId: input.projectId, rootFactIds: input.factIds } }; },
    async pinCompletion(pin) { callbacks.push({ name: 'pin', input: pin }); return { artifactKind: 'independent_result', coversOriginalGoal: false }; },
    async stopWorkers(ctx, input) { callbacks.push({ name: 'stopWorkers', ctx, input }); assert.ok(ctx === creator || ctx === main); return behavior.stopWorkers ? behavior.stopWorkers(input) : { requested: true, cleanupPending: false }; },
  };
  service = await createMainControlService(sdk, { ...dependencies, ...seed.options });
  t.after(async () => { for (const release of releases) release(); await flush(); await service.dispose(); });
  const f = { service, sdk, store, files, schedules, calls, callbacks, writes, clock, creator, main,
    gate() { const gate = deferred(); releases.push(() => gate.resolve()); return gate; },
    status: () => service.status({ projectId: PROJECT }, creator),
    args: s => ({ projectId: PROJECT, goalId: s.goalId, generation: s.generation }),
    count: name => calls.filter(c => c.name === name).length,
    emit(data, source = BINDING.sessionPath) { return listener?.(data, source); },
    end(patch = {}) { const message = { role: 'assistant', stopReason: 'stop' }; Object.defineProperty(message, 'content', { get() { assert.fail('Do not read private message content'); } });
      return listener?.({ type: 'agent_end', messages: [message], ...patch }, BINDING.sessionPath); },
    fire(id, patch = {}) { const record = schedules.get(id); assert.ok(record); return handler.run({ kind: 'schedule', scheduleId: id, input: structuredClone(record.payload), ...patch }); },
    rawHandler: event => handler.run(event),
    async settled() { await until(async () => { const s = await f.status(); return !s.sendInFlight && s.send?.state === 'accepted'; }); await flush(); return f.status(); },
    async start(options = {}) { await service.start({ projectId: PROJECT, authorized: true, ...options }, creator); return f.settled(); },
  };
  return f;
}

test('deferred historical alarm cannot hold startup or fresh admission', { timeout: 4000 }, async t => {
  const before = await fixture(t), freshId = 'project-fresh', key = `${BASE}/${PROJECT}.json`;
  const old = await before.start({ restartAuthorization: { resume: 'preserve-budget' }, maxAutomaticContinues: 3 });
  const image = before.files.get(key), schedules = new Map(before.schedules);
  const staleEvent = { kind: 'schedule', scheduleId: old.alarm.id, input: schedules.get(old.alarm.id).payload };
  await before.service.dispose(); // Retain the pre-disposal crash image, with no live old owner.
  const entered = deferred(), release = deferred(), reads = [];
  const opening = fixture(t, { read: (_row, name) => reads.push(name), async getSchedule(id) {
    if (id === staleEvent.scheduleId) { entered.resolve('historical alarm lookup'); await release.promise; }
  } }, { files: [[key, image]], schedules, options: { deferHistoricalWork: true } });
  try {
    const outcome = await Promise.race([opening.then(() => 'ready'), entered.promise]);
    assert.equal(outcome, 'ready', 'fresh admission must be reachable while the old alarm lookup is held');
    const f = await opening;
    assert.deepEqual(reads, []);
    assert.deepEqual(f.service.monitorLifecycle(PROJECT), { state: 'unknown' });
    assert.equal(f.service.diagnostic(PROJECT).state, 'unknown');
    assert.throws(() => f.service.admit(PROJECT), { code: 'MAIN_CONTROL_WORK_DENIED' });
    assert.equal(f.service.assertAdmission(f.service.admit(freshId)), true);
    assert.deepEqual(before.rawHandler(staleEvent), { status: 'ignored' });
    assert.deepEqual(f.rawHandler(staleEvent), { status: 'ignored' });
    await f.service.activateRestarts();
    const fresh = await f.service.start({ projectId: freshId, authorized: true, maxAutomaticContinues: 2 }, f.creator);
    assert.equal(fresh.state, 'active');
    const freshStatus = () => f.service.status({ projectId: freshId }, f.creator);
    await until(async () => (await freshStatus()).send?.state === 'accepted');
    await f.service.notifyEvent(freshId, syntheticMessage(1, { projectId: freshId }), { confirmRegistration: true });
    await until(async () => (await freshStatus()).continuationBudget.reserved === 1 && f.count('send') === 2);
    assert.deepEqual((await freshStatus()).continuationBudget, { limit: 2, reserved: 1 });
    assert.equal(f.count('schedule'), 1);
    assert.deepEqual(reads, []);
    assert.deepEqual(await f.service.prepareProject(PROJECT), { state: 'loaded' });
    const historical = await f.status();
    assert.equal(historical.managed, true);
    assert.equal(historical.state, 'blocked');
    assert.equal(historical.historicalDeferred, true);
    assert.deepEqual(historical.continuationBudget, old.continuationBudget);
    assert.deepEqual(reads, [key]);
    assert.deepEqual(f.rawHandler(staleEvent), { status: 'ignored' });
    assert.equal(f.count('getSchedule'), 0);
    assert.equal(f.count('unschedule'), 0);
    await f.service.dispose();
    assert.equal(f.files.get(key), image);
    assert.equal(f.calls.some(c => c.name === 'unschedule' && c.input.id === old.alarm.id), false);
  } finally {
    release.resolve();
    await opening;
  }
});

test('deferred resume confirms only its own alarm, fences concurrent requests, and preserves spent budget', { timeout: 4000 }, async t => {
  const before = await fixture(t), sibling = 'project-neighbor', key = `${BASE}/${PROJECT}.json`, otherKey = `${BASE}/${sibling}.json`;
  await before.start({ maxAutomaticContinues: 3 });
  before.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(() => before.count('send') === 2);
  const old = await before.settled(), image = before.files.get(key), schedules = new Map(before.schedules);
  assert.deepEqual(old.continuationBudget, { limit: 3, reserved: 1 });
  const stale = { kind: 'schedule', scheduleId: old.alarm.id, input: schedules.get(old.alarm.id).payload };
  const otherImage = JSON.stringify({ ...JSON.parse(image), projectId: sibling });
  await before.service.dispose();
  const entered = deferred(), release = deferred(), reads = [];
  const f = await fixture(t, { read: (_row, name) => reads.push(name), async getSchedule(id) {
    if (id === old.alarm.id) { entered.resolve(); await release.promise; }
  } }, { options: { deferHistoricalWork: true }, files: [[key, image], [otherKey, otherImage]], schedules });
  const args = { projectId: PROJECT };
  const outsider = { callToken: 'opaque-outsider-token', sessionPath: '/fixture/outsider.jsonl' };
  await assert.rejects(f.service.resume(args, outsider), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(f.service.resume({ ...args, maxAutomaticContinues: 5 }, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  assert.deepEqual(reads, []);
  await assert.rejects(f.service.start({ ...args, authorized: true }, f.creator), { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
  await assert.rejects(f.service.stop(args, f.creator), { code: 'MAIN_CONTROL_HISTORY_DEFERRED' });
  assert.equal(f.files.get(key), image);
  const resumed = f.service.resume(args, f.creator);
  try {
    await Promise.race([entered.promise, resumed.then(() => assert.fail('resume bypassed held schedule lookup'))]);
    await assert.rejects(f.service.resume(args, f.creator), { code: 'MAIN_CONTROL_RESUME_IN_PROGRESS' });
    assert.equal(f.service.assertAdmission(f.service.admit('project-unrelated')), true);
    assert.deepEqual(f.rawHandler(stale), { status: 'ignored' });
    assert.equal(f.count('send'), 0);
    assert.equal(f.files.get(key), image);
  } finally { release.resolve(); await resumed; }
  const active = await f.settled();
  assert.equal(active.state, 'active');
  assert.equal(active.goalId, old.goalId);
  assert.equal(active.generation, old.generation + 1);
  assert.notEqual(active.alarm.token, old.alarm.token);
  assert.deepEqual(active.continuationBudget, old.continuationBudget);
  assert.deepEqual(f.rawHandler(stale), { status: 'ignored' });
  assert.deepEqual(before.rawHandler(stale), { status: 'ignored' });
  assert.deepEqual(f.calls.filter(c => ['getSchedule', 'unschedule'].includes(c.name)), [
    { name: 'getSchedule', input: { id: old.alarm.id } }, { name: 'unschedule', input: { id: old.alarm.id } },
  ]);
  assert.equal(f.count('send'), 1);
  assert.match(f.calls.find(c => c.name === 'send').input.text, /Outstanding events: none/);
  assert.deepEqual(reads, [key]);
  assert.equal(f.files.get(otherKey), otherImage);
});

for (const concern of ['schedule-receipt', 'pending-send', 'dispose']) test(`deferred resume fails closed on ${concern}`, { timeout: 4000 }, async t => {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const old = await before.start({ maxAutomaticContinues: 3 }), meta = JSON.parse(before.files.get(key));
  const schedules = new Map(before.schedules), entered = deferred(), release = deferred();
  if (concern === 'schedule-receipt') schedules.get(old.alarm.id).payload.token = 'foreign-token';
  if (concern === 'pending-send') meta.send.state = 'pending';
  const image = JSON.stringify(meta);
  await before.service.dispose();
  const f = await fixture(t, { async getSchedule() { if (concern === 'dispose') { entered.resolve(); await release.promise; } } },
    { options: { deferHistoricalWork: true }, files: [[key, image]], schedules });
  const result = f.service.resume({ projectId: PROJECT }, f.creator);
  if (concern === 'dispose') try {
    await Promise.race([entered.promise, result.then(() => assert.fail('resume bypassed held schedule lookup'))]);
    await f.service.dispose();
  } finally { release.resolve(); await assert.rejects(result, { code: 'MAIN_CONTROL_DISPOSED' }); }
  else await assert.rejects(result, { code: concern === 'pending-send' ? 'MAIN_CONTROL_SEND_UNSETTLED' : 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED' });
  await f.service.dispose();
  assert.equal(f.files.get(key), image);
  assert.equal(f.count('getSchedule'), concern === 'pending-send' ? 0 : 1);
  for (const name of ['unschedule', 'send', 'schedule', 'subscribe']) assert.equal(f.count(name), 0, name);
});

test('deferred completed Goal remains readable with its original negative archive witness and unchanged journal', async t => {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const s = await before.start({ maxAutomaticContinues: 3 });
  const done = await before.service.complete({ ...before.args(s), factIds: ['0123456789abcdef'] }, before.main);
  const image = before.files.get(key), witness = before.service.dashboardCompletionSeal(PROJECT);
  assert.match(witness, /^[0-9a-f]{64}$/);
  await before.service.dispose();
  const f = await fixture(t, {}, { options: { deferHistoricalWork: true }, files: [[key, image]] });
  assert.deepEqual(f.service.monitorLifecycle(PROJECT), { state: 'unknown' });
  assert.equal(f.service.dashboardCompletionSeal(PROJECT), null);
  const [prepared, other] = await Promise.all([f.service.prepareProject(PROJECT), f.service.prepareProject('project-absent')]);
  assert.deepEqual(prepared, { state: 'loaded' });
  assert.deepEqual(other, { state: 'absent' });
  assert.deepEqual(f.service.monitorLifecycle(PROJECT), { state: 'completed' });
  assert.equal(f.service.dashboardCompletionSeal(PROJECT), witness);
  const historical = await f.status();
  for (const field of ['goalId', 'generation', 'revision', 'completion', 'continuationBudget', 'nextControlAt', 'nextAuditAt']) assert.deepEqual(historical[field], done[field]);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_NOT_RESUMABLE' });
  await f.service.dispose();
  assert.equal(f.files.get(key), image);
  assert.deepEqual(f.calls.map(c => c.name), ['registerHandler', 'disposeHandler']);
});

test('deferred historical Goal can be paused directly without resuming or sending to Main', async t => {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const old = await before.start({ maxAutomaticContinues: 3 });
  const image = before.files.get(key), schedules = new Map(before.schedules);
  await before.service.dispose();
  const f = await fixture(t, {}, { options: { deferHistoricalWork: true }, files: [[key, image]], schedules });
  const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.historicalDeferred, undefined);
  assert.equal(paused.error, null);
  assert.equal(paused.generation, old.generation + 1);
  assert.equal(f.count('send'), 0);
  assert.equal(f.count('schedule'), 0);
  assert.equal(f.count('unschedule'), 1);
  assert.equal(f.service.peekState(PROJECT).state, 'paused');
  assert.equal(f.service.peekState(PROJECT).historicalDeferred, undefined);
  await f.service.dispose();
});

test('explicit creator authorization; real ctx only; public actor/SID/token overrides are rejected without writes', async t => {
  const f = await fixture(t); const valid = { projectId: PROJECT, authorized: true };
  await assert.rejects(f.service.start(valid, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(f.service.start(valid, { ...f.creator }), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(f.service.start({ ...valid, authorized: false }, f.creator), { code: 'MAIN_CONTROL_AUTHORIZATION_REQUIRED' });
  for (const key of ['actor', 'sessionId', 'main', 'context', 'callToken', 'rootTask']) await assert.rejects(f.service.start({ ...valid, [key]: 'forged' }, f.creator), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  assert.equal(f.files.size, 0); assert.equal(f.count('schedule'), 0); assert.equal(f.count('send'), 0);
  const state = await f.start(); assert.equal(state.state, 'active');
  const binding = f.callbacks.find(c => c.name === 'binding'); assert.strictEqual(binding.ctx, f.creator);
  const packet = [...f.files.values()].join(''); assert.doesNotMatch(packet, /opaque-creator-token|opaque-main-token|callToken/);
  await assert.rejects(f.service.start(valid, f.creator), { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
});

test('start delivers strategy once to the saved SID, using steer but no task-delivery semantics', async t => {
  const f = await fixture(t), n = f.clock.now(); const s = await f.start();
  assert.equal('due' in s || 'ack' in s, false);
  assert.equal(s.lastAuditAt, null);
  assert.equal(s.nextControlAt, n + BEAT); assert.equal(s.nextAuditAt, n + AUDIT);
  assert.equal(s.send.state, 'accepted'); assert.equal(f.count('send'), 1);
  const sent = f.calls.find(c => c.name === 'send').input;
  assert.deepEqual(Object.keys(sent).sort(), ['deliverAs', 'sessionId', 'text']); assert.equal(sent.deliverAs, 'steer'); assert.equal(sent.sessionId, BINDING.sessionId);
  assert.doesNotMatch(sent.text, /subagent|agentId|thinkingLevel|review|acknowledge/);
  assert.equal(f.count('subscribe'), 1); assert.equal(f.count('schedule'), 1);
  assert.equal(f.calls.find(c => c.name === 'schedule').input.runAt, n + BEAT);
});

test('a non-Objective binding cannot start a Goal or claim an alarm', async t => {
  const f = await fixture(t, { binding: { privatePool: false } });
  await assert.rejects(f.start(), { code: 'MAIN_CONTROL_BINDING_INVALID' });
  assert.equal(f.files.size, 0); assert.equal(f.count('schedule'), 0); assert.equal(f.count('send'), 0);
});

test('30m/4h deadlines stay anchored; missed periods coalesce once, not across every future boundary', async t => {
  const f = await fixture(t), n = f.clock.now(); await f.start();
  f.emit({ type: 'agent_start' }); await flush(); // Busy main: still the same SID, not a new instance.
  const before = await f.status(); f.clock.jump(n + 2 * AUDIT + 1);
  assert.equal(f.fire(before.alarm.id).status, 'accepted');
  await until(() => f.count('send') === 2); const s = await f.settled();
  assert.equal(s.nextControlAt, n + 2 * AUDIT + BEAT); assert.equal(s.nextAuditAt, n + 3 * AUDIT);
  assert.equal(s.lastAuditAt, n + 2 * AUDIT);
  assert.match(sent(f).at(-1).text, /Strategic review/);
  assert.equal(f.count('unschedule'), 1);
  const current = await f.status(); f.clock.jump(current.nextControlAt + BEAT);
  assert.equal(f.fire(current.alarm.id).status, 'accepted'); assert.equal(f.fire(current.alarm.id).status, 'ignored');
  await until(() => f.count('unschedule') === 2); await flush();
  assert.equal(f.count('send'), 3, 'A new wall-clock boundary renews the review; the same event does not duplicate it');
  const renewed = await f.settled();
  assert.match(sent(f).at(-1).text, /Research review/);
  assert.equal(renewed.nextControlAt, n + 2 * AUDIT + 3 * BEAT);
  assert.equal(renewed.nextAuditAt, n + 3 * AUDIT);
  assert.equal(renewed.lastAuditAt, n + 2 * AUDIT);
});

for (const action of ['pause', 'stop']) for (const outcome of ['accepted', 'unknown']) test(`${action} during send preserves late ${outcome}, never replays or aborts main`, async t => {
  const behavior = {}, f = await fixture(t, behavior), gate = f.gate();
  behavior.send = async () => { await gate.promise; return outcome === 'accepted' ? { accepted: true, sessionPath: BINDING.sessionPath, sessionId: BINDING.sessionId } : {}; };
  await f.service.start({ projectId: PROJECT, authorized: true }, f.creator); await until(() => f.count('send') === 1);
  const state = await f.service[action]({ projectId: PROJECT }, f.creator);
  assert.equal(state.state, action === 'stop' ? 'stopped' : 'paused'); assert.equal(state.goalCleanupPending, true);
  const cleanup = f.calls.find(c => c.name === 'unschedule'); assert.ok(cleanup);
  const inactive = f.writes.find(m => m.state === (action === 'stop' ? 'stopping' : 'paused')); assert.ok(inactive);
  assert.ok(inactive.generation > 1); assert.equal(f.count('unschedule'), 1);
  gate.resolve(); await until(async () => !(await f.status()).sendInFlight); await flush();
  const late = await f.status(); assert.equal(late.lateDelivery.state, outcome); assert.equal(late.send.late, true); assert.equal(f.count('send'), 1);
  f.end(); await flush(); assert.equal(f.count('send'), 1);
  if (action === 'stop') assert.strictEqual(f.callbacks.find(c => c.name === 'stopWorkers').ctx, f.creator);
  if (outcome === 'unknown') {
    const resumed = await f.service.resume({ projectId: PROJECT }, f.creator);
    assert.equal(resumed.state, 'active');
  }
});

for (const action of ['stop', 'complete']) test(`${action} reserves worker stop in memory and its first inactive write`, async t => {
  const behavior = {}, f = await fixture(t, behavior), s = await f.start();
  const writing = f.gate(), releaseWrite = f.gate(); let first;
  behavior.write = async record => { if (!first) { first = record; writing.resolve(); await releaseWrite.promise; } };
  const operation = action === 'stop' ? f.service.stop({ projectId: PROJECT }, f.creator)
    : f.service.complete({ ...f.args(s), factIds: ['cccccccccccccccc'] }, f.main);
  await writing.promise; const during = await f.status(), callbacksBeforeSave = f.callbacks.filter(c => c.name === 'stopWorkers').length;
  releaseWrite.resolve(); await operation;
  assert.equal(during.workerStop.state, 'pending'); assert.equal(first.workerStop.state, 'pending');
  assert.equal(first.workerStop.generation, first.generation); assert.equal(callbacksBeforeSave, 0);
  assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 1); assert.equal(f.count('send'), 1);
});

test('stop first-write -> pause -> resume binding window cannot activate while worker stop is pending', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  const writing = f.gate(), releaseWrite = f.gate(), bindingEntered = f.gate(), releaseBinding = f.gate(), stopping = f.gate(), releaseStop = f.gate(); let first;
  behavior.write = async record => { if (!first) { first = record; writing.resolve(); await releaseWrite.promise; } };
  behavior.getMainBinding = async () => { bindingEntered.resolve(); await releaseBinding.promise; };
  behavior.stopWorkers = async () => { stopping.resolve(); await releaseStop.promise; return { requested: true, cleanupPending: true }; };
  const stop = f.service.stop({ projectId: PROJECT }, f.creator); await writing.promise;
  const pause = f.service.pause({ projectId: PROJECT }, f.creator); await until(async () => (await f.status()).state === 'paused');
  const resume = f.service.resume({ projectId: PROJECT }, f.creator).then(value => ({ value }), error => ({ error }));
  await Promise.race([bindingEntered.promise, resume]); // Old code enters binding; fixed code rejects before it.
  releaseWrite.resolve(); await stopping.promise; await pause;
  const pending = await f.status(); releaseBinding.resolve(); const result = await resume; await flush();
  const after = await f.status(); releaseStop.resolve(); await stop;
  assert.equal(pending.workerStop.state, 'pending'); assert.equal(after.state, 'paused');
  assert.equal(result.error?.code, 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
  assert.equal(after.workerStop.generation, first.generation); assert.equal(f.count('send'), 1); assert.equal(f.count('schedule'), 1);
  assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 1);
});

test('resume waiting for binding rechecks its epoch after a concurrent stop and pause', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start(); await f.service.pause({ projectId: PROJECT }, f.creator);
  const bindingEntered = f.gate(), releaseBinding = f.gate(), stopping = f.gate(), releaseStop = f.gate();
  behavior.getMainBinding = async () => { bindingEntered.resolve(); await releaseBinding.promise; };
  behavior.stopWorkers = async () => { stopping.resolve(); await releaseStop.promise; return { requested: true, cleanupPending: false }; };
  const resume = assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_STALE' });
  await bindingEntered.promise; const stop = f.service.stop({ projectId: PROJECT }, f.creator); await stopping.promise;
  const paused = await f.service.pause({ projectId: PROJECT }, f.creator); releaseBinding.resolve(); await resume;
  assert.equal(paused.workerStop.state, 'pending'); assert.equal((await f.status()).generation, paused.generation);
  releaseStop.resolve(); await stop; assert.equal((await f.status()).state, 'paused');
  assert.equal(f.count('send'), 1); assert.equal(f.count('schedule'), 1);
});

test('a second stop cannot replace a pending stop across pause or issue another callback', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  const stopping = f.gate(), releaseStop = f.gate(); let calls = 0;
  behavior.stopWorkers = async () => { if (++calls === 1) { stopping.resolve(); await releaseStop.promise; } return { requested: true, cleanupPending: false }; };
  const stop = f.service.stop({ projectId: PROJECT }, f.creator); await stopping.promise;
  const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  await assert.rejects(f.service.stop({ projectId: PROJECT, force: true }, f.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  assert.deepEqual((await f.status()).workerStop, paused.workerStop); assert.equal((await f.status()).generation, paused.generation);
  releaseStop.resolve(); await stop;
  assert.equal(calls, 1); assert.equal((await f.status()).state, 'paused'); assert.equal(f.count('send'), 1);
});

for (const outcome of ['throw', 'timeout']) test(`unknown worker stop (${outcome}) survives pause and refuses resume or stop replay`, async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  const stopping = f.gate(), releaseStop = f.gate(); let calls = 0;
  behavior.stopWorkers = async () => {
    calls++; stopping.resolve(); await releaseStop.promise;
    if (outcome === 'throw') throw Object.assign(new Error('OPAQUE_STOP'), { code: 'OPAQUE_STOP_ERROR' });
    return { requested: true, cleanupPending: false };
  };
  const stop = f.service.stop({ projectId: PROJECT }, f.creator); await stopping.promise;
  await f.service.pause({ projectId: PROJECT }, f.creator);
  if (outcome === 'throw') releaseStop.resolve(); else f.clock.tick(30000);
  await stop; const unknown = await f.status(); assert.equal(unknown.workerStop.state, 'unknown');
  assert.equal(unknown.workerStop.error, outcome === 'throw' ? 'OPAQUE_STOP_ERROR' : 'MAIN_CONTROL_TIMEOUT');
  releaseStop.resolve(); await flush(); // A late successful return is not a known/retryable stop.
  await f.service.pause({ projectId: PROJECT }, f.creator); assert.deepEqual((await f.status()).workerStop, unknown.workerStop);
  await assert.rejects(f.service.stop({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  f.end(); await flush(); assert.equal(calls, 1); assert.equal(f.count('send'), 1); assert.equal(f.count('schedule'), 1);
  const resumed = await f.service.resume({ projectId: PROJECT }, f.creator);
  assert.equal(resumed.state, 'active'); assert.equal(resumed.workerStop.state, 'not-requested');
});

for (const cleanupPending of [false, true]) test(`returned stop with cleanupPending=${cleanupPending} permits explicit resume, not automatic replay`, async t => {
  const behavior = {}, f = await fixture(t, behavior); const initial = await f.start();
  const stopping = f.gate(), releaseStop = f.gate();
  behavior.stopWorkers = async () => { stopping.resolve(); await releaseStop.promise; return { requested: true, cleanupPending }; };
  const stop = f.service.stop({ projectId: PROJECT }, f.creator); await stopping.promise;
  const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  releaseStop.resolve(); await stop; await flush(); const returned = await f.status();
  assert.equal(returned.state, 'paused'); assert.equal(returned.workerStop.state, 'requested');
  assert.equal(returned.workerStop.generation, paused.workerStop.generation); assert.equal(returned.workerStop.cleanupPending, cleanupPending);
  assert.equal(f.count('send'), 1); await f.service.resume({ projectId: PROJECT }, f.creator); const resumed = await f.settled();
  assert.equal(resumed.state, 'active'); assert.equal(resumed.goalId, initial.goalId); assert.equal(resumed.generation, paused.generation + 1);
  assert.equal(resumed.nextControlAt, initial.nextControlAt); assert.equal(resumed.nextAuditAt, initial.nextAuditAt);
  assert.equal(f.count('send'), 2); assert.equal(f.count('schedule'), 2); assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 1);
});

test('ordinary pause and resume never reserve a worker stop or add extra sends', async t => {
  const f = await fixture(t); const initial = await f.start(), paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(paused.workerStop.state, 'not-requested');
  await f.service.resume({ projectId: PROJECT }, f.creator); const resumed = await f.settled();
  assert.equal(resumed.workerStop.state, 'not-requested'); assert.equal(resumed.goalId, initial.goalId);
  assert.equal(resumed.generation, paused.generation + 1); assert.equal(f.count('send'), 2); assert.equal(f.count('schedule'), 2);
  assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 0);
});

async function deliverEvent(f) {
  const sends = f.count('send');
  f.service.notifyEvent(PROJECT, syntheticMessage(sends));
  await until(() => f.count('send') === sends + 1);
  const receipt = f.calls.filter(c => c.name === 'send').at(-1).input;
  assert.doesNotMatch(receipt.text, /math_explore|subagent/);
  return f.settled();
}

for (const options of [{}, { maxAutomaticContinues: 0 }]) test(`continuation budget ${JSON.stringify(options)} stays unlimited without a growing counter`, async t => {
  const f = await fixture(t); await f.start(options);
  for (let i = 0; i < 3; i++) await deliverEvent(f);
  const state = await f.status(); assert.equal(f.count('send'), 4); assert.equal(state.send.kind, 'event');
  if (Object.hasOwn(options, 'maxAutomaticContinues')) assert.deepEqual(state.continuationBudget, { limit: 0, reserved: 0 });
  else assert.equal(Object.hasOwn(state, 'continuationBudget'), false);
});

for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null, '1', false]) test(`invalid explicit continuation budget ${JSON.stringify(value)} fails without writes`, async t => {
  const f = await fixture(t);
  await assert.rejects(f.start({ maxAutomaticContinues: value }), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  assert.equal(f.files.size, 0); assert.equal(f.count('send'), 0);
  await f.start(); await f.service.pause({ projectId: PROJECT }, f.creator); const before = await f.status();
  await assert.rejects(f.service.resume({ projectId: PROJECT, maxAutomaticContinues: value }, f.creator), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  assert.deepEqual(await f.status(), before);
});

for (const action of ['pause', 'stop']) test(`a persisted no-send event cancelled by ${action} never refunds its reservation`, async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start({ maxAutomaticContinues: 1 });
  const entered = f.gate(), release = f.gate(); let reserved;
  behavior.write = async record => { if (!reserved && record.send?.kind === 'event' && record.send.state === 'pending') { reserved = record; entered.resolve(); await release.promise; } };
  f.service.notifyEvent(PROJECT, syntheticMessage(1)); await entered.promise;
  const operation = f.service[action]({ projectId: PROJECT }, f.creator);
  await until(async () => (await f.status()).state === (action === 'pause' ? 'paused' : 'stopping'));
  release.resolve(); await operation; await until(async () => !(await f.status()).sendInFlight); await flush();
  const after = await f.status(); assert.deepEqual(reserved.continuationBudget, { limit: 1, reserved: 1 });
  assert.deepEqual(after.continuationBudget, reserved.continuationBudget); assert.equal(after.send.notSent, true);
  assert.equal(after.send.invoked, false); assert.equal(after.send.state, 'rejected'); assert.equal(f.count('send'), 1);
  assert.equal(after.state, action === 'pause' ? 'paused' : 'stopped');
});

for (const outcome of ['rejected', 'unknown']) test('event keeps its reservation after ' + outcome, async t => {
  const behavior = {}, f = await fixture(t, behavior);
  await f.start({ maxAutomaticContinues: 1 });
  behavior.send = async () => ({ sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath, accepted: outcome === 'rejected' ? false : undefined });
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(async () => (await f.status()).send?.state === outcome);
  f.end(); f.service.notifyEvent(PROJECT, syntheticMessage(2)); await flush();
  assert.equal(f.count('send'), 2);
  assert.deepEqual((await f.status()).continuationBudget, { limit: 1, reserved: 1 });
});

test('stale resume cannot reset a budget while awaiting binding', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start({ maxAutomaticContinues: 1 }); await deliverEvent(f);
  await f.service.pause({ projectId: PROJECT }, f.creator);
  const entered = f.gate(), release = f.gate(); behavior.getMainBinding = async () => { entered.resolve(); await release.promise; };
  const resume = assert.rejects(f.service.resume({ projectId: PROJECT, maxAutomaticContinues: 9 }, f.creator), { code: 'MAIN_CONTROL_STALE' });
  await entered.promise; await f.service.stop({ projectId: PROJECT }, f.creator); release.resolve(); await resume;
  assert.deepEqual((await f.status()).continuationBudget, { limit: 1, reserved: 1 }); assert.equal(f.count('send'), 2);
});

for (const phase of ['reservation', 'receipt']) test(`budget ${phase} persistence failure closes admission without another send`, async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start({ maxAutomaticContinues: 1 });
  behavior.write = async record => {
    if (record.continuationBudget?.reserved === 1 && (phase === 'reservation' ? record.send?.state === 'pending' : record.send?.state === 'accepted')) {
      throw Object.assign(new Error('OPAQUE_WRITE'), { code: 'EIO' });
    }
  };
  f.service.notifyEvent(PROJECT, syntheticMessage(1)); await until(async () => (await f.status()).persistenceFailed); await flush(); const failed = await f.status();
  assert.deepEqual(failed.continuationBudget, { limit: 1, reserved: 1 }); assert.throws(() => f.service.admit(PROJECT), { code: 'MAIN_CONTROL_WORK_DENIED' });
  assert.equal(f.count('send'), phase === 'reservation' ? 1 : 2);
  await assert.rejects(f.service.resume({ projectId: PROJECT, maxAutomaticContinues: 9 }, f.creator), { code: 'MAIN_CONTROL_NOT_RESUMABLE' });
  behavior.write = null;
});

test('restart preserves a reserved pending event as unknown and cannot reset through resume', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start({ maxAutomaticContinues: 1 });
  const entered = f.gate(), release = f.gate(); behavior.send = async () => { entered.resolve(); await release.promise; return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath }; };
  f.service.notifyEvent(PROJECT, syntheticMessage(1)); await entered.promise;
  const g = await fixture(t, {}, { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() });
  const recovered = await g.status(); assert.equal(recovered.state, 'blocked'); assert.equal(recovered.send.state, 'unknown');
  assert.deepEqual(recovered.continuationBudget, { limit: 1, reserved: 1 });
  assert.equal(g.count('send'), 0);
  const resumed = await g.service.resume({ projectId: PROJECT, maxAutomaticContinues: 7 }, g.creator);
  assert.equal(resumed.state, 'active'); assert.deepEqual(resumed.continuationBudget, { limit: 1, reserved: 1 });
  release.resolve();
});

test('malformed explicit budget records fail closed instead of becoming unlimited', async t => {
  const f = await fixture(t); await f.start(); const file = BASE + '/' + PROJECT + '.json';
  for (const budget of [null, {}, { limit: 1 }, { limit: -1, reserved: 0 }, { limit: 1, reserved: -1 }, { limit: 1, reserved: 2 },
    { limit: 0, reserved: 1 }, { limit: 1.5, reserved: 0 }, { limit: Number.MAX_SAFE_INTEGER + 1, reserved: 0 }, { limit: 1, reserved: 0, used: 0 }]) {
    const record = JSON.parse(f.files.get(file)); record.continuationBudget = budget;
    const g = await fixture(t, {}, { files: new Map([[file, JSON.stringify(record)]]) });
    await assert.rejects(g.status(), { code: 'MAIN_CONTROL_RECORD_INVALID' }); assert.throws(() => g.service.admit(PROJECT), { code: 'MAIN_CONTROL_RECORD_INVALID' });
    assert.equal(g.writes.length, 0); assert.equal(g.count('send'), 0);
  }
});

test('completed projection distinguishes bound-main decision, verified closure and unobserved operator finalize', async t => {
  const f = await fixture(t), state = await f.start({ maxAutomaticContinues: 1 });
  const done = await f.service.complete({ ...f.args(state), factIds: ['dddddddddddddddd'] }, f.main);
  assert.deepEqual(done.completionSemantics, { decisionBy: 'bound-main', appCheck: 'verified-dependency-closure',
    targetCoverage: 'not-checked-by-app', operatorFinalize: { performedByThisAction: false, observedState: 'unknown' } });
  assert.deepEqual(done.continuationBudget, { limit: 1, reserved: 0 });
  const g = await fixture(t, {}, { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() });
  assert.deepEqual((await g.status()).completionSemantics, done.completionSemantics);
});

test('send control times out; a late accepted receipt is recorded without automatic restart', async t => {
  const behavior = {}, f = await fixture(t, behavior), gate = f.gate();
  behavior.send = async () => { await gate.promise; return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath }; };
  await f.service.start({ projectId: PROJECT, authorized: true }, f.creator); await until(() => f.count('send') === 1);
  f.clock.tick(30000); await until(async () => (await f.status()).state === 'blocked');
  const blocked = await f.status(); assert.equal(blocked.error, 'MAIN_CONTROL_TIMEOUT'); assert.equal(blocked.send.state, 'unknown');
  gate.resolve(); await until(async () => (await f.status()).send.state === 'accepted'); await flush();
  assert.equal((await f.status()).state, 'blocked'); assert.equal((await f.status()).send.late, true); assert.equal(f.count('send'), 1);
});

for (const type of ['turn_end', 'agent_end']) test(`${type} abort without another end fences work immediately, without attributing a user or aborting main`, async t => {
  const f = await fixture(t); await f.start(); const ticket = f.service.admit(PROJECT);
  const event = type === 'turn_end' ? { type, aborted: true, willRetry: true, reason: 'not-an-authority' }
    : { type, messages: [{ role: 'assistant', stopReason: 'aborted' }] };
  assert.equal(f.emit(event), undefined); assert.throws(() => f.service.assertAdmission(ticket), { code: 'MAIN_CONTROL_WORK_DENIED' });
  await until(async () => (await f.status()).state === 'blocked'); await flush(); const state = await f.status();
  assert.equal(state.lastInterruption.actorKnown, false); assert.equal(state.lastInterruption.source, type);
  assert.equal(f.count('send'), 1); assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 0);
});

test('turn_end.aborted is handled during preparation before first send; unstable session_status is not a Stop proof', async t => {
  const f = await fixture(t, { subscribe: async callback => callback({ type: 'turn_end', aborted: true }, BINDING.sessionPath) });
  const result = await f.service.start({ projectId: PROJECT, authorized: true }, f.creator); await flush();
  assert.equal(result.state, 'blocked'); assert.equal(f.count('send'), 0); assert.equal(f.count('schedule'), 0);
  const g = await fixture(t, { subscribe: async callback => callback({ type: 'session_status', status: 'stopped' }, BINDING.sessionPath) });
  const unsupported = await g.start(); assert.equal(unsupported.state, 'active');
  assert.equal(g.calls.find(c => c.name === 'subscribe').input.types.includes('session_status'), false);
});

test('normal early/end/error classification consumes no content; wrong SID cannot stop the Goal', async t => {
  const f = await fixture(t, { subscribe: async callback => callback({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] }, BINDING.sessionPath) });
  await f.start(); assert.equal(f.count('send'), 1);
  for (const sessionId of ['foreign', null, '']) f.emit({ type: 'turn_end', aborted: true, sessionId });
  await flush(); assert.equal((await f.status()).state, 'active');
  f.end({ messages: [{ role: 'assistant', stopReason: 'error' }] }); await flush();
  assert.equal((await f.status()).state, 'active');
  f.end({ messages: [{ role: 'assistant', stopReason: 'error' }] }); await flush();
  assert.equal((await f.status()).state, 'active');
  f.end({ messages: [{ role: 'assistant', stopReason: 'error' }] }); await until(async () => (await f.status()).state === 'blocked');
  assert.equal(f.count('send'), 1);
});

test('duplicate schedule delivery and late schedule receipt share exactly one cleanup attempt, not an idempotency assumption', async t => {
  const behavior = {}, f = await fixture(t, behavior), gate = f.gate(); let first;
  behavior.schedule = async record => { if (first) return; first = record; await gate.promise; };
  const starting = f.service.start({ projectId: PROJECT, authorized: true }, f.creator);
  await until(() => first); f.clock.jump(first.runAt); // Exercise delivery-before-ack, without firing control timeout callbacks.
  assert.equal(f.fire(first.scheduleId).status, 'accepted'); assert.equal(f.fire(first.scheduleId).status, 'ignored');
  await until(() => f.count('unschedule') === 1); gate.resolve(); await starting;
  await until(async () => { const s = await f.status(); return s.alarm.id && s.alarm.id !== first.scheduleId; }); await f.settled();
  assert.equal(f.calls.filter(c => c.name === 'unschedule' && c.input.id === first.scheduleId).length, 1);
  assert.equal(f.schedules.has(first.scheduleId), false); assert.notEqual((await f.status()).alarm.id, first.scheduleId);
});

test('early callback before creation receipt keeps one deadline wait when the late creation receipt resolves', async t => {
  const behavior = {}, f = await fixture(t, behavior), receipt = f.gate(); let first;
  behavior.schedule = async record => { if (!first) { first = structuredClone(record); await receipt.promise; } };
  const starting = f.service.start({ projectId: PROJECT, authorized: true }, f.creator);
  await until(() => first);
  assert.equal(f.fire(first.scheduleId).status, 'accepted'); assert.equal(f.fire(first.scheduleId).status, 'ignored'); await flush();
  assert.equal(f.count('send'), 0); assert.equal(f.count('unschedule'), 0); assert.equal(f.count('schedule'), 1);
  assert.equal([...f.clock.timers.values()].filter(timer => timer.at === first.runAt).length, 1);
  receipt.resolve(); await starting; const s = await f.settled();
  assert.equal(s.alarm.id, first.scheduleId); assert.equal(s.nextControlAt, first.runAt);
  assert.equal(f.clock.timers.size, 1); assert.equal(f.count('send'), 1); assert.equal(f.count('unschedule'), 0);
  f.clock.tick(first.runAt - f.clock.now()); await until(() => f.count('send') === 2); await flush();
  const after = await f.status(); assert.equal(after.nextControlAt, s.nextControlAt + BEAT); assert.equal(after.nextAuditAt, s.nextAuditAt);
  assert.equal(f.count('unschedule'), 1); assert.equal(f.count('schedule'), 2); assert.equal(f.count('getSchedule'), 1); assert.equal(f.clock.timers.size, 0);
});

test('backwards clock during awaited cleanup enters a cancellable second wait without advancing anchored due points', async t => {
  const behavior = {}, f = await fixture(t, behavior), s = await f.start();
  const cleaning = f.gate(), release = f.gate();
  behavior.unschedule = async () => { cleaning.resolve(); await release.promise; };
  f.clock.jump(s.alarm.runAt); assert.equal(f.fire(s.alarm.id).status, 'accepted'); await cleaning.promise;
  f.clock.jump(s.alarm.runAt - 100); release.resolve();
  await until(() => [...f.clock.timers.values()].some(timer => timer.at === s.alarm.runAt)); await flush();
  const waiting = await f.status(); assert.equal(waiting.alarm.cleanup.removed, true);
  assert.equal(f.clock.timers.size, 1); assert.equal(f.count('send'), 1); assert.equal(f.count('schedule'), 1);
  assert.equal(waiting.nextControlAt, s.nextControlAt); assert.equal(waiting.nextAuditAt, s.nextAuditAt); assert.equal('due' in waiting, false);
  await f.service.pause({ projectId: PROJECT }, f.creator); await flush(); assert.equal(f.clock.timers.size, 0);
  f.clock.tick(100); await flush(); const after = await f.status();
  assert.equal(after.state, 'paused'); assert.equal(after.nextControlAt, s.nextControlAt); assert.equal(after.nextAuditAt, s.nextAuditAt);
  assert.equal(f.count('send'), 1); assert.equal(f.count('unschedule'), 1); assert.equal(f.count('getSchedule'), 1);
  const disposed = await f.service.dispose(); assert.equal(disposed.cleanupPending, false); assert.deepEqual(disposed.errors, []);
});

test('first schedule cleanup failure is retained, never swallowed or retried on another pause', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  behavior.unschedule = async () => { throw Object.assign(new Error('PRIVATE_CLEANUP'), { code: 'APP_HOST_ERROR' }); };
  let result = await f.service.pause({ projectId: PROJECT }, f.creator); assert.equal(result.alarm.cleanup.state, 'failed'); assert.equal(result.goalCleanupPending, true);
  result = await f.service.pause({ projectId: PROJECT }, f.creator); assert.equal(f.count('unschedule'), 2);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'APP_HOST_ERROR' });
  assert.equal(f.count('unschedule'), 3); assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CLEANUP/);
});

test('host unschedule missing-schedule APP_HOST_ERROR is treated as already removed so Goal resume succeeds', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  behavior.unschedule = async () => { throw Object.assign(new Error('schedule does not exist or is not accessible'), { code: 'APP_HOST_ERROR', operation: 'tasks.unschedule' }); };
  const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(paused.state, 'paused'); assert.equal(paused.alarm.cleanup.removed, true); assert.equal(paused.goalCleanupPending, false);
  behavior.unschedule = null;
  const resumed = await f.service.resume({ projectId: PROJECT }, f.creator);
  assert.equal(resumed.state, 'active');
});

test('early alarm coalesces locally until its original deadline without moving control/audit anchors', async t => {
  const f = await fixture(t), s = await f.start();
  assert.equal(f.rawHandler({ kind: 'schedule', scheduleId: s.alarm.id, input: { projectId: PROJECT, goalId: s.goalId, generation: s.generation, token: 'foreign' } }).status, 'ignored');
  assert.equal(f.fire(s.alarm.id).status, 'accepted'); assert.equal(f.fire(s.alarm.id).status, 'ignored'); await flush();
  assert.equal(f.clock.timers.size, 1); assert.equal(f.count('send'), 1); assert.equal(f.count('schedule'), 1);
  const early = await f.status(); assert.equal(early.state, 'active'); assert.equal(early.nextControlAt, s.nextControlAt); assert.equal(early.nextAuditAt, s.nextAuditAt);
  f.clock.tick(BEAT - 1); await flush(); assert.equal(f.count('send'), 1); assert.equal(f.count('unschedule'), 0);
  f.clock.tick(1); await until(() => f.count('send') === 2); await flush();
  const due = await f.status(); assert.equal(due.nextControlAt, s.nextControlAt + BEAT); assert.equal(due.nextAuditAt, s.nextAuditAt);
  assert.equal(f.count('getSchedule'), 1); assert.equal(f.count('unschedule'), 1); assert.equal(f.count('schedule'), 2); assert.equal(f.clock.timers.size, 0);
});

for (const mutation of ['deadline', 'interval', 'id']) test(`alarm rejects wrong ${mutation} receipt before a local wait`, async t => {
  const f = await fixture(t), s = await f.start(), row = f.schedules.get(s.alarm.id);
  if (mutation === 'deadline') row.runAt++;
  if (mutation === 'interval') row.intervalMs = BEAT;
  if (mutation === 'id') row.scheduleId = 'foreign-schedule';
  f.fire(s.alarm.id); await until(async () => (await f.status()).state === 'blocked'); await flush();
  assert.equal((await f.status()).error, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED'); assert.equal(f.count('send'), 1); assert.equal(f.clock.timers.size, 0);
});

for (const phase of ['receipt', 'wait']) for (const action of ['pause', 'stop', 'resume', 'block', 'dispose'])
test(`${action} cancels an early alarm during ${phase}; late old failures cannot block a new epoch`, async t => {
  const behavior = {}, f = await fixture(t, behavior), s = await f.start();
  const entered = f.gate(), release = f.gate();
  if (phase === 'receipt') behavior.getSchedule = async () => { entered.resolve(); await release.promise; throw Object.assign(new Error('late old failure'), { code: 'APP_HOST_ERROR' }); };
  f.fire(s.alarm.id);
  if (phase === 'receipt') await entered.promise; else { await flush(); assert.equal(f.clock.timers.size, 1); }
  if (action === 'dispose') {
    const result = await f.service.dispose(); assert.equal(result.cleanupPending, false); assert.deepEqual(result.errors, []);
  } else if (action === 'block') {
    f.emit({ type: 'turn_end', aborted: true }); await until(async () => (await f.status()).state === 'blocked');
  } else {
    await f.service[action === 'resume' ? 'pause' : action]({ projectId: PROJECT }, f.creator);
    if (action === 'resume') { behavior.getSchedule = null; await f.service.resume({ projectId: PROJECT }, f.creator); await f.settled(); }
  }
  await flush(); assert.equal(f.clock.timers.size, 0);
  const sends = f.count('send'); release.resolve(); await flush(); f.clock.tick(BEAT); await flush();
  assert.equal(f.count('send'), sends);
  if (action === 'resume') { const fresh = await f.status(); assert.equal(fresh.state, 'active'); assert.equal(fresh.error, null); assert.equal(fresh.nextControlAt, s.nextControlAt); assert.equal(fresh.nextAuditAt, s.nextAuditAt); }
});

test('early alarm waits beyond native timer range in bounded chunks without changing the anchored deadline', async t => {
  const f = await fixture(t, {}, { now: 3000000000 }), s = await f.start();
  f.clock.jump(0); f.fire(s.alarm.id); await flush();
  assert.equal(f.clock.timers.size, 1); assert.equal([...f.clock.timers.values()][0].at, 2147483647);
  f.clock.tick(2147483647); await flush();
  assert.equal(f.clock.timers.size, 1); assert.equal([...f.clock.timers.values()][0].at, s.alarm.runAt);
  assert.equal(f.count('send'), 1); assert.equal(f.count('getSchedule'), 1); assert.equal(f.count('schedule'), 1);
  f.clock.tick(s.alarm.runAt - f.clock.now()); await until(() => f.count('send') === 2); await flush();
  assert.equal(f.clock.timers.size, 0); const after = await f.status();
  assert.equal(after.nextControlAt, s.nextControlAt + BEAT); assert.equal(after.nextAuditAt, s.nextAuditAt);
});

test('event schedule ID must agree with its exact receipt even when the receipt itself names the original alarm', async t => {
  const f = await fixture(t), s = await f.start();
  f.schedules.set('foreign-event', structuredClone(f.schedules.get(s.alarm.id)));
  f.rawHandler({ kind: 'schedule', scheduleId: 'foreign-event', input: structuredClone(f.schedules.get(s.alarm.id).payload) });
  await until(async () => (await f.status()).state === 'blocked'); await flush();
  assert.equal((await f.status()).error, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED'); assert.equal(f.count('send'), 1); assert.equal(f.clock.timers.size, 0);
});

test('long early waits recheck a backwards wallclock and retain the same deadline without status polling', async t => {
  const f = await fixture(t), s = await f.start(); f.fire(s.alarm.id); await flush();
  const first = [...f.clock.timers.entries()][0]; assert.equal(first[1].at, s.alarm.runAt);
  f.clock.jump(s.alarm.runAt - 100); f.clock.timers.delete(first[0]); first[1].fn(); await flush();
  assert.equal(f.clock.timers.size, 1); assert.equal([...f.clock.timers.values()][0].at, s.alarm.runAt);
  assert.equal(f.count('send'), 1); assert.equal(f.count('getSchedule'), 1); assert.equal(f.count('schedule'), 1);
  f.clock.tick(100); await until(() => f.count('send') === 2); await flush(); assert.equal(f.clock.timers.size, 0);
});

test('unmanaged work admission stays open; opaque tickets are invalidated by Goal creation or epoch changes', async t => {
  const f = await fixture(t); assert.equal((await f.status()).managed, false);
  const unmanaged = f.service.admit(PROJECT); assert.equal(f.service.assertAdmission(unmanaged), true);
  await f.start(); assert.throws(() => f.service.assertAdmission(unmanaged), { code: 'MAIN_CONTROL_WORK_DENIED' });
  const ticket = f.service.admit(PROJECT); assert.equal(f.service.assertAdmission(ticket), true);
  assert.throws(() => f.service.assertAdmission({ ...ticket }), { code: 'MAIN_CONTROL_WORK_DENIED' });
  await f.service.pause({ projectId: PROJECT }, f.creator); assert.throws(() => f.service.assertAdmission(ticket), { code: 'MAIN_CONTROL_WORK_DENIED' });
  const interactiveTicket = f.service.admit(PROJECT); assert.equal(f.service.assertAdmission(interactiveTicket), true);
});

test('workerStop completion requires bound-main canonical fact receipts and stops workers using that same real ctx', async t => {
  const behavior = {}, f = await fixture(t, behavior), s = await f.start(), args = { ...f.args(s), factIds: ['aaaaaaaaaaaaaaaa'] };
  await assert.rejects(f.service.complete(args, f.creator), { code: 'MAIN_CONTROL_FORBIDDEN' });
  behavior.verify = async input => ({ verified: false, ...input });
  await assert.rejects(f.service.complete(args, f.main), { code: 'MAIN_CONTROL_COMPLETION_UNVERIFIED' }); assert.equal((await f.status()).state, 'active');
  behavior.verify = async input => ({ verified: true, ...input });
  await assert.rejects(f.service.complete(args, f.main), { code: 'MAIN_CONTROL_COMPLETION_UNVERIFIED' });
  behavior.verify = null; behavior.stopWorkers = async () => ({ requested: true, cleanupPending: true });
  const result = await f.service.complete(args, f.main); assert.equal(result.state, 'completed'); assert.deepEqual(result.completion.factIds, args.factIds);
  assert.equal(result.workerStop.cleanupPending, true); assert.equal(result.workerCleanupKnown, true);
  assert.equal(result.workerStopScope.generation, result.workerStop.generation);
  assert.deepEqual(result.workerStopScope.targets, [{ workerId: PERSON, runId: null, complete: true }]);
  assert.strictEqual(f.callbacks.find(c => c.name === 'stopWorkers').ctx, f.main); assert.equal(f.count('send'), 1);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_NOT_RESUMABLE' });
});

test('completion rechecks its captured epoch after await, even if caller mutates original args', async t => {
  const behavior = {}, f = await fixture(t, behavior), gate = f.gate(), s = await f.start();
  behavior.verify = async input => { await gate.promise; return { verified: true, ...input }; };
  const args = { ...f.args(s), factIds: ['bbbbbbbbbbbbbbbb'] }; const completing = assert.rejects(f.service.complete(args, f.main), { code: 'MAIN_CONTROL_STALE' });
  await until(() => f.callbacks.some(c => c.name === 'verify')); const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  args.generation = paused.generation; gate.resolve(); await completing;
  assert.equal((await f.status()).state, 'paused'); assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 0);
});

test('pause during narrative storage cannot publish a completion or stop researchers', async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, {}, { options: { onComplete: async () => { entered.resolve(); await release.promise; } } });
  const args = { ...f.args(await f.start()), factIds: ['bbbbbbbbbbbbbbbb'] };
  const completing = assert.rejects(f.service.complete(args, f.main), { code: 'MAIN_CONTROL_STALE' });
  await entered.promise;
  try { await f.service.pause({ projectId: PROJECT }, f.creator); } finally { release.resolve(); }
  await completing;
  assert.equal((await f.status()).completion, null);
  assert.equal(f.callbacks.some(c => ['pin', 'stopWorkers'].includes(c.name)), false);
});

test('recovery uses formal schedule receipts and blocks pending/unknown sends rather than replaying them', async t => {
  const f = await fixture(t); await f.start(); const files = new Map(f.files), schedules = new Map(f.schedules);
  const key = BASE + '/' + PROJECT + '.json', record = JSON.parse(files.get(key)); record.send.state = 'pending'; files.set(key, JSON.stringify(record));
  const g = await fixture(t, {}, { files, schedules, now: f.clock.now() }); const state = await g.status();
  assert.equal(state.state, 'blocked'); assert.equal(state.send.state, 'unknown'); assert.equal(g.count('send'), 0);
  assert.equal(g.count('getSchedule'), 1); assert.equal(g.count('unschedule'), 1);
  const resumed = await g.service.resume({ projectId: PROJECT }, g.creator);
  assert.equal(resumed.state, 'active');
});

test('recovery of a known accepted send still needs creator or bound main resume; past boundaries are not reset', async t => {
  const f = await fixture(t), original = await f.start();
  const g = await fixture(t, {}, { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() + BEAT + 5 });
  const blocked = await g.status(); assert.equal(blocked.state, 'blocked'); assert.equal(g.count('send'), 0);
  const outsider = { callToken: 'opaque-outsider-token', sessionPath: '/fixture/outsider.jsonl' };
  await assert.rejects(g.service.resume({ projectId: PROJECT }, outsider), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(g.service.resume({ projectId: PROJECT, maxAutomaticContinues: 5 }, g.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await g.service.resume({ projectId: PROJECT }, g.creator); const resumed = await g.settled();
  assert.equal(resumed.nextControlAt, original.nextControlAt + BEAT); assert.equal(resumed.nextAuditAt, original.nextAuditAt);
  assert.doesNotMatch(sent(g)[0].text, /Strategic review/); assert.equal(g.count('send'), 1);
});

test('M04 diagnostic is a synchronous memory-only whitelist with no caller authorization or I/O', async t => {
  const f = await fixture(t); assert.equal(f.service.diagnostic(PROJECT), null);
  await f.start({ restartAuthorization: { resume: 'preserve-budget' }, maxAutomaticContinues: 2 });
  const files = new Map(f.files), calls = f.calls.length, callbacks = f.callbacks.length;
  const result = f.service.diagnostic(PROJECT);
  assert.equal(result.state, 'active'); assert.equal(result.budgetExhausted, false);
  assert.equal(result.restartAuthorization, 'preserve-budget'); assert.equal(result.priorActive, 'unknown');
  assert.equal(result.sendState, 'accepted'); assert.equal(result.cleanupPending, false);
  assert.equal(f.calls.length, calls); assert.equal(f.callbacks.length, callbacks); assert.deepEqual(f.files, files);
  assert.doesNotMatch(JSON.stringify(result), /opaque-|sessionPath|agentId|model|prompt|callToken/);
  const invalid = await fixture(t, {}, { files: new Map([[`${BASE}/${PROJECT}.json`, '{}']]) });
  assert.deepEqual(invalid.service.diagnostic(PROJECT), { state: 'invalid', error: { code: 'MAIN_CONTROL_RECORD_INVALID' } });
});

test('2.0.0 Objective journals retain the same Goal and anchored review on explicit recovery', async t => {
  const f = await fixture(t);
  const first = await f.start();
  const path = BASE + '/' + PROJECT + '.json';
  const saved = JSON.parse(f.files.get(path));
  Object.assign(saved, { waiting: false, continueRequested: false });
  Object.assign(saved.main, { exploration: 'unavailable', explorer: null });
  saved.due.control = { at: first.nextControlAt, generation: first.generation, notified: false };
  saved.nextControlAt += BEAT;
  const g = await fixture(t, {}, { files: [[path, JSON.stringify(saved)]], schedules: new Map(f.schedules), now: first.nextControlAt });
  await g.service.resume({ projectId: PROJECT }, g.creator);
  const resumed = await g.settled();
  assert.equal(resumed.goalId, first.goalId);
  assert.equal(resumed.nextControlAt, first.nextControlAt + BEAT);
  assert.match(sent(g)[0].text, /Research review/);
  g.end(); await flush();
  assert.equal(g.count('send'), 1);
});

test('D04 restart authorization is start-only, strict and optional', async t => {
  const f = await fixture(t);
  for (const restartAuthorization of [null, {}, { resume: 'auto' }, { resume: 'preserve-budget', extra: true }]) {
    await assert.rejects(f.service.start({ projectId: PROJECT, authorized: true, restartAuthorization }, f.creator), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  }
  await f.start(); assert.equal(Object.hasOwn(await f.status(), 'restartAuthorization'), false);
  await f.service.pause({ projectId: PROJECT }, f.creator);
  await assert.rejects(f.service.resume({ projectId: PROJECT, restartAuthorization: { resume: 'preserve-budget' } }, f.creator), { code: 'MAIN_CONTROL_INVALID_INPUT' });
});

test('D04 authorized crash recovery is deferred, shared once, preserves budget and anchored reviews', async t => {
  const f = await fixture(t), original = await f.start({ restartAuthorization: { resume: 'preserve-budget' }, maxAutomaticContinues: 3 });
  const files = new Map(f.files), key = `${BASE}/${PROJECT}.json`, saved = JSON.parse(files.get(key));
  saved.continuationBudget.reserved = 1; files.set(key, JSON.stringify(saved));
  const g = await fixture(t, {}, { files, schedules: new Map(f.schedules), now: f.clock.now() });
  assert.equal(g.count('send'), 0); assert.equal((await g.status()).state, 'blocked');
  const first = g.service.activateRestarts(); assert.strictEqual(g.service.activateRestarts(), first); await first;
  const result = await g.settled(); assert.equal(result.state, 'active'); assert.ok(result.generation > original.generation);
  assert.deepEqual(result.continuationBudget, { limit: 3, reserved: 1 });
  assert.equal(result.nextControlAt, original.nextControlAt); assert.equal(result.nextAuditAt, original.nextAuditAt);
  assert.equal(g.callbacks.filter(c => c.name === 'recoveryReadiness').length, 2);
  assert.equal(g.callbacks.filter(c => c.name === 'binding').length, 0);
  assert.equal(g.count('send'), 1); assert.match(sent(g)[0].text, /Outstanding events: none/);
  assert.equal(result.send.generation, result.generation);
});

test('D04 normal dispose writes only a clean three-field intent, consumed exactly once', async t => {
  const f = await fixture(t); await f.start({ restartAuthorization: { resume: 'preserve-budget' } });
  assert.equal((await f.service.dispose()).cleanupPending, false);
  const meta = JSON.parse(f.files.get(`${BASE}/${PROJECT}.json`));
  assert.deepEqual(meta.restartIntent, { goalId: meta.goalId, generation: meta.generation, priorActive: true });
  const g = await fixture(t, { recoveryReadiness: async () => { throw Object.assign(new Error('fixture'), { code: 'PROJECT_WORKER_UNSETTLED' }); } },
    { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() });
  assert.equal(g.count('send'), 0); await g.service.activateRestarts();
  assert.equal((await g.status()).error, 'PROJECT_WORKER_UNSETTLED');
  assert.equal(Object.hasOwn(await g.status(), 'restartIntent'), false);
  const h = await fixture(t, {}, { files: new Map(g.files), schedules: new Map(g.schedules), now: g.clock.now() });
  await h.service.activateRestarts(); assert.equal(h.callbacks.filter(c => c.name === 'recoveryReadiness').length, 0); assert.equal(h.count('send'), 0);
});

for (const gate of ['send', 'worker-cleanup', 'marker', 'marker-generation']) test(`D04 restart gate ${gate} stays blocked without arming or sending`, async t => {
  const f = await fixture(t); await f.start({ restartAuthorization: { resume: 'preserve-budget' }, maxAutomaticContinues: 1 });
  const files = new Map(f.files), key = `${BASE}/${PROJECT}.json`, meta = JSON.parse(files.get(key));
  if (gate === 'send') meta.send.state = 'pending';
  if (gate === 'worker-cleanup') meta.workerStop = { state: 'requested', cleanupPending: null };
  if (gate === 'marker' || gate === 'marker-generation') {
    meta.state = 'blocked'; meta.error = 'MAIN_CONTROL_DISPOSED';
    meta.restartIntent = { goalId: gate === 'marker' ? 'goal-foreign' : meta.goalId,
      generation: meta.generation + (gate === 'marker-generation' ? 1 : 0), priorActive: true };
  }
  files.set(key, JSON.stringify(meta));
  const g = await fixture(t, {}, { files, schedules: new Map(f.schedules), now: f.clock.now() }); await g.service.activateRestarts();
  const result = await g.status(); assert.equal(result.state, 'blocked'); assert.equal(g.count('schedule'), 0); assert.equal(g.count('send'), 0);
  assert.equal(g.callbacks.filter(c => c.name === 'recoveryReadiness').length, 0);
  assert.deepEqual(result.continuationBudget, meta.continuationBudget);
  if (gate === 'send') assert.equal(result.send.state, 'unknown');
});

test('D04 queued restart candidate keeps its load epoch when another candidate delays activation', async t => {
  const f = await fixture(t); await f.start({ restartAuthorization: { resume: 'preserve-budget' } });
  const secondId = 'project-second', files = new Map(f.files), second = JSON.parse(files.get(`${BASE}/${PROJECT}.json`));
  // Two opaque Goal records share the fixture SID only for this controller
  // race; this is not evidence of a valid multi-project Host binding.
  Object.assign(second, { projectId: secondId, goalId: 'goal-second', alarm: null });
  files.set(`${BASE}/${secondId}.json`, JSON.stringify(second));
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const g = await fixture(t, { recoveryReadiness: async ({ projectId }) => {
    assert.equal(projectId, PROJECT, 'Creator-changed second candidate must not reach restart readiness');
    entered.resolve(); await release.promise; return { ready: true };
  }, send: async (_input, count) => ({ accepted: count !== 1, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath }) },
  { files, schedules: new Map(f.schedules), now: f.clock.now() });
  const loaded = await g.service.status({ projectId: secondId }, g.creator);
  const activation = g.service.activateRestarts(); await entered.promise;
  await g.service.resume({ projectId: secondId }, g.creator);
  await until(async () => { const s = await g.service.status({ projectId: secondId }, g.creator); return s.state === 'blocked' && !s.sendInFlight; });
  const changed = await g.service.status({ projectId: secondId }, g.creator);
  assert.ok(changed.generation > loaded.generation); assert.equal(changed.error, 'MAIN_CONTROL_SEND_REJECTED');
  const schedules = g.calls.filter(c => c.name === 'schedule' && c.input.payload.projectId === secondId).length;
  release.resolve(); await activation; await g.settled();
  const result = await g.service.status({ projectId: secondId }, g.creator);
  assert.equal(result.state, 'blocked'); assert.equal(result.generation, changed.generation); assert.equal(result.error, changed.error);
  assert.deepEqual(result.send, changed.send);
  assert.equal(g.callbacks.filter(c => c.name === 'recoveryReadiness' && c.input.projectId === secondId).length, 0);
  assert.equal(g.calls.filter(c => c.name === 'schedule' && c.input.payload.projectId === secondId).length, schedules);
  assert.equal(g.count('send'), 2); // One rejected explicit send; one first-candidate restart send.
});

test('D04 late readiness failure cannot block a newer explicit creator epoch', async t => {
  const f = await fixture(t); await f.start({ restartAuthorization: { resume: 'preserve-budget' } });
  const entered = deferred(), release = deferred();
  const g = await fixture(t, { recoveryReadiness: async () => { entered.resolve(); await release.promise; throw Object.assign(new Error('fixture'), { code: 'PROJECT_MAIN_DENIED' }); } },
    { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() });
  const activation = g.service.activateRestarts(); await entered.promise;
  await g.service.resume({ projectId: PROJECT }, g.creator); const newer = await g.settled();
  release.resolve(); await activation;
  const result = await g.status(); assert.equal(result.state, 'active'); assert.equal(result.generation, newer.generation); assert.equal(result.error, null);
});

test('D04 failed dispose cleanup and invalid persisted authorization cannot authorize a restart', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start({ restartAuthorization: { resume: 'preserve-budget' } });
  behavior.unschedule = async () => { throw Object.assign(new Error('fixture'), { code: 'APP_HOST_ERROR' }); };
  assert.equal((await f.service.dispose()).cleanupPending, true);
  const files = new Map(f.files), key = `${BASE}/${PROJECT}.json`, meta = JSON.parse(files.get(key));
  assert.equal(Object.hasOwn(meta, 'restartIntent'), false);
  meta.restartAuthorization = { resume: 'auto' }; files.set(key, JSON.stringify(meta));
  const g = await fixture(t, {}, { files, now: f.clock.now() }); await g.service.activateRestarts();
  await assert.rejects(g.status(), { code: 'MAIN_CONTROL_RECORD_INVALID' }); assert.equal(g.count('send'), 0);
});

test('D04 second idle observation can refuse before pending send, without retrying', async t => {
  const f = await fixture(t); await f.start({ restartAuthorization: { resume: 'preserve-budget' } });
  let reads = 0;
  const g = await fixture(t, { recoveryReadiness: async () => {
    if (++reads === 2) throw Object.assign(new Error('fixture'), { code: 'MAIN_CONTROL_MAIN_NOT_IDLE' }); return { ready: true };
  } }, { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() });
  const send = (await g.status()).send; await g.service.activateRestarts();
  const result = await g.status(); assert.equal(result.state, 'blocked'); assert.equal(result.error, 'MAIN_CONTROL_MAIN_NOT_IDLE');
  assert.deepEqual(result.send, send); assert.equal(g.count('send'), 0); assert.equal(g.count('schedule'), 0);
  await g.service.activateRestarts(); assert.equal(reads, 2);
});

for (const state of ['none', 'paused', 'stopped', 'completed']) test(`D04 ${state} dispose cannot produce a restart intent`, async t => {
  const f = await fixture(t); const active = await f.start(state === 'none' ? {} : { restartAuthorization: { resume: 'preserve-budget' } });
  if (state === 'paused') await f.service.pause({ projectId: PROJECT }, f.creator);
  if (state === 'stopped') await f.service.stop({ projectId: PROJECT }, f.creator);
  if (state === 'completed') await f.service.complete({ ...f.args(active), factIds: ['a'.repeat(16)] }, f.main);
  await f.service.dispose(); assert.equal(Object.hasOwn(JSON.parse(f.files.get(`${BASE}/${PROJECT}.json`)), 'restartIntent'), false);
});

test('damaged partial Goal never becomes an unrestricted project', async t => {
  const files = new Map([[BASE + '/' + PROJECT + '.json', JSON.stringify({ schemaVersion: 1, projectId: PROJECT })]]);
  const f = await fixture(t, {}, { files });
  await assert.rejects(f.status(), { code: 'MAIN_CONTROL_RECORD_INVALID' }); assert.throws(() => f.service.admit(PROJECT), { code: 'MAIN_CONTROL_RECORD_INVALID' });
  assert.equal(f.count('send'), 0); assert.equal(f.count('schedule'), 0);
});

test('persistence failure closes admission and prevents sends; tokens and raw errors are never recorded', async t => {
  const behavior = {}, f = await fixture(t, behavior); behavior.write = async () => { throw Object.assign(new Error('PRIVATE_WRITE'), { code: 'EIO' }); };
  await assert.rejects(f.service.start({ projectId: PROJECT, authorized: true }, f.creator), { code: 'EIO' });
  assert.equal(f.count('send'), 0); assert.equal(f.count('schedule'), 0); assert.throws(() => f.service.admit(PROJECT), { code: 'MAIN_CONTROL_WORK_DENIED' });
  const status = await f.status(); assert.equal(status.persistenceFailed, true); assert.doesNotMatch(JSON.stringify(status), /PRIVATE_WRITE|opaque-creator-token/);
  behavior.write = null;
});

async function interruptedReview(t) {
  const f = await fixture(t, { stopWorkers: async () => ({ requested: true, cleanupPending: true }) });
  const first = await f.start({ maxAutomaticContinues: 3 });
  await deliverEvent(f);
  f.clock.jump(first.nextControlAt); f.fire(first.alarm.id); await until(() => f.count('send') === 3); await f.settled();
  await f.service.stop({ projectId: PROJECT }, f.creator);
  const key = `${BASE}/${PROJECT}.json`, m = JSON.parse(f.files.get(key));
  m.main.sessionId = 'prior-main'; m.main.sessionPath = '/fixture/prior.jsonl';
  m.handoffWake = { generation: first.generation, sendId: first.send.id, state: 'accepted' };
  Object.assign(m.send, { state: 'unknown', completionError: 'MAIN_CONTROL_SEND_COMPLETION_FAILED', late: true });
  m.lateDelivery = { id: m.send.id, generation: m.send.generation, state: 'unknown', at: f.clock.now() };
  const retiredReview = { generation: m.generation, sendId: m.send.id, sendGeneration: m.send.generation, wakeSendId: first.send.id };
  const aligned = { state: 'aligned', previousSessionId: 'first-main', sessionId: m.main.sessionId };
  const committed = { state: 'committed', previousSessionId: m.main.sessionId, sessionId: BINDING.sessionId, retiredReview };
  const load = (transfer, options = {}, behavior = {}) => fixture(t, behavior, { files: [[key, JSON.stringify(m)]], now: f.clock.now(),
    options: { deferHistoricalWork: true, inspectMainHandoff: ({ main }) => main.sessionId === BINDING.sessionId
      ? { state: 'aligned', sessionId: main.sessionId, previousSessionId: 'prior-main' } : { ...transfer },
    acceptMainRebind: () => 'Replacement Main kickoff', ...options } });
  return { m, aligned, committed, load };
}

test('persisted accepted/unknown review offers a read-only handoff, rechecking the original stop even with a clean receipt', async t => {
  const { m, aligned, committed, load } = await interruptedReview(t);
  const behavior = {}, f = await load(aligned, {}, behavior), status = await f.status();
  assert.deepEqual(status.send, m.send); assert.equal(status.goalCleanupPending, true);
  assert.equal(status.mainDelivery.state, 'interrupted'); assert.equal(status.mainDelivery.recovery, 'new-main');
  assert.deepEqual(f.service.diagnostic(PROJECT).mainDelivery, status.mainDelivery);
  assert.deepEqual(f.service.peekState(PROJECT).mainDelivery, status.mainDelivery);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
  const plan = await f.service.prepareMainHandoff(PROJECT);
  assert.deepEqual(plan.retiredReview, committed.retiredReview); plan.guard();
  aligned.state = 'unconfirmed'; plan.guard(); // Project is saving its creating attempt.
  behavior.observe = () => null; plan.guard(false);
  assert.throws(() => plan.guard(), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  assert.equal(f.writes.length, 0); assert.equal(f.count('send'), 0);
  m.workerStop.cleanupPending = false; aligned.state = 'aligned';
  const g = await load(aligned, {}, behavior); await g.status();
  const clean = await g.service.prepareMainHandoff(PROJECT);
  assert.throws(() => clean.guard(), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  await g.service.pause({ projectId: PROJECT }, g.creator);
  assert.throws(() => clean.guard(false));
});

test('retired review requires the pinned creator handoff and fresh checks, never refilling spent budget or acknowledging old work', async t => {
  const { m, committed, load } = await interruptedReview(t);
  let checked = 0;
  const f = await load(committed, { async checkRetiredMain({ projectId, main, guard }) {
    assert.equal(projectId, PROJECT); assert.deepEqual(main, m.main); guard(false); guard(); checked++;
  } });
  const before = await f.status(); assert.equal(before.mainDelivery.recovery, 'resume');
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.main), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
  assert.equal(checked, 0); assert.equal(f.writes.length, 0);
  await f.service.resume({ projectId: PROJECT, maxAutomaticContinues: 9 }, f.creator);
  const resumed = await f.settled(); assert.equal(checked, 1); assert.equal(resumed.main.sessionId, committed.sessionId);
  assert.equal(resumed.goalId, m.goalId); assert.deepEqual(resumed.continuationBudget, { limit: 3, reserved: 1 });
  assert.equal('due' in resumed || 'ack' in resumed, false);
  assert.notEqual(resumed.send.id, m.send.id); assert.equal(resumed.mainHandoff.wakeSendId, resumed.send.id);
  assert.equal(f.count('send'), 1); assert.match(sent(f)[0].text, /Replacement Main kickoff/);
});

test('an interrupted review never overrides conflicting delivery, scope or candidate evidence', async t => {
  const { m, aligned, committed, load } = await interruptedReview(t);
  for (const change of [r => { r.send.state = 'pending'; }, r => { r.send.acceptance = 'unknown'; }, r => { r.send.invoked = false; },
    r => { r.send.kind = 'continue'; }, r => { r.send.generation = r.generation; }, r => { r.send.completionError = 'OTHER'; },
    r => { r.lateDelivery.id = 'other'; }, r => { r.lateDelivery.generation++; }, r => { r.handoffWake.sendId = r.send.id; },
    r => { r.handoffWake.state = 'unknown'; }, r => { r.state = 'paused'; }]) {
    const f = await load(aligned, {}, { read: change }); await f.status();
    await assert.rejects(f.service.prepareMainHandoff(PROJECT), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
    assert.equal(f.count('send'), 0); assert.equal(f.writes.length, 0);
  }
  for (const change of [r => { r.workerStopScope = null; r.workerStop.cleanupPending = false; }, r => { r.workerStopScope.generation++; },
    r => { r.alarm.cleanup.removed = false; }, r => { r.alarm.creation = 'unknown'; }]) {
    const f = await load(aligned, {}, { read: change }); await f.status();
    await assert.rejects(f.service.prepareMainHandoff(PROJECT)); assert.equal(f.writes.length, 0);
  }
  for (const change of [r => { r.generation++; }, r => { r.send.id = r.lateDelivery.id = 'different'; },
    r => { r.handoffWake.sendId = 'different'; }, r => { r.send.state = 'accepted'; delete r.send.completionError; }]) {
    const f = await load(committed, { checkRetiredMain: async () => {} }, { read: change });
    await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
    assert.equal(f.count('send'), 0); assert.equal(f.writes.length, 0);
  }
  m.workerStop.cleanupPending = false;
  const behavior = {}, g = await load(committed, { checkRetiredMain: async () => { behavior.observe = () => null; } }, behavior);
  await assert.rejects(g.service.resume({ projectId: PROJECT }, g.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  delete behavior.observe;
  const h = await load(committed, { checkRetiredMain: async () => { committed.sessionId = 'another'; } });
  await assert.rejects(h.service.resume({ projectId: PROJECT }, h.creator));
  assert.equal(h.count('send'), 0); assert.equal(h.writes.length, 0);
});

test('pause before schedule acknowledgement cleans its late receipt once and sends nothing', async t => {
  const behavior = {}, f = await fixture(t, behavior), gate = f.gate(); let scheduled;
  behavior.schedule = async record => { scheduled = record; await gate.promise; };
  const starting = f.service.start({ projectId: PROJECT, authorized: true }, f.creator);
  await until(() => scheduled); const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(paused.goalCleanupPending, true); assert.equal(f.count('unschedule'), 0);
  gate.resolve(); await starting; await flush(); const result = await f.status();
  assert.equal(result.state, 'paused'); assert.equal(result.alarm.id, null); assert.equal(result.alarm.cleanup.removed, true);
  assert.equal(f.count('unschedule'), 1); assert.equal(f.count('send'), 0);
});

for (const outcome of ['rejected', 'foreign', 'throw']) test(`send ${outcome} blocks without a second automatic attempt`, async t => {
  const behavior = { send: async () => {
    if (outcome === 'throw') throw Object.assign(new Error('PRIVATE_TRANSPORT'), { code: 'OPAQUE_TRANSPORT_ERROR' });
    return outcome === 'rejected' ? { accepted: false, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath } : { accepted: true, sessionId: BINDING.sessionId, sessionPath: '/foreign' };
  } };
  const f = await fixture(t, behavior); await f.service.start({ projectId: PROJECT, authorized: true }, f.creator);
  await until(async () => (await f.status()).state === 'blocked'); await flush(); const result = await f.status();
  assert.equal(result.send.state, outcome === 'rejected' ? 'rejected' : 'unknown'); assert.equal(f.count('send'), 1);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TRANSPORT/);
});

test('workerStop scope capture is synchronous, immutable and persisted with intent before stop cleanup', async t => {
  const source = { targets: [{ workerId: PERSON, runId: 'run-original', complete: true }] }, behavior = { capture: () => source };
  const f = await fixture(t, behavior); await f.start(); const writing = f.gate(), release = f.gate(); let first;
  behavior.write = async record => { if (!first && record.workerStop.state === 'pending') { first = record; writing.resolve(); await release.promise; } };
  const stopping = f.service.stop({ projectId: PROJECT }, f.creator); await writing.promise;
  assert.equal(f.callbacks.filter(row => row.name === 'captureWorkerStopScope').length, 1);
  assert.equal(f.callbacks.filter(row => row.name === 'stopWorkers').length, 0);
  assert.equal((await f.status()).workerStopReconciliation.state, 'unknown', 'Pending receipt is not settlement proof');
  assert.equal(first.workerStopScope.generation, first.workerStop.generation); assert.equal(first.workerStopScope.targets[0].runId, 'run-original');
  source.targets[0].runId = 'run-later'; release.resolve();
  const result = await stopping; assert.equal(result.workerStopScope.targets[0].runId, 'run-original');
  assert.equal(result.workerStop.state, 'requested'); assert.equal(result.workerStopReconciliation.state, 'settled');
});

for (const capture of [() => { throw new Error('PRIVATE_CAPTURE'); }, () => Promise.resolve({ targets: [] }), () => ({ targets: [{}] })])
  test('workerStop failed, async or malformed capture preserves stop success and labels settled receipt-only proof', async t => {
    const f = await fixture(t, { capture }); await f.start();
    const result = await f.service.stop({ projectId: PROJECT }, f.creator);
    assert.equal(result.state, 'stopped'); assert.deepEqual(result.workerStop, { state: 'requested', generation: result.generation, cleanupPending: false });
    assert.equal(result.workerStopScope, null); assert.equal(result.workerStopReconciliation.state, 'settled');
    assert.equal(result.workerStopReconciliation.source, 'receipt'); assert.equal(result.workerStopReconciliation.targets, null);
    assert.equal(f.callbacks.filter(row => row.name === 'observeWorkerStopScope').length, 0);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CAPTURE/);
  });

test('workerStop synchronous observer exceptions, async and malformed outputs stay unknown without writes', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start(); await f.service.stop({ projectId: PROJECT }, f.creator);
  const files = new Map(f.files), writes = f.writes.length, stops = f.callbacks.filter(row => row.name === 'stopWorkers').length;
  for (const observe of [() => { throw new Error('PRIVATE_OBSERVER'); }, () => Promise.resolve({}), () => ({ projectId: PROJECT, targets: [{}] })]) {
    behavior.observe = observe; const result = await f.status();
    assert.equal(result.workerStopReconciliation.state, 'unknown'); assert.equal(result.workerStopReconciliation.source, 'unknown');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_OBSERVER/);
  }
  assert.deepEqual(f.files, files); assert.equal(f.writes.length, writes); assert.equal(f.callbacks.filter(row => row.name === 'stopWorkers').length, stops);
});

test('workerStop an old cleanup completion cannot overwrite the newer stop scope', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start(); const entered = f.gate(), release = f.gate();
  behavior.capture = () => ({ targets: [{ workerId: PERSON, runId: 'run-original', complete: true }] });
  behavior.unschedule = async () => { entered.resolve(); await release.promise; };
  const first = f.service.stop({ projectId: PROJECT }, f.creator); await entered.promise;
  await until(async () => (await f.status()).workerStop.state === 'requested');
  const old = await f.status(); behavior.capture = () => ({ targets: [{ workerId: PERSON, runId: 'run-next', complete: true }] });
  const second = f.service.stop({ projectId: PROJECT }, f.creator);
  await until(() => f.callbacks.filter(row => row.name === 'stopWorkers').length === 2); release.resolve();
  const [late, current] = await Promise.all([first, second]);
  assert.ok(current.workerStopScope.generation > old.workerStopScope.generation);
  assert.equal(current.workerStopScope.targets[0].runId, 'run-next'); assert.deepEqual(late.workerStopScope, current.workerStopScope);
});

test('workerStop observer cannot attach a prior epoch result after synchronous disposal', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start(); await f.service.stop({ projectId: PROJECT }, f.creator);
  behavior.observe = input => { void f.service.dispose(); return { projectId: PROJECT, targets: input.scope.targets.map(target => ({ ...target, state: 'settled', reasons: [] })) }; };
  const result = await f.status(); assert.equal(result.workerStopReconciliation.state, 'unknown');
  assert.deepEqual(result.workerStopReconciliation.reasons, ['WORKER_STOP_OBSERVATION_CHANGED']);
});

async function workerStopRestartFixture(t, behavior = {}) {
  const f = await fixture(t, { stopWorkers: async () => ({ requested: true, cleanupPending: true }),
    capture: () => ({ targets: [{ workerId: PERSON, runId: 'run-old', complete: true }] }), ...behavior });
  await f.start({ restartAuthorization: { resume: 'preserve-budget' }, maxAutomaticContinues: 3 });
  const stopped = await f.service.stop({ projectId: PROJECT }, f.creator);
  await f.service.resume({ projectId: PROJECT }, f.creator); await f.settled();
  return { f, stopped };
}

test('workerStop recovery resumes the former stale-receipt dead end after clean dispose or a crash without changing history or budget', async t => {
  const { f, stopped } = await workerStopRestartFixture(t);
  await deliverEvent(f);
  const original = await f.status(); assert.equal(original.continuationBudget.reserved, 1);
  assert.equal(original.workerStop.cleanupPending, true); assert.equal(original.workerStopReconciliation.state, 'settled');
  const crashFiles = new Map(f.files), crashSchedules = new Map(f.schedules), stopCount = f.callbacks.filter(row => row.name === 'stopWorkers').length;
  await f.service.dispose(); const saved = JSON.parse(f.files.get(`${BASE}/${PROJECT}.json`));
  assert.deepEqual(saved.restartIntent, { goalId: saved.goalId, generation: saved.generation, priorActive: true });
  assert.deepEqual(saved.workerStop, stopped.workerStop); assert.deepEqual(saved.workerStopScope, stopped.workerStopScope);
  assert.deepEqual(saved.continuationBudget, original.continuationBudget);
  assert.equal(f.callbacks.filter(row => row.name === 'stopWorkers').length, stopCount);
  const observations = f.callbacks.filter(row => row.name === 'observeWorkerStopScope');
  assert.equal(observations.filter(row => row.input.disposeCheck === true).length, 2, 'Eligibility and post-unregister checks are fresh');
  assert.equal(f.service.diagnostic(PROJECT).workerStopReconciliation.state, 'unknown');
  assert.equal(f.callbacks.filter(row => row.name === 'observeWorkerStopScope').length, observations.length, 'Ordinary disposed diagnostics cannot use the private check');
  await assert.rejects(f.status(), { code: 'MAIN_CONTROL_DISPOSED' });
  for (const seed of [{ files: new Map(f.files), schedules: new Map(f.schedules) }, { files: crashFiles, schedules: crashSchedules }]) {
    const reopened = await fixture(t, {}, { ...seed, now: f.clock.now() });
    const activation = reopened.service.activateRestarts(); assert.strictEqual(reopened.service.activateRestarts(), activation); await activation;
    const current = await reopened.settled(); assert.equal(current.state, 'active'); assert.equal(reopened.count('send'), 1);
    assert.deepEqual(current.workerStop, stopped.workerStop); assert.deepEqual(current.workerStopScope, stopped.workerStopScope);
    assert.deepEqual(current.continuationBudget, original.continuationBudget);
    assert.equal(reopened.callbacks.filter(row => row.name === 'recoveryReadiness').length, 2);
    assert.equal(reopened.callbacks.filter(row => row.name === 'stopWorkers').length, 0);
  }
});

for (const changed of ['epoch', 'goal', 'scope-identity', 'scope-bytes', 'receipt', 'main']) test(`workerStop restart dispose rejects ${changed} changes across handler unregistration`, async t => {
  const { f } = await workerStopRestartFixture(t), entered = deferred(), release = deferred(); t.after(() => release.resolve()); let meta;
  const behavior = { read: record => { meta = record; }, disposeHandler: async () => { entered.resolve(); await release.promise; } };
  const g = await fixture(t, behavior, { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() });
  await g.service.resume({ projectId: PROJECT }, g.creator); await g.settled();
  const closing = g.service.dispose(); await entered.promise;
  if (changed === 'epoch') meta.generation++;
  if (changed === 'goal') meta.goalId = 'goal-newer';
  if (changed === 'scope-identity') meta.workerStopScope = structuredClone(meta.workerStopScope);
  if (changed === 'scope-bytes') meta.workerStopScope.targets[0].complete = false;
  if (changed === 'receipt') meta.workerStop = { ...meta.workerStop };
  if (changed === 'main') meta.main = { ...meta.main };
  release.resolve(); await closing;
  assert.equal(Object.hasOwn(JSON.parse(g.files.get(`${BASE}/${PROJECT}.json`)), 'restartIntent'), false);
});

for (const gate of ['readiness-unknown', 'second-idle', 'scope-after-readiness', 'scope-before-send']) test(`workerStop restart settled scope does not bypass ${gate}`, async t => {
  const { f } = await workerStopRestartFixture(t), files = new Map(f.files), key = `${BASE}/${PROJECT}.json`, meta = JSON.parse(files.get(key));
  let reads = 0, state = 'settled';
  const behavior = { observe: input => ({ projectId: input.projectId, targets: input.scope.targets.map(target => ({ ...target, state,
    reasons: state === 'settled' ? [] : ['WORKER_STOP_RUN_PENDING'] })) }), recoveryReadiness: async () => {
    reads++;
    if (gate === 'readiness-unknown') return { ready: 'unknown' };
    if (gate === 'second-idle' && reads === 2) throw Object.assign(new Error('fixture idle changed'), { code: 'MAIN_CONTROL_MAIN_NOT_IDLE' });
    if (gate === 'scope-after-readiness' || gate === 'scope-before-send' && reads === 2) state = 'pending';
    return { ready: true };
  } };
  const g = await fixture(t, behavior, { files, schedules: new Map(f.schedules), now: f.clock.now() });
  await g.service.activateRestarts(); const current = await g.status();
  assert.equal(current.state, 'blocked'); assert.equal(g.count('send'), 0);
  assert.deepEqual(current.continuationBudget, meta.continuationBudget); assert.deepEqual(current.workerStop, meta.workerStop);
  assert.equal(current.error, gate === 'readiness-unknown' ? 'MAIN_CONTROL_RECOVERY_NOT_READY'
    : gate === 'second-idle' ? 'MAIN_CONTROL_MAIN_NOT_IDLE' : 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
  const count = reads; await g.service.activateRestarts(); assert.equal(reads, count, 'Startup candidates are consumed once');
});

for (const receiptState of ['pending', 'unknown']) test(`workerStop restart cannot use scope proof with a ${receiptState} receipt`, async t => {
  const { f } = await workerStopRestartFixture(t), files = new Map(f.files), key = `${BASE}/${PROJECT}.json`, meta = JSON.parse(files.get(key));
  meta.workerStop.state = receiptState; files.set(key, JSON.stringify(meta));
  const g = await fixture(t, {}, { files, schedules: new Map(f.schedules), now: f.clock.now() });
  await g.service.activateRestarts(); assert.equal((await g.status()).error, 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED'); assert.equal(g.count('send'), 0);
});

test('mode updates use the current strategy, never continue on a normal turn end or while paused', async t => {
  let mode = 'default';
  const f = await fixture(t, {}, { options: { getResearchMode: () => mode } });
  await f.start();
  mode = 'focused';
  assert.equal(f.service.notifyResearchModeChanged(PROJECT), true);
  await until(() => f.count('send') === 2);
  await f.settled();
  assert.match(sent(f)[1].text, /Focused:/);
  f.end(); f.end(); await flush();
  await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(f.service.notifyResearchModeChanged(PROJECT), false);
  assert.equal(f.count('send'), 2);
});

const syntheticMessage = (i, patch = {}) => ({
  kind: 'objective_message', projectId: PROJECT, runId: 'run-00000000-0000-4000-a000-000000000001',
  objectiveId: 'obj-A', eventId: 'event-' + i,
  text: `Report from Iris · Objective obj-A\nEndpoint\n\nFor all $x$, $x+${i}=${i}+x$.\n  Equality includes $0$.`, ...patch,
});
const context = { projectNotes: 'Check the endpoint.', objectives: [{ objectiveId: 'obj-A', title: 'Endpoint',
  statement: 'Consider the closed interval.', leader: 'Iris', members: ['Iris', 'Joy'], notes: 'Work in progress.' }] };

function objectiveRoster(service) {
  const project = { meta: { projectId: PROJECT, collaboration: 'objective', researchMode: 'focused', main: { ...BINDING },
    startup: { state: 'accepted' } } };
  const team = { capacity: 5, remaining: 3, rows: [{ romanName: 'Iris', description: 'Geometry', cost: 2, active: { kind: 'goal' } }] };
  const roster = createProjectRoster({
    pool: { transaction: fn => fn({ index: {} }), team: () => team, roster: async () => team },
    getGoals: () => service, projects: new Map([[PROJECT, project]]), location: (_, name) => name,
    store: { readJson: async () => ({ problem: 'A {{problem}}.', operatorProfile: 'Keep $x$ fixed.' }) },
    referenceReader: { getObjectiveMounted: async () => [] },
    objectiveContext: async id => { assert.equal(id, PROJECT); return context; },
  });
  return { kickoff: info => roster.kickoff(project, info), update: () => roster.update({ projectId: PROJECT, reason: 'capacity' }) };
}

test('private setup delivers the operator text and roster once, then dispatches a durable capacity change', async t => {
  const f = await fixture(t);
  const roster = objectiveRoster(f.service);
  const info = await f.service.startFromSetup(PROJECT, { ...BINDING });
  assert.deepEqual(Object.keys(info).sort(), ['generation', 'goalId']);
  const kickoff = await roster.kickoff(info);
  assert.match(kickoff, /Preserve the hypotheses, quantifiers/);
  assert.ok(kickoff.includes(`Project ${PROJECT} · Goal\nA {{problem}}.\n\nOperator instructions\nKeep $x$ fixed.`));
  assert.match(kickoff, /Research team\nIris · Geometry · Cost 2 · busy\nAvailable capacity: 3 \/ 5/);
  assert.match(kickoff, /Focused: Concentrate on the most credible research direction\. Refine the Fact Graph by simplifying proofs and eliminating redundant dependencies\./);
  assert.doesNotMatch(kickoff, /round|acknowledge|review|one Fact|Assignment/i);
  await f.service.startupAccepted(PROJECT, info);
  await flush();
  assert.equal(f.count('send'), 0);
  await roster.update();
  await f.settled();
  assert.match(sent(f)[0].text, /point limit changed. Available capacity 3 \/ 5/);
  const [stored] = await f.service.outstanding(PROJECT);
  assert.equal(stored.kind, 'objective_message');
  assert.equal(stored.text, sent(f)[0].text);
  assert.equal(stored.delivery, 'accepted');
  await f.service.pause({ projectId: PROJECT }, f.creator);
  await roster.update();
  assert.equal(f.count('send'), 1);
  const pending = (await f.service.outstanding(PROJECT)).find(row => row.delivery === 'pending');
  assert.notEqual(pending.eventId, stored.eventId);
  assert.equal(pending.text, stored.text);
  await f.service.resume({ projectId: PROJECT }, f.creator);
  await f.settled();
  assert.ok(sent(f)[1].text.includes(pending.text));
});

test('replacing Main restores unsent and rejected bodies once, without exposing an accepted report twice', async t => {
  const f = await fixture(t, { send: async (_, n) => ({
    accepted: n !== 3, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath,
  }) });
  await f.start();
  const notify = event => f.service.notifyEvent(PROJECT, event, { confirmRegistration: true });
  const standby = syntheticMessage(2, { text: 'Iris entered standby · obj-A · Endpoint\nWaiting for boundary data.' });
  assert.equal(await notify(syntheticMessage(1)), true);
  await until(() => f.count('send') === 2);
  await f.settled();
  assert.equal(await notify(standby), true);
  await until(async () => (await f.status()).send?.state === 'rejected');
  assert.equal(await notify(standby), true);
  assert.equal(await notify({ ...standby, text: 'Changed body' }), false);
  assert.equal(await notify({ ...standby, projectId: 'project-other' }), false);
  await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(await notify(syntheticMessage(3)), true);
  assert.equal(f.count('send'), 3);
  const key = BASE + '/' + PROJECT + '.json', files = new Map(f.files);
  const control = JSON.parse(files.get(key));
  control.main.sessionId = 'previous-main'; control.main.sessionPath = '/fixture/previous.jsonl';
  files.set(key, JSON.stringify(control));
  const g = await fixture(t, {}, { files, options: { acceptMainRebind: () => objectiveRoster(g.service).kickoff(null),
    verifyRecipient: async (pid, main) => pid === PROJECT && main.sessionId === BINDING.sessionId } });
  await g.service.resume({ projectId: PROJECT }, g.creator);
  await g.settled();
  const [wake] = sent(g);
  assert.ok(wake.text.includes('A {{problem}}.'));
  assert.ok(wake.text.includes('Main · restored context\nProject Notes: ' + context.projectNotes));
  assert.ok(wake.text.includes('Objective obj-A · Endpoint\nConsider the closed interval.\nTeam: Iris, Joy\nLeader: Iris'));
  assert.ok(wake.text.includes(standby.text) && wake.text.includes(syntheticMessage(3).text));
  assert.ok(!wake.text.includes(syntheticMessage(1).text));
  assert.equal(sent(g).length, 1);
  assert.equal(await g.service.notifyEvent(PROJECT, standby, { confirmRegistration: true }), true);
  await flush();
  assert.equal(sent(g).length, 1);
  assert.deepEqual((await g.service.outstanding(PROJECT)).map(r => r.delivery), ['accepted', 'accepted', 'accepted']);
  const row = [...g.files].filter(([name]) => name.startsWith('research/main-events/'))
    .map(([, data]) => JSON.parse(data)).find(r => r.source.eventId === standby.eventId);
  assert.deepEqual(row.attempts.map(a => a.state), ['rejected', 'accepted']);
});

test('only the bound Main may resume its own stop; this restores scheduling, not researchers or budget', async t => {
  const f = await fixture(t, {}, { options: { objectiveContext: async () => context } });
  const initial = await f.start({ maxAutomaticContinues: 1 });
  await f.service.notifyEvent(PROJECT, syntheticMessage(1), { confirmRegistration: true });
  await until(() => f.count('send') === 2);
  await f.settled();
  const args = { projectId: PROJECT };
  await f.service.stop(args, f.main);
  f.clock.jump(initial.nextAuditAt);
  await assert.rejects(f.service.resume({ ...args, maxAutomaticContinues: 2 }, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(f.service.resume(args, { ...f.main }), { code: 'MAIN_CONTROL_FORBIDDEN' });
  const active = await f.service.resume(args, f.main);
  assert.equal(active.state, 'active');
  assert.equal(active.goalId, initial.goalId);
  assert.deepEqual(active.continuationBudget, { limit: 1, reserved: 1 });
  assert.match(active.researchModeGuidance, /Strategic review/);
  assert.doesNotMatch(active.researchModeGuidance, /acknowledge|controlAt|auditAt|Research review/);
  f.end(); await flush();
  assert.equal(f.count('send'), 2);
  assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 1);
  await f.service.pause(args, f.creator);
  await assert.rejects(f.service.resume(args, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await f.service.resume(args, f.creator);
  assert.equal((await f.settled()).state, 'active');
});

test('F05 F13 replies and registered Facts do not wake Main; recovery merges missed beats without acknowledgements', async t => {
  const options = { objectiveContext: async () => context };
  const f = await fixture(t, {}, { options });
  const init = await f.start({ restartAuthorization: { resume: 'preserve-budget' }, maxAutomaticContinues: 3 });
  assert.equal('due' in init || 'ack' in init, false);
  f.end();
  const fact = { kind: 'fact_accepted', projectId: PROJECT, runId: syntheticMessage(1).runId,
    factId: '1234abcd00000001', statement: 'Equality includes 0.' };
  assert.equal(f.service.notifyEvent(PROJECT, { ...fact, factId: '1234abcd' }), false);
  assert.equal(await f.service.notifyEvent(PROJECT, fact, { confirmRegistration: true }), true);
  await flush();
  assert.equal(f.count('send'), 1);
  assert.equal((await f.status()).state, 'active');
  const now = f.clock.now() + 3 * AUDIT + BEAT + 100;
  const seed = { files: new Map(f.files), schedules: new Map(f.schedules), now, options };
  await f.service.dispose();
  const g = await fixture(t, {}, seed);
  await g.service.activateRestarts();
  const recovered = await g.settled();
  assert.equal(recovered.generation, init.generation + 2);
  assert.equal(recovered.continuationBudget.reserved, 0);
  assert.equal(recovered.nextControlAt, now + BEAT - 100);
  assert.equal(recovered.nextAuditAt, now + AUDIT - BEAT - 100);
  assert.equal(recovered.lastAuditAt, now - BEAT - 100);
  const text = sent(g)[0].text;
  assert.match(text, /Project Notes: Check the endpoint/);
  assert.match(text, /Team: Iris, Joy\nLeader: Iris/);
  assert.equal(text.split('Strategic review').length, 2);
  assert.doesNotMatch(text, /1234abcd|Equality includes|Research review|controlAt|auditAt|acknowledge/i);
  g.end(); await flush();
  assert.equal(g.count('send'), 1);
  await assert.rejects(g.service.invoke('acknowledge', { ...g.args(recovered), controlAt: now }, g.main), { code: 'MAIN_CONTROL_INVALID_ACTION' });
});

const sent = f => f.calls.filter(c => c.name === 'send').map(c => c.input);
for (const state of ['idle', 'busy', 'closing']) test('F02 F06 F07 private reports resist coalescing in ' + state + ' Main', async t => {
  let busy = false;
  const f = await fixture(t, { send: async input => ({
    accepted: !busy || input.deliverAs === 'steer', sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath,
  }) });
  await f.start();
  busy = state !== 'idle';
  if (busy) f.emit({ type: 'agent_start' });
  if (state === 'closing') f.emit({ type: 'turn_end', aborted: false });
  const expected = [];
  for (let i = 1; i <= 25; i++) {
    const e = syntheticMessage(i);
    if (i === 8) e.text += '帧'.repeat(65000) + ' last';
    expected.push({ sessionId: BINDING.sessionId, deliverAs: 'steer', text: e.text });
    assert.equal(f.service.notifyEvent(PROJECT, e), true);
    if (i === 9) f.service.notifyEvent(PROJECT, syntheticMessage(1));
  }
  assert.equal(f.service.notifyEvent(PROJECT, syntheticMessage(26, { refinementBranchId: 'branch-a' })), false);
  assert.equal(f.service.notifyEvent(PROJECT, syntheticMessage(27, { text: '  ' })), false);
  await until(() => f.count('send') === 26);
  await f.settled();
  assert.deepEqual(sent(f).slice(1), expected);
  assert.equal((await f.service.outstanding(PROJECT)).length, 25);
  const count = f.count('send');
  if (state !== 'idle') f.end();
  await flush();
  assert.equal(f.count('send'), count);
});

test('F08 F10 A receipt cannot retire B, distinguish rejection, unknown and agent failure', async t => {
  const entered = deferred(), gate = deferred();
  const f = await fixture(t, { send: async (_, n) => {
    if (n === 2) { entered.resolve(); await gate.promise; }
    if (n === 4) return { accepted: true, sessionId: 'different', sessionPath: BINDING.sessionPath };
    return { accepted: n !== 3, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
  } });
  await f.start();
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await entered.promise;
  try {
    for (const n of [2, 3, 4, 1]) f.service.notifyEvent(PROJECT, syntheticMessage(n));
    await flush();
    assert.equal(f.count('send'), 2);
    const rows = await f.service.outstanding(PROJECT);
    assert.equal(rows.length, 4);
    assert.equal(rows.find(r => r.eventId === syntheticMessage(1).eventId).delivery, 'sending');
    assert.equal(rows.find(r => r.eventId === syntheticMessage(2).eventId).delivery, 'pending');
  } finally { gate.resolve(); }
  await until(() => f.count('send') >= 5);
  await f.settled();
  f.emit({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'error' }] });
  f.emit({ type: 'error', source: 'session:send' });
  await flush();
  assert.equal((await f.status()).state, 'active');
  const rows = await f.service.outstanding(PROJECT);
  assert.deepEqual(rows.sort((a, b) => a.eventId.localeCompare(b.eventId)).map(r => r.delivery),
    ['accepted', 'rejected', 'unknown', 'accepted']);
  f.service.notifyEvent(PROJECT, syntheticMessage(5));
  await until(() => f.count('send') === 6);
  await f.settled();
  for (const [i, row] of sent(f).slice(1).entries()) {
    assert.equal(row.text, syntheticMessage(i + 1).text);
  }
  f.emit({ type: 'turn_end', aborted: true });
  await flush();
  assert.equal((await f.status()).state, 'blocked');
});

test('F11 F12 F13 reviews stay anchored at the event cap, strategic replaces simultaneous research review', async t => {
  const noon = Date.UTC(2026, 0, 10, 12);
  const f = await fixture(t, {}, { now: noon, options: { objectiveContext: async () => context } });
  const first = await f.start({ maxAutomaticContinues: 1 });
  for (const action of ['wait', 'continue_work']) await assert.rejects(f.service.invoke(action, f.args(first), f.main),
    { code: 'MAIN_CONTROL_INVALID_ACTION' });
  f.clock.jump(noon + 17 * 60000);
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(() => f.count('send') === 2);
  let status = await f.settled();
  assert.equal(status.nextControlAt, noon + BEAT);
  assert.equal(status.nextAuditAt, noon + AUDIT);
  assert.equal(status.continuationBudget.reserved, 1);
  f.service.notifyEvent(PROJECT, syntheticMessage(2));
  await flush();
  assert.equal(f.count('send'), 2);
  assert.equal((await f.service.outstanding(PROJECT)).length, 2);
  for (const [i, dt] of [BEAT, AUDIT].entries()) {
    f.clock.jump(noon + dt);
    await f.fire(status.alarm.id);
    await until(() => f.count('send') >= i + 3);
    status = await f.settled();
    assert.equal(status.nextControlAt, noon + dt + BEAT);
    assert.equal(status.nextAuditAt, noon + (i + 1) * AUDIT);
    assert.equal(status.continuationBudget.reserved, 1);
    const text = sent(f).at(-1).text;
    assert.equal(text.includes('Research review'), dt === BEAT);
    assert.equal(text.includes('Strategic review'), dt === AUDIT);
    assert.equal(text.includes(syntheticMessage(2).text), dt === BEAT);
    assert.ok(text.includes('Team: Iris, Joy'));
    assert.doesNotMatch(text, /dispatch idle|wait\(|workerId|Verification turn|controlAt|auditAt|acknowledge/i);
    f.end(); await flush();
    assert.equal(f.count('send'), i + 3);
  }
  await f.service.stop({ projectId: PROJECT }, f.creator);
  f.service.notifyEvent(PROJECT, syntheticMessage(3));
  await flush(); assert.equal(f.count('send'), 4);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(f.service.stop({ projectId: PROJECT }, f.main), { code: 'MAIN_CONTROL_INACTIVE' });
  assert.equal((await f.status()).state, 'stopped');
});

test('only Objective messages and Facts can enter the journal; unrelated task delivery cannot suppress an alert', async t => {
  const f = await fixture(t); await f.start();
  for (const kind of ['worker_handoff', 'worker_exited']) assert.equal(f.service.notifyEvent(PROJECT, syntheticMessage(1, { kind })), false);
  assert.equal(f.service.notifyEvent(PROJECT, syntheticMessage(1, { projectId: 'project-foreign' })), false);
  const text = '   $A\\to B$\n  final.  ';
  const report = syntheticMessage(1, { text, taskId: 'another-task', deliveryAttempt: 'another-attempt' });
  assert.equal(await f.service.notifyEvent(PROJECT, report, { confirmRegistration: true }), true);
  assert.equal(await f.service.notifyEvent(PROJECT, { ...report, text: 'conflict' }, { confirmRegistration: true }), false);
  f.service.notifyEvent(PROJECT, syntheticMessage(2, { text: '界'.repeat(180000) + 'end' }));
  await until(() => f.count('send') === 3);
  await f.settled();
  assert.deepEqual(sent(f).slice(1).map(s => s.text), [text, 'Outstanding events: team.status']);
  const rows = await f.service.outstanding(PROJECT);
  assert.equal(rows.length, 2);
  assert.ok(rows.some(r => r.text.endsWith('end') && !r.complete));
});

test('F10 crash while a result is being sent never guesses delivery or consumes future reviews', async t => {
  const gate = deferred(), began = deferred();
  const f = await fixture(t, { send: async (_, n) => {
    if (n === 2) { began.resolve(); await gate.promise; }
    return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
  } });
  const start = await f.start();
  f.service.notifyEvent(PROJECT, syntheticMessage(17));
  await began.promise;
  const seed = { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() };
  gate.resolve(); await f.settled();
  const g = await fixture(t, {}, seed);
  assert.equal((await g.status()).state, 'blocked');
  assert.equal((await g.status()).nextControlAt, start.nextControlAt);
  assert.equal(g.count('send'), 0);
  const unresolved = await g.service.outstanding(PROJECT);
  assert.deepEqual(unresolved.map(r => r.delivery), ['unknown']);
  assert.deepEqual((await f.service.outstanding(PROJECT)).map(r => r.delivery), ['accepted']);
  await g.service.activateRestarts();
  await flush();
  assert.equal(g.count('send'), 0);
});

test('F08 F10 pause during send, old evidence remains separate and the next activation does not restore budget', async t => {
  const gate = deferred(), began = deferred();
  const f = await fixture(t, { send: async (_, n) => {
    if (n === 2) { began.resolve(); await gate.promise; }
    return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
  } });
  const start = await f.start({ maxAutomaticContinues: 1 });
  f.service.notifyEvent(PROJECT, syntheticMessage(23));
  await began.promise;
  const paused = f.service.pause({ projectId: PROJECT }, f.creator);
  await flush();
  gate.resolve(); await paused;
  await until(async () => !(await f.status()).sendInFlight);
  assert.equal((await f.status()).state, 'paused');
  f.service.notifyEvent(PROJECT, syntheticMessage(24));
  await flush();
  assert.equal(f.count('send'), 2);
  await f.service.resume({ projectId: PROJECT }, f.creator);
  const resumed = await f.settled();
  assert.equal(resumed.continuationBudget.reserved, 1);
  assert.equal(resumed.nextControlAt, start.nextControlAt);
  assert.equal('due' in resumed, false);
  const message = sent(f).at(-1).text;
  assert.match(message, /Scheduling has resumed/);
  assert.ok(!message.includes(syntheticMessage(23).text) && message.includes(syntheticMessage(24).text));
  assert.doesNotMatch(message, /Verified Fact|Control review due/);
});

test('A06 a declined periodic review records failure without a debt or an immediate retry', async t => {
  const f = await fixture(t, { send: async (_, n) => ({
    accepted: n !== 2, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath,
  }) });
  const first = await f.start();
  f.clock.jump(first.nextControlAt);
  await f.fire(first.alarm.id);
  await until(async () => (await f.status()).send?.state === 'rejected');
  await flush();
  assert.equal((await f.status()).state, 'active');
  assert.equal(f.count('send'), 2);
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(() => f.count('send') === 3);
  await f.settled();
  assert.equal(sent(f).at(-1).text, syntheticMessage(1).text);
});

test('F08 F10 A06 an unreadable prior receipt neither replays that result nor blocks unrelated reports', async t => {
  const before = await fixture(t);
  await before.start();
  for (const n of [31, 32]) before.service.notifyEvent(PROJECT, syntheticMessage(n));
  await until(() => before.count('send') === 3);
  await before.settled();
  await before.service.pause({ projectId: PROJECT }, before.creator);
  const files = new Map(before.files);
  const damaged = [...files].find(([name, data]) =>
    name.startsWith('research/main-events/') && JSON.parse(data).source.eventId === syntheticMessage(31).eventId)[0];
  files.set(damaged, 'truncated event');
  const f = await fixture(t, {}, { files });
  await f.service.resume({ projectId: PROJECT }, f.creator);
  await flush();
  assert.equal((await f.status()).state, 'active');
  assert.match(sent(f)[0].text, /Some work remains unconfirmed/);
  assert.doesNotMatch(sent(f)[0].text, /undefined|Verified Fact/);
  assert.equal(await f.service.notifyEvent(PROJECT, syntheticMessage(31), { confirmRegistration: true }), false);
  for (const n of [32, 33]) f.service.notifyEvent(PROJECT, syntheticMessage(n));
  await until(() => f.count('send') === 2);
  await f.settled();
  assert.deepEqual(sent(f).slice(1).map(s => s.text), [syntheticMessage(33).text]);
  const results = await f.service.outstanding(PROJECT);
  assert.equal(results.filter(r => r.unavailable).length, 1);
  assert.deepEqual(results.filter(r => r.delivery === 'accepted').map(r => r.eventId).sort(),
    [syntheticMessage(32).eventId, syntheticMessage(33).eventId]);
  assert.equal(f.files.get(damaged), 'truncated event');
  await f.service.complete({ ...f.args(await f.status()), factIds: ['1234abcd00000001', '1234abcd00000002'] }, f.main);
  const restored = await fixture(t, {}, { files: f.files });
  assert.equal((await restored.status()).state, 'completed');
  const pending = await restored.service.outstanding(PROJECT);
  assert.deepEqual(pending.filter(r => r.eventId).map(r => r.eventId).sort(), ['event-32', 'event-33']);
  assert.equal(pending.filter(r => r.unavailable).length, 1);
  assert.equal(restored.count('send'), 0);
});

test('F08 F13 A06 withholding a revoked message cannot suppress an independently due review', async t => {
  let authorized = true;
  const f = await fixture(t, { write: row => {
    if (row.source?.kind === 'objective_message' && row.attempts.length) authorized = false;
  } }, { options: {
    verifyRecipient: async (_, __, source) => !source || authorized,
    checkOutstanding: async (_, rows) => authorized ? rows : [],
  } });
  const start = await f.start();
  f.clock.jump(start.nextControlAt);
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await flush();
  assert.equal(authorized, false);
  assert.equal(sent(f).length, 2);
  assert.match(sent(f)[1].text, /Research review/);
  assert.doesNotMatch(sent(f)[1].text, /Iris|Exact result/);
  const after = await f.settled();
  assert.equal(after.nextControlAt, start.nextControlAt + BEAT);
});

test('F08 a failed recipient check before send leaves an one merged recovery with its prior rejection intact', async t => {
  let unavailable = false;
  const f = await fixture(t, { write: row => {
    if (row.send?.kind === 'event' && row.send.state === 'pending') unavailable = true;
  } }, { options: { verifyRecipient: async () => {
    if (unavailable) throw Object.assign(new Error('Selection unavailable'), { code: 'APP_HOST_ERROR' });
    return true;
  } } });
  const start = await f.start();
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(async () => (await f.status()).state === 'blocked');
  await flush();
  assert.equal(f.count('send'), 1);
  unavailable = false;
  await f.service.resume({ projectId: PROJECT }, f.creator);
  const resumed = await f.settled();
  assert.equal(resumed.nextAuditAt, start.nextAuditAt);
  assert.deepEqual((await f.service.outstanding(PROJECT)).map(r => r.delivery), ['accepted']);
  assert.equal(f.count('send'), 2);
  assert.ok(sent(f)[1].text.includes(syntheticMessage(1).text));
  const record = JSON.parse([...f.files].find(([path]) => path.startsWith('research/main-events/'))[1]);
  assert.deepEqual(record.attempts.map(a => a.state), ['rejected', 'accepted']);
});

test('F12 an event receipt cannot retire a newer beat that became due in flight', async t => {
  const gate = deferred();
  const f = await fixture(t, { send: async (_, n) => {
    if (n === 2) await gate.promise;
    return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
  } });
  const start = await f.start();
  f.clock.jump(start.nextControlAt);
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(() => f.count('send') === 2);
  try {
    assert.match(sent(f)[1].text, /Research review/);
    assert.ok(sent(f)[1].text.endsWith(syntheticMessage(1).text));
    f.clock.jump(start.nextAuditAt);
    await f.fire((await f.status()).alarm.id);
    await until(async () => (await f.status()).nextAuditAt > start.nextAuditAt);
  } finally { gate.resolve(); }
  await until(() => f.count('send') === 3);
  await f.settled();
  assert.match(sent(f)[2].text, /Strategic review/);
  assert.doesNotMatch(sent(f)[2].text, /Research review|Report from/);
});
