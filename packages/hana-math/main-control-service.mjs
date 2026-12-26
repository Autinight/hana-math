// Project main Goal controller, wired through ProjectService and math_goal.
// Authority callbacks receive the original Host ctx. Timer/event callbacks never
// manufacture an actor, callToken or session context. No LoopManager/worker task.
import { createMainDelivery } from './main-delivery.mjs';
import { strategyText } from './project/roster.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { createContextStore } from './context-service.mjs';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { stopScope, stopObservation, combineSettlement } from './worker-stop-reconciliation.mjs';
import { validateCompletionNarrative } from './paper-studio/project-read-query.mjs';

export const MAIN_CONTROL_INTERVAL_MS = 30 * 60 * 1000;
export const MAIN_CONTROL_AUDIT_MS = 4 * 60 * 60 * 1000;
const APP = 'hana-math', BASE = 'research/main-controls', HANDLER = 'math-project-main-control', CONTROL_MS = 30000;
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
  check(object(value) && value.identityConfirmed === true && value.privatePool === true
    && ['sessionId', 'sessionPath', 'agentId', 'cwd'].every(k => text(value[k]))
    && (value.kind === null || text(value.kind)), 'MAIN_CONTROL_BINDING_INVALID');
  const { sessionId, sessionPath, agentId, cwd, kind } = value;
  return { privatePool: true, sessionId, sessionPath, agentId, cwd, kind, identityConfirmed: true };
}
function initialGoal(projectId, main, n) {
  return { schemaVersion: 2, projectId, goalId: `goal-${randomUUID()}`, revision: 0, generation: 1,
    state: 'active', authorization: { explicit: true, at: n }, main,
    nextControlAt: n + MAIN_CONTROL_INTERVAL_MS, nextAuditAt: n + MAIN_CONTROL_AUDIT_MS, lastAuditAt: null,
    due: { control: null, audit: null }, send: null, lateDelivery: null, alarm: null,
    workerStop: { state: 'not-requested', cleanupPending: null }, completion: null, error: null };
}
function validateRecord(m, projectId) {
  check(object(m) && m.schemaVersion === 2 && m.projectId === projectId && text(m.goalId) && STATES.has(m.state)
    && Number.isSafeInteger(m.generation) && m.generation > 0 && m.authorization?.explicit === true && time(m.authorization.at)
    && time(m.nextControlAt) && time(m.nextAuditAt) && (m.lastAuditAt === null || time(m.lastAuditAt))
    && object(m.due) && object(m.workerStop), 'MAIN_CONTROL_RECORD_INVALID');
  m.main = binding(m.main);
  // Only the process that saved the intent can still be awaiting its callback.
  if (m.workerStop.state === 'pending') {
    m.workerStop = { state: 'unknown', generation: m.workerStop.generation, cleanupPending: true, error: 'MAIN_CONTROL_RESTARTED' };
  }
  // Ignore retired schema-2 fields in memory. Reading history never rewrites the journal.
  delete m.restartAuthorization;
  delete m.restartIntent;
  delete m.continuationBudget;
  for (const kind of ['control', 'audit']) if (m.due[kind] !== null) check(object(m.due[kind]) && time(m.due[kind].at)
    && Number.isSafeInteger(m.due[kind].generation) && m.due[kind].generation > 0, 'MAIN_CONTROL_RECORD_INVALID');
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
 * verifyCompletion(ctx, {projectId, factIds}) -> {verified:true, projectId, factIds, pin}
 * The adapter verifies the dependency closure. Publication records coverage separately.
 * stopWorkers(ctx, {projectId, force, scope?, main?, guard?}) -> {requested:true, cleanupPending:boolean}
 * A supplied scope restricts a creator retry to the original interrupted runs.
 * captureWorkerStopScope({projectId}) -> {targets:[{workerId,runId,complete}]},
 * synchronous loaded-memory capture before the stop intent's first save.
 * inspectMainHandoff({projectId, goalId, main}) -> read-only Project handoff summary
 * checkRetiredMain({projectId, main, guard}) checks the retired session and loads original Worker evidence or throws.
 * observeWorkerStopScope({projectId, goalId, main, scope}) -> scalar target states,
 * synchronous loaded-memory observation only; neither callback receives ctx.
 * recoveryReadiness({projectId, main}, options) checks an explicit recovery;
 * delivery rechecks readiness before sending the wake.
 * Startup indexes journal names only. prepareProject is a trusted local read
 * for callers that already selected/authorized the project; it never resumes it.
 * No callback is invoked with a synthetic ctx. Optional store/clock are fixtures
 * or trusted infrastructure. This implementation does not create a root task.
 */
export async function createMainControlService(sdk, { authorize, getMainBinding, verifyCompletion, stopWorkers, recoveryReadiness,
  captureWorkerStopScope, observeWorkerStopScope, nextMonitorActivation, onDashboardTerminal, onComplete, pinCompletion, getStartupKickoff, onStartupKickoffAccepted, acceptMainRebind,
  getResearchMode, verifyRecipient, checkOutstanding, teamStatus, includesProject, inspectMainHandoff, checkRetiredMain,
  store = createContextStore(sdk.dataDir), clock = { now: () => Date.now(), setTimeout, clearTimeout } } = {}) {
  check([authorize, getMainBinding, verifyCompletion, stopWorkers].every(f => typeof f === 'function')
    && ['now', 'setTimeout', 'clearTimeout'].every(k => typeof clock[k] === 'function'), 'MAIN_CONTROL_DEPENDENCY_MISSING');
  const goals = new Map(), damaged = new Set(), tickets = new WeakMap();
  const historicalIds = new Set(), historicalReads = new Map();
  let disposed = false, disposal;
  const interruptedStop = p => p.meta.workerStop === p.interruptedStop;
  const workerStopSettled = p => p.meta.workerStop.state === 'not-requested'
    || p.meta.workerStop.state === 'requested' && p.meta.workerStop.cleanupPending === false
    || workerStopReconciliation(p)?.state === 'settled';
  const now = () => { const n = clock.now(); check(time(n), 'MAIN_CONTROL_CLOCK_INVALID'); return n; };
  const location = id => `${BASE}/${id}.json`;
  function bounded(promise, ms = CONTROL_MS) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = clock.setTimeout(() => reject(failure('MAIN_CONTROL_TIMEOUT')), ms); })])
      .finally(() => clock.clearTimeout(timer));
  }
  const wrap = meta => ({ meta, writes: Promise.resolve(), failed: false, ready: false, jobs: new Set(), sendJob: null,
    // A restored timeout and a lost callback have the same owner. A live timeout does not.
    interruptedStop: meta.workerStop.state === 'unknown' ? meta.workerStop : null,
    arming: null, subscription: null, subscriptionJob: null, consecutiveModelErrors: 0, pendingEvents: [],
    alarm: meta.alarm ? { meta: meta.alarm, creating: false, cleaning: null, fired: false } : null });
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
  function stopEvidence(p) {
    const { workerStop: receipt, workerStopScope: original, generation: epoch, main, projectId, goalId } = p.meta;
    const scope = stopScope(original, receipt.generation);
    if (!scope || scope.generation > epoch) return null;
    const stamp = JSON.stringify({ scope: original, main, receipt });
    const current = () => {
      try { return !disposed && !p.failed && goals.get(projectId) === p && p.meta.projectId === projectId && p.meta.goalId === goalId && p.meta.generation === epoch
        && p.meta.workerStop === receipt && receipt.generation === scope.generation && p.meta.workerStopScope === original && p.meta.main === main
        && JSON.stringify({ scope: original, main, receipt }) === stamp; }
      catch { return false; }
    };
    return { projectId, goalId, main, epoch, scope, current };
  }
  function interruptedEvidence(p, { retiring = false } = {}) {
    if (!interruptedStop(p)) return null;
    // Older handoffs can have neither stop intent nor failure details. Only
    // retirement can verify all runs independently, never retry a stop this way.
    if (retiring && !Object.hasOwn(p.meta, 'workerStopScope') && !Object.hasOwn(p.meta.workerStop, 'error')) return null;
    const evidence = stopEvidence(p);
    check(evidence?.scope.targets.every(target => target.complete), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    return evidence;
  }
  function workerStopReconciliation(p) {
    const receipt = p.meta.workerStop;
    if (receipt.state === 'not-requested') return null;
    const unknown = reason => ({ state: 'unknown', source: 'unknown', generation: receipt.generation ?? null, reasons: [reason] });
    if (disposed) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
    if (receipt.state !== 'requested' && !interruptedStop(p)) return unknown('WORKER_STOP_RECEIPT_UNCONFIRMED');
    if (receipt.state === 'requested' && receipt.cleanupPending === false && p.meta.workerStopScope == null) {
      return { state: 'settled', source: 'receipt', generation: receipt.generation ?? null, targets: null, reasons: [] };
    }
    const evidence = stopEvidence(p);
    if (!evidence) return unknown('WORKER_STOP_UNBOUND_SCOPE');
    const { projectId, goalId, main, epoch, scope, current } = evidence;
    if (!current()) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
    if (typeof observeWorkerStopScope !== 'function') return unknown('WORKER_STOP_OBSERVER_UNAVAILABLE');
    try {
      const observation = observeWorkerStopScope({ projectId, goalId, main: copy(main), scope });
      if (observation && typeof observation.then === 'function') {
        Promise.resolve(observation).catch(() => {}); return unknown('WORKER_STOP_OBSERVER_ASYNC');
      }
      if (!current()) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
      const targets = stopObservation(observation, p.meta.projectId, scope);
      if (!current()) return unknown('WORKER_STOP_OBSERVATION_CHANGED');
      if (!targets) return unknown('WORKER_STOP_OBSERVATION_INVALID');
      return { state: !targets.length ? 'settled' : combineSettlement(targets.map(target => target.state)), source: 'loaded-memory', generation: scope.generation,
        currentGeneration: epoch, targets, reasons: [...new Set(targets.flatMap(target => target.reasons))] };
    } catch { return unknown(current() ? 'WORKER_STOP_OBSERVATION_FAILED' : 'WORKER_STOP_OBSERVATION_CHANGED'); }
  }
  const visibleState = p => p.historical && ['active', 'stopping'].includes(p.meta.state) ? 'blocked' : p.meta.state;
  // Recovery names the only possible route, not evidence of Host or Worker quiescence.
  function mainDelivery(p, transfer = inspectMainHandoff?.(p.meta)) {
    const { send, handoffWake: wake, sessionError, lateDelivery, main, state, generation } = p.meta;
    const acceptance = ['accepted', 'rejected', 'unknown'].includes(send?.acceptance) ? send.acceptance : null;
    const interruptedReceipt = send?.state === 'unknown' && send.completionError === SESSION_SEND_ERROR;
    const interrupted = acceptance === 'accepted' && send.invoked === true && !send.notSent
      && (interruptedReceipt || send.state === 'accepted' && sessionError && !send.completionError)
      && (state !== 'stopped' || send.generation < generation)
      && (!sessionError || sessionError.sessionId === main.sessionId && sessionError.generation >= send.generation)
      && (lateDelivery == null || lateDelivery.id === send.id && lateDelivery.generation === send.generation);
    const committed = transfer?.state === 'committed';
    if (committed && Object.hasOwn(transfer, 'retiredUnsettled')
      && transfer.retiredUnsettled?.generation === generation
      && transfer.previousSessionId === main.sessionId && transfer.sessionId !== main.sessionId) {
      return { state: 'interrupted', recovery: 'resume', acceptance };
    }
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
    const scope = stopScope(workerStopScope, generation);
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
      check(!p.arming && (!alarm || !alarm.creating && !alarm.cleaning && !alarm.callbackPending
        && alarm.meta.id === null && alarm.meta.creation === 'confirmed' && alarm.meta.cleanup.state === 'confirmed'
        && alarm.meta.cleanup.removed), 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
    };
  }
  function forcedRetirementGuard(p, transfer) {
    const { projectId, generation, main } = p.meta;
    const expectedSessionId = transfer?.state === 'committed' ? transfer.sessionId : null;
    return () => {
      if (expectedSessionId) {
        const current = inspectMainHandoff(p.meta);
        check(current?.state === 'committed' && current.sessionId === expectedSessionId
          && current.retiredUnsettled?.generation === generation, 'MAIN_CONTROL_SEND_UNSETTLED');
      }
      check(!disposed && goals.get(projectId) === p && !p.failed && !p.ready
        && p.meta.generation === generation && p.meta.main.sessionId === main.sessionId
        && p.meta.state !== 'completed' && p.meta.workerStop.state !== 'pending', 'MAIN_CONTROL_STALE');
      check(!p.arming && !p.dashboardSendCommit, 'MAIN_CONTROL_SEND_UNSETTLED');
    };
  }
  async function prepareMainHandoff(projectId) {
    const p = get(projectId), transfer = inspectMainHandoff?.(p.meta), delivery = mainDelivery(p, transfer);
    const unsettledDelivery = delivery.state !== 'settled'
      || Boolean(p.sendJob && p.sendJobSessionId === p.meta.main.sessionId)
      || ['pending', 'unknown'].includes(p.meta.handoffWake?.state);
    const unsettledStop = p.meta.workerStop.state === 'unknown';
    if (!unsettledDelivery && !unsettledStop) return null;
    if (delivery.recovery === 'new-main' && !unsettledStop) {
      const { generation, send, handoffWake } = p.meta, guard = retirementGuard(p, transfer);
      guard(false);
      return { retiredReview: { generation, sendId: send.id, sendGeneration: send.generation, wakeSendId: handoffWake.sendId }, guard };
    }
    check(!disposed && !p.failed && p.meta.state !== 'completed', 'MAIN_CONTROL_NOT_RESUMABLE');
    check(p.meta.workerStop.state !== 'pending', 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    const guard = forcedRetirementGuard(p, transfer);
    guard();
    return { retiredUnsettled: { generation: p.meta.generation }, guard,
      stopScope: interruptedEvidence(p, { retiring: true })?.scope };
  }
  function goalCleanupPending(p) {
    return visibleState(p) !== 'active' && (Boolean(p.sendJob || p.meta.sessionError || p.arming)
      || p.meta.send?.state === 'unknown' || p.historical && p.meta.send?.state === 'pending'
      || Boolean(p.alarm && (!p.alarm.meta.cleanup.removed || p.alarm.creating)));
  }
  function view(p) {
    const reconciliation = workerStopReconciliation(p), state = visibleState(p);
    const mainHandoff = inspectMainHandoff?.(p.meta);
    const { handoffWake: wake, ...snapshot } = copy(p.meta);
    delete snapshot.due;
    if (mainHandoff?.state === 'committed') mainHandoff.wakeState = 'not-sent';
    if (mainHandoff?.state === 'aligned' && wake) {
      mainHandoff.wakeState = wake.state === 'not-sent' && p.sendJob ? 'pending' : wake.state;
      mainHandoff.wakeGeneration = wake.generation;
      mainHandoff.wakeSendId = wake.sendId;
    }
    return { managed: true, ...snapshot, ...(mainHandoff ? { mainHandoff } : {}), ...deliveryFields(p, mainHandoff), ...(p.historical ? { historicalDeferred: true, state } : {}),
      workerStopReconciliation: reconciliation, persistenceFailed: p.failed, sendInFlight: Boolean(p.sendJob),
      goalCleanupPending: goalCleanupPending(p),
      workerCleanupKnown: typeof p.meta.workerStop.cleanupPending === 'boolean',
      ...(state === 'completed' ? { completionSemantics: {
        decisionBy: 'bound-main', appCheck: 'verified-dependency-closure',
        targetCoverage: snapshot.completion?.artifact?.coversOriginalGoal === true ? 'verified'
          : snapshot.completion?.artifact ? 'not-established' : 'unconfirmed',
        publication: snapshot.completion?.artifact ? 'recorded' : snapshot.completion?.publicationError ? 'failed' : 'unconfirmed',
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
    check(allowed.includes(actor), 'MAIN_CONTROL_FORBIDDEN');
  }
  const delivery = createMainDelivery({ sdk, store, now, active, save, bounded, track, block, check,
    checkBinding, verifyRecipient, collectDue, arm, currentMode, recoveryReadiness,
    workerStopSettled, onStartupKickoffAccepted, refreshDashboardTerminal, checkOutstanding, teamStatus });

  function notifyResearchState(projectId, activeObjectiveId) {
    const p = goals.get(projectId);
    if (p && active(p)) delivery.researchChanged(p, activeObjectiveId);
  }

  function notifyResearchModeChanged(projectId) {
    const p = goals.get(projectId);
    return p ? delivery.signal(p, 'changedMode') : false;
  }
  function notifyEvent(projectId, event, options) {
    const p = goals.get(projectId);
    if (!p || disposed || damaged.has(projectId) || !object(event)) return false;
    try { return delivery.notify(p, event, options); } catch { return false; }
  }
  async function block(p, error) {
    delivery.cancelRetry(p);
    if (p.meta.state === 'active') { p.ready = false; p.meta.state = 'blocked'; p.meta.generation++; }
    cancelAlarmCallback(p.alarm);
    p.meta.error ||= code(error); await save(p).catch(() => {});
    await cleanupAlarm(p, p.alarm).catch(() => {});
  }
  function collectDue(p) {
    const n = now(); let fresh = false;
    for (const [kind, field, interval] of [['control', 'nextControlAt', MAIN_CONTROL_INTERVAL_MS], ['audit', 'nextAuditAt', MAIN_CONTROL_AUDIT_MS]]) {
      if (n < p.meta[field]) continue;
      // Coalesce missed periods into their latest anchored point.
      const at = p.meta[field] + Math.floor((n - p.meta[field]) / interval) * interval;
      const next = at + interval;
      check(time(at) && time(next), 'MAIN_CONTROL_CLOCK_INVALID');
      p.meta.due[kind] = { at, generation: p.meta.generation };
      p.meta[field] = next;
      fresh = true;
    }
    return fresh;
  }
  function currentMode(projectId) {
    return typeof getResearchMode === 'function' && getResearchMode(projectId) === 'focused' ? 'focused' : 'default';
  }
  async function checkBinding(p) {
    const info = await readResearchSessionInfo(sdk, { sessionId: p.meta.main.sessionId }, { namespace: 'home' });
    check(info.lifecycle === 'active' && info.sessionId === p.meta.main.sessionId && info.path === p.meta.main.sessionPath
      && info.agentId === p.meta.main.agentId && info.cwd === p.meta.main.cwd && info.kind === p.meta.main.kind, 'MAIN_CONTROL_BINDING_MISMATCH');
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
  function listedAlarm(alarm, schedules) {
    check(Array.isArray(schedules), 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
    let match = null;
    const ids = new Set();
    for (const row of schedules) {
      check(object(row) && text(row.scheduleId) && !ids.has(row.scheduleId), 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
      ids.add(row.scheduleId);
      // The nonce identifies this attempt. A hit must still pass the entire receipt check.
      if (row.payload?.token !== alarm.meta.token) continue;
      check(!match, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
      match = row;
    }
    return match;
  }
  async function unschedule(id) {
    const isScheduleMissing = error => ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(error?.code)
      || (error?.code === 'APP_HOST_ERROR' && error?.message === 'schedule does not exist or is not accessible');
    let receipt;
    try { receipt = await bounded(sdk.tasks.unschedule(id)); }
    catch (error) {
      if (isScheduleMissing(error)) return;
      throw error;
    }
    if (!receipt?.ok && isScheduleMissing(receipt?.error)) return;
    check(receipt?.ok === true && !receipt.error, 'MAIN_CONTROL_UNSCHEDULE_UNCONFIRMED');
  }
  function cleanupAlarm(p, alarm, guard) {
    cancelAlarmCallback(alarm);
    if (alarm?.cleaning) return alarm.cleaning;
    if (!alarm || alarm.meta.cleanup.removed || alarm.creating && !alarm.meta.id) return Promise.resolve();
    const current = () => { guard?.(); check(p.alarm === alarm, 'MAIN_CONTROL_STALE'); };
    const job = Promise.resolve().then(async () => {
      const meta = alarm.meta;
      let id = meta.id, present = true;
      // receivedId is process-local. Never delete by a journal ID alone, or assume a failed delete had no effect.
      if (!id || alarm.receivedId !== id || meta.cleanup.state === 'failed') {
        current();
        check(id || ['pending', 'unknown'].includes(meta.creation), 'MAIN_CONTROL_SCHEDULE_UNSETTLED');
        const result = await bounded(id ? sdk.tasks.getSchedule(id) : sdk.tasks.listSchedules());
        current();
        const row = id ? result : listedAlarm(alarm, result);
        present = row !== null;
        if (present) id = meta.id = scheduleReceipt(p, alarm, row).scheduleId;
      }
      // Even before schedule() returns, a verified firing can establish creation.
      meta.creation = 'confirmed';
      if (present) {
        meta.cleanup = { state: 'pending', removed: false, scheduleId: id, error: null };
        try {
          await save(p);
          current();
          await unschedule(id);
        } catch (error) {
          meta.cleanup.state = 'failed'; meta.cleanup.error = code(error);
          await save(p).catch(() => {}); throw error;
        }
      }
      alarm.dashboardCleanupSaving = true;
      meta.id = null; meta.cleanup = { state: 'confirmed', removed: true, scheduleId: id, error: null };
      try { await save(p); } finally { alarm.dashboardCleanupSaving = false; }
      refreshDashboardTerminal(p.meta.projectId);
    });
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
      const alarm = { meta, creating: true, cleaning: null, fired: false }; p.alarm = alarm; p.meta.alarm = meta;
      try { await save(p); }
      catch (error) {
        // No Host request exists. Do not leave an in-flight creation blocking the next resume.
        p.alarm = p.meta.alarm = null;
        throw error;
      }
      if (!active(p, generation)) { alarm.creating = false; meta.creation = 'confirmed'; meta.cleanup = { state: 'confirmed', removed: true, error: null }; await save(p); return; }
      const raw = track(p, Promise.resolve().then(async () => {
        try {
          const value = await sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt,
            label: 'Math main control deadline', payload: { projectId: p.meta.projectId, goalId: p.meta.goalId, generation, token: meta.token } });
          const receipt = scheduleReceipt(p, alarm, value);
          meta.creation = 'confirmed';
          if (!meta.cleanup.removed) meta.id = receipt.scheduleId;
        } finally { alarm.creating = false; }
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
    if (p.meta.state !== 'active') return;
    const generation = p.meta.generation;
    // Native Stop may remove the Pi subscription before agent_end is forwarded.
    // Fence immediately on this stable event, including during preparation; do
    // not infer its initiator from reason. Preparation-only session_status is
    // not a stable Stop signal, so detection of every external Stop is NOT promised.
    if (data.type === 'turn_end' && data.aborted === true) {
      p.meta.lastInterruption = { generation, at: now(), source: 'turn_end', reason: 'aborted', actorKnown: false };
      track(p, block(p, failure('MAIN_CONTROL_MAIN_INTERRUPTED'))); return;
    }
    if (!active(p)) return;
    if (data.type === 'agent_start') { p.mainBusy = true; return; }
    if (data.type !== 'agent_end' || data.willRetry === true) return;
    p.mainBusy = false;
    // Only role/stopReason metadata is consumed, never message content or TASK.
    const message = Array.isArray(data.messages) ? data.messages.filter(m => m?.role === 'assistant').at(-1) : null;
    const reason = message?.stopReason;
    if (!['stop', 'toolUse', 'length', 'error', 'aborted'].includes(reason)) return;
    if (reason === 'aborted') {
      p.meta.lastInterruption = { generation, at: now(), source: 'agent_end', reason, actorKnown: false };
      track(p, block(p, failure('MAIN_CONTROL_MAIN_INTERRUPTED'))); return;
    }
    if (reason === 'error') {
      p.consecutiveModelErrors = (p.consecutiveModelErrors || 0) + 1;
      if (p.consecutiveModelErrors >= 3) {
        p.meta.lastInterruption = { generation, at: now(), source: 'agent_end', reason, actorKnown: false };
        track(p, block(p, failure('MAIN_CONTROL_MAIN_INTERRUPTED'))); return;
      }
      // Transient provider error: leave Goal active so the next control beat can resume without bricking overnight runs.
      return;
    }
    p.consecutiveModelErrors = 0;
    p.consecutiveDeliveryErrors = 0;
    delivery.researchChanged(p);
    if (collectDue(p)) track(p, save(p).then(() => arm(p)).then(() => delivery.kick(p)).catch(error => block(p, error)));
  }
  async function subscribe(p) {
    if (p.subscription) return;
    const { sessionId, sessionPath } = p.meta.main;
    const types = ['agent_start', 'agent_end', 'turn_end'];
    if (!p.subscriptionJob) p.subscriptionJob = track(p, Promise.resolve().then(() => sdk.bus.subscribe((data, sourcePath) => {
      if (p.meta.main.sessionId === sessionId) activity(p, data, sourcePath);
    }, { sessionPath, types })).then(async handle => {
      check(typeof handle === 'function', 'MAIN_CONTROL_SUBSCRIPTION_INVALID'); p.subscription = handle;
      if (handle.ready) await bounded(handle.ready);
      if (disposed) await bounded(Promise.resolve().then(() => handle.disposeAsync ? handle.disposeAsync() : handle()));
    }, error => {
      // No handle was returned; always clear so a later start/resume can resubscribe.
      p.subscriptionJob = null;
      throw error;
    }));
    await bounded(p.subscriptionJob);
  }
  function assertCanStart(projectId) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(!damaged.has(projectId), 'MAIN_CONTROL_RECORD_INVALID');
    check(!historicalIds.has(projectId) && !goals.has(projectId), 'MAIN_CONTROL_ALREADY_EXISTS');
  }
  async function start(args, ctx) {
    fields(args, ['projectId', 'authorized'], ['projectId', 'authorized']);
    check(args.authorized === true, 'MAIN_CONTROL_AUTHORIZATION_REQUIRED');
    await auth('start', args, ctx, ['creator']);
    assertCanStart(args.projectId);
    const mainBinding = await bounded(Promise.resolve().then(() => getMainBinding(ctx, { projectId: args.projectId })));
    assertCanStart(args.projectId);
    const p = wrap(initialGoal(args.projectId, binding(mainBinding), now()));
    goals.set(args.projectId, p);
    if (typeof getStartupKickoff === 'function') {
      const prefix = await getStartupKickoff(args.projectId, mainBinding);
      if (typeof prefix === 'string' && prefix.length > 0) p.startupPrefix = prefix;
    }
    p.startupPrefix ??= strategyText(currentMode(args.projectId));
    const generation = p.meta.generation;
    try { await save(p); await subscribe(p); p.ready = true; await arm(p); delivery.kick(p); markMonitorActivation(p, generation); return view(p); }
    catch (error) { await block(p, error); throw error; }
  }
  async function startFromSetup(projectId, mainBinding) {
    check(typeof projectId === 'string' && PROJECT.test(projectId), 'MAIN_CONTROL_INVALID_INPUT');
    assertCanStart(projectId);
    const p = wrap(initialGoal(projectId, binding(mainBinding), now()));
    goals.set(projectId, p);
    // Setup owns the kickoff. Its first review is half an hour later.
    p.setupPending = true;
    const generation = p.meta.generation;
    try {
      await save(p); await subscribe(p); p.ready = true; await arm(p);
      check(active(p, generation), p.meta.error || 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
      markMonitorActivation(p, generation);
      return { goalId: p.meta.goalId, generation };
    } catch (error) {
      await block(p, error);
      throw error;
    }
  }
  async function startupAccepted(projectId, info) {
    const p = get(projectId);
    // Project setup owns the receipt. A late acknowledgement must not wake a paused Goal.
    if (!p.setupPending || !active(p)) return;
    exactGoal(p, info);
    p.setupPending = false;
    delivery.kick(p);
  }
  async function outstanding(projectId) {
    const p = goals.get(projectId);
    return p ? delivery.outstanding(p) : [];
  }
  function rosterChanged(projectId, change) {
    return notifyEvent(projectId, { kind: 'objective_message', projectId, eventId: randomUUID(), text: change.text },
      { confirmRegistration: true, confirm: change.confirm });
  }
  async function failSetup(projectId, cause) {
    const p = goals.get(projectId);
    if (!p || !active(p)) return;
    await block(p, cause || failure('MAIN_CONTROL_SEND_UNKNOWN'));
  }
  function assertResumable(p, { creatorOverride = false, retired = false, retiredUnsettled = false, allowAlignedWorkerStopRecovery = false } = {}) {
    check(!disposed, 'MAIN_CONTROL_DISPOSED');
    check(['paused', 'stopped', 'blocked'].includes(visibleState(p)) && !p.failed, 'MAIN_CONTROL_NOT_RESUMABLE');
    const liveSendJob = Boolean(p.sendJob) && !(retiredUnsettled && p.sendJobSessionId === p.meta.main.sessionId);
    check(!liveSendJob && !p.arming && (retiredUnsettled || p.meta.send?.state !== 'pending')
      && (creatorOverride || retired || retiredUnsettled || p.meta.send?.state !== 'unknown' && !p.meta.sessionError), 'MAIN_CONTROL_SEND_UNSETTLED');
    check(p.meta.workerStop.state !== 'pending'
      && (creatorOverride || retiredUnsettled || allowAlignedWorkerStopRecovery || p.meta.workerStop.state !== 'unknown'), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
  }
  async function resume(args, ctx) {
    fields(args, ['projectId']);
    await auth('resume', args, ctx, ['creator']);
    await prepareProject(args.projectId);
    const p = get(args.projectId);
    check(!p.resumingHistorical, 'MAIN_CONTROL_RESUME_IN_PROGRESS');
    if (!p.historical && !interruptedStop(p)) return resumeGoal(p, args, ctx);
    p.resumingHistorical = true;
    try { return await resumeGoal(p, args, ctx); }
    finally { p.resumingHistorical = false; }
  }
  async function resumeGoal(p, args, ctx) {
    const transfer = inspectMainHandoff?.(p.meta);
    check(transfer?.state !== 'unconfirmed', 'PROJECT_MAIN_REBIND_UNCONFIRMED');
    check(transfer?.state !== 'mismatch', 'MAIN_CONTROL_BINDING_MISMATCH');
    const retiredReview = transfer?.state === 'committed' && Object.hasOwn(transfer, 'retiredReview');
    const retiredUnsettled = transfer?.state === 'committed' && Object.hasOwn(transfer, 'retiredUnsettled');
    const interrupted = interruptedEvidence(p, { retiring: retiredUnsettled });
    const retired = retiredReview || retiredUnsettled;
    // A lost wake receipt might have reached the bound Main. Only a
    // committed replacement may wake a different recipient in this case.
    check(retiredUnsettled || !['pending', 'unknown'].includes(p.meta.handoffWake?.state),
      'MAIN_CONTROL_SEND_UNSETTLED');
    const resumeWake = transfer?.state === 'aligned' && ['not-sent', 'rejected'].includes(p.meta.handoffWake?.state);
    const receipt = mainDelivery(p, transfer);
    if (retiredReview) {
      check(receipt.state === 'interrupted' && receipt.recovery === 'resume', 'MAIN_CONTROL_SEND_UNSETTLED');
      check(typeof checkRetiredMain === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
    } else if (retiredUnsettled) {
      check(transfer.retiredUnsettled.generation === p.meta.generation
        && transfer.previousSessionId === p.meta.main.sessionId && transfer.sessionId !== p.meta.main.sessionId,
        'MAIN_CONTROL_SEND_UNSETTLED');
      check(typeof checkRetiredMain === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
    } else if (transfer) {
      check(receipt.state === 'settled' || !p.sendJob && transfer.state === 'aligned', 'MAIN_CONTROL_SEND_UNSETTLED');
    }
    // An aligned handoff needs fresh settlement evidence for an uncertain stop.
    const liveSendJob = Boolean(p.sendJob) && !(retiredUnsettled && p.sendJobSessionId === p.meta.main.sessionId);
    const allowAlignedWorkerStopRecovery = ['aligned', 'committed'].includes(transfer?.state)
      && (receipt.state === 'settled' || !liveSendJob)
      && !p.historical
      && (p.meta.workerStop.state === 'unknown' || p.meta.workerStop.state === 'requested' && !workerStopSettled(p));
    const resumePolicy = { creatorOverride: !transfer || transfer.state === 'aligned', retired: retiredReview, retiredUnsettled, allowAlignedWorkerStopRecovery };
    const retiredGuard = retiredReview ? retirementGuard(p, transfer) : retiredUnsettled ? forcedRetirementGuard(p, transfer) : null;
    const historical = p.historical || !!interrupted || resumeWake && p.recoveryReview, generation = p.meta.generation;
    const initialSendState = p.meta.send?.state, initialSessionError = p.meta.sessionError;
    const guard = (observe = true) => {
      check(p.meta.generation === generation && !p.failed && (!interrupted || interrupted.current()), 'MAIN_CONTROL_STALE');
      if (!retiredUnsettled) {
        check(p.meta.sessionError === initialSessionError && !(p.meta.send?.state === 'unknown' && initialSendState !== 'unknown'), 'MAIN_CONTROL_SEND_UNSETTLED');
      }
      assertResumable(p, resumePolicy);
      retiredGuard?.(observe);
    };
    assertResumable(p, resumePolicy);
    retiredGuard?.(false);
    const workerStopVerifiedByRetirement = () => retiredUnsettled && !interrupted
      && (p.meta.workerStop.state === 'unknown' || p.meta.workerStop.state === 'requested' && !p.meta.workerStopScope);
    if (historical) {
      check(Number.isSafeInteger(generation + 1), 'MAIN_CONTROL_NOT_RESUMABLE');
      // A pending stop can only be resolved against its original targets. The
      // corresponding run records are not loaded until recoveryReadiness.
      const stop = p.meta.workerStop;
      check(interrupted || workerStopSettled(p) || workerStopVerifiedByRetirement()
        || stop.state === 'requested' && stopScope(p.meta.workerStopScope, stop.generation),
        'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      if (p.alarm?.meta.cleanup.removed) {
        const { id, creation, cleanup } = p.alarm.meta;
        check(id === null && creation === 'confirmed' && cleanup.state === 'confirmed', 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
      }
    }
    const needsReadiness = historical || allowAlignedWorkerStopRecovery;
    if (needsReadiness) check(typeof recoveryReadiness === 'function', 'MAIN_CONTROL_RECOVERY_UNAVAILABLE');
    const mainBinding = await bounded(Promise.resolve().then(() => getMainBinding(ctx, { projectId: args.projectId })));
    if (retired) guard(false);
    const main = binding(mainBinding);
    // Only a committed ProjectService handoff may replace the stable session ID.
    const previous = p.meta.main;
    const replace = main.sessionId !== previous.sessionId;
    const handoff = (replace || resumeWake) && await acceptMainRebind?.({ projectId: args.projectId, goalId: p.meta.goalId, previous, next: main, resumeWake });
    check(['agentId', 'cwd', 'kind'].every(k => main[k] === previous[k])
      && (!(replace || resumeWake) || typeof handoff === 'string' && handoff.length > 0), 'MAIN_CONTROL_BINDING_MISMATCH');
    const boundedGuarded = async (fn, ms = 60000) => {
      let active = true;
      const stepGuard = (observe = true) => { check(active, 'MAIN_CONTROL_TIMEOUT'); guard(observe); };
      try { return await bounded(Promise.resolve().then(() => fn(stepGuard)), ms); }
      finally { active = false; }
    };
    if (retired) {
      check(replace && main.sessionId === transfer.sessionId && main.sessionPath !== previous.sessionPath, 'MAIN_CONTROL_BINDING_MISMATCH');
      await boundedGuarded(stepGuard => checkRetiredMain({ projectId: args.projectId, main: copy(previous), guard: stepGuard, stopScope: interrupted?.scope }));
      guard();
    }
    if (needsReadiness) {
      guard();
      const readiness = await boundedGuarded(stepGuard => recoveryReadiness(
        { projectId: args.projectId, main: copy(main) },
        { creatorAuthorized: !retired, guard: stepGuard, stopScope: interrupted?.scope },
      ));
      guard();
      check(readiness?.ready === true, historical ? 'MAIN_CONTROL_RECOVERY_NOT_READY' : 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      if (historical) check(workerStopSettled(p) || workerStopVerifiedByRetirement(), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    }
    await reconcileAlarm(p, historical ? guard : undefined);
    // Awaited adapters can change settlement without changing the inactive epoch.
    guard();
    check(!p.alarm || p.alarm.meta.cleanup.removed && !p.alarm.creating, 'MAIN_CONTROL_CLEANUP_UNCONFIRMED');
    if ((handoff || main.sessionPath !== previous.sessionPath) && p.subscription) {
      const old = p.subscription;
      await bounded(Promise.resolve().then(() => old.disposeAsync ? old.disposeAsync() : old()));
      guard();
      p.subscription = null;
      p.subscriptionJob = null;
    }
    if (historical) {
      check(workerStopSettled(p) || workerStopVerifiedByRetirement(), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      p.historical = false;
    }
    if (replace && p.sendJob && p.sendJobSessionId === previous.sessionId) {
      // Detach any hung send job owned by the retired Main so the replacement Main wakes immediately.
      p.sendJob = null;
      p.sendJobSessionId = null;
    }
    p.setupPending = false;
    p.wake = handoff ? 'handedOver' : historical ? 'recovered' : 'resumed';
    p.pendingEvents.length = 0;
    if (handoff) {
      p.startupPrefix = handoff;
      p.meta.handoffWake = { generation: generation + 1, sendId: null, state: 'not-sent' };
    }
    p.meta.main = main;
    p.mainBusy = false;
    p.checkIdle = false;
    p.idleKey = null;
    delete p.meta.sessionError;
    if (replace) p.meta.lateDelivery = null;
    p.consecutiveModelErrors = 0;
    p.consecutiveDeliveryErrors = 0;
    if (replace || p.meta.send?.state === 'unknown' && !p.sendJob) p.meta.send = null;
    if (interrupted) {
      p.meta.workerStop = { state: 'requested', generation: interrupted.scope.generation, cleanupPending: false };
    } else if (p.meta.workerStop?.state === 'unknown' || workerStopVerifiedByRetirement()) {
      p.meta.workerStop = { state: 'not-requested', cleanupPending: null };
    }
    p.recoveryReview = Boolean(historical);
    p.restartGuard = historical ? generation + 1 : null;
    p.meta.generation++;
    p.meta.state = 'active';
    p.meta.error = null;
    collectDue(p);
    for (const point of Object.values(p.meta.due)) if (point) point.generation = p.meta.generation;
    const epoch = p.meta.generation;
    try {
      await save(p); await subscribe(p); p.ready = true; await arm(p);
      delivery.kick(p);
      markMonitorActivation(p, epoch);
      return view(p);
    } catch (error) { await block(p, error); throw error; }
  }
  function exactGoal(p, args) { check(args.goalId === p.meta.goalId && args.generation === p.meta.generation, 'MAIN_CONTROL_STALE'); }
  async function deactivate(p, state, ctx, force = false) {
    const stoppingWorkers = state === 'stopping' || state === 'completed';
    if (stoppingWorkers) check(p.meta.workerStop.state !== 'pending' && (force || p.meta.workerStop.state !== 'unknown'), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
    const finalState = state === 'stopping' ? 'stopped' : state;
    const activation = p.monitorActivation;
    const terminating = ['completed', 'stopped', 'paused'].includes(finalState) && activation?.generation === p.meta.generation
      && active(p) && !p.meta.error && !['unknown', 'rejected'].includes(p.meta.send?.state);
    if (terminating) {
      p.monitorCompletionAttempted = true;
      p.dashboardCompletionSaving = true;
      p.dashboardTerminalNotified = false;
    }
    p.restartGuard = null; p.recoveryReview = false;
    delivery.cancelRetry(p);
    p.ready = false; p.meta.generation++; p.meta.state = state;
    p.pendingEvents.length = 0; p.wake = null;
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
          if (targets?.enumerable === true && Object.hasOwn(targets, 'value')) p.meta.workerStopScope = stopScope({ generation, targets: targets.value }, generation);
        }
      } catch { /* Failed capture never changes the original stop semantics. */ }
    }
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
    return view(p);
  }
  function isActive(projectId) {
    if (disposed || damaged.has(projectId)) return false;
    const p = goals.get(projectId);
    return Boolean(p && !p.historical && active(p));
  }
  function peekState(projectId) {
    if (damaged.has(projectId)) return { managed: true, state: 'invalid' };
    const p = goals.get(projectId);
    if (!p) return historicalIds.has(projectId)
      ? { managed: true, state: 'blocked', historicalDeferred: true }
      : { managed: false, state: 'unmanaged' };
    return {
      managed: true,
      state: visibleState(p),
      ...deliveryFields(p),
      generation: p.meta.generation,
      goalId: p.meta.goalId,
      completion: p.meta.completion ? copy(p.meta.completion) : null,
      updatedAt: p.meta.completion?.at ?? p.meta.authorization?.at ?? null,
    };
  }
  function protectCommittedReview(p) {
    const handoff = inspectMainHandoff?.(p.meta);
    check(!(handoff?.state === 'committed' && (handoff.retiredReview || handoff.retiredUnsettled)), 'PROJECT_MAIN_HANDOFF_PENDING');
  }
  function checkCanDeactivate(p) {
    protectCommittedReview(p);
    check(p.meta.state !== 'completed', 'MAIN_CONTROL_COMPLETED');
    check(!p.resumingHistorical, 'MAIN_CONTROL_RESUME_IN_PROGRESS');
  }
  function leaveHistory(p) {
    if (!p.historical) return;
    p.historical = false;
    p.meta.error = null;
    if (p.meta.send?.state === 'pending') { p.meta.send.state = 'unknown'; p.meta.send.error = 'MAIN_CONTROL_RESTARTED'; }
  }
  async function pause(args, ctx) {
    fields(args, ['projectId']);
    await auth('pause', args, ctx, ['creator']);
    await prepareProject(args.projectId);
    const p = get(args.projectId);
    checkCanDeactivate(p);
    leaveHistory(p);
    return deactivate(p, 'paused', ctx);
  }
  async function stop(args, ctx) {
    fields(args, ['projectId', 'force']);
    check(args.force === undefined || typeof args.force === 'boolean', 'MAIN_CONTROL_INVALID_INPUT');
    await auth('stop', args, ctx, ['creator']);
    if (args.force) await prepareProject(args.projectId);
    const p = get(args.projectId);
    checkCanDeactivate(p);
    if (args.force && interruptedStop(p)) {
      const { projectId, main, scope, current } = interruptedEvidence(p);
      // This is a retry of the original intent, never a new all-Worker stop.
      const guard = () => check(p.resumingHistorical === guard && current(), 'MAIN_CONTROL_STALE');
      p.resumingHistorical = guard;
      try {
        const result = await bounded(stopWorkers(ctx, { projectId, force: true, main: copy(main), scope, guard }));
        guard();
        check(result?.requested === true && result.cleanupPending === false && workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
        // The original callback is still unknown, but this retry confirmed cleanup.
        p.meta.workerStop.cleanupPending = false;
        leaveHistory(p);
        return await deactivate(p, 'stopped', ctx);
      } finally { p.resumingHistorical = false; }
    }
    check(!p.historical, 'MAIN_CONTROL_HISTORY_DEFERRED');
    return deactivate(p, 'stopping', ctx, args.force === true);
  }
  async function complete(args, ctx) {
    fields(args, ['projectId', 'goalId', 'generation', 'factIds', 'narrative'], ['projectId', 'goalId', 'generation', 'factIds']);
    check(Array.isArray(args.factIds) && args.factIds.length > 0 && args.factIds.length <= 64 && args.factIds.every(id => typeof id === 'string' && FACT.test(id))
      && new Set(args.factIds).size === args.factIds.length, 'MAIN_CONTROL_INVALID_INPUT');
    const narrative = validateCompletionNarrative(args.narrative);
    await auth('complete', args, ctx, ['main']);
    const p = get(args.projectId);
    exactGoal(p, args);
    check(active(p), 'MAIN_CONTROL_INACTIVE');
    const ids = [...args.factIds];
    const result = await bounded(Promise.resolve().then(() => verifyCompletion(ctx, { projectId: args.projectId, factIds: ids })), 60000);
    exactGoal(p, args);
    check(active(p), 'MAIN_CONTROL_INACTIVE');
    check(result?.verified === true && result.projectId === p.meta.projectId && Array.isArray(result.factIds)
      && result.factIds.length === ids.length && ids.every(id => result.factIds.includes(id))
      && object(result.pin) && typeof pinCompletion === 'function', 'MAIN_CONTROL_COMPLETION_UNVERIFIED');
    const completedAt = now();
    const completion = { at: completedAt, factIds: ids, matchingFactId: result.pin.concludingFactId ?? null,
      narrativeProvided: narrative !== undefined };
    if (typeof onComplete === 'function') {
      await Promise.resolve().then(() => onComplete({
        projectId: p.meta.projectId,
        goalId: p.meta.goalId,
        generation: p.meta.generation,
        factIds: ids,
        narrative,
        factStatements: object(result?.factStatements) ? result.factStatements : undefined,
        problemSummary: result.problemSummary,
        completedAt,
      })).then(() => { completion.narrativeRecorded = true; }, error => {
        completion.narrativeRecorded = false;
        completion.narrativeError = code(error);
      });
      exactGoal(p, args);
      check(active(p), 'MAIN_CONTROL_INACTIVE');
    }
    p.meta.completion = completion;
    await deactivate(p, 'completed', ctx);
    // Formal goal proofs require a completed Goal. Never treat a failed
    // publication as a reason to resume scheduling or to relax coverage.
    try { p.meta.completion.artifact = await pinCompletion(result.pin); }
    catch (error) { p.meta.completion.publicationError = code(error); }
    await save(p);
    return view(p);
  }
  async function status(args, ctx) { fields(args, ['projectId']); await auth('status', args, ctx, ['creator', 'main']);
    await prepareProject(args.projectId);
    check(!damaged.has(args.projectId), 'MAIN_CONTROL_RECORD_INVALID');
    return goals.has(args.projectId) ? view(get(args.projectId)) : { projectId: args.projectId, ...peekState(args.projectId) }; }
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
    check(!p.alarm?.creating, 'MAIN_CONTROL_SCHEDULE_UNSETTLED');
    await cleanupAlarm(p, p.alarm, guard);
  }
  await store.mkdir(BASE);
  for (const name of await store.list(BASE)) {
    if (!name.endsWith('.json') || !PROJECT.test(name.slice(0, -5))) continue;
    const projectId = name.slice(0, -5);
    if (includesProject && !includesProject(projectId)) continue;
    historicalIds.add(projectId);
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
      check(!alarm.meta.id || alarm.meta.id === event.scheduleId, 'MAIN_CONTROL_SCHEDULE_UNCONFIRMED');
      if (observed === null) {
        // Host already removed the one-shot schedule upon firing.
        alarm.receivedId = event.scheduleId;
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
      delivery.kick(p); await arm(p);
    }).catch(error => {
      if (p.alarm !== alarm || p.meta.generation !== input.generation) return;
      // Conflicting Host evidence invalidates the original live receipt for cleanup.
      alarm.receivedId = null;
      return block(p, error);
    }).finally(() => {
      alarm.callbackPending = false; alarm.cancelCallback = null; alarm.cancelWait?.();
      // A delivery can finish while its creation job still owns p.arming.
      if (p.alarm === alarm && active(p, input.generation) && alarm.meta.cleanup.removed && !alarm.creating) arm(p);
    });
    track(p, job); return { status: 'accepted', projectId: p.meta.projectId };
  } }));
  if (registration?.ready) await bounded(registration.ready);
  const actions = { start, resume, status, pause, stop, complete };
  function dispose() {
    if (disposal) return disposal;
    disposal = (async () => {
      disposed = true;
      const errors = [];
      for (const p of goals.values()) {
        if (p.historical) continue;
        delivery.cancelRetry(p);
        cancelAlarmCallback(p.alarm);
        p.restartGuard = null;
        p.ready = false;
        if (p.meta.state === 'active') {
          p.meta.state = 'blocked'; p.meta.generation++; p.meta.error = 'MAIN_CONTROL_DISPOSED';
        }
        try { await save(p); await cleanupAlarm(p, p.alarm); }
        catch (error) { errors.push({ code: code(error) }); }
        try { if (p.subscription) await bounded(Promise.resolve().then(() => p.subscription.disposeAsync ? p.subscription.disposeAsync() : p.subscription())); }
        catch (error) { errors.push({ code: code(error) }); }
        try { await bounded(Promise.allSettled([...p.jobs, p.writes])); }
        catch (error) { errors.push({ code: code(error) }); }
      }
      try {
        if (registration?.disposeAsync) await bounded(registration.disposeAsync());
        else if (typeof registration === 'function') await bounded(registration());
      } catch (error) { errors.push({ code: code(error) }); }
      return { disposed: true, errors, cleanupPending: errors.length > 0 || [...goals.values()].some(p => !p.historical && goalCleanupPending(p)) };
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
    const m = p.meta;
    return { state, generation: m.generation, workerStopReconciliation: reconciliation, ...deliveryFields(p),
      error: m.error ? { code: code({ code: m.error }) } : null,
      sendState: m.send === null ? 'none' : ['pending', 'unknown', 'accepted', 'rejected'].includes(m.send?.state) ? m.send.state : 'unknown',
      cleanupPending: p.failed || goalCleanupPending(p) };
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
  return { ...api, startFromSetup, startupAccepted, outstanding, rosterChanged, failSetup, prepareProject, prepareMainHandoff, admit, assertAdmission, diagnostic, monitorLifecycle, refreshDashboardTerminal, dashboardCompletionSeal, isActive, peekState, notifyEvent, notifyResearchState, notifyResearchModeChanged, dispose,
    async invoke(action, args, ctx) { check(Object.hasOwn(api, action), 'MAIN_CONTROL_INVALID_ACTION'); return api[action](args, ctx); } };
}
