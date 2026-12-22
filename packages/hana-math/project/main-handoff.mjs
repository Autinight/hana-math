import { isDeepStrictEqual, types } from 'node:util';
import * as projectMainSession from '../project-main-session.mjs';
import {
  assertOriginalSetupFailure, verifyPristineSetupWorkspace, verifyResumeMain,
  restoreSetupTools, verifyRecoveredSetupTools,
} from '../project-setup-recovery.mjs';
import { readResearchSessionInfo } from '../research-session-info.mjs';
import { formatMainSessionTitle } from '../session-naming.mjs';
import {
  APP, BASE, HANDLER, mainIdentity, sameMain,
  object, copy, failure, check, fields, json, code,
  workersOf, assertNotSuperseded, setupTaskSettled, startupSettled,
  invocation, jobUnsettled,
} from './primitives.mjs';

export function createProjectMainHandoff({
  sdk,
  store,
  profiles,
  research,
  createMainSession,
  bounded,
  deferHistoricalWork,
  projects,
  freshProjects,
  setupAbortOwners,
  followConsent,
  workspaceDashboardGrants,
  get,
  live,
  ready,
  coreGate,
  location,
  save,
  commitRecoveredSetup,
  track,
  control,
  authorize,
  externalCaller,
  ensureProjectDetails,
  taskReceipt,
  jobStatus,
  historicalRunRefs,
  reconcileCleanupOnlyRuns,
  recoverObjectives,
  invalidateDashboardProjectAvailability,
  getGoals, roster, pool,
}) {
  // Read-only. mainRebind identifies a candidate, not the Goal's prior scheduler.
  function inspectMainHandoff({ projectId, goalId, main: previous }) {
    const p = projects.get(projectId);
    if (!p) return null;
    const { main, mainRebind: attempt, mainHandoff: record } = p.meta;
    const changed = previous.sessionId !== main?.sessionId;
    const ids = { previousSessionId: previous.sessionId, sessionId: main?.sessionId ?? null };
    const mismatch = reason => ({ state: 'mismatch', ...ids, reason });
    if (attempt && attempt.state !== 'bound' && !(attempt.state === 'failed'
      && (!attempt.candidate?.sessionId || attempt.candidate?.createState === 'not-attempted'))) {
      const candidate = attempt.candidate?.sessionId;
      return { state: 'unconfirmed', ...ids, candidateSessionId: typeof candidate === 'string' ? candidate : null };
    }
    for (const key of ['agentId', 'cwd', 'kind']) if (previous[key] !== main?.[key]) return mismatch(key);
    if (!changed && !record && !attempt) return null;
    if (!changed && !record && attempt?.state === 'failed') return { state: 'failed', ...ids };
    if (p.persistenceFailed || p.meta.projectId !== projectId || p.meta.state !== 'ready' || main?.state !== 'ready'
      || main.identityConfirmed !== true || previous.identityConfirmed !== true) return mismatch('binding');
    if (!record) return mismatch('mainHandoff');
    if (record.goalId !== goalId) return mismatch('goalId');
    if (record.sessionId !== main.sessionId) return mismatch('sessionId');
    if (typeof record.previousSessionId !== 'string' || !record.previousSessionId || record.previousSessionId === main.sessionId
      || changed && record.previousSessionId !== previous.sessionId) return mismatch('previousSessionId');
    if (changed && previous.sessionPath === main.sessionPath) return mismatch('sessionPath');
    const handoff = { state: changed ? 'committed' : 'aligned', previousSessionId: record.previousSessionId, sessionId: main.sessionId };
    if (changed && Object.hasOwn(record, 'retiredReview')) {
      const r = record.retiredReview;
      if (!object(r) || !Number.isSafeInteger(r.generation) || !Number.isSafeInteger(r.sendGeneration)
        || !(r.sendGeneration > 0 && r.sendGeneration < r.generation) || r.sendId === r.wakeSendId
        || ![r.sendId, r.wakeSendId].every(id => typeof id === 'string' && id.length > 0)
        || attempt?.state !== 'bound' || attempt.previousSessionId !== previous.sessionId
        || attempt.candidate?.sessionId !== main.sessionId || attempt.candidate?.sessionPath !== main.sessionPath) return mismatch('retiredReview');
      handoff.retiredReview = { generation: r.generation, sendGeneration: r.sendGeneration, sendId: r.sendId, wakeSendId: r.wakeSendId };
    }
    if (changed && Object.hasOwn(record, 'retiredUnsettled')) {
      const r = record.retiredUnsettled;
      if (!object(r) || !Number.isSafeInteger(r.generation) || r.generation <= 0
        || attempt?.state !== 'bound' || attempt.previousSessionId !== previous.sessionId
        || attempt.candidate?.sessionId !== main.sessionId || attempt.candidate?.sessionPath !== main.sessionPath) return mismatch('retiredUnsettled');
      handoff.retiredUnsettled = { generation: r.generation };
    }
    return handoff;
  }

  async function requireIdleWorkers(p, unchanged, { reportRun = false } = {}) {
    const { projectId } = p.meta;
    if (deferHistoricalWork && typeof research.prepareProjectHistory === 'function') {
      const checkScope = () => { unchanged(); return true; };
      const settled = await bounded(research.prepareProjectHistory(projectId, historicalRunRefs(p), checkScope,
        { fresh: freshProjects.has(p), verifyTerminal: true }));
      unchanged();
      check(settled === true, 'PROJECT_WORKER_UNSETTLED');
    }
    for (const worker of workersOf(p.meta)) {
      check(['idle', 'started', 'settled'].includes(worker.start.state) && ['unassigned', 'assigned'].includes(worker.assignment.state)
        && (worker.start.state !== 'started' || typeof worker.start.runId === 'string'), 'PROJECT_WORKER_UNSETTLED');
      const ids = new Set([...worker.runs, ...(worker.lastRun ? [worker.lastRun] : []), ...(worker.start.runId ? [worker.start.runId] : [])]);
      for (const runId of ids) {
        const status = await bounded(research.projectWorkerStatus(projectId, runId)); unchanged();
        const checkRun = reportRun ? (ok, errCode) => {
          if (!ok) throw Object.assign(failure(errCode), { workerId: worker.workerId, runId });
        } : check;
        checkRun(status && status.state !== 'missing' && status.state !== 'unknown', 'PROJECT_RECOVERY_RUN_UNKNOWN');
        jobStatus(p, worker, status, runId);
        checkRun(!jobUnsettled(status) && !status.resourceBlocked
          && !status.submissions?.some(sub => ['pending', 'verifying', 'submitting'].includes(sub.state)), 'PROJECT_WORKER_UNSETTLED');
      }
    }
  }

  function isSessionMissing(error) {
    return ['SESSION_NOT_FOUND', 'NOT_FOUND'].includes(error?.code)
      || (error?.code === 'SESSION_INFO_INVALID' && error?.sessionInfoReason === 'get.missing');
  }

  function isSessionContextIdle(context, sessionId) {
    if (!object(context) || context.ok === false || context.error || context.sessionId !== sessionId) return false;
    const unloaded = context.pendingMessageCount === null && context.systemPrompt == null && context.model == null;
    if (typeof context.isStreaming !== 'boolean' || typeof context.isCompacting !== 'boolean') return false;
    if (!Number.isSafeInteger(context.pendingMessageCount) && !unloaded) return false;
    return !context.isStreaming && !context.isCompacting && (context.pendingMessageCount === 0 || unloaded);
  }

  async function terminateRetiredMain(main, guard) {
    const { sessionId } = main;
    let info;
    try {
      info = await bounded(readResearchSessionInfo(sdk, { sessionId }, { namespace: 'home' }));
    } catch (error) {
      guard();
      if (isSessionMissing(error)) return;
      throw error;
    }
    guard();
    if (['archived', 'deleted'].includes(info.lifecycle) && info.agentId === main.agentId
      && info.cwd === main.cwd && info.kind === main.kind) return;
    check(info.lifecycle === 'active'
      && info.agentId === main.agentId && info.cwd === main.cwd && info.kind === main.kind, 'MAIN_CONTROL_BINDING_MISMATCH');

    const readContext = async () => {
      try {
        const ctx = await bounded(Promise.resolve().then(() => sdk.sessions.context({ sessionId })));
        guard();
        return ctx;
      } catch (err) {
        guard();
        if (isSessionMissing(err)) return { missing: true };
        return null;
      }
    };

    // If old Main is already idle/unloaded, proceed immediately without mutating it.
    let context = await readContext();
    if (context?.missing || isSessionContextIdle(context, sessionId)) return;

    // Stuck/streaming/unresponsive old Main: actively abort first, never waiting for it to respond.
    if (typeof sdk.sessions?.abort === 'function') {
      await bounded(Promise.resolve().then(() => sdk.sessions.abort({ sessionId, reason: 'Hana Math Main replacement requested' }))).catch(() => null);
      guard();
      context = await readContext();
      if (context?.missing || isSessionContextIdle(context, sessionId)) return;
    }

    // Still busy or context unreadable: archive the hung session and confirm non-active lifecycle.
    if (typeof sdk.sessions?.archive === 'function') {
      await bounded(Promise.resolve().then(() => sdk.sessions.archive({ sessionId }))).catch(() => null);
      guard();
      try {
        const after = await bounded(readResearchSessionInfo(sdk, { sessionId }, { namespace: 'home' }));
        guard();
        if (['archived', 'deleted'].includes(after.lifecycle)) return;
      } catch (err) {
        guard();
        if (isSessionMissing(err)) return;
      }
    }

    const confirmedBusy = object(context) && context.sessionId === sessionId
      && (context.isStreaming === true || context.isCompacting === true
        || (Number.isSafeInteger(context.pendingMessageCount) && context.pendingMessageCount > 0));
    throw failure(confirmedBusy ? 'MAIN_CONTROL_MAIN_NOT_IDLE' : 'MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED');
  }

  async function checkRetiredMain({ projectId, main, guard }, rebindJob) {
    const p = get(projectId), binding = p.meta.main, handoff = p.meta.mainHandoff;
    const { writes, coreWrites, targetWrites } = p;
    const current = (observe = true) => {
      guard(observe);
      ready(p); assertNotSuperseded(p); coreGate(p);
      check(get(projectId) === p && p.meta.main === binding && p.meta.mainHandoff === handoff
        && p.coreWrites === coreWrites && p.targetWrites === targetWrites, 'PROJECT_RECOVERY_CHANGED');
      check(!p.coreBusy && !p.coreDraining && !p.coreWaiting.size && !p.coreQueue.length && !p.mathematicalFences.size
        && ![...p.jobs].some(job => job !== rebindJob) && (!p.control || p.jobs.has(rebindJob)), 'PROJECT_RECOVERY_UNSETTLED');
    };
    const loading = () => { current(false); check(p.writes === writes, 'PROJECT_RECOVERY_CHANGED'); };
    loading(); await bounded(Promise.all([writes, coreWrites, targetWrites])); loading();
    await requireIdleWorkers(p, loading, { reportRun: true });
    current(); await terminateRetiredMain(main, current);
    return current;
  }

  // Distinct phases: candidate creation -> guarded incumbent commit -> Goal resume.
  // Project owns the incumbent Main; Goal owns the scheduling snapshot & wake receipt.
  async function resumeWithNewMain(args, ctx) {
    const goals = getGoals();
    fields(args, ['projectId']);
    const p = get(args.projectId), requestedMain = p.meta.main, alreadySwitching = p.rebindingMain;
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    check(!alreadySwitching && p.meta.main === requestedMain, 'PROJECT_CONTROL_BUSY');
    assertNotSuperseded(p);
    let owned = false;
    try {
      const rebindJob = control(p, async () => {
        const old = p.meta.main, projectId = p.meta.projectId, priorHandoff = p.meta.mainHandoff;
        check(old?.privatePool === true && setupTaskSettled(p.meta), 'PROJECT_MAIN_REBIND_UNAVAILABLE');
        check(!p.rebindingMain && !p.goalMutationCount && !p.coreBusy, 'PROJECT_CONTROL_BUSY');
        p.rebindingMain = owned = true;
        let goal = await goals.status({ projectId }, ctx);
        // Creator explicitly invoking resumeWithNewMain can recover a crashed/failed prior mainRebind
        // once any orphan candidate session is confirmed non-streaming (and archived best-effort).
        if (goal.mainHandoff?.state === 'unconfirmed') {
          const orphanId = p.meta.mainRebind?.candidate?.sessionId;
          if (typeof orphanId === 'string' && orphanId && orphanId !== old.sessionId) {
            let orphanGone = false;
            try {
              const info = await readResearchSessionInfo(sdk, { sessionId: orphanId }, { namespace: 'home' });
              if (['archived', 'deleted'].includes(info.lifecycle)) orphanGone = true;
            } catch (infoErr) {
              if (['SESSION_NOT_FOUND', 'NOT_FOUND'].includes(infoErr?.code)
                || (infoErr?.code === 'SESSION_INFO_INVALID' && infoErr?.sessionInfoReason === 'get.missing')) {
                orphanGone = true;
              }
            }
            if (!orphanGone) {
              let ctxInfo = null;
              try { ctxInfo = await bounded(Promise.resolve().then(() => sdk.sessions.context({ sessionId: orphanId }))); }
              catch (ctxErr) {
                if (!['SESSION_NOT_FOUND', 'NOT_FOUND'].includes(ctxErr?.code)) {
                  throw failure('PROJECT_MAIN_REBIND_UNCONFIRMED');
                }
              }
              const orphanUnloaded = ctxInfo && ctxInfo.pendingMessageCount === null && ctxInfo.systemPrompt == null && ctxInfo.model == null;
              check(!ctxInfo || (ctxInfo.ok !== false && !ctxInfo.error && ctxInfo.sessionId === orphanId
                && ctxInfo.isStreaming === false && ctxInfo.isCompacting === false
                && (ctxInfo.pendingMessageCount === 0 || orphanUnloaded)), 'PROJECT_MAIN_REBIND_UNCONFIRMED');
              if (ctxInfo && typeof sdk.sessions?.archive === 'function') {
                await bounded(Promise.resolve().then(() => sdk.sessions.archive({ sessionId: orphanId }))).catch(() => {});
              }
            }
          }
          delete p.meta.mainRebind;
          await save(p);
          goal = await goals.status({ projectId }, ctx);
        }
        check(goal.mainHandoff?.state !== 'unconfirmed', 'PROJECT_MAIN_REBIND_UNCONFIRMED');
        check(goal.mainHandoff?.state !== 'mismatch', 'MAIN_CONTROL_BINDING_MISMATCH');
        check(goal.mainHandoff?.state !== 'committed' && !['not-sent', 'rejected'].includes(goal.mainHandoff?.wakeState), 'PROJECT_MAIN_HANDOFF_PENDING');
        check(goal.workerStop?.state !== 'pending', 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
        // Pause scheduler input first so no new beats/events target the old Main during retirement.
        if (goal.state === 'active') goal = await goals.pause({ projectId }, ctx);
        check(goal.managed && ['paused', 'stopped', 'blocked'].includes(goal.state), 'PROJECT_MAIN_REBIND_GOAL_UNAVAILABLE');
        const retirement = goal.managed ? await goals.prepareMainHandoff(projectId, { forceUnsettled: true }) : null;
        let checkRetirement;
        const checkRebindScope = () => {
          ready(p); assertNotSuperseded(p);
          check(get(projectId) === p && p.meta.main === old && p.rebindingMain && p.meta.mainHandoff === priorHandoff, 'PROJECT_CONTROL_BUSY');
        };
        if (goal.historicalDeferred && !freshProjects.has(p) && !goals.isActive(projectId)) {
          await recoverObjectives?.(p, undefined, { requireAll: false, allowRebinding: true });
          checkRebindScope();
        }
        if (retirement) {
          check(goal.main.sessionId === old.sessionId
            && (!retirement.retiredReview || goal.main.sessionPath === old.sessionPath), 'MAIN_CONTROL_BINDING_MISMATCH');
          await reconcileCleanupOnlyRuns?.(p, {
            allowJob: rebindJob,
            guard: () => { checkRebindScope(); retirement.guard(false); },
          });
          checkRetirement = await checkRetiredMain({ projectId, main: goal.main, guard: retirement.guard }, rebindJob);
          checkRetirement();
        } else if (goal.historicalDeferred || (goal.workerStop?.state === 'requested' && goal.workerStop?.cleanupPending !== false)) {
          await reconcileCleanupOnlyRuns?.(p, { allowJob: rebindJob, guard: checkRebindScope });
          await requireIdleWorkers(p, checkRebindScope, { reportRun: true });
        }
        const attempt = { state: 'creating', previousSessionId: old.sessionId, candidate: null, error: null };
        const guard = () => {
          ready(p); assertNotSuperseded(p);
          check(get(projectId) === p && p.meta.main === old && p.meta.mainRebind === attempt && p.rebindingMain
            && p.meta.mainHandoff === priorHandoff, 'PROJECT_CONTROL_BUSY');
          if (checkRetirement) checkRetirement();
          else {
            const current = goals.peekState(projectId);
            check(current.goalId === goal.goalId && current.generation === goal.generation, 'MAIN_CONTROL_STALE');
            check(!current.mainDelivery || current.mainDelivery.state === 'settled', 'MAIN_CONTROL_SEND_UNSETTLED');
          }
        };
        p.meta.mainRebind = attempt;
        await save(p);
        let next;
        try {
          guard();
          const rebindTitle = formatMainSessionTitle({ projectId, title: p.meta.title });
          await pool.roster(projectId);
          guard();
          next = await createMainSession(sdk, {
            privatePool: true, profiles, cwd: old.cwd, kind: old.kind, ...(rebindTitle ? { title: rebindTitle } : {}),
            onState: async state => {
              attempt.candidate = copy(state);
              await save(p);
              guard();
            },
          });
          guard();
          check(next?.state === 'ready' && next.privatePool === true && next.identityConfirmed === true && next.sessionId !== old.sessionId && next.sessionPath !== old.sessionPath
            && next.agentId === old.agentId && next.cwd === old.cwd && next.kind === old.kind
            && next.namespace === old.namespace && next.visibility === old.visibility && next.ownerPluginId === APP,
          'PROJECT_MAIN_UNCONFIRMED');
        } catch (error) {
          // The pre-create checkpoint may have lost admission after writing 'pending'.
          if (error.state?.createState === 'not-attempted') attempt.candidate = copy(error.state);
          attempt.state = 'failed'; attempt.error = code(error);
          await save(p); guard();
          throw error;
        }
        try {
          await followConsent.rebind(p, next, policy => save(p, {
            ...policy,
            main: copy(next),
            mainRebind: { ...attempt, state: 'bound' },
            mainHandoff: {
              goalId: goal.goalId,
              previousSessionId: goal.main.sessionId,
              sessionId: next.sessionId,
              ...(retirement?.retiredReview ? { retiredReview: retirement.retiredReview } : {}),
              ...(retirement?.retiredUnsettled ? { retiredUnsettled: retirement.retiredUnsettled } : {}),
            },
          }, guard, async () => {
            check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
            if (retirement) await terminateRetiredMain(goal.main, guard);
          }));
        } catch (error) {
          if (typeof sdk.sessions?.archive === 'function' && next?.sessionId && next.sessionId !== old.sessionId) {
            await bounded(Promise.resolve().then(() => sdk.sessions.archive({ sessionId: next.sessionId }))).catch(() => {});
          }
          if (p.meta.main === old && p.meta.mainRebind === attempt) {
            attempt.state = 'failed'; attempt.error = code(error);
            await save(p).catch(() => {});
          }
          throw error;
        }
        workspaceDashboardGrants.delete(p);
        invalidateDashboardProjectAvailability(projectId);
      });
      await track(p, rebindJob);
      return await goals.resume(args, ctx);
    } finally { if (owned) p.rebindingMain = false; }
  }

  async function resumeSetup(args, ctx) {
    const goals = getGoals();
    const project = !types.isProxy(args) && object(args) && Reflect.ownKeys(args).length === 1
      ? Object.getOwnPropertyDescriptor(args, 'projectId') : null;
    check(project?.enumerable && Object.hasOwn(project, 'value') && typeof project.value === 'string'
      && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(project.value), 'PROJECT_INVALID_INPUT');
    invocation(ctx);
    const p = get(project.value), meta = p.meta;
    live(p);
    const { callToken, sessionId, sessionPath } = ctx, { creator, taskId, main } = meta;
    const caller = () => check(ctx.callToken === callToken && ctx.sessionId === sessionId && ctx.sessionPath === sessionPath
      && typeof creator?.sessionId === 'string' && creator.sessionId.length > 0
      && ctx.document == null && ctx.principal?.kind !== 'app' && ctx.appId == null
      && !meta.creatorRejected, 'PROJECT_OWNER_DENIED');
    caller();
    check(!p.control && p.jobs.size === 0 && !p.setupPermit && !p.nonce && !setupAbortOwners.has(taskId), 'PROJECT_CONTROL_BUSY');
    const id = meta.projectId, lease = {}, fence = location(p, 'setup-recovery.once');
    p.control = true; p.recoveringSetup = lease; // Synchronous admission, not queued replay.
    return track(p, Promise.resolve().then(async () => {
      let snapshot = json(meta), active = true, hostActive = true, claimed = false, dispatched = false;
      const guard = () => {
        live(p); caller();
        check(active && p.recoveringSetup === lease && projects.get(id) === p && p.meta === meta && json(meta) === snapshot, 'PROJECT_RESUME_SETUP_CHANGED');
      };
      const hostGuard = () => { guard(); check(hostActive, 'PROJECT_RESUME_SETUP_CHANGED'); };
      const checked = async action => { hostGuard(); const value = await bounded(action()); hostGuard(); return value; };
      const checkDisk = async () => {
        const onDisk = await checked(() => store.readJson(location(p)));
        check(isDeepStrictEqual(meta, onDisk), 'PROJECT_RESUME_SETUP_CHANGED');
      };
      const failedTask = async () => {
        const task = taskReceipt(p, await checked(() => sdk.tasks.get(taskId)));
        check(task?.ok !== false && task.status === 'failed' && task.handlerKey === HANDLER, 'PROJECT_RESUME_SETUP_TASK_UNCONFIRMED');
      };
      const readPorts = (owner, methods) => Object.fromEntries(methods.map(name => [name, input => checked(() => owner[name](input))]));
      const recoverySdk = {
        agents: readPorts(sdk.agents, ['list']), models: readPorts(sdk.models, ['listAvailable']),
        tools: readPorts(sdk.tools, ['list']), sessions: readPorts(sdk.sessions, ['get', 'list', 'context', 'getToolSelection', 'setActiveTools']),
      };
      const verifyMain = () => verifyResumeMain(recoverySdk, main);
      const update = async patch => {
        guard();
        const expected = json({ ...meta, revision: meta.revision + 1, ...patch });
        await save(p, patch);
        snapshot = expected;
        guard();
      };
      let original;
      try {
        await externalCaller(ctx, 'PROJECT_OWNER_DENIED'); guard();
        assertOriginalSetupFailure(meta, workersOf(meta), store.absolute(`context/projects/${id}/main`), `math-project:${id}:main`);
        const files = await checked(() => store.list(`${BASE}/${id}`));
        check(!files.includes('setup-recovery.once'), 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED');
        await failedTask();
        await checked(() => ensureProjectDetails(p));
        check(!p.core && !p.coreBlocked && !p.coreBusy && !p.coreDraining && !p.coreQueue.length && !p.coreWaiting.size
          && !p.records.size && !p.mathematicalFences.size && !p.targets.size, 'PROJECT_RESUME_SETUP_WORK_UNCONFIRMED');
        await checked(() => verifyPristineSetupWorkspace(store, id, main, guard));
        await checkDisk();
        await verifyMain();
        original = copy({ error: meta.error, main, startup: meta.startup, taskStatus: 'failed' });
        const claim = async () => {
          if (claimed) return;
          await checkDisk();
          try {
            // Exclusive across App instances as well as restart. Never remove
            // or reuse it, even if only part of tool reconfiguration took effect.
            await checked(() => store.write(fence, json({ projectId: id, taskId, sessionId: main.sessionId })));
          } catch (error) {
            if (error.code === 'EEXIST') throw failure('PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED');
            throw error;
          }
          claimed = true;
          await update({ setupRecovery: { state: 'configuring', error: null, original } });
          await verifyMain();
        };
        const savedInput = await checked(() => store.readJson(location(p, 'input.json')));
        const startGoal = savedInput.startGoal !== false;
        if (startGoal) await checked(() => pool.roster(id, { validate: true }));
        const tools = await checked(() => restoreSetupTools(recoverySdk, { profiles, binding: main, guard: hostGuard, claim, verifyMain }));
        check(claimed, 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED');
        const { toolSelectionFailure: _priorToolError, ...confirmedMain } = main;
        const binding = {
          ...confirmedMain, state: 'ready', phase: 'ready', error: null, failurePhase: null,
          toolSelection: copy(tools.selection),
        };
        if (!startGoal) {
          await failedTask();
          await checkDisk();
          await verifyRecoveredSetupTools(recoverySdk, binding);
          await verifyMain(); guard();
          const recovered = {
            ...meta, revision: meta.revision + 1, state: 'ready', error: null, main: binding,
            startup: { state: 'skipped' }, setupRecovery: { state: 'accepted', error: null, original },
          };
          await commitRecoveredSetup(p, recovered, guard);
          return { state: 'ready', projectId: id, mainSessionId: main.sessionId, taskId, originalTaskStatus: 'failed', startup: 'skipped', theoremEstablished: false };
        }
        // A late/unconfirmed send never updates readiness and can never cause
        // another send, even if the Host responds after this call has ended.
        await update({ startup: { state: 'pending' }, setupRecovery: { state: 'pending', error: null, original } });
        await failedTask();
        await checkDisk();
        await verifyRecoveredSetupTools(recoverySdk, binding);
        await verifyMain(); guard();
        let goalInfo = null;
        try {
          goalInfo = await checked(() => goals.startFromSetup(id, binding));
          const kickoff = await checked(() => roster.kickoff(p, goalInfo));
          dispatched = true;
          const sent = await checked(() => sdk.sessions.send({ sessionId: main.sessionId, text: kickoff }));
          check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === main.sessionPath
            && (!Object.hasOwn(sent, 'sessionId') || sent.sessionId === main.sessionId)
            && (!Object.hasOwn(sent, 'sessionRef') || sent.sessionRef?.sessionId === main.sessionId && sent.sessionRef.sessionPath === main.sessionPath), 'PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN');
          await goals.startupAccepted(id, goalInfo);
        } catch (error) {
          if (goalInfo) await goals.failSetup(id, error).catch(() => {});
          throw error;
        }
        // Publish readiness only after the durable commit; normal business
        // routes continue to see an unconfirmed project until this succeeds.
        const recovered = {
          ...meta, revision: meta.revision + 1, state: 'ready', error: null, main: binding,
          startup: { state: 'accepted' }, setupRecovery: { state: 'accepted', error: null, original },
        };
        await commitRecoveredSetup(p, recovered, guard);
        return { state: 'ready', projectId: id, mainSessionId: main.sessionId, taskId, originalTaskStatus: 'failed', startup: 'accepted', theoremEstablished: false };
      } catch (error) {
        hostActive = false; // Invalidate every late helper continuation before doing any failure I/O.
        const reason = dispatched ? 'PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN' : code(error);
        if (claimed) {
          try {
            await update({
              startup: dispatched ? { state: 'unknown', error: reason } : original.startup,
              setupRecovery: { state: dispatched ? 'unknown' : 'failed', error: reason, original },
            });
          } catch { /* The independent fence still denies every subsequent send. */ }
        }
        throw reason === code(error) ? error : failure(reason);
      } finally {
        active = false; p.recoveringSetup = null; p.control = false;
      }
    }));
  }

  function acceptMainRebind({ projectId, goalId, previous, next, resumeWake }) {
    const p = get(projectId), handoff = inspectMainHandoff({ projectId, goalId, main: previous });
    if (handoff?.state === (resumeWake ? 'aligned' : 'committed')
      && ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(k => p.meta.main[k] === next[k])) {
      return roster.handoff(p);
    }
    return null;
  }

  async function recoveryReadiness({ projectId, main, allowBusyMain = false }) {
    const p = get(projectId), identity = mainIdentity(p.meta.main);
    const runs = () => workersOf(p.meta).map(w => [w.workerId, w.runs, w.lastRun, w.start.state, w.start.runId, w.assignment.state]);
    const history = copy(runs());
    const unchanged = () => {
      ready(p); assertNotSuperseded(p);
      check(get(projectId) === p && sameMain(p.meta.main, identity), 'PROJECT_RECOVERY_CHANGED');
      check(['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind'].every(key => main?.[key] === identity[key]), 'PROJECT_MAIN_DENIED');
      check(!p.control && !p.setup && !p.jobs.size && !p.coreBusy && !p.coreDraining && !p.coreQueue.length && !p.coreWaiting.size
        && !p.mathematicalFences.size && !p.meta.scheduleId
        && (!p.meta.scheduleCleanup || p.meta.scheduleCleanup.state === 'confirmed' && p.meta.scheduleCleanup.removed === true)
        && setupTaskSettled(p.meta) && startupSettled(p.meta.startup?.state)
        && !p.meta.cleanupPending && !p.meta.indeterminate, 'PROJECT_RECOVERY_UNSETTLED');
      coreGate(p);
    };
    unchanged(); await bounded(Promise.all([p.writes, p.coreWrites, p.targetWrites])); unchanged();
    const info = await bounded(readResearchSessionInfo(sdk, { sessionId: identity.sessionId }, { namespace: 'home' })); unchanged();
    check(info.lifecycle === 'active' && info.path === identity.sessionPath
      && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId'].every(key => info[key] === identity[key]), 'PROJECT_MAIN_DENIED');
    const listed = await bounded(sdk.agents.list({ lifecycle: 'all' })); unchanged();
    const agents = listed?.ok !== false && !listed?.error && Array.isArray(listed?.agents) ? listed.agents.filter(a => a.id === identity.agentId) : [];
    check(agents.length === 1 && agents[0].state === 'active' && agents[0].deletedAt == null && agents[0].ownerPluginId === APP
      && ['private', 'plugin_private'].includes(agents[0].visibility) && agents[0].plugin?.ownerPluginId === APP
      && ['private', 'plugin_private'].includes(agents[0].plugin?.visibility) && agents[0].plugin?.kind === 'role'
      && agents[0].plugin?.roleId === 'main', 'PROJECT_MAIN_DENIED');
    await requireIdleWorkers(p, unchanged, { reportRun: Boolean(p.meta.mainHandoff) }); unchanged();
    const binding = copy(p.meta.main);
    await bounded(projectMainSession.readProjectMainRecoveryReadiness(sdk, { profiles, binding, allowBusyMain })); unchanged();
    check(isDeepStrictEqual(history, runs()) && isDeepStrictEqual(binding.toolSelection, p.meta.main.toolSelection),
      'PROJECT_RECOVERY_CHANGED');
    return { ready: true };
  }

  return Object.freeze({
    inspectMainHandoff,
    checkRetiredMain,
    resumeWithNewMain,
    resumeSetup,
    acceptMainRebind,
    recoveryReadiness,
    requireIdleWorkers,
  });
}
