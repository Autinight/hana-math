// Project main Goal controller, wired through ProjectService and math_goal.
// Authority callbacks receive the original Host ctx. Timer/event callbacks never
// manufacture an actor, callToken or session context. No LoopManager/worker task.
import { createMainDelivery, reviewFor } from './main-delivery.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { createContextStore } from './context-service.mjs';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { researchModeGuidance } from './research-mode.mjs';
import { managedExplorationGuidance, nativeExplorationState, explorerProjection } from './native-exploration.mjs';
import { stopScope, stopObservation, combineSettlement } from './worker-stop-reconciliation.mjs';
import { validateCompletionNarrative } from './paper-studio/project-read-query.mjs';

export const MAIN_CONTROL_INTERVAL_MS = 30 * 60 * 1000;
export const MAIN_CONTROL_AUDIT_MS = 4 * 60 * 60 * 1000;
export const MAIN_EVENT_URGENT_DEBOUNCE_MS = 3000;
export const MAIN_EVENT_FACT_DEBOUNCE_MS = 45000;
export const MAIN_EVENT_COOLDOWN_MS = 20000;
const MAX_PENDING_EVENTS = 16;
const MODE_CHANGED = 'research_mode_changed';
const REASSESS = 'Reassess all routes globally before dispatching; do not interrupt in-flight workers.';
const APP = 'hana-math', BASE = 'research/main-controls', HANDLER = 'math-project-main-control', CONTROL_MS = 30000;
const BUDGET_WAIT = 'continuation-budget';
const SESSION_SEND_ERROR = 'MAIN_CONTROL_SEND_COMPLETION_FAILED';
const STATES = new Set(['active', 'paused', 'stopping', 'stopped', 'completed', 'blocked']);
const PROJECT = /^project-[a-z0-9][a-z0-9-]{0,59}$/, FACT = /^[a-f0-9]{16}$/;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[\x00-\x1f]/.test(v);
const time = v => Number.isSafeInteger(v) && v >= 0;
const copy = v => structuredClone(v);
const failure = code => Object.assign(new Error(code), { code });
function check(ok, code) { if (!ok) throw failure(code); }
function code(error) { const value = object(error) || error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : null; return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'MAIN_CONTROL_OPERATION_FAILED'; }
function fields(value, allowed, required = ['projectId']) {
  check(object(value) && Object.keys(value).every(k => allowed.includes(k)) && required.every(k => Object.hasOwn(value, k))
    && typeof value.projectId === 'string' && PROJECT.test(value.projectId), 'MAIN_CONTROL_INVALID_INPUT');
}
function binding(value) {
  check(object(value) && value.identityConfirmed === true && ['sessionId', 'sessionPath', 'agentId', 'cwd'].every(k => text(value[k]))
    && (value.kind === null || text(value.kind)), 'MAIN_CONTROL_BINDING_INVALID');
  const exploration = Object.hasOwn(value, 'exploration') ? value.exploration : nativeExplorationState(value.toolSelection);
  check(['available', 'unavailable', 'unknown'].includes(exploration), 'MAIN_CONTROL_BINDING_INVALID');
  return { ...(value.privatePool && { privatePool: true }), sessionId: value.sessionId, sessionPath: value.sessionPath, agentId: value.agentId, cwd: value.cwd, kind: value.kind, identityConfirmed: true, exploration, explorer: explorerProjection(value.explorer, value.agentId) };
}
function validRestartAuthorization(value) {
  return object(value) && Reflect.ownKeys(value).length === 1
    && Object.getOwnPropertyDescriptor(value, 'resume')?.enumerable === true
    && ['none', 'preserve-budget'].includes(Object.getOwnPropertyDescriptor(value, 'resume')?.value);
}
function validateRecord(m, projectId) {
  check(object(m) && m.schemaVersion === 1 && m.projectId === projectId && text(m.goalId) && STATES.has(m.state)
    && Number.isSafeInteger(m.generation) && m.generation > 0 && m.authorization?.explicit === true && time(m.authorization.at)
    && time(m.nextControlAt) && time(m.nextAuditAt) && (m.lastAuditAt === null || time(m.lastAuditAt))
    && typeof m.waiting === 'boolean' && typeof m.continueRequested === 'boolean' && object(m.due) && object(m.ack)
    && object(m.workerStop), 'MAIN_CONTROL_RECORD_INVALID');
  binding(m.main);
  if (Object.hasOwn(m, 'restartAuthorization')) check(validRestartAuthorization(m.restartAuthorization), 'MAIN_CONTROL_RECORD_INVALID');
  if (Object.hasOwn(m, 'restartIntent')) {
    const intent = m.restartIntent;
    check(object(intent) && Object.keys(intent).length === 3 && text(intent.goalId) && time(intent.generation) && intent.generation > 0
      && intent.priorActive === true, 'MAIN_CONTROL_RECORD_INVALID');
  }
  if (Object.hasOwn(m, 'continuationBudget')) {
    const budget = m.continuationBudget;
    check(object(budget) && Object.keys(budget).length === 2 && Object.hasOwn(budget, 'limit') && Object.hasOwn(budget, 'reserved')
      && time(budget.limit) && time(budget.reserved) && (budget.limit === 0 ? budget.reserved === 0 : budget.reserved <= budget.limit), 'MAIN_CONTROL_RECORD_INVALID');
  }
  if (Object.hasOwn(m, 'waitReason')) {
    check([null, 'main-wait', BUDGET_WAIT].includes(m.waitReason), 'MAIN_CONTROL_RECORD_INVALID');
    if (m.waitReason === BUDGET_WAIT) check(m.waiting && m.continuationBudget?.limit > 0
      && m.continuationBudget.reserved === m.continuationBudget.limit, 'MAIN_CONTROL_RECORD_INVALID');
  }
  for (const kind of ['control', 'audit']) if (m.due[kind] !== null) check(object(m.due[kind]) && time(m.due[kind].at)
    && Number.isSafeInteger(m.due[kind].generation) && m.due[kind].generation > 0 && typeof m.due[kind].notified === 'boolean', 'MAIN_CONTROL_RECORD_INVALID');
  if (m.send !== null) check(object(m.send) && text(m.send.id) && Number.isSafeInteger(m.send.generation)
    && ['pending', 'accepted', 'rejected', 'unknown'].includes(m.send.state) && typeof m.send.late === 'boolean', 'MAIN_CONTROL_RECORD_INVALID');
  if (Object.hasOwn(m, 'sessionError')) {
    const event = m.sessionError;
    check(object(event) && Object.keys(event).length === 4 && event.sessionId === m.main.sessionId && event.code === SESSION_SEND_ERROR
      && time(event.generation) && event.generation > 0 && event.generation <= m.generation && time(event.at), 'MAIN_CONTROL_RECORD_INVALID');
  }
  if (Object.hasOwn(m, 'handoffWake')) {
    const wake = m.handoffWake;
    check(object(wake) && time(wake.generation) && wake.generation > 0 && wake.generation <= m.generation
      && (['not-sent', 'not-required'].includes(wake.state) ? wake.sendId === null
        : ['pending', 'accepted', 'rejected', 'unknown'].includes(wake.state) && text(wake.sendId)), 'MAIN_CONTROL_RECORD_INVALID');
  }
  if (m.alarm !== null) check(object(m.alarm) && text(m.alarm.token) && (m.alarm.id === null || text(m.alarm.id)) && time(m.alarm.runAt)
    && Number.isSafeInteger(m.alarm.generation) && ['pending', 'confirmed', 'unknown'].includes(m.alarm.creation)
    && object(m.alarm.cleanup) && ['none', 'pending', 'confirmed', 'failed'].includes(m.alarm.cleanup.state)
    && typeof m.alarm.cleanup.removed === 'boolean', 'MAIN_CONTROL_RECORD_INVALID');
}

/** Dependencies are trusted backend adapters, not model-selected callbacks:
 * authorize(ctx, {projectId, action}) -> 'creator' | 'main'
 * getMainBinding(ctx, {projectId}) -> already verified saved main binding
 * getResearchMode(projectId) -> current project mode (synchronous, optional)
 * verifyCompletion(ctx, {projectId, factIds}) -> {verified:true, projectId, factIds}
 * That adapter confirms canonical fact existence only, not coverage of the goal.
 * stopWorkers(ctx, {projectId, force}) -> {requested:true, cleanupPending:boolean}
 * captureWorkerStopScope({projectId}) -> {targets:[{workerId,runId,complete}]},
 * synchronous loaded-memory capture before the stop intent's first save.
 * inspectMainHandoff({projectId, goalId, main}) -> read-only Project handoff summary
 * checkRetiredMain({projectId, main, guard}) checks the retired session and loads original Worker evidence or throws.
 * observeWorkerStopScope({projectId, goalId, main, scope}) -> scalar target states,
 * synchronous loaded-memory observation only; neither callback receives ctx.
 * recoveryReadiness({projectId, main}) -> {ready:true}, readonly and ctx-free
 * deferHistoricalWork: index journal names at startup, load one project on demand,
 * and require explicit creator resume of a previous Goal. prepareProject is a
 * trusted local read for callers that already selected/authorized the project.
 * No callback is invoked with a synthetic ctx. Optional store/clock are fixtures
 * or trusted infrastructure. This implementation does not create a root task.
 */
export async function createMainControlService(sdk, { authorize, getMainBinding, verifyCompletion, stopWorkers, recoveryReadiness,
  captureWorkerStopScope, observeWorkerStopScope, nextMonitorActivation, onDashboardTerminal, onStateChange, onComplete, getSubprojectSummary, getSubgoalSummary, getStartupKickoff, onStartupKickoffAccepted, acceptMainRebind, deferHistoricalWork = false,
  getResearchMode, verifyRecipient, checkOutstanding, inspectMainHandoff, checkRetiredMain, eventTiming = {},
  store = createContextStore(sdk.dataDir), clock = { now: () => Date.now(), setTimeout, clearTimeout } } = {}) {
  const urgentDebounceMs = Number.isInteger(eventTiming.urgentDebounceMs) && eventTiming.urgentDebounceMs >= 0 ? eventTiming.urgentDebounceMs : MAIN_EVENT_URGENT_DEBOUNCE_MS;
  const factDebounceMs = Number.isInteger(eventTiming.factDebounceMs) && eventTiming.factDebounceMs >= 0 ? eventTiming.factDebounceMs : MAIN_EVENT_FACT_DEBOUNCE_MS;
  const cooldownMs = Number.isInteger(eventTiming.cooldownMs) && eventTiming.cooldownMs >= 0 ? eventTiming.cooldownMs : MAIN_EVENT_COOLDOWN_MS;
  check([authorize, getMainBinding, verifyCompletion, stopWorkers].every(f => typeof f === 'function')
    && ['now', 'setTimeout', 'clearTimeout'].every(k => typeof clock[k] === 'function'), 'MAIN_CONTROL_DEPENDENCY_MISSING');
  const goals = new Map(), damaged = new Set(), tickets = new WeakMap(), restartCandidates = new Map();
  const historicalIds = new Set(), historicalReads = new Map();
  let disposed = false, restartActivation, disposal;
  const restartAllowed = p => p.meta.restartAuthorization?.resume === 'preserve-budget';
  const workerStopSettled = (p, options) => p.meta.workerStop.state === 'not-requested'
    || p.meta.workerStop.state === 'requested' && (p.meta.workerStop.cleanupPending === false
      || workerStopReconciliation(p, options)?.state === 'settled');
  const now = () => { const n = clock.now(); check(time(n), 'MAIN_CONTROL_CLOCK_INVALID'); return n; };
  const location = id => `${BASE}/${id}.json`;
  function bounded(promise, ms = CONTROL_MS) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = clock.setTimeout(() => reject(failure('MAIN_CONTROL_TIMEOUT')), ms); })])
      .finally(() => clock.clearTimeout(timer));
  }
  const wrap = meta => ({ meta, writes: Promise.resolve(), failed: false, ready: false, jobs: new Set(), sendJob: null,
    arming: null, subscription: null, subscriptionJob: null, events: Promise.resolve(), activity: 0, endConsumed: true,
    firstSend: true, consecutiveModelErrors: 0, alarm: meta.alarm ? { meta: meta.alarm, creating: false, cleaning: null, fired: false } : null,
    pendingEvents: [], eventSeq: 0, eventTimer: null, eventDueAt: null, lastEventSentAt: 0, eventWakeReady: false });
  function save(p) {
    // Keep the first wake receipt when a later Beat replaces the latest send.
    const { handoffWake: wake, send } = p.meta;
    if (wake && send?.generation === wake.generation && (wake.state === 'not-sent' || wake.sendId === send.id)) {
      wake.sendId = send.id; wake.state = send.acceptance === 'accepted' ? 'accepted' : send.state;
    }
    p.meta.revision++; const packet = JSON.stringify(p.meta);
    check(Buffer.byteLength(packet) <= 64 * 1024, 'MAIN_CONTROL_RECORD_TOO_LARGE');
    const job = p.writes.catch(() => {}).then(async () => {
      await store.write(location(p.meta.projectId), packet + '\n', true);
      p.failed = false;
    });
    p.writes = track(p, job); job.catch(() => { p.failed = true; p.ready = false; });
    return bounded(job).catch(error => { p.failed = true; p.ready = false; throw error; });
  }
  function track(p, job) { p.jobs.add(job); job.finally(() => p.jobs.delete(job)).catch(() => {}); return job; }
  function active(p, generation = p.meta.generation) { return !disposed && !p.failed && p.ready && p.meta.state === 'active' && p.meta.generation === generation; }
  function markMonitorActivation(p, generation) {
    if (!active(p, generation)) return;
    // Observation is process-local, and cannot affect lifecycle on failure.
    try {
      p.monitorCompletion = null;
      p.monitorCompletionAttempted = false;
      p.dashboardTerminalNotified = false;
      p.monitorActivation = { generation, order: nextMonitorActivation?.(), startedAt: now() };
    } catch { /* unavailable */ }
  }
  function refreshDashboardTerminal(projectId) {
    if (typeof onDashboardTerminal !== 'function' || disposed) return;
    const p = goals.get(projectId), stamp = p?.monitorCompletion;
    if (!stamp || p.dashboardTerminalNotified || p.dashboardTerminalChecking
      || p.dashboardSendCommit || p.alarm?.dashboardCleanupSaving) return;
    p.dashboardTerminalChecking = true;
    try {
      if (!monitorLifecycle(projectId)?.terminal) return;
      p.dashboardTerminalNotified = true;
      setImmediate(() => {
        if (disposed) return;
        try { Promise.resolve(onDashboardTerminal(projectId)).catch(() => {}); } catch { /* advisory */ }
      });
    } catch { /* Observation/delivery cannot change the Goal result. */ }
    finally { p.dashboardTerminalChecking = false; }
  }
  function workerStopReconciliation(p, { disposeCheck = false } = {}) {
    const receipt = p.meta.workerStop;
    if (receipt.state === 'not-requested') return null;
    const unknown = reason => ({ state: 'unknown', source: 'unknown', generation: p.meta.workerStop.generation ?? null, reasons: [reason] });
    if (disposed && !disposeCheck) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
    if (receipt.state !== 'requested') return unknown('WORKER_STOP_RECEIPT_UNCONFIRMED');
    if (!Object.hasOwn(p.meta, 'workerStopScope') || p.meta.workerStopScope === null) return receipt.cleanupPending === false
      ? { state: 'settled', source: 'receipt', generation: receipt.generation ?? null, targets: null, reasons: [] }
      : unknown('WORKER_STOP_UNBOUND_SCOPE');
    const original = p.meta.workerStopScope, epoch = p.meta.generation, main = p.meta.main, projectId = p.meta.projectId, goalId = p.meta.goalId;
    let scope;
    try { scope = stopScope(original, receipt.generation, p.meta.main.privatePool === true); } catch { /* malformed loaded evidence stays unknown */ }
    if (!scope) return unknown('WORKER_STOP_UNBOUND_SCOPE');
    let stamp;
    try { stamp = JSON.stringify({ scope: original, main, receipt }); } catch { return unknown('WORKER_STOP_UNBOUND_SCOPE'); }
    const current = () => {
      try { return (!disposed || disposeCheck === true) && !p.failed && goals.get(projectId) === p && p.meta.projectId === projectId && p.meta.goalId === goalId && p.meta.generation === epoch
        && p.meta.workerStop === receipt && receipt.generation === scope.generation && p.meta.workerStopScope === original && p.meta.main === main
        && JSON.stringify({ scope: original, main, receipt }) === stamp; }
      catch { return false; }
    };
    if (!current()) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
    if (typeof observeWorkerStopScope !== 'function') return unknown('WORKER_STOP_OBSERVER_UNAVAILABLE');
    try {
      const observation = observeWorkerStopScope({ projectId, goalId, main: copy(main), scope,
        ...(disposeCheck === true ? { disposeCheck: true } : {}) });
      if (observation && typeof observation.then === 'function') {
        Promise.resolve(observation).catch(() => {}); return unknown('WORKER_STOP_OBSERVER_ASYNC');
      }
      if (!current()) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
      const targets = stopObservation(observation, p.meta.projectId, scope);
      if (!current()) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
      if (!targets) return unknown('WORKER_STOP_OBSERVATION_INVALID');
      return { state: p.meta.main.privatePool && !targets.length ? 'settled' : combineSettlement(targets.map(target => target.state)), source: 'loaded-memory', generation: scope.generation,
        currentGeneration: epoch, targets, reasons: [...new Set(targets.flatMap(target => target.reasons))] };
    } catch { return unknown(current() ? 'WORKER_STOP_OBSERVATION_FAILED' : 'WORKER_STOP_OBSERVATION_CHANGED'); }
  }
  const visibleState = p => p.historical && ['active', 'stopping'].includes(p.meta.state) ? 'blocked' : p.meta.state;
  // Recovery names the only possible route, not evidence of Host or Worker quiescence.
  function mainDelivery(p, transfer = inspectMainHandoff?.(p.meta)) {
    const { send, handoffWake: wake, sessionError, lateDelivery, main, state, generation } = p.meta;
    const acceptance = ['accepted', 'rejected', 'unknown'].includes(send?.acceptance) ? send.acceptance : null;
    const legacy = send?.state === 'unknown' && send.completionError === SESSION_SEND_ERROR;
    const interrupted = acceptance === 'accepted' && send.invoked === true && !send.notSent
      && (legacy || send.state === 'accepted' && sessionError && !send.completionError)
      && (state !== 'stopped' || send.generation < generation)
      && (!sessionError || sessionError.sessionId === main.sessionId && sessionError.generation >= send.generation)
      && (lateDelivery == null || lateDelivery.id === send.id && lateDelivery.generation === send.generation);
    const committed = transfer?.state === 'committed';
    if (['pending', 'unknown'].includes(wake?.state) || wake?.state === 'not-sent' && p.sendJob || send?.state === 'pending'
      || !interrupted && (send?.state === 'unknown' || sessionError || send?.completionError || committed && Object.hasOwn(transfer, 'retiredReview'))) {
      return { state: 'unsettled', recovery: 'blocked', acceptance };
    }
    if (!interrupted) return { state: 'settled', recovery: committed ? 'resume' : 'none', acceptance };
    let recovery = 'blocked';
    if (state === 'stopped' && send.kind === 'review' && wake?.state === 'accepted'
      && wake.sendId !== send.id && wake.generation <= send.generation) {
      if (transfer?.state === 'aligned' && transfer.sessionId === main.sessionId) recovery = 'new-main';
      const retired = transfer?.retiredReview;
      if (committed && transfer.previousSessionId === main.sessionId && transfer.sessionId !== main.sessionId
        && retired?.generation === generation && retired.sendId === send.id && retired.sendGeneration === send.generation
        && retired.wakeSendId === wake.sendId) recovery = 'resume';
    }
    return { state: 'interrupted', recovery, acceptance };
  }
  function deliveryFields(p, transfer) {
    const delivery = mainDelivery(p, transfer);
    return delivery.recovery === 'none' ? {} : { mainDelivery: delivery };
  }
  function retirementGuard(p, transfer) {
    const { projectId, generation, workerStop, workerStopScope } = p.meta;
    const { state, sessionId } = transfer, stamp = JSON.stringify(p.meta);
    const scope = stopScope(workerStopScope, generation, p.meta.main.privatePool === true);
    check(workerStop.state === 'requested' && workerStop.generation === generation && scope?.targets.every(target => target.complete),
      'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    return (observe = true) => {
      // While Project stages a candidate the original aligned transfer is no longer visible.
      // A committed candidate, in contrast, must remain the exact same binding until activation.
      if (state === 'committed') {
        const current = inspectMainHandoff(p.meta);
        check(current?.state === 'committed' && current.sessionId === sessionId && mainDelivery(p, current).recovery === 'resume',
          'MAIN_CONTROL_SEND_UNSETTLED');
      }
      if (observe !== false) check(workerStopReconciliation(p)?.state === 'settled', 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      check(!disposed && goals.get(projectId) === p && !p.failed && !p.ready && JSON.stringify(p.meta) === stamp, 'MAIN_CONTROL_STALE');
      check(!p.sendJob && !p.dashboardSendCommit && !p.jobs.size, 'MAIN_CONTROL_SEND_UNSETTLED');
      const alarm = p.alarm;
      check(!p.arming && !p.eventTimer && !p.eventWakeReady && (!alarm || !alarm.creating && !alarm.cleaning && !alarm.callbackPending
        && alarm.meta.id === null && alarm.meta.creation === 'confirmed' && alarm.meta.cleanup.state === 'confirmed'
        && alarm.meta.cleanup.removed), 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
    };
  }
  async function prepareMainHandoff(projectId) {
    const p = get(projectId), transfer = inspectMainHandoff?.(p.meta), delivery = mainDelivery(p, transfer);
    if (delivery.state === 'settled') return null;
    check(delivery.recovery === 'new-main', 'MAIN_CONTROL_SEND_UNSETTLED');
    const { generation, send, handoffWake } = p.meta, guard = retirementGuard(p, transfer);
    if (!p.sendJob && p.jobs.size === 1 && p.jobs.has(p.writes) && p.writes === p.sessionErrorWrite) await bounded(p.writes);
    guard(false);
    return { retiredReview: { generation, sendId: send.id, sendGeneration: send.generation, wakeSendId: handoffWake.sendId }, guard };
  }
  function view(p) {
    const reconciliation = workerStopReconciliation(p), state = visibleState(p);
    const mainHandoff = inspectMainHandoff?.(p.meta);
    const { handoffWake: wake, ...snapshot } = copy(p.meta);
    if (mainHandoff?.state === 'committed') mainHandoff.wakeState = 'not-sent';
    if (mainHandoff?.state === 'aligned' && wake) {
      mainHandoff.wakeState = wake.state === 'not-sent' && p.sendJob ? 'pending' : wake.state;
      mainHandoff.wakeGeneration = wake.generation;
      mainHandoff.wakeSendId = wake.sendId;
    }
    return { managed: true, ...snapshot, ...(mainHandoff ? { mainHandoff } : {}), ...deliveryFields(p, mainHandoff), ...(p.historical ? { historicalDeferred: true, state } : {}),
      workerStopReconciliation: reconciliation, persistenceFailed: p.failed, sendInFlight: Boolean(p.sendJob),
      goalCleanupPending: state !== 'active' && (Boolean(p.sendJob || p.meta.sessionError) || p.meta.send?.state === 'unknown'
        || p.historical && p.meta.send?.state === 'pending' || Boolean(p.arming)
        || Boolean(p.alarm && (!p.alarm.meta.cleanup.removed || p.alarm.creating))),
      workerCleanupKnown: typeof p.meta.workerStop.cleanupPending === 'boolean',
      ...(state === 'completed' ? { completionSemantics: {
        decisionBy: 'bound-main', appCheck: 'canonical-fact-existence', targetCoverage: 'not-checked-by-app',
        operatorFinalize: { performedByThisAction: false, observedState: 'unknown' },
      } } : {}) };
  }
  function get(id) {
    check(!damaged.has(id), 'MAIN_CONTROL_RECORD_INVALID');
    const p = goals.get(id);
    check(p || !historicalIds.has(id), 'MAIN_CONTROL_HISTORY_DEFERRED');
    check(p, 'MAIN_CONTROL_NOT_FOUND'); return p;
  }
  async function prepareProject(projectId) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(typeof projectId === 'string' && PROJECT.test(projectId), 'MAIN_CONTROL_INVALID_INPUT');
    if (damaged.has(projectId)) return { state: 'invalid' };
    if (goals.has(projectId)) return { state: 'loaded' };
    if (!historicalIds.has(projectId)) return { state: 'absent' };
    if (!historicalReads.has(projectId)) {
      const load = Promise.resolve().then(async () => {
        let meta;
        try { meta = await bounded(store.readJson(location(projectId))); validateRecord(meta, projectId); }
        catch (error) {
          check(!disposed, 'MAIN_CONTROL_DISPOSED');
          if (code(error) === 'MAIN_CONTROL_TIMEOUT') throw error;
          damaged.add(projectId); return { state: 'invalid' };
        }
        check(!disposed, 'MAIN_CONTROL_DISPOSED');
        goals.set(projectId, { ...wrap(meta), historical: true });
        return { state: 'loaded' };
      }).finally(() => historicalReads.delete(projectId));
      historicalReads.set(projectId, load);
    }
    return historicalReads.get(projectId);
  }
  async function auth(action, args, ctx, allowed) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(object(ctx) && text(ctx.callToken) && text(ctx.sessionPath), 'MAIN_CONTROL_CALLER_UNBOUND');
    const actor = await bounded(Promise.resolve().then(() => authorize(ctx, { projectId: args.projectId, action })));
    check(allowed.includes(actor), 'MAIN_CONTROL_FORBIDDEN'); return actor;
  }
  const delivery = createMainDelivery({ sdk, store, now, active, save, bounded, track, block, check,
    checkBinding, verifyRecipient, collectDue, arm, budgetExhausted, currentMode, recoveryReadiness,
    workerStopSettled, onStartupKickoffAccepted, refreshDashboardTerminal, checkOutstanding });

  function clearEventTimer(p) {
    if (!p?.eventTimer) return;
    clock.clearTimeout(p.eventTimer);
    p.eventTimer = null;
    p.eventDueAt = null;
  }
  function scheduleEventWake(p, baseDelayMs) {
    if (!active(p) || !p.meta.waiting || !p.pendingEvents.length || budgetExhausted(p)) return;
    const generation = p.meta.generation;
    const current = now();
    const cooldownWait = p.lastEventSentAt > 0 ? Math.max(0, p.lastEventSentAt + cooldownMs - current) : 0;
    const delay = Math.max(baseDelayMs, cooldownWait);
    const targetAt = current + delay;
    if (p.eventTimer && p.eventDueAt !== null && p.eventDueAt <= targetAt) return;
    clearEventTimer(p);
    p.eventDueAt = targetAt;
    p.eventTimer = clock.setTimeout(() => {
      p.eventTimer = null;
      p.eventDueAt = null;
      if (!active(p, generation) || !p.meta.waiting || !p.pendingEvents.length || budgetExhausted(p)) return;
      p.eventWakeReady = true;
      kick(p);
    }, delay);
  }
  function eventTarget(projectId) {
    const p = goals.get(projectId);
    return p && !damaged.has(projectId) && !p.historical && active(p) ? p : null;
  }
  function notifyResearchModeChanged(projectId) {
    const p = eventTarget(projectId);
    if (p?.meta.main.privatePool) return delivery.signal(p, 'changedMode');
    return p ? enqueueEvent(p, { seq: ++p.eventSeq, kind: MODE_CHANGED }) : false;
  }
  function notifyEvent(projectId, event) {
    const owner = goals.get(projectId);
    if (owner?.meta.main.privatePool) {
      if (disposed || damaged.has(projectId) || !event || typeof event !== 'object') return false;
      try { return delivery.notify(owner, event); } catch { return false; }
    }
    const p = eventTarget(projectId);
    if (!p || !event || typeof event !== 'object' || !['worker_handoff', 'worker_exited', 'fact_accepted'].includes(event.kind)) return false;
    const workerId = typeof event.workerId === 'string' && event.workerId.trim() ? event.workerId.trim() : 'worker-1';
    const seq = ++p.eventSeq;
    const entry = {
      seq,
      kind: event.kind,
      workerId,
      ...(typeof event.runId === 'string' ? { runId: event.runId } : {}),
      ...(typeof event.subgoalId === 'string' ? { subgoalId: event.subgoalId } : { subgoalId: null }),
      ...(typeof event.status === 'string' ? { status: event.status } : {}),
      ...(typeof event.state === 'string' ? { state: event.state } : {}),
      ...(typeof event.factId === 'string' ? { factId: event.factId } : {}),
      ...(Array.isArray(event.factIds) ? { factIds: [...event.factIds] } : {}),
      ...(typeof event.summary === 'string' && event.summary.trim() ? { summary: event.summary.trim().slice(0, 240) } : {}),
      at: Number.isSafeInteger(event.at) ? event.at : now(),
    };
    return enqueueEvent(p, entry);
  }
  function enqueueEvent(p, entry) {
    const existingIdx = p.pendingEvents.findIndex(item => item.workerId === entry.workerId && item.kind === entry.kind);
    if (existingIdx >= 0) {
      if (entry.kind === 'fact_accepted' && entry.factId) {
        const prev = p.pendingEvents[existingIdx];
        const mergedIds = [...new Set([...(prev.factIds || (prev.factId ? [prev.factId] : [])), entry.factId])].slice(-8);
        entry.factIds = mergedIds;
      }
      p.pendingEvents.splice(existingIdx, 1);
    }
    p.pendingEvents.push(entry);
    if (p.pendingEvents.length > MAX_PENDING_EVENTS) p.pendingEvents.splice(p.pendingEvents[0].kind === MODE_CHANGED ? 1 : 0, 1);
    scheduleEventWake(p, entry.kind === 'fact_accepted' ? factDebounceMs : urgentDebounceMs);
    return true;
  }
  function clearWorkerEvents(projectId, workerId) {
    if (disposed || damaged.has(projectId) || typeof workerId !== 'string' || !workerId.trim()) return 0;
    const p = goals.get(projectId);
    if (!p || !p.pendingEvents.length) return 0;
    const before = p.pendingEvents.length;
    p.pendingEvents = p.pendingEvents.filter(item => !(item.workerId === workerId && (item.kind === 'worker_handoff' || item.kind === 'worker_exited')));
    if (p.pendingEvents.length === 0) {
      clearEventTimer(p);
      p.eventWakeReady = false;
    }
    return before - p.pendingEvents.length;
  }
  function formatEventLines(events) {
    return events.map(ev => {
      const workerTag = ev.workerLabel ? `${ev.workerId} (${ev.workerLabel})` : ev.workerId;
      const sg = ev.subgoalId ? ` on ${ev.subgoalId}` : '';
      if (ev.kind === 'worker_handoff') {
        const fids = Array.isArray(ev.factIds) && ev.factIds.length ? ` | facts: [${ev.factIds.map(id => id.slice(0, 8)).join(', ')}]` : '';
        const sum = ev.summary ? ` | "${ev.summary.replace(/\s+/g, ' ').slice(0, 140)}"` : '';
        return `- [worker_handoff] ${workerTag} finished (${ev.status || 'completed'})${sg}${fids}${sum}`;
      }
      if (ev.kind === 'worker_exited') {
        return `- [worker_exited] ${workerTag} ended (${ev.state || 'finished'})${sg} and is now idle.`;
      }
      const fids = Array.isArray(ev.factIds) && ev.factIds.length ? ev.factIds : (ev.factId ? [ev.factId] : []);
      const fidText = fids.length ? fids.map(id => id.slice(0, 8)).join(', ') : 'new fact';
      return `- [fact_accepted] ${workerTag} verified ${fidText}${sg}`;
    });
  }
  async function block(p, error) {
    if (p.meta.state === 'active') { p.ready = false; p.meta.state = 'blocked'; p.meta.generation++; }
    clearEventTimer(p); p.eventWakeReady = false;
    cancelAlarmCallback(p.alarm);
    p.meta.error ||= code(error); await save(p).catch(() => {});
    await cleanupAlarm(p, p.alarm).catch(() => {});
  }
  function collectDue(p) {
    const n = now(); let fresh = false;
    for (const [kind, field, interval] of [['control', 'nextControlAt', MAIN_CONTROL_INTERVAL_MS], ['audit', 'nextAuditAt', MAIN_CONTROL_AUDIT_MS]]) {
      if (n < p.meta[field]) continue;
      // Coalesce missed periods into their latest anchored point, not all future
      // obligations into an older accepted-but-unacknowledged delivery.
      const at = p.meta[field] + Math.floor((n - p.meta[field]) / interval) * interval;
      const next = at + interval;
      check(time(at) && time(next), 'MAIN_CONTROL_CLOCK_INVALID');
      p.meta.due[kind] = { at, generation: p.meta.generation, notified: false };
      p.meta[field] = next;
      fresh = true;
    }
    return fresh;
  }
  function budgetExhausted(p) {
    const budget = p.meta.continuationBudget;
    return budget?.limit > 0 && budget.reserved >= budget.limit;
  }
  function enterBudgetWait(p) {
    p.meta.waiting = true;
    p.meta.waitReason = BUDGET_WAIT;
    p.meta.continueRequested = false;
  }
  function wanted(p) {
    return Object.values(p.meta.due).some(v => v && !v.notified)
      || p.meta.continueRequested && !p.meta.waiting
      || p.eventWakeReady && p.meta.waiting && p.pendingEvents.length > 0 && !budgetExhausted(p);
  }
  function currentMode(projectId) {
    return typeof getResearchMode === 'function' && getResearchMode(projectId) === 'focused' ? 'focused' : 'default';
  }
  function instructions(mode, points, kind) {
    const due = ['control', 'audit'].filter(k => points[k] !== null);
    const guidance = researchModeGuidance(mode, due.join('+') || kind);
    if (due.length) {
      const times = due.map(k => `${k}=${points[k]}`).join(', ');
      return `Review due: ${times}. ${guidance} Acknowledge exact due points via math_goal_main before waiting.`;
    }
    return (kind === 'event'
      ? 'Event update (no beat due; no acknowledge needed; call math_goal_main wait when done). Check handoffs and verified facts; update subgoals and reassign idle workers via math_assign + math_project_main(start). '
      : 'Continue active work or call math_goal_main wait when idle. ') + guidance;
  }
  function prompt(p, sending, promptEvents) {
    const changed = promptEvents.some(e => e.kind === MODE_CHANGED);
    const workers = promptEvents.filter(e => e.kind !== MODE_CHANGED);
    const base = `Project ${p.meta.projectId} | Goal ${p.meta.goalId} (gen ${sending.generation}). `
      + (p.recoveryReview ? 'Restart review: first read math_project_main status before starting new runs. Old runs are not replayed. ' : '')
      + (changed ? 'Research mode changed. ' : '')
      + (changed || p.firstSend && sending.generation > 1 ? `${REASSESS} ` : '')
      + instructions(currentMode(p.meta.projectId), sending.points, sending.kind) + ' '
      + managedExplorationGuidance(p.meta.main.explorer).trim();
    const extras = [];
    if (workers.length > 0) {
      extras.push(['Worker events:', ...formatEventLines(workers)].join('\n'));
    }
    if (sending.kind !== 'continue' && typeof getSubgoalSummary === 'function') {
      try {
        const sgSummary = getSubgoalSummary(p.meta.projectId);
        if (typeof sgSummary === 'string' && sgSummary.trim().length > 0) extras.push(sgSummary.trim());
      } catch { /* advisory */ }
    }
    if (sending.kind === 'review' && typeof getSubprojectSummary === 'function') {
      try {
        const summary = getSubprojectSummary(p.meta.projectId);
        if (typeof summary === 'string' && summary.trim().length > 0) extras.push(summary.trim());
      } catch { /* advisory */ }
    }
    const textBody = extras.length ? `${base}\n${extras.join('\n')}` : base;
    return p.startupPrefix ? `${p.startupPrefix}\n${textBody}` : textBody;
  }
  async function checkBinding(p) {
    const info = await readResearchSessionInfo(sdk, { sessionId: p.meta.main.sessionId }, { namespace: 'home' });
    check(info.lifecycle === 'active' && info.sessionId === p.meta.main.sessionId && info.path === p.meta.main.sessionPath
      && info.agentId === p.meta.main.agentId && info.cwd === p.meta.main.cwd && info.kind === p.meta.main.kind, 'MAIN_CONTROL_BINDING_MISMATCH');
  }
  function kick(p) {
    if (p.meta.main.privatePool) return delivery.kick(p);
    if (!active(p) || p.sendJob || p.meta.send?.state === 'unknown' || !wanted(p)) return;
    const generation = p.meta.generation;
    const job = Promise.resolve().then(async () => {
      await bounded(checkBinding(p));
      if (!active(p, generation) || !wanted(p)) return;
      if (p.restartGuard === generation) {
        check(typeof recoveryReadiness === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
        const readiness = await bounded(Promise.resolve().then(() => recoveryReadiness({ projectId: p.meta.projectId, main: copy(p.meta.main) })));
        if (!active(p, generation) || !wanted(p)) return;
        check(readiness?.ready === true, 'MAIN_CONTROL_RECOVERY_NOT_READY');
        check(workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
        if (!active(p, generation) || !wanted(p)) return;
        p.restartGuard = null;
      }
      const sending = { id: `send-${randomUUID()}`, generation, state: 'pending', invoked: false, at: now(), settledAt: null, late: false,
        points: Object.fromEntries(['control', 'audit'].map(k => [k, p.meta.due[k] && !p.meta.due[k].notified ? p.meta.due[k].at : null])) };
      const hasDue = Object.values(sending.points).some(v => v !== null);
      const isEventWake = !hasDue && p.eventWakeReady && p.meta.waiting && p.pendingEvents.length > 0;
      sending.kind = hasDue ? 'review' : isEventWake ? 'event' : 'continue';
      let eventMaxSeq = 0;
      p.eventWakeReady = false;
      clearEventTimer(p);
      if (sending.kind === 'continue' || sending.kind === 'event') {
        if (budgetExhausted(p)) {
          enterBudgetWait(p);
          await save(p);
          return;
        }
        // This is a durable reservation, not an actual model invocation count.
        // Cancellation, rejection and unknown delivery never refund it.
        if (p.meta.continuationBudget?.limit > 0) p.meta.continuationBudget.reserved++;
        if (sending.kind === 'event') {
          p.meta.waiting = false;
          p.meta.waitReason = null;
        }
      } else if (budgetExhausted(p)) {
        enterBudgetWait(p);
      } else {
        p.meta.waiting = false;
        p.meta.waitReason = null;
      }
      p.meta.send = sending;
      p.meta.continueRequested = false;
      await save(p); // Reserve together with pending, before any SDK send.
      if (!active(p, generation) || sending.kind === 'continue' && p.meta.waiting) {
        sending.state = 'rejected';
        sending.notSent = true;
        await save(p);
        return;
      }
      const raw = track(p, Promise.resolve().then(() => {
        if (!active(p, generation) || sending.kind === 'continue' && p.meta.waiting) { sending.notSent = true; return { accepted: false, sessionId: p.meta.main.sessionId, sessionPath: p.meta.main.sessionPath }; }
        eventMaxSeq = p.pendingEvents.at(-1)?.seq ?? 0;
        const text = prompt(p, sending, p.pendingEvents);
        if (p.firstSend) { p.firstSend = false; p.endConsumed = false; }
        sending.invoked = true;
        return sdk.sessions.send({ sessionId: p.meta.main.sessionId, deliverAs: 'steer', text });
      }).then(async receipt => {
        const identity = receipt?.sessionPath === p.meta.main.sessionPath && (!receipt.sessionId || receipt.sessionId === p.meta.main.sessionId)
          && (!receipt.sessionRef || receipt.sessionRef.sessionId === p.meta.main.sessionId && receipt.sessionRef.sessionPath === p.meta.main.sessionPath);
        sending.state = identity && receipt.accepted === true && receipt.ok !== false && !receipt.error ? 'accepted'
          : identity && receipt.accepted === false ? 'rejected' : 'unknown';
        sending.acceptance = sending.state;
        sending.settledAt = now(); sending.late = !active(p, generation);
        if (sending.late) p.meta.lateDelivery = { id: sending.id, generation, state: sending.state, at: sending.settledAt };
        if (sending.state === 'accepted' && p.meta.generation === generation) p.recoveryReview = false;
        if (sending.state === 'accepted' && p.startupPrefix) {
          p.startupPrefix = null;
          try { await onStartupKickoffAccepted?.(p.meta.projectId); } catch {}
        }
        if (sending.state === 'accepted') {
          for (const k of ['control', 'audit']) {
            if (p.meta.due[k]?.generation === generation && p.meta.due[k].at === sending.points[k]) p.meta.due[k].notified = true;
          }
          if (eventMaxSeq > 0) p.pendingEvents = p.pendingEvents.filter(item => item.seq > eventMaxSeq);
          if (sending.kind === 'event') p.lastEventSentAt = now();
        }
        // A raw send receipt can arrive after the bounded sendJob has cleared.
        // Do not wake the dashboard until the acceptance is durably recorded.
        p.dashboardSendCommit = sending;
        try { await save(p); }
        finally { if (p.dashboardSendCommit === sending) p.dashboardSendCommit = null; }
        refreshDashboardTerminal(p.meta.projectId);
        check(sending.state === 'accepted' || sending.notSent, sending.state === 'rejected' ? 'MAIN_CONTROL_SEND_REJECTED' : 'MAIN_CONTROL_SEND_UNKNOWN');
      }, async error => {
        sending.state = 'unknown'; sending.settledAt = now(); sending.late = !active(p, generation); sending.error = code(error);
        if (sending.late) p.meta.lateDelivery = { id: sending.id, generation, state: 'unknown', at: sending.settledAt };
        await save(p); throw error;
      }));
      try { await bounded(raw); }
      catch (error) {
        if (sending.state === 'pending') { sending.state = 'unknown'; sending.error = code(error); await save(p).catch(() => {}); }
        if (active(p, generation)) await block(p, error);
      }
    }).finally(async () => {
      // Let the last already-reserved send settle (or be explicitly cancelled)
      // before latching wait, rather than cancelling it merely for using the last slot.
      if (active(p, generation) && budgetExhausted(p) && p.meta.waitReason !== BUDGET_WAIT) {
        enterBudgetWait(p);
        await save(p);
      }
    }).catch(error => { if (active(p, generation)) return block(p, error); });
    p.sendJob = job; track(p, job);
    job.finally(() => {
      if (p.sendJob === job) p.sendJob = null;
      refreshDashboardTerminal(p.meta.projectId);
      if (active(p) && wanted(p)) kick(p);
    }).catch(() => {});
  }
  function cancelAlarmCallback(alarm) {
    alarm?.cancelCallback?.();
  }
  function waitAlarmDeadline(p, alarm, generation) {
    return new Promise((resolve, reject) => {
      let timer;
      const finish = () => { clock.clearTimeout(timer); alarm.cancelWait = null; resolve(); };
      alarm.cancelWait = finish;
      const wake = () => {
        try {
          if (p.alarm !== alarm || !active(p, generation)) return finish();
          const remaining = alarm.meta.runAt - now();
          if (remaining <= 0) return finish();
          // A long wait must not overflow the native timer or move the anchor.
          timer = clock.setTimeout(wake, Math.min(remaining, 2147483647));
        } catch (error) { clock.clearTimeout(timer); alarm.cancelWait = null; reject(error); }
      };
      wake();
    });
  }
  function scheduleReceipt(p, alarm, value) {
    check(value?.pluginId === APP && value.scope === 'app' && value.handlerKey === HANDLER && text(value.scheduleId)
      && value.runAt === alarm.meta.runAt && value.intervalMs === null
      && value.payload?.projectId === p.meta.projectId && value.payload.goalId === p.meta.goalId
      && value.payload.generation === alarm.meta.generation && value.payload.token === alarm.meta.token, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
    check((!alarm.meta.id || alarm.meta.id === value.scheduleId)
      && (!alarm.receivedId || alarm.receivedId === value.scheduleId), 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
    alarm.receivedId = value.scheduleId; return value;
  }
  function cleanupAlarm(p, alarm, guard) {
    cancelAlarmCallback(alarm);
    if (!alarm || alarm.meta.cleanup.removed) return Promise.resolve();
    if (alarm.cleaning) return alarm.cleaning;
    if (!alarm.meta.id) return Promise.resolve(); // Unknown creation remains visible; a late receipt performs cleanup.
    const id = alarm.meta.id;
    const isScheduleMissing = error => ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(error?.code)
      || (error?.code === 'APP_HOST_ERROR' && error?.message === 'schedule does not exist or is not accessible');
    const job = Promise.resolve().then(async () => {
      alarm.meta.cleanup = { state: 'pending', removed: false, scheduleId: id, error: null }; await save(p);
      let receipt;
      try { receipt = await bounded(Promise.resolve().then(() => { guard?.(); return sdk.tasks.unschedule(id); })); }
      catch (error) {
        if (!isScheduleMissing(error)) throw error;
        receipt = { ok: true, alreadyRemoved: true };
      }
      if (!receipt?.ok && isScheduleMissing(receipt?.error)) receipt = { ok: true, alreadyRemoved: true };
      check(receipt?.ok === true && !receipt.error, 'MAIN_CONTROL_UNSCHEDULE_UNCONFIRMED');
      alarm.dashboardCleanupSaving = true;
      alarm.meta.id = null; alarm.meta.cleanup = { state: 'confirmed', removed: true, scheduleId: id, error: null };
      try { await save(p); } finally { alarm.dashboardCleanupSaving = false; }
      refreshDashboardTerminal(p.meta.projectId);
    }).catch(async error => { alarm.meta.cleanup.state = 'failed'; alarm.meta.cleanup.error = code(error); await save(p).catch(() => {}); throw error; });
    alarm.cleaning = track(p, job);
    job.finally(() => { if (alarm.cleaning === job) alarm.cleaning = null; }).catch(() => {});
    return alarm.cleaning;
  }
  function arm(p) {
    if (!active(p) || p.arming) return p.arming || Promise.resolve();
    const runAt = Math.min(p.meta.nextControlAt, p.meta.nextAuditAt), generation = p.meta.generation;
    if (p.alarm && !p.alarm.meta.cleanup.removed && p.alarm.meta.runAt === runAt && p.alarm.meta.generation === generation) return Promise.resolve();
    const job = Promise.resolve().then(async () => {
      await cleanupAlarm(p, p.alarm);
      if (!active(p, generation)) return;
      check(!p.alarm?.creating && (!p.alarm || p.alarm.meta.cleanup.removed), 'MAIN_CONTROL_SCHEDULE_UNSETTLED');
      const meta = { token: randomUUID(), generation, id: null, runAt, creation: 'pending', cleanup: { state: 'none', removed: false, error: null } };
      const alarm = { meta, creating: true, cleaning: null, fired: false }; p.alarm = alarm; p.meta.alarm = meta; await save(p);
      if (!active(p, generation)) { alarm.creating = false; meta.creation = 'confirmed'; meta.cleanup = { state: 'confirmed', removed: true, error: null }; await save(p); return; }
      const raw = track(p, Promise.resolve().then(() => sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt,
        label: 'Math main control deadline', payload: { projectId: p.meta.projectId, goalId: p.meta.goalId, generation, token: meta.token } })).then(async value => {
        const receipt = scheduleReceipt(p, alarm, value); alarm.creating = false; meta.creation = 'confirmed';
        if (!meta.cleanup.removed) meta.id = receipt.scheduleId;
        await save(p);
        if (!active(p, generation) || alarm.fired && !alarm.callbackPending) await cleanupAlarm(p, alarm);
      }));
      try { await bounded(raw); }
      catch (error) {
        if (meta.creation === 'pending') meta.creation = 'unknown';
        if (p.alarm === alarm && p.meta.generation === generation) await block(p, error);
      }
    }).catch(error => { if (p.meta.generation === generation) return block(p, error); });
    p.arming = job; track(p, job);
    job.finally(() => { if (p.arming === job) p.arming = null;
      refreshDashboardTerminal(p.meta.projectId);
      if (active(p) && p.alarm?.meta.cleanup.removed && !p.alarm.creating && !p.alarm.callbackPending) arm(p);
    }).catch(() => {});
    return job;
  }
  function activity(p, data, sourcePath) {
    if (disposed || p.failed || !data || sourcePath !== p.meta.main.sessionPath
      || Object.hasOwn(data, 'sessionId') && data.sessionId !== p.meta.main.sessionId) return;
    if (data.type === 'error') {
      if (data.source !== 'session:send') return;
      // Project can already have retired this subscription's Main while
      // the paused Goal is still checking the replacement's readiness.
      const transfer = inspectMainHandoff?.(p.meta);
      if (transfer && transfer.sessionId !== p.meta.main.sessionId) return;
      // Host identifies the session, not the request. Only a send receipt can change acceptance.
      p.meta.sessionError = { sessionId: p.meta.main.sessionId, generation: p.meta.generation, at: now(), code: SESSION_SEND_ERROR };
      if (p.meta.state === 'stopped') {
        p.meta.error ||= SESSION_SEND_ERROR;
        save(p).catch(() => {});
        p.sessionErrorWrite = p.writes;
      } else track(p, block(p, failure(SESSION_SEND_ERROR)));
      return;
    }
    if (p.meta.state !== 'active') return;
    const generation = p.meta.generation;
    // Native Stop may remove the Pi subscription before agent_end is forwarded.
    // Fence immediately on this stable event, including during preparation; do
    // not infer its initiator from reason. Preparation-only session_status is
    // not a stable Stop signal, so detection of every external Stop is NOT promised.
    if (data.type === 'turn_end' && data.aborted === true) {
      p.endConsumed = true;
      p.meta.lastInterruption = { generation, at: now(), source: 'turn_end', reason: 'aborted', actorKnown: false };
      track(p, block(p, failure('MAIN_CONTROL_MAIN_INTERRUPTED'))); return;
    }
    if (!active(p)) return;
    if (p.meta.main.privatePool && data.type === 'agent_start') { p.endConsumed = false; return; }
    if (data.type === 'agent_start') {
      const activity = ++p.activity; p.endConsumed = false;
      p.events = track(p, p.events.then(async () => {
        if (!active(p, generation) || p.activity !== activity) return;
        if (!budgetExhausted(p)) {
          p.meta.waiting = false;
          p.meta.waitReason = null;
        }
        await save(p);
      }).catch(error => block(p, error)));
      return;
    }
    if (data.type !== 'agent_end' || data.willRetry === true) return;
    // Only role/stopReason metadata is consumed, never message content or TASK.
    const message = Array.isArray(data.messages) ? data.messages.filter(m => m?.role === 'assistant').at(-1) : null;
    const reason = message?.stopReason;
    if (!['stop', 'toolUse', 'length', 'error', 'aborted'].includes(reason)) return;
    if (reason === 'aborted') {
      p.endConsumed = true;
      p.meta.lastInterruption = { generation, at: now(), source: 'agent_end', reason, actorKnown: false };
      track(p, block(p, failure('MAIN_CONTROL_MAIN_INTERRUPTED'))); return;
    }
    if (reason === 'error') {
      p.consecutiveModelErrors = (p.consecutiveModelErrors || 0) + 1;
      if (p.consecutiveModelErrors >= 3) {
        p.endConsumed = true;
        p.meta.lastInterruption = { generation, at: now(), source: 'agent_end', reason, actorKnown: false };
        track(p, block(p, failure('MAIN_CONTROL_MAIN_INTERRUPTED'))); return;
      }
      // Transient provider error: leave Goal active so the next control beat can resume without bricking overnight runs.
      return;
    }
    p.consecutiveModelErrors = 0;
    if (p.meta.main.privatePool) {
      p.endConsumed = true;
      if (collectDue(p)) track(p, save(p).then(() => arm(p)).then(() => kick(p)).catch(error => block(p, error)));
      return;
    }
    if (p.endConsumed) {
      if (p.meta.waiting && p.pendingEvents.length > 0 && !budgetExhausted(p)) scheduleEventWake(p, 0);
      return;
    }
    p.endConsumed = true;
    const activity = p.activity;
    p.events = track(p, p.events.then(async () => {
      if (!active(p, generation) || p.activity !== activity) return;
      if (!p.meta.waiting) p.meta.continueRequested = true;
      await save(p); kick(p);
    }).catch(error => block(p, error)));
  }
  async function subscribe(p) {
    if (p.subscription) return;
    const { sessionId, sessionPath } = p.meta.main;
    if (!p.subscriptionJob) p.subscriptionJob = track(p, Promise.resolve().then(() => sdk.bus.subscribe((data, sourcePath) => {
      if (p.meta.main.sessionId === sessionId) activity(p, data, sourcePath);
    }, { sessionPath, types: ['agent_start', 'agent_end', 'turn_end', 'error'] })).then(async handle => {
      check(typeof handle === 'function', 'MAIN_CONTROL_SUBSCRIPTION_INVALID'); p.subscription = handle;
      if (handle.ready) await bounded(handle.ready);
      if (disposed) await bounded(Promise.resolve().then(() => handle.disposeAsync ? handle.disposeAsync() : handle()));
    }, error => {
      // No handle was returned. A subsequent explicit resume can subscribe;
      // a timeout of the outer wait alone does not release a pending request.
      if (p.meta.handoffWake?.state === 'not-sent') p.subscriptionJob = null;
      throw error;
    }));
    await bounded(p.subscriptionJob);
  }
  async function start(args, ctx) {
    fields(args, ['projectId', 'authorized', 'maxAutomaticContinues', 'restartAuthorization'], ['projectId', 'authorized']);
    if (Object.hasOwn(args, 'restartAuthorization')) check(validRestartAuthorization(args.restartAuthorization), 'MAIN_CONTROL_INVALID_INPUT');
    check(args.authorized === true, 'MAIN_CONTROL_AUTHORIZATION_REQUIRED');
    if (Object.hasOwn(args, 'maxAutomaticContinues')) check(time(args.maxAutomaticContinues), 'MAIN_CONTROL_INVALID_INPUT');
    await auth('start', args, ctx, ['creator']);
    if (deferHistoricalWork) {
      check(!disposed, 'MAIN_CONTROL_DISPOSED');
      check(!damaged.has(args.projectId), 'MAIN_CONTROL_RECORD_INVALID');
      check(!historicalIds.has(args.projectId) && !goals.has(args.projectId), 'MAIN_CONTROL_ALREADY_EXISTS');
    }
    const mainBinding = await bounded(Promise.resolve().then(() => getMainBinding(ctx, { projectId: args.projectId })));
    const main = binding(mainBinding);
    if (deferHistoricalWork) check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(!damaged.has(args.projectId), 'MAIN_CONTROL_RECORD_INVALID'); check(!goals.has(args.projectId), 'MAIN_CONTROL_ALREADY_EXISTS');
    const n = now(), p = wrap({ schemaVersion: 1, projectId: args.projectId, goalId: `goal-${randomUUID()}`, revision: 0, generation: 1,
      state: 'active', authorization: { explicit: true, at: n },
      ...(Object.hasOwn(args, 'restartAuthorization') ? { restartAuthorization: copy(args.restartAuthorization) } : {}), main, nextControlAt: n, nextAuditAt: n, lastAuditAt: null,
      due: { control: null, audit: null }, ack: { control: null, audit: null }, waiting: false, continueRequested: false,
      send: null, lateDelivery: null, alarm: null, workerStop: { state: 'not-requested', cleanupPending: null }, completion: null, error: null,
      ...(Object.hasOwn(args, 'maxAutomaticContinues') ? { continuationBudget: { limit: args.maxAutomaticContinues, reserved: 0 } } : {}) });
    goals.set(args.projectId, p); collectDue(p);
    if (typeof getStartupKickoff === 'function') {
      const prefix = await getStartupKickoff(args.projectId, mainBinding);
      if (typeof prefix === 'string' && prefix.length > 0) p.startupPrefix = prefix;
    }
    const generation = p.meta.generation;
    try { await save(p); await subscribe(p); p.ready = true; await arm(p); kick(p); markMonitorActivation(p, generation); return view(p); }
    catch (error) { await block(p, error); throw error; }
  }
  async function startFromSetup(projectId, mainBinding, options = {}) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(typeof projectId === 'string' && PROJECT.test(projectId), 'MAIN_CONTROL_INVALID_INPUT');
    check(!damaged.has(projectId), 'MAIN_CONTROL_RECORD_INVALID');
    check(!historicalIds.has(projectId) && !goals.has(projectId), 'MAIN_CONTROL_ALREADY_EXISTS');
    if (Object.hasOwn(options, 'maxAutomaticContinues')) check(time(options.maxAutomaticContinues), 'MAIN_CONTROL_INVALID_INPUT');
    const main = binding(mainBinding);
    const n = now(), p = wrap({ schemaVersion: 1, projectId, goalId: `goal-${randomUUID()}`, revision: 0, generation: 1,
      state: 'active', authorization: { explicit: true, at: n }, main, nextControlAt: n, nextAuditAt: n, lastAuditAt: null,
      due: { control: null, audit: null }, ack: { control: null, audit: null }, waiting: false, continueRequested: false,
      send: null, lateDelivery: null, alarm: null, workerStop: { state: 'not-requested', cleanupPending: null }, completion: null, error: null,
      ...(Object.hasOwn(options, 'maxAutomaticContinues') ? { continuationBudget: { limit: options.maxAutomaticContinues, reserved: 0 } } : {}) });
    goals.set(projectId, p); collectDue(p);
    // Project setup delivers the initial review notice inside its single combined kickoff message.
    if (main.privatePool) p.setupPending = true;
    else {
      if (p.meta.due.control) p.meta.due.control.notified = true;
      if (p.meta.due.audit) p.meta.due.audit.notified = true;
    }
    p.firstSend = false;
    const generation = p.meta.generation;
    try {
      await save(p); await subscribe(p); p.ready = true; await arm(p);
      check(active(p, generation), p.meta.error || 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
      markMonitorActivation(p, generation);
      return { goalId: p.meta.goalId, generation, controlAt: p.meta.due.control?.at ?? null, auditAt: p.meta.due.audit?.at ?? null };
    } catch (error) {
      await block(p, error);
      throw error;
    }
  }
  async function startupAccepted(projectId, info) {
    const p = get(projectId);
    if (!p.meta.main.privatePool || !p.setupPending) return;
    check(active(p, info.generation) && p.meta.goalId === info.goalId, 'MAIN_CONTROL_STALE');
    for (const k of ['control', 'audit']) {
      const point = p.meta.due[k];
      if (point?.generation === info.generation && point.at === info[k + 'At']) point.notified = true;
    }
    p.setupPending = false;
    await save(p);
    kick(p);
  }
  async function outstanding(projectId) {
    const p = goals.get(projectId);
    return p?.meta.main.privatePool ? delivery.outstanding(p) : [];
  }
  function rosterChanged(projectId, change) {
    const p = eventTarget(projectId);
    return !!p?.meta.main.privatePool && delivery.signal(p, change);
  }
  async function failSetup(projectId, cause) {
    const p = goals.get(projectId);
    if (!p || !active(p)) return;
    await block(p, cause || failure('MAIN_CONTROL_SEND_UNKNOWN'));
  }
  function assertResumable(p, { creatorOverride = false, retired = false, allowAlignedWorkerStopRecovery = false } = {}) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check((['paused', 'stopped', 'blocked'].includes(p.meta.state) || p.historical && p.meta.state === 'active')
      && !p.failed, 'MAIN_CONTROL_NOT_RESUMABLE');
    check(!p.sendJob && !p.arming && (p.meta.send?.state !== 'pending')
      && (creatorOverride || retired || p.meta.send?.state !== 'unknown' && !p.meta.sessionError), 'MAIN_CONTROL_SEND_UNSETTLED');
    check(p.meta.workerStop.state !== 'pending'
      && (creatorOverride || allowAlignedWorkerStopRecovery || p.meta.workerStop.state !== 'unknown'), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
  }
  async function resume(args, ctx) {
    fields(args, ['projectId', 'maxAutomaticContinues']);
    if (Object.hasOwn(args, 'maxAutomaticContinues')) check(time(args.maxAutomaticContinues), 'MAIN_CONTROL_INVALID_INPUT');
    const actor = await auth('resume', args, ctx, ['creator', 'main']);
    if (actor === 'main' && Object.hasOwn(args, 'maxAutomaticContinues')) throw failure('MAIN_CONTROL_FORBIDDEN');
    if (deferHistoricalWork) await prepareProject(args.projectId);
    const p = get(args.projectId);
    check(!p.resumingHistorical, 'MAIN_CONTROL_RESUME_IN_PROGRESS');
    const options = { selfResume: actor === 'main' };
    if (!p.historical) return resumeGoal(p, args, ctx, options);
    p.resumingHistorical = true;
    try { return await resumeGoal(p, args, ctx, options); }
    finally { p.resumingHistorical = false; }
  }
  async function resumeByParent(projectId, args = {}) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(typeof projectId === 'string' && PROJECT.test(projectId), 'MAIN_CONTROL_INVALID_INPUT');
    const cleanArgs = { projectId };
    if (Object.hasOwn(args, 'maxAutomaticContinues') && args.maxAutomaticContinues !== undefined) {
      check(time(args.maxAutomaticContinues), 'MAIN_CONTROL_INVALID_INPUT');
      cleanArgs.maxAutomaticContinues = args.maxAutomaticContinues;
    }
    if (deferHistoricalWork) await prepareProject(projectId);
    const p = get(projectId);
    check(!p.resumingHistorical, 'MAIN_CONTROL_RESUME_IN_PROGRESS');
    if (!p.historical) return resumeGoal(p, cleanArgs, null, { parentAuthorized: true });
    p.resumingHistorical = true;
    try { return await resumeGoal(p, cleanArgs, null, { parentAuthorized: true }); }
    finally { p.resumingHistorical = false; }
  }
  async function resumeGoal(p, args, ctx, { selfResume = false, parentAuthorized = false } = {}) {
    const transfer = inspectMainHandoff?.(p.meta);
    check(transfer?.state !== 'unconfirmed', 'PROJECT_MAIN_REBIND_UNCONFIRMED');
    check(transfer?.state !== 'mismatch', 'MAIN_CONTROL_BINDING_MISMATCH');
    check(!['pending', 'unknown'].includes(p.meta.handoffWake?.state), 'MAIN_CONTROL_SEND_UNSETTLED');
    const resumeWake = transfer?.state === 'aligned' && ['not-sent', 'rejected'].includes(p.meta.handoffWake?.state);
    const delivery = mainDelivery(p, transfer);
    const retired = transfer?.state === 'committed' && Object.hasOwn(transfer, 'retiredReview');
    if (retired) {
      check(!selfResume && !parentAuthorized && delivery.state === 'interrupted' && delivery.recovery === 'resume', 'MAIN_CONTROL_SEND_UNSETTLED');
      check(typeof checkRetiredMain === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
    } else if (transfer) check(delivery.state === 'settled', 'MAIN_CONTROL_SEND_UNSETTLED');
    // Wave 5C (A4): A previously aligned Main handoff with settled delivery must not permanently
    // forbid recovering from a transient workerStop unknown error once live worker settlement is verified.
    const allowAlignedWorkerStopRecovery = transfer?.state === 'aligned'
      && delivery.state === 'settled'
      && !resumeWake
      && !p.historical
      && p.meta.workerStop.state === 'unknown';
    const resumePolicy = { creatorOverride: !transfer, retired, allowAlignedWorkerStopRecovery };
    const retiredGuard = retired ? retirementGuard(p, transfer) : null;
    const historical = p.historical || resumeWake && p.recoveryReview, generation = p.meta.generation;
    const initialSendState = p.meta.send?.state, initialSessionError = p.meta.sessionError;
    const guard = (observe = true) => {
      check(p.meta.generation === generation && !p.failed, 'MAIN_CONTROL_STALE');
      check(p.meta.sessionError === initialSessionError && !(p.meta.send?.state === 'unknown' && initialSendState !== 'unknown'), 'MAIN_CONTROL_SEND_UNSETTLED');
      assertResumable(p, resumePolicy);
      retiredGuard?.(observe);
    };
    assertResumable(p, resumePolicy);
    retiredGuard?.(false);
    if (historical) {
      check(Number.isSafeInteger(generation + 1), 'MAIN_CONTROL_NOT_RESUMABLE');
      // A pending stop can only be resolved against its original targets. The
      // corresponding run records are not loaded until recoveryReadiness.
      const stop = p.meta.workerStop;
      check(workerStopSettled(p) || stop.state === 'requested' && stopScope(p.meta.workerStopScope, stop.generation, p.meta.main.privatePool === true),
        'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      if (p.alarm?.meta.cleanup.removed) {
        const { id, creation, cleanup } = p.alarm.meta;
        check(id === null && creation === 'confirmed' && cleanup.state === 'confirmed', 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
      }
      check(typeof recoveryReadiness === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
    }
    const mainBinding = await bounded(Promise.resolve().then(() => getMainBinding(ctx, { projectId: args.projectId, ...(parentAuthorized ? { parentAuthorized: true } : {}) })));
    if (retired) guard(false);
    const main = binding(mainBinding);
    // Only a committed ProjectService handoff may replace the stable session ID.
    const previous = p.meta.main;
    const replace = main.sessionId !== previous.sessionId;
    const handoff = (replace || resumeWake) && await acceptMainRebind?.({ projectId: args.projectId, goalId: p.meta.goalId, previous, next: main, resumeWake });
    check(['agentId', 'cwd', 'kind'].every(k => main[k] === previous[k])
      && (!(replace || resumeWake) || typeof handoff === 'string' && handoff.length > 0), 'MAIN_CONTROL_BINDING_MISMATCH');
    if (retired) {
      check(replace && main.sessionId === transfer.sessionId && main.sessionPath !== previous.sessionPath, 'MAIN_CONTROL_BINDING_MISMATCH');
      await bounded(Promise.resolve().then(() => checkRetiredMain({ projectId: args.projectId, main: copy(previous), guard })), 60000);
      guard();
    }
    if (historical) {
      guard();
      const readiness = await bounded(Promise.resolve().then(() => recoveryReadiness({ projectId: args.projectId, main: copy(main), ...(selfResume ? { allowBusyMain: true } : {}) })), 60000);
      guard();
      check(readiness?.ready === true, 'MAIN_CONTROL_RECOVERY_NOT_READY');
      check(workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    } else if (allowAlignedWorkerStopRecovery) {
      if (typeof recoveryReadiness === 'function') {
        guard();
        const readiness = await bounded(Promise.resolve().then(() => recoveryReadiness({ projectId: args.projectId, main: copy(main), ...(selfResume ? { allowBusyMain: true } : {}) })), 60000);
        guard();
        check(readiness?.ready === true, 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      } else if (p.meta.workerStopScope && typeof observeWorkerStopScope === 'function') {
        const scope = stopScope(p.meta.workerStopScope, p.meta.workerStop.generation, p.meta.main.privatePool === true);
        check(Boolean(scope), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
        const targets = stopObservation(observeWorkerStopScope({ projectId: args.projectId, goalId: p.meta.goalId, main: copy(main), scope }), args.projectId, scope);
        check(Boolean(targets) && combineSettlement(targets.map(target => target.state)) === 'settled', 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      }
    }
    if (p.alarm && !p.alarm.creating && !p.alarm.meta.id && p.alarm.meta.creation === 'unknown') {
      // Unconfirmed schedule creation with no ID: advancing generation invalidates any late firing.
      p.alarm.meta.creation = 'confirmed';
      p.alarm.meta.cleanup = { state: 'confirmed', removed: true, scheduleId: null, error: null };
    }
    await reconcileAlarm(p, historical ? guard : undefined);
    // Awaited adapters can change settlement without changing the inactive epoch.
    guard();
    check(!p.alarm || p.alarm.meta.cleanup.removed && !p.alarm.creating, 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
    if (handoff && p.subscription) {
      const old = p.subscription;
      await bounded(Promise.resolve().then(() => old.disposeAsync ? old.disposeAsync() : old()));
      guard();
      p.subscription = null;
      p.subscriptionJob = null;
    }
    if (historical) {
      check(workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      p.historical = false;
    }
    check(!!main.privatePool === !!previous.privatePool, 'MAIN_CONTROL_BINDING_MISMATCH');
    if (main.privatePool) {
      p.setupPending = false;
      p.wake = selfResume ? null : handoff ? 'handedOver' : historical ? 'recovered' : 'resumed';
      p.pendingEvents.length = 0;
    }
    if (handoff) {
      p.startupPrefix = selfResume ? null : handoff;
      p.meta.handoffWake = { generation: generation + 1, sendId: null, state: selfResume ? 'not-required' : 'not-sent' };
      if (!main.privatePool) p.meta.due.control ??= { at: now(), generation: generation + 1, notified: false };
    }
    p.meta.main = main;
    delete p.meta.sessionError;
    if (replace) p.meta.lateDelivery = null;
    p.consecutiveModelErrors = 0;
    if (replace || p.meta.send?.state === 'unknown' && !p.sendJob) p.meta.send = null;
    if (p.meta.workerStop?.state === 'unknown') p.meta.workerStop = { state: 'not-requested', cleanupPending: null };
    delete p.meta.restartIntent; restartCandidates.delete(p); p.recoveryReview = Boolean(historical);
    p.restartGuard = historical && !selfResume ? generation + 1 : null;
    p.meta.generation++;
    p.meta.state = 'active';
    p.meta.error = null;
    p.meta.waiting = false;
    p.meta.waitReason = null;
    p.meta.continueRequested = false;
    const preserveBudget = main.privatePool || retired || handoff && p.meta.continuationBudget?.reserved > 0;
    if (!selfResume && !preserveBudget && (Object.hasOwn(args, 'maxAutomaticContinues') || (!handoff && !historical && Object.hasOwn(p.meta, 'continuationBudget')))) {
      p.meta.continuationBudget = { limit: args.maxAutomaticContinues ?? p.meta.continuationBudget.limit, reserved: 0 };
    }
    const n = now();
    if (!main.privatePool && !p.meta.due.control) p.meta.due.control = { at: n, generation: p.meta.generation, notified: false };
    if (!main.privatePool && !p.meta.due.audit && (p.meta.lastAuditAt === null || n - p.meta.lastAuditAt >= MAIN_CONTROL_AUDIT_MS)) p.meta.due.audit = { at: n, generation: p.meta.generation, notified: false };
    collectDue(p); for (const point of Object.values(p.meta.due)) if (point) { point.generation = p.meta.generation; point.notified = false; }
    if (selfResume) {
      // Bound main receives the resumed Goal identity and due points directly in the tool reply.
      if (p.meta.due.control) p.meta.due.control.notified = true;
      if (p.meta.due.audit) p.meta.due.audit.notified = true;
      p.endConsumed = false; p.firstSend = false;
    } else {
      p.endConsumed = true; p.firstSend = true;
    }
    const epoch = p.meta.generation;
    try {
      await save(p); await subscribe(p); p.ready = true; await arm(p);
      if (!selfResume) kick(p);
      markMonitorActivation(p, epoch);
      const out = view(p);
      if (selfResume) {
        const points = { control: out.due.control?.at ?? null, audit: out.due.audit?.at ?? null };
        out.researchMode = currentMode(out.projectId);
        out.researchModeGuidance = main.privatePool ? reviewFor(p.meta, out.researchMode) : `${REASSESS} ${instructions(out.researchMode, points, 'continue')}`;
        p.pendingEvents = p.pendingEvents.filter(item => item.kind !== MODE_CHANGED);
      }
      return out;
    } catch (error) { await block(p, error); throw error; }
  }
  function exactGoal(p, args) { check(args.goalId === p.meta.goalId && args.generation === p.meta.generation, 'MAIN_CONTROL_STALE'); }
  function currentGoal(p, args) {
    exactGoal(p, args);
    check(active(p), 'MAIN_CONTROL_INACTIVE');
  }
  function refreshCurrentDue(p, args) {
    currentGoal(p, args);
    return collectDue(p);
  }
  async function acknowledge(args, ctx) {
    fields(args, ['projectId', 'goalId', 'generation', 'controlAt', 'auditAt'], ['projectId', 'goalId', 'generation']);
    check(Object.hasOwn(args, 'controlAt') || Object.hasOwn(args, 'auditAt'), 'MAIN_CONTROL_INVALID_INPUT');
    await auth('acknowledge', args, ctx, ['main']);
    const p = get(args.projectId);
    // Persist refreshed obligations even if this acknowledgement is stale. Each
    // write can cross another boundary or an inactive epoch, so recheck before use.
    while (refreshCurrentDue(p, args)) await save(p);
    for (const kind of ['control', 'audit']) if (Object.hasOwn(args, `${kind}At`)) check(time(args[`${kind}At`]) && p.meta.due[kind]?.generation === args.generation
      && p.meta.due[kind].at === args[`${kind}At`], 'MAIN_CONTROL_ACK_MISMATCH');
    for (const kind of ['control', 'audit']) if (Object.hasOwn(args, `${kind}At`)) {
      p.meta.ack[kind] = { generation: args.generation, at: args[`${kind}At`], acknowledgedAt: now() }; p.meta.due[kind] = null;
      if (kind === 'audit') p.meta.lastAuditAt = now();
    }
    await save(p);
    currentGoal(p, args);
    await arm(p);
    currentGoal(p, args);
    kick(p);
    return view(p);
  }
  async function wait(args, ctx) {
    fields(args, ['projectId', 'goalId', 'generation'], ['projectId', 'goalId', 'generation']);
    await auth('wait', args, ctx, ['main']);
    const p = get(args.projectId);
    check(!p.meta.main.privatePool, 'MAIN_CONTROL_INVALID_ACTION');
    while (refreshCurrentDue(p, args)) await save(p);
    if (p.meta.due.control || p.meta.due.audit) {
      throw Object.assign(failure('MAIN_CONTROL_DUE_UNACKNOWLEDGED'), {
        message: 'Perform the substantive pending reviews, then call math_goal_main acknowledge with the exact goalId, generation and non-null controlAt/auditAt below before retrying wait; do not acknowledge work not performed.',
        pendingReview: { projectId: p.meta.projectId, goalId: p.meta.goalId, generation: p.meta.generation,
          controlAt: p.meta.due.control?.at ?? null, auditAt: p.meta.due.audit?.at ?? null },
      });
    }
    p.activity++;
    p.endConsumed = true;
    p.meta.waiting = true;
    p.meta.waitReason = budgetExhausted(p) ? BUDGET_WAIT : 'main-wait';
    p.meta.continueRequested = false;
    await save(p);
    currentGoal(p, args);
    const out = view(p);
    if (p.pendingEvents.length > 0 && !budgetExhausted(p)) out.pendingEventsCount = p.pendingEvents.length;
    return out;
  }
  async function continue_work(args, ctx) {
    fields(args, ['projectId', 'goalId', 'generation'], ['projectId', 'goalId', 'generation']);
    await auth('continue_work', args, ctx, ['main']);
    const p = get(args.projectId);
    check(!p.meta.main.privatePool, 'MAIN_CONTROL_INVALID_ACTION');
    exactGoal(p, args);
    check(active(p), 'MAIN_CONTROL_INACTIVE');
    check(!budgetExhausted(p), 'MAIN_CONTROL_CONTINUATION_BUDGET_EXHAUSTED');
    // Follow-up input can continue inside the same agent run without agent_start.
    // This explicit business signal clears wait, not a paused/stopped Goal, and
    // authorizes observing the next normal end; it never sends another input here.
    p.activity++;
    p.endConsumed = false;
    p.meta.waiting = false;
    p.meta.waitReason = null;
    p.meta.continueRequested = false;
    await save(p);
    return view(p);
  }
  async function deactivate(p, state, ctx, force = false) {
    const stoppingWorkers = state === 'stopping' || state === 'completed';
    if (stoppingWorkers) check(!['pending', 'unknown'].includes(p.meta.workerStop.state), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    const finalState = state === 'stopping' ? 'stopped' : state;
    const activation = p.monitorActivation, endedAt = p.meta.completion?.at;
    const terminating = ['completed', 'stopped', 'paused'].includes(finalState) && activation?.generation === p.meta.generation
      && active(p) && !p.meta.error && !['unknown', 'rejected'].includes(p.meta.send?.state);
    if (terminating) {
      p.monitorCompletionAttempted = true;
      p.dashboardCompletionSaving = true;
      p.dashboardTerminalNotified = false;
    }
    delete p.meta.restartIntent; restartCandidates.delete(p); p.restartGuard = null; p.recoveryReview = false;
    p.ready = false; p.meta.generation++; p.meta.state = state; p.meta.waiting = !p.meta.main.privatePool; p.meta.continueRequested = false;
    if (p.meta.main.privatePool) { p.pendingEvents.length = 0; p.wake = null; }
    const generation = p.meta.generation;
    // Reserve before any await; pause must preserve this stop's identity/status.
    if (stoppingWorkers) {
      p.meta.workerStop = { state: 'pending', generation, cleanupPending: true };
      // Admission is closed above. Capture before the first await, not after the
      // Project stop adapter's asynchronous authorization or a late start receipt.
      p.meta.workerStopScope = null;
      const receipt = p.meta.workerStop;
      try {
        const captured = captureWorkerStopScope?.({ projectId: p.meta.projectId });
        if (captured && typeof captured.then === 'function') Promise.resolve(captured).catch(() => {});
        else if (!disposed && p.meta.generation === generation && p.meta.workerStop === receipt
          && object(captured) && Reflect.ownKeys(captured).length === 1 && Object.hasOwn(captured, 'targets')) {
          const targets = Object.getOwnPropertyDescriptor(captured, 'targets');
          if (targets?.enumerable === true && Object.hasOwn(targets, 'value')) p.meta.workerStopScope = stopScope({ generation, targets: targets.value }, generation, p.meta.main.privatePool === true);
        }
      } catch { /* Failed capture never changes the original stop semantics. */ }
    }
    clearEventTimer(p); p.eventWakeReady = false;
    cancelAlarmCallback(p.alarm);
    await save(p); // Both the inactive epoch and stop intent precede external cleanup.
    const clean = cleanupAlarm(p, p.alarm).catch(error => { p.meta.error ||= code(error); });
    if (stoppingWorkers) {
      try {
        const result = await bounded(Promise.resolve().then(() => stopWorkers(ctx, { projectId: p.meta.projectId, force })));
        check(result?.requested === true && typeof result.cleanupPending === 'boolean', 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
        if (p.meta.workerStop.generation === generation) p.meta.workerStop = { state: 'requested', generation, cleanupPending: result.cleanupPending };
      } catch (error) { if (p.meta.workerStop.generation === generation) p.meta.workerStop = { state: 'unknown', generation, cleanupPending: true, error: code(error) }; }
      if (state === 'stopping' && p.meta.generation === generation && p.meta.state === 'stopping') p.meta.state = 'stopped';
    }
    await clean;
    if (finalState === 'completed' && p.meta.completion) {
      p.meta.completion.at = Math.max(p.meta.completion.at, activation?.startedAt ?? 0, now());
    }
    await save(p);
    if (terminating) p.dashboardCompletionSaving = false;
    if (terminating && !disposed && !p.failed && p.meta.state === finalState && p.meta.generation === generation) {
      const terminalEndedAt = finalState === 'completed' ? p.meta.completion?.at : Math.max(activation.startedAt, now());
      p.monitorCompletion = { activation, generation, endedAt: terminalEndedAt, state: finalState };
      refreshDashboardTerminal(p.meta.projectId);
    }
    if (typeof onStateChange === 'function' && !disposed && ['paused', 'stopped', 'completed'].includes(finalState)) {
      try { await Promise.resolve(onStateChange({ projectId: p.meta.projectId, state: finalState, force })); }
      catch { /* cascade is best-effort and cannot undo parent state transition */ }
    }
    return view(p);
  }
  function isActive(projectId) {
    if (disposed || damaged.has(projectId)) return false;
    const p = goals.get(projectId);
    return Boolean(p && !p.historical && active(p));
  }
  function peekState(projectId) {
    if (damaged.has(projectId)) return { managed: true, state: 'invalid', waitReason: null, continuationBudget: null };
    const p = goals.get(projectId);
    if (!p) return historicalIds.has(projectId)
      ? { managed: true, state: 'blocked', waitReason: null, continuationBudget: null, historicalDeferred: true }
      : { managed: false, state: 'unmanaged', waitReason: null, continuationBudget: null };
    return {
      managed: true,
      state: visibleState(p),
      ...deliveryFields(p),
      waitReason: p.meta.waitReason ?? null,
      continuationBudget: p.meta.continuationBudget ? copy(p.meta.continuationBudget) : null,
      generation: p.meta.generation,
      goalId: p.meta.goalId,
      completion: p.meta.completion ? copy(p.meta.completion) : null,
      updatedAt: p.meta.completion?.at ?? p.meta.authorization?.at ?? null,
    };
  }
  async function cascadePause(projectId) {
    if (disposed || damaged.has(projectId)) return null;
    const p = goals.get(projectId);
    if (!p || p.historical || p.meta.state !== 'active') return null;
    return deactivate(p, 'paused', null, false);
  }
  async function cascadeStop(projectId, { force = false } = {}) {
    if (disposed || damaged.has(projectId)) return null;
    const p = goals.get(projectId);
    if (!p || p.historical || ['stopped', 'completed', 'stopping'].includes(p.meta.state)) return null;
    return deactivate(p, 'stopping', null, force === true);
  }
  async function extendBudget(projectId, { addAutomaticContinues, maxLimit = 64 } = {}) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(Number.isSafeInteger(addAutomaticContinues) && addAutomaticContinues >= 1, 'MAIN_CONTROL_INVALID_INPUT');
    const p = get(projectId);
    check(!p.historical && active(p), 'MAIN_CONTROL_INACTIVE');
    const current = p.meta.continuationBudget ?? { limit: 0, reserved: 0 };
    const nextLimit = current.limit + addAutomaticContinues;
    check(nextLimit <= maxLimit, 'MAIN_CONTROL_BUDGET_CAP_EXCEEDED');
    p.meta.continuationBudget = { limit: nextLimit, reserved: current.reserved };
    if (p.meta.waitReason === BUDGET_WAIT) {
      p.meta.waiting = false;
      p.meta.waitReason = null;
      p.meta.continueRequested = true;
    }
    await save(p);
    kick(p);
    return view(p);
  }
  function protectCommittedReview(p) {
    const handoff = inspectMainHandoff?.(p.meta);
    check(!(handoff?.state === 'committed' && handoff.retiredReview), 'PROJECT_MAIN_HANDOFF_PENDING');
  }
  function checkCanDeactivate(p) {
    protectCommittedReview(p);
    check(p.meta.state !== 'completed', 'MAIN_CONTROL_COMPLETED');
    check(!p.historical, 'MAIN_CONTROL_HISTORY_DEFERRED');
  }
  async function pause(args, ctx) {
    fields(args, ['projectId']);
    await auth('pause', args, ctx, ['creator', 'main']);
    if (deferHistoricalWork) await prepareProject(args.projectId);
    const p = get(args.projectId);
    protectCommittedReview(p);
    check(p.meta.state !== 'completed', 'MAIN_CONTROL_COMPLETED');
    check(!p.resumingHistorical, 'MAIN_CONTROL_RESUME_IN_PROGRESS');
    if (p.historical) {
      if (p.alarm && !p.alarm.creating && !p.alarm.meta.id && p.alarm.meta.creation === 'unknown') {
        p.alarm.meta.creation = 'confirmed';
        p.alarm.meta.cleanup = { state: 'confirmed', removed: true, scheduleId: null, error: null };
      }
      if (p.alarm && !p.alarm.meta.cleanup.removed) {
        try { await reconcileAlarm(p); } catch { /* cleanupAlarm in deactivate will record error if still unsettled */ }
      }
      p.historical = false;
      p.meta.error = null;
      if (p.meta.send?.state === 'pending') { p.meta.send.state = 'unknown'; p.meta.send.error = 'MAIN_CONTROL_RESTARTED'; }
    }
    return deactivate(p, 'paused', ctx);
  }
  async function stop(args, ctx) { fields(args, ['projectId', 'force']); check(args.force === undefined || typeof args.force === 'boolean', 'MAIN_CONTROL_INVALID_INPUT');
    await auth('stop', args, ctx, ['creator', 'main']); const p = get(args.projectId); checkCanDeactivate(p); return deactivate(p, 'stopping', ctx, args.force === true); }
  async function complete(args, ctx) {
    fields(args, ['projectId', 'goalId', 'generation', 'factIds', 'narrative'], ['projectId', 'goalId', 'generation', 'factIds']);
    check(Array.isArray(args.factIds) && args.factIds.length > 0 && args.factIds.length <= 64 && args.factIds.every(id => typeof id === 'string' && FACT.test(id))
      && new Set(args.factIds).size === args.factIds.length, 'MAIN_CONTROL_INVALID_INPUT');
    const narrative = validateCompletionNarrative(args.narrative);
    await auth('complete', args, ctx, ['main']);
    const p = get(args.projectId);
    exactGoal(p, args);
    check(active(p), 'MAIN_CONTROL_INACTIVE');
    // Bound main owns the target decision; this adapter only reads canonical existence.
    const ids = [...args.factIds];
    const result = await bounded(Promise.resolve().then(() => verifyCompletion(ctx, { projectId: args.projectId, factIds: ids })), 60000);
    exactGoal(p, args);
    check(active(p), 'MAIN_CONTROL_INACTIVE');
    check(result?.verified === true && result.projectId === p.meta.projectId && Array.isArray(result.factIds)
      && result.factIds.length === ids.length && ids.every(id => result.factIds.includes(id)), 'MAIN_CONTROL_COMPLETION_UNVERIFIED');
    const completedAt = now();
    p.meta.completion = { at: completedAt, factIds: ids };
    if (typeof onComplete === 'function') {
      await Promise.resolve().then(() => onComplete({
        projectId: p.meta.projectId,
        goalId: p.meta.goalId,
        generation: p.meta.generation,
        factIds: ids,
        narrative,
        factStatements: object(result?.factStatements) ? result.factStatements : undefined,
        completedAt,
      })).catch(() => {});
    }
    const resultView = await deactivate(p, 'completed', ctx);
    if (p.meta.main.privatePool) await delivery.completed(p, p.meta.completion);
    return resultView;
  }
  async function status(args, ctx) { fields(args, ['projectId']); await auth('status', args, ctx, ['creator', 'main']);
    if (deferHistoricalWork) await prepareProject(args.projectId);
    check(!damaged.has(args.projectId), 'MAIN_CONTROL_RECORD_INVALID'); return goals.has(args.projectId) ? view(get(args.projectId)) : { projectId: args.projectId, managed: false }; }
  function admit(projectId) {
    check(!disposed && typeof projectId === 'string' && PROJECT.test(projectId), 'MAIN_CONTROL_INVALID_INPUT');
    check(!damaged.has(projectId), 'MAIN_CONTROL_RECORD_INVALID'); const p = goals.get(projectId);
    // Allow Main interactive assign/start when Goal is active, paused, or stopped (only deny during stopping/blocked/failed/unloaded).
    const allowed = p => active(p) || (!disposed && !p.failed && ['paused', 'stopped'].includes(p.meta.state));
    check(p ? allowed(p) : !historicalIds.has(projectId), 'MAIN_CONTROL_WORK_DENIED');
    const ticket = Object.freeze({ projectId, goalId: p?.meta.goalId ?? null, generation: p?.meta.generation ?? null, state: p?.meta.state ?? null });
    tickets.set(ticket, { p, generation: p?.meta.generation, state: p?.meta.state ?? null }); return ticket;
  }
  function assertAdmission(ticket) {
    const stamp = tickets.get(ticket);
    const stillAllowed = stamp && goals.get(ticket.projectId) === stamp.p
      && (!stamp.p || active(stamp.p, stamp.generation)
        || (!disposed && !stamp.p.failed && stamp.p.meta.generation === stamp.generation && ['paused', 'stopped'].includes(stamp.p.meta.state) && stamp.state === stamp.p.meta.state));
    check(stillAllowed, 'MAIN_CONTROL_WORK_DENIED');
    check(!disposed, 'MAIN_CONTROL_DISPOSED'); return true;
  }
  async function reconcileAlarm(p, guard) {
    const alarm = p.alarm; cancelAlarmCallback(alarm); if (!alarm || alarm.meta.cleanup.removed) return;
    check(!alarm.creating && alarm.meta.id, 'MAIN_CONTROL_SCHEDULE_UNSETTLED');
    const receipt = await bounded(Promise.resolve().then(() => { guard?.(); return sdk.tasks.getSchedule(alarm.meta.id); }));
    guard?.();
    if (receipt === null) { alarm.meta.cleanup = { state: 'confirmed', removed: true, scheduleId: alarm.meta.id, error: null }; alarm.meta.id = null; alarm.meta.creation = 'confirmed'; await save(p); return; }
    scheduleReceipt(p, alarm, receipt); await cleanupAlarm(p, alarm, guard);
  }
  await store.mkdir(BASE);
  for (const name of await store.list(BASE)) {
    if (!name.endsWith('.json') || !PROJECT.test(name.slice(0, -5))) continue;
    const projectId = name.slice(0, -5);
    if (deferHistoricalWork) { historicalIds.add(projectId); continue; }
    let meta; try { meta = await store.readJson(location(projectId)); validateRecord(meta, projectId); } catch { damaged.add(projectId); continue; }
    const p = wrap(meta); goals.set(projectId, p);
    const intent = meta.restartIntent;
    const candidate = restartAllowed(p) && (meta.state === 'active' || meta.state === 'blocked'
      && meta.error === 'MAIN_CONTROL_DISPOSED' && intent?.priorActive === true && intent.goalId === meta.goalId && intent.generation === meta.generation);
    // Consume once on load. A crash or failed activation must not leave a retry
    // authorization hidden in a stale marker on the next process start.
    delete meta.restartIntent;
    if (meta.state === 'active' || meta.state === 'stopping') { meta.state = 'blocked'; meta.generation++; meta.error = 'MAIN_CONTROL_RESTARTED'; }
    if (candidate) restartCandidates.set(p, { goalId: meta.goalId, generation: meta.generation });
    if (meta.send?.state === 'pending') { meta.send.state = 'unknown'; meta.send.error = 'MAIN_CONTROL_RESTARTED'; }
    meta.waiting = true; meta.continueRequested = false;
    if (budgetExhausted(p)) enterBudgetWait(p);
    await save(p); try { await reconcileAlarm(p); } catch (error) { meta.error ||= code(error); await save(p); }
  }
  const registration = await bounded(sdk.tasks.registerHandler(HANDLER, { run: event => {
    const input = event?.input, p = goals.get(input?.projectId), alarm = p?.alarm;
    if (disposed || event?.kind !== 'schedule' || !alarm || p.historical || !text(event.scheduleId) || input.goalId !== p.meta.goalId
      || input.generation !== alarm.meta.generation || input.token !== alarm.meta.token || alarm.fired
      || !active(p, input.generation)) return { status: 'ignored' };
    // Reserve synchronously, including delivery before the creation receipt.
    alarm.fired = true; alarm.callbackPending = true;
    let cancelled = false, resolveCancelled;
    const cancellation = new Promise(resolve => { resolveCancelled = resolve; });
    alarm.cancelCallback = () => { cancelled = true; alarm.cancelWait?.(); resolveCancelled(); };
    const live = () => !cancelled && p.alarm === alarm && active(p, input.generation);
    const job = Promise.resolve().then(async () => {
      if (!live() || alarm.meta.cleanup.removed) return;
      const observed = await bounded(Promise.race([
        Promise.resolve().then(() => sdk.tasks.getSchedule(event.scheduleId)), cancellation,
      ]));
      if (!live()) return;
      if (observed === null) {
        // Host already removed the one-shot schedule upon firing.
        alarm.meta.id = null;
        alarm.meta.creation = 'confirmed';
        alarm.meta.cleanup = { state: 'confirmed', removed: true, scheduleId: event.scheduleId, error: null };
      } else {
        const receipt = scheduleReceipt(p, alarm, observed);
        check(event.scheduleId === receipt.scheduleId, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
        if (!alarm.meta.cleanup.removed) alarm.meta.id = receipt.scheduleId;
      }
      await waitAlarmDeadline(p, alarm, input.generation);
      if (!live()) return;
      await save(p);
      if (!live()) return;
      await cleanupAlarm(p, alarm);
      if (p.alarm !== alarm || !active(p, input.generation)) return;
      // Cleanup/persistence can also span a wallclock correction.
      await waitAlarmDeadline(p, alarm, input.generation);
      if (p.alarm !== alarm || !active(p, input.generation)) return;
      collectDue(p); await save(p);
      if (p.alarm !== alarm || !active(p, input.generation)) return;
      kick(p); await arm(p);
    }).catch(error => { if (p.alarm === alarm && p.meta.generation === input.generation) return block(p, error); }).finally(() => {
      alarm.callbackPending = false; alarm.cancelCallback = null; alarm.cancelWait?.();
      // A delivery can finish while its creation job still owns p.arming.
      if (p.alarm === alarm && active(p, input.generation) && alarm.meta.cleanup.removed && !alarm.creating) arm(p);
    });
    track(p, job); return { status: 'accepted', projectId: p.meta.projectId };
  } }));
  if (registration?.ready) await bounded(registration.ready);
  // No creator context is available here. Only startup candidates and the
  // trusted readonly adapter may authorize a new control epoch.
  function activateRestarts() {
    if (deferHistoricalWork) return Promise.resolve({ activated: true });
    if (!restartActivation) restartActivation = (async () => {
      const candidates = [...restartCandidates]; restartCandidates.clear();
      for (const [p, { generation, goalId }] of candidates) {
        const current = () => !disposed && !p.failed && p.meta.state === 'blocked'
          && p.meta.generation === generation && p.meta.goalId === goalId;
        if (!current()) continue;
        try {
          check(restartAllowed(p), 'MAIN_CONTROL_RESTART_UNAUTHORIZED');
          check(!p.sendJob && mainDelivery(p).state === 'settled', 'MAIN_CONTROL_SEND_UNSETTLED');
          check(workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
          if (!current()) continue;
          check(!p.arming && (!p.alarm || p.alarm.meta.cleanup.removed && !p.alarm.creating), 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
          if (!p.meta.main.privatePool && budgetExhausted(p)) {
            enterBudgetWait(p); p.meta.error = 'MAIN_CONTROL_CONTINUATION_BUDGET_EXHAUSTED'; await save(p); continue;
          }
          check(typeof recoveryReadiness === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
          const readiness = await bounded(Promise.resolve().then(() => recoveryReadiness({ projectId: p.meta.projectId, main: copy(p.meta.main) })));
          if (!current()) continue;
          check(readiness?.ready === true, 'MAIN_CONTROL_RECOVERY_NOT_READY');
          check(workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
          if (!current()) continue;
          p.meta.generation++; const epoch = p.meta.generation;
          p.meta.state = 'active'; p.meta.error = null; p.meta.waiting = false; p.meta.waitReason = null; p.meta.continueRequested = false;
          collectDue(p);
          if (p.meta.main.privatePool) p.wake = 'recovered';
          else if (!p.meta.due.control) p.meta.due.control = { at: now(), generation: epoch, notified: false };
          for (const point of Object.values(p.meta.due)) if (point) { point.generation = epoch; point.notified = false; }
          p.restartGuard = epoch; p.recoveryReview = true; p.endConsumed = true; p.firstSend = true;
          try {
            await save(p);
            if (disposed || p.meta.generation !== epoch || p.meta.state !== 'active') continue;
            await subscribe(p);
            if (disposed || p.meta.generation !== epoch || p.meta.state !== 'active') continue;
            p.ready = true; kick(p); if (p.sendJob) await p.sendJob;
            if (active(p, epoch)) await arm(p);
            markMonitorActivation(p, epoch);
          } catch (error) { if (!disposed && p.meta.generation === epoch && p.meta.state === 'active') await block(p, error); }
        } catch (error) {
          if (current()) { p.meta.error = code(error); await save(p).catch(() => {}); }
        }
      }
      return { activated: true };
    })();
    return restartActivation;
  }
  const actions = { start, resume, status, pause, stop, acknowledge, wait, continue_work, complete };
  function dispose() {
    if (disposal) return disposal;
    disposal = (async () => {
    disposed = true; const errors = [], eligible = [];
    for (const p of goals.values()) {
      if (p.historical) continue;
      clearEventTimer(p); p.eventWakeReady = false;
      cancelAlarmCallback(p.alarm);
      const priorActive = p.meta.state === 'active';
      delete p.meta.restartIntent; restartCandidates.delete(p); p.restartGuard = null;
      p.ready = false; if (priorActive) { p.meta.state = 'blocked'; p.meta.generation++; p.meta.error = 'MAIN_CONTROL_DISPOSED'; }
      let clean = true;
      try { await save(p); await cleanupAlarm(p, p.alarm); } catch (error) { clean = false; errors.push({ code: code(error) }); }
      try { if (p.subscription) await bounded(Promise.resolve().then(() => p.subscription.disposeAsync ? p.subscription.disposeAsync() : p.subscription())); }
      catch (error) { clean = false; errors.push({ code: code(error) }); }
      try { const settled = await bounded(Promise.allSettled([...p.jobs, p.events, p.writes])); clean &&= settled.every(result => result.status === 'fulfilled'); }
      catch (error) { clean = false; errors.push({ code: code(error) }); }
      if (priorActive && restartAllowed(p) && clean && !p.failed && !p.sendJob && !p.arming && !['pending', 'unknown'].includes(p.meta.send?.state)
        && (!p.alarm || p.alarm.meta.cleanup.removed && !p.alarm.creating) && workerStopSettled(p, { disposeCheck: true })) {
        eligible.push({ p, projectId: p.meta.projectId, goalId: p.meta.goalId, generation: p.meta.generation,
          receipt: p.meta.workerStop, scope: p.meta.workerStopScope, main: p.meta.main,
          stamp: JSON.stringify({ receipt: p.meta.workerStop, scope: p.meta.workerStopScope, main: p.meta.main }) });
      }
    }
    let registrationFailed = false;
    try { if (registration?.disposeAsync) await bounded(registration.disposeAsync()); else if (typeof registration === 'function') await bounded(registration()); } catch (error) { registrationFailed = true; errors.push({ code: code(error) }); }
    // Isolate per-project dispose failures: only handler unregistration failure blocks healthy candidates from saving restartIntent.
    if (!registrationFailed) for (const candidate of eligible) {
      const { p, projectId, goalId, generation, receipt, scope, main, stamp } = candidate;
      const current = () => {
        try { return disposed && goals.get(projectId) === p && p.meta.projectId === projectId && p.meta.goalId === goalId
          && p.meta.generation === generation && p.meta.state === 'blocked' && p.meta.error === 'MAIN_CONTROL_DISPOSED'
          && p.meta.workerStop === receipt && p.meta.workerStopScope === scope && p.meta.main === main
          && JSON.stringify({ receipt: p.meta.workerStop, scope: p.meta.workerStopScope, main: p.meta.main }) === stamp
          && restartAllowed(p) && !p.failed && !p.sendJob && !p.arming && !['pending', 'unknown'].includes(p.meta.send?.state)
          && (!p.alarm || p.alarm.meta.cleanup.removed && !p.alarm.creating); }
        catch { return false; }
      };
      // Handler unregistration was asynchronous: neither identity nor live
      // settlement may be borrowed from the earlier eligibility observation.
      if (!current() || !workerStopSettled(p, { disposeCheck: true }) || !current()) continue;
      p.meta.restartIntent = { goalId, generation, priorActive: true };
      try { await save(p); } catch (error) { errors.push({ code: code(error) }); }
    }
    return { disposed: true, errors, cleanupPending: errors.length > 0 || [...goals.values()].some(p => !p.historical && view(p).goalCleanupPending) };
    })();
    return disposal;
  }
  // Trusted backend projection only: no authorization or I/O. The optional
  // stop observer is synchronous, scalar-only and reads loaded memory only.
  function diagnostic(projectId) {
    if (damaged.has(projectId)) return { state: 'invalid', error: { code: 'MAIN_CONTROL_RECORD_INVALID' } };
    const p = goals.get(projectId);
    if (!p) return historicalIds.has(projectId) ? { state: 'unknown', error: { code: 'MAIN_CONTROL_HISTORY_DEFERRED' } } : null;
    const reconciliation = workerStopReconciliation(p), state = visibleState(p);
    const m = p.meta, candidate = restartCandidates.get(p), intent = m.restartIntent;
    const priorActive = candidate?.goalId === m.goalId && candidate.generation === m.generation
      || intent?.goalId === m.goalId && intent.generation === m.generation && intent.priorActive === true;
    return { state, generation: m.generation, waitReason: m.waitReason ?? null, workerStopReconciliation: reconciliation, ...deliveryFields(p),
      error: m.error ? { code: code({ code: m.error }) } : null, budgetExhausted: budgetExhausted(p),
      restartAuthorization: m.restartAuthorization?.resume ?? 'none', priorActive: priorActive ? true : 'unknown',
      sendState: m.send === null ? 'none' : ['pending', 'unknown', 'accepted', 'rejected'].includes(m.send?.state) ? m.send.state : 'unknown',
      cleanupPending: p.failed || state !== 'active' && (Boolean(p.sendJob || m.sessionError) || Boolean(p.arming)
        || m.send?.state === 'unknown' || p.historical && m.send?.state === 'pending'
        || Boolean(p.alarm && (!p.alarm.meta.cleanup.removed || p.alarm.creating))) };
  }
  function monitorLifecycle(projectId) {
    if (disposed || damaged.has(projectId)) return { state: 'unknown' };
    const p = goals.get(projectId);
    if (!p) return historicalIds.has(projectId) ? { state: 'unknown' } : null;
    if (p.failed) return { state: 'unknown' };
    const { state, generation, error } = p.meta;
    if (p.meta.sessionError || p.meta.send?.completionError) return ['paused', 'stopped', 'completed'].includes(state)
      ? { state, snapshotUnconfirmed: true } : { state: 'unknown' };
    if (state === 'completed') {
      const stamp = p.monitorCompletion;
      const activation = stamp?.activation;
      if (stamp?.generation === generation && activation === p.monitorActivation && activation.generation === generation - 1
        && !error && !p.sendJob && (p.meta.send === null || p.meta.send?.state === 'accepted')
        && !p.arming && (!p.alarm || p.alarm.meta.cleanup.removed && !p.alarm.creating)
        && workerStopSettled(p) && Number.isSafeInteger(activation.order) && activation.order > 0
        && time(activation.startedAt) && activation.startedAt > 0 && time(stamp.endedAt)
        && stamp.endedAt >= activation.startedAt && stamp.endedAt === p.meta.completion?.at) {
        return { state, terminal: { order: activation.order, startedAt: activation.startedAt, endedAt: stamp.endedAt } };
      }
      return p.monitorCompletionAttempted ? { state, snapshotUnconfirmed: true } : { state };
    }
    if (state === 'paused' || state === 'stopped') {
      const uncertain = error || p.sendJob || ['pending', 'unknown'].includes(p.meta.send?.state) || p.arming
        || p.alarm && (!p.alarm.meta.cleanup.removed || p.alarm.creating) || !workerStopSettled(p);
      if (uncertain) return { state, snapshotUnconfirmed: true };
      const stamp = p.monitorCompletion;
      const activation = stamp?.activation;
      if (stamp?.generation === generation && stamp.state === state && activation === p.monitorActivation
        && activation.generation === generation - 1 && Number.isSafeInteger(activation.order) && activation.order > 0
        && time(activation.startedAt) && activation.startedAt > 0 && time(stamp.endedAt) && stamp.endedAt >= activation.startedAt) {
        return { state, terminal: { order: activation.order, startedAt: activation.startedAt, endedAt: stamp.endedAt } };
      }
      return { state };
    }
    if (!active(p) || error || ['unknown', 'rejected'].includes(p.meta.send?.state)
      || p.monitorActivation?.generation !== generation) return { state: 'unknown' };
    return { state: 'active', activation: { order: p.monitorActivation.order } };
  }
  const api = Object.fromEntries(Object.entries(actions).map(([name, fn]) => [name, async (args, ctx) => {
    check(object(args), 'MAIN_CONTROL_INVALID_INPUT'); return fn(copy(args), ctx);
  }]));
  // Negative archive witness only. Unlike monitorCompletion, the business
  // evidence below survives loading a journal; it never confers publication.
  function dashboardCompletionSeal(projectId) {
    if (disposed || damaged.has(projectId)) return null;
    const p = goals.get(projectId), m = p?.meta, completion = m?.completion;
    if (!p || p.failed || p.dashboardCompletionSaving || !['completed', 'stopped', 'paused'].includes(m?.state) || m.error || m.sessionError || m.send?.completionError
      || !/^goal-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(m.goalId) || m.generation < 2
      || p.sendJob || p.dashboardSendCommit || (m.send !== null && m.send?.state !== 'accepted') || p.arming
      || p.alarm && (p.alarm.creating || p.alarm.dashboardCleanupSaving || p.alarm.meta.creation !== 'confirmed'
        || p.alarm.meta.id !== null || p.alarm.meta.cleanup.state !== 'confirmed' || p.alarm.meta.cleanup.removed !== true)) return null;
    if (m.state === 'completed') {
      if (m.workerStop.state !== 'requested' || m.workerStop.generation !== m.generation || !workerStopSettled(p)
        || !time(completion?.at) || completion.at < m.authorization.at || !Array.isArray(completion.factIds)
        || !completion.factIds.length || completion.factIds.length > 64 || !completion.factIds.every(id => typeof id === 'string' && FACT.test(id))
        || new Set(completion.factIds).size !== completion.factIds.length) return null;
      return createHash('sha256').update(JSON.stringify(['dashboard-goal-completion-v1', projectId, m.goalId,
        m.generation, completion.at, [...completion.factIds].sort()])).digest('hex');
    }
    if (m.state === 'stopped' && (m.workerStop.state !== 'requested' || m.workerStop.generation !== m.generation || !workerStopSettled(p))) return null;
    if (m.state === 'paused' && !workerStopSettled(p)) return null;
    return createHash('sha256').update(JSON.stringify(['dashboard-goal-terminal-v1', projectId, m.goalId,
      m.generation, m.state])).digest('hex');
  }
  // Project can also signal an external worker-stop settlement edge. This only
  // re-observes the existing in-process completion stamp; it cannot mint one.
  return { ...api, startFromSetup, startupAccepted, outstanding, rosterChanged, failSetup, prepareProject, prepareMainHandoff, resumeByParent, admit, assertAdmission, activateRestarts, diagnostic, monitorLifecycle, refreshDashboardTerminal, dashboardCompletionSeal, isActive, peekState, cascadePause, cascadeStop, extendBudget, notifyEvent, notifyResearchModeChanged, clearWorkerEvents, dispose,
    async invoke(action, args, ctx) { check(Object.hasOwn(api, action), 'MAIN_CONTROL_INVALID_ACTION'); return api[action](args, ctx); } };
}
