import { createHash, randomUUID } from 'node:crypto';
import { createPrivatePool, POOL_ROOT } from '../../packages/hana-math/private-pool.mjs';
import { installResearcherFixture } from './researcher-sdk.mjs';

export async function branchLease({ sdk, agents, model, contexts, service, projectId, actor, assignment, refinementScope }) {
  const { configs } = installResearcherFixture(sdk, agents);
  const pool = createPrivatePool(sdk), operator = { actor: 'operator', guard() {}, recheck() {} };
  const profile = await pool.saveProfile({ expectedRevision: 0, changes: { romanName: 'Iris', displayName: 'Iris', model } }, operator);
  const { profileId: workerId, romanName, cost } = profile;
  await pool.authorize({ projectId, researchers: [romanName], capacity: cost, expectedRevision: 0 }, operator);
  await contexts.prepareProjectWorkspace({ projectId, role: 'worker', workerId });
  const { taskFile, sha256 } = await contexts.assignWorkerTask({ projectId, workerId, task: assignment });
  const { branchId, taskId } = refinementScope;
  const lease = await pool.transaction(async ({ index, store, commit }) => {
    const id = 'd' + '1'.repeat(20), attempt = `run-${randomUUID()}`;
    const { root, members: [{ membership }] } = index.grants[projectId];
    const reservation = { id, projectId, root, person: workerId, romanName, membership, attempt, actor,
      kind: 'refinement', branchId, taskId, version: 1, profileRevision: profile.revision, cost, sha256,
      taskSha: createHash('sha256').update(assignment).digest('hex'), taskIdentity: await store.fileIdentity(taskFile),
      receiptIdentity: await store.fileIdentity(`context/projects/${projectId}/workers/${workerId}/project-workspace.json`) };
    await store.write(`${POOL_ROOT}/requests/${projectId}/${id}.json`, JSON.stringify({ key: id, projectId, person: workerId, attempt, assignment }));
    index.reservations[id] = reservation;
    await commit();
    return reservation;
  });
  const selection = await service.prepareResearcher({ projectId, profile, refinement: true, assertAdmission: operator.guard });
  return { workerId, config: configs.get(selection.agentId), options: { refinementScope, privateAssignment: { ...lease, selection } } };
}
