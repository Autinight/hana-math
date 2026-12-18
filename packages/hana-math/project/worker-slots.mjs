import { createHash } from 'node:crypto';
import { contextId } from '../context-service.mjs';
import { MAX_TIMER_SECONDS, normalizeResearchWorkerPolicy } from '../worker-policy.mjs';
import { verificationReadBudget } from '../verification-read-audit.mjs';
import { resetManagedDashboardSlot, runtimeFailureInfo } from '../runtime/research-runtime.mjs';
import { workerDisplayTitle } from '../worker-selection.mjs';
import { projectWorkerModels, workerModelPage } from '../worker-model-options.mjs';
import { runSettlementState } from '../worker-stop-reconciliation.mjs';
import { MAX_PROJECT_WORKERS, PROJECT_WORKER_IDS, isResearcherId, isProjectWorkerCount, isProjectWorkerId, isWorkerRoster, workerRoster, normalizeWorkerLabelsInput } from '../project-workers.mjs';
import { normalizeIdempotencyKey } from '../idempotency-store.mjs';
import { extractSnippet } from '../session-naming.mjs';
import { readLocalSubgoalsSync, formatAssignSubgoalAdvisory } from '../subgoal-telemetry.mjs';
import {
  legacySubgoalTool, mainIdentity, sameMain,
  START_REJECTIONS, SUBGOAL_ID,
  object, copy, failure, check, fields, text, json, code,
  workersOf, assertNotSuperseded, workerRecordValid,
  projectWorkerPolicy, coreUnsettled, jobUnsettled,
  workerOf, workerFor, assertWorkerEnabled, hasRecord,
} from './primitives.mjs';

export function createProjectWorkerSlots({
  sdk,
  store,
  contexts,
  profiles,
  research,
  createCore,
  idempotency,
  bounded,
  deferHistoricalWork,
  projects,
  freshProjects,
  dashboardViewAdmissions,
  get,
  openForBusiness,
  live,
  ready,
  coreGate,
  save,
  track,
  view,
  assignmentProjection,
  authorize,
  boundMain,
  authorizeRecoveryActor,
  queueCore,
  nextMonitorActivation,
  isClosing,
  isDisposeComplete,
  isDisposeScopeObservation,
  getGoals,
  publisher,
  inspectMainHandoff,
  admissionCanFollow,
  dashboardFollowPermits,
  lookupWorkspaceGrant,
  renewFollowAfterStart,
}) {
  // Process-specific ownership. Restoring a Project journal never makes this
  // instance the owner of its previous worker's run or stop version.
  const workerRunsStartedHere = new WeakMap();
  const workerStopVersion = new WeakMap();
  let stopVersionSeq = 0;
  const waitingForPublication = new WeakSet();
  const monitorWorkerStarts = new WeakMap();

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

  async function refreshWorker(p, worker, stop = false, { force = worker.stopForce === true, guard, history = false } = {}) {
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
    const status = jobStatus(p, worker, await bounded(stop ? research.stopProjectWorker(projectId, runId, { force }) : research.projectWorkerStatus(projectId, runId)), runId);
    guard?.();
    check(worker.lastRun === runId, 'PROJECT_WORKER_MISMATCH');
    worker.status = status;
    if (stop && !force && worker.start.decision && worker.start.runId === runId && status.stopRequested === true) {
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
    if (!deferHistoricalWork) return;
    const fresh = freshProjects.has(p);
    const checkScope = () => { live(p); guard(); check(projects.get(p.meta.projectId) === p, 'PROJECT_HISTORY_UNCONFIRMED'); return true; };
    checkScope();
    await research.confirmProjectAdmission(p.meta.projectId, historicalRunRefs(p), checkScope, { fresh });
    checkScope();
  }

  function admitMainWorker(p, binding) {
    const goals = getGoals();
    // An idempotency write can finish after the authorizing Main has been replaced.
    check(sameMain(p.meta.main, binding) && !p.rebindingMain, 'PROJECT_MAIN_DENIED');
    return goals.admit(p.meta.projectId);
  }

  async function assign(args, ctx) {
    const goals = getGoals();
    fields(args, ['task', 'workerId', 'model', 'thinkingLevel', 'displayTitle', 'subgoalId', 'idempotencyKey'], ['task']); text(args.task); workerOf(args);
    const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);
    const hasDisplayTitle = Object.hasOwn(args, 'displayTitle');
    check(!hasDisplayTitle || typeof args.displayTitle === 'string', 'PROJECT_INVALID_INPUT');
    const displayTitle = hasDisplayTitle ? workerDisplayTitle(args.displayTitle) : undefined;
    const hasSubgoalId = Object.hasOwn(args, 'subgoalId');
    check(!hasSubgoalId || args.subgoalId === null || (typeof args.subgoalId === 'string' && SUBGOAL_ID.test(args.subgoalId)), 'PROJECT_INVALID_INPUT');
    const subgoalId = hasSubgoalId && typeof args.subgoalId === 'string' ? args.subgoalId : null;
    const p = await boundMain(ctx), binding = mainIdentity(p.meta.main); live(p); assertNotSuperseded(p); check(p.meta.schemaVersion !== 2, 'POOL_LEGACY_DENIED'); const worker = workerFor(p, args), workerId = worker.workerId, multi = workersOf(p.meta).length > 1;
    if (deferHistoricalWork) { await goals.prepareProject(p.meta.projectId); live(p); }
    const taskContent = args.task.endsWith('\n') ? args.task : args.task + '\n';
    const taskSha = createHash('sha256').update(taskContent).digest('hex');
    let admissionError;
    return idempotency.execute({
      scope: `project:assign:${p.meta.projectId}:${workerId}`,
      key: idempotencyKey,
      payload: { projectId: p.meta.projectId, workerId, taskSha, displayTitle: displayTitle ?? null, subgoalId, model: args.model ?? null, thinkingLevel: args.thinkingLevel ?? null },
      reconcile: async () => {
        // A refused TASK write cannot have committed, even if the old assignment has the same hash.
        if (admissionError) return null;
        if (worker.assignment?.state === 'assigned' && worker.assignment?.sha256 === taskSha) {
          return {
            assigned: true,
            projectId: p.meta.projectId,
            workerId,
            sha256: taskSha,
            dispatch: null,
            subgoalId,
            lastKnownRun: worker.lastRun ? { runId: worker.lastRun, observed: 'project-status-cache', selection: copy(worker.status?.selections?.worker ?? null) } : null,
          };
        }
        return null;
      },
      run: async () => {
        const ticket = admitMainWorker(p, binding);
        const assertAdmission = () => {
          try { assertWorkerEnabled(p, worker); return goals.assertAdmission(ticket); }
          catch (error) { admissionError = error; throw error; }
        };
        return control(p, async () => {
          assertAdmission();
          const publication = priorPublication(p, worker, ctx, assertAdmission);
          if (publication) await publication;
          await withCoreControlGate(p, assertAdmission, async () => {
            assertAdmission(); coreGate(p);
            await prepareWorkerAdmission(p, assertAdmission); assertAdmission(); coreGate(p);
          });
          const requested = Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
          const explicit = Object.keys(requested).length > 0;
          let dispatch;
          if (explicit) {
            check(typeof research.validateWorkerDispatch === 'function', 'DEPENDENCY_MISSING');
            dispatch = await research.validateWorkerDispatch(requested); assertAdmission();
          }
          let subgoalTitle = null;
          if (subgoalId !== null) {
            let subgoalReply;
            try {
              subgoalReply = await queueCore(p, 'subgoal_get', { subgoalId }, ctx, true);
            } catch (error) {
              const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === 'subgoal_get' ? error.cause : error;
              if (core?.code === 'RESEARCH_RUNTIME_REJECTED' && core.operation === 'subgoal_get' && core.coreError?.code === 'not_found') {
                throw Object.assign(failure('SUBGOAL_NOT_FOUND'), { cause: error, runtime: error?.runtime || runtimeFailureInfo(core) });
              }
              throw error;
            }
            assertAdmission();
            check(object(subgoalReply?.subgoal) && subgoalReply.subgoal.subgoalId === subgoalId && typeof subgoalReply.subgoal.status === 'string', 'PROJECT_CORE_INVALID_RESULT');
            check(subgoalReply.subgoal.status === 'active', 'SUBGOAL_NOT_ACTIVE');
            if (typeof subgoalReply.subgoal.title === 'string' && subgoalReply.subgoal.title.trim()) {
              subgoalTitle = subgoalReply.subgoal.title.trim();
            }
          }
          const content = args.task.endsWith('\n') ? args.task : args.task + '\n';
          const sha256 = createHash('sha256').update(content).digest('hex');
          const projectedHistory = assignmentProjection(p.meta.assignmentHistory);
          check(p.meta.assignmentHistory === undefined || projectedHistory.available && projectedHistory.total < Number.MAX_SAFE_INTEGER, 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
          const priorAssignment = copy(worker.assignment);
          const workerKey = worker.workerId;
          const findWorker = meta => workersOf(meta).find(w => w.workerId === workerKey);
          await save(p, meta => {
            const w = findWorker(meta);
            if (w) w.assignment = { state: 'pending', sha256 };
          });
          const hadHistory = p.meta.assignmentHistory !== undefined;
          try {
            live(p); assertAdmission();
            const receipt = await bounded(track(p, contexts.assignWorkerTask(
              { projectId: p.meta.projectId, workerId, task: args.task, ...(subgoalId ? { subgoalId } : {}) },
              { assertAdmission },
            )));
            check(receipt?.state === 'ready' && receipt.projectId === p.meta.projectId && receipt.workerId === workerId && receipt.sha256 === sha256
              && receipt.taskFile === `context/projects/${p.meta.projectId}/workers/${workerId}/TASK.md`
              && (!subgoalId || receipt.subgoalId === subgoalId), 'PROJECT_ASSIGNMENT_UNCONFIRMED');
            const taskPreview = extractSnippet(args.task, 36) || undefined;
            const nextAssignment = {
              state: 'assigned', sha256, taskFile: receipt.taskFile, ...(explicit ? { dispatch: copy(dispatch) } : {}),
              ...(displayTitle !== undefined ? { displayTitle } : {}),
              ...(taskPreview !== undefined ? { taskPreview } : {}),
              ...(subgoalId ? { subgoalId } : {}),
            };
            const at = Date.now();
            await save(p, meta => {
              const w = findWorker(meta);
              check(w, 'PROJECT_WORKER_MISMATCH');
              const currentHistory = meta.assignmentHistory === undefined ? null : assignmentProjection(meta.assignmentHistory);
              check(currentHistory === null || currentHistory.available && currentHistory.total < Number.MAX_SAFE_INTEGER, 'PROJECT_ASSIGNMENT_HISTORY_INVALID');
              w.assignment = copy(nextAssignment);
              const history = copy(currentHistory ?? { available: true, coverage: 'since-instrumentation', total: 0, omitted: 0, assignments: [] });
              history.total++;
              history.assignments.push({ sha256, at, lastRun: w.lastRun, ...(multi ? { workerId } : {}), ...(explicit ? { dispatch: copy(dispatch) } : {}), ...(subgoalId ? { subgoalId } : {}) });
              if (history.assignments.length > 128) history.assignments.splice(0, history.assignments.length - 128);
              history.omitted = history.total - history.assignments.length;
              meta.assignmentHistory = history;
            });
            let advisory;
            if (!hasSubgoalId) {
              const sharedDir = store.absolute(`context/projects/${p.meta.projectId}/shared`);
              const activeSubgoalIds = readLocalSubgoalsSync(sharedDir)
                .filter(sg => sg?.status === 'active' && typeof sg.subgoalId === 'string')
                .map(sg => sg.subgoalId);
              advisory = formatAssignSubgoalAdvisory({ activeSubgoalIds, subgoalTool: legacySubgoalTool(p.meta) });
            }
            return {
              assigned: true, projectId: p.meta.projectId, workerId, sha256, dispatch: explicit ? copy(dispatch) : null, subgoalId,
              ...(subgoalTitle ? { subgoalTitle } : {}),
              ...(advisory ? { advisory } : {}),
              lastKnownRun: worker.lastRun ? { runId: worker.lastRun, observed: 'project-status-cache', selection: copy(worker.status?.selections?.worker ?? null) } : null,
            };
          } catch (error) {
            const applyFailure = meta => {
              const w = findWorker(meta);
              if (meta.assignmentHistory && error !== admissionError) {
                meta.assignmentHistory = { ...copy(meta.assignmentHistory), recordingComplete: false };
              } else if (!hadHistory && meta.assignmentHistory && error === admissionError) {
                delete meta.assignmentHistory;
              }
              if (!w) return;
              if (error === admissionError) w.assignment = copy(priorAssignment);
              else {
                w.assignment = { ...w.assignment, state: 'unknown', error: code(error) };
                delete w.assignment.displayTitle; delete w.assignment.taskPreview; delete w.assignment.subgoalId;
              }
            };
            await save(p, applyFailure).catch(() => { applyFailure(p.meta); p.persistenceFailed = true; });
            throw error;
          }
        }, workerId);
      },
    });
  }

  async function setMaxRounds(args, ctx) {
    fields(args, ['projectId', 'maxRounds']);
    check(Number.isSafeInteger(args.maxRounds) && args.maxRounds >= 0, 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    const initial = projectWorkerPolicy(p.meta);
    check(initial !== undefined, 'PROJECT_LEGACY_POLICY_IMMUTABLE');
    let previousMaxRounds = initial.maxRounds;
    let committed;
    await save(p, meta => {
      const current = projectWorkerPolicy(meta);
      check(current !== undefined, 'PROJECT_LEGACY_POLICY_IMMUTABLE');
      const updated = normalizeResearchWorkerPolicy({ ...current, maxRounds: args.maxRounds });
      meta.workerPolicy = updated;
      if (meta === p.meta) {
        previousMaxRounds = current.maxRounds;
        committed = updated;
      }
    });
    return {
      projectId: p.meta.projectId, previousMaxRounds, workerPolicy: committed,
      workerBridge: 'configured-research-rounds', appliesTo: 'subsequent-worker-starts',
    };
  }

  async function configureWorkers(args, ctx) {
    fields(args, ['projectId', 'workers', 'workerLabels', 'enabledWorkerIds'], ['projectId']);
    const hasWorkers = Object.hasOwn(args, 'workers') && args.workers !== undefined && args.workers !== null;
    const hasLabels = Object.hasOwn(args, 'workerLabels') && args.workerLabels !== undefined && args.workerLabels !== null;
    const hasRoster = Object.hasOwn(args, 'enabledWorkerIds') && args.enabledWorkerIds != null;
    check(hasWorkers || hasLabels || hasRoster, 'PROJECT_INVALID_INPUT');
    if (hasWorkers) check(isProjectWorkerCount(args.workers), 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId);
    const guard = () => { live(p); check(get(args.projectId) === p, 'PROJECT_NOT_FOUND'); };
    guard(); check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED'); guard();
    assertNotSuperseded(p);
    ready(p);
    check(!p.recoveringSetup, 'PROJECT_CONTROL_BUSY');
    check(p.meta.schemaVersion !== 2, 'POOL_LEGACY_DENIED');
    const currentWorkers = workersOf(p.meta);
    const previousCount = currentWorkers.length;
    const targetCount = hasWorkers ? args.workers : previousCount;
    check(targetCount >= previousCount && targetCount <= MAX_PROJECT_WORKERS, 'PROJECT_INVALID_INPUT');
    if (hasRoster) check(isWorkerRoster(args.enabledWorkerIds, targetCount), 'PROJECT_INVALID_INPUT');
    const enabled = hasRoster ? new Set(args.enabledWorkerIds) : null;
    let labelMap = {};
    if (hasLabels) {
      try { labelMap = normalizeWorkerLabelsInput(args.workerLabels, targetCount); }
      catch { throw failure('PROJECT_INVALID_INPUT'); }
    }
    const addedIds = targetCount > previousCount ? PROJECT_WORKER_IDS.slice(previousCount, targetCount) : [];
    for (const workerId of addedIds) {
      await bounded(contexts.prepareProjectWorkspace({ projectId: p.meta.projectId, role: 'worker', workerId }));
      guard();
    }
    // Re-check current worker count after awaits in case another concurrent call mutated slots.
    const latestWorkers = workersOf(p.meta);
    check(latestWorkers.length === previousCount && !p.configuringWorkers, 'PROJECT_CONTROL_BUSY');
    // Mutate live worker objects only on post-write commit so concurrent readers/admissions keep object identity and failed saves never leak.
    const blank = workerId => ({ workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null });
    const addedWorkers = addedIds.map(blank);
    const apply = meta => {
      if (addedWorkers.length > 0) {
        const nextExtra = Array.isArray(meta.extraWorkers) ? [...meta.extraWorkers] : [];
        for (const worker of addedWorkers) nextExtra.push(meta === p.meta ? worker : copy(worker));
        meta.extraWorkers = nextExtra;
      }
      for (const w of workersOf(meta)) {
        if (enabled) {
          if (enabled.has(w.workerId)) delete w.dispatchEnabled;
          else w.dispatchEnabled = false;
        }
        if (Object.hasOwn(labelMap, w.workerId)) {
          if (labelMap[w.workerId] === null) delete w.label;
          else w.label = labelMap[w.workerId];
        }
      }
    };
    p.configuringWorkers = true;
    try { await save(p, apply); }
    finally { p.configuringWorkers = false; }
    live(p);
    publisher?.notify(p.meta.projectId);
    const finalWorkers = workersOf(p.meta);
    return {
      projectId: p.meta.projectId,
      previousWorkerCount: previousCount,
      workerCount: finalWorkers.length,
      addedWorkers: addedIds,
      ...workerRoster(finalWorkers),
      workers: finalWorkers.map(w => ({ workerId: w.workerId, ...(w.label ? { label: w.label } : {}) })),
    };
  }

  // Ordinary Goal worker launch. Preserves distinct timeout/late-receipt error semantics
  // vs refinement run_worker (A3 reconciliation deferred to Phase 4-5).
  async function start(args, ctx) {
    const goals = getGoals();
    fields(args, ['projectId', 'workerId', 'timeoutSeconds', 'model', 'thinkingLevel', 'idempotencyKey'], ['projectId']); workerOf(args);
    const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);
    if (args.timeoutSeconds !== undefined) check(Number.isInteger(args.timeoutSeconds) && args.timeoutSeconds >= 60 && args.timeoutSeconds <= MAX_TIMER_SECONDS, 'INVALID_TIMEOUT');
    const p = get(args.projectId);
    await authorize(p, ctx, true);
    const binding = mainIdentity(p.meta.main);
    live(p); assertNotSuperseded(p); check(p.meta.schemaVersion !== 2, 'POOL_LEGACY_DENIED'); const worker = workerFor(p, args);
    if (deferHistoricalWork) { await goals.prepareProject(p.meta.projectId); live(p); }
    return idempotency.execute({
      scope: `project:start:${p.meta.projectId}:${worker.workerId}`,
      key: idempotencyKey,
      payload: {
        projectId: p.meta.projectId,
        workerId: worker.workerId,
        assignmentSha: worker.assignment?.sha256 ?? null,
        timeoutSeconds: args.timeoutSeconds ?? null,
        model: args.model ?? null,
        thinkingLevel: args.thinkingLevel ?? null,
      },
      metadata: {
        priorRunIds: Array.isArray(worker.runs) ? [...worker.runs] : [],
      },
      reconcile: async (intent) => {
        const ownership = object(worker.runOwnership) ? worker.runOwnership : {};
        const ownedRunId = (Array.isArray(worker.runs) ? worker.runs : []).findLast((rid) => {
          const meta = ownership[rid];
          return meta && meta.kind === 'goal' && meta.idempotencyKey === intent.key;
        }) ?? null;
        if (!ownedRunId) return null;
        try {
          const runStatus = jobStatus(p, worker, await bounded(research.projectWorkerStatus(p.meta.projectId, ownedRunId)), ownedRunId);
          return copy(runStatus);
        } catch {
          return { runId: ownedRunId, projectId: p.meta.projectId, workerId: worker.workerId, state: worker.status?.state || 'settled' };
        }
      },
      run: async () => {
        const ticket = admitMainWorker(p, binding); let admissionError;
        const assertAdmission = () => { try { return goals.assertAdmission(ticket); } catch (error) { admissionError = error; throw error; } };
        const assertDispatch = () => assertWorkerEnabled(p, worker);
        return control(p, async () => {
          assertAdmission(); assertDispatch();
          const publication = priorPublication(p, worker, ctx, assertAdmission);
          if (publication) await publication;
          await withCoreControlGate(p, assertAdmission, async () => {
            assertAdmission(); coreGate(p); check(worker.assignment.state === 'assigned', 'PROJECT_TASK_UNASSIGNED');
            await prepareWorkerAdmission(p, assertAdmission); assertAdmission(); coreGate(p);
          });
          const displayTitle = workerDisplayTitle(worker.assignment.displayTitle);
          const taskPreview = typeof worker.assignment.taskPreview === 'string' && worker.assignment.taskPreview.trim() ? worker.assignment.taskPreview.trim() : undefined;
          const subgoalId = typeof worker.assignment.subgoalId === 'string' && SUBGOAL_ID.test(worker.assignment.subgoalId) ? worker.assignment.subgoalId : undefined;
          const previous = await refreshWorker(p, worker); assertAdmission();
          check(!['pending', 'unknown'].includes(worker.start.state) && (!previous || !jobUnsettled(previous)), 'PROJECT_WORKER_UNSETTLED');
          const requested = { ...(worker.assignment.dispatch ?? {}), ...Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]])) };
          let dispatch = {};
          if (Object.keys(requested).length) {
            check(typeof research.validateWorkerDispatch === 'function', 'DEPENDENCY_MISSING');
            dispatch = await research.validateWorkerDispatch(requested); assertAdmission();
          }
          assertDispatch();
          const priorStart = copy(worker.start), priorStopRequested = worker.stopRequested, priorStopForce = worker.stopForce;
          const workerPolicy = projectWorkerPolicy(p.meta);
          const ownership = { kind: 'goal', idempotencyKey: idempotencyKey || null };
          let backendRejection;
          function rememberGoalRun(runId) {
            contextId(runId);
            workerRunsStartedHere.set(worker, runId);
            worker.lastRun = runId;
            if (!worker.runs.includes(runId)) worker.runs.push(runId);
            worker.runOwnership = object(worker.runOwnership) ? worker.runOwnership : {};
            worker.runOwnership[runId] = ownership;
            worker.start.runId = runId;
          }
          const startWorkerId = worker.workerId;
          const findStartWorker = meta => workersOf(meta).find(w => w.workerId === startWorkerId);
          await save(p, meta => {
            const w = findStartWorker(meta);
            if (w) { w.stopRequested = false; w.stopForce = false; w.start = { state: 'pending', runId: null }; }
          });
          try {
            live(p);
            // Wave 5C (A3): Handle late receipts (both success and failure-with-runId) inside the tracked
            // promise chain so a 30s bounded() timeout never drops a late runId, runOwnership, or stop delivery.
            const job = track(p, Promise.resolve().then(async () => {
              live(p);
              try {
                assertAdmission();
                return await research.startWorkerRun(
                  { projectId: p.meta.projectId, workerId: worker.workerId, ...dispatch, ...(workerPolicy ? { workerPolicy } : {}), ...(args.timeoutSeconds === undefined ? {} : { timeoutSeconds: args.timeoutSeconds }) },
                  ctx,
                  { assertAdmission, assertDispatch, ...(displayTitle !== undefined ? { displayTitle } : {}), ...(taskPreview !== undefined ? { taskPreview } : {}), ...(subgoalId !== undefined ? { subgoalId } : {}), ...(typeof worker.label === 'string' && worker.label ? { workerLabel: worker.label } : {}) },
                );
              }
              catch (error) { backendRejection = error; throw error; }
            }).then(async result => {
              contextId(result?.runId); jobStatus(p, worker, result, result.runId);
              rememberGoalRun(result.runId);
              worker.status = copy(result); await save(p);
              if (isClosing() || worker.stopRequested) return await refreshWorker(p, worker, true, isClosing() ? { force: true } : undefined);
              return result;
            }, async error => {
              if (error && typeof error === 'object' && typeof error.runId === 'string') {
                rememberGoalRun(error.runId);
                worker.start.state = 'unknown'; worker.start.error = code(error);
                await save(p).catch(() => {});
                if (isClosing() || worker.stopRequested) await refreshWorker(p, worker, true, isClosing() ? { force: true } : undefined).catch(() => {});
              }
              throw error;
            }));
            const result = await bounded(job); worker.start = { state: jobUnsettled(result) ? 'started' : 'settled', runId: result.runId }; await save(p);
            if (!isClosing() && worker.start.runId === result.runId && admissionCanFollow(p, worker, result.runId)) {
              const goal = goals.monitorLifecycle(p.meta.projectId);
              if (goal === null) monitorWorkerStarts.set(worker, { runId: result.runId, order: nextMonitorActivation() });
              // A main/worker admission can renew tracking on any project that was not explicitly unfollowed.
              if ((goal === null || ['active', 'paused', 'stopped', 'completed'].includes(goal?.state)) && dashboardFollowPermits(p) && !lookupWorkspaceGrant(p)) {
                await renewFollowAfterStart(p, worker, result.runId, goal?.state === 'active' ? goal.activation?.order ?? null : null);
              }
              if (goal === null) publisher?.notify(p.meta.projectId); // A very short run can settle before admission returns.
            }
            goals.clearWorkerEvents?.(p.meta.projectId, worker.workerId);
            return copy(result);
          } catch (error) {
            if (error && typeof error === 'object' && !('runId' in error)
              && (error === admissionError || error === backendRejection && (START_REJECTIONS.has(error.code) || research.isWorkerAdmissionRejection?.(error) === true))) {
              await save(p, meta => {
                const w = findStartWorker(meta);
                if (!w) return;
                w.start = { ...copy(priorStart), error: code(error) };
                w.stopRequested = w.stopRequested || priorStopRequested || false;
                w.stopForce = w.stopForce || priorStopForce || false;
              });
              if (worker.lastRun && (isClosing() || worker.stopRequested)) await refreshWorker(p, worker, true, isClosing() ? { force: true } : undefined).catch(() => {});
              throw error;
            }
            if (error && typeof error === 'object' && typeof error.runId === 'string') { rememberGoalRun(error.runId); }
            const markUnknown = meta => {
              const w = findStartWorker(meta);
              if (w) w.start = { ...w.start, state: 'unknown', error: code(error) };
            };
            await save(p, markUnknown).catch(() => { markUnknown(p.meta); p.persistenceFailed = true; });
            if (worker.start.runId && (isClosing() || worker.stopRequested)) await refreshWorker(p, worker, true, isClosing() ? { force: true } : undefined).catch(() => {});
            throw error;
          }
        }, worker.workerId);
      },
    });
  }

  function runOwner(meta, runId) {
    const rows = workersOf(meta);
    check((meta.extraWorkers === undefined || Array.isArray(meta.extraWorkers)) && Array.isArray(rows)
      && rows.every(w => Array.isArray(w?.runs)), 'PROJECT_WORKER_MISMATCH');
    const matches = rows.flatMap(w => w.runs.filter(id => id === runId).map(() => w.workerId));
    const valid = meta.schemaVersion === 2 ? isResearcherId : isProjectWorkerId;
    check(matches.length === 1 && valid(matches[0]), 'PROJECT_WORKER_MISMATCH');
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
    let bound;
    const guard = () => {
      openForBusiness();
      const { creator, creatorRejected, main } = p.meta;
      check(projects.get(projectId) === p && p.meta.projectId === projectId && !creatorRejected
        && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath
        && ctx?.sessionPath === callerPath, changedCode);
      if (bound) check(main?.sessionId === bound.sessionId && main?.agentId === bound.agentId, changedCode);
    };
    const actor = await authorizeRecoveryActor(p, ctx, guard);
    if (actor === 'main') bound = { sessionId: p.meta.main.sessionId, agentId: p.meta.main.agentId };
    if (p.meta.schemaVersion === 2) check(actor === 'creator', 'PROJECT_OWNER_DENIED');
    guard();
    return { p, guard };
  }

  function readWorkerDiagnostic(projectId, runId) {
    const read = research.readProjectWorkerDiagnostic ?? research.projectWorkerDiagnostic;
    check(typeof read === 'function', 'PROJECT_DOCTOR_RUN_UNAVAILABLE');
    return bounded(read(projectId, runId));
  }

  async function recheck(args, ctx) {
    const named = Object.hasOwn(args ?? {}, 'researcher');
    const keys = ['projectId', named ? 'researcher' : 'workerId', 'runId'];
    fields(args, keys);
    check([Object.prototype, null].includes(Object.getPrototypeOf(args)) && Reflect.ownKeys(args).length === keys.length
      && keys.every(key => Object.getOwnPropertyDescriptor(args, key)?.enumerable === true
        && Object.hasOwn(Object.getOwnPropertyDescriptor(args, key), 'value')), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(args.projectId), runId = contextId(args.runId), researcher = args.researcher;
    const { p, guard } = await recoveryAccess(projectId, ctx, 'PROJECT_RECHECK_CHANGED');
    check((p.meta.schemaVersion === 2) === named, 'PROJECT_WORKER_MISMATCH');
    const workerId = runOwner(p.meta, runId);
    if (named) {
      const run = await readWorkerDiagnostic(projectId, runId);
      check(run?.projectId === projectId && run.runId === runId && run.workerId === workerId && run.mode === 'project-worker'
        && researcher && run.researcher === researcher, 'PROJECT_WORKER_MISMATCH');
    } else check(workerId === contextId(args.workerId), 'PROJECT_WORKER_MISMATCH');
    const membership = () => {
      guard();
      check(runOwner(p.meta, runId) === workerId, 'PROJECT_WORKER_MISMATCH');
    };
    membership();
    check(typeof research.projectWorkerRecheck === 'function', 'PROJECT_RECHECK_UNAVAILABLE');
    const result = await research.projectWorkerRecheck({ projectId, workerId, runId }, { guard: membership });
    if (!named) return result;
    const { workerId: _, ...receipt } = result;
    return { ...receipt, researcher };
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
      runs: outcome.runs.map(({ view, workerId, ...row }) => p.meta.schemaVersion === 2
        ? { ...row, researcher: view?.researcher ?? null } : { workerId, ...row }),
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
    for (const worker of workersOf(p.meta)) {
      const runId = worker.lastRun;
      const history = deferHistoricalWork && workerRunsStartedHere.get(worker) !== runId;
      try { await refreshWorker(p, worker, false, { guard: openForBusiness, history }); }
      catch (error) { openForBusiness(); if (worker.lastRun === runId) worker.statusError = code(error); }
      openForBusiness();
    }
    return view(p);
  }

  function validWorkers(meta, workers) {
    if (meta.schemaVersion === 2) return Array.isArray(meta.researchers)
      && new Set(workers.map(w => w.workerId)).size === workers.length
      && workers.every(w => isResearcherId(w.workerId) && workerRecordValid(w, w.workerId));
    return isProjectWorkerCount(workers.length) && workers.every((worker, i) => workerRecordValid(worker, PROJECT_WORKER_IDS[i]));
  }

  // Same all-worker set used by stop/complete; no Host reads or record writes.
  function captureWorkerStopScope({ projectId }) {
    const p = get(projectId), meta = p.meta, workers = workersOf(meta);
    const stamp = () => json({ meta: p.meta, control: p.control, jobs: p.jobs.size, failed: p.persistenceFailed });
    const before = stamp();
    check(!isClosing() && p.meta.projectId === projectId && validWorkers(meta, workers)
      && (!Object.hasOwn(p.meta, 'extraWorkers') || Array.isArray(p.meta.extraWorkers)), 'PROJECT_STOP_SCOPE_INVALID');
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

  function observeWorkerStopScope({ projectId, goalId, main, scope, disposeCheck = false }) {
    const p = get(projectId), meta = p.meta, binding = meta.main;
    // The receipt owns the run IDs. Only a committed handoff can change the
    // session used to guard this synchronous observation of those same IDs.
    if (main.sessionId !== binding?.sessionId) {
      check(inspectMainHandoff({ projectId, goalId, main })?.state === 'committed', 'WORKER_STOP_PROJECT_CHANGED');
      main = { ...binding };
    }
    const stamp = () => json({ meta: p.meta, control: p.control, jobs: p.jobs.size, failed: p.persistenceFailed });
    const before = stamp();
    const guard = () => check((!isClosing() || isDisposeScopeObservation() && disposeCheck === true) && !p.persistenceFailed && get(projectId) === p && p.meta === meta && meta.projectId === projectId
      && meta.main === binding && ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(key => binding?.[key] === main?.[key])
      && before === stamp(), 'WORKER_STOP_PROJECT_CHANGED');
    guard();
    const workers = workersOf(meta), runId = value => typeof value === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(value);
    const allRuns = workers.flatMap(worker => Array.isArray(worker?.runs) ? worker.runs : []);
    const refsValid = new Set(allRuns).size === allRuns.length && validWorkers(meta, workers) && meta.state === 'ready' && binding?.state === 'ready' && binding.identityConfirmed === true
      && (!Object.hasOwn(meta, 'extraWorkers') || Array.isArray(meta.extraWorkers))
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

  async function deliverWorkerStop(p, worker, runId, version) {
    const current = () => worker.start.runId === runId && worker.lastRun === runId && workerStopVersion.get(worker) === version;
    if (!runId || !current() || (!isClosing() && !worker.stopRequested)) return;
    try {
      return await refreshWorker(p, worker, true, {
        force: isClosing() || worker.stopForce === true,
        guard: () => check(current(), 'PROJECT_WORKER_MISMATCH'),
      });
    } catch (error) {
      if (current()) worker.statusError = code(error);
      // A failed stop is not a failed launch; a newer force request may already have settled it.
      if (worker.status?.runId === runId) return worker.status;
    }
  }

  async function requestWorkerStops(p, targets, force, { all = false } = {}) {
    // Split delivery at publication of the run ID, before either side awaits persistence.
    // A pending start owns its late receipt; lastRun may still be its predecessor.
    const version = ++stopVersionSeq, known = [];
    const targetIds = new Set();
    for (const worker of targets) {
      targetIds.add(worker.workerId);
      workerStopVersion.set(worker, version);
      if (worker.start.runId) known.push([worker, worker.start.runId]);
    }
    const applyStop = meta => {
      const rows = all ? workersOf(meta) : workersOf(meta).filter(w => targetIds.has(w.workerId));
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
    for (const [worker, runId] of known) await deliverWorkerStop(p, worker, runId, version);
  }

  async function stop(args, ctx) {
    fields(args, ['projectId', 'workerId', 'force'], ['projectId']); workerOf(args);
    check(!Object.hasOwn(args, 'force') || typeof args.force === 'boolean', 'PROJECT_INVALID_INPUT');
    const p = get(args.projectId); await authorize(p, ctx); openForBusiness();
    check(!p.recoveringSetup, 'PROJECT_CONTROL_BUSY');
    check(p.meta.schemaVersion !== 2, 'POOL_LEGACY_DENIED');
    // Omitted workerId stops every worker (Danus `stop <project>`); Goal stop/complete rely on this.
    const all = args.workerId === undefined;
    const targets = all ? workersOf(p.meta) : [workerFor(p, args)];
    await requestWorkerStops(p, targets, args.force, { all });
    return view(p);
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

  async function workerModels(args, ctx) {
    fields(args, ['projectId', 'offset', 'limit'], ['projectId']);
    const projectId = contextId(args.projectId);
    if (Object.hasOwn(args, 'offset')) check(Number.isSafeInteger(args.offset) && args.offset >= 0, 'PROJECT_INVALID_INPUT');
    if (Object.hasOwn(args, 'limit')) check(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 64, 'PROJECT_INVALID_INPUT');
    const p = get(projectId), captured = mainIdentity(p.meta.main);
    const guard = () => {
      live(p); check(get(projectId) === p && p.meta.projectId === projectId, 'PROJECT_NOT_FOUND'); ready(p);
      check(sameMain(p.meta.main, captured), 'PROJECT_MAIN_DENIED');
    };
    guard(); await bounded(authorize(p, ctx, true, guard, { readOnly: true })); guard();
    check(p.meta.schemaVersion !== 2, 'POOL_LEGACY_DENIED');
    const catalog = await bounded(sdk.models.listAvailable()); guard();
    const saved = await bounded(profiles.getRoleModel('worker')); guard();
    let capabilities = null;
    if (typeof sdk.capabilities?.get === 'function') {
      try { capabilities = await bounded(sdk.capabilities.get({})); } catch { capabilities = null; }
    }
    guard();
    const options = projectWorkerModels(catalog, saved, capabilities);
    await bounded(authorize(p, ctx, true, guard, { readOnly: true })); guard();
    return { projectId, ...workerModelPage(options, args.offset, args.limit) };
  }

  async function isAnyWorkerBusy(p) {
    if (p.coreBusy || hasRecord(p.records, coreUnsettled)) return true;
    for (const w of workersOf(p.meta)) {
      if (['pending', 'unknown'].includes(w.start?.state)) return true;
      if (w.lastRun) {
        let st = w.status;
        if (!st || jobUnsettled(st) || w.start?.state === 'started') {
          try {
            st = await refreshWorker(p, w);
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
    workerRunsStartedHere,
    workerStopVersion,
    waitingForPublication,
    monitorWorkerStarts,
    control, withCoreControlGate, priorPublication, requestWorkerStops,
    jobStatus,
    refreshWorker,
    historicalRunRefs,
    prepareWorkerAdmission,
    assign,
    setMaxRounds,
    configureWorkers,
    start,
    verificationReads,
    readWorkerDiagnostic,
    recheck,
    reconcileRuns,
    status,
    captureWorkerStopScope,
    observeWorkerStopScope,
    deliverWorkerStop,
    stop,
    stopWorkersInternal,
    workerModels,
    isAnyWorkerBusy,
  });
}
