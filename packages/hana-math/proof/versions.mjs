import { randomBytes } from 'node:crypto';
import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { selectedProofId } from '../proof-artifact-pins.mjs';
import { contextId } from '../context-service.mjs';
import {
  PROOF_ARTIFACT_SCHEMA_VERSION,
  PROOF_ARTIFACT_KINDS,
  GOAL_PROOF_FAMILY_ID,
  ARTIFACT_ID_RE,
  FAMILY_ID_RE,
  FACT_ID_RE,
  isPlainObject,
  fail,
  check,
  cleanText,
  sha256Hex,
  readClosureFacts,
  permissionsForProjectState,
} from './records.mjs';
import { goalTarget, normalizeStatement, evaluateGoalCoveragePreflightSync, assertRestorableGoal } from './coverage.mjs';

const DISPLAY_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const MAX_ROOT_FACTS = 64;

const MAX_TITLE_BYTES = 200;
const MAX_DESCRIPTION_BYTES = 8 * 1024;

const COVERAGE_BASES = new Set(['verified_concluding_fact', 'human_confirmation_only', 'legacy_completed_flag']);

function normalizeRootFactIds(raw) {
  check(Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_ROOT_FACTS,
    'PROOF_ARTIFACT_INVALID_INPUT', `rootFactIds must contain 1..${MAX_ROOT_FACTS} fact IDs`);
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    check(typeof id === 'string' && FACT_ID_RE.test(id),
      'PROOF_ARTIFACT_INVALID_INPUT', `Invalid factId: ${String(id)}`);
    check(!seen.has(id), 'PROOF_ARTIFACT_INVALID_INPUT', `Duplicate root factId: ${id}`);
    seen.add(id);
    out.push(id);
  }
  return out;
}

function nextDisplayVersion(existingCount) {
  if (!Number.isSafeInteger(existingCount) || existingCount <= 0) return 'v1.0';
  return `v1.${existingCount}`;
}

function makeArtifactId() {
  return `pa-${randomBytes(6).toString('hex')}`;
}

function makeFamilyId() {
  return `fam-${randomBytes(6).toString('hex')}`;
}

export function createProofVersions({
  assertOpen, getProjectInfo, invokeCore, readIndex, readArtifactRecord, withProjectLock, get,
  runWithFactLock, assertClosureLiveOnDisk, evaluateCurrentValidity, publish, restorePointers,
}) {
  /**
   * Async preflight entry point called by ProofRefinementService.prepareCandidateReview BEFORE review_ready.
   * Executes the exact same Goal coverage validation used by final atomic extract().
   */
  async function preflightMergeCoverage({
    projectId: rawProjectId,
    baseArtifactId,
    rootFactIds,
    closureFactIds,
    facts,
    targetStatement,
    concludingFactId = null,
    verifierCoverageAttestation = null,
    allowVerification = false,
  } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const [projectInfo, parentRec] = await Promise.all([
      getProjectInfo(projectId),
      readArtifactRecord(projectId, baseArtifactId),
    ]);
    if (parentRec.artifactKind !== 'goal_proof') {
      return {
        artifactKind: parentRec.artifactKind,
        concludingFactId: concludingFactId ?? (rootFactIds.length === 1 ? rootFactIds[0] : null),
        autoSelectedConcludingFact: !concludingFactId && rootFactIds.length === 1,
        targetCoverageVerified: false,
        coverageEvidence: null,
      };
    }
    const evaluated = evaluateGoalCoveragePreflightSync({
      targetStatement: goalTarget(projectInfo, targetStatement || parentRec.targetStatement),
      rootFactIds,
      closureFactIds,
      facts,
      concludingFactId,
      allowAutoSelectUniqueMatch: true,
      allowVerification,
      verifierCoverageAttestation,
      parentRec,
      projectInfo,
    });
    return {
      artifactKind: 'goal_proof',
      ...evaluated,
    };
  }

  async function extract(input = {}, guard = null) {
    assertOpen();
    check(isPlainObject(input), 'PROOF_ARTIFACT_INVALID_INPUT', 'Input must be a plain object');
    const projectId = contextId(input.projectId);
    const artifactKind = input.artifactKind;
    check(PROOF_ARTIFACT_KINDS.includes(artifactKind),
      'PROOF_ARTIFACT_INVALID_INPUT', 'artifactKind must be goal_proof or independent_result');
    const rootFactIds = normalizeRootFactIds(input.rootFactIds);
    const requestedTarget = input.targetStatement === null && artifactKind === 'goal_proof' && rootFactIds.length === 1
      ? null : cleanText(input.targetStatement, MAX_TARGET_STATEMENT_BYTES, 'PROOF_ARTIFACT_INVALID_INPUT', { required: true });
    const title = cleanText(input.title, MAX_TITLE_BYTES, 'PROOF_ARTIFACT_INVALID_INPUT', { singleLine: true });
    const description = cleanText(input.description, MAX_DESCRIPTION_BYTES, 'PROOF_ARTIFACT_INVALID_INPUT');
    const createdBy = cleanText(input.createdBy, 128, 'PROOF_ARTIFACT_INVALID_INPUT', { singleLine: true }) || 'user';
    const setCanonical = input.setCanonical === true;
    const coverageBasis = input.coverageBasis === undefined ? null : input.coverageBasis;
    if (coverageBasis !== null) {
      check(typeof coverageBasis === 'string' && COVERAGE_BASES.has(coverageBasis),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid coverageBasis');
    }
    const concludingFactId = input.concludingFactId === undefined || input.concludingFactId === null
      ? null
      : input.concludingFactId;
    if (concludingFactId !== null) {
      check(typeof concludingFactId === 'string' && FACT_ID_RE.test(concludingFactId),
        'PROOF_ARTIFACT_INVALID_INPUT', 'concludingFactId must be a 16-char lowercase hex fact ID');
    }
    let requestedFamilyId = null;
    if (input.artifactFamilyId !== undefined && input.artifactFamilyId !== null && input.artifactFamilyId !== '') {
      check(typeof input.artifactFamilyId === 'string' && FAMILY_ID_RE.test(input.artifactFamilyId),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid artifactFamilyId');
      requestedFamilyId = input.artifactFamilyId;
    }
    let requestedDisplayVersion = null;
    if (input.displayVersion !== undefined && input.displayVersion !== null && input.displayVersion !== '') {
      check(typeof input.displayVersion === 'string' && DISPLAY_VERSION_RE.test(input.displayVersion),
        'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid displayVersion');
      requestedDisplayVersion = input.displayVersion;
    }
    const parentArtifactIds = [];
    if (input.parentArtifactIds !== undefined) {
      check(Array.isArray(input.parentArtifactIds) && input.parentArtifactIds.length <= 16,
        'PROOF_ARTIFACT_INVALID_INPUT', 'parentArtifactIds must be an array of <= 16 artifact IDs');
      for (const pid of input.parentArtifactIds) {
        check(typeof pid === 'string' && ARTIFACT_ID_RE.test(pid),
          'PROOF_ARTIFACT_INVALID_INPUT', `Invalid parentArtifactId: ${String(pid)}`);
        parentArtifactIds.push(pid);
      }
    }

    return withProjectLock(projectId, async () => {
      assertOpen();
      const projectInfo = await getProjectInfo(projectId);
      const isCompleted = projectInfo.state === 'completed';

      if (createdBy === 'refinement-auto') {
        guard?.();
        check(!projectInfo.isSuperseded, 'PROJECT_SUPERSEDED_READONLY', 'Cannot refine a superseded project.');
        check(isCompleted && projectInfo.completionFactIds?.length === 1 && projectInfo.completionFactIds[0] === rootFactIds[0],
          'REFINEMENT_NO_CANONICAL_ARTIFACT', 'A unique Goal completion fact is required for automatic refinement.');
        const idx = await readIndex(projectId);
        const ids = Object.keys(idx.artifacts);
        if (ids.length || idx.canonicalArtifactId) {
          const existing = ids.length === 1 ? await get({ projectId, artifactId: ids[0] }) : null;
          const art = existing?.artifact;
          check(!idx.canonicalArtifactId && art?.createdBy === 'refinement-auto' && art.artifactKind === 'goal_proof'
            && art.projectId === projectId && art.goalId === projectInfo.goalId && art.coversOriginalGoal === true
            && art.rootFactIds.length === 1 && art.rootFactIds[0] === rootFactIds[0]
            && normalizeStatement(art.targetStatement) === normalizeStatement(goalTarget(projectInfo, requestedTarget)),
          'REFINEMENT_NO_CANONICAL_ARTIFACT', 'Select a baseline explicitly or retry after the artifact list changed.');
          return existing;
        }
      }

      if (artifactKind === 'goal_proof') {
        check(isCompleted, 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
          `Cannot extract goal_proof while project state is "${projectInfo.state}". Only completed projects can establish a goal_proof (coversOriginalGoal: true); extract an independent_result instead.`);
        check(!requestedFamilyId || requestedFamilyId === GOAL_PROOF_FAMILY_ID,
          'PROOF_ARTIFACT_INVALID_INPUT', 'goal_proof must use the goal-proof lineage');
      } else {
        check(requestedFamilyId !== GOAL_PROOF_FAMILY_ID,
          'PROOF_ARTIFACT_INVALID_INPUT', 'independent_result cannot use the goal-proof lineage');
      }

      let resolvedConcludingFactId = null;
      let targetCoverageVerified = false;
      let coverageEvidence = null;
      if (artifactKind === 'goal_proof') {
        check(coverageBasis !== 'human_confirmation_only' && coverageBasis !== 'legacy_completed_flag',
          'PROOF_TARGET_COVERAGE_UNVERIFIED',
          'Human confirmation or legacy completed status alone cannot certify goal_proof mathematical coverage; a Verifier-verified concluding fact directly covering targetStatement is required.');
        check(input.missingConcludingFact !== true && input.rootDirectlyCoversTarget !== false,
          'PROOF_TARGET_COVERAGE_INCOMPLETE',
          'Root facts do not directly cover targetStatement. Re-select target/roots or verify a concluding synthesis fact via Verifier before initializing goal_proof.');
      }

      const targetStatement = artifactKind === 'goal_proof' ? goalTarget(projectInfo, requestedTarget) : requestedTarget;
      const extracted = await invokeCore(projectId, 'proof_artifact_extract', {
        rootFactIds,
        artifactKind,
        targetStatement,
      });
      check(isPlainObject(extracted) && isPlainObject(extracted.proofManifest)
        && Array.isArray(extracted.facts) && typeof extracted.contentHash === 'string',
      'PROOF_ARTIFACT_CORE_INVALID', 'Unexpected response from proof_artifact_extract');

      let digestDrift = null;
      if (isPlainObject(input.expectedFactDigests)) {
        const expected = input.expectedFactDigests;
        const actual = isPlainObject(extracted.proofManifest?.factDigests) ? extracted.proofManifest.factDigests : {};
        const changedFactIds = [];
        const addedFactIds = [];
        const removedFactIds = [];
        for (const fid of Object.keys(expected).sort()) {
          if (!Object.hasOwn(actual, fid)) removedFactIds.push(fid);
          else if (actual[fid] !== expected[fid]) changedFactIds.push(fid);
        }
        for (const fid of Object.keys(actual).sort()) {
          if (!Object.hasOwn(expected, fid)) addedFactIds.push(fid);
        }
        if (changedFactIds.length > 0 || addedFactIds.length > 0 || removedFactIds.length > 0) {
          digestDrift = { changedFactIds, addedFactIds, removedFactIds };
        }
      }
      const hashMismatch = input.expectedContentHash !== undefined && extracted.contentHash !== input.expectedContentHash;
      if (hashMismatch || digestDrift) {
        const driftNote = digestDrift?.changedFactIds?.length
          ? ` Changed facts: ${digestDrift.changedFactIds.join(', ')}.`
          : '';
        throw fail(
          'REFINEMENT_REVIEW_STALE',
          `Candidate closure changed after review.${driftNote} Refresh review with prepare_review and re-confirm before publishing.`,
          {
            expectedContentHash: input.expectedContentHash ?? null,
            actualContentHash: extracted.contentHash,
            ...(digestDrift || {}),
          },
        );
      }
      const facts = await readClosureFacts(projectId, extracted, invokeCore);
      for (const fact of facts) {
        const id = extracted.proofManifest.proofIds?.[fact.factId];
        if (!id && !fact.proofId) continue;
        check(id === fact.proofId && selectedProofId(fact.rawMarkdown) === id
          && sha256Hex(fact.rawMarkdown) === extracted.proofManifest.factDigests[fact.factId],
        'PROOF_FACT_TAMPERED', `Inconsistent pinned proof of fact ${fact.factId}`);
      }

      if (artifactKind === 'goal_proof') {
        const isRefinementMerge = isPlainObject(input.refinementMetadata)
          && typeof input.refinementMetadata.baseArtifactId === 'string'
          && parentArtifactIds.includes(input.refinementMetadata.baseArtifactId);
        const parentRec = isRefinementMerge
          ? await readArtifactRecord(projectId, input.refinementMetadata.baseArtifactId)
          : null;
        const preflight = evaluateGoalCoveragePreflightSync({
          targetStatement,
          rootFactIds,
          closureFactIds: extracted.proofManifest.closureFactIds || [],
          facts,
          concludingFactId,
          allowAutoSelectUniqueMatch: false,
          verifierCoverageAttestation: input.verifierCoverageAttestation,
          parentRec,
          projectInfo,
        });
        resolvedConcludingFactId = preflight.concludingFactId;
        coverageEvidence = preflight.coverageEvidence;
        targetCoverageVerified = preflight.targetCoverageVerified;
      }

      // The slow Core calls run outside the mutation lock. Recheck the pinned bytes under it.
      return runWithFactLock(projectId, async () => {
        assertOpen();
        const { upstream } = await assertClosureLiveOnDisk(projectId, extracted.proofManifest, {
          revokedCode: input.revokedErrorCode,
        });
        const idx = await readIndex(projectId);

        // Verify parentArtifactIds belong to this project if supplied
        for (const pid of parentArtifactIds) {
          check(Object.hasOwn(idx.artifacts, pid),
            'PROOF_ARTIFACT_PARENT_NOT_FOUND', `Parent artifact ${pid} does not exist in project ${projectId}`);
        }

        // Determine stable artifactFamilyId
        let artifactFamilyId;
        if (artifactKind === 'goal_proof') {
          artifactFamilyId = GOAL_PROOF_FAMILY_ID;
        } else if (requestedFamilyId) {
          if (Object.hasOwn(idx.families, requestedFamilyId)) {
            check(idx.families[requestedFamilyId].artifactKind === 'independent_result',
              'PROOF_ARTIFACT_FAMILY_MISMATCH', 'Target family does not match artifactKind');
          }
          artifactFamilyId = requestedFamilyId;
        } else {
          artifactFamilyId = makeFamilyId();
        }

        const existingFamily = idx.families[artifactFamilyId] || null;

        if (input.expectedFamilyHeadId !== undefined) {
          const liveHead = existingFamily?.currentArtifactId ?? null;
          check(liveHead === input.expectedFamilyHeadId,
            'REFINEMENT_BASELINE_CONFLICT',
            `Lineage ${artifactFamilyId} head changed concurrently (expected ${input.expectedFamilyHeadId}, found ${liveHead || 'none'})`,
            { artifactFamilyId, expectedFamilyHeadId: input.expectedFamilyHeadId, currentHeadId: liveHead });
        }
        if (input.expectedCanonicalArtifactId !== undefined) {
          const liveCanon = idx.canonicalArtifactId ?? null;
          check(liveCanon === input.expectedCanonicalArtifactId,
            'REFINEMENT_BASELINE_CONFLICT',
            `Canonical pointer changed concurrently (expected ${input.expectedCanonicalArtifactId || 'none'}, found ${liveCanon || 'none'})`,
            { expectedCanonicalArtifactId: input.expectedCanonicalArtifactId, currentCanonicalArtifactId: liveCanon });
        }

        const existingCount = existingFamily ? existingFamily.artifactIds.length : 0;
        const displayVersion = requestedDisplayVersion || nextDisplayVersion(existingCount);
        const artifactId = makeArtifactId();
        const createdAt = new Date().toISOString();

        const effectiveParents = parentArtifactIds.length > 0
          ? parentArtifactIds
          : (existingFamily?.currentArtifactId ? [existingFamily.currentArtifactId] : []);

        const preserveFamilyCurrent = input.preserveFamilyCurrent === true;
        const replacementMap = Array.isArray(input.replacementMap) || isPlainObject(input.replacementMap)
          ? structuredClone(input.replacementMap)
          : {};
        const refinementMetadata = isPlainObject(input.refinementMetadata)
          ? structuredClone(input.refinementMetadata)
          : null;

        const coversOriginalGoal = artifactKind === 'goal_proof' && targetCoverageVerified === true;
        const artifact = {
          schemaVersion: PROOF_ARTIFACT_SCHEMA_VERSION,
          artifactId,
          artifactFamilyId,
          projectId,
          goalId: projectInfo.goalId ?? null,
          artifactKind,
          coversOriginalGoal,
          displayVersion,
          title: title || (artifactKind === 'goal_proof'
            ? (projectInfo.title ? `${projectInfo.title} — Canonical Proof` : 'Canonical Goal Proof')
            : targetStatement.slice(0, 80)),
          description,
          targetStatement,
          parentArtifactIds: effectiveParents,
          rootFactIds: [...extracted.rootFactIds],
          proofManifest: structuredClone(extracted.proofManifest),
          replacementMap,
          ...(refinementMetadata ? { refinementMetadata } : {}),
          facts,
          edges: Array.isArray(extracted.edges) ? extracted.edges : [],
          definitions: isPlainObject(extracted.definitions) ? extracted.definitions : {},
          externalRefs: Array.isArray(extracted.externalRefs) ? extracted.externalRefs : [],
          problemText: typeof projectInfo.problemText === 'string' ? projectInfo.problemText : null,
          validationSnapshot: {
            ...structuredClone(extracted.validationSnapshot),
            targetCoverageVerified,
            ...(resolvedConcludingFactId ? { concludingFactId: resolvedConcludingFactId } : {}),
            ...(coverageEvidence ? { coverageEvidence } : {}),
          },
          contentHash: extracted.contentHash,
          createdAt,
          createdBy,
        };

        await publish(idx, artifact, { setCanonical, preserveFamilyCurrent, guard });
        const currentValidity = structuredClone(extracted.currentValidity);
        if (!upstream.sourceAvailable) {
          Object.assign(currentValidity, {
            status: 'source_unavailable', sourceAvailable: false,
            upstreamUnavailableFactIds: upstream.upstreamUnavailableFactIds, reason: 'Upstream source unavailable',
          });
        }
        return {
          artifact: {
            ...structuredClone(artifact),
            currentValidity,
            isCanonical: idx.canonicalArtifactId === artifactId,
            isFamilyCurrent: idx.families[artifactFamilyId].currentArtifactId === artifactId,
          },
          canonicalArtifactId: idx.canonicalArtifactId,
          permissions: permissionsForProjectState(projectInfo.state, projectInfo.completionFactIds, { isSuperseded: projectInfo.isSuperseded }),
        };
      });
    });
  }

  async function restore({ projectId: rawProjectId, artifactId, actor = 'user', target = 'auto' } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const cleanActor = cleanText(actor, 128, 'PROOF_ARTIFACT_INVALID_INPUT', { singleLine: true }) || 'user';
    check(['auto', 'canonical', 'family'].includes(target),
      'PROOF_ARTIFACT_INVALID_INPUT', 'target must be "auto", "canonical", or "family"');

    return withProjectLock(projectId, async () => {
      assertOpen();
      const idx = await readIndex(projectId);
      check(Object.hasOwn(idx.artifacts, artifactId), 'PROOF_ARTIFACT_NOT_FOUND', `Artifact ${artifactId} not found`);
      const record = await readArtifactRecord(projectId, artifactId, idx.artifacts[artifactId]);
      const projectInfo = await getProjectInfo(projectId);

      // Re-verify live validity inside the project lock right before pointer flip!
      const liveValidity = await evaluateCurrentValidity(projectId, record);
      check(liveValidity.status === 'valid', 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID',
        liveValidity.reason || 'Cannot restore artifact whose dependencies are no longer valid',
        { currentValidity: liveValidity });

      const canonical = target === 'canonical' || (target === 'auto' && record.artifactKind === 'goal_proof');
      if (canonical && record.artifactKind === 'goal_proof') assertRestorableGoal(record, projectInfo);
      return runWithFactLock(projectId, async () => {
        assertOpen();
        const { prunedFactIds } = await assertClosureLiveOnDisk(projectId, record.proofManifest, {
          revokedCode: 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID', restoring: true,
        });
        const pointers = await restorePointers(idx, record, cleanActor, canonical);
        return { ...pointers, currentValidity: liveValidity, prunedDependencyFactIds: prunedFactIds };
      });
    });
  }
  return { extract, restore, preflightMergeCoverage };
}
