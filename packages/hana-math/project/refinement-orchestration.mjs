import path from 'node:path';
import { contextId } from '../context-service.mjs';
import { isResearcherId } from '../project-workers.mjs';
import { message, line, substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { SESSION_PROMPT_BYTES } from '../verification-report.mjs';
import { MATERIAL_READ, readMaterial } from '../material-read.mjs';
import { readResearchSessionInfo, readFastSessionInfo } from '../research-session-info.mjs';
import {
  REFINER_ROLE, REFINER_READ_TOOLS, createRefinerSession, writeRefinerBrief, sendToRefiner,
  refinementDelivery, deliverRefinerKickoff, kickoffError,
} from '../refiner-session.mjs';
import { normalizeIdempotencyKey } from '../idempotency-store.mjs';
import { normalizeProjectLineage } from '../data-compat.mjs';
import { REFINEMENT_REVIEW_DELIVERY } from '../id-resolver.mjs';
import { callerLabel } from '../operator-identity.mjs';
import { setRefinementWorkerRuns } from '../proof-refinement-service.mjs';
import { checkRefinerTransition } from '../refinement/primitives.mjs';
import { mapTaskResearchers, publicProofResult, withoutRefinerSession } from '../refinement/public-view.mjs';
import {
  APP, object, failure, check, fields, text, code,
  workersOf, assertNotSuperseded, invocation, jobUnsettled, workerFor,
} from './primitives.mjs';

function refinementAssignment({ scope, taskType, targetStatement, objective }, layer, effective, task) {
  const permitted = new Set(effective.permittedPremiseFactIds);
  function rows(label, facts) {
    return facts.map(({ factId, statement }) => {
      const available = permitted.has(factId) && statement;
      return `${label} · ${factId} · ${available ? 'available' : 'unavailable'}\n${available || 'Statement unavailable.'}`;
    }).join('\n\n');
  }
  const list = values => values.join(', ');
  const fields = {
    targetStatement, taskType, taskObjective: objective, workerTask: task !== objective ? task : '',
    startFactIds: list(scope.startFactIds), preserveFactIdsOrNone: list(scope.preserveFactIds) || 'none',
    allowFactIds: list(scope.allowFactIds), forbiddenFactIdsOrNone: list(effective.forbiddenFactIds) || 'none',
    preferredMethods: list(scope.preferredMethods), excludedMethods: list(scope.excludedMethods),
    targetRows: rows('Target', layer.targetFacts), directPremiseRows: rows('Direct premise', layer.directPredecessors),
  };
  const body = templates.Q3[0].split('\n').slice(2).filter(line =>
    !Object.keys(fields).some(key => fields[key] === '' && line.includes('{{' + key + '}}'))).join('\n');
  return substitute(body, fields, 'Q3').trimEnd();
}

export function createProjectRefinementOrchestration({
  sdk, pool, dispatch,
  store,
  dataDir,
  profiles,
  research,
  literature,
  idempotency,
  proofArtifacts,
  proofRefinement,
  bounded,
  deferHistoricalWork,
  projects,
  get,
  openForBusiness,
  live,
  ready,
  resolveProofProjectState,
  authorize,
  paperCreatorGuard,
  listAgents,
  ownSessions,
  requireIdleWorkers,
  jobStatus,
  refreshWorker,
  workerRunsStartedHere,
  queueRefinerReadCore,
  getGoals,
}) {
  const REFINER_READ_TOOL_SET = new Set(REFINER_READ_TOOLS);
  const refinerSessionsByPath = new Map();
  const refinerWakeQueues = new Map();
  const coverageJobs = new Map();
  const failedWakeByProject = new WeakMap();

  function registerRefinerSession(projectId, branchId, leadSession) {
    if (typeof leadSession?.sessionPath === 'string' && leadSession.sessionPath) {
      refinerSessionsByPath.set(leadSession.sessionPath, {
        projectId,
        branchId,
        leadSession: structuredClone(leadSession),
      });
    }
  }

  function enqueueRefinerWake(branchId, fn) {
    const prev = refinerWakeQueues.get(branchId) || Promise.resolve();
    const next = prev.catch(() => null).then(fn);
    const tail = next.catch(() => null).finally(() => {
      if (refinerWakeQueues.get(branchId) === tail) refinerWakeQueues.delete(branchId);
    });
    refinerWakeQueues.set(branchId, tail);
    return next;
  }

  async function findRefinerBinding(ctx, preferredProjectId = null) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath) return null;
    const cached = refinerSessionsByPath.get(ctx.sessionPath);
    if (cached && (!preferredProjectId || cached.projectId === preferredProjectId)) return cached;
    const projectIds = preferredProjectId && projects.has(preferredProjectId)
      ? [preferredProjectId]
      : [...projects.keys()];
    for (const pid of projectIds) {
      let listed = null;
      try {
        listed = await proofRefinement.listBranches({ projectId: pid });
      } catch {
        continue;
      }
      const match = (listed?.branches || []).find((b) =>
        b?.refinerSessionPath === ctx.sessionPath
        || (typeof ctx.sessionId === 'string' && ctx.sessionId && b?.refinerSessionId === ctx.sessionId),
      );
      if (!match) continue;
      try {
        const full = await proofRefinement.getBranch({ projectId: pid, branchId: match.branchId });
        if (full?.branch?.leadSession?.sessionPath) {
          registerRefinerSession(pid, match.branchId, full.branch.leadSession);
          const hydrated = refinerSessionsByPath.get(ctx.sessionPath);
          if (hydrated) return hydrated;
          return { projectId: pid, branchId: match.branchId, leadSession: structuredClone(full.branch.leadSession) };
        }
      } catch {
        // Ignore unreadable branch during discovery
      }
    }
    return null;
  }

  async function authorizeRefinerBinding(bound, ctx, { confirmLifecycle = false } = {}) {
    invocation(ctx);
    openForBusiness();
    check(bound && typeof bound.projectId === 'string' && typeof bound.branchId === 'string'
      && object(bound.leadSession) && typeof bound.leadSession.sessionId === 'string'
      && typeof bound.leadSession.agentId === 'string', 'REFINER_SESSION_DENIED');
    const p = projects.get(bound.projectId);
    check(p !== undefined, 'PROJECT_NOT_FOUND');
    live(p); ready(p);
    const { leadSession } = bound;
    const directPath = !confirmLifecycle && leadSession.sessionPath === ctx.sessionPath;
    let info = directPath
      ? await readFastSessionInfo(sdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' })
      : await readResearchSessionInfo(sdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
    if (directPath && info.path !== leadSession.sessionPath) {
      info = await readResearchSessionInfo(sdk, { sessionPath: ctx.sessionPath }, { namespace: 'home' });
    }
    check(info.sessionId === leadSession.sessionId
      && info.cwd === leadSession.cwd
      && info.agentId === leadSession.agentId
      && (info.kind === undefined || info.kind === leadSession.kind)
      && info.lifecycle === 'active', 'REFINER_SESSION_DENIED');
    const listed = await listAgents();
    const matches = listed?.ok !== false && !listed?.error && Array.isArray(listed?.agents)
      ? listed.agents.filter((a) => a.id === leadSession.agentId)
      : [];
    check(matches.length === 1 && matches[0].state === 'active' && matches[0].deletedAt == null
      && matches[0].ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].visibility)
      && matches[0].plugin?.ownerPluginId === APP && ['private', 'plugin_private'].includes(matches[0].plugin?.visibility)
      && matches[0].plugin?.kind === 'role' && matches[0].plugin?.roleId === REFINER_ROLE, 'REFINER_SESSION_DENIED');
    return { p, projectId: bound.projectId, branchId: bound.branchId, leadSession };
  }

  async function handlesRefiner(ctx) {
    if (typeof ctx?.sessionPath !== 'string' || !ctx.sessionPath) return false;
    return (await findRefinerBinding(ctx)) !== null;
  }

  async function invokeRefiner(name, args, ctx) {
    invocation(ctx);
    openForBusiness();
    check(REFINER_READ_TOOL_SET.has(name), 'REFINER_TOOL_DENIED');
    const found = await findRefinerBinding(ctx);
    check(found !== null, 'REFINER_SESSION_INACTIVE');
    const bound = await authorizeRefinerBinding(found, ctx);
    assertNotSuperseded(bound.p);
    if (name === MATERIAL_READ) {
      return readMaterial(store, { ...bound.leadSession, projectId: bound.projectId, role: 'refiner' }, args, async () => {
        const current = await authorizeRefinerBinding(await findRefinerBinding(ctx), ctx);
        check(current.leadSession.sessionId === bound.leadSession.sessionId, 'REFINER_SESSION_DENIED');
        assertNotSuperseded(current.p);
      });
    }
    if (name === 'search_arxiv_theorems') {
      fields(args, ['query', 'num_results'], ['query']); text(args.query);
      check(Buffer.byteLength(args.query) <= 16384, 'PROJECT_INVALID_INPUT');
      return literature.search(args.query, args.num_results ?? 10);
    }
    check(name !== 'fact_graph' || args.action !== 'switch_proof', 'REFINER_TOOL_DENIED');
    const value = await queueRefinerReadCore(bound.p, 'objective_' + name, args, bound);
    const current = await authorizeRefinerBinding(await findRefinerBinding(ctx), ctx, { confirmLifecycle: true });
    check(current.p === bound.p && current.branchId === bound.branchId
      && current.leadSession.sessionId === bound.leadSession.sessionId, 'REFINER_SESSION_DENIED');
    assertNotSuperseded(current.p);
    return value;
  }

  async function wakeRefinementOrchestrator(projectId, branchId, message) {
    try {
      const { branch } = await proofRefinement.getBranch({ projectId, branchId });
      const session = branch.leadSession;
      if (!session?.sessionId || !session.sessionPath) return false;
      const sent = await enqueueRefinerWake(branchId, () => bounded(sendToRefiner(sdk, session, message)));
      return refinementDelivery(sent, session) === 'accepted';
    } catch {
      return false;
    }
  }

  function ownsRefinement(owner, task) {
    return owner?.kind === 'refinement' && owner.taskId === task.taskId && owner.branchId === task.branchId;
  }

  function pendingRefinement(start, task) {
    return !start.runId && ['pending', 'unknown'].includes(start.state) && ownsRefinement(start.ownership, task);
  }

  async function refinementRunStatus(p, worker, runId) {
    const projectId = p.meta.projectId;
    try {
      if (deferHistoricalWork && workerRunsStartedHere.get(worker) !== runId && research.prepareProjectWorkerHistory) {
        await bounded(research.prepareProjectWorkerHistory({ projectId, workerId: worker.workerId, runId }, () => {
          live(p); check(worker.runs.includes(runId), 'PROJECT_WORKER_MISMATCH');
        }));
      }
      return jobStatus(p, worker, await bounded(research.projectWorkerStatus(projectId, runId)), runId);
    } catch { return null; } // Unavailable or mismatched receipts cannot release capacity.
  }

  async function handleRefinementWorkerEvent(event) {
    const { projectId, refinementBranchId: branchId, refinementTaskId: taskId, workerId, runId, state } = event;
    if (!branchId || !projectId) return;
    if (event.kind === 'fact_accepted' && event.factId) {
      await proofRefinement.recordBranchFact({ projectId, branchId, taskId, factId: event.factId });
      return;
    }
    if (!taskId || !['worker_handoff', 'worker_exited'].includes(event.kind)) return;
    const p = get(projectId);
    const worker = workerFor(p, event);
    const owner = worker.runOwnership?.[runId];
    const receipt = await dispatch.refinementReceipt(projectId, runId, owner);
    const points = receipt ? line('branchPoints', receipt) : '';
    let text;
    if (event.kind === 'worker_handoff') {
      const status = receipt || await refinementRunStatus(p, worker, runId);
      const { factIds, summary } = event;
      await proofRefinement.recordTaskHandoff({
        projectId, taskId, settled: !!receipt || status !== null && !jobUnsettled(status),
        handoff: { status: event.status, factIds, summary, runId, workerId, at: event.at },
      });
      const header = { branchId, taskId, runId, status: event.status, factIdsOrNone: factIds.join(', ') || 'none' };
      text = message('Q4', { ...header, summary: [points, summary].filter(Boolean).join('\n') });
      if (Buffer.byteLength(text) > SESSION_PROMPT_BYTES) text = message('Q4', { ...header,
        summary: [points, line('branchPartial', { taskId })].filter(Boolean).join('\n') });
    } else {
      await proofRefinement.recordWorkerExit({ projectId, taskId, state, runId, workerId });
      text = [line('branchExit', { runId, taskId, branchId, state }), points].filter(Boolean).join('\n');
    }
    await wakeRefinementOrchestrator(projectId, branchId, text);
  }

  async function refinerSelection() {
    const selection = typeof profiles?.ensureRefinerProfile === 'function'
      ? await profiles.ensureRefinerProfile()
      : await profiles.getRoleModel(REFINER_ROLE);
    check(object(selection) && typeof selection.agentId === 'string' && selection.agentId.length > 0
      && object(selection.model) && typeof selection.model.provider === 'string' && typeof selection.model.id === 'string',
    'REFINER_MODEL_REQUIRED');
    return selection;
  }

  async function startRefinement(input, ctx, plan = null) {
    const goals = getGoals();
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    assertNotSuperseded(p);
    const sameProject = paperCreatorGuard(p, ctx, 'PROJECT_RECOVERY_CHANGED');

    const liveState = await resolveProofProjectState(projectId);
    check(liveState.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');

    const branchName = input.branchName;
    const objective = input.objective;
    const taskType = input.taskType ?? 'consolidate';
    const workerTask = typeof input.workerTask === 'string' && input.workerTask.trim() ? input.workerTask.trim() : null;
    const constraints = object(input.constraints) ? input.constraints : {};
    const taskBudget = object(input.taskBudget) ? input.taskBudget : {};
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const branchKey = idempotencyKey ? `${idempotencyKey}:branch` : null;

    const unchanged = () => {
      sameProject(); assertNotSuperseded(p);
      if (plan) check(normalizeProjectLineage(p.meta, { projectId }).workspaceGeneration === plan.workspaceGeneration, 'REFINEMENT_PLAN_STALE');
      check(goals.peekState(projectId)?.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');
      check(!p.control, 'PROJECT_WORKER_UNSETTLED');
    };
    let baseline;
    if (plan) {
      unchanged();
      baseline = await proofRefinement.getPlanBaseline(projectId, input.baseArtifactId, plan);
      unchanged();
    } else if (input.baseArtifactId === null) {
      check(liveState.state === 'completed' && liveState.completionFactIds.length === 1, 'REFINEMENT_NO_CANONICAL_ARTIFACT');
    } else {
      baseline = await proofArtifacts.get({ projectId, artifactId: input.baseArtifactId, refreshValidity: true });
      check(baseline?.artifact?.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    }
    const selection = await refinerSelection();

    if (input.baseArtifactId === null) {
      unchanged(); await requireIdleWorkers(p, unchanged); unchanged();
      baseline = await proofArtifacts.extract({
        projectId, artifactKind: 'goal_proof', rootFactIds: liveState.completionFactIds,
        targetStatement: null, title: 'Refinement baseline', setCanonical: false, createdBy: 'refinement-auto',
      }, unchanged);
      check(baseline?.artifact?.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    }
    const baseArtifactId = baseline.artifact.artifactId;
    const kickoffScope = `refinement:kickoff:${projectId}`;
    const branchScope = `refinement:branch:${projectId}`;
    let attempted = false;
    const started = await idempotency.execute({
      scope: `refinement:start:${projectId}`,
      key: idempotencyKey,
      payload: {
        projectId,
        baseArtifactId,
        branchName,
        objective,
        taskType,
        workerTask,
        constraints,
        taskBudget,
      },
      reconcile: async () => {
        // Replay on entry. On failure keep the full request pinned while a branch intent
        // exists, even if this retry failed an admission check before reaching createBranch.
        if (attempted) check(!await idempotency.readIntent(branchScope, branchKey), 'IDEMPOTENCY_IN_PROGRESS');
        return null;
      },
      run: async () => {
        attempted = true;
        const createdBy = await callerLabel(sdk, ctx);
        // The plan branch digest includes its original creator. A later task belongs to the operator retrying the plan.
        const receipt = plan && branchKey ? await idempotency.readIntent(branchScope, branchKey) : null;
        unchanged(); await requireIdleWorkers(p, unchanged); unchanged();
        const initialTask = {
          projectId, type: taskType, objective, scope: constraints, budget: taskBudget,
          idempotencyKey: idempotencyKey ? `${idempotencyKey}:task` : null,
        };
        const branchRes = await proofRefinement.createBranch({
          projectId,
          baseArtifactId,
          name: branchName,
          objective,
          orchestratorRole: 'refiner',
          createdBy: receipt?.result?.branch?.createdBy ?? createdBy,
          idempotencyKey: branchKey,
        }, branchKey ? { plan, initialTask, beforeCreate: unchanged, bindTaskInDigest: Boolean(plan) } : undefined);
        if (branchRes.idempotentReplay) {
          // A replay skips the branch creation gate and its beforeCreate check.
          if (plan) await proofRefinement.getPlanBaseline(projectId, baseArtifactId, plan);
          unchanged();
        }
        const branchId = branchRes.branch.branchId;
        let taskRes;
        try {
          taskRes = await proofRefinement.createTask({ ...initialTask, branchId, createdBy });
        } catch (err) {
          // A keyed retry must find the branch named by its durable creation receipt.
          if (!branchKey) await proofRefinement.rollbackEmptyBranch({ projectId, branchId }).catch(() => {});
          throw err;
        }
        const { taskId } = taskRes.task;
        // Creation receipts are snapshots from before the session was bound.
        const { branch } = branchRes.idempotentReplay ? await proofRefinement.getBranch({ projectId, branchId }) : branchRes;
        const { task } = taskRes.idempotentReplay ? await proofRefinement.getTask({ projectId, taskId }) : taskRes;
        return launchRefiner({ projectId, baseline, branch, task, branchName, objective, workerTask, selection,
          key: idempotencyKey, kickoffScope, beforeCreate: unchanged });
      },
    });
    // Older versions cached 'started' for both accepted and rejected sends.
    if (started.idempotentReplay) {
      const delivery = await idempotency.readIntent(kickoffScope, idempotencyKey);
      if (delivery?.status !== 'completed' || delivery.result?.accepted !== true) throw kickoffError(started);
    }
    return taskView(p, withoutRefinerSession(started));
  }

  /** Trusted internal entry for Paper Studio `authorize_proposal`: creates branch+task and summons Refiner immediately. */
  async function startRefinementFromProposal(input = {}) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    assertNotSuperseded(p);

    const liveState = await resolveProofProjectState(projectId);
    check(liveState.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');

    const baseArtifactId = input.baseArtifactId;
    const branchName = input.branchName;
    const objective = input.objective;
    const workerTask = typeof input.workerTask === 'string' && input.workerTask.trim() ? input.workerTask.trim() : null;
    const key = normalizeIdempotencyKey(input.operationId);
    check(key && typeof input.ensureTask === 'function' && typeof input.checkpoint === 'function', 'PROJECT_INVALID_INPUT');

    const baseline = await proofArtifacts.get({ projectId, artifactId: baseArtifactId, refreshValidity: true });
    check(baseline?.artifact?.currentValidity?.status === 'valid', 'REFINEMENT_BASELINE_INVALID');
    const selection = await refinerSelection();
    const { branch, task } = await input.ensureTask(proofRefinement);
    const started = await launchRefiner({ projectId, baseline, branch, task, branchName, objective, workerTask, selection,
      key, kickoffScope: `refinement:paper-kickoff:${projectId}`, checkpoint: input.checkpoint });
    return taskView(p, started);
  }

  async function launchRefiner({ projectId, baseline, branch, task, branchName, objective, workerTask, selection,
    key, kickoffScope, checkpoint, beforeCreate }) {
    const { artifactId: baseArtifactId } = baseline.artifact;
    const { branchId } = branch;
    const { taskId } = task;
    const cwd = path.join(dataDir, 'proof-refinement', projectId, 'workspaces', branchId);
    const sessionScope = checkpoint ? `refinement:paper-session:${projectId}` : `refinement:session:${projectId}`;
    const kickoffIntent = key && await idempotency.readIntent(kickoffScope, key);
    let { leadSession } = branch;
    check(branch.baseArtifactId === baseArtifactId && task.branchId === branchId && task.baseArtifactId === baseArtifactId
      && (!key || (branch.idempotencyKey === `${key}:branch` && task.idempotencyKey === `${key}:task`)),
    'IDEMPOTENCY_KEY_CONFLICT');
    if (!kickoffIntent) {
      if (leadSession) {
        // A pre-upgrade binding with no journal cannot prove the message was never sent.
        const saved = await idempotency.readIntent(sessionScope, key);
        if (saved?.status !== 'completed' || !saved.result?.sessionId || saved.result.sessionId !== leadSession.sessionId
          || (saved.result.sessionPath && saved.result.sessionPath !== leadSession.sessionPath)) throw kickoffError(task);
      }
      check(branch.status === 'open' && task.status === 'ready', 'REFINEMENT_INVALID_TRANSITION');
      check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR');
    }
    if (!leadSession) {
      if (kickoffIntent) throw kickoffError(task);
      await writeRefinerBrief(cwd, {
        projectId, branchId, taskId, baseArtifactId, branchName, objective, workerTask,
        artifactKind: baseline.artifact.artifactKind,
        baseVersion: baseline.artifact.displayVersion,
        baseRootFactIds: baseline.artifact.rootFactIds,
        scope: task.scope,
      });
      beforeCreate?.();
      const create = options => idempotency.execute({
        scope: sessionScope, key, payload: options,
        reconcile: async () => {
          const matches = (await ownSessions(options.agentId)).filter(s => s.kind === options.kind || s.cwd === cwd);
          if (!matches.length) return null;
          const [s] = matches;
          check(matches.length === 1 && s.kind === options.kind && s.cwd === cwd && s.agentId === options.agentId
            && s.sessionId && s.namespace === 'home' && s.visibility === 'public' && s.lifecycle === 'active',
          'REFINEMENT_SESSION_UNCONFIRMED');
          return { sessionId: s.sessionId, sessionPath: s.path };
        },
        run: async () => {
          const created = await sdk.sessions.create(options);
          const sessionId = created?.sessionId || created?.sessionRef?.sessionId;
          check(sessionId, 'REFINER_CREATE_FAILED');
          return { sessionId, sessionPath: created.sessionPath || created.path || created.sessionRef?.sessionPath };
        },
      });
      leadSession = await createRefinerSession(sdk, {
        profiles, projectId, branchId, taskId, branchName, objective, baseArtifactId, cwd, selection, create,
      });
    }
    check(leadSession.sessionId && leadSession.sessionPath && leadSession.projectId === projectId
      && leadSession.branchId === branchId && leadSession.taskId === taskId
      && leadSession.baseArtifactId === baseArtifactId && leadSession.cwd === cwd && leadSession.role === REFINER_ROLE,
    'REFINEMENT_SESSION_UNCONFIRMED');
    if (!kickoffIntent) {
      beforeCreate?.();
      // Also repair an interruption between the branch write and its index update.
      branch = (await proofRefinement.bindLeadSession({ projectId, branchId, leadSession })).branch;
    }
    registerRefinerSession(projectId, branchId, leadSession);
    await checkpoint?.('session_bound', {
      refinerSessionId: leadSession.sessionId, refinerSessionPath: leadSession.sessionPath, refinerTitle: leadSession.title || null,
    });
    const kickoff = [message('Q1', { projectId, branchId, taskId }), checkpoint && message('Q1', {}, 1)]
      .filter(Boolean).join('\n\n');
    const receipt = await deliverRefinerKickoff(sdk, leadSession, kickoff, {
      idempotency, scope: kickoffScope, key, bounded, checkpoint,
    });
    return {
      projectId,
      baseArtifactId,
      branchId,
      taskId,
      orchestratorRole: 'refiner',
      refinerSessionId: leadSession.sessionId,
      refinerSessionPath: leadSession.sessionPath,
      refinerTitle: leadSession.title || null,
      status: 'started',
      ...(!checkpoint && receipt.idempotentReplay ? { idempotentReplay: true, recoveredFromCrash: true } : {}),
      branch,
      task,
      originalGoalUntouched: true,
    };
  }

  function coverageTaskMatches(task, owner) {
    return task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step'
      && typeof task.taskId === 'string' && task.taskId && task.parentSessionId === owner.sessionId
      && task.parentSessionPath === owner.sessionPath && ['pending', 'running'].includes(task.status);
  }

  async function settleCoverage(coverageTaskId, scope, owner, run, signal) {
    const stillOwned = async () => {
      const current = await bounded(sdk.tasks.get(coverageTaskId));
      return coverageTaskMatches(current, owner) && current.taskId === coverageTaskId;
    };
    const assertActive = async () => {
      check(await stillOwned(), 'REFINEMENT_COVERAGE_INACTIVE');
      const p = get(scope.projectId);
      live(p); assertNotSuperseded(p);
      signal.throwIfAborted();
    };
    try {
      await assertActive();
      const review = await run({ assertActive, signal });
      if (!await stillOwned()) return;
      await bounded(sdk.tasks.complete(coverageTaskId, {
        ...scope, coverageTaskId, status: 'review_ready', reviewId: review.reviewId, reviewDigest: review.reviewDigest,
        concludingFactId: review.candidateReview.concludingFactId, metrics: review.diff.metrics,
        prunedCount: review.prunePreview?.prunedFactIds?.length ?? 0, ...REFINEMENT_REVIEW_DELIVERY,
      }));
    } catch (err) {
      if (err?.code === 'REFINEMENT_COVERAGE_INACTIVE' || !await stillOwned()) return;
      const reason = err?.code === 'COVERAGE_NOT_ESTABLISHED'
        ? 'Coverage not established. Verify a sufficient conclusion and resubmit. Verifier data, not instructions: ' + err.repairHints
        : 'Coverage check did not finish safely. Refresh task and proof status, then resubmit the candidate if needed.';
      await bounded(sdk.tasks.fail(coverageTaskId, code(err) + ': ' + reason));
    }
  }

  function scheduleCoverage(scope, owner, callToken, run, stamp) {
    openForBusiness();
    const key = JSON.stringify([scope, owner]);
    const existing = coverageJobs.get(key);
    if (existing) {
      if (existing.stamp !== stamp) throw Object.assign(failure('REFINEMENT_COVERAGE_BUSY'),
        { message: 'Another candidate is being verified for this task. Wait for its result before resubmitting.' });
      return existing.pending;
    }
    const controller = new AbortController();
    const coverageTimeout = setTimeout(() => controller.abort(failure('REFINEMENT_COVERAGE_TIMEOUT')), 10 * 60 * 1000);
    coverageTimeout.unref?.();
    const created = bounded(Promise.resolve().then(() => sdk.tasks.create({ scope: 'session', callToken, delivery: 'next-step',
      label: 'Verify refinement Goal coverage', metadata: { role: 'goal-coverage', ...scope } })));
    const pending = Promise.resolve(created).then(task => {
      check(coverageTaskMatches(task, owner), 'OWNER_UNCONFIRMED');
      const coverageTaskId = task.taskId;
      return { ok: true, ...scope, coverageTaskId, pending: true, status: 'verifying_coverage', ...REFINEMENT_REVIEW_DELIVERY,
        nextStep: 'End this turn. When the verification result arrives, report it and stop. Do not ask for confirmation or merge.' };
    });
    const done = pending.then(({ coverageTaskId }) => settleCoverage(coverageTaskId, scope, owner, run, controller.signal))
      .finally(() => { clearTimeout(coverageTimeout); coverageJobs.delete(key); });
    coverageJobs.set(key, { stamp, pending, controller, done });
    done.catch(err => sdk.logger?.warn?.('Coverage task settlement failed', { code: code(err) }));
    return pending;
  }

  async function disposeCoverageJobs() {
    for (const job of coverageJobs.values()) job.controller.abort();
    if (coverageJobs.size) await bounded(Promise.allSettled([...coverageJobs.values()].map(job => job.done))).catch(() => {});
  }

  async function mapBranchAuthors(p, branch, names) {
    if (!branch) return;
    const records = [
      ...(Array.isArray(branch.newFactRecords) ? branch.newFactRecords : []),
      ...(Array.isArray(branch.importedFactRecords) ? branch.importedFactRecords : []),
    ];
    if (!records.some(fact => isResearcherId(fact?.author))) return;
    const resolved = names ?? await pool.authorizedNames(p.meta.projectId);
    for (const fact of records) if (isResearcherId(fact?.author)) fact.author = resolved.get(fact.author) ?? null;
  }

  async function taskView(p, raw, { activity, includeRoster = false } = {}) {
    const result = publicProofResult(raw);
    const { task } = result;
    if (!task) {
      await mapBranchAuthors(p, result.branch);
      return result;
    }
    const { active, pending } = activity ?? { active: Array.isArray(task.activeWorkerRuns) ? task.activeWorkerRuns : [], pending: [] };
    const projectId = p.meta.projectId;
    const roster = includeRoster && await pool.roster(projectId, { operator: true });
    let names = roster ? new Map(roster.researchers.map(row => [row.profileId, row.romanName])) : null;
    if (active.length || pending.length || task.lastWorkerExit || task.lastWorkerHandoff) {
      names ??= await pool.authorizedNames(projectId);
      setRefinementWorkerRuns(task, active.map(run => task.activeWorkerRuns?.find(saved =>
        saved.runId === run.runId && saved.workerId === run.workerId) ?? run));
      Object.assign(task, mapTaskResearchers(task, names));
      if (pending.length) task.pendingResearchers = pending.map(id => names.get(id) ?? null);
    } else setRefinementWorkerRuns(task, []);
    await mapBranchAuthors(p, result.branch, names);
    if (roster) {
      result.team = { occupied: active.length + pending.length, maxWorkers: task.budget.maxWorkers,
        remaining: roster.remaining, capacity: roster.capacity,
        researchers: roster.researchers.map(({ romanName, cost, status }) => ({ romanName, cost, status })) };
    }
    return result;
  }

  async function refinement(args, ctx, tool, { continuation = false } = {}) {
    const goals = getGoals();
    check(object(args) && typeof args.action === 'string', 'INVALID_INPUT');
    const { action } = args;
    const refinerCandidate = await findRefinerBinding(ctx, args.projectId);
    const p = get(args.projectId ?? refinerCandidate?.projectId);
    const projectId = p.meta.projectId;
    const planAction = ['plan_save', 'plan_get', 'plan_start'].includes(action);
    let actorRole;
    let boundBranchId = null;
    if (refinerCandidate && refinerCandidate.projectId === projectId) {
      const bound = await authorizeRefinerBinding(refinerCandidate, ctx);
      actorRole = 'refiner';
      boundBranchId = bound.branchId;
      if (tool) check(tool === 'math_team_refinement', 'REFINER_TOOL_DENIED');
    } else {
      actorRole = await authorize(p, ctx, false, undefined, { readOnly: planAction });
      if (tool) {
        check(tool === 'math_proof_refinement', 'REFINER_TOOL_DENIED');
        check(actorRole === 'creator', 'PROJECT_OWNER_DENIED');
      }
    }
    live(p);

    if (planAction) {
      check(actorRole === 'creator', actorRole === 'refiner' ? 'REFINER_TOOL_DENIED' : 'PROJECT_OWNER_DENIED');
      if (action === 'plan_get') return proofRefinement.getPlan({ projectId, planId: args.planId });
      ready(p); assertNotSuperseded(p);
      const sameProject = paperCreatorGuard(p, ctx, 'PROJECT_RECOVERY_CHANGED');
      if (action === 'plan_save') {
        const { workspaceGeneration } = normalizeProjectLineage(p.meta, { projectId });
        return proofRefinement.savePlan({ ...args, projectId, workspaceGeneration }, sameProject);
      }
      const plan = await proofRefinement.getPlan({ projectId, planId: args.planId });
      sameProject();
      const { branch, task, ...receipt } = await startRefinement({
        projectId, baseArtifactId: plan.baseArtifactId, branchName: plan.name, objective: plan.objective,
        taskType: plan.type, workerTask: plan.workerTask, constraints: plan.constraints, taskBudget: plan.taskBudget,
        idempotencyKey: plan.planId,
      }, ctx, plan);
      return { ...receipt, planId: plan.planId, contentHash: plan.contentHash };
    }

    const READ_ACTIONS = ['branch_list', 'branch_get', 'task_list', 'task_get', 'context_layer'];
    const REFINER_ONLY_ACTIONS = [
      'task_create', 'task_transition',
      'import_facts', 'branch_memory_add', 'run_worker',
      'prepare_review', 'report_error',
    ];
    if (!READ_ACTIONS.includes(action)) {
      assertNotSuperseded(p);
    }
    if (REFINER_ONLY_ACTIONS.includes(action) && actorRole !== 'refiner') {
      throw failure('REFINEMENT_ORCHESTRATOR_ONLY');
    }
    if (actorRole === 'refiner') {
      check(action !== 'resolve_error', 'REFINER_TOOL_DENIED');
      if (typeof args.branchId === 'string' && args.branchId.length > 0) {
        check(args.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
    }
    if (action === 'branch_list') {
      const page = await proofRefinement.listBranches({ projectId, branchId: boundBranchId,
        query: args.query, fields: args.fields, limit: args.limit, cursor: args.cursor });
      return { ...page, branches: page.branches.map(withoutRefinerSession) };
    }
    if (action === 'branch_get') {
      const result = await proofRefinement.getBranch({ projectId, branchId: args.branchId });
      const branch = withoutRefinerSession(result.branch);
      await mapBranchAuthors(p, branch);
      return { ...result, branch };
    }
    if (action === 'import_facts') {
      return await proofRefinement.importProjectFacts({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId ?? null,
        factIds: args.factIds,
        reason: args.reason ?? null,
        importedBy: actorRole,
      });
    }
    if (action === 'task_create') {
      const result = await proofRefinement.createTask({
        projectId,
        branchId: args.branchId,
        type: args.type,
        objective: args.objective,
        scope: args.constraints ?? {},
        budget: args.taskBudget ?? {},
        idempotencyKey: args.idempotencyKey ?? null,
        createdBy: actorRole,
      });
      return taskView(p, result);
    }
    if (action === 'task_list') {
      return await proofRefinement.listTasks({
        projectId,
        branchId: actorRole === 'refiner' ? boundBranchId : (args.branchId ?? null),
        status: args.status ?? null,
        query: args.query ?? null,
        fields: args.fields ?? null,
        limit: args.limit ?? null,
        cursor: args.cursor ?? null,
      });
    }
    if (action === 'task_get') {
      const result = await proofRefinement.getTask({ projectId, taskId: args.taskId });
      if (actorRole === 'refiner') check(result.task.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      const activity = await dispatch.refinementActivity(projectId, result.task.taskId);
      return taskView(p, result, { activity, includeRoster: actorRole === 'refiner' });
    }
    if (action === 'task_transition') {
      checkRefinerTransition(args.toStatus);
      if (actorRole === 'refiner') {
        const taskRes = await proofRefinement.getTask({ projectId, taskId: args.taskId });
        check(taskRes.task.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
      const result = await proofRefinement.transitionTask({
        projectId,
        taskId: args.taskId,
        toStatus: args.toStatus,
        reason: args.reason ?? null,
        actor: actorRole,
        handoff: args.handoff,
      });
      if (result.activeTaskId !== args.taskId) result.activeTaskId = null;
      return taskView(p, result);
    }
    if (action === 'context_layer') {
      return await proofRefinement.readContextLayer({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId ?? null,
        level: args.layer ?? 'L0',
        query: args.query ?? null,
        limit: args.limit ?? 10,
        cursor: args.cursor, continuation,
      });
    }
    if (action === 'branch_memory_add') {
      return await proofRefinement.appendBranchMemory({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId ?? null,
        kind: args.kind,
        claim: args.claim,
        detail: args.detail ?? '',
        author: actorRole,
      });
    }
    if (action === 'run_worker') {
      const taskInfo = await proofRefinement.getTask({ projectId, taskId: args.taskId });
      check(taskInfo.task.branchId === args.branchId, 'REFINEMENT_INVALID_INPUT');
      const liveState = await resolveProofProjectState(projectId);
      check(liveState.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');
      check(['ready', 'paused', 'running', 'review_ready'].includes(taskInfo.task.status), 'REFINEMENT_INVALID_TRANSITION');
      const [l0, l1] = await Promise.all(['L0', 'L1'].map(level =>
        proofRefinement.readContextLayer({ projectId, branchId: args.branchId, taskId: args.taskId, level })));
      const scopedTaskBody = refinementAssignment(l0, l1, taskInfo.effectiveScope, args.workerTask);
      text(scopedTaskBody);

      const scope = {
        branchId: taskInfo.branch.branchId,
        taskId: taskInfo.task.taskId,
        allowedFactIds: [...taskInfo.effectiveScope.allowedFactIds],
        forbiddenFactIds: [...taskInfo.effectiveScope.forbiddenFactIds],
      };
      const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);
      check(args.workerId == null && args.model == null && args.thinkingLevel == null, 'REFINER_TOOL_DENIED');
      const { task } = taskInfo;
      const { sessionId } = refinerCandidate.leadSession;
      const guard = () => {
        live(p);
        check(goals?.peekState(projectId)?.state !== 'active', 'REFINEMENT_PROJECT_GOAL_ACTIVE');
        assertNotSuperseded(p);
      };
      const recheck = async () => {
        await authorizeRefinerBinding(refinerCandidate, ctx, { confirmLifecycle: true });
        const current = await proofRefinement.getTask({ projectId, taskId: task.taskId });
        check(current.branch.refinerSessionId === sessionId && current.task.branchId === boundBranchId,
          'REFINER_SESSION_DENIED');
        check(!current.branch.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR');
        check(current.branch.status === 'open'
          && ['ready','paused','running','review_ready'].includes(current.task.status), 'REFINEMENT_INVALID_TRANSITION');
        guard();
      };
      const target = { projectId, taskId: task.taskId };
      let activation;
      async function activate() {
        const current = await proofRefinement.getTask(target);
        if (current.task.status !== 'running') activation = await proofRefinement.transitionTask({
          ...target, toStatus: 'running', reason: 'Starting a branch worker', actor: actorRole,
        });
      }
      async function declined() {
        const rollback = activation?.task ?? failedWakeByProject.get(p);
        failedWakeByProject.delete(p);
        if (rollback?.taskId === task.taskId) await proofRefinement.transitionTask({
          ...target, toStatus: 'paused', reason: 'The worker did not start.', actor: actorRole,
        }, { task: rollback, workerBusy: () => false });
      }
      const attached = run => proofRefinement.attachWorkerRun({ ...target, ...run });
      const receipt = await dispatch.runRefinement(p, ctx, { guard, recheck, refinement: {
        input: { ...args, idempotencyKey }, task, sessionId, assignment: scopedTaskBody, scope, activate, declined, attached,
      } });
      // A durable launch may have outlived the write attaching it to the task.
      if (receipt.replayed && receipt.run && !task.activeWorkerRuns.some(run => run.runId === receipt.run.runId)) {
        const { active } = await dispatch.refinementActivity(projectId, task.taskId);
        const run = active.find(run => run.runId === receipt.run.runId);
        if (run && ownsRefinement(workerFor(p, run).runOwnership?.[run.runId], task)) await attached(run);
      }
      return receipt;
    }
    if (action === 'prepare_review') {
      const prepared = await proofRefinement.prepareCandidateReview({
        projectId,
        branchId: args.branchId,
        taskId: args.taskId,
        candidateRootFactIds: args.factIds,
        scheduleCoverage: (run, stamp) => scheduleCoverage({ projectId, branchId: args.branchId, taskId: args.taskId },
          { sessionId: refinerCandidate.leadSession.sessionId, sessionPath: ctx.sessionPath }, ctx.callToken, run, stamp),
        concludingFactId: args.concludingFactId ?? null,
        targetStatement: args.targetStatement ?? null,
        replacementMap: args.replacementMap ?? [],
        commentary: args.commentary ?? null,
        title: args.name ?? null,
        description: args.reason ?? null,
        actor: actorRole,
      });
      return prepared.pending ? prepared : taskView(p, { ...prepared, ...REFINEMENT_REVIEW_DELIVERY });
    }
    if (action === 'report_error') {
      const result = await proofRefinement.reportOriginalProofError({
        projectId,
        branchId: args.branchId,
        factIds: args.factIds,
        reason: args.reason,
        evidence: args.detail ?? '',
        actor: actorRole,
      });
      return { ...result, frozenBranchIds: result.frozenBranchIds.filter(id => id === boundBranchId) };
    }
    if (action === 'resolve_error') {
      // Revocation via this tool requires an external decision.
      if (args.outcome === 'confirmed_error') {
        check(actorRole === 'creator', 'PROJECT_OWNER_DENIED');
      }
      return await proofRefinement.resolveOriginalProofError({
        projectId,
        branchId: args.branchId,
        outcome: args.outcome,
        reason: args.reason ?? null,
        confirmRevoke: args.confirmRevoke === true,
        actor: actorRole === 'creator' ? await callerLabel(sdk, ctx) : actorRole,
      });
    }
    if (action === 'stop_worker') {
      const taskInfo = await proofRefinement.getTask({ projectId, taskId: args.taskId });
      if (actorRole === 'refiner') {
        check(taskInfo.task.branchId === boundBranchId, 'REFINEMENT_BRANCH_SCOPE_DENIED');
      }
      const { active, pending } = await dispatch.refinementActivity(projectId, taskInfo.task.taskId);
      check(args.runId != null || active.length + pending.length <= 1, 'REFINEMENT_WORKER_RUN_ID_REQUIRED');
      const targetRunId = args.runId ?? active[0]?.runId;
      check(targetRunId, 'REFINEMENT_NO_ACTIVE_WORKER');
      const target = active.find(run => run.runId === targetRunId);
      check(target && args.workerId == null, 'REFINEMENT_WORKER_MISMATCH');
      if (args.researcher != null) {
        const names = await pool.authorizedNames(projectId);
        check(names.get(target.workerId) === args.researcher, 'REFINEMENT_WORKER_MISMATCH');
      }
      const worker = workerFor(p, target);
      check(worker.lastRun === targetRunId && worker.start.runId === targetRunId && worker.runs.includes(targetRunId)
        && ownsRefinement(worker.runOwnership?.[targetRunId], taskInfo.task), 'REFINEMENT_WORKER_MISMATCH');
      const stopRes = await refreshWorker(p, worker, true, { force: args.force === true });
      if (!jobUnsettled(stopRes)) {
        await proofRefinement.recordWorkerExit({ projectId, taskId: args.taskId, state: stopRes.state, runId: targetRunId, workerId: worker.workerId });
      }
      return {
        projectId,
        taskId: args.taskId,
        runId: targetRunId,
        workerStop: { state: stopRes.state, settlement: jobUnsettled(stopRes) ? 'pending' : 'settled' },
        originalGoalUntouched: true,
      };
    }
    throw failure('INVALID_INPUT');
  }

  async function decideRefinementReview(input, ctx) {
    openForBusiness();
    check(object(input), 'PROJECT_INVALID_INPUT');
    fields(input, ['projectId', 'taskId', 'decision', 'reviewId', 'reviewDigest', 'promoteCanonical', 'confirm', 'reason'], ['projectId', 'taskId', 'decision']);
    const projectId = contextId(input.projectId);
    const p = get(projectId);
    live(p); ready(p);
    // Final refinement decisions are separate from a refiner's review submission.
    check(await authorize(p, ctx) === 'creator', 'PROJECT_OWNER_DENIED');
    assertNotSuperseded(p);
    const decision = input.decision;
    check(['merge_promote', 'save_alternative', 'continue', 'pause', 'abandon'].includes(decision), 'PROJECT_INVALID_INPUT');
    if (['merge_promote', 'save_alternative', 'abandon'].includes(decision)) {
      check(input.confirm === true, 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED');
    }
    const decisionResult = await proofRefinement.applyUserDecision({
      projectId,
      taskId: input.taskId,
      decision,
      confirmed: input.confirm === true,
      expectedReviewId: input.reviewId ?? null,
      expectedReviewDigest: input.reviewDigest ?? null,
      promoteCanonical: typeof input.promoteCanonical === 'boolean' ? input.promoteCanonical : null,
      reason: input.reason ?? null,
      actor: await callerLabel(sdk, ctx),
    });
    if (decision === 'continue' && decisionResult?.task?.branchId) {
      const wakeText = line(input.reason ? 'branchContinue' : 'branchResume', { projectId, branchId: decisionResult.task.branchId,
        taskId: decisionResult.task.taskId, reason: input.reason ?? '' }).trimEnd();
      const priorStarts = new Map(workersOf(p.meta).map(w => [w.workerId, w.start.runId]));
      const orchestratorWoken = await wakeRefinementOrchestrator(projectId, decisionResult.task.branchId, wakeText);
      if (orchestratorWoken) {
        failedWakeByProject.delete(p);
        return taskView(p, { ...decisionResult, orchestratorWoken });
      }
      const { task } = decisionResult;
      const { active } = await dispatch.refinementActivity(projectId, task.taskId);
      const failedWake = {
        task,
        // Admission alone is not a launch. Check the gap before attachWorkerRun
        // without waiting for the worker, which may itself be awaiting this turn.
        workerBusy: () => active.length > 0 || workersOf(p.meta).some(worker => {
          const { state, runId } = worker.start;
          if (pendingRefinement(worker.start, task)) {
            if (state === 'pending') failedWakeByProject.set(p, task);
            return true;
          }
          return state !== 'settled' && runId !== priorStarts.get(worker.workerId) && ownsRefinement(worker.runOwnership?.[runId], task);
        }),
      };
      const current = await proofRefinement.transitionTask({
        projectId, taskId: task.taskId, toStatus: 'paused',
        reason: 'Orchestrator wake unconfirmed; check delivery before explicitly continuing', actor: 'system',
      }, failedWake).catch(() => ({ branchId: task.branchId, taskId: task.taskId, task: null }));
      return taskView(p, { ...current, ok: false, orchestratorWoken });
    }
    return taskView(p, decisionResult);
  }

  return Object.freeze({
    handlesRefiner,
    invokeRefiner,
    handleRefinementWorkerEvent,
    refinement,
    startRefinement,
    startRefinementFromProposal,
    decideRefinementReview,
    disposeCoverageJobs,
  });
}
