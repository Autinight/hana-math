import { factSections } from './fact-sections.mjs';
import templates from './messages.generated.mjs';
import { substitute } from './messages.mjs';

export const MAX_SUBPROJECT_DEPTH = 1;
export const MAX_ACTIVE_SUBPROJECTS = 3;
export const SUBPROJECT_HISTORY_THRESHOLD = 24;
export const DEFAULT_SUBPROJECT_WORKERS = 2;
export const MAX_SUBPROJECT_WORKERS = 4;
export const DEFAULT_SUBPROJECT_MAX_ROUNDS = 8;
export const MAX_SUBPROJECT_MAX_ROUNDS = 32;
export const DEFAULT_SUBPROJECT_MAX_CONTINUES = 12;
export const MAX_SUBPROJECT_MAX_CONTINUES = 64;
export const MAX_SUBPROJECT_ADD_CONTINUES = 24;
export const MAX_SUBPROJECT_BRIEF_BYTES = 16384;
export const MAX_SUBPROJECT_MESSAGE_BYTES = 16384;

export const SUBPROJECT_CORE_OPS = Object.freeze([
  'subgoal_delegate',
  'subgoal_undelegate',
  'subproject_prepare_seeds',
  'subproject_mount_seeds',
  'subproject_export_bundle',
  'subproject_import_bundle',
  'subproject_provenance',
]);

export function truncateUtf8(text, maxBytes = 300) {
  if (typeof text !== 'string') return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  for (const ch of text) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes - 1) break;
    out += ch;
  }
  return `${out}…`;
}

export function extractSeedPreview(markdown) {
  if (typeof markdown !== 'string') return '';
  try { return truncateUtf8(factSections(markdown).statement.replace(/\s+/g, ' '), 220); }
  catch { return ''; }
}

export function buildSubprojectProblem({ parentProjectId, subgoal, brief = '', seeds = [], priorMemory = [] }) {
  const [title, parent, objective, scope, seedList, notes] = templates.S2[0].split('\n\n');
  const render = (block, data) => substitute(block, data, 'S2');
  function section(block, entries) {
    if (!entries.length) return null;
    const [heading, row] = block.split('\n');
    return [heading, ...entries.map(entry => render(row, entry))].join('\n');
  }
  return [
    render(title, { subgoalTitle: subgoal.title }),
    render(parent, { parentProjectId, subgoalId: subgoal.subgoalId }),
    subgoal.description?.trim() && render(objective, { subgoalObjective: subgoal.description }),
    brief.trim() && render(scope, { brief }),
    section(seedList, seeds.map(seed => ({ factId: seed.factId,
      seedPreview: extractSeedPreview(seed.markdown) || '(statement unavailable)' }))),
    section(notes, priorMemory.map(entry => ({ kind: entry.kind,
      notePreview: truncateUtf8(entry.claim_preview || entry.claimPreview || entry.claim, 260) })).filter(n => n.notePreview)),
  ].filter(Boolean).join('\n\n') + '\n';
}

export function buildSubprojectKickoff({
  childProjectId,
  parentProjectId,
  subgoal,
  seedFactIds = [],
  workers,
  maxRounds,
  maxAutomaticContinues,
  goalInfo,
  baseKickoff,
}) {
  const shortTitle = truncateUtf8(subgoal.title || subgoal.subgoalId, 80);
  const header = [
    `[Sub] ${shortTitle}`,
    `You are the bound main of subproject ${childProjectId}, delegated from parent project ${parentProjectId} (subgoal ${subgoal.subgoalId}).`,
    `Subproject guardrails: depth=1 (delegating grandchild subprojects is forbidden), workers=${workers}, maxRounds=${maxRounds} per worker run, continuationBudget=${maxAutomaticContinues}.`,
    seedFactIds.length
      ? `Read-only mounted parent seed facts (${seedFactIds.length}): ${seedFactIds.join(', ')}. You and your workers may read and cite them as predecessors, but cannot revoke them.`
      : 'No parent seed facts were mounted; inherited parent glossary (if any) is already loaded.',
    'Objective: focus strictly on this subgoal boundary, build any needed auxiliary facts inside this isolated FactGraph, and produce 1-2 clean, verifier-accepted interface facts ready for encapsulated merge back to the parent project. If the proposition is false or unviable, record a crisp conclusion/counterexample and stop cleanly.',
  ];
  if (goalInfo) {
    header.push(
      `Active subproject Goal ${goalInfo.goalId}, generation ${goalInfo.generation} (control=${goalInfo.controlAt}, audit=${goalInfo.auditAt}).`,
    );
  }
  return `${header.join('\n')}\n\n${baseKickoff}`;
}

export function formatSubprojectReviewSummary(summaries) {
  if (!Array.isArray(summaries) || !summaries.length) return null;
  const lines = ['Delegated subprojects status (inspect details or merge/abort via math_subgoal):'];
  for (const s of summaries) {
    const budget = s.budgetUsed
      ? `continues=${s.budgetUsed.continuesUsed}/${s.budgetUsed.continuesLimit}, maxRounds=${s.budgetUsed.maxRounds}`
      : '';
    const candidates = s.candidateFactIds?.length ? `, candidates=[${s.candidateFactIds.slice(0, 4).join(', ')}]` : '';
    const wait = s.waitReason ? `, wait=${s.waitReason}` : '';
    const tail = s.lastSummary ? ` — ${truncateUtf8(s.lastSummary, 140)}` : '';
    lines.push(`- ${s.subgoalId} -> ${s.childProjectId}: state=${s.state}${wait}, verifiedFacts=${s.verifiedFactCount}${candidates}${budget ? `, ${budget}` : ''}${tail}`);
  }
  return lines.join('\n');
}

const CORE_ERROR_MAP = Object.freeze({
  not_found: 'SUBGOAL_NOT_FOUND',
  conflict: 'SUBGOAL_CONFLICT',
  cycle_detected: 'SUBGOAL_CYCLE_DETECTED',
  invalid_state: 'SUBGOAL_INVALID_STATE',
  revoked: 'FACT_REVOKED',
  seed_readonly: 'SUBPROJECT_SEED_READONLY',
  seed_revoked: 'SUBPROJECT_SEED_REVOKED',
  seed_not_found: 'SUBPROJECT_SEED_NOT_FOUND',
  seed_drift: 'SUBPROJECT_SEED_DRIFT',
  seed_tampered: 'SUBPROJECT_SEED_TAMPERED',
  glossary_conflict: 'SUBPROJECT_GLOSSARY_CONFLICT',
  fact_integrity_failed: 'SUBPROJECT_FACT_INTEGRITY_FAILED',
  bundle_mismatch: 'SUBPROJECT_BUNDLE_MISMATCH',
  incomplete_closure: 'SUBPROJECT_INCOMPLETE_CLOSURE',
  not_subproject: 'SUBPROJECT_NOT_SUBPROJECT',
  already_mounted: 'SUBPROJECT_ALREADY_MOUNTED',
  revoked_candidate: 'FACT_REVOKED',
  invalid_request: 'SUBPROJECT_CORE_INVALID_REQUEST',
  invalid_fact: 'SUBPROJECT_INVALID_FACT',
  invalid_glossary: 'SUBPROJECT_INVALID_GLOSSARY',
  invalid_seeds: 'SUBPROJECT_INVALID_SEEDS',
  digest_mismatch: 'SUBPROJECT_DIGEST_MISMATCH',
  size_limit: 'SUBPROJECT_SIZE_LIMIT',
});

export function mapSubprojectCoreError(error, operation) {
  const core = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' && error.cause.operation === operation
    ? error.cause
    : (error?.code === 'RESEARCH_RUNTIME_REJECTED' && error.operation === operation ? error : null);
  if (!core) return null;
  const coreCode = core.coreError?.code;
  const mapped = CORE_ERROR_MAP[coreCode];
  if (!mapped) return null;
  const message = typeof core.coreError?.message === 'string' && core.coreError.message.trim()
    ? `${mapped}: ${core.coreError.message.trim()}`
    : mapped;
  return Object.assign(new Error(message), { code: mapped, cause: error, coreCode });
}
