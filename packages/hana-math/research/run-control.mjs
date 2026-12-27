import { view } from './run-view.mjs';
import { exactAssignment, confirmAssignment } from './assignment.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { workerDisplayTitle, DEFAULT_WORKER_DISPLAY_TITLE } from '../worker-selection.mjs';
import { isResearcherId } from '../project-workers.mjs';
import { extractSnippet } from '../session-naming.mjs';
import { ROLE_TOOL_MODES } from '../profile-service.mjs';
import { MAX_TIMER_SECONDS, normalizeResearchWorkerPolicy, readResearchExecutionPolicy } from '../worker-policy.mjs';
import { contextId } from '../context-service.mjs';
import { assertResearchOwner } from '../research-bindings.mjs';
import { factPageOptions, validateFactPage, isCanonicalFact } from '../fact-page.mjs';
import {
  HANDLER,
  trackOperation,
  BASE,
  ACTIVE,
  ROLES,
  SETUP_CAPABILITIES,
  FID,
  copy,
  object,
  failure,
  check,
  fields,
  text,
  taskReceipt,
  encoded,
  canonical,
  errorInfo,
  runtimeUnconfirmed,
  taskFailure,
  bounded,
  candidatePending,
  pathOf,
  runtime,
  coordinatorBusy,
  markRuntimeCleanup,
  clearRuntimeCleanup,
  disposeCore,
  tracked,
  submissionHistory,
  assertWorkerAdmission,
  workerReadyForAssignment,
  priorJournalReadSettled,
} from './primitives.mjs';

// Handlers issue and consume a single in-memory schedule permit per run.
// A restored record has no permit and cannot start a new pipeline.
export function createRunControl({
  sdk, store, contexts, profiles, createCore, isDisposed, objectiveContext, pipeline,
  runs, remember, readPriorRun, persist, ensure, owned, projectWorker,
  prepareObjectiveRecovery, consumeProjectAdmission, confirmGlobalResearchIdle,
  notifyIfSettled, inGracefulRound, unschedule, step, terminate, roleToolStatus, assertProjectNotSupersededOnDisk,
}) {
  let configuring = false;
  const workerAdmissionRejections = new WeakSet();

  async function launch(context) {
    const id = context?.input?.runId, nonce = context?.input?.nonce;
    const r = runs.get(id), permit = r?.launchPermit;
    if (isDisposed() || context?.kind !== 'schedule' || !r || !permit || permit.nonce !== nonce || r.promise || !ACTIVE.has(r.meta.state) || r.meta.deadlineAt !== null && Date.now() >= r.meta.deadlineAt) return { status: 'ignored' };
    delete r.launchPermit;
    if (typeof context.scheduleId === 'string' && context.scheduleId) {
      permit.dispatchedId = context.scheduleId;
      r.scheduleIds.add(context.scheduleId);
    }
    // This continuation inherits the formal App-scope handler, not a tool call token.
    r.pipelinePending = true;
    r.promise = Promise.resolve().then(async () => {
      if (!r.scheduleIds.size) await permit.receipt;
      ensure(r);
      for (const sid of [...r.scheduleIds]) await tracked(r, unschedule(r, sid));
      ensure(r);
      check(!r.meta.cleanupPending && !r.scheduleIds.size, 'SCHEDULE_CLEANUP_UNCONFIRMED');
      await pipeline(r);
    })
      .catch((e) => terminate(r, 'failed', e)).finally(() => { r.pipelinePending = false; notifyIfSettled(r); });
    r.promise.catch(() => {});
    return { status: 'started', runId: id };
  }

  async function run(input, context) {
    encoded(input); fields(input, ['problem', 'operatorProfile', 'workerTask', 'timeoutSeconds'], ['problem']); text(input.problem);
    for (const key of ['operatorProfile', 'workerTask']) if (input[key] !== undefined) text(input[key]);
    check(typeof context?.callToken === 'string' && context.callToken && typeof context.sessionPath === 'string' && context.sessionPath, 'CALLER_UNBOUND');
    await confirmGlobalResearchIdle();
    return startAdmitted(admit(input, context), context);
  }

  function isWorkerAdmissionRejection(error) { return !!error && typeof error === 'object' && workerAdmissionRejections.has(error); }

  async function workerAdmission(input, options) {
    fields(options, ['assertAdmission', 'assertDispatch', 'displayTitle', 'refinementScope', 'privateAssignment'], []);
    check(options.assertAdmission === undefined || typeof options.assertAdmission === 'function', 'INVALID_ADMISSION_GUARD');
    check(options.assertDispatch === undefined || typeof options.assertDispatch === 'function', 'INVALID_ADMISSION_GUARD');
    const hasDisplayTitle = Object.hasOwn(options, 'displayTitle');
    check(!hasDisplayTitle || typeof options.displayTitle === 'string', 'INVALID_INPUT');
    const displayTitle = hasDisplayTitle ? workerDisplayTitle(options.displayTitle) : undefined;
    let refinementScope;
    if (Object.hasOwn(options, 'refinementScope') && options.refinementScope !== undefined && options.refinementScope !== null) {
      const rs = copy(options.refinementScope);
      check(object(rs) && typeof rs.branchId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rs.branchId)
        && Array.isArray(rs.allowedFactIds) && rs.allowedFactIds.every((f) => typeof f === 'string' && FID.test(f))
        && (rs.forbiddenFactIds === undefined || Array.isArray(rs.forbiddenFactIds) && rs.forbiddenFactIds.every((f) => typeof f === 'string' && FID.test(f)))
        && typeof rs.taskId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(rs.taskId),
        'INVALID_INPUT');
      refinementScope = {
        branchId: rs.branchId,
        taskId: rs.taskId,
        allowedFactIds: [...new Set(rs.allowedFactIds)],
        forbiddenFactIds: [...new Set(rs.forbiddenFactIds ?? [])],
      };
    }
    encoded(input);
    fields(input, refinementScope ? ['projectId', 'workerId', 'timeoutSeconds', 'workerPolicy'] : ['projectId', 'workerId'],
      refinementScope ? ['projectId', 'workerId', 'workerPolicy'] : ['projectId', 'workerId']);
    contextId(input.projectId); contextId(input.workerId);
    const a = options.privateAssignment;
    check(a && isResearcherId(input.workerId) && a.selection?.source === 'private-pool'
      && a.selection.role === 'worker' && a.selection.romanName === a.romanName && /^run-[a-f0-9-]{36}$/.test(a.attempt)
      && (refinementScope ? a.kind === 'refinement' && a.objectiveId === undefined
        && a.branchId === refinementScope.branchId && a.taskId === refinementScope.taskId
        : a.kind === 'goal' && typeof a.objectiveId === 'string' && a.objectiveId.trim()), 'POOL_ASSIGNMENT_INVALID');
    const runInput = copy(input);
    const { selection: workerSelection, ...privateAssignment } = copy(a);
    const expected = { ...runInput, runId: privateAssignment.attempt, privateAssignment, assignmentVersion: privateAssignment.version };
    await assertProjectNotSupersededOnDisk(runInput.projectId);
    check(typeof contexts.prepareProjectWorkspace === 'function', 'DEPENDENCY_MISSING');
    await confirmAssignment(sdk, expected, { startup: true });
    await exactAssignment(store, expected, store.absolute(`context/projects/${runInput.projectId}/workers/${runInput.workerId}`),
      () => assertWorkerAdmission(options.assertAdmission));
    return { runInput, workerSelection, displayTitle, refinementScope,
      privateAssignment, assertAdmission: options.assertAdmission };
  }

  async function startWorkerRun(input, context, options = {}) {
    let admitted;
    try {
      const { runInput, ...worker } = await workerAdmission(input, options);
      assertWorkerAdmission(options.assertDispatch);
      admitted = admit(runInput, context, worker);
    } catch (error) {
      if (error && typeof error === 'object') workerAdmissionRejections.add(error);
      throw error;
    }
    return startAdmitted({ ...admitted, assertDispatch: options.assertDispatch }, context);
  }

  // Trusted Project hook. The first pass can corroborate an interrupted run
  // for Goal readiness without a token. Only a fresh call by the bound Main
  // may exercise the returned one-shot continuation and create a session task.
  async function recoverObjective(lease, { guard, actor, main, goalId, generation }) {
    check(typeof guard === 'function' && !lease.stopping && lease.state === 'started', 'POOL_DECISION_STALE');
    assertWorkerAdmission(guard);
    const prior = await prepareObjectiveRecovery(lease, guard, m => {
      const a = m.privateAssignment;
      check(a.actor === actor && m.owner?.sessionId === actor && a.goalId === goalId && a.generation === generation,
        'POOL_DECISION_STALE');
    });
    if (!prior) return null;
    const m = prior.meta, a = m.privateAssignment;
    await confirmAssignment(sdk, m, { startup: true });
    await exactAssignment(store, m, store.absolute(`context/projects/${m.projectId}/workers/${m.workerId}`), guard);
    await objectiveContext(a);
    const messages = [];
    for (const id of m.inbox) messages.push([id, await store.read(pathOf(prior, `inbox/${id}.txt`))]);
    assertWorkerAdmission(guard);
    let claimed = false;
    return async (attempt, selection, ctx, assertAdmission) => {
      check(!claimed && attempt !== m.runId && ctx?.sessionPath === main.sessionPath && typeof assertAdmission === 'function', 'POOL_DECISION_STALE');
      claimed = true;
      const { runInput, ...worker } = await workerAdmission({ projectId: m.projectId, workerId: m.workerId }, {
        privateAssignment: { ...a, attempt, selection, actor: main.sessionId, generation: main.generation },
        assertAdmission, ...(m.displayTitle && { displayTitle: m.displayTitle }),
      });
      const admitted = admit(runInput, ctx, worker);
      Object.assign(admitted.r.meta, { replacesRunId: m.runId, standbyReason: m.standbyReason, inbox: [...m.inbox] });
      return startAdmitted(admitted, ctx, messages);
    };
  }

  async function checkWorkerRunRef(base, projectId, workerId) {
    let ref;
    try { ref = await store.readJson(`${base}/run-ref.json`); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    check(object(ref) && Object.keys(ref).length === 4 && ref.schemaVersion === 1
      && ref.projectId === projectId && ref.workerId === workerId, 'WORKER_RUN_REF_INVALID');
    contextId(ref.runId);
    // Read the authoritative record even if a cached runtime is available. An
    // unreadable/missing journal is not evidence that its worker is idle.
    const meta = await store.readJson(`${BASE}/${ref.runId}/run.json`);
    check(meta?.runId === ref.runId && meta.mode === 'project-worker'
      && meta.projectId === projectId && meta.workerId === workerId, 'WORKER_RUN_REF_INVALID');
    let previous = runs.get(ref.runId);
    if (!previous) {
      previous = await readPriorRun(ref.runId, (m) => check(m?.runId === ref.runId && m.mode === 'project-worker'
        && m.projectId === projectId && m.workerId === workerId, 'WORKER_RUN_REF_INVALID'));
    }
    check(previous && canonical(meta) === canonical(previous.meta), 'WORKER_RUN_REF_INVALID');
    check(workerReadyForAssignment(previous), 'WORKER_BUSY');
  }

  function admit(input, context, worker) {
    const projectWorker = !!worker;
    const { assertAdmission, workerSelection, displayTitle, refinementScope, privateAssignment } = worker ?? {};
    const timeout = input.timeoutSeconds ?? (projectWorker ? null : 900);
    const maxTimeout = projectWorker ? MAX_TIMER_SECONDS : 900;
    check(projectWorker && timeout === null && !Object.hasOwn(input, 'timeoutSeconds') || Number.isInteger(timeout) && timeout >= 60 && timeout <= maxTimeout, 'INVALID_TIMEOUT');
    const executionPolicy = refinementScope ? readResearchExecutionPolicy({
      mode: 'research-rounds',
      workerPolicy: normalizeResearchWorkerPolicy(input.workerPolicy), totalTimeoutSeconds: timeout,
    }) : undefined;
    check(typeof context?.callToken === 'string' && context.callToken && typeof context.sessionPath === 'string' && context.sessionPath, 'CALLER_UNBOUND');
    assertWorkerAdmission(assertAdmission);
    check(!isDisposed(), 'RECOVERY_BLOCKED');
    check(!configuring, 'CONFIGURATION_BUSY');
    if (projectWorker) {
      consumeProjectAdmission(input.projectId);
      check(![...runs.values()].some((r) => r.meta.mode !== 'project-worker' && r.meta.projectId === input.projectId), 'LEGACY_PROJECT_FORBIDDEN');
      check(![...runs.values()].some((r) => r.meta.mode !== 'project-worker' && coordinatorBusy(r)), 'RUN_BUSY');
      check(![...runs.values()].some((r) => r.meta.mode === 'project-worker' && r.meta.projectId === input.projectId
        && r.meta.workerId === input.workerId && !workerReadyForAssignment(r)), 'WORKER_BUSY');
    } else check(![...runs.values()].some(coordinatorBusy), 'RUN_BUSY');
    const runId = privateAssignment?.attempt ?? `run-${randomUUID()}`;
    check(!runs.has(runId), 'RUN_BUSY');
    const taskPreview = projectWorker ? undefined : extractSnippet(input.workerTask || input.problem, 36);
    const r = runtime({
      schemaVersion: privateAssignment ? 2 : 1, runId,
      ...(privateAssignment && { privateAssignment, assignmentVersion: privateAssignment.version }),
      ...(privateAssignment?.objectiveId && { standbyReason: null, stopRequested: false, inbox: [] }),
      ...(projectWorker ? { mode: 'project-worker', workerId: input.workerId, ...(refinementScope ? { refinementScope: copy(refinementScope) } : {}) } : {}),
      ...(displayTitle ? { displayTitle } : {}),
      ...(taskPreview ? { taskPreview } : {}),
      projectId: projectWorker ? input.projectId : null, taskId: null, owner: null, state: 'queued', phase: 'queued', round: 0, createdAt: Date.now(), deadlineAt: timeout === null ? null : Date.now() + timeout * 1000,
      ...(refinementScope ? { executionPolicy, roundDeadlineAt: null, consecutiveFailures: 0, lastRoundOutcome: null, stopRequested: false } : {}),
      finalizing: false, cleanupPending: false, indeterminate: false, abortOutcome: 'not-requested', cleanupErrors: [], error: null, taskCreatePending: false, schedulePending: false,
      ...(workerSelection ? { selections: { worker: copy(workerSelection) } } : {}),
      scheduleIds: [], sessions: [], submissions: [], candidateSettlement: null, submissionDiagnostics: submissionHistory(), verifiedFactIds: [], delivery: { state: 'pending', delivered: false },
    });
    r.assertAdmission = assertAdmission; // Process-local trusted callback; never part of input/meta or recovery.
    r.admissionPending = true; remember(r);
    return { r, input, timeout };
  }

  async function startAdmitted({ r, input, timeout, assertDispatch }, context, messages = []) {
    const { runId, displayTitle, privateAssignment } = r.meta;
    const projectWorker = r.meta.mode === 'project-worker';
    if (timeout !== null) r.timer = setTimeout(() => { void terminate(r, 'failed', failure('DEADLINE_EXCEEDED')); }, timeout * 1000);
    try {
      await store.mkdir(`${BASE}/${runId}`, true); await store.write(pathOf(r, 'input.json'), encoded(input));
      for (const [id, bytes] of messages) await store.write(pathOf(r, `inbox/${id}.txt`), bytes);
      await persist(r);
      if (projectWorker) {
        const base = `context/projects/${input.projectId}/workers/${input.workerId}`;
        // ProjectService prepares and assigns this logical worker first. Never
        // bootstrap a timed workspace or rewrite its task during admission.
        const receipt = await step(r, () => store.readJson(`${base}/project-workspace.json`));
        check(receipt?.scope === 'logical-worker' && receipt.state === 'ready' && receipt.projectId === input.projectId
          && receipt.workerId === input.workerId && receipt.role === 'worker' && receipt.verificationId === null
          && !Object.hasOwn(receipt, 'runId') && receipt.cwd === store.absolute(base), 'WORKSPACE_MISMATCH');
        await step(r, () => checkWorkerRunRef(base, input.projectId, input.workerId));
        assertWorkerAdmission(r.assertAdmission);
        await step(r, () => store.write(`${base}/run-ref.json`, encoded({
          schemaVersion: 1, projectId: input.projectId, workerId: input.workerId, runId,
        }), true));
      }
      r.meta.taskCreatePending = true; await persist(r);
      const taskPromise = tracked(r, Promise.resolve().then(() => {
        try { assertWorkerAdmission(assertDispatch ?? r.assertAdmission); }
        catch (error) { r.meta.taskCreatePending = false; throw error; } // No SDK request was issued.
        const label = projectWorker ? `${privateAssignment.romanName} · ${displayTitle ?? DEFAULT_WORKER_DISPLAY_TITLE}` : 'Math bounded research';
        return sdk.tasks.create({ scope: 'session', callToken: context.callToken, handlerKey: HANDLER, label, delivery: 'next-step', metadata: { researchRunId: runId } });
      }).then(async (task) => {
        check(task?.pluginId === 'hana-math' && task.scope === 'session' && task.delivery === 'next-step' && typeof task.taskId === 'string' && typeof task.parentSessionId === 'string' && task.parentSessionId && task.parentSessionPath === context.sessionPath && (!privateAssignment || task.parentSessionId === privateAssignment.actor), 'OWNER_UNCONFIRMED');
        r.meta.taskId = task.taskId; r.meta.owner = { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath }; r.meta.taskCreatePending = false; await persist(r);
        if (!ACTIVE.has(r.meta.state)) { taskReceipt(await bounded(sdk.tasks.fail(task.taskId, taskFailure(r.meta, 'LATE_TASK_CREATE'))), task.taskId, 'failed'); await persist(r); }
        return task;
      }));
      await bounded(taskPromise); ensure(r);
      const permit = { nonce: randomBytes(24).toString('hex') }; r.launchPermit = permit;
      r.meta.schedulePending = true; await persist(r);
      const scheduling = tracked(r, Promise.resolve().then(() => {
        try { assertWorkerAdmission(r.assertAdmission); }
        catch (error) { r.meta.schedulePending = false; throw error; } // No SDK request was issued.
        return sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt: Date.now(), payload: { runId, nonce: permit.nonce }, label: 'Math research once' });
      }).then(async (schedule) => {
        check(typeof schedule?.scheduleId === 'string' && schedule.scheduleId && schedule.scope === 'app' && schedule.handlerKey === HANDLER && schedule.pluginId === 'hana-math', 'SCHEDULE_UNCONFIRMED');
        r.meta.schedulePending = false;
        // An early dispatch owns this ID even after its removal has completed.
        if (permit.dispatchedId === schedule.scheduleId) return persist(r);
        if (!ACTIVE.has(r.meta.state)) return unschedule(r, schedule.scheduleId);
        r.scheduleIds.add(schedule.scheduleId); r.meta.scheduleIds = [...r.scheduleIds];
        check(!permit.dispatchedId, 'SCHEDULE_UNCONFIRMED');
        await persist(r);
      }));
      permit.receipt = bounded(scheduling);
      await permit.receipt; return view(r);
    } catch (e) {
      const closing = terminate(r, 'failed', e);
      if (privateAssignment?.objectiveId && !r.meta.taskId && !r.pending.size) await closing;
      throw Object.assign(e, { runId, taskId: r.meta.taskId });
    }
    finally { r.admissionPending = false; notifyIfSettled(r); }
  }

  async function stopRun(r) {
    try { await bounded(terminate(r, 'stopped', failure('EXPLICIT_STOP'))); }
    catch (e) { if (e.code !== 'CONTROL_TIMEOUT') throw e; }
    // A slow cleanup continues in its tracked promise; never claim confirmed abort.
    return view(r);
  }

  async function stopProjectWorker(projectId, runId, options = {}) {
    fields(options, ['force', 'withdraw'], []);
    for (const value of Object.values(options)) check(typeof value === 'boolean', 'INVALID_INPUT');
    const r = projectWorker(projectId, runId);
    check(!r.deferredHistory, 'PROJECT_HISTORY_UNCONFIRMED');
    if (options.force && coordinatorBusy(r)) r.gracefulRound = null;
    if (r.meta.privateAssignment?.objectiveId && !options.force && ACTIVE.has(r.meta.state) && !r.meta.finalizing) {
      // Capture this before waking the controller, which starts its own cleanup.
      const waitForExit = options.withdraw && !r.operations.size && !r.pending.size;
      r.meta.stopRequested = true;
      if (options.withdraw) r.withdrawRequested = true;
      r.wakeDelay?.();
      await bounded(persist(r));
      if (!r.pipelinePending) return stopRun(r);
      if (waitForExit) await bounded(r.promise);
      return view(r);
    }
    if (r.meta.executionPolicy && !options.force && ACTIVE.has(r.meta.state) && !r.meta.finalizing) {
      const scope = r.roundScope;
      if (r.meta.stopRequested !== true && inGracefulRound(r, scope)) {
        r.gracefulRound = { scope, round: r.meta.round, normalBoundary: false };
      }
      r.meta.stopRequested = true; r.wakeDelay?.();
      await bounded(persist(r));
      if (!r.roundScope) void terminate(r, 'stopped', failure('EXPLICIT_STOP'));
      return view(r);
    }
    return stopRun(r);
  }

  async function setupStatus(runId, context) {
    const r = await owned(runId, context);
    const roles = [];
    for (const role of ROLES) {
      try { roles.push(await bounded(roleToolStatus(r, role))); }
      catch (error) { roles.push({ role, error: errorInfo(error) }); }
    }
    let rows = [], capabilityError = null;
    try {
      check(typeof sdk.capabilities?.get === 'function', 'CAPABILITY_STATUS_UNAVAILABLE');
      const value = await bounded(sdk.capabilities.get({}));
      check(value && !value.error && value.ok !== false && Array.isArray(value.capabilities), 'CAPABILITY_STATUS_INVALID');
      rows = value.capabilities;
    } catch (error) { capabilityError = errorInfo(error); }
    const capabilities = SETUP_CAPABILITIES.map((capability) => {
      const matches = rows.filter((row) => row?.capability === capability);
      const row = matches.length === 1 ? matches[0] : null;
      const valid = row && ['always', 'session', 'denied', 'not_asked'].includes(row.status) && ['hard', 'advisory'].includes(row.enforcement);
      return { capability, status: valid ? row.status : 'unknown', enforcement: valid ? row.enforcement : 'unknown' };
    });
    return { runId, roles, capabilities, capabilityError, sessionEffect: 'new-session-required' };
  }

  async function setToolMode(runId, role, toolMode, context) {
    const r = await owned(runId, context);
    check(ROLES.includes(role) && ROLE_TOOL_MODES.includes(toolMode), 'INVALID_INPUT');
    await confirmGlobalResearchIdle();
    check(!isDisposed() && !configuring, 'CONFIGURATION_BUSY');
    check(![...runs.values()].some((item) => coordinatorBusy(item) || ACTIVE.has(item.meta.state)
      || candidatePending(item.meta) || item.meta.finalizing || item.meta.cleanupPending || item.meta.runtimeCleanupPending || item.meta.indeterminate || item.meta.pendingMutations.length
      || item.meta.taskSettlementPending || item.meta.taskCreatePending || item.meta.coreTaskCreatePending || item.meta.coreTaskSettlementPending || item.meta.schedulePending
      || item.readCores.size || item.operations.size || item.pending.size), 'RESEARCH_UNSETTLED');
    configuring = true;
    let saved = null, attempted = false;
    try {
      const before = await roleToolStatus(r, role);
      check(typeof profiles.setRoleToolMode === 'function', 'ROLE_TOOL_MODE_UNAVAILABLE');
      // Keep the mutex until the actual host write settles, not merely a timeout.
      attempted = true;
      saved = await profiles.setRoleToolMode(role, before.agentId, toolMode);
      const latest = await roleToolStatus(r, role);
      check(latest.resolvedMode === toolMode, 'SAVE_NOT_CONFIRMED');
      return { runId, role, ...saved, status: latest };
    } catch (error) {
      return {
        runId, role, error: errorInfo(error), saved: false,
        applied: saved?.changed || Array.isArray(error?.applied) && error.applied.includes('tool_call_mode') ? ['tool_call_mode'] : [],
        writeState: saved?.saved ? 'confirmed' : ['not-attempted', 'confirmed', 'unconfirmed'].includes(error?.writeState) ? error.writeState : attempted ? 'unconfirmed' : 'not-attempted',
        sessionEffect: 'new-session-required',
      };
    } finally { configuring = false; }
  }

  async function stop(runId, context) {
    // Close admission for a live run without yielding to a tool continuation.
    let r = runs.get(runId);
    if (r) { assertResearchOwner(r.meta, context); check(!r.meta.privateAssignment, 'OWNER_DENIED'); }
    else r = await owned(runId, context);
    check(!r.deferredHistory, 'PROJECT_HISTORY_UNCONFIRMED');
    return stopRun(r);
  }

  async function result(runId, factId, context, options = {}) {
    const r = await owned(runId, context); check(!isDisposed(), 'DISPOSED'); check(!configuring, 'CONFIGURATION_BUSY');
    check(!r.deferredHistory || priorJournalReadSettled(r.meta), 'RUN_UNSETTLED');
    check(!candidatePending(r.meta) && !r.meta.runtimeCleanupPending, 'RUN_UNSETTLED');
    const list = factId === undefined || factId === null;
    options = factPageOptions(options, { factId: list ? undefined : factId, projectId: r.meta.projectId ?? undefined, code: 'INVALID_INPUT' });
    if (list && !r.meta.projectId) {
      check(!Object.hasOwn(options, 'cursor'), 'FACT_PAGE_UNPREPARED');
      return { runId, projectId: null, facts: [], page: null };
    }
    check(list || typeof factId === 'string' && FID.test(factId) && r.meta.projectId, 'INVALID_FACT_ID');
    check(!r.meta.finalizing && !r.meta.cleanupPending && !r.meta.runtimeCleanupPending && !r.meta.indeterminate, 'RUN_UNSETTLED');
    const operation = list ? 'fact_list_page' : 'fact_get';
    const binding = { projectId: r.meta.projectId, runId, role: 'main', author: r.meta.selections?.main?.agentId || 'research-result' };
    const core = createCore(); r.readCores.add(core);
    const reading = Promise.resolve().then(() => core.call(binding, operation, list ? options : { fact_id: factId }));
    const finishRead = trackOperation(r, reading);
    let value, primary = null, primaryInfo = null, cleanupError = null, output;
    const alreadyTerminal = !ACTIVE.has(r.meta.state);
    try {
      value = await reading;
      encoded(value);
      if (list) {
        output = { runId, projectId: r.meta.projectId, ...validateFactPage(value, r.meta.projectId, options) };
      } else {
        check(isCanonicalFact(value) && value.fact_id === factId && typeof value.markdown === 'string', 'FACT_RESULT_INVALID');
        output = { runId, projectId: r.meta.projectId, fact: { fact_id: value.fact_id, markdown: value.markdown, predecessors: value.predecessors } };
      }
    } catch (error) {
      primary = error; primaryInfo = errorInfo(error); // Freeze before dispose may restamp the same runtime Error.
      if (!alreadyTerminal && runtimeUnconfirmed(error)) {
        markRuntimeCleanup(r, error, core);
        try { await persist(r, { preserveRunError: true }); } catch { /* Preserve the read's primary; still dispose its owned handle. */ }
      }
    } finally {
      finishRead();
      try { await disposeCore(r, core, { recordOnRun: !alreadyTerminal }); }
      catch (error) {
        cleanupError = error;
        if (!alreadyTerminal) {
          r.meta.cleanupPending = true; r.meta.abortOutcome = 'unconfirmed'; r.meta.cleanupErrors.push(errorInfo(error));
        }
      }
    }
    clearRuntimeCleanup(r);
    const cleanup = { confirmed: !cleanupError, error: cleanupError ? errorInfo(cleanupError) : null };
    if (!alreadyTerminal) {
      r.meta.lastResultError = primary || cleanupError ? { primary: primaryInfo, cleanup } : null;
      try { await persist(r, { preserveRunError: true }); }
      catch (error) { if (!primary && !cleanupError) throw error; }
    }
    if (primary) {
      // Keep the original exception (including internal Core receipt data), but
      // expose only the frozen primary and the independent final dispose result.
      try { primary.runtime = primaryInfo.runtime; primary.resultCleanup = cleanup; } catch { /* immutable Error */ }
      throw primary;
    }
    if (cleanupError) { try { cleanupError.resultCleanup = cleanup; } catch { /* immutable Error */ } throw cleanupError; }
    return output;
  }

  return Object.freeze({
    launch,
    recoverObjective,
    run,
    isWorkerAdmissionRejection,
    startWorkerRun,
    stopProjectWorker,
    setupStatus,
    setToolMode,
    stop,
    result,
    isConfiguring: () => configuring,
  });
}
