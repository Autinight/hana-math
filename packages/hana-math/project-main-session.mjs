import path from 'node:path';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { objectiveToolNames } from './objective-tools.mjs';
import { NATIVE_WEB_TOOLS } from './native-literature.mjs';
import { isPreparedToolSelectionError, recoverFreshToolSelection, UNSAFE_TOOLS } from './prepared-tool-selection.mjs';
import { enqueueSessionTitleUpdate } from './session-naming.mjs';

const APP = 'hana-math';
const RETIRED_HORIZON_DIALOGUE = 'math_horizons_dialogue';
const appTools = [...objectiveToolNames('main')];
export const TEAM_TOOL_NAMES = Object.freeze([...NATIVE_WEB_TOOLS, ...appTools]);
// Previously bound selections eligible for automatic in-place upgrade to TEAM_TOOL_NAMES:
// 1. Pre-removal v2.0.4..2.0.18 selection (same tools plus retired math_horizons_dialogue).
// 2. Legacy v2.0.3 selection (old objective tool names plus retired math_horizons_dialogue).
const previousWithDialogue = [...TEAM_TOOL_NAMES, RETIRED_HORIZON_DIALOGUE];
const previousTools203 = [...NATIVE_WEB_TOOLS, 'objective', 'team', 'goal', 'project_notes',
  'main_objective_notes', 'main_objective_memory', 'objective_fact_search', 'objective_fact_get', 'objective_reference_read',
  'fact_graph', 'objective_fact_prune', 'objective_fact_revoke', 'main_material_read', 'search_arxiv_theorems', RETIRED_HORIZON_DIALOGUE];
const retainedTools203 = previousTools203.filter(name => TEAM_TOOL_NAMES.includes(name));
// Host aliases are opaque, but a built-in or unrelated dispatch tool cannot be an App alias.
const forbidden = new Set(['agent', 'task', 'subagent', 'subagent_reply', 'subagent_message', 'subagent_close',
  'wait_for_tasks', 'current_status', 'loop_control', 'math_project_main', 'math_goal_main', 'math_subgoal',
  'math_child_subgoal', 'math_explore', 'math_assign', 'math_project', 'math_goal',
  RETIRED_HORIZON_DIALOGUE, 'math_horizons_contact']);

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 4096) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
const copy = (value) => structuredClone(value);
function failure(code) { return Object.assign(new Error(code), { code }); }
function check(condition, code) { if (!condition) throw failure(code); }
function ok(value) { return object(value) && value.ok !== false && !value.error; }
function codeOf(error) { return typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,95}$/.test(error.code) ? error.code : 'HOST_OPERATION_FAILED'; }
function model(value) { return object(value) && text(value.provider, 256) && text(value.id, 256) ? { provider: value.provider, id: value.id } : null; }

function projectionInfo(value) {
  if (!object(value)) return null;
  const result = {};
  for (const side of ['get', 'list']) {
    if (!object(value[side])) return null;
    result[side] = {};
    for (const key of ['modelId', 'modelProvider']) {
      const field = value[side][key];
      if (!object(field) || !['missing', 'null', 'value', 'invalid'].includes(field.state)) return null;
      if (field.state === 'value' && !text(field.value, 256) || field.state === 'null' && field.value !== null) return null;
      result[side][key] = { state: field.state, ...(['value', 'null'].includes(field.state) ? { value: field.value } : {}) };
    }
  }
  return result;
}

function creationInfo(value) {
  if (!object(value)) return null;
  const result = {};
  for (const key of ['sessionId', 'sessionPath', 'path', 'agentId', 'cwd', 'namespace', 'visibility', 'ownerPluginId', 'kind', 'modelId', 'modelProvider']) {
    if (text(value[key])) result[key] = value[key];
    else if (value[key] === null) result[key] = null;
  }
  if (object(value.sessionRef)) result.sessionRef = {
    sessionId: text(value.sessionRef.sessionId) ? value.sessionRef.sessionId : null,
    sessionPath: text(value.sessionRef.sessionPath) ? value.sessionRef.sessionPath : null,
  };
  return result;
}
function selectionInfo(value, requested) {
  if (!object(value)) return null;
  return { sessionId: text(value.sessionId) ? value.sessionId : null, requested: [...requested],
    resolved: Array.isArray(value.toolNames) && value.toolNames.every((name) => text(name, 256)) ? [...value.toolNames] : null,
    effective: ['current', 'next-turn'].includes(value.effective) ? value.effective : null,
    pendingToolNames: value.pendingToolNames === null ? null
      : Array.isArray(value.pendingToolNames) && value.pendingToolNames.every((name) => text(name, 256)) ? [...value.pendingToolNames] : undefined };
}
function toolNames(value) { return Array.isArray(value) && value.every((name) => text(name, 256)) && new Set(value).size === value.length; }
function sameTools(left, right) { return toolNames(left) && toolNames(right) && left.length === right.length && left.every((name) => right.includes(name)); }
function confirmTarget(names, requested, { allowRetiredDialogue = false } = {}) {
  check(toolNames(names) && names.length === requested.length && NATIVE_WEB_TOOLS.every(name => names.includes(name))
    && names.every(name => !UNSAFE_TOOLS.has(name.toLowerCase())
      && (!forbidden.has(name.toLowerCase()) || (allowRetiredDialogue && name.toLowerCase() === RETIRED_HORIZON_DIALOGUE))),
  'TOOL_SELECTION_UNCONFIRMED');
}
function toolSelectionFailure(operation, error, requested) {
  const unknown = { operation, reason: 'unknown' };
  const setting = operation === 'set';
  try {
    if (error?.code !== 'APP_HOST_ERROR' || error.operation !== (setting ? 'session:set-active-tools' : 'session:tool-selection')) return unknown;
    const message = error.message;
    if (!text(message, 512)) return unknown;
    if (message === 'session tool selection is unavailable') return { operation, reason: 'selector-unavailable' };
    const method = setting ? 'setSessionActiveTools' : 'getSessionToolSelection';
    if (message === `${method}: session runtime is not loaded`) return { operation, reason: 'runtime-not-loaded' };
    if (!setting) return unknown; // The read call does not request tool names.
    if (isPreparedToolSelectionError(error)) return { operation, reason: 'prepared-selection-not-applied' };
    // This Host preflight reports a count mismatch, not which tools are missing.
    if (message === 'session tool selection names tools that are not configured for this session') return { operation, reason: 'configured-tool-count' };
    if (message === 'setSessionActiveTools: live tool availability is unavailable') return { operation, reason: 'live-availability-unavailable' };
    const prefix = ['session tool selection contains unavailable tool names: ',
      'setSessionActiveTools: requested tools are unavailable for this session: '].find(value => message.startsWith(value));
    if (!prefix) return unknown;
    const listed = message.slice(prefix.length).split(', ');
    if (listed.length > requested.length || listed.some(name => !name.length || name.length > 64 || /[^A-Za-z0-9_-]/.test(name))
      || new Set(listed).size !== listed.length) return unknown;
    // Emit only local names from this attempt, never Host-resolved aliases or message text.
    const names = requested.filter(name => listed.includes(name));
    return names.length ? { operation, reason: 'unavailable-tools', names } : unknown;
  } catch { return unknown; } // A diagnostic must never replace the original error.
}
function confirmSelection(value, sessionId) {
  check(ok(value) && value.sessionId === sessionId && ['current', 'next-turn'].includes(value.effective)
    && toolNames(value.toolNames) && (value.effective === 'current' ? value.pendingToolNames === null : toolNames(value.pendingToolNames)),
  'TOOL_SELECTION_UNCONFIRMED');
}
function selectedTarget(value) { return value.pendingToolNames === null ? value.toolNames : value.pendingToolNames; }
// The Host may apply a deferred selection between the two observations.
// It must not introduce another pending selection or change the live aliases.
function confirmReadback(current, receipt, sessionId, legacyKind = null) {
  confirmSelection(current, sessionId);
  // A reloaded Host can already have removed retired names (e.g. math_horizons_dialogue
  // or 2.0.3 tool names). Accept the exact surviving subset only for upgrade.
  if (legacyKind === 'dialogue' && current.effective === 'current') {
    const saved = selectedTarget(receipt);
    if (sameTools(current.toolNames, saved)) return;
    if (current.toolNames.length === TEAM_TOOL_NAMES.length && current.toolNames.every(name => saved.includes(name))) return;
  }
  if (legacyKind === '2.0.3' && current.effective === 'current' && sameTools(selectedTarget(receipt), previousTools203)
    && sameTools(current.toolNames, retainedTools203)) return;
  if (current.effective === 'next-turn') {
    check(receipt.effective === 'next-turn' && sameTools(current.toolNames, receipt.toolNames), 'TOOL_SELECTION_UNCONFIRMED');
  }
  check(sameTools(selectedTarget(current), selectedTarget(receipt)), 'TOOL_SELECTION_UNCONFIRMED');
}
// The Host confirms a whole request, not a positional alias map. Keep the
// unchanged portion across the replacement.
function confirmUpgrade(before, after, legacyKind) {
  if (legacyKind === 'dialogue') {
    confirmTarget(after, TEAM_TOOL_NAMES);
    check(after.every(name => before.includes(name)), 'TOOL_SELECTION_UNCONFIRMED');
    return;
  }
  check(!sameTools(before, after) && before.filter(name => after.includes(name)).length >= retainedTools203.length
    && retainedTools203.every(name => !before.includes(name) || after.includes(name))
    && !previousTools203.some(name => !retainedTools203.includes(name) && after.includes(name)), 'TOOL_SELECTION_UNCONFIRMED');
}
function legacyUpgradeKind(binding) {
  const requested = binding?.toolSelection?.requested;
  if (sameTools(requested, previousWithDialogue)) return 'dialogue';
  if (sameTools(requested, previousTools203)) return '2.0.3';
  return null;
}
export function needsMainToolUpgrade(binding) {
  return legacyUpgradeKind(binding) !== null;
}
function savedMainSelection(binding) {
  const { sessionId, toolSelection: saved } = binding;
  const legacyKind = legacyUpgradeKind(binding);
  check(legacyKind !== null || sameTools(saved?.requested, TEAM_TOOL_NAMES), 'TOOL_SELECTION_UNCONFIRMED');
  const receipt = { sessionId: saved.sessionId, toolNames: saved.resolved, effective: saved.effective, pendingToolNames: saved.pendingToolNames };
  confirmSelection(receipt, sessionId);
  confirmTarget(selectedTarget(receipt), saved.requested, { allowRetiredDialogue: legacyKind !== null });
  if (receipt.effective === 'next-turn') {
    if (legacyKind === 'dialogue') {
      confirmTarget(receipt.toolNames, previousWithDialogue, { allowRetiredDialogue: true });
    } else if (!legacyKind && receipt.toolNames.length === TEAM_TOOL_NAMES.length) {
      check(sameTools(receipt.toolNames, receipt.pendingToolNames), 'TOOL_SELECTION_UNCONFIRMED');
    } else if (legacyKind === '2.0.3' || !sameTools(receipt.toolNames, retainedTools203)) {
      const priorAllowed = receipt.toolNames.length === previousWithDialogue.length ? previousWithDialogue : previousTools203;
      confirmTarget(receipt.toolNames, priorAllowed, { allowRetiredDialogue: true });
    }
    if (!legacyKind && receipt.toolNames.length !== TEAM_TOOL_NAMES.length) {
      const kind = receipt.toolNames.length === previousWithDialogue.length ? 'dialogue' : '2.0.3';
      confirmUpgrade(receipt.toolNames, receipt.pendingToolNames, kind);
    }
  }
  return { legacy: legacyKind, receipt };
}
export function matchesMainToolSelection(binding, current) {
  try {
    const { legacy, receipt } = savedMainSelection(binding);
    confirmReadback(current, receipt, binding.sessionId, legacy);
    return true;
  } catch (error) {
    if (error.code === 'TOOL_SELECTION_UNCONFIRMED') return false;
    throw error;
  }
}
function confirmTools(value, sessionId, requested) {
  confirmSelection(value, sessionId);
  check(value.effective === 'current' && value.pendingToolNames === null, 'TOOL_SELECTION_UNCONFIRMED');
  confirmTarget(value.toolNames, requested);
}
function confirmRole(selected) {
  check(ok(selected) && selected.role === 'main' && selected.source === 'saved-role'
    && ['active', 'recovered'].includes(selected.instanceState) && text(selected.agentId, 128) && model(selected.model), 'ROLE_SELECTION_INVALID');
}
function confirmRoleTools(status, agentId) {
  check(ok(status) && status.role === 'main' && status.agentId === agentId, 'ROLE_SELECTION_CONFLICT');
  check(status.resolvedMode === 'full', 'ROLE_TOOLS_REQUIRE_FULL');
  check(status.appEnabled === true && Array.isArray(status.disabledTools) && status.disabledTools.every((name) => typeof name === 'string')
    && !status.disabledTools.some((name) => appTools.includes(name)), 'ROLE_TOOLS_DISABLED');
}
function confirmModelCatalog(catalog, selected) {
  check(ok(catalog) && Array.isArray(catalog.models), 'MODEL_CATALOG_INVALID');
  const validModels = catalog.models.filter((row) => model(row));
  const matched = validModels.find((row) => row.provider === selected.provider && row.id === selected.id);
  check(Boolean(matched), 'MODEL_NOT_AVAILABLE');
  return matched;
}
function resolveSavedThinkingLevel(selected, catalogRow) {
  const raw = selected?.thinkingLevel;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128 || /[\x00-\x1f\x7f]/.test(trimmed) || trimmed === 'auto') return null;
  if (catalogRow?.reasoning === false) return null;
  const supported = [
    ...(Array.isArray(catalogRow?.thinkingLevels) ? catalogRow.thinkingLevels : []),
    ...(Array.isArray(catalogRow?.customThinkingLevels) ? catalogRow.customThinkingLevels : []),
  ];
  if (supported.length > 0 && !supported.includes(trimmed)) return null;
  return trimmed;
}
function confirmToolCatalog(tools) {
  // Registration is not session availability; the Host still gates setActiveTools.
  check(Array.isArray(tools) && appTools.every((name) => {
    const matches = tools.filter((tool) => tool?.name === name);
    return matches.length === 1 && matches[0].source?.kind === 'app' && matches[0].source.appId === APP
      && matches[0].availability?.registered === true && matches[0].availability.modelExposureAllowed !== false;
  }), 'TOOL_NOT_AVAILABLE');
}
async function confirmIdentity(sdk, state, { verifySavedModel = true, newlyCreated = false } = {}) {
  let info;
  for (let attempt = 0; ; attempt++) {
    try { info = await readResearchSessionInfo(sdk, { sessionId: state.sessionId }, { namespace: 'home' }); break; }
    catch (error) {
      if (newlyCreated && attempt === 0 && error?.code === 'SESSION_INFO_INVALID'
        && ['get.missing', 'list.missing'].includes(error?.sessionInfoReason)) {
        await new Promise(resolve => setImmediate(resolve));
        continue;
      }
      if (error?.code === 'SESSION_INFO_INVALID') state.modelProjection = projectionInfo(error.modelProjection);
      throw error;
    }
  }
  state.modelProjection = projectionInfo(info.modelProjection);
  // Match stable session identity (sessionId, agentId, cwd, kind); update cached sessionPath if the Host moved it.
  check(info.agentId === state.agentId && info.cwd === state.cwd && info.kind === state.kind
    && info.lifecycle === 'active', 'SESSION_BINDING_MISMATCH');
  if (text(info.path) && info.path !== state.sessionPath) state.sessionPath = info.path;
  check(state.modelProjection, 'SESSION_MODEL_READBACK_INVALID');
  if (verifySavedModel) {
    for (const side of ['get', 'list']) for (const [key, expected] of [['modelId', state.model.id], ['modelProvider', state.model.provider]]) {
      const field = state.modelProjection[side][key];
      check(field.state !== 'value' || field.value === expected, 'SESSION_MODEL_MISMATCH');
    }
  }
  return info;
}
async function readLiveMainContext(sdk, state) {
  const context = await sdk.sessions.context({ sessionId: state.sessionId });
  // Only configuration fields: never spread/serialize context or read prompt/usage/ok/error.
  const sessionId = object(context) ? context.sessionId : null;
  const configuration = object(context) ? context.model : null;
  const id = object(configuration) ? configuration.id : undefined;
  const provider = object(configuration) ? configuration.provider : undefined;
  check(text(sessionId) && sessionId === state.sessionId, 'SESSION_BINDING_MISMATCH');
  // A bound session may not have a loaded model yet. Never replace its saved
  // configuration with a guess, or accept a malformed non-null projection.
  const configured = model({ id, provider });
  check(configuration === null || configured, 'SESSION_MODEL_READBACK_INVALID');
  return { context, model: configured };
}
async function confirmModelContext(sdk, state) {
  try {
    const context = await sdk.sessions.context({ sessionId: state.sessionId });
    // Only configuration fields: never spread/serialize context or read prompt/usage.
    const sessionId = object(context) ? context.sessionId : null;
    const configuration = object(context) ? context.model : null;
    const id = object(configuration) ? configuration.id : undefined;
    const provider = object(configuration) ? configuration.provider : undefined;
    state.modelReadback.sessionId = text(sessionId) ? sessionId : null;
    state.modelReadback.model = model({ id, provider });
    check(state.modelReadback.sessionId === state.sessionId, 'SESSION_BINDING_MISMATCH');
    check(state.modelReadback.model, 'SESSION_MODEL_READBACK_INVALID');
    check(id === state.model.id && provider === state.model.provider
      && id === state.sessionModel.id && provider === state.sessionModel.provider, 'SESSION_MODEL_MISMATCH');
    state.modelReadback.state = 'confirmed'; state.modelReadback.configurationConfirmed = true;
  } catch (error) {
    state.modelReadback.state = 'failed'; state.modelReadback.error = codeOf(error); throw error;
  }
}

function idle(context) {
  return context.isStreaming === false && context.isCompacting === false
    && (context.pendingMessageCount === null || context.pendingMessageCount === 0);
}

async function hasIdleMainContext(sdk, sessionId, savedModel) {
  try {
    const context = await sdk.sessions.context({ sessionId });
    if (!object(context) || context.sessionId !== sessionId) return false;
    const configured = context.model;
    return (configured === null || object(configured) && configured.id === savedModel.id && configured.provider === savedModel.provider) && idle(context);
  } catch { return false; } // No idle proof; keep the original tool-selection failure.
}

/** Trusted ProjectService backend only. onState(snapshot) must durably save each
 * checkpoint (undefined is success; false/{ok:false}/{error} or a rejection fails).
 * Success returns the ready snapshot; failures throw with the latest snapshot in
 * error.state, including any unverified create locators. Never retry create from
 * an unconfirmed record. The caller serializes/idempotently gates project setup.
 * sessionModel and modelReadback are configuration evidence, never inference.
 * Read only sessionId and model.id/provider from sessions.context, plus three
 * scalar activity fields when proving idle before a tool-selection reset.
 * No Agent writes, messages, subscriptions, /loop, or session cleanup occur here.
 * Tool selection is not authority; ProjectService must authorize every operation.
 */
export async function createProjectMainSession(sdk, input) {
  check(object(input) && input.privatePool === true
    && Object.keys(input).every(key => ['profiles', 'cwd', 'kind', 'onState', 'title', 'privatePool'].includes(key)), 'INVALID_INPUT');
  const { profiles, cwd, onState } = input, kind = input.kind ?? null;
  const sessionTitle = input.title === undefined ? null : input.title;
  check(sessionTitle === null || (text(sessionTitle, 128) && sessionTitle.trim().length > 0), 'INVALID_INPUT');
  const requested = TEAM_TOOL_NAMES;
  check(typeof profiles?.getRoleModel === 'function' && typeof profiles?.getRoleToolStatus === 'function', 'ROLE_PROFILE_UNAVAILABLE');
  check(text(cwd) && path.isAbsolute(cwd) && path.normalize(cwd) === cwd, 'INVALID_CWD');
  check(kind === null || (text(kind, 128) && /^[A-Za-z0-9_.:-]+$/.test(kind)), 'INVALID_KIND');
  check(typeof onState === 'function', 'INVALID_CALLBACK');
  const state = { privatePool: true, state: 'pending', phase: 'saved-role', role: 'main', selection: null, agentId: null, model: null, cwd, kind,
    sessionId: null, sessionPath: null, namespace: null, visibility: null, ownerPluginId: null, lifecycle: null,
    createState: 'not-attempted', creation: null, sessionModel: null, modelProjection: null, modelReadback: null,
    identityConfirmed: false, toolSelection: null,
    error: null, failurePhase: null, persistenceFailed: false };
  let createAttempted = false;
  async function persist() {
    try {
      const result = await onState(copy(state));
      check(result !== false && result?.ok !== false && !result?.error, 'PROJECT_MAIN_STATE_SAVE_FAILED');
    } catch {
      state.persistenceFailed = true;
      throw failure('PROJECT_MAIN_STATE_SAVE_FAILED');
    }
  }
  try {
    const selected = await profiles.getRoleModel('main');
    confirmRole(selected);
    state.agentId = selected.agentId; state.model = model(selected.model);
    state.selection = { role: 'main', agentId: state.agentId, model: copy(state.model), source: 'saved-role', instanceState: selected.instanceState };
    state.phase = 'role-tools';
    const status = await profiles.getRoleToolStatus('main', { additionalAppTools: [...appTools] });
    confirmRoleTools(status, state.agentId);
    state.phase = 'model-catalog';
    const matchedModelRow = confirmModelCatalog(await sdk.models.listAvailable(), state.model);
    const effectiveThinkingLevel = resolveSavedThinkingLevel(selected, matchedModelRow);
    if (effectiveThinkingLevel) state.thinkingLevel = effectiveThinkingLevel;
    state.phase = 'tool-catalog';
    confirmToolCatalog(await sdk.tools.list({ scope: 'own' }));
    await profiles.syncRolePrompts?.().catch(() => null);

    state.phase = 'session-create'; state.createState = 'pending';
    await persist(); // Failure here must not create a visible session.
    createAttempted = true;
    const created = await sdk.sessions.create({ agentId: state.agentId, cwd, namespace: 'home', memoryEnabled: false,
      model: copy(state.model),
      ...(effectiveThinkingLevel ? { thinkingLevel: effectiveThinkingLevel } : {}),
      ...(kind === null ? {} : { kind }) });
    state.creation = creationInfo(created);
    state.sessionId = state.creation?.sessionId ?? state.creation?.sessionRef?.sessionId ?? null;
    state.sessionPath = state.creation?.sessionPath ?? state.creation?.sessionRef?.sessionPath ?? state.creation?.path ?? null;
    state.sessionModel = model({ provider: state.creation?.modelProvider, id: state.creation?.modelId });
    state.namespace = state.creation?.namespace ?? null; state.visibility = state.creation?.visibility ?? null;
    state.ownerPluginId = state.creation?.ownerPluginId ?? null;
    state.createState = 'returned'; state.state = 'created'; state.phase = 'identity';
    await persist(); // Save even mismatched/unverified locators before further SDK operations.
    check(ok(created) && created.ok === true && text(state.sessionId) && text(state.sessionPath)
      && created.sessionPath === state.sessionPath && created.path === state.sessionPath
      && (!Object.hasOwn(created, 'sessionId') || created.sessionId === state.sessionId)
      && (!Object.hasOwn(created, 'sessionRef') || (created.sessionRef?.sessionId === state.sessionId && created.sessionRef.sessionPath === state.sessionPath))
      && created.namespace === 'home' && created.visibility === 'public' && created.ownerPluginId === APP
      && created.agentId === state.agentId && created.cwd === cwd && created.kind === kind, 'SESSION_BINDING_MISMATCH');
    check(state.sessionModel?.provider === state.model.provider && state.sessionModel?.id === state.model.id, 'SESSION_MODEL_MISMATCH');
    const needsThinkingUpdate = Boolean(effectiveThinkingLevel && created.thinkingLevel !== effectiveThinkingLevel);
    const trimmedTitle = sessionTitle ? sessionTitle.trim() : null;
    if ((trimmedTitle || needsThinkingUpdate) && typeof sdk.sessions.update === 'function') {
      const updatePatch = {
        sessionId: state.sessionId,
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
        ...(needsThinkingUpdate ? { thinkingLevel: effectiveThinkingLevel } : {}),
      };
      await enqueueSessionTitleUpdate(state.agentId, () => sdk.sessions.update(updatePatch)).catch(() => null);
    }
    const info = await confirmIdentity(sdk, state, { newlyCreated: true });
    state.phase = 'model-readback';
    state.modelReadback = { source: 'sessions.context', state: 'pending', sessionId: null, model: null, configurationConfirmed: false, error: null };
    await persist(); // Preserve optional disk diagnostics before the independent readback.
    await confirmModelContext(sdk, state);
    state.identityConfirmed = true; state.lifecycle = info.lifecycle; state.createState = 'confirmed';
    state.phase = 'tool-selection';
    let selection;
    const sessionId = state.sessionId;
    let operation, attempted;
    const setActiveTools = input => {
      operation = 'set'; attempted = [...input.toolNames];
      return sdk.sessions.setActiveTools(input); // ProjectService supplies its setup-permit wrapper.
    };
    const getToolSelection = input => {
      operation = 'get';
      return sdk.sessions.getToolSelection(input);
    };
    try {
      try { selection = await setActiveTools({ sessionId, toolNames: [...requested] }); }
      catch (error) {
        if (!isPreparedToolSelectionError(error) || !await hasIdleMainContext(sdk, sessionId, state.model)) throw error;
        selection = await recoverFreshToolSelection(error, { sessionId, toolNames: requested }, { setActiveTools, getToolSelection });
      }
    } catch (error) {
      state.toolSelectionFailure = toolSelectionFailure(operation, error, attempted);
      throw error;
    }
    state.toolSelection = selectionInfo(selection, requested);
    confirmTools(selection, state.sessionId, requested);
    // App model-facing names are host-resolved and opaque. Do not fabricate them
    // from local names; confirm the exact accepted set through the public read API.
    let current;
    try { current = await getToolSelection({ sessionId }); }
    catch (error) {
      state.toolSelectionFailure = toolSelectionFailure('get', error);
      throw error;
    }
    confirmTools(current, state.sessionId, requested);
    check(sameTools(current.toolNames, selection.toolNames), 'TOOL_SELECTION_UNCONFIRMED');
    state.toolSelection = selectionInfo(current, requested);
    state.state = 'ready'; state.phase = 'ready';
    await persist();
    return copy(state);
  } catch (error) {
    state.failurePhase = state.phase; state.error = codeOf(error);
    if (!createAttempted) state.createState = 'not-attempted';
    else if (state.createState === 'pending') state.createState = 'unconfirmed';
    state.state = createAttempted ? 'unconfirmed' : 'failed';
    // A failed persistence callback is not retried: even if its write happened,
    // durability is unconfirmed. The thrown snapshot must not be treated as ready.
    if (!state.persistenceFailed) {
      try { await persist(); }
      catch { /* Preserve the original operation error and mark persistenceFailed. */ }
    }
    throw Object.assign(failure(state.error), { state: copy(state) });
  }
}

// Observe the saved resolution without creating, repairing or reselecting a session.
export async function readProjectMainRecoveryReadiness(sdk, { profiles, binding, allowBusyMain = false } = {}) {
  check(object(binding) && binding.privatePool === true && binding.identityConfirmed === true && binding.namespace === 'home'
    && binding.visibility === 'public' && binding.ownerPluginId === APP
    && ['sessionId', 'sessionPath', 'agentId', 'cwd'].every(key => text(binding[key]))
    && path.isAbsolute(binding.cwd) && path.normalize(binding.cwd) === binding.cwd
    && (binding.kind === null || text(binding.kind, 128)) && model(binding.model), 'SESSION_BINDING_MISMATCH');
  const state = Object.fromEntries(['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].map(key => [key, binding[key]]));
  state.model = model(binding.model); state.sessionModel = Object.hasOwn(binding, 'sessionModel') ? model(binding.sessionModel) : model(binding.model);
  check(state.sessionModel, 'SESSION_MODEL_READBACK_INVALID');
  const { receipt, legacy } = savedMainSelection(binding);
  const selected = await profiles.getRoleModel('main'); confirmRole(selected);
  check(selected.agentId === state.agentId, 'ROLE_SELECTION_CONFLICT');
  // Do not block historical projects just because the user changed the global default or switched this Main session's model.
  confirmRoleTools(await profiles.getRoleToolStatus('main', { additionalAppTools: [...appTools] }), state.agentId);
  const catalog = await sdk.models.listAvailable();
  confirmToolCatalog(await sdk.tools.list({ scope: 'own' }));
  await profiles.syncRolePrompts?.().catch(() => null);
  await confirmIdentity(sdk, state, { verifySavedModel: false });
  const current = await sdk.sessions.getToolSelection({ sessionId: state.sessionId });
  confirmReadback(current, receipt, state.sessionId, legacy);
  const { context, model: configured } = await readLiveMainContext(sdk, state);
  confirmModelCatalog(catalog, configured ?? state.sessionModel);
  check(allowBusyMain ? context.isCompacting !== true : idle(context), 'MAIN_CONTROL_MAIN_NOT_IDLE');
  return { ready: true, model: copy(configured) };
}

export async function ensureProjectMainGoalTools(sdk, input) {
  check(object(input) && Object.keys(input).every((key) => ['profiles', 'binding'].includes(key)), 'INVALID_INPUT');
  const { profiles, binding } = input;
  check(typeof profiles?.getRoleModel === 'function' && typeof profiles?.getRoleToolStatus === 'function', 'ROLE_PROFILE_UNAVAILABLE');
  const snapshot = copy(binding);
  try {
    const current = await readProjectMainRecoveryReadiness(sdk, { profiles, binding: snapshot, allowBusyMain: true });
    return { state: 'ready', selection: snapshot.toolSelection, model: current.model };
  } catch (error) {
    if (error?.code !== 'TOOL_SELECTION_UNCONFIRMED' || typeof sdk.sessions?.setActiveTools !== 'function'
      || needsMainToolUpgrade(snapshot) || !snapshot?.sessionId || snapshot.identityConfirmed !== true) {
      throw failure(codeOf(error));
    }
    // In-place resync when a healthy idle Main's active tools drifted after Host reload, avoiding a full session rebind.
    try {
      check(await hasIdleMainContext(sdk, snapshot.sessionId, snapshot.sessionModel ?? snapshot.model), 'TOOL_SELECTION_UNCONFIRMED');
      const selected = await profiles.getRoleModel('main');
      confirmRole(selected);
      check(selected.agentId === snapshot.agentId, 'ROLE_SELECTION_CONFLICT');
      confirmRoleTools(await profiles.getRoleToolStatus('main', { additionalAppTools: [...appTools] }), snapshot.agentId);
      confirmToolCatalog(await sdk.tools.list({ scope: 'own' }));
      await confirmIdentity(sdk, snapshot, { verifySavedModel: false });
      const requested = [...TEAM_TOOL_NAMES];
      const setActiveTools = req => sdk.sessions.setActiveTools(req);
      const getToolSelection = req => sdk.sessions.getToolSelection(req);
      let selection;
      try { selection = await setActiveTools({ sessionId: snapshot.sessionId, toolNames: requested }); }
      catch (setErr) {
        if (!isPreparedToolSelectionError(setErr) || !await hasIdleMainContext(sdk, snapshot.sessionId, snapshot.sessionModel ?? snapshot.model)) throw setErr;
        selection = await recoverFreshToolSelection(setErr, { sessionId: snapshot.sessionId, toolNames: requested }, { setActiveTools, getToolSelection });
      }
      confirmSelection(selection, snapshot.sessionId);
      check(selection.effective === 'current', 'TOOL_SELECTION_UNCONFIRMED');
      confirmTarget(selectedTarget(selection), requested);
      const readback = await getToolSelection({ sessionId: snapshot.sessionId });
      confirmReadback(readback, selection, snapshot.sessionId);
      const nextSelection = selectionInfo(readback, requested);
      snapshot.toolSelection = nextSelection;
      const current = await readProjectMainRecoveryReadiness(sdk, { profiles, binding: snapshot, allowBusyMain: true });
      return { state: 'ready', selection: nextSelection, model: current.model, resynced: true };
    } catch (resyncErr) { throw failure(codeOf(resyncErr)); }
  }
}

// Upgrade a verified legacy selection (with retired math_horizons_dialogue or 2.0.3 names)
// to the current TEAM_TOOL_NAMES without creating a new Main session.
export async function upgradeProjectMainTools(sdk, { profiles, binding, guard }) {
  const { sessionId, agentId } = binding;
  guard();
  check(binding.privatePool === true && binding.identityConfirmed === true, 'PROJECT_MAIN_DENIED');
  const { legacy, receipt: previous } = savedMainSelection(binding);
  confirmRoleTools(await profiles.getRoleToolStatus('main', { additionalAppTools: [...appTools] }), agentId);
  confirmToolCatalog(await sdk.tools.list({ scope: 'own' }));
  const live = await sdk.sessions.getToolSelection({ sessionId });
  guard();
  confirmReadback(live, previous, sessionId, legacy);
  if (!legacy) return { selection: null };

  const requested = legacy === '2.0.3'
    ? [...binding.toolSelection.requested.filter(name => retainedTools203.includes(name)),
      ...TEAM_TOOL_NAMES.filter(name => !retainedTools203.includes(name))]
    : [...TEAM_TOOL_NAMES];
  const receipt = await sdk.sessions.setActiveTools({ sessionId, toolNames: [...requested] });
  guard();
  confirmSelection(receipt, sessionId);
  confirmTarget(selectedTarget(receipt), TEAM_TOOL_NAMES);
  if (receipt.effective === 'next-turn') {
    check(sameTools(receipt.toolNames, live.toolNames) || sameTools(receipt.toolNames, live.pendingToolNames), 'TOOL_SELECTION_UNCONFIRMED');
  }
  const after = selectedTarget(receipt);
  confirmUpgrade(selectedTarget(previous), after, legacy);
  const current = await sdk.sessions.getToolSelection({ sessionId });
  guard();
  confirmReadback(current, receipt, sessionId);
  return { selection: selectionInfo(current, TEAM_TOOL_NAMES) };
}

// Only restoreSetupTools supplies this scoped port. It guards and claims
// the single recovery attempt on Host mutation, after proving no kickoff.
export async function restoreTeamSelection(sdk, { profiles, binding }) {
  check(binding?.privatePool === true && binding.state === 'unconfirmed' && binding.identityConfirmed === true, 'PROJECT_MAIN_UNCONFIRMED');
  const selected = await profiles.getRoleModel('main');
  confirmRole(selected);
  check(selected.agentId === binding.agentId, 'ROLE_SELECTION_CONFLICT');
  const tools = TEAM_TOOL_NAMES;
  confirmRoleTools(await profiles.getRoleToolStatus('main', { additionalAppTools: [...appTools] }), binding.agentId);
  confirmToolCatalog(await sdk.tools.list({ scope: 'own' }));
  const selection = await sdk.sessions.setActiveTools({ sessionId: binding.sessionId, toolNames: [...tools] });
  confirmTools(selection, binding.sessionId, tools);
  return ensureProjectMainGoalTools(sdk, { profiles,
    binding: { ...binding, toolSelection: selectionInfo(selection, tools) } });
}
