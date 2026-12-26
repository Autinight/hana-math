// Software-only public SDK bus fixtures: no real sessions, model calls or storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppSdk } from '../packages/hana-math/sdk/app-contract/server-client.js';
import { AppSdkError } from '../packages/hana-math/sdk/app-contract/sdk-error.js';
import { createProjectMainSession, ensureProjectMainGoalTools, matchesMainToolSelection, needsMainToolUpgrade,
  readProjectMainRecoveryReadiness, upgradeProjectMainTools } from '../packages/hana-math/project-main-session.mjs';

const model = { provider: 'fixture-provider', id: 'fixture-model' };
const builtins = ['web_search', 'web_fetch'];
const appTools = ['main_objective', 'team', 'goal', 'main_project_notes', 'main_objective_notes', 'main_objective_memory',
  'fact_search', 'fact_get', 'main_fact_graph', 'fact_prune', 'fact_revoke', 'math_material_read', 'math_reference_read', 'search_arxiv_theorems'];
const unified = [...builtins, 'objective', 'team', 'goal', 'project_notes', 'objective_notes', 'objective_memory',
  'fact_search', 'fact_get', 'fact_graph', 'fact_prune', 'fact_revoke', 'math_material_read', 'math_reference_read', 'search_arxiv_theorems'];
const dialogue = [...unified, 'math_horizons_dialogue'];
const legacy203 = [...builtins, 'objective', 'team', 'goal', 'project_notes', 'main_objective_notes', 'main_objective_memory',
  'objective_fact_search', 'objective_fact_get', 'objective_reference_read', 'fact_graph', 'objective_fact_prune',
  'objective_fact_revoke', 'main_material_read', 'search_arxiv_theorems', 'math_horizons_dialogue'];
const requested = [...builtins, ...appTools];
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
  assert.equal(Object.hasOwn(failure.state, 'actualModel'), false);
  assert.ok(f.calls.filter((call) => call.verb === 'session:create').length <= 1);
  assert.equal(f.calls.some((call) => /send|abort|archive|delete|switch-model|agent:create|agent:update/.test(call.verb)), false);
  return failure;
}

test('D04 readonly recovery accepts a manual live Main model switch when the new model is available', async () => {
  const f = fixture();
  const switched = { provider: 'enterprise-provider', id: 'gpt-6.2-sol' };
  // Old saved model is removed from catalog; live session switched to the new available model.
  f.replies['model:list'] = { models: [switched] };
  f.replies['session:context'].model = { ...switched };
  Object.assign(f.replies['session:context'], { isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
  // Disk get/list projection may still show the old model before the next turn or already show the new one.
  assert.deepEqual(await f.recovery(), { ready: true, model: switched });
  const ensured = await f.ensure();
  assert.equal(ensured.state, 'ready');
  assert.deepEqual(ensured.model, switched);
  // Unavailable live model still fails closed with MODEL_NOT_AVAILABLE.
  f.replies['session:context'].model = { provider: 'enterprise-provider', id: 'missing-model' };
  await assert.rejects(f.recovery(), { code: 'MODEL_NOT_AVAILABLE' });
  await assert.rejects(f.ensure(), { code: 'MODEL_NOT_AVAILABLE' });
});

test('D04 readonly recovery observes saved opaque tools, current model and idle without creating or repairing', async () => {
  const f = fixture(), before = structuredClone(f.binding);
  Object.assign(f.replies['session:context'], { isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
  Object.defineProperty(f.replies['session:context'], 'systemPrompt', { get() { assert.fail('Private context must not be read'); } });
  f.hooks['session:context'] = () => f.replies['session:context'];
  assert.deepEqual(await f.recovery(), { ready: true, model }); assert.deepEqual(f.binding, before);
  assert.equal(f.calls.some(c => /session:create|set-active-tools|agent:create/.test(c.verb)), false);
});

test('an unloaded Main keeps its saved selection without inventing a live model', async () => {
  const f = fixture();
  Object.assign(f.replies['session:context'], { isStreaming: false, isCompacting: false, pendingMessageCount: null, model: null });
  assert.deepEqual(await f.recovery(), { ready: true, model: null });
  assert.deepEqual(await f.ensure(), { state: 'ready', selection: f.binding.toolSelection, model: null });
  assert.equal(f.calls.some(({ verb }) => verb === 'session:set-active-tools'), false);
});

test('D04 readonly recovery refuses unknown/busy idle and mismatched or pending tools without repairing', async () => {
  const unknownModel = fixture(); unknownModel.binding.sessionModel = null;
  await assert.rejects(unknownModel.recovery(), { code: 'SESSION_MODEL_READBACK_INVALID' }); assert.equal(unknownModel.calls.length, 0);
  for (const patch of [{}, { isStreaming: true, isCompacting: false, pendingMessageCount: 0 },
    { isStreaming: false, isCompacting: false, pendingMessageCount: 1 },
    { isStreaming: false, isCompacting: true, pendingMessageCount: 0 }]) {
    const f = fixture(); Object.assign(f.replies['session:context'], patch);
    await assert.rejects(f.recovery(), { code: 'MAIN_CONTROL_MAIN_NOT_IDLE' });
    assert.equal(f.calls.some(c => /session:create|set-active-tools|agent:create/.test(c.verb)), false);
  }
  for (const drift of ['missing', 'pending', 'changed']) {
    const f = fixture(); Object.assign(f.replies['session:context'], { isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
    if (drift === 'missing') f.binding.toolSelection = null;
    if (drift === 'pending') f.replies['session:tool-selection'].pendingToolNames = [...resolved];
    if (drift === 'changed') f.replies['session:tool-selection'].toolNames[resolved.length - 1] = 'foreign-opaque';
    await assert.rejects(f.recovery(), { code: 'TOOL_SELECTION_UNCONFIRMED' });
    assert.equal(f.calls.some(c => /session:create|set-active-tools|agent:create/.test(c.verb)), false);
  }
});

test('saved main gets one public App-owned home session, with durable checkpoints and real current tools', async () => {
  const f = fixture(); const result = await f.run();
  assert.deepEqual(f.calls.map((call) => call.verb), ['getRoleModel', 'getRoleToolStatus', 'model:list', 'tools.list', 'onState',
    'session:create', 'onState', 'session:get', 'session:list', 'onState', 'session:context', 'session:set-active-tools', 'session:tool-selection', 'onState']);
  assert.deepEqual(f.calls.find((call) => call.verb === 'session:create').input, {
    agentId: f.identity.agentId, cwd: f.identity.cwd, namespace: 'home', memoryEnabled: false, model, kind: f.row.kind,
  });
  assert.deepEqual(f.calls.find((call) => call.verb === 'session:list').input, {
    scope: 'own', lifecycle: 'all', ownerPluginId: 'hana-math', agentId: f.identity.agentId,
  });
  assert.deepEqual(f.calls.find((call) => call.verb === 'session:set-active-tools').input, { sessionId: f.identity.sessionId, toolNames: requested });
  assert.deepEqual(f.calls.find((call) => call.verb === 'tools.list').input, { scope: 'own' });
  assert.deepEqual(f.states.map((state) => state.state), ['pending', 'created', 'created', 'ready']);
  assert.equal(f.states[2].phase, 'model-readback');
  assert.equal(f.states[2].modelReadback.configurationConfirmed, false);
  assert.deepEqual(f.states[2].modelProjection, result.modelProjection);
  assert.deepEqual(f.calls.find((call) => call.verb === 'session:context').input, { sessionId: f.identity.sessionId });
  assert.deepEqual(result.modelProjection, {
    get: { modelId: { state: 'null', value: null }, modelProvider: { state: 'missing' } },
    list: { modelId: { state: 'null', value: null }, modelProvider: { state: 'missing' } },
  });
  assert.deepEqual(result.modelReadback, { source: 'sessions.context', state: 'confirmed', sessionId: f.identity.sessionId,
    model, configurationConfirmed: true, error: null });
  assert.equal(f.states[0].createState, 'pending'); assert.equal(f.states[0].sessionId, null);
  assert.equal(f.states[1].sessionId, f.identity.sessionId); assert.equal(f.states[1].identityConfirmed, false);
  assert.deepEqual(f.calls.find((call) => call.verb === 'getRoleToolStatus').input, { role: 'main', options: { additionalAppTools: appTools } });
  assert.deepEqual(result.selection, f.selected); assert.deepEqual(result.model, model); assert.deepEqual(result.sessionModel, model);
  assert.equal(Object.hasOwn(result, 'actualModel'), false);
  for (const state of f.states) assert.equal(Object.hasOwn(state, 'actualModel'), false);
  assert.equal(f.states[0].sessionModel, null); assert.deepEqual(f.states[1].sessionModel, model);
  for (const key of ['agentId', 'cwd', 'namespace', 'visibility', 'sessionId', 'ownerPluginId']) assert.equal(result[key], f.identity[key]);
  assert.equal(result.sessionPath, f.identity.path); assert.equal(result.lifecycle, 'active'); assert.equal(result.identityConfirmed, true);
  assert.equal(result.createState, 'confirmed'); assert.equal(result.persistenceFailed, false);
  assert.equal(result.privatePool, true);
  assert.deepEqual(result.toolSelection, { sessionId: f.identity.sessionId, requested, resolved, effective: 'current', pendingToolNames: null });
  assert.deepEqual(result, f.states.at(-1));
});

// Supersedes the global-core/membership/exposure schema tests: that catalog is not target availability.
for (const operation of ['run', 'ensure']) for (const lane of ['custom', 'absent', 'denied']) test(`main ${operation} uses target tools without reading the ${lane} global Agent lane`, async () => {
  const f = fixture();
  if (lane === 'absent') f.webTools.length = 0;
  f.hooks['tools.list'] = input => { if (input.scope === 'own') return f.tools;
    if (lane === 'denied') throw new AppSdkError({ code: 'APP_CAPABILITY_DENIED', kind: 'permission', operation: 'tools.list', capability: 'app/tools.read', message: 'PRIVATE' }); return f.webTools; };
  assert.equal((await f[operation]()).state, 'ready');
  assert.deepEqual(f.calls.filter(c => c.verb === 'tools.list').map(c => c.input), [{ scope: 'own' }]);
  assert.equal(f.calls.filter(c => c.verb === 'session:set-active-tools').length, operation === 'ensure' ? 0 : 1);
  if (operation === 'ensure') assertExistingOnly(f);
});
for (const [label, code, message] of [['permission', 'APP_CAPABILITY_DENIED', 'PRIVATE'], ['unknown host', 'APP_HOST_ERROR', 'opaque host failure'],
  ['named base-tool refusal', 'APP_HOST_ERROR', 'session tool selection contains unavailable tool names: read, main_objective']]) test(`Main selection does not mask ${label}`, async () => {
  const f = fixture(), sets = f.calls.filter(c => c.verb === 'session:set-active-tools').length;
  f.hooks['session:set-active-tools'] = () => { throw new AppSdkError({ code, kind: code === 'APP_CAPABILITY_DENIED' ? 'permission' : 'host', operation: 'session:set-active-tools', message }); };
  const error = await rejected(f, code); assert.equal(error.state.failurePhase, 'tool-selection');
  assert.equal(f.calls.filter(c => c.verb === 'session:set-active-tools').length, sets + 1);
});
for (const [code, operation, message] of [
  ['APP_CAPABILITY_DENIED', 'session:set-active-tools', 'setSessionActiveTools: requested tools are unavailable for this session: main_objective'],
  ['RPC_TIMEOUT', 'session:set-active-tools', 'setSessionActiveTools: requested tools are unavailable for this session: main_objective'],
  ['session_tool_selection_persistence_failed', 'session:set-active-tools', 'session tool selection names tools that are not configured for this session'],
  ['APP_HOST_ERROR', 'session:get', 'setSessionActiveTools: requested tools are unavailable for this session: main_objective'],
  ['APP_HOST_ERROR', 'session:set-active-tools', 'setSessionActiveTools: requested tools are unavailable for this session: main_objective, read'],
  ['APP_HOST_ERROR', 'session:set-active-tools', 'setSessionActiveTools: requested tools are unavailable for this session: other_tool'],
]) test(`no optional fallback for ${code}/${operation}/${message}`, async () => {
  const f = fixture();
  f.hooks['session:set-active-tools'] = () => { throw new AppSdkError({ code, operation, message }); };
  await rejected(f, code);
  assert.equal(f.calls.filter(c => c.verb === 'session:set-active-tools').length, 1);
});
const unavailablePrefix = 'setSessionActiveTools: requested tools are unavailable for this session: ';
const toolSelectionVerb = { set: 'session:set-active-tools', get: 'session:tool-selection' };
function assertToolSelectionFailure(f, error, expected, operations) {
  assert.equal(error.state.failurePhase, 'tool-selection');
  assert.equal(error.state.error, error.code);
  assert.deepEqual(error.state.toolSelectionFailure, expected);
  assert.deepEqual(f.states.at(-1), error.state);
  assert.equal(f.states.slice(0, -1).some(state => Object.hasOwn(state, 'toolSelectionFailure')), false);
  assert.deepEqual(f.calls.map(call => call.verb).filter(verb => Object.values(toolSelectionVerb).includes(verb)),
    operations.map(operation => toolSelectionVerb[operation]));
  assert.doesNotMatch(JSON.stringify(error.state), /PRIVATE|opaque-private/);
}

for (const [label, operation, message, reason, names] of [
  ['Host availability list', 'set', `${unavailablePrefix}math_material_read, web_fetch`, 'unavailable-tools', ['web_fetch', 'math_material_read']],
  ['mixed Host preflight list', 'set', 'session tool selection contains unavailable tool names: main_objective, PRIVATE_TOKEN, math_goal_main, write, opaque-private', 'unavailable-tools', ['main_objective']],
  ['only unknown names', 'set', `${unavailablePrefix}PRIVATE_TOKEN, math_goal_main`, 'unknown'],
  ['non-public prefix', 'set', `PRIVATE: ${unavailablePrefix}read`, 'unknown'],
  ['path in list', 'set', `${unavailablePrefix}read, /PRIVATE/path`, 'unknown'],
  ['newline in list', 'set', `${unavailablePrefix}read\n`, 'unknown'],
  ['duplicate in list', 'set', `${unavailablePrefix}read, read`, 'unknown'],
  ['oversized list', 'set', `${unavailablePrefix}read, ${'a'.repeat(1024)}`, 'unknown'],
  ['configured count', 'set', 'session tool selection names tools that are not configured for this session', 'configured-tool-count'],
  ['known live-availability condition', 'set', 'setSessionActiveTools: live tool availability is unavailable', 'live-availability-unavailable'],
  ['opaque read failure', 'get', 'PRIVATE_ID /PRIVATE/path PRIVATE_CONFIG PRIVATE_TOKEN', 'unknown'],
  ['set-style list on read', 'get', `${unavailablePrefix}read`, 'unknown'],
  ['known missing read selector', 'get', 'session tool selection is unavailable', 'selector-unavailable'],
]) test(`main tool-selection diagnostic: ${label}`, async () => {
  const f = fixture();
  f.hooks[toolSelectionVerb[operation]] = () => { throw Object.assign(new Error(message), { details: { token: 'PRIVATE_TOKEN' } }); };
  const error = await rejected(f, 'APP_HOST_ERROR');
  assertToolSelectionFailure(f, error, { operation, reason, ...(names ? { names } : {}) }, operation === 'set' ? ['set'] : ['set', 'get']);
});

test('main tool-selection diagnostic does not trust mismatched operation metadata or classify a permission failure', async () => {
  for (const [code, operation] of [['APP_HOST_ERROR', 'session:get'], ['APP_CAPABILITY_DENIED', toolSelectionVerb.set]]) {
    const f = fixture();
    f.hooks[toolSelectionVerb.set] = () => { throw new AppSdkError({ code, operation, message: `${unavailablePrefix}main_objective` }); };
    assertToolSelectionFailure(f, await rejected(f, code), { operation: 'set', reason: 'unknown' }, ['set']);
  }
});

const preparedSelectionError = 'Pi did not apply the complete prepared session tool selection';
function idleMainContext(f) {
  const context = { ...f.replies['session:context'], isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
  for (const key of ['systemPrompt', 'contextUsage', 'thinkingLevel', 'ok', 'error', 'toJSON']) {
    Object.defineProperty(context, key, { enumerable: true, get() { assert.fail(`PRIVATE context ${key} read`); } });
  }
  for (const key of ['apiKey', 'headers', 'toJSON']) {
    Object.defineProperty(context.model, key, { enumerable: true, get() { assert.fail(`PRIVATE model ${key} read`); } });
  }
  f.hooks['session:context'] = () => context;
  return context;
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
  assert.equal(Object.hasOwn(result, 'toolSelectionFailure'), false);
  assert.deepEqual(f.calls.filter(c => Object.values(toolSelectionVerb).includes(c.verb)).map(c => c.input),
    [target, [], undefined, target, undefined].map(toolNames => ({ sessionId: f.identity.sessionId, ...(toolNames ? { toolNames } : {}) })));
  const selectionCalls = f.calls.filter(c => c.verb === 'session:context' || Object.values(toolSelectionVerb).includes(c.verb));
  assert.deepEqual(selectionCalls.map(c => c.verb), ['session:context',
    toolSelectionVerb.set, 'session:context', toolSelectionVerb.set, toolSelectionVerb.get, toolSelectionVerb.set, toolSelectionVerb.get]);
  assert.deepEqual(selectionCalls.filter(c => c.verb === 'session:context').map(c => c.input), [{ sessionId: f.identity.sessionId }, { sessionId: f.identity.sessionId }]);
});

for (const [label, patch] of [
  ['busy', { isStreaming: true }],
  ['saved model mismatch', { model: { ...model, id: 'other-model' } }],
]) test(`main prepared-selection idle guard refuses clear on ${label}`, async () => {
  const f = fixture(); orderSensitiveMain(f);
  const context = idleMainContext(f);
  let reads = 0;
  f.hooks['session:context'] = () => ++reads === 1 ? context : Object.assign(context, patch);
  const error = await rejected(f, 'APP_HOST_ERROR');
  assertToolSelectionFailure(f, error, { operation: 'set', reason: 'prepared-selection-not-applied' }, ['set']);
  assert.deepEqual(f.calls.filter(c => c.verb === 'session:context' || c.verb === toolSelectionVerb.set).map(c => c.verb),
    ['session:context', toolSelectionVerb.set, 'session:context']);
});

for (const [stage, defect, code, operations, diagnostic] of [
  ['empty set', { pendingToolNames: [] }, 'TOOL_SELECTION_UNCONFIRMED', ['set', 'set'], { operation: 'set', reason: 'unknown' }],
  ['empty get', { toolNames: ['read'] }, 'TOOL_SELECTION_UNCONFIRMED', ['set', 'set', 'get'], { operation: 'get', reason: 'unknown' }],
  ['empty get', { sessionId: 'foreign' }, 'TOOL_SELECTION_UNCONFIRMED', ['set', 'set', 'get'], { operation: 'get', reason: 'unknown' }],
  ['empty get', new Error('PRIVATE read failure'), 'APP_HOST_ERROR', ['set', 'set', 'get'], { operation: 'get', reason: 'unknown' }],
  ['empty set', new Error(`${unavailablePrefix}main_objective`), 'APP_HOST_ERROR', ['set', 'set'], { operation: 'set', reason: 'unknown' }],
  ['final set', new Error(`${unavailablePrefix}main_objective`), 'APP_HOST_ERROR', ['set', 'set', 'get', 'set'], { operation: 'set', reason: 'unavailable-tools', names: ['main_objective'] }],
  ['final set', new Error(preparedSelectionError), 'APP_HOST_ERROR', ['set', 'set', 'get', 'set'], { operation: 'set', reason: 'prepared-selection-not-applied' }],
]) test(`main prepared-selection order recovery stops at ${stage}: ${defect.message ?? Object.keys(defect)}`, async () => {
  const f = fixture(); idleMainContext(f);
  const deliver = value => { if (defect instanceof Error) throw defect; return { ...value, ...defect }; };
  let attempts = 0;
  const receipt = toolNames => ({ sessionId: f.identity.sessionId, toolNames, effective: 'current', pendingToolNames: null });
  f.hooks[toolSelectionVerb.set] = ({ toolNames }) => {
    if (++attempts === 1) throw new Error(preparedSelectionError);
    if (toolNames.length === 0) return stage === 'empty set' ? deliver(receipt([])) : receipt([]);
    assert.equal(stage, 'final set'); return deliver(receipt(resolved));
  };
  f.hooks[toolSelectionVerb.get] = () => stage === 'empty get' ? deliver(receipt([])) : receipt([]);
  assertToolSelectionFailure(f, await rejected(f, code), diagnostic, operations);
});

function assertExistingOnly(f) {
  assert.equal(f.calls.some(({ verb }) => /session:create|send|abort|archive|delete|switch-model|agent:create|agent:update|onState/.test(verb)), false);
  assert.equal(f.states.length, 0);
}

const alias = name => resolved[requested.indexOf(name)] ?? `old-${name}`;
function legacyMain(names, live = names) {
  const f = fixture();
  f.binding.toolSelection.requested = [...names];
  f.binding.toolSelection.resolved = names.map(alias);
  f.replies[toolSelectionVerb.get].toolNames = live.map(alias);
  return f;
}
const upgrade = f => upgradeProjectMainTools(f.sdk, { profiles: f.input.profiles, binding: f.binding, guard() {} });

for (const drift of ['before', 'after', 'replace']) test('legacy dialogue-removal upgrade rejects tool drift: ' + drift, async () => {
  const f = legacyMain(dialogue);
  if (drift === 'before') f.replies[toolSelectionVerb.get].toolNames[2] = 'different';
  f.hooks[toolSelectionVerb.set] = () => {
    const pending = { ...f.replies[toolSelectionVerb.get], effective: 'next-turn', pendingToolNames: [...resolved] };
    if (drift === 'replace') pending.pendingToolNames[requested.indexOf('team')] = 'different';
    f.replies[toolSelectionVerb.get] = structuredClone(pending);
    if (drift === 'after') f.replies[toolSelectionVerb.get].toolNames[2] = 'different';
    return pending;
  };
  await assert.rejects(upgrade(f), { code: 'TOOL_SELECTION_UNCONFIRMED' });
  assert.equal(f.calls.filter(c => c.verb === toolSelectionVerb.set).length, drift === 'before' ? 0 : 1);
});

for (const [label, names] of [['unified', unified], ['dialogue', dialogue], ['2.0.3', legacy203]]) {
  for (const state of ['pending', 'applied']) test(`legacy ${label} Main selection upgrades cleanly (${state})`, async () => {
    const kept = names.filter(name => requested.includes(name));
    const f = legacyMain(names, state === 'pending' ? names : kept);
    idleMainContext(f);
    assert.equal(needsMainToolUpgrade(f.binding), true);
    assert.equal((await f.recovery()).ready, true);
    assert.equal((await f.ensure()).state, 'ready');
    assert.equal(f.calls.some(c => c.verb === toolSelectionVerb.set), false);
    const pending = { ...f.replies[toolSelectionVerb.get], effective: 'next-turn', pendingToolNames: [...resolved] };
    f.hooks[toolSelectionVerb.set] = ({ toolNames }) => {
      assert.deepEqual(toolNames, [...kept, ...requested.filter(name => !kept.includes(name))]);
      f.replies[toolSelectionVerb.get] = structuredClone(pending);
      return pending;
    };
    const { selection: saved } = await upgrade(f);
    assert.deepEqual(saved.requested, requested);
    assert.equal(needsMainToolUpgrade({ toolSelection: saved }), false);
    assert.equal(saved.effective, 'next-turn');
    assert.deepEqual(saved.pendingToolNames, pending.pendingToolNames);
    const g = fixture();
    g.binding.toolSelection = saved;
    idleMainContext(g);
    const applied = { ...g.selection, toolNames: [...pending.pendingToolNames].reverse() };
    g.replies[toolSelectionVerb.get] = state === 'pending' ? structuredClone(pending) : applied;
    assert.equal((await g.recovery()).ready, true);
    assert.equal((await g.ensure()).state, 'ready');
    assert.equal((await upgrade(g)).selection, null);
    g.replies[toolSelectionVerb.get].toolNames[2] = 'foreign';
    await assert.rejects(g.ensure(), { code: 'TOOL_SELECTION_UNCONFIRMED' });
    assert.equal(g.calls.some(c => c.verb === toolSelectionVerb.set), false);
  });
}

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

for (const change of [
  f => { f.binding.toolSelection = null; },
  f => { f.binding.toolSelection.requested[2] = 'math_project_main'; },
  f => { f.binding.toolSelection.effective = 'next-turn'; },
  f => { f.binding.toolSelection.pendingToolNames = resolved; },
  f => { f.replies[toolSelectionVerb.get].toolNames[2] = 'different'; },
  f => { f.replies[toolSelectionVerb.get].pendingToolNames = resolved; },
  f => { f.replies[toolSelectionVerb.get].effective = 'next-turn'; },
]) test('inconsistent Objective evidence cannot trigger a tool rewrite: ' + change, async () => {
  const f = fixture(); change(f);
  await assert.rejects(f.ensure(), { code: 'TOOL_SELECTION_UNCONFIRMED' });
  assert.equal(f.calls.some(c => c.verb === toolSelectionVerb.set), false);
});

for (const [label, change, code] of [
  ['unconfirmed binding', f => { f.binding.identityConfirmed = false; }, 'SESSION_BINDING_MISMATCH'],
  ['foreign binding owner', f => { f.binding.ownerPluginId = 'foreign'; }, 'SESSION_BINDING_MISMATCH'],
  ['wrong SID', f => { f.get.sessionId = 'foreign'; }, 'SESSION_INFO_INVALID'],
  ['wrong owner', f => { f.get.ownerPluginId = f.row.ownerPluginId = 'foreign'; }, 'SESSION_INFO_INVALID'],
  ['wrong Agent', f => { f.get.agentId = f.row.agentId = 'other'; }, 'SESSION_BINDING_MISMATCH'],
  ['wrong cwd', f => { f.get.cwd = f.row.cwd = '/other'; }, 'SESSION_BINDING_MISMATCH'],
  ['wrong kind', f => { f.row.kind = 'other'; }, 'SESSION_BINDING_MISMATCH'],
  ['archived SID', f => { f.row.lifecycle = 'archived'; }, 'SESSION_BINDING_MISMATCH'],
  ['saved role changed', f => { f.selected.agentId = 'other'; }, 'ROLE_SELECTION_CONFLICT'],
  ['not saved role', f => { f.selected.source = 'template'; }, 'ROLE_SELECTION_INVALID'],
  ['get/list model disagreement', f => { f.get.modelId = 'a'; f.row.modelId = 'b'; }, 'SESSION_INFO_INVALID'],
  ['get/list provider disagreement', f => { f.get.modelProvider = 'a'; f.row.modelProvider = 'b'; }, 'SESSION_INFO_INVALID'],
  ['context wrong SID', f => { f.replies['session:context'].sessionId = 'other'; }, 'SESSION_BINDING_MISMATCH'],
  ['context unavailable model', f => { f.replies['session:context'].model.id = 'other'; }, 'MODEL_NOT_AVAILABLE'],
  ['context missing model', f => { delete f.replies['session:context'].model; }, 'SESSION_MODEL_READBACK_INVALID'],
  ['App disabled', f => { f.status.appEnabled = false; }, 'ROLE_TOOLS_DISABLED'],
  ['Goal disabled', f => { f.status.disabledTools = ['goal']; }, 'ROLE_TOOLS_DISABLED'],
  ['original tool disabled', f => { f.status.disabledTools = ['team']; }, 'ROLE_TOOLS_DISABLED'],
  ['non-full role', f => { f.status.resolvedMode = 'light'; }, 'ROLE_TOOLS_REQUIRE_FULL'],
  ['missing Goal catalog', f => { f.tools.pop(); }, 'TOOL_NOT_AVAILABLE'],
  ['foreign Goal catalog', f => { f.tools.at(-1).source.appId = 'foreign'; }, 'TOOL_NOT_AVAILABLE'],
  ['duplicate Goal catalog', f => { f.tools.push({ ...f.tools.at(-1) }); }, 'TOOL_NOT_AVAILABLE'],
  ['Goal exposure denied', f => { f.tools.at(-1).availability.modelExposureAllowed = false; }, 'TOOL_NOT_AVAILABLE'],
]) test(`ensure ${label} refuses without touching selection`, async () => {
  const f = fixture(); change(f);
  await assert.rejects(f.ensure(), { code });
  assert.equal(f.calls.some(({ verb }) => verb === 'session:set-active-tools'), false); assertExistingOnly(f);
});

for (const [verb, code] of [['session:get', 'APP_CAPABILITY_DENIED'], ['session:context', 'APP_CAPABILITY_DENIED'],
  ['tools.list', 'HOST_UNAVAILABLE'], ['session:tool-selection', 'APP_CAPABILITY_DENIED']]) {
  test(`ensure ${verb} ${code} refuses, without writing tools`, async () => {
    const f = fixture(); f.hooks[verb] = () => { throw new AppSdkError({ code, kind: 'permission', operation: verb, message: 'PRIVATE_HOST_DETAIL' }); };
    await assert.rejects(f.ensure(), error => { assert.doesNotMatch(JSON.stringify(error), /PRIVATE_HOST_DETAIL/); return error.code === code; });
    assert.equal(f.calls.some(call => call.verb === 'session:set-active-tools'), false); assertExistingOnly(f);
  });
}

test('ensure reads null disk model projections via context without accessing or exporting prompt fields', async () => {
  const f = fixture(), configuration = { ...model }, context = { sessionId: f.identity.sessionId, model: configuration };
  f.get.modelId = f.get.modelProvider = f.row.modelId = f.row.modelProvider = null;
  for (const key of ['systemPrompt', 'contextUsage', 'messages', 'ok', 'error', 'toJSON']) Object.defineProperty(context, key, { enumerable: true, get() { assert.fail(`PRIVATE ${key}`); } });
  for (const key of ['apiKey', 'headers', 'toJSON']) Object.defineProperty(configuration, key, { enumerable: true, get() { assert.fail(`PRIVATE ${key}`); } });
  f.hooks['session:context'] = () => context;
  const result = await f.ensure(); assert.equal(result.state, 'ready');
  assert.deepEqual(Object.keys(result).sort(), ['model', 'selection', 'state']);
  assert.deepEqual(result.model, model);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|systemPrompt|contextUsage|messages|apiKey|headers/); assertExistingOnly(f);
});

for (const [label, change, code] of [
  ['disabled Goal', f => { f.status.disabledTools = ['goal']; }, 'ROLE_TOOLS_DISABLED'],
  ['unregistered Goal', f => { f.tools.at(-1).availability.registered = false; }, 'TOOL_NOT_AVAILABLE'],
  ['unavailable model', f => { f.replies['model:list'].models = []; }, 'MODEL_NOT_AVAILABLE'],
]) test(`Goal-enabled creation refuses ${label} before creating`, async () => {
  const f = fixture(); change(f); await rejected(f, code);
  assert.equal(f.calls.some(({ verb }) => verb === 'session:create'), false);
});

test('a profile facade that does not allow goal fails closed, without downgrading the required list', async () => {
  for (const operation of ['run', 'ensure']) {
    const f = fixture();
    f.input.profiles.getRoleToolStatus = async (role, options) => {
      assert.equal(role, 'main'); assert.deepEqual(options.additionalAppTools, appTools);
      throw Object.assign(new Error('opaque profile whitelist'), { code: 'INVALID_INPUT' });
    };
    await assert.rejects(f[operation](), { code: 'INVALID_INPUT' });
    assert.equal(f.calls.some(({ verb }) => verb === 'session:create' || verb === 'session:set-active-tools'), false);
  }
});

test('saved resolution never bypasses fresh role permission checks', async () => {
  const f = fixture(); await f.ensure(); f.status.disabledTools = ['goal'];
  await assert.rejects(f.ensure(), { code: 'ROLE_TOOLS_DISABLED' });
  assert.equal(f.calls.filter(({ verb }) => verb === 'session:set-active-tools').length, 0); assertExistingOnly(f);
});

test('ensure snapshots binding before awaiting profile checks', async () => {
  const f = fixture(); let release, entered;
  const gate = new Promise(resolve => { release = resolve; }), waiting = new Promise(resolve => { entered = resolve; });
  const original = f.input.profiles.getRoleModel;
  f.input.profiles.getRoleModel = async role => { entered(); await gate; return original(role); };
  const work = f.ensure(); await waiting; f.binding.sessionId = 'foreign'; f.binding.model.id = 'foreign';
  f.binding.toolSelection.resolved.fill('foreign'); release();
  assert.equal((await work).state, 'ready');
  assert.equal(f.calls.filter(({ verb }) => verb.startsWith('session:')).every(({ input }) => input.sessionId === f.identity.sessionId || input.scope === 'own'), true);
  assertExistingOnly(f);
});

test('builtin names do not become App configuration switches', async () => {
  const f = fixture(); f.status.disabledTools = [...builtins];
  const result = await f.run();
  assert.equal(result.state, 'ready');
  assert.deepEqual(f.calls.find((call) => call.verb === 'session:set-active-tools').input.toolNames, requested);
});

test('optional kind and recovered saved instance do not clone or repair the Agent', async () => {
  const f = fixture(); delete f.input.kind; f.created.kind = null; f.row.kind = null; f.selected.instanceState = 'recovered';
  assert.equal((await f.run()).selection.instanceState, 'recovered');
  assert.equal(Object.hasOwn(f.calls.find((call) => call.verb === 'session:create').input, 'kind'), false);
});

test('pending save is awaited, and callback mutation cannot change the selected instance or tool set', async () => {
  const f = fixture(); let release, entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { entered = resolve; });
  f.hooks.onState = async (state) => {
    if (state.state === 'pending') { entered(); await gate; }
    state.agentId = 'foreign'; state.model.id = 'changed'; state.cwd = '/foreign';
  };
  const pending = f.run(); await waiting;
  assert.equal(f.calls.some((call) => call.verb === 'session:create'), false);
  release(); const result = await pending;
  assert.equal(result.agentId, f.identity.agentId); assert.deepEqual(result.model, model);
});

test('returned identity must be durably saved before get/list or tool writes', async () => {
  const f = fixture(); let release, entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { entered = resolve; });
  f.hooks.onState = async (state) => { if (state.state === 'created') { entered(); await gate; } };
  const pending = f.run(); await waiting;
  assert.equal(f.calls.some((call) => ['session:get', 'session:list', 'session:context', 'session:set-active-tools'].includes(call.verb)), false);
  release(); assert.equal((await pending).state, 'ready');
});

test('the formal sessionRef supplies a stable ID when the optional top-level ID is absent', async () => {
  const f = fixture(); delete f.created.sessionId;
  assert.equal((await f.run()).sessionId, f.identity.sessionId);
});

for (const [label, change, code] of [
  ['not saved', (f) => { f.selected.source = 'template'; }, 'ROLE_SELECTION_INVALID'],
  ['retired', (f) => { f.selected.instanceState = 'retired'; }, 'ROLE_SELECTION_INVALID'],
  ['other role', (f) => { f.selected.role = 'worker'; }, 'ROLE_SELECTION_INVALID'],
  ['missing model', (f) => { f.selected.model = null; }, 'ROLE_SELECTION_INVALID'],
  ['changed binding', (f) => { f.status.agentId = 'another-main'; }, 'ROLE_SELECTION_CONFLICT'],
  ['non-full tools', (f) => { f.status.resolvedMode = 'standard'; }, 'ROLE_TOOLS_REQUIRE_FULL'],
  ['App disabled', (f) => { f.status.appEnabled = false; }, 'ROLE_TOOLS_DISABLED'],
  ['project tool disabled', (f) => { f.status.disabledTools = ['main_project_notes']; }, 'ROLE_TOOLS_DISABLED'],
  ['original main tool disabled', (f) => { f.status.disabledTools = ['main_objective']; }, 'ROLE_TOOLS_DISABLED'],
  ['original assign tool disabled', (f) => { f.status.disabledTools = ['team']; }, 'ROLE_TOOLS_DISABLED'],
  ['malformed disabled tools', (f) => { f.status.disabledTools = null; }, 'ROLE_TOOLS_DISABLED'],
  ['array model catalog', (f) => { f.replies['model:list'] = [model]; }, 'MODEL_CATALOG_INVALID'],
  ['malformed model catalog row', (f) => { f.replies['model:list'] = { models: [{}] }; }, 'MODEL_NOT_AVAILABLE'],
  ['unavailable model', (f) => { f.replies['model:list'] = { models: [{ provider: 'other', id: model.id }] }; }, 'MODEL_NOT_AVAILABLE'],
  ['missing App tool', (f) => { f.tools.pop(); }, 'TOOL_NOT_AVAILABLE'],
  ['foreign App tool', (f) => { f.tools[0].source.appId = 'other'; }, 'TOOL_NOT_AVAILABLE'],
  ['builtin impostor', (f) => { f.tools[0].source.kind = 'core'; }, 'TOOL_NOT_AVAILABLE'],
  ['unregistered tool', (f) => { f.tools[0].availability.registered = false; }, 'TOOL_NOT_AVAILABLE'],
  ['no model exposure', (f) => { f.tools[0].availability.modelExposureAllowed = false; }, 'TOOL_NOT_AVAILABLE'],
  ['ambiguous tool', (f) => { f.tools.push({ ...f.tools[0] }); }, 'TOOL_NOT_AVAILABLE'],
]) test(`${label} fails before any creation`, async () => {
  const f = fixture(); change(f); const error = await rejected(f, code);
  assert.equal(error.state.createState, 'not-attempted');
  assert.equal(f.calls.some((call) => call.verb === 'session:create'), false);
});

for (const [key, value] of [['agentId', 'other-main'], ['cwd', '/other'], ['namespace', 'app'], ['ownerPluginId', 'other'],
  ['visibility', 'plugin_private'], ['path', '/other.jsonl'], ['kind', 'other'], ['modelId', 'other'], ['modelProvider', 'other'],
  ['sessionRef', { sessionId: 'other-id', sessionPath: '/other.jsonl' }]]) {
  test(`create ${key} mismatch keeps the returned locator but cannot select tools`, async () => {
    const f = fixture(); f.created[key] = value;
    const error = await rejected(f, key.startsWith('model') ? 'SESSION_MODEL_MISMATCH' : 'SESSION_BINDING_MISMATCH');
    assert.equal(error.state.sessionId, f.identity.sessionId); assert.equal(error.state.sessionPath, f.identity.path);
    assert.deepEqual(error.state.creation[key], value);
    assert.equal(error.state.identityConfirmed, false); assert.equal(f.states[1].state, 'created');
    assert.equal(f.calls.some((call) => call.verb === 'session:set-active-tools'), false);
  });
}

for (const [label, change, code = 'SESSION_INFO_INVALID'] of [
  ['home is private', (f) => { f.get.visibility = f.row.visibility = 'plugin_private'; }],
  ['foreign owner', (f) => { f.get.ownerPluginId = f.row.ownerPluginId = 'other'; }],
  ['wrong namespace', (f) => { f.get.namespace = 'app'; }],
  ['wrong stable ID', (f) => { f.get.sessionId = 'other'; }],
  ['different Agent', (f) => { f.get.agentId = f.row.agentId = 'other-main'; }, 'SESSION_BINDING_MISMATCH'],
  ['different cwd', (f) => { f.get.cwd = f.row.cwd = '/other'; }, 'SESSION_BINDING_MISMATCH'],
  ['archived', (f) => { f.row.lifecycle = 'archived'; }, 'SESSION_BINDING_MISMATCH'],
  ['wrong kind', (f) => { f.row.kind = 'other'; }, 'SESSION_BINDING_MISMATCH'],
  ['model mismatch', (f) => { f.get.modelId = f.row.modelId = 'other'; }, 'SESSION_MODEL_MISMATCH'],
  ['provider mismatch', (f) => { f.get.modelProvider = 'other'; }, 'SESSION_MODEL_MISMATCH'],
  ['list model mismatch', (f) => { f.get.modelId = model.id; f.row.modelId = 'other'; }],
  ['only list model mismatch', (f) => { f.row.modelId = 'other'; }, 'SESSION_MODEL_MISMATCH'],
  ['only get model mismatch', (f) => { f.get.modelId = 'other'; }, 'SESSION_MODEL_MISMATCH'],
  ['only list provider mismatch', (f) => { f.row.modelProvider = 'other'; }, 'SESSION_MODEL_MISMATCH'],
  ['list Agent mismatch', (f) => { f.row.agentId = 'other'; }],
  ['list cwd mismatch', (f) => { f.row.cwd = '/other'; }],
  ['list namespace mismatch', (f) => { f.row.namespace = 'app'; }],
  ['duplicate ID', (f) => { f.replies['session:list'].sessions.push({ ...f.row }); }],
  ['foreign duplicate ID', (f) => { f.replies['session:list'].sessions.push({ ...f.row, ownerPluginId: 'other' }); }],
  ['missing from list', (f) => { f.replies['session:list'].sessions = []; }],
]) test(`${label} refuses ready and leaves the visible session intact`, async () => {
  const f = fixture(); change(f); const error = await rejected(f, code);
  assert.equal(error.state.sessionId, f.identity.sessionId); assert.equal(error.state.identityConfirmed, false);
  assert.equal(f.calls.some((call) => call.verb === 'session:set-active-tools' || call.verb === 'session:context'), false);
  if (label.includes('model') || label.includes('provider')) {
    assert.ok(error.state.modelProjection); assert.deepEqual(f.states.at(-1).modelProjection, error.state.modelProjection);
  }
});

for (const getMode of ['missing', 'null', 'matching']) for (const listMode of ['missing', 'null', 'matching']) {
  test(`optional get=${getMode}, list=${listMode} model projections require independent context confirmation`, async () => {
    const f = fixture();
    for (const [row, mode] of [[f.get, getMode], [f.row, listMode]]) for (const [key, value] of [['modelId', model.id], ['modelProvider', model.provider]]) {
      if (mode === 'missing') delete row[key]; else row[key] = mode === 'null' ? null : value;
    }
    const result = await f.run();
    for (const [side, mode] of [['get', getMode], ['list', listMode]]) for (const [key, value] of [['modelId', model.id], ['modelProvider', model.provider]]) {
      assert.deepEqual(result.modelProjection[side][key], mode === 'missing' ? { state: 'missing' }
        : mode === 'null' ? { state: 'null', value: null } : { state: 'value', value });
    }
    assert.equal(result.modelReadback.configurationConfirmed, true);
    assert.equal(f.calls.filter((call) => call.verb === 'session:context').length, 1);
  });
}

for (const [label, value, code] of [
  ['foreign session ID', { sessionId: 'foreign', model }, 'SESSION_BINDING_MISMATCH'],
  ['missing session ID', { model }, 'SESSION_BINDING_MISMATCH'],
  ['null receipt', null, 'SESSION_BINDING_MISMATCH'],
  ['missing model', { sessionId: 'stable-main-fixture' }, 'SESSION_MODEL_READBACK_INVALID'],
  ['null model', { sessionId: 'stable-main-fixture', model: null }, 'SESSION_MODEL_READBACK_INVALID'],
  ['array model', { sessionId: 'stable-main-fixture', model: [] }, 'SESSION_MODEL_READBACK_INVALID'],
  ['no provider', { sessionId: 'stable-main-fixture', model: { id: model.id } }, 'SESSION_MODEL_READBACK_INVALID'],
  ['no ID', { sessionId: 'stable-main-fixture', model: { provider: model.provider } }, 'SESSION_MODEL_READBACK_INVALID'],
  ['invalid ID', { sessionId: 'stable-main-fixture', model: { ...model, id: '' } }, 'SESSION_MODEL_READBACK_INVALID'],
  ['long provider', { sessionId: 'stable-main-fixture', model: { ...model, provider: 'p'.repeat(257) } }, 'SESSION_MODEL_READBACK_INVALID'],
  ['different ID', { sessionId: 'stable-main-fixture', model: { ...model, id: 'other' } }, 'SESSION_MODEL_MISMATCH'],
  ['different provider', { sessionId: 'stable-main-fixture', model: { ...model, provider: 'other' } }, 'SESSION_MODEL_MISMATCH'],
]) test(`context ${label} cannot fall back to matching create/disk receipts`, async () => {
  const f = fixture(); f.get.modelId = f.row.modelId = model.id;
  f.get.modelProvider = f.row.modelProvider = model.provider;
  f.replies['session:context'] = value;
  const error = await rejected(f, code);
  assert.equal(error.state.modelReadback.source, 'sessions.context'); assert.equal(error.state.modelReadback.state, 'failed');
  assert.equal(error.state.modelReadback.configurationConfirmed, false); assert.equal(error.state.identityConfirmed, false);
  assert.equal(error.state.modelReadback.error, code); assert.equal(error.state.failurePhase, 'model-readback');
  assert.deepEqual(f.states.at(-1).modelProjection, error.state.modelProjection);
  assert.deepEqual(f.states.at(-1).modelReadback, error.state.modelReadback);
  assert.equal(f.calls.some((call) => call.verb === 'session:set-active-tools'), false);
});

test('context exposes only configuration fields; prompt, usage and other getters are never touched or forwarded', async () => {
  const f = fixture(); const configuration = { ...model };
  const context = { sessionId: f.identity.sessionId, model: configuration };
  const forbidden = ['systemPrompt', 'contextUsage', 'thinkingLevel', 'isStreaming', 'isCompacting', 'pendingMessageCount', 'ok', 'error', 'toJSON'];
  for (const key of forbidden) Object.defineProperty(context, key, { enumerable: true, get() { assert.fail(`PRIVATE context ${key} read`); } });
  for (const key of ['name', 'apiKey', 'headers', 'toJSON']) Object.defineProperty(configuration, key, { enumerable: true, get() { assert.fail(`PRIVATE model ${key} read`); } });
  f.hooks['session:context'] = (ref) => { assert.deepEqual(ref, { sessionId: f.identity.sessionId }); return context; };
  const result = await f.run();
  assert.deepEqual(result.modelReadback.model, model);
  assert.deepEqual(Object.keys(result.modelReadback).sort(), ['source', 'state', 'sessionId', 'model', 'configurationConfirmed', 'error'].sort());
  assert.doesNotMatch(JSON.stringify({ result, states: f.states }), /systemPrompt|contextUsage|thinkingLevel|isStreaming|apiKey|headers|PRIVATE/);
});

test('context failure preserves narrow diagnostics but never host error payloads', async () => {
  const f = fixture();
  f.hooks['session:context'] = () => { const error = new AppSdkError({ code: 'APP_CAPABILITY_DENIED', kind: 'permission', operation: 'sessions.context', message: 'PRIVATE' });
    Object.defineProperty(error, 'details', { get() { assert.fail('PRIVATE details read'); } }); throw error; };
  const error = await rejected(f, 'APP_CAPABILITY_DENIED');
  assert.equal(error.state.modelReadback.configurationConfirmed, false); assert.equal(error.state.modelReadback.error, 'APP_CAPABILITY_DENIED');
  assert.equal(error.state.modelProjection.get.modelId.state, 'null');
  assert.equal(error.state.modelProjection.get.modelProvider.state, 'missing');
  assert.doesNotMatch(JSON.stringify(f.states), /PRIVATE|details/);
});

for (const side of ['get', 'row']) for (const key of ['modelId', 'modelProvider']) {
  test(`invalid ${side}.${key} projection is bounded, retained as invalid and never copied wholesale`, async () => {
    const f = fixture();
    const invalid = { get privateValue() { assert.fail('Private projection payload read'); }, toJSON() { assert.fail('Projection serialization attempted'); } };
    f[side][key] = invalid;
    f.hooks['session:get'] = () => ({ session: f.get }); f.hooks['session:list'] = () => ({ sessions: [f.row] });
    const error = await rejected(f, 'SESSION_INFO_INVALID');
    assert.deepEqual(error.state.modelProjection[side === 'get' ? 'get' : 'list'][key], { state: 'invalid' });
    assert.deepEqual(f.states.at(-1).modelProjection, error.state.modelProjection);
    assert.equal(f.calls.some((call) => call.verb === 'session:context'), false);
    assert.doesNotMatch(JSON.stringify(error.state), /privateValue|toJSON/);
  });
}

for (const behavior of ['reject', 'false', 'not-ok', 'error']) test(`model-readback checkpoint ${behavior} stops before context/tools`, async () => {
  const f = fixture(); f.hooks.onState = (state) => {
    if (state.phase !== 'model-readback') return;
    if (behavior === 'reject') throw new Error('fixture persistence failed');
    return behavior === 'false' ? false : behavior === 'not-ok' ? { ok: false } : { error: 'fixture persistence failed' };
  };
  const error = await rejected(f, 'PROJECT_MAIN_STATE_SAVE_FAILED');
  assert.equal(error.state.persistenceFailed, true); assert.ok(error.state.modelProjection);
  assert.equal(error.state.modelReadback.configurationConfirmed, false);
  assert.equal(f.calls.some((call) => ['session:context', 'session:set-active-tools'].includes(call.verb)), false);
  assert.equal(f.calls.filter((call) => call.verb === 'session:create').length, 1);
});

for (const [label, patch] of [
  ['foreign ID', { sessionId: 'other' }], ['deferred', { effective: 'next-turn' }], ['pending empty', { pendingToolNames: [] }],
  ['pending missing', { pendingToolNames: undefined }], ['extra tools', { toolNames: [...resolved, 'extra'] }],
  ...['web_search'].map((name) => [`missing builtin ${name}`, { toolNames: resolved.map((tool) => tool === name ? 'other' : tool) }]),
  ['duplicates', { toolNames: [...resolved.slice(0, -1), resolved[builtins.length]] }],
  ...['exec', 'exec_command', 'write', 'tool_call', 'agent', 'task', 'subagent', 'math_assign', 'math_horizons_dialogue', 'math_horizons_contact'].map((name) => [name, { toolNames: [...resolved.slice(0, -1), name] }]),
]) test(`tool receipt ${label} is not ready`, async () => {
  const f = fixture(); Object.assign(f.selection, patch); const error = await rejected(f, 'TOOL_SELECTION_UNCONFIRMED');
  assert.equal(error.state.identityConfirmed, true); assert.equal(error.state.createState, 'confirmed');
  assert.equal(f.states.some((state) => state.state === 'ready'), false);
});

test('readback must agree with the accepted set, not just have the right length', async () => {
  const f = fixture(); f.replies['session:tool-selection'].toolNames[builtins.length] = 'other-opaque';
  const error = await rejected(f, 'TOOL_SELECTION_UNCONFIRMED');
  assert.equal(Object.hasOwn(error.state, 'toolSelectionFailure'), false);
});

test('readback order is not significant and the result preserves the actual readback', async () => {
  const f = fixture(); f.replies['session:tool-selection'].toolNames.reverse();
  assert.deepEqual((await f.run()).toolSelection.resolved, [...resolved].reverse());
});

for (const [verb, code] of [['session:create', 'app_home_session_not_granted'], ['session:create', 'TIMEOUT'],
  ['session:get', 'HOST_UNAVAILABLE'], ['session:context', 'HOST_UNAVAILABLE'], ['session:set-active-tools', 'APP_CAPABILITY_DENIED'], ['session:tool-selection', 'HOST_UNAVAILABLE']]) {
  test(`${verb} ${code} is retained without fallback, resend or cleanup`, async () => {
    const f = fixture(); f.hooks[verb] = () => { throw Object.assign(new Error('private host detail'), { code }); };
    const error = await rejected(f, code);
    assert.equal(error.state.sessionId, verb === 'session:create' ? null : f.identity.sessionId);
    assert.equal(error.state.createState, verb === 'session:create' ? 'unconfirmed' : ['session:get', 'session:context'].includes(verb) ? 'returned' : 'confirmed');
    assert.equal(f.calls.filter((call) => call.verb === 'session:create').length, 1);
    assert.equal(f.states.some((state) => state.state === 'ready'), false);
    assert.doesNotMatch(JSON.stringify(error.state), /private host detail/);
  });
}

for (const response of [null, {}, { ok: false }, { error: 'uncertain' }]) test(`unconfirmed create ${JSON.stringify(response)} is preserved`, async () => {
  const f = fixture(); f.replies['session:create'] = response;
  const error = await rejected(f, 'SESSION_BINDING_MISMATCH');
  assert.equal(error.state.state, 'unconfirmed'); assert.equal(error.state.identityConfirmed, false);
  assert.equal(f.calls.filter((call) => call.verb === 'session:create').length, 1);
});

test('a partial failed create receipt still retains every known locator', async () => {
  const f = fixture(); f.replies['session:create'] = { ok: false, sessionRef: f.created.sessionRef };
  const error = await rejected(f, 'SESSION_BINDING_MISMATCH');
  assert.equal(error.state.sessionId, f.identity.sessionId); assert.equal(error.state.sessionPath, f.identity.path);
});

for (const checkpoint of ['pending', 'created', 'ready']) for (const behavior of ['reject']) {
  test(`${checkpoint} persistence ${behavior} stops without retrying or claiming ready`, async () => {
    const f = fixture(); let failed = 0;
    f.hooks.onState = (state) => {
      if (state.state !== checkpoint) return;
      failed += 1;
      if (behavior === 'reject') throw new Error('fixture storage failed');
      return behavior === 'false' ? false : behavior === 'not-ok' ? { ok: false } : { error: 'fixture storage failed' };
    };
    const error = await rejected(f, 'PROJECT_MAIN_STATE_SAVE_FAILED');
    assert.equal(failed, 1); assert.equal(error.state.persistenceFailed, true);
    assert.equal(error.state.sessionId, checkpoint === 'pending' ? null : f.identity.sessionId);
    assert.equal(f.calls.filter((call) => call.verb === 'session:create').length, checkpoint === 'pending' ? 0 : 1);
    if (checkpoint !== 'ready') assert.equal(f.calls.some((call) => call.verb === 'session:set-active-tools'), false);
    if (checkpoint === 'created') assert.equal(f.calls.some((call) => call.verb === 'session:get'), false);
  });
}

test('failure-state persistence failure retains the original error and known identity in the thrown snapshot', async () => {
  const f = fixture(); f.row.cwd = '/wrong';
  f.hooks.onState = (state) => { if (state.state === 'unconfirmed') throw new Error('storage unavailable'); };
  const error = await rejected(f, 'SESSION_INFO_INVALID');
  assert.equal(error.state.persistenceFailed, true); assert.equal(error.state.sessionPath, f.identity.path);
});

for (const patch of [{ privatePool: false }, { child: true }, { includeGoalTools: true }, { cwd: 'relative' }, { cwd: '/fixture/../other' }, { onState: null }, { kind: '/untrusted' },
  { toolNames: ['exec'] }, { namespace: 'app' }, { visibility: 'public' }, { model: { provider: 'override', id: 'override' } }]) {
  test(`invalid input ${JSON.stringify(patch)} cannot invoke the host`, async () => {
    const f = fixture(); Object.assign(f.input, patch);
    await assert.rejects(f.run()); assert.equal(f.calls.length, 0);
  });
}

test('createProjectMainSession propagates saved main thinkingLevel to sessions.create (and sessions.update fallback)', async () => {
  const f = fixture();
  f.selected.thinkingLevel = 'high';
  f.replies['model:list'].models[0].thinkingLevels = ['low', 'medium', 'high'];
  const updates = [];
  f.hooks['session:update'] = input => { updates.push(input); return { ok: true, sessionId: input.sessionId, session: f.get }; };
  const result = await f.run();
  assert.equal(result.state, 'ready');
  assert.equal(result.thinkingLevel, 'high');
  const createCall = f.calls.find(c => c.verb === 'session:create');
  assert.equal(createCall.input.thinkingLevel, 'high');
  // Since fixture created reply did not echo thinkingLevel, sessions.update fallback also applied it
  assert.deepEqual(updates, [{ sessionId: f.identity.sessionId, thinkingLevel: 'high' }]);
});
