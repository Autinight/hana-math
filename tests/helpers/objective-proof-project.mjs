import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createPrivatePool } from '../../packages/hana-math/private-pool.mjs';
import { origin } from './project-service-fixture.mjs';

export async function saveIris(f) {
  return createPrivatePool(f.sdk).saveProfile({ expectedRevision: 0, changes: {
    displayName: '研究员', romanName: 'Iris', model: { provider: 'fixture-provider', id: 'fixture-model' }, cost: 1,
  } }, { actor: 'operator', guard() {} });
}

export async function authorizeTeam(f, projectId, researchers = []) {
  const grant = await f.service.privateProjectSettings('authorize',
    { projectId, researchers, capacity: 1, expectedRevision: 0 }, () => {});
  assert.equal(grant.revision, 1);
}

export async function startGoal(f, projectId, researchers = []) {
  await authorizeTeam(f, projectId, researchers);
  const goal = await f.service.goal('start', { projectId, authorized: true }, origin);
  assert.equal(goal.state, 'active');
}

// Public receipts omit private session identities. Use the actual fixture Host bindings.
export async function forkMain(f, projectId) {
  const { main } = JSON.parse(await fs.readFile(path.join(f.dataDir, 'research/projects', projectId, 'project.json')));
  assert.equal(f.host.get(main.sessionPath).sessionId, main.sessionId);
  return { callToken: 'opaque-main-token-' + main.sessionId, sessionPath: main.sessionPath };
}

export async function branchRefiner(f, projectId, branchId) {
  const { branch: { leadSession } } = await f.service.proofRefinement.getBranch({ projectId, branchId });
  const { sessionId, sessionPath } = leadSession;
  assert.equal(f.host.get(sessionPath).sessionId, sessionId);
  return { callToken: 'opaque-refiner-token', sessionId, sessionPath };
}

export async function assignIris(f, context, statement) {
  const { objectiveId } = await f.service.invokeObjective('objective', { action: 'create', title: 'Auxiliary bound', statement }, context);
  const { researchers: [run] } = await f.service.invokeObjective('team', { action: 'assign', objectiveId, researchers: ['Iris'] }, context);
  assert.equal(run.state, 'started');
  assert.equal(f.jobs.get(run.runId).state, 'running');
  return run.runId;
}
