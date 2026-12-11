// Managed App-SDK Explorer service for Project Main (`math_explore`).
// Runs the App-owned `explorer` role via official SDK sessions (`namespace: 'app'`,
// memoryEnabled: false) and session-scoped Host tasks (`sdk.tasks.create`), bypassing
// the Host generic `agent` tool's Code subagentPool whitelist while enforcing exact
// explorer identity, model, thinkingLevel, and strict read-only tools.
import { randomUUID } from 'node:crypto';
import { NATIVE_RESEARCH_TOOLS } from './native-literature.mjs';
import { formatExplorerSessionTitle } from './session-naming.mjs';

export const EXPLORE_TOOL = 'math_explore';
export const EXPLORE_ACTIONS = Object.freeze(['spawn', 'reply', 'status', 'result', 'stop', 'list']);
export const EXPLORE_APP_READ_TOOLS = Object.freeze([
  'fact_graph_map',
  'fact_search',
  'fact_get',
  'graph_neighbors',
  'gm_recent',
  'gm_search',
  'gm_get',
  'math_subgoal',
  'search_arxiv_theorems',
  'math_reference_read',
]);
export const EXPLORE_CORE_READ_OPS = Object.freeze([
  'fact_graph_map',
  'fact_search',
  'fact_get',
  'graph_neighbors',
  'gm_recent',
  'gm_search',
  'gm_get',
  'subgoal_list',
  'subgoal_get',
]);
export const EXPLORE_SUBGOAL_READ_ACTIONS = Object.freeze(['list', 'get']);
export const EXPLORE_TOOL_NAMES = Object.freeze([...NATIVE_RESEARCH_TOOLS, ...EXPLORE_APP_READ_TOOLS]);

export const DEFAULT_EXPLORE_TIMEOUT_MS = 10 * 60 * 1000;
export const MIN_EXPLORE_TIMEOUT_SECONDS = 60;
export const MAX_EXPLORE_TIMEOUT_SECONDS = 1800;
const DEFAULT_IDLE_TTL_MS = 20 * 60 * 1000;
const DEFAULT_SESSION_LIFETIME_MS = 60 * 60 * 1000;
const DEFAULT_MAX_CONCURRENT_PER_PROJECT = 4;
const DEFAULT_MAX_OPEN_PER_PROJECT = 6;
const MAX_HISTORY_PER_PROJECT = 50;
const MAX_TASK_BYTES = 128 * 1024;
const MAX_LABEL_CHARS = 128;
const MAX_FINAL_TEXT_CHARS = 32768;
const EXPLORE_ID = /^exp-[a-z0-9][a-z0-9-]{0,60}$/;
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const copy = (value) => structuredClone(value);

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

const EXPLORE_ALLOWED_BY_ACTION = Object.freeze({
  spawn: Object.freeze(['action', 'task', 'label', 'subgoalId', 'model', 'thinkingLevel', 'timeoutSeconds']),
  reply: Object.freeze(['action', 'exploreId', 'task', 'timeoutSeconds']),
  status: Object.freeze(['action', 'exploreId']),
  result: Object.freeze(['action', 'exploreId']),
  stop: Object.freeze(['action', 'exploreId']),
  list: Object.freeze(['action']),
});

const EXPLORE_USAGE_BY_ACTION = Object.freeze({
  spawn: 'Usage: {action:"spawn", task:"...", label?:"...", subgoalId?:"sg-...", model?:{provider,id}, thinkingLevel?:"...", timeoutSeconds?:60..1800}.',
  reply: 'Usage: {action:"reply", exploreId:"exp-...", task:"...", timeoutSeconds?:60..1800}.',
  status: 'Usage: {action:"status", exploreId?:"exp-..."}.',
  result: 'Usage: {action:"result", exploreId:"exp-..."}.',
  stop: 'Usage: {action:"stop", exploreId?:"exp-..."}.',
  list: 'Usage: {action:"list"}.',
});

const EXPLORE_KEY_ALIASES = Object.freeze({
  explore_id: 'exploreId',
  subgoal_id: 'subgoalId',
  thinking_level: 'thinkingLevel',
  timeout_seconds: 'timeoutSeconds',
});

/** Validate and normalize arguments to `math_explore` (strips null optionals, supports snake_case aliases). */
export function validateExploreInput(input, { errorCode = 'RESEARCH_TOOL_INVALID_INPUT' } = {}) {
  check(
    plain(input) && typeof input.action === 'string' && EXPLORE_ACTIONS.includes(input.action),
    errorCode,
    `Invalid math_explore input: action must be one of ${EXPLORE_ACTIONS.join(', ')}.`,
  );
  const action = input.action;
  const usage = EXPLORE_USAGE_BY_ACTION[action];
  const allowed = EXPLORE_ALLOWED_BY_ACTION[action];
  const out = { action };

  for (const [rawKey, rawVal] of Object.entries(input)) {
    if (rawKey === 'action') continue;
    if (rawVal === null || rawVal === undefined) continue;
    const key = EXPLORE_KEY_ALIASES[rawKey] ?? rawKey;
    if (Object.hasOwn(out, key) && JSON.stringify(out[key]) !== JSON.stringify(rawVal)) {
      throw fail(errorCode, `Invalid math_explore(${action}) input: conflicting values for ${key}. ${usage}`);
    }
    out[key] = rawVal;
  }

  const unknownKeys = Object.keys(out).filter((key) => !allowed.includes(key));
  check(
    unknownKeys.length === 0,
    errorCode,
    `Invalid math_explore(${action}) input: unsupported field(s) [${unknownKeys.join(', ')}]. Allowed fields: ${allowed.join(', ')}. ${usage}`,
  );

  if (action === 'spawn' || action === 'reply') {
    check(
      typeof out.task === 'string' && out.task.isWellFormed() && !out.task.includes('\0')
        && out.task.trim().length > 0 && Buffer.byteLength(out.task) <= MAX_TASK_BYTES,
      errorCode,
      `Invalid math_explore(${action}) input: task must be a non-empty string (<=128KB). ${usage}`,
    );
  }
  if (action === 'reply' || action === 'result') {
    check(
      typeof out.exploreId === 'string' && EXPLORE_ID.test(out.exploreId),
      errorCode,
      `Invalid math_explore(${action}) input: exploreId must be a valid exp-... ID. ${usage}`,
    );
  } else if (Object.hasOwn(out, 'exploreId')) {
    check(
      typeof out.exploreId === 'string' && EXPLORE_ID.test(out.exploreId),
      errorCode,
      `Invalid math_explore(${action}) input: exploreId must be a valid exp-... ID. ${usage}`,
    );
  }
  if (Object.hasOwn(out, 'label')) {
    check(
      typeof out.label === 'string' && out.label.isWellFormed() && !/[\x00-\x1f\x7f]/.test(out.label)
        && out.label.trim().length > 0 && out.label.trim().length <= MAX_LABEL_CHARS,
      errorCode,
      `Invalid math_explore(spawn) input: label must be a single-line string (1..${MAX_LABEL_CHARS} chars). ${usage}`,
    );
    out.label = out.label.trim();
  }
  if (Object.hasOwn(out, 'subgoalId')) {
    check(
      typeof out.subgoalId === 'string' && SUBGOAL_ID.test(out.subgoalId.trim()),
      errorCode,
      `Invalid math_explore(spawn) input: subgoalId must be a valid sg-... ID. ${usage}`,
    );
    out.subgoalId = out.subgoalId.trim();
  }
  if (Object.hasOwn(out, 'model')) {
    check(
      plain(out.model) && Object.keys(out.model).every((k) => k === 'provider' || k === 'id')
        && typeof out.model.provider === 'string' && out.model.provider.trim().length > 0 && out.model.provider.length <= 256 && !/[\x00-\x1f\x7f]/.test(out.model.provider)
        && typeof out.model.id === 'string' && out.model.id.trim().length > 0 && out.model.id.length <= 256 && !/[\x00-\x1f\x7f]/.test(out.model.id),
      errorCode,
      `Invalid math_explore(spawn) input: model must be {provider, id} with non-empty strings. ${usage}`,
    );
    out.model = { provider: out.model.provider.trim(), id: out.model.id.trim() };
  }
  if (Object.hasOwn(out, 'thinkingLevel')) {
    check(
      typeof out.thinkingLevel === 'string' && out.thinkingLevel.trim().length > 0
        && out.thinkingLevel.length <= 128 && !/[\x00-\x1f\x7f]/.test(out.thinkingLevel)
        && out.thinkingLevel.trim() !== 'auto',
      errorCode,
      `Invalid math_explore(spawn) input: thinkingLevel must be a non-empty level string (omit instead of "auto"). ${usage}`,
    );
    out.thinkingLevel = out.thinkingLevel.trim();
  }
  if (Object.hasOwn(out, 'timeoutSeconds')) {
    check(
      Number.isInteger(out.timeoutSeconds) && out.timeoutSeconds >= MIN_EXPLORE_TIMEOUT_SECONDS
        && out.timeoutSeconds <= MAX_EXPLORE_TIMEOUT_SECONDS,
      errorCode,
      `Invalid math_explore(${action}) input: timeoutSeconds must be an integer between ${MIN_EXPLORE_TIMEOUT_SECONDS} and ${MAX_EXPLORE_TIMEOUT_SECONDS}. ${usage}`,
    );
  }
  return out;
}

function resolveSavedThinkingLevel(raw, catalogRow) {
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

function buildExplorerPrompt({ projectId, label, subgoalId = null, task, turn, isFollowUp = false }) {
  if (isFollowUp) {
    return [
      `Follow-up exploratory question (turn ${turn}) for Hana Math project ${projectId}${subgoalId ? ` (focus: ${subgoalId})` : ''}${label ? ` [${label}]` : ''}.`,
      'Reminder: all mathematics is strictly TEXT ONLY (no executable code, numerical sweeps, solvers, or proof assistants). Use your read-only graph/memory/literature tools freely, and return clearly labeled speculative advice only — never accepted facts or valid predecessors.',
      '',
      task,
    ].join('\n');
  }
  return [
    `Exploratory assignment for Hana Math project ${projectId}${subgoalId ? ` (focus: ${subgoalId})` : ''}${label ? ` [${label}]` : ''}.`,
    'You are the App-owned read-only Math explorer (full-vision strategist & scout). Help the main coordinator evaluate a concrete question before committing workers: compare alternative proof routes, audit weak interfaces across subgoals, probe structural counterexamples, or verify exact theorem hypotheses from literature and mounted reference projects.',
    'Read-only research tools available to you:',
    '- Project Fact Graph & Subgoals (read-only): `fact_graph_map`, `graph_neighbors`, `fact_search`, `fact_get`, and `math_subgoal` (`list` and `get` only; write actions are rejected).',
    '- Shared Global Memory (read-only): `gm_recent`, `gm_search`, `gm_get`.',
    '- Literature & Reference Projects (read-only): `search_arxiv_theorems`, `math_reference_read`, `web_search`, `web_fetch`, and `read` (for `PROBLEM.md`, `OPERATOR.md`, `CONTEXT.md`, `PATHS.json`).',
    ...(subgoalId ? [`- Focus subgoal: inspect \`${subgoalId}\` first via \`math_subgoal({action:"get", subgoalId:"${subgoalId}"})\` and \`graph_neighbors({anchorId:"${subgoalId}"})\` to ground your advice in live project state.`] : []),
    'Boundaries:',
    '- All mathematics is strictly TEXT ONLY: no executable Python/scripts, brute force, numerical/symbolic programs, SAT/SMT solvers, or proof assistants — not even tiny checks.',
    '- Strictly read-only: you cannot submit facts, write global memory, modify subgoals, coordinate workers, or read worker-local memory.',
    '- Return concise, decision-relevant speculative advice: cite exact `fact_id`s, `subgoalId`s, and source locators you checked; clearly flag assumptions, decisive gaps, and recommended worker assignments or `gm_add` findings for main. Your output is never an accepted fact or valid predecessor.',
    '',
    'Question from main:',
    task,
  ].join('\n');
}

export function createExplorerService({
  sdk,
  sessions,
  profiles,
  defaultTimeoutMs = DEFAULT_EXPLORE_TIMEOUT_MS,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  sessionLifetimeMs = DEFAULT_SESSION_LIFETIME_MS,
  maxConcurrentPerProject = DEFAULT_MAX_CONCURRENT_PER_PROJECT,
  maxOpenPerProject = DEFAULT_MAX_OPEN_PER_PROJECT,
} = {}) {
  check(sdk && sessions && typeof sessions.start === 'function' && profiles && typeof profiles.getExplorerSelection === 'function',
    'EXPLORER_SERVICE_INVALID_CONFIG', 'sdk, sessions, and profiles are required');

  let disposed = false;
  const entriesByProject = new Map();
  const sessionBindings = new Map();

  function unbindSession(entry) {
    if (!entry?.binding) return;
    entry.binding.active = false;
    if (entry.binding.sessionPath && sessionBindings.get(entry.binding.sessionPath) === entry.binding) {
      sessionBindings.delete(entry.binding.sessionPath);
    }
  }

  function resolveSession(sessionPath) {
    if (disposed || typeof sessionPath !== 'string' || !sessionPath) return null;
    const binding = sessionBindings.get(sessionPath);
    if (!binding || !binding.active) return null;
    return {
      exploreId: binding.exploreId,
      projectId: binding.projectId,
      ...(binding.subgoalId ? { subgoalId: binding.subgoalId } : {}),
      agentId: binding.agentId,
      sessionId: binding.sessionId,
      sessionPath: binding.sessionPath,
    };
  }

  async function ensureExplorerFullToolMode(agentId) {
    if (!agentId) return;
    try {
      if (typeof profiles.getRoleToolStatus === 'function' && typeof profiles.setRoleToolMode === 'function') {
        const status = await profiles.getRoleToolStatus('explorer');
        if (status?.resolvedMode && status.resolvedMode !== 'full') {
          await profiles.setRoleToolMode('explorer', agentId, 'full');
        }
        return;
      }
      if (typeof sdk?.agents?.updateConfig === 'function') {
        await sdk.agents.updateConfig({ agentId, scope: 'own', partial: { tool_call_mode: 'full' } });
      }
    } catch {
      // Best-effort upgrade; minimal test hosts without agent config mutation still run.
    }
  }

  function projectMap(projectId) {
    let map = entriesByProject.get(projectId);
    if (!map) { map = new Map(); entriesByProject.set(projectId, map); }
    return map;
  }

  function remember(entry) {
    const map = projectMap(entry.projectId);
    map.set(entry.exploreId, entry);
    if (map.size > MAX_HISTORY_PER_PROJECT) {
      for (const [id, candidate] of map) {
        if (!['running', 'idle'].includes(candidate.state)) {
          map.delete(id);
          if (map.size <= MAX_HISTORY_PER_PROJECT) break;
        }
      }
    }
  }

  function clearTimers(entry) {
    if (entry.turnTimer) { clearTimeout(entry.turnTimer); entry.turnTimer = null; }
    if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
  }

  async function settleTask(taskId, mode, payload) {
    if (!taskId) return;
    try {
      if (mode === 'cancel' && typeof sdk?.tasks?.cancel === 'function') {
        await sdk.tasks.cancel(taskId, typeof payload === 'string' ? payload : 'Stopped by math_explore');
      } else if (mode === 'complete' && typeof sdk?.tasks?.complete === 'function') {
        await sdk.tasks.complete(taskId, payload);
      } else if (typeof sdk?.tasks?.fail === 'function') {
        await sdk.tasks.fail(taskId, typeof payload === 'string' ? payload : 'Explorer run failed');
      }
    } catch {
      // Best-effort task settlement; never crash background finalizer.
    }
  }

  async function closeIdle(entry) {
    clearTimers(entry);
    unbindSession(entry);
    if (entry.state !== 'idle' || !entry.handle) return;
    entry.state = 'closed';
    entry.endedAt = Date.now();
    entry.updatedAt = entry.endedAt;
    const handle = entry.handle;
    entry.handle = null;
    try { await handle.complete(); }
    catch {
      try { await handle.stop(); } catch { /* ignore */ }
    }
  }

  function armIdleTimer(entry) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    if (idleTtlMs <= 0 || entry.state !== 'idle') return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      void closeIdle(entry);
    }, idleTtlMs);
    entry.idleTimer.unref?.();
  }

  async function openTask(ctx, { projectId, exploreId, label, turn }) {
    if (typeof sdk?.tasks?.create !== 'function' || typeof ctx?.callToken !== 'string' || !ctx.callToken) return null;
    const title = label
      ? (turn > 1 ? `Explorer · ${label} (turn ${turn})` : `Explorer · ${label}`)
      : (turn > 1 ? `Explorer ${exploreId.slice(0, 12)} (turn ${turn})` : `Explorer ${exploreId.slice(0, 12)}`);
    try {
      const created = await sdk.tasks.create({
        scope: 'session',
        callToken: ctx.callToken,
        label: title,
        delivery: 'next-step',
        metadata: {
          projectId,
          exploreId,
          role: 'explorer',
          turn,
          ...(label ? { label } : {}),
        },
      });
      return typeof created?.taskId === 'string' && created.taskId ? created.taskId : null;
    } catch {
      return null;
    }
  }

  function trackTurn(entry, taskId, turnNumber, turnTimeoutMs) {
    let timedOut = false;
    entry.activeTaskId = taskId;
    entry.turnTimer = setTimeout(() => {
      entry.turnTimer = null;
      if (entry.state !== 'running' || entry.turn !== turnNumber) return;
      timedOut = true;
      entry.error = 'EXPLORE_TIMEOUT';
      void entry.handle?.stop().catch(() => {});
    }, turnTimeoutMs);
    entry.turnTimer.unref?.();

    const job = (async () => {
      try {
        const outcome = await entry.handle.nextTurn();
        if (entry.turnTimer) { clearTimeout(entry.turnTimer); entry.turnTimer = null; }
        const now = Date.now();
        entry.updatedAt = now;
        if (outcome?.actualModel) entry.actualModel = copy(outcome.actualModel);
        if (outcome?.sessionId) entry.sessionId = outcome.sessionId;

        const cleanTurn = outcome?.state === 'running' && outcome.turnEnded === true;
        const cleanComplete = outcome?.state === 'completed';

        if (!entry.stopRequested && !timedOut && (cleanTurn || cleanComplete)) {
          const finalText = typeof outcome.finalText === 'string'
            ? outcome.finalText.slice(0, MAX_FINAL_TEXT_CHARS)
            : '';
          const result = {
            ok: true,
            speculative: true,
            exploreId: entry.exploreId,
            ...(taskId ? { taskId } : {}),
            projectId: entry.projectId,
            turn: turnNumber,
            ...(entry.label ? { label: entry.label } : {}),
            agentId: entry.agentId,
            model: copy(entry.model),
            ...(entry.actualModel ? { actualModel: copy(entry.actualModel) } : {}),
            ...(entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
            state: cleanTurn ? 'idle' : 'completed',
            canReply: cleanTurn,
            finalText,
            note: 'Speculative advice only — not an accepted fact or valid predecessor. Convert promising leads into worker assignments.',
          };
          entry.lastResult = result;
          entry.turns.push({ turn: turnNumber, completedAt: now, state: 'completed', finalText });
          entry.error = null;
          entry.activeTaskId = null;
          if (cleanTurn) {
            entry.state = 'idle';
            armIdleTimer(entry);
          } else {
            entry.state = 'completed';
            entry.endedAt = now;
            entry.handle = null;
            unbindSession(entry);
          }
          await settleTask(taskId, 'complete', result);
          return result;
        }

        const stopped = entry.stopRequested || (!timedOut && outcome?.state === 'stopped');
        const state = timedOut ? 'timed-out' : stopped ? 'stopped' : 'failed';
        const errorCode = timedOut
          ? 'EXPLORE_TIMEOUT'
          : stopped
            ? 'STOPPED'
            : (typeof outcome?.error === 'string' && outcome.error ? outcome.error : 'EXPLORE_FAILED');
        const failedResult = {
          ok: false,
          speculative: true,
          exploreId: entry.exploreId,
          ...(taskId ? { taskId } : {}),
          projectId: entry.projectId,
          turn: turnNumber,
          ...(entry.label ? { label: entry.label } : {}),
          agentId: entry.agentId,
          model: copy(entry.model),
          ...(entry.actualModel ? { actualModel: copy(entry.actualModel) } : {}),
          state,
          canReply: false,
          error: errorCode,
          finalText: '',
        };
        entry.state = state;
        entry.error = errorCode;
        entry.endedAt = now;
        entry.activeTaskId = null;
        entry.handle = null;
        unbindSession(entry);
        entry.lastResult = entry.lastResult ?? failedResult;
        entry.turns.push({ turn: turnNumber, completedAt: now, state, error: errorCode });
        await settleTask(taskId, stopped ? 'cancel' : 'fail', stopped ? 'Stopped by math_explore' : errorCode);
        return failedResult;
      } catch (err) {
        if (entry.turnTimer) { clearTimeout(entry.turnTimer); entry.turnTimer = null; }
        const now = Date.now();
        const stopped = entry.stopRequested;
        const state = timedOut ? 'timed-out' : stopped ? 'stopped' : 'failed';
        const errorCode = timedOut
          ? 'EXPLORE_TIMEOUT'
          : stopped
            ? 'STOPPED'
            : (typeof err?.code === 'string' ? err.code : 'EXPLORE_FAILED');
        const failedResult = {
          ok: false,
          speculative: true,
          exploreId: entry.exploreId,
          ...(taskId ? { taskId } : {}),
          projectId: entry.projectId,
          turn: turnNumber,
          ...(entry.label ? { label: entry.label } : {}),
          agentId: entry.agentId,
          model: copy(entry.model),
          state,
          canReply: false,
          error: errorCode,
          finalText: '',
        };
        entry.state = state;
        entry.error = errorCode;
        entry.endedAt = now;
        entry.updatedAt = now;
        entry.activeTaskId = null;
        entry.handle = null;
        unbindSession(entry);
        entry.lastResult = entry.lastResult ?? failedResult;
        entry.turns.push({ turn: turnNumber, completedAt: now, state, error: errorCode });
        await settleTask(taskId, stopped ? 'cancel' : 'fail', stopped ? 'Stopped by math_explore' : errorCode);
        return failedResult;
      }
    })();

    entry.activeJob = job;
    job.catch(() => {});
    return job;
  }

  function formatSummary(entry) {
    return {
      exploreId: entry.exploreId,
      projectId: entry.projectId,
      ...(entry.activeTaskId ? { taskId: entry.activeTaskId } : entry.lastResult?.taskId ? { lastTaskId: entry.lastResult.taskId } : {}),
      ...(entry.label ? { label: entry.label } : {}),
      ...(entry.subgoalId ? { subgoalId: entry.subgoalId } : {}),
      status: entry.state,
      canReply: entry.state === 'idle' && Boolean(entry.handle),
      turn: entry.turn,
      agentId: entry.agentId,
      model: copy(entry.model),
      ...(entry.actualModel ? { actualModel: copy(entry.actualModel) } : {}),
      ...(entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
      startedAt: entry.startedAt,
      updatedAt: entry.updatedAt,
      ...(entry.endedAt ? { endedAt: entry.endedAt } : {}),
      elapsedMs: (entry.endedAt ?? Date.now()) - entry.startedAt,
      hasResult: Boolean(entry.lastResult?.ok),
      ...(entry.error ? { error: entry.error } : {}),
    };
  }

  async function resolveSelection(args, mainAgentId) {
    await profiles.syncRolePrompts?.({ roles: ['explorer'] }).catch(() => null);
    let saved;
    try { saved = await profiles.getExplorerSelection(); }
    catch (err) { throw fail(typeof err?.code === 'string' ? err.code : 'EXPLORER_UNAVAILABLE', 'Explorer role is not configured or unavailable.'); }
    check(
      saved && saved.state === 'available' && typeof saved.agentId === 'string' && saved.agentId
        && (!mainAgentId || saved.agentId !== mainAgentId)
        && saved.model && typeof saved.model.provider === 'string' && typeof saved.model.id === 'string',
      'EXPLORER_UNAVAILABLE',
      'Explorer role identity or model is unconfirmed.',
    );
    const model = args.model ? copy(args.model) : copy(saved.model);
    let thinkingLevel = args.thinkingLevel ?? null;
    if (!thinkingLevel && !args.model && typeof saved.thinkingLevel === 'string' && saved.thinkingLevel.trim()) {
      try {
        const catalog = await sdk.models?.listAvailable?.();
        const rows = Array.isArray(catalog?.models) ? catalog.models : [];
        const matched = rows.find((row) => row?.provider === model.provider && row?.id === model.id);
        thinkingLevel = resolveSavedThinkingLevel(saved.thinkingLevel, matched);
      } catch {
        thinkingLevel = null;
      }
    }
    return {
      agentId: saved.agentId,
      model,
      ...(thinkingLevel ? { thinkingLevel } : {}),
    };
  }

  async function spawn({ projectId, cwd, mainAgentId = null, args }, ctx) {
    check(!disposed, 'EXPLORER_SERVICE_DISPOSED', 'Explorer service is disposed.');
    const map = projectMap(projectId);
    const running = [...map.values()].filter((e) => e.state === 'running');
    check(running.length < maxConcurrentPerProject, 'EXPLORE_CONCURRENCY_LIMIT',
      `At most ${maxConcurrentPerProject} explorer runs may execute concurrently per project.`);

    const open = [...map.values()].filter((e) => e.state === 'running' || e.state === 'idle');
    if (open.length >= maxOpenPerProject) {
      const oldestIdle = open
        .filter((e) => e.state === 'idle')
        .sort((a, b) => a.updatedAt - b.updatedAt)[0];
      if (oldestIdle) await closeIdle(oldestIdle);
    }

    const selection = await resolveSelection(args, mainAgentId);
    await ensureExplorerFullToolMode(selection.agentId);
    const exploreId = `exp-${randomUUID().slice(0, 12)}`;
    const turnTimeoutMs = args.timeoutSeconds ? args.timeoutSeconds * 1000 : defaultTimeoutMs;
    const taskId = await openTask(ctx, { projectId, exploreId, label: args.label, turn: 1 });
    const prompt = buildExplorerPrompt({ projectId, label: args.label, subgoalId: args.subgoalId ?? null, task: args.task, turn: 1 });
    const now = Date.now();
    const binding = {
      exploreId,
      projectId,
      subgoalId: args.subgoalId ?? null,
      agentId: selection.agentId,
      sessionId: null,
      sessionPath: null,
      active: true,
    };

    let handle;
    try {
      const sessionTitle = formatExplorerSessionTitle({ projectId, subgoalId: args.subgoalId ?? null, label: args.label, task: args.task, exploreId });
      handle = sessions.start({
        role: 'explorer',
        turnMode: 'controlled',
        selection,
        cwd,
        kind: `math-explore:${projectId}:${exploreId}`,
        ...(sessionTitle ? { title: sessionTitle } : {}),
        toolNames: EXPLORE_TOOL_NAMES,
        prompt,
        deadlineAt: now + Math.max(sessionLifetimeMs, turnTimeoutMs + 60_000),
        onBound: async (actual) => {
          if (actual?.sessionId) binding.sessionId = actual.sessionId;
          if (typeof actual?.sessionPath === 'string' && actual.sessionPath) {
            binding.sessionPath = actual.sessionPath;
            if (binding.active && !disposed) sessionBindings.set(actual.sessionPath, binding);
          }
          return { ok: true };
        },
      });
    } catch (err) {
      binding.active = false;
      if (binding.sessionPath && sessionBindings.get(binding.sessionPath) === binding) sessionBindings.delete(binding.sessionPath);
      await settleTask(taskId, 'fail', typeof err?.code === 'string' ? err.code : 'EXPLORE_START_FAILED');
      throw err;
    }

    const entry = {
      exploreId,
      projectId,
      label: args.label ?? null,
      subgoalId: args.subgoalId ?? null,
      agentId: selection.agentId,
      model: copy(selection.model),
      actualModel: null,
      ...(selection.thinkingLevel ? { thinkingLevel: selection.thinkingLevel } : {}),
      sessionId: binding.sessionId,
      binding,
      state: 'running',
      turn: 1,
      startedAt: now,
      updatedAt: now,
      endedAt: null,
      error: null,
      stopRequested: false,
      activeTaskId: taskId,
      activeJob: null,
      turnTimer: null,
      idleTimer: null,
      handle,
      lastResult: null,
      turns: [],
    };
    remember(entry);
    trackTurn(entry, taskId, 1, turnTimeoutMs);

    return {
      ok: true,
      async: true,
      speculative: true,
      status: 'running',
      exploreId,
      ...(taskId ? { taskId } : {}),
      projectId,
      turn: 1,
      agentId: selection.agentId,
      model: copy(selection.model),
      ...(selection.thinkingLevel ? { thinkingLevel: selection.thinkingLevel } : {}),
      ...(entry.label ? { label: entry.label } : {}),
      ...(entry.subgoalId ? { subgoalId: entry.subgoalId } : {}),
      hint: taskId
        ? `Explorer started in background (exploreId: ${exploreId}, taskId: ${taskId}). Speculative results will arrive automatically on the next turn; continue other work or end your turn without busy-polling. Follow up later with math_explore({action:"reply", exploreId:"${exploreId}", task:"..."}) only if needed.`
        : `Explorer started in background (exploreId: ${exploreId}). Inspect progress on demand via math_explore({action:"status"|"result", exploreId:"${exploreId}"}).`,
    };
  }

  async function reply({ projectId, args }, ctx) {
    check(!disposed, 'EXPLORER_SERVICE_DISPOSED', 'Explorer service is disposed.');
    const map = projectMap(projectId);
    const entry = map.get(args.exploreId);
    check(entry, 'EXPLORE_NOT_FOUND', `Unknown explorer ${args.exploreId} in project ${projectId}.`);
    check(entry.state !== 'running', 'EXPLORE_BUSY', `Explorer ${args.exploreId} is still running; wait for it to finish before replying.`);
    check(entry.state === 'idle' && entry.handle, 'EXPLORE_SESSION_CLOSED',
      `Explorer ${args.exploreId} is ${entry.state} and cannot accept follow-ups; use action:"spawn" for a new question.`);

    const running = [...map.values()].filter((e) => e.state === 'running');
    check(running.length < maxConcurrentPerProject, 'EXPLORE_CONCURRENCY_LIMIT',
      `At most ${maxConcurrentPerProject} explorer runs may execute concurrently per project.`);

    clearTimers(entry);
    const nextTurn = entry.turn + 1;
    const turnTimeoutMs = args.timeoutSeconds ? args.timeoutSeconds * 1000 : defaultTimeoutMs;
    const taskId = await openTask(ctx, { projectId, exploreId: entry.exploreId, label: entry.label, turn: nextTurn });
    const prompt = buildExplorerPrompt({ projectId, label: entry.label, subgoalId: entry.subgoalId, task: args.task, turn: nextTurn, isFollowUp: true });

    entry.state = 'running';
    entry.turn = nextTurn;
    entry.updatedAt = Date.now();
    entry.error = null;

    try {
      await entry.handle.resume(prompt);
    } catch (err) {
      entry.state = 'failed';
      entry.error = typeof err?.code === 'string' ? err.code : 'EXPLORE_REPLY_FAILED';
      entry.endedAt = Date.now();
      entry.handle = null;
      unbindSession(entry);
      await settleTask(taskId, 'fail', entry.error);
      throw err;
    }

    trackTurn(entry, taskId, nextTurn, turnTimeoutMs);
    return {
      ok: true,
      async: true,
      speculative: true,
      status: 'running',
      exploreId: entry.exploreId,
      ...(taskId ? { taskId } : {}),
      projectId,
      turn: nextTurn,
      agentId: entry.agentId,
      model: copy(entry.model),
      ...(entry.label ? { label: entry.label } : {}),
      hint: taskId
        ? `Follow-up sent to explorer ${entry.exploreId} (turn ${nextTurn}, taskId: ${taskId}). Results arrive automatically on the next turn.`
        : `Follow-up sent to explorer ${entry.exploreId} (turn ${nextTurn}). Inspect via math_explore({action:"status"|"result", exploreId:"${entry.exploreId}"}).`,
    };
  }

  function status({ projectId, args }) {
    const map = projectMap(projectId);
    if (args.exploreId) {
      const entry = map.get(args.exploreId);
      check(entry, 'EXPLORE_NOT_FOUND', `Unknown explorer ${args.exploreId} in project ${projectId}.`);
      return formatSummary(entry);
    }
    const items = [...map.values()].map(formatSummary).reverse();
    return {
      projectId,
      activeCount: items.filter((i) => i.status === 'running').length,
      idleCount: items.filter((i) => i.status === 'idle').length,
      items,
    };
  }

  function result({ projectId, args }) {
    const map = projectMap(projectId);
    const entry = map.get(args.exploreId);
    check(entry, 'EXPLORE_NOT_FOUND', `Unknown explorer ${args.exploreId} in project ${projectId}.`);
    if (entry.state === 'running' && !entry.lastResult) {
      return {
        ok: true,
        speculative: true,
        exploreId: entry.exploreId,
        projectId,
        status: 'running',
        turn: entry.turn,
        ready: false,
        hint: 'Explorer is still running; wait for automatic background delivery or check again later.',
      };
    }
    return {
      ...(entry.lastResult ? copy(entry.lastResult) : {
        ok: false,
        speculative: true,
        exploreId: entry.exploreId,
        projectId,
        state: entry.state,
        error: entry.error || 'EXPLORE_NO_RESULT',
        finalText: '',
      }),
      status: entry.state,
      canReply: entry.state === 'idle' && Boolean(entry.handle),
      completedTurns: entry.turns.length,
    };
  }

  async function stopOne(entry) {
    clearTimers(entry);
    unbindSession(entry);
    if (entry.state === 'running') {
      entry.stopRequested = true;
      const handle = entry.handle;
      try { await handle?.stop(); } catch { /* ignore */ }
      try { await entry.activeJob; } catch { /* ignore */ }
      return { exploreId: entry.exploreId, status: entry.state };
    }
    if (entry.state === 'idle') {
      await closeIdle(entry);
      return { exploreId: entry.exploreId, status: entry.state };
    }
    return { exploreId: entry.exploreId, status: entry.state };
  }

  async function stop({ projectId, args }) {
    const map = projectMap(projectId);
    if (args.exploreId) {
      const entry = map.get(args.exploreId);
      check(entry, 'EXPLORE_NOT_FOUND', `Unknown explorer ${args.exploreId} in project ${projectId}.`);
      const res = await stopOne(entry);
      return { ok: true, projectId, ...res };
    }
    const stoppedIds = [], closedIds = [];
    for (const entry of map.values()) {
      if (entry.state === 'running') {
        await stopOne(entry);
        stoppedIds.push(entry.exploreId);
      } else if (entry.state === 'idle') {
        await stopOne(entry);
        closedIds.push(entry.exploreId);
      }
    }
    return { ok: true, projectId, stoppedIds, closedIds };
  }

  async function stopProject(projectId) {
    if (!entriesByProject.has(projectId)) return { ok: true, projectId, stoppedIds: [], closedIds: [] };
    return stop({ projectId, args: {} });
  }

  async function invoke({ projectId, cwd, mainAgentId = null, args }, ctx) {
    const normalized = validateExploreInput(args, { errorCode: 'PROJECT_INVALID_INPUT' });
    const { action } = normalized;
    if (action === 'spawn') return spawn({ projectId, cwd, mainAgentId, args: normalized }, ctx);
    if (action === 'reply') return reply({ projectId, args: normalized }, ctx);
    if (action === 'status' || action === 'list') return status({ projectId, args: normalized });
    if (action === 'result') return result({ projectId, args: normalized });
    if (action === 'stop') return stop({ projectId, args: normalized });
    throw fail('PROJECT_INVALID_INPUT', `Unsupported math_explore action: ${action}`);
  }

  async function dispose() {
    disposed = true;
    const jobs = [];
    for (const map of entriesByProject.values()) {
      for (const entry of map.values()) {
        jobs.push(stopOne(entry).catch(() => {}));
      }
    }
    await Promise.allSettled(jobs);
    sessionBindings.clear();
    entriesByProject.clear();
  }

  return Object.freeze({ invoke, stopProject, resolveSession, dispose });
}
