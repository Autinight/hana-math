import { formatResearchNarrative, RESEARCH_NARRATIVE_FILENAME } from '../paper-studio/project-read-query.mjs';
import { evaluateSeedInvalidationImpact } from '../seed-provenance.mjs';
import { completionTarget } from '../proof/coverage.mjs';
import { readClosureFacts } from '../proof/records.mjs';
import { BASE, object, failure, check, assertNotSuperseded } from './primitives.mjs';
import { originalProblem } from './succession.mjs';

export function createProjectCompletion({
  boundMain, dataDir, store, location, queueCore, get, extract,
}) {
  return {
    verifyCompletion: async (ctx, { projectId, factIds }) => {
      const p = await boundMain(ctx); check(p.meta.projectId === projectId, 'PROJECT_MAIN_DENIED');
      assertNotSuperseded(p);
      // Phase 3B: Block Goal completion if any completion fact depends on a locally invalidated
      // or upstream revoked/invalidated/tampered mounted closure seed.
      const seedImpact = await evaluateSeedInvalidationImpact(dataDir, projectId);
      if (seedImpact.affectedFactIds.length > 0) {
        const affectedSet = new Set(seedImpact.affectedFactIds);
        const blockedIds = factIds.filter((fid) => affectedSet.has(fid));
        if (blockedIds.length > 0) {
          throw Object.assign(failure('PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED'), {
            blockedFactIds: blockedIds,
            invalidSeedFactIds: seedImpact.combinedInvalidSeedFactIds,
          });
        }
      }
      const problem = originalProblem(await store.readJson(location(p, 'input.json')));
      const read = (_, operation, args) => queueCore(p, operation, args, ctx, true);
      const closure = await read(projectId, 'proof_artifact_extract', {
        rootFactIds: factIds, artifactKind: 'independent_result', targetStatement: problem,
      });
      check(Array.isArray(closure?.facts) && object(closure.proofManifest?.factDigests), 'MAIN_CONTROL_COMPLETION_UNVERIFIED');
      const facts = await readClosureFacts(projectId, closure, read);
      const factStatements = Object.fromEntries(facts.filter(f => factIds.includes(f.factId)).map(f => [f.factId, f.statement]));
      check(factIds.every(id => typeof factStatements[id] === 'string'), 'MAIN_CONTROL_COMPLETION_UNVERIFIED');
      return { verified: true, projectId, factIds, factStatements, problemSummary: problem, pin: {
        projectId, rootFactIds: factIds, expectedFactDigests: closure.proofManifest.factDigests,
        createdBy: 'main', ...completionTarget(problem, factIds, factStatements),
      } };
    },
    pinCompletion: async input => {
      const { artifact } = await extract(input, () => assertNotSuperseded(get(input.projectId)));
      const { artifactId, artifactKind, coversOriginalGoal } = artifact;
      return { artifactId, artifactKind, coversOriginalGoal,
        ...(!coversOriginalGoal && { missingEvidence: 'No verified concluding statement matches the original goal. Separate coverage evidence is required.' }) };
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
