import * as fs from 'node:fs/promises';
import path from 'node:path';
import { contextId } from '../context-service.mjs';
import {
  REVIEW_ID_RE,
  REFINEMENT_TASK_STATUSES,
  ACTIVE_REFINEMENT_STATUSES,
  TERMINAL_REFINEMENT_STATUSES,
  MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT,
  FACT_ID_RE,
  ALLOWED_TRANSITIONS,
  isPlainObject,
  check,
  cleanText,
  normalizeFactIdList,
  canonicalJson,
  summarizeBranch,
  summarizeTask,
} from './primitives.mjs';
import {
  validateScopeConstraints,
  computeBranchAllowedFactIds,
  buildBranchPredsMap,
  buildEffectiveCoreScope,
} from './scope.mjs';

export function createRefinementDecisions({
  rootDir,
  store,
  review,
  publishCoordinator,
  proofArtifacts,
  invokeCore,
  hasCoreAdapter,
  runWithFactLock,
  assertOpen,
  withProjectLock,
  resolveProjectState,
  coverageTickets,
  ticketKey,
  onFactsRevoked = null,
  internalRevokeAuthority = null,
}) {
  /** Transition a Refinement Task cleanly through the validated state machine. */
  async function transitionTask({ projectId: rawProjectId, taskId, toStatus, reason = null, actor = 'user', result = undefined, handoff = undefined } = {}, failedWake = null) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await store.assertProjectNotSuperseded(projectId);
    check(REFINEMENT_TASK_STATUSES.includes(toStatus), 'REFINEMENT_INVALID_INPUT', `Invalid target status: ${String(toStatus)}`);
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT');
    const cleanHandoff = handoff === undefined ? undefined : cleanText(handoff, 32768, 'REFINEMENT_INVALID_INPUT');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await store.readIndex(projectId);
      const task = await store.readTask(projectId, taskId);
      const branch = await store.readBranch(projectId, task.branchId);
      const fromStatus = task.status;
      const snapshot = () => ({
        task: structuredClone(task),
        branchStatus: branch.status,
        activeTaskId: idx.activeTaskId,
        effectiveScope: buildEffectiveCoreScope(branch, task),
      });

      if (failedWake) {
        // Reads and retiring an earlier run are not progress. A new attachment increments workerRuns.
        const progress = ({ updatedAt, activeWorkerRun, activeWorkerRuns, lastWorkerExit, metrics, ...task }) =>
          canonicalJson({ ...task, metrics: { ...metrics, factsRead: undefined } });
        // Only a current wake may register a deferred pause on a pending worker start.
        if (fromStatus !== 'running' || idx.activeTaskId !== taskId
          || progress(task) !== progress(failedWake.task) || failedWake.workerBusy()) return snapshot();
      }

      const allowedNext = ALLOWED_TRANSITIONS[fromStatus];
      check(allowedNext && allowedNext.has(toStatus), 'REFINEMENT_INVALID_TRANSITION',
        `Cannot transition refinement task ${taskId} from "${fromStatus}" to "${toStatus}"`,
        { from: fromStatus, to: toStatus });

      // Both 'merged' and 'saved_alternative' publish a Proof Artifact and require explicit user confirmation
      // via applyUserDecision({ decision, confirmed: true, expectedReviewId }) — never allow raw transition bypasses!
      check(toStatus !== 'merged' && toStatus !== 'saved_alternative', 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL',
        `Direct transition to "${toStatus}" is blocked; publish via applyUserDecision with confirmed: true and expectedReviewId.`);

      // Entering active execution ('running' or 'validating') enforces entry gate + V1 concurrency cap + scope validation!
      if (ACTIVE_REFINEMENT_STATUSES.has(toStatus)) {
        check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
          `Refinement branch ${branch.branchId} is frozen due to reported original-proof error (${branch.errorFreeze?.status}); resolve review before running tasks.`,
          { errorFreeze: branch.errorFreeze });
        const { artifact } = await store.assertRefinementEntryGate(projectId, branch.baseArtifactId);
        const otherActive = Object.values(idx.tasks).filter(
          (t) => t.taskId !== taskId && ACTIVE_REFINEMENT_STATUSES.has(t.status),
        );
        check(otherActive.length < MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT, 'REFINEMENT_CONCURRENCY_LIMIT',
          `Project ${projectId} already has an active refinement task (${otherActive[0]?.taskId}); V1 allows at most ${MAX_ACTIVE_REFINEMENT_TASKS_PER_PROJECT} concurrent running task per project.`,
          { activeTaskId: otherActive[0]?.taskId });
        validateScopeConstraints(task.scope, {
          allowedFactIds: computeBranchAllowedFactIds(branch),
          predsByFactId: buildBranchPredsMap(artifact, branch),
        });
      }

      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      task.status = toStatus;
      task.statusHistory.push({
        from: fromStatus,
        to: toStatus,
        reason: cleanReason || `Transition ${fromStatus} -> ${toStatus}`,
        actor: cleanActor,
        at: nowIso,
      });

      if (toStatus === 'running' && !task.metrics.startedAt) {
        task.metrics.startedAt = nowMs;
      }
      if (TERMINAL_REFINEMENT_STATUSES.has(toStatus) || toStatus === 'review_ready' || toStatus === 'failed') {
        task.metrics.finishedAt = nowMs;
        if (task.metrics.startedAt) {
          task.metrics.elapsedMs = Math.max(0, nowMs - task.metrics.startedAt);
        }
      }
      if (result !== undefined) {
        check(result === null || isPlainObject(result), 'REFINEMENT_INVALID_INPUT', 'result must be an object or null');
        task.result = result === null ? null : structuredClone(result);
      }
      if (cleanHandoff !== undefined) {
        task.handoff = cleanHandoff;
      }

      if (ACTIVE_REFINEMENT_STATUSES.has(toStatus)) {
        idx.activeTaskId = taskId;
      } else if (idx.activeTaskId === taskId) {
        idx.activeTaskId = null;
      }

      if (toStatus === 'merged') branch.status = 'merged';
      else if (toStatus === 'abandoned' && branch.status === 'open') {
        // Branch stays open if other non-abandoned tasks remain, else mark abandoned
        const otherLive = branch.taskIds.some((tid) => tid !== taskId && !TERMINAL_REFINEMENT_STATUSES.has(idx.tasks[tid]?.status));
        if (!otherLive) branch.status = 'abandoned';
      }

      let discoveryReview = null;
      if (toStatus === 'abandoned' && (task.candidateReview || (branch.newFactIds && branch.newFactIds.length > 0))) {
        discoveryReview = await store.persistDiscoveryReview({
          projectId,
          branch,
          task,
          decision: 'abandoned',
          publishedArtifact: null,
          idx,
        });
      }

      await store.saveTask(projectId, task);
      await store.saveBranch(projectId, branch);
      idx.branches[branch.branchId] = summarizeBranch(branch);
      idx.tasks[taskId] = summarizeTask(task);
      await store.saveIndex(projectId, idx);

      return {
        ...snapshot(),
        ...(discoveryReview ? { discoveryReview: structuredClone(discoveryReview) } : {}),
      };
    });
  }

  /**
   * Phase 3A: Report a potential substantive mathematical error in the original proof.
   * Immediately freezes merge operations on this branch and any other open branches
   * whose baseline closure depends on any suspect fact, until independent review resolves it.
   */
  async function reportOriginalProofError({ projectId: rawProjectId, branchId, factIds, reason, evidence = '', actor = 'main' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await store.assertProjectNotSuperseded(projectId);
    const suspectFactIds = normalizeFactIdList(factIds, 'factIds', { required: true });
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT', { required: true });
    const cleanEvidence = cleanText(evidence, 16384, 'REFINEMENT_INVALID_INPUT') || '';
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'main';

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await store.readIndex(projectId);
      const primaryBranch = await store.readBranch(projectId, branchId);
      const now = new Date().toISOString();
      const freezeRecord = {
        frozen: true,
        status: 'pending_review',
        suspectFactIds,
        reason: cleanReason,
        evidence: cleanEvidence,
        reportedBy: cleanActor,
        reportedAt: now,
        resolution: null,
      };

      const frozenBranchIds = [];
      const suspectSet = new Set(suspectFactIds);
      for (const bid of Object.keys(idx.branches)) {
        const b = bid === branchId ? primaryBranch : await store.readBranch(projectId, bid);
        const affected = bid === branchId || (b.status === 'open' && computeBranchAllowedFactIds(b).some((fid) => suspectSet.has(fid)));
        if (affected) {
          b.errorFreeze = structuredClone(freezeRecord);
          await store.saveBranch(projectId, b);
          idx.branches[bid] = summarizeBranch(b);
          frozenBranchIds.push(bid);
        }
      }
      await store.saveIndex(projectId, idx);
      return {
        projectId,
        branchId,
        frozenBranchIds,
        errorFreeze: structuredClone(freezeRecord),
      };
    });
  }

  /**
   * Phase 3A: Resolve an active original-proof error freeze after independent mathematical review.
   * - outcome: 'no_error' -> clears freeze and resumes refinement.
   * - outcome: 'confirmed_error' (requires confirmRevoke: true) -> revokes suspect facts via Core fact_revoke
   *   and refreshes live validity across project Proof Artifacts (never hides mathematical invalidity).
   */
  async function resolveOriginalProofError({ projectId: rawProjectId, branchId, outcome, reason = null, confirmRevoke = false, actor = 'user' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await store.assertProjectNotSuperseded(projectId);
    check(['no_error', 'confirmed_error'].includes(outcome),
      'REFINEMENT_INVALID_INPUT', 'outcome must be "no_error" or "confirmed_error"');
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT') || (outcome === 'no_error' ? 'Independent review found no error' : 'Independent review confirmed mathematical error');
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await store.readIndex(projectId);
      const branch = await store.readBranch(projectId, branchId);
      check(branch.errorFreeze?.frozen === true && branch.errorFreeze?.status === 'pending_review',
        'REFINEMENT_NOT_FROZEN', `Branch ${branchId} does not have a pending original-proof error freeze`);

      const suspectFactIds = [...(branch.errorFreeze.suspectFactIds || [])];
      const now = new Date().toISOString();

      if (outcome === 'no_error') {
        const suspectSet = new Set(suspectFactIds);
        const unfrozenBranchIds = [];
        for (const bid of Object.keys(idx.branches)) {
          const b = bid === branchId ? branch : await store.readBranch(projectId, bid);
          if (b.errorFreeze?.frozen && (bid === branchId || (b.errorFreeze.suspectFactIds || []).some((f) => suspectSet.has(f)))) {
            b.errorFreeze = {
              ...b.errorFreeze,
              frozen: false,
              status: 'cleared',
              resolution: { outcome: 'no_error', reason: cleanReason, actor: cleanActor, resolvedAt: now },
            };
            await store.saveBranch(projectId, b);
            idx.branches[bid] = summarizeBranch(b);
            unfrozenBranchIds.push(bid);
          }
        }
        await store.saveIndex(projectId, idx);
        return { projectId, branchId, outcome: 'no_error', unfrozenBranchIds, errorFreeze: structuredClone(branch.errorFreeze) };
      }

      // confirmed_error -> require explicit confirmation and execute Core objective_fact_revoke
      check(confirmRevoke === true, 'REFINEMENT_CONFIRMATION_REQUIRED',
        'confirmRevoke: true is required to revoke confirmed erroneous facts');
      check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required for objective_fact_revoke');

      const revokedSet = new Set();
      const unproved = new Set();
      const invalidProofs = [];
      await runWithFactLock(projectId, async () => {
        for (const fid of suspectFactIds) {
          try {
            const res = await invokeCore(projectId, 'objective_fact_revoke', { action: 'revoke_fact', factId: fid, reason: cleanReason });
            for (const r of res.revokedFactIds) revokedSet.add(r);
            for (const u of res.unprovedFactIds) unproved.add(u);
            invalidProofs.push(...res.invalidProofs);
          } catch (err) {
            const code = err?.coreError?.code || err?.coreCode || err?.cause?.coreError?.code || err?.code;
            if (code === 'revoked' || code === 'fact_revoked') {
              revokedSet.add(fid);
            } else {
              throw err;
            }
          }
        }
      });
      const revokedFactIds = [...revokedSet];
      const unprovedFactIds = [...unproved].filter(fid => !revokedSet.has(fid));
      const lost = fid => revokedSet.has(fid) || unproved.has(fid);

      // Mark ONLY branches actually affected by the confirmed revocation (never terminate unrelated pending_review branches!)
      for (const bid of Object.keys(idx.branches)) {
        const b = bid === branchId ? branch : await store.readBranch(projectId, bid);
        const overlapsRevoked = bid === branchId
          || computeBranchAllowedFactIds(b).some(lost)
          || (b.errorFreeze?.suspectFactIds || []).some(lost);
        if (overlapsRevoked) {
          b.errorFreeze = {
            ...(b.errorFreeze || { suspectFactIds }),
            frozen: true,
            status: 'revoked',
            resolution: { outcome: 'confirmed_error', reason: cleanReason, actor: cleanActor, revokedFactIds, unprovedFactIds, resolvedAt: now },
          };
          await store.saveBranch(projectId, b);
          idx.branches[bid] = summarizeBranch(b);
        }
      }
      await store.saveIndex(projectId, idx);

      // Re-evaluate live validity across project Proof Artifacts so invalidation propagates immediately
      const refreshed = await proofArtifacts.list({ projectId, refreshValidity: true });
      const affectedArtifacts = (refreshed.artifacts || [])
        .filter((a) => a.currentValidity?.status === 'invalid')
        .map((a) => ({
          artifactId: a.artifactId,
          artifactFamilyId: a.artifactFamilyId,
          artifactKind: a.artifactKind,
          isCanonical: a.isCanonical,
          revokedFactIds: a.currentValidity?.revokedFactIds || [],
        }));

      // Phase 4C: Broadcast revocation downstream (e.g. bound Paper Studio papers) without blocking error resolution!
      let downstreamBroadcast = null;
      if (typeof onFactsRevoked === 'function') {
        try {
          downstreamBroadcast = await onFactsRevoked({
            projectId,
            revokedFactIds,
            invalidProofs,
            reason: cleanReason,
            actor: cleanActor,
            affectedArtifacts,
          });
        } catch {
          downstreamBroadcast = null;
        }
      }

      return {
        projectId,
        branchId,
        outcome: 'confirmed_error',
        revokedFactIds,
        unprovedFactIds,
        affectedArtifacts,
        ...(downstreamBroadcast ? { downstreamBroadcast } : {}),
        errorFreeze: structuredClone(branch.errorFreeze),
      };
    });
  }

  /**
   * Phase 3C: Apply explicit user decision on a Refinement Task.
   * Decisions: 'merge_promote' | 'save_alternative' | 'continue' | 'pause' | 'abandon'.
   *
   * Safety guarantees:
   * - 'merge_promote' and 'save_alternative' require confirmed: true (USER-ONLY).
   * - 'merge_promote' RE-VERIFIES live Core closure validity, non-frozen branch, scope invariants,
   *   and unchanged lineage baseline UNDER LOCK immediately before atomic Proof Artifact publication
   *   (preventing revoke-vs-merge race conditions!).
   * - 'save_alternative' creates a non-canonical Artifact without moving Canonical Pointer or
   *   original family head.
   */
  async function applyUserDecision({
    projectId: rawProjectId,
    taskId,
    decision,
    confirmed = false,
    expectedReviewId = null,
    expectedReviewDigest = null,
    promoteCanonical = null,
    reason = null,
    actor = 'user',
  } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    await store.assertProjectNotSuperseded(projectId);
    const VALID_DECISIONS = ['merge_promote', 'save_alternative', 'continue', 'pause', 'abandon'];
    check(VALID_DECISIONS.includes(decision),
      'REFINEMENT_INVALID_INPUT', `decision must be one of ${VALID_DECISIONS.join(', ')}`);
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'user';
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT');

    if (decision === 'continue') {
      return await transitionTask({ projectId, taskId, toStatus: 'running', reason: cleanReason || 'User continued refinement', actor: cleanActor });
    }
    if (decision === 'pause') {
      return await transitionTask({ projectId, taskId, toStatus: 'paused', reason: cleanReason || 'User paused refinement', actor: cleanActor });
    }
    if (decision === 'abandon') {
      // transitionTask('abandoned') atomically persists Discovery Review whenever candidateReview or newFactIds exist.
      return await transitionTask({ projectId, taskId, toStatus: 'abandoned', reason: cleanReason || 'User abandoned refinement', actor: cleanActor });
    }

    // merge_promote & save_alternative strictly require explicit user confirmation AND exact review snapshot binding (Blocker 03 fix)
    check(confirmed === true, 'REFINEMENT_CONFIRMATION_REQUIRED',
      `Explicit user confirmation (confirmed: true) is required for "${decision}"`);
    check(typeof expectedReviewId === 'string' && REVIEW_ID_RE.test(expectedReviewId),
      'REFINEMENT_REVIEW_BINDING_REQUIRED',
      `User confirmation for "${decision}" must bind to the exact reviewed candidate snapshot via expectedReviewId.`);
    if (expectedReviewDigest !== null && expectedReviewDigest !== undefined) {
      check(typeof expectedReviewDigest === 'string' && /^[a-f0-9]{64}$/.test(expectedReviewDigest),
        'REFINEMENT_INVALID_INPUT', 'expectedReviewDigest must be a 64-hex SHA-256 string');
    }
    check(hasCoreAdapter(), 'REFINEMENT_CORE_UNAVAILABLE', 'Python Core adapter is required for live pre-merge re-verification');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await store.readIndex(projectId);
      const task = await store.readTask(projectId, taskId);
      const branch = await store.readBranch(projectId, task.branchId);

      // Wave 5A (A2b): If this exact decision + review snapshot already committed a Proof Artifact
      // (FP2–FP5 interruption or idempotent replay), reconcile missing refinement records without
      // re-running pre-checks, re-calling extract, or overwriting subsequent artifact pointers.
      if (
        isPlainObject(task.candidateReview)
        && task.candidateReview.reviewId === expectedReviewId
        && (expectedReviewDigest === null || expectedReviewDigest === undefined || task.candidateReview.reviewDigest === expectedReviewDigest)
      ) {
        const committed = await publishCoordinator.findCommittedDecisionArtifact({
          projectId,
          branchId: branch.branchId,
          taskId: task.taskId,
          reviewId: expectedReviewId,
          reviewDigest: task.candidateReview.reviewDigest,
          decision,
        });
        if (committed) {
          return publishCoordinator.reconcileCommittedDecision({
            projectId,
            idx,
            branch,
            task,
            committedArtifact: committed.artifact,
            canonicalArtifactId: committed.canonicalArtifactId,
            decision,
            cleanActor,
            cleanReason,
            nowIso: new Date().toISOString(),
          });
        }
      }

      check(task.status === 'review_ready' && isPlainObject(task.candidateReview),
        'REFINEMENT_REVIEW_REQUIRED', `Task ${taskId} must be in review_ready state with a prepared candidateReview before "${decision}"`);
      check(branch.status === 'open', 'REFINEMENT_BRANCH_CLOSED', `Branch ${branch.branchId} is ${branch.status}`);
      check(!branch.errorFreeze?.frozen, 'REFINEMENT_FROZEN_ORIGINAL_ERROR',
        `Cannot apply "${decision}" while branch ${branch.branchId} is frozen due to original-proof error (${branch.errorFreeze?.status})`);

      const candidateReview = task.candidateReview;
      check(candidateReview.reviewId === expectedReviewId,
        'REFINEMENT_REVIEW_STALE',
        `Candidate review changed before confirmation (confirmed ${expectedReviewId}, current ${candidateReview.reviewId || 'none'}). Refresh and re-review the new candidate before confirming.`,
        { expectedReviewId, currentReviewId: candidateReview.reviewId ?? null, currentReviewDigest: candidateReview.reviewDigest ?? null });
      if (expectedReviewDigest !== null && expectedReviewDigest !== undefined) {
        check(candidateReview.reviewDigest === expectedReviewDigest,
          'REFINEMENT_REVIEW_STALE',
          'Candidate review content digest changed before confirmation. Refresh and re-review before confirming.',
          { expectedReviewId, expectedReviewDigest, currentReviewDigest: candidateReview.reviewDigest ?? null });
      }

      const {
        baseArtifact,
        liveValidation,
        liveReviewDigest,
        livePrunedFactIds,
        liveDiffMetrics,
        liveFactDigests,
      } = await review.reverifyCandidateSnapshot({
        projectId,
        branch,
        task,
        review: candidateReview,
        expectedReviewId,
        expectedReviewDigest,
      });

      const nowIso = new Date().toISOString();

      if (decision === 'save_alternative') {
        return publishCoordinator.publishRefinementDecision({
          projectId,
          idx,
          branch,
          task,
          baseArtifact,
          review: candidateReview,
          decision: 'save_alternative',
          cleanActor,
          cleanReason,
          nowIso,
          liveValidation,
          livePrunedFactIds,
          liveDiffMetrics,
          liveFactDigests,
        });
      }

      // decision === 'merge_promote'
      // Re-check lineage baseline conflict LIVE right before atomic Artifact publication!
      const lineage = await review.checkLineageBaseline(projectId, baseArtifact);
      const listedBefore = await proofArtifacts.list({ projectId, refreshValidity: false });
      const baseWasCanonical = listedBefore.canonicalArtifactId === branch.baseArtifactId;
      const shouldPromoteCanonical = typeof promoteCanonical === 'boolean' ? promoteCanonical : baseWasCanonical;

      // Determine merged artifactKind: if base was goal_proof and we have coverage evidence / verifier attestation,
      // keep goal_proof; otherwise fall back cleanly to independent_result when base was independent_result.
      const mergedKind = baseArtifact.artifactKind;
      let verifierCoverageAttestation = null;
      if (candidateReview.coverageVerification || candidateReview.hasVerifierCoverageAttestation) {
        const ticket = coverageTickets.get(ticketKey(projectId, branch.branchId, taskId));
        check(ticket?.reviewId === candidateReview.reviewId && ticket.reviewDigest === liveReviewDigest,
          'REFINEMENT_COVERAGE_EXPIRED', 'Coverage credential expired. Resubmit this candidate with submit_refinement_review; no need to rerun refinement.');
        verifierCoverageAttestation = ticket.attestation;
      }

      return publishCoordinator.publishRefinementDecision({
        projectId,
        idx,
        branch,
        task,
        baseArtifact,
        review: candidateReview,
        decision: 'merge_promote',
        cleanActor,
        cleanReason,
        nowIso,
        liveValidation,
        livePrunedFactIds,
        liveDiffMetrics,
        liveFactDigests,
        lineage,
        shouldPromoteCanonical,
        mergedKind,
        verifierCoverageAttestation,
      });
    });
  }

  async function isFactPhysicallyRevokedOnDisk(projectId, fid) {
    if (typeof fid !== 'string' || !FACT_ID_RE.test(fid)) return false;
    const revokedPath = path.join(rootDir, 'context', 'projects', projectId, 'shared', 'fact_graph', '_revoked', `${fid}.md`);
    try {
      return await fs.lstat(revokedPath).then((st) => !st.isSymbolicLink() && st.isFile(), () => false);
    } catch {
      return false;
    }
  }

  /**
   * Phase 4C: Mark any open refinement branches impacted by external `fact_revoke` as revoked-frozen
   * so stale branches cannot be merged after upstream facts are invalidated.
   *
   * Phase 3A (P3-2): Direct calls on a `superseded` project are rejected with `PROJECT_SUPERSEDED_READONLY`.
   * Only the internal formal-`fact_revoke` broadcast holding the unforgeable `internalRevokeAuthority`
   * (and backed by physically revoked `_revoked/<fid>.md` files on disk) may update superseded branches.
   */
  async function markRevokedFactsImpact(
    { projectId: rawProjectId, revokedFactIds = [], affectedArtifacts = [], reason = '', actor = 'system' } = {},
    internalGrant = null,
  ) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const isAuthorizedFormalBroadcast = internalRevokeAuthority !== null && internalGrant === internalRevokeAuthority;
    if (!isAuthorizedFormalBroadcast) {
      await store.assertProjectNotSuperseded(projectId);
    }
    let revList = Array.isArray(revokedFactIds) ? [...new Set(revokedFactIds.filter(Boolean))] : [];
    if (isAuthorizedFormalBroadcast && typeof resolveProjectState === 'function') {
      const info = await resolveProjectState(projectId).catch(() => null);
      if (info?.isSuperseded === true) {
        const verified = [];
        for (const fid of revList) {
          if (await isFactPhysicallyRevokedOnDisk(projectId, fid)) verified.push(fid);
        }
        revList = verified;
      }
    }
    const revSet = new Set(revList);
    const invalidPins = new Map(isAuthorizedFormalBroadcast ? affectedArtifacts.map(a => [a.artifactId, a.revokedProofs]) : []);
    if (!revSet.size && !invalidPins.size) return { projectId, affectedBranches: [] };
    const cleanReason = cleanText(reason, 2048, 'REFINEMENT_INVALID_INPUT') || 'Referenced fact was revoked';
    const cleanActor = cleanText(actor, 128, 'REFINEMENT_INVALID_INPUT', { singleLine: true }) || 'system';

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await store.readIndex(projectId);
      const affectedBranches = [];
      const nowIso = new Date().toISOString();
      for (const bid of Object.keys(idx.branches)) {
        const b = await store.readBranch(projectId, bid);
        const revokedProofs = invalidPins.get(b.baseArtifactId);
        const hit = computeBranchAllowedFactIds(b).filter(fid => revSet.has(fid) || revokedProofs?.[fid]);
        if (hit.length > 0) {
          b.errorFreeze = {
            ...(b.errorFreeze || { suspectFactIds: hit, reportedBy: cleanActor, reportedAt: nowIso }),
            frozen: true,
            status: 'revoked',
            suspectFactIds: [...new Set([...(b.errorFreeze?.suspectFactIds || []), ...hit])],
            reason: cleanReason,
            resolution: {
              outcome: 'confirmed_error',
              reason: cleanReason,
              actor: cleanActor,
              revokedFactIds: [...revSet],
              ...(revokedProofs && { revokedProofs }),
              resolvedAt: nowIso,
            },
          };
          await store.saveBranch(projectId, b);
          idx.branches[bid] = summarizeBranch(b);
          affectedBranches.push({ branchId: bid, status: b.status, revokedFactIds: hit.filter(fid => revSet.has(fid)),
            ...(revokedProofs && { revokedProofs }) });
        }
      }
      if (affectedBranches.length > 0) {
        await store.saveIndex(projectId, idx);
      }
      return { projectId, affectedBranches };
    });
  }

  return Object.freeze({
    transitionTask,
    reportOriginalProofError,
    resolveOriginalProofError,
    applyUserDecision,
    markRevokedFactsImpact,
  });
}
