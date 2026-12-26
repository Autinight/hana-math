import { ensureProjectMainGoalTools, needsMainToolUpgrade, upgradeProjectMainTools } from '../project-main-session.mjs';
import { object, copy, check, assertNotSuperseded } from './primitives.mjs';

export function createGoalRecovery({
  sdk, profiles, get, ready, live, authorize, save, freshProjects, isActive, reconcileCleanupOnlyRuns,
  recoverObjectives, withRecipientTools, checkReadiness, reconcile, recoverResults, ensureFreeExploration,
  readRoster,
}) {
  // Called inside withRecipientTools so a recipient cannot observe a Host
  // upgrade before its matching project receipt is durable.
  async function upgradeMainTools(p, recipient) {
    const projectId = p.meta.projectId, main = p.meta.main;
    const { sessionId, agentId } = main ?? {};
    const guard = () => {
      ready(p); assertNotSuperseded(p);
      check(get(projectId) === p && p.meta.collaboration === 'objective' && main?.privatePool === true
        && (p.meta.lifecycle == null || p.meta.lifecycle === 'active')
        && !p.rebindingMain && p.meta.mainRebind?.state !== 'creating' && p.meta.main === main
        && main.sessionId === sessionId && main.agentId === agentId
        && sessionId === recipient.sessionId && agentId === recipient.agentId, 'PROJECT_MAIN_DENIED');
    };
    guard();
    const { selection } = await upgradeProjectMainTools(sdk, { profiles, binding: p.meta.main, guard });
    guard();
    if (selection) await save(p, meta => { meta.main.toolSelection = selection; }, guard, guard);
  }

  return {
    recoveryReadiness: async (input, options) => {
      const p = get(input.projectId);
      // Before the wake, Main delivery rechecks readiness after activation.
      // Only the pre-activation pass may prepare interrupted work or change tools.
      const preparing = !freshProjects.has(p) && !isActive(input.projectId);
      if (preparing && !options?.stopScope) await recoverObjectives(p, undefined, { requireAll: false, allowRebinding: true });
      // Auto-heal pure Host cleanup residue only on explicit creator-authorized pre-activation resume.
      if (options?.creatorAuthorized === true && !isActive(input.projectId)) {
        await reconcileCleanupOnlyRuns(p, {
          stopScope: options.stopScope,
          guard: () => {
            options?.guard?.(false);
            check(p.meta.main?.sessionId === input.main?.sessionId && !isActive(input.projectId), 'PROJECT_RECOVERY_CHANGED');
          },
        });
      }
      const readiness = await withRecipientTools(p, async () => {
        const result = await checkReadiness(input);
        if (result.ready && preparing && needsMainToolUpgrade(p.meta.main)) await upgradeMainTools(p, input.main);
        return result;
      });
      if (readiness?.ready) {
        if (!options?.stopScope) await reconcile(input.projectId);
        await recoverResults(input.projectId);
        if (preparing) await ensureFreeExploration(input.projectId, () => ready(p));
      }
      return readiness;
    },
    getMainBinding: async (ctx, { projectId }) => {
      const p = get(projectId);
      await authorize(p, ctx);
      ready(p);
      check(p.meta.lifecycle !== 'staging', 'PROJECT_NOT_READY');
      check(p.meta.main?.privatePool === true, 'PROJECT_MAIN_UNCONFIRMED');
      if (p.meta.startup?.state === 'skipped') await readRoster(projectId, { validate: true });
      const tools = await withRecipientTools(p, async () => {
        const binding = p.meta.main;
        const result = await ensureProjectMainGoalTools(sdk, { profiles, binding });
        if (needsMainToolUpgrade(binding)) await upgradeMainTools(p, binding);
        return result;
      });
      live(p); check(tools?.state === 'ready' && object(tools.selection), 'MAIN_CONTROL_TOOLS_UNCONFIRMED');
      if (tools.resynced) p.meta.main.toolSelection = copy(tools.selection);
      if (tools.model) {
        p.meta.main.model = copy(tools.model);
        p.meta.main.sessionModel = copy(tools.model);
      }
      await save(p);
      await authorize(p, ctx);
      ready(p);
      await ensureFreeExploration(projectId, () => ready(p));
      live(p); return copy(p.meta.main);
    },
  };
}
