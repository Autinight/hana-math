import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { FACT_ID_RE, isPlainObject, fail, check, cleanText, sha256Hex, normalizeCompletionFactIds } from './records.mjs';

const TRUSTED_VERIFIER_ATTESTATIONS = new WeakSet();

/** Mint an unforgeable in-process Verifier Goal-Coverage attestation (plain JSON from untrusted callers is rejected). */
export function mintVerifierCoverageAttestation({ verifierSessionId, goalId = null, concludingFactId, concludingFactSha256, targetStatementSha256 }) {
  check(typeof verifierSessionId === 'string' && verifierSessionId.trim().length > 0 && verifierSessionId.length <= 128,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'verifierSessionId is required');
  check(typeof concludingFactId === 'string' && FACT_ID_RE.test(concludingFactId),
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Valid concludingFactId is required');
  check(typeof concludingFactSha256 === 'string' && /^[a-f0-9]{64}$/.test(concludingFactSha256),
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Valid concludingFactSha256 is required');
  check(typeof targetStatementSha256 === 'string' && /^[a-f0-9]{64}$/.test(targetStatementSha256),
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Valid targetStatementSha256 is required');
  const attestation = Object.freeze({
    verdict: 'correct',
    verifierSessionId: verifierSessionId.trim(),
    goalId: typeof goalId === 'string' && goalId.trim() ? goalId.trim() : null,
    concludingFactId,
    concludingFactSha256,
    targetStatementSha256,
  });
  TRUSTED_VERIFIER_ATTESTATIONS.add(attestation);
  return attestation;
}

export function completionTarget(problem, factIds, factStatements) {
  const goal = normalizeStatement(problem);
  const concludingFactId = goal && factIds.find(id => normalizeStatement(factStatements[id]) === goal);
  if (concludingFactId) return { artifactKind: 'goal_proof', targetStatement: problem, concludingFactId };
  const statements = factIds.map(id => factStatements[id]).join('\n\n');
  // The full propositions always live in artifact.facts, even for an oversized collection.
  return { artifactKind: 'independent_result', targetStatement: Buffer.byteLength(statements) <= MAX_TARGET_STATEMENT_BYTES
    ? statements : factIds.join(', ') };
}

export function goalTarget(projectInfo, requestedTarget) {
  const problem = projectInfo.problemText;
  const normalized = normalizeStatement(problem);
  check(typeof problem === 'string' && normalized
    && (requestedTarget === null || normalizeStatement(requestedTarget) === normalized),
  'PROOF_TARGET_COVERAGE_UNVERIFIED', 'The target must match the full original problem');
  return cleanText(problem, MAX_TARGET_STATEMENT_BYTES, 'PROOF_TARGET_COVERAGE_UNVERIFIED', { required: true });
}

/** Deterministic normalization for exact mathematical statement identity checks (no heuristic equivalence). */
export function normalizeStatement(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。]+$/, '')
    .trim();
}

function validateVerifierCoverageAttestation(raw, { goalId, concludingFactId, concludingFactSha256, targetStatementSha256 }) {
  if (raw === undefined || raw === null) return null;
  check(TRUSTED_VERIFIER_ATTESTATIONS.has(raw), 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'Untrusted or unbranded verifierCoverageAttestation rejected');
  check(isPlainObject(raw), 'PROOF_TARGET_COVERAGE_UNVERIFIED', 'verifierCoverageAttestation must be an object');
  check(raw.verdict === 'correct', 'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation verdict must be "correct"');
  check(typeof raw.verifierSessionId === 'string' && raw.verifierSessionId.trim().length > 0 && raw.verifierSessionId.length <= 128,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation requires verifierSessionId');
  check(raw.concludingFactId === concludingFactId, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'Verifier coverage attestation concludingFactId mismatch');
  check(typeof raw.concludingFactSha256 === 'string' && raw.concludingFactSha256 === concludingFactSha256,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation concludingFactSha256 mismatch');
  check(typeof raw.targetStatementSha256 === 'string' && raw.targetStatementSha256 === targetStatementSha256,
    'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation targetStatementSha256 mismatch');
  if (goalId && raw.goalId !== undefined && raw.goalId !== null) {
    check(raw.goalId === goalId, 'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Verifier coverage attestation goalId mismatch');
  }
  return {
    verifierSessionId: raw.verifierSessionId.trim(),
    goalId: raw.goalId ?? goalId ?? null,
    concludingFactId,
    concludingFactSha256,
    targetStatementSha256,
  };
}

// Review and final extraction must agree on exactly which fact covers the goal.
export function evaluateGoalCoveragePreflightSync({
  targetStatement,
  rootFactIds,
  closureFactIds,
  facts,
  concludingFactId = null,
  allowAutoSelectUniqueMatch = false,
  verifierCoverageAttestation = null,
  parentRec = null,
  allowVerification = false,
  projectInfo = {},
}) {
  check(projectInfo.state === 'completed', 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
    `Cannot establish goal_proof while project state is "${projectInfo.state || 'unknown'}". Only completed projects can establish a goal_proof (coversOriginalGoal: true); extract an independent_result instead.`);

  const normTarget = normalizeStatement(targetStatement);
  const targetStatementSha256 = sha256Hex(Buffer.from(normTarget, 'utf8'));

  // Resolve concludingFactId strictly without fuzzy similarity:
  const exactMatches = [];
  for (const fid of rootFactIds) {
    const f = facts.find((x) => x.factId === fid);
    if (f && typeof f.statement === 'string' && normTarget.length > 0 && normalizeStatement(f.statement) === normTarget) {
      exactMatches.push(fid);
    }
  }

  let resolvedConcludingFactId = null;
  let autoSelectedConcludingFact = false;
  if (concludingFactId !== null && concludingFactId !== undefined) {
    check(typeof concludingFactId === 'string' && FACT_ID_RE.test(concludingFactId),
      'PROOF_ARTIFACT_INVALID_INPUT', 'concludingFactId must be a 16-hex factId');
    check(rootFactIds.includes(concludingFactId),
      'PROOF_TARGET_COVERAGE_INCOMPLETE',
      'concludingFactId must be one of rootFactIds',
      { candidates: [...rootFactIds], exactMatches });
    resolvedConcludingFactId = concludingFactId;
  } else if (rootFactIds.length === 1) {
    resolvedConcludingFactId = rootFactIds[0];
    autoSelectedConcludingFact = true;
  } else if (allowAutoSelectUniqueMatch && exactMatches.length === 1) {
    resolvedConcludingFactId = exactMatches[0];
    autoSelectedConcludingFact = true;
  } else {
    throw fail(
      'PROOF_TARGET_COVERAGE_INCOMPLETE',
      exactMatches.length > 1
        ? `Multiple candidate roots [${exactMatches.join(', ')}] strictly match targetStatement; pass concludingFactId explicitly.`
        : 'Multiple rootFactIds for goal_proof require an explicit Verifier-verified concludingFactId directly establishing targetStatement (no unique strict match found).',
      {
        candidates: [...rootFactIds],
        exactMatches,
        reason: exactMatches.length > 1 ? 'ambiguous_concluding_fact' : 'concluding_fact_required',
      },
    );
  }

  const concludingFact = facts.find((f) => f.factId === resolvedConcludingFactId);
  check(concludingFact && typeof concludingFact.statement === 'string' && typeof concludingFact.sha256 === 'string',
    'PROOF_TARGET_COVERAGE_UNVERIFIED',
    `Concluding fact ${resolvedConcludingFactId} missing from verified closure`);
  const normConcluding = normalizeStatement(concludingFact.statement);
  const statementExactMatch = normTarget.length > 0 && normTarget === normConcluding;
  const authoritativeCompletionIds = normalizeCompletionFactIds(projectInfo.completionFactIds);
  const inGoalCompletion = authoritativeCompletionIds.includes(resolvedConcludingFactId);

  if (parentRec) {
    const parentNormTarget = normalizeStatement(parentRec.targetStatement || '');
    check(parentRec.artifactKind === 'goal_proof' && parentRec.coversOriginalGoal === true
      && parentNormTarget.length > 0 && parentNormTarget === normTarget,
    'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'Refinement merge cannot alter original Goal statement or promote a non-goal_proof parent (or one with unknown coverage) to goal_proof.');
  }
  const binding = {
    goalId: projectInfo.goalId ?? null,
    concludingFactId: resolvedConcludingFactId,
    concludingFactSha256: concludingFact.sha256,
    targetStatementSha256,
  };
  const validatedAttestation = validateVerifierCoverageAttestation(verifierCoverageAttestation, binding);

  if (validatedAttestation) {
    if (parentRec) check(verifierCoverageAttestation.goalId === binding.goalId, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'The Goal changed after coverage verification. Refresh the baseline and resubmit the candidate.');
    return {
      concludingFactId: resolvedConcludingFactId,
      autoSelectedConcludingFact,
      targetCoverageVerified: true,
      coverageEvidence: {
        basis: 'verifier_coverage_attestation',
        goalId: validatedAttestation.goalId,
        concludingFactId: resolvedConcludingFactId,
        concludingFactSha256: concludingFact.sha256,
        targetStatementSha256,
        statementExactMatch,
        verifierSessionId: validatedAttestation.verifierSessionId,
      },
    };
  }

  if (parentRec) {
    if (!statementExactMatch && allowVerification === true) {
      check(normConcluding.length && /^[a-f0-9]{64}$/.test(concludingFact.sha256)
        && closureFactIds?.includes(resolvedConcludingFactId), 'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'Select a verified concluding fact with a complete statement and digest in the candidate closure.');
      return { concludingFactId: resolvedConcludingFactId, autoSelectedConcludingFact,
        targetCoverageVerified: false, coverageEvidence: null, needsVerification: binding };
    }
    check(statementExactMatch, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'Refined concluding fact statement does not match original Goal targetStatement and has no Verifier coverage attestation.',
      { candidates: [...rootFactIds], exactMatches, concludingFactId: resolvedConcludingFactId });
    return {
      concludingFactId: resolvedConcludingFactId,
      autoSelectedConcludingFact,
      targetCoverageVerified: true,
      coverageEvidence: {
        basis: 'refined_goal_proof_exact_statement',
        goalId: projectInfo.goalId ?? parentRec.goalId ?? null,
        baseArtifactId: parentRec.artifactId,
        concludingFactId: resolvedConcludingFactId,
        concludingFactSha256: concludingFact.sha256,
        targetStatementSha256,
        statementExactMatch: true,
      },
    };
  }

  check(inGoalCompletion, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    `Fact ${resolvedConcludingFactId} is not in authoritative Goal completion facts (${authoritativeCompletionIds.length ? authoritativeCompletionIds.join(', ') : 'none recorded'}) and has no Verifier coverage attestation. Extract an independent_result or bind Goal completion evidence.`);
  const closureSet = new Set(closureFactIds || []);
  const missingCompletionIds = authoritativeCompletionIds.filter((id) => !closureSet.has(id));
  check(missingCompletionIds.length === 0, 'PROOF_TARGET_COVERAGE_INCOMPLETE',
    `Closure does not cover all authoritative Goal completion facts (missing: ${missingCompletionIds.join(', ')}). Include all completion facts or extract as independent_result.`);
  check(statementExactMatch, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'The verified statement of concludingFactId does not match targetStatement, and no Verifier coverage attestation links them. Phase 1 refuses unverified goal_proof coverage; extract an independent_result instead.');
  return {
    concludingFactId: resolvedConcludingFactId,
    autoSelectedConcludingFact,
    targetCoverageVerified: true,
    coverageEvidence: {
      basis: 'goal_completion_exact_statement',
      goalId: projectInfo.goalId ?? null,
      concludingFactId: resolvedConcludingFactId,
      concludingFactSha256: concludingFact.sha256,
      targetStatementSha256,
      statementExactMatch: true,
      completionAt: projectInfo.completionAt ?? null,
      completionFactIds: authoritativeCompletionIds,
    },
  };
}

export function assertRestorableGoal(record, projectInfo) {
  check(projectInfo.state === 'completed', 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
    'Cannot restore canonical goal_proof when project is not completed');
  check(record.validationSnapshot?.targetCoverageVerified === true, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'Cannot restore goal_proof without verified target coverage');

  const ev = record.validationSnapshot?.coverageEvidence;
  check(isPlainObject(ev) && typeof ev.concludingFactId === 'string'
    && typeof ev.concludingFactSha256 === 'string' && typeof ev.targetStatementSha256 === 'string',
  'PROOF_TARGET_COVERAGE_UNVERIFIED',
  'Historical goal_proof lacks traceable coverageEvidence and cannot be restored as Canonical Proof');
  check(record.rootFactIds.includes(ev.concludingFactId)
    && record.proofManifest?.factDigests?.[ev.concludingFactId] === ev.concludingFactSha256,
  'PROOF_TARGET_COVERAGE_UNVERIFIED',
  'goal_proof coverageEvidence concludingFactSha256 no longer matches manifest digest');
  const expectedTargetSha = sha256Hex(normalizeStatement(goalTarget(projectInfo, record.targetStatement)));
  check(ev.targetStatementSha256 === expectedTargetSha, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
    'goal_proof coverageEvidence targetStatementSha256 mismatch');
  if (projectInfo.goalId && ev.goalId) {
    check(projectInfo.goalId === ev.goalId, 'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'goal_proof coverageEvidence goalId does not match current project Goal');
  }
  if (ev.basis === 'goal_completion_exact_statement' || ev.basis === 'refined_goal_proof_exact_statement') {
    const conclusion = record.facts.find(fact => fact.factId === ev.concludingFactId);
    check(conclusion && normalizeStatement(conclusion.statement) === normalizeStatement(record.targetStatement),
      'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Concluding fact statement no longer matches the goal');
    if (ev.basis === 'goal_completion_exact_statement') {
      check(normalizeCompletionFactIds(projectInfo.completionFactIds).includes(ev.concludingFactId),
        'PROOF_TARGET_COVERAGE_UNVERIFIED', 'Concluding fact is no longer in the Goal completion facts');
    }
  } else {
    check(ev.basis === 'verifier_coverage_attestation' && typeof ev.verifierSessionId === 'string' && ev.verifierSessionId.length > 0,
      'PROOF_TARGET_COVERAGE_UNVERIFIED',
      'Unrecognized goal_proof coverageEvidence basis');
  }
}
