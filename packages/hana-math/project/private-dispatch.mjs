// One commitment per decision. Only short, public observation revisions cross
// the tool boundary. Host callToken stays in the live invocation.
import { createHash, randomUUID } from 'node:crypto';
import { readResearchSessionInfo } from '../research-session-info.mjs';
import { balance, POOL_ROOT, launchConfig, memberState } from '../private-pool.mjs';
import { runSettlementState, workerStopDelivery } from '../worker-stop-reconciliation.mjs';
import { workerDisplayTitle } from '../worker-selection.mjs';
import { extractSnippet } from '../session-naming.mjs';
import { MAX_TIMER_SECONDS } from '../worker-policy.mjs';
import { assertNotSuperseded, fields, check, code, copy, SUBGOAL_ID,
  projectWorkerPolicy, workersOf } from './primitives.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const fingerprint = input => hash(JSON.stringify(input));
const observation = (...input) => 'd' + fingerprint(input).slice(0, 20);
const decisionId = /^d[0-9a-f]{20}$/;
const steeringRejections = new Set(['POOL_DECISION_STALE', 'POOL_GUIDANCE_PENDING', 'POOL_STOP_REQUESTED']);
const requestPath = (pid, key) => `${POOL_ROOT}/requests/${pid}/${key}.json`;
const normalizeTask = task => task.endsWith('\n') ? task : task + '\n';
const validText = str => typeof str === 'string' && str.trim() && str.isWellFormed() && !str.includes('\0');
const owned = (p, id) => workersOf(p.meta).find(w => w.workerId === id);
const idOf = p => p.meta.projectId;
const operation = a => a.action === 'steer' ? (a.reassign ? 'reassign' : 'advise') : a.action;
const brief = ({ id, person, version, membership }) => ({ id, person, version, membership });
const sameTarget = (l, target) => l && l.person === target.person && l.id === target.id && l.version === target.version;
const jobTitle = a => workerDisplayTitle(a.displayTitle) ?? extractSnippet(a.task, 36);
const forTask = (index, projectId, taskId) => Object.values(index.reservations)
  .filter(l => l.projectId === projectId && l.kind === 'refinement' && l.taskId === taskId);
const goalsOnly = (index, pid) => Object.values(index.reservations).filter(l => l.projectId === pid && l.kind === 'goal');
const points = (index, lease) => balance(index, lease.root);

function validate(args) {
  const scope = ['action', 'projectId', 'decision'];
  const op = operation(args);
  if (op === 'stop') {
    fields(args, [...scope, 'researcher', 'all', 'force'], ['action']);
    check(!Object.hasOwn(args, 'force') || typeof args.force === 'boolean', 'POOL_INVALID_STOP');
    check(args.all === true && !Object.hasOwn(args, 'researcher')
      || !Object.hasOwn(args, 'all') && validText(args.researcher), 'POOL_INVALID_STOP');
  } else {
    check(['spawn', 'reassign', 'advise'].includes(op), 'PROJECT_TOOL_DENIED');
    const extras = op === 'advise' ? ['guidance'] : ['task', 'subgoalId', 'displayTitle'];
    fields(args, [...scope, 'researcher', ...extras, op === 'spawn' ? 'timeoutSeconds' : 'reassign'], ['action']);
    check(validText(args.researcher), 'POOL_RESEARCHER_REQUIRED');
    check(!Object.hasOwn(args, 'reassign') || typeof args.reassign === 'boolean', 'POOL_INVALID_INPUT');
    check(!Object.hasOwn(args, 'timeoutSeconds') || Number.isSafeInteger(args.timeoutSeconds)
      && args.timeoutSeconds >= 60 && args.timeoutSeconds <= MAX_TIMER_SECONDS, 'INVALID_TIMEOUT');
    check(!Object.hasOwn(args, 'subgoalId') || typeof args.subgoalId === 'string' && SUBGOAL_ID.test(args.subgoalId), 'POOL_INVALID_INPUT');
    check(!Object.hasOwn(args, 'displayTitle') || typeof args.displayTitle === 'string', 'POOL_INVALID_INPUT');
    const body = op === 'advise' ? args.guidance : args.task;
    check(validText(body) && Buffer.byteLength(body) <= 128 * 1024,
      op === 'advise' ? 'POOL_GUIDANCE_REQUIRED' : 'POOL_TASK_REQUIRED');
  }
  check(typeof args.decision === 'string' && decisionId.test(args.decision), 'POOL_DECISION_REQUIRED');
}

function choices(scope, row, stop) {
  const { member, active } = row;
  const identity = [scope, member.id, member.membership, row.romanName];
  const canAssign = scope.state === 'active' && scope.goalId;
  if (!active) return canAssign && row.accepting
    ? { decision: observation('spawn', identity, row.cost, member.step ?? 0) } : {};
  if (active.kind !== 'goal' || active.switching) return {};
  const target = [identity, active.id, active.version];
  return {
    ...(canAssign && !stop && !active.change && { decision: observation('steer', target, member.step ?? 0) }),
    stopDecision: observation('stop', target, active.stopStep ?? 0),
  };
}

function allChoice(scope, index) {
  return observation('all', scope, goalsOnly(index, scope.projectId).map(l => [brief(l), l.stopStep ?? 0]));
}

export function createPrivateDispatch({ onSettled, recoverResults, mainSessions, pool, store, slots, roster, contexts, research, boundMain,
  getGoals, ready, track, save, bounded, authorize, queueCore, coreGate, isClosing }) {
  const launching = new Map();

  function scope(p) {
    const { sessionId, sessionPath, agentId, cwd, kind } = p.meta.main;
    const { goalId, generation, state } = getGoals().peekState(idOf(p));
    return { projectId: idOf(p), sessionId, sessionPath, agentId, cwd, kind, goalId, generation, state };
  }
  function guardFor(p, ctx, before) {
    const guard = () => {
      ready(p); assertNotSuperseded(p);
      check(p.meta.schemaVersion === 2 && p.meta.main.privatePool
        && !p.rebindingMain && !p.recoveringSetup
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
      check(r.projectId === pid && r.key === key && decisionId.test(key), 'POOL_LEDGER_INVALID');
      return r;
    } catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
  }
  const saveRequest = (r, replace = true) => store.write(requestPath(r.projectId, r.key), JSON.stringify(r), replace);

  function observed(lease) {
    try {
      const d = research.projectWorkerDiagnostic(lease.projectId, lease.attempt);
      if (d?.runId === lease.attempt && d?.projectId === lease.projectId && d?.workerId === lease.person
        && d?.mode === 'project-worker') return d;
    } catch { /* An absent run is not settlement evidence. */ }
    return null;
  }

  async function launchRequest(lease) {
    const request = await readRequest(lease.projectId, lease.id);
    check(request?.attempt === lease.attempt && request.person === lease.person, 'POOL_LEDGER_INVALID');
    return request;
  }

  async function finish(tx, lease, state, evidence) {
    const { index, commit } = tx;
    check(sameTarget(index.reservations[lease.id], lease), 'POOL_DECISION_STALE');
    const request = await launchRequest(lease);
    delete index.reservations[lease.id];
    const result = { state, ...(lease.kind === 'refinement' && { runId: lease.attempt }), ...points(index, lease), ...(evidence && { outcome: evidence.state }) };
    // Persist the original receipt first. Reconciliation can safely finish an
    // interrupted release. While the lease exists, it always wins over a file.
    const receipt = { ...request, result, settledAt: Date.now(), version: lease.version,
      ...(evidence?.handoffRecorded && { handoffRecorded: true }) };
    await saveRequest(receipt);
    await commit();
    if (state === 'settled' && lease.kind === 'goal') onSettled?.(receipt);
    return result;
  }
  async function reconcileLease(tx, lease, change) {
    if (launching.has(lease.id)) return;
    if (lease.state === 'reserved') return finish(tx, lease, 'not-started');
    let current = observed(lease);
    if (!current && research.readProjectWorkerDiagnostic) {
      const prior = await bounded(research.readProjectWorkerDiagnostic(lease.projectId, lease.attempt)).catch(() => null);
      if (prior?.runId === lease.attempt && prior?.workerId === lease.person && prior?.projectId === lease.projectId
        && prior.mode === 'project-worker') current = prior;
    }
    if (!current && lease.state === 'dispatching') {
      const receipt = await launchRequest(lease);
      if (receipt.result?.state === 'not-started' && receipt.settledAt && receipt.version === lease.version
        && sameTarget(receipt.snapshot, lease) && receipt.snapshot.attempt === lease.attempt) {
        delete tx.index.reservations[lease.id];
        return tx.commit();
      }
    }
    if (lease.change) {
      const request = change ?? await readRequest(lease.projectId, lease.change);
      check(request?.op === 'reassign' && request.person === lease.person && request.target?.id === lease.id, 'POOL_LEDGER_INVALID');
      // A saved receipt wins even if clearing the lease was interrupted. After
      // restart, installing the task alone cannot prove the Worker received it.
      if (request.confirmedAt || current?.coordinatorActive === false) {
        await recordDirection(tx, request, lease.taskKey === request.key ? 'unconfirmed' : 'undelivered');
      }
    }
    if (runSettlementState(current) === 'settled') return finish(tx, lease, 'settled', current);
  }
  async function reconcile(projectId, runIds) {
    if (!pool) return;
    return pool.transaction(async tx => {
      const root = tx.index.grants[projectId]?.root;
      for (const lease of Object.values(tx.index.reservations)) {
        if (runIds ? lease.projectId === projectId && runIds.has(lease.attempt) : lease.root === root) {
          await reconcileLease(tx, lease);
        }
      }
    });
  }

  async function status(p, ctx) {
    const actor = await authorize(p, ctx, false, undefined, { readOnly: true });
    if (actor === 'main') await getGoals().prepareProject(idOf(p));
    await reconcile(idOf(p));
    const before = scope(p);
    const project = roster.publicProject(p);
    const result = await pool.transaction(async ({ index }) => {
      if (!index.grants[idOf(p)]) return { ...project, revision: 0, authorized: false, researchers: null };
      const team = await pool.team(index, idOf(p));
      const { grant, rows, capacity, remaining } = team;
      const main = actor === 'main';
      return { ...project, revision: grant.revision, capacity, remaining,
        ...(main && goalsOnly(index, idOf(p)).length > 0 && { stopAllDecision: allChoice(before, index) }),
        researchers: rows.map(row => {
          const { romanName, description, cost, active, accepting } = row;
          const visible = active?.kind === 'goal';
          const assignment = active?.switching?.previous ?? active;
          const worker = owned(p, row.profileId);
          const current = visible ? observed(active) : null;
          const stop = visible && workerStopDelivery(worker, active, current);
          const state = !active ? accepting ? 'available' : 'suspended' : !visible ? 'unavailable'
            : stop ? current?.state === 'stopped' ? 'cleanup' : 'stopping'
              : current?.verifying ? 'verifying' : launchPhase(active, current);
          return { romanName, description, cost, status: state, ...(main && choices(before, row, stop)),
            ...(!accepting && { accepting: false }),
            ...(visible && { assignment: assignment.title, version: assignment.version, reserved: active.cost,
              subgoalId: assignment.subgoalId, ...(active.change && { reassignment: 'pending' }),
              ...(stop && { stop }) }) };
        }) };
    });
    if (actor === 'main') {
      await recoverResults(idOf(p));
      const outstanding = await getGoals().outstanding(idOf(p));
      if (outstanding.length) result.outstanding = outstanding;
      if (p.unconfirmedResults || before.state === 'invalid') result.unconfirmedResults = 'Some earlier results could not be confirmed.';
    }
    check(p.meta.main?.privatePool && fingerprint(scope(p)) === fingerprint(before), 'POOL_DECISION_STALE');
    await authorize(p, ctx, actor === 'main', undefined, { readOnly: true });
    return result;
  }

  function targetVersion(id, goal) {
    if (goal?.subgoalId !== id || goal.status !== 'active') return null;
    return fingerprint([id, goal.title, goal.description, goal.dependsOnFactIds.toSorted(),
      goal.dependsOnSubgoalIds.toSorted(), goal.reopenHistory.length]);
  }
  async function subgoal(p, args, ctx, checkCurrent) {
    if (!args.subgoalId) return null;
    const result = await queueCore(p, 'subgoal_get', { subgoalId: args.subgoalId }, ctx, true);
    checkCurrent();
    const version = targetVersion(args.subgoalId, result.subgoal);
    check(version, 'SUBGOAL_NOT_ACTIVE');
    return version;
  }
  async function claim(p, args, before, authority, ctx) {
    const op = operation(args), projectId = idOf(p), key = args.decision;
    const task = authority.refinement?.task;
    const input = authority.refinement?.input ?? args;
    const params = fingerprint(Object.keys(input).sort().map(k => [k, input[k]]));
    return pool.transaction(async tx => {
      const { index, commit } = tx;
      authority.guard();
      const grant = index.grants[projectId];
      check(grant, 'POOL_ROSTER_REQUIRED');
      const member = !args.all && grant.members.find(m => index.people[m.id].romanName === args.researcher);
      check(args.all || member, 'POOL_NAME_UNAVAILABLE');
      const row = member && memberState(index, projectId, member);
      const prior = await readRequest(projectId, key);
      const active = row?.active;
      if (prior) {
        check(prior.params === params, 'POOL_DECISION_CONFLICT');
        check(prior.person === (row?.profileId ?? null) && prior.actor === before.sessionId
          && prior.generation === before.generation && prior.goalId === before.goalId
          && prior.membership === member?.membership, 'POOL_DECISION_STALE');
        await authority.recheck();
        if (op === 'stop') return { result: await stopReceipt(p, index, prior), replayed: true };
        if (op === 'reassign' && active?.change === key) await reconcileLease(tx, active, prior);
        const lease = index.reservations[key];
        return { result: lease ? launchState(p, index, lease)
          : prior.result ?? { state: 'unconfirmed' }, replayed: true };
      }
      if (op === 'spawn') Object.assign(row, await tx.load(member.id, await tx.models()));
      if (!task) {
        const stop = active && workerStopDelivery(owned(p, active.person), active);
        check(!stop || args.action !== 'steer', 'POOL_STOP_REQUESTED');
        const keys = row && choices(before, row, stop);
        const expected = args.all ? allChoice(before, index)
          : op === 'stop' ? keys.stopDecision : keys.decision;
        check(expected === key, 'POOL_DECISION_STALE');
      }
      const request = { projectId, key, op, params, actor: before.sessionId, generation: before.generation, goalId: before.goalId,
        grantRevision: grant.revision, person: row?.profileId ?? null, membership: member?.membership,
        at: Date.now(), assignment: args.task ?? null, guidance: args.guidance ?? null };
      async function publish(value) {
        await authority.recheck();
        await saveRequest(request, false);
        try { await commit(authority); }
        catch (e) {
          // A partial commit must never turn a lost receipt into a fresh run.
          await saveRequest({ ...request, result: { state: 'unconfirmed' } }).catch(() => {});
          throw e;
        }
        return value;
      }
      if (op === 'stop') {
        const targets = args.all ? goalsOnly(index, projectId) : [active];
        check(targets.every(l => l?.kind === 'goal' && l.projectId === projectId && !l.switching), 'POOL_DECISION_STALE');
        const send = markStops(targets, args.force);
        check(send.length > 0, 'POOL_DECISION_STALE');
        request.targets = targets.map(brief);
        return publish({ targets: copy(send), request });
      }
      if (!task) check(before.state === 'active' && before.goalId, 'MAIN_CONTROL_WORK_DENIED');
      member.step = (member.step ?? 0) + 1;
      if (op !== 'spawn') {
        check(active?.kind === 'goal' && !active.stopping && !active.change && !active.switching
          && active.state === 'started' && observed(active)?.state === 'running', 'POOL_DECISION_STALE');
        request.target = brief(active);
        request.result = { state: 'unconfirmed' };
        if (op === 'reassign') {
          request.subgoal = await subgoal(p, args, ctx, authority.guard);
          active.change = key;
        }
        return publish({ steer: copy(active), request });
      }
      check(row.accepting && !active, 'POOL_UNAVAILABLE');
      const { remaining, capacity } = balance(index, grant.root);
      const freeWorkers = task && task.budget.maxWorkers - forTask(index, projectId, task.taskId).length;
      if (remaining < row.cost || freeWorkers === 0) {
        request.result = { state: 'refused', code: freeWorkers === 0 ? 'REFINEMENT_WORKER_BUDGET_BUSY' : 'POOL_INSUFFICIENT_CAPACITY',
          cost: row.cost, remaining, capacity, ...(task && { freeWorkers }) };
        return publish({ result: request.result });
      }
      request.subgoal = await subgoal(p, args, ctx, authority.guard);
      const version = (owned(p, row.profileId)?.assignment?.version ?? 0) + 1;
      const lease = { id: key, ...(task ? { kind: 'refinement', taskId: task.taskId, branchId: task.branchId } : { kind: 'goal' }),
        projectId, root: grant.root, person: row.profileId, cost: row.cost,
        version, membership: member.membership, attempt: 'run-' + randomUUID(), profileRevision: row.revision,
        taskSha: hash(args.task), sha256: hash(normalizeTask(args.task)), title: jobTitle(args),
        subgoalId: args.subgoalId ?? null, state: 'reserved' };
      Object.assign(request, { attempt: lease.attempt, snapshot: copy(lease), profile: index.people[row.profileId].sha256 });
      index.reservations[key] = lease;
      launching.set(key, lease);
      try { return await publish({ lease, row, request }); }
      catch (e) { launching.delete(key); throw e; }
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
    return { state, ...(lease.kind === 'refinement' && { runId: lease.attempt }), assignment: lease.title, version: lease.version, ...points(index, lease) };
  }

  async function launch(p, ctx, args, claim, authority, ticket) {
    const { lease, row, request } = claim;
    const { id, projectId, person: workerId, attempt } = lease;
    const branch = authority.refinement;
    const ownership = branch ? { kind: lease.kind, decision: id, taskId: lease.taskId, branchId: lease.branchId,
      idempotencyKey: branch.input.idempotencyKey ?? null } : { kind: lease.kind, decision: id, version: lease.version };
    let worker, issued = false, priorStart, marked = false;
    const assertAdmission = () => {
      authority.guard(); if (ticket) getGoals().assertAdmission(ticket);
      check(!lease.stopping && !worker?.stopRequested && !isClosing(), 'POOL_STOP_REQUESTED');
      return true;
    };
    const mark = async (status, state) => {
      check(worker.start.decision === id && (!status || status.runId === attempt), 'PROJECT_WORKER_MISMATCH');
      if (status) worker.status = slots.jobStatus(p, worker, status, attempt);
      worker.lastRun = attempt;
      if (!worker.runs.includes(attempt)) worker.runs.push(attempt);
      worker.runOwnership ??= {};
      worker.runOwnership[attempt] = ownership;
      slots.workerRunsStartedHere.set(worker, attempt);
      worker.start = { state, runId: attempt, decision: id };
      marked = true;
      await save(p);
      if (worker.stopRequested || isClosing()) {
        await slots.deliverWorkerStop(p, worker, attempt, slots.workerStopVersion.get(worker));
      }
    };
    try {
      await slots.control(p, async () => {
        assertAdmission();
        worker = owned(p, workerId);
        if (!worker) {
          worker = { workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null };
          p.meta.researchers.push(worker);
        }
        priorStart = copy(worker.start);
        worker.stopRequested = false; worker.stopForce = false;
        const prior = slots.priorPublication(p, worker, ctx, assertAdmission);
        if (prior) await prior;
        await slots.withCoreControlGate(p, assertAdmission, async () => {
          coreGate(p);
          await slots.prepareWorkerAdmission(p, assertAdmission);
          assertAdmission(); coreGate(p);
        });
        const prepared = await contexts.prepareProjectWorkspace({ projectId, workerId, role: 'worker' });
        assertAdmission();
        check(prepared?.scope === 'logical-worker' && prepared.workerId === workerId && prepared.projectId === projectId
          && prepared.state === 'ready', 'PROJECT_WORKSPACE_MISMATCH');
        const selected = await research.prepareResearcher({ projectId, profile: row, assertAdmission });
        assertAdmission();
        const confirmed = await subgoal(p, args, ctx, assertAdmission);
        check(confirmed === request.subgoal, 'SUBGOAL_NOT_ACTIVE');
        await pool.transaction(async ({ index, commit, load }) => {
          assertAdmission();
          const current = index.reservations[id];
          const member = index.grants[projectId].members.find(m => m.id === workerId && m.membership === lease.membership);
          check(sameTarget(current, lease) && !current.stopping && current.state === 'reserved'
            && member && memberState(index, projectId, member).accepting
            && launchConfig(await load(workerId)) === launchConfig(row), 'POOL_DECISION_STALE');
          await authority.recheck();
          const receipt = await contexts.assignWorkerTask({ projectId, workerId, task: args.task, subgoalId: lease.subgoalId }, { assertAdmission });
          assertAdmission();
          check(receipt?.state === 'ready' && receipt.projectId === projectId && receipt.workerId === workerId
            && receipt.sha256 === lease.sha256 && (receipt.subgoalId ?? null) === lease.subgoalId
            && receipt.taskFile === `context/projects/${projectId}/workers/${workerId}/TASK.md`, 'PROJECT_ASSIGNMENT_UNCONFIRMED');
          [lease.taskIdentity, lease.receiptIdentity] = await Promise.all([store.fileIdentity(receipt.taskFile),
            store.fileIdentity(`context/projects/${projectId}/workers/${workerId}/project-workspace.json`)]);
          Object.assign(current, { taskIdentity: lease.taskIdentity, receiptIdentity: lease.receiptIdentity });
          worker.assignment = { state: 'assigned', taskFile: receipt.taskFile, sha256: receipt.sha256, version: lease.version,
            decision: id, taskPreview: extractSnippet(args.task, 36), ...(args.displayTitle && { displayTitle: workerDisplayTitle(args.displayTitle) }),
            ...(lease.subgoalId && { subgoalId: lease.subgoalId }) };
          const history = p.meta.assignmentHistory;
          history.total++;
          history.assignments.push({ sha256: lease.sha256, at: Date.now(), lastRun: worker.lastRun, workerId,
            ...(lease.subgoalId && { subgoalId: lease.subgoalId }) });
          history.assignments = history.assignments.slice(-128);
          history.omitted = history.total - history.assignments.length;
          current.state = 'dispatching';
          await commit({ guard: assertAdmission, recheck: authority.recheck });
          worker.start = { state: 'pending', runId: null, decision: id, ...(branch && { ownership }) };
          await save(p);
        });
        assertAdmission();
        if (branch) await branch.activate();
        assertAdmission();
        const workerPolicy = projectWorkerPolicy(p.meta);
        issued = true;
        const status = await research.startWorkerRun({ projectId, workerId,
          workerPolicy: branch ? { ...workerPolicy, maxRounds: branch.task.budget.maxRounds } : workerPolicy,
          ...(args.timeoutSeconds && { timeoutSeconds: args.timeoutSeconds }) }, ctx, {
          ...(branch && { refinementScope: branch.scope, refinementTask: args.task }),
          assertAdmission, assertDispatch: assertAdmission, privateAssignment: { ...lease, romanName: row.romanName,
            actor: request.actor, generation: request.generation, goalId: request.goalId, selection: selected },
          ...(lease.subgoalId && { subgoalId: lease.subgoalId }), ...(args.displayTitle && { displayTitle: args.displayTitle }),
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
      const declined = !issued || !error?.runId && research.isWorkerAdmissionRejection?.(error) === true;
      if (worker && worker.start.decision === id) {
        if (declined) {
          worker.start = priorStart;
          await save(p).catch(() => {});
        } else if (!marked && (error?.runId === attempt || observed(lease))) {
          await mark(null, 'unknown').catch(() => {});
        } else if (!marked) {
          worker.start.state = 'unknown';
          await save(p).catch(() => {});
        }
      }
      return pool.transaction(async tx => {
        const current = tx.index.reservations[id];
        check(sameTarget(current, lease), 'POOL_DECISION_STALE');
        if (declined) {
          const result = await finish(tx, current, 'not-started');
          if (branch && !forTask(tx.index, projectId, lease.taskId).length) await branch.declined();
          return result;
        }
        current.state = 'unknown';
        await tx.commit();
        return launchState(p, tx.index, current);
      });
    } finally {
      launching.delete(id);
      if (observed(lease)?.coordinatorActive === false) await reconcile(projectId);
    }
  }

  async function stopReceipt(p, index, request) {
    const { projectId, targets } = request;
    const settled = [], pending = [];
    let release;
    for (const target of targets) {
      const lease = index.reservations[target.id];
      const member = index.grants[projectId].members.find(m => m.id === target.person && m.membership === target.membership);
      const name = member && index.people[member.id].romanName;
      if (lease) {
        if (!lease.stopping || !sameTarget(lease, target)) return { state: 'unconfirmed' };
        if (name) pending.push({ researcher: name, state: workerStopDelivery(owned(p, target.person), lease, observed(lease)) });
      } else {
        const original = await readRequest(projectId, target.id);
        check(original?.settledAt && original.person === target.person && original.version === target.version, 'POOL_LEDGER_INVALID');
        if (name) settled.push(name);
        if (!release || release.settledAt <= original.settledAt) release = original;
      }
    }
    const done = targets.every(target => !index.reservations[target.id]);
    return { state: done ? 'settled' : 'stop-requested', settled, pending,
      ...(release && !release.handoffRecorded && { remaining: release.result.remaining, capacity: release.result.capacity }) };
  }

  function markStops(targets, force) {
    const send = targets.filter(lease => !lease.stopping || force && !lease.force);
    for (const lease of send) {
      lease.stopping = true;
      lease.force = force === true;
      lease.stopStep = (lease.stopStep ?? 0) + 1;
    }
    return send;
  }

  async function requestStops(p, leases, force) {
    const targets = [];
    for (const lease of leases) {
      const queued = launching.get(lease.id);
      if (queued) queued.stopping = true;
      const worker = owned(p, lease.person);
      if (worker?.start?.decision === lease.id && (worker.start.runId === null || worker.start.runId === lease.attempt)) targets.push(worker);
    }
    if (targets.length) await slots.requestWorkerStops(p, targets, force);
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
      const send = markStops(matches, args.force);
      if (send.length) await commit({ guard });
      return send;
    });
    await requestStops(p, targets, args.force === true);
  }

  async function deliverStop(p, claim, force) {
    await requestStops(p, claim.targets, force);
    await reconcile(idOf(p));
    return pool.transaction(({ index }) => stopReceipt(p, index, claim.request));
  }

  async function command(input, ctx) {
    const args = copy(input);
    validate(args);
    const p = await boundMain(ctx);
    check(p.meta.schemaVersion === 2 && (args.projectId === undefined || args.projectId === idOf(p)), 'PROJECT_MAIN_DENIED');
    args.projectId = idOf(p);
    if (args.action === 'steer') await getGoals().prepareProject(idOf(p));
    const before = scope(p), authority = guardFor(p, ctx, before);
    const ticket = args.action === 'spawn' ? getGoals().admit(idOf(p)) : null;
    return execute(p, ctx, args, before, authority, ticket);
  }

  async function runRefinement(p, ctx, authority) {
    const { input, scope, sessionId, assignment } = authority.refinement;
    const { taskId, branchId } = scope;
    const projectId = idOf(p);
    const decision = observation('refinement', projectId, taskId, input.idempotencyKey ?? randomUUID());
    const args = { action: 'spawn', projectId, researcher: input.researcher, task: assignment, decision,
      ...(input.timeoutSeconds != null && { timeoutSeconds: input.timeoutSeconds }) };
    validate(args);
    await reconcile(projectId);
    const result = await execute(p, ctx, args, { sessionId }, authority);
    const { runId, ...receipt } = result;
    return { projectId, taskId, branchId, ...receipt, ...(result.replayed && { idempotentReplay: true }),
      ...(runId && result.state !== 'not-started' && { run: { runId, state: result.state } }), originalGoalUntouched: true };
  }

  async function refinementActivity(projectId, taskId) {
    await reconcile(projectId);
    return pool.transaction(async ({ index }) => {
      const active = [], pending = [];
      for (const lease of forTask(index, projectId, taskId)) {
        if (lease.state === 'reserved' || !observed(lease) && lease.state !== 'started') pending.push(lease.person);
        else active.push({ workerId: lease.person, runId: lease.attempt });
      }
      return { active, pending, settled: [] };
    });
  }

  async function execute(p, ctx, args, before, authority, ticket) {
    const decision = await claim(p, args, before, authority, ctx);
    const receipt = result => ({ ...(args.researcher && { researcher: args.researcher }), ...result,
      ...(decision.replayed && { replayed: true }) });
    if (decision.result) return receipt(decision.result);
    const run = decision.targets ? deliverStop(p, decision, args.force === true)
      : decision.steer ? steer(p, args, decision, authority)
        : launch(p, ctx, args, decision, authority, ticket);
    const pending = track(p, run);
    try { return receipt(await bounded(pending)); }
    catch (e) {
      if (code(e) !== 'PROJECT_CONTROL_TIMEOUT') throw e;
      // The original operation still owns any late run number. Do not resend.
      if (!decision.lease) return receipt({ state: 'unconfirmed' });
      return receipt(await pool.transaction(async ({ index }) => {
        const l = index.reservations[args.decision];
        return l ? launchState(p, index, l) : (await readRequest(idOf(p), args.decision))?.result ?? { state: 'unconfirmed' };
      }));
    }
  }

  async function steer(p, args, { steer: target, request }, authority) {
    const pid = idOf(p), main = p.meta.main;
    const switchTask = async guard => {
      guard();
      const info = await readResearchSessionInfo({ sessions: mainSessions }, { sessionId: main.sessionId }, { namespace: 'home' });
      guard();
      check(info.agentId === main.agentId && info.path === main.sessionPath && info.lifecycle === 'active'
        && info.cwd === main.cwd && (!info.kind || info.kind === main.kind), 'PROJECT_MAIN_DENIED');
      return pool.transaction(async ({ index, commit }) => {
        const lease = index.reservations[target.id], worker = owned(p, target.person);
        const grant = index.grants[pid];
        const validate = () => {
          guard();
          check(!worker?.stopRequested && worker?.lastRun === target.attempt && worker.start.decision === target.id
            && sameTarget(lease, target) && !lease.stopping && lease.change === request.key
            && grant.members.some(m => m.id === target.person && m.membership === lease.membership),
          'POOL_DECISION_STALE');
          return true;
        };
        validate();
        const subgoalId = args.subgoalId ?? null;
        const receipt = await contexts.assignWorkerTask({ projectId: pid, workerId: target.person, task: args.task, subgoalId },
          { assertAdmission: validate });
        validate();
        check(receipt?.state === 'ready' && receipt.workerId === target.person && receipt.projectId === pid
          && receipt.sha256 === hash(normalizeTask(args.task)) && (receipt.subgoalId ?? null) === subgoalId
          && receipt.taskFile === `context/projects/${pid}/workers/${target.person}/TASK.md`, 'PROJECT_ASSIGNMENT_UNCONFIRMED');
        const [taskIdentity, receiptIdentity] = await Promise.all([store.fileIdentity(receipt.taskFile),
          store.fileIdentity(`context/projects/${pid}/workers/${target.person}/project-workspace.json`)]);
        const next = { taskKey: request.key, version: target.version + 1, taskSha: hash(args.task),
          title: jobTitle(args), sha256: receipt.sha256, taskIdentity, receiptIdentity, subgoalId };
        worker.assignment = { state: 'assigned', decision: target.id, taskFile: receipt.taskFile, sha256: next.sha256,
          version: next.version, ...(subgoalId && { subgoalId }), taskPreview: extractSnippet(args.task, 36) };
        worker.runOwnership[target.attempt].version = next.version;
        const history = p.meta.assignmentHistory;
        history.total++;
        history.assignments.push({ sha256: next.sha256, at: Date.now(), lastRun: target.attempt, workerId: target.person,
          ...(subgoalId && { subgoalId }) });
        history.assignments = history.assignments.slice(-128);
        history.omitted = history.total - history.assignments.length;
        await save(p);
        validate();
        lease.switching = { previous: { version: lease.version, title: lease.title, subgoalId: lease.subgoalId }, key: request.key };
        Object.assign(lease, next);
        await commit({ guard });
        return copy(lease);
      });
    };
    const confirm = (state, reason) => pool.transaction(async tx =>
      recordDirection(tx, await readRequest(pid, request.key), state, reason));
    let state, reason;
    try {
      await authority.recheck();
      const worker = owned(p, target.person);
      check(worker?.start.runId === target.attempt && worker.assignment?.version === target.version, 'POOL_DECISION_STALE');
      check(!worker.stopRequested, 'POOL_STOP_REQUESTED');
      const result = await research.steerProjectWorker({ projectId: pid, runId: target.attempt, workerId: target.person,
        key: request.key, version: target.version, guidance: args.guidance, task: args.task, subgoalId: args.subgoalId ?? null,
        reassign: args.reassign === true }, { assertCurrent: authority.guard, switchTask, confirm,
        matchesSubgoal: goal => targetVersion(args.subgoalId, goal) === request.subgoal });
      state = result?.state;
    } catch (error) {
      reason = code(error);
      state = steeringRejections.has(reason) ? 'undelivered' : 'unconfirmed';
    }
    return confirm(state, reason);
  }

  async function recordDirection({ index, commit }, record, state, reason) {
    const { key, target } = record;
    const lease = index.reservations[target.id];
    const changed = record.op === 'reassign' && lease?.taskKey === key && lease.version === target.version + 1;
    if (!changed && !sameTarget(lease, target)) state = 'undelivered';
    if (!['pending', 'accepted', 'delivered', 'undelivered'].includes(state)) state = 'unconfirmed';
    if (!record.confirmedAt || record.result.state === 'unconfirmed' && state === 'delivered') {
      const result = { state };
      if (state === 'delivered' || changed && state === 'unconfirmed') result.version = lease.version;
      if (state === 'undelivered') result.code = lease?.stopping ? 'POOL_STOP_REQUESTED'
        : steeringRejections.has(reason) ? reason : 'POOL_DECISION_STALE';
      record.result = result;
      if (state !== 'accepted' && state !== 'pending') record.confirmedAt = Date.now();
      await saveRequest(record);
    }
    if (record.confirmedAt && lease?.change === key) {
      delete lease.change; delete lease.switching;
      await commit();
    }
    return record.result;
  }

  async function refinementReceipt(projectId, runId, owner) {
    if (!owner?.decision || owner.kind !== 'refinement') return null;
    await reconcile(projectId);
    const request = await readRequest(projectId, owner.decision);
    const result = request?.result;
    return result?.runId === runId && result.state === 'settled' ? result : null;
  }

  return { status, command, operatorStop, reconcile, reconcileLease, runRefinement, refinementActivity, refinementReceipt };
}
