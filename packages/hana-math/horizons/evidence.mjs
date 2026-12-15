const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const factIdPattern = /^[a-f0-9]{16}$/;
const failures = {
  PROOF_FACT_REVOKED: 'revoked', PROOF_FACT_MISSING: 'missing', PROOF_FACT_TAMPERED: 'tampered',
  PROOF_FACT_INVALID: 'malformed', PROOF_DEPENDENCY_CYCLE: 'cycle', PROOF_SEED_INVALIDATED: 'seed_invalidated',
  PROOF_CLOSURE_TOO_LARGE: 'too_large', PROOF_ARTIFACT_INTEGRITY: 'tampered',
};
const causes = {
  revokedFactIds: 'revoked', missingFactIds: 'missing', tamperedFactIds: 'tampered', invalidatedSeedFactIds: 'seed_invalidated',
  upstreamRevokedFactIds: 'upstream_revoked', upstreamInvalidatedFactIds: 'upstream_invalidated',
  upstreamTamperedFactIds: 'upstream_tampered', upstreamUnavailableFactIds: 'upstream_unavailable',
};

export function evidencePolicy(actor) {
  return { requireProvenance: true, allowedProjectIds: actor.role === 'user' ? null : actor.projectIds ?? [] };
}

function balanced(text) {
  let depth = 0;
  for (const c of text) {
    if (c === '(') depth++;
    if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

// Only explicit, balanced (P) ∧ (Q) is decomposable. A substring, paraphrase
// or the title of an independent result is not a proved special case.
function conjuncts(statement) {
  if (!statement.startsWith('(') || !statement.endsWith(')')) return [];
  const parts = statement.slice(1, -1).split(') ∧ (');
  return parts.length >= 2 && parts.every(part => part.trim() && balanced(part)) ? parts : [];
}

function assess(source, proof, statement, parts) {
  if (!source) return 'source_unavailable';
  const { projectId, artifactId, contentHash, factId } = proof;
  const pinned = artifactId !== undefined;
  if (!projectId || source.projectId !== projectId || (pinned
    ? !artifactId || source.artifactId !== artifactId || !sha256(contentHash) || source.contentHash !== contentHash
    : source.factId !== factId || contentHash !== undefined)) return 'mismatch';
  const { currentValidity, proofManifest } = source;
  const facts = pinned ? source.facts : [source];
  if (typeof factId !== 'string' || !factIdPattern.test(factId) || !Array.isArray(proofManifest?.closureFactIds)
    || !proofManifest.closureFactIds.includes(factId) || !Array.isArray(facts)) return 'not_covered';
  const matching = facts.filter(f => f?.factId === factId);
  if (matching.length !== 1) return 'not_covered';
  const fact = matching[0], digests = proofManifest.factDigests;
  if (!digests || !Object.hasOwn(digests, factId) || !sha256(digests[factId]) || fact.sha256 !== digests[factId]) return 'mismatch';
  if (fact.statement !== statement) {
    if (fact.statement === `¬(${statement})` && balanced(statement)) proof.refutation = true;
    else if (parts.includes(fact.statement)) proof.scope = fact.statement;
    else return 'not_covered';
  }
  if (pinned) {
    for (const key of ['isCanonical', 'coversOriginalGoal']) if (typeof source[key] === 'boolean') proof[key] = source[key];
  } else {
    proof.pruned = source.pruned;
    proof.sha256 = fact.sha256;
  }
  for (const [key, cause] of Object.entries(causes)) {
    if (currentValidity?.[key]?.length) { proof.cause = cause; break; }
  }
  if (currentValidity?.status === 'invalid') return 'invalid';
  if (currentValidity?.status !== 'valid' || currentValidity.sourceAvailable === false || proof.cause) return 'source_unavailable';
  return 'valid';
}

function verdict(proofs, parts) {
  const live = proofs.filter(p => p.validity === 'valid');
  const scopes = new Set(live.map(p => p.scope).filter(Boolean));
  const full = live.some(p => !p.scope && !p.refutation) || (parts.length && parts.every(part => scopes.has(part)));
  if (live.some(p => p.refutation)) return full ? 'needs_review' : 'refuted';
  if (full) return 'verified';
  if (scopes.size) return 'partially_verified';
  return proofs.some(p => p.validity !== 'not_covered') ? 'needs_review' : 'unverified';
}

// Deduplicate reads within this lookup only. The next detail, export or
// handoff must observe source changes even if a notification was missed.
export async function checkEvidence(proofArtifacts, entry, actor, observe) {
  if (!entry.claims?.length) return entry;
  const groups = new Map();
  const policy = actor && evidencePolicy(actor);
  const claims = entry.claims.map(({ statement, proofs = [] }, index) => {
    const parts = conjuncts(statement);
    return { statement, parts, proofs: proofs.map(ref => {
      const proof = { ...ref, validity: 'source_unavailable' };
      if (policy?.allowedProjectIds && !policy.allowedProjectIds.includes(ref.projectId)) return proof;
      const key = JSON.stringify([ref.projectId, ref.artifactId ?? ref.factId]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ index, statement, parts, proof });
      return proof;
    }) };
  });
  for (const group of groups.values()) {
    const { projectId, artifactId, factId } = group[0].proof;
    let source;
    try {
      source = artifactId === undefined ? await proofArtifacts.factEvidence({ projectId, factId }, policy)
        : (await proofArtifacts.get({ projectId, artifactId, refreshValidity: true }, policy))?.artifact;
    } catch (error) {
      if (Object.hasOwn(failures, error?.code)) {
        for (const { proof } of group) {
          proof.cause = failures[error.code];
          if (proof.cause !== 'too_large') proof.validity = 'invalid';
        }
      }
      continue;
    }
    for (const { index, statement, proof, parts } of group) {
      proof.validity = assess(source, proof, statement, parts);
      if (proof.validity === 'valid') observe?.(index, proof, source.proofManifest.closureFactIds);
    }
  }
  for (const claim of claims) {
    claim.status = verdict(claim.proofs, claim.parts);
    delete claim.parts;
  }
  return { ...entry, claims };
}
