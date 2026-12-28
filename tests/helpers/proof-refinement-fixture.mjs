import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProofArtifactService } from '../../packages/hana-math/proof-artifact-service.mjs';
import { createProofRefinementService } from '../../packages/hana-math/proof-refinement-service.mjs';
import { approveCoverage, completedProof, proofCoreCaller, seedFacts } from './proof-core-fixture.mjs';

export async function refinementWorkspace(projectId, specs, { seed = seedFacts, completionFactKeys = [], problemText = 'Prove synthetic target statement cleanly.' } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-refinement-'));
  const dataDir = await fs.realpath(tmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', projectId, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'global_memory'), { recursive: true });
  const ids = seed(sharedRoot, projectId, specs);
  const callCore = proofCoreCaller(dataDir, 'control-refinement');
  const completionFactIds = completionFactKeys.map(key => ids[key]);
  const completion = completionFactIds.length ? await completedProof(dataDir, projectId, problemText, completionFactIds) : {};
  const resolveProjectState = async () => ({
    state: completionFactIds.length ? 'completed' : 'paused',
    ...completion,
    title: 'Synthetic Refinement Project',
    exists: true, problemText,
  });
  const proofArtifacts = createProofArtifactService({ dataDir, callCore, resolveProjectState });
  const proofRefinement = createProofRefinementService({ dataDir, proofArtifacts, callCore, resolveProjectState, verifyGoalCoverage: approveCoverage });
  return {
    dataDir, sharedRoot, ids, callCore, proofArtifacts, proofRefinement,
    async cleanup() {
      await proofRefinement.dispose();
      await proofArtifacts.dispose();
      await fs.rm(tmp, { recursive: true, force: true });
    },
  };
}
