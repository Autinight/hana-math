import {
  summarizeBranch,
  summarizeTask,
} from './primitives.mjs';

/**
 * Independent Refinement Publish Coordinator (Phase 2.3).
 *
 * Persistence sequence (preserved verbatim for Phase 2):
 *   save_alternative:
 *     1) proofArtifacts.extract (commit point: proof-artifacts/<pid>/index.json)
 *     2) persistDiscoveryReview (proof-refinement/<pid>/discovery-reviews/<drId>.json)
 *     3) saveTask (proof-refinement/<pid>/tasks/<taskId>.json)
 *     4) saveIndex (proof-refinement/<pid>/index.json)
 *     NOTE: save_alternative does NOT write the branch file.
 *
 *   merge_promote:
 *     1) proofArtifacts.extract (commit point: proof-artifacts/<pid>/index.json)
 *     2) persistDiscoveryReview (proof-refinement/<pid>/discovery-reviews/<drId>.json)
 *     3) saveTask (proof-refinement/<pid>/tasks/<taskId>.json)
 *     4) saveBranch (proof-refinement/<pid>/branches/<branchId>.json)
 *     5) saveIndex (proof-refinement/<pid>/index.json)
 *
 * Recovery seam for Phase 5 A2b:
 *   This coordinator isolates the post-review publication & settlement steps.
 *   In Phase 5, idempotent recovery for FP2–FP5 must check committed decision
 *   identity (`{ reviewId, reviewDigest, decision }`) BEFORE `applyUserDecision`'s
 *   `task.status === 'review_ready'`, `checkLineageBaseline`, and `coverageTickets`
 *   pre-checks, then backfill missing Discovery Review / Task / Branch / Index writes
 *   through this module without re-invoking `proofArtifacts.extract`.
 */
export function createRefinementPublishCoordinator({
  proofArtifacts,
  store,
}) {
  async function publishRefinementDecision({
    projectId,
    idx,
    branch,
    task,
    baseArtifact = null,
    review,
    decision,
    cleanActor,
    cleanReason,
    nowIso,
    liveValidation,
    livePrunedFactIds,
    liveDiffMetrics,
    lineage = null,
    shouldPromoteCanonical = false,
    mergedKind = null,
    verifierCoverageAttestation = null,
  }) {
    const taskId = task.taskId;

    if (decision === 'save_alternative') {
      // Save as non-canonical independent alternative in a fresh alternative lineage (zero change to Canonical or base family head!)
      const saved = await proofArtifacts.extract({
        projectId,
        rootFactIds: review.candidateRootFactIds,
        artifactKind: 'independent_result',
        targetStatement: review.targetStatement,
        title: `${review.title} (Alternative)`,
        description: cleanReason || review.description,
        parentArtifactIds: [branch.baseArtifactId],
        replacementMap: liveValidation.replacementMap,
        refinementMetadata: {
          branchId: branch.branchId,
          taskId: task.taskId,
          baseArtifactId: branch.baseArtifactId,
          decision: 'save_alternative',
          prunedFactIds: livePrunedFactIds,
          metrics: liveDiffMetrics,
        },
        setCanonical: false,
        revokedErrorCode: 'REFINEMENT_MERGE_BLOCKED_REVOKED',
        createdBy: cleanActor,
      });

      task.status = 'saved_alternative';
      task.statusHistory.push({
        from: 'review_ready',
        to: 'saved_alternative',
        reason: cleanReason || `Saved non-canonical alternative ${saved.artifact.artifactId}`,
        actor: cleanActor,
        at: nowIso,
      });
      task.result = {
        decision: 'save_alternative',
        alternativeArtifactId: saved.artifact.artifactId,
        artifactFamilyId: saved.artifact.artifactFamilyId,
        displayVersion: saved.artifact.displayVersion,
        contentHash: saved.artifact.contentHash,
        canonicalArtifactId: saved.canonicalArtifactId,
      };
      if (idx.activeTaskId === taskId) idx.activeTaskId = null;

      const discoveryReview = await store.persistDiscoveryReview({
        projectId,
        branch,
        task,
        decision: 'saved_alternative',
        publishedArtifact: saved.artifact,
        idx,
      });

      await store.saveTask(projectId, task);
      idx.tasks[taskId] = summarizeTask(task);
      await store.saveIndex(projectId, idx);

      return {
        decision: 'save_alternative',
        artifact: saved.artifact,
        canonicalArtifactId: saved.canonicalArtifactId,
        task: structuredClone(task),
        branch: summarizeBranch(branch),
        discoveryReview: structuredClone(discoveryReview),
      };
    }

    // decision === 'merge_promote'
    const published = await proofArtifacts.extract({
      projectId,
      rootFactIds: review.candidateRootFactIds,
      artifactKind: mergedKind,
      artifactFamilyId: mergedKind === 'independent_result' ? baseArtifact.artifactFamilyId : null,
      targetStatement: review.targetStatement,
      title: review.title,
      description: cleanReason || review.description,
      parentArtifactIds: [branch.baseArtifactId],
      concludingFactId: review.concludingFactId,
      verifierCoverageAttestation,
      ...(verifierCoverageAttestation ? { expectedContentHash: review.candidateContentHash } : {}),
      replacementMap: liveValidation.replacementMap,
      refinementMetadata: {
        branchId: branch.branchId,
        taskId: task.taskId,
        baseArtifactId: branch.baseArtifactId,
        decision: 'merge_promote',
        prunedFactIds: livePrunedFactIds,
        metrics: liveDiffMetrics,
      },
      expectedFamilyHeadId: lineage.expectedFamilyHeadId,
      ...(shouldPromoteCanonical && mergedKind === 'goal_proof'
        ? { expectedCanonicalArtifactId: lineage.expectedCanonicalArtifactId }
        : {}),
      setCanonical: shouldPromoteCanonical,
      revokedErrorCode: 'REFINEMENT_MERGE_BLOCKED_REVOKED',
      createdBy: cleanActor,
    });

    // Only transition branch & task to 'merged' AFTER atomic Proof Artifact publication succeeded!
    task.status = 'merged';
    task.statusHistory.push({
      from: 'review_ready',
      to: 'merged',
      reason: cleanReason || `Merged as ${published.artifact.displayVersion} (${published.artifact.artifactId})`,
      actor: cleanActor,
      at: nowIso,
    });
    task.result = {
      decision: 'merge_promote',
      mergedArtifactId: published.artifact.artifactId,
      artifactFamilyId: published.artifact.artifactFamilyId,
      displayVersion: published.artifact.displayVersion,
      contentHash: published.artifact.contentHash,
      promotedCanonical: published.artifact.isCanonical,
      canonicalArtifactId: published.canonicalArtifactId,
      prunedFactIds: livePrunedFactIds,
    };
    branch.status = 'merged';
    branch.mergedArtifactId = published.artifact.artifactId;
    if (idx.activeTaskId === taskId) idx.activeTaskId = null;

    const discoveryReview = await store.persistDiscoveryReview({
      projectId,
      branch,
      task,
      decision: 'merged',
      publishedArtifact: published.artifact,
      idx,
    });

    await store.saveTask(projectId, task);
    await store.saveBranch(projectId, branch);
    idx.branches[branch.branchId] = summarizeBranch(branch);
    idx.tasks[taskId] = summarizeTask(task);
    await store.saveIndex(projectId, idx);

    return {
      decision: 'merge_promote',
      artifact: published.artifact,
      canonicalArtifactId: published.canonicalArtifactId,
      task: structuredClone(task),
      branch: summarizeBranch(branch),
      discoveryReview: structuredClone(discoveryReview),
    };
  }

  return Object.freeze({
    publishRefinementDecision,
  });
}
