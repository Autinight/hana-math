import assert from 'node:assert/strict';
import test from 'node:test';
import { createProfileService, editorResponse, registerEditors } from '../packages/hana-math/profile-service.mjs';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { createProjectMainSession } from '../packages/hana-math/project-main-session.mjs';

const clone = (value) => structuredClone(value);
const publicAgent = (id, extra = {}) => ({ id, name: id, state: 'active', deletedAt: null, visibility: 'public', ownerPluginId: null, plugin: { visibility: 'public', ownerPluginId: null }, ...extra });
const ownAgent = (id, roleId, extra = {}) => ({ ...publicAgent(id), visibility: 'plugin_private', ownerPluginId: 'hana-math', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId }, ...extra });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMiwAAAAASUVORK5CYII=';
const draft = (editor, extra = {}) => ({ revision: editor.revision, name: editor.name, latinName: editor.latinName, model: editor.model || { provider: 'p', id: 'm' }, identity: editor.identity, agentsMd: editor.agentsMd, ...extra });

// These fixtures follow the inspected public host implementation: ResourceIO read
// returns {content, version, metadata}; stat returns {exists, isDirectory, version};
// mutation returns {changeType, version}, or {ok:false, conflict:true, version}.
function fixture() {
  const calls = []; const store = new Map(); const agents = new Map(); const configs = new Map(); const files = new Map();
  const hooks = {}; let clock = 0;
  const models = [{ provider: 'p', id: 'm', name: 'Model', apiKey: 'DO_NOT_LEAK' }, { provider: 'q', id: 'n', name: 'Other' }];
  const roles = new Map(['main', 'refiner', 'worker', 'verifier'].map((id) => [id, { roleId: id, appId: 'hana-math', agent: { name: id }, prompts: { identity: `${id} identity`, agents: `${id} agents`, publicAgents: 'not editable' } }]));
  const fileKey = (ref) => `${ref.name}/${ref.path}`;
  function putFile(id, path, text) { files.set(`${id}/${path}`, { content: text, version: { mtimeMs: ++clock, size: Buffer.byteLength(text) } }); }
  function add(agent) {
    agents.set(agent.id, clone(agent));
    configs.set(agent.id, { agent: { name: agent.name, latinName: 'Original', latinNameSource: 'user' }, models: { chat: { provider: 'p', id: 'm' }, utility: { provider: 'hidden', id: 'utility' } }, api: { api_key: 'MASKED_SECRET' }, unrelated: { keep: true } });
    putFile(agent.id, 'identity.md', `${agent.id} identity`); putFile(agent.id, 'AGENTS.md', `${agent.id} agents`);
  }
  function refCheck(ref) {
    assert.equal(ref.kind, 'agent'); assert.ok(['identity.md', 'AGENTS.md'].includes(ref.path));
    assert.deepEqual(Object.keys(ref), ['kind', 'name', 'path']);
  }
  async function invoke(verb, input) {
    calls.push([verb, clone(input)]);
    if (hooks[verb]) { const result = await hooks[verb](input); if (result !== undefined) return result; }
    if (verb === 'agent:list') return { agents: [...agents.values()].filter((agent) => (input?.scope === 'all' || agent.ownerPluginId === 'hana-math') && (input?.lifecycle === 'all' || agent.state === 'active')).map(clone) };
    if (verb === 'agent:config') return configs.has(input.agentId) ? { config: clone(configs.get(input.agentId)) } : { error: 'agent_not_found' };
    if (verb === 'role:get') return { role: clone(roles.get(input.roleId)) };
    if (verb === 'role:list') return { roles: clone([...roles.values()]) };
    if (verb === 'model:list') return { models: clone(models) };
    if (verb === 'agent:create-from-role') {
      assert.equal(input.importMemory, false);
      if (agents.has(input.id)) throw new Error('Agent already exists');
      add(ownAgent(input.id, input.roleId, { name: roles.get(input.roleId).agent.name }));
      configs.get(input.id).agent.latinName = '';
      putFile(input.id, 'identity.md', roles.get(input.roleId).prompts.identity);
      putFile(input.id, 'AGENTS.md', roles.get(input.roleId).prompts.agents);
      return { agent: { id: input.id, ownerPluginId: 'hana-math', visibility: 'plugin_private', roleId: input.roleId } };
    }
    if (verb === 'agent:update') {
      configs.get(input.agentId).agent.name = input.name; agents.get(input.agentId).name = input.name;
      return { agent: { id: input.agentId, name: input.name } };
    }
    if (verb === 'agent:update-config') {
      const config = configs.get(input.agentId);
      if (Object.hasOwn(input.partial, 'tool_call_mode')) config.tool_call_mode = input.partial.tool_call_mode;
      if (input.partial.agent) for (const [key, value] of Object.entries(input.partial.agent)) { if (value === null) delete config.agent[key]; else config.agent[key] = value; }
      if (input.partial.models) {
        for (const [key, value] of Object.entries(input.partial.models)) {
          if (value === null) delete config.models[key];
          else config.models[key] = clone(value);
        }
      }
      return { config: clone(config) };
    }
    throw new Error(`Unexpected operation ${verb}`);
  }
  const context = {
    dataDir: '/unused/app-data', bus: { request: invoke }, models: {}, tools: {}, hooks: {}, media: {}, providers: {},
    storage: { global: {
      async get(key, fallback) { calls.push(['storage.get', key]); return clone(store.has(key) ? store.get(key) : fallback); },
      async set(key, value) { calls.push(['storage.set', key, clone(value)]); if (hooks['storage.set']) await hooks['storage.set'](key, value); store.set(key, clone(value)); },
    } },
    resources: {
      async stat(ref) {
        refCheck(ref); calls.push(['resources.stat', clone(ref)]);
        if (hooks.stat) await hooks.stat(ref);
        const file = files.get(fileKey(ref));
        return file ? { exists: true, isDirectory: false, version: clone(file.version) } : { exists: false, isDirectory: false };
      },
      async read(ref) {
        refCheck(ref); calls.push(['resources.read', clone(ref)]);
        if (hooks.read) { const result = await hooks.read(ref); if (result !== undefined) return result; }
        const file = files.get(fileKey(ref));
        return file ? { content: Buffer.from(file.content).toJSON(), version: clone(file.version), metadata: { fromTemplate: false } } : { content: Buffer.from('Host fallback'), metadata: { fromTemplate: true } };
      },
      async write(ref, content) {
        refCheck(ref); calls.push(['resources.write', clone(ref), content]);
        if (hooks.writeUnversioned) { const result = await hooks.writeUnversioned(ref, content); if (result !== undefined) return result; }
        const existed = files.has(fileKey(ref));
        putFile(ref.name, ref.path, content);
        return { changeType: existed ? 'modified' : 'created', version: clone(files.get(fileKey(ref)).version) };
      },
      async writeExpectedVersion(ref, content, expectedVersion) {
        refCheck(ref); calls.push(['resources.writeExpectedVersion', clone(ref), content, clone(expectedVersion)]);
        if (hooks.write) { const result = await hooks.write(ref, content, expectedVersion); if (result !== undefined) return result; }
        const file = files.get(fileKey(ref));
        if (JSON.stringify(file?.version) !== JSON.stringify(expectedVersion)) return { ok: false, conflict: true, version: clone(file?.version) };
        putFile(ref.name, ref.path, content);
        return { changeType: 'modified', version: clone(files.get(fileKey(ref)).version) };
      },
    },
  };
  // Use the unmodified official SDK, not invented app-domain wrappers.
  const sdk = createAppSdk(context);
  const service = createProfileService(sdk);
  return { sdk, service, context, calls, store, agents, configs, files, models, roles, hooks, add, putFile };
}

const writes = (f) => f.calls.filter(([verb]) => ['agent:create-from-role', 'agent:update', 'agent:update-config', 'storage.set', 'resources.write', 'resources.writeExpectedVersion'].includes(verb));
const expectCode = async (promise, code, status) => assert.rejects(promise, (error) => error.code === code && (!status || error.status === status));

function savedMain() {
  const f = fixture();
  f.add(ownAgent('hana-math-main', 'main'));
  f.store.set('profile.role.main', { agentId: 'hana-math-main' });
  return f;
}

test('tool status uses top-level mode and projects only fixed own App tool switches', async () => {
  const f = fixture(), id = 'hana-math-main'; f.add(ownAgent(id, 'main'));
  const config = f.configs.get(id);
  for (const [patch, expected, source] of [[{}, 'standard', 'default'], [{ lightweight_tools: true }, 'standard', 'legacy'], [{ lightweight_tools: false }, 'full', 'legacy'],
    ...['minimal', 'light', 'standard', 'full'].map((mode) => [{ tool_call_mode: mode }, mode, 'explicit']), [{ tool_call_mode: 'PRIVATE_BAD' }, null, 'invalid']]) {
    delete config.tool_call_mode; delete config.lightweight_tools; Object.assign(config, patch);
    config.tools = { mode: 'full' };
    config.extensions = { app: { 'hana-math': { enabled: true, tools: { fact_get: false, math_material_read: false, gm_add: false, math_project: false, read: false, web_search: false, web_fetch: false, wait_for_tasks: false, fact_search: 'false', privateSecret: false } } } };
    const status = await f.service.getRoleToolStatus('main');
    assert.equal(status.resolvedMode, expected); assert.equal(status.modeSource, source); assert.deepEqual(status.disabledTools, ['fact_get', 'math_material_read']);
    assert.equal(status.appEnabled, true); assert.doesNotMatch(JSON.stringify(status), /PRIVATE|SECRET|privateSecret|models|identity|config/);
  }
  config.extensions.app['hana-math'].enabled = false; assert.equal((await f.service.getRoleToolStatus('main')).appEnabled, false);
  assert.deepEqual(writes(f), []);
  for (const [verb, input] of f.calls) if (verb === 'agent:config') assert.deepEqual(input, { agentId: id, scope: 'own' });
});

test('saved Worker fact_get uses Host default for an absent switch but preserves explicit denial without config writes', async () => {
  const f = fixture(), id = 'hana-math-worker'; f.add(ownAgent(id, 'worker'));
  const config = f.configs.get(id); config.tool_call_mode = 'full';
  config.extensions = { app: { 'hana-math': { enabled: true, tools: { fact_search: true } } } };
  // The generic tools settings are not the Host's per-App deny map.
  config.tools = { fact_get: true };
  assert.deepEqual((await f.service.getRoleToolStatus('worker')).disabledTools, []);
  config.extensions.app['hana-math'].tools.fact_get = false;
  const before = clone(config);
  assert.deepEqual((await f.service.getRoleToolStatus('worker')).disabledTools, ['fact_get']);
  assert.deepEqual(config, before); assert.deepEqual(writes(f), []);
});

test('the refiner reads the team tool switch without changing the saved profile', async () => {
  const f = fixture(), id = 'hana-math-refiner'; f.add(ownAgent(id, 'refiner'));
  const tools = { math_proof_refinement: false };
  f.configs.get(id).extensions = { app: { 'hana-math': { tools } } };
  const read = () => f.service.getRoleToolStatus('refiner', { additionalAppTools: ['math_team_refinement'] });
  assert.ok(!(await read()).disabledTools.includes('math_team_refinement'));
  tools.math_team_refinement = false;
  const status = await read();
  assert.deepEqual(status.disabledTools, ['math_team_refinement']);
  assert.deepEqual(writes(f), []);
});

test('a renamed paper file tool inherits an explicit denial until the role has its own setting', async () => {
  const f = fixture(), id = 'hana-math-paper-referee';
  f.add(ownAgent(id, 'paper-referee'));
  const tools = { paper_file: false };
  f.configs.get(id).extensions = { app: { 'hana-math': { tools } } };
  const disabled = async () => (await f.service.getRoleToolStatus('paper-referee')).disabledTools;
  assert.deepEqual(await disabled(), ['paper_review_file']);
  tools.paper_review_file = true;
  assert.deepEqual(await disabled(), []);
  assert.deepEqual(writes(f), []);
});

for (const name of ['main_objective', 'team', 'goal']) test(`Objective Main rejects disabled ${name} from the formal profile before creation`, async () => {
  const f = fixture(), id = 'hana-math-main'; f.add(ownAgent(id, 'main'));
  const config = f.configs.get(id); config.tool_call_mode = 'full';
  config.extensions = { app: { 'hana-math': { tools: { [name]: false } } } };
  const before = clone({ configs: f.configs, store: f.store, files: f.files });
  const states = [];
  await assert.rejects(createProjectMainSession(f.sdk, { profiles: f.service, cwd: '/fixture/project/main', privatePool: true,
    onState(state) { states.push(state); } }), (error) => error.code === 'ROLE_TOOLS_DISABLED'
      && error.state.createState === 'not-attempted' && error.state.sessionId === null && error.state.sessionModel === null);
  assert.equal(states.at(-1).state, 'failed'); assert.equal(states.some((state) => state.state === 'ready'), false);
  assert.equal(f.calls.some(([verb]) => verb.startsWith('session:') || verb === 'model:list'), false);
  assert.deepEqual({ configs: f.configs, store: f.store, files: f.files }, before); assert.deepEqual(writes(f), []);
});

test('explicit tool-mode save is narrow, no-op aware and can restore a resolved enum', async () => {
  const f = fixture(), id = 'hana-math-main'; f.add(ownAgent(id, 'main'));
  const original = clone(f.configs.get(id)), files = clone(f.files);
  const saved = await f.service.setRoleToolMode('main', id, 'full');
  assert.equal(saved.saved, true); assert.equal(saved.previousMode, 'standard'); assert.equal(saved.sessionEffect, 'new-session-required');
  assert.deepEqual(writes(f).map(([verb, input]) => [verb, input]), [['agent:update-config', { agentId: id, scope: 'own', partial: { tool_call_mode: 'full' } }]]);
  assert.deepEqual(f.configs.get(id), { ...original, tool_call_mode: 'full' }); assert.deepEqual(f.files, files);
  assert.equal((await f.service.setRoleToolMode('main', id, 'full')).changed, false); assert.equal(writes(f).length, 1);
  await f.service.setRoleToolMode('main', id, saved.previousMode); assert.equal(f.configs.get(id).tool_call_mode, 'standard');
  for (const mode of [null, 'inherit', 'bad', {}, false]) await expectCode(f.service.setRoleToolMode('main', id, mode), 'INVALID_INPUT');
  await expectCode(f.service.setRoleToolMode('main', 'foreign', 'full'), 'CONFLICT'); assert.equal(writes(f).length, 2);
});

test('tool-mode host failures never retry or rollback and expose confirmed versus unknown effects', async () => {
  for (const applied of [false, true]) {
    const f = fixture(), id = 'hana-math-main'; f.add(ownAgent(id, 'main'));
    f.hooks['agent:update-config'] = () => { if (applied) f.configs.get(id).tool_call_mode = 'full'; throw Object.assign(new Error('PRIVATE_DENIED'), { code: 'APP_CAPABILITY_DENIED' }); };
    await assert.rejects(f.service.setRoleToolMode('main', id, 'full'), (e) => e.code === 'FORBIDDEN' && e.writeState === (applied ? 'confirmed' : 'unconfirmed') && e.applied.length === (applied ? 1 : 0));
    assert.equal(writes(f).length, 1);
  }
  const f = fixture(), id = 'hana-math-main'; f.add(ownAgent(id, 'main'));
  f.hooks['agent:update-config'] = () => ({ config: {} });
  await assert.rejects(f.service.setRoleToolMode('main', id, 'full'), (e) => e.code === 'SAVE_NOT_CONFIRMED' && e.writeState === 'unconfirmed');
  assert.equal(writes(f).length, 1);
});

test('tool-mode setter refuses a replacement binding and reports unknown post-write identity', async () => {
  const f = fixture(), id = 'hana-math-main', replacement = 'saved-new-main';
  f.add(ownAgent(id, 'main')); f.add(ownAgent(replacement, 'main'));
  f.store.set('profile.role.main', { agentId: replacement });
  await expectCode(f.service.setRoleToolMode('main', id, 'full'), 'CONFLICT'); assert.deepEqual(writes(f), []);
  f.store.set('profile.role.main', { agentId: id });
  f.hooks['agent:update-config'] = () => {
    f.configs.get(id).tool_call_mode = 'full'; f.store.set('profile.role.main', { agentId: replacement });
    return { config: clone(f.configs.get(id)) };
  };
  await assert.rejects(f.service.setRoleToolMode('main', id, 'full'), (e) => e.code === 'CONFLICT' && e.writeState === 'unconfirmed');
  assert.equal(writes(f).length, 1); assert.equal(f.configs.get(replacement).tool_call_mode, undefined);
});

test('tool status rejects a role replacement during config read without modifying it', async () => {
  const f = fixture(), id = 'hana-math-main'; f.add(ownAgent(id, 'main'));
  f.hooks['agent:config'] = () => { f.agents.get(id).state = 'retired'; return { config: { tool_call_mode: 'full' } }; };
  await expectCode(f.service.getRoleToolStatus('main'), 'CONFLICT'); assert.deepEqual(writes(f), []);
});

test('getRoleModel only projects saved provider/id for each bound role without persona or state access', async () => {
  for (const role of ['main', 'worker', 'verifier']) {
    const f = fixture(); const agentId = `hana-math-${role}`;
    f.add(ownAgent(agentId, role)); f.store.set(`profile.role.${role}`, { agentId });
    f.configs.get(agentId).models.chat = { provider: 'saved-provider', id: `saved-${role}`, apiKey: 'PRIVATE_MODEL_SECRET' };
    const before = clone({ store: f.store, configs: f.configs, files: f.files });
    const selected = await f.service.getRoleModel(role);
    assert.deepEqual(selected, { role, agentId, instanceState: 'active', model: { provider: 'saved-provider', id: `saved-${role}` }, source: 'saved-role' });
    assert.doesNotMatch(JSON.stringify(selected), /SECRET|identity|AGENTS|avatar|revision|config|utility|apiKey/);
    assert.deepEqual({ store: f.store, configs: f.configs, files: f.files }, before);
    assert.deepEqual(writes(f), []);
  }
});

test('getRoleModel recovers one owned instance read-only and never persists its binding', async () => {
  const f = fixture(); f.add(ownAgent('hana-math-main', 'main'));
  assert.deepEqual(await f.service.getRoleModel('main'), {
    role: 'main', agentId: 'hana-math-main', instanceState: 'recovered', model: { provider: 'p', id: 'm' }, source: 'saved-role',
  });
  assert.equal(f.store.has('profile.role.main'), false);
  assert.deepEqual(writes(f), []);
});

test('getRoleModel rejects unknown roles, unsaved presets, missing and retired instances without configuration reads', async () => {
  for (const role of ['unknown', '../main', '', null]) {
    const f = fixture(); await expectCode(f.service.getRoleModel(role), 'NOT_FOUND', 404); assert.deepEqual(f.calls, []);
  }
  for (const [state, code, status] of [['preset', 'ROLE_NOT_CONFIGURED', 409], ['missing', 'ROLE_MISSING', 404], ['retired', 'ROLE_RETIRED', 409]]) {
    const f = fixture();
    if (state !== 'preset') f.store.set('profile.role.main', { agentId: 'hana-math-main' });
    if (state === 'retired') f.add(ownAgent('hana-math-main', 'main', { state: 'retired' }));
    await expectCode(f.service.getRoleModel('main'), code, status);
    assert.equal(f.calls.some(([verb]) => verb === 'agent:config'), false);
    assert.deepEqual(writes(f), []);
  }
});

test('getRoleModel never falls back to a utility/chat default when the saved model is absent or malformed', async () => {
  for (const model of [undefined, null, {}, { id: 'm' }, { provider: 'p' }, { provider: '', id: 'm' }, { provider: 'p', id: '' }]) {
    const f = fixture(); f.add(ownAgent('hana-math-worker', 'worker'));
    f.store.set('profile.role.worker', { agentId: 'hana-math-worker' });
    f.configs.get('hana-math-worker').models.chat = model;
    await expectCode(f.service.getRoleModel('worker'), 'MODEL_NOT_CONFIGURED', 409);
    assert.deepEqual(writes(f), []);
  }
});

test('getRoleModel rejects invalid, foreign and ambiguous bindings using the existing ownership rules', async () => {
  const invalid = fixture(); invalid.store.set('profile.role.main', { agentId: null });
  await expectCode(invalid.service.getRoleModel('main'), 'INVALID_BINDING', 409); assert.deepEqual(writes(invalid), []);
  const foreign = fixture();
  foreign.add(ownAgent('foreign-main', 'worker')); foreign.store.set('profile.role.main', { agentId: 'foreign-main' });
  await expectCode(foreign.service.getRoleModel('main'), 'FORBIDDEN', 403); assert.deepEqual(writes(foreign), []);
  const hidden = fixture(); hidden.add(ownAgent('foreign-owned', 'main', { ownerPluginId: 'other' })); hidden.store.set('profile.role.main', { agentId: 'foreign-owned' });
  await expectCode(hidden.service.getRoleModel('main'), 'ROLE_MISSING', 404); assert.deepEqual(writes(hidden), []);
  assert.equal(hidden.calls.some(([verb]) => verb === 'agent:config'), false);
  const ambiguous = fixture(); ambiguous.add(ownAgent('hana-math-main', 'main'));
  ambiguous.add(ownAgent('hana-math-main-12345678-1234-1234-1234-123456789012', 'main'));
  await expectCode(ambiguous.service.getRoleModel('main'), 'AMBIGUOUS_INSTANCE', 409); assert.deepEqual(writes(ambiguous), []);
});

test('getRoleModel preserves permission and missing-config failures without leaking host details', async () => {
  for (const verb of ['agent:list', 'agent:config']) {
    const f = fixture(); f.add(ownAgent('hana-math-main', 'main'));
    f.hooks[verb] = () => { throw Object.assign(new Error('SECRET permission denied'), { code: 'APP_CAPABILITY_DENIED' }); };
    await assert.rejects(f.service.getRoleModel('main'), (error) => error.code === 'FORBIDDEN' && error.status === 403 && !error.message.includes('SECRET'));
    assert.deepEqual(writes(f), []);
  }
  const f = fixture(); f.add(ownAgent('hana-math-main', 'main')); f.configs.delete('hana-math-main');
  await expectCode(f.service.getRoleModel('main'), 'NOT_FOUND', 404); assert.deepEqual(writes(f), []);
  f.configs.set('hana-math-main', null);
  await expectCode(f.service.getRoleModel('main'), 'HOST_ERROR', 502); assert.deepEqual(writes(f), []);
});

test('getRoleModel detects binding and lifecycle changes across its configuration read', async () => {
  for (const change of ['rebound', 'unmapped', 'retired', 'deleted']) {
    const f = fixture(); f.add(ownAgent('hana-math-main', 'main')); f.store.set('profile.role.main', { agentId: 'hana-math-main' });
    f.hooks['agent:config'] = () => {
      if (change === 'rebound') { f.add(ownAgent('replacement-main', 'main')); f.store.set('profile.role.main', { agentId: 'replacement-main' }); }
      if (change === 'unmapped') f.store.delete('profile.role.main');
      if (change === 'retired') f.agents.get('hana-math-main').state = 'retired';
      if (change === 'deleted') f.agents.delete('hana-math-main');
    };
    await expectCode(f.service.getRoleModel('main'), 'CONFLICT', 409); assert.deepEqual(writes(f), []);
  }
  const f = fixture(); f.add(ownAgent('hana-math-main', 'main'));
  f.hooks['agent:config'] = () => { f.add(ownAgent('hana-math-main-12345678-1234-1234-1234-123456789012', 'main')); };
  await expectCode(f.service.getRoleModel('main'), 'AMBIGUOUS_INSTANCE', 409); assert.deepEqual(writes(f), []);
});

test('getRoleModel does not issue or evict an editor revision and sees subsequent saved models', async () => {
  const f = fixture(); f.add(ownAgent('hana-math-main', 'main')); f.store.set('profile.role.main', { agentId: 'hana-math-main' });
  const service = createProfileService(f.sdk, { maxRevisions: 1 });
  const editor = await service.get('role', 'main');
  f.calls.length = 0;
  await service.getRoleModel('main'); await service.getRoleModel('main');
  assert.deepEqual(writes(f), []);
  const saved = await service.save('role', 'main', draft(editor, { model: { provider: 'q', id: 'n' } }));
  assert.deepEqual(saved.model, { provider: 'q', id: 'n' });
  f.calls.length = 0;
  assert.deepEqual((await service.getRoleModel('main')).model, { provider: 'q', id: 'n' });
  assert.deepEqual(writes(f), []);
});

test('GET template uses official role:get, returns a draft and never creates, maps or writes', async () => {
  const f = fixture(); const editor = await f.service.get('role', 'main');
  assert.equal(editor.agentId, null); assert.equal(editor.isPreset, true); assert.equal(editor.identity, 'main identity');
  assert.equal(editor.agentsMd, 'main agents'); assert.equal(editor.instanceState, 'preset');
  assert.deepEqual(editor.personaSources, { identity: 'template', agentsMd: 'template' });
  assert.deepEqual(f.calls.find(([verb]) => verb === 'role:get'), ['role:get', { roleId: 'main' }]);
  assert.deepEqual(writes(f), []);
  assert.doesNotMatch(JSON.stringify(editor), /MASKED_SECRET|DO_NOT_LEAK|unrelated|publicAgents|apiKey/);
  assert.deepEqual(editor.models, [{ provider: 'p', id: 'm', name: 'Model' }, { provider: 'q', id: 'n', name: 'Other' }]);
});

test('a saved role returns the original identity in UTF-8 without unrelated configuration', async () => {
  const f = savedMain(); f.putFile('hana-math-main', 'identity.md', '完整人格\n文字');
  const editor = await f.service.get('role', 'main');
  assert.equal(editor.identity, '完整人格\n文字'); assert.equal(editor.agentId, 'hana-math-main'); assert.equal(editor.isPreset, false);
  assert.deepEqual(editor.model, { provider: 'p', id: 'm' }); assert.deepEqual(writes(f), []);
  assert.doesNotMatch(JSON.stringify(editor), /MASKED_SECRET|api_key|utility|unrelated/);
});

test('first explicit save creates once and persists the selected model and owned binding', async () => {
  const f = fixture(); let editor = await f.service.get('role', 'main');
  editor = await f.service.save('role', 'main', draft(editor, { name: 'Saved main', latinName: 'Main', identity: 'Saved identity', avatarDataUrl: PNG }));
  assert.equal(editor.agentId, 'hana-math-main'); assert.equal(editor.isPreset, false); assert.deepEqual(editor.model, { provider: 'p', id: 'm' });
  assert.equal(editor.name, 'Saved main'); assert.equal(editor.avatarSource, 'math');
  assert.deepEqual(f.store.get('profile.role.main'), { agentId: 'hana-math-main' });
  assert.deepEqual(f.configs.get(editor.agentId).models.chat, { provider: 'p', id: 'm' }, 'the chosen model is written explicitly');
  assert.deepEqual(f.calls.find(([verb]) => verb === 'agent:create-from-role'), ['agent:create-from-role', { roleId: 'main', id: 'hana-math-main', importMemory: false }]);
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:create-from-role').length, 1);
  await f.service.save('role', 'main', draft(editor));
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:create-from-role').length, 1);
  assert.ok(f.calls.filter(([verb]) => verb === 'agent:config').every(([, input]) => !input.scope));
  const restarted = createProfileService(f.sdk); assert.equal((await restarted.get('role', 'main')).identity, 'Saved identity');
  assert.equal((await restarted.get('role', 'main')).avatarUrl, PNG);
});

test('changing the role model and persona preserves unrelated edits and private settings', async () => {
  const f = savedMain(); const before = await f.service.get('role', 'main');
  f.configs.get('hana-math-main').unrelated.changedElsewhere = true;
  f.configs.get('hana-math-main').agent.name = 'External name'; f.agents.get('hana-math-main').name = 'External name';
  const saved = await f.service.save('role', 'main', draft(before, { latinName: 'New Name', model: { provider: 'q', id: 'n' }, agentsMd: 'Changed agents' }));
  assert.equal(saved.name, 'External name', 'unchanged stale draft field is neither conflict nor overwrite');
  assert.equal(f.configs.get('hana-math-main').api.api_key, 'MASKED_SECRET');
  assert.equal(f.configs.get('hana-math-main').unrelated.changedElsewhere, true);
  assert.deepEqual(f.configs.get('hana-math-main').models.utility, { provider: 'hidden', id: 'utility' });
});

test('a profile cannot be saved without an explicit model selection', async () => {
  const f = fixture();
  const role = await f.service.get('role', 'worker');
  await expectCode(f.service.save('role', 'worker', draft(role, { model: null })), 'MODEL_REQUIRED', 400);
  assert.deepEqual(writes(f), []);
});

test('only directory models are selectable, but an unchanged unavailable current model is preserved', async () => {
  const f = savedMain(); f.configs.get('hana-math-main').models.chat = { provider: 'offline', id: 'saved' };
  let editor = await f.service.get('role', 'main');
  editor = await f.service.save('role', 'main', draft(editor, { name: 'Rename' }));
  assert.deepEqual(editor.model, { provider: 'offline', id: 'saved' });
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:update-config').length, 0);
  await expectCode(f.service.save('role', 'main', draft(editor, { name: 'Not saved', model: { provider: 'unknown', id: 'm' } })), 'INVALID_MODEL', 400);
  assert.equal((await f.service.get('role', 'main')).name, 'Rename');
  const role = await f.service.get('role', 'worker');
  await expectCode(f.service.save('role', 'worker', draft(role, { model: { provider: 'fake', id: 'x' } })), 'INVALID_MODEL');
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:create-from-role').length, 0);
});

test('concurrent editors and same-target saves serialize, stale edited values conflict with zero extra writes', async () => {
  const f = savedMain(); const a = await f.service.get('role', 'main'); const b = await f.service.get('role', 'main');
  const results = await Promise.allSettled([f.service.save('role', 'main', draft(a, { name: 'A' })), f.service.save('role', 'main', draft(b, { name: 'B' }))]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:update').length, 1);
  const role = await f.service.get('role', 'worker');
  const roles = await Promise.allSettled([f.service.save('role', 'worker', draft(role)), f.service.save('role', 'worker', draft(role))]);
  assert.equal(roles.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(roles.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:create-from-role').length, 1);
});

test('all dirty fields are preflighted before the first write, including resource versions', async () => {
  const f = savedMain(); const editor = await f.service.get('role', 'main');
  f.putFile('hana-math-main', 'AGENTS.md', editor.agentsMd); // same text, a different host version
  await expectCode(f.service.save('role', 'main', draft(editor, { name: 'Not renamed', agentsMd: 'new' })), 'CONFLICT', 409);
  assert.deepEqual(writes(f), []);
});

test('ResourceIO conditional-write conflicts remain 409, and multi-write failures report exact applied fields', async () => {
  const f = savedMain(); const editor = await f.service.get('role', 'main');
  f.hooks.write = () => ({ ok: false, conflict: true, version: { mtimeMs: 900, size: 2 } });
  await expectCode(f.service.save('role', 'main', draft(editor, { identity: 'Conflicting' })), 'CONFLICT', 409);
  assert.equal(f.files.get('hana-math-main/identity.md').content, editor.identity);
  await assert.rejects(f.service.save('role', 'main', draft(editor, { name: 'Renamed', identity: 'Conflicting' })), (error) => {
    assert.equal(error.code, 'PARTIAL_SAVE'); assert.equal(error.status, 409); assert.deepEqual(error.applied, ['name']); return true;
  });
  assert.equal(f.configs.get('hana-math-main').agent.name, 'Renamed');
  assert.equal(f.files.get('hana-math-main/identity.md').content, editor.identity);
});

test('an explicit CAS conflict never attributes another writer matching the draft to this save', async () => {
  const f = savedMain(); const editor = await f.service.get('role', 'main');
  f.hooks.write = (ref, text) => {
    f.putFile(ref.name, ref.path, text);
    return { ok: false, conflict: true, version: clone(f.files.get(`${ref.name}/${ref.path}`).version) };
  };
  await assert.rejects(f.service.save('role', 'main', draft(editor, { identity: 'Concurrent matching draft' })), (error) => error.code === 'CONFLICT' && error.status === 409 && error.applied === undefined);
  assert.equal(f.calls.filter(([verb]) => verb === 'resources.write').length, 0);
});

test('a rejected change reports only saved fields and hides Host details', async () => {
  const f = savedMain(); let editor = await f.service.get('role', 'main');
  f.hooks['agent:update'] = () => { const e = new Error('PRIVATE_HOST_DETAIL'); e.code = 'APP_CAPABILITY_DENIED'; throw e; };
  await expectCode(f.service.save('role', 'main', draft(editor, { name: 'No' })), 'FORBIDDEN', 403);
  f.hooks['agent:update'] = undefined;
  f.hooks['agent:update-config'] = () => ({ error: 'agent_update_unavailable' });
  await assert.rejects(f.service.save('role', 'main', draft(editor, { name: 'Yes', latinName: 'No' })), (error) => {
    assert.equal(error.code, 'PARTIAL_SAVE'); assert.deepEqual(error.applied, ['name']); assert.doesNotMatch(error.message, /PRIVATE_HOST_DETAIL/); return true;
  });
  f.hooks['agent:config'] = () => ({ error: 'agent_not_found' });
  await expectCode(f.service.get('role', 'main'), 'NOT_FOUND', 404);
});

test('the role editor refuses unknown targets and caller-specified agent or file access', async () => {
  const f = savedMain();
  await expectCode(f.service.get('role', 'foreign'), 'NOT_FOUND', 404);
  const editor = await f.service.get('role', 'main');
  for (const extra of [{ agentId: 'other' }, { config: { evil: true } }, { path: '/etc/passwd' }, { name: '' }, { latinName: '脚本' }, { identity: 'x'.repeat(128 * 1024 + 1) }]) await expectCode(f.service.save('role', 'main', draft(editor, extra)), 'INVALID_INPUT', 400);
  assert.deepEqual(writes(f), []);
});

test('mapping failure leaves recoverable host metadata; GET recovery is read-only, next save reuses instance', async () => {
  const f = fixture(); const editor = await f.service.get('role', 'main');
  f.hooks['storage.set'] = (key) => { if (key.startsWith('profile.role')) throw new Error('Storage unavailable'); };
  await assert.rejects(f.service.save('role', 'main', draft(editor)), (error) => error.code === 'PARTIAL_SAVE' && JSON.stringify(error.applied) === '["instance"]');
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:create-from-role').length, 1);
  const restarted = createProfileService(f.sdk); const count = writes(f).length;
  const recovered = await restarted.get('role', 'main');
  assert.equal(recovered.agentId, 'hana-math-main'); assert.equal(recovered.instanceState, 'recovered');
  assert.equal(writes(f).length, count);
  f.hooks['storage.set'] = undefined;
  await restarted.save('role', 'main', draft(recovered));
  assert.equal(f.calls.filter(([verb]) => verb === 'agent:create-from-role').length, 1);
  assert.deepEqual(f.store.get('profile.role.main'), { agentId: 'hana-math-main' });
});

test('retired or missing mapped instances are explicit drafts and recover only on explicit save', async () => {
  for (const state of ['retired', 'missing']) {
    const f = fixture();
    f.store.set('profile.role.worker', { agentId: 'hana-math-worker' });
    if (state === 'retired') f.add(ownAgent('hana-math-worker', 'worker', { state: 'retired' }));
    const editor = await f.service.get('role', 'worker');
    assert.equal(editor.instanceState, state); assert.equal(editor.agentId, null); assert.deepEqual(writes(f), []);
    const saved = await f.service.save('role', 'worker', draft(editor));
    assert.equal(saved.instanceState, 'active'); assert.ok(saved.agentId.startsWith('hana-math-worker'));
    if (state === 'retired') { assert.notEqual(saved.agentId, 'hana-math-worker'); assert.equal(f.agents.get('hana-math-worker').state, 'retired'); }
  }
});

test('foreign collision and forged/ambiguous binding do not take over external agents', async () => {
  const f = fixture(); f.add(publicAgent('hana-math-main'));
  const editor = await f.service.get('role', 'main');
  await expectCode(f.service.save('role', 'main', draft(editor)), 'CONFLICT', 409);
  assert.equal(f.configs.get('hana-math-main').agent.name, 'hana-math-main');
  assert.ok(writes(f).every(([verb]) => verb === 'agent:create-from-role'));
  const forged = fixture(); forged.add(ownAgent('foreign-owned', 'main', { ownerPluginId: 'other' })); forged.store.set('profile.role.main', { agentId: 'foreign-owned' });
  // Own-list filtering hides the foreign Agent, so the binding is shown missing;
  // it is never used for config/resource writes, and recovery chooses its own ID.
  const missing = await forged.service.get('role', 'main'); assert.equal(missing.agentId, null);
  await forged.service.save('role', 'main', draft(missing));
  assert.equal(forged.configs.get('foreign-owned').agent.name, 'foreign-owned');
  const ambiguous = fixture(); ambiguous.add(ownAgent('hana-math-main', 'main')); ambiguous.add(ownAgent('hana-math-main-12345678-1234-1234-1234-123456789012', 'main'));
  await expectCode(ambiguous.service.get('role', 'main'), 'AMBIGUOUS_INSTANCE', 409);
});

test('app avatars accept only canonical raster data, persist separately and never touch host Avatar', async () => {
  const f = savedMain(); const editor = await f.service.get('role', 'main');
  for (const value of ['https://example.com/x.png', '/tmp/avatar.png', 'data:image/svg+xml;base64,PHN2Zy8+', PNG.replace('image/png', 'image/jpeg'), 'data:image/png;base64,AAAA', `data:image/png;base64,${Buffer.alloc(512 * 1024 + 1).toString('base64')}`, PNG + '\n']) {
    await expectCode(f.service.save('role', 'main', draft(editor, { avatarDataUrl: value })), 'INVALID_AVATAR', 400);
  }
  const saved = await f.service.save('role', 'main', draft(editor, { avatarDataUrl: PNG }));
  assert.equal(saved.avatarSource, 'math'); assert.equal(saved.avatarUrl, PNG);
  assert.deepEqual(writes(f).map(([verb]) => verb), ['storage.set']);
  const restarted = createProfileService(f.sdk); assert.equal((await restarted.get('role', 'main')).avatarUrl, PNG);
});

test('the editor reports unreadable persona data instead of returning an empty draft', async () => {
  const tooLarge = savedMain(); tooLarge.putFile('hana-math-main', 'identity.md', 'x'.repeat(128 * 1024 + 1));
  await expectCode(tooLarge.service.get('role', 'main'), 'RESOURCE_TOO_LARGE', 413);
  const malformed = savedMain(); malformed.hooks.read = () => ({ content: { arbitrary: '/path' }, version: { mtimeMs: 1, size: 1 } });
  await expectCode(malformed.service.get('role', 'main'), 'CONFLICT', 409);
});

test('a missing persona can be edited and reopened as an Agent file', async () => {
  const f = savedMain(); f.files.delete('hana-math-main/identity.md'); f.files.delete('hana-math-main/AGENTS.md');
  const editor = await f.service.get('role', 'main');
  assert.deepEqual(editor.personaSources, { identity: 'template', agentsMd: 'template' });
  const saved = await f.service.save('role', 'main', draft(editor, { identity: 'Custom identity', agentsMd: 'Custom agents' }));
  assert.deepEqual(saved.personaSources, { identity: 'agent', agentsMd: 'agent' });
  const readback = await f.service.get('role', 'main');
  assert.equal(readback.identity, 'Custom identity'); assert.equal(readback.agentsMd, 'Custom agents');
  await f.service.save('role', 'main', draft(readback, { identity: 'Next edit' }));
  assert.equal((await f.service.get('role', 'main')).identity, 'Next edit');
});

test('a file created after opening invalidates the template draft even when its text matches', async () => {
  const f = savedMain(); f.files.delete('hana-math-main/identity.md');
  const editor = await f.service.get('role', 'main');
  f.putFile('hana-math-main', 'identity.md', editor.identity);
  await expectCode(f.service.save('role', 'main', draft(editor, { identity: 'Do not overwrite', name: 'Not saved' })), 'CONFLICT', 409);
  assert.equal(f.files.get('hana-math-main/identity.md').content, editor.identity);
  assert.deepEqual(writes(f), []);
});

test('missing personas without confirmed template provenance and existing unversioned files stay unwritable', async () => {
  const f = savedMain(); f.files.delete('hana-math-main/identity.md');
  f.hooks.read = (ref) => ref.path === 'identity.md' ? { content: Buffer.from('Unknown fallback'), metadata: { fromTemplate: false } } : undefined;
  const editor = await f.service.get('role', 'main');
  await expectCode(f.service.save('role', 'main', draft(editor, { identity: 'Not saved' })), 'VERSION_UNAVAILABLE', 409);
  assert.deepEqual(writes(f), []);
  const existing = savedMain(); const before = await existing.service.get('role', 'main');
  delete existing.files.get('hana-math-main/identity.md').version;
  await expectCode(existing.service.save('role', 'main', draft(before, { identity: 'No unversioned overwrite' })), 'CONFLICT', 409);
  assert.deepEqual(writes(existing), []);
});

test('first-persona write failures and afterWrite errors report confirmed partial effects', async () => {
  for (const persist of [false, true]) {
    const f = savedMain(); f.files.delete('hana-math-main/identity.md');
    const editor = await f.service.get('role', 'main');
    f.hooks.writeUnversioned = (ref, text) => {
      if (persist) f.putFile(ref.name, ref.path, text);
      if (!persist) return { error: 'write failed' };
      throw new Error('After-write runtime refresh failed');
    };
    await assert.rejects(f.service.save('role', 'main', draft(editor, { name: 'Saved name', identity: 'Custom identity' })), (error) => {
      assert.equal(error.code, 'PARTIAL_SAVE'); assert.equal(error.status, 502);
      assert.deepEqual(error.applied, persist ? ['name', 'identity'] : ['name']); return true;
    });
    assert.equal(f.files.has('hana-math-main/identity.md'), persist);
    if (persist) assert.equal((await f.service.get('role', 'main')).identity, 'Custom identity');
  }
});

test('a mismatched first identity write fails and reopening shows the content stored by the Host', async () => {
  const f = savedMain(); f.files.delete('hana-math-main/identity.md');
  const editor = await f.service.get('role', 'main');
  f.hooks.writeUnversioned = (ref) => {
    f.putFile(ref.name, ref.path, 'Unexpected host content');
    return { changeType: 'created', version: clone(f.files.get(`${ref.name}/${ref.path}`).version) };
  };
  await assert.rejects(f.service.save('role', 'main', draft(editor, { identity: 'Desired content' })),
    error => error.code === 'SAVE_NOT_CONFIRMED' || error.code === 'PARTIAL_SAVE');
  assert.equal((await f.service.get('role', 'main')).identity, 'Unexpected host content');
});

test('post-persistence host failures are reconciled honestly without rollback or false success', async () => {
  const f = savedMain(); const editor = await f.service.get('role', 'main');
  f.hooks['agent:update'] = (input) => {
    f.configs.get(input.agentId).agent.name = input.name; f.agents.get(input.agentId).name = input.name;
    throw new Error('Refresh failed after persistence');
  };
  await assert.rejects(f.service.save('role', 'main', draft(editor, { name: 'Persisted' })), (error) => error.code === 'PARTIAL_SAVE' && JSON.stringify(error.applied) === '["name"]');
  f.hooks['agent:update'] = undefined;
  const next = await f.service.get('role', 'main');
  f.hooks.write = (ref, text) => { f.putFile(ref.name, ref.path, text); throw new Error('After-write hook failed'); };
  await assert.rejects(f.service.save('role', 'main', draft(next, { identity: 'Persisted identity' })), (error) => error.code === 'PARTIAL_SAVE' && JSON.stringify(error.applied) === '["identity"]');
  assert.equal(f.files.get('hana-math-main/identity.md').content, 'Persisted identity');
});

test('a draft cannot overwrite a newer role template', async () => {
  const f = fixture(); const role = await f.service.get('role', 'main');
  f.roles.get('main').prompts.identity = 'Updated template';
  await expectCode(f.service.save('role', 'main', draft(role)), 'CONFLICT', 409);
  assert.deepEqual(writes(f), []);
});

test('late resource permission denial returns PARTIAL_SAVE 403 with only confirmed fields', async () => {
  const f = savedMain(); const editor = await f.service.get('role', 'main');
  f.hooks.write = () => { const error = new Error('Permission revoked'); error.code = 'APP_CAPABILITY_DENIED'; throw error; };
  await assert.rejects(f.service.save('role', 'main', draft(editor, { name: 'Saved name', identity: 'Denied text' })), (error) => error.code === 'PARTIAL_SAVE' && error.status === 403 && JSON.stringify(error.applied) === '["name"]');
  assert.equal(f.files.get('hana-math-main/identity.md').content, editor.identity);
});

test('all failures are non-2xx structured envelopes, malformed JSON is 400, oversized requests are rejected', async () => {
  const f = fixture(); const routes = [];
  registerEditors({ get(path, handler) { routes.push({ method: 'GET', path, handler }); }, post(path, handler) { routes.push({ method: 'POST', path, handler }); } }, f.service);
  const ctx = (id, text, length) => ({ req: { param: () => id, text: async () => text, header: () => length }, json: (body, status = 200) => ({ body, status }) });
  const [get, post] = ['GET', 'POST'].map(method => routes.find(r => r.method === method && r.path === '/editor/role/:id'));
  const result = await get.handler(ctx('main')); assert.equal(result.status, 200); assert.equal(result.body.ok, true);
  const bad = await post.handler(ctx('main', '{')); assert.equal(bad.status, 400); assert.equal(bad.body.ok, false);
  assert.equal((await post.handler(ctx('main', '{}', String(3 * 1024 * 1024)))).status, 413);
  assert.equal((await post.handler(ctx('main', '字'.repeat(1024 * 1024)))).status, 413);
  const editor = result.body.editor;
  const success = await post.handler(ctx('main', JSON.stringify(draft(editor, { name: 'Via route' })))); assert.equal(success.status, 200);
  assert.equal(success.body.editor.name, 'Via route');
  const stale = await post.handler(ctx('main', JSON.stringify(draft(editor, { name: 'Stale' })))); assert.equal(stale.status, 409); assert.equal(stale.body.error.code, 'CONFLICT');
  const denied = await editorResponse(ctx('main'), () => { const e = new Error('SECRET'); e.code = 'APP_CAPABILITY_DENIED'; throw e; });
  assert.equal(denied.status, 403); assert.doesNotMatch(JSON.stringify(denied), /SECRET/);
});

test('role thinkingLevel reads, persists, clears chat_thinking_level and validates provider model settings', async () => {
  const f = fixture();
  f.models[0].reasoning = true;
  f.models[0].thinkingLevels = ['low', 'medium', 'high', 'xhigh', 'auto'];
  f.models[0].customThinkingLevels = ['deep-math'];
  f.models[0].thinkingLevelLabels = { low: '快速', 'deep-math': '深度推演' };
  f.models[0].thinkingLevelOrder = ['deep-math', 'xhigh', 'high', 'medium', 'low'];
  f.models[0].defaultThinkingLevel = 'high';
  f.models[1].reasoning = false;
  f.models[1].thinkingLevels = ['low', 'medium'];
  const preset = await f.service.get('role', 'main');
  assert.equal(preset.thinkingLevel, null);
  assert.equal(preset.models[0].reasoning, true);
  assert.deepEqual(preset.models[0].thinkingLevels, ['low', 'medium', 'high', 'xhigh', 'deep-math']);
  assert.deepEqual(preset.models[0].thinkingLevelLabels, { low: '快速', 'deep-math': '深度推演' });
  assert.deepEqual(preset.models[0].thinkingLevelOrder, ['deep-math', 'xhigh', 'high', 'medium', 'low']);
  assert.equal(preset.models[0].defaultThinkingLevel, 'high');
  assert.equal(preset.models[1].reasoning, false);
  assert.equal(preset.models[1].thinkingLevels, undefined, 'non-reasoning model exposes no thinkingLevels');

  const saved = await f.service.save('role', 'main', draft(preset, { thinkingLevel: 'deep-math' }));
  assert.equal(saved.thinkingLevel, 'deep-math');
  assert.equal(f.configs.get('hana-math-main').models.chat_thinking_level, 'deep-math');
  assert.deepEqual(f.configs.get('hana-math-main').models.utility, { provider: 'hidden', id: 'utility' });

  await expectCode(f.service.save('role', 'main', draft(saved, { thinkingLevel: 'auto' })), 'INVALID_THINKING_LEVEL', 400);
  await expectCode(f.service.save('role', 'main', draft(saved, { model: { provider: 'q', id: 'n' }, thinkingLevel: 'low' })), 'INVALID_THINKING_LEVEL', 400);

  const cleared = await f.service.save('role', 'main', draft(saved, { thinkingLevel: null }));
  assert.equal(cleared.thinkingLevel, null);
  assert.equal(Object.hasOwn(f.configs.get('hana-math-main').models, 'chat_thinking_level'), false);
  assert.deepEqual(f.configs.get('hana-math-main').models.chat, { provider: 'p', id: 'm' });
});

test('role upgrades preserve user prompts, selected model and thinking level until reset', async () => {
  const f = fixture();
  f.models[0].reasoning = true;
  f.models[0].thinkingLevels = ['low', 'high'];
  const preset = await f.service.get('role', 'main');
  assert.equal(preset.promptSyncStatus, 'preset');
  assert.deepEqual(preset.templatePrompts, { identity: 'main identity', agentsMd: 'main agents' });
  const saved = await f.service.save('role', 'main', draft(preset, { name: 'Custom Main', thinkingLevel: 'high' }));
  assert.equal(saved.promptSyncStatus, 'up-to-date');

  // Simulate package upgrade changing built-in template prompts for main.
  f.roles.get('main').prompts.agents = 'main agents v2';
  f.roles.get('main').prompts.identity = 'main identity v2';
  const beforeSync = await f.service.get('role', 'main');
  assert.equal(beforeSync.promptSyncStatus, 'outdated-builtin');
  assert.deepEqual(beforeSync.templatePrompts, { identity: 'main identity v2', agentsMd: 'main agents v2' });

  const synced = await f.service.syncRolePrompts({ roles: ['main'] });
  assert.equal(synced.results.main.status, 'updated');
  assert.deepEqual(synced.results.main.updated.sort(), ['agentsMd', 'identity']);
  assert.equal(f.files.get('hana-math-main/AGENTS.md').content, 'main agents v2');
  assert.equal(f.files.get('hana-math-main/identity.md').content, 'main identity v2');
  assert.equal(f.configs.get('hana-math-main').agent.name, 'Custom Main');
  assert.deepEqual(f.configs.get('hana-math-main').models.chat, { provider: 'p', id: 'm' });
  assert.equal(f.configs.get('hana-math-main').models.chat_thinking_level, 'high');

  // User customizes AGENTS.md; subsequent template upgrade must NOT silently overwrite it.
  const current = await f.service.get('role', 'main');
  assert.equal(current.promptSyncStatus, 'up-to-date');
  await f.service.save('role', 'main', draft(current, { agentsMd: 'my bespoke math contract' }));
  f.roles.get('main').prompts.agents = 'main agents v3';
  const customizedSync = await f.service.syncRolePrompts({ roles: ['main'] });
  assert.equal(customizedSync.results.main.status, 'customized');
  assert.deepEqual(customizedSync.results.main.customized, ['agentsMd']);
  assert.equal(f.files.get('hana-math-main/AGENTS.md').content, 'my bespoke math contract');
  const afterCustom = await f.service.get('role', 'main');
  assert.equal(afterCustom.promptSyncStatus, 'customized');
  assert.equal(afterCustom.templatePrompts.agentsMd, 'main agents v3');

  // User clicks "载入默认模板" and saves; future upgrades resume auto-syncing.
  await f.service.save('role', 'main', draft(afterCustom, { agentsMd: afterCustom.templatePrompts.agentsMd }));
  f.roles.get('main').prompts.agents = 'main agents v4';
  const resumed = await f.service.syncRolePrompts({ roles: ['main'] });
  assert.equal(resumed.results.main.status, 'updated');
  assert.equal(f.files.get('hana-math-main/AGENTS.md').content, 'main agents v4');
});

test('getRoleModel includes saved chat_thinking_level when configured and omits it when unset', async () => {
  const f = fixture();
  f.add(ownAgent('hana-math-main', 'main'));
  f.store.set('profile.role.main', { agentId: 'hana-math-main' });
  f.configs.get('hana-math-main').models.chat = { provider: 'p', id: 'm' };
  f.configs.get('hana-math-main').models.chat_thinking_level = 'high';

  const withThinking = await f.service.getRoleModel('main');
  assert.equal(withThinking.thinkingLevel, 'high');

  f.configs.get('hana-math-main').models.chat_thinking_level = null;
  const withoutThinking = await f.service.getRoleModel('main');
  assert.equal(Object.hasOwn(withoutThinking, 'thinkingLevel'), false);
});
