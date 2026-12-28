import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { check, cleanText } from './records.mjs';

// A review may be published only with the ticket returned by its own Verifier.
// The Goal journal is the durable source for re-extracting a completed proof.
const tickets = new WeakSet();
const UNVERIFIED = 'PROOF_TARGET_COVERAGE_UNVERIFIED';

export function goalTarget(projectInfo, requestedTarget) {
  const problem = cleanText(projectInfo.problemText, MAX_TARGET_STATEMENT_BYTES, UNVERIFIED, { required: true });
  check(requestedTarget == null || requestedTarget.trim() === problem, UNVERIFIED, 'The original problem cannot be changed.');
  return problem;
}

export async function verifyCoverage(verifyGoalCoverage, { projectId, goalId, candidateExtracted, ...options }) {
  const { contentHash } = candidateExtracted;
  check(typeof verifyGoalCoverage === 'function' && /^[a-f0-9]{64}$/.test(contentHash), UNVERIFIED,
    'A verified closure and an independent Goal coverage check are required.');
  const result = await verifyGoalCoverage({ projectId, candidateExtracted, ...options });
  check(result?.verdict === 'correct' && typeof result.summary === 'string' && result.summary.trim()
    && typeof result.verifierSessionId === 'string' && result.verifierSessionId.trim(), UNVERIFIED,
  'The Verifier did not establish coverage of the original problem.');
  // Core's contentHash includes the original target, every root, the complete proof and definitions.
  const attestation = Object.freeze({ basis: 'verifier_coverage_attestation', goalId, contentHash,
    verifierSessionId: result.verifierSessionId });
  tickets.add(attestation);
  return { attestation, summary: result.summary };
}

function checkEvidence(evidence, goalId, contentHash) {
  check(evidence?.basis === 'verifier_coverage_attestation' && evidence.verifierSessionId
    && evidence.goalId === goalId && evidence.contentHash === contentHash, UNVERIFIED,
  'No independent coverage verdict applies to this Goal and proof version.');
  return evidence;
}

export function goalProofEvidence(projectInfo, extracted, parent, ticket) {
  if (parent) {
    check(parent.artifactKind === 'goal_proof' && parent.coversOriginalGoal === true
      && parent.targetStatement === extracted.targetStatement && tickets.has(ticket), UNVERIFIED,
    'A refined Goal proof needs its own independent coverage verdict.');
    return checkEvidence(ticket, projectInfo.goalId, extracted.contentHash);
  }
  const ids = projectInfo.completionFactIds;
  check(ids?.length === extracted.rootFactIds.length && ids.every(id => extracted.rootFactIds.includes(id)),
    'PROOF_TARGET_COVERAGE_INCOMPLETE', 'Use the complete set of roots verified at Goal completion.');
  return checkEvidence(projectInfo.completionCoverage, projectInfo.goalId, extracted.contentHash);
}

export function assertRestorableGoal(record, projectInfo) {
  check(projectInfo.state === 'completed', 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT',
    'Cannot restore a Goal proof while the Goal is not completed.');
  goalTarget(projectInfo, record.targetStatement);
  const snapshot = record.validationSnapshot;
  check(snapshot?.targetCoverageVerified === true, UNVERIFIED, 'Cannot restore a proof without verified coverage.');
  checkEvidence(snapshot.coverageEvidence, projectInfo.goalId, record.contentHash);
}
