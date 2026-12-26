// The pool index owns capacity. A lease and its receipt identify one launch,
// even when the Host reply arrives after the caller's deadline.
import { createHash, randomUUID } from 'node:crypto';
import { balance, POOL_ROOT, launchConfig, memberState, publicResearcher } from '../private-pool.mjs';
import { runSettlementState, workerStopDelivery } from '../worker-stop-reconciliation.mjs';
import { workerDisplayTitle } from '../worker-selection.mjs';
import { extractSnippet } from '../session-naming.mjs';
import { MAX_TIMER_SECONDS, RESEARCH_WORKER_POLICY_DEFAULTS } from '../worker-policy.mjs';
import { assertObjectiveReceipt } from './private-results.mjs';
import { assertNotSuperseded, check, code, copy, object, workersOf } from './primitives.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const fingerprint = input => hash(JSON.stringify(input));
const leaseKey = (...input) => 'd' + fingerprint(input).slice(0, 20);
const validKey = /^d[0-9a-f]{20}$/;
const requestPath = (pid, key) => `${POOL_ROOT}/requests/${pid}/${key}.json`;
const normalizeTask = task => task.endsWith('\n') ? task : task + '\n';
const validText = str => typeof str === 'string' && str.trim() && str.isWellFormed() && !str.includes('\0');
const canonical = name => name.normalize('NFKC').replaceAll('’', "'").toLowerCase();
const owned = (p, id) => workersOf(p.meta).find(w => w.workerId === id);
const idOf = p => p.meta.projectId;
const sameTarget = (lease, target) => lease && lease.person === target.person && lease.id === target.id
  && lease.version === target.version && ['attempt', 'projectId', 'objectiveId', 'membership']
    .every(key => !Object.hasOwn(target, key) || lease[key] === target[key]);
const forTask = (index, projectId, taskId) => Object.values(index.reservations)
  .filter(l => l.projectId === projectId && l.kind === 'refinement' && l.taskId === taskId);
const timedOut = error => ['PROJECT_CONTROL_TIMEOUT', 'CONTROL_TIMEOUT'].includes(code(error));
const points = (index, lease) => balance(index, lease.root);

export function createPrivateDispatch({ onSettled, onRefinementStopped, onObjectiveReserved, recoverResults, pool, store, workerControl, roster, contexts, research,
  getGoals, ready, track, save, bounded, authorize, coreGate, isClosing }) {
  const launching = new Map();
  function beginLaunch(lease) {
    launching.set(lease.id, { lease, ...Promise.withResolvers() });
  }
  function endLaunch(id) {
    launching.get(id)?.resolve();
    launching.delete(id);
  }
  function deliverObjective(pid, runId, text, options) {
    // Membership is visible just before the run's inbox exists. Join the
    // original startup, never look up another assignment by researcher name.
    const startup = [...launching.values()].find(({ lease }) => lease.attempt === runId && lease.projectId === pid);
    const deliver = () => research.deliverObjective(pid, runId, text, options);
    return startup ? bounded(startup.promise.then(deliver)) : deliver();
  }
  const settlementWaiters = new Set();
  const transfers = new Set();

  function notifySettlement(receipt) {
    for (const waiter of settlementWaiters) {
      try { waiter(receipt); } catch { /* A waiter is observational only. */ }
    }
  }

  function scope(p) {
    const { sessionId, sessionPath, agentId, cwd, kind } = p.meta.main;
    const { goalId, generation, state } = getGoals().peekState(idOf(p));
    return { projectId: idOf(p), sessionId, sessionPath, agentId, cwd, kind, goalId, generation, state };
  }
  function guardFor(p, ctx, before, ticket, { allowRebinding = false } = {}) {
    const guard = () => {
      ready(p); assertNotSuperseded(p);
      if (ticket) getGoals().assertAdmission(ticket);
      check(p.meta.main.privatePool
        && (!p.rebindingMain || allowRebinding && !ctx) && !p.recoveringSetup
        && fingerprint(scope(p)) === fingerprint(before), 'POOL_DECISION_STALE');
    };
    async function recheck() {
      guard();
      await authorize(p, ctx, true, guard, { readOnly: true, confirmLifecycle: true });
      guard();
    }
    return { guard, recheck };
  }
  async function readRequest(pid, key) {
    try {
      const r = await store.readJson(requestPath(pid, key));
      check(r.projectId === pid && r.key === key && validKey.test(key), 'POOL_LEDGER_INVALID');
      return r;
    } catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
  }
  const saveRequest = (r, replace = true) => store.write(requestPath(r.projectId, r.key), JSON.stringify(r), replace);

  function matchesRun(lease, d) {
    return !!d && d.runId === lease.attempt && d.projectId === lease.projectId && d.workerId === lease.person
      && d.mode === 'project-worker' && (d.assignmentVersion === undefined || d.assignmentVersion === lease.version)
      && (d.objectiveId === undefined || d.objectiveId === lease.objectiveId);
  }
  function observed(lease) {
    try {
      const d = research.projectWorkerDiagnostic(lease.projectId, lease.attempt);
      if (matchesRun(lease, d)) return d;
    } catch { /* An absent run is not settlement evidence. */ }
    return null;
  }

  async function launchRequest(lease) {
    const request = await readRequest(lease.projectId, lease.id);
    check(request?.attempt === lease.attempt && request.person === lease.person && sameTarget(request.snapshot, lease)
      && request.membership === lease.membership && request.snapshot.kind === lease.kind
      && request.objectiveId === lease.objectiveId && (lease.kind !== 'refinement' || request.snapshot.taskId === lease.taskId), 'POOL_LEDGER_INVALID');
    return request;
  }

  function released(receipt) {
    if (receipt.snapshot.kind === 'goal') {
      // A rejected launch can also vacate a Leader role already published to the team.
      try { onSettled?.(receipt); } finally { notifySettlement(receipt); }
    } else if (receipt.snapshot.kind === 'refinement' && receipt.result.state === 'settled' && receipt.result.outcome === 'stopped') {
      // Explicit stops have no worker_exited event. Never wait for the task lock inside the pool transaction.
      const { projectId, person: workerId, attempt: runId, settledAt, snapshot: { taskId } } = receipt;
      onRefinementStopped?.({ projectId, taskId, workerId, runId, state: 'stopped', settledAt });
    }
  }
  async function release(tx, receipt) {
    const { reservations } = tx.index, lease = reservations[receipt.key];
    delete reservations[receipt.key];
    try { await tx.commit(); }
    catch (error) {
      // A later lease may still commit this index. It must not release this one.
      reservations[receipt.key] = lease;
      throw error;
    }
    released(receipt);
  }
  async function finish(tx, lease, state, evidence) {
    const { index } = tx, current = index.reservations[lease.id];
    check(sameTarget(current, lease), 'POOL_DECISION_STALE');
    const request = await launchRequest(lease);
    const { capacity, remaining } = points(index, lease);
    const result = { state, runId: lease.attempt, ...(lease.objectiveId && { objectiveId: lease.objectiveId }),
      capacity, remaining: remaining + current.cost, ...(evidence && { outcome: evidence.state }) };
    // Persist the original receipt first. Reconciliation can safely finish an
    // interrupted release. While the lease exists, it always wins over a file.
    const receipt = { ...request, result, settledAt: Date.now(), version: lease.version };
    if (lease.kind === 'goal') assertObjectiveReceipt(receipt);
    await saveRequest(receipt);
    await release(tx, receipt);
    return result;
  }
  async function reconcileLease(tx, lease) {
    if (launching.has(lease.id)) return;
    if (lease.state === 'reserved') return finish(tx, lease, 'not-started');
    let current = observed(lease);
    if (!current) {
      const prior = await bounded(research.readProjectWorkerDiagnostic(lease.projectId, lease.attempt)).catch(() => null);
      if (matchesRun(lease, prior)) current = prior;
    }
    if (!current && lease.state === 'dispatching') {
      const receipt = await launchRequest(lease);
      if (receipt.result?.state === 'not-started' && receipt.settledAt && receipt.version === lease.version
        && receipt.result.runId === lease.attempt) {
        if (lease.kind === 'goal') assertObjectiveReceipt(receipt);
        return release(tx, receipt);
      }
    }
    if (!current && lease.state === 'unknown' && !lease.resumed) {
      // If initial start failed before creating any run journal on disk, release the orphaned unknown lease.
      const exists = await store.fileIdentity(`research/runs/${lease.attempt}/run.json`)
        .then(id => id !== null, err => err?.code === 'ENOENT' ? false : true);
      if (!exists) return finish(tx, lease, 'not-started');
    }
    if (runSettlementState(current) !== 'settled') return;
    if (current.objectiveRecoveryPending && !lease.stopping) {
      // Goal.stop targets the published worker, not necessarily the pool flag.
      const project = await store.readJson(`research/projects/${lease.projectId}/project.json`);
      const worker = project.researchers?.find(w => w.workerId === lease.person);
      if (!worker?.stopRequested || worker.start?.decision !== lease.id || worker.lastRun !== lease.attempt) return;
    }
    return finish(tx, lease, 'settled', current);
  }
  const reconciling = new Map();
  async function reconcile(projectId, runIds) {
    const pending = pool.transaction(async tx => {
      let settled = true;
      for (const lease of Object.values(tx.index.reservations)) {
        if (lease.projectId !== projectId || runIds && !runIds.has(lease.attempt)) continue;
        try {
          await reconcileLease(tx, lease);
          if (tx.index.reservations[lease.id]) settled = false;
        } catch { settled = false; } // Other leases can still release capacity.
      }
      return settled;
    });
    reconciling.set(projectId, pending);
    try { return await pending; }
    finally { if (reconciling.get(projectId) === pending) reconciling.delete(projectId); }
  }

  // Receiving or answering a message does not turn autonomous research back on.
  function memberStatus(p, row, objectives, dashboard) {
    const { romanName, description, cost, active, accepting } = row;
    const visible = active?.kind === 'goal';
    const current = visible ? observed(active) : null;
    const stop = visible && workerStopDelivery(owned(p, row.profileId), active, current);
    const pending = current?.state === 'failed' && current.recoveryUnsettled && current.cleanupPending === false && !current.finalizing;
    const status = !active ? accepting ? 'available' : 'suspended' : !visible ? 'unavailable'
      : pending ? 'unconfirmed'
        : stop ? current?.state === 'stopped' ? 'cleanup' : 'stopping'
          : current?.objectiveRecoveryPending && recoveryWorker(p, active) ? 'unconfirmed'
            : current?.standby && current.state === 'running' ? 'standby'
              : current?.verifying ? 'verifying' : launchPhase(active, current);
    const objective = visible && objectives.find(o => o.objectiveId === active.objectiveId && o.members.includes(romanName));
    const member = { romanName, description, cost: active?.cost ?? cost, status,
      ...(dashboard && { displayName: row.displayName ?? romanName }), ...(row.revoked && { revoked: true }),
      ...(!accepting && { accepting: false }),
      ...(visible && { version: active.version, reserved: active.cost, ...(stop && { stop }),
        ...(current?.queuedMessages && { queuedMessages: current.queuedMessages }),
        ...((objective || !stop) && { objectiveId: active.objectiveId, assignment: objective?.title ?? active.title,
          leader: objective?.leader === romanName }) }) };
    // Main's wake-up decision concerns work in flight, not the displayed mode.
    const idle = status === 'standby' && current.phase === 'standby' && !current.queuedMessages && !current.verifying;
    return { member, inFlight: !!member.reserved && !idle };
  }

  async function liveTeam(pid, index, objectives, dashboard = false, p = workerControl.get(pid), scheduling = false) {
    if (!index.grants[pid]) return { revision: 0, authorized: false, researchers: null, inFlight: false };
    const { grant, rows, capacity, remaining } = await pool.team(index, pid);
    // A revoked member is no longer assignable but can still hold points.
    for (const active of Object.values(index.reservations)) {
      if (active.projectId === pid && active.kind === 'goal' && !rows.some(r => r.profileId === active.person)) {
        rows.push({ active, profileId: active.person, romanName: active.romanName, accepting: false, revoked: true });
      }
    }
    const states = rows.map(row => memberStatus(p, row, objectives, dashboard));
    const inFlight = states.some(s => s.inFlight) || [...transfers].some(lease => lease.projectId === pid);
    const researchers = states.map(({ member, inFlight }) => scheduling ? { ...member, inFlight } : member);
    return { revision: grant.revision, capacity, remaining, researchers, inFlight };
  }
  async function teamStatus(p, summaries, scheduling = false) {
    const pid = idOf(p);
    return pool.transaction(async ({ index }) => {
      const objectives = summaries ? await summaries(pid, index) : [];
      return { ...roster.publicProject(p), ...await liveTeam(pid, index, objectives, false, p, scheduling) };
    });
  }

  async function status(p, ctx, summaries, { includeHistory = true } = {}) {
    const actor = await authorize(p, ctx, false, undefined, { readOnly: true });
    if (actor === 'main') await getGoals().prepareProject(idOf(p));
    await reconcile(idOf(p));
    const before = scope(p);
    const result = await teamStatus(p, summaries);
    if (actor === 'main' && includeHistory) {
      await recoverResults(idOf(p));
      // Roster updates are superseded by the current table, not additional reports.
      const outstanding = (await getGoals().outstanding(idOf(p)))
        .filter(e => e.kind !== 'objective_message' || e.objectiveId);
      // Delivery IDs may be derived from a lease (e.g. a Leader vacancy).
      if (outstanding.length) result.outstanding = outstanding.map(({ eventId, ...entry }) => entry);
      if (p.unconfirmedResults || before.state === 'invalid') result.unconfirmedResults = 'Some earlier results could not be confirmed.';
    }
    check(p.meta.main?.privatePool && fingerprint(scope(p)) === fingerprint(before), 'POOL_DECISION_STALE');
    await authorize(p, ctx, actor === 'main', undefined, { readOnly: true });
    return result;
  }

  function reservation(p, index, row, key, task, title, scope, request) {
    const projectId = idOf(p), person = row.profileId;
    const lease = { id: key, ...scope, projectId, root: index.grants[projectId].root, person,
      romanName: row.romanName, cost: row.cost, version: (owned(p, person)?.assignment?.version ?? 0) + 1,
      membership: row.member.membership, attempt: 'run-' + randomUUID(), profileRevision: row.revision,
      taskSha: hash(task), sha256: hash(normalizeTask(task)), title, state: 'reserved' };
    index.reservations[key] = lease;
    return { lease, row, request: { ...request, projectId, key, person, membership: lease.membership, at: Date.now(),
      assignment: task, attempt: lease.attempt, snapshot: copy(lease), profile: index.people[person].sha256,
      result: { state: 'unconfirmed' } } };
  }

  async function reserve(tx, claims, authority) {
    await authority.recheck();
    for (const { request } of claims) await saveRequest(request, false);
    await tx.commit(authority);
    // Protect the whole batch before releasing the pool lock. Publishing team
    // membership also uses the pool and can race a status/recovery query.
    for (const { lease } of claims) beginLaunch(lease);
  }

  async function claimRefinement(p, key, authority) {
    const { task, input, sessionId, assignment } = authority.refinement;
    const projectId = idOf(p), params = fingerprint(Object.keys(input).sort().map(k => [k, input[k]]));
    return pool.transaction(async tx => {
      const { index } = tx;
      authority.guard();
      const grant = index.grants[projectId];
      check(grant, 'POOL_ROSTER_REQUIRED');
      const member = grant.members.find(m => index.people[m.id].romanName === input.researcher);
      check(member, 'POOL_NAME_UNAVAILABLE');
      const prior = await readRequest(projectId, key);
      if (prior) {
        check(prior.params === params, 'POOL_DECISION_CONFLICT');
        check(prior.person === member.id && prior.actor === sessionId && prior.membership === member.membership, 'POOL_DECISION_STALE');
        await authority.recheck();
        const lease = index.reservations[key];
        return { result: lease ? launchState(p, index, lease) : prior.result, replayed: true };
      }
      const row = memberState(index, projectId, member);
      check(row.accepting && !row.active, 'POOL_UNAVAILABLE');
      Object.assign(row, await tx.load(member.id, await tx.models()));
      const request = { projectId, key, op: 'refinement', params, actor: sessionId, person: member.id, membership: member.membership };
      const { remaining, capacity } = balance(index, grant.root);
      const freeWorkers = task.budget.maxWorkers - forTask(index, projectId, task.taskId).length;
      if (remaining < row.cost || freeWorkers <= 0) {
        const result = { state: 'refused', code: freeWorkers <= 0 ? 'REFINEMENT_WORKER_BUDGET_BUSY' : 'POOL_INSUFFICIENT_CAPACITY',
          cost: row.cost, remaining, capacity, freeWorkers };
        await authority.recheck();
        await saveRequest({ ...request, result }, false);
        return { result };
      }
      const claim = reservation(p, index, row, key, assignment, extractSnippet(assignment, 36),
        { kind: 'refinement', taskId: task.taskId, branchId: task.branchId }, request);
      await reserve(tx, [claim], authority);
      return claim;
    });
  }

  function launchPhase(lease, current) {
    if (current?.state === 'running') return current.firstRequest === false ? 'accepted' : 'started';
    if (current) return current.state === 'queued' ? 'accepted' : 'cleanup';
    return launching.has(lease.id) && lease.state !== 'unknown' ? 'accepted' : 'unconfirmed';
  }

  function launchState(p, index, lease) {
    const current = observed(lease);
    const state = workerStopDelivery(owned(p, lease.person), lease, current) ? 'stop-requested' : launchPhase(lease, current);
    return { state, runId: lease.attempt, assignment: lease.title, version: lease.version,
      ...(lease.objectiveId && { objectiveId: lease.objectiveId }), ...points(index, lease) };
  }

  function assignment(lease, task, displayTitle) {
    return { state: 'assigned', decision: lease.id, version: lease.version, sha256: lease.sha256,
      taskFile: `context/projects/${lease.projectId}/workers/${lease.person}/TASK.md`, taskPreview: extractSnippet(task, 36),
      ...(displayTitle && { displayTitle: workerDisplayTitle(displayTitle) }) };
  }

  async function writeAssignment(lease, args, assertAdmission) {
    const { projectId, person: workerId, sha256 } = lease;
    const next = assignment(lease, args.task, args.displayTitle);
    const receipt = await contexts.assignWorkerTask({ projectId, workerId, task: args.task }, { assertAdmission });
    check(receipt?.state === 'ready' && receipt.projectId === projectId && receipt.workerId === workerId
      && receipt.sha256 === sha256
      && receipt.taskFile === next.taskFile, 'PROJECT_ASSIGNMENT_UNCONFIRMED');
    [lease.taskIdentity, lease.receiptIdentity] = await Promise.all([store.fileIdentity(next.taskFile),
      store.fileIdentity(`context/projects/${projectId}/workers/${workerId}/project-workspace.json`)]);
    return next;
  }

  function publishAssignment(meta, worker, next, at = Date.now()) {
    const { sha256 } = next;
    worker.assignment = next;
    const history = meta.assignmentHistory;
    history.total++;
    history.assignments.push({ sha256, at, lastRun: worker.lastRun, workerId: worker.workerId });
    history.assignments = history.assignments.slice(-128);
    history.omitted = history.total - history.assignments.length;
  }

  function recoveryWorker(p, lease) {
    if (lease.kind !== 'goal' || !lease.objectiveId || lease.state !== 'started' || lease.stopping || launching.has(lease.id)) return;
    const worker = owned(p, lease.person);
    if (worker && !worker.stopRequested && workerControl.workerRunsStartedHere.get(worker) !== lease.attempt) return worker;
  }

  // Project-only. Before Goal readiness, observe the exact interrupted runs so
  // they can pass the ordinary idle check. After resume the first bound Main
  // invocation supplies the fresh session capability; never persist that token.
  async function recoverObjectives(p, ctx, { requireAll = true, allowRebinding = false } = {}) {
    const projectId = idOf(p);
    const leases = await pool.transaction(({ index }) => Object.values(index.reservations)
      .filter(l => l.projectId === projectId && recoveryWorker(p, l)));
    if (!leases.length) return [];
    await getGoals().prepareProject(projectId);
    const before = scope(p);
    if (!before.goalId || ctx && before.state !== 'active') return [];
    const authority = guardFor(p, ctx, before, ctx && getGoals().admit(projectId), { allowRebinding });
    const guard = () => {
      authority.guard(); coreGate(p);
      check(!isClosing() && !p.persistenceFailed && !p.mathematicalFences.size && !p.meta.cleanupPending
        && !p.meta.indeterminate, 'PROJECT_RECOVERY_UNSETTLED');
    };
    guard();
    if (ctx) await authority.recheck();
    const results = [];
    async function recover(previous) {
      const { id, person } = previous;
      const worker = recoveryWorker(p, previous);
      if (!worker || observed(previous)?.objectiveRecoveryPending === false) return;
      const ownership = worker.runOwnership?.[previous.attempt];
      check(worker.lastRun === previous.attempt && worker.runs.at(-1) === previous.attempt
        && worker.start.runId === previous.attempt && worker.start.decision === id && ['started', 'settled'].includes(worker.start.state)
        && ownership?.decision === id && ownership.kind === 'goal' && ownership.version === previous.version
        && worker.assignment.decision === id && worker.assignment.version === previous.version
        && worker.assignment.sha256 === previous.sha256, 'POOL_DECISION_STALE');
      const request = await launchRequest(previous);
      check(request.op === 'objective' && !request.settledAt && request.result?.state === 'unconfirmed'
        && request.goalId === before.goalId && Number.isSafeInteger(request.generation)
        && (request.actor === before.sessionId || p.meta.mainHandoff?.sessionId === before.sessionId
          && p.meta.mainHandoff.goalId === before.goalId)
        && request.generation <= before.generation && hash(request.assignment) === previous.taskSha
        && ['root', 'cost', 'romanName', 'profileRevision', 'sha256', 'taskSha', 'guidance'].every(k => request.snapshot[k] === previous[k]),
      'POOL_DECISION_STALE');
      const resume = await research.recoverObjective(previous, { guard, actor: request.actor, goalId: request.goalId,
        generation: request.generation, main: before });
      if (!resume || !ctx) return;
      check(ctx.sessionPath === before.sessionPath && ctx.callToken, 'PROJECT_MAIN_DENIED');
      const row = await pool.transaction(async ({ load, models, readProfile }) => {
        const profile = await load(person, await models());
        check(launchConfig(profile) === launchConfig(await readProfile(person, request.profile)), 'POOL_PROFILE_CHANGED');
        return profile;
      });
      guard();
      if (launching.has(id)) return;
      const lease = { ...previous, attempt: 'run-' + randomUUID() };
      beginLaunch(lease);
      results.push(await track(p, launch(p, ctx, {}, { previous, request, row, resume, lease }, authority)));
    }
    // Refused replacements retain their leases. Goal readiness checks the old
    // runs independently; a Main write still requires the full recovery.
    let firstError;
    for (const previous of leases) {
      try { await recover(previous); }
      catch (error) {
        if (code(error) === 'PROJECT_MAIN_DENIED') throw error;
        guard();
        firstError ??= error;
      }
    }
    if (firstError && requireAll) throw firstError;
    if (firstError && ctx) await authority.recheck();
    return results;
  }

  async function launch(p, ctx, args, claim, authority) {
    const { lease, row, request, previous, resume } = claim;
    const { id, projectId, person: workerId, attempt } = lease;
    const branch = authority.refinement;
    const ownership = branch ? { kind: lease.kind, decision: id, taskId: lease.taskId, branchId: lease.branchId,
      idempotencyKey: branch.input.idempotencyKey ?? null } : { kind: lease.kind, decision: id, version: lease.version };
    let worker, stopVersion, issued = false, priorStart, marked = false;
    const assertAdmission = () => {
      authority.guard();
      check(!lease.stopping && workerControl.workerStopVersion.get(worker) === stopVersion && !isClosing(), 'POOL_STOP_REQUESTED');
      return true;
    };
    const mark = async (status, state) => {
      check(worker.start.decision === id && (!status || status.runId === attempt), 'PROJECT_WORKER_MISMATCH');
      if (status) worker.status = workerControl.jobStatus(p, worker, status, attempt);
      worker.lastRun = attempt;
      if (!worker.runs.includes(attempt)) worker.runs.push(attempt);
      worker.runOwnership ??= {};
      worker.runOwnership[attempt] = ownership;
      workerControl.workerRunsStartedHere.set(worker, attempt);
      worker.start = { state, runId: attempt, decision: id };
      marked = true;
      await save(p);
      if (worker.stopRequested || isClosing()) {
        await workerControl.deliverWorkerStop(p, worker, attempt, workerControl.workerStopVersion.get(worker));
      }
    };
    try {
      await workerControl.control(p, async () => {
        assertAdmission();
        const existing = owned(p, workerId);
        worker = existing ?? { workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null };
        stopVersion = workerControl.workerStopVersion.get(worker);
        priorStart = copy(worker.start);
        const prior = workerControl.priorPublication(p, worker, ctx, assertAdmission);
        if (prior) await prior;
        await workerControl.withCoreControlGate(p, assertAdmission, async () => {
          coreGate(p);
          await workerControl.prepareWorkerAdmission(p, assertAdmission);
          assertAdmission(); coreGate(p);
        });
        if (resume) {
          check(worker.lastRun === previous.attempt && worker.start.decision === id && !worker.stopRequested, 'POOL_DECISION_STALE');
        } else {
          const prepared = await contexts.prepareProjectWorkspace({ projectId, workerId, role: 'worker' });
          assertAdmission();
          check(prepared?.scope === 'logical-worker' && prepared.workerId === workerId && prepared.projectId === projectId
            && prepared.state === 'ready', 'PROJECT_WORKSPACE_MISMATCH');
        }
        const selected = await research.prepareResearcher({ projectId, profile: row, assertAdmission, refinement: !!branch });
        assertAdmission();
        await pool.transaction(async ({ index, commit, load }) => {
          assertAdmission();
          const current = index.reservations[id];
          const member = index.grants[projectId].members.find(m => m.id === workerId && m.membership === lease.membership);
          check(sameTarget(current, previous ?? lease) && !current.stopping && current.state === (resume ? 'started' : 'reserved')
            && member && memberState(index, projectId, member).accepting
            && launchConfig(await load(workerId)) === launchConfig(row), 'POOL_DECISION_STALE');
          await authority.recheck();
          let next;
          if (resume) {
            check(fingerprint(await launchRequest(current)) === fingerprint(request), 'POOL_LEDGER_INVALID');
            // Retarget only this attempt. Leader duty, version, cost, membership,
            // TASK.md and both original file identity witnesses stay unchanged.
            await saveRequest({ ...request, attempt, actor: p.meta.main.sessionId,
              generation: getGoals().peekState(projectId).generation, snapshot: { ...request.snapshot, attempt } });
            current.attempt = attempt;
            current.resumed = true;
          } else next = await writeAssignment(lease, args, assertAdmission);
          current.state = 'dispatching';
          await commit({ guard: assertAdmission, recheck: authority.recheck });
          const at = Date.now();
          await save(p, meta => {
            if (meta !== p.meta) assertAdmission();
            const entry = meta === p.meta ? worker : (meta.researchers.find(w => w.workerId === workerId) ?? copy(worker));
            if (!meta.researchers.includes(entry)) meta.researchers.push(entry);
            if (!resume) {
              publishAssignment(meta, entry, next, at);
              entry.stopRequested = false; entry.stopForce = false;
            }
            entry.start = { state: 'pending', runId: null, decision: id, ...(branch && { ownership }) };
          });
        });
        assertAdmission();
        if (branch) await branch.activate();
        assertAdmission();
        issued = true;
        const workerInput = { projectId, workerId,
          ...(branch && { workerPolicy: { ...RESEARCH_WORKER_POLICY_DEFAULTS, maxRounds: branch.task.budget.maxRounds } }),
          ...(args.timeoutSeconds && { timeoutSeconds: args.timeoutSeconds }) };
        const status = resume ? await resume(attempt, selected, ctx, assertAdmission) : await research.startWorkerRun(workerInput, ctx, {
          ...(branch && { refinementScope: branch.scope }),
          assertAdmission, assertDispatch: assertAdmission, privateAssignment: { ...lease, romanName: row.romanName,
            actor: request.actor, generation: request.generation, goalId: request.goalId, selection: selected },
          ...(args.displayTitle && { displayTitle: args.displayTitle }),
        });
        await mark(status, 'started');
        if (branch) await branch.attached({ workerId, runId: attempt });
      }, workerId);
      return await pool.transaction(async ({ index, commit }) => {
        const current = index.reservations[id];
        check(sameTarget(current, lease), 'POOL_DECISION_STALE');
        current.state = 'started';
        await commit();
        return launchState(p, index, current);
      });
    } catch (error) {
      // A refused or interrupted replacement is never a not-started receipt
      // for the original assignment. Preserve its reservation for inspection.
      if (resume && !issued) throw error;
      const declined = !resume && (!issued || !error?.runId && research.isWorkerAdmissionRejection?.(error) === true);
      if (worker && worker.start.decision === id) {
        if (declined) {
          const restoreStart = meta => {
            const entry = meta.researchers.find(w => w.workerId === workerId);
            if (entry && entry.start.decision === id) entry.start = copy(priorStart);
          };
          await save(p, restoreStart).catch(() => { restoreStart(p.meta); p.persistenceFailed = true; });
        } else if (!marked && (error?.runId === attempt || observed(lease))) {
          await mark(null, 'unknown').catch(() => {});
        } else if (!marked) {
          const markUnknown = meta => {
            const entry = meta.researchers.find(w => w.workerId === workerId);
            if (entry && entry.start.decision === id) entry.start = { ...entry.start, state: 'unknown' };
          };
          await save(p, markUnknown).catch(() => { markUnknown(p.meta); p.persistenceFailed = true; });
        }
      }
      return await pool.transaction(async tx => {
        const current = tx.index.reservations[id];
        check(sameTarget(current, lease), 'POOL_DECISION_STALE');
        if (declined) {
          const result = await finish(tx, current, 'not-started');
          if (branch && !forTask(tx.index, projectId, lease.taskId).length) await branch.declined();
          return branch ? result : { ...result, code: code(error) };
        }
        current.state = 'unknown';
        await tx.commit();
        const result = launchState(p, tx.index, current);
        return branch ? result : { ...result, code: code(error) };
      });
    } finally {
      endLaunch(id);
      if (observed(lease)?.coordinatorActive === false) await reconcile(projectId);
    }
  }

  function stopDelivered(p, lease) {
    return workerStopDelivery(owned(p, lease.person), lease, observed(lease)) === 'delivered';
  }
  function markStops(p, targets, force) {
    const send = targets.filter(lease => !lease.stopping || force && !lease.force || !stopDelivered(p, lease));
    for (const lease of send) {
      lease.stopping = true;
      lease.force = lease.force === true || force === true;
    }
    return send;
  }

  async function requestStops(p, leases, force) {
    const targets = [];
    for (const lease of leases) {
      const queued = launching.get(lease.id);
      if (queued && queued.lease.attempt === lease.attempt) queued.lease.stopping = true;
      const worker = owned(p, lease.person);
      if (worker?.start?.decision === lease.id && (worker.start.runId === null || worker.start.runId === lease.attempt)
        && !stopDelivered(p, lease)) targets.push(worker);
    }
    if (targets.length) await workerControl.requestWorkerStops(p, targets, force);
  }

  async function operatorStop(p, args, guard) {
    const targets = await pool.transaction(async ({ index, commit, readProfile }) => {
      const named = Object.hasOwn(args, 'researcher');
      const matches = [];
      for (const lease of Object.values(index.reservations)) {
        if (lease.projectId !== idOf(p)) continue;
        if (named) {
          let profile = index.people[lease.person];
          if (profile.revision !== lease.profileRevision) {
            const request = await launchRequest(lease);
            profile = await readProfile(lease.person, request.profile);
            check(profile.revision === lease.profileRevision, 'POOL_LEDGER_INVALID');
          }
          if (profile.romanName !== args.researcher) continue;
        }
        matches.push(lease);
      }
      check(!named || matches.length === 1, 'POOL_NAME_UNAVAILABLE');
      const send = markStops(p, matches, args.force);
      if (send.length) await commit({ guard });
      return send;
    });
    await requestStops(p, targets, args.force === true);
  }

  async function runRefinement(p, ctx, authority) {
    const { input, scope, assignment } = authority.refinement;
    const { taskId, branchId } = scope;
    const projectId = idOf(p), { researcher, timeoutSeconds } = input;
    check(validText(researcher), 'POOL_RESEARCHER_REQUIRED');
    check(validText(assignment) && Buffer.byteLength(assignment) <= 128 * 1024, 'POOL_TASK_REQUIRED');
    check(timeoutSeconds == null || Number.isSafeInteger(timeoutSeconds)
      && timeoutSeconds >= 60 && timeoutSeconds <= MAX_TIMER_SECONDS, 'INVALID_TIMEOUT');
    const key = leaseKey('refinement', projectId, taskId, input.idempotencyKey ?? randomUUID());
    await reconcile(projectId);
    const claim = await claimRefinement(p, key, authority);
    let result = claim.result;
    if (!result) {
      const pending = track(p, launch(p, ctx, { task: assignment, timeoutSeconds }, claim, authority));
      try { result = await bounded(pending); }
      catch (error) {
        if (!timedOut(error)) throw error;
        result = await pool.transaction(async ({ index }) => index.reservations[key]
          ? launchState(p, index, index.reservations[key]) : (await launchRequest(claim.lease)).result);
      }
    }
    const { runId, ...receipt } = result;
    return { projectId, taskId, branchId, researcher, ...receipt, ...(claim.replayed && { replayed: true, idempotentReplay: true }),
      ...(runId && result.state !== 'not-started' && { run: { runId, state: result.state } }), originalGoalUntouched: true };
  }

  function objectiveResult(lease, result) {
    const { romanName: researcher, attempt: runId } = lease;
    return { researcher, state: result.state, runId, ...(result.code && { code: result.code }) };
  }

  function objectiveInput(input) {
    check(object(input), 'PROJECT_INVALID_INPUT');
    const { objectiveId, title, statement, researchers, leader, individualGuidance = {} } = input;
    check(validText(objectiveId) && validText(title) && validText(statement), 'PROJECT_INVALID_INPUT');
    check(Buffer.byteLength(objectiveId) <= 256 && Buffer.byteLength(title) <= 160
      && Buffer.byteLength(statement) <= 128 * 1024, 'PROJECT_INVALID_INPUT');
    check(Array.isArray(researchers) && researchers.length > 0 && researchers.every(validText), 'POOL_RESEARCHER_REQUIRED');
    const names = researchers.map(canonical);
    check(new Set(names).size === names.length && object(individualGuidance), 'POOL_INVALID_INPUT');
    if (leader !== undefined) check(validText(leader), 'POOL_LEADER_INVALID');
    const guidance = new Map();
    for (const [name, note] of Object.entries(individualGuidance)) {
      const key = canonical(name);
      check(names.includes(key) && !guidance.has(key) && validText(note)
        && Buffer.byteLength(note) <= 128 * 1024, 'POOL_GUIDANCE_REQUIRED');
      guidance.set(key, note);
    }
    return { objectiveId, title, statement, names, leader: leader && canonical(leader), guidance };
  }

  async function assignObjective(p, ctx, input, transfer) {
    const { objectiveId, title, statement, names, leader, guidance } = objectiveInput(input);
    const projectId = idOf(p);
    await getGoals().prepareProject(projectId);
    const before = scope(p), authority = guardFor(p, ctx, before, getGoals().admit(projectId));
    check(before.state === 'active' && before.goalId, 'MAIN_CONTROL_WORK_DENIED');
    await reconcile(projectId);
    const { claims, initial, leaderName } = await pool.transaction(async tx => {
      const { index } = tx;
      authority.guard();
      const grant = index.grants[projectId];
      check(grant, 'POOL_ROSTER_REQUIRED');
      const members = new Map(grant.members.map(m => [canonical(index.people[m.id].romanName), m]));
      const rows = names.map(name => {
        const member = members.get(name);
        check(member, 'POOL_NAME_UNAVAILABLE');
        return memberState(index, projectId, member);
      });
      check(rows.every(row => row.accepting && !row.active && ![...transfers].some(lease =>
        lease.projectId === projectId && lease.person === row.profileId && lease !== transfer?.previous)), 'POOL_UNAVAILABLE');
      if (transfer) {
        transfer.guard();
        check(rows[0].member.membership === transfer.previous.membership
          && rows[0].profileId === transfer.previous.person, 'POOL_DECISION_STALE');
      }
      const designated = leader && members.get(leader);
      if (leader && !names.includes(leader)) {
        const active = designated && memberState(index, projectId, designated).active;
        check(active?.kind === 'goal' && active.objectiveId === objectiveId && !active.stopping
          && active.membership === designated.membership, 'POOL_LEADER_INVALID');
      }
      const catalog = await tx.models();
      await Promise.all(rows.map(async row => Object.assign(row, await tx.load(row.profileId, catalog))));
      const total = rows.reduce((sum, row) => sum + row.cost, 0);
      check(balance(index, grant.root).remaining >= total, 'POOL_INSUFFICIENT_CAPACITY');
      const claims = rows.map((row, i) => {
        const note = guidance.get(names[i]);
        return reservation(p, index, row, leaseKey('objective', randomUUID()), statement, title,
          { kind: 'goal', objectiveId, ...(note && { guidance: note }) },
          { op: 'objective', objectiveId, actor: before.sessionId, generation: before.generation, goalId: before.goalId });
      });
      await reserve(tx, claims, authority);
      return { claims, initial: balance(index, grant.root), leaderName: designated && index.people[designated.id].romanName };
    });

    // One tracked continuation owns both team publication and all late starts.
    // A caller timeout observes this work; it never cancels or reissues it.
    let publication;
    const run = async () => {
      let failure;
      try {
        const leases = claims.map(({ lease }) => copy(lease));
        publication = await onObjectiveReserved(projectId, leases, leaderName);
      } catch (error) { failure = code(error); }
      await Promise.all(claims.map(async claim => {
        const { lease } = claim;
        try {
          if (failure) {
            await pool.transaction(tx => finish(tx, lease, 'not-started'));
            claim.result = { state: 'not-started', code: failure };
          } else {
            claim.result = await launch(p, ctx, { task: statement, displayTitle: title }, claim, authority);
          }
        } catch (error) { claim.result = { state: 'unknown', code: code(error) }; }
        finally { if (failure) endLaunch(lease.id); }
      }));
    };
    let timeout;
    try { await bounded(track(p, run())); }
    catch (error) {
      if (!timedOut(error)) throw error;
      timeout = code(error);
    }
    const researchers = claims.map(({ lease, result }) => {
      if (result) return objectiveResult(lease, result);
      const current = observed(lease);
      return objectiveResult(lease, { state: current ? launchPhase(lease, current) : 'unknown', code: timeout });
    });
    const balanceNow = timeout && claims.every(c => !c.result) ? initial
      : await pool.transaction(({ index }) => points(index, claims[0].lease));
    return { objectiveId, researchers, ...balanceNow,
      ...(publication?.mainUnconfirmed && { mainUnconfirmed: true }),
      ...(publication?.unconfirmed && { unconfirmed: publication.unconfirmed }) };
  }

  function validateTargets(leases) {
    check(Array.isArray(leases) && leases.length > 0 && leases.every(lease => object(lease)
      && validKey.test(lease.id) && typeof lease.person === 'string' && Number.isSafeInteger(lease.version))
      && new Set(leases.map(lease => lease.id)).size === leases.length, 'POOL_INVALID_INPUT');
  }

  // Absence from the index alone is not proof that this assignment settled.
  async function objectiveTargets(index, projectId, targets) {
    const rows = [];
    for (const target of targets) {
      const active = index.reservations[target.id];
      const receipt = active ? null : await readRequest(projectId, target.id);
      const lease = active ?? receipt?.snapshot;
      check(sameTarget(lease, target) && lease.projectId === projectId && lease.kind === 'goal' && lease.objectiveId
        && (!rows.length || rows[0].lease.objectiveId === lease.objectiveId), 'POOL_DECISION_STALE');
      if (!active) assertObjectiveReceipt(receipt);
      rows.push({ lease, active });
    }
    return rows;
  }

  async function objectiveProgress(p, leases) {
    return pool.transaction(async ({ index }) => {
      const rows = await objectiveTargets(index, idOf(p), leases);
      const researchers = rows.map(({ lease, active }) => objectiveResult(lease, {
        state: !active ? 'settled' : stopDelivered(p, lease) ? 'cleanup' : 'stop-requested',
      }));
      return { objectiveId: rows[0].lease.objectiveId, researchers, ...points(index, rows[0].lease) };
    });
  }

  async function withdrawObjective(p, ctx, leases, { force = false, transfer } = {}) {
    validateTargets(leases);
    check(typeof force === 'boolean', 'POOL_INVALID_STOP');
    const projectId = idOf(p), authority = guardFor(p, ctx, scope(p));
    const send = await pool.transaction(async ({ index, commit, load, models }) => {
      authority.guard();
      const rows = await objectiveTargets(index, projectId, leases);
      if (transfer) {
        transfer.guard();
        const active = rows[0].active;
        check(active && !active.stopping, 'POOL_DECISION_STALE');
        const member = index.grants[projectId].members.find(m => m.id === active.person && m.membership === active.membership);
        check(member && memberState(index, projectId, member).accepting, 'POOL_UNAVAILABLE');
        const profile = await load(active.person, await models());
        check(profile.cost <= active.cost + points(index, active).remaining, 'POOL_INSUFFICIENT_CAPACITY');
        transfer.guard();
      }
      const send = markStops(p, rows.filter(row => row.active).map(row => row.lease), force);
      if (send.length) await commit(authority);
      else await authority.recheck();
      return send;
    });
    await requestStops(p, send, force);
    await reconcile(projectId);
    return objectiveProgress(p, leases);
  }

  async function transferObjective(p, ctx, previous, target, reload) {
    objectiveInput(target); // Reject bad guidance before giving up the current assignment.
    const projectId = idOf(p), before = scope(p);
    check(before.state === 'active' && before.goalId, 'MAIN_CONTROL_WORK_DENIED');
    const { guard } = guardFor(p, ctx, before, getGoals().admit(projectId));
    const transfer = { previous, guard };
    // The short interval between release and re-admission is still in flight.
    // Reserve no extra points and never let a competing assign reuse the person.
    let withdrawal;
    transfers.add(previous);
    try {
      withdrawal = await withdrawObjective(p, ctx, [previous], { transfer });
      // Bound settlement waiting so an unresponsive Worker never hangs Main or traps transfers forever.
      let settled = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        guard();
        const done = await waitObjectiveSettlement(p, [previous]);
        if (done.state === 'settled') { settled = true; break; }
        if (done.error) return { withdrawal, transfer: 'pending-settlement', code: done.error };
      }
      if (!settled) return { withdrawal, transfer: 'pending-settlement', code: 'TRANSFER_SETTLEMENT_TIMEOUT' };
      guard();
      const fresh = await reload();
      guard();
      const started = await assignObjective(p, ctx, { ...target, title: fresh.title, statement: fresh.statement }, transfer);
      return { withdrawn: previous.objectiveId, ...started };
    } catch (error) {
      if (!withdrawal) throw error;
      return { withdrawal, objectiveId: target.objectiveId, researcher: previous.romanName, transfer: 'unconfirmed', code: code(error) };
    } finally {
      transfers.delete(previous);
    }
  }

  async function waitObjectiveSettlement(p, leases, { timeoutMs = 30000 } = {}) {
    validateTargets(leases);
    const projectId = idOf(p), ids = new Set(leases.map(lease => lease.id));
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer);
        settlementWaiters.delete(waiter);
        resolve(result);
      };
      const inspect = async () => {
        try {
          const result = await objectiveProgress(p, leases);
          if (result.researchers.every(row => row.state === 'settled')) finish({ state: 'settled', ...result });
        } catch (error) { finish({ state: 'unknown', error: code(error) }); }
      };
      const waiter = receipt => {
        if (receipt.projectId === projectId && ids.has(receipt.key)) void inspect();
      };
      const timer = setTimeout(() => finish({ state: 'unknown' }), timeoutMs);
      // Subscribe first so a concurrent release cannot get lost during inspection.
      settlementWaiters.add(waiter);
      void reconcile(projectId).then(inspect, error => finish({ state: 'unknown', error: code(error) }));
    });
  }

  function groupRefinement(index, projectId) {
    const tasks = new Map(), members = index.grants[projectId]?.members ?? [];
    const names = new Map(members.map(({ id }) => [id, index.people[id].romanName]));
    for (const lease of Object.values(index.reservations)) {
      if (lease.projectId !== projectId || lease.kind !== 'refinement') continue;
      check(validText(lease.taskId) && validText(lease.attempt), 'POOL_LEDGER_INVALID');
      if (!tasks.has(lease.taskId)) tasks.set(lease.taskId, { active: [], pending: [], names });
      const { active, pending } = tasks.get(lease.taskId);
      if (lease.state === 'reserved' || lease.state !== 'started' && !observed(lease)) pending.push(lease.person);
      else active.push({ workerId: lease.person, runId: lease.attempt });
    }
    return taskId => tasks.get(taskId) ?? { active: [], pending: [], names };
  }

  async function refinementSnapshot(projectId) {
    // A settlement notification can precede its commit. Join only this project's existing work.
    const pending = reconciling.get(projectId);
    if (pending) await bounded(pending);
    return groupRefinement(await pool.snapshot(), projectId);
  }

  async function refinementActivity(projectId, taskId, includeRoster = false) {
    await reconcile(projectId);
    return pool.transaction(async ({ index }) => {
      const activity = groupRefinement(index, projectId)(taskId);
      if (includeRoster) {
        const { rows, remaining, capacity } = await pool.team(index, projectId);
        activity.roster = { researchers: rows.map(publicResearcher), remaining, capacity };
      }
      return activity;
    });
  }

  async function refinementReceipt(projectId, runId, owner) {
    if (!owner?.decision || owner.kind !== 'refinement') return null;
    await reconcile(projectId);
    const request = await readRequest(projectId, owner.decision);
    const result = request?.result;
    return result?.runId === runId && result.state === 'settled' ? result : null;
  }

  pool.onRevoked?.((pid, leases) => {
    const p = workerControl.get(pid);
    return track(p, requestStops(p, leases, false).then(() => reconcile(pid)));
  });
  return { status, teamStatus, liveTeam, deliverObjective, operatorStop, reconcile, reconcileLease, recoverObjectives, assignObjective, withdrawObjective,
    transferObjective, waitObjectiveSettlement, runRefinement, refinementActivity, refinementSnapshot, refinementReceipt };
}
