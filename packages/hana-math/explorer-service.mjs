import { randomUUID } from 'node:crypto';
import { readCursorSchema, readPages } from './read-pages.mjs';
import { message, referenceText, substitute } from './messages.mjs';
import templates from './messages.generated.mjs';
import { NATIVE_WEB_TOOLS } from './native-literature.mjs';
import { formatExplorerSessionTitle } from './session-naming.mjs';

export const EXPLORE_TOOL = 'math_explore';
export const EXPLORE_ACTIONS = Object.freeze(['spawn', 'reply', 'status', 'result', 'stop', 'list']);
export const EXPLORE_APP_READ_TOOLS = Object.freeze([
  'math_material_read',
  'fact_graph_map',
  'fact_search',
  'fact_get',
  'graph_neighbors',
  'gm_recent',
  'gm_search',
  'gm_get',
  'math_subgoal_read',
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
export const EXPLORE_TOOL_NAMES = Object.freeze([...NATIVE_WEB_TOOLS, ...EXPLORE_APP_READ_TOOLS]);

export const DEFAULT_EXPLORE_TIMEOUT_MS = 30 * 60 * 1000;
export const MIN_EXPLORE_TIMEOUT_SECONDS = 60;
export const MAX_EXPLORE_TIMEOUT_SECONDS = 1800;
const DEFAULT_IDLE_TTL_MS = 20 * 60 * 1000;
const DEFAULT_SESSION_LIFETIME_MS = 120 * 60 * 1000;
const DEFAULT_MAX_CONCURRENT_PER_PROJECT = 4;
const DEFAULT_MAX_OPEN_PER_PROJECT = 6;
const MAX_HISTORY_PER_PROJECT = 50;
const MAX_TASK_BYTES = 128 * 1024;
const MAX_LABEL_CHARS = 128;
const EXPLORE_ID = /^exp-[a-z0-9][a-z0-9-]{0,60}$/;
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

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
  status: Object.freeze(['action', 'cursor', 'exploreId']),
  result: Object.freeze(['action', 'cursor', 'exploreId']),
  stop: Object.freeze(['action', 'exploreId']),
  list: Object.freeze(['action', 'cursor']),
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
    `Choose an action from ${EXPLORE_ACTIONS.join(', ')}.`,
  );
  const action = input.action;
  const allowed = EXPLORE_ALLOWED_BY_ACTION[action];
  const out = { action };

  for (const [rawKey, rawVal] of Object.entries(input)) {
    if (rawKey === 'action') continue;
    if (rawVal === null || rawVal === undefined) continue;
    const key = Object.hasOwn(EXPLORE_KEY_ALIASES, rawKey) ? EXPLORE_KEY_ALIASES[rawKey] : rawKey;
    check(allowed.includes(key), errorCode, `unsupported field(s) [${key}] for ${action}.`);
    if (Object.hasOwn(out, key) && JSON.stringify(out[key]) !== JSON.stringify(rawVal)) {
      throw fail(errorCode, `conflicting values for ${key}.`);
    }
    out[key] = rawVal;
  }

  if (Object.hasOwn(out, 'cursor')) {
    check(typeof out.cursor === 'string' && out.cursor.length <= readCursorSchema.maxLength
      && new RegExp(readCursorSchema.pattern).test(out.cursor), errorCode, 'Use the nextCursor from the same consultation read.');
  }
  if (action === 'spawn' || action === 'reply') {
    check(
      typeof out.task === 'string' && out.task.isWellFormed() && !out.task.includes('\0')
        && out.task.trim().length > 0 && Buffer.byteLength(out.task) <= MAX_TASK_BYTES,
      errorCode,
      'task must be a non-empty string of at most 128 KiB.',
    );
  }
  if (action === 'reply' || action === 'result' || Object.hasOwn(out, 'exploreId')) {
    check(
      typeof out.exploreId === 'string' && EXPLORE_ID.test(out.exploreId),
      errorCode,
      'exploreId must be a valid exp-... ID.',
    );
  }
  if (Object.hasOwn(out, 'label')) {
    check(
      typeof out.label === 'string' && out.label.isWellFormed() && !/[\x00-\x1f\x7f]/.test(out.label)
        && out.label.trim().length > 0 && out.label.trim().length <= MAX_LABEL_CHARS,
      errorCode,
      `label must be a single-line string (1..${MAX_LABEL_CHARS} chars).`,
    );
    out.label = out.label.trim();
  }
  if (Object.hasOwn(out, 'subgoalId')) {
    check(
      typeof out.subgoalId === 'string' && SUBGOAL_ID.test(out.subgoalId.trim()),
      errorCode,
      'subgoalId must be a valid sg-... ID.',
    );
    out.subgoalId = out.subgoalId.trim();
  }
  if (Object.hasOwn(out, 'model')) {
    check(
      plain(out.model) && Object.keys(out.model).every((k) => k === 'provider' || k === 'id')
        && typeof out.model.provider === 'string' && out.model.provider.trim().length > 0 && out.model.provider.length <= 256 && !/[\x00-\x1f\x7f]/.test(out.model.provider)
        && typeof out.model.id === 'string' && out.model.id.trim().length > 0 && out.model.id.length <= 256 && !/[\x00-\x1f\x7f]/.test(out.model.id),
      errorCode,
      'model must be {provider, id} with non-empty strings.',
    );
    out.model = { provider: out.model.provider.trim(), id: out.model.id.trim() };
  }
  if (Object.hasOwn(out, 'thinkingLevel')) {
    check(
      typeof out.thinkingLevel === 'string' && out.thinkingLevel.trim().length > 0
        && out.thinkingLevel.length <= 128 && !/[\x00-\x1f\x7f]/.test(out.thinkingLevel)
        && out.thinkingLevel.trim() !== 'auto',
      errorCode,
      'thinkingLevel must be a non-empty level string (omit instead of "auto").',
    );
    out.thinkingLevel = out.thinkingLevel.trim();
  }
  if (Object.hasOwn(out, 'timeoutSeconds')) {
    check(
      Number.isInteger(out.timeoutSeconds) && out.timeoutSeconds >= MIN_EXPLORE_TIMEOUT_SECONDS
        && out.timeoutSeconds <= MAX_EXPLORE_TIMEOUT_SECONDS,
      errorCode,
      `timeoutSeconds must be an integer between ${MIN_EXPLORE_TIMEOUT_SECONDS} and ${MAX_EXPLORE_TIMEOUT_SECONDS}.`,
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

function question(entry, task, references = []) {
  const { projectId, label, subgoalId, turn } = entry;
  const focus = [subgoalId && 'Subgoal ' + subgoalId, label].filter(Boolean).join(' · ');
  const template = templates.E1[turn === 1 ? 0 : 1];
  const prompt = substitute(focus ? template : template.replace(' · {{focus}}', ''),
    { projectId, focus, turn, question: task, followUp: task }, 'E1');
  if (!entry.tools.includes('math_reference_read')) return prompt;
  const rows = references.map(ref => referenceText([ref]));
  const additions = rows.filter(row => !entry.references.includes(row));
  entry.references = rows;
  return additions.length ? prompt + '\n\n' + additions.join('\n') : prompt;
}

function summary(entry) {
  return {
    exploreId: entry.exploreId,
    ...(entry.label && { label: entry.label }),
    ...(entry.subgoalId && { subgoalId: entry.subgoalId }),
    turn: entry.turn, status: entry.state, canReply: entry.state === 'idle',
    hasResult: Boolean(entry.answer),
    ...(entry.error && { error: entry.error }),
    ...(entry.settlementUnconfirmed && { settlement: 'unconfirmed' }),
  };
}

const noAssessment = turn => `No assessment was returned for turn ${turn}.`;

function result(entry) {
  const { answer, turn, state, exploreId } = entry;
  if (!answer) {
    return { ...summary(entry), ready: false, hint: state === 'running'
      ? 'The consultation is running. No answer is available yet.'
      : noAssessment(turn) };
  }
  const notes = [];
  if (turn !== answer.turn) {
    notes.push(state === 'running'
      ? `The latest response is from turn ${answer.turn}. Turn ${turn} is still running.`
      : `Turn ${turn} ended with status ${state}. The available advice is from turn ${answer.turn}, not an answer to the follow-up.`);
  }
  if (!answer.complete) notes.push(`The assessment for turn ${answer.turn} may be incomplete. Its final qualifications may be missing.`);
  if (!notes.length) notes.push(message('E1', { exploreId, turn, advice: '' }, 2).trimEnd());
  return {
    exploreId, status: state, canReply: state === 'idle', speculative: true,
    turn: answer.turn, ...(turn !== answer.turn && { requestedTurn: turn }),
    warning: notes.join('\n'), finalText: answer.text,
  };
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
    if (!entry.binding) return;
    sessionBindings.delete(entry.binding.sessionPath);
    entry.binding = null;
  }

  function resolveSession(sessionPath) {
    if (disposed || typeof sessionPath !== 'string' || !sessionPath) return null;
    return sessionBindings.get(sessionPath) ?? null;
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

  async function settleTask(entry, taskId, turn, mode, payload) {
    if (!taskId) return;
    try {
      const receipt = await sdk.tasks[mode](taskId, payload);
      const expected = { cancel: 'canceled', complete: 'completed', fail: 'failed' }[mode];
      if (receipt?.taskId === taskId && receipt.status === expected) return;
    } catch {}
    if (entry.turn === turn) entry.settlementUnconfirmed = true;
    try { await sdk.logger?.warn?.('Explorer task settlement unconfirmed', { exploreId: entry.exploreId, turn, taskId }); }
    catch {}
  }

  async function closeIdle(entry) {
    clearTimers(entry);
    unbindSession(entry);
    entry.state = 'closed';
    const handle = entry.handle;
    entry.handle = null;
    try {
      const ended = await handle.complete().catch(() => handle.stop());
      if (ended.cleanupPending) entry.settlementUnconfirmed = true;
    } catch {
      entry.settlementUnconfirmed = true;
    }
  }

  function armIdleTimer(entry) {
    if (idleTtlMs <= 0) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      void closeIdle(entry);
    }, idleTtlMs);
    entry.idleTimer.unref?.();
  }

  async function openTask(ctx, { projectId, exploreId, label, turn }) {
    if (typeof sdk?.tasks?.create !== 'function' || typeof ctx?.callToken !== 'string' || !ctx.callToken) return null;
    const title = `Explorer · ${label || exploreId}` + (turn > 1 ? ` (turn ${turn})` : '');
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

  function resultPage(entry, sessionPath, args = { action: 'result', exploreId: entry.exploreId }) {
    return readPages([EXPLORE_TOOL, entry.projectId, sessionPath], args, () => result(entry));
  }

  async function trackTurn(entry, taskId, sessionPath, timeoutMs) {
    const { handle, turn } = entry;
    let timedOut = false;
    entry.turnTimer = setTimeout(() => {
      timedOut = true;
      unbindSession(entry);
      void handle.stop().catch(() => {});
    }, timeoutMs);
    entry.turnTimer.unref?.();
    let outcome;
    try { outcome = await handle.nextTurn(); }
    catch { outcome = { state: 'failed' }; }
    clearTimers(entry);
    const idle = outcome?.state === 'running' && outcome.turnEnded === true;
    if (!entry.stopRequested && !timedOut && (idle || outcome?.state === 'completed') && outcome.finalText?.trim()) {
      entry.answer = { turn, text: outcome.finalText, complete: outcome.modelStopReason === 'stop' };
      if (idle) {
        entry.state = 'idle';
        entry.updatedAt = Date.now();
        armIdleTimer(entry);
      } else {
        entry.state = 'completed';
        entry.handle = null;
        unbindSession(entry);
      }
      if (!taskId) return;
      const page = await resultPage(entry, sessionPath);
      return settleTask(entry, taskId, turn, 'complete', page);
    }

    if (outcome?.cleanupPending) entry.settlementUnconfirmed = true;
    const stopped = entry.stopRequested || outcome?.state === 'stopped';
    entry.state = timedOut ? 'timed-out' : stopped ? 'stopped' : 'failed';
    entry.error = timedOut ? 'EXPLORE_TIMEOUT' : stopped ? 'STOPPED' : 'EXPLORE_FAILED';
    entry.handle = null;
    unbindSession(entry);
    await settleTask(entry, taskId, turn, entry.state === 'stopped' ? 'cancel' : 'fail',
      noAssessment(turn));
  }

  async function resolveSelection(args, mainAgentId) {
    await profiles.syncRolePrompts?.({ roles: ['explorer'] }).catch(() => null);
    const saved = await profiles.getExplorerSelection();
    check(saved?.state === 'available' && saved.agentId !== mainAgentId, 'EXPLORER_UNAVAILABLE');
    let status = await profiles.getRoleToolStatus('explorer');
    check(status.agentId === saved.agentId && status.appEnabled, 'EXPLORER_UNAVAILABLE');
    if (status.resolvedMode !== 'full') {
      const update = await profiles.setRoleToolMode('explorer', saved.agentId, 'full');
      status = update.status;
    }
    const tools = Object.freeze(EXPLORE_TOOL_NAMES.filter(name => !status.disabledTools.includes(name)));
    const model = args.model ?? saved.model;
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
    return { selection: { agentId: saved.agentId, model, ...(thinkingLevel && { thinkingLevel }) }, tools };
  }

  function checkCapacity(map) {
    const running = [...map.values()].filter(e => e.state === 'running').length;
    check(running < maxConcurrentPerProject, 'EXPLORE_CONCURRENCY_LIMIT');
  }

  async function ask(entry, { args, cwd, beforeTurn }, ctx, selection) {
    clearTimers(entry);
    entry.state = 'running';
    entry.turn++;
    entry.settlementUnconfirmed = false;
    const { projectId, exploreId, label, subgoalId, turn } = entry;
    const timeoutMs = args.timeoutSeconds ? args.timeoutSeconds * 1000 : defaultTimeoutMs;
    const taskId = await openTask(ctx, entry);
    try {
      const references = await beforeTurn?.();
      check(!disposed && !entry.stopRequested, 'EXPLORE_SESSION_CLOSED');
      const prompt = question(entry, args.task, references);
      if (selection) {
        const title = formatExplorerSessionTitle({ projectId, subgoalId, label, task: args.task, exploreId });
        entry.handle = sessions.start({
          role: 'explorer', turnMode: 'controlled', selection, cwd,
          kind: `math-explore:${projectId}:${exploreId}`, ...(title && { title }),
          toolNames: entry.tools, prompt,
          deadlineAt: Date.now() + Math.max(sessionLifetimeMs, timeoutMs + 60_000),
          onBound: async ({ sessionId, sessionPath }) => {
            check(sessionId && sessionPath && !entry.stopRequested && !disposed, 'EXPLORER_SESSION_INACTIVE');
            entry.binding = Object.freeze({ sessionId, sessionPath, projectId, exploreId,
              ...(subgoalId && { subgoalId }), agentId: selection.agentId, tools: entry.tools });
            sessionBindings.set(sessionPath, entry.binding);
            return { ok: true };
          },
        });
      } else {
        await entry.handle.resume(prompt);
      }
    } catch (err) {
      entry.state = entry.stopRequested ? 'stopped' : 'failed';
      entry.error = entry.stopRequested ? 'STOPPED' : selection ? 'EXPLORE_START_FAILED' : 'EXPLORE_REPLY_FAILED';
      unbindSession(entry);
      await entry.handle?.stop().catch(() => {});
      entry.handle = null;
      await settleTask(entry, taskId, turn, entry.stopRequested ? 'cancel' : 'fail', noAssessment(turn));
      if (err?.code === 'PROJECT_TOOL_DENIED' || err?.code === 'EXPLORE_SESSION_CLOSED') throw err;
      throw fail(entry.error);
    }
    entry.activeJob = trackTurn(entry, taskId, ctx.sessionPath, timeoutMs);
    const receipt = turn === 1
      ? `Consultation ${exploreId} started. You can continue other work or end this turn.`
      : `Follow-up accepted for ${exploreId}, turn ${turn}.`;
    return { ...summary(entry), ok: true, async: true, speculative: true,
      hint: taskId ? receipt : `Automatic delivery is unavailable. Check result for ${exploreId}.` };
  }

  async function spawn(request, ctx) {
    const { projectId, mainAgentId, args } = request;
    let selected;
    try { selected = await resolveSelection(args, mainAgentId); }
    catch { throw fail('EXPLORER_UNAVAILABLE'); }
    check(!disposed, 'EXPLORER_SERVICE_DISPOSED');
    const map = projectMap(projectId);
    checkCapacity(map);
    const open = [...map.values()].filter(e => e.state === 'running' || e.state === 'idle');
    if (open.length >= maxOpenPerProject) {
      const oldestIdle = open.filter(e => e.state === 'idle').sort((a, b) => a.updatedAt - b.updatedAt)[0];
      check(oldestIdle, 'EXPLORE_CONCURRENCY_LIMIT');
      void closeIdle(oldestIdle);
    }
    const entry = {
      projectId, exploreId: `exp-${randomUUID().slice(0, 12)}`, label: args.label, subgoalId: args.subgoalId,
      tools: selected.tools, references: [], state: 'running', turn: 0, answer: null,
      handle: null, stopRequested: false, binding: null,
    };
    remember(entry);
    return ask(entry, request, ctx, selected.selection);
  }

  function status(map, entry) {
    if (entry) return summary(entry);
    const items = [...map.values()].map(summary).reverse();
    return {
      activeCount: items.filter(i => i.status === 'running').length,
      idleCount: items.filter(i => i.status === 'idle').length,
      items,
    };
  }

  async function stopOne(entry) {
    if (entry.state === 'running') {
      entry.stopRequested = true;
      unbindSession(entry);
      try {
        await entry.handle?.stop();
        await entry.activeJob;
      } catch {
        entry.settlementUnconfirmed = true;
      }
    } else if (entry.state === 'idle') {
      await closeIdle(entry);
    }
    const pending = entry.settlementUnconfirmed || entry.state === 'running';
    return { exploreId: entry.exploreId, status: entry.state, ...(pending && { settlement: 'unconfirmed' }) };
  }

  async function stopProject(projectId) {
    const open = [...(entriesByProject.get(projectId)?.values() ?? [])].filter(entry => ['running', 'idle'].includes(entry.state));
    const outcomes = await Promise.all(open.map(stopOne));
    const stoppedIds = [], closedIds = [], unconfirmedIds = [];
    for (const item of outcomes) {
      if (item.settlement) unconfirmedIds.push(item.exploreId);
      else if (item.status === 'closed') closedIds.push(item.exploreId);
      else if (item.status === 'stopped') stoppedIds.push(item.exploreId);
    }
    return { ok: true, stoppedIds, closedIds, ...(unconfirmedIds.length && { unconfirmedIds,
      hint: 'Check the remaining consultations in status before requesting another stop.' }) };
  }

  async function invoke(request, ctx) {
    check(!disposed, 'EXPLORER_SERVICE_DISPOSED');
    const { projectId } = request;
    const args = validateExploreInput(request.args, { errorCode: 'PROJECT_INVALID_INPUT' });
    if (args.action === 'spawn') {
      check(request.allowOverrides || !(args.model || args.thinkingLevel), 'POOL_LEGACY_DENIED');
      return spawn({ ...request, args }, ctx);
    }
    const map = projectMap(projectId);
    const entry = map.get(args.exploreId);
    if (args.exploreId) check(entry, 'EXPLORE_NOT_FOUND');
    switch (args.action) {
      case 'reply':
        check(entry.state !== 'running', 'EXPLORE_BUSY');
        check(entry.state === 'idle', 'EXPLORE_SESSION_CLOSED');
        checkCapacity(map);
        return ask(entry, { ...request, args }, ctx);
      case 'status':
      case 'list':
        return readPages([EXPLORE_TOOL, projectId, ctx.sessionPath], args, () => status(map, entry));
      case 'result':
        return resultPage(entry, ctx.sessionPath, args);
      case 'stop':
        return entry ? { ok: true, ...await stopOne(entry) } : stopProject(projectId);
    }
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
