import { contextId } from '../context-service.mjs';
import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { mintVerifierCoverageAttestation } from '../proof-artifact-service.mjs';
import {
  normalizeReplacementMap,
  validateCandidateClosure,
  computeProofDiff,
} from '../proof-refinement-diff.mjs';
import {
  isPlainObject,
  fail,
  check,
  cleanText,
  normalizeFactIdList,
  makeReviewId,
  canonicalJson,
  computeReviewDigest,
  summarizeBranch,
  summarizeTask,
  mapCoreExtractError,
} from './primitives.mjs';
import {
  computeBranchAllowedFactIds,
  buildImportedEdges,
} from './scope.mjs';

export function createRefinementReview({
  store,
  proofArtifacts,
  invokeCore,
  hasCoreAdapter,
  verifyGoalCoverage,
  assertOpen,
  withProjectLock,
  coverageTickets,
  ticketKey,
}) {
  /**
   * Lineage-aware baseline conflict detection (Phase 3A):
   * - goal_proof: checks project Canonical Pointer (when canonical is goal_proof) and fam-goal-proof current head.
   * - independent_result: checks ONLY its own artifactFamilyId current head (never falsely collides with goal_proof or sibling families!).
   */
  async function checkLineageBaseline(projectId, baseArtifact) {
    const listed = await proofArtifacts.list({ projectId, refreshValidity: false });
    const family = listed.families?.[baseArtifact.artifactFamilyId] || null;
    const familyHeadId = family?.currentArtifactId ?? null;
    const canonicalId = listed.canonicalArtifactId ?? null;

    if (baseArtifact.artifactKind === 'goal_proof') {
      const canonicalSummary = canonicalId ? (listed.artifacts || []).find((a) => a.artifactId === canonicalId) : null;
      const goalCanonicalMoved = Boolean(canonicalSummary && canonicalSummary.artifactKind === 'goal_proof' && canonicalId !== baseArtifact.artifactId);
      const goalFamilyMoved = Boolean(familyHeadId && familyHeadId !== baseArtifact.artifactId);
      if (goalCanonicalMoved || goalFamilyMoved) {
        throw fail(
          'REFINEMENT_BASELINE_CONFLICT',
          `Goal proof baseline ${baseArtifact.artifactId} is behind current head (${goalCanonicalMoved ? canonicalId : familyHeadId}). Recheck diff or save as an alternative instead of silent overwrite.`,
          {
            artifactKind: 'goal_proof',
            artifactFamilyId: baseArtifact.artifactFamilyId,
            baseArtifactId: baseArtifact.artifactId,
            currentHeadId: goalCanonicalMoved ? canonicalId : familyHeadId,
            canonicalArtifactId: canonicalId,
            suggestedActions: ['recheck', 'save_alternative'],
          },
        );
      }
      return {
        artifactFamilyId: baseArtifact.artifactFamilyId,
        expectedFamilyHeadId: familyHeadId,
        expectedCanonicalArtifactId: canonicalId,
      };
    }

    // independent_result: compare strictly against its OWN artifactFamilyId current head
    if (familyHeadId && familyHeadId !== baseArtifact.artifactId) {
      throw fail(
        'REFINEMENT_BASELINE_CONFLICT',
        `Independent result family ${baseArtifact.artifactFamilyId} head moved to ${familyHeadId} (branch based on ${baseArtifact.artifactId}). Recheck diff or save as an alternative.`,
        {
          artifactKind: 'independent_result',
          artifactFamilyId: baseArtifact.artifactFamilyId,
          baseArtifactId: baseArtifact.artifactId,
          currentHeadId: familyHeadId,
          canonicalArtifactId: canonicalId,
          suggestedActions: ['recheck', 'save_alternative'],
        },
      );
    }
    return {
      artifactFamilyId: baseArtifact.artifactFamilyId,
      expectedFamilyHeadId: familyHeadId,
      expectedCanonicalArtifactId: undefined,
    };
  }

  /**
   * Phase 3A + 3B: Validate candidate proof closure Cl_{V1}(R_{V1}), run all 6 pre-merge
   * mathematical safety checks, compute deterministic Proof Diff & natural Prune Preview,
   * and transition the Refinement Task to review_ready for explicit user decision.
   */
  async function prepareCandidateReview({
    projectId: rawProjectId,
    branchId,
    taskId,
    candidateRootFactIds,
    targetStatement = null,
    replacementMap = [],
    commentary = null,
    title = null,
    description = null,
    concludingFactId = null,
    scheduleCoverage = null,
    actor = 'main',
  } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await store.assertProjectNotSuperseded(projectId);
    const rootFactIds = normalizeFactIdList(candidateRootFactIds, 'candidateRootFactIds', { required: true });
    const normalizedReplacements = normalizeReplacementMap(replacementMap);
    const cleanCommentary = cleanText(commentary, 16384, 'REFINEMENT_INVALID_INPUT');
    const cleanTitle = cleanText(title, 200, 'REFINEMENT_INVALID_INPUT', { singleLine: true });
    const cleanDesc = cleanText(description, 4096, 'REFINEMENT_INVALID_INPUT');
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required to validate candidate closure');

    const key = ticketKey(projectId, branchId, taskId);
    async function prepareLocked(verified = null) {
      assertOpen();
      const idx = await store.readIndex(projectId);
      const branch = await store.readBranch(projectId, branchId);
      const task = await store.readTask(projectId, taskId);
      check(task.branchId === branchId, 'REFINEMENT_INVALID_INPUT', 'taskId does not belong to branchId');
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branchId} is ${branch.status}`);
      check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
        `Refinement branch ${branchId} is frozen due to reported original-proof error (${branch.errorFreeze?.status}); resolve review before preparing merge.`,
        { errorFreeze: branch.errorFreeze });
      check(['ready', 'running', 'paused', 'validating', 'review_ready'].includes(task.status),
        'REFINEMENT_INVALID_TRANSITION', `Cannot prepare candidate review from task status "${task.status}"`);

      // 1. Entry gate & baseline validity check
      const { artifact: baseArtifact } = await store.assertRefinementEntryGate(projectId, branch.baseArtifactId);

      // 2. Lineage-aware baseline conflict check (goal_proof vs independent_result families)
      const lineage = await checkLineageBaseline(projectId, baseArtifact);

      // 3. Deterministic Core closure extraction for Cl_{V1}(R_{V1})
      const effectiveTargetStatement = cleanText(targetStatement, MAX_TARGET_STATEMENT_BYTES, 'REFINEMENT_INVALID_INPUT')
        || baseArtifact.targetStatement;
      let candidateExtracted;
      try {
        candidateExtracted = await invokeCore(projectId, 'proof_artifact_extract', {
          rootFactIds,
          artifactKind: baseArtifact.artifactKind,
          targetStatement: effectiveTargetStatement,
        });
      } catch (err) {
        throw mapCoreExtractError(err);
      }

      // 4. Full Phase 3A safety validation (scope, transitive Forbid, Preserve, replacementMap, full union-graph cycles)
      const validation = validateCandidateClosure({
        baseArtifact,
        candidateExtracted,
        allowedFactIds: computeBranchAllowedFactIds(branch),
        importedEdges: buildImportedEdges(branch),
        scope: task.scope,
        replacementMap: normalizedReplacements,
      });

      // 4b. Wave 1B: Shared Merge Preflight BEFORE entering review_ready (same Goal coverage gate as final merge!).
      // Final merge inside applyUserDecision('merge_promote') STILL re-runs the full check under lock — never weakened!
      let mergePreflight = null;
      if (typeof proofArtifacts.preflightMergeCoverage === 'function') {
        mergePreflight = await proofArtifacts.preflightMergeCoverage({
          projectId,
          baseArtifactId: baseArtifact.artifactId,
          rootFactIds,
          closureFactIds: candidateExtracted.proofManifest?.closureFactIds || [],
          facts: candidateExtracted.facts || [],
          targetStatement: effectiveTargetStatement,
          concludingFactId,
          verifierCoverageAttestation: verified?.attestation,
          allowVerification: !verified && typeof verifyGoalCoverage === 'function',
        });
      }
      const needsVerification = mergePreflight?.needsVerification;
      let coverageVerification;
      if (needsVerification || verified) {
        const stamp = computeReviewDigest({ task, branch, lineage, baseContentHash: baseArtifact.contentHash,
          candidateContentHash: candidateExtracted.contentHash, candidateFactDigests: candidateExtracted.proofManifest.factDigests,
          effectiveTargetStatement, rootFactIds,
          concludingFactId: mergePreflight.concludingFactId, normalizedReplacements, cleanTitle, cleanDesc, cleanCommentary });
        if (needsVerification) return { stamp, baseArtifact, candidateExtracted, needsVerification };
        check(verified.stamp === stamp && mergePreflight.coverageEvidence?.basis === 'verifier_coverage_attestation',
          'REFINEMENT_REVIEW_STALE', 'Task, branch, review or proof changed during coverage verification. Refresh and resubmit.');
        coverageVerification = { ...verified.attestation, summary: verified.summary };
      }

      // 5. Phase 3B deterministic Proof Diff & Natural Prune Preview
      const diff = computeProofDiff({
        baseArtifact,
        candidateExtracted,
        replacementMap: validation.replacementMap,
        scope: task.scope,
        commentary: cleanCommentary,
      });

      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const reviewId = makeReviewId();
      const resolvedTitle = cleanTitle || baseArtifact.title;
      const resolvedDesc = cleanDesc || `Refined via branch "${branch.name}" (${task.type}): ${task.objective}`;
      const resolvedConcluding = mergePreflight?.concludingFactId
        ?? concludingFactId
        ?? (rootFactIds.length === 1 ? rootFactIds[0] : null);
      const reviewDigest = computeReviewDigest({
        baseArtifactId: baseArtifact.artifactId,
        baseArtifactKind: baseArtifact.artifactKind,
        baseContentHash: baseArtifact.contentHash ?? null,
        candidateRootFactIds: [...rootFactIds],
        candidateContentHash: candidateExtracted.contentHash,
        candidateFactDigests: candidateExtracted.proofManifest.factDigests,
        targetStatement: effectiveTargetStatement,
        title: resolvedTitle,
        description: resolvedDesc,
        concludingFactId: resolvedConcluding,
        replacementMap: validation.replacementMap,
        prunedFactIds: diff.prunePreview?.prunedFactIds || [],
        commentary: diff.commentary ?? null,
        coverageVerification,
      });
      const reviewSnapshot = {
        reviewId,
        reviewDigest,
        preparedAt: nowIso,
        preparedBy: cleanActor,
        baseArtifactId: baseArtifact.artifactId,
        baseArtifactKind: baseArtifact.artifactKind,
        baseArtifactFamilyId: baseArtifact.artifactFamilyId,
        candidateRootFactIds: [...rootFactIds],
        targetStatement: effectiveTargetStatement,
        title: resolvedTitle,
        description: resolvedDesc,
        concludingFactId: resolvedConcluding,
        hasVerifierCoverageAttestation: Boolean(verified),
        ...(verified ? { coverageVerification } : {}),
        replacementMap: validation.replacementMap,
        warnings: validation.warnings,
        candidateContentHash: candidateExtracted.contentHash,
        candidateFactDigests: structuredClone(candidateExtracted.proofManifest?.factDigests || {}),
        diff,
      };

      // Walk task state cleanly to review_ready
      const prevStatus = task.status;
      if (prevStatus !== 'review_ready') {
        if (prevStatus !== 'validating') {
          task.statusHistory.push({
            from: prevStatus,
            to: 'validating',
            reason: 'Validating candidate closure Cl_{V1}(R_{V1})',
            actor: cleanActor,
            at: nowIso,
          });
        }
        task.status = 'review_ready';
        task.statusHistory.push({
          from: 'validating',
          to: 'review_ready',
          reason: `Candidate closure validated (${diff.metrics.candidateFactCount} facts, delta ${diff.metrics.factDelta >= 0 ? '+' : ''}${diff.metrics.factDelta})`,
          actor: cleanActor,
          at: nowIso,
        });
      }
      if (!task.metrics.startedAt) task.metrics.startedAt = nowMs;
      task.metrics.finishedAt = nowMs;
      task.metrics.elapsedMs = Math.max(0, nowMs - task.metrics.startedAt);
      task.candidateReview = reviewSnapshot;

      if (idx.activeTaskId === taskId) idx.activeTaskId = null;

      if (verified) await verified.assertActive?.();
      assertOpen();
      await store.saveTask(projectId, task);
      coverageTickets.delete(key);
      if (verified) {
        if (coverageTickets.size >= 256) coverageTickets.delete(coverageTickets.keys().next().value);
        coverageTickets.set(key, { reviewId, reviewDigest, attestation: verified.attestation });
      }
      idx.tasks[taskId] = summarizeTask(task);
      await store.saveIndex(projectId, idx);

      return {
        reviewId,
        reviewDigest,
        task: structuredClone(task),
        branch: summarizeBranch(branch),
        validation,
        diff: structuredClone(diff),
        prunePreview: structuredClone(diff.prunePreview),
        candidateReview: structuredClone(reviewSnapshot),
      };
    }

    const first = await withProjectLock(projectId, prepareLocked);
    if (!first.needsVerification) return first;
    const run = async ({ assertActive, signal } = {}) => {
      const result = await verifyGoalCoverage({ projectId, baseArtifact: first.baseArtifact,
        candidateExtracted: first.candidateExtracted, ...first.needsVerification, signal });
      check(result?.verdict === 'correct' && typeof result.summary === 'string' && result.summary.trim(),
        'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier did not establish coverage. Check the concluding fact and resubmit.');
      const attestation = mintVerifierCoverageAttestation({ ...first.needsVerification, verifierSessionId: result.verifierSessionId });
      return withProjectLock(projectId, () => prepareLocked({ stamp: first.stamp, attestation, summary: result.summary, assertActive }));
    };
    return scheduleCoverage ? scheduleCoverage(run, first.stamp) : run();
  }

  /**
   * LIVE RE-VERIFICATION UNDER LOCK before publishing a user-confirmed candidate review.
   * Re-checks baseline gate, live Core closure extraction, scope/replacement invariants,
   * cryptographic reviewDigest binding, and R3 diff metadata consistency.
   */
  async function reverifyCandidateSnapshot({
    projectId,
    branch,
    task,
    review,
    expectedReviewId,
    expectedReviewDigest = null,
  }) {
    let baseArtifact;
    try {
      ({ artifact: baseArtifact } = await store.assertRefinementEntryGate(projectId, branch.baseArtifactId));
    } catch (err) {
      if (err?.code === 'REFINEMENT_BASELINE_INVALID' && String(err?.message || '').toLowerCase().includes('revoked')) {
        throw fail('REFINEMENT_MERGE_BLOCKED_REVOKED',
          `Merge blocked: baseline proof became invalid due to revoked dependency (${err.message})`);
      }
      throw err;
    }
    let liveExtracted;
    try {
      liveExtracted = await invokeCore(projectId, 'proof_artifact_extract', {
        rootFactIds: review.candidateRootFactIds,
        artifactKind: baseArtifact.artifactKind,
        targetStatement: review.targetStatement,
      });
    } catch (err) {
      throw mapCoreExtractError(err, { forMerge: true });
    }
    check(liveExtracted?.currentValidity?.status === 'valid',
      'REFINEMENT_MERGE_BLOCKED_REVOKED',
      'Candidate proof is no longer valid (a required fact was revoked or modified after review_ready); merge blocked.');
    const expected = isPlainObject(review.candidateFactDigests) ? review.candidateFactDigests : null;
    const actual = liveExtracted.proofManifest.factDigests;
    // Different proofs may have the same mathematical hash (e.g. changed attribution).
    if (liveExtracted.contentHash !== review.candidateContentHash || canonicalJson(expected) !== canonicalJson(actual)) {
      const changedFactIds = [];
      const addedFactIds = [];
      const removedFactIds = [];
      if (expected) {
        for (const fid of Object.keys(expected).sort()) {
          if (!Object.hasOwn(actual, fid)) removedFactIds.push(fid);
          else if (actual[fid] !== expected[fid]) changedFactIds.push(fid);
        }
        for (const fid of Object.keys(actual).sort()) {
          if (!Object.hasOwn(expected, fid)) addedFactIds.push(fid);
        }
      }
      const driftNote = changedFactIds.length > 0 ? ` Changed facts: ${changedFactIds.join(', ')}.` : '';
      throw fail(
        'REFINEMENT_REVIEW_STALE',
        `Candidate proof content changed after review_ready.${driftNote} Refresh with prepare_review and re-confirm before publishing.`,
        {
          expectedContentHash: review.candidateContentHash,
          actualContentHash: liveExtracted.contentHash,
          ...(expected ? { changedFactIds, addedFactIds, removedFactIds } : {}),
        },
      );
    }

    const liveValidation = validateCandidateClosure({
      baseArtifact,
      candidateExtracted: liveExtracted,
      allowedFactIds: computeBranchAllowedFactIds(branch),
      importedEdges: buildImportedEdges(branch),
      scope: task.scope,
      replacementMap: review.replacementMap || [],
    });

    // B1 cryptographic binding: recompute reviewDigest LIVE from actual persisted review
    // fields + freshly extracted Core closure/diff so ANY disk tampering (e.g., swapping
    // concludingFactId A -> B or swapping candidateRootFactIds/candidateContentHash while
    // leaving reviewId/reviewDigest untouched) is deterministically rejected under lock!
    const liveDiff = computeProofDiff({
      baseArtifact,
      candidateExtracted: liveExtracted,
      replacementMap: liveValidation.replacementMap,
      scope: task.scope,
      commentary: review.diff?.commentary ?? null,
    });
    const liveReviewDigest = computeReviewDigest({
      baseArtifactId: baseArtifact.artifactId,
      baseArtifactKind: baseArtifact.artifactKind,
      baseContentHash: baseArtifact.contentHash ?? null,
      candidateRootFactIds: [...(review.candidateRootFactIds || [])],
      candidateContentHash: liveExtracted.contentHash,
      candidateFactDigests: actual,
      targetStatement: review.targetStatement,
      title: review.title,
      description: review.description,
      concludingFactId: review.concludingFactId ?? null,
      replacementMap: liveValidation.replacementMap,
      prunedFactIds: liveDiff.prunePreview?.prunedFactIds || [],
      commentary: liveDiff.commentary ?? null,
      coverageVerification: review.coverageVerification,
    });
    check(liveReviewDigest === review.reviewDigest,
      'REFINEMENT_REVIEW_STALE',
      'Candidate review payload no longer matches its recorded reviewDigest (tampering or drift detected); re-run prepare_review and re-confirm.',
      { expectedReviewId, recordedReviewDigest: review.reviewDigest ?? null, liveReviewDigest });
    if (expectedReviewDigest !== null && expectedReviewDigest !== undefined) {
      check(liveReviewDigest === expectedReviewDigest,
        'REFINEMENT_REVIEW_STALE',
        'Candidate review payload no longer matches the user-confirmed expectedReviewDigest; refresh and re-review before confirming.',
        { expectedReviewId, expectedReviewDigest, liveReviewDigest });
    }
    // R3: Verify persisted diff prune/metrics metadata matches lock-recomputed liveDiff,
    // and ALWAYS persist liveDiff metadata into published artifacts, task results, and discovery reviews!
    if (isPlainObject(review.diff)) {
      const persistedPruned = review.diff?.prunePreview?.prunedFactIds ?? [];
      const livePruned = liveDiff.prunePreview?.prunedFactIds ?? [];
      check(canonicalJson(persistedPruned) === canonicalJson(livePruned),
        'REFINEMENT_REVIEW_STALE',
        'Candidate review prunedFactIds metadata does not match live closure diff; re-run prepare_review before confirming.',
        { expectedReviewId });
      if (review.diff.metrics !== undefined) {
        check(canonicalJson(review.diff.metrics) === canonicalJson(liveDiff.metrics),
          'REFINEMENT_REVIEW_STALE',
          'Candidate review diff metrics do not match live closure diff; re-run prepare_review before confirming.',
          { expectedReviewId });
      }
    }
    task.candidateReview = {
      ...review,
      diff: structuredClone(liveDiff),
    };

    const livePrunedFactIds = [...(liveDiff.prunePreview?.prunedFactIds || [])];
    const liveDiffMetrics = liveDiff.metrics ? structuredClone(liveDiff.metrics) : null;
    const liveFactDigests = structuredClone(liveExtracted.proofManifest?.factDigests || {});
    return {
      baseArtifact,
      liveValidation,
      liveReviewDigest,
      livePrunedFactIds,
      liveDiffMetrics,
      liveFactDigests,
    };
  }

  return Object.freeze({
    checkLineageBaseline,
    prepareCandidateReview,
    reverifyCandidateSnapshot,
  });
}
