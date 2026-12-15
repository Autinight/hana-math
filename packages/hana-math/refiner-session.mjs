// Creates and manages the home-visible (home / public) proof refiner session.
// Natively compatible with both Hana 1.6.31 (wait_for_tasks) and Hana 1.6.40+ (task).
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { recoverFreshToolSelection, isPreparedToolSelectionError } from './prepared-tool-selection.mjs';
import { enqueueSessionTitleUpdate, formatRefinerSessionTitle } from './session-naming.mjs';

const APP = 'hana-math';
export const REFINER_ROLE = 'refiner';

export const REFINER_READ_TOOLS = Object.freeze([
  'fact_get',
  'fact_search',
  'fact_graph_map',
  'graph_neighbors',
  'gm_search',
  'gm_recent',
  'gm_get',
  'search_arxiv_theorems',
]);

export const REFINER_APP_TOOLS = Object.freeze([
  'math_proof_refinement',
  'submit_refinement_review',
  ...REFINER_READ_TOOLS,
]);

const MODERN_REFINER_BUILTINS = Object.freeze(['read', 'current_status', 'task']);
const LEGACY_REFINER_BUILTINS = Object.freeze(['read', 'current_status', 'wait_for_tasks']);
const MINIMAL_REFINER_BUILTINS = Object.freeze(['read', 'current_status']);

const UNSAFE_TOOLS = new Set([
  'write', 'edit', 'exec', 'exec_command', 'bash', 'shell', 'python', 'codemode', 'terminal', 'run_command', 'tool_call',
]);

const FORBIDDEN_EXPANSION_TOOLS = new Set([
  'math_subgoal', 'math_subgoal_read', 'gm_add', 'fact_submit', 'fact_revoke',
  'math_assign', 'math_explore', 'math_goal_main', 'math_project_main',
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

/**
 * Ensure the App-owned `refiner` role instance is configured with `tool_call_mode: 'full'`
 * so Hana Host exposes `math_proof_refinement`, `submit_refinement_review`, and read-only
 * project tools directly in `sdk.sessions.setActiveTools`.
 */
export async function ensureRefinerFullToolMode(profiles, agentId = null) {
  if (!profiles || typeof profiles.getRoleToolStatus !== 'function') {
    return { checked: false, mode: null, switched: false };
  }
  const status = await profiles.getRoleToolStatus(REFINER_ROLE);
  check(status && typeof status === 'object', 'REFINER_TOOL_STATUS_UNAVAILABLE',
    'Unable to inspect tool mode for refiner');
  check(status.appEnabled !== false, 'REFINER_APP_DISABLED',
    'Hana Math tools are disabled for role refiner; enable Hana Math in agent settings.');
  if (Array.isArray(status.disabledTools) && status.disabledTools.length > 0) {
    throw fail('REFINER_TOOLS_DISABLED',
      `Required tools disabled for refiner: ${status.disabledTools.join(', ')}`);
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
  const appTools = [...REFINER_APP_TOOLS];
  const candidates = [
    [...MODERN_REFINER_BUILTINS, ...appTools],
    [...LEGACY_REFINER_BUILTINS, ...appTools],
    [...MINIMAL_REFINER_BUILTINS, ...appTools],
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
  const lines = [
    '# Proof Refinement Brief',
    '',
    `- **Project ID**: \`${brief.projectId || ''}\``,
    `- **Branch ID**: \`${brief.branchId || ''}\``,
    `- **Task ID**: \`${brief.taskId || ''}\``,
    `- **Base Artifact**: \`${brief.baseArtifactId || ''}\` (${brief.artifactKind || 'unknown'}, ${brief.baseVersion || 'v?'})`,
    `- **Base Roots**: ${(Array.isArray(brief.baseRootFactIds) ? brief.baseRootFactIds : []).map((id) => `\`${id}\``).join(', ') || '(none)'}`,
    `- **Branch Name**: ${brief.branchName || ''}`,
    '',
    '## Confirmed Plan & Objective',
    '',
    String(brief.objective || '').trim() || '(none)',
    '',
  ];
  if (typeof brief.workerTask === 'string' && brief.workerTask.trim()) {
    lines.push('## Requested Refinement Plan / Worker Guidance', '', brief.workerTask.trim(), '');
  }
  if (Array.isArray(brief.targetFactIds) && brief.targetFactIds.length) {
    lines.push(`- **Target Fact IDs**: ${brief.targetFactIds.map((id) => `\`${id}\``).join(', ')}`);
  }
  if (Array.isArray(brief.forbiddenFactIds) && brief.forbiddenFactIds.length) {
    lines.push(`- **Forbidden Fact IDs**: ${brief.forbiddenFactIds.map((id) => `\`${id}\``).join(', ')}`);
  }
  lines.push(
    '',
    '## Execution Contract',
    '1. Inspect `math_proof_refinement({action:"context_layer", projectId, branchId, layer:"L0"|"L1"})` and baseline facts (`fact_get` / `fact_graph_map`).',
    '2. Dispatch closure-isolated worker passes via `math_proof_refinement({action:"run_worker", projectId, branchId, taskId, workerTask})` and end your turn to wait for automatic worker wakeup.',
    '3. If a mathematical error is found in the baseline proof, call `math_proof_refinement({action:"report_error", ...})` immediately and stop.',
    '4. When verified candidate roots satisfy the plan, call `submit_refinement_review` with exact `candidateRootFactIds` and `replacementMap` (plus `concludingFactId` for multi-root `goal_proof`), or `math_proof_refinement({action:"prepare_review", ...})` if attaching qualitative `commentary`. If verifying_coverage, end the turn for automatic result delivery. Report the result and stop. Do not ask for confirmation, merge or switch versions.',
    '',
  );
  await writeFile(tmpPath, lines.join('\n'), 'utf8');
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
        check(delivery === 'rejected', 'IDEMPOTENCY_IN_PROGRESS');
        return null;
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
  return sdk.sessions.send({
    sessionId: refinerSession.sessionId,
    text: message,
    ...(deliverAs ? { deliverAs } : {}),
  });
}
