import { isDeepStrictEqual, types } from 'node:util';
import { contextId } from '../context-service.mjs';
import { acceptedSetupRecoveryMain } from '../project-setup-recovery.mjs';
import { readResearchSessionInfo } from '../research-session-info.mjs';
import { createWorkspaceFollowConsent, workspaceFollowBinding } from '../workspace-follow-consent.mjs';
import {
  APP,
  HANDLER,
  TASK_ID,
  DASHBOARD_MAIN_IDENTITY,
  object,
  check,
  json,
  setupTaskSettled,
  startupSettled,
  invocation,
} from './primitives.mjs';

export function dashboardAgentAvailable(agent, historical) {
  return agent?.state === 'active' ? agent.deletedAt == null : historical && agent?.state === 'retired';
}

export function createDashboardAuthority({
  sdk, store, bounded, projects, damaged, get, location, save, track, listAgents, getGoalDashboard, live,
  openForBusiness, authorize, paperCreatorGuard, taskReceipt, reconcileSetupTask, isDisposed,
  followPolicyChanged,
}) {
  const ownerVerificationCache = new WeakMap();
  const followConsent = createWorkspaceFollowConsent({
    binding: (p, enabled, main) => workspaceFollowBinding(p.meta, enabled ? DASHBOARD_MAIN_IDENTITY : [], main),
    authorize: authorizeDashboardFollow,
    save: (p, workspaceFollow, guard, recheck) => save(p, { workspaceFollow }, guard, recheck),
    changed(p, enabled) {
      ownerVerificationCache.delete(p);
      followPolicyChanged(p, enabled);
    },
  });
  const getFollowState = followConsent.getState;
  const getFollowStamp = followConsent.getStamp;
  const getFollowArchiveStamp = followConsent.getArchiveStamp;

  function changeDashboardFollow(args, ctx, enabled) {
    const value = !types.isProxy(args) && object(args) && Reflect.ownKeys(args).length === 1
      ? Object.getOwnPropertyDescriptor(args, 'projectId') : null;
    check(value?.enumerable && Object.hasOwn(value, 'value'), 'PROJECT_INVALID_INPUT');
    const p = get(contextId(value.value));
    invocation(ctx); openForBusiness();
    check(ctx.sessionPath !== p.meta.main?.sessionPath && ctx.document == null && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
    return track(p, followConsent.set(p, enabled, ctx));
  }
  async function dashboardFollow(args, ctx) { return changeDashboardFollow(args, ctx, true); }
  async function dashboardUnfollow(args, ctx) { return changeDashboardFollow(args, ctx, false); }
  async function authorizeDashboardFollow(p, ctx, enabled) {
    const goals = getGoalDashboard();
    const meta = p.meta, { projectId, creator, taskId } = meta;
    const { sessionId, sessionPath, callToken } = ctx, creatorId = creator?.sessionId, creatorPath = creator?.sessionPath;
    const stable = enabled ? paperCreatorGuard(p, ctx, 'PROJECT_DASHBOARD_FOLLOW_CHANGED') : null;
    if (!setupTaskSettled(meta) || meta.taskError) {
      check(await authorize(p, ctx, false, undefined, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      await reconcileSetupTask(p, ctx, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
    }
    const guard = () => {
      live(p);
      check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.creator === creator
        && creatorId && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath && !meta.creatorRejected,
      'PROJECT_DASHBOARD_FOLLOW_CHANGED');
      const hasConfirmedOrigin = (typeof taskId === 'string' && TASK_ID.test(taskId) && meta.taskId === taskId)
        || (meta.taskId === null && Boolean(meta.derivedFrom || meta.supersedesProjectId));
      check(hasConfirmedOrigin && setupTaskSettled(meta) && !meta.taskError, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
      check(ctx.sessionId === sessionId && ctx.sessionPath === sessionPath
        && ctx.callToken === callToken && ctx.document == null && ctx.principal?.kind !== 'app', 'PROJECT_OWNER_DENIED');
      if (enabled) {
        stable();
        check(dashboardProjectReliable(p), 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
      }
    };
    const recheck = async () => {
      check(await authorize(p, ctx, false, guard, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      if (enabled) {
        if (meta.setupRecovery && meta.mainHandoff) {
          const goal = await goals.status({ projectId }, ctx); guard();
          check(['committed', 'aligned'].includes(goal.mainHandoff?.state), 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
        }
        await verifyPublicationOwner(p, guard);
      }
      // Revocation needs the original creator/setup witness, not a still-
      // readable main session or role. It never grants display authority.
      else await verifyDashboardSetupTask(p, guard);
      guard();
    };
    await recheck();
    return { guard, recheck };
  }

  function originalDashboardRecoveryMain(p) {
    const { projectId } = p.meta;
    return acceptedSetupRecoveryMain(p.meta, store.absolute(`context/projects/${projectId}/main`), `math-project:${projectId}:main`);
  }

  function dashboardProjectReliable(p) {
    const goals = getGoalDashboard();
    const m = p.meta;
    if (isDisposed() || damaged.has(m.projectId) || p.persistenceFailed || p.coreBlocked || p.mathematicalFences.size !== 0
      || m.state !== 'ready' || m.error || m.creatorRejected || m.main?.state !== 'ready' || m.main.identityConfirmed !== true
      || !startupSettled(m.startup?.state) || !setupTaskSettled(m)) return false;
    if (!Object.hasOwn(m, 'setupRecovery')) return true;
    const original = originalDashboardRecoveryMain(p), { main, mainRebind: attempt, mainHandoff: handoff } = m;
    if (!original || main.phase !== 'ready' || main.error !== null || main.failurePhase !== null
      || !['agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'role'].every(key => main[key] === original[key])) return false;
    if (main.sessionId === original.sessionId) return !handoff && attempt?.state !== 'bound';
    const goal = goals?.peekState(m.projectId);
    if (handoff?.sessionId !== main.sessionId || typeof handoff.previousSessionId !== 'string' || !handoff.previousSessionId
      || handoff.previousSessionId === main.sessionId || typeof handoff.goalId !== 'string' || !handoff.goalId
      || (!goal?.historicalDeferred && goal?.goalId !== handoff.goalId)) return false;
    if (attempt?.state === 'failed' && attempt.candidate?.createState === 'not-attempted') return attempt.previousSessionId === main.sessionId;
    return attempt?.state === 'bound' && attempt.error === null
      && DASHBOARD_MAIN_IDENTITY.every(key => key === 'sessionPath' || attempt.candidate?.[key] === main[key]);
  }

  function dashboardFollowPermits(p, policy = getFollowState(p)) {
    return policy === 'enabled' && !!getFollowStamp(p) || policy === 'absent';
  }

  async function readSetupReceipt(p, guard) {
    const { taskId, taskCreation, taskSettlement, taskError } = p.meta;
    const confirmed = taskCreation === 'confirmed' && taskSettlement === 'confirmed' && !taskError;
    if (taskId === null && confirmed && Boolean(p.meta.derivedFrom || p.meta.supersedesProjectId)) return null;
    let raw;
    try { raw = await bounded(sdk.tasks.get(taskId)); }
    catch (error) {
      guard();
      if (confirmed && ['NOT_FOUND', 'TASK_NOT_FOUND'].includes(error?.code)) return null;
      throw error;
    }
    guard();
    return raw === null && confirmed ? null : taskReceipt(p, raw);
  }

  async function verifyDashboardSetupTask(p, guard) {
    guard();
    if (!Object.hasOwn(p.meta, 'setupRecovery')) {
      const receipt = await readSetupReceipt(p, guard);
      check(receipt === null || receipt.status === 'completed', 'PROJECT_OWNER_DENIED');
      return;
    }
    const original = originalDashboardRecoveryMain(p);
    check(original, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
    const receipt = await readSetupReceipt(p, guard);
    check(receipt === null || receipt.ok !== false && receipt.status === 'failed' && receipt.handlerKey === HANDLER, 'PROJECT_OWNER_DENIED');
    await verifyRecoveryReceipt(p, original, guard);
  }

  async function verifyRecoveryReceipt(p, original, guard) {
    const { projectId, taskId } = p.meta;
    const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null);
    guard();
    check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId, taskId, sessionId: original.sessionId }),
      'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
  }

  const OWNER_VERIFY_TTL_MS = 30000;
  async function verifyPublicationOwner(p, guard, purpose = 'strict') {
    guard();
    const historical = purpose === 'history';
    const { creator, main, taskId } = p.meta;
    const cacheKey = json([creator?.sessionId, creator?.sessionPath, main?.sessionId, main?.agentId, taskId, getFollowStamp(p)]);
    if (purpose === 'live') {
      const cached = ownerVerificationCache.get(p);
      if (cached && cached.key === cacheKey && Date.now() - cached.at < OWNER_VERIFY_TTL_MS) {
        if (p.meta.setupRecovery) {
          const original = originalDashboardRecoveryMain(p);
          check(original, 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
          await verifyRecoveryReceipt(p, original, guard);
        }
        return;
      }
    }
    await verifyDashboardSetupTask(p, guard);
    const info = await readResearchSessionInfo(sdk, { sessionId: main.sessionId }, { namespace: 'home' }); guard();
    check((info.lifecycle === 'active' || historical && info.lifecycle === 'archived')
      && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId'].every(k => info[k] === main[k]), 'PROJECT_MAIN_DENIED');
    const roster = await listAgents(); guard();
    const roles = roster?.ok !== false && !roster?.error && Array.isArray(roster?.agents) ? roster.agents.filter(a => a.id === main.agentId) : [];
    const [role] = roles;
    check(roles.length === 1 && dashboardAgentAvailable(role, historical)
      && role.ownerPluginId === APP && role.plugin?.ownerPluginId === APP
      && ['private', 'plugin_private'].includes(role.visibility) && ['private', 'plugin_private'].includes(role.plugin?.visibility)
      && role.plugin.kind === 'role' && role.plugin.roleId === 'main', 'PROJECT_MAIN_DENIED');
    if (!historical) ownerVerificationCache.set(p, { key: cacheKey, at: Date.now() });
  }
  return {
    followConsent, dashboardFollow, dashboardUnfollow, getFollowState, getFollowStamp, getFollowArchiveStamp,
    dashboardFollowPermits, originalDashboardRecoveryMain, dashboardProjectReliable, readSetupReceipt,
    verifyPublicationOwner,
  };
}
