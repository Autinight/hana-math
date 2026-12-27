import { contextId } from '../context-service.mjs';
import { verificationReadBudget } from '../verification-read-audit.mjs';
import { resetManagedDashboardSlot } from '../runtime/research-runtime.mjs';
import { runSettlementState } from '../worker-stop-reconciliation.mjs';
import { isResearcherId } from '../project-workers.mjs';
import {
  copy, check, fields, json, code, workersOf, workerRecordValid, coreUnsettled, jobUnsettled, hasRecord, assertNotSuperseded,
} from './primitives.mjs';

export function createProjectWorkerControl({
  research,
  createCore,
  bounded,
  projects,
  freshProjects,
  dashboardViewAdmissions,
  get,
  openForBusiness,
  live,
  ready,
  coreGate,
  save,
  view,
  authorize,
  boundMain,
  isClosing,
  isDisposeComplete,
  publisher,
  inspectMainHandoff,
}) {
  // Process-specific ownership. Restoring a Project journal never makes this
  // instance the owner of its previous worker's run or stop version.
  const workerRunsStartedHere = new WeakMap();
  const workerStopVersion = new WeakMap();
  let stopVersionSeq = 0;
  const waitingForPublication = new WeakSet();

  async function control(p, action, workerId = null) {
    ready(p);
    check(!p.recoveringSetup, 'PROJECT_CONTROL_BUSY');
    if (workerId === null) {
      check(!p.control, 'PROJECT_CONTROL_BUSY');
      p.control = true;
      try { return await action(); } finally { p.control = false; }
    }
    check(!p.controlWorkers.has(workerId), 'PROJECT_CONTROL_BUSY');
    check(!p.control || p.controlWorkers.size > 0, 'PROJECT_CONTROL_BUSY');
    p.controlWorkers.add(workerId);
    p.control = true;
    const previous = p.controlTail;
    let release;
    p.controlTail = new Promise(resolve => { release = resolve; });
    try {
      await previous;
      ready(p);
      return await action();
    } finally {
      p.controlWorkers.delete(workerId);
      if (p.controlWorkers.size === 0 && !p.recoveringSetup) p.control = false;
      release();
    }
  }

  function jobStatus(p, worker, status, runId) {
    check(status?.mode === 'project-worker' && status.projectId === p.meta.projectId && status.workerId === worker.workerId && status.runId === runId,
      'PROJECT_WORKER_MISMATCH');
    return copy(status);
  }

  async function refreshWorker(p, worker, { stop, guard, history = false } = {}) {
    if (['pending', 'unknown'].includes(worker.start.state) && !worker.start.runId) return null;
    const runId = worker.lastRun, projectId = p.meta.projectId;
    if (!runId) return null;
    if (history) {
      const current = () => {
        live(p);
        check(worker.lastRun === runId && worker.start.runId === runId && worker.runs.includes(runId), 'PROJECT_WORKER_MISMATCH');
      };
      await bounded(research.prepareProjectWorkerHistory({ projectId, workerId: worker.workerId, runId }, current));
      current();
    }
    const job = stop ? research.stopProjectWorker(projectId, runId, stop) : research.projectWorkerStatus(projectId, runId);
    const status = jobStatus(p, worker, await bounded(job), runId);
    guard?.();
    check(worker.lastRun === runId, 'PROJECT_WORKER_MISMATCH');
    worker.status = status;
    if (stop && !stop.force && worker.start.decision && worker.start.runId === runId && status.stopRequested === true) {
      worker.start.gracefulStopDelivered = true;
    }
    delete worker.statusError;
    if ((!history || worker.start.state === 'started') && !jobUnsettled(status)) worker.start.state = 'settled';
    if (!history) await save(p);
    return status;
  }

  function priorPublication(p, worker, ctx, assertAdmission) {
    const prior = publisher?.waitForProject(p.meta.projectId);
    if (!prior) return null;
    // Wait only for this Project's existing background read. Never wait out an
    // unrelated Core operation, blocked persistence, or historic unsettled record.
    const active = p.coreBusy && dashboardViewAdmissions.get(p.coreSlot?.creatorAdmission)?.publication === true
      ? p.core?.snapshot().current : null;
    if (!active || p.coreBlocked || hasRecord(p.records, record => record.operationId !== active.operationId && coreUnsettled(record))) coreGate(p);
    const stopVersion = workerStopVersion.get(worker);
    let waiting = true;
    const recheck = () => {
      check(waiting, 'PROJECT_CONTROL_TIMEOUT');
      assertAdmission(); ready(p);
      check(workerStopVersion.get(worker) === stopVersion, 'PROJECT_WORKER_UNSETTLED');
    };
    waitingForPublication.add(p); // Existing captures can finish, new ones cannot join this wait.
    return bounded(prior.then(async () => {
      recheck(); await authorize(p, ctx, true, recheck, { readOnly: true }); recheck();
    })).finally(() => { waiting = false; waitingForPublication.delete(p); });
  }

  async function withCoreControlGate(p, assertAdmission, action) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const prev = p.controlCoreGate;
    p.controlCoreGate = prev ? prev.then(() => gate) : gate;
    try {
      let spins = 0;
      while (p.coreBusy && p.coreActiveJob && !p.coreBlocked && !p.detailsDeferred && spins < 8) {
        spins++;
        await bounded(p.coreActiveJob);
        assertAdmission();
        ready(p);
      }
      return await action();
    } finally {
      if (p.controlCoreGate === gate) p.controlCoreGate = null;
      release();
    }
  }

  function historicalRunRefs(p) {
    return workersOf(p.meta).flatMap(w => w.runs.map(runId => ({ workerId: w.workerId, runId })));
  }

  async function prepareWorkerAdmission(p, guard) {
    const fresh = freshProjects.has(p);
    const checkScope = () => { live(p); guard(); check(projects.get(p.meta.projectId) === p, 'PROJECT_HISTORY_UNCONFIRMED'); return true; };
    checkScope();
    await research.confirmProjectAdmission(p.meta.projectId, historicalRunRefs(p), checkScope, { fresh });
    checkScope();
  }

  function runOwner(meta, runId) {
    const rows = workersOf(meta);
    check(Array.isArray(rows) && rows.every(w => Array.isArray(w?.runs)), 'PROJECT_WORKER_MISMATCH');
    const matches = rows.flatMap(w => w.runs.filter(id => id === runId).map(() => w.workerId));
    check(matches.length === 1 && isResearcherId(matches[0]), 'PROJECT_WORKER_MISMATCH');
    return matches[0];
  }

  async function verificationReads(args, ctx) {
    fields(args, ['projectId', 'runId', 'submissionId']);
    const ids = Object.fromEntries(['projectId', 'runId', 'submissionId'].map(key => [key, contextId(args[key])]));
    const p = get(ids.projectId), budget = verificationReadBudget();
    const guard = () => { budget.guard(); openForBusiness(); check(get(ids.projectId) === p, 'PROJECT_NOT_FOUND'); };
    await budget.step(() => authorize(p, ctx, false, guard, { readOnly: true }));
    let workerId;
    const membership = () => {
      guard();
      const owner = runOwner(p.meta, ids.runId);
      check(workerId === undefined || workerId === owner, 'PROJECT_WORKER_MISMATCH');
      workerId = owner;
    };
    membership();
    check(typeof research.projectVerificationReads === 'function', 'PROJECT_READ_AUDIT_UNAVAILABLE');
    const recheck = async () => {
      membership(); await authorize(p, ctx, false, membership, { readOnly: true }); membership();
    };
    // No status/refresh/result/Core/Goal or locator migration on this read-only route.
    return research.projectVerificationReads({ ...ids, workerId }, { recheck, budget });
  }

  async function recoveryAccess(projectId, ctx, changedCode) {
    const p = get(projectId), creatorId = p.meta.creator?.sessionId, creatorPath = p.meta.creator?.sessionPath;
    const callerPath = ctx?.sessionPath;
    const guard = () => {
      openForBusiness();
      const { creator, creatorRejected } = p.meta;
      check(projects.get(projectId) === p && p.meta.projectId === projectId && !creatorRejected
        && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath
        && ctx?.sessionPath === callerPath, changedCode);
    };
    const actor = await authorize(p, ctx, false, guard, { readOnly: true });
    check(actor === 'creator', 'PROJECT_OWNER_DENIED');
    guard();
    return { p, guard };
  }

  function readWorkerDiagnostic(projectId, runId) {
    return bounded(research.readProjectWorkerDiagnostic(projectId, runId));
  }

  async function recheck(args, ctx) {
    const keys = ['projectId', 'researcher', 'runId'];
    fields(args, keys);
    check([Object.prototype, null].includes(Object.getPrototypeOf(args)) && Reflect.ownKeys(args).length === keys.length
      && keys.every(key => Object.getOwnPropertyDescriptor(args, key)?.enumerable === true
        && Object.hasOwn(Object.getOwnPropertyDescriptor(args, key), 'value')), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(args.projectId), runId = contextId(args.runId), researcher = args.researcher;
    const { p, guard } = await recoveryAccess(projectId, ctx, 'PROJECT_RECHECK_CHANGED');
    const workerId = runOwner(p.meta, runId);
    const run = await readWorkerDiagnostic(projectId, runId);
    check(run?.projectId === projectId && run.runId === runId && run.workerId === workerId && run.mode === 'project-worker'
      && researcher && run.researcher === researcher, 'PROJECT_WORKER_MISMATCH');
    const membership = () => {
      guard();
      check(runOwner(p.meta, runId) === workerId, 'PROJECT_WORKER_MISMATCH');
    };
    membership();
    check(typeof research.projectWorkerRecheck === 'function', 'PROJECT_RECHECK_UNAVAILABLE');
    const result = await research.projectWorkerRecheck({ projectId, workerId, runId }, { guard: membership });
    const { workerId: _, ...receipt } = result;
    return { ...receipt, researcher };
  }

  async function reconcileCleanupOnlyRuns(p, { guard: extraGuard, allowJob = null, stopScope, force = false } = {}) {
    const projectId = p.meta.projectId;
    const runBody = async (ownControl) => {
      const guard = () => {
        ready(p); assertNotSuperseded(p); coreGate(p);
        check(projects.get(projectId) === p && p.meta.projectId === projectId, 'PROJECT_RECONCILE_CHANGED');
        check(!p.setup && !p.coreBusy && !p.coreDraining && !p.coreQueue.length && !p.coreWaiting.size
          && !p.mathematicalFences.size
          && ![...p.jobs].some(job => job !== allowJob)
          && (!p.control || ownControl || (allowJob !== null && p.jobs.has(allowJob))), 'PROJECT_RECOVERY_UNSETTLED');
        extraGuard?.();
      };
      guard();
      await bounded(Promise.all([p.writes, p.coreWrites, p.targetWrites]));
      guard();
      const workers = workersOf(p.meta);
      let targets;
      if (stopScope) {
        // A later assignment, even to the same person, is not part of this stop.
        targets = [];
        for (const { workerId, runId, complete } of stopScope.targets) {
          const w = workers.find(row => row.workerId === workerId);
          check(complete && w && (runId === null || runOwner(p.meta, runId) === workerId
            && (w.start.runId !== runId || ['started', 'settled'].includes(w.start.state))), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
          if (runId !== null) targets.push({ workerId, runId });
        }
      } else {
        if (workers.some(w => !['idle', 'started', 'settled'].includes(w.start?.state)
          || !['unassigned', 'assigned'].includes(w.assignment?.state)
          || (w.start?.state === 'started' && typeof w.start.runId !== 'string'))) return new Set();
        const ownerByRun = new Map();
        for (const w of workers) {
          const ids = new Set([...(Array.isArray(w.runs) ? w.runs : []), ...(w.lastRun ? [w.lastRun] : []), ...(w.start?.runId ? [w.start.runId] : [])]);
          for (const runId of ids) {
            if (ownerByRun.has(runId) && ownerByRun.get(runId) !== w) return new Set();
            ownerByRun.set(runId, w);
          }
        }
        targets = [...ownerByRun.entries()].sort(([a], [b]) => a.localeCompare(b))
          .map(([runId, w]) => ({ workerId: w.workerId, runId }));
      }
      if (targets.length === 0) return new Set();
      const settledIds = new Set();
      const settledViews = new Map();
      let allTargetsSettled = true;
      for (let i = 0; i < targets.length; i += 64) {
        const chunk = targets.slice(i, i + 64);
        const outcome = await bounded(research.projectWorkerReconcile({ projectId, targets: chunk, mode: 'apply', cleanupOnly: true },
          { guard, ...(stopScope && { stopIntent: force ? 'force' : 'resume' }) }));
        guard();
        for (const row of outcome.runs) {
          if (!row.settled || !row.view) {
            allTargetsSettled = false;
            continue;
          }
          if (stopScope || row.status === 'settled') settledIds.add(row.runId);
          settledViews.set(row.runId, copy(row.view));
        }
      }
      if (settledViews.size > 0 && (settledIds.size > 0 || allTargetsSettled)) {
        const applyChanges = meta => {
          let changed = false;
          for (const w of workersOf(meta)) {
            if (w.lastRun && settledViews.has(w.lastRun)) {
              // An interrupted Objective would otherwise be relaunched on Main's first write.
              const owner = w.runOwnership?.[w.lastRun];
              if (stopScope && !w.stopRequested && w.start.runId === w.lastRun && owner?.kind === 'goal'
                && owner.decision === w.start.decision) {
                w.stopRequested = true;
                changed = true;
              }
              const nextStatus = settledViews.get(w.lastRun);
              if (json(w.status ?? null) !== json(nextStatus)) {
                w.status = copy(nextStatus);
                changed = true;
              }
              if (Object.hasOwn(w, 'statusError')) {
                delete w.statusError;
                changed = true;
              }
            }
            if (w.start?.runId && settledViews.has(w.start.runId) && w.start.state === 'started') {
              w.start = { ...w.start, state: 'settled' };
              changed = true;
            }
          }
          return changed;
        };
        if (applyChanges(copy(p.meta))) {
          await save(p, meta => { applyChanges(meta); }, guard, async () => { guard(); });
          guard();
          resetManagedDashboardSlot(createCore, projectId);
        }
      }
      return settledIds;
    };
    if (allowJob !== null) return runBody(false);
    return control(p, () => runBody(true));
  }

  async function reconcileRuns(args, ctx) {
    fields(args, ['projectId', 'runIds', 'mode'], ['projectId', 'mode']);
    const projectId = contextId(args.projectId);
    check(args.mode === 'inspect' || args.mode === 'apply', 'PROJECT_INVALID_INPUT');
    if (args.runIds !== undefined) {
      check(Array.isArray(args.runIds) && args.runIds.length > 0 && args.runIds.length <= 64, 'PROJECT_INVALID_INPUT');
      args.runIds.forEach(id => check(typeof id === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(id), 'PROJECT_INVALID_INPUT'));
      check(new Set(args.runIds).size === args.runIds.length, 'PROJECT_INVALID_INPUT');
    }
    const { p, guard } = await recoveryAccess(projectId, ctx, 'PROJECT_RECONCILE_CHANGED');
    const selected = args.runIds && new Set(args.runIds);
    const workers = workersOf(p.meta);
    const ownerByRun = new Map();
    for (const w of workers) {
      const ids = new Set([...(Array.isArray(w.runs) ? w.runs : []), ...(w.lastRun ? [w.lastRun] : []), ...(w.start?.runId ? [w.start.runId] : [])]);
      for (const runId of ids) {
        if (selected && !selected.has(runId)) continue;
        check(!ownerByRun.has(runId) || ownerByRun.get(runId) === w, 'PROJECT_WORKER_MISMATCH');
        ownerByRun.set(runId, w);
      }
    }
    const targetRunIds = args.runIds !== undefined ? args.runIds : [...ownerByRun.keys()].sort();
    const targets = targetRunIds.map(runId => {
      const owner = ownerByRun.get(runId);
      check(owner, 'PROJECT_WORKER_MISMATCH');
      return { workerId: owner.workerId, runId };
    });
    if (targets.length === 0) return { projectId, mode: args.mode, projectUpdated: false, allSettled: true, runs: [] };
    check(typeof research.projectWorkerReconcile === 'function', 'PROJECT_RECONCILE_UNAVAILABLE');
    guard();
    const outcome = await research.projectWorkerReconcile({ projectId, targets, mode: args.mode }, { guard });
    guard();
    let projectUpdated = false;
    if (args.mode === 'apply') {
      for (const row of outcome.runs) {
        if (!row.settled || !row.view) continue;
        const w = ownerByRun.get(row.runId);
        if (!w) continue;
        if (w.lastRun === row.runId || w.start?.runId === row.runId) {
          const nextStatus = copy(row.view);
          const statusChanged = json(w.status ?? null) !== json(nextStatus);
          const startChanged = w.start?.runId === row.runId && w.start.state !== 'settled';
          const statusErrorChanged = Object.hasOwn(w, 'statusError');
          if (startChanged) w.start = { ...w.start, state: 'settled' };
          if (statusChanged) w.status = nextStatus;
          if (statusErrorChanged) delete w.statusError;
          if (startChanged || statusChanged || statusErrorChanged) projectUpdated = true;
        }
      }
      if (projectUpdated) {
        await save(p);
        resetManagedDashboardSlot(createCore, projectId);
      }
    }
    return {
      projectId, mode: args.mode, projectUpdated,
      allSettled: outcome.runs.every(r => r.settled === true),
      runs: outcome.runs.map(({ view, workerId, ...row }) => ({ ...row, researcher: view?.researcher ?? null })),
    };
  }

  async function status(projectId, ctx) {
    const p = projectId === undefined ? await boundMain(ctx, { readOnly: true, finalStatus: isDisposeComplete() }) : get(projectId);
    if (isDisposeComplete()) {
      // Preserve the closed service's authorized cleanup observation without
      // admitting live work, refreshing runs, or changing ownership records.
      await authorize(p, ctx, false, undefined, { readOnly: true, finalStatus: true });
      return view(p);
    }
    await authorize(p, ctx); openForBusiness();
    if (p.persistenceFailed && !p.control) await save(p).catch(() => {});
    for (const worker of workersOf(p.meta)) {
      const runId = worker.lastRun;
      const history = workerRunsStartedHere.get(worker) !== runId;
      try { await refreshWorker(p, worker, { guard: openForBusiness, history }); }
      catch (error) { openForBusiness(); if (worker.lastRun === runId) worker.statusError = code(error); }
      openForBusiness();
    }
    return view(p);
  }

  function validWorkers(workers) {
    return Array.isArray(workers) && workers.every(w => isResearcherId(w?.workerId) && workerRecordValid(w, w.workerId))
      && new Set(workers.map(w => w.workerId)).size === workers.length;
  }

  // Same all-worker set used by stop/complete; no Host reads or record writes.
  function captureWorkerStopScope({ projectId }) {
    const p = get(projectId), meta = p.meta, workers = workersOf(meta);
    const stamp = () => json({ meta: p.meta, control: p.control, jobs: p.jobs.size, failed: p.persistenceFailed });
    const before = stamp();
    check(!isClosing() && p.meta.projectId === projectId && validWorkers(workers), 'PROJECT_STOP_SCOPE_INVALID');
    const runId = value => typeof value === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(value);
    const allRuns = workers.flatMap(worker => worker.runs);
    const refsKnown = allRuns.every(runId) && new Set(allRuns).size === allRuns.length;
    const projectKnown = meta.state === 'ready' && meta.main?.state === 'ready' && meta.main.identityConfirmed === true;
    const targets = workers.map(worker => {
      const lastRun = runId(worker.lastRun) ? worker.lastRun : null, start = worker.start;
      const references = worker.lastRun === null ? worker.runs.length === 0 && start.state === 'idle' && (start.runId === null || !Object.hasOwn(start, 'runId'))
        : lastRun !== null && worker.runs.includes(lastRun) && start.runId === lastRun && ['started', 'settled'].includes(start.state);
      return {
        workerId: worker.workerId, runId: lastRun,
        // Shared jobs also include unrelated Core reads, not just worker starts.
        complete: projectKnown && refsKnown && references && !p.persistenceFailed && !p.control
          && ['unassigned', 'assigned'].includes(worker.assignment.state),
      };
    });
    check(get(projectId) === p && meta === p.meta && before === stamp(), 'PROJECT_STOP_SCOPE_CHANGED');
    return { targets };
  }

  function observeWorkerStopScope({ projectId, goalId, main, scope }) {
    const p = get(projectId), meta = p.meta, binding = meta.main;
    // The receipt owns the run IDs. Only a committed handoff can change the
    // session used to guard this synchronous observation of those same IDs.
    if (main.sessionId !== binding?.sessionId) {
      check(inspectMainHandoff({ projectId, goalId, main })?.state === 'committed', 'WORKER_STOP_PROJECT_CHANGED');
      main = { ...binding };
    }
    const stamp = () => json({ meta: p.meta, control: p.control, jobs: p.jobs.size, failed: p.persistenceFailed });
    const before = stamp();
    const guard = () => check(!isClosing() && !p.persistenceFailed && get(projectId) === p && p.meta === meta && meta.projectId === projectId
      && meta.main === binding && ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(key => binding?.[key] === main?.[key])
      && before === stamp(), 'WORKER_STOP_PROJECT_CHANGED');
    guard();
    const workers = workersOf(meta), runId = value => typeof value === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(value);
    const allRuns = workers.flatMap(worker => Array.isArray(worker?.runs) ? worker.runs : []);
    const refsValid = new Set(allRuns).size === allRuns.length && validWorkers(workers) && meta.state === 'ready' && binding?.state === 'ready' && binding.identityConfirmed === true
      && workers.every(worker => worker.runs.every(runId)
        && new Set(worker.runs).size === worker.runs.length && (worker.lastRun === null || runId(worker.lastRun) && worker.runs.includes(worker.lastRun))
        && ['idle', 'pending', 'unknown', 'started', 'settled'].includes(worker.start.state)
        && (worker.start.runId === null || worker.start.state === 'idle' && !Object.hasOwn(worker.start, 'runId')
          || runId(worker.start.runId) && worker.runs.includes(worker.start.runId))
        && (!['started', 'settled'].includes(worker.start.state) || worker.start.runId !== null && worker.start.runId === worker.lastRun));
    const targets = scope.targets.map(target => {
      const row = (state, reason) => ({ workerId: target.workerId, runId: target.runId, state, reasons: reason ? [reason] : [] });
      if (!refsValid) return row('unknown', 'WORKER_STOP_PROJECT_INVALID');
      if (!target.complete) return row('unknown', 'WORKER_STOP_SCOPE_INCOMPLETE');
      const worker = workers.find(w => w.workerId === target.workerId);
      if (!worker) return row('unknown', 'WORKER_STOP_OWNER_MISMATCH');
      if (target.runId === null) return row('settled'); // No run existed at capture; never substitute a later start.
      if (workers.filter(w => w.runs.includes(target.runId)).length !== 1 || !worker.runs.includes(target.runId)) return row('unknown', 'WORKER_STOP_OWNER_MISMATCH');
      try {
        const status = research.projectWorkerDiagnostic(projectId, target.runId);
        if (status && typeof status.then === 'function') { Promise.resolve(status).catch(() => {}); return row('unknown', 'WORKER_STOP_DIAGNOSTIC_ASYNC'); }
        guard();
        if (status?.projectId !== projectId || status?.runId !== target.runId || status?.workerId !== target.workerId || status?.mode !== 'project-worker') return row('unknown', 'WORKER_STOP_RUN_INVALID');
        if (worker.start.runId === target.runId && ['pending', 'unknown'].includes(worker.start.state)) return row('unknown', 'WORKER_STOP_START_UNCONFIRMED');
        const state = runSettlementState(status);
        return row(state, state === 'unknown' ? 'WORKER_STOP_RUN_UNKNOWN' : state === 'pending' ? 'WORKER_STOP_RUN_PENDING' : null);
      } catch { return row('unknown', 'WORKER_STOP_DIAGNOSTIC_FAILED'); }
    });
    guard(); return { projectId, targets };
  }

  async function deliverWorkerStop(p, worker, runId, version, options) {
    const current = () => worker.start.runId === runId && worker.lastRun === runId && workerStopVersion.get(worker) === version;
    if (!runId || !current() || (!isClosing() && !worker.stopRequested)) return;
    try {
      return await refreshWorker(p, worker, {
        stop: { ...options, force: isClosing() || worker.stopForce === true },
        guard: () => check(current(), 'PROJECT_WORKER_MISMATCH'),
      });
    } catch (error) {
      if (current()) worker.statusError = code(error);
      // A failed stop is not a failed launch; a newer force request may already have settled it.
      if (worker.status?.runId === runId) return worker.status;
    }
  }

  async function requestWorkerStops(p, targets, force, { all = false, ...options } = {}) {
    // Split delivery at publication of the run ID, before either side awaits persistence.
    // A pending start owns its late receipt; lastRun may still be its predecessor.
    const version = ++stopVersionSeq, known = [];
    const decisions = new Map();
    for (const worker of targets) {
      decisions.set(worker.workerId, worker.start.decision);
      workerStopVersion.set(worker, version);
      if (worker.start.runId) known.push([worker, worker.start.runId]);
    }
    const applyStop = meta => {
      const rows = all ? workersOf(meta) : workersOf(meta).filter(w => decisions.has(w.workerId)
        && decisions.get(w.workerId) === w.start.decision);
      for (const w of rows) {
        w.stopRequested = true;
        w.stopForce = w.stopForce === true || force === true;
        if (meta === p.meta && all && (workerStopVersion.get(w) ?? 0) < version) workerStopVersion.set(w, version);
      }
    };
    try {
      await save(p, applyStop);
    } catch (error) {
      applyStop(p.meta);
      p.persistenceFailed = true;
      for (const worker of all ? workersOf(p.meta) : targets) worker.statusError = code(error);
    }
    for (const [worker, runId] of known) await deliverWorkerStop(p, worker, runId, version, options);
  }

  async function stopWorkersInternal(projectId, force = false) {
    const p = projects.get(projectId);
    if (!p || isClosing() || p.persistenceFailed) return { requested: true, cleanupPending: false };
    await requestWorkerStops(p, workersOf(p.meta), force, { all: true });
    const state = view(p), workers = state.workers;
    return {
      requested: workers.every(worker => worker.stopRequested === true),
      cleanupPending: Boolean(state.persistenceFailed || state.coreUnsettled
        || workers.some(worker => worker.statusError || ['pending', 'unknown'].includes(worker.start.state) || worker.lastRun && (!worker.status || jobUnsettled(worker.status)))),
    };
  }

  async function isAnyWorkerBusy(p) {
    if (p.coreBusy || hasRecord(p.records, coreUnsettled)) return true;
    for (const w of workersOf(p.meta)) {
      if (['pending', 'unknown'].includes(w.start?.state)) return true;
      if (w.lastRun) {
        let st = w.status;
        if (!st || jobUnsettled(st) || w.start?.state === 'started') {
          try {
            const history = workerRunsStartedHere.get(w) !== w.lastRun;
            st = await refreshWorker(p, w, { history });
          } catch {
            return true;
          }
        }
        if (!st || jobUnsettled(st)) return true;
      }
      if (!['idle', 'settled'].includes(w.start?.state)) return true;
    }
    return false;
  }

  return Object.freeze({
    get, workerRunsStartedHere,
    workerStopVersion,
    waitingForPublication,
    control, withCoreControlGate, priorPublication, requestWorkerStops,
    jobStatus,
    refreshWorker,
    historicalRunRefs,
    prepareWorkerAdmission,
    verificationReads,
    readWorkerDiagnostic,
    recheck,
    reconcileCleanupOnlyRuns,
    reconcileRuns,
    status,
    captureWorkerStopScope,
    observeWorkerStopScope,
    deliverWorkerStop,
    stopWorkersInternal,
    isAnyWorkerBusy,
  });
}
