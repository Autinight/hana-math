import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const plain = v => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const glossary = v => plain(v) && Object.values(v).every(value => typeof value === 'string');
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const text = v => typeof v === 'string' && !v.includes('\0') && /[^\p{White_Space}\x1c-\x1f]/u.test(v);

// Python orders Unicode scalars, not UTF-16 units. Emit keys directly: stringify
// on a sorted object would still move integer-like keys ahead of other keys.
const compare = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(',')}]`;
  if (plain(value)) {
    const fields = Object.keys(value).sort(compare).map(key => `${canonicalJson(key)}:${canonicalJson(value[key])}`);
    return `{${fields.join(',')}}`;
  }
  if (value === null || typeof value === 'boolean' || (typeof value === 'string' && value.isWellFormed())) {
    return JSON.stringify(value);
  }
  // Reference metadata may include numbers. Python uses e-05 rather than 0.00001.
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Object.is(value, -0)) return '-0.0';
    if (value !== 0 && Math.abs(value) < 1e-4) return value.toExponential().replace(/e-(\d)$/, 'e-0$1');
    if (!Number.isInteger(value) || Number.isSafeInteger(value)) return String(value);
  }
  throw new TypeError('Invalid or lossy JSON value');
}

function intactClosure({ proofManifest, rootFactIds, facts, edges, externalRefs, definitions }) {
  if (!plain(proofManifest) || !Array.isArray(facts) || !facts.length || facts.length > 512
    || !Array.isArray(rootFactIds) || !rootFactIds.length || rootFactIds.length > 64
    || !isDeepStrictEqual(rootFactIds, proofManifest.rootFactIds) || !glossary(definitions)) return false;
  const { closureFactIds, factDigests, factCount, edgeCount, maxDepth } = proofManifest;
  if (factCount !== facts.length || !Array.isArray(closureFactIds) || closureFactIds.length !== factCount
    || !plain(factDigests) || Object.keys(factDigests).length !== factCount
    || new Set(Object.values(factDigests)).size !== factCount
    || !Array.isArray(edges) || edges.length !== edgeCount || !Array.isArray(externalRefs)) return false;

  const used = new Set(rootFactIds);
  if (used.size !== rootFactIds.length) return false;
  const depths = new Map(), terms = new Map(), refs = new Set(), links = new Set();
  for (const [index, fact] of facts.entries()) {
    if (!plain(fact)) return false;
    const { factId, predecessors, statement, proof, glossaryIntroduces, sha256 } = fact;
    if (typeof factId !== 'string' || !/^[a-f0-9]{16}$/.test(factId) || depths.has(factId)
      || factId !== closureFactIds[index] || !digest(sha256)
      || !Object.hasOwn(factDigests, factId) || factDigests[factId] !== sha256
      || !text(statement) || !text(proof) || !glossary(glossaryIntroduces)
      || !Array.isArray(fact.externalRefs) || !fact.externalRefs.every(plain)
      || !Array.isArray(predecessors) || new Set(predecessors).size !== predecessors.length) return false;
    let depth = 0;
    for (const pred of predecessors) {
      if (!depths.has(pred)) return false;
      depth = Math.max(depth, depths.get(pred) + 1);
      used.add(pred);
      links.add(`${pred}:${factId}`);
    }
    if (fact.depth !== depth) return false;
    depths.set(factId, depth);
    for (const [key, value] of Object.entries(glossaryIntroduces)) terms.set(key, value);
    for (const ref of fact.externalRefs) refs.add(canonicalJson(ref));
  }
  // In a DAG every node must be a root or a predecessor; otherwise there's
  // a disconnected sink, even if the fact, digest and manifest sets agree.
  if (used.size !== factCount || !rootFactIds.every(id => depths.has(id)) || Math.max(...depths.values()) !== maxDepth) return false;
  if (links.size !== edgeCount) return false;
  for (const edge of edges) {
    if (!plain(edge) || typeof edge.source !== 'string' || typeof edge.target !== 'string'
      || !links.delete(`${edge.source}:${edge.target}`)) return false;
  }
  if (terms.size !== Object.keys(definitions).length) return false;
  for (const [key, value] of terms) {
    // An empty declaration can be filled from the project glossary at extraction.
    if (!Object.hasOwn(definitions, key) || (value && definitions[key] !== value)) return false;
  }
  for (const ref of externalRefs) {
    if (!refs.delete(canonicalJson(ref))) return false;
  }
  return refs.size === 0;
}

// Mirrors proof_artifact.compute_content_hash. Pin identity and live validity
// are separate checks by the caller; no reads or Core calls belong here.
export function intactArtifact(artifact) {
  try {
    if (!plain(artifact) || artifact.schemaVersion !== 1 || !digest(artifact.contentHash)) return false;
    const { artifactKind, targetStatement, rootFactIds, facts, definitions } = artifact;
    if (!['goal_proof', 'independent_result'].includes(artifactKind) || !text(targetStatement)
      || Buffer.byteLength(targetStatement) > MAX_TARGET_STATEMENT_BYTES || !intactClosure(artifact)) return false;
    const payload = {
      schemaVersion: 1, artifactKind,
      targetStatement: targetStatement.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, ''),
      rootFactIds: [...rootFactIds].sort(),
      facts: facts.map(({ factId, predecessors, statement, proof, glossaryIntroduces, externalRefs }) => ({
        factId, predecessors, statement, proof, glossaryIntroduces, externalRefs,
      })).sort((a, b) => compare(a.factId, b.factId)),
      definitions,
    };
    return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex') === artifact.contentHash;
  } catch {
    return false;
  }
}
