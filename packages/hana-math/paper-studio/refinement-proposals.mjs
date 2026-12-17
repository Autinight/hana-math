// Paper Studio -> Proof Refinement Proposal schema & validation (Phase 4B).
// Enforces the mathematical boundary:
//   - Pure English prose, notation cleanup, section reordering, or expanding omitted steps
//     MUST be handled directly by Paper Editor (rejected with PAPER_PROPOSAL_NOT_SUBSTANTIVE).
//   - Substantive mathematical changes (new argument, removing/bypassing a lemma, altering
//     hypotheses, replacing an external theorem, or rebuilding a major proof block) create a
//     formal Refinement Proposal requiring explicit user authorization to spawn a source-project
//     Refinement Branch + Task.
import { randomBytes } from 'node:crypto';
import { contextId } from '../context-service.mjs';

export const PROPOSAL_ID_RE = /^prop-[a-f0-9]{12}$/;
export const SUBSTANTIVE_PROPOSAL_CATEGORIES = Object.freeze([
  'substantive_math',
  'eliminate_lemma',
  'change_assumption',
  'replace_external_theorem',
  'structural_rebuild',
]);
export const NON_SUBSTANTIVE_EDITORIAL_CATEGORIES = Object.freeze([
  'prose_only',
  'notation_only',
  'section_reorder',
  'expand_steps',
  'citation_only',
]);
export const PROPOSAL_STATUSES = Object.freeze([
  'pending_authorization',
  'authorized',
  'rejected',
  'completed',
]);
export const PROPOSAL_TASK_TYPES = Object.freeze(['replace', 'bypass', 'consolidate', 'rebuild']);

const FACT_ID_RE = /^[a-f0-9]{16}$/;
const ARTIFACT_ID_RE = /^pa-[a-f0-9]{12}$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

function cleanText(value, maxBytes, { required = false, preserve = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw fail('PAPER_PROPOSAL_INVALID', 'Required text field is missing');
    return '';
  }
  check(typeof value === 'string' && !value.includes('\0'), 'PAPER_PROPOSAL_INVALID', 'Text must be a valid string');
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw fail('PAPER_PROPOSAL_INVALID', 'Required text field cannot be blank');
    return '';
  }
  const text = preserve ? value : trimmed;
  check(Buffer.byteLength(text, 'utf8') <= maxBytes, 'PAPER_PROPOSAL_INVALID', `Text exceeds ${maxBytes} bytes`);
  return text;
}

function cleanFactIdList(raw, fieldName, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) throw fail('PAPER_PROPOSAL_INVALID', `${fieldName} is required`);
    return [];
  }
  check(Array.isArray(raw) && raw.length <= 64, 'PAPER_PROPOSAL_INVALID', `${fieldName} must be an array of <= 64 factIds`);
  const out = [];
  const seen = new Set();
  for (const fid of raw) {
    check(typeof fid === 'string' && FACT_ID_RE.test(fid), 'PAPER_PROPOSAL_INVALID', `Invalid factId in ${fieldName}: ${String(fid)}`);
    if (!seen.has(fid)) {
      seen.add(fid);
      out.push(fid);
    }
  }
  if (required) check(out.length > 0, 'PAPER_PROPOSAL_INVALID', `${fieldName} must contain at least 1 factId`);
  return out;
}

export function validateProposalId(proposalId) {
  check(typeof proposalId === 'string' && PROPOSAL_ID_RE.test(proposalId),
    'PAPER_PROPOSAL_INVALID_ID', 'proposalId must match /^prop-[a-f0-9]{12}$/');
  return proposalId;
}

export function createRefinementProposalRecord(raw, { paperMeta, activeVersion, createdBy = 'paper-editor' } = {}) {
  check(isPlainObject(raw), 'PAPER_PROPOSAL_INVALID', 'Proposal payload must be an object');
  check(isPlainObject(paperMeta) && Array.isArray(paperMeta.sources) && paperMeta.sources.length > 0,
    'PAPER_PROPOSAL_INVALID', 'Valid paperMeta with mounted sources is required');

  // Enforce editorial vs substantive-math boundary!
  const rawCategory = raw.changeCategory || 'substantive_math';
  check(typeof rawCategory === 'string', 'PAPER_PROPOSAL_INVALID', 'changeCategory must be a string');
  if (NON_SUBSTANTIVE_EDITORIAL_CATEGORIES.includes(rawCategory)) {
    throw fail(
      'PAPER_PROPOSAL_NOT_SUBSTANTIVE',
      `Change category "${rawCategory}" is purely editorial and must be handled directly by Paper Editor instead of opening a Proof Refinement Proposal.`,
      { changeCategory: rawCategory },
    );
  }
  check(SUBSTANTIVE_PROPOSAL_CATEGORIES.includes(rawCategory),
    'PAPER_PROPOSAL_INVALID',
    `changeCategory must be one of ${SUBSTANTIVE_PROPOSAL_CATEGORIES.join(', ')}`);

  // Resolve sourceProjectId & sourceArtifactId against mounted sources on this paper
  if (raw.sourceProjectId !== undefined && raw.sourceProjectId !== null) {
    check(typeof raw.sourceProjectId === 'string' && raw.sourceProjectId.trim().length > 0,
      'PAPER_PROPOSAL_INVALID', 'sourceProjectId must be a non-empty string');
  }
  const requestedProjectId = raw.sourceProjectId ? contextId(raw.sourceProjectId) : null;
  const requestedArtifactId = raw.sourceArtifactId ?? null;
  if (requestedArtifactId !== null) {
    check(typeof requestedArtifactId === 'string' && ARTIFACT_ID_RE.test(requestedArtifactId),
      'PAPER_PROPOSAL_INVALID', `Invalid sourceArtifactId: ${String(requestedArtifactId)}`);
  }

  let matchedSource = null;
  if (requestedArtifactId) {
    matchedSource = paperMeta.sources.find((s) => s.artifactId === requestedArtifactId
      && (!requestedProjectId || s.projectId === requestedProjectId)) || null;
  } else if (requestedProjectId) {
    matchedSource = paperMeta.sources.find((s) => s.projectId === requestedProjectId) || null;
  } else if (paperMeta.sources.length === 1) {
    matchedSource = paperMeta.sources[0];
  }
  check(matchedSource, 'PAPER_PROPOSAL_SOURCE_MISMATCH',
    'Proposal sourceProjectId/sourceArtifactId must match a mounted source on this paper');

  const targetFactIds = cleanFactIdList(raw.targetFactIds, 'targetFactIds', { required: true });
  const motivation = cleanText(raw.motivation, 8192, { required: true });
  const candidateArgument = cleanText(raw.candidateArgument, 32768, { required: true, preserve: true });

  const affectedSections = [];
  if (raw.affectedSections !== undefined && raw.affectedSections !== null) {
    check(Array.isArray(raw.affectedSections) && raw.affectedSections.length <= 32,
      'PAPER_PROPOSAL_INVALID', 'affectedSections must be an array of <= 32 strings');
    for (const sec of raw.affectedSections) {
      const cleaned = cleanText(sec, 256, { required: true });
      if (!affectedSections.includes(cleaned)) affectedSections.push(cleaned);
    }
  }

  if (raw.suggestedScope !== undefined && raw.suggestedScope !== null) {
    check(isPlainObject(raw.suggestedScope), 'PAPER_PROPOSAL_INVALID', 'suggestedScope must be an object');
  }
  const rawScope = isPlainObject(raw.suggestedScope) ? raw.suggestedScope : {};
  const taskType = rawScope.taskType ?? 'replace';
  check(typeof taskType === 'string' && PROPOSAL_TASK_TYPES.includes(taskType),
    'PAPER_PROPOSAL_INVALID', `suggestedScope.taskType must be one of ${PROPOSAL_TASK_TYPES.join(', ')}`);
  const forbidFactIds = cleanFactIdList(rawScope.forbidFactIds, 'suggestedScope.forbidFactIds');
  const preserveFactIds = cleanFactIdList(rawScope.preserveFactIds, 'suggestedScope.preserveFactIds');
  if (rawScope.preferredMethods !== undefined && rawScope.preferredMethods !== null) {
    check(Array.isArray(rawScope.preferredMethods) && rawScope.preferredMethods.length <= 16,
      'PAPER_PROPOSAL_INVALID', 'suggestedScope.preferredMethods must be an array of <= 16 strings');
  }
  if (rawScope.excludedMethods !== undefined && rawScope.excludedMethods !== null) {
    check(Array.isArray(rawScope.excludedMethods) && rawScope.excludedMethods.length <= 16,
      'PAPER_PROPOSAL_INVALID', 'suggestedScope.excludedMethods must be an array of <= 16 strings');
  }
  const preferredMethods = Array.isArray(rawScope.preferredMethods)
    ? rawScope.preferredMethods.map((m) => cleanText(m, 128, { required: true }))
    : [];
  const excludedMethods = Array.isArray(rawScope.excludedMethods)
    ? rawScope.excludedMethods.map((m) => cleanText(m, 128, { required: true }))
    : [];
  const scopeObjective = cleanText(rawScope.objective, 4096) || motivation.slice(0, 1024);

  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    proposalId: `prop-${randomBytes(6).toString('hex')}`,
    sourcePaperId: paperMeta.paperId,
    sourcePaperVersion: activeVersion || paperMeta.latestVersion || paperMeta.currentVersion || 'v1',
    sourceProjectId: matchedSource.projectId,
    sourceArtifactId: matchedSource.artifactId || null,
    sourceArtifactContentHash: matchedSource.artifactContentHash || null,
    changeCategory: rawCategory,
    targetFactIds,
    motivation,
    candidateArgument,
    affectedSections,
    suggestedScope: {
      taskType,
      targetFactIds,
      forbidFactIds,
      preserveFactIds,
      preferredMethods,
      excludedMethods,
      objective: scopeObjective,
    },
    status: 'pending_authorization',
    refinementLink: null,
    rejectionReason: null,
    createdBy,
    createdAt: now,
    updatedAt: now,
  };
}
