import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { createResearchBindings, assertResearchOwner } from '../packages/hana-math/research-bindings.mjs';

// Official SDK over a fixed bus fixture, never a real host/model/filesystem.
// Agent metadata matches profile.test.mjs and app-contract/agents.d.ts;
// Current producers differ: get includes namespace but omits kind/lifecycle;
// list supplies kind/lifecycle but omits namespace. Neither is a create receipt.
const clone = structuredClone;
const getProjection = (session) => { const { kind, lifecycle, ...value } = clone(session); return { ...value, sessionKind: kind }; };
const listProjection = (session) => { const { namespace, ...value } = clone(session); return value; };
const ownedAgent = (role) => ({ id: `saved-${role}`, name: `Fixture ${role}`, state: 'active', deletedAt: null,
  ownerPluginId: 'hana-math', visibility: 'plugin_private',
  plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: role } });
function deferred() { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; }
const hasCode = (code) => (error) => error?.code === code;
function fixture(role = 'worker', workerId, cwd = `/fixture/research/fixture-run/${role}`, options = {}) {
  const binding = { ...(workerId === undefined ? {} : { workerId }), projectId: 'fixture-project', runId: 'fixture-run', role,
    agentId: `saved-${role}`, author: `saved-${role}`, sessionId: 'stable-session',
    sessionPath: '/fixture/sessions/original.jsonl', cwd };
  const session = { sessionId: binding.sessionId, path: binding.sessionPath, namespace: 'app',
    title: 'Opaque SDK fixture', firstMessage: 'Opaque fixture', agentId: binding.agentId,
    agentName: `Fixture ${role}`, modelId: 'opaque-model', messageCount: 0, cwd: binding.cwd,
    modified: 'fixture-time', ownerPluginId: 'hana-math', kind: 'research.fixture-run',
    visibility: 'plugin_private', lifecycle: 'active', archivedAt: null, thinkingLevel: null };
  const calls = []; const changes = []; const hooks = {};
  const state = { agents: [ownedAgent(role)], session, active: new Map([[binding.runId, true]]) };
  const context = { dataDir: '/unused-fixture', models: {}, tools: {}, hooks: {},
    storage: { global: {}, agent: () => ({}) }, media: {}, providers: {},
    bus: { async request(verb, input) {
    calls.push({ verb, input: clone(input) });
    if (hooks[verb]) return hooks[verb](input);
    if (verb === 'session:get') return { session: state.session.lifecycle === 'active' ? getProjection(state.session) : null };
    if (verb === 'session:list') {
      assert.deepEqual(input, { scope: 'own', lifecycle: 'all', ownerPluginId: 'hana-math', agentId: state.session.agentId });
      return { sessions: [listProjection(state.session)] };
    }
    if (verb === 'agent:list') return { agents: clone(state.agents) };
    assert.fail(`Unexpected SDK operation ${verb}`);
  } } };
  const sdk = createAppSdk(context);
  const service = createResearchBindings(sdk, {
    isRunActive: (runId) => state.active.get(runId),
    onLocatorChanged: async (changed) => { changes.push(clone(changed)); if (hooks.locator) await hooks.locator(changed); },
  });
  const invocation = { callToken: 'opaque-host-stamped-token', sessionPath: binding.sessionPath };
  service.register({ ...binding, ...options });
  return { service, sdk, state, binding, invocation, calls, hooks, changes,
    authorize: (tool = 'search_arxiv_theorems', caller = invocation) => service.authorize(tool, caller) };
}

test('trusted logical worker identity survives authorization; other roles and malformed identities reject it', async () => {
  const f = fixture('worker', 'worker-one');
  assert.equal((await f.authorize('fact_submit')).workerId, 'worker-one');
  assert.equal(f.service.snapshot()[0].workerId, 'worker-one');
  assert.equal(Object.hasOwn(await fixture().authorize(), 'workerId'), false);
  for (const role of ['main', 'verifier']) assert.throws(() => fixture(role, 'worker-one'), { code: 'BINDING_INVALID' });
  for (const workerId of ['', '../other', '/other', null, undefined]) {
    assert.throws(() => f.service.register({ ...f.binding, sessionId: 'other-session', workerId }), { code: 'BINDING_INVALID' });
  }
});

test('backend worker on a Windows drive retains exact Host cwd and cannot use another drive or locator alias as its identity', async () => {
  const cwd = String.raw`D:\Hana 工作区\project-fixture\worker-1`;
  const f = fixture('worker', 'worker-1', cwd);
  assert.equal((await f.authorize('fact_submit')).cwd, cwd);
  f.state.session.cwd = cwd.replace('D:', 'C:');
  await assert.rejects(f.authorize('fact_submit'), hasCode('CALLER_UNBOUND'));
  for (const bad of ['D:relative', String.raw`\root-relative`, String.raw`\\host\share`, String.raw`\\?\C:\fake`, String.raw`C:\root\..\other`])
    assert.throws(() => fixture('worker', 'worker-1', bad), hasCode('BINDING_INVALID'));
});

test('host resolves invocation path to stable ID; only host locator changes persist', async () => {
  const f = fixture();
  f.invocation.sessionPath = '/fixture/host-alias.jsonl';
  f.state.session.path = '/fixture/sessions/moved.jsonl';
  const result = await f.authorize();
  assert.equal(result.sessionId, 'stable-session');
  assert.equal(result.sessionPath, f.state.session.path);
  assert.deepEqual(f.changes, [result]);
  await f.authorize(); assert.equal(f.changes.length, 1);
});

for (const [role, permitted, forbidden] of [
  ['worker', 'fact_submit', 'math_verification_report'],
  ['verifier', 'math_verification_report', 'fact_submit'],
  ['main', 'fact_search', 'fact_submit'],
]) test(`${role} can use its own tools without taking over another role`, async () => {
  const f = fixture(role);
  assert.equal((await f.authorize(permitted)).role, role);
  await assert.rejects(f.authorize(forbidden), hasCode('ROLE_DENIED'));
});

for (const [key, value] of [
  ['ownerPluginId', 'foreign-app'], ['namespace', 'home'], ['visibility', 'public'],
  ['lifecycle', 'archived'], ['sessionId', 'unknown-session'],
  ['agentId', 'foreign-active-agent'], ['cwd', '/fixture/different-run'],
]) test(`host session mismatch ${key}=${String(value)} rejects`, async () => {
  const f = fixture(); f.state.session[key] = value;
  if (key === 'lifecycle') f.invocation.sessionPath = '/fixture/relocated-check.jsonl';
  await assert.rejects(f.authorize(), hasCode('CALLER_UNBOUND'));
  assert.equal(f.changes.length, 0);
});

for (const [label, change] of [
  ['retired', (a) => { a.state = 'retired'; }],
  ['deleted', (a) => { a.deletedAt = 'fixture-time'; }],
  ['foreign-owner', (a) => { a.ownerPluginId = 'foreign'; }],
  ['public', (a) => { a.visibility = 'public'; }],
  ['foreign-plugin-owner', (a) => { a.plugin.ownerPluginId = 'foreign'; }],
  ['public-plugin', (a) => { a.plugin.visibility = 'public'; }],
  ['not-role', (a) => { a.plugin.kind = 'assistant'; }],
  ['wrong-role', (a) => { a.plugin.roleId = 'main'; }],
]) test(`owned role metadata ${label} rejects`, async () => {
  const f = fixture(); change(f.state.agents[0]);
  await assert.rejects(f.authorize(), hasCode('ROLE_DENIED'));
});

for (const visibility of ['plugin_private', 'private']) test(`profile-compatible agent visibility ${visibility}`, async () => {
  const f = fixture(); f.state.agents[0].visibility = visibility; f.state.agents[0].plugin.visibility = visibility;
  assert.equal((await f.authorize()).agentId, f.binding.agentId);
});

test('missing/duplicate agent identity and explicit SDK failure fail closed', async () => {
  for (const agents of [[], [ownedAgent('worker'), ownedAgent('worker')]]) {
    const f = fixture(); f.state.agents = agents;
    await assert.rejects(f.authorize(), hasCode('ROLE_DENIED'));
  }
  for (const reply of [
    { ok: false, agents: [ownedAgent('worker')] }, { error: 'unavailable', agents: [ownedAgent('worker')] },
  ]) {
    const f = fixture(); f.hooks['agent:list'] = async () => reply;
    await assert.rejects(f.authorize(), hasCode('AUTHORITY_UNAVAILABLE'));
  }
  for (const reply of [{ session: null }, { ok: false, session: fixture().state.session }]) {
    const f = fixture(); f.hooks['session:get'] = async () => reply;
    await assert.rejects(f.authorize(), hasCode('CALLER_UNBOUND'));
  }
});

test('external invocations and invented context authority cannot bind an unknown session', async () => {
  const f = fixture();
  for (const caller of [null, {}, [], { sessionPath: f.binding.sessionPath },
    { callToken: '', sessionPath: f.binding.sessionPath }, { callToken: 1, sessionPath: f.binding.sessionPath }]) {
    await assert.rejects(f.authorize('fact_search', caller), hasCode('CALLER_UNBOUND'));
  }
  assert.equal(f.calls.length, 0);
  f.state.session.sessionId = 'unknown';
  await assert.rejects(f.authorize('fact_submit', { ...f.invocation, role: 'worker', projectId: f.binding.projectId,
    runId: f.binding.runId, sessionId: f.binding.sessionId }), hasCode('CALLER_UNBOUND'));
});

test('run filtering and closeRun never close another run with the same agent', async () => {
  const f = fixture();
  const second = { ...f.binding, runId: 'second-run', sessionId: 'second-session',
    cwd: '/fixture/research/second-run/worker', sessionPath: '/fixture/second.jsonl' };
  f.service.register(second); f.state.active.set(second.runId, true);
  f.service.closeRun(f.binding.runId);
  await assert.rejects(f.authorize(), hasCode('CALLER_UNBOUND'));
  f.state.session = { ...f.state.session, sessionId: second.sessionId, cwd: second.cwd, path: second.sessionPath };
  assert.equal((await f.authorize()).runId, second.runId);
  assert.equal(f.service.snapshot(f.binding.runId)[0].active, false);
  assert.equal(f.service.snapshot(second.runId)[0].active, true);
  f.state.session.cwd = f.binding.cwd;
  await assert.rejects(f.authorize(), hasCode('CALLER_UNBOUND'));
});

for (const [stage, action] of [['session:get', 'close'], ['agent:list', 'closeRun'], ['locator', 'stop']]) {
  test(`${action} while awaiting ${stage} rejects authorization`, async () => {
    const f = fixture(); const entered = deferred(); const release = deferred();
    if (stage === 'locator') f.state.session.path = '/fixture/moved.jsonl';
    f.hooks[stage] = async () => {
      entered.resolve(); await release.promise;
      return stage === 'session:get' ? { session: getProjection(f.state.session) }
        : { agents: clone(f.state.agents) };
    };
    const authorization = f.authorize();
    await entered.promise;
    if (action === 'close') f.service.close(f.binding.sessionId);
    else if (action === 'closeRun') f.service.closeRun(f.binding.runId);
    else f.state.active.set(f.binding.runId, false);
    release.resolve();
    await assert.rejects(authorization, hasCode(stage === 'session:get' ? 'CALLER_UNBOUND' : 'RUN_INACTIVE'));
    assert.equal(f.service.snapshot()[0].sessionPath, f.binding.sessionPath);
  });
}

test('explicitly inactive binding cannot authorize even with an active run', async () => {
  const f = fixture();
  f.service.register({ ...f.binding, sessionId: 'inactive-session', active: false });
  f.state.session.sessionId = 'inactive-session';
  await assert.rejects(f.authorize(), hasCode('CALLER_UNBOUND'));
});

test('locator persistence rejection never changes binding; successful retry updates it', async () => {
  const f = fixture(); f.state.session.path = '/fixture/moved.jsonl';
  const failure = Object.assign(new Error('opaque fixture storage failure'), { code: 'FIXTURE_WRITE_FAILED' });
  f.hooks.locator = async (changed) => { changed.role = 'main'; throw failure; };
  await assert.rejects(f.authorize(), (error) => error === failure);
  assert.equal(f.service.snapshot()[0].sessionPath, f.binding.sessionPath);
  assert.equal(f.service.snapshot()[0].role, 'worker');
  delete f.hooks.locator;
  assert.equal((await f.authorize()).sessionPath, f.state.session.path);
});

test('missing host locator rejects rather than trusting invocation path', async () => {
  const f = fixture(); delete f.state.session.path;
  await assert.rejects(f.authorize(), hasCode('CALLER_UNBOUND'));
});

test('owner control requires exact originating host-stamped conversation, never token decoding', () => {
  const run = { owner: { sessionId: 'origin-stable', sessionPath: '/fixture/origin.jsonl' } };
  const caller = { callToken: 'opaque-host-token', sessionPath: '/fixture/origin.jsonl' };
  assert.equal(assertResearchOwner(run, caller), undefined);
  for (const path of ['/fixture/foreign.jsonl', '/fixture/moved-origin.jsonl', '/fixture/./origin.jsonl']) {
    assert.throws(() => assertResearchOwner(run, { ...caller, sessionPath: path, sessionId: 'origin-stable' }), hasCode('OWNER_DENIED'));
  }
  for (const owner of [null, {}, { sessionId: '', sessionPath: caller.sessionPath }, { sessionId: 123, sessionPath: caller.sessionPath }]) {
    assert.throws(() => assertResearchOwner({ owner }, caller), hasCode('OWNER_DENIED'));
  }
  assert.throws(() => assertResearchOwner(run, { sessionPath: caller.sessionPath }), hasCode('CALLER_UNBOUND'));
});

test('a stable session cannot be claimed by another run or reopened after closing', () => {
  const f = fixture();
  assert.throws(() => f.service.register({ ...f.binding, runId: 'different-run' }), hasCode('BINDING_CONFLICT'));
  f.service.close(f.binding.sessionId);
  assert.throws(() => f.service.register(f.binding), hasCode('BINDING_CONFLICT'));
});

test('unbound external caller returns CALLER_UNBOUND instead of APP_HOST_ERROR', async () => {
  // 1) No active bound runs: fails closed before any session:get call.
  const idle = fixture();
  idle.service.close(idle.binding.sessionId);
  await assert.rejects(idle.authorize('gm_add', { callToken: 'tok', sessionPath: '/user/creator.jsonl' }), hasCode('CALLER_UNBOUND'));
  assert.equal(idle.calls.length, 0);

  // 2) Active bound run exists, external creator path rejected by Host session:get -> CALLER_UNBOUND.
  const active = fixture();
  active.hooks['session:get'] = async () => {
    throw Object.assign(new Error('Session not owned by plugin'), { code: 'APP_HOST_ERROR', operation: 'session:get' });
  };
  await assert.rejects(active.authorize('gm_add', { callToken: 'tok', sessionPath: '/user/creator.jsonl' }), hasCode('CALLER_UNBOUND'));

  // 3) Matched active worker path still surfaces genuine Host APP_HOST_ERROR.
  await assert.rejects(active.authorize('gm_add', active.invocation), hasCode('APP_HOST_ERROR'));
});

test('project worker binding may use workerId as author while rejecting arbitrary author spoofing', async () => {
  const f = fixture('worker', 'worker-2');
  const registered = f.service.register({ ...f.binding, sessionId: 'worker-2-session', author: 'worker-2' });
  assert.equal(registered.author, 'worker-2');
  assert.equal(registered.workerId, 'worker-2');
  assert.throws(() => f.service.register({ ...f.binding, sessionId: 'spoof-session', author: 'worker-3' }), hasCode('BINDING_INVALID'));
});

test('a fresh request rechecks ownership even while another authorization is in flight', async t => {
  const f = fixture('worker', 'worker-1');
  const sent = deferred(), release = deferred();
  t.after(release.resolve);
  f.hooks['agent:list'] = async () => {
    const agents = clone(f.state.agents);
    delete f.hooks['agent:list'];
    sent.resolve();
    await release.promise;
    return { agents };
  };
  const pending = f.authorize('fact_get');
  await sent.promise;
  f.state.agents[0].ownerPluginId = 'foreign';
  const second = assert.rejects(f.authorize('fact_search'), hasCode('ROLE_DENIED'));
  release.resolve();
  await Promise.allSettled([pending]);
  await second;
});

test('a refinement Worker uses the shared submission tool without acquiring Objective privileges', async () => {
  const f = fixture('worker', 'worker-one', undefined, { refinement: true });
  assert.equal((await f.authorize('fact_submit')).workerId, 'worker-one');
  for (const tool of ['worker_fact_graph', 'objective_report']) {
    await assert.rejects(f.authorize(tool), hasCode('ROLE_DENIED'));
  }
});
