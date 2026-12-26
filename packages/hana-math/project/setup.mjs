import { randomUUID, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeReferenceProjects } from '../project-references.mjs';
import { line } from '../messages.mjs';
import { renderOperatorProfile } from '../operator-interview.mjs';
import { extractProjectTitle, formatMainSessionTitle } from '../session-naming.mjs';
import {
  APP,
  BASE,
  HANDLER,
  TASK_ID,
  object,
  copy,
  failure,
  check,
  fields,
  text,
  json,
  code,
  isProjectSuperseded,
  startupSettled,
  validResearchMode,
  invocation,
} from './primitives.mjs';

export function taskReceipt(p, task) {
  check(task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step' && task.metadata?.projectId === p.meta.projectId
    && typeof task.taskId === 'string' && TASK_ID.test(task.taskId) && (!p.meta.taskId || task.taskId === p.meta.taskId)
    && task.parentSessionId === p.meta.creator?.sessionId && task.parentSessionPath === p.meta.creator?.sessionPath, 'PROJECT_TASK_UNCONFIRMED');
  return task;
}

export async function createProjectSetup({
  sdk, store, bounded, contexts, createMainSession, profiles, projects, freshProjects, wrap, save, location,
  live, track, openForBusiness, isClosing, paperCreatorGuard, externalCaller, orderedOperator,
  readOperatorAnswers, invalidateDashboardProjectAvailability, grantWorkspaceDashboard, startFromSetup,
  startupAccepted, failSetup, readRoster, kickoff, staffing, initializeObjectives, assertObjectiveReferences,
  revokeWorkspaceGrant,
}) {
  // Only a confirmed create receipt in this process can own cancellation.
  // Restoring project metadata never restores a setup abort permit.
  const setupAbortOwners = new Map();
  const dashboardSetupProofs = new WeakMap();
  function closeSetupAbort(p) {
    if (setupAbortOwners.get(p.meta.taskId)?.project === p) setupAbortOwners.delete(p.meta.taskId);
  }
  async function withSetupPermit(p, action) {
    // A claimed abort must resolve before we dispatch more setup work. Check
    // and invoke in the same turn so a new claim cannot slip past the fence.
    let owner;
    while ((owner = setupAbortOwners.get(p.meta.taskId))?.project === p && owner.checking) await owner.checking.catch(() => {});
    live(p); check(p.setupPermit, 'PROJECT_SETUP_INTERRUPTED');
    return action?.();
  }
  function unschedule(p, scheduleId) {
    const prior = p.scheduleCleanups.get(scheduleId);
    if (prior) return prior.promise;
    const cleanup = { removed: false, promise: null };
    p.scheduleCleanups.set(scheduleId, cleanup);
    const isScheduleMissing = error => ['NOT_FOUND', 'SCHEDULE_NOT_FOUND'].includes(error?.code)
      || (error?.code === 'APP_HOST_ERROR' && error?.message === 'schedule does not exist or is not accessible');
    cleanup.promise = track(p, Promise.resolve().then(async () => {
      p.meta.scheduleId = scheduleId;
      p.meta.scheduleCleanup = { state: 'pending', error: null, removed: false }; await save(p);
      let receipt;
      try { receipt = await sdk.tasks.unschedule(scheduleId); }
      catch (error) {
        if (!isScheduleMissing(error)) throw error;
        receipt = { ok: true, alreadyRemoved: true };
      }
      if (!receipt?.ok && isScheduleMissing(receipt?.error)) receipt = { ok: true, alreadyRemoved: true };
      check(receipt?.ok === true && !receipt.error, 'PROJECT_SCHEDULE_UNCONFIRMED');
      cleanup.removed = true;
      if (p.meta.scheduleId === scheduleId) p.meta.scheduleId = null;
      p.meta.scheduleCleanup = { state: 'confirmed', error: null, removed: true }; await save(p);
      return receipt;
    }).catch(async error => {
      if (p.scheduleCleanups.get(scheduleId) === cleanup) p.scheduleCleanups.delete(scheduleId);
      p.meta.scheduleCleanup = { state: 'failed', error: code(error), removed: cleanup.removed };
      await save(p).catch(() => {}); throw error;
    }));
    return cleanup.promise;
  }

  const setupResult = (projectId, startup) => ({ projectId, mainIdentityReady: true, startup, theoremEstablished: false });
  function confirmSetup(meta) {
    meta.taskSettlement = 'confirmed';
    delete meta.taskError;
  }
  function verifySetupCompletion(p, receipt, startup) {
    check(receipt.status === 'completed' && receipt.ok !== false && !receipt.error && receipt.handlerKey === HANDLER
      && isDeepStrictEqual(receipt.result, setupResult(p.meta.projectId, startup)), 'PROJECT_TASK_UNCONFIRMED');
  }
  async function readSetupTask(p) {
    const task = taskReceipt(p, await bounded(sdk.tasks.get(p.meta.taskId)));
    check(task.ok !== false && task.handlerKey === HANDLER && !Object.hasOwn(task, 'approvalId'), 'PROJECT_TASK_UNCONFIRMED');
    return task;
  }
  const setupTaskOpen = task => task.status === 'pending' || task.status === 'running';
  async function completeSetupTask(p, startup, guard, recheck) {
    const { taskId, projectId } = p.meta;
    // Consume the one permission to complete in the serialized project write.
    // A lost reply or a restart after this write permits readback only.
    const claim = () => {
      guard?.();
      check(p.meta.taskSettlement === 'not-sent', 'PROJECT_TASK_UNCONFIRMED');
    };
    await save(p, { taskSettlement: 'pending' }, claim, recheck ?? claim);
    guard?.();
    let receipt;
    try { receipt = await bounded(sdk.tasks.complete(taskId, setupResult(projectId, startup))); }
    catch { return readSetupTask(p); }
    return taskReceipt(p, receipt);
  }
  // Shutdown only observes the original task. A creator can finish an unsent completion.
  async function reconcileSetupTask(p, ctx, unavailable = 'PROJECT_TASK_UNCONFIRMED') {
    const m = p.meta, { projectId, taskId } = m;
    check(typeof taskId === 'string' && TASK_ID.test(taskId) && m.taskCreation === 'confirmed'
      && m.creator?.sessionId && m.creator.sessionPath && !m.creatorRejected && !Object.hasOwn(m, 'setupRecovery')
      && m.state === 'ready' && m.main?.identityConfirmed === true && startupSettled(m.startup?.state)
      && !p.jobs.has(p.setup), unavailable);
    const stable = ctx && paperCreatorGuard(p, ctx, 'PROJECT_RECOVERY_CHANGED');
    const guard = () => {
      stable?.();
      check(projects.get(projectId) === p && p.meta === m && m.taskId === taskId && !isProjectSuperseded(m), unavailable);
    };
    guard();
    try {
      // Manual Goal start changes startup to accepted, but the original task still says skipped.
      const input = await store.readJson(location(p, 'input.json'));
      check(object(input) && (!Object.hasOwn(input, 'startGoal') || typeof input.startGoal === 'boolean'), unavailable);
      const startup = input.startGoal === false ? 'skipped' : 'accepted';
      check(startup === 'skipped' || m.startup.state === startup, unavailable);
      let receipt = await readSetupTask(p);
      if (ctx && m.taskSettlement === 'not-sent' && setupTaskOpen(receipt)) {
        // The caller may have lost access while the Host was reading the task.
        receipt = await completeSetupTask(p, startup, guard, () => externalCaller(ctx, unavailable));
      }
      verifySetupCompletion(p, receipt, startup);
    } catch (error) { throw Object.assign(failure(unavailable), { cause: error }); }
    guard();
    await save(p, confirmSetup, guard, guard);
    invalidateDashboardProjectAvailability(projectId);
  }
  async function settle(p, success) {
    closeSetupAbort(p); // Settlement takes ownership before awaiting a Host receipt.
    const m = p.meta;
    if (!m.taskId || !m.creator) return;
    let setupCompleted = false;
    const startup = m.startup.state;
    if (success) {
      m.taskSettlement = 'not-sent';
      // The dispatch claim also persists the accepted startup before any Host write.
      try { await save(p); } catch (error) { m.taskError = code(error); }
    }
    try {
      let receipt = await readSetupTask(p);
      if (setupTaskOpen(receipt)) {
        if (success) {
          receipt = await completeSetupTask(p, startup);
        } else {
          const reason = typeof m.error === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(m.error) ? m.error : 'PROJECT_SETUP_FAILED';
          receipt = taskReceipt(p, await bounded(sdk.tasks.fail(m.taskId, `Project setup failed: ${reason}.`)));
        }
      }
      if (!['canceled', 'aborted'].includes(receipt.status)) {
        if (success) { verifySetupCompletion(p, receipt, startup); setupCompleted = true; }
        else check(receipt.status === 'failed', 'PROJECT_TASK_UNCONFIRMED');
      }
      confirmSetup(m);
    } catch (error) {
      if (m.taskSettlement !== 'not-sent') m.taskSettlement = 'unknown';
      m.taskError = code(error);
    }
    await save(p);
    return setupCompleted;
  }

  async function setup(p, scheduleId) {
    try {
      if (scheduleId) await bounded(unschedule(p, scheduleId));
      live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED'); p.setupPermit = true;
      const root = await readSetupTask(p);
      check(setupTaskOpen(root), 'PROJECT_TASK_INACTIVE');
      await withSetupPermit(p, () => { p.meta.state = 'preparing'; return save(p); });
      const input = await store.readJson(location(p, 'input.json'));
      const prepared = await withSetupPermit(p, () => bounded(contexts.prepare({ projectId: p.meta.projectId, problem: input.problem,
        operatorProfile: input.operatorProfile ?? line('noPreferences'), workerTask: line('unassigned') })));
      check(prepared?.projectId === p.meta.projectId && prepared.state === 'ready' && prepared.reused !== true, 'PROJECT_NOT_FRESH');
      const main = await withSetupPermit(p, () => bounded(contexts.prepareProjectWorkspace({ projectId: p.meta.projectId, role: 'main' })));
      const cwd = store.absolute(`context/projects/${p.meta.projectId}/main`), kind = `math-project:${p.meta.projectId}:main`;
      check(main?.state === 'ready' && main.cwd === cwd && main.scope === 'project-main' && main.localMemory === null, 'PROJECT_WORKSPACE_MISMATCH');
      // The main helper awaits readback between checkpoints. Fence its Host
      // mutations at dispatch too; an already returned locator stays recorded.
      const sessionMutation = name => (...args) => withSetupPermit(p, () => sdk.sessions[name](...args));
      const setupSdk = {
        ...sdk,
        sessions: {
          ...sdk.sessions,
          create: sessionMutation('create'),
          setActiveTools: sessionMutation('setActiveTools'),
          ...(typeof sdk.sessions.update === 'function' ? { update: sessionMutation('update') } : {}),
        },
      };
      const mainTitle = formatMainSessionTitle({ projectId: p.meta.projectId, title: p.meta.title, problem: input.problem });
      if (input.startGoal !== false) await readRoster(p.meta.projectId, { validate: true });
      const createMain = () => createMainSession(setupSdk, { profiles, cwd, kind,
        privatePool: true, ...(mainTitle ? { title: mainTitle } : {}), onState: async state => {
        p.meta.main = copy(state); await save(p);
        await withSetupPermit(p);
      } });
      const binding = await withSetupPermit(p, () => bounded(track(p, createMain())));
      check(binding?.state === 'ready' && binding.identityConfirmed === true && binding.cwd === cwd && binding.kind === kind
        && binding.namespace === 'home' && binding.visibility === 'public' && binding.ownerPluginId === APP && typeof binding.sessionId === 'string', 'PROJECT_MAIN_UNCONFIRMED');
      const autoStartGoal = input.startGoal !== false;
      await withSetupPermit(p, () => { p.meta.main = copy(binding); p.meta.state = 'ready'; return save(p); });
      if (!autoStartGoal) {
        await withSetupPermit(p, () => { p.meta.startup = { state: 'skipped' }; });
      } else {
        let goalInfo = null;
        await withSetupPermit(p, () => { p.meta.startup = { state: 'pending' }; return save(p); });
        try {
          goalInfo = await withSetupPermit(p, () => bounded(startFromSetup(p.meta.projectId, binding)));
          const message = await kickoff(p, goalInfo);
          const sending = track(p, withSetupPermit(p, () => {
            closeSetupAbort(p); // Startup is being dispatched and cannot be unsent.
            return sdk.sessions.send({ sessionId: binding.sessionId, text: message });
          }));
          const sent = await bounded(sending);
          check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath
            && (!sent.sessionId || sent.sessionId === binding.sessionId)
            && (!sent.sessionRef || sent.sessionRef.sessionId === binding.sessionId && sent.sessionRef.sessionPath === binding.sessionPath), 'PROJECT_STARTUP_UNCONFIRMED');
          await startupAccepted(p.meta.projectId, goalInfo);
          p.meta.startup = { state: 'accepted' };
        } catch (error) {
          if (goalInfo) await failSetup(p.meta.projectId, error).catch(() => {});
          throw error;
        }
      }
    } catch (error) {
      closeSetupAbort(p);
      p.setupPermit = false;
      if (error?.state?.role === 'main') p.meta.main = copy(error.state);
      if (p.meta.startup.state === 'pending') p.meta.startup = { state: 'unknown', error: code(error) };
      if (p.meta.state !== 'ready') p.meta.state = 'unconfirmed';
      if (p.meta.error !== 'PROJECT_SETUP_CANCELLED') p.meta.error = code(error);
      await save(p).catch(() => {}); await settle(p, false);
      return;
    }
    // A failed local receipt write cannot turn a completed setup into a failed one.
    if (await settle(p, true)) {
      invalidateDashboardProjectAvailability(p.meta.projectId);
      const proof = dashboardSetupProofs.get(p), creator = p.meta.creator;
      if (p.setupPermit && proof?.creator === creator && proof.sessionId === creator.sessionId
        && proof.sessionPath === creator.sessionPath && proof.taskId === p.meta.taskId) grantWorkspaceDashboard(p);
    }
  }
  async function create(input, ctx, onQueued) {
    fields(input, ['problem', 'title', 'operatorProfile', 'researchMode', 'startGoal', 'referenceProjects', 'researchers', 'capacity'], ['problem']); text(input.problem); if (input.operatorProfile !== undefined) text(input.operatorProfile);
    const { researchMode = 'default', researchers, capacity, ...setupInput } = input;
    const hasRoster = researchers !== undefined || capacity !== undefined;
    check(input.startGoal === false || hasRoster, 'POOL_ROSTER_REQUIRED');
    if (hasRoster) {
      check(Array.isArray(researchers), 'POOL_ROSTER_REQUIRED');
      check(Number.isSafeInteger(capacity) && capacity > 0, 'POOL_INVALID_CAPACITY');
    }
    check(validResearchMode(researchMode), 'PROJECT_INVALID_INPUT');
    if (Object.hasOwn(input, 'title')) text(input.title, 160);
    if (Object.hasOwn(input, 'startGoal')) check(typeof input.startGoal === 'boolean', 'PROJECT_INVALID_INPUT');
    const referenceProjects = Object.hasOwn(input, 'referenceProjects')
      ? normalizeReferenceProjects(input.referenceProjects)
      : [];
    invocation(ctx); openForBusiness();
    await assertObjectiveReferences(referenceProjects);
    const caller = await externalCaller(ctx, 'PROJECT_CREATOR_DENIED');
    openForBusiness();
    const { callToken, sessionPath } = ctx;
    const projectId = `project-${randomUUID()}`;
    const projectTitle = extractProjectTitle(input.problem, input.title);
    const p = wrap({ schemaVersion: 2, projectId, ...(projectTitle ? { title: projectTitle } : {}), revision: 0, state: 'queued', creator: null, taskId: null, taskCreation: 'not-attempted',
      taskSettlement: 'pending', main: null, startup: { state: 'not-sent' }, error: null, researchMode,
      collaboration: 'objective',
      ...(referenceProjects.length ? { referenceProjects } : {}),
      assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
      researchers: [] });
    projects.set(projectId, p);
    try {
      if (hasRoster) await staffing('initial', { projectId, researchers, capacity, expectedRevision: 0 }, ctx);
      await store.mkdir(`${BASE}/${projectId}`, true); // exclusive creation, not a lookup of an older project
      await initializeObjectives(projectId);
      freshProjects.add(p);
      await store.write(location(p, 'input.json'), json(setupInput)); await save(p);
      p.meta.taskCreation = 'pending'; await save(p);
      const creating = track(p, Promise.resolve().then(() => {
        live(p); check(caller.isCurrent(), 'PROJECT_CREATOR_DENIED');
        return sdk.tasks.create({ scope: 'session', callToken, delivery: 'next-step', handlerKey: HANDLER,
          label: 'Math project setup', metadata: { projectId } });
      }).then(async task => {
        check(task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step' && task.metadata?.projectId === projectId
          && typeof task.taskId === 'string' && TASK_ID.test(task.taskId) && typeof task.parentSessionId === 'string' && task.parentSessionId
          && task.parentSessionPath === sessionPath, 'PROJECT_CREATOR_UNCONFIRMED');
        p.meta.creator = { sessionId: task.parentSessionId, sessionPath: task.parentSessionPath };
        p.meta.taskId = task.taskId; p.meta.taskCreation = 'confirmed';
        if (!caller.isCurrent() || task.parentSessionId !== caller.sessionId) p.meta.creatorRejected = true;
        if (!isClosing() && p.meta.state === 'queued') setupAbortOwners.set(task.taskId, { project: p, checking: null });
        await save(p);
        if (isClosing() || p.meta.state !== 'queued') await settle(p, false);
        check(!p.meta.creatorRejected, 'PROJECT_CREATOR_DENIED');
        return task;
      }));
      const creatorReceipt = await bounded(creating); live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
      if (!p.meta.creatorRejected) dashboardSetupProofs.set(p, Object.freeze({ creator: p.meta.creator,
        sessionId: creatorReceipt.parentSessionId, sessionPath: creatorReceipt.parentSessionPath, taskId: creatorReceipt.taskId }));
      if (onQueued) await onQueued({ projectId, taskId: creatorReceipt.taskId });
      if (input.operatorProfile === undefined) await orderedOperator(async () => {
        // The existing setup task has verified the creator. Freeze the shared
        // profile in input.json before any setup handler can start.
        const answers = await readOperatorAnswers();
        const profile = renderOperatorProfile(answers);
        live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
        if (profile !== null) await store.write(location(p, 'input.json'), json({ ...setupInput, operatorProfile: profile }), true);
      });
      live(p); check(p.meta.state === 'queued', 'PROJECT_SETUP_INTERRUPTED');
      p.nonce = randomBytes(24).toString('hex');
      const scheduling = track(p, Promise.resolve().then(() => {
        live(p); check(p.meta.state === 'queued' && p.nonce, 'PROJECT_SETUP_INTERRUPTED'); return sdk.tasks.schedule({ scope: 'app', handlerKey: HANDLER, runAt: Date.now(), label: 'Math project setup once', payload: { projectId, nonce: p.nonce } });
      }).then(async schedule => {
        check(schedule?.pluginId === APP && schedule.scope === 'app' && schedule.handlerKey === HANDLER && typeof schedule.scheduleId === 'string' && schedule.scheduleId.length > 0, 'PROJECT_SCHEDULE_UNCONFIRMED');
        // A handler may already have removed it before schedule() acknowledged.
        if (!p.scheduleCleanups.get(schedule.scheduleId)?.removed) { p.meta.scheduleId = schedule.scheduleId; await save(p); }
        if (isClosing() || p.setup || p.meta.state !== 'queued') await bounded(unschedule(p, schedule.scheduleId));
        return schedule;
      }));
      await bounded(scheduling); live(p); return { state: 'queued', projectId, taskId: p.meta.taskId };
    } catch (error) {
      p.nonce = null; p.meta.error ||= code(error);
      dashboardSetupProofs.delete(p);
      revokeWorkspaceGrant(p);
      // Once dispatched, setup owns business state and root-task settlement.
      // A late scheduling/cleanup error remains visible but cannot undo delivery.
      if (!freshProjects.has(p)) { projects.delete(projectId); throw error; }
      if (!p.setup) { closeSetupAbort(p); p.meta.state = 'unconfirmed'; }
      await save(p).catch(() => {});
      if (!p.setup) await settle(p, false).catch(() => {});
      throw Object.assign(error, { projectId, taskId: p.meta.taskId });
    }
  }

  const registration = await bounded(sdk.tasks.registerHandler(HANDLER, { run: async event => {
    const p = projects.get(event?.input?.projectId);
    if (isClosing() || event?.kind !== 'schedule' || !p || !p.nonce || p.nonce !== event.input.nonce || p.setup || p.meta.state !== 'queued') return { status: 'ignored' };
    p.nonce = null;
    p.setup = track(p, setup(p, event.scheduleId).finally(() => {
      closeSetupAbort(p); p.setupPermit = false; dashboardSetupProofs.delete(p);
    }));
    p.setup.catch(error => sdk.logger?.warn?.('Project setup settlement failed', { code: code(error) }));
    return { status: 'started', projectId: p.meta.projectId };
  }, abort: async taskId => {
    const ignored = { status: 'ignored' };
    const owner = setupAbortOwners.get(taskId), p = owner?.project;
    const cancellable = () => p && !isClosing() && !p.persistenceFailed && setupAbortOwners.get(taskId) === owner
      && p.meta.taskId === taskId && p.meta.taskSettlement === 'pending'
      && (['queued', 'preparing'].includes(p.meta.state) || (p.meta.state === 'ready' && p.setupPermit));
    if (!cancellable() || owner.checking) return ignored;
    // Claim synchronously, before reading the Host. The callback may arrive
    // before or after the Host records cancellation for this still-owned setup.
    owner.checking = Promise.resolve().then(async () => {
      if (!cancellable()) return ignored;
      let task;
      try { task = taskReceipt(p, await bounded(sdk.tasks.get(taskId))); } catch { return ignored; }
      if (!cancellable() || !['pending', 'running', 'canceled', 'aborted'].includes(task.status)) return ignored;
      closeSetupAbort(p);
      p.setupPermit = false; p.nonce = null; p.meta.error = 'PROJECT_SETUP_CANCELLED';
      if (p.meta.state !== 'ready') p.meta.state = 'unconfirmed';
      if (p.meta.startup.state === 'pending') p.meta.startup = { state: 'not-sent' };
      await save(p);
      return { status: 'stopping-setup-only' };
    }).finally(() => { owner.checking = null; });
    return owner.checking;
  } }));
  if (registration?.ready) await bounded(registration.ready);

  // A project created without a Goal sends its first kickoff on activation.
  function getStartupKickoff(projectId) {
    const p = projects.get(projectId);
    return p?.meta.startup?.state === 'skipped' ? kickoff(p, null) : null;
  }

  async function onStartupKickoffAccepted(projectId) {
    const p = projects.get(projectId);
    if (p?.meta.startup?.state !== 'skipped') return;
    p.meta.startup = { state: 'accepted' };
    await save(p);
  }

  async function closeRegistration() {
    if (registration?.disposeAsync) await registration.disposeAsync();
    else if (typeof registration === 'function') registration();
  }
  return {
    create, getStartupKickoff, onStartupKickoffAccepted, reconcileSetupTask, unschedule, settle,
    hasSetupAbortOwner: id => setupAbortOwners.has(id),
    closeSetupAdmission: () => setupAbortOwners.clear(), closeRegistration,
  };
}
