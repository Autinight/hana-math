import { createHash } from 'node:crypto';
import { factSections } from '../fact-sections.mjs';

export const PROOF_ARTIFACT_SCHEMA_VERSION = 1;
export const PROOF_ARTIFACT_KINDS = Object.freeze(['goal_proof', 'independent_result']);
export const GOAL_PROOF_FAMILY_ID = 'goal-proof';
export const ARTIFACT_ID_RE = /^pa-[a-f0-9]{12}$/;
export const FAMILY_ID_RE = /^(?:goal-proof|fam-[a-f0-9]{12})$/;
export const FACT_ID_RE = /^[a-f0-9]{16}$/;

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

export function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details && typeof details === 'object') err.details = details;
  return err;
}

export function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

export function cleanText(value, maxBytes, code, { required = false, singleLine = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw fail(code, 'Required text field is missing');
    return null;
  }
  check(typeof value === 'string' && !value.includes('\0'), code, 'Text must be a string without NUL bytes');
  if (singleLine) check(!/[\x00-\x1f\x7f]/.test(value), code, 'Text must be single-line');
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw fail(code, 'Required text field cannot be blank');
    return null;
  }
  check(Buffer.byteLength(trimmed, 'utf8') <= maxBytes, code, `Text exceeds ${maxBytes} bytes`);
  return trimmed;
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function readClosureFacts(projectId, extracted, invokeCore) {
  if (!extracted.bodiesOmitted) return extracted.facts;
  const facts = [];
  for (const item of extracted.facts) {
    const { factId } = item;
    const { markdown } = await invokeCore(projectId, 'fact_get', {
      fact_id: factId, ...(item.proofId ? { proof_id: item.proofId } : {}),
    });
    check(typeof markdown === 'string' && sha256Hex(markdown) === extracted.proofManifest.factDigests[factId],
      'PROOF_FACT_TAMPERED', `Fact ${factId} changed since closure extraction`);
    facts.push({ ...item, ...factSections(markdown, factId), ...(item.proofId ? { rawMarkdown: markdown } : {}) });
  }
  return facts;
}

export function normalizeCompletionFactIds(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    if (typeof id === 'string' && FACT_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function permissionsForProjectState({ state: projectState, completionFactIds, completionCoverage, isSuperseded }) {
  const completed = projectState === 'completed';
  const activeGoal = projectState === 'active';
  const superseded = isSuperseded === true;
  const normalizedIds = normalizeCompletionFactIds(completionFactIds);
  return Object.freeze({
    projectState: projectState || 'unknown',
    isCompleted: completed,
    isActiveGoal: activeGoal,
    isSuperseded: superseded,
    canExtractIndependent: true,
    canExtractGoalProof: completed && Boolean(completionCoverage) && normalizedIds.length > 0,
    canPromoteCanonical: true,
    canRefine: !activeGoal && !superseded,
    canRefineIndependent: !activeGoal && !superseded,
    canRefineGoalProof: !activeGoal && !superseded,
    completionFactIds: Object.freeze(normalizedIds),
  });
}
