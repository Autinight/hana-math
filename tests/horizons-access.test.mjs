import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { createHorizonAccess, registerHorizonSettings } from '../packages/hana-math/horizons/access.mjs';
import { mountHorizonSettings } from '../packages/hana-math/ui/assets/horizons-settings.mjs';

const denied = { code: 'HORIZONS_ACCESS_DENIED' };
const unavailable = { code: 'HORIZONS_UNAVAILABLE' };
const invalid = { code: 'HORIZONS_INVALID_INPUT' };
const never = () => assert.fail('unauthorized callback ran');
const context = { callToken: 'synthetic-only', sessionPath: 'fixture-only' };
const binding = { agentId: 'alpha', expectedRevision: 0 };
const publicAgent = id => ({ id, name: id.toUpperCase(), state: 'active', visibility: 'public', ownerPluginId: null,
  identity: 'private-profile', deletedAt: null });

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.resolve('.horizons-access-'));
  t.after(() => fs.rm(dataDir, { force: true, recursive: true }));
  const buckets = new Map();
  const host = { current: 'alpha', agents: ['alpha', 'beta'].map(publicAgent), lookups: [], scopes: [] };
  const sdk = {
    dataDir,
    agents: { async list(query) { host.lookups.push(query); return { agents: host.agents }; } },
    storage: { agent(...args) {
      host.scopes.push(args);
      const id = args.length ? args[0] : host.current;
      if (!id) throw new Error('synthetic-only fixture-only');
      if (!buckets.has(id)) buckets.set(id, new Map());
      return buckets.get(id);
    } },
  };
  const access = createHorizonAccess(sdk);
  return { access, host, sdk, buckets, file: path.join(dataDir, 'horizons', 'access.json') };
}

test('only unambiguous public native assistants are selectable; settings are projected, explicit and revisioned', async t => {
  const { access, host, file, buckets } = await fixture(t);
  host.agents.push(publicAgent('default'), publicAgent('__default__'),
    { ...publicAgent('retired'), state: 'retired' }, { ...publicAgent('deleted'), deletedAt: 'yesterday' },
    { ...publicAgent('owned'), ownerPluginId: 'hana-math' }, { ...publicAgent('private'), visibility: 'private' },
    { ...publicAgent('role'), plugin: { visibility: 'private', ownerPluginId: 'hana-math' } },
    publicAgent('duplicate'), { ...publicAgent('duplicate'), visibility: 'private' });
  const agents = [{ id: 'alpha', name: 'ALPHA' }, { id: 'beta', name: 'BETA' }];
  assert.deepEqual(await access.settings(), { agents, agentId: null, revision: 0 });
  assert.deepEqual(await access.bind({ agentId: null, expectedRevision: 0 }), { agents, agentId: null, revision: 0 });
  await assert.rejects(access.withDirector(context, never), denied);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  for (const agentId of ['default', '__default__', '', undefined]) await assert.rejects(access.bind({ ...binding, agentId }), invalid);
  for (const agentId of ['owned', 'private', 'role', 'duplicate', 'retired', 'deleted', 'absent']) {
    await assert.rejects(access.bind({ ...binding, agentId }), denied);
  }
  for (const fields of [{ expectedRevision: undefined }, { expectedRevision: '0' }, { principal: {} },
    { projectIds: [] }, { projectIds: ['project-a'] }]) {
    await assert.rejects(access.bind({ ...binding, ...fields }), invalid);
  }
  assert.equal(buckets.size, 0);
  const saved = await access.bind(binding);
  assert.deepEqual(saved, { agents, agentId: 'alpha', revision: 1 });
  assert.deepEqual(await access.settings(), saved);
  await assert.rejects(access.bind(binding), { code: 'HORIZONS_REVISION_CONFLICT' });
  assert.deepEqual(host.scopes, [['alpha']]);
  for (const query of host.lookups) assert.deepEqual(query, { scope: 'all', lifecycle: 'active' });
  const [credential] = buckets.get('alpha').values();
  const stored = await fs.readFile(file, 'utf8');
  assert.ok(credential && !stored.includes(credential));
  assert.doesNotMatch(stored, /private-profile|synthetic-only|fixture-only|projectIds/);
  assert.deepEqual(await access.withDirector(context, actor => actor), { role: 'director', agentId: 'alpha', revision: 1 });
});

test('saving the current healthy Director checks revision and eligibility but neither rewrites nor retires replies', async t => {
  const { access, host, sdk, buckets, file } = await fixture(t);
  const saved = await access.bind(binding), bucket = buckets.get('alpha');
  const same = { ...binding, expectedRevision: saved.revision };
  const original = await fs.stat(file);
  const writes = t.mock.method(bucket, 'set');
  const list = t.mock.fn(async () => []);
  sdk.tasks = { list };
  const other = createHorizonAccess(sdk);
  assert.deepEqual(await Promise.all([access.bind(same), other.bind(same)]), [saved, saved]);
  assert.equal((await fs.stat(file)).ino, original.ino);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(list.mock.callCount(), 0);
  assert.equal(await other.withBinding(1, actor => actor.agentId), 'alpha');
  await assert.rejects(access.bind(binding), { code: 'HORIZONS_REVISION_CONFLICT' });
  host.agents[0].state = 'retired';
  await assert.rejects(access.bind(same), denied);
});

test('saving the same Director repairs missing or mismatched credentials without invalidating the reply generation', async t => {
  const { access, sdk, buckets } = await fixture(t);
  const saved = await access.bind(binding), bucket = buckets.get('alpha');
  const [key] = bucket.keys();
  const list = t.mock.fn(async () => []);
  sdk.tasks = { list };
  for (const broken of [undefined, '0'.repeat(64)]) {
    if (broken === undefined) bucket.delete(key);
    else bucket.set(key, broken);
    await assert.rejects(access.withDirector(context, never), denied);
    assert.deepEqual(await access.bind({ ...binding, expectedRevision: 1 }), saved);
    assert.equal(await access.withDirector(context, actor => actor.revision), 1);
    assert.equal(await access.withBinding(1, actor => actor.agentId), 'alpha');
  }
  assert.equal(list.mock.callCount(), 0);
});

test('an unconfirmed credential read cannot replace the credential or revoke outstanding replies', async t => {
  const { access, sdk, buckets, file } = await fixture(t);
  const saved = await access.bind(binding), bucket = buckets.get('alpha');
  const same = { ...binding, expectedRevision: saved.revision };
  const list = t.mock.fn(async () => []);
  sdk.tasks = { list };
  const writes = t.mock.method(bucket, 'set');
  const read = t.mock.method(bucket, 'get', async () => { throw new Error(file); });
  await assert.rejects(access.bind(same), { ...unavailable, message: unavailable.code });
  read.mock.mockImplementation(async () => ({ error: file }));
  await assert.rejects(access.bind(same), { ...unavailable, message: unavailable.code });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(list.mock.callCount(), 0);
  assert.equal(await access.withBinding(1, actor => actor.agentId), 'alpha');
  read.mock.restore();
  assert.deepEqual(await access.bind(same), saved);
  assert.equal(await access.withDirector(context, actor => actor.revision), 1);
});

test('a legacy project list is ignored without rewriting the binding or replacing the credential', async t => {
  const { access, file, sdk } = await fixture(t);
  const saved = await access.bind(binding);
  const legacy = JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), projectIds: ['project-a'] });
  await fs.writeFile(file, legacy);
  const restarted = createHorizonAccess(sdk);
  assert.deepEqual(await restarted.settings(), saved);
  const director = { role: 'director', agentId: 'alpha', revision: 1 };
  assert.deepEqual(await restarted.withDirector(context, actor => actor), director);
  assert.deepEqual(await restarted.withBinding(1, actor => actor), director);
  assert.equal(await fs.readFile(file, 'utf8'), legacy);
});

test('Director requires a tool call, live public identity and implicit Host bucket, never a supplied identity', async t => {
  const { access, host, sdk } = await fixture(t);
  await access.bind(binding);
  for (const ctx of [undefined, {}, { ...context, callToken: ' ' }, { ...context, sessionPath: null },
    { ...context, document: {} }, { ...context, principal: { kind: 'app' } }, { ...context, appId: 'hana-math' }]) {
    await assert.rejects(access.withDirector(ctx, never), denied);
  }
  assert.deepEqual(host.scopes, [['alpha']]);
  for (const current of ['beta', 'default', '__default__', null]) {
    host.current = current;
    await assert.rejects(access.withDirector({ ...context, agentId: 'alpha' }, never), denied);
  }
  host.current = 'alpha';
  const restarted = createHorizonAccess(sdk);
  assert.equal(await restarted.withDirector(context, async (actor, guard) => {
    assert.deepEqual(actor, { role: 'director', agentId: 'alpha', revision: 1 });
    await guard();
    return 'ok';
  }), 'ok');
  assert.ok(host.scopes.slice(1).every(scope => scope.length === 0));
  await assert.rejects(access.withDirector(context, async (_, guard) => {
    host.agents[0].state = 'retired';
    await guard();
  }), denied);
  await assert.rejects(access.withDirector(context, never), denied);
  await assert.rejects(access.withBinding(1, never), denied);
  host.agents[0].state = 'active';
  sdk.storage.agent = () => ({ get: async () => { throw new Error('private-profile synthetic-only fixture-only'); } });
  await assert.rejects(access.withDirector(context, never), { ...denied, message: denied.code });
});

test('Main reply checks the exact revision without using Main as Director; rotation invalidates old evidence', async t => {
  const { access, host, buckets } = await fixture(t);
  await access.bind(binding);
  const old = new Map(buckets.get('alpha'));
  host.current = 'main';
  assert.equal(await access.withBinding(1, async (actor, guard) => {
    await guard();
    return actor.agentId;
  }), 'alpha');
  await assert.rejects(access.withBinding('1', never), denied);
  await access.bind({ agentId: 'beta', expectedRevision: 1 });
  host.current = 'alpha';
  await assert.rejects(access.withDirector(context, never), denied);
  await assert.rejects(access.withBinding(1, never), denied);
  assert.equal(await access.withBinding(2, actor => actor.agentId), 'beta');
  await access.bind({ ...binding, expectedRevision: 2 });
  assert.equal(await access.withDirector(context, actor => actor.revision), 3);
  buckets.set('alpha', old);
  await assert.rejects(access.withDirector(context, never), denied);
  await access.bind({ agentId: null, expectedRevision: 3 });
  await assert.rejects(access.withBinding(3, never), denied);
  await assert.rejects(access.withDirector(context, never), denied);
});

test('revocation waits for in-flight calls, and a queued call sees the new binding even across service handles', async t => {
  const { access, sdk } = await fixture(t);
  const other = createHorizonAccess(sdk);
  await access.bind(binding);
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const order = [];
  const call = access.withDirector(context, async (_, guard) => {
    entered.resolve();
    await finish.promise;
    await guard();
    order.push('committed');
  });
  await entered.promise;
  const revoke = other.bind({ agentId: null, expectedRevision: 1 }).then(() => order.push('revoked'));
  const reply = assert.rejects(access.withBinding(1, never), denied);
  finish.resolve();
  await Promise.all([call, revoke, reply]);
  assert.deepEqual(order, ['committed', 'revoked']);
});

test('guard rechecks persisted grants and caller evidence; corrupt state or storage failure never creates a binding', async t => {
  const { access, host, sdk, file } = await fixture(t);
  await access.bind(binding);
  await assert.rejects(access.withDirector(context, async (_, guard) => {
    host.current = 'beta';
    await guard();
  }), denied);
  sdk.storage.agent = () => ({ set: async () => { throw new Error(file); } });
  await assert.rejects(access.bind({ ...binding, expectedRevision: 1 }), { ...unavailable, message: unavailable.code });
  assert.equal((await access.settings()).revision, 1);
  await assert.rejects(access.withBinding(1, async (_, guard) => {
    await fs.writeFile(file, JSON.stringify({ agentId: null, revision: 2, credentialHash: null }));
    await guard();
  }), denied);
  await fs.writeFile(file, '{');
  await assert.rejects(access.settings(), unavailable);
  await assert.rejects(access.bind(binding), unavailable);
});

const stamp = { appId: 'hana-math', agentId: null, document: null, principal: { kind: 'app', appId: 'hana-math',
  credentialKind: 'app_surface_session', connectionKind: 'local', credentialId: 'fixture-ui' } };
function routes(access) {
  const handlers = new Map();
  const register = method => (route, handler) => handlers.set(`${method} ${route}`, handler);
  registerHorizonSettings({ get: register('GET'), post: register('POST') }, access);
  return (url, init, ui = stamp) => handlers.get(`${init.method} ${url}`)({
    req: { raw: new Request(`https://fixture.invalid${url}`, init) }, get: name => name === 'appRequestContext' ? ui : null,
  });
}
const url = '/settings/horizons';
const post = { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(binding) };

test('settings only accept this local app surface, JSON and bounded input; errors are redacted and never cached', async t => {
  const { access, sdk } = await fixture(t);
  const request = routes(access);
  for (const ui of [null, { ...stamp, document: {} }, { ...stamp, agentId: 'alpha' }, { ...stamp, appId: 'other' },
    ...[{ kind: 'user' }, { appId: 'other' }, { connectionKind: 'remote' }, { credentialKind: 'other' }, { credentialId: ' ' }]
      .map(fields => ({ ...stamp, principal: { ...stamp.principal, ...fields } }))]) {
    for (const init of [{ method: 'GET' }, post]) {
      const response = await request(url, init, ui);
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { ok: false, error: denied });
    }
  }
  assert.equal((await request(url, { ...post, signal: AbortSignal.abort() })).status, 403);
  assert.equal((await request(url, { ...post, headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await request(url, { ...post, body: '{' })).status, 400);
  assert.equal((await request(url, { ...post, body: `${' '.repeat(16384)}${post.body}` })).status, 413);
  assert.equal((await request(url, { ...post, body: JSON.stringify({ ...binding, callToken: 'synthetic-only' }) })).status, 400);
  const saved = await request(url, post);
  assert.deepEqual(await saved.json(), { ok: true, ...await access.settings() });
  assert.equal((await request(url, post)).status, 409);
  sdk.agents.list = async () => { throw new Error('private-profile fixture-only'); };
  const failed = await request(url, { ...post, body: JSON.stringify({ ...binding, expectedRevision: 1 }) });
  assert.deepEqual(await failed.json(), { ok: false, error: unavailable });
});

function panel(request) {
  const elements = [];
  const document = { createElement(tag) {
    const element = Object.assign(new EventTarget(), { tag, ownerDocument: document, value: '',
      append() {}, replaceChildren(...options) { this.options = options; }, setAttribute() {}, remove() {} });
    elements.push(element);
    return element;
  } };
  const view = mountHorizonSettings(document.createElement('main'), request);
  const get = tag => elements.find(element => element.tag === tag);
  return { director: get('select'), save: get('button'), view };
}

test('settings only save the selected Director and current revision on click', async t => {
  const { access } = await fixture(t);
  const calls = [];
  let response;
  const { director, save, view } = panel((path, init) => {
    calls.push(init.method === 'POST' ? JSON.parse(init.body) : init.method);
    response = routes(access)(path, init);
    return response;
  });
  t.after(() => view.destroy());
  await response;
  await turn();
  assert.equal(director.value, '');
  director.value = 'alpha';
  director.dispatchEvent(new Event('change'));
  assert.deepEqual(calls, ['GET']);
  save.dispatchEvent(new Event('click'));
  assert.deepEqual(calls, ['GET', binding]);
  await response;
  await turn();
  director.value = 'beta';
  director.dispatchEvent(new Event('change'));
  assert.equal((await access.settings()).agentId, 'alpha');
  save.dispatchEvent(new Event('click'));
  assert.deepEqual(calls.at(-1), { agentId: 'beta', expectedRevision: 1 });
  await response;
  assert.equal((await access.settings()).agentId, 'beta');
});

test('an offline assistant directory still displays the binding and permits explicit, revision-checked revocation', async t => {
  const { access, sdk } = await fixture(t);
  await access.bind(binding);
  sdk.agents.list = async () => { throw new Error('private-profile'); };
  sdk.storage = null;
  assert.deepEqual(await access.settings(), { agentId: 'alpha', revision: 1, agents: [] });
  await assert.rejects(access.bind({ ...binding, expectedRevision: 1 }), unavailable);
  await assert.rejects(access.bind({ agentId: null, expectedRevision: 0 }), { code: 'HORIZONS_REVISION_CONFLICT' });
  const { director, save, view } = panel(routes(access));
  t.after(() => view.destroy());
  await access.settings();
  await turn();
  assert.equal(director.value, 'alpha');
  assert.ok(director.options.some(item => item.textContent.includes('alpha')));
  assert.equal(save.disabled, true);
  director.value = '';
  director.dispatchEvent(new Event('change'));
  assert.equal(save.disabled, false);
  save.dispatchEvent(new Event('click'));
  await turn();
  assert.deepEqual(await access.settings(), { agentId: null, revision: 2, agents: [] });
});

test('X01 a self-binding or a replacement cannot silently transfer private staffing authority', async t => {
  const { access, host, sdk } = await fixture(t);
  await access.bind(binding);
  await assert.rejects(access.withStaffingDirector(context, never), denied);
  const same = await access.bind({ ...binding, expectedRevision: 1 }, { trustedSurface: true });
  assert.equal(same.revision, 1);
  const reopened = createHorizonAccess(sdk);
  await reopened.withStaffingDirector(context, async (actor, confirm) => {
    assert.equal(actor.agentId, 'alpha');
    assert.equal(await confirm(), true);
    host.current = 'beta';
    await assert.rejects(confirm(), denied);
  });
  await reopened.bind({ agentId: 'beta', expectedRevision: 1 });
  assert.equal(await access.withDirector(context, actor => actor.agentId), 'beta');
  await assert.rejects(access.withStaffingDirector(context, never), denied);
});
