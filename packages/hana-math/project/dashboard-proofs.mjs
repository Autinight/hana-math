import { mapTaskResearchers, publicProofResult } from '../refinement/public-view.mjs';
import { check } from './primitives.mjs';

export function createDashboardProofActions({
  withSelection, refinementSnapshot, overview, list, get, extract, restore, createBranch, createTask,
  applyUserDecision, resolveOriginalProofError,
}) {
  async function publicDashboardRefinement(projectId, raw) {
    const view = publicProofResult(raw);
    if (!view.task && !view.tasks?.length) return view;
    const activity = await refinementSnapshot(projectId);
    const projectTask = task => mapTaskResearchers(task, activity(task.taskId));
    if (view.task) view.task = projectTask(view.task);
    if (view.tasks) view.tasks = view.tasks.map(projectTask);
    return view;
  }

  function proof(guard, surfaceKey, run) {
    return withSelection(guard, surfaceKey, async (projectId, current, openedFamily) => {
      const result = await run(projectId, current, openedFamily);
      return publicProofResult(result);
    });
  }

  function refinement(guard, surfaceKey, run) {
    return withSelection(guard, surfaceKey, async projectId => {
      const result = await run(projectId);
      return publicDashboardRefinement(projectId, result);
    });
  }

  return {
    listProofArtifacts(guard, surfaceKey = 'default', filters = {}) {
      return proof(guard, surfaceKey, (projectId, _, openedFamily) =>
        list({ ...filters, projectId }, { discovery: true, openedFamily }));
    },
    getProofArtifact(artifactId, guard, surfaceKey = 'default') {
      return proof(guard, surfaceKey, projectId => get({ projectId, artifactId }));
    },
    extractProofArtifact(input, guard, surfaceKey = 'default') {
      return proof(guard, surfaceKey, (projectId, current) => extract(
        { ...input, projectId, createdBy: 'dashboard-user' },
        () => check(current(), 'PROJECT_DASHBOARD_VIEW_CHANGED'),
      ));
    },
    restoreProofArtifact(artifactId, guard, surfaceKey = 'default', target = 'auto') {
      return proof(guard, surfaceKey, projectId => restore({ projectId, artifactId, actor: 'dashboard-user', target }));
    },
    getProofRefinementState(guard, surfaceKey = 'default') {
      return refinement(guard, surfaceKey, projectId => overview({ projectId }));
    },
    createRefinementBranch(input, guard, surfaceKey = 'default') {
      return proof(guard, surfaceKey, projectId => createBranch({
        projectId, baseArtifactId: input.baseArtifactId, name: input.name, objective: input.objective,
        createdBy: 'dashboard-user',
      }));
    },
    createRefinementTask(input, guard, surfaceKey = 'default') {
      return refinement(guard, surfaceKey, projectId => createTask({
        projectId, branchId: input.branchId, type: input.type, objective: input.objective,
        scope: input.constraints ?? input.scope ?? {}, budget: input.taskBudget ?? input.budget ?? {},
        createdBy: 'dashboard-user',
      }));
    },
    decideRefinementTask(taskId, input, guard, surfaceKey = 'default') {
      return refinement(guard, surfaceKey, projectId => applyUserDecision({
        projectId, taskId, decision: input.decision, confirmed: input.confirmed === true,
        expectedReviewId: input.expectedReviewId ?? null, expectedReviewDigest: input.expectedReviewDigest ?? null,
        promoteCanonical: typeof input.promoteCanonical === 'boolean' ? input.promoteCanonical : null,
        reason: input.reason ?? null, actor: 'dashboard-user',
      }));
    },
    resolveRefinementError(branchId, input, guard, surfaceKey = 'default') {
      return proof(guard, surfaceKey, projectId => resolveOriginalProofError({
        projectId, branchId, outcome: input.outcome, reason: input.reason ?? null,
        confirmRevoke: input.confirmRevoke === true, actor: 'dashboard-user',
      }));
    },
  };
}
