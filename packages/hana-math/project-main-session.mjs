import path from 'node:path';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { researchAppToolNames } from './research-bindings.mjs';
import { NATIVE_RESEARCH_TOOLS } from './native-literature.mjs';
import { NATIVE_EXPLORATION_TOOLS, MODERN_EXPLORATION_TOOLS, hasNativeExplorationTools, resolveNativeExplorer } from './native-exploration.mjs';
import { isPreparedToolSelectionError, recoverFreshToolSelection, UNSAFE_TOOLS } from './prepared-tool-selection.mjs';
import { enqueueSessionTitleUpdate } from './session-naming.mjs';

const APP = 'hana-math';
const LEGACY_TASK_TOOLS = Object.freeze(['wait_for_tasks']);
const MODERN_TASK_TOOLS = Object.freeze(['task']);
const CORE_REQUIRED_BUILTINS = Object.freeze([...NATIVE_RESEARCH_TOOLS, 'current_status', 'loop_control']);
const RETIRED_BUILTIN_TOOLS = Object.freeze([...NATIVE_EXPLORATION_TOOLS, ...LEGACY_TASK_TOOLS]);
const BASE_BUILTIN_TOOLS = Object.freeze([...NATIVE_RESEARCH_TOOLS, ...LEGACY_TASK_TOOLS, 'current_status', 'loop_control']);
const BUILTIN_TOOLS = Object.freeze([...NATIVE_RESEARCH_TOOLS, ...NATIVE_EXPLORATION_TOOLS, ...LEGACY_TASK_TOOLS, 'current_status', 'loop_control']);
const MODERN_BASE_BUILTIN_TOOLS = Object.freeze([...NATIVE_RESEARCH_TOOLS, ...MODERN_TASK_TOOLS, 'current_status', 'loop_control']);
const MODERN_BUILTIN_TOOLS = Object.freeze([...NATIVE_RESEARCH_TOOLS, ...MODERN_EXPLORATION_TOOLS, ...MODERN_TASK_TOOLS, 'current_status', 'loop_control']);
const APP_TOOLS = Object.freeze([...researchAppToolNames('main'), 'math_project_main']);
// Tool declarations are global to an App. Select the narrow declarations
// explicitly so legacy schemas and Host-global agents never reach this Main.
export const TEAM_ALIASES = Object.freeze({
  math_project_main: 'math_team_main', math_goal_main: 'math_team_goal',
  math_subgoal: 'math_team_subgoal', math_explore: 'math_team_explore',
});
function teamSelection(aliases) {
  const additional = Object.values(aliases);
  const app = [...researchAppToolNames('main', { assign: false }), 'math_project_main', 'math_goal_main']
    .map(name => aliases[name] ?? name);
  return { additional, app, tools: Object.freeze([...NATIVE_RESEARCH_TOOLS, ...app]) };
}
const parentTools = teamSelection(TEAM_ALIASES);
const childTools = teamSelection({ ...TEAM_ALIASES, math_subgoal: 'math_child_subgoal' });
const selectionFor = binding => binding.child ? childTools : parentTools;
const isTeamSelection = names => sameTools(names, parentTools.tools) || sameTools(names, childTools.tools);
export const TEAM_TOOL_NAMES = parentTools.tools;
const LEGACY_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'fact_search', 'fact_revoke', 'search_arxiv_theorems', 'math_assign', 'math_project']);
const PHASE1_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_revoke', 'search_arxiv_theorems', 'math_assign', 'math_project']);
const PHASE2_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'search_arxiv_theorems', 'math_assign', 'math_project']);
const PHASE3_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'search_arxiv_theorems', 'math_assign', 'math_project']);
const PHASE4_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'search_arxiv_theorems', 'math_assign', 'math_project']);
const PHASE5_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'math_explore', 'search_arxiv_theorems', 'math_assign', 'math_project']);
const PHASE6_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'math_explore', 'search_arxiv_theorems', 'math_assign', 'math_project_main']);
const PHASE7_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'math_explore', 'search_arxiv_theorems', 'math_assign', 'math_project_main', 'math_proof_refinement']);
const PHASE8_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'math_explore', 'search_arxiv_theorems', 'math_assign', 'math_project_main', 'math_proof_refinement', 'submit_refinement_review']);
const PHASE9_APP_TOOLS = Object.freeze(['gm_add', 'gm_search', 'gm_recent', 'gm_get', 'fact_search', 'fact_get', 'fact_revoke', 'fact_prune', 'fact_unprune', 'fact_graph_map', 'graph_neighbors', 'math_subgoal', 'math_reference_read', 'math_explore', 'search_arxiv_theorems', 'math_assign', 'math_project_main']);
const BASE_TOOL_NAMES = Object.freeze([...BASE_BUILTIN_TOOLS, ...APP_TOOLS]);
const TOOL_NAMES = Object.freeze([...BUILTIN_TOOLS, ...APP_TOOLS]);
const MODERN_BASE_TOOL_NAMES = Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...APP_TOOLS]);
const MODERN_TOOL_NAMES = Object.freeze([...MODERN_BUILTIN_TOOLS, ...APP_TOOLS]);
const GOAL_APP_TOOLS = Object.freeze([...APP_TOOLS, 'math_goal_main']);
const BASE_GOAL_TOOL_NAMES = Object.freeze([...BASE_TOOL_NAMES, 'math_goal_main']);
const GOAL_TOOL_NAMES = Object.freeze([...TOOL_NAMES, 'math_goal_main']);
const MODERN_BASE_GOAL_TOOL_NAMES = Object.freeze([...MODERN_BASE_TOOL_NAMES, 'math_goal_main']);
const MODERN_GOAL_TOOL_NAMES = Object.freeze([...MODERN_TOOL_NAMES, 'math_goal_main']);
const LEGACY_BASE_GOAL_TOOL_SETS = Object.freeze([
  Object.freeze([...BASE_BUILTIN_TOOLS, ...LEGACY_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE1_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE2_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE3_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE4_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE3_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE4_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE5_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE5_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE6_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE6_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE7_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE7_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE8_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE8_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BASE_BUILTIN_TOOLS, ...PHASE9_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BASE_BUILTIN_TOOLS, ...PHASE9_APP_TOOLS, 'math_goal_main']),
]);
const LEGACY_GOAL_TOOL_SETS = Object.freeze([
  Object.freeze([...BUILTIN_TOOLS, ...LEGACY_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE1_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE2_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE3_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE4_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE3_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE4_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE5_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE5_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE6_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE6_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE7_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE7_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE8_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE8_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...BUILTIN_TOOLS, ...PHASE9_APP_TOOLS, 'math_goal_main']),
  Object.freeze([...MODERN_BUILTIN_TOOLS, ...PHASE9_APP_TOOLS, 'math_goal_main']),
]);
// Host-resolved names only, scoped to this SDK and exact saved binding. Retaining
// the returned selection on binding.toolSelection also preserves this evidence
// across helper/process recreation. This cache grants no authority or readiness.
const goalSelections = new WeakMap();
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
function selectionInfo(value, requested = TOOL_NAMES, explorationErrorCode = null) {
  if (!object(value)) return null;
  const explorationAvailable = hasNativeExplorationTools(requested);
  return { sessionId: text(value.sessionId) ? value.sessionId : null, requested: [...requested],
    resolved: Array.isArray(value.toolNames) && value.toolNames.every((name) => text(name, 256)) ? [...value.toolNames] : null,
    effective: ['current', 'next-turn'].includes(value.effective) ? value.effective : null,
    pendingToolNames: value.pendingToolNames === null ? null
      : Array.isArray(value.pendingToolNames) && value.pendingToolNames.every((name) => text(name, 256)) ? [...value.pendingToolNames] : undefined,
    exploration: { state: explorationAvailable ? 'available' : 'unavailable', errorCode: explorationAvailable ? null : explorationErrorCode } };
}
function toolNames(value) { return Array.isArray(value) && value.every((name) => text(name, 256)) && new Set(value).size === value.length; }
function sameTools(left, right) { return toolNames(left) && toolNames(right) && left.length === right.length && left.every((name) => right.includes(name)); }
function normalizeBuiltinToolName(name) {
  if (NATIVE_EXPLORATION_TOOLS.includes(name)) return MODERN_EXPLORATION_TOOLS[0];
  if (LEGACY_TASK_TOOLS.includes(name)) return MODERN_TASK_TOOLS[0];
  return name;
}
function equivalentTools(left, right) {
  if (sameTools(left, right)) return true;
  if (!toolNames(left) || !toolNames(right)) return false;
  const a = new Set(left.map(normalizeBuiltinToolName)), b = new Set(right.map(normalizeBuiltinToolName));
  return a.size === b.size && [...a].every((name) => b.has(name));
}
function confirmTarget(names, requested) {
  if (isTeamSelection(requested)) {
    const forbidden = new Set([...BUILTIN_TOOLS, ...MODERN_BUILTIN_TOOLS, ...Object.keys(TEAM_ALIASES),
      requested.includes('math_child_subgoal') ? 'math_team_subgoal' : 'math_child_subgoal',
      'math_assign', 'math_project', 'math_goal'].filter(name => !NATIVE_RESEARCH_TOOLS.includes(name)));
    check(toolNames(names) && names.length === requested.length && NATIVE_RESEARCH_TOOLS.every(name => names.includes(name))
      && names.every(name => !UNSAFE_TOOLS.has(name.toLowerCase()) && !forbidden.has(name.toLowerCase())), 'TOOL_SELECTION_UNCONFIRMED');
    return;
  }
  const needsExploration = hasNativeExplorationTools(requested);
  const hasTaskTool = Array.isArray(names) && (MODERN_TASK_TOOLS.every((name) => names.includes(name))
    || LEGACY_TASK_TOOLS.every((name) => names.includes(name)));
  const hasExplorationTool = !needsExploration || hasNativeExplorationTools(names);
  const minBuiltins = CORE_REQUIRED_BUILTINS.length + 1
    + (needsExploration ? (MODERN_EXPLORATION_TOOLS.every((name) => names.includes(name)) ? MODERN_EXPLORATION_TOOLS.length : NATIVE_EXPLORATION_TOOLS.length) : 0);
  // Verify required builtins (supporting both Hana <=1.6.31 subagent*/wait_for_tasks and >=1.6.40 agent/task) are present
  // and no unsafe tool is enabled; tolerate Host adding new safe tools across upgrades.
  check(toolNames(names) && names.length >= minBuiltins
    && CORE_REQUIRED_BUILTINS.every((name) => names.includes(name))
    && hasTaskTool && hasExplorationTool
    && names.every((name) => !UNSAFE_TOOLS.has(name.toLowerCase())), 'TOOL_SELECTION_UNCONFIRMED');
}
const MIN_LEGACY_GOAL_APP_TOOLS = LEGACY_APP_TOOLS.length + 1;
export function hasLiveGoalTools(selection, previousSelection = null) {
  try {
    if (!object(selection) || selection.effective !== 'next-turn' || !toolNames(selection.resolved) || !toolNames(selection.pendingToolNames)) return false;
    const prevReq = Array.isArray(previousSelection?.requested) ? previousSelection.requested : null;
    if (!prevReq || !prevReq.includes('math_goal_main')) return false;
    confirmTarget(selection.resolved, BASE_GOAL_TOOL_NAMES);
    const minBuiltins = CORE_REQUIRED_BUILTINS.length + 1;
    return selection.resolved.length >= minBuiltins + MIN_LEGACY_GOAL_APP_TOOLS;
  } catch {
    return false;
  }
}
function parseUnavailableToolSelection(error) {
  if (error?.code !== 'APP_HOST_ERROR' || error.operation !== 'session:set-active-tools' || typeof error.message !== 'string') return null;
  // These exact Host preflight errors precede persistence. All other failures
  // retain their uncertainty; a rejected receipt never enters this branch.
  if (error.message === 'session tool selection names tools that are not configured for this session') return { kind: 'count' };
  const listed = /^(?:session tool selection contains unavailable tool names|setSessionActiveTools: requested tools are unavailable for this session): ([a-z_]+(?:, [a-z_]+){0,7})$/.exec(error.message);
  return listed ? { kind: 'names', names: listed[1].split(', ') } : null;
}
async function applyToolSelectionWithCompatibility({ sessionId, initialRequested, includeGoalTools, setActiveTools, onAttempt }) {
  const legacyFull = includeGoalTools ? GOAL_TOOL_NAMES : TOOL_NAMES;
  const legacyBase = includeGoalTools ? BASE_GOAL_TOOL_NAMES : BASE_TOOL_NAMES;
  const modernFull = includeGoalTools ? MODERN_GOAL_TOOL_NAMES : MODERN_TOOL_NAMES;
  const modernBase = includeGoalTools ? MODERN_BASE_GOAL_TOOL_NAMES : MODERN_BASE_TOOL_NAMES;
  let activeRequested = initialRequested;
  let explorationErrorCode = null;
  const attempt = async (nextRequested, nextExplorationErrorCode = explorationErrorCode) => {
    activeRequested = nextRequested;
    explorationErrorCode = nextExplorationErrorCode;
    onAttempt?.({ requested: activeRequested, explorationErrorCode });
    return await setActiveTools({ sessionId, toolNames: [...activeRequested] });
  };
  try {
    return { selection: await attempt(activeRequested), requested: activeRequested, explorationErrorCode };
  } catch (error) {
    if (isTeamSelection(initialRequested)) throw error;
    const parsed = parseUnavailableToolSelection(error);
    if (!parsed) throw error;
    if (parsed.kind === 'names') {
      if (sameTools(activeRequested, legacyFull)
        && parsed.names.every((name) => RETIRED_BUILTIN_TOOLS.includes(name))
        && parsed.names.some((name) => LEGACY_TASK_TOOLS.includes(name))) {
        try {
          return { selection: await attempt(modernFull, null), requested: activeRequested, explorationErrorCode };
        } catch (modernError) {
          const modernParsed = parseUnavailableToolSelection(modernError);
          if (!modernParsed || (modernParsed.kind === 'names' && !modernParsed.names.every((name) => MODERN_EXPLORATION_TOOLS.includes(name)))) throw modernError;
          return { selection: await attempt(modernBase, codeOf(modernError)), requested: activeRequested, explorationErrorCode };
        }
      }
      if (sameTools(activeRequested, legacyFull) && parsed.names.every((name) => MODERN_EXPLORATION_TOOLS.includes(name))) {
        return { selection: await attempt(modernBase, codeOf(error)), requested: activeRequested, explorationErrorCode };
      }
      if (sameTools(activeRequested, legacyFull) && parsed.names.every((name) => NATIVE_EXPLORATION_TOOLS.includes(name))) {
        try {
          return { selection: await attempt(legacyBase, codeOf(error)), requested: activeRequested, explorationErrorCode };
        } catch (baseError) {
          const baseParsed = parseUnavailableToolSelection(baseError);
          if (baseParsed?.kind === 'names' && baseParsed.names.every((name) => LEGACY_TASK_TOOLS.includes(name))) {
            return { selection: await attempt(modernBase, explorationErrorCode), requested: activeRequested, explorationErrorCode };
          }
          throw baseError;
        }
      }
      if (sameTools(activeRequested, legacyBase) && parsed.names.every((name) => LEGACY_TASK_TOOLS.includes(name))) {
        return { selection: await attempt(modernBase, explorationErrorCode), requested: activeRequested, explorationErrorCode };
      }
      if (sameTools(activeRequested, modernFull) && parsed.names.every((name) => MODERN_EXPLORATION_TOOLS.includes(name))) {
        return { selection: await attempt(modernBase, codeOf(error)), requested: activeRequested, explorationErrorCode };
      }
      throw error;
    }
    if (sameTools(activeRequested, legacyFull)) {
      return { selection: await attempt(legacyBase, codeOf(error)), requested: activeRequested, explorationErrorCode };
    }
    if (sameTools(activeRequested, modernFull)) {
      return { selection: await attempt(modernBase, codeOf(error)), requested: activeRequested, explorationErrorCode };
    }
    throw error;
  }
}
// Diagnostic only: never use this projection to decide whether to retry.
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
    && toolNames(value.toolNames) && (value.pendingToolNames === null || toolNames(value.pendingToolNames)), 'TOOL_SELECTION_UNCONFIRMED');
}
function selectedTarget(value) { return value.pendingToolNames === null ? value.toolNames : value.pendingToolNames; }
function confirmTools(value, sessionId, requested = TOOL_NAMES) {
  confirmSelection(value, sessionId);
  check(value.effective === 'current' && value.pendingToolNames === null, 'TOOL_SELECTION_UNCONFIRMED');
  confirmTarget(value.toolNames, requested);
}
function confirmRole(selected) {
  check(ok(selected) && selected.role === 'main' && selected.source === 'saved-role'
    && ['active', 'recovered'].includes(selected.instanceState) && text(selected.agentId, 128) && model(selected.model), 'ROLE_SELECTION_INVALID');
}
function confirmRoleTools(status, agentId, appTools) {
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
function confirmToolCatalog(tools, appTools) {
  // Registration is not session availability; the Host still gates setActiveTools.
  check(Array.isArray(tools) && appTools.every((name) => {
    const matches = tools.filter((tool) => tool?.name === name);
    return matches.length === 1 && matches[0].source?.kind === 'app' && matches[0].source.appId === APP
      && matches[0].availability?.registered === true && matches[0].availability.modelExposureAllowed !== false;
  }), 'TOOL_NOT_AVAILABLE');
}
async function confirmIdentity(sdk, state, { verifySavedModel = true } = {}) {
  let info;
  try { info = await readResearchSessionInfo(sdk, { sessionId: state.sessionId }, { namespace: 'home' }); }
  catch (error) {
    if (error?.code === 'SESSION_INFO_INVALID') state.modelProjection = projectionInfo(error.modelProjection);
    throw error;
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
  const configured = model({ id, provider });
  check(configured, 'SESSION_MODEL_READBACK_INVALID');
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

async function hasIdleMainContext(sdk, sessionId, savedModel) {
  try {
    const context = await sdk.sessions.context({ sessionId });
    if (!object(context) || context.sessionId !== sessionId) return false;
    const configured = context.model;
    return object(configured) && configured.id === savedModel.id && configured.provider === savedModel.provider
      && context.isStreaming === false && context.isCompacting === false && context.pendingMessageCount === 0;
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
  check(object(input) && Object.keys(input).every((key) => ['profiles', 'cwd', 'kind', 'onState', 'includeGoalTools', 'title', 'privatePool', 'child'].includes(key)), 'INVALID_INPUT');
  const { profiles, cwd, onState, includeGoalTools = false } = input, kind = input.kind ?? null;
  const sessionTitle = input.title === undefined ? null : input.title;
  check(sessionTitle === null || (text(sessionTitle, 128) && sessionTitle.trim().length > 0), 'INVALID_INPUT');
  check(typeof includeGoalTools === 'boolean', 'INVALID_INPUT');
  const { privatePool = false, child = false } = input;
  const team = selectionFor(input);
  check(typeof privatePool === 'boolean' && (!privatePool || includeGoalTools), 'INVALID_INPUT');
  const requested = privatePool ? team.tools : includeGoalTools ? GOAL_TOOL_NAMES : TOOL_NAMES;
  const appTools = privatePool ? team.app : includeGoalTools ? GOAL_APP_TOOLS : APP_TOOLS;
  check(typeof profiles?.getRoleModel === 'function' && typeof profiles?.getRoleToolStatus === 'function', 'ROLE_PROFILE_UNAVAILABLE');
  check(text(cwd) && path.isAbsolute(cwd) && path.normalize(cwd) === cwd, 'INVALID_CWD');
  check(kind === null || (text(kind, 128) && /^[A-Za-z0-9_.:-]+$/.test(kind)), 'INVALID_KIND');
  check(typeof onState === 'function', 'INVALID_CALLBACK');
  const state = { ...(privatePool && { privatePool }), ...(child && { child }), state: 'pending', phase: 'saved-role', role: 'main', selection: null, agentId: null, model: null, cwd, kind,
    sessionId: null, sessionPath: null, namespace: null, visibility: null, ownerPluginId: null, lifecycle: null,
    createState: 'not-attempted', creation: null, sessionModel: null, modelProjection: null, modelReadback: null,
    identityConfirmed: false, toolSelection: null, explorer: null,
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
    const status = await profiles.getRoleToolStatus('main', { additionalAppTools: privatePool ? [...team.additional] : includeGoalTools ? ['math_project_main', 'math_goal_main'] : ['math_project_main'] });
    confirmRoleTools(status, state.agentId, appTools);
    state.phase = 'model-catalog';
    const matchedModelRow = confirmModelCatalog(await sdk.models.listAvailable(), state.model);
    const effectiveThinkingLevel = resolveSavedThinkingLevel(selected, matchedModelRow);
    if (effectiveThinkingLevel) state.thinkingLevel = effectiveThinkingLevel;
    state.phase = 'tool-catalog';
    confirmToolCatalog(await sdk.tools.list({ scope: 'own' }), appTools);
    await profiles.syncRolePrompts?.().catch(() => null);
    state.explorer = privatePool ? null : await resolveNativeExplorer(profiles, state.agentId);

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
    const info = await confirmIdentity(sdk, state);
    state.phase = 'model-readback';
    state.modelReadback = { source: 'sessions.context', state: 'pending', sessionId: null, model: null, configurationConfirmed: false, error: null };
    await persist(); // Preserve optional disk diagnostics before the independent readback.
    await confirmModelContext(sdk, state);
    state.identityConfirmed = true; state.lifecycle = info.lifecycle; state.createState = 'confirmed';
    state.phase = 'tool-selection';
    let activeRequested = requested, explorationErrorCode = null, selection;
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
    async function setInitialTools() {
      const applied = await applyToolSelectionWithCompatibility({
        sessionId,
        initialRequested: activeRequested,
        includeGoalTools,
        setActiveTools,
        onAttempt(next) {
          activeRequested = next.requested;
          explorationErrorCode = next.explorationErrorCode;
        },
      });
      activeRequested = applied.requested;
      explorationErrorCode = applied.explorationErrorCode;
      return applied.selection;
    }
    try {
      selection = await setInitialTools().catch(async error => {
        if (!isPreparedToolSelectionError(error) || activeRequested.length === 0 || !await hasIdleMainContext(sdk, sessionId, state.model)) throw error;
        return recoverFreshToolSelection(error, { sessionId, toolNames: activeRequested }, { setActiveTools, getToolSelection });
      });
    } catch (error) {
      state.toolSelectionFailure = toolSelectionFailure(operation, error, attempted);
      throw error;
    }
    state.toolSelection = selectionInfo(selection, activeRequested, explorationErrorCode);
    confirmTools(selection, state.sessionId, activeRequested);
    // App model-facing names are host-resolved and opaque. Do not fabricate them
    // from local names; confirm the exact accepted set through the public read API.
    let current;
    try { current = await getToolSelection({ sessionId }); }
    catch (error) {
      state.toolSelectionFailure = toolSelectionFailure('get', error);
      throw error;
    }
    confirmTools(current, state.sessionId, activeRequested);
    check(sameTools(current.toolNames, selection.toolNames), 'TOOL_SELECTION_UNCONFIRMED');
    state.toolSelection = selectionInfo(current, activeRequested, explorationErrorCode);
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

// Restart observation only: never repairs selection, resolves Explorer or creates
// resources. A current Host receipt must match the saved opaque resolution.
export async function readProjectMainRecoveryReadiness(sdk, { profiles, binding, allowBusyMain = false } = {}) {
  check(object(binding) && binding.identityConfirmed === true && binding.namespace === 'home'
    && binding.visibility === 'public' && binding.ownerPluginId === APP
    && ['sessionId', 'sessionPath', 'agentId', 'cwd'].every(key => text(binding[key]))
    && (binding.kind === null || text(binding.kind, 128)) && model(binding.model), 'SESSION_BINDING_MISMATCH');
  const state = Object.fromEntries(['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].map(key => [key, binding[key]]));
  state.model = model(binding.model); state.sessionModel = Object.hasOwn(binding, 'sessionModel') ? model(binding.sessionModel) : model(binding.model);
  check(state.sessionModel, 'SESSION_MODEL_READBACK_INVALID');
  const saved = binding.toolSelection;
  check(object(saved) && (binding.privatePool ? sameTools(saved.requested, selectionFor(binding).tools) : sameTools(saved.requested, GOAL_TOOL_NAMES)
    || sameTools(saved.requested, MODERN_GOAL_TOOL_NAMES)
    || LEGACY_GOAL_TOOL_SETS.some(legacy => sameTools(saved.requested, legacy))
    || saved.exploration?.state === 'unavailable' && saved.exploration.errorCode === 'APP_HOST_ERROR'
      && (sameTools(saved.requested, BASE_GOAL_TOOL_NAMES)
        || sameTools(saved.requested, MODERN_BASE_GOAL_TOOL_NAMES)
        || LEGACY_BASE_GOAL_TOOL_SETS.some(legacy => sameTools(saved.requested, legacy)))), 'TOOL_SELECTION_UNCONFIRMED');
  const requested = [...saved.requested], target = Array.isArray(saved.resolved) ? [...saved.resolved] : null;
  const savedDeferredUpgrade = hasLiveGoalTools(saved, saved);
  if (savedDeferredUpgrade) {
    confirmSelection({ sessionId: saved.sessionId, toolNames: target, effective: saved.effective, pendingToolNames: saved.pendingToolNames }, state.sessionId);
    confirmTarget(saved.pendingToolNames, requested);
  } else {
    confirmTools({ sessionId: saved.sessionId, toolNames: target, effective: saved.effective, pendingToolNames: saved.pendingToolNames }, state.sessionId, requested);
  }
  const selected = await profiles.getRoleModel('main'); confirmRole(selected);
  check(selected.agentId === state.agentId, 'ROLE_SELECTION_CONFLICT');
  // Do not block historical projects just because the user changed the global default or switched this Main session's model.
  const appTools = binding.privatePool ? selectionFor(binding).app : GOAL_APP_TOOLS;
  confirmRoleTools(await profiles.getRoleToolStatus('main', {
    additionalAppTools: binding.privatePool ? [...selectionFor(binding).additional] : ['math_project_main', 'math_goal_main'],
  }), state.agentId, appTools);
  const catalog = await sdk.models.listAvailable();
  confirmToolCatalog(await sdk.tools.list({ scope: 'own' }), appTools);
  await profiles.syncRolePrompts?.().catch(() => null);
  await confirmIdentity(sdk, state, { verifySavedModel: false });
  const current = await sdk.sessions.getToolSelection({ sessionId: state.sessionId });
  if (savedDeferredUpgrade && current?.effective === 'next-turn' && current?.pendingToolNames !== null) {
    confirmSelection(current, state.sessionId);
    confirmTarget(current.toolNames, BASE_GOAL_TOOL_NAMES);
    confirmTarget(current.pendingToolNames, requested);
    check(equivalentTools(current.pendingToolNames, saved.pendingToolNames), 'TOOL_SELECTION_UNCONFIRMED');
  } else {
    confirmTools(current, state.sessionId, requested);
    check(equivalentTools(current.toolNames, savedDeferredUpgrade ? saved.pendingToolNames : target), 'TOOL_SELECTION_UNCONFIRMED');
  }
  const { context, model: configured } = await readLiveMainContext(sdk, state);
  confirmModelCatalog(catalog, configured);
  check((allowBusyMain || (context.isStreaming === false && context.pendingMessageCount === 0))
    && (binding.privatePool && allowBusyMain ? context.isCompacting !== true : context.isCompacting === false), 'MAIN_CONTROL_MAIN_NOT_IDLE');
  return binding.privatePool ? { ready: true, model: copy(configured) } : { ready: true };
}

/** Trusted backend only, after caller authorization. binding is the existing
 * identity-confirmed main snapshot; never create/clone/abort or repair it here.
 * A current receipt confirms configuration, not per-call tool authority. Pending
 * is a successful deferred selection, NOT permission to activate a Goal. There
 * are no polling loops, idle observers or turns; a later explicit call reads again.
 * Persist result.selection as binding.toolSelection to retain Host-resolved names
 * across restarts. Without that evidence, matching opaque names cannot be guessed.
 */
export async function ensureProjectMainGoalTools(sdk, input) {
  check(object(input) && Object.keys(input).every((key) => ['profiles', 'binding'].includes(key)), 'INVALID_INPUT');
  const { profiles, binding } = input;
  check(typeof profiles?.getRoleModel === 'function' && typeof profiles?.getRoleToolStatus === 'function', 'ROLE_PROFILE_UNAVAILABLE');
  check(object(binding) && binding.identityConfirmed === true && binding.namespace === 'home'
    && binding.visibility === 'public' && binding.ownerPluginId === APP
    && ['sessionId', 'sessionPath', 'agentId', 'cwd'].every((key) => text(binding[key]))
    && path.isAbsolute(binding.cwd) && path.normalize(binding.cwd) === binding.cwd
    && (binding.kind === null || text(binding.kind, 128)) && model(binding.model), 'SESSION_BINDING_MISMATCH');
  if (binding.privatePool) {
    const snapshot = copy(binding);
    const current = await readProjectMainRecoveryReadiness(sdk, { profiles, binding: snapshot, allowBusyMain: true });
    return { state: 'ready', selection: snapshot.toolSelection, explorer: null, model: current.model };
  }
  // Snapshot only known configuration; callers may mutate their record during awaits.
  const state = Object.fromEntries(['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].map((key) => [key, binding[key]]));
  state.model = model(binding.model); state.sessionModel = Object.hasOwn(binding, 'sessionModel') ? model(binding.sessionModel) : model(binding.model);
  check(state.sessionModel, 'SESSION_MODEL_READBACK_INVALID');
  let savedTarget = null, savedRequested = null, savedExplorationError = null;
  const saved = binding.toolSelection;
  const savedExplorationUnavailable = object(saved?.exploration) && saved.exploration.state === 'unavailable'
    && saved.exploration.errorCode === 'APP_HOST_ERROR';
  if (object(saved) && (sameTools(saved.requested, GOAL_TOOL_NAMES)
    || sameTools(saved.requested, MODERN_GOAL_TOOL_NAMES)
    || savedExplorationUnavailable && (sameTools(saved.requested, BASE_GOAL_TOOL_NAMES) || sameTools(saved.requested, MODERN_BASE_GOAL_TOOL_NAMES)))) {
    const receipt = { sessionId: saved.sessionId, toolNames: saved.resolved, pendingToolNames: saved.pendingToolNames, effective: saved.effective };
    savedRequested = [...saved.requested];
    confirmSelection(receipt, state.sessionId); confirmTarget(selectedTarget(receipt), savedRequested);
    if (savedExplorationUnavailable) savedExplorationError = saved.exploration.errorCode;
    savedTarget = [...selectedTarget(receipt)];
  }
  try {
    const selected = await profiles.getRoleModel('main'); confirmRole(selected);
    check(selected.agentId === state.agentId, 'ROLE_SELECTION_CONFLICT');
    // Respect user model switches on the live Main session; verify the live model is available instead of rejecting stale creation snapshots.
    confirmRoleTools(await profiles.getRoleToolStatus('main', { additionalAppTools: ['math_project_main', 'math_goal_main'] }), state.agentId, GOAL_APP_TOOLS);
    const catalog = await sdk.models.listAvailable();
    confirmToolCatalog(await sdk.tools.list({ scope: 'own' }), GOAL_APP_TOOLS);
    await profiles.syncRolePrompts?.().catch(() => null);
    await confirmIdentity(sdk, state, { verifySavedModel: false });
    const { model: configured } = await readLiveMainContext(sdk, state);
    confirmModelCatalog(catalog, configured);
    state.model = configured; state.sessionModel = configured;

    let selections = goalSelections.get(sdk);
    if (!selections) { selections = new Map(); goalSelections.set(sdk, selections); }
    const key = JSON.stringify([state.sessionId, state.sessionPath, state.agentId, state.cwd, state.kind, state.model]);
    const cached = selections.get(key);
    let requested = cached?.requested || savedRequested || GOAL_TOOL_NAMES;
    let explorationErrorCode = cached?.explorationErrorCode ?? savedExplorationError;
    let target = cached?.target || savedTarget;
    let current = await sdk.sessions.getToolSelection({ sessionId: state.sessionId });
    confirmSelection(current, state.sessionId);
    if (!target || !equivalentTools(selectedTarget(current), target)) {
      const applied = await applyToolSelectionWithCompatibility({
        sessionId: state.sessionId,
        initialRequested: requested,
        includeGoalTools: true,
        setActiveTools: (input) => sdk.sessions.setActiveTools(input),
      });
      const accepted = applied.selection;
      requested = applied.requested;
      if (applied.explorationErrorCode !== null || hasNativeExplorationTools(requested)) {
        explorationErrorCode = applied.explorationErrorCode;
      }
      confirmSelection(accepted, state.sessionId); confirmTarget(selectedTarget(accepted), requested);
      target = [...selectedTarget(accepted)];
      // Remember an accepted resolution even if independent readback fails. A
      // subsequent explicit call reads first; it does not repeat set as a query.
      selections.set(key, { target, requested: [...requested], explorationErrorCode });
      current = await sdk.sessions.getToolSelection({ sessionId: state.sessionId });
      confirmSelection(current, state.sessionId);
    }
    check(equivalentTools(selectedTarget(current), target), 'TOOL_SELECTION_UNCONFIRMED');
    confirmTarget(selectedTarget(current), requested);
    selections.set(key, { target: [...target], requested: [...requested], explorationErrorCode });
    return { state: current.effective === 'current' && current.pendingToolNames === null ? 'ready' : 'pending',
      selection: selectionInfo(current, requested, explorationErrorCode), explorer: await resolveNativeExplorer(profiles, state.agentId),
      model: copy(configured) };
  } catch (error) { throw failure(codeOf(error)); }
}

// Only restoreSetupTools supplies this scoped port. It guards and claims
// the single recovery attempt on Host mutation, after proving no kickoff.
export async function restoreTeamSelection(sdk, { profiles, binding }) {
  check(binding?.privatePool && binding.state === 'unconfirmed' && binding.identityConfirmed, 'PROJECT_MAIN_UNCONFIRMED');
  const selected = await profiles.getRoleModel('main');
  confirmRole(selected);
  check(selected.agentId === binding.agentId, 'ROLE_SELECTION_CONFLICT');
  const { additional, app, tools } = selectionFor(binding);
  confirmRoleTools(await profiles.getRoleToolStatus('main', { additionalAppTools: [...additional] }),
    binding.agentId, app);
  confirmToolCatalog(await sdk.tools.list({ scope: 'own' }), app);
  const selection = await sdk.sessions.setActiveTools({ sessionId: binding.sessionId, toolNames: [...tools] });
  confirmTools(selection, binding.sessionId, tools);
  return ensureProjectMainGoalTools(sdk, { profiles,
    binding: { ...binding, toolSelection: selectionInfo(selection, tools) } });
}
