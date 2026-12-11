// Creates and manages the home-visible (home / public) paper-editor session.
// Natively compatible with both Hana 1.6.31 (wait_for_tasks) and Hana 1.6.40+ (task).
import { readResearchSessionInfo } from '../research-session-info.mjs';
import { recoverFreshToolSelection, isPreparedToolSelectionError } from '../prepared-tool-selection.mjs';
import { enqueueSessionTitleUpdate, formatPaperEditorTitle } from '../session-naming.mjs';
import { PAPER_ROLE_APP_TOOLS } from './paper-roles.mjs';

const APP = 'hana-math';
const EDITOR_ROLE = 'paper-editor';
const MODERN_EDITOR_BUILTINS = Object.freeze(['read', 'current_status', 'task']);
const LEGACY_EDITOR_BUILTINS = Object.freeze(['read', 'current_status', 'wait_for_tasks']);
const MINIMAL_EDITOR_BUILTINS = Object.freeze(['read', 'current_status']);
const UNSAFE_TOOLS = new Set(['write', 'edit', 'exec', 'exec_command', 'bash', 'shell', 'python', 'codemode', 'terminal', 'run_command', 'tool_call']);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value, max = 4096) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

function parseUnavailableToolsError(error) {
  if (error?.code !== 'APP_HOST_ERROR' || error.operation !== 'session:set-active-tools' || typeof error.message !== 'string') {
    return null;
  }
  const m = /^(?:session tool selection contains unavailable tool names|setSessionActiveTools: requested tools are unavailable for this session): ([a-z_]+(?:, [a-z_]+){0,15})$/.exec(error.message);
  if (m) return { kind: 'names', names: m[1].split(', ') };
  if (error.message.includes('not configured for this session')) return { kind: 'generic' };
  return null;
}

/**
 * Ensure an App-owned Paper Studio role instance is configured with `tool_call_mode: 'full'`
 * so Hana Host exposes App business tools (`paper_*`, `search_arxiv_theorems`) directly in
 * `sdk.sessions.setActiveTools`. Newly created private role instances default to `'standard'`.
 */
export async function ensurePaperRoleFullToolMode(profiles, roleId, agentId = null) {
  if (!profiles || typeof profiles.getRoleToolStatus !== 'function') {
    return { checked: false, mode: null, switched: false };
  }
  const status = await profiles.getRoleToolStatus(roleId);
  check(status && typeof status === 'object', 'PAPER_ROLE_TOOL_STATUS_UNAVAILABLE',
    `Unable to inspect tool mode for ${roleId}`);
  check(status.appEnabled !== false, 'PAPER_ROLE_APP_DISABLED',
    `Hana Math tools are disabled for role ${roleId}; enable Hana Math in agent settings.`);
  if (Array.isArray(status.disabledTools) && status.disabledTools.length > 0) {
    throw fail('PAPER_ROLE_TOOLS_DISABLED',
      `Required tools disabled for ${roleId}: ${status.disabledTools.join(', ')}`);
  }
  if (status.resolvedMode === 'full') {
    return { checked: true, mode: 'full', switched: false };
  }
  check(typeof profiles.setRoleToolMode === 'function', 'ROLE_TOOLS_REQUIRE_FULL',
    `Role ${roleId} is in "${status.resolvedMode}" tool mode and requires "full" mode for Paper Studio tools.`);
  const targetAgentId = cleanText(agentId, 128) ? agentId : status.agentId;
  check(cleanText(targetAgentId, 128), 'PAPER_ROLE_AGENT_REQUIRED',
    `Missing agentId while switching ${roleId} to full tool mode.`);
  await profiles.setRoleToolMode(roleId, targetAgentId, 'full');
  const after = await profiles.getRoleToolStatus(roleId);
  check(after?.resolvedMode === 'full', 'ROLE_TOOLS_REQUIRE_FULL',
    `Failed to confirm "full" tool mode for ${roleId} (current: ${after?.resolvedMode ?? 'unknown'}).`);
  return { checked: true, mode: 'full', switched: true };
}

async function applyEditorToolSelection(sdk, sessionId) {
  const appTools = [...PAPER_ROLE_APP_TOOLS[EDITOR_ROLE]];
  const candidates = [
    [...MODERN_EDITOR_BUILTINS, ...appTools],
    [...LEGACY_EDITOR_BUILTINS, ...appTools],
    [...MINIMAL_EDITOR_BUILTINS, ...appTools],
  ];

  const setActiveTools = input => sdk.sessions.setActiveTools(input);
  const getToolSelection = input => sdk.sessions.getToolSelection(input);

  const attemptSet = async requested => {
    try {
      return await setActiveTools({ sessionId, toolNames: requested });
    } catch (error) {
      if (isPreparedToolSelectionError(error) && typeof sdk.sessions.getToolSelection === 'function') {
        return await recoverFreshToolSelection(error, { sessionId, toolNames: requested }, { setActiveTools, getToolSelection });
      }
      throw error;
    }
  };

  let lastError = null;
  for (const requested of candidates) {
    try {
      const receipt = await attemptSet(requested);
      const resolved = Array.isArray(receipt?.toolNames) ? receipt.toolNames : requested;
      check(resolved.every(name => !UNSAFE_TOOLS.has(String(name).toLowerCase())),
        'PAPER_EDITOR_UNSAFE_TOOL', 'Unsafe tool detected in paper-editor selection');
      return {
        requested,
        resolved,
        effective: receipt?.effective ?? 'current',
        compatibility: requested.includes('task')
          ? 'hana-1.6.40+'
          : requested.includes('wait_for_tasks')
            ? 'hana-1.6.31'
            : 'minimal',
      };
    } catch (error) {
      lastError = error;
      if (!parseUnavailableToolsError(error)) throw error;
    }
  }
  throw lastError || fail('PAPER_EDITOR_TOOLS_FAILED', 'Unable to configure paper-editor tools');
}

/**
 * Create a home-visible (namespace: 'home', visibility: 'public') paper-editor session
 * bound to a Paper Studio workspace directory.
 */
export async function createPaperEditorSession(sdk, {
  profiles,
  paperId,
  title,
  cwd,
  selection = null,
  sourceProjectId = null,
} = {}) {
  check(cleanText(paperId, 128), 'PAPER_EDITOR_INVALID_INPUT', 'paperId is required');
  check(cleanText(cwd, 4096), 'PAPER_EDITOR_INVALID_INPUT', 'cwd is required');

  let roleSelection = selection;
  if (!roleSelection) {
    check(profiles && typeof profiles.getRoleModel === 'function', 'PAPER_EDITOR_PROFILES_REQUIRED',
      'profiles service is required to resolve paper-editor role');
    roleSelection = await profiles.getRoleModel(EDITOR_ROLE);
  }
  check(isPlainObject(roleSelection) && cleanText(roleSelection.agentId, 128)
    && isPlainObject(roleSelection.model) && cleanText(roleSelection.model.provider, 256)
    && cleanText(roleSelection.model.id, 256), 'PAPER_EDITOR_MODEL_REQUIRED',
    'paper-editor role must have a saved model in Math Settings');

  // Ensure paper-editor runs in full tool mode so Host allows selecting paper_* tools.
  await ensurePaperRoleFullToolMode(profiles, EDITOR_ROLE, roleSelection.agentId);
  await profiles?.syncRolePrompts?.({ roles: [EDITOR_ROLE] }).catch(() => null);

  const kind = `math-paper:${paperId}:editor`;
  const displayTitle = formatPaperEditorTitle({ paperId, title, sourceProjectId }) || `[Paper] ${paperId}`;

  const thinkingLevel = cleanText(roleSelection.thinkingLevel, 128) && roleSelection.thinkingLevel !== 'auto'
    ? roleSelection.thinkingLevel.trim()
    : null;

  const created = await sdk.sessions.create({
    agentId: roleSelection.agentId,
    cwd,
    namespace: 'home',
    memoryEnabled: false,
    kind,
    model: { provider: roleSelection.model.provider, id: roleSelection.model.id },
    ...(thinkingLevel ? { thinkingLevel } : {}),
  });

  const sessionId = created?.sessionId || created?.sessionRef?.sessionId;
  const rawSessionPath = created?.sessionPath || created?.path || created?.sessionRef?.sessionPath;
  check(cleanText(sessionId, 256), 'PAPER_EDITOR_CREATE_FAILED', 'Host did not return sessionId');

  // Set user-facing home session title (and ensure thinkingLevel if Host create did not apply it).
  if (typeof sdk.sessions.update === 'function') {
    const updatePatch = {
      sessionId,
      title: displayTitle,
      ...(thinkingLevel && created?.thinkingLevel !== thinkingLevel ? { thinkingLevel } : {}),
    };
    await enqueueSessionTitleUpdate(roleSelection.agentId, () => sdk.sessions.update(updatePatch)).catch(() => null);
  }

  let confirmedPath = rawSessionPath;
  let info = null;
  if (typeof sdk.sessions.get === 'function' && typeof sdk.sessions.list === 'function') {
    try {
      info = await readResearchSessionInfo(sdk, { sessionId }, { namespace: 'home' });
      confirmedPath = info.path || confirmedPath;
    } catch {
      // Fall back to create receipt path on minimal test hosts
    }
  }
  check(cleanText(confirmedPath, 4096), 'PAPER_EDITOR_CREATE_FAILED', 'Host did not confirm sessionPath');

  const toolSelection = await applyEditorToolSelection(sdk, sessionId);

  return {
    paperId,
    role: EDITOR_ROLE,
    sessionId,
    sessionPath: confirmedPath,
    agentId: roleSelection.agentId,
    cwd,
    kind,
    title: displayTitle,
    namespace: info?.namespace || 'home',
    visibility: info?.visibility || 'public',
    ownerPluginId: info?.ownerPluginId || APP,
    model: { provider: roleSelection.model.provider, id: roleSelection.model.id },
    ...(cleanText(roleSelection.thinkingLevel, 128) ? { thinkingLevel: roleSelection.thinkingLevel } : {}),
    toolSelection,
    createdAt: Date.now(),
  };
}

/** Deliver a message (kickoff or polish instruction) to an existing paper-editor session. */
export async function sendToPaperEditor(sdk, editorSession, message) {
  check(isPlainObject(editorSession) && cleanText(editorSession.sessionId, 256),
    'PAPER_EDITOR_SESSION_INVALID', 'Valid editorSession is required');
  check(typeof message === 'string' && message.trim().length > 0 && !message.includes('\0'),
    'PAPER_EDITOR_MESSAGE_INVALID', 'Non-empty message is required');
  return sdk.sessions.send({
    sessionId: editorSession.sessionId,
    text: message,
  });
}
