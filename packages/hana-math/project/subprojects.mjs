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
  sdk,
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
      verifiedFactCount: 0,
      candidateFactIds: [],
      lastSummary: '',
      budgetUsed: {
        continuesUsed: goalState.continuationBudget?.reserved ?? 0,
        continuesLimit: goalState.continuationBudget?.limit ?? (child?.meta?.subprojectMeta?.maxAutomaticContinues ?? DEFAULT_SUBPROJECT_MAX_CONTINUES),
        maxRounds: child ? (projectWorkerPolicy(child.meta)?.maxRounds ?? DEFAULT_SUBPROJECT_MAX_ROUNDS) : 0,
        workers: child ? workersOf(child.meta).length : 0,
      },
    };
    if (!child || child.meta.state !== 'ready' || child.persistenceFailed) return base;
    try {
      const [pageRes, provRes, gmRes] = await Promise.all([
        queueSubprojectCore(child, 'fact_list_page', { limit: 64 }).catch(() => null),
        queueSubprojectCore(child, 'subproject_provenance', {}).catch(() => null),
        queueSubprojectCore(child, 'gm_recent', { kinds: ['elaboration', 'conclusion', 'obstacle'], limit: 1 }).catch(() => null),
      ]);
      const seedIds = new Set(Object.keys(provRes?.seeds ?? {}));
      const items = Array.isArray(pageRes?.page?.facts) ? pageRes.page.facts
        : (Array.isArray(pageRes?.facts) ? pageRes.facts : []);
      const childFacts = items.filter(f => typeof f?.fact_id === 'string' && !seedIds.has(f.fact_id));
      base.verifiedFactCount = childFacts.length;
      base.candidateFactIds = childFacts.slice(-8).map(f => f.fact_id);
      const latest = Array.isArray(gmRes?.entries) ? gmRes.entries[0] : null;
      if (latest) base.lastSummary = truncateUtf8(latest.claim_preview || latest.claimPreview || latest.claim || '', 300);
    } catch { /* keep partial summary */ }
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
        verifiedFactCount: cached?.verifiedFactCount ?? 0,
        candidateFactIds: cached?.candidateFactIds ?? [],
        lastSummary: cached?.lastSummary ?? '',
        budgetUsed: {
          continuesUsed: goalState.continuationBudget?.reserved ?? 0,
          continuesLimit: goalState.continuationBudget?.limit ?? (child.meta.subprojectMeta?.maxAutomaticContinues ?? DEFAULT_SUBPROJECT_MAX_CONTINUES),
          maxRounds: projectWorkerPolicy(child.meta)?.maxRounds ?? DEFAULT_SUBPROJECT_MAX_ROUNDS,
          workers: workersOf(child.meta).length,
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
    fields(args, ['subgoalId', 'extraSeedFactIds', 'workers', 'maxRounds', 'maxAutomaticContinues', 'brief'], ['subgoalId']);
    check(typeof args.subgoalId === 'string' && SUBGOAL_ID.test(args.subgoalId), 'PROJECT_INVALID_INPUT');
    const extraSeeds = Object.hasOwn(args, 'extraSeedFactIds') ? args.extraSeedFactIds : [];
    check(Array.isArray(extraSeeds) && extraSeeds.length <= 128 && extraSeeds.every(f => typeof f === 'string' && FACT_ID.test(f))
      && new Set(extraSeeds).size === extraSeeds.length, 'PROJECT_INVALID_INPUT');
    const workers = Object.hasOwn(args, 'workers') ? args.workers : DEFAULT_SUBPROJECT_WORKERS;
    check(Number.isInteger(workers) && workers >= 1 && workers <= MAX_SUBPROJECT_WORKERS && isProjectWorkerCount(workers), 'PROJECT_INVALID_INPUT');
    const maxRounds = Object.hasOwn(args, 'maxRounds') ? args.maxRounds : DEFAULT_SUBPROJECT_MAX_ROUNDS;
    check(Number.isInteger(maxRounds) && maxRounds >= 1 && maxRounds <= MAX_SUBPROJECT_MAX_ROUNDS, 'PROJECT_INVALID_INPUT');
    const maxAutomaticContinues = Object.hasOwn(args, 'maxAutomaticContinues') ? args.maxAutomaticContinues : DEFAULT_SUBPROJECT_MAX_CONTINUES;
    check(Number.isInteger(maxAutomaticContinues) && maxAutomaticContinues >= 1 && maxAutomaticContinues <= MAX_SUBPROJECT_MAX_CONTINUES, 'PROJECT_INVALID_INPUT');
    const brief = Object.hasOwn(args, 'brief') && args.brief !== null ? args.brief : '';
    check(typeof brief === 'string' && !brief.includes('\0') && Buffer.byteLength(brief) <= MAX_SUBPROJECT_BRIEF_BYTES, 'PROJECT_INVALID_INPUT');

    check((parent.meta.depth ?? 0) < MAX_SUBPROJECT_DEPTH, 'SUBPROJECT_DEPTH_EXCEEDED');
    check(goals?.isActive(parent.meta.projectId), 'SUBPROJECT_PARENT_GOAL_INACTIVE');
    await prepareSubprojectSlots(parent.meta.projectId);
    check(activeSubprojectsFor(parent.meta.projectId).length < MAX_ACTIVE_SUBPROJECTS, 'SUBPROJECT_ACTIVE_LIMIT');

    // Fetch target subgoal and confirm active status.
    let sgReply;
    try { sgReply = await queueCore(parent, 'subgoal_get', { subgoalId: args.subgoalId }, ctx, true); }
    catch (error) { throw mapSubprojectCoreError(error, 'subgoal_get') || error; }
    const subgoal = sgReply?.subgoal;
    check(object(subgoal) && subgoal.subgoalId === args.subgoalId, 'PROJECT_CORE_INVALID_RESULT');
    check(subgoal.status === 'active', 'SUBGOAL_NOT_ACTIVE');

    // Prepare frozen parent seed facts + glossary + historical subgoal notes.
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

    let parentOperatorProfile = 'Hana Math project.';
    try {
      const parentInput = await store.readJson(location(parent, 'input.json'));
      if (typeof parentInput?.operatorProfile === 'string' && parentInput.operatorProfile.trim()) {
        parentOperatorProfile = parentInput.operatorProfile;
      }
    } catch { /* fallback default */ }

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
      schemaVersion: 1,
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
      worker: blank(WORKER),
      ...(workers > 1 ? { extraWorkers: PROJECT_WORKER_IDS.slice(1, workers).map(blank) } : {}),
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
      await store.mkdir(`${BASE}/${childProjectId}`, true);
      freshProjects.add(child);
      await store.write(location(child, 'input.json'), json({
        problem: childProblem,
        operatorProfile: parentOperatorProfile,
        workerPolicy: childPolicy,
        workers,
        startGoal: true,
        parentProjectId: parent.meta.projectId,
        parentSubgoalId: subgoal.subgoalId,
      }));
      await save(child);

      const prepared = await bounded(contexts.prepare({
        projectId: childProjectId,
        problem: childProblem,
        operatorProfile: parentOperatorProfile,
        workerTask: 'Await assignment by the subproject main.',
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
        profiles, cwd, kind, ...(subTitle ? { title: subTitle } : {}), includeGoalTools: true,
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
        await queueCore(parent, 'subgoal_delegate', { subgoalId: subgoal.subgoalId, delegatedProjectId: childProjectId }, ctx, true);
      } catch (error) {
        throw mapSubprojectCoreError(error, 'subgoal_delegate') || error;
      }

      // Start bounded child Goal and deliver subproject kickoff.
      child.meta.startup = { state: 'pending' };
      await save(child);
      goalInfo = await bounded(goals.startFromSetup(childProjectId, binding, { maxAutomaticContinues }));
      const baseKickoff = setupKickoff(child.meta, binding, goalInfo);
      const childKickoff = buildSubprojectKickoff({
        childProjectId,
        parentProjectId: parent.meta.projectId,
        subgoal,
        seedFactIds,
        workers,
        maxRounds,
        maxAutomaticContinues,
        goalInfo,
        baseKickoff,
      });
      const sent = await bounded(track(child, sdk.sessions.send({ sessionId: binding.sessionId, text: childKickoff })));
      check(sent?.accepted === true && sent.ok !== false && !sent.error && sent.sessionPath === binding.sessionPath, 'PROJECT_STARTUP_UNCONFIRMED');
      child.meta.startup = { state: 'accepted' };
      await save(child);

      // Automatically unbind any parent worker previously mounted on this subgoal.
      const unboundParentWorkers = [];
      let parentDirty = false;
      for (const worker of workersOf(parent.meta)) {
        if (worker.assignment?.subgoalId === subgoal.subgoalId) {
          delete worker.assignment.subgoalId;
          parentDirty = true;
          unboundParentWorkers.push(worker.workerId);
          if (typeof contexts.clearWorkerSubgoal === 'function') {
            await contexts.clearWorkerSubgoal({ projectId: parent.meta.projectId, workerId: worker.workerId }).catch(() => {});
          }
        }
      }
      if (parentDirty) await save(parent);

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
        childMainSessionId: binding.sessionId,
        seedFactIds,
        budget: { workers, maxRounds, maxAutomaticContinues },
        unboundParentWorkers,
        summary,
      };
    } catch (error) {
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
    const textBody = `[Parent Main Guidance for ${subgoal.subgoalId}]: ${args.message.trim()}`;
    const sent = await bounded(track(child, sdk.sessions.send({ sessionId: child.meta.main.sessionId, text: textBody })));
    check(sent?.accepted === true && sent.ok !== false && !sent.error, 'SUBPROJECT_MESSAGE_FAILED');
    return { delivered: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, sessionId: child.meta.main.sessionId };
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
      const current = projectWorkerPolicy(child.meta) ?? normalizeResearchWorkerPolicy({});
      child.meta.workerPolicy = normalizeResearchWorkerPolicy({ ...current, maxRounds: args.maxRounds });
      await save(child);
    }
    let goalView = null;
    if (hasContinues) {
      goalView = await goals.extendBudget(child.meta.projectId, {
        addAutomaticContinues: args.addAutomaticContinues,
        maxLimit: MAX_SUBPROJECT_MAX_CONTINUES,
      });
    }
    const summary = await collectChildSummary(parent, subgoal);
    return { extended: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, goal: goalView, summary };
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
    return { resumed: true, subgoalId: subgoal.subgoalId, childProjectId: child.meta.projectId, goal: goalView, summary };
  }

  async function subprojectMerge(parent, args, ctx) {
    const goals = getGoals();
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
    await goals?.cascadeStop(child.meta.projectId, { force: false }).catch(() => {});
    subprojectSummaryCache.delete(child.meta.projectId);
    return { merged: true, childProjectId: child.meta.projectId, ...imported };
  }

  async function subprojectAbort(parent, args, ctx) {
    const goals = getGoals();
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
    await goals?.cascadeStop(child.meta.projectId, { force }).catch(() => {});
    subprojectSummaryCache.delete(child.meta.projectId);

    // 3. On reclaim, write a compact handback summary into parent subgoal memory (best-effort).
    if (outcome === 'reclaim') {
      const claim = truncateUtf8(
        `Subproject ${child.meta.projectId} stopped (${args.reason.trim()}): verifiedFacts=${childSummary.verifiedFactCount}${childSummary.lastSummary ? `; last summary: ${childSummary.lastSummary}` : ''}`,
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
      aborted: true,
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
