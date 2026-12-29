import { createHash } from 'node:crypto';
import { resetManagedDashboardSlot, supportsManagedDashboardReads } from '../runtime/research-runtime.mjs';
import {
  observeProjectLifecycle,
  observeProjectSnapshot,
  createWorkspaceMonitorSelection,
  createWorkspaceDashboardSelection,
} from '../dashboard-monitor-selection.mjs';
import { createWorkspaceDashboard } from '../dashboard-monitor-transport.mjs';
import { terminalWriteState } from '../terminal-dashboard-read.mjs';
import { createWorkspaceSnapshotArchive } from '../workspace-snapshot-archive.mjs';
import { createSnapshotPublisher, withPublishedWorkspaceDashboard } from '../workspace-snapshot-publication.mjs';
import {
  CORE_MUTATIONS,
  DASHBOARD_MAIN_IDENTITY,
  SHA256,
  failure,
  check,
  json,
  workersOf,
  isHiddenFromPrimaryDashboard,
  setupTaskSettled,
  coreUnsettled,
} from './primitives.mjs';

export function createDashboardPublication({
  isArchived,
  store, workspaceCoreWrites, getGoalDashboard, isClosing, projects, dashboardProjectReliable, damaged,
  getFollowState, dashboardFollowPermits, getFollowStamp, makeDashboardViewReader, readForPublication,
  isDisposed, forgetSurfaceReaders, createCore, getWorkerObservation, verifyPublicationOwner, getGoalActions,
  getFollowArchiveStamp, dashboardViewAdmissions, hasPendingOperatorWork, isReportsShutdownIdle,
  ensureProjectDetails, freshProjects, track, setFollow, invalidateDashboardProjectAvailability, bounded,
  researchShutdownIdle, projectDashboardWriteState, projectWorkerMonitor, projectDashboardHistorySeal,
  prepareProjectHistory, subscribeProjectDashboardTerminal, subscribeProjectWorkerSettlement,
}) {
  let drainingPublication = false;

  let monitorActivation = 0;
  const nextMonitorActivation = () => ++monitorActivation;

  let savedFollowChoice = null, savedFollowReader = null; // nomination is not a live grant or a terminal archive
  const workspaceDashboardGrants = new WeakMap();
  const dashboardHistoryPreparations = new WeakMap();
  const archive = createWorkspaceSnapshotArchive(store);
  let archiveHealthy = true, offTerminal, offWorkerSettlement;

  async function loadArchive() {
    try { await archive.load(); } catch { archiveHealthy = false; } // A damaged publication cannot prevent Research startup.
  }

  function monitorWorker(projectId, worker, forDashboard = false) {
    if (!worker.lastRun) return { state: worker.start.state === 'idle' && !worker.start.runId ? 'idle' : 'unknown' };
    if (!['started', 'settled'].includes(worker.start.state) || worker.start.runId !== worker.lastRun
      || worker.runs.filter(id => id === worker.lastRun).length !== 1) return { state: 'unknown' };
    try {
      const { state, terminal, snapshotUnconfirmed, gracefulRound } = projectWorkerMonitor(projectId, worker.workerId, worker.lastRun);
      const graceful = forDashboard && gracefulRound === true && worker.stopRequested === true && worker.stopForce === false;
      if (state === 'idle') {
        if (snapshotUnconfirmed === true) return { state, snapshotUnconfirmed: true };
        if ((worker.stopRequested && !graceful) || terminal === undefined) return { state };
        if (terminal?.runId !== worker.lastRun) return { state, snapshotUnconfirmed: true };
        return { state };
      }
      if (state !== 'active') return { state: 'unknown' };
      if (worker.stopRequested && !graceful) return { state: 'idle', snapshotUnconfirmed: true };
      if (worker.start.state !== 'started') return { state: 'unknown' };
      return { state, activation: null };
    } catch { return { state: 'unknown' }; }
  }

  function projectIsLive(p) {
    const goals = getGoalDashboard();
    const goalState = goals?.peekState(p.meta.projectId)?.state;
    if (goalState === 'active') return true;
    return workersOf(p.meta).some(w => monitorWorker(p.meta.projectId, w, true).state === 'active');
  }

  function settleSnapshotEndedAt(p, goal, snap) {
    if (snap?.lifecycle !== 'snapshot' || goal?.state === 'completed') return snap;
    try {
      const writes = terminalWriteState(workspaceCoreWrites.get(p) ?? null, projectDashboardWriteState(p.meta.projectId));
      if (!writes.pending && writes.endedAt > snap.endedAt) return { ...snap, endedAt: writes.endedAt };
    } catch { /* absent write observer leaves original endedAt */ }
    return snap;
  }

  function observeWorkspaceProjects(forDashboard = false) {
    const goals = getGoalDashboard();
    if (isClosing()) return [{ lifecycle: 'unknown' }];
    const rows = [...projects].flatMap(([projectId, p]) => {
      // Superseded historical generations and uncommitted staging workspaces
      // never hijack or poison top-level active workspace selection.
      if (isArchived(projectId) || forDashboard && isHiddenFromPrimaryDashboard(p.meta)) return [];
      const reliable = dashboardProjectReliable(p);
      const goal = reliable ? goals.monitorLifecycle(projectId) : null;
      const workers = reliable ? workersOf(p.meta).map(worker => monitorWorker(projectId, worker, forDashboard)) : [];
      const lifecycle = observeProjectLifecycle({ reliable, goal, workers });
      return [{ project: p, projectId, ...lifecycle,
        snapshot: lifecycle.lifecycle === 'active' || lifecycle.lifecycle === 'unknown' ? undefined : settleSnapshotEndedAt(p, goal, observeProjectSnapshot(goal, workers)) }];
    });
    if (!forDashboard && damaged.size) rows.push({ lifecycle: 'unknown' });
    return rows;
  }

  function grantWorkspaceDashboard(p, goalOrder = null) {
    // A fresh creator setup/Goal or a current creator opt-in can issue a reader.
    // Across boots a genuine new worker admission may reuse that exact scoped opt-in only.
    try {
      const policy = getFollowState(p);
      if (!dashboardProjectReliable(p) || !dashboardFollowPermits(p, policy)) return;
      const followStamp = policy === 'enabled' ? getFollowStamp(p) : null;
      const { meta } = p, { creator, main, projectId } = meta;
      const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath;
      if (typeof creatorId !== 'string' || !creatorId || typeof creatorPath !== 'string' || !creatorPath) return;
      const identity = DASHBOARD_MAIN_IDENTITY.map(k => main[k]);
      const sameIdentity = () => projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId
        && meta.creator === creator && creator.sessionId === creatorId && creator.sessionPath === creatorPath && !meta.creatorRejected
        && meta.main === main && DASHBOARD_MAIN_IDENTITY.every((k, i) => main[k] === identity[i]);
      let witnessedAt, revision;
      const grant = Object.freeze({ projectId, read: makeDashboardViewReader(p, 'active', undefined, followStamp),
        readSnapshot: makeDashboardViewReader(p, 'snapshot', (at,rev)=>{ witnessedAt=at; revision=rev; }, followStamp),
        snapshotRevision: at => at === witnessedAt ? revision : null });
      workspaceDashboardGrants.set(p, { grant, sameIdentity, goalOrder, followStamp });
    } catch { /* no display grant on incomplete evidence */ }
  }

  function lookupWorkspaceGrant(p) {
    const goals = getGoalDashboard();
    const record = workspaceDashboardGrants.get(p);
    if (!record) return;
    const policy = getFollowState(p);
    if (isDisposed() || !record.sameIdentity() || !dashboardFollowPermits(p, policy)
      || (policy === 'enabled' ? getFollowStamp(p) !== record.followStamp : record.followStamp !== null)) {
      revokeWorkspaceGrant(p); return;
    }
    if (record.goalOrder !== null) {
      const goal = goals.monitorLifecycle(record.grant.projectId);
      // A blocked Main no longer has an activation, but its Workers can still
      // be running. Keep their existing creator opt-in, never mint a new grant.
      if (!(goal?.state === 'active' && goal.activation?.order === record.goalOrder
        || ['completed', 'stopped', 'paused'].includes(goal?.state) && goal.terminal?.order === record.goalOrder
        || policy === 'enabled' && goals.peekState(record.grant.projectId)?.state === 'blocked' && projectIsLive(p))) return;
    }
    return record.grant;
  }

  function revokeWorkspaceGrant(p) {
    workspaceDashboardGrants.delete(p);
    forgetSurfaceReaders(p.meta.projectId);
  }

  function nominateFollow(p) {
    const stamp = getFollowStamp(p);
    if (savedFollowChoice?.project !== p || savedFollowChoice.stamp !== stamp) {
      savedFollowChoice = { project: p, stamp };
      savedFollowReader = null;
    }
  }

  function followPolicyChanged(p, enabled) {
    const goals = getGoalDashboard();
    dashboardHistoryPreparations.delete(p);
    if (!enabled || isClosing() || getFollowState(p) !== 'enabled') {
      if (savedFollowChoice?.project === p) { savedFollowChoice = null; savedFollowReader = null; }
      revokeWorkspaceGrant(p); return;
    }
    // Explicit creator follow heals any previously fenced dashboard read slot by
    // closing its old handles and allowing the next read to allocate a fresh slot.
    resetManagedDashboardSlot(createCore, p.meta.projectId);
    // Nominate the exact consent even if the worker is still stopping. Do not
    // capture a reading basis or infer quiescence from the follow receipt.
    nominateFollow(p);
    const goal = goals.monitorLifecycle(p.meta.projectId);
    if (goal !== null && !['active', 'completed', 'paused', 'stopped'].includes(goal?.state)) return;
    const goalOrder = goal?.state === 'active' ? (goal.activation?.order ?? null)
      : ['completed', 'stopped', 'paused'].includes(goal?.state) ? (goal.terminal?.order ?? null) : null;
    if ((goal?.state === 'active' || goal?.state === 'completed') && !Number.isSafeInteger(goalOrder)) {
      if (!workersOf(p.meta).some(w => monitorWorker(p.meta.projectId, w, true).state === 'active')) return;
    }
    if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, Number.isSafeInteger(goalOrder) ? goalOrder : null);
    publisher?.notify(p.meta.projectId); // May publish only an independently witnessed current-process terminal.
  }

  function restoreSavedFollowChoice() {
    let choice = null;
    for (const p of projects.values()) {
      if (getFollowState(p) !== 'enabled' || isArchived(p.meta.projectId)) continue;
      const rev = Number.isSafeInteger(p.meta.revision) ? p.meta.revision : 0;
      if (!choice || rev > choice.rev || (rev === choice.rev && p.meta.projectId > choice.project.meta.projectId)) {
        choice = { project: p, stamp: getFollowStamp(p), rev };
      }
    }
    return choice ? { project: choice.project, stamp: choice.stamp } : null;
  }

  function savedFollowScope(p) {
    const goals = getGoalDashboard();
    const { waitingForPublication } = getWorkerObservation();
    const m = p.meta, id = m.projectId, workers = workersOf(m);
    if (p.detailsDeferred || projects.get(id) !== p || !dashboardProjectReliable(p) || !setupTaskSettled(m) || m.taskError
      || p.control || waitingForPublication.has(p)) return null;
    const goal = goals.monitorLifecycle(id);
    if (goal !== null && (goal.snapshotUnconfirmed || !['stopped', 'completed', 'paused'].includes(goal.state))) return null;
    const goalState = goal === null ? null : goals.diagnostic(id);
    if (goal !== null && (goalState?.state !== goal.state || goalState.cleanupPending !== false || goalState.error)) return null;
    const completion = goal !== null ? goals.dashboardCompletionSeal(id) : null;
    if (goal !== null && (typeof completion !== 'string' || !SHA256.test(completion))) return null;
    for (const worker of workers) {
      const state = monitorWorker(id, worker);
      if (state.state !== 'idle' || state.snapshotUnconfirmed) return null;
    }
    const runIds = workers.flatMap(worker => worker.runs);
    if ((!runIds.length && !completion) || new Set(runIds).size !== runIds.length) return null;
    const history = projectDashboardHistorySeal?.(id, runIds);
    if (typeof history !== 'string' || !SHA256.test(history)) return null;
    const mutations = [...p.records.values()].filter(r => r.mutatesCore !== false && CORE_MUTATIONS.has(r.operation));
    if (mutations.some(coreUnsettled)) return null;
    return json([workers.map(w => [w.workerId, w.lastRun, w.runs]), history, completion,
      goalState && [goalState.state, goalState.generation],
      mutations.map(r => [r.operationId, r.revision, r.outcome.state]).sort((a,b) => a[0].localeCompare(b[0]))]);
  }

  function getSaved() {
    const choice = savedFollowChoice, clear = () => { savedFollowReader = null; return null; };
    if (!choice || !choice.stamp || isClosing()) return clear();
    const { project: p, stamp } = choice, { projectId, creator, main } = p.meta;
    try {
      if (isArchived(p.meta.projectId) || getFollowState(p) !== 'enabled' || getFollowStamp(p) !== stamp) return clear();
      const seal = savedFollowScope(p);
      if (seal === null) return clear();
      const writes = terminalWriteState(workspaceCoreWrites.get(p) ?? null, projectDashboardWriteState(projectId));
      if (writes.pending) return clear();
      if (savedFollowReader?.choice === choice && savedFollowReader.seal === seal && savedFollowReader.creator === creator
        && savedFollowReader.main === main && writes.endedAt <= savedFollowReader.asOf) return savedFollowReader;
      const asOf = Math.max(Date.now(), writes.endedAt); // Reading basis for current saved bytes; never a run's end time.
      if (!Number.isSafeInteger(asOf) || asOf < writes.endedAt || asOf > 8640000000000000) return clear();
      savedFollowReader = Object.freeze({ choice, seal, creator, main, projectId, asOf,
        authorize: guard => verifyPublicationOwner(p, guard, 'history'), read: makeDashboardViewReader(p, 'snapshot', undefined, stamp) });
      return savedFollowReader;
    } catch { return clear(); }
  }

  function deferredDashboardNominee(ticket) {
    const { waitingForPublication } = getWorkerObservation();
    if (!archiveHealthy || isClosing() || getGoalActions()) return null;
    const follow = savedFollowChoice, barrier = archive.barrier();
    const p = ticket ? projects.get(ticket.projectId) : follow?.project;
    if (!p || isArchived(p.meta.projectId) || !dashboardProjectReliable(p) || !setupTaskSettled(p.meta) || p.meta.taskError
      || p.control || waitingForPublication.has(p) || workspaceCoreWrites.get(p)?.pending
      || [...p.records.values()].some(r => r.mutatesCore !== false && CORE_MUTATIONS.has(r.operation) && coreUnsettled(r))) return null;
    const policy = getFollowState(p), stamp = getFollowStamp(p);
    if (ticket ? archive.latest() !== ticket || barrier?.state !== 'published' || barrier.endedAt !== ticket.endedAt
      || !dashboardFollowPermits(p, policy)
      : barrier || archive.latest() || !follow?.stamp || policy !== 'enabled' || stamp !== follow.stamp) return null;
    return p;
  }

  function deferredDashboardChoice(ticket) {
    const p = deferredDashboardNominee(ticket);
    if (!p) return null;
    // Do not let unrelated damaged/unknown historical projects block showing the
    // explicitly followed project; yield only to genuinely active live research.
    for (const row of observeWorkspaceProjects(true)) {
      if (row.lifecycle === 'active') return null;
      if (row.project === p) {
        if (row.snapshot?.lifecycle === 'snapshot' && (!ticket || row.snapshot.endedAt !== ticket.endedAt)) return null;
      }
    }
    return p;
  }

  const getHistoricalSaved = () => deferredDashboardChoice() ? getSaved() : null;
  function getHistoricalPublication(ticket) {
    const p = deferredDashboardChoice(ticket);
    return p && savedFollowScope(p) !== null ? ticket : null;
  }

  const workspaceMonitor = createWorkspaceMonitorSelection(observeWorkspaceProjects, () => monitorActivation);
  const liveDashboard = createWorkspaceDashboard({
    workspaceMonitor: createWorkspaceDashboardSelection(() => observeWorkspaceProjects(true), () => monitorActivation, lookupWorkspaceGrant),
    lookupReader: id => lookupWorkspaceGrant(projects.get(id)),
  });

  // Negative witness only: persisted project/run rows alone never create an
  // archive, grant access to Core, or authorize retrospective publication.
  function archiveScope(p) {
    const goals = getGoalDashboard();
    const m = p.meta, owner = m.creator, main = m.main;
    const hasOrigin = Boolean(m.taskId) || Boolean(m.derivedFrom || m.supersedesProjectId);
    check(!p.detailsDeferred && dashboardProjectReliable(p) && setupTaskSettled(m) && owner?.sessionId && owner.sessionPath && hasOrigin, 'PROJECT_DASHBOARD_VIEW_CHANGED');
    const goal = goals.monitorLifecycle(m.projectId);
    const workerSet = workersOf(m).map(w => [w.workerId,w.lastRun,w.runs]);
    const history=projectDashboardHistorySeal?.(m.projectId,workersOf(m).flatMap(w=>w.runs));
    const completion=goal === null ? null : goals.dashboardCompletionSeal(m.projectId);
    check(typeof history === 'string' && SHA256.test(history) && (goal === null || typeof completion === 'string' && SHA256.test(completion)), 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED');
    const mutations = [...p.records.values()].filter(r=>r.mutatesCore !== false && CORE_MUTATIONS.has(r.operation)).map(r=>[r.operationId,r.revision,r.phase,r.outcome?.state]).sort((a,b)=>a[0].localeCompare(b[0]));
    const policy = getFollowState(p);
    check(dashboardFollowPermits(p, policy), 'PROJECT_DASHBOARD_VIEW_DENIED');
    // Byte-identical pre-opt-in scope for 0.36.3 publications; once a project
    // opts in, its new consent epoch prevents resurrection after revocation.
    return createHash('sha256').update(JSON.stringify(['workspace-publication-v1',m.projectId,m.taskId,owner.sessionId,owner.sessionPath,
      DASHBOARD_MAIN_IDENTITY.map(k=>main[k]),workerSet,mutations,history,completion,
      ...(policy === 'enabled' && getFollowArchiveStamp(p) ? ['persistent-follow',getFollowArchiveStamp(p)] : [])])).digest('hex');
  }

  function terminalOf(p) {
    const goals = getGoalDashboard();
    if (!p || !dashboardProjectReliable(p)) return null;
    const id=p.meta.projectId, goal=goals.monitorLifecycle(id), workers=workersOf(p.meta).map(w=>monitorWorker(id,w,true));
    const row=settleSnapshotEndedAt(p, goal, observeProjectSnapshot(goal,workers));
    return row.lifecycle === 'snapshot' ? row : null;
  }

  function capture(id) {
    const { waitingForPublication } = getWorkerObservation();
    if (!archiveHealthy || isDisposed() || !supportsManagedDashboardReads(createCore)) return null;
    const p=projects.get(id);
    if (waitingForPublication.has(p)) return null;
    const terminal=terminalOf(p), grant=terminal && lookupWorkspaceGrant(p);
    if (!grant) return null;
    const {endedAt,source,activation}=terminal, scopeSeal=archiveScope(p);
    const guard=()=>{
      if (isDisposed() || lookupWorkspaceGrant(p)!==grant || archiveScope(p)!==scopeSeal) return false;
      const latest=terminalOf(p);
      if (!latest || latest.endedAt!==endedAt || latest.source!==source || latest.activation.order!==activation.order) return false;
      const writes=terminalWriteState(workspaceCoreWrites.get(p) ?? null,projectDashboardWriteState(id));
      return !writes.pending && writes.endedAt <= endedAt;
    };
    return {endedAt,scopeSeal,guard,authorize:checkFn=>verifyPublicationOwner(p,checkFn),
      getRevision:()=>grant.snapshotRevision(endedAt),read:grant.readSnapshot};
  }

  function publishedAllowed(ticket) {
    if (!archiveHealthy || isDisposed() || archive.latest()!==ticket) return false;
    const p=projects.get(ticket.projectId);
    if (!p || isArchived(ticket.projectId) || archiveScope(p)!==ticket.scopeSeal) return false;
    const writes=terminalWriteState(workspaceCoreWrites.get(p) ?? null,projectDashboardWriteState(ticket.projectId));
    return !writes.pending && writes.endedAt <= ticket.endedAt;
  }

  function publicationSlot(slot) { return dashboardViewAdmissions.get(slot?.creatorAdmission)?.publication === true; }
  function canDrainPublication() {
    const goals = getGoalDashboard();
    try {
      if (!archiveHealthy || !publisher || damaged.size || getGoalActions() || hasPendingOperatorWork()
        || researchShutdownIdle?.() !== true || isReportsShutdownIdle() !== true) return false;
      return [...projects.values()].every(p => {
        if (!dashboardProjectReliable(p) || p.control || p.meta.scheduleId || p.setupPermit || p.nonce
          || [...p.jobs].some(job => job !== p.corePump) || [...p.coreWaiting].some(slot => !publicationSlot(slot))
          || (p.coreDraining || p.coreBusy) && !publicationSlot(p.coreSlot)) return false;
        const goal = goals.monitorLifecycle(p.meta.projectId);
        return (goal === null || ['paused', 'stopped', 'completed'].includes(goal.state) && !goal.snapshotUnconfirmed)
          && workersOf(p.meta).every(worker => {
            const state = monitorWorker(p.meta.projectId, worker);
            return state.state === 'idle' && !state.snapshotUnconfirmed;
          });
      });
    } catch { return false; }
  }

  const authorizePublished = (ticket, guard) => verifyPublicationOwner(projects.get(ticket.projectId), guard, 'history');
  const publisher = createSnapshotPublisher({
    archive,
    capture: id => {
      const candidate = capture(id);
      if (!candidate) return null;
      return {
        ...candidate,
        guard: () => (!isClosing() || drainingPublication && !isDisposed() && canDrainPublication()) && candidate.guard(),
        read(selection, guard, endedAt) {
          return readForPublication(candidate.read, selection, guard, endedAt);
        },
      };
    },
  });

  const publishedDashboard = withPublishedWorkspaceDashboard({
    live: liveDashboard,
    archive,
    allowed: publishedAllowed,
    authorize: authorizePublished,
    epoch: () => monitorActivation,
    getSaved,
    getHistoricalSaved,
    getHistoricalPublication,
    readFact(projectId, selection, guard, archiveRevision) {
      const p = projects.get(projectId);
      if (!p || !dashboardFollowPermits(p)) throw failure('PROJECT_DASHBOARD_VIEW_DENIED');
      const stamp = getFollowState(p) === 'enabled' ? getFollowStamp(p) : null;
      return makeDashboardViewReader(p, 'archive', undefined, stamp, archiveRevision)(selection, guard);
    },
    liveOwnerCheck(cur) {
      if (cur?.state !== 'active' && cur?.state !== 'snapshot') return null;
      const p = projects.get(cur.projectId), record = workspaceDashboardGrants.get(p);
      return record?.followStamp ? guard => verifyPublicationOwner(p, guard, cur.state === 'active' ? 'live' : 'history') : null;
    },
  });

  const DASHBOARD_PREPARE_RETRY_MS = 15000;
  async function prepareDashboardCurrent(guard) {
    const goals = getGoalDashboard();
    const { historicalRunRefs } = getWorkerObservation();
    if (guard() !== true) return;
    const ticket = archive.latest(), p = deferredDashboardChoice(ticket);
    if (!p || savedFollowScope(p) !== null) return;
    const { projectId } = p.meta, expected = historicalRunRefs(p), stamp = getFollowStamp(p), revision = p.meta.revision;
    const key = json([revision, stamp, expected]), epoch = monitorActivation;
    const exact = () => {
      check(guard() === true && monitorActivation === epoch && p.meta.revision === revision && getFollowStamp(p) === stamp
        && deferredDashboardNominee(ticket) === p && json(historicalRunRefs(p)) === json(expected), 'PROJECT_DASHBOARD_VIEW_CHANGED');
      return true;
    };
    let entry = dashboardHistoryPreparations.get(p);
    if (entry?.key === key && (!entry.failedAt || Date.now() - entry.failedAt < DASHBOARD_PREPARE_RETRY_MS)) { await entry.job; return; }
    await verifyPublicationOwner(p, exact, 'history'); exact();
    entry = dashboardHistoryPreparations.get(p);
    if (entry?.key === key && (!entry.failedAt || Date.now() - entry.failedAt < DASHBOARD_PREPARE_RETRY_MS)) { await entry.job; return; }
    if (entry?.pending) return; // A changed scope never joins or replaces an in-flight preparation.
    entry = { key, pending: true, failedAt: 0, job: null };
    dashboardHistoryPreparations.set(p, entry);
    entry.job = Promise.resolve().then(async () => {
      exact();
      await ensureProjectDetails(p);
      exact();
      await goals.prepareProject(projectId); // Local scoped load only; never runs alarm recovery.
      exact();
      await prepareProjectHistory(projectId, expected, exact, { fresh: freshProjects.has(p) });
      exact();
    }).catch(() => {
      if (dashboardHistoryPreparations.get(p) === entry) {
        // Immediate retry if caller closed/aborted; short cooldown on real failure so
        // rapid polls don't hammer disk while transient or pre-reconcile failures still self-heal.
        if (guard() !== true) dashboardHistoryPreparations.delete(p);
        else entry.failedAt = Date.now();
      }
    }).finally(() => { entry.pending = false; });
    await entry.job;
  }

  async function currentAfterPreparation(guard) {
    try { await prepareDashboardCurrent(guard); }
    catch { return { state: 'unavailable' }; }
    return publishedDashboard.current(guard);
  }

  function activateAfterLoad() {
    const goals = getGoalDashboard();
    if (archiveHealthy && typeof subscribeProjectDashboardTerminal === 'function') {
      offTerminal = subscribeProjectDashboardTerminal(publisher.notify);
    }
    if (archiveHealthy && typeof subscribeProjectWorkerSettlement === 'function') {
      offWorkerSettlement = subscribeProjectWorkerSettlement(id => goals.refreshDashboardTerminal(id));
    }
    savedFollowChoice = restoreSavedFollowChoice(); // No live grant or Core read on restore.
  }

  function syncDashboard(p, order) {
    if (getFollowState(p) === 'enabled') nominateFollow(p);
    resetManagedDashboardSlot(createCore, p.meta.projectId);
    invalidateDashboardProjectAvailability(p.meta.projectId);
    if (!lookupWorkspaceGrant(p)) grantWorkspaceDashboard(p, order);
  }

  function activationOrder(p, result) {
    const goals = getGoalDashboard();
    const activation = goals.monitorLifecycle(result.projectId)?.activation?.order;
    const current = goals.diagnostic(result.projectId);
    return p && Number.isSafeInteger(activation) && activation > 0 && current?.generation === result.generation
      && ['sessionId', 'agentId', 'cwd', 'kind'].every(k => p.meta.main?.[k] === result.main?.[k])
      ? activation : null;
  }

  async function syncGoalActiveDashboard(p, result, ctx, action) {
    try {
      const activation = activationOrder(p, result);
      if (!activation || ctx.document != null || ctx.principal?.kind === 'app' || ctx.sessionPath === p.meta.main?.sessionPath) return;
      if (getFollowState(p) === 'absent' && !(action === 'resume' && result.sendInFlight)) {
        try { await track(p, setFollow(p, true, ctx)); } catch { /* The live grant still needs current authorization. */ }
      }
      if (activationOrder(p, result) === activation) syncDashboard(p, activation);
    } catch { /* A display failure does not change the committed Goal. */ }
  }

  function syncMainGoalCompleteDashboard(p, result) {
    try {
      if (!dashboardFollowPermits(p)) return;
      const order = getGoalDashboard().monitorLifecycle(result.projectId)?.terminal?.order;
      syncDashboard(p, Number.isSafeInteger(order) ? order : null);
      publisher.notify(p.meta.projectId);
    } catch { /* The Goal has already completed. */ }
  }

  async function drainPublication() {
    if (canDrainPublication()) {
      drainingPublication = true;
      // Do not rely on a settlement observer's deferred callback running
      // before shutdown. notify performs the original capture checks now.
      for (const p of projects.values()) publisher.notify(p.meta.projectId);
      if (publisher.pending) await bounded(publisher.drain());
    }
  }

  function endDrainPublication() {
    drainingPublication = false;
  }

  function closePublisher() {
    publisher?.close();
  }

  function unsubscribeDashboardEvents() {
    offTerminal?.();
    offWorkerSettlement?.();
  }
  return {
    loadArchive, activateAfterLoad, nextMonitorActivation, followPolicyChanged, projectIsLive,
    grantWorkspaceDashboard, revokeWorkspaceGrant, lookupWorkspaceGrant, publisher, currentAfterPreparation,
    workspaceMonitor, syncGoalActiveDashboard, syncMainGoalCompleteDashboard,
    drainPublication, endDrainPublication, closePublisher, unsubscribeDashboardEvents,
    isDrainingPublication: () => drainingPublication,
    publicationPending: () => !archive.latest() && archive.barrier()?.state === 'pending',
    savedProjectId: () => savedFollowChoice?.project?.meta?.projectId ?? null,
    readPublished: publishedDashboard.read,
  };
}
