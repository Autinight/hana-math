import test from 'node:test';
import { createProjectRoster, restoredContext } from '../packages/hana-math/project/roster.mjs';
import assert from 'node:assert/strict';
import { createMainControlService } from '../packages/hana-math/main-control-service.mjs';

const BEAT = 30 * 60 * 1000, AUDIT = 4 * 60 * 60 * 1000;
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
      async listSchedules() { call('listSchedules'); const rows = structuredClone([...schedules.values()]); return behavior.listSchedules ? behavior.listSchedules(rows) : rows; },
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
    end(stopReason = 'stop') {
      const message = { role: 'assistant', stopReason, content: [{ type: 'text', text: 'PRIVATE_MAIN_MESSAGE' }] };
      return listener?.({ type: 'agent_end', messages: [message] }, BINDING.sessionPath);
    },
    fire(id, patch = {}) { const record = schedules.get(id); assert.ok(record); return handler.run({ kind: 'schedule', scheduleId: id, input: structuredClone(record.payload), ...patch }); },
    rawHandler: event => handler.run(event),
    async settled() { await until(async () => { const s = await f.status(); return !s.sendInFlight && s.send?.state === 'accepted'; }); await flush(); return f.status(); },
    async start(options = {}) { await service.start({ projectId: PROJECT, authorized: true, ...options }, creator); return f.settled(); },
  };
  return f;
}

test('deferred historical alarm cannot hold startup or fresh admission', { timeout: 4000 }, async t => {
  const before = await fixture(t), freshId = 'project-fresh', key = `${BASE}/${PROJECT}.json`;
  const old = await before.start();
  const image = before.files.get(key), schedules = new Map(before.schedules);
  const staleEvent = { kind: 'schedule', scheduleId: old.alarm.id, input: schedules.get(old.alarm.id).payload };
  await before.service.dispose(); // Retain the pre-disposal crash image, with no live old owner.
  const entered = deferred(), release = deferred(), reads = [];
  const opening = fixture(t, { read: (_row, name) => reads.push(name), async getSchedule(id) {
    if (id === staleEvent.scheduleId) { entered.resolve('historical alarm lookup'); await release.promise; }
  } }, { files: [[key, image], [`${BASE}/project-unregistered.json`, '{}']], schedules,
    options: { includesProject: id => id === PROJECT || id === freshId } });
  try {
    const outcome = await Promise.race([opening.then(() => 'ready'), entered.promise]);
    assert.equal(outcome, 'ready', 'fresh admission must be reachable while the old alarm lookup is held');
    const f = await opening;
    assert.deepEqual(reads, []);
    assert.equal(f.service.diagnostic('project-unregistered'), null);
    assert.deepEqual(f.service.peekState(PROJECT), { managed: true, state: 'blocked', historicalDeferred: true });
    assert.deepEqual(f.service.monitorLifecycle(PROJECT), { state: 'unknown' });
    await assert.rejects(f.service.startFromSetup(PROJECT, BINDING), { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
    assert.equal(f.service.diagnostic(PROJECT).state, 'unknown');
    assert.throws(() => f.service.admit(PROJECT), { code: 'MAIN_CONTROL_WORK_DENIED' });
    assert.equal(f.service.assertAdmission(f.service.admit(freshId)), true);
    assert.deepEqual(before.rawHandler(staleEvent), { status: 'ignored' });
    assert.deepEqual(f.rawHandler(staleEvent), { status: 'ignored' });
    const fresh = await f.service.start({ projectId: freshId, authorized: true }, f.creator);
    assert.equal(fresh.state, 'active');
    const freshStatus = () => f.service.status({ projectId: freshId }, f.creator);
    await until(async () => (await freshStatus()).send?.state === 'accepted');
    await f.service.notifyEvent(freshId, syntheticMessage(1, { projectId: freshId }), { confirmRegistration: true });
    await until(async () => { const { send } = await freshStatus(); return send?.kind === 'event' && send.state === 'accepted'; });
    assert.deepEqual(sent(f).slice(1).map(s => s.text), [syntheticMessage(1).text]);
    assert.equal(f.count('schedule'), 1);
    assert.deepEqual(reads, []);
    assert.deepEqual(await f.service.prepareProject(PROJECT), { state: 'loaded' });
    const historical = await f.status();
    assert.equal(historical.managed, true);
    assert.equal(historical.state, 'blocked');
    assert.equal(historical.historicalDeferred, true);
    assert.equal(historical.goalId, old.goalId);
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

test('deferred resume confirms only its own alarm, fences concurrent requests and preserves review deadlines', { timeout: 4000 }, async t => {
  const before = await fixture(t), sibling = 'project-neighbor', key = `${BASE}/${PROJECT}.json`, otherKey = `${BASE}/${sibling}.json`;
  await before.start();
  before.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(() => before.count('send') === 2);
  const old = await before.settled(), image = before.files.get(key), schedules = new Map(before.schedules);
  assert.equal(old.send.kind, 'event');
  const stale = { kind: 'schedule', scheduleId: old.alarm.id, input: schedules.get(old.alarm.id).payload };
  const otherImage = JSON.stringify({ ...JSON.parse(image), projectId: sibling });
  await before.service.dispose();
  const entered = deferred(), release = deferred(), reads = [];
  const f = await fixture(t, { read: (_row, name) => reads.push(name), async getSchedule(id) {
    if (id === old.alarm.id) { entered.resolve(); await release.promise; }
  } }, { files: [[key, image], [otherKey, otherImage]], schedules });
  const args = { projectId: PROJECT };
  const outsider = { callToken: 'opaque-outsider-token', sessionPath: '/fixture/outsider.jsonl' };
  await assert.rejects(f.service.resume(args, outsider), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(f.service.resume({ ...args, maxAutomaticContinues: 5 }, f.main), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  assert.deepEqual(reads, []);
  await assert.rejects(f.service.start({ ...args, authorized: true }, f.creator), { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
  await assert.rejects(f.service.stop(args, f.creator), { code: 'MAIN_CONTROL_HISTORY_DEFERRED' });
  assert.deepEqual(reads, []);
  await assert.rejects(f.service.resume(args, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  assert.equal(f.count('getSchedule'), 0);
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
  assert.equal(active.nextControlAt, old.nextControlAt);
  assert.equal(active.nextAuditAt, old.nextAuditAt);
  assert.deepEqual(f.rawHandler(stale), { status: 'ignored' });
  assert.deepEqual(before.rawHandler(stale), { status: 'ignored' });
  assert.deepEqual(f.calls.filter(c => ['getSchedule', 'unschedule'].includes(c.name)), [
    { name: 'getSchedule', input: { id: old.alarm.id } }, { name: 'unschedule', input: { id: old.alarm.id } },
  ]);
  assert.equal(f.count('send'), 1);
  assert.match(sent(f)[0].text, /Research has resumed after an interruption/);
  assert.equal(sent(f)[0].text.includes(syntheticMessage(1).text), false);
  assert.deepEqual(reads, [key]);
  assert.equal(f.files.get(otherKey), otherImage);
});

for (const concern of ['schedule-receipt', 'pending-send', 'dispose']) test(`deferred resume fails closed on ${concern}`, { timeout: 4000 }, async t => {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const old = await before.start(), meta = JSON.parse(before.files.get(key));
  const schedules = new Map(before.schedules), entered = deferred(), release = deferred();
  if (concern === 'schedule-receipt') schedules.get(old.alarm.id).payload.token = 'foreign-token';
  if (concern === 'pending-send') meta.send.state = 'pending';
  const image = JSON.stringify(meta);
  await before.service.dispose();
  const f = await fixture(t, { async getSchedule() { if (concern === 'dispose') { entered.resolve(); await release.promise; } } },
    { files: [[key, image]], schedules });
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

async function alarmCrash(t, creation) {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const old = await before.start(), meta = JSON.parse(before.files.get(key));
  const row = before.schedules.get(old.alarm.id);
  if (creation) Object.assign(meta.alarm, { id: null, creation });
  await before.service.dispose();
  return { row, seed: { files: [[key, JSON.stringify(meta)]] } };
}

test('deferred pause never deletes by a stale alarm ID; retries require a matching receipt or explicit absence', async t => {
  const { row, seed } = await alarmCrash(t), behavior = {}, args = { projectId: PROJECT };
  const f = await fixture(t, behavior, { ...seed, schedules: [[row.scheduleId, { ...row, handlerKey: 'other' }]] });
  const paused = await f.service.pause(args, f.creator);
  assert.equal(paused.error, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
  assert.equal(paused.alarm.id, row.scheduleId);
  assert.equal(paused.goalCleanupPending, true);
  behavior.getSchedule = () => { throw Object.assign(new Error(), { code: 'APP_HOST_ERROR' }); };
  await assert.rejects(f.service.resume(args, f.creator), { code: 'APP_HOST_ERROR' });
  assert.equal(f.schedules.has(row.scheduleId), true);
  behavior.getSchedule = null;
  f.schedules.delete(row.scheduleId);
  assert.equal((await f.service.resume(args, f.creator)).state, 'active');
  assert.equal(f.count('getSchedule'), 3);
  assert.equal(f.count('unschedule'), 0);
  assert.equal(f.count('listSchedules'), 0);
});

test('deferred completed Goal remains readable with its original negative archive witness and unchanged journal', async t => {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const s = await before.start();
  const done = await before.service.complete({ ...before.args(s), factIds: ['0123456789abcdef'] }, before.main);
  const image = before.files.get(key), witness = before.service.dashboardCompletionSeal(PROJECT);
  assert.match(witness, /^[0-9a-f]{64}$/);
  await before.service.dispose();
  const f = await fixture(t, {}, { files: [[key, image]] });
  assert.deepEqual(f.service.monitorLifecycle(PROJECT), { state: 'unknown' });
  assert.equal(f.service.dashboardCompletionSeal(PROJECT), null);
  const [prepared, other] = await Promise.all([f.service.prepareProject(PROJECT), f.service.prepareProject('project-absent')]);
  assert.deepEqual(prepared, { state: 'loaded' });
  assert.deepEqual(other, { state: 'absent' });
  assert.deepEqual(f.service.monitorLifecycle(PROJECT), { state: 'completed' });
  assert.equal(f.service.dashboardCompletionSeal(PROJECT), witness);
  const historical = await f.status();
  for (const field of ['goalId', 'generation', 'revision', 'completion', 'nextControlAt', 'nextAuditAt']) assert.deepEqual(historical[field], done[field]);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_NOT_RESUMABLE' });
  await f.service.dispose();
  assert.equal(f.files.get(key), image);
  assert.deepEqual(f.calls.map(c => c.name), ['registerHandler', 'disposeHandler']);
});

test('deferred historical Goal can be paused directly without resuming or sending to Main', async t => {
  const before = await fixture(t), key = `${BASE}/${PROJECT}.json`;
  const old = await before.start();
  const image = before.files.get(key), schedules = new Map(before.schedules);
  await before.service.dispose();
  const f = await fixture(t, {}, { files: [[key, image]], schedules });
  const paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.historicalDeferred, undefined);
  assert.equal(paused.error, null);
  assert.equal(paused.generation, old.generation + 1);
  assert.equal(f.count('send'), 0);
  assert.equal(f.count('schedule'), 0);
  assert.equal(f.count('getSchedule'), 1);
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

test('an idle objective notifies once while another works; reviews show current staffing and points', async t => {
  const iris = { romanName: 'Iris', objectiveId: 'obj-A', assignment: 'Boundary', reserved: 2, status: 'standby', inFlight: true };
  const rose = { romanName: 'Rose', objectiveId: 'obj-B', assignment: 'Interior', reserved: 1, status: 'started', inFlight: true };
  const teamStatus = async () => ({ researchers: [iris, rose], capacity: 4, remaining: 1, inFlight: true });
  const f = await fixture(t, {}, { options: { teamStatus } });
  const start = await f.start();
  f.emit({ type: 'agent_start' });
  const change = async id => { f.service.notifyResearchState(PROJECT, id); await f.settled(); };
  await change();
  assert.equal(sent(f).length, 1, 'Iris is still processing mail');
  iris.inFlight = false;
  await change();
  assert.match(sent(f)[1].text, /obj-A · Boundary\nAll researchers are on standby\.\nIris · Capacity occupied: 2/);
  iris.inFlight = true; await change();
  iris.inFlight = false; await change();
  assert.equal(sent(f).length, 2);
  f.clock.jump(start.nextControlAt);
  f.fire(start.alarm.id);
  await until(() => sent(f).length === 3);
  assert.match(sent(f)[2].text, /Research review.*obj-A · Standby: Iris.*obj-B · Researching: Rose.*Capacity occupied: 2.*Available capacity: 1 \/ 4/s);
  const next = await f.settled();
  iris.status = 'started'; iris.inFlight = true; await change('obj-A');
  f.clock.jump(next.nextAuditAt);
  f.fire(next.alarm.id);
  await until(() => sent(f).length === 4);
  assert.match(sent(f)[3].text, /Strategic review.*obj-A · Researching: Iris.*Standby: 0/s);
  await f.settled();
  iris.status = 'standby'; iris.inFlight = false; await change();
  assert.equal(sent(f)[4].text, sent(f)[1].text);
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
  gate.resolve(); await until(async () => !(await f.status()).sendInFlight); await flush();
  const late = await f.status(); assert.equal(late.lateDelivery.state, outcome); assert.equal(late.send.late, true); assert.equal(f.count('send'), 1);
  f.end(); await flush(); assert.equal(f.count('send'), 1);
  if (action === 'stop') assert.strictEqual(f.callbacks.find(c => c.name === 'stopWorkers').ctx, f.creator);
  if (outcome === 'unknown') {
    const resumed = await f.service.resume({ projectId: PROJECT }, f.creator);
    assert.equal(resumed.state, 'active');
  }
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

test('ordinary pause and resume never reserve a worker stop or add extra sends', async t => {
  const f = await fixture(t); const initial = await f.start(), paused = await f.service.pause({ projectId: PROJECT }, f.creator);
  assert.equal(paused.workerStop.state, 'not-requested');
  await f.service.resume({ projectId: PROJECT }, f.creator); const resumed = await f.settled();
  assert.equal(resumed.workerStop.state, 'not-requested'); assert.equal(resumed.goalId, initial.goalId);
  assert.equal(resumed.generation, paused.generation + 1); assert.equal(f.count('send'), 2); assert.equal(f.count('schedule'), 2);
  assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 0);
});

for (const action of ['pause', 'stop']) test(`a persisted no-send event cancelled by ${action} retains the original receipt`, async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  const entered = f.gate(), release = f.gate(); let reserved;
  behavior.write = async record => { if (!reserved && record.send?.kind === 'event' && record.send.state === 'pending') { reserved = record; entered.resolve(); await release.promise; } };
  f.service.notifyEvent(PROJECT, syntheticMessage(1)); await entered.promise;
  const operation = f.service[action]({ projectId: PROJECT }, f.creator);
  await until(async () => (await f.status()).state === (action === 'pause' ? 'paused' : 'stopping'));
  release.resolve(); await operation; await until(async () => !(await f.status()).sendInFlight); await flush();
  const after = await f.status();
  assert.equal(reserved.send.state, 'pending');
  assert.equal(after.send.id, reserved.send.id);
  assert.equal(after.send.notSent, true);
  assert.equal(after.send.invoked, false); assert.equal(after.send.state, 'rejected'); assert.equal(f.count('send'), 1);
  assert.equal(after.state, action === 'pause' ? 'paused' : 'stopped');
});

for (const phase of ['reservation', 'receipt']) test(`event ${phase} persistence failure closes admission without another send`, async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  behavior.write = async record => {
    if (record.send?.kind === 'event' && record.send.state === (phase === 'reservation' ? 'pending' : 'accepted')) {
      throw Object.assign(new Error('OPAQUE_WRITE'), { code: 'EIO' });
    }
  };
  f.service.notifyEvent(PROJECT, syntheticMessage(1)); await until(async () => (await f.status()).persistenceFailed); await flush(); const failed = await f.status();
  assert.equal(failed.persistenceFailed, true);
  assert.throws(() => f.service.admit(PROJECT), { code: 'MAIN_CONTROL_WORK_DENIED' });
  assert.equal(f.count('send'), phase === 'reservation' ? 1 : 2);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_NOT_RESUMABLE' });
  behavior.write = null;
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

test('only the bound Main can block the Goal after repeated failures, without exposing its messages', async t => {
  const f = await fixture(t, { subscribe: async callback => callback({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] }, BINDING.sessionPath) });
  await f.start(); assert.equal(f.count('send'), 1);
  for (const sessionId of ['foreign', null, '']) f.emit({ type: 'turn_end', aborted: true, sessionId });
  await flush(); assert.equal((await f.status()).state, 'active');
  f.end('error'); await flush();
  assert.equal((await f.status()).state, 'active');
  f.end('error'); await flush();
  assert.equal((await f.status()).state, 'active');
  f.end('error'); await until(async () => (await f.status()).state === 'blocked');
  assert.equal(f.count('send'), 1);
  assert.doesNotMatch(JSON.stringify([await f.status(), f.writes]), /PRIVATE_MAIN_MESSAGE/);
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

test('a failed alarm intent write leaves no Host creation in flight and permits a clean retry', async t => {
  const behavior = {}, f = await fixture(t, behavior);
  behavior.write = record => {
    if (record.alarm?.creation !== 'pending') return;
    delete behavior.write;
    throw Object.assign(new Error(), { code: 'WRITE_FAILED' });
  };
  const args = { projectId: PROJECT };
  const blocked = await f.service.start({ ...args, authorized: true }, f.creator);
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.error, 'WRITE_FAILED');
  assert.equal(f.count('schedule'), 0);
  assert.equal(f.count('send'), 0);
  await f.service.resume(args, f.creator);
  assert.equal((await f.settled()).state, 'active');
  assert.equal(f.count('schedule'), 1);
  assert.equal(f.count('send'), 1);
});

test('failed schedule cleanup is retained and retries verify the original receipt', async t => {
  const behavior = {}, f = await fixture(t, behavior); await f.start();
  behavior.unschedule = async () => { throw Object.assign(new Error('PRIVATE_CLEANUP'), { code: 'APP_HOST_ERROR' }); };
  let result = await f.service.pause({ projectId: PROJECT }, f.creator); assert.equal(result.alarm.cleanup.state, 'failed'); assert.equal(result.goalCleanupPending, true);
  assert.equal(f.count('getSchedule'), 0);
  result = await f.service.pause({ projectId: PROJECT }, f.creator); assert.equal(f.count('unschedule'), 2);
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'APP_HOST_ERROR' });
  assert.equal(f.count('getSchedule'), 2);
  assert.equal(f.count('unschedule'), 3); assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CLEANUP/);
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
  const f = await fixture(t), old = await f.start();
  const key = `${BASE}/${PROJECT}.json`, record = JSON.parse(f.files.get(key));
  record.send.state = 'pending';
  const files = new Map([[key, JSON.stringify(record)]]);
  const g = await fixture(t, {}, { files, schedules: f.schedules });
  const state = await g.status();
  assert.equal(state.state, 'blocked'); assert.equal(state.send.state, 'pending');
  assert.equal(state.goalCleanupPending, true);
  const args = { projectId: PROJECT };
  await assert.rejects(g.service.resume(args, g.creator), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
  assert.deepEqual(g.files, files);
  assert.deepEqual(g.calls.map(c => c.name), ['registerHandler']);
  const paused = await g.service.pause(args, g.creator);
  assert.equal(paused.send.state, 'unknown'); assert.equal(paused.send.id, old.send.id);
  assert.equal(g.count('getSchedule'), 1); assert.equal(g.count('unschedule'), 1);
  assert.equal(g.count('send'), 0);
  await g.service.resume(args, g.creator);
  const resumed = await g.settled();
  assert.equal(resumed.state, 'active'); assert.notEqual(resumed.send.id, old.send.id);
  assert.equal(g.count('send'), 1);
});

test('recovery of a known accepted send needs explicit creator resume; past boundaries are not reset', async t => {
  const f = await fixture(t), original = await f.start();
  const g = await fixture(t, {}, { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() + BEAT + 5 });
  const blocked = await g.status(); assert.equal(blocked.state, 'blocked'); assert.equal(g.count('send'), 0);
  const outsider = { callToken: 'opaque-outsider-token', sessionPath: '/fixture/outsider.jsonl' };
  await assert.rejects(g.service.resume({ projectId: PROJECT }, outsider), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(g.service.resume({ projectId: PROJECT }, g.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  assert.deepEqual(g.calls.map(c => c.name), ['registerHandler']);
  assert.equal(g.writes.length, 0);
  await g.service.resume({ projectId: PROJECT }, g.creator); const resumed = await g.settled();
  assert.equal(resumed.generation, original.generation + 1);
  assert.equal(resumed.nextControlAt, original.nextControlAt + BEAT); assert.equal(resumed.nextAuditAt, original.nextAuditAt);
  assert.equal(g.count('send'), 2);
  assert.match(sent(g)[0].text, /Research has resumed after an interruption/);
  assert.match(sent(g)[1].text, /Research review/);
  assert.doesNotMatch(sent(g)[1].text, /Strategic review/);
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
  assert.match(sent(g)[0].text, /Research has resumed after an interruption/);
  assert.match(sent(g)[1].text, /Research review/);
  g.end(); await flush();
  assert.equal(g.count('send'), 2);
});

test('start cannot replace a setup Goal created while awaiting the Main binding', async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { getMainBinding: () => { entered.resolve(); return release.promise; } });
  const starting = f.service.start({ projectId: PROJECT, authorized: true }, f.creator);
  await entered.promise;
  const setup = await f.service.startFromSetup(PROJECT, BINDING);
  release.resolve();
  await assert.rejects(starting, { code: 'MAIN_CONTROL_ALREADY_EXISTS' });
  assert.equal((await f.status()).goalId, setup.goalId);
  assert.equal(f.count('schedule'), 1); assert.equal(f.count('send'), 0);
});

test('delayed recovery of one Goal cannot retry a rejected wake on another Goal', async t => {
  const f = await fixture(t); await f.start();
  const secondId = 'project-second', files = new Map(f.files), second = JSON.parse(files.get(`${BASE}/${PROJECT}.json`));
  // Two opaque Goal records share the fixture SID only for this controller
  // race; this is not evidence of a valid multi-project Host binding.
  Object.assign(second, { projectId: secondId, goalId: 'goal-second', alarm: null });
  files.set(`${BASE}/${secondId}.json`, JSON.stringify(second));
  const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const g = await fixture(t, { recoveryReadiness: async ({ projectId }) => {
    if (projectId === PROJECT) { entered.resolve(); await release.promise; }
    return { ready: true };
  }, send: async (_input, count) => ({ accepted: count !== 1, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath }) },
  { files, schedules: new Map(f.schedules), now: f.clock.now() });
  const loaded = await g.service.status({ projectId: secondId }, g.creator);
  const activation = g.service.resume({ projectId: PROJECT }, g.creator);
  await Promise.race([entered.promise, activation.then(() => assert.fail('resume bypassed readiness'))]);
  await g.service.resume({ projectId: secondId }, g.creator);
  await until(async () => { const s = await g.service.status({ projectId: secondId }, g.creator); return s.state === 'blocked' && !s.sendInFlight; });
  const changed = await g.service.status({ projectId: secondId }, g.creator);
  assert.ok(changed.generation > loaded.generation); assert.equal(changed.error, 'MAIN_CONTROL_SEND_REJECTED');
  const schedules = g.calls.filter(c => c.name === 'schedule' && c.input.payload.projectId === secondId).length;
  release.resolve(); await activation; await g.settled();
  const result = await g.service.status({ projectId: secondId }, g.creator);
  assert.equal(result.state, 'blocked'); assert.equal(result.generation, changed.generation); assert.equal(result.error, changed.error);
  assert.deepEqual(result.send, changed.send);
  assert.equal(g.calls.filter(c => c.name === 'schedule' && c.input.payload.projectId === secondId).length, schedules);
  assert.equal(g.count('send'), 2); // One rejected wake, one successful recovery.
});

test('late readiness failure cannot block a newer explicit creator epoch', async t => {
  const f = await fixture(t); await f.start();
  const entered = f.gate(), release = f.gate(); let first = true;
  const g = await fixture(t, { recoveryReadiness: async () => {
    if (!first) return { ready: true };
    first = false; entered.resolve(); await release.promise;
    throw Object.assign(new Error('fixture'), { code: 'PROJECT_MAIN_DENIED' });
  } }, { files: f.files, schedules: f.schedules });
  const args = { projectId: PROJECT };
  const timeout = assert.rejects(g.service.resume(args, g.creator), { code: 'MAIN_CONTROL_TIMEOUT' });
  await Promise.race([entered.promise, timeout.then(() => assert.fail('resume bypassed readiness'))]);
  g.clock.tick(60000); await timeout;
  assert.equal(g.count('send'), 0);
  await g.service.resume(args, g.creator); const newer = await g.settled();
  release.resolve(); await flush();
  assert.equal(g.count('send'), 1);
  const result = await g.status(); assert.equal(result.state, 'active'); assert.equal(result.generation, newer.generation); assert.equal(result.error, null);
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
  const first = await f.start();
  f.clock.jump(first.nextControlAt); await f.fire(first.alarm.id); await until(() => f.count('send') === 2); await f.settled();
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
    options: { inspectMainHandoff: ({ main }) => main.sessionId === BINDING.sessionId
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
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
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

test('an interrupted review never overrides conflicting delivery, scope or candidate evidence', async t => {
  const { m, aligned, committed, load } = await interruptedReview(t);
  for (const change of [r => { r.send.state = 'pending'; }, r => { r.send.acceptance = 'unknown'; }, r => { r.send.invoked = false; },
    r => { r.send.kind = 'continue'; }, r => { r.send.generation = r.generation; }, r => { r.send.completionError = 'OTHER'; },
    r => { r.lateDelivery.id = 'other'; }, r => { r.lateDelivery.generation++; }, r => { r.handoffWake.sendId = r.send.id; },
    r => { r.handoffWake.state = 'unknown'; }, r => { r.state = 'paused'; }]) {
    const f = await load(aligned, {}, { read: change }); await f.status();
    const plan = await f.service.prepareMainHandoff(PROJECT);
    assert.equal(plan.retiredReview, undefined);
    assert.deepEqual(plan.retiredUnsettled, { generation: m.generation });
    plan.guard();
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
  f.clock.tick(30000); await starting; await flush();
  await assert.rejects(f.service.resume({ projectId: PROJECT }, f.creator), { code: 'MAIN_CONTROL_SCHEDULE_UNSETTLED' });
  assert.equal(f.count('listSchedules'), 0);
  gate.resolve(); await flush(); const result = await f.status();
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

async function workerStopRestartFixture(t, behavior = {}) {
  const f = await fixture(t, { stopWorkers: async () => ({ requested: true, cleanupPending: true }),
    capture: () => ({ targets: [{ workerId: PERSON, runId: 'run-old', complete: true }] }), ...behavior });
  await f.start();
  const stopped = await f.service.stop({ projectId: PROJECT }, f.creator);
  await f.service.resume({ projectId: PROJECT }, f.creator); await f.settled();
  return { f, stopped };
}

test('dispose bounds handler unregistration and reports pending cleanup without a later write', async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { disposeHandler: () => { entered.resolve(); return release.promise; } });
  await f.start();
  const closing = f.service.dispose();
  await entered.promise;
  const files = new Map(f.files);
  f.clock.tick(30000);
  assert.deepEqual(await closing, { disposed: true, cleanupPending: true, errors: [{ code: 'MAIN_CONTROL_TIMEOUT' }] });
  release.resolve(); await flush();
  assert.deepEqual(f.files, files); assert.equal(f.count('disposeHandler'), 1);
});

test('workerStop lost receipt: a paused retry requires the original run, even across a second restart', async t => {
  const { f } = await workerStopRestartFixture(t), args = { projectId: PROJECT }, key = `${BASE}/${PROJECT}.json`;
  const intent = f.writes.find(m => m.workerStop.state === 'pending');
  const before = await fixture(t, {}, { files: [[key, JSON.stringify(intent)]] });
  const paused = await before.service.pause(args, before.creator);
  assert.equal(paused.workerStop.state, 'unknown');
  assert.ok(paused.generation > intent.workerStop.generation);
  let settled = false;
  const g = await fixture(t, { observe: ({ projectId, scope }) => ({ projectId, targets: scope.targets.map(target => ({ ...target,
    state: settled ? 'settled' : 'pending', reasons: settled ? [] : ['WORKER_STOP_RUN_PENDING'] })) }) }, { files: before.files });
  const force = { ...args, force: true };
  await assert.rejects(g.service.resume(args, g.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  await assert.rejects(g.service.stop(force, g.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  await assert.rejects(g.service.stop(force, g.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
  assert.equal(g.count('send'), 0);
  assert.deepEqual((await g.status()).workerStopScope, intent.workerStopScope);
  settled = true;
  const stopped = await g.service.stop(force, g.creator);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.workerStop.cleanupPending, false);
  assert.equal(stopped.workerStopReconciliation.state, 'settled');
  assert.equal(g.callbacks.some(c => c.name === 'captureWorkerStopScope'), false);
  const calls = g.callbacks.filter(c => c.name === 'stopWorkers');
  assert.deepEqual(calls.map(c => c.input.scope), [intent.workerStopScope, intent.workerStopScope]);
  assert.equal((await g.service.resume(args, g.creator)).state, 'active');
  assert.equal((await g.settled()).workerStopReconciliation.generation, intent.workerStop.generation);
  assert.equal(g.count('send'), 1);
});

test('workerStop force after restart keeps the timed-out scope and retires a pending Main send', async t => {
  const { f } = await workerStopRestartFixture(t), args = { projectId: PROJECT };
  const intent = f.writes.find(m => m.workerStop.state === 'pending');
  intent.workerStop = { ...intent.workerStop, state: 'unknown', error: 'MAIN_CONTROL_TIMEOUT' };
  intent.state = 'stopped';
  intent.send.state = 'pending';
  const g = await fixture(t, {}, { files: [[`${BASE}/${PROJECT}.json`, JSON.stringify(intent)]] });
  const force = { ...args, force: true };
  assert.equal((await g.status()).workerStop.error, 'MAIN_CONTROL_TIMEOUT');
  await assert.rejects(g.service.stop(force, g.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  const stopped = await g.service.stop(force, g.creator);
  assert.deepEqual(g.callbacks.find(c => c.name === 'stopWorkers').input.scope, intent.workerStopScope);
  assert.equal(stopped.send.state, 'unknown');
  assert.equal(g.count('send'), 0);
  await g.service.resume(args, g.creator);
  assert.notEqual((await g.settled()).send.id, intent.send.id);
  assert.equal(g.count('send'), 1);
});

test('workerStop lost receipt: missing, mismatched or incomplete targets cannot be recaptured', async t => {
  const { f } = await workerStopRestartFixture(t), args = { projectId: PROJECT };
  const intent = f.writes.find(m => m.workerStop.state === 'pending');
  const { workerStopScope: scope, ...withoutScope } = intent;
  for (const record of [
    withoutScope,
    { ...withoutScope, workerStop: { ...intent.workerStop, state: 'unknown', error: 'MAIN_CONTROL_TIMEOUT' } },
    { ...intent, workerStopScope: null },
    { ...intent, workerStopScope: { ...scope, generation: scope.generation + 1 } },
    { ...intent, workerStopScope: { ...scope, targets: [{ ...scope.targets[0], complete: false }] } },
  ]) {
    const g = await fixture(t, {}, {
      files: [[`${BASE}/${PROJECT}.json`, JSON.stringify(record)]] });
    await g.service.pause(args, g.creator);
    await assert.rejects(g.service.resume(args, g.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
    await assert.rejects(g.service.prepareMainHandoff(PROJECT), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
    await assert.rejects(g.service.stop({ ...args, force: true }, g.creator), { code: 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED' });
    assert.equal(g.callbacks.some(c => c.name === 'stopWorkers' || c.name === 'captureWorkerStopScope'), false);
    assert.equal(g.count('send'), 0);
  }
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
  const team = { capacity: 5, remaining: 3, researchers: [{ romanName: 'Iris', description: 'Geometry', cost: 2, status: 'busy' }] };
  const roster = createProjectRoster({
    pool: { roster: async () => team },
    getGoals: () => service, projects: new Map([[PROJECT, project]]), location: (_, name) => name,
    store: { readJson: async () => ({ problem: 'A {{problem}}.', operatorProfile: 'Keep $x$ fixed.' }) },
    referenceReader: { getObjectiveMounted: async () => [] },
    objectiveContext: async id => { assert.equal(id, PROJECT); return { ...context, team }; },
  });
  return { kickoff: info => roster.kickoff(project, info), update: () => roster.update({ projectId: PROJECT, reason: 'capacity' }) };
}

test('private setup delivers the operator text and roster once, then dispatches a durable capacity change', async t => {
  const f = await fixture(t);
  const roster = objectiveRoster(f.service);
  const info = await f.service.startFromSetup(PROJECT, { ...BINDING });
  const kickoff = await roster.kickoff(info);
  assert.ok(kickoff.includes(`Project ${PROJECT} · Goal\nA {{problem}}.\n\nOperator instructions\nKeep $x$ fixed.`));
  assert.match(kickoff, /Research team\nIris · Geometry · Cost 2 · busy\nAvailable capacity: 3 \/ 5/);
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
  // Capacity can change again while paused. The wake points to the live roster.
  assert.equal(f.count('send'), 2);
  assert.match(sent(f)[1].text, /team \(action: "status"\)/);
  assert.ok(!sent(f)[1].text.includes(pending.text));
  assert.deepEqual((await f.service.outstanding(PROJECT)).find(row => row.eventId === pending.eventId), pending);
});

test('replacing Main preserves notification history without replaying accepted, rejected or pending bodies', async t => {
  const f = await fixture(t, { send: async (_, n) => ({
    accepted: n !== 3, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath,
  }) });
  await f.start();
  const notify = event => f.service.notifyEvent(PROJECT, event, { confirmRegistration: true });
  const standby = syntheticMessage(2, { text: 'Objective obj-A · Endpoint\nAll researchers are on standby.\nIris · Capacity occupied: 2' });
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
  const handoff = await objectiveRoster(f.service).kickoff(null);
  const g = await fixture(t, {}, { files, options: { acceptMainRebind: () => handoff,
    verifyRecipient: async (pid, main) => pid === PROJECT && main.sessionId === BINDING.sessionId } });
  await g.service.resume({ projectId: PROJECT }, g.creator);
  await g.settled();
  const [wake] = sent(g);
  assert.equal(wake.text, handoff);
  assert.ok(wake.text.includes(restoredContext()));
  assert.ok(!wake.text.includes(context.projectNotes));
  const history = await g.service.outstanding(PROJECT);
  for (const [event, delivery] of [[syntheticMessage(1), 'accepted'], [standby, 'rejected'], [syntheticMessage(3), 'pending']]) {
    assert.ok(!wake.text.includes(event.text));
    assert.equal(history.find(row => row.text === event.text)?.delivery, delivery);
  }
  assert.equal(sent(g).length, 1);
  assert.equal(await g.service.notifyEvent(PROJECT, standby, { confirmRegistration: true }), true);
  await flush();
  assert.equal(sent(g).length, 1);
  assert.deepEqual(await g.service.outstanding(PROJECT), history);
});

test('bound Main cannot stop or resume scheduling, even with a settled stop', async t => {
  const f = await fixture(t);
  const args = { projectId: PROJECT };
  const initial = await f.start();
  const writes = f.writes.length;
  for (const input of [args, { ...args, force: true }]) {
    await assert.rejects(f.service.stop(input, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  }
  assert.equal(f.writes.length, writes);
  assert.equal(f.callbacks.some(c => c.name === 'stopWorkers'), false);
  assert.equal((await f.status()).generation, initial.generation);

  const stopped = await f.service.stop(args, f.creator);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.workerStop.cleanupPending, false);
  const afterStop = f.writes.length;
  await assert.rejects(f.service.resume(args, f.main), { code: 'MAIN_CONTROL_FORBIDDEN' });
  assert.equal(f.writes.length, afterStop);
  const current = await f.service.status(args, f.main);
  assert.equal(current.generation, stopped.generation);
  assert.equal(current.state, 'stopped');
  assert.equal(f.count('send'), 1);
  assert.equal(f.callbacks.filter(c => c.name === 'stopWorkers').length, 1);
  const resumed = await f.service.resume(args, f.creator);
  assert.equal(resumed.goalId, initial.goalId);
  assert.equal((await f.settled()).state, 'active');
  assert.equal(f.count('send'), 2);
});

const sent = f => f.calls.filter(c => c.name === 'send').map(c => c.input);
for (const state of ['idle', 'busy', 'closing']) test('private reports resist coalescing in ' + state + ' Main', async t => {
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

test('A receipt cannot retire B, distinguish rejection, unknown and agent failure', async t => {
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

test('reviews stay anchored across consecutive events, strategic replaces simultaneous research review', async t => {
  const noon = Date.UTC(2026, 0, 10, 12);
  const teamStatus = async () => ({ capacity: 3, remaining: 1, researchers: ['Iris', 'Joy'].map(romanName =>
    ({ romanName, objectiveId: 'obj-A', status: 'started', reserved: 1 })) });
  const f = await fixture(t, {}, { now: noon, options: { teamStatus } });
  await f.start();
  f.clock.jump(noon + 17 * 60000);
  f.service.notifyEvent(PROJECT, syntheticMessage(1));
  await until(() => f.count('send') === 2);
  let status = await f.settled();
  assert.equal(status.nextControlAt, noon + BEAT);
  assert.equal(status.nextAuditAt, noon + AUDIT);
  f.service.notifyEvent(PROJECT, syntheticMessage(2));
  await until(() => f.count('send') === 3);
  status = await f.settled();
  assert.equal(sent(f)[2].text, syntheticMessage(2).text);
  assert.equal((await f.service.outstanding(PROJECT)).length, 2);
  for (const [i, dt] of [BEAT, AUDIT].entries()) {
    f.clock.jump(noon + dt);
    await f.fire(status.alarm.id);
    await until(() => f.count('send') >= i + 4);
    status = await f.settled();
    assert.equal(status.nextControlAt, noon + dt + BEAT);
    assert.equal(status.nextAuditAt, noon + (i + 1) * AUDIT);
    const text = sent(f).at(-1).text;
    assert.equal(text.includes('Research review'), dt === BEAT);
    assert.equal(text.includes('Strategic review'), dt === AUDIT);
    assert.equal(text.includes(syntheticMessage(2).text), false);
    f.end(); await flush();
    assert.equal(f.count('send'), i + 4);
  }
});

test('crash while a result is being sent never guesses delivery or consumes future reviews', async t => {
  const gate = deferred(), began = deferred();
  const f = await fixture(t, { send: async (_, n) => {
    if (n === 2) { began.resolve(); await gate.promise; }
    return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
  } });
  const start = await f.start();
  f.service.notifyEvent(PROJECT, syntheticMessage(17));
  await began.promise;
  let seed;
  try {
    assert.equal(await f.service.notifyEvent(PROJECT, syntheticMessage(18), { confirmRegistration: true }), true);
    seed = { files: new Map(f.files), schedules: new Map(f.schedules), now: f.clock.now() };
  } finally { gate.resolve(); }
  await f.settled();
  const g = await fixture(t, {}, seed);
  assert.equal((await g.status()).state, 'blocked');
  assert.equal((await g.status()).nextControlAt, start.nextControlAt);
  assert.equal(g.count('send'), 0);
  const unresolved = await g.service.outstanding(PROJECT);
  assert.deepEqual(Object.fromEntries(unresolved.map(r => [r.eventId, r.delivery])), { 'event-17': 'unknown', 'event-18': 'pending' });
  assert.deepEqual((await f.service.outstanding(PROJECT)).map(r => r.delivery), ['accepted', 'accepted']);
  await assert.rejects(g.service.resume({ projectId: PROJECT, maxAutomaticContinues: 7 }, g.creator), { code: 'MAIN_CONTROL_INVALID_INPUT' });
  await assert.rejects(g.service.resume({ projectId: PROJECT }, g.creator), { code: 'MAIN_CONTROL_SEND_UNSETTLED' });
  assert.deepEqual(g.files, seed.files);
  assert.equal(g.count('send'), 0);
  await g.service.pause({ projectId: PROJECT }, g.creator);
  await g.service.resume({ projectId: PROJECT }, g.creator);
  await g.settled();
  assert.equal(g.count('send'), 1);
  assert.doesNotMatch(sent(g)[0].text, /Report from Iris/);
  assert.deepEqual(await g.service.outstanding(PROJECT), unresolved);
});

test('pause during send preserves accepted and pending events without replay', async t => {
  const gate = deferred(), began = deferred();
  const f = await fixture(t, { send: async (_, n) => {
    if (n === 2) { began.resolve(); await gate.promise; }
    return { accepted: true, sessionId: BINDING.sessionId, sessionPath: BINDING.sessionPath };
  } });
  const start = await f.start();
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
  assert.equal(Object.hasOwn(resumed, 'continuationBudget'), false);
  assert.equal(resumed.nextControlAt, start.nextControlAt);
  assert.equal('due' in resumed, false);
  const message = sent(f).at(-1).text;
  assert.match(message, /Scheduling has resumed/);
  assert.ok(Buffer.byteLength(message) < 1200, `plain resume too large: ${Buffer.byteLength(message)} bytes`);
  assert.ok(message.includes(restoredContext()));
  assert.doesNotMatch(message, /Report from/);
  assert.match(message, /outstanding events/);
  assert.deepEqual(Object.fromEntries((await f.service.outstanding(PROJECT)).map(r => [r.eventId, r.delivery])),
    { 'event-23': 'accepted', 'event-24': 'pending' });
  assert.doesNotMatch(message, /Verified Fact ·|Control review due/);
});

test('an unreadable prior receipt neither replays that result nor blocks unrelated reports', async t => {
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
  assert.match(sent(f)[0].text, /Research has resumed after an interruption/);
  // Restored context points to “Verified Facts and proof graph”; it does not include result bodies.
  assert.doesNotMatch(sent(f)[0].text, /undefined|Verified Fact\b|Report from Iris/);
  assert.equal(await f.service.notifyEvent(PROJECT, syntheticMessage(31), { confirmRegistration: true }), false);
  for (const n of [32, 33]) f.service.notifyEvent(PROJECT, syntheticMessage(n));
  await until(() => f.count('send') === 2);
  await f.settled();
  assert.deepEqual(sent(f).slice(1).map(s => s.text), [syntheticMessage(33).text]);
  const results = await f.service.outstanding(PROJECT);
  assert.equal(results.filter(r => r.unavailable).length, 1);
  assert.match(results.find(r => r.unavailable).unavailable, /Some work remains unconfirmed/);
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

test('withholding a revoked message cannot suppress an independently due review', async t => {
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

test('an event receipt cannot retire a newer beat that became due in flight', async t => {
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
    assert.equal(sent(f)[1].text, syntheticMessage(1).text);
    f.clock.jump(start.nextAuditAt);
    await f.fire((await f.status()).alarm.id);
    await until(async () => (await f.status()).nextAuditAt > start.nextAuditAt);
  } finally { gate.resolve(); }
  await until(() => f.count('send') === 3);
  await f.settled();
  assert.match(sent(f)[2].text, /Strategic review/);
  assert.doesNotMatch(sent(f)[2].text, /Research review|Report from/);
});
