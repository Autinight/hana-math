import assert from 'node:assert/strict';
import { createPrivatePool } from '../../packages/hana-math/private-pool.mjs';
import { origin } from './project-service-fixture.mjs';
import { installResearcherFixture } from './researcher-sdk.mjs';
import { createResearchService } from '../../packages/hana-math/research-service.mjs';

export const directorAccess = { withStaffingDirector(ctx, run) {
  assert.equal(ctx.sessionPath, origin.sessionPath);
  return run({ agentId: 'fixture-director', revision: 1 }, async () => true);
} };

export async function addResearcher(sdk, romanName = 'Iris') {
  const model = { provider: 'fixture-provider', id: 'fixture-model' };
  const { profileId } = await createPrivatePool(sdk).saveProfile({ expectedRevision: 0,
    changes: { romanName, displayName: romanName, model, cost: 1 } }, { actor: 'operator', guard() {} });
  return profileId;
}

export function authorizeTeam(service, projectId, researchers = []) {
  return service.privateProjectSettings('authorize', { projectId, researchers,
    capacity: Math.max(1, researchers.length), expectedRevision: 0 }, () => {});
}

// Run actual Research admission and settlement against the synthetic Host.
export function researchHost(f, p) {
  const { sdk, tasks, schedules, agents } = f;
  sdk.resources = {};
  installResearcherFixture(sdk, agents);
  const create = sdk.tasks.create;
  Object.assign(sdk.tasks, {
    async list() { return structuredClone([...tasks.values()]); },
    async listSchedules() { return structuredClone([...schedules.values()]); },
    async getDelivery() { return { state: 'published', delivered: false }; },
    async create(input) {
      if (input.scope !== 'session') return create(input);
      assert.equal(input.callToken, p.context.callToken);
      assert.equal(input.delivery, 'next-step');
      assert.ok(input.metadata.researchRunId);
      f.calls.tasks.push(input);
      const taskId = `task-${f.calls.tasks.length}`;
      const row = { ...input, taskId, pluginId: 'hana-math', status: 'pending',
        parentSessionId: p.main.sessionId, parentSessionPath: p.main.sessionPath };
      tasks.set(taskId, row);
      return structuredClone(row);
    },
  });
  const forbidden = () => assert.fail('No Core or model execution in diagnostic fixture');
  return (sessions = { start: forbidden }, createCore = forbidden) => createResearchService(sdk, {
    contexts: f.contexts, profiles: {
      async getRoleModel(role) { return { role, source: 'saved-role', agentId: `saved-${role}`, model: { provider: 'fixture-provider', id: 'fixture-model' } }; },
      async getRoleToolStatus(role) { return { role, agentId: `saved-${role}`, appEnabled: true, resolvedMode: 'full', disabledTools: [] }; },
    }, createCore, sessions, literature: { search: forbidden },
  });
}

export async function objectiveProject(f, statement = 'Prove the local bound.') {
  const workerId = await addResearcher(f.sdk);
  const p = await f.create({ problem: 'Synthetic research project', startGoal: false });
  await authorizeTeam(f.service, p.projectId, ['Iris']);
  const goal = await f.service.goal('start', { projectId: p.projectId, authorized: true }, origin);
  assert.equal(goal.state, 'active');
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Bounds', statement }, p.context);
  return { ...p, workerId, objectiveId, goal };
}
