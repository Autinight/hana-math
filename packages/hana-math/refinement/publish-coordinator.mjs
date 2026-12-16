import {
  isPlainObject,
  canonicalJson,
  summarizeBranch,
  summarizeTask,
  summarizeDiscoveryReview,
} from './primitives.mjs';

function isMatchingDecisionIdentity(candidate, expected) {
  return (
    isPlainObject(candidate)
    && candidate.branchId === expected.branchId
    && candidate.taskId === expected.taskId
    && candidate.reviewId === expected.reviewId
    && candidate.reviewDigest === expected.reviewDigest
    && candidate.decision === expected.decision
  );
}

/**
 * Independent Refinement Publish Coordinator.
 *
 * Persistence sequence:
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
 * Idempotent recovery (Wave 5A / A2b):
 *   Each publish embeds `decisionIdentity: { branchId, taskId, reviewId, reviewDigest, decision }`
 *   in the Proof Artifact record and index summary. On retry after FP2–FP5, callers look up
 *   an already-committed artifact by exact 5-field match before running pre-checks, then backfill
 *   missing Discovery Review / Task / Branch / Index state without re-calling `extract` or
 *   overwriting subsequent canonical/family pointers.
 */
export function createRefinementPublishCoordinator({
  proofArtifacts,
  store,
}) {
  async function findCommittedDecisionArtifact({
    projectId,
    branchId,
    taskId,
    reviewId,
    reviewDigest,
    decision,
  }) {
    if (!branchId || !taskId || !reviewId || !reviewDigest || !decision) return null;
    const expected = { branchId, taskId, reviewId, reviewDigest, decision };
    const listed = await proofArtifacts.list({ projectId, refreshValidity: false });
    const matched = (listed.artifacts || []).find((item) =>
      isMatchingDecisionIdentity(item.refinementDecisionIdentity, expected),
    );
    if (!matched) return null;
    const full = await proofArtifacts.get({
      projectId,
      artifactId: matched.artifactId,
      refreshValidity: false,
    });
    if (!isMatchingDecisionIdentity(full?.artifact?.refinementMetadata?.decisionIdentity, expected)) {
      return null;
    }
    return {
      artifact: full.artifact,
      canonicalArtifactId: full.canonicalArtifactId,
    };
  }

  async function reconcileCommittedDecision({
    projectId,
    idx,
    branch,
    task,
    committedArtifact,
    canonicalArtifactId,
    decision,
    cleanActor,
    cleanReason,
    nowIso,
  }) {
    const taskId = task.taskId;
    const drDecision = decision === 'merge_promote' ? 'merged' : 'saved_alternative';
    const targetTaskStatus = drDecision;

    let taskDirty = false;
    if (task.status !== targetTaskStatus || !isPlainObject(task.result)) {
      const prevStatus = task.status;
      task.status = targetTaskStatus;
      if (prevStatus !== targetTaskStatus) {
        task.statusHistory.push({
          from: prevStatus,
          to: targetTaskStatus,
          reason: cleanReason || (decision === 'merge_promote'
            ? `Merged as ${committedArtifact.displayVersion} (${committedArtifact.artifactId})`
            : `Saved non-canonical alternative ${committedArtifact.artifactId}`),
          actor: cleanActor,
          at: nowIso,
        });
      }
      if (decision === 'save_alternative') {
        task.result = {
          decision: 'save_alternative',
          alternativeArtifactId: committedArtifact.artifactId,
          artifactFamilyId: committedArtifact.artifactFamilyId,
          displayVersion: committedArtifact.displayVersion,
          contentHash: committedArtifact.contentHash,
          canonicalArtifactId,
        };
      } else {
        const promotedCanonical = typeof committedArtifact.refinementMetadata?.promotedCanonical === 'boolean'
          ? committedArtifact.refinementMetadata.promotedCanonical
          : Boolean(committedArtifact.isCanonical);
        const prunedFactIds = Array.isArray(committedArtifact.refinementMetadata?.prunedFactIds)
          ? [...committedArtifact.refinementMetadata.prunedFactIds]
          : [];
        task.result = {
          decision: 'merge_promote',
          mergedArtifactId: committedArtifact.artifactId,
          artifactFamilyId: committedArtifact.artifactFamilyId,
          displayVersion: committedArtifact.displayVersion,
          contentHash: committedArtifact.contentHash,
          promotedCanonical,
          canonicalArtifactId,
          prunedFactIds,
        };
      }
      taskDirty = true;
    }

    let branchDirty = false;
    if (decision === 'merge_promote'
      && (branch.status !== 'merged' || branch.mergedArtifactId !== committedArtifact.artifactId)) {
      branch.status = 'merged';
      branch.mergedArtifactId = committedArtifact.artifactId;
      branchDirty = true;
    }

    const beforeIdx = canonicalJson(idx);
    let discoveryReview = await store.findDiscoveryReviewForPublishedDecision({
      projectId,
      taskId,
      decision: drDecision,
      publishedArtifactId: committedArtifact.artifactId,
    });
    if (!discoveryReview) {
      discoveryReview = await store.persistDiscoveryReview({
        projectId,
        branch,
        task,
        decision: drDecision,
        publishedArtifact: committedArtifact,
        idx,
      });
    }

    if (taskDirty) {
      await store.saveTask(projectId, task);
    }
    if (branchDirty) {
      await store.saveBranch(projectId, branch);
    }

    if (idx.activeTaskId === taskId) idx.activeTaskId = null;
    if (!isPlainObject(idx.discoveryReviews)) idx.discoveryReviews = {};
    idx.discoveryReviews[discoveryReview.reviewId] = summarizeDiscoveryReview(discoveryReview);
    if (decision === 'merge_promote') {
      idx.branches[branch.branchId] = summarizeBranch(branch);
    }
    idx.tasks[taskId] = summarizeTask(task);
    if (canonicalJson(idx) !== beforeIdx) {
      await store.saveIndex(projectId, idx);
    }

    return {
      decision,
      artifact: structuredClone(committedArtifact),
      canonicalArtifactId,
      task: structuredClone(task),
      branch: summarizeBranch(branch),
      discoveryReview: structuredClone(discoveryReview),
    };
  }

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
    liveFactDigests = null,
    lineage = null,
    shouldPromoteCanonical = false,
    mergedKind = null,
    verifierCoverageAttestation = null,
  }) {
    const taskId = task.taskId;
    const decisionIdentity = {
      branchId: branch.branchId,
      taskId: task.taskId,
      reviewId: review.reviewId,
      reviewDigest: review.reviewDigest,
      decision,
    };

    if (decision === 'save_alternative') {
      // Save as non-canonical independent alternative in a fresh alternative lineage (zero change to Canonical or base family head!)
      // Wave 5B (A2a): Bind to exact reviewed fact digests; when baseArtifact is already independent_result,
      // also bind expectedContentHash. When baseArtifact is goal_proof, expected kind conversion changes
      // artifactKind inside contentHash while expectedFactDigests still strictly guards every fact byte.
      const saved = await proofArtifacts.extract({
        projectId,
        rootFactIds: review.candidateRootFactIds,
        artifactKind: 'independent_result',
        targetStatement: review.targetStatement,
        title: `${review.title} (Alternative)`,
        description: cleanReason || review.description,
        parentArtifactIds: [branch.baseArtifactId],
        ...(baseArtifact?.artifactKind === 'independent_result'
          ? { expectedContentHash: review.candidateContentHash }
          : {}),
        ...(liveFactDigests ? { expectedFactDigests: liveFactDigests } : {}),
        replacementMap: liveValidation.replacementMap,
        refinementMetadata: {
          branchId: branch.branchId,
          taskId: task.taskId,
          baseArtifactId: branch.baseArtifactId,
          decision: 'save_alternative',
          decisionIdentity,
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
      expectedContentHash: review.candidateContentHash,
      ...(liveFactDigests ? { expectedFactDigests: liveFactDigests } : {}),
      replacementMap: liveValidation.replacementMap,
      refinementMetadata: {
        branchId: branch.branchId,
        taskId: task.taskId,
        baseArtifactId: branch.baseArtifactId,
        decision: 'merge_promote',
        decisionIdentity,
        promotedCanonical: Boolean(shouldPromoteCanonical),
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
    findCommittedDecisionArtifact,
    reconcileCommittedDecision,
    publishRefinementDecision,
  });
}
