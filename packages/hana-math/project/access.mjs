import { isDeepStrictEqual } from 'node:util';
import { readResearchSessionInfo, readFastSessionInfo } from '../research-session-info.mjs';
import { queryListItems } from '../id-resolver.mjs';
import { operatorFields, updateOperatorAnswers, renderOperatorProfile } from '../operator-interview.mjs';
import { operatorKey } from '../operator-identity.mjs';
import {
  APP, HANDLER, mainIdentity, sameMain,
  object, copy, failure, check, fields, json, workersOf,
  assertNotSuperseded, isSubproject, workerRecordValid, invocation,
} from './primitives.mjs';

// One queue per App data directory, shared by profile updates and creation snapshots.
const operatorQueues = new Map();
const identity = value => typeof value === 'string' && value.length <= 4096 && value.trim() && !/[\x00-\x1f]/.test(value);
const OPERATOR_PATH = 'research/operator-profile.json';
const OPERATOR_SHARE = 'Save only your own answers you explicitly agree to share across authorized conversations in this local App and with Main and Worker in future projects. An explicit operatorProfile overrides the saved answers for that project. Existing projects are not changed. Do not include secrets or transcripts.';

export function createProjectAccess({
  sdk,
  store,
  dataDir,
  bounded,
  projects,
  damaged,
  get,
  live,
  ready,
  openForBusiness,
  isDisposeComplete,
  ensureProjectDetails,
  migrateMainSessionPath,
  location,
  view,
  getFollowState,
  peekGoalState,
  originalDashboardRecoveryMain,
  taskReceipt,
}) {
  let agentsListInflight = null;
  function listAgents() {
    if (agentsListInflight) return agentsListInflight;
    const promise = bounded(sdk.agents.list({ lifecycle: 'all' }));
    agentsListInflight = promise;
    promise.finally(() => { if (agentsListInflight === promise) agentsListInflight = null; }).catch(() => {});
    return promise;
  }

  const ownSessionsInflight = new Map();
  function ownSessions(agentId) {
    check(identity(agentId), 'PROJECT_SESSION_LIST_INVALID');
    const pending = ownSessionsInflight.get(agentId);
    if (pending) return pending;
    const query = { scope: 'own', lifecycle: 'all', ownerPluginId: APP, agentId };
    const promise = (async () => {
      const result = await bounded(sdk.sessions.list(query));
      check(object(result) && result.ok !== false && !result.error && Array.isArray(result.sessions), 'PROJECT_SESSION_LIST_INVALID');
      // Filter out unrelated malformed rows instead of letting one bad session break all projects.
      const valid = result.sessions.filter(row => object(row) && row.ownerPluginId === APP
        && (row.sessionId === null || identity(row.sessionId)) && identity(row.path)
        && ['active', 'archived'].includes(row.lifecycle) && ['public', 'plugin_private'].includes(row.visibility));
      check(new Set(valid.filter(row => row.sessionId !== null).map(row => row.sessionId)).size === valid.filter(row => row.sessionId !== null).length
        && new Set(valid.map(row => row.path)).size === valid.length, 'PROJECT_SESSION_LIST_INVALID');
      return valid;
    })();
    ownSessionsInflight.set(agentId, promise);
    promise.finally(() => { if (ownSessionsInflight.get(agentId) === promise) ownSessionsInflight.delete(agentId); }).catch(() => {});
    return promise;
  }

  function orderedOperator(action) {
    const next = (operatorQueues.get(dataDir) ?? Promise.resolve()).catch(() => {}).then(() => {
      openForBusiness();
      return action();
    });
    operatorQueues.set(dataDir, next);
    next.finally(() => { if (operatorQueues.get(dataDir) === next) operatorQueues.delete(dataDir); }).catch(() => {});
    return next;
  }

  async function readOperatorAnswers() {
    let record;
    try { record = await store.readJson(OPERATOR_PATH); }
    catch (e) { if (e.code === 'ENOENT') return {}; throw failure('PROJECT_OPERATOR_PROFILE_UNAVAILABLE'); }
    fields(record, ['schemaVersion', 'answers']);
    check(record.schemaVersion === 1, 'PROJECT_OPERATOR_PROFILE_INVALID');
    return updateOperatorAnswers(record.answers, {});
  }

  function operatorView(answers) {
    return { scope: 'app', answers, fields: [...operatorFields], operatorProfile: renderOperatorProfile(answers), sharing: OPERATOR_SHARE };
  }

  const callerSessionIds = new WeakMap();
  function bindCallerSession(ctx, sessionId, denied) {
    const firstId = callerSessionIds.get(ctx);
    if (firstId === undefined) callerSessionIds.set(ctx, sessionId);
    else check(firstId === sessionId, denied);
  }

  async function currentCaller(ctx, denied, dashboardDocument = null) {
    invocation(ctx);
    const { sessionPath, sessionId, callToken, document, principal, appId } = ctx;
    const kind = principal?.kind;
    check(identity(sessionPath) && callToken.trim(), 'CALLER_UNBOUND');
    check((document == null || document === dashboardDocument) && kind !== 'app' && appId == null, denied);
    const isCurrent = () => ctx.callToken === callToken && ctx.sessionPath === sessionPath && ctx.sessionId === sessionId
      && ctx.document === document && ctx.principal === principal && ctx.principal?.kind === kind && ctx.appId === appId;
    const result = await bounded(sdk.sessions.get({ scope: 'all', sessionPath }));
    const session = result?.session;
    check(isCurrent() && object(result) && result.ok !== false && !result.error && object(session)
      && session.path === sessionPath && identity(session.sessionId) && (sessionId == null || sessionId === session.sessionId)
      && (!Object.hasOwn(session, 'lifecycle') || session.lifecycle === 'active') && Object.hasOwn(session, 'ownerPluginId'), denied);
    const owner = session.ownerPluginId;
    check(owner === null || typeof owner === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(owner), denied);
    bindCallerSession(ctx, session.sessionId, denied);
    return { sessionId: session.sessionId, own: owner === APP, isCurrent };
  }

  async function externalCaller(ctx, denied) {
    const caller = await currentCaller(ctx, denied);
    check(!caller.own && caller.isCurrent(), denied);
    return caller;
  }

  async function authorizeOperator(ctx) {
    await externalCaller(ctx, 'PROJECT_OPERATOR_DENIED');
    openForBusiness();
    return Object.freeze({ role: 'operator', agentId: operatorKey(ctx) });
  }

  async function operatorRead(ctx) {
    return orderedOperator(async () => {
      await authorizeOperator(ctx);
      const answers = await readOperatorAnswers();
      openForBusiness();
      return operatorView(answers);
    });
  }

  async function operatorSave(args, ctx) {
    fields(args, ['answers']);
    const descriptor = Object.getOwnPropertyDescriptor(args, 'answers');
    check(Reflect.ownKeys(args).length === 1 && descriptor?.enumerable && Object.hasOwn(descriptor, 'value'), 'PROJECT_INVALID_INPUT');
    const patch = descriptor.value;
    // Validate and detach before the queue waits; preserve null removals.
    const answers = updateOperatorAnswers({}, patch);
    const updates = Object.fromEntries(Reflect.ownKeys(patch).map(key => [key, Object.hasOwn(answers, key) ? answers[key] : null]));
    check(Object.keys(updates).length > 0, 'PROJECT_OPERATOR_PROFILE_INVALID');
    return orderedOperator(async () => {
      await authorizeOperator(ctx);
      const next = updateOperatorAnswers(await readOperatorAnswers(), updates);
      openForBusiness();
      try { await store.write(OPERATOR_PATH, json({ schemaVersion: 1, answers: next }), true); }
      catch { throw failure('PROJECT_OPERATOR_PROFILE_UNAVAILABLE'); }
      return operatorView(next);
    });
  }

  function assertMainAgent(listed, agentId) {
    const matches = listed?.ok !== false && !listed?.error && Array.isArray(listed?.agents) ? listed.agents.filter(a => a.id === agentId) : [];
    check(matches.length === 1 && matches[0].state === 'active' && matches[0].deletedAt == null
      && matches[0].ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].visibility)
      && matches[0].plugin?.ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].plugin?.visibility)
      && matches[0].plugin?.kind === 'role' && matches[0].plugin?.roleId === 'main', 'PROJECT_MAIN_DENIED');
  }

  // Caller authorization:
  // - readOnly === true: strictly read-only evidence verification; never migrates sessionPath or persists.
  // - readOnly === false: may persist a moved Main sessionPath via projectStore.migrateMainSessionPath.
  async function authorize(p, ctx, mainOnly = false, admission = () => {}, { readOnly = false, finalStatus = false, caller = null, dashboardDocument = null, confirmLifecycle = false } = {}) {
    invocation(ctx);
    const assertAdmission = () => {
      admission();
      if (!(readOnly && finalStatus && isDisposeComplete())) openForBusiness();
      if (caller) check(caller.isCurrent(), 'PROJECT_OWNER_DENIED');
    };
    assertAdmission();
    const binding = mainIdentity(p.meta.main);
    const mainReady = p.meta.state === 'ready' && binding?.state === 'ready' && binding.identityConfirmed;
    let mainRoute = mainReady && binding.sessionPath === ctx.sessionPath;
    if (!mainRoute && !mainOnly) {
      caller ??= await currentCaller(ctx, 'PROJECT_OWNER_DENIED', readOnly ? dashboardDocument : null);
      assertAdmission();
      mainRoute = mainReady && caller.own && caller.sessionId === binding.sessionId;
    } else if (mainReady && !mainRoute && binding.agentId) {
      const mainOwn = await ownSessions(binding.agentId); assertAdmission();
      mainRoute = mainOwn.some(row => row.path === ctx.sessionPath && row.sessionId !== null && row.sessionId === binding.sessionId);
    }
    if (mainRoute) {
      check(ctx.sessionId == null || ctx.sessionId === binding.sessionId, 'PROJECT_MAIN_DENIED');
      const identitySdk = readOnly ? {
        sessions: Object.fromEntries(['get', 'list'].map(name => [name, async ref => {
          assertAdmission(); const value = await sdk.sessions[name](ref); assertAdmission(); return value;
        }])),
      } : sdk;
      const directPath = !confirmLifecycle && binding.sessionPath === ctx.sessionPath;
      let info = directPath
        ? await readFastSessionInfo(identitySdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' })
        : await readResearchSessionInfo(identitySdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
      assertAdmission();
      if (directPath && info.path !== binding.sessionPath) {
        info = await readResearchSessionInfo(identitySdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
        assertAdmission();
      }
      check(info.sessionId === binding.sessionId && info.cwd === binding.cwd && info.agentId === binding.agentId
        && (info.kind === undefined || info.kind === binding.kind) && info.lifecycle === 'active', 'PROJECT_MAIN_DENIED');
      const listed = await listAgents(); assertAdmission();
      assertMainAgent(listed, binding.agentId);
      bindCallerSession(ctx, info.sessionId, 'PROJECT_MAIN_DENIED');
      if (readOnly) {
        check(['sessionId', 'agentId', 'cwd', 'namespace', 'visibility', 'ownerPluginId'].every(key => info[key] === binding[key])
          && (info.kind === undefined || info.kind === binding.kind), 'PROJECT_MAIN_DENIED');
        // Host-confirmed current locator may differ from the unchanged saved
        // locator; reading evidence neither migrates it in memory nor saves it.
      }
      const assertMainCurrent = () => check(p.meta.state === 'ready' && sameMain(p.meta.main, binding) && (readOnly || !p.rebindingMain), 'PROJECT_MAIN_DENIED');
      assertMainCurrent();
      if (!readOnly && binding.sessionPath !== info.path) {
        await migrateMainSessionPath(p, p.meta.main, info.path, getFollowState(p));
        binding.sessionPath = info.path;
        assertAdmission();
      }
      if (p.detailsDeferred && !finalStatus) { await ensureProjectDetails(p); assertAdmission(); }
      assertMainCurrent();
      return 'main';
    }
    // Any external (non-App-owned) Hana assistant session may inspect and manage
    // projects as operator; App-owned internal roles and UI/app principals are denied.
    check(!mainOnly && !caller.own && !p.meta.creatorRejected && identity(p.meta.creator?.sessionId), 'PROJECT_OWNER_DENIED');
    if (p.detailsDeferred && !finalStatus) { await ensureProjectDetails(p); assertAdmission(); }
    return 'creator';
  }

  async function boundMain(ctx, { readOnly = false, finalStatus = false } = {}) {
    invocation(ctx);
    let matches = [...projects.values()].filter(p => p.meta.main?.sessionPath === ctx.sessionPath);
    if (!matches.length) {
      const agentIds = [...new Set([...projects.values()].map(p => p.meta.main?.agentId).filter(Boolean))];
      const own = agentIds.length ? (await Promise.all(agentIds.map(id => ownSessions(id)))).flat() : [];
      matches = [...projects.values()].filter(p => own.some(row => row.path === ctx.sessionPath && row.sessionId !== null && row.sessionId === p.meta.main?.sessionId));
    }
    check(matches.length === 1, 'PROJECT_MAIN_DENIED');
    await authorize(matches[0], ctx, true, undefined, { readOnly, finalStatus });
    return matches[0];
  }

  function horizonBinding(p) {
    const { projectId, main } = p.meta;
    const { sessionId, agentId } = main ?? {};
    function assertCurrent() {
      ready(p); assertNotSuperseded(p);
      check(get(projectId) === p && (p.meta.lifecycle == null || p.meta.lifecycle === 'active')
        && !p.rebindingMain && p.meta.mainRebind?.state !== 'creating' && p.meta.main === main
        && main.sessionId === sessionId && main.agentId === agentId, 'PROJECT_MAIN_DENIED');
    }
    assertCurrent();
    return { projectId, agentId, sessionId, privatePool: main.privatePool === true, goalId: peekGoalState(projectId)?.goalId, assertCurrent };
  }

  async function horizonMain(projectId, ctx) {
    const p = await boundMain(ctx, { readOnly: true });
    check((projectId === undefined || projectId === p.meta.projectId) && ctx.document == null && ctx.principal?.kind !== 'app'
      && (ctx.sessionId == null || ctx.sessionId === p.meta.main.sessionId), 'PROJECT_MAIN_DENIED');
    return horizonBinding(p);
  }

  async function horizonReceipt(projectId, ctx) {
    const p = get(projectId);
    openForBusiness();
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    const { taskId } = p.meta;
    const input = await store.readJson(location(p, 'input.json'));
    const task = taskId && taskReceipt(p, await bounded(sdk.tasks.get(taskId)));
    const { derivedFrom, startup, lifecycle, setupRecovery } = p.meta;
    check(!isSubproject(p.meta) && (lifecycle == null || lifecycle === 'active'), 'PROJECT_OWNER_DENIED');
    let { state } = p.meta;
    if (!taskId) check(derivedFrom?.mode === 'derive_new_goal', 'PROJECT_TASK_UNCONFIRMED');
    else if (state === 'ready' && setupRecovery) {
      // A manual recovery keeps the failed setup task. Require the original
      // failure and one-use fence, not merely a ready flag or a live Main.
      const original = originalDashboardRecoveryMain(p);
      check(input.startGoal === false && original && task.ok !== false && task.status === 'failed'
        && task.handlerKey === HANDLER, 'PROJECT_TASK_UNCONFIRMED');
      const fence = await bounded(store.readJson(location(p, 'setup-recovery.once'))).catch(() => null);
      check(originalDashboardRecoveryMain(p) === original && isDeepStrictEqual(fence, { projectId, taskId, sessionId: original.sessionId }),
        'PROJECT_TASK_UNCONFIRMED');
    } else if (task.ok === false || ['failed', 'canceled', 'aborted'].includes(task.status)) state = 'unconfirmed';
    else if (state === 'ready' && task.status !== 'completed') {
      // Project metadata is saved before setup finishes settling the Host task.
      state = ['pending', 'running'].includes(task.status) && !p.meta.taskError ? 'preparing' : 'unconfirmed';
    }
    // The setup input is pinned; worker slots and mounted references can change later.
    const { referenceProjects = [] } = input;
    check(isDeepStrictEqual(input.derivedFrom ?? null, derivedFrom ?? null), 'PROJECT_INVALID_INPUT');
    let problem = input.problem;
    if (derivedFrom) {
      const suffix = '\n\n---\n<!-- Derived Research Goal (seeded from ' + derivedFrom.sourceProjectId + ' / ' + derivedFrom.sourceArtifactId + ') -->\n';
      const marker = problem.lastIndexOf(suffix);
      check(marker > 0 && derivedFrom.mode === 'derive_new_goal', 'PROJECT_INVALID_INPUT');
      problem = problem.slice(0, marker);
    }
    live(p);
    return {
      projectId, state, taskId, startup: { state: startup?.state }, derivedFrom: derivedFrom ? copy(derivedFrom) : null,
      goalState: peekGoalState(projectId)?.state ?? 'unmanaged', problem, workers: input.workers,
      referenceProjectIds: Array.isArray(referenceProjects) ? referenceProjects.map(ref => ref?.projectId) : null,
      startGoal: input.startGoal,
    };
  }

  async function horizonTarget(projectId) {
    const p = get(projectId), target = horizonBinding(p);
    const info = await readResearchSessionInfo(sdk, { sessionId: target.sessionId }, { namespace: 'home' });
    assertMainAgent(await listAgents(), target.agentId);
    target.assertCurrent();
    check(info.lifecycle === 'active' && ['sessionId', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId']
      .every(key => info[key] === p.meta.main[key]), 'PROJECT_MAIN_DENIED');
    return target;
  }

  function boundProjectId(ctx) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath) return null;
    const matches = [...projects.values()].filter(p => p.meta.main?.sessionPath === ctx.sessionPath);
    return matches.length === 1 ? matches[0].meta.projectId : null;
  }

  async function handles(ctx) {
    if (typeof ctx?.sessionPath !== 'string') return false;
    const bindings = [...projects.values()].map(p => p.meta.main).filter(binding => binding?.sessionPath || binding?.sessionId);
    if (bindings.some(binding => binding.sessionPath === ctx.sessionPath)) return true;
    if (!bindings.length) return false;
    const agentIds = [...new Set(bindings.map(binding => binding.agentId).filter(Boolean))];
    const own = agentIds.length ? (await Promise.all(agentIds.map(id => ownSessions(id)))).flat() : [];
    return bindings.some(binding => own.some(row => row.path === ctx.sessionPath && row.sessionId !== null && row.sessionId === binding.sessionId));
  }

  async function authorizeRecoveryActor(p, ctx, guard) {
    try {
      const actor = await authorize(p, ctx, false, guard, { readOnly: true });
      if (actor === 'creator' || actor === 'main') return actor;
    } catch (error) {
      if (!isSubproject(p.meta) || !['PROJECT_OWNER_DENIED', 'PROJECT_MAIN_DENIED'].includes(error?.code)) throw error;
      const parent = projects.get(p.meta.parentProjectId);
      check(parent && parent.meta.projectId === p.meta.parentProjectId, 'PROJECT_OWNER_DENIED');
      const parentActor = await authorize(parent, ctx, true, guard, { readOnly: true });
      check(parentActor === 'main', 'PROJECT_OWNER_DENIED');
      if (p.detailsDeferred) await ensureProjectDetails(p);
      return 'parent-main';
    }
    throw failure('PROJECT_OWNER_DENIED');
  }

  function paperCreatorGuard(p, ctx, changedCode) {
    const meta = p.meta, projectId = meta.projectId, creator = meta.creator, main = meta.main, projectState = meta.state;
    const creatorId = creator?.sessionId, creatorPath = creator?.sessionPath, rejected = meta.creatorRejected;
    const callerPath = ctx?.sessionPath, callToken = ctx?.callToken;
    const keys = ['sessionId', 'sessionPath', 'agentId', 'cwd', 'kind', 'namespace', 'visibility', 'ownerPluginId', 'state', 'identityConfirmed', 'role', 'phase'];
    const identity = Object.fromEntries(keys.map(key => [key, main?.[key]]));
    const guard = () => {
      live(p);
      check(projects.get(projectId) === p && p.meta === meta && meta.projectId === projectId && meta.state === projectState
        && meta.creator === creator && creator?.sessionId === creatorId && creator?.sessionPath === creatorPath && meta.creatorRejected === rejected
        && ctx?.sessionPath === callerPath && ctx?.callToken === callToken
        && meta.main === main && keys.every(key => main?.[key] === identity[key]), changedCode);
    };
    return guard;
  }

  // Optional retirement of math_research result, not access to a different
  // run. Use only the loaded current worker reference, without loading project
  // details or authorizing by a historical run ID supplied to a tool.
  function projectWorkerResultGuard({ projectId, workerId, runId, sessionId }, ctx) {
    const p = projects.get(projectId);
    if (!p || damaged.has(projectId) || p.meta.creator?.sessionId !== sessionId || p.meta.creator.sessionPath !== ctx.sessionPath) return null;
    const members = workersOf(p.meta);
    const worker = members.find(w => w?.workerId === workerId);
    if (!workerRecordValid(worker, workerId)) return null;
    const start = worker.start, startState = start.state;
    if (!['started', 'settled'].includes(startState)) return null;
    const sameProject = paperCreatorGuard(p, ctx, 'PROJECT_WORKER_RESULT_CHANGED');
    const guard = () => {
      sameProject(); ready(p);
      const all = workersOf(p.meta);
      const owners = all.flatMap(w => Array.isArray(w?.runs) ? w.runs.filter(id => id === runId).map(() => w) : []);
      return !p.control && all.length === members.length && all.every((w, i) => w === members[i])
        && worker.workerId === workerId && worker.lastRun === runId && worker.start === start
        && start.state === startState && start.runId === runId && owners.length === 1 && owners[0] === worker;
    };
    if (!guard()) return null;
    return {
      guard,
      async reauthorize() {
        const requireCurrent = () => check(guard(), 'PROJECT_WORKER_RESULT_CHANGED');
        requireCurrent();
        // finalStatus skips deferred detail loads; guard still requires a live ready project.
        check(await authorize(p, ctx, false, requireCurrent, { readOnly: true, finalStatus: true }) === 'creator', 'PROJECT_OWNER_DENIED');
        return guard;
      },
    };
  }

  async function list(ctx, options = null) {
    invocation(ctx);
    const direct = [...projects.values()].filter(p => p.meta.lifecycle !== 'staging' && p.meta.main?.sessionPath === ctx.sessionPath);
    const caller = direct.length ? null : await currentCaller(ctx, 'PROJECT_OWNER_DENIED');
    const candidates = direct.length ? direct : [...projects.values()].filter(p => p.meta.lifecycle !== 'staging'
      && (!caller.own || p.meta.main?.sessionId === caller.sessionId));
    const hasQueryOpts = options && typeof options === 'object'
      && (options.query !== undefined || options.fields !== undefined || options.limit !== undefined || options.cursor !== undefined);
    const entries = await Promise.all(candidates.map(async p => {
      try {
        await authorize(p, ctx, direct.length > 0, undefined, { caller });
        const row = view(p);
        if (hasQueryOpts && typeof p.meta.title === 'string' && !Object.hasOwn(row, 'title')) {
          row.title = p.meta.title;
        }
        return row;
      } catch (error) {
        if (!['PROJECT_OWNER_DENIED', 'PROJECT_MAIN_DENIED'].includes(error.code)) throw error;
        return null;
      }
    }));
    const visible = entries.filter(Boolean);
    if (!hasQueryOpts) return { projects: visible };
    const paged = queryListItems(visible, {
      query: options.query ?? null,
      fields: options.fields ?? null,
      limit: options.limit ?? null,
      cursor: options.cursor ?? null,
      scope: 'projects:list',
      searchKeys: ['projectId', 'title', 'state', 'problem'],
    });
    return {
      projects: paged.items,
      total: paged.total,
      hasMore: paged.hasMore,
      nextCursor: paged.nextCursor,
    };
  }

  return Object.freeze({
    listAgents,
    ownSessions,
    orderedOperator,
    hasPendingOperatorWork: () => operatorQueues.has(dataDir),
    readOperatorAnswers,
    externalCaller,
    authorizeOperator,
    operatorRead,
    operatorSave,
    authorize,
    boundMain,
    horizonMain,
    horizonReceipt,
    horizonTarget,
    boundProjectId,
    handles,
    authorizeRecoveryActor,
    paperCreatorGuard,
    projectWorkerResultGuard,
    list,
  });
}
