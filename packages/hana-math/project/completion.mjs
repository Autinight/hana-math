import { formatResearchNarrative, RESEARCH_NARRATIVE_FILENAME } from '../paper-studio/project-read-query.mjs';
import { evaluateSeedInvalidationImpact } from '../seed-provenance.mjs';
import { verifyCoverage } from '../proof/coverage.mjs';
import { sha256Hex } from '../proof/records.mjs';
import { BASE, failure, check, assertNotSuperseded } from './primitives.mjs';
import { originalProblem } from './succession.mjs';

export function createProjectCompletion({
  boundMain, dataDir, store, location, queueCore, get, proofArtifacts, withFactMutationLock,
  scheduleCoverage, verifyGoalCoverage, syncMainGoalCompleteDashboard,
}) {
  async function verifyCompletion(ctx, { projectId, goalId, generation, factIds, narrative }, guard, commit) {
    const p = await boundMain(ctx);
    check(p.meta.projectId === projectId, 'PROJECT_MAIN_DENIED');
    assertNotSuperseded(p);
    const seedImpact = await evaluateSeedInvalidationImpact(dataDir, projectId);
    const blockedIds = factIds.filter(id => seedImpact.affectedFactIds.includes(id));
    if (blockedIds.length) {
      throw Object.assign(failure('PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED'), {
        blockedFactIds: blockedIds, invalidSeedFactIds: seedImpact.combinedInvalidSeedFactIds,
      });
    }
    const problem = originalProblem(await store.readJson(location(p, 'input.json')));
    const closure = await queueCore(p, 'proof_artifact_extract', {
      rootFactIds: factIds, artifactKind: 'goal_proof', targetStatement: problem,
    }, ctx, true);
    guard();
    const pending = await scheduleCoverage({
      scope: { projectId, goalId, generation }, owner: p.meta.main, callToken: ctx.callToken,
      stamp: sha256Hex(JSON.stringify([closure.contentHash, narrative])),
      run: async ({ assertActive, signal }) => {
        guard();
        const { attestation } = await verifyCoverage(verifyGoalCoverage, {
          projectId, goalId, candidateExtracted: closure, narrative, signal,
        });
        // Reserve the terminal transition under the same lock as revocation and
        // proof selection. Worker shutdown and artifact publication run outside it.
        const { finished } = await withFactMutationLock(projectId, async () => {
          await proofArtifacts.assertClosureLiveOnDisk(projectId, closure.proofManifest);
          await assertActive();
          return { finished: commit({
            coverageEvidence: attestation,
            factStatements: Object.fromEntries(closure.facts.filter(f => factIds.includes(f.factId)).map(f => [f.factId, f.statement])),
            problemSummary: problem,
            pin: { projectId, rootFactIds: factIds, expectedFactDigests: closure.proofManifest.factDigests,
              createdBy: 'main', artifactKind: 'goal_proof', targetStatement: problem },
          }) };
        });
        const result = await finished;
        syncMainGoalCompleteDashboard(p, result);
        return { state: result.state, completion: result.completion, completionSemantics: result.completionSemantics };
      },
    });
    return { ...pending, state: 'active', nextStep: 'End this turn. The coverage verdict will return here.' };
  }

  return {
    verifyCompletion,
    pinCompletion: async input => {
      const { artifact } = await proofArtifacts.extract(input, () => assertNotSuperseded(get(input.projectId)));
      const { artifactId, artifactKind, coversOriginalGoal } = artifact;
      return { artifactId, artifactKind, coversOriginalGoal };
    },
    onComplete: async ({ projectId, goalId, factIds, narrative, factStatements, problemSummary, completedAt }) => {
      const md = formatResearchNarrative({ projectId, goalId, completedAt, factIds, narrative, problemSummary, factStatements });
      await store.write(`${BASE}/${projectId}/${RESEARCH_NARRATIVE_FILENAME}`, md, true);
      try {
        await store.write(`context/projects/${projectId}/main/${RESEARCH_NARRATIVE_FILENAME}`, md, true);
      } catch { /* main workspace copy is best-effort */ }
    },
  };
}
