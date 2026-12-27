// Software-only public SDK bus fixtures: no real sessions, model calls or storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { AppSdkError } from '../packages/hana-math/sdk/app-contract/sdk-error.js';
import { createProjectMainSession, ensureProjectMainGoalTools, TEAM_TOOL_NAMES,
  readProjectMainRecoveryReadiness, upgradeProjectMainTools } from '../packages/hana-math/project-main-session.mjs';

const model = { provider: 'fixture-provider', id: 'fixture-model' };
const builtins = ['web_search', 'web_fetch'];
const requested = [...TEAM_TOOL_NAMES];
const appTools = requested.filter(name => !builtins.includes(name));
const unified = [...builtins, 'objective', 'team', 'goal', 'project_notes', 'objective_notes', 'objective_memory',
  'fact_search', 'fact_get', 'fact_graph', 'fact_prune', 'fact_revoke', 'math_material_read', 'math_reference_read', 'search_arxiv_theorems'];
const dialogue = [...unified, 'math_horizons_dialogue'];
const legacy203 = [...builtins, 'objective', 'team', 'goal', 'project_notes', 'main_objective_notes', 'main_objective_memory',
  'objective_fact_search', 'objective_fact_get', 'objective_reference_read', 'fact_graph', 'objective_fact_prune',
  'objective_fact_revoke', 'main_material_read', 'search_arxiv_theorems', 'math_horizons_dialogue'];
const resolved = [...builtins, ...appTools.map((_, i) => 'opaque-' + i)];
function fixture() {
  const identity = { sessionId: 'stable-main-fixture', path: '/fixture/session.jsonl', agentId: 'hana-math-main-saved',
    cwd: '/fixture/projects/example/main', namespace: 'home', ownerPluginId: 'hana-math', visibility: 'public' };
  const get = { ...identity, modelId: null, sessionKind: 'not-public-authority' };
  const row = { ...identity, modelId: null, kind: 'math-project:fixture', lifecycle: 'active' }; delete row.namespace;
  const created = { ...identity, ok: true, modelId: model.id, modelProvider: model.provider, sessionPath: identity.path,
    sessionRef: { sessionId: identity.sessionId, sessionPath: identity.path }, kind: row.kind };
  const selection = { sessionId: identity.sessionId, toolNames: [...resolved], effective: 'current', pendingToolNames: null };
  const replies = { 'model:list': { models: [{ ...model }] }, 'session:create': created, 'session:get': { session: get },
    'session:list': { sessions: [row] }, 'session:context': { sessionId: identity.sessionId, model: { ...model } },
    'session:set-active-tools': selection, 'session:tool-selection': structuredClone(selection) };
  const tools = appTools.map((name) => ({ name, source: { kind: 'app', appId: 'hana-math' }, availability: { registered: true } }));
  const webTools = builtins.map(name => ({ name, source: { kind: 'custom' }, availability: { registered: true } }));
  // Public Host selector semantics: exact target getAllTools membership after App alias resolution.
  const availableTools = new Set(resolved), aliases = new Map(requested.map((name, i) => [name, resolved[i]]));
  const calls = [], states = [], hooks = {};
  const selected = { role: 'main', agentId: identity.agentId, model: { ...model }, source: 'saved-role', instanceState: 'active' };
  const status = { role: 'main', agentId: identity.agentId, resolvedMode: 'full', appEnabled: true, disabledTools: [] };
  const profiles = { async getRoleModel(role) { calls.push({ verb: 'getRoleModel', input: role }); return selected; },
    async getRoleToolStatus(role, options) { calls.push({ verb: 'getRoleToolStatus', input: { role, options: structuredClone(options) } }); return status; } };
  const sdk = createAppSdk({ dataDir: '/fixture/data', models: {}, hooks: {}, media: {}, providers: {}, storage: { global: {}, agent: () => ({}) },
    tools: { async list(input) { calls.push({ verb: 'tools.list', input }); return hooks['tools.list'] ? hooks['tools.list'](input) : input.scope === 'all' ? webTools : tools; } },
    bus: { async request(verb, input) {
      calls.push({ verb, input: structuredClone(input) });
      if (verb === 'session:set-active-tools') {
        assert.equal(input.sessionId, identity.sessionId);
        const names = input.toolNames.map(name => availableTools.has(name) ? name : aliases.get(name) ?? name);
        if (new Set(names).size !== names.length || names.some(name => !availableTools.has(name))) {
          const missing = names.filter(name => !availableTools.has(name));
          throw new Error(`setSessionActiveTools: requested tools are unavailable for this session: ${missing.join(', ')}`);
        }
      }
      if (hooks[verb]) return hooks[verb](input);
      assert.ok(Object.hasOwn(replies, verb), `Forbidden/unexpected operation: ${verb}`);
      return structuredClone(replies[verb]);
    }, subscribe() { assert.fail('The main helper must not subscribe to model events'); } },
  });
  const input = { profiles, cwd: identity.cwd, kind: row.kind, privatePool: true, async onState(state) {
    calls.push({ verb: 'onState', input: structuredClone(state) }); states.push(structuredClone(state));
    if (hooks.onState) return hooks.onState(state);
  } };
  const binding = { privatePool: true, ...identity, state: 'ready', identityConfirmed: true, sessionPath: identity.path, kind: row.kind, model: { ...model }, sessionModel: { ...model },
    toolSelection: { sessionId: identity.sessionId, requested: [...requested], resolved: [...selection.toolNames],
      effective: 'current', pendingToolNames: null } };
  return { sdk, input, binding, identity, get, row, created, selected, status, selection, replies, tools, webTools, availableTools, calls, states, hooks,
    run: () => createProjectMainSession(sdk, input), ensure: () => ensureProjectMainGoalTools(sdk, { profiles, binding }),
    recovery: () => readProjectMainRecoveryReadiness(sdk, { profiles, binding }) };
}
async function rejected(f, code) {
  let failure;
  await assert.rejects(f.run(), (error) => { failure = error; return error.code === code; });
  assert.notEqual(failure.state?.state, 'ready');
  assert.ok(f.calls.filter((call) => call.verb === 'session:create').length <= 1);
  assert.equal(f.calls.some((call) => /send|abort|archive|delete|switch-model|agent:create|agent:update/.test(call.verb)), false);
  return failure;
}

test('an unloaded Main keeps its saved selection without inventing a live model', async () => {
  const f = fixture();
  Object.assign(f.replies['session:context'], { isStreaming: false, isCompacting: false, pendingMessageCount: null, model: null });
  assert.deepEqual(await f.recovery(), { ready: true, model: null });
  assert.deepEqual(await f.ensure(), { state: 'ready', selection: f.binding.toolSelection, model: null });
  assert.equal(f.calls.some(({ verb }) => verb === 'session:set-active-tools'), false);
});


test('recovering a busy Main leaves its session and tools alone', async () => {
  const f = fixture();
  Object.assign(f.replies['session:context'], { isStreaming: true, isCompacting: false, pendingMessageCount: 0 });
  await assert.rejects(f.recovery(), { code: 'MAIN_CONTROL_MAIN_NOT_IDLE' });
  assert.ok(!f.calls.some(c => ['session:create', 'session:set-active-tools'].includes(c.verb)));
});

const toolSelectionVerb = { set: 'session:set-active-tools', get: 'session:tool-selection' };
const preparedSelectionError = 'Pi did not apply the complete prepared session tool selection';
function idleMainContext(f) {
  Object.assign(f.replies['session:context'], { isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
}

function orderSensitiveMain(f, requestedNames = requested, resolvedNames = resolved) {
  // Pi keeps the old order of retained tools, even if the set is identical.
  let active = [...resolvedNames].reverse();
  f.hooks[toolSelectionVerb.set] = ({ sessionId, toolNames }) => {
    assert.equal(sessionId, f.identity.sessionId);
    const plan = toolNames.map(name => resolvedNames[requestedNames.indexOf(name)]);
    active = [...active.filter(name => plan.includes(name)), ...plan.filter(name => !active.includes(name))];
    if (active.some((name, index) => name !== plan[index])) throw new Error(preparedSelectionError);
    return f.hooks[toolSelectionVerb.get]({ sessionId });
  };
  f.hooks[toolSelectionVerb.get] = ({ sessionId }) => ({ sessionId, toolNames: [...active], effective: 'current', pendingToolNames: null });
}

test('main prepared-selection order recovery preserves the Objective target', async () => {
  const f = fixture(), target = requested, accepted = resolved;
  orderSensitiveMain(f, target, accepted);
  idleMainContext(f);
  const result = await f.run();
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.toolSelection.requested, target);
  assert.deepEqual(result.toolSelection.resolved, accepted);
});

const alias = name => resolved[requested.indexOf(name)] ?? `old-${name}`;
function legacyMain(names, live = names) {
  const f = fixture();
  f.binding.toolSelection.requested = [...names];
  f.binding.toolSelection.resolved = names.map(alias);
  f.replies[toolSelectionVerb.get].toolNames = live.map(alias);
  return f;
}
const upgrade = f => upgradeProjectMainTools(f.sdk, { profiles: f.input.profiles, binding: f.binding, guard() {} });

test('an older project keeps its Main when the Host applies a tool upgrade on the next turn', async () => {
  const f = legacyMain(legacy203);
  idleMainContext(f);
  const pending = { ...f.replies[toolSelectionVerb.get], effective: 'next-turn', pendingToolNames: resolved };
  f.hooks[toolSelectionVerb.set] = () => (f.replies[toolSelectionVerb.get] = pending);
  const { selection } = await upgrade(f);
  f.binding.toolSelection = selection;
  assert.equal((await f.ensure()).state, 'ready');
  f.replies[toolSelectionVerb.get] = { ...f.selection, toolNames: [...resolved].reverse() };
  assert.equal((await f.recovery()).ready, true);
  assert.equal((await upgrade(f)).selection, null);
  assert.ok(!f.calls.some(c => c.verb === 'session:create'));
});

test('legacy pre-removal Main selection upgrades immediately when Host drops math_horizons_dialogue', async () => {
  const f = legacyMain(dialogue, unified);
  f.hooks[toolSelectionVerb.set] = () => (f.replies[toolSelectionVerb.get] = f.selection);
  idleMainContext(f);
  assert.equal((await f.recovery()).ready, true);
  assert.equal((await f.ensure()).state, 'ready');
  const { selection } = await upgrade(f);
  assert.deepEqual(selection.requested, requested);
  assert.deepEqual(selection.resolved, resolved);
  assert.equal(selection.effective, 'current');
});

for (const [label, change, code] of [
  ['wrong SID', f => { f.get.sessionId = 'foreign'; }, 'SESSION_INFO_INVALID'],
  ['wrong owner', f => { f.get.ownerPluginId = f.row.ownerPluginId = 'foreign'; }, 'SESSION_INFO_INVALID'],
  ['wrong Agent', f => { f.get.agentId = f.row.agentId = 'other'; }, 'SESSION_BINDING_MISMATCH'],
  ['wrong cwd', f => { f.get.cwd = f.row.cwd = '/other'; }, 'SESSION_BINDING_MISMATCH'],
  ['archived SID', f => { f.row.lifecycle = 'archived'; }, 'SESSION_BINDING_MISMATCH'],
  ['context wrong SID', f => { f.replies['session:context'].sessionId = 'other'; }, 'SESSION_BINDING_MISMATCH'],
  ['context unavailable model', f => { f.replies['session:context'].model.id = 'other'; }, 'MODEL_NOT_AVAILABLE'],
  ['Goal disabled', f => { f.status.disabledTools = ['goal']; }, 'ROLE_TOOLS_DISABLED'],
  ['duplicate Goal catalog', f => { f.tools.push({ ...f.tools.at(-1) }); }, 'TOOL_NOT_AVAILABLE'],
  ['Goal exposure denied', f => { f.tools.at(-1).availability.modelExposureAllowed = false; }, 'TOOL_NOT_AVAILABLE'],
]) test(`ensure ${label} refuses without touching selection`, async () => {
  const f = fixture(); change(f);
  await assert.rejects(f.ensure(), { code });
  assert.ok(!f.calls.some(c => c.verb === 'session:set-active-tools'));
});

test('storage failure after creation retains the Main locator and prevents duplicate sessions', async () => {
  const f = fixture();
  f.hooks.onState = state => {
    if (state.state === 'created') throw new Error('storage failed');
  };
  const error = await rejected(f, 'PROJECT_MAIN_STATE_SAVE_FAILED');
  assert.equal(error.state.sessionId, f.identity.sessionId);
  assert.ok(!f.calls.some(c => c.verb === 'session:set-active-tools'));
});

test('context failure preserves narrow diagnostics but never host error payloads', async () => {
  const f = fixture();
  f.hooks['session:context'] = () => { const error = new AppSdkError({ code: 'APP_CAPABILITY_DENIED', kind: 'permission', operation: 'sessions.context', message: 'PRIVATE' });
    throw error;
  };
  const error = await rejected(f, 'APP_CAPABILITY_DENIED');
  assert.equal(error.state.modelReadback.configurationConfirmed, false); assert.equal(error.state.modelReadback.error, 'APP_CAPABILITY_DENIED');
  assert.doesNotMatch(JSON.stringify(f.states), /PRIVATE|details/);
});

test('readback must agree with the accepted set, not just have the right length', async () => {
  const f = fixture(); f.replies['session:tool-selection'].toolNames[builtins.length] = 'other-opaque';
  await rejected(f, 'TOOL_SELECTION_UNCONFIRMED');
});

test('a partial failed create receipt still retains every known locator', async () => {
  const f = fixture(); f.replies['session:create'] = { ok: false, sessionRef: f.created.sessionRef };
  const error = await rejected(f, 'SESSION_BINDING_MISMATCH');
  assert.equal(error.state.sessionId, f.identity.sessionId); assert.equal(error.state.sessionPath, f.identity.path);
});

test('Main starts with the reasoning level selected for its model', async () => {
  const f = fixture();
  f.selected.thinkingLevel = 'high';
  f.replies['model:list'].models[0].thinkingLevels = ['low', 'medium', 'high'];
  f.hooks['session:update'] = input => ({ ok: true, sessionId: input.sessionId, session: f.get });
  const result = await f.run();
  assert.equal(result.state, 'ready');
  assert.equal(result.thinkingLevel, 'high');
  const createCall = f.calls.find(c => c.verb === 'session:create');
  assert.equal(createCall.input.thinkingLevel, 'high');
});
