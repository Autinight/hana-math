import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readResearchSessionInfo, readFastSessionInfo } from './research-session-info.mjs';
import { isNativeResearchTool, requestsNativeLiterature } from './native-literature.mjs';
import { AppSdkError } from './sdk/app-contract/sdk-error.js';
import { APP_SDK_BUS_METHODS } from './sdk/app-contract/bus-requests.js';
import { APP_GRANTABLE_CAPABILITIES } from './sdk/app-grantable-capabilities.js';
import { validateWorkerSelection } from './worker-selection.mjs';
import { isPreparedToolSelectionError, recoverFreshToolSelection, UNSAFE_TOOLS } from './prepared-tool-selection.mjs';
import { enqueueSessionTitleUpdate } from './session-naming.mjs';
import { matchesWorkerTools, sameToolNames } from './worker-context.mjs';

const APP = 'hana-math';
const CONTROL_MS = 10000;
const ACTIVE = new Set(['preparing', 'running']);
const REFERENCE_VERIFIER_TOOLS = Object.freeze(['web_search', 'web_fetch']);
const copy = (value) => structuredClone(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 256) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
function failure(code) { return Object.assign(new Error(code), { code }); }
function check(condition, code) { if (!condition) throw failure(code); }
const safeCode = (value) => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : null;
const member = (values, value) => typeof value === 'string' && values.has(value) ? value : null;
const SDK_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const SDK_OPERATIONS = new Set([
  ...Object.entries(APP_SDK_BUS_METHODS).flatMap(([domain, methods]) => Object.entries(methods).flatMap(([name, verb]) => [`${domain}.${name}`, verb])),
  'bus.subscribe', 'tools.list', 'resources.stage',
  ...['registerHandler', 'create', 'schedule', 'unschedule', 'get', 'list', 'listSchedules', 'complete', 'fail', 'getDelivery'].map((name) => `tasks.${name}`),
]);
const PHASES = new Set(['queued', 'model-catalog', 'tool-catalog', 'session-create', 'binding', 'tool-selection', 'subscribe', 'send', 'awaiting-agent-end', 'awaiting-feedback', 'finalizing', 'completed', 'failed', 'stopped', 'timed-out']);
const SEND_STATES = new Set(['not-sent', 'pending', 'accepted', 'rejected', 'unconfirmed']);
const SESSION_INFO_REASONS = new Set([
  'get.invalid', 'get.missing', 'list.invalid', 'list.missing', 'list.duplicate', 'list.kind', 'list.lifecycle',
  ...['sessionId', 'ownerPluginId', 'visibility', 'namespace', 'agentId', 'cwd', 'path'].flatMap(key => [`get.${key}`, `list.${key}`]),
  ...['agentId', 'cwd', 'path', 'kind', 'lifecycle'].map(key => `binding.${key}`),
]);
const STOP_REASONS = new Set(['stop', 'length', 'toolUse', 'error', 'aborted']);
function own(value, key) { return object(value) ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined; }
function codeOf(error) { return safeCode(own(error, 'code')) || 'HOST_OPERATION_FAILED'; }
// Diagnostics only, never an authorization decision. Unknown fields/values are
// omitted or null; do not inspect messages, causes, details or validation bodies.
export function researchSdkErrorInfo(value) {
  if (!object(value)) return null;
  return { code: safeCode(own(value, 'code')), operation: member(SDK_OPERATIONS, own(value, 'operation')),
    kind: member(SDK_KINDS, own(value, 'kind')), capability: member(APP_GRANTABLE_CAPABILITIES, own(value, 'capability')) };
}
export function researchSessionDiagnostics(value) {
  const agentId = own(value, 'agentId'), actual = own(value, 'actualModel');
  const modelPart = (v) => text(v, 256) && v.trim().length > 0 && v.isWellFormed()
    && !/[\x7f-\x9f\\]/.test(v) && !v.includes('://') && !/^(?:\/|\.\.?\/|[A-Za-z]:\/)/.test(v.trim());
  const provider = own(actual, 'provider'), id = own(actual, 'id');
  const sessionInfoReason = member(SESSION_INFO_REASONS, own(value, 'sessionInfoReason'));
  return { agentId: typeof agentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(agentId) ? agentId : null,
    error: safeCode(own(value, 'error')), sendState: member(SEND_STATES, own(value, 'sendState')),
    ...(sessionInfoReason && { sessionInfoReason }),
    modelStopReason: member(STOP_REASONS, own(value, 'modelStopReason')), phase: member(PHASES, own(value, 'phase')),
    failurePhase: member(PHASES, own(value, 'failurePhase')), sdkError: researchSdkErrorInfo(own(value, 'sdkError')),
    // A create receipt is not evidence that inference began or succeeded.
    actualModel: modelPart(provider) && modelPart(id) ? { provider, id } : null,
    ...(text(own(value, 'thinkingLevel')) ? { thinkingLevel: own(value, 'thinkingLevel') } : {}),
    ...(text(own(value, 'reportedThinkingLevel')) || own(value, 'reportedThinkingLevel') === null
      ? { reportedThinkingLevel: own(value, 'reportedThinkingLevel') } : {}),
    ...(object(value) && Object.hasOwn(value, 'modelTurn') ? { modelTurn: Number.isSafeInteger(own(value, 'modelTurn')) && own(value, 'modelTurn') > 0 ? own(value, 'modelTurn') : null } : {}),
    ...(object(value) && Object.hasOwn(value, 'turnEnded') ? { turnEnded: typeof own(value, 'turnEnded') === 'boolean' ? own(value, 'turnEnded') : null } : {}) };
}
function ok(value) { check(value && value.ok !== false && !value.error, 'HOST_OPERATION_FAILED'); return value; }
function deferred() { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; }
function confirmTools(value, sessionId, requested, previous) {
  ok(value);
  const deferred = value.effective === 'next-turn';
  const target = deferred ? value.pendingToolNames : value.toolNames;
  check(value.sessionId === sessionId && (deferred
    ? previous && (sameToolNames(value.toolNames, previous.resolved)
      || Boolean(previous.pendingToolNames) && sameToolNames(value.toolNames, previous.pendingToolNames))
    : value.effective === 'current' && value.pendingToolNames === null)
    && Array.isArray(target) && target.length === requested.length && new Set(target).size === target.length
    && requested.filter(isNativeResearchTool).every(name => target.includes(name))
    && target.every(name => text(name) && !UNSAFE_TOOLS.has(name.toLowerCase())), 'TOOL_SELECTION_UNCONFIRMED');
  return { requested: [...requested], resolved: [...value.toolNames], effective: value.effective, pendingToolNames: deferred ? [...target] : null };
}
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(failure('CONTROL_TIMEOUT')), CONTROL_MS); })]); }
  finally { clearTimeout(timer); }
}
const SESSION_GONE_CODES = new Set([
  'SESSION_NOT_FOUND', 'NOT_FOUND',
  'session_not_found', 'session_manifest_not_found', 'ENOENT',
]);
function escapeRegex(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
export function isSessionGoneError(error, sessionId = null) {
  if (typeof error?.code === 'string' && SESSION_GONE_CODES.has(error.code)) return true;
  if (error?.code === 'session_locator_not_active') {
    if (typeof error?.lifecycle === 'string') return ['archived', 'deleted'].includes(error.lifecycle);
    return typeof error?.message === 'string' && /\bcurrent lifecycle is (?:archived|deleted)\b/i.test(error.message);
  }
  if (error?.code === 'SESSION_INFO_INVALID' && error?.sessionInfoReason === 'get.missing') return true;
  if (typeof error?.message !== 'string') return false;
  if (error?.code && error.code !== 'APP_HOST_ERROR') return false;
  const trimmed = error.message.trim();
  // Real Hana Server 1.6.74-beta errors when a session is missing, deleted, archived, or has no disk file.
  if (/^session:[a-z-]+:\s+(?:sessionId could not be resolved to a current locator|session identity is unavailable)$/i.test(trimmed)) return true;
  if (/^(?:[a-zA-Z0-9_:-]+:\s+)?session manifest not found\b/i.test(trimmed)) return true;
  if (/^ensureSessionLoaded:\s+session path is not runnable because its current lifecycle is (?:archived|deleted)\b/i.test(trimmed)) return true;
  if (/^session file unavailable$/i.test(trimmed) || /\bENOENT\b/.test(trimmed)) return true;
  const verb = '(?:not[\\s_-]?found|does not exist|was deleted|is deleted|deleted)';
  const exactId = typeof sessionId === 'string' && sessionId.length > 0 ? `(?:\\s+${escapeRegex(sessionId)})?` : '';
  return new RegExp(`^(?:session${exactId}\\s+${verb}(?:$|[\\s:.,;!?])|(?:no such|unknown)\\s+session(?:$|[\\s:.,;!?]))`, 'i').test(trimmed);
}
function matchesArchivedAppSession(row, sessionId, record) {
  if (!object(row)) return false;
  const rowKind = Object.hasOwn(row, 'kind') ? row.kind : Object.hasOwn(row, 'sessionKind') ? row.sessionKind : undefined;
  return ['archived', 'deleted'].includes(row.lifecycle)
    && row.sessionId === sessionId
    && text(row.path, 4096)
    && row.ownerPluginId === APP
    && row.visibility === 'plugin_private'
    && row.namespace === 'app'
    && row.agentId === record.agentId
    && row.cwd === record.cwd
    && (record.kind === undefined || rowKind === undefined || rowKind === record.kind);
}
async function readUnlistedAppSession(sdk, sessionId) {
  const fast = await readFastSessionInfo(sdk, { sessionId });
  return { ...fast, kind: Object.hasOwn(fast, 'kind') ? fast.kind : undefined };
}
function checkSessionIdentity(session, record, allowArchived = false) {
  check((session.lifecycle === 'active' || allowArchived && ['archived', 'deleted'].includes(session.lifecycle))
    && session.agentId === record.agentId && session.cwd === record.cwd
    && (record.kind === undefined || session.kind === undefined || session.kind === record.kind), 'STOP_SESSION_MISMATCH');
}
async function checkSessionIdle(sdk, sessionId) {
  const context = ok(await bounded(Promise.resolve().then(() => sdk.sessions.context({ sessionId }))));
  check(context.sessionId === sessionId && context.isStreaming === false && context.isCompacting === false
    && (context.pendingMessageCount === 0 || context.pendingMessageCount === null && context.systemPrompt === null && context.model === null), 'SESSION_NOT_IDLE');
}
// Observe only. An idle context is not an abort receipt or a substitute for a send receipt.
export async function verifyResearchSessionIdle(sdk, record, { unlisted }) {
  let session;
  try { session = await readResearchSessionInfo(sdk, { sessionId: record.sessionId }); }
  catch (error) {
    // Retired or never-sent app sessions can disappear from or omit sessions.list.
    if (unlisted && isSessionGoneError(error, record.sessionId)) return;
    if ((unlisted && error?.code === 'SESSION_INFO_INVALID' && error?.sessionInfoReason === 'list.missing')
      || error?.code === 'APP_RPC_MESSAGE_TOO_LARGE') {
      try { session = await readUnlistedAppSession(sdk, record.sessionId); }
      catch (fastErr) {
        if (isSessionGoneError(fastErr, record.sessionId)) return;
        if (fastErr?.code === 'SESSION_INFO_INVALID') {
          let raw;
          try {
            raw = ok(await bounded(Promise.resolve().then(() => sdk.sessions.get({ sessionId: record.sessionId }))));
          } catch (rawErr) {
            if (isSessionGoneError(rawErr, record.sessionId)) return;
            throw rawErr;
          }
          if (raw.session === null) return;
          if (matchesArchivedAppSession(raw.session, record.sessionId, record)) {
            check(raw.session.path === record.sessionPath, 'STOP_SESSION_MISMATCH');
            return;
          }
          if (object(raw.session)) throw failure('STOP_SESSION_MISMATCH');
          throw error;
        }
        throw fastErr;
      }
    } else throw error;
  }
  checkSessionIdentity(session, record, true);
  check(session.path === record.sessionPath, 'STOP_SESSION_MISMATCH');
  if (!['archived', 'deleted'].includes(session.lifecycle)) {
    try { await checkSessionIdle(sdk, record.sessionId); }
    catch (ctxErr) {
      if (unlisted && isSessionGoneError(ctxErr, record.sessionId)) return;
      throw ctxErr;
    }
  }
}
/** Shared stop gate for live handles and crash recovery. Identity is re-read from
 * the host; historical cleanup trusts Host abort({ aborted: false }) instead of
 * cold-loading dead sessions via sessions.context. */
export async function confirmResearchSessionStop(sdk, record, {
  allowUnconfirmedSend = false,
  allowMissingSession = false,
  trustAbortFalse = false,
  onLiveSession = null,
} = {}) {
  const sessionId = record.sessionId;
  check(text(sessionId), 'SESSION_ID_REQUIRED');
  const effectiveSendState = () => record.sendState ?? (record.state === 'completed' && record.modelStopReason === 'stop' ? 'accepted' : 'unconfirmed');
  const confirmIdleOutcome = (sessionPath) => {
    if (record.sendPending && !allowUnconfirmedSend) return { abortOutcome: 'awaiting-send-receipt', sessionPath };
    if (!allowUnconfirmedSend) check(!record.sendPending && ['not-sent', 'rejected', 'accepted'].includes(effectiveSendState()), 'SEND_UNCONFIRMED');
    return { abortOutcome: 'idle-confirmed', sessionPath };
  };
  const checkRawArchivedOrMissing = async () => {
    let raw;
    try {
      raw = ok(await bounded(Promise.resolve().then(() => sdk.sessions.get({ sessionId }))));
    } catch (rawErr) {
      if (isSessionGoneError(rawErr, sessionId)) return { gone: true, sessionPath: record.sessionPath ?? null };
      throw rawErr;
    }
    const row = raw.session;
    if (row === null || matchesArchivedAppSession(row, sessionId, record)) {
      return { gone: true, sessionPath: row?.path ?? record.sessionPath ?? null };
    }
    return { gone: false };
  };
  let session;
  if (trustAbortFalse) {
    // Historical cleanup: read single-session projection directly instead of scanning all sessions/archives.
    try {
      session = await readUnlistedAppSession(sdk, sessionId);
    } catch (fastErr) {
      if (isSessionGoneError(fastErr, sessionId) && (allowMissingSession || ['not-sent', 'rejected'].includes(record.sendState))) {
        return confirmIdleOutcome(record.sessionPath ?? null);
      }
      if (allowMissingSession && fastErr?.code === 'SESSION_INFO_INVALID') {
        const probe = await checkRawArchivedOrMissing();
        if (probe.gone) return confirmIdleOutcome(probe.sessionPath);
      }
      if (fastErr?.code === 'SESSION_INFO_INVALID') throw failure('STOP_SESSION_MISMATCH');
      throw fastErr;
    }
  } else {
    try { session = await readResearchSessionInfo(sdk, { sessionId }); }
    catch (error) {
      if (isSessionGoneError(error, sessionId) && (allowMissingSession || ['not-sent', 'rejected'].includes(record.sendState))) {
        return confirmIdleOutcome(record.sessionPath ?? null);
      }
      if ((error?.code === 'SESSION_INFO_INVALID' && error?.sessionInfoReason === 'list.missing')
        || error?.code === 'APP_RPC_MESSAGE_TOO_LARGE') {
        // Never-sent sessions may not be indexed by sessions.list, and shared roles with many
        // historical sessions can exceed Hana's 32 MiB session:list RPC limit; fall back to O(1) session:get.
        try {
          session = await readUnlistedAppSession(sdk, sessionId);
        } catch (fastErr) {
          if (isSessionGoneError(fastErr, sessionId) && (allowMissingSession || ['not-sent', 'rejected'].includes(record.sendState))) {
            return confirmIdleOutcome(record.sessionPath ?? null);
          }
          if (allowMissingSession && fastErr?.code === 'SESSION_INFO_INVALID') {
            const probe = await checkRawArchivedOrMissing();
            if (probe.gone) return confirmIdleOutcome(probe.sessionPath);
          }
          if (fastErr?.code === 'SESSION_INFO_INVALID') throw failure('STOP_SESSION_MISMATCH');
          throw fastErr;
        }
      } else if (error?.code === 'SESSION_INFO_INVALID') {
        throw failure('STOP_SESSION_MISMATCH');
      } else {
        throw error;
      }
    }
  }
  if (allowMissingSession && ['archived', 'deleted'].includes(session.lifecycle)
    && session.agentId === record.agentId && session.cwd === record.cwd
    && (record.kind === undefined || session.kind === undefined || session.kind === record.kind)) {
    return confirmIdleOutcome(session.path ?? record.sessionPath ?? null);
  }
  if (session.active === true && session.agentId === record.agentId && session.cwd === record.cwd
    && (record.kind === undefined || session.kind === undefined || session.kind === record.kind)) {
    onLiveSession?.(sessionId);
  }
  checkSessionIdentity(session, record);
  let receipt;
  try {
    receipt = ok(await bounded(Promise.resolve().then(() => sdk.sessions.abort({ sessionId, reason: 'Hana Math research round ended' }))));
  } catch (abortErr) {
    if (allowMissingSession && isSessionGoneError(abortErr, sessionId)) {
      return confirmIdleOutcome(session.path);
    }
    onLiveSession?.(sessionId);
    throw abortErr;
  }
  if (!(typeof receipt.aborted === 'boolean' && (!receipt.sessionId || receipt.sessionId === sessionId)
    && (!receipt.sessionRef || (receipt.sessionRef.sessionId === sessionId && receipt.sessionRef.sessionPath === session.path)))) {
    onLiveSession?.(sessionId);
    throw failure('ABORT_UNCONFIRMED');
  }
  if (record.sendPending && !allowUnconfirmedSend) return { abortOutcome: 'awaiting-send-receipt', sessionPath: session.path };
  if (receipt.aborted) return { abortOutcome: 'aborted', sessionPath: session.path };
  if (!allowUnconfirmedSend) check(['not-sent', 'rejected', 'accepted'].includes(effectiveSendState()), 'SEND_UNCONFIRMED');
  if (trustAbortFalse && session.active !== true) return confirmIdleOutcome(session.path);
  try {
    await checkSessionIdle(sdk, sessionId);
  } catch (idleErr) {
    if (allowMissingSession && isSessionGoneError(idleErr, sessionId)) {
      return confirmIdleOutcome(session.path);
    }
    if (idleErr?.code === 'SESSION_NOT_IDLE' || session.active === true) onLiveSession?.(sessionId);
    throw idleErr;
  }
  return confirmIdleOutcome(session.path);
}
function validateTools(names) {
  check(Array.isArray(names) && names.length > 0 && names.length <= 32 && new Set(names).size === names.length
    && names.every((name) => text(name, 128) && /^[A-Za-z][A-Za-z0-9_-]*$/.test(name) && !UNSAFE_TOOLS.has(name.toLowerCase())), 'INVALID_TOOL_SELECTION');
}
function validate(input) {
  check(object(input), 'INVALID_INPUT');
  check(['main', 'worker', 'verifier', 'evaluator', 'report-writer', 'reference-auditor', 'reference-verifier', 'paper-reviser',
    'paper-writer', 'paper-referee', 'paper-citation', 'paper-reader'].includes(input.role), 'INVALID_ROLE');
  check(input.turnMode === undefined || input.turnMode === 'controlled' && input.role === 'worker', 'INVALID_TURN_MODE');
  const selection = input.selection;
  check(object(selection) && text(selection.agentId, 128) && object(selection.model) && text(selection.model.provider) && text(selection.model.id), 'INVALID_SELECTION');
  check(!Object.hasOwn(selection, 'thinkingLevel') || text(selection.thinkingLevel) && selection.thinkingLevel.trim().length > 0 && selection.thinkingLevel !== 'auto', 'INVALID_THINKING_LEVEL');
  check(typeof input.cwd === 'string' && path.isAbsolute(input.cwd) && path.normalize(input.cwd) === input.cwd && !/[\x00-\x1f]/.test(input.cwd), 'INVALID_CWD');
  check(typeof input.prompt === 'string' && input.prompt.trim() && !input.prompt.includes('\0') && Buffer.byteLength(input.prompt) <= 512 * 1024, 'INVALID_PROMPT');
  check(Number.isSafeInteger(input.deadlineAt) && input.deadlineAt > 0
    || input.deadlineAt === null && input.role === 'worker' && input.turnMode === 'controlled', 'INVALID_DEADLINE');
  check(input.onTurnStarted === undefined || typeof input.onTurnStarted === 'function', 'INVALID_CALLBACK');
  check(input.allowEmptyTurn === undefined || typeof input.allowEmptyTurn === 'function', 'INVALID_CALLBACK');
  check(input.beforeSend === undefined || typeof input.beforeSend === 'function', 'INVALID_CALLBACK');
  check(typeof input.onBound === 'function' && (input.onUpdate === undefined || typeof input.onUpdate === 'function'), 'INVALID_CALLBACK');
  check(input.kind === undefined || (text(input.kind, 128) && /^[A-Za-z0-9_.:-]+$/.test(input.kind)), 'INVALID_KIND');
  check(input.title === undefined || (text(input.title, 128) && input.title.trim().length > 0), 'INVALID_TITLE');
  const names = input.toolNames;
  if (input.role === 'reference-verifier') {
    check(input.turnMode === undefined && input.toolless === undefined && Array.isArray(names)
      && names.length === REFERENCE_VERIFIER_TOOLS.length && REFERENCE_VERIFIER_TOOLS.every((name, index) => names[index] === name), 'INVALID_TOOL_SELECTION');
  } else {
    // Empty tools are permitted only for explicit isolated report writers.
    check(['report-writer', 'reference-auditor', 'paper-reviser'].includes(input.role) ? input.toolless === true && input.turnMode === undefined : input.toolless === undefined, 'INVALID_TOOL_SELECTION');
    if (input.toolless === true) check(Array.isArray(names) && names.length === 0, 'INVALID_TOOL_SELECTION');
    else validateTools(names);
  }
  return { role: input.role, selection: { agentId: selection.agentId, model: { provider: selection.model.provider, id: selection.model.id },
    ...(Object.hasOwn(selection, 'thinkingLevel') ? { thinkingLevel: selection.thinkingLevel } : {}) }, cwd: input.cwd,
    toolNames: [...names], prompt: input.prompt, beforeSend: input.beforeSend, onTurnStarted: input.onTurnStarted, allowEmptyTurn: input.allowEmptyTurn, deadlineAt: input.deadlineAt, onBound: input.onBound, onUpdate: input.onUpdate, kind: input.kind ?? null, title: input.title ? input.title.trim() : null, controlled: input.turnMode === 'controlled', toolless: input.toolless === true };
}
function assistant(message) {
  if (message?.role !== 'assistant') return null;
  const finalText = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n') : '';
  check(Buffer.byteLength(finalText) <= 512 * 1024, 'FINAL_TEXT_TOO_LARGE');
  return { text: finalText, stopReason: typeof message.stopReason === 'string' ? message.stopReason : null };
}

function successfulResponse(reply) {
  return reply && reply.stopReason !== 'error' && reply.stopReason !== 'aborted'
    && (reply.stopReason === 'toolUse' || !!reply.text.trim());
}

// The backend supplies an already validated saved-role selection and business-tool
// allowlist. Visibility/selection is not authorization: onBound must durably bind
// this fresh session in the caller's registry before any model turn can start.
export function createResearchSessions(sdk) {
  const runs = new Set(); let disposed = false;
  function error(run, operation, cause) {
    run.record.errors.push({ operation, code: codeOf(cause), at: Date.now(), ...(cause instanceof AppSdkError ? { sdkError: researchSdkErrorInfo(cause) } : {}) });
    run.record.errors = run.record.errors.slice(-32);
  }
  function refresh(run, currentUpdate = null) {
    run.record.cleanupPending = !ACTIVE.has(run.record.state) && (run.pending.size > 0 || run.record.sendPending || run.cleanupFailed || run.failedSubscriptions.size > 0
      || run.updates.size > (currentUpdate && run.updates.has(currentUpdate) ? 1 : 0)
      || (run.record.state !== 'completed' && Boolean(run.record.sessionId) && !['aborted', 'idle-confirmed'].includes(run.record.abortOutcome)));
  }
  function snapshot(run, currentUpdate = null) { refresh(run, currentUpdate); return copy(run.record); }
  function phase(run, name) { run.record.phase = name; run.record.phaseTimestamps[name] = Date.now(); }
  function ensure(run) {
    check(ACTIVE.has(run.record.state) && !disposed, 'STOPPED');
    check(run.input.deadlineAt === null || Date.now() < run.input.deadlineAt, 'DEADLINE_EXCEEDED');
  }
  // Serialize callback invocations, not just their bounded waits. If a callback
  // resolves late, the next callback takes a fresh snapshot rather than overwriting
  // it with an old queued state. Callback errors never bypass abort/unsubscribe.
  async function notify(run) {
    if (!run.input.onUpdate) return true;
    const job = run.notifications.catch(() => {}).then(async () => {
      run.record.updateVersion += 1;
      // The write being performed is not another future cleanup job in its own
      // persisted snapshot; all other unfinished writes remain visible.
      const result = await run.input.onUpdate(snapshot(run, job));
      check(result !== false && result?.ok !== false, 'UPDATE_FAILED');
      run.record.updateFailed = false;
    });
    run.notifications = job; run.updates.add(job);
    job.finally(() => { run.updates.delete(job); refresh(run); }).catch(() => {});
    try { await bounded(job); return true; }
    catch (cause) { run.record.updateFailed = true; error(run, 'onUpdate', cause); return false; }
  }
  async function checkpoint(run, name) {
    ensure(run); phase(run, name);
    if (!await notify(run)) throw failure('UPDATE_FAILED');
    ensure(run);
  }
  function tracked(run, promise, { onError = (cause) => error(run, 'operation', cause) } = {}) {
    run.pending.add(promise);
    const cleanup = promise.then(() => {}, (cause) => { onError(cause); }).then(async () => {
      run.pending.delete(promise); refresh(run);
      if (!ACTIVE.has(run.record.state)) await notify(run);
    });
    run.followups.add(cleanup); cleanup.finally(() => run.followups.delete(cleanup)).catch(() => {});
    return promise;
  }
  async function step(run, fn, receive = (value) => value, options) {
    ensure(run);
    const promise = tracked(run, Promise.resolve().then(() => { ensure(run); return fn(); }).then(receive), options);
    const result = await Promise.race([promise, run.halt.promise.then(() => { throw failure('STOPPED'); })]);
    ensure(run); return result;
  }
  async function abort(run, force = false) {
    if (!run.record.sessionId) { run.record.abortOutcome = 'no-session'; return; }
    if (['aborted', 'idle-confirmed'].includes(run.record.abortOutcome) && !run.record.sendPending && !force) return;
    if (run.record.abortOutcome === 'awaiting-send-receipt' && run.record.sendPending && !force) return;
    const job = run.aborting.catch(() => {}).then(async () => {
      if (!force && ['aborted', 'idle-confirmed'].includes(run.record.abortOutcome) && !run.record.sendPending) return;
      const pendingAtRequest = run.record.sendPending;
      run.record.abortOutcome = force ? 'pending-late-send-abort' : 'pending';
      try {
        const receipt = await confirmResearchSessionStop(sdk, run.record, {
          allowMissingSession: true,
          allowUnconfirmedSend: false,
        });
        run.record.sessionPath = receipt.sessionPath;
        run.record.abortOutcome = pendingAtRequest || run.record.sendPending ? 'awaiting-send-receipt' : receipt.abortOutcome;
      } catch (cause) { run.record.abortOutcome = 'failed'; error(run, 'abort', cause); }
    });
    run.aborting = job; await job;
  }
  async function unsubscribe(run, handle) {
    if (!handle || run.closedSubscriptions.has(handle)) return;
    try {
      await bounded(Promise.resolve().then(() => typeof handle.disposeAsync === 'function' ? handle.disposeAsync() : handle()));
      run.closedSubscriptions.add(handle); run.failedSubscriptions.delete(handle);
    } catch (cause) { run.failedSubscriptions.add(handle); error(run, 'unsubscribe', cause); }
  }
  async function finish(run, state, cause = null) {
    if (run.finishing) return run.finishing;
    const initial = ACTIVE.has(run.record.state);
    if (!initial) { refresh(run); if (!run.record.cleanupPending) return; state = run.record.state; }
    else {
      // Capture once, before finalization overwrites phase. Cleanup/repeated stop
      // must not replace the primary failure with a later phase or SDK error.
      run.record.failurePhase = state === 'completed' ? null : member(PHASES, run.record.phase);
      run.record.sdkError = cause instanceof AppSdkError ? researchSdkErrorInfo(cause) : null;
      run.record.state = state; run.record.error = cause ? codeOf(cause) : null;
      // A rejected preflight never issued a send. Publish that fact before
      // abort and nextTurn(), not just in setup's eventual finally block.
      if (run.input.beforeSend && run.turn.id === 1 && !run.sendInvoked && run.record.failurePhase === 'send') {
        run.record.sendPending = false; run.record.sendState = 'not-sent';
        const reason = member(SESSION_INFO_REASONS, own(cause, 'sessionInfoReason'));
        if (run.record.error === 'SESSION_INFO_INVALID' && reason) run.record.sessionInfoReason = reason;
      }
      if (cause) error(run, 'execution', cause);
    }
    run.record.finalizing = true; phase(run, 'finalizing'); clearTimeout(run.timer); run.halt.resolve();
    run.finishing = (async () => {
      try {
        if (state !== 'completed') await abort(run);
        await unsubscribe(run, run.subscription);
      } finally {
        run.record.finalizing = false; run.record.endedAt = Date.now(); phase(run, state); refresh(run);
        await notify(run);
        run.done.resolve(snapshot(run));
        run.turn.ended.resolve(snapshot(run));
      }
    })();
    const finishing = run.finishing;
    finishing.finally(() => {
      if (run.finishing === finishing) run.finishing = null;
      void Promise.allSettled([run.background, run.events, run.aborting, run.notifications, ...run.pending, ...run.followups]).then(() => {
        refresh(run);
        if (!disposed && !ACTIVE.has(run.record.state) && !run.finishing && !run.record.cleanupPending
          && !run.pending.size && !run.followups.size
          && !run.record.errors.some(item => ['abort', 'unsubscribe', 'dispose'].includes(item.operation))) {
          runs.delete(run);
        }
      });
    }).catch(() => {});
    return finishing;
  }
  function receiveSession(run, value) {
    const result = ok(value); const sessionId = result.sessionId || result.sessionRef?.sessionId;
    const matches = text(sessionId, 256) && text(result.sessionPath, 4096) && result.ownerPluginId === APP && result.visibility === 'plugin_private'
      && result.namespace === 'app' && result.agentId === run.input.selection.agentId && result.cwd === run.input.cwd
      && (!result.sessionRef || (result.sessionRef.sessionId === sessionId && result.sessionRef.sessionPath === result.sessionPath))
      && (!result.path || result.path === result.sessionPath);
    if (!matches) { run.cleanupFailed = true; throw failure('SESSION_BINDING_MISMATCH'); }
    run.record.sessionId = sessionId; run.record.sessionPath = result.sessionPath;
    run.record.actualModel = { provider: result.modelProvider, id: result.modelId };
    // Host configuration receipt only, not evidence of provider execution.
    if (Object.hasOwn(result, 'thinkingLevel')) run.record.reportedThinkingLevel = result.thinkingLevel;
    check(result.modelProvider === run.record.model.provider && result.modelId === run.record.model.id, 'SESSION_MODEL_MISMATCH');
    check(!Object.hasOwn(run.input.selection, 'thinkingLevel') || result.thinkingLevel === run.record.thinkingLevel, 'SESSION_THINKING_LEVEL_MISMATCH');
    check(run.input.kind === null || result.kind === run.input.kind, 'SESSION_KIND_MISMATCH');
    return result;
  }
  async function event(run, data, sourcePath, generation = run.turn) {
    if (!ACTIVE.has(run.record.state) || generation !== run.turn) return;
    if (!data || sourcePath !== run.record.sessionPath || (data.sessionId && data.sessionId !== run.record.sessionId)) return;
    if (data.type === 'turn_end' && data.aborted === true) {
      run.record.roundEnded = true; run.record.modelStopReason = 'aborted';
      await finish(run, 'stopped', failure('HOST_TURN_ABORTED')); return;
    }
    if (!run.sendInvoked) return;
    if (data.type === 'error') {
      // This is the host's asynchronous session:send completion channel, not
      // evidence carried by arbitrary error events or their raw payloads.
      if (!run.record.bound || data.source !== 'session:send'
        || (Object.hasOwn(data, 'sessionId') && data.sessionId !== run.record.sessionId)) return;
      await finish(run, 'failed', failure('SESSION_SEND_COMPLETION_FAILED')); return;
    }
    await Promise.race([generation.accepted.promise, run.halt.promise]);
    if (!ACTIVE.has(run.record.state) || generation !== run.turn || run.record.sendState !== 'accepted') return;
    if (data.type === 'message_end') {
      const reply = assistant(data.message);
      if (reply) run.lastAssistant = reply;
      if (successfulResponse(reply)) generation.hadSuccess = true;
      return;
    }
    if (data.type !== 'agent_end') return;
    if (data.willRetry === true) { run.record.retryEvents += 1; await notify(run); return; }
    // A busy send can cross agent_end and be accepted as a fresh Host prompt.
    // In that case the new start owns the end awaited by this controller.
    if (generation.steering) await generation.steering;
    if (generation !== run.turn || !ACTIVE.has(run.record.state)) return;
    const messages = data.messages;
    const result = Array.isArray(messages) ? assistant(messages.findLast(message => message?.role === 'assistant')) : run.lastAssistant;
    if (run.input.controlled) run.record.turnEnded = true;
    else run.record.roundEnded = true;
    run.record.finalText = result?.text ?? ''; run.record.modelStopReason = result?.stopReason ?? null;
    // Only a definite agent_end pauses an unbounded Worker after a model failure.
    // A rejected send, an abort or an unconfirmed end still closes the handle.
    const empty = !result?.text.trim() && !(result?.stopReason === 'stop' && run.input.allowEmptyTurn?.());
    const issue = result?.stopReason === 'error' ? 'MODEL_TURN_FAILED' : empty ? 'FINAL_ASSISTANT_MISSING' : null;
    if (result?.stopReason === 'aborted') await finish(run, 'stopped', failure('HOST_TURN_ABORTED'));
    else if (issue && run.input.deadlineAt !== null) await finish(run, 'failed', failure(issue));
    else if (run.input.controlled) {
      phase(run, 'awaiting-feedback');
      if (!await notify(run)) throw failure('UPDATE_FAILED');
      if (ACTIVE.has(run.record.state) && generation === run.turn) {
        generation.ready = true;
        const ended = snapshot(run);
        if (issue) {
          ended.turnFailure = issue;
          ended.hadSuccess = generation.hadSuccess || (Array.isArray(messages) && messages.some(m => successfulResponse(assistant(m))));
        }
        generation.ended.resolve(ended);
      }
    } else await finish(run, 'completed');
  }
  function modelTurn(id) { return { id, accepted: deferred(), ended: deferred(), started: false, ending: false, ready: false }; }
  function paused(run) {
    ensure(run);
    check(!run.resuming, 'MODEL_TURN_BUSY');
    check(run.record.state === 'running' && run.turn.ready && !run.record.setupPending
      && !run.record.sendPending && run.record.sendState === 'accepted', 'MODEL_TURN_NOT_PAUSED');
  }
  function recordTurnStart(run, turn) {
    if (!run.input.onTurnStarted || !turn?.started || turn.registered || run.record.sendState !== 'accepted') return;
    turn.registered = true;
    const job = Promise.resolve().then(() => run.input.onTurnStarted(turn.id));
    run.events = Promise.all([run.events, job]).catch(async cause => {
      if (ACTIVE.has(run.record.state)) await finish(run, 'failed', cause);
    });
  }
  function acceptedBySession(run, receipt) {
    return receipt?.accepted === true && receipt.ok !== false && !receipt.error
      && receipt.sessionPath === run.record.sessionPath && (!receipt.sessionId || receipt.sessionId === run.record.sessionId)
      && (!receipt.sessionRef || (receipt.sessionRef.sessionId === run.record.sessionId && receipt.sessionRef.sessionPath === run.record.sessionPath));
  }
  async function steer(run, prompt) {
    const turn = run.turn;
    try {
      ensure(run);
      if (turn.ending) return false;
      await Promise.race([turn.accepted.promise, run.halt.promise]);
      ensure(run);
      check(turn.started && run.record.sendState === 'accepted', 'MODEL_TURN_NOT_STARTED');
      if (turn.ending) return false;
      if (run.input.beforeSend) {
        const ready = await step(run, () => run.input.beforeSend(copy(run.record.toolSelection), 'steer'));
        if (turn.ending || ready === false) return false; // No SDK call. Use the same input on resume.
      }
      ensure(run);
    } catch (cause) {
      if (cause && typeof cause === 'object') cause.notSent = true;
      throw cause;
    }
    run.record.sendPending = true;
    const delivery = (async () => {
      try {
        const receipt = await sdk.sessions.send({ sessionId: run.record.sessionId, deliverAs: 'steer', text: prompt });
        if (!acceptedBySession(run, receipt)) {
          const err = failure('SEND_NOT_ACCEPTED');
          if (receipt?.accepted === false && receipt.sessionPath === run.record.sessionPath
            && (!receipt.sessionId || receipt.sessionId === run.record.sessionId)) err.notSent = true;
          throw err;
        }
        return true;
      } finally {
        run.record.sendPending = false;
        if (!ACTIVE.has(run.record.state) || disposed) await abort(run, true);
      }
    })();
    turn.steering = tracked(run, delivery);
    try { return await delivery; }
    finally { delete turn.steering; }
  }
  async function send(run, prompt) {
    if (run.input.beforeSend) await step(run, () => run.input.beforeSend(copy(run.record.toolSelection)));
    await step(run, () => {
      return Promise.resolve().then(() => {
        ensure(run); run.sendInvoked = true;
        return sdk.sessions.send({ sessionId: run.record.sessionId, text: prompt });
      }).then(async (receipt) => {
        run.record.sendPending = false;
        const accepted = acceptedBySession(run, receipt);
        const rejected = receipt?.accepted === false && receipt.sessionPath === run.record.sessionPath
          && (!receipt.sessionId || receipt.sessionId === run.record.sessionId);
        run.record.sendState = accepted ? 'accepted' : rejected ? 'rejected' : 'unconfirmed';
        if (!ACTIVE.has(run.record.state) || disposed) { run.record.lateSendReceipt = true; await abort(run, true); }
        check(accepted, 'SEND_NOT_ACCEPTED');
        if (ACTIVE.has(run.record.state) && !disposed) recordTurnStart(run, run.turn);
        return receipt;
      }, async (cause) => {
        run.record.sendPending = false; run.record.sendState = run.sendInvoked ? 'unconfirmed' : 'not-sent'; error(run, 'send-receipt', cause);
        if (run.sendInvoked && (!ACTIVE.has(run.record.state) || disposed)) { run.record.lateSendReceipt = true; await abort(run, true); }
        throw cause;
      });
    });
  }
  async function selectTools(run, toolNames, initial) {
    await checkpoint(run, 'tool-selection');
    const sessionId = run.record.sessionId;
    const setActiveTools = (input, options) => step(run, () => sdk.sessions.setActiveTools(input), undefined, options);
    const getToolSelection = input => step(run, () => sdk.sessions.getToolSelection(input));
    const previous = initial ? null : run.record.toolSelection;
    const ordered = previous ? [...previous.requested.filter(name => toolNames.includes(name)),
      ...toolNames.filter(name => !previous.requested.includes(name))] : [...toolNames];
    let selected, reapplied = false;
    try {
      selected = await setActiveTools({ sessionId, toolNames: ordered }, {
        onError: (cause) => {
          if (!(toolNames.length > 0 && isPreparedToolSelectionError(cause))) error(run, 'operation', cause);
        },
      });
    } catch (cause) {
      let canRecover = toolNames.length > 0 && isPreparedToolSelectionError(cause);
      if (canRecover && !initial) {
        try {
          await step(run, () => checkSessionIdle(sdk, sessionId));
        } catch { canRecover = false; }
      }
      if (!canRecover) {
        if (toolNames.length > 0 && isPreparedToolSelectionError(cause)) error(run, 'operation', cause);
        throw cause;
      }
      selected = await recoverFreshToolSelection(cause, { sessionId, toolNames: ordered }, { setActiveTools, getToolSelection });
      reapplied = true;
    }
    const selection = confirmTools(selected, sessionId, ordered, previous);
    if (run.input.toolless || !initial || requestsNativeLiterature(toolNames) || reapplied) {
      const current = await getToolSelection({ sessionId });
      check(matchesWorkerTools(sessionId, current, selection, !initial), 'TOOL_SELECTION_UNCONFIRMED');
      if (current.effective === 'current' && selection.effective === 'next-turn') {
        selection.resolved = selection.pendingToolNames;
        selection.pendingToolNames = null;
        selection.effective = 'current';
      }
    }
    run.record.toolSelection = selection;
    run.record.requestedToolNames = [...toolNames];
  }
  function resume(run, prompt, tools) {
    paused(run);
    if (tools !== undefined) {
      check(run.input.role === 'worker', 'INVALID_TOOL_SELECTION');
      validateTools(tools);
      tools = [...tools];
    }
    check(typeof prompt === 'string' && prompt.trim() && !prompt.includes('\0') && Buffer.byteLength(prompt) <= 512 * 1024, 'INVALID_PROMPT');
    // Reserve synchronously before any persistence/SDK await. Receipt-time event
    // envelopes retain the old generation even if their queue drains later.
    const generation = modelTurn(run.turn.id + 1);
    run.resuming = true; run.turn = generation; run.sendInvoked = false; run.lastAssistant = null;
    run.record.modelTurn = generation.id; run.record.turnEnded = false;
    run.record.finalText = ''; run.record.modelStopReason = null;
    run.record.sendState = 'pending'; run.record.sendPending = true;
    const job = (async () => {
      try {
        if (tools && (tools.length !== run.record.requestedToolNames.length
          || tools.some((name, i) => name !== run.record.requestedToolNames[i]))) await selectTools(run, tools, false);
        await checkpoint(run, 'send');
        await send(run, prompt); ensure(run);
        phase(run, 'awaiting-agent-end');
        if (!await notify(run)) throw failure('UPDATE_FAILED');
        ensure(run); run.resuming = false; generation.accepted.resolve();
        return { accepted: true, sessionId: run.record.sessionId, modelTurn: generation.id };
      } catch (cause) {
        if (cause && typeof cause === 'object' && (!run.sendInvoked || ['not-sent', 'rejected'].includes(run.record.sendState))) {
          cause.notSent = true;
        }
        if (ACTIVE.has(run.record.state)) await finish(run, cause.code === 'DEADLINE_EXCEEDED' ? 'timed-out' : 'failed', cause);
        else if (run.finishing) await run.finishing;
        throw cause;
      } finally {
        run.resuming = false;
        if (!run.sendInvoked) {
          run.record.sendPending = false; run.record.sendState = 'not-sent';
          if (run.record.abortOutcome === 'awaiting-send-receipt') await abort(run, true);
          await notify(run);
        }
        refresh(run);
      }
    })();
    run.followups.add(job); job.finally(() => run.followups.delete(job)).catch(() => {});
    return job;
  }
  async function setup(run) {
    try {
      await checkpoint(run, 'model-catalog');
      const catalog = await step(run, () => sdk.models.listAvailable());
      check(object(catalog) && catalog.ok !== false && !catalog.error && Array.isArray(catalog.models), 'MODEL_CATALOG_INVALID');
      const validModels = catalog.models.filter((model) => object(model) && typeof model.provider === 'string' && model.provider.length > 0 && typeof model.id === 'string' && model.id.length > 0);
      if (Object.hasOwn(run.input.selection, 'thinkingLevel')) {
        validateWorkerSelection({ model: run.record.model, thinkingLevel: run.record.thinkingLevel }, validModels);
      } else {
        check(validModels.some((model) => model.provider === run.record.model.provider && model.id === run.record.model.id), 'MODEL_NOT_AVAILABLE');
      }
      const researchTools = run.input.toolNames.filter((name) => !isNativeResearchTool(name));
      if (researchTools.length) {
        await checkpoint(run, 'tool-catalog');
        const tools = await step(run, () => sdk.tools.list({ scope: 'own' }));
        check(Array.isArray(tools) && researchTools.every((name) => tools.some((tool) => tool.name === name && tool.source?.kind === 'app' && tool.source.appId === APP && tool.availability?.registered === true)), 'TOOL_NOT_AVAILABLE');
      }
      await checkpoint(run, 'session-create');
      await step(run, () => sdk.sessions.create({ agentId: run.record.agentId, cwd: run.input.cwd, namespace: 'app', memoryEnabled: false, model: copy(run.record.model),
        ...(Object.hasOwn(run.input.selection, 'thinkingLevel') ? { thinkingLevel: run.record.thinkingLevel } : {}), ...(run.input.kind ? { kind: run.input.kind } : {}) }), async (value) => {
        try { return receiveSession(run, value); }
        finally { if (!ACTIVE.has(run.record.state) && run.record.sessionId) await abort(run); }
      });
      await checkpoint(run, 'binding');
      await step(run, () => run.input.onBound({ sessionId: run.record.sessionId, sessionPath: run.record.sessionPath, agentId: run.record.agentId,
        role: run.record.role, model: copy(run.record.model), cwd: run.input.cwd, kind: run.input.kind,
        ...(Object.hasOwn(run.record, 'thinkingLevel') ? { thinkingLevel: run.record.thinkingLevel } : {}),
        ...(Object.hasOwn(run.record, 'reportedThinkingLevel') ? { reportedThinkingLevel: run.record.reportedThinkingLevel } : {}),
        sendState: run.record.sendState, sendPending: run.record.sendPending }), (receipt) => {
        check(receipt !== false && receipt?.ok !== false, 'BINDING_FAILED'); run.record.bound = true; return receipt;
      });
      await selectTools(run, run.input.toolNames, true);
      await checkpoint(run, 'subscribe');
      await step(run, () => sdk.bus.subscribe((data, sourcePath) => {
        // Ignored errors must not replace the serial queue: a later ordinary
        // event still belongs behind any in-flight retry/update notification.
        if (data?.type === 'error' && (!ACTIVE.has(run.record.state) || !run.record.bound || !run.sendInvoked
          || sourcePath !== run.record.sessionPath || data.source !== 'session:send'
          || (Object.hasOwn(data, 'sessionId') && data.sessionId !== run.record.sessionId))) return;
        // Stamp receipt-time generation, not queue-drain time. Host events have
        // no turn token: this rejects old queued/paused ends, not arbitrary input
        // from another sender after the next start (there is no exclusive lease).
        const generation = run.turn;
        if (run.input.controlled) {
          if (!ACTIVE.has(run.record.state) || !data || sourcePath !== run.record.sessionPath
            || Object.hasOwn(data, 'sessionId') && data.sessionId !== run.record.sessionId) return;
          if (data.type === 'agent_start' || data.type === 'turn_start') {
            if (data.type === 'agent_start' && generation.ending && generation.steering) {
              run.turn = { ...generation, ending: false, steering: null };
              run.lastAssistant = null;
              return;
            }
            if (run.sendInvoked && !generation.ending) {
              generation.started = true;
              recordTurnStart(run, generation);
            }
            return;
          }
          if (data.type !== 'error' && !(data.type === 'turn_end' && data.aborted === true)) {
            if (!run.sendInvoked || generation.ending) return;
            if (run.input.deadlineAt !== null && generation.id > 1 && !generation.started) return;
            if (data.type === 'agent_end' && data.willRetry !== true) generation.ending = true;
          }
        }
        const delivery = (data?.type === 'turn_end' && data.aborted === true) || data?.type === 'error'
          ? event(run, data, sourcePath, generation) : run.events.then(() => event(run, data, sourcePath, generation));
        run.events = delivery.catch(async (cause) => { if (ACTIVE.has(run.record.state)) await finish(run, 'failed', cause); });
      }, { sessionPath: run.record.sessionPath, types: [...(run.input.controlled ? ['agent_start'] : []),
        ...(run.input.deadlineAt === null ? ['turn_start'] : []), 'agent_end', 'message_end', 'turn_end', 'error'] }), async (handle) => {
        if (typeof handle !== 'function') { run.cleanupFailed = true; throw failure('SUBSCRIPTION_INVALID'); }
        run.subscription = handle;
        if (!ACTIVE.has(run.record.state)) await unsubscribe(run, handle);
        return handle;
      });
      await checkpoint(run, 'send');
      run.record.state = 'running'; run.record.sendState = 'pending'; run.record.sendPending = true;
      if (!await notify(run)) throw failure('UPDATE_FAILED');
      await send(run, run.input.prompt); ensure(run);
      // Apply title after send is accepted so namespace='app' sessions are already
      // streaming/exposed and persisted before session_metadata_updated broadcasts,
      // and serialize per agentId so parallel workers never race on session-titles.json.
      if (run.input.title && run.record.sessionId && ACTIVE.has(run.record.state) && typeof sdk.sessions.update === 'function') {
        const titleWork = enqueueSessionTitleUpdate(run.record.agentId, () => {
          if (!ACTIVE.has(run.record.state) || !run.record.sessionId) return null;
          return bounded(Promise.resolve().then(() => sdk.sessions.update({ sessionId: run.record.sessionId, title: run.input.title }))).catch(() => null);
        });
        await Promise.race([titleWork, run.halt.promise]).catch(() => null);
        ensure(run);
      }
      phase(run, 'awaiting-agent-end'); run.turn.accepted.resolve();
    } catch (cause) {
      if (ACTIVE.has(run.record.state)) await finish(run, cause.code === 'DEADLINE_EXCEEDED' ? 'timed-out' : 'failed', cause);
      else if (run.finishing) await run.finishing;
    } finally {
      run.record.setupPending = false;
      if (!run.sendInvoked) {
        run.record.sendPending = false; run.record.sendState = 'not-sent';
        if (run.record.abortOutcome === 'awaiting-send-receipt') await abort(run, true);
      }
      refresh(run);
      if (!await notify(run) && ACTIVE.has(run.record.state)) await finish(run, 'failed', failure('UPDATE_FAILED'));
    }
  }
  function arm(run) {
    run.timer = setTimeout(() => {
      if (!ACTIVE.has(run.record.state)) return;
      if (Date.now() < run.input.deadlineAt) arm(run);
      else finish(run, 'timed-out', failure('DEADLINE_EXCEEDED')).catch(() => {});
    }, Math.max(0, Math.min(2147483647, run.input.deadlineAt - Date.now())));
  }
  function start(input) {
    check(!disposed, 'DISPOSED'); const value = validate(input); const now = Date.now();
    const run = { input: value, record: { executionId: randomUUID(), role: value.role, agentId: value.selection.agentId, model: copy(value.selection.model), actualModel: null,
      ...(Object.hasOwn(value.selection, 'thinkingLevel') ? { thinkingLevel: value.selection.thinkingLevel } : {}),
      cwd: value.cwd, kind: value.kind, sessionId: null, sessionPath: null, state: 'preparing', phase: 'queued', phaseTimestamps: { queued: now }, createdAt: now,
      deadlineAt: value.deadlineAt, setupPending: true, finalizing: false, cleanupPending: false, bound: false, requestedToolNames: [...value.toolNames], toolSelection: null,
      sendState: 'not-sent', sendPending: false, lateSendReceipt: false, abortOutcome: 'not-requested', roundEnded: false, finalText: '', modelStopReason: null,
      retryEvents: 0, updateVersion: 0, updateFailed: false, errors: [], error: null, failurePhase: null, sdkError: null,
      ...(value.controlled ? { modelTurn: 1, turnEnded: false } : {}) },
      pending: new Set(), updates: new Set(), followups: new Set(), closedSubscriptions: new Set(), failedSubscriptions: new Set(), notifications: Promise.resolve(), aborting: Promise.resolve(), events: Promise.resolve(),
      turn: modelTurn(1), resuming: false, halt: deferred(), done: deferred(), finishing: null, subscription: null, sendInvoked: false, cleanupFailed: false };
    runs.add(run); if (value.deadlineAt !== null) arm(run);
    run.background = Promise.resolve().then(() => setup(run));
    run.background.catch((cause) => finish(run, 'failed', cause)).catch(() => {});
    return { done: run.done.promise, snapshot: () => snapshot(run), stop: async () => { await finish(run, 'stopped', failure('EXPLICIT_STOP')); return snapshot(run); },
      ...(value.controlled ? {
        nextTurn: () => (ACTIVE.has(run.record.state) ? run.turn.ended.promise : run.done.promise).then(copy),
        steer: prompt => steer(run, prompt),
        resume: async (prompt, tools) => resume(run, prompt, tools),
        complete: async () => { paused(run); run.record.roundEnded = true; await finish(run, 'completed'); return snapshot(run); },
      } : {}) };
  }
  async function dispose() {
    disposed = true;
    await Promise.all([...runs].map((run) => finish(run, 'stopped', failure('DISPOSED'))));
    for (const run of runs) {
      try { await bounded(Promise.allSettled([run.background, run.events, run.aborting, run.notifications, ...run.pending, ...run.followups])); }
      catch (cause) { error(run, 'dispose', cause); }
    }
    const snapshots = [...runs].map(run => snapshot(run));
    const errors = snapshots.flatMap(record => record.errors
      .filter(item => ['abort', 'unsubscribe', 'dispose'].includes(item.operation))
      .map(item => ({ operation: item.operation, code: item.code })));
    return { disposed: true, errors, cleanupPending: errors.length > 0 || snapshots.some(record => record.cleanupPending) };
  }
  return { start, dispose };
}
