import { confirmResearchSessionStop, verifyResearchSessionIdle } from '../research-sessions.mjs';
import { validTerminalEnd } from '../terminal-dashboard-read.mjs';
import {
  HANDLER,
  ROLES,
  CORE_TASK_KIND,
  TASK_TERMINAL,
  ACTIVE,
  copy,
  failure,
  check,
  coreTaskReceipt,
  rootTaskReceipt,
  errorInfo,
  taskFailure,
  bounded,
  ok,
} from './primitives.mjs';

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isMissingResourceMessage = (message, noun, id) => {
  if (typeof message !== 'string') return false;
  const trimmed = message.trim();
  const verb = '(?:not[\\s_-]?found|does not exist|was deleted|is deleted|deleted)';
  const exactId = typeof id === 'string' && id.length > 0 ? `(?:\\s+${escapeRegex(id)})?` : '';
  return new RegExp(`^(?:${noun}${exactId}\\s+${verb}(?:$|[\\s:.,;!?])|(?:no such|unknown)\\s+${noun}(?:$|[\\s:.,;!?]))`, 'i').test(trimmed);
};
const isScheduleMissing = (e, scheduleId = null) => ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(e?.code)
  || (e?.code === 'APP_HOST_ERROR' && isMissingResourceMessage(e?.message, 'schedule', scheduleId));
export const isTaskMissing = (e, taskId = null) => e?.code === 'NOT_FOUND' || e?.code === 'TASK_NOT_FOUND'
  || (e?.code === 'APP_HOST_ERROR' && isMissingResourceMessage(e?.message, 'task', taskId));

// Live settlement and explicit recovery share the same Host receipt checks.
export function createRunTasks({ sdk, persist }) {
  async function unschedule(r, id, host = sdk) {
    if (!id) return;
    // A control timeout does not cancel the Host request. Terminal cleanup must join it.
    const removals = r.scheduleRemovals ??= new Map();
    if (removals.has(id)) return bounded(removals.get(id));
    r.scheduleIds.add(id); r.meta.scheduleIds = [...r.scheduleIds];
    const removal = Promise.resolve().then(() => host.tasks.unschedule(id)).then(
      (receipt) => {
        check((receipt?.ok === true && !receipt.error) || isScheduleMissing(receipt?.error, id), 'HOST_OPERATION_FAILED');
        r.scheduleIds.delete(id); r.meta.scheduleIds = [...r.scheduleIds];
        return persist(r);
      },
      (err) => {
        if (!isScheduleMissing(err, id)) throw err;
        r.scheduleIds.delete(id); r.meta.scheduleIds = [...r.scheduleIds];
        return persist(r);
      },
    ).finally(() => removals.delete(id));
    removals.set(id, removal);
    try { await bounded(removal); }
    catch (e) {
      if (!r.scheduleIds.has(id)) throw e; // The Host confirmed removal; only the journal write failed.
      r.meta.cleanupPending = true; r.meta.cleanupErrors.push(errorInfo(e)); await persist(r);
    }
  }

  async function delivery(r, host = sdk) {
    if (!r.meta.taskId) return;
    try { r.meta.delivery = copy(await bounded(host.tasks.getDelivery(r.meta.taskId))); }
    catch (e) { r.meta.delivery = { state: 'unknown', delivered: false, error: errorInfo(e) }; }
  }

  async function settleCoreTask(r, outcome) {
    const meta = r.meta;
    if (!meta.coreTaskId) {
      check(!meta.coreTaskCreatePending && !meta.coreTaskSettlementPending, 'CORE_TASK_CREATE_UNCONFIRMED'); return;
    }
    const task = coreTaskReceipt(await bounded(sdk.tasks.get(meta.coreTaskId)), meta.runId, meta.coreTaskId);
    return settleCoreReceipt(r, task, outcome, sdk);
  }

  async function settleCoreReceipt(r, task, outcome, host, allowFailedReconcile = false) {
    const meta = r.meta;
    let settledHere;
    if (!TASK_TERMINAL.has(task.status)) {
      const expected = outcome === 'canceled' && typeof host.tasks?.cancel !== 'function' ? 'failed' : outcome;
      meta.coreTaskSettlementPending = true; meta.coreTaskTerminalExpected = expected; await persist(r);
      const receipt = coreTaskReceipt(await bounded(expected === 'completed'
        ? host.tasks.complete(meta.coreTaskId, { runId: meta.runId, state: 'finished' })
        : expected === 'canceled'
          ? host.tasks.cancel(meta.coreTaskId, taskFailure(meta, 'STOPPED'))
          : host.tasks.fail(meta.coreTaskId, taskFailure(meta, 'CORE_EXECUTION_ENDED'))), meta.runId, meta.coreTaskId);
      check(expected === 'canceled' ? ['canceled', 'aborted'].includes(receipt.status) : receipt.status === expected, 'CORE_TASK_RECEIPT_MISMATCH');
      settledHere = receipt.status;
    } else {
      if (allowFailedReconcile && meta.coreTaskSettlementPending && task.status === 'failed') {
        meta.coreTaskTerminalExpected = 'failed';
      } else if (meta.coreTaskTerminalExpected && !['canceled', 'aborted'].includes(task.status)) {
        check(task.status === meta.coreTaskTerminalExpected, 'CORE_TASK_RECEIPT_MISMATCH');
      }
      if (!meta.coreTaskTerminalExpected) meta.coreTaskTerminalExpected = task.status === 'aborted' ? 'canceled' : task.status;
    }
    // This settles only the authorization record, never runtime or math evidence.
    meta.coreTaskSettlementPending = false; await persist(r);
    return settledHere;
  }

  async function researchRoles(read) {
    const { agents } = ok(await read(() => sdk.agents.list({ lifecycle: 'all' })));
    check(Array.isArray(agents), 'SESSION_RECONCILIATION_FAILED');
    return agents.filter(agent => agent.ownerPluginId === 'hana-math' && ['plugin_private', 'private'].includes(agent.visibility)
      && agent.plugin?.ownerPluginId === 'hana-math' && agent.plugin.kind === 'role' && ROLES.includes(agent.plugin.roleId));
  }

  async function listAgentSessions(host, agentIds, keep, read = fn => bounded(fn()), {
    allowOversizedSkip = false,
    oversizedAgents = null,
  } = {}) {
    const rows = [];
    for (const agentId of new Set(agentIds)) {
      check(typeof agentId === 'string' && agentId.trim(), 'SESSION_RECONCILIATION_FAILED');
      let listed;
      try {
        listed = ok(await read(() => host.sessions.list({ scope: 'own', lifecycle: 'all', ownerPluginId: 'hana-math', agentId })));
      } catch (err) {
        if (allowOversizedSkip && err?.code === 'APP_RPC_MESSAGE_TOO_LARGE') {
          oversizedAgents?.add(agentId);
          continue;
        }
        throw err;
      }
      const { sessions } = listed;
      check(Array.isArray(sessions), 'SESSION_RECONCILIATION_FAILED');
      for (const session of sessions) {
        check(session?.agentId === agentId, 'SESSION_RECONCILIATION_FAILED');
        if (keep(session)) rows.push(session);
      }
    }
    return rows;
  }

  async function reconcile(r, host, {
    allowUnlistedKnownTasks = false,
    allowUnconfirmedSend = false,
    trustAbortFalse = allowUnlistedKnownTasks && !ACTIVE.has(r.meta.state),
  } = {}) {
    const meta = r.meta, errors = [], liveHostResources = new Set();
    const attempt = async (fn, detail = null, onError = null) => {
      try { await fn(); return true; }
      catch (e) {
        onError?.(e);
        errors.push(detail ? { ...errorInfo(e), ...detail } : errorInfo(e));
        return false;
      }
    };
    const schedulesKnown = await attempt(async () => {
      const scheduled = await bounded(host.tasks.listSchedules()); check(Array.isArray(scheduled), 'SCHEDULE_RECONCILIATION_FAILED');
      const owned = new Set();
      for (const item of scheduled) {
        const id = item?.scheduleId;
        check(typeof id === 'string' && id.length > 0, 'SCHEDULE_RECONCILIATION_FAILED');
        const matches = item.pluginId === 'hana-math' && item.handlerKey === HANDLER && item.scope === 'app' && item.payload?.runId === meta.runId;
        check(matches || !r.scheduleIds.has(id), 'SCHEDULE_RECONCILIATION_FAILED');
        if (matches) owned.add(id);
      }
      // Only the Host list proves which one-shots still exist and belong to this run.
      r.scheduleIds = owned;
      meta.scheduleIds = [...owned];
      meta.schedulePending = false;
    });
    if (schedulesKnown) for (const sid of [...r.scheduleIds]) await attempt(() => unschedule(r, sid, host));
    if (schedulesKnown && r.scheduleIds.size > 0) liveHostResources.add('HOST_SCHEDULES_UNCONFIRMED');
    const priorRootSettledMeta = !meta.finalizing && validTerminalEnd(meta.endedAt)
      && meta.taskCreatePending === false && meta.taskSettlementPending === false && ['completed', 'canceled', 'failed'].includes(meta.taskTerminalExpected);
    const priorCoreSettledMeta = !meta.finalizing && validTerminalEnd(meta.endedAt)
      && meta.coreTaskCreatePending === false && meta.coreTaskSettlementPending === false && ['completed', 'canceled', 'failed'].includes(meta.coreTaskTerminalExpected);
    const taskIds = new Set(meta.taskId ? [meta.taskId] : []), coreTaskIds = new Set(meta.coreTaskId ? [meta.coreTaskId] : []);
    let listedTaskIds = new Set();
    const listedRunningTaskIds = new Set(), listedRunningCoreTaskIds = new Set();
    const tasksKnown = await attempt(async () => {
      const tasks = await bounded(host.tasks.list()); check(Array.isArray(tasks), 'TASK_RECONCILIATION_FAILED');
      const matching = tasks.filter((t) => t?.pluginId === 'hana-math' && t.metadata?.researchRunId === meta.runId);
      for (const task of matching) {
        if (!TASK_TERMINAL.has(task?.status)) {
          if (task.metadata?.researchTaskKind === CORE_TASK_KIND) listedRunningCoreTaskIds.add(task.taskId);
          else listedRunningTaskIds.add(task.taskId);
        }
      }
      check(new Set(matching.map((task) => task.taskId)).size === matching.length, 'TASK_RECONCILIATION_CONFLICT');
      listedTaskIds = new Set(matching.map((task) => task.taskId));
      for (const task of matching) {
        if (task.metadata.researchTaskKind === CORE_TASK_KIND) {
          coreTaskReceipt(task, meta.runId); check(task.taskId !== meta.taskId, 'CORE_TASK_RECEIPT_MISMATCH'); coreTaskIds.add(task.taskId);
        } else {
          rootTaskReceipt(task, meta); check(task.taskId !== meta.coreTaskId, 'ROOT_TASK_RECEIPT_MISMATCH'); taskIds.add(task.taskId);
        }
      }
      if (!allowUnlistedKnownTasks) {
        check([...taskIds, ...coreTaskIds].every((id) => listedTaskIds.has(id)
          || (id === meta.taskId && priorRootSettledMeta)
          || (id === meta.coreTaskId && priorCoreSettledMeta)), 'TASK_RECONCILIATION_MISSING');
      }
      check(taskIds.size <= 1 && coreTaskIds.size <= 1, 'TASK_RECONCILIATION_CONFLICT');
      // Listing is discovery for controlled shutdown, never a create receipt or owner binding.
    });
    let available = [];
    const oversizedAgents = new Set();
    const sessionsKnown = await attempt(async () => {
      const missing = meta.sessions.filter(entry => !entry.sessionId);
      const kinds = new Set(missing.map(entry => entry.kind));
      available = await listAgentSessions(host, missing.map(entry => entry.agentId), session => kinds.has(session.kind), undefined, {
        allowOversizedSkip: allowUnlistedKnownTasks,
        oversizedAgents,
      });
    });
    for (const entry of meta.sessions) {
      entry.active = false;
      let sawLiveSession = false;
      let sessionErr = null;
      entry.cleanupPending = !await attempt(async () => {
        const ids = entry.sessionId ? [entry.sessionId] : available.filter((s) => s.ownerPluginId === 'hana-math' && s.visibility === 'plugin_private' && (!Object.hasOwn(s, 'namespace') || s.namespace === 'app')
          && s.agentId === entry.agentId && s.cwd === entry.cwd && s.kind === entry.kind).map((s) => s.sessionId);
        if (ids.length === 0 && allowUnlistedKnownTasks && sessionsKnown && !entry.sessionId) {
          const unsentMissing = entry.sendPending !== true && (!entry.sendState || ['not-sent', 'rejected'].includes(entry.sendState));
          if (!oversizedAgents.has(entry.agentId) || unsentMissing) {
            entry.abortOutcome = 'idle-confirmed';
            return;
          }
          throw failure('APP_RPC_MESSAGE_TOO_LARGE');
        }
        check(ids.length > 0, 'SESSION_CREATE_UNCONFIRMED');
        for (const sessionId of ids) {
          const receipt = await confirmResearchSessionStop(host, { ...entry, sessionId }, {
            allowUnconfirmedSend: allowUnconfirmedSend || entry.role === 'verifier',
            allowMissingSession: true,
            trustAbortFalse,
            onLiveSession: () => { sawLiveSession = true; },
          });
          entry.sessionId = sessionId;
          if (receipt.sessionPath) entry.sessionPath = receipt.sessionPath;
          entry.abortOutcome = receipt.abortOutcome;
          check(['aborted', 'idle-confirmed'].includes(receipt.abortOutcome), 'ABORT_UNCONFIRMED');
        }
      }, { ...(ROLES.includes(entry.role) ? { role: entry.role } : {}), ...(typeof entry.sessionId === 'string' && entry.sessionId ? { sessionId: entry.sessionId } : {}) }, err => { sessionErr = err; });
      if (entry.cleanupPending && (sawLiveSession || sessionErr?.code === 'SESSION_NOT_IDLE')) {
        liveHostResources.add('HOST_SESSIONS_UNCONFIRMED');
      }
    }
    const priorRootTaskSettled = tasksKnown && priorRootSettledMeta;
    const priorCoreTaskSettled = tasksKnown && priorCoreSettledMeta;
    let settled = tasksKnown, coreSettled = tasksKnown;
    for (const taskId of taskIds) {
      let sawNonTerminal = false;
      const confirmed = await attempt(async () => {
        let fetched;
        try { fetched = await bounded(host.tasks.get(taskId)); }
        catch (e) {
          if ((allowUnlistedKnownTasks || priorRootTaskSettled) && taskId === meta.taskId && !listedTaskIds.has(taskId) && isTaskMissing(e, taskId)) {
            meta.taskTerminalExpected ||= 'failed';
            return;
          }
          throw e;
        }
        if (fetched === null) {
          if ((allowUnlistedKnownTasks || priorRootTaskSettled) && taskId === meta.taskId && !listedTaskIds.has(taskId)) {
            meta.taskTerminalExpected ||= 'failed';
            return;
          }
          throw failure('TASK_RECONCILIATION_MISSING');
        }
        if (fetched && !TASK_TERMINAL.has(fetched.status)) sawNonTerminal = true;
        const task = rootTaskReceipt(fetched, { ...meta, taskId });
        if (!TASK_TERMINAL.has(task.status)) {
          meta.taskTerminalExpected = 'failed'; await persist(r);
          const receipt = rootTaskReceipt(await bounded(host.tasks.fail(taskId, taskFailure(meta, 'INTERRUPTED'))), { ...meta, taskId });
          check(receipt.status === 'failed', 'TASK_RECEIPT_MISMATCH');
        } else if (allowUnlistedKnownTasks && meta.taskSettlementPending && task.status === 'failed') {
          meta.taskTerminalExpected = 'failed';
        } else if (meta.taskTerminalExpected && !['aborted', 'canceled'].includes(task.status)) check(task.status === meta.taskTerminalExpected, 'TASK_RECEIPT_MISMATCH');
      });
      if (!confirmed && (sawNonTerminal || listedRunningTaskIds.has(taskId))) liveHostResources.add('HOST_ROOT_TASK_UNCONFIRMED');
      settled = settled && confirmed;
    }
    if (!settled && listedRunningTaskIds.size > 0) liveHostResources.add('HOST_ROOT_TASK_UNCONFIRMED');
    for (const taskId of coreTaskIds) {
      let sawNonTerminal = false;
      const confirmed = await attempt(async () => {
        const allowMissing = taskId === meta.coreTaskId && !listedTaskIds.has(taskId)
          && (allowUnlistedKnownTasks || priorCoreTaskSettled);
        let rawCore;
        try { rawCore = await bounded(host.tasks.get(taskId)); }
        catch (e) {
          if (!allowMissing || !isTaskMissing(e, taskId)) throw e;
          rawCore = null;
        }
        if (allowMissing && rawCore === null) {
          meta.coreTaskSettlementPending = false;
          meta.coreTaskTerminalExpected ||= 'failed';
          return;
        }
        if (rawCore && !TASK_TERMINAL.has(rawCore.status)) sawNonTerminal = true;
        const task = coreTaskReceipt(rawCore, meta.runId, taskId);
        if (taskId === meta.coreTaskId) return settleCoreReceipt(r, task, 'failed', host, allowUnlistedKnownTasks);
        if (!TASK_TERMINAL.has(task.status)) {
          const receipt = coreTaskReceipt(await bounded(host.tasks.fail(taskId, taskFailure(meta, 'INTERRUPTED'))), meta.runId, taskId);
          check(receipt.status === 'failed', 'CORE_TASK_RECEIPT_MISMATCH');
        }
      });
      if (!confirmed && (sawNonTerminal || listedRunningCoreTaskIds.has(taskId))) liveHostResources.add('HOST_CORE_TASK_UNCONFIRMED');
      coreSettled = coreSettled && confirmed;
    }
    if (!coreSettled && listedRunningCoreTaskIds.size > 0) liveHostResources.add('HOST_CORE_TASK_UNCONFIRMED');
    if (meta.taskCreatePending) {
      if (allowUnlistedKnownTasks && tasksKnown && settled) meta.taskCreatePending = false;
      else { errors.push(errorInfo(failure('TASK_CREATE_UNCONFIRMED'))); settled = false; }
    }
    if (meta.coreTaskCreatePending) {
      if (allowUnlistedKnownTasks && tasksKnown && coreSettled) meta.coreTaskCreatePending = false;
      else { errors.push(errorInfo(failure('CORE_TASK_CREATE_UNCONFIRMED'))); coreSettled = false; }
    }
    if (allowUnlistedKnownTasks && tasksKnown) {
      if (settled && !meta.taskId && taskIds.size === 1) meta.taskId = [...taskIds][0];
      if (coreSettled && !meta.coreTaskId && coreTaskIds.size === 1) meta.coreTaskId = [...coreTaskIds][0];
    }
    meta.taskSettlementPending = !settled || taskIds.size > 0 && !meta.taskId;
    meta.coreTaskSettlementPending = !coreSettled || coreTaskIds.size > 0 && !meta.coreTaskId;
    meta.recovery = {
      schedules: schedulesKnown && r.scheduleIds.size === 0, tasks: !meta.taskSettlementPending,
      coreTasks: !meta.coreTaskSettlementPending, sessions: sessionsKnown && meta.sessions.every((s) => !s.cleanupPending),
    };
    meta.cleanupErrors = [...meta.cleanupErrors || [], ...errors].slice(-32);
    meta.cleanupPending = meta.runtimeCleanupPending || errors.length > 0 || !Object.values(meta.recovery).every(Boolean);
    if (settled) await delivery(r, host);
    else meta.delivery = { state: 'failed', delivered: false, error: errors.at(-1) || { code: 'TASK_UNCONFIRMED' } };
    return { errors, liveHostResources: [...liveHostResources] };
  }

  // Discovery and live session checks belong to this attempt only. A complete
  // earlier observation can save task gets only with fresh matching Host rows.
  async function verifyTerminalWorkers(candidates, guard, batch) {
    const read = async (fn) => {
      guard();
      try { return await fn(); } finally { guard(); }
    };
    const schedules = await read(() => sdk.tasks.listSchedules());
    const tasks = await read(() => sdk.tasks.list());
    check(Array.isArray(schedules) && Array.isArray(tasks), 'PROJECT_HISTORY_UNCONFIRMED');
    // Legacy journals can omit selections or even all sessions. Include retired
    // roles for unrecorded children, and keep duplicate IDs regardless of kind.
    const agentIds = (await researchRoles(read)).map(agent => agent.id);
    const runIds = new Set(candidates.map(r => r.meta.runId)), sessionIds = new Set();
    for (const { meta } of candidates) {
      for (const entry of meta.sessions) { agentIds.push(entry.agentId); sessionIds.add(entry.sessionId); }
      for (const role of ['worker', 'verifier']) if (meta.selections?.[role]) agentIds.push(meta.selections[role].agentId);
    }
    const sessionRun = s => /^math-research:([^:]+):/.exec(s.kind)?.[1];
    const sessions = await listAgentSessions(sdk, agentIds, s => sessionIds.has(s.sessionId) || runIds.has(sessionRun(s)), read, {
      allowOversizedSkip: true,
    });
    const scheduled = new Set(schedules.filter((s) => s.pluginId === 'hana-math').map((s) => s.payload?.runId));
    const taskRows = Map.groupBy(tasks, (t) => t.taskId);
    const runTasks = Map.groupBy(tasks.filter((t) => t.pluginId === 'hana-math'), (t) => t.metadata?.researchRunId);
    const sessionRows = Map.groupBy(sessions, (s) => s.sessionId);
    const runSessions = Map.groupBy(sessions, sessionRun);
    const revision = (t) => JSON.stringify([t.taskId, t.status, t.delivery, t.createdAt, t.updatedAt, t.completedAt]);
    for (const r of candidates) {
      guard();
      batch.current = r;
      const m = r.meta;
      const ids = new Set(m.sessions.map((s) => s.sessionId));
      if (scheduled.has(m.runId)) { (batch.errors ??= new Map()).set(r, errorInfo(failure('SCHEDULE_REMAINING'))); continue; }
      if (runTasks.get(m.runId)?.some((t) => t.taskId !== m.taskId && t.taskId !== m.coreTaskId)) {
        (batch.errors ??= new Map()).set(r, errorInfo(failure('TASK_RECONCILIATION_CONFLICT'))); continue;
      }
      const extraSessions = runSessions.get(m.runId)?.filter((s) => !ids.has(s.sessionId)) ?? [];
      if (extraSessions.length > 0) {
        const hasPotentiallyLive = extraSessions.some((s) => s.active === true || !['archived', 'deleted'].includes(s.lifecycle));
        (batch.errors ??= new Map()).set(r, errorInfo(failure(hasPotentiallyLive ? 'UNRECORDED_LIVE_SESSION' : 'UNRECORDED_RUN_SESSION')));
        continue;
      }
      (batch.discoveryConfirmed ??= new Set()).add(r);
      try {
        const prior = batch.reuse && r.terminalTaskProof?.scope === batch.reuse ? r.terminalTaskProof.receipts : null;
        const receipts = new Map();
        let evictedTaskErr = null;
        for (const id of [m.taskId, m.coreTaskId]) {
          const rows = taskRows.get(id) ?? [];
          check(rows.length <= 1, 'TASK_RECONCILIATION_CONFLICT');
          const expected = id === m.taskId ? m.taskTerminalExpected : m.coreTaskTerminalExpected;
          const validate = (task) => {
            if (id === m.taskId) rootTaskReceipt(task, m); else coreTaskReceipt(task, m.runId, id);
            check(task.status === expected || expected === 'canceled' && task.status === 'aborted', 'TASK_RECEIPT_MISMATCH');
          };
          if (rows.length) validate(rows[0]);
          if (prior && rows.length && prior.get(id) === revision(rows[0])) receipts.set(id, prior.get(id));
          else {
            let task;
            try {
              task = await read(() => sdk.tasks.get(id));
            } catch (taskErr) {
              if (rows.length === 0 && isTaskMissing(taskErr, id)) {
                evictedTaskErr ||= failure('TASK_EVICTED');
                continue;
              }
              throw taskErr;
            }
            if (task === null && rows.length === 0) {
              evictedTaskErr ||= failure('TASK_EVICTED');
              continue;
            }
            validate(task); receipts.set(id, revision(task));
          }
        }
        let contextUnavailableErr = null;
        for (const entry of m.sessions) {
          const rows = sessionRows.get(entry.sessionId) ?? [];
          check(rows.length <= 1, 'SESSION_RECONCILIATION_FAILED');
          check(rows[0]?.active !== true, 'SESSION_NOT_IDLE');
          let contextAttempted = false;
          try {
            await verifyResearchSessionIdle({
              sessions: {
                get: async (ref) => {
                  const result = await read(() => sdk.sessions.get(ref));
                  check(result?.session?.active !== true, 'SESSION_NOT_IDLE');
                  return result;
                },
                list: () => ({ sessions: rows }),
                context: (ref) => {
                  contextAttempted = true;
                  return read(() => sdk.sessions.context(ref));
                },
              },
            }, entry, { unlisted: rows.length === 0 });
          } catch (sessionErr) {
            if (contextAttempted && sessionErr?.code === 'APP_HOST_ERROR') {
              contextUnavailableErr ||= failure('SESSION_CONTEXT_UNAVAILABLE');
              continue;
            }
            throw sessionErr;
          }
        }
        if (contextUnavailableErr) throw contextUnavailableErr;
        if (evictedTaskErr) throw evictedTaskErr;
        guard(); batch.confirmed.set(r, receipts);
      } catch (err) {
        (batch.errors ??= new Map()).set(r, errorInfo(err));
        guard();
      } // Unproven resources stay fenced; never attempt cleanup.
    }
  }

  return Object.freeze({ unschedule, delivery, settleCoreTask, verifyTerminalWorkers, reconcile });
}
