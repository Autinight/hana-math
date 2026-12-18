import { line } from '../messages.mjs';
import { randomUUID } from 'node:crypto';
import { normalizeResearchWorkerPolicy } from '../worker-policy.mjs';
import { PROJECT_WORKER_IDS, isProjectWorkerCount } from '../project-workers.mjs';
import {
  MAX_SUBPROJECT_DEPTH, MAX_ACTIVE_SUBPROJECTS, SUBPROJECT_HISTORY_THRESHOLD,
  DEFAULT_SUBPROJECT_WORKERS, MAX_SUBPROJECT_WORKERS,
  DEFAULT_SUBPROJECT_MAX_ROUNDS, MAX_SUBPROJECT_MAX_ROUNDS,
  DEFAULT_SUBPROJECT_MAX_CONTINUES, MAX_SUBPROJECT_MAX_CONTINUES, MAX_SUBPROJECT_ADD_CONTINUES,
  MAX_SUBPROJECT_BRIEF_BYTES, MAX_SUBPROJECT_MESSAGE_BYTES,
  truncateUtf8, buildSubprojectProblem, buildSubprojectKickoff,
  formatSubprojectReviewSummary, mapSubprojectCoreError,
} from '../subproject-helpers.mjs';
import { formatSubprojectMainTitle } from '../session-naming.mjs';
import {
  APP, BASE, WORKER, FACT_ID, SUBGOAL_ID,
  object, copy, check, fields, json, code, workersOf, projectWorkerPolicy, setupKickoff,
} from './primitives.mjs';

export function createProjectSubprojects({
  sdk, pool, roster, goalReply,
  store,
  contexts,
  profiles,
  createMainSession,
  bounded,
  deferHistoricalWork,
  projects,
  freshProjects,
  subprojectsOf,
  wrap,
  location,
  save,
  track,
  get,
  ready,
  authorize,
  ensureProjectDetails,
  queueCore,
  queueSubprojectCore,
  runGoalAction,
  getGoals,
}) {
  const subprojectSummaryCache = new Map();

  async function collectChildSummary(parent, subgoal) {
    const goals = getGoals();
    const childId = subgoal.delegatedProjectId;
    const child = childId ? projects.get(childId) : null;
    const goalState = childId && goals ? goals.peekState(childId) : { managed: false, state: 'unmanaged', waitReason: null, continuationBudget: null };
    const base = {
      subgoalId: subgoal.subgoalId,
      title: subgoal.title,
      childProjectId: childId,
      projectState: child?.meta?.state ?? 'missing',
      state: goalState.state,
      waitReason: goalState.waitReason ?? null,
      verifiedFactCount: null,
      candidateFactIds: null,
      lastSummary: null,
      budgetUsed: {
        continuesUsed: goalState.continuationBudget?.reserved ?? 0,
        continuesLimit: goalState.continuationBudget?.limit ?? (child?.meta?.subprojectMeta?.maxAutomaticContinues ?? DEFAULT_SUBPROJECT_MAX_CONTINUES),
        maxRounds: child ? (projectWorkerPolicy(child.meta)?.maxRounds ?? DEFAULT_SUBPROJECT_MAX_ROUNDS) : 0,
        ...(child?.meta.schemaVersion === 1 && { workers: workersOf(child.meta).length }),
      },
    };
    if (!child || child.meta.state !== 'ready' || child.persistenceFailed) return base;
    const [page, notes] = await Promise.allSettled([
      queueSubprojectCore(child, 'fact_list_page', { limit: 64 }),
      queueSubprojectCore(child, 'gm_recent', { kinds: ['elaboration', 'conclusion', 'obstacle'], limit: 1 }),
    ]);
    const result = page.value;
    if (Array.isArray(result?.facts) && Number.isInteger(result.page?.total)) {
      const seeds = new Set(child.meta.subprojectMeta.seedFactIds);
      base.verifiedFactCount = result.page.total - seeds.size;
      base.candidateFactIds = result.facts.map(f => f.fact_id).filter(id => !seeds.has(id)).slice(-8);
      base.moreCandidates = base.verifiedFactCount > base.candidateFactIds.length;
    }
    if (Array.isArray(notes.value?.entries)) {
      const latest = notes.value.entries[0];
      base.lastSummary = truncateUtf8(latest?.claim_preview || latest?.claimPreview || latest?.claim, 300);
    }
    base.partial = base.verifiedFactCount === null || base.lastSummary === null;
    subprojectSummaryCache.set(childId, copy(base));
    return base;
  }

  function activeSubprojectsFor(parentId) {
    const goals = getGoals();
    return subprojectsOf(parentId).filter(c => {
      // A new child's Main is ready before seed mounting and Goal activation finish.
      if (c.delegating || c.subprojectActivations || ['queued', 'preparing'].includes(c.meta.state)) return true;
      if (c.meta.state !== 'ready') return false;
      const st = goals ? goals.peekState(c.meta.projectId).state : 'unmanaged';
      return ['active', 'paused'].includes(st);
    });
  }

  function getSubprojectSummary(projectId) {
    const goals = getGoals();
    const children = activeSubprojectsFor(projectId);
    if (!children.length) return null;
    const summaries = children.map(child => {
      const cached = subprojectSummaryCache.get(child.meta.projectId);
      const goalState = goals.peekState(child.meta.projectId);
      return {
        subgoalId: child.meta.parentSubgoalId,
        childProjectId: child.meta.projectId,
        state: goalState.state,
        waitReason: goalState.waitReason ?? null,
        verifiedFactCount: cached?.verifiedFactCount ?? 'unknown',
        candidateFactIds: cached?.candidateFactIds ?? [],
        lastSummary: cached?.lastSummary ?? '',
        budgetUsed: {
          continuesUsed: goalState.continuationBudget?.reserved ?? 0,
          continuesLimit: goalState.continuationBudget?.limit ?? (child.meta.subprojectMeta?.maxAutomaticContinues ?? DEFAULT_SUBPROJECT_MAX_CONTINUES),
          maxRounds: projectWorkerPolicy(child.meta)?.maxRounds ?? DEFAULT_SUBPROJECT_MAX_ROUNDS,
          ...(child.meta.schemaVersion === 1 && { workers: workersOf(child.meta).length }),
        },
      };
    });
    return formatSubprojectReviewSummary(summaries);
  }

  async function prepareSubprojectSlots(parentId) {
    const goals = getGoals();
    // A deferred Goal looks blocked until its local record is read, even if paused.
    if (!deferHistoricalWork) return;
    for (const { meta } of subprojectsOf(parentId)) {
      if (goals.peekState(meta.projectId).historicalDeferred) await goals.prepareProject(meta.projectId);
    }
  }

  async function withSubprojectActivation(child, activate) {
    const { parentProjectId } = child.meta;
    await prepareSubprojectSlots(parentProjectId);
    const others = activeSubprojectsFor(parentProjectId).filter(c => c !== child);
    check(others.length < MAX_ACTIVE_SUBPROJECTS, 'SUBPROJECT_ACTIVE_LIMIT');
    child.subprojectActivations = (child.subprojectActivations ?? 0) + 1;
    try { return await activate(); }
    finally { child.subprojectActivations--; }
  }

  async function resolveDelegatedChild(parent, subgoalId, ctx) {
    check(typeof subgoalId === 'string' && SUBGOAL_ID.test(subgoalId), 'PROJECT_INVALID_INPUT');
    let sgReply;
    try { sgReply = await queueCore(parent, 'subgoal_get', { subgoalId }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_get') || error; }
    const sg = sgReply?.subgoal;
    check(object(sg) && sg.subgoalId === subgoalId, 'PROJECT_CORE_INVALID_RESULT');
    check(sg.status === 'delegated' && typeof sg.delegatedProjectId === 'string', 'SUBGOAL_NOT_DELEGATED');
    const child = get(sg.delegatedProjectId);
    check(child.meta.parentProjectId === parent.meta.projectId && child.meta.parentSubgoalId === subgoalId, 'SUBPROJECT_OWNERSHIP_MISMATCH');
    if (child.detailsDeferred) await ensureProjectDetails(child);
    return { subgoal: sg, child };
  }

  async function delegateSubgoal(parent, args, ctx) {
    const goals = getGoals();
    const team = parent.meta.schemaVersion === 2;
    fields(args, ['subgoalId', 'extraSeedFactIds', team ? 'researchers' : 'workers', 'maxRounds', 'maxAutomaticContinues', 'brief'], ['subgoalId']);
    check(typeof args.subgoalId === 'string' && SUBGOAL_ID.test(args.subgoalId), 'PROJECT_INVALID_INPUT');
    const extraSeeds = Object.hasOwn(args, 'extraSeedFactIds') ? args.extraSeedFactIds : [];
    check(Array.isArray(extraSeeds) && extraSeeds.length <= 128 && extraSeeds.every(f => typeof f === 'string' && FACT_ID.test(f))
      && new Set(extraSeeds).size === extraSeeds.length, 'PROJECT_INVALID_INPUT');
    const workers = team ? undefined : Object.hasOwn(args, 'workers') ? args.workers : DEFAULT_SUBPROJECT_WORKERS;
    if (team) check(Array.isArray(args.researchers), 'POOL_ROSTER_REQUIRED');
    else check(Number.isInteger(workers) && workers >= 1 && workers <= MAX_SUBPROJECT_WORKERS && isProjectWorkerCount(workers), 'PROJECT_INVALID_INPUT');
    const maxRounds = Object.hasOwn(args, 'maxRounds') ? args.maxRounds : DEFAULT_SUBPROJECT_MAX_ROUNDS;
    check(Number.isInteger(maxRounds) && maxRounds >= 1 && maxRounds <= MAX_SUBPROJECT_MAX_ROUNDS, 'PROJECT_INVALID_INPUT');
    const maxAutomaticContinues = Object.hasOwn(args, 'maxAutomaticContinues') ? args.maxAutomaticContinues : DEFAULT_SUBPROJECT_MAX_CONTINUES;
    check(Number.isInteger(maxAutomaticContinues) && maxAutomaticContinues >= 1 && maxAutomaticContinues <= MAX_SUBPROJECT_MAX_CONTINUES, 'PROJECT_INVALID_INPUT');
    const brief = Object.hasOwn(args, 'brief') && args.brief !== null ? args.brief : '';
    check(typeof brief === 'string' && !brief.includes('\0') && Buffer.byteLength(brief) <= MAX_SUBPROJECT_BRIEF_BYTES, 'PROJECT_INVALID_INPUT');

    check((parent.meta.depth ?? 0) < MAX_SUBPROJECT_DEPTH, 'SUBPROJECT_DEPTH_EXCEEDED');
    check(goals?.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    const parentProjectId = parent.meta.projectId;
    const ticket = team && goals.admit(parentProjectId);
    const guard = () => {
      check(goals.isActive(parentProjectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
      if (team) goals.assertAdmission(ticket);
    };
    const recheck = () => authorize(parent, ctx, true, guard, { readOnly: true, confirmLifecycle: true });
    await prepareSubprojectSlots(parentProjectId);
    check(activeSubprojectsFor(parent.meta.projectId).length < MAX_ACTIVE_SUBPROJECTS, 'SUBPROJECT_ACTIVE_LIMIT');

    // Fetch target subgoal and confirm active status.
    let sgReply;
    try { sgReply = await queueCore(parent, 'subgoal_get', { subgoalId: args.subgoalId }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_get') || error; }
    const subgoal = sgReply?.subgoal;
    check(object(subgoal) && subgoal.subgoalId === args.subgoalId, 'PROJECT_CORE_INVALID_RESULT');
    check(subgoal.status === 'active', 'SUBGOAL_NOT_ACTIVE');

    if (team) check(subgoal.description?.trim() || brief.trim(), 'SUBPROJECT_OBJECTIVE_REQUIRED');
    const seedFactIds = [...new Set([...(subgoal.dependsOnFactIds ?? []), ...extraSeeds])];
    let preparedSeeds;
    try { preparedSeeds = await queueCore(parent, 'subproject_prepare_seeds', { factIds: seedFactIds }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subproject_prepare_seeds') || error; }
    let priorMemory = [];
    try {
      const gmRes = await queueCore(parent, 'gm_recent', {
        subgoal: subgoal.subgoalId,
        kinds: ['dead_end', 'obstacle', 'conclusion'],
        limit: 20,
      }, ctx, true);
      if (Array.isArray(gmRes?.entries)) priorMemory = gmRes.entries;
    } catch { /* best-effort handoff */ }

    const parentOperatorProfile = (await store.read(`context/projects/${parentProjectId}/main/OPERATOR.md`)).toString('utf8');

    const childProblem = buildSubprojectProblem({
      parentProjectId: parent.meta.projectId,
      subgoal,
      brief,
      seeds: preparedSeeds.seeds ?? [],
      priorMemory,
    });

    const parentPolicy = projectWorkerPolicy(parent.meta) ?? normalizeResearchWorkerPolicy({});
    const childPolicy = normalizeResearchWorkerPolicy({ ...parentPolicy, maxRounds });
    const childProjectId = `project-${randomUUID()}`;
    const blank = workerId => ({ workerId, assignment: { state: 'unassigned' }, start: { state: 'idle' }, lastRun: null, runs: [], status: null });
    const child = wrap({
      schemaVersion: team ? 2 : 1,
      projectId: childProjectId,
      revision: 0,
      state: 'preparing',
      creator: parent.meta.creator ? copy(parent.meta.creator) : null,
      taskId: null,
      taskCreation: 'confirmed',
      taskSettlement: 'confirmed',
      main: null,
      startup: { state: 'not-sent' },
      error: null,
      workerPolicy: childPolicy,
      researchMode: parent.meta.researchMode ?? 'default',
      assignmentHistory: { available: true, coverage: 'complete', total: 0, omitted: 0, assignments: [] },
      ...(team ? { researchers: [] } : { worker: blank(WORKER),
        ...(workers > 1 ? { extraWorkers: PROJECT_WORKER_IDS.slice(1, workers).map(blank) } : {}) }),
      parentProjectId: parent.meta.projectId,
      parentSubgoalId: subgoal.subgoalId,
      depth: (parent.meta.depth ?? 0) + 1,
      subprojectMeta: {
        createdAt: Date.now(),
        subgoalTitle: subgoal.title,
        brief,
        seedFactIds,
        maxAutomaticContinues,
      },
    });
    let delegList;
    try { delegList = await queueCore(parent, 'subgoal_list', { status: 'delegated' }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_list') || error; }
    check(Array.isArray(delegList?.subgoals) && Number.isSafeInteger(delegList.counts?.delegated)
      && delegList.counts.delegated >= delegList.subgoals.length, 'PROJECT_CORE_INVALID_RESULT');

    // Recheck both limits and reserve without yielding. Core may not yet see a
    // sibling that is preparing its workspace or mounting seeds.
    check(goals.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    const active = activeSubprojectsFor(parent.meta.projectId);
    const pending = active.filter(c => c.delegating && !delegList.subgoals.some(sg => sg.delegatedProjectId === c.meta.projectId));
    check(active.length < MAX_ACTIVE_SUBPROJECTS && delegList.counts.delegated + pending.length < MAX_ACTIVE_SUBPROJECTS,
      'SUBPROJECT_ACTIVE_LIMIT');
    child.delegating = true;
    projects.set(childProjectId, child);
    let goalInfo = null;
    try {
      if (team) {
        await pool.authorize({ projectId: childProjectId, researchers: args.researchers, expectedRevision: 0 },
          { actor: 'delegate', parentProjectId, guard, recheck });
      }
      await store.mkdir(`${BASE}/${childProjectId}`, true);
      freshProjects.add(child);
      await store.write(location(child, 'input.json'), json({
        problem: childProblem,
        operatorProfile: parentOperatorProfile,
        workerPolicy: childPolicy,
        ...(team ? { researchers: args.researchers } : { workers }),
        startGoal: true,
        parentProjectId: parent.meta.projectId,
        parentSubgoalId: subgoal.subgoalId,
      }));
      await save(child);

      const prepared = await bounded(contexts.prepare({
        projectId: childProjectId,
        problem: childProblem,
        operatorProfile: parentOperatorProfile,
        workerTask: line('unassigned'),
      }));
      check(prepared?.projectId === childProjectId && prepared.state === 'ready' && prepared.reused !== true, 'PROJECT_NOT_FRESH');
      const mainWs = await bounded(contexts.prepareProjectWorkspace({ projectId: childProjectId, role: 'main' }));
      for (const worker of workersOf(child.meta)) {
        await bounded(contexts.prepareProjectWorkspace({ projectId: childProjectId, role: 'worker', workerId: worker.workerId }));
      }
      const cwd = store.absolute(`context/projects/${childProjectId}/main`), kind = `math-project:${childProjectId}:main`;
      check(mainWs?.state === 'ready' && mainWs.cwd === cwd && mainWs.scope === 'project-main' && mainWs.localMemory === null, 'PROJECT_WORKSPACE_MISMATCH');

      const subTitle = formatSubprojectMainTitle({
        parentProjectId: parent.meta.projectId,
        projectId: childProjectId,
        subgoalId: subgoal.subgoalId,
        subgoalTitle: subgoal.title,
      });
      const binding = await bounded(track(child, createMainSession(sdk, {
        profiles, cwd, kind, privatePool: team, child: true, ...(subTitle ? { title: subTitle } : {}), includeGoalTools: true,
        onState: async state => { child.meta.main = copy(state); await save(child); },
      })));
      check(binding?.state === 'ready' && binding.identityConfirmed === true && binding.cwd === cwd && binding.kind === kind
        && binding.namespace === 'home' && binding.visibility === 'public' && binding.ownerPluginId === APP && typeof binding.sessionId === 'string', 'PROJECT_MAIN_UNCONFIRMED');

      child.meta.main = copy(binding);
      child.meta.state = 'ready';
      await save(child);

      // Mount frozen parent seed facts & inherited glossary BEFORE starting child Goal or sending kickoff.
      try {
        await queueSubprojectCore(child, 'subproject_mount_seeds', {
          parentProjectId: parent.meta.projectId,
          seeds: preparedSeeds.seeds ?? [],
          glossary: preparedSeeds.glossary ?? {},
        });
      } catch (error) {
        throw mapSubprojectCoreError(error, 'subproject_mount_seeds') || error;
      }

      // Transition parent subgoal -> delegated BEFORE dispatching child kickoff so parent state is consistent.
      check(goals.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
      try {
        const { subgoalId, title, description, dependsOnFactIds, dependsOnSubgoalIds } = subgoal;
        guard();
        await queueCore(parent, 'subgoal_delegate', { subgoalId, delegatedProjectId: childProjectId,
          objective: { title, description, dependsOnFactIds, dependsOnSubgoalIds } }, ctx, true);
      } catch (error) {
        throw mapSubprojectCoreError(error, 'subgoal_delegate') || error;
      }

      // Start bounded child Goal and deliver subproject kickoff.
      child.meta.startup = { state: 'pending' };
      await save(child);
      goalInfo = await bounded(goals.startFromSetup(childProjectId, binding, { maxAutomaticContinues }));
      const childKickoff = team ? await roster.kickoff(child, goalInfo) : buildSubprojectKickoff({
        childProjectId,
        parentProjectId: parent.meta.projectId,
        subgoal,
        seedFactIds,
        workers,
        maxRounds,
        maxAutomaticContinues,
        goalInfo,
        baseKickoff: setupKickoff(child.meta, binding, goalInfo),
      });
      if (team) await recheck();
      const sent = await bounded(track(child, sdk.sessions.send({ sessionId: binding.sessionId, text: childKickoff })));
      check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath, 'PROJECT_STARTUP_UNCONFIRMED');
      child.meta.startup = { state: 'accepted' };
      await save(child);
      if (team) await goals.startupAccepted(childProjectId, goalInfo);

      // Automatically unbind any parent worker previously mounted on this subgoal.
      const unboundParentWorkers = [];
      const subgoalToClear = subgoal.subgoalId;
      for (const worker of team ? [] : workersOf(parent.meta)) {
        if (worker.assignment?.subgoalId === subgoalToClear) {
          unboundParentWorkers.push(worker.workerId);
          if (typeof contexts.clearWorkerSubgoal === 'function') {
            await contexts.clearWorkerSubgoal({ projectId: parent.meta.projectId, workerId: worker.workerId }).catch(() => {});
          }
        }
      }
      if (unboundParentWorkers.length > 0) {
        const ids = new Set(unboundParentWorkers);
        await save(parent, meta => {
          for (const worker of workersOf(meta)) {
            if (ids.has(worker.workerId) && worker.assignment?.subgoalId === subgoalToClear) {
              delete worker.assignment.subgoalId;
            }
          }
        });
      }

      const summary = await collectChildSummary(parent, { ...subgoal, delegatedProjectId: childProjectId });
      // Count successful handoffs only. No await between observing the history
      // and releasing this reservation, including when two delegates finish together.
      const prior = subprojectsOf(parent.meta.projectId).filter(c => !c.delegating && c.meta.state === 'ready'
        && c.meta.startup?.state === 'accepted').length;
      return {
        delegated: true,
        ...(prior === SUBPROJECT_HISTORY_THRESHOLD ? {
          historyNotice: {
            threshold: SUBPROJECT_HISTORY_THRESHOLD, total: prior + 1,
            message: `This parent now has more than ${SUBPROJECT_HISTORY_THRESHOLD} subprojects. Review the cumulative budget; completed history does not use active slots.`,
          },
        } : {}),
        subgoalId: subgoal.subgoalId,
        childProjectId,
        ...(team ? { startup: 'accepted' } : { childMainSessionId: binding.sessionId, unboundParentWorkers }),
        seedFactIds,
        budget: { ...(!team && { workers }), maxRounds, maxAutomaticContinues },
        summary,
      };
    } catch (error) {
      if (!freshProjects.has(child)) { projects.delete(childProjectId); throw error; }
      if (goalInfo) await goals.failSetup(childProjectId, error).catch(() => {});
      child.meta.state = 'unconfirmed';
      child.meta.error = code(error);
      await save(child).catch(() => {});
      throw error;
    } finally {
      child.delegating = false;
    }
  }

  async function subprojectStatus(parent, args, ctx) {
    fields(args, ['subgoalId'], []);
    if (Object.hasOwn(args, 'subgoalId') && args.subgoalId !== null) {
      const { subgoal } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
      const summary = await collectChildSummary(parent, subgoal);
      return { subprojects: [summary] };
    }
    const listed = await queueCore(parent, 'subgoal_list', { status: 'delegated' }, ctx, true);
    const delegated = Array.isArray(listed?.subgoals) ? listed.subgoals : [];
    const summaries = [];
    for (const sg of delegated) summaries.push(await collectChildSummary(parent, sg));
    return { subprojects: summaries };
  }

  async function subprojectMessage(parent, args, ctx) {
    fields(args, ['subgoalId', 'message'], ['subgoalId', 'message']);
    check(typeof args.message === 'string' && args.message.trim().length > 0 && !args.message.includes('\0')
      && Buffer.byteLength(args.message) <= MAX_SUBPROJECT_MESSAGE_BYTES, 'PROJECT_INVALID_INPUT');
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);
    const target = child.meta.main;
    const text = line('parentGuidance', { subgoalId: subgoal.subgoalId, message: args.message });
    check(!child.rebindingMain && target?.identityConfirmed, 'PROJECT_MAIN_UNCONFIRMED');
    const sent = await bounded(track(child, sdk.sessions.send({ sessionId: target.sessionId, text })));
    check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === target.sessionPath,
      'SUBPROJECT_MESSAGE_FAILED');
    return { accepted: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId };
  }

  async function subprojectExtend(parent, args, ctx) {
    const goals = getGoals();
    fields(args, ['subgoalId', 'addAutomaticContinues', 'maxRounds'], ['subgoalId']);
    const hasContinues = Object.hasOwn(args, 'addAutomaticContinues');
    const hasRounds = Object.hasOwn(args, 'maxRounds');
    check(hasContinues || hasRounds, 'PROJECT_INVALID_INPUT');
    if (hasContinues) check(Number.isInteger(args.addAutomaticContinues) && args.addAutomaticContinues >= 1 && args.addAutomaticContinues <= MAX_SUBPROJECT_ADD_CONTINUES, 'PROJECT_INVALID_INPUT');
    if (hasRounds) check(Number.isInteger(args.maxRounds) && args.maxRounds >= 1 && args.maxRounds <= MAX_SUBPROJECT_MAX_ROUNDS, 'PROJECT_INVALID_INPUT');
    check(goals?.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);
    if (hasRounds) {
      await save(child, meta => {
        const current = projectWorkerPolicy(meta) ?? normalizeResearchWorkerPolicy({});
        meta.workerPolicy = normalizeResearchWorkerPolicy({ ...current, maxRounds: args.maxRounds });
      });
    }
    let goalView = null;
    if (hasContinues) {
      try {
        goalView = await goals.extendBudget(child.meta.projectId, {
          addAutomaticContinues: args.addAutomaticContinues, maxLimit: MAX_SUBPROJECT_MAX_CONTINUES,
        });
      } catch (error) {
        if (!hasRounds) throw error;
        return { extended: false, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId,
          maxRounds: args.maxRounds, continuation: 'unconfirmed', code: code(error), message: line('childPartial') };
      }
    }
    const summary = await collectChildSummary(parent, subgoal);
    return { extended: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, goal: goalReply(goalView), summary };
  }

  async function subprojectResume(parent, args, ctx) {
    const goals = getGoals();
    fields(args, ['subgoalId', 'maxAutomaticContinues'], ['subgoalId']);
    const hasContinues = Object.hasOwn(args, 'maxAutomaticContinues') && args.maxAutomaticContinues !== null;
    if (hasContinues) {
      check(Number.isInteger(args.maxAutomaticContinues) && args.maxAutomaticContinues >= 1
        && args.maxAutomaticContinues <= MAX_SUBPROJECT_MAX_CONTINUES, 'PROJECT_INVALID_INPUT');
    }
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);
    // Collect child summary before activating Goal so Core reads never race with post-restart kick() readiness checks.
    if (child.meta.schemaVersion === 2) await pool.roster(child.meta.projectId);
    const priorSummary = await collectChildSummary(parent, subgoal);
    const goalView = await runGoalAction(() => withSubprojectActivation(child, () => goals.resumeByParent(
      child.meta.projectId,
      hasContinues ? { maxAutomaticContinues: args.maxAutomaticContinues } : {},
    )));
    const summary = {
      ...priorSummary,
      state: goalView.state,
      waitReason: goalView.waitReason ?? null,
      budgetUsed: {
        ...priorSummary.budgetUsed,
        continuesUsed: goalView.continuationBudget?.reserved ?? priorSummary.budgetUsed.continuesUsed,
        continuesLimit: goalView.continuationBudget?.limit ?? priorSummary.budgetUsed.continuesLimit,
      },
    };
    subprojectSummaryCache.set(child.meta.projectId, copy(summary));
    return { resumed: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, goal: goalReply(goalView), summary };
  }

  async function stopChild(projectId, force) {
    subprojectSummaryCache.delete(projectId);
    const result = await getGoals().cascadeStop(projectId, { force }).catch(() => null);
    if (!result || result.workerStop?.state === 'unknown') return 'unconfirmed';
    return result.goalCleanupPending || result.workerStop.cleanupPending ? 'pending' : 'settled';
  }

  async function subprojectMerge(parent, args, ctx) {
    fields(args, ['subgoalId', 'factIds', 'mode'], ['subgoalId', 'factIds']);
    check(Array.isArray(args.factIds) && args.factIds.length >= 1 && args.factIds.length <= 64
      && args.factIds.every(f => typeof f === 'string' && FACT_ID.test(f))
      && new Set(args.factIds).size === args.factIds.length, 'PROJECT_INVALID_INPUT');
    const mode = Object.hasOwn(args, 'mode') && args.mode !== null ? args.mode : 'encapsulated';
    check(['encapsulated', 'closure'].includes(mode), 'PROJECT_INVALID_INPUT');
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);
    ready(child);

    // 1. Export & cryptographically verify transitive closure under child's project lock.
    let bundle;
    try { bundle = await queueSubprojectCore(child, 'subproject_export_bundle', { factIds: args.factIds }); }
    catch (error) { throw mapSubprojectCoreError(error, 'subproject_export_bundle') || error; }

    // 2. Mechanically verify seeds/hashes/glossary, write to parent FactGraph + imports.json, and solve subgoal atomically.
    let imported;
    try {
      imported = await queueCore(parent, 'subproject_import_bundle', {
        subgoalId: subgoal.subgoalId,
        mode,
        childProjectId: bundle.childProjectId,
        selectedFactIds: bundle.selectedFactIds,
        reachedSeeds: bundle.reachedSeeds,
        closureFacts: bundle.closureFacts,
        bundleSha256: bundle.bundleSha256,
      }, ctx, true);
    } catch (error) {
      throw mapSubprojectCoreError(error, 'subproject_import_bundle') || error;
    }

    // 3. Cleanly stop child Goal & workers after durable parent merge.
    const settlement = await stopChild(child.meta.projectId, false);
    return { merged: true, settlement, childProjectId: child.meta.projectId, ...imported };
  }

  async function subprojectAbort(parent, args, ctx) {
    fields(args, ['subgoalId', 'outcome', 'reason', 'force'], ['subgoalId', 'reason']);
    const outcome = Object.hasOwn(args, 'outcome') && args.outcome !== null ? args.outcome : 'reclaim';
    check(['reclaim', 'abandon'].includes(outcome), 'PROJECT_INVALID_INPUT');
    check(typeof args.reason === 'string' && args.reason.trim().length > 0 && !args.reason.includes('\0')
      && Buffer.byteLength(args.reason) <= 2048, 'PROJECT_INVALID_INPUT');
    const force = args.force === true;
    const { subgoal, child } = await resolveDelegatedChild(parent, args.subgoalId, ctx);

    // 1. Collect child summary before stopping so partial insights are preserved on reclaim.
    const childSummary = await collectChildSummary(parent, subgoal);

    // 2. Cascade-stop child Goal & workers first.
    const cleanupState = await stopChild(child.meta.projectId, force);

    // 3. On reclaim, write a compact handback summary into parent subgoal memory (best-effort).
    if (outcome === 'reclaim') {
      const claim = truncateUtf8(
        `Subproject ${child.meta.projectId} stopped (${args.reason.trim()}): verifiedFacts=${childSummary.verifiedFactCount ?? 'unknown'}${childSummary.lastSummary ? `; last summary: ${childSummary.lastSummary}` : ''}`,
        2048,
      );
      await queueCore(parent, 'gm_add', {
        kind: 'direction',
        claim,
        verifiable: false,
        links: { subgoal: subgoal.subgoalId, childProjectId: child.meta.projectId },
      }, ctx, true).catch(() => {});
    }

    // 4. Transition parent subgoal delegated -> active (reclaim) or abandoned.
    let undelegated;
    try {
      undelegated = await queueCore(parent, 'subgoal_undelegate', {
        subgoalId: subgoal.subgoalId,
        targetStatus: outcome === 'abandon' ? 'abandoned' : 'active',
        reason: args.reason.trim(),
      }, ctx, true);
    } catch (error) {
      throw mapSubprojectCoreError(error, 'subgoal_undelegate') || error;
    }

    return {
      aborted: true, cleanupState,
      outcome,
      subgoalId: subgoal.subgoalId,
      childProjectId: child.meta.projectId,
      subgoal: undelegated.subgoal,
      childSummary,
    };
  }

  async function subprojectProvenance(projectId, ctx) {
    const p = get(projectId);
    await authorize(p, ctx, false, undefined, { readOnly: true });
    ready(p);
    return queueSubprojectCore(p, 'subproject_provenance', {});
  }

  return Object.freeze({
    getSubprojectSummary,
    withSubprojectActivation,
    delegateSubgoal,
    subprojectStatus,
    subprojectMessage,
    subprojectExtend,
    subprojectResume,
    subprojectMerge,
    subprojectAbort,
    subprojectProvenance,
  });
}
