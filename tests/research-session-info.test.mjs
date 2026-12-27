// Public SDK over fixed producer-shaped bus fixtures; no host/model/network calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { readResearchSessionInfo } from '../packages/hana-math/research-session-info.mjs';
import { confirmResearchSessionStop } from '../packages/hana-math/research-sessions.mjs';

function fixture() {
  const identity = { sessionId: 'stable-fixture', ownerPluginId: 'hana-math', visibility: 'plugin_private', agentId: 'saved-main',
    cwd: '/fixture/research/run/main', path: '/fixture/current-session.jsonl' };
  const get = { ...identity, namespace: 'app', sessionKind: 'internal-not-authority' };
  const row = { ...identity, kind: 'math-research:fixture:0', lifecycle: 'active' };
  const replies = { 'session:get': { session: get }, 'session:list': { sessions: [row] } };
  const hooks = {}, calls = [];
  const sdk = createAppSdk({ dataDir: '/fixture/data', models: {}, tools: {}, hooks: {}, media: {}, providers: {}, storage: { global: {}, agent: () => ({}) },
    bus: { async request(verb, input) {
      calls.push({ verb, input: structuredClone(input) });
      if (hooks[verb]) return hooks[verb](input);
      if (Object.hasOwn(replies, verb)) return structuredClone(replies[verb]);
      if (verb === 'session:abort') return { sessionId: identity.sessionId, aborted: false };
      if (verb === 'session:context') return { sessionId: identity.sessionId, isStreaming: false, isCompacting: false, pendingMessageCount: 0, systemPrompt: 'fixture', model: {} };
      assert.fail(`Unexpected SDK operation ${verb}`);
    } },
  });
  const record = { ...identity, kind: row.kind, sendState: 'accepted', sendPending: false, state: 'completed', modelStopReason: 'stop' };
  return { sdk, identity, get, row, record, replies, hooks, calls, read: (ref = { sessionId: identity.sessionId }) => readResearchSessionInfo(sdk, ref) };
}

test('get and list together identify the private session behind a Host alias', async () => {
  const f = fixture(); const result = await f.read({ sessionPath: '/fixture/host-alias.jsonl' });
  assert.partialDeepStrictEqual(result, { ...f.identity, namespace: 'app', kind: f.row.kind, lifecycle: 'active' });
});

test('a nullable list namespace leaves the namespace proof to get', async () => {
  const f = fixture(); f.row.namespace = null;
  assert.equal((await f.read()).namespace, 'app');
  f.get.namespace = 'home';
  await assert.rejects(f.read(), { code: 'SESSION_INFO_INVALID' });
  assert.equal(f.calls.some(c => c.verb === 'session:abort'), false);
});

for (const [label, change] of [
  ['get namespace absent', (f) => { delete f.get.namespace; f.row.namespace = 'app'; }],
  ['get non-app namespace', (f) => { f.get.namespace = 'home'; }],
  ['get foreign owner', (f) => { f.get.ownerPluginId = 'foreign'; }],
  ['get public visibility', (f) => { f.get.visibility = 'public'; }],
  ['get wrong stable ID', (f) => { f.get.sessionId = 'other'; }],
  ['list namespace contradictory', (f) => { f.row.namespace = 'code'; }],
  ['list owner contradictory', (f) => { f.row.ownerPluginId = 'foreign'; }],
  ['list agent contradictory', (f) => { f.row.agentId = 'other-agent'; }],
  ['list cwd contradictory', (f) => { f.row.cwd = '/other-project'; }],
  ['list locator contradictory', (f) => { f.row.path = '/other-session.jsonl'; }],
  ['public get lifecycle contradictory', (f) => { f.get.lifecycle = 'archived'; }],
  ['list public kind absent despite internal kind', (f) => { delete f.row.kind; }],
  ['list lifecycle absent', (f) => { delete f.row.lifecycle; }],
  ['stable ID absent from list', (f) => { f.replies['session:list'] = { sessions: [] }; }],
  ['stable ID duplicate with foreign owner', (f) => { f.replies['session:list'].sessions.push({ ...f.row, ownerPluginId: 'foreign' }); }],
]) test(`${label} fails closed before any stop`, async () => {
  const f = fixture(); change(f);
  await assert.rejects(confirmResearchSessionStop(f.sdk, f.record), { code: 'STOP_SESSION_MISMATCH' });
  assert.equal(f.calls.some((c) => c.verb === 'session:abort'), false);
});

for (const verb of ['session:get', 'session:list']) {
  test(`${verb} not-ready reply cannot establish ownership`, async () => {
    const f = fixture(); f.replies[verb] = { error: 'not-ready' };
    await assert.rejects(f.read(), { code: 'SESSION_INFO_INVALID' });
  });
  test(`${verb} SDK rejection retains its code`, async () => {
    const f = fixture(); f.hooks[verb] = async () => { throw Object.assign(new Error('fixture permission failure'), { code: 'APP_CAPABILITY_DENIED' }); };
    await assert.rejects(f.read(), { code: 'APP_CAPABILITY_DENIED' });
  });
  test(`${verb} unfinished lookup is bounded and cannot later authorize an abort`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(); let entered; const ready = new Promise((resolve) => { entered = resolve; });
    f.hooks[verb] = () => { entered(); return new Promise(() => {}); };
    const pending = assert.rejects(f.read(), { code: 'AUTHORITY_TIMEOUT' });
    await ready; t.mock.timers.tick(10000); await pending;
    assert.equal(f.calls.some((c) => c.verb === 'session:abort'), false);
  });
}

test('explicit home namespace accepts only owned public get/list projections; default and stop stay private', async () => {
  const f = fixture(); f.get.namespace = 'home'; f.get.visibility = f.row.visibility = 'public';
  f.get.modelId = f.row.modelId = 'fixture-model'; f.get.modelProvider = 'fixture-provider';
  f.get.systemPrompt = 'PRIVATE';
  const result = await readResearchSessionInfo(f.sdk, { sessionId: f.identity.sessionId }, { namespace: 'home' });
  assert.equal(result.namespace, 'home'); assert.equal(result.visibility, 'public'); assert.equal(result.ownerPluginId, 'hana-math');
  assert.equal(result.modelId, 'fixture-model'); assert.equal(result.modelProvider, 'fixture-provider');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  await assert.rejects(f.read(), { code: 'SESSION_INFO_INVALID' });
  await assert.rejects(confirmResearchSessionStop(f.sdk, f.record), { code: 'STOP_SESSION_MISMATCH' });
  assert.equal(f.calls.some((call) => call.verb === 'session:abort'), false);
});

for (const [label, change] of [
  ['private visibility', (f) => { f.get.visibility = f.row.visibility = 'plugin_private'; }],
  ['other owner', (f) => { f.get.ownerPluginId = f.row.ownerPluginId = 'other'; }],
  ['namespace absent', (f) => { delete f.get.namespace; }],
  ['namespace code', (f) => { f.get.namespace = 'code'; }],
]) test(`explicit home refuses ${label}`, async () => {
  const f = fixture(); f.get.namespace = 'home'; f.get.visibility = f.row.visibility = 'public'; change(f);
  await assert.rejects(readResearchSessionInfo(f.sdk, { sessionId: f.identity.sessionId }, { namespace: 'home' }), { code: 'SESSION_INFO_INVALID' });
});

for (const key of ['modelId', 'modelProvider']) test(`conflicting nonnull ${key} retains both narrow projections on the failure`, async () => {
  const f = fixture(); f.get.namespace = 'home'; f.get.visibility = f.row.visibility = 'public';
  f.get[key] = 'selected'; f.row[key] = 'other';
  await assert.rejects(readResearchSessionInfo(f.sdk, { sessionId: f.identity.sessionId }, { namespace: 'home' }), (error) => {
    assert.equal(error.code, 'SESSION_INFO_INVALID');
    assert.deepEqual(error.modelProjection.get[key], { state: 'value', value: 'selected' });
    assert.deepEqual(error.modelProjection.list[key], { state: 'value', value: 'other' });
    return true;
  });
});

test('invalid model metadata stays out of diagnostics', async () => {
  const f = fixture(); f.get.namespace = 'home'; f.get.visibility = f.row.visibility = 'public';
  f.get.modelId = { secret: 'PRIVATE' };
  await assert.rejects(readResearchSessionInfo(f.sdk, { sessionId: f.identity.sessionId }, { namespace: 'home' }), (error) => {
    assert.equal(error.code, 'SESSION_INFO_INVALID'); assert.deepEqual(error.modelProjection.get.modelId, { state: 'invalid' });
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE/); return true;
  });
});

test('the owner can confirm an idle private session', async () => {
  const f = fixture();
  assert.deepEqual(await confirmResearchSessionStop(f.sdk, f.record), { abortOutcome: 'idle-confirmed', sessionPath: f.identity.path });
});

for (const mode of ['archived', 'wrong-kind', 'list-missing']) test(`stop refuses ${mode} even if get appears owned`, async () => {
  const f = fixture();
  if (mode === 'archived') f.row.lifecycle = 'archived';
  else if (mode === 'wrong-kind') f.row.kind = 'unrelated';
  else f.replies['session:list'] = {};
  await assert.rejects(confirmResearchSessionStop(f.sdk, f.record), { code: 'STOP_SESSION_MISMATCH' });
  assert.equal(f.calls.some((c) => c.verb === 'session:abort'), false);
});
