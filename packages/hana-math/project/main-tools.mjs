import { validateMainTool } from '../objective-tools.mjs';
import { normalizeProjectCoreArguments } from '../project-core-access.mjs';
import { MATERIAL_READ, readMaterial } from '../material-read.mjs';
import { REFERENCE_READ_TOOL } from '../project-references.mjs';
import { check, fields, text, assertNotSuperseded, isProjectSuperseded } from './primitives.mjs';

export function createProjectMainTools({
  boundMain, ready, freshProjects, store, track, queueCore, authorize, withFactMutationLock,
  broadcastMainCorrection, openForBusiness, projects, resumeWithNewMain, peekGoalState, invokeGoal, isActive,
  teamStatus, invokeTeam, notifyCorrection, reconcile, recoverObjectives, notifyDashboard, readReference,
  syncGoalActiveDashboard, syncMainGoalCompleteDashboard, searchLiterature,
}) {
  let goalActions = 0;

  async function runGoalAction(action) {
    openForBusiness(); goalActions++;
    try { return await action(); } finally { goalActions--; }
  }
  async function invokeProjectGoal(action, args, ctx) {
    const p = projects.get(args?.projectId);
    if (!p || action === 'status') return runGoalAction(async () => {
      const goal = await invokeGoal(action, args, ctx);
      if (!p || p.meta.state !== 'ready') return goal;
      const { authorized, capacity, remaining, researchers, inFlight } = await teamStatus(p, ctx, { includeHistory: false });
      return { ...goal, researchers, inFlight, ...(authorized === false ? { authorized } : { capacity, remaining }) };
    });
    check(!p.rebindingMain, 'PROJECT_CONTROL_BUSY');
    p.goalMutationCount = (p.goalMutationCount ?? 0) + 1;
    try {
      return await runGoalAction(() => invokeGoal(action, args, ctx));
    } finally { p.goalMutationCount--; }
  }
  function goalReply(result) {
    if (!result) return result;
    const keys = ['projectId', 'managed', 'state', 'goalId', 'generation', 'nextControlAt', 'nextAuditAt',
      'lastAuditAt', 'authorized', 'capacity', 'remaining', 'researchers', 'inFlight', 'completion', 'completionSemantics', 'error',
      'workerCleanupKnown', 'goalCleanupPending', 'sendInFlight', 'persistenceFailed'];
    const view = Object.fromEntries(keys.filter(k => Object.hasOwn(result, k)).map(k => [k, result[k]]));
    if (result.mainHandoff) {
      const { state, wakeState } = result.mainHandoff;
      view.mainHandoff = { state, ...(wakeState && { wakeState }) };
    }
    if (result.mainDelivery) view.mainDelivery = result.mainDelivery;
    const { workerStop, workerStopReconciliation } = result;
    if (workerStop) view.workerStop = { state: workerStop.state, cleanupPending: workerStop.cleanupPending,
      ...(Number.isSafeInteger(workerStop.generation) && { generation: workerStop.generation }) };
    if (workerStopReconciliation) {
      const { targets, ...summary } = workerStopReconciliation;
      view.workerStopReconciliation = { ...summary, targets: targets?.map(({ runId, complete, state, reasons }) =>
        ({ runId, complete, state, reasons })) ?? null };
    }
    if (result.send) view.lastSend = { state: result.send.state, generation: result.send.generation, at: result.send.at };
    return view;
  }
  async function goal(action, args, ctx) {
    const result = action === 'resume' && args?.newMain === true
      ? await runGoalAction(() => { const { newMain: _, ...resume } = args; return resumeWithNewMain(resume, ctx); })
      : await invokeProjectGoal(action, action === 'resume' && args?.newMain === false
        ? Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'newMain')) : args, ctx);
    openForBusiness();
    if ((action === 'start' || action === 'resume') && result?.state === 'active') {
      await reconcile(result.projectId).catch(() => {});
      await syncGoalActiveDashboard(projects.get(result.projectId), result, ctx, action);
    }
    return goalReply(result);
  }

  async function invokeObjective(name, args, ctx) {
    validateMainTool(name);
    if (name === 'objective_notes') args = { ...args, action: 'read' };
    const readOnly = name === 'fact_get' || name === 'fact_search' || name === MATERIAL_READ || name === REFERENCE_READ_TOOL
      || name === 'fact_graph' && args.action !== 'switch_proof'
      || name === 'fact_prune' && ['preview', 'search'].includes(args.action)
      || name === 'fact_revoke' && args.action === 'preview'
      || ['goal', 'team'].includes(name) && args.action === 'status'
      || name === 'objective' && ['list', 'get'].includes(args.action)
      || ['project_notes', 'objective_notes', 'objective_memory'].includes(name) && ['read', 'search'].includes(args.action);
    const p = await boundMain(ctx, { readOnly });
    ready(p);
    // A superseded generation remains evidence. Only formal corrections may change it.
    if (!readOnly && name !== 'fact_revoke') assertNotSuperseded(p);
    check(p.meta.collaboration === 'objective' && p.meta.main.privatePool, 'PROJECT_MAIN_DENIED');
    const projectId = p.meta.projectId;
    // A restarted session task requires this Main's fresh authority. Never start
    // a replacement just to stop, release, or inspect a stopped team.
    if (!isProjectSuperseded(p.meta) && !freshProjects.has(p) && isActive(projectId) && name !== 'goal'
      && !(name === 'team' && ['withdraw', 'disband'].includes(args.action))) {
      await recoverObjectives(p, ctx, { requireAll: !readOnly });
    }
    if (name === 'goal') {
      const { action, ...payload } = args;
      if (action === 'complete') {
        const { goalId, generation } = peekGoalState(projectId);
        Object.assign(payload, { goalId, generation });
      } else check(action === 'status', 'PROJECT_TOOL_DENIED');
      const result = await invokeProjectGoal(action, { ...payload, projectId }, ctx);
      if (action === 'complete' && result?.state === 'completed') syncMainGoalCompleteDashboard(p, result);
      return goalReply(result);
    }
    if (name === MATERIAL_READ || name === REFERENCE_READ_TOOL) {
      const actor = p.meta.main;
      const recheck = async () => {
        check(await boundMain(ctx, { readOnly: true }) === p && p.meta.main === actor, 'PROJECT_MAIN_DENIED');
        ready(p);
      };
      if (name === MATERIAL_READ) return readMaterial(store, { ...actor, projectId, role: 'main' }, args, recheck);
      return readReference(projectId, args, { subject: ['main', actor.sessionId], recheck });
    }
    if (!name.startsWith('fact_')) return track(p, invokeTeam(p, ctx, name, args, readOnly), { readOnly });
    const operation = 'objective_' + name;
    const input = normalizeProjectCoreArguments(operation, args);
    const call = () => queueCore(p, operation, input, ctx, true);
    if (readOnly) {
      const result = await call();
      await authorize(p, ctx, true, undefined, { readOnly: true, confirmLifecycle: true });
      return result;
    }
    const result = await withFactMutationLock(projectId, call);
    notifyDashboard(projectId);
    if (name !== 'fact_revoke') return result;
    const { impactUnconfirmed } = await broadcastMainCorrection({ projectId, revokedFactIds: result.revokedFactIds, invalidProofs: result.invalidProofs,
      reason: input.reason, actor: 'main' });
    // A notification failure cannot turn a successful correction into a retry.
    const notices = await notifyCorrection(projectId, result, input.reason).catch(() => ({ unconfirmed: true }));
    return { ...result, notices, ...(impactUnconfirmed && { impactUnconfirmed }) };
  }

  async function invoke(name, args, ctx) {
    check(name === 'search_arxiv_theorems', 'PROJECT_TOOL_DENIED');
    ready(await boundMain(ctx));
    fields(args, ['query', 'num_results'], ['query']);
    text(args.query);
    check(Buffer.byteLength(args.query) <= 16384, 'PROJECT_INVALID_INPUT');
    return searchLiterature(args.query, args.num_results ?? 10);
  }
  return { invokeObjective, invoke, goal, pendingGoalActions: () => goalActions };
}
