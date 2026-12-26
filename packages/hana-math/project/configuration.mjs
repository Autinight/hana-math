import { normalizeReferenceProjects, mergeReferenceProjects, detachReferenceProjects } from '../project-references.mjs';
import { copy, check, fields, assertNotSuperseded, validResearchMode } from './primitives.mjs';

export function createProjectConfiguration({
  get, paperCreatorGuard, ready, authorize, track, withFactMutationLock, save,
  assertObjectiveReferences, notifyResearchModeChanged, notifyDashboard,
}) {
  async function setResearchMode(args, ctx) {
    fields(args, ['projectId', 'researchMode']);
    const { projectId, researchMode } = args;
    check(validResearchMode(researchMode), 'PROJECT_INVALID_INPUT');
    const p = get(projectId);
    const stable = paperCreatorGuard(p, ctx, 'PROJECT_CONTROL_BUSY');
    const guard = () => {
      stable();
      assertNotSuperseded(p); ready(p);
      check(p.meta.lifecycle !== 'archived', 'PROJECT_SUPERSEDED_READONLY');
      check(p.meta.lifecycle !== 'staging' && !p.recoveringSetup && !p.rebindingMain, 'PROJECT_CONTROL_BUSY');
    };
    const recheck = async () => {
      check(await authorize(p, ctx, false, stable, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      guard();
    };
    return track(p, withFactMutationLock(projectId, async () => {
      await recheck();
      const previousResearchMode = p.meta.researchMode ?? 'default';
      const changed = previousResearchMode !== researchMode;
      let notificationQueued = false;
      if (changed) {
        await save(p, { researchMode }, guard, recheck);
        try { notificationQueued = notifyResearchModeChanged(projectId) === true; }
        catch { /* The mode is committed even if Main cannot be notified. */ }
        notifyDashboard(projectId);
      }
      return { projectId, previousResearchMode, researchMode, changed, notificationQueued };
    }));
  }

  async function updateReferences(args, ctx, attach) {
    fields(args, ['projectId', attach ? 'referenceProjects' : 'referenceProjectIds']);
    const { projectId } = args;
    const p = get(projectId);
    const stable = paperCreatorGuard(p, ctx, 'PROJECT_CONTROL_BUSY');
    const guard = () => { stable(); assertNotSuperseded(p); };
    const recheck = async () => {
      check(await authorize(p, ctx, false, stable, { readOnly: true }) === 'creator', 'PROJECT_OWNER_DENIED');
      guard();
    };
    await recheck();
    const items = attach
      ? normalizeReferenceProjects(args.referenceProjects, { selfProjectId: projectId })
      : copy(args.referenceProjectIds);
    if (attach) await assertObjectiveReferences(items);
    const change = attach ? mergeReferenceProjects : detachReferenceProjects;
    let next;
    await save(p, meta => {
      // Prepare once against the latest committed list in the project's write queue.
      next ??= change(meta.referenceProjects, items);
      if (next.referenceProjects.length) meta.referenceProjects = next.referenceProjects;
      else delete meta.referenceProjects;
    }, guard, recheck);
    return { projectId, ...copy(next), ...(attach && { readOnlyReference: true }) };
  }

  return {
    setResearchMode,
    attachReference: (args, ctx) => updateReferences(args, ctx, true),
    detachReference: (args, ctx) => updateReferences(args, ctx, false),
  };
}
