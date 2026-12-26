import { types } from 'node:util';

export const BODY_LIMIT = 65536;
export const CLAIM_LIMIT = 8;
export const PROOF_LIMIT = 4;
export const PROJECT_ID = /^project-[a-z0-9][a-z0-9-]{0,59}$/;
export const FACT_ID = /^[0-9a-f]{16}$/;
export const ARTIFACT_ID = /^pa-[a-f0-9]{12}$/;
export const CONTENT_HASH = /^[0-9a-f]{64}$/;

export const matches = (v, pattern) => typeof v === 'string' && pattern.test(v);
export const digest = v => matches(v, CONTENT_HASH);
export const factId = v => matches(v, FACT_ID);
export const validStatement = (value, body) => typeof value === 'string' && value.length <= BODY_LIMIT
  && value.trim().length > 0 && body.includes(value);

// Check descriptors before reading values. A JSON round trip would hide extra fields and sparse entries.
function dataProperty(value, key) {
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d?.enumerable && Object.hasOwn(d, 'value') && d.value !== undefined;
}

export function dataKeys(value) {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  const names = Reflect.ownKeys(value);
  return names.every(k => typeof k === 'string' && dataProperty(value, k)) ? names : null;
}

export function dataList(value, max = Infinity) {
  if (types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) if (!dataProperty(value, i)) return false;
  return true;
}

// Detail reads carry additional evidence. Only the stored pin may enter a new claim or backup.
export function validPin(ref) {
  return matches(ref.projectId, PROJECT_ID) && factId(ref.factId)
    && ((ref.artifactId === undefined && ref.contentHash === undefined)
      || (matches(ref.artifactId, ARTIFACT_ID) && digest(ref.contentHash)));
}

function parseProof(ref, check) {
  const keys = dataKeys(ref);
  check(keys && keys.includes('projectId') && keys.includes('factId')
    && (keys.length === 2 || (keys.length === 4 && keys.includes('artifactId') && keys.includes('contentHash')))
    && validPin(ref), 'proof');
  const { projectId, factId, artifactId, contentHash } = ref;
  return keys.length === 2 ? { projectId, factId } : { projectId, artifactId, contentHash, factId };
}

export function parseClaims(claims, body, check) {
  check(dataList(claims, CLAIM_LIMIT), 'claims');
  const seen = new Set();
  return claims.map(claim => {
    const keys = dataKeys(claim);
    check(keys?.length === 2 && keys.includes('statement') && keys.includes('proofs'), 'claim');
    const { statement, proofs } = claim;
    check(validStatement(statement, body) && !seen.has(statement), 'statement');
    seen.add(statement);
    check(dataList(proofs, PROOF_LIMIT), 'proofs');
    return { statement, proofs: proofs.map(ref => parseProof(ref, check)) };
  });
}
