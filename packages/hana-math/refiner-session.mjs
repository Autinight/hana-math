// Creates and manages the home-visible (home / public) proof refiner session.
// Natively compatible with both Hana 1.6.31 (wait_for_tasks) and Hana 1.6.40+ (task).
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { substitute } from './messages.mjs';
import templates from './messages.generated.mjs';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { sameToolNames } from './worker-context.mjs';
import { recoverFreshToolSelection, isPreparedToolSelectionError, UNSAFE_TOOLS } from './prepared-tool-selection.mjs';
import { enqueueSessionTitleUpdate, formatRefinerSessionTitle } from './session-naming.mjs';

const APP = 'hana-math';
export const REFINER_ROLE = 'refiner';

export const REFINER_READ_TOOLS = Object.freeze([
  'math_material_read',
  'fact_get',
  'fact_search',
  'refiner_fact_graph',
  'search_arxiv_theorems',
]);

export const REFINER_APP_TOOLS = Object.freeze([
  'math_team_refinement',
  'submit_refinement_review',
  ...REFINER_READ_TOOLS,
]);

const MODERN_REFINER_BUILTINS = Object.freeze(['current_status', 'task']);
const LEGACY_REFINER_BUILTINS = Object.freeze(['current_status', 'wait_for_tasks']);
const MINIMAL_REFINER_BUILTINS = Object.freeze(['current_status']);

const FORBIDDEN_EXPANSION_TOOLS = new Set([
  'fact_submit', 'fact_revoke', 'fact_prune', 'team', 'goal',
  'decide_refinement_review', 'manage_proof_artifact', 'start_refinement',
]);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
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

export async function ensureRefinerFullToolMode(profiles, agentId = null) {
  if (!profiles || typeof profiles.getRoleToolStatus !== 'function') {
    return { checked: false, mode: null, switched: false };
  }
  const status = await profiles.getRoleToolStatus(REFINER_ROLE, { additionalAppTools: REFINER_APP_TOOLS });
  check(status && typeof status === 'object', 'REFINER_TOOL_STATUS_UNAVAILABLE',
    'Unable to inspect tool mode for refiner');
  check(status.appEnabled !== false, 'REFINER_APP_DISABLED',
    'Hana Math tools are disabled for role refiner; enable Hana Math in agent settings.');
  const disabled = (status.disabledTools ?? []).filter(name => REFINER_APP_TOOLS.includes(name));
  if (disabled.length) {
    throw fail('REFINER_TOOLS_DISABLED',
      `Required tools disabled for refiner: ${disabled.join(', ')}`);
  }
  if (status.resolvedMode === 'full') {
    return { checked: true, mode: 'full', switched: false };
  }
  check(typeof profiles.setRoleToolMode === 'function', 'ROLE_TOOLS_REQUIRE_FULL',
    `Role refiner is in "${status.resolvedMode}" tool mode and requires "full" mode for proof refinement tools.`);
  const targetAgentId = cleanText(agentId, 128) ? agentId : status.agentId;
  check(cleanText(targetAgentId, 128), 'REFINER_AGENT_REQUIRED',
    'Missing agentId while switching refiner to full tool mode.');
  await profiles.setRoleToolMode(REFINER_ROLE, targetAgentId, 'full');
  const after = await profiles.getRoleToolStatus(REFINER_ROLE);
  check(after?.resolvedMode === 'full', 'ROLE_TOOLS_REQUIRE_FULL',
    `Failed to confirm "full" tool mode for refiner (current: ${after?.resolvedMode ?? 'unknown'}).`);
  return { checked: true, mode: 'full', switched: true };
}

async function applyRefinerToolSelection(sdk, sessionId) {
  const candidates = [
    [...MODERN_REFINER_BUILTINS, ...REFINER_APP_TOOLS],
    [...LEGACY_REFINER_BUILTINS, ...REFINER_APP_TOOLS],
    [...MINIMAL_REFINER_BUILTINS, ...REFINER_APP_TOOLS],
  ];

  const setActiveTools = (input) => sdk.sessions.setActiveTools(input);
  const getToolSelection = (input) => sdk.sessions.getToolSelection(input);

  const attemptSet = async (requested) => {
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
      check(resolved.every((name) => !UNSAFE_TOOLS.has(String(name).toLowerCase())),
        'REFINER_UNSAFE_TOOL', 'Unsafe tool detected in refiner tool selection');
      check(resolved.every((name) => !FORBIDDEN_EXPANSION_TOOLS.has(String(name))),
        'REFINER_FORBIDDEN_TOOL', 'Expansion or approval tool detected in refiner tool selection');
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
  throw lastError || fail('REFINER_TOOLS_FAILED', 'Unable to configure refiner tools');
}

export async function writeRefinerBrief(cwd, brief = {}) {
  check(cleanText(cwd, 4096), 'REFINER_INVALID_INPUT', 'cwd is required');
  await mkdir(cwd, { recursive: true });
  const filePath = path.join(cwd, 'REFINEMENT_BRIEF.md');
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const { scope, workerTask, objective } = brief;
  const template = templates.Q2[0].replace(/## Requested approach\n{{workerTask}}\n\n/,
    block => workerTask && workerTask !== objective ? block : '');
  const list = values => values.join(', ') || 'none';
  const body = substitute(template, {
    ...brief, baseRootFactIds: list(brief.baseRootFactIds),
    startFactIds: list(scope.startFactIds), targetFactIds: list(scope.targetFactIds),
    preserveFactIds: list(scope.preserveFactIds), allowFactIds: list(scope.allowFactIds),
    forbiddenFactIds: list(scope.forbidFactIds), preferredMethods: list(scope.preferredMethods), excludedMethods: list(scope.excludedMethods),
  }, 'Q2');
  await writeFile(tmpPath, body + '\n', 'utf8');
  await rename(tmpPath, filePath);
  return filePath;
}

/**
 * Create a home-visible (namespace: 'home', visibility: 'public') refiner session
 * bound strictly to one projectId + branchId.
 */
export async function createRefinerSession(sdk, {
  profiles,
  projectId,
  branchId,
  taskId = null,
  branchName = '',
  objective = '',
  baseArtifactId = null,
  cwd,
  selection = null,
  create = options => sdk.sessions.create(options),
} = {}) {
  check(cleanText(projectId, 128), 'REFINER_INVALID_INPUT', 'projectId is required');
  check(cleanText(branchId, 128), 'REFINER_INVALID_INPUT', 'branchId is required');
  check(cleanText(cwd, 4096), 'REFINER_INVALID_INPUT', 'cwd is required');

  let roleSelection = selection;
  if (!roleSelection) {
    check(profiles && (typeof profiles.ensureRefinerProfile === 'function' || typeof profiles.getRoleModel === 'function'),
      'REFINER_PROFILES_REQUIRED', 'profiles service is required to resolve refiner role');
    roleSelection = typeof profiles.ensureRefinerProfile === 'function'
      ? await profiles.ensureRefinerProfile()
      : await profiles.getRoleModel(REFINER_ROLE);
  }
  check(isPlainObject(roleSelection) && cleanText(roleSelection.agentId, 128)
    && isPlainObject(roleSelection.model) && cleanText(roleSelection.model.provider, 256)
    && cleanText(roleSelection.model.id, 256), 'REFINER_MODEL_REQUIRED',
    'refiner role must have a saved model in Math Settings (or main role must be configured)');

  await ensureRefinerFullToolMode(profiles, roleSelection.agentId);
  await profiles?.syncRolePrompts?.({ roles: [REFINER_ROLE] }).catch(() => null);

  const kind = `math-refiner:${projectId}:${branchId}:lead`;
  const displayTitle = formatRefinerSessionTitle({ projectId, branchName, objective }) || `[Refine] ${branchId}`;

  const thinkingLevel = cleanText(roleSelection.thinkingLevel, 128) && roleSelection.thinkingLevel !== 'auto'
    ? roleSelection.thinkingLevel.trim()
    : null;

  const created = await create({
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
  check(cleanText(sessionId, 256), 'REFINER_CREATE_FAILED', 'Host did not return sessionId');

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
  check(cleanText(confirmedPath, 4096), 'REFINER_CREATE_FAILED', 'Host did not confirm sessionPath');

  const toolSelection = await applyRefinerToolSelection(sdk, sessionId);

  return {
    projectId,
    branchId,
    ...(cleanText(taskId, 128) ? { taskId } : {}),
    ...(cleanText(baseArtifactId, 128) ? { baseArtifactId } : {}),
    role: REFINER_ROLE,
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

export function refinementDelivery(sent, session) {
  if (sent?.sessionPath !== session.sessionPath || (sent.sessionId !== undefined && sent.sessionId !== session.sessionId)
    || (sent.sessionRef !== undefined && (sent.sessionRef?.sessionId !== session.sessionId || sent.sessionRef.sessionPath !== session.sessionPath))) return 'unconfirmed';
  if (sent.accepted === false) return 'rejected';
  return sent.accepted === true && sent.ok !== false && !sent.error ? 'accepted' : 'unconfirmed';
}

export function kickoffError({ projectId, taskId }, { rejected = false, retry = null } = {}) {
  const code = rejected ? 'REFINEMENT_KICKOFF_REJECTED' : 'REFINEMENT_KICKOFF_UNCONFIRMED';
  const reason = rejected ? 'Refiner rejected the kickoff.' : 'Refiner kickoff was not confirmed.';
  const next = retry || 'Check task_get and the bound Refiner session. Do not resend or create another task.';
  return Object.assign(fail(code, `Task ${taskId}: ${reason} ${next}`), { details: { projectId, taskId } });
}

/** Only a refusal for this exact send permits the store to clear its pre-send intent. */
export async function deliverRefinerKickoff(sdk, session, message, { idempotency, scope, key, bounded, checkpoint }) {
  const { branchId, taskId, sessionId, sessionPath } = session;
  let delivery;
  try {
    const receipt = await idempotency.execute({
      scope, key, payload: { branchId, taskId, sessionId, sessionPath },
      reconcile: async () => {
        if (delivery === 'rejected') return null;
        if (delivery === undefined && typeof sdk?.sessions?.get === 'function') {
          try {
            const info = await bounded(Promise.resolve().then(() => sdk.sessions.get({ sessionId })));
            const row = info?.session;
            if (row?.sessionId === sessionId) {
              if (Number.isSafeInteger(row.messageCount) && row.messageCount > 0) return { accepted: true };
              if (row.messageCount === 0 && typeof sdk.sessions.context === 'function') {
                const ctx = await bounded(Promise.resolve().then(() => sdk.sessions.context({ sessionId }))).catch(() => null);
                const idle = ctx?.sessionId === sessionId && ctx.isStreaming === false && ctx.isCompacting === false
                  && (ctx.pendingMessageCount === 0 || ctx.pendingMessageCount === null);
                if (idle) return null;
              }
            }
          } catch { /* fall through to fail-closed IDEMPOTENCY_IN_PROGRESS */ }
        }
        check(false, 'IDEMPOTENCY_IN_PROGRESS');
      },
      run: async () => {
        delivery = 'unconfirmed';
        delivery = refinementDelivery(await bounded(sendToRefiner(sdk, session, message)), session);
        check(delivery === 'accepted', 'REFINEMENT_KICKOFF_UNCONFIRMED');
        return { accepted: true };
      },
    });
    if (receipt.accepted === true) return receipt;
  } catch (err) {
    if (delivery === 'rejected') {
      const retry = checkpoint ? 'Retry authorize_proposal with the same IDs to resume the existing task.'
        : key ? 'Retry with the same request and idempotency key to resume the existing task.' : null;
      throw kickoffError(session, { rejected: true, retry });
    }
    // A different stored delivery target cannot confirm this kickoff either.
    if (!delivery && !['IDEMPOTENCY_IN_PROGRESS', 'IDEMPOTENCY_KEY_CONFLICT'].includes(err?.code)) throw err;
  }
  await checkpoint?.('kickoff_unconfirmed');
  throw kickoffError(session);
}

/** Deliver a kickoff, worker-wakeup, or continue turn to an existing refiner session. */
export async function sendToRefiner(sdk, refinerSession, message, { deliverAs = null } = {}) {
  check(isPlainObject(refinerSession) && cleanText(refinerSession.sessionId, 256),
    'REFINER_SESSION_INVALID', 'Valid refinerSession is required');
  check(typeof message === 'string' && message.trim().length > 0 && !message.includes('\0'),
    'REFINER_MESSAGE_INVALID', 'Non-empty message is required');

  const { sessionId, toolSelection } = refinerSession;
  if (toolSelection?.requested?.includes('fact_graph')) {
    // Keep this session's built-ins and the order Pi retains. Never clear a live selection.
    const builtins = toolSelection.requested.includes('task') ? MODERN_REFINER_BUILTINS
      : toolSelection.requested.includes('wait_for_tasks') ? LEGACY_REFINER_BUILTINS : MINIMAL_REFINER_BUILTINS;
    const requested = [...builtins, ...REFINER_APP_TOOLS.filter(name => name !== 'refiner_fact_graph'), 'refiner_fact_graph'];
    const target = receipt => {
      check(receipt?.sessionId === sessionId && receipt.ok !== false && !receipt.error
        && ['current', 'next-turn'].includes(receipt.effective), 'TOOL_SELECTION_UNCONFIRMED');
      return receipt.effective === 'next-turn' ? receipt.pendingToolNames : receipt.toolNames;
    };
    const receipt = await sdk.sessions.setActiveTools({ sessionId, toolNames: requested });
    const resolved = target(receipt);
    check(Array.isArray(resolved) && resolved.length === requested.length && builtins.every(name => resolved.includes(name))
      && resolved.every(name => cleanText(name) && name !== 'fact_graph' && !UNSAFE_TOOLS.has(name.toLowerCase())
        && !FORBIDDEN_EXPANSION_TOOLS.has(name)), 'TOOL_SELECTION_UNCONFIRMED');
    const current = await sdk.sessions.getToolSelection({ sessionId });
    check(sameToolNames(target(current), resolved), 'TOOL_SELECTION_UNCONFIRMED');
    refinerSession.toolSelection = { ...toolSelection, requested, resolved, effective: current.effective };
  }

  return sdk.sessions.send({
    sessionId: refinerSession.sessionId,
    text: message,
    ...(deliverAs ? { deliverAs } : {}),
  });
}
