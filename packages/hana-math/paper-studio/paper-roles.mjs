export const PAPER_ROLE_IDS = Object.freeze([
  'paper-editor',
  'paper-writer',
  'paper-referee',
  'paper-citation',
  'paper-reader',
]);

export const PAPER_DISPATCH_ROLE_MAP = Object.freeze({
  writer: 'paper-writer',
  referee: 'paper-referee',
  citation: 'paper-citation',
  reader: 'paper-reader',
});

export const PAPER_ROLE_BUILTIN_TOOLS = Object.freeze({
  'paper-editor': Object.freeze(['current_status', 'task']),
  'paper-writer': Object.freeze([]),
  'paper-referee': Object.freeze([]),
  'paper-citation': Object.freeze(['web_search', 'web_fetch']),
  'paper-reader': Object.freeze([]),
});

export const PAPER_ROLE_APP_TOOLS = Object.freeze({
  'paper-editor': Object.freeze([
    'search_arxiv_theorems',
    'paper_source_graph',
    'paper_source_memory',
    'paper_file',
    'paper_dispatch',
    'paper_compile',
    'paper_deliver',
  ]),
  'paper-writer': Object.freeze([
    'paper_source_graph',
    'paper_source_memory',
    'paper_writer_file',
    'paper_compile',
  ]),
  'paper-referee': Object.freeze([
    'paper_review_file',
    'paper_review_submit',
  ]),
  'paper-citation': Object.freeze([
    'search_arxiv_theorems',
    'paper_source_graph',
    'paper_source_memory',
    'paper_citation_file',
    'paper_ledger_update',
  ]),
  'paper-reader': Object.freeze([
    'paper_reader_file',
  ]),
});

export const ALL_PAPER_INTERNAL_TOOLS = Object.freeze([
  ...new Set(Object.values(PAPER_ROLE_APP_TOOLS).flat().filter(name => name.startsWith('paper_'))),
]);

export function isPaperRole(roleId) {
  return typeof roleId === 'string' && PAPER_ROLE_IDS.includes(roleId);
}

export function paperRoleAppToolNames(roleId, { parallel = false } = {}) {
  if (!isPaperRole(roleId)) {
    const err = new Error(`Unknown paper role: ${roleId}`);
    err.code = 'PAPER_ROLE_INVALID';
    throw err;
  }
  const tools = PAPER_ROLE_APP_TOOLS[roleId];
  return parallel ? tools.filter(name => name !== 'paper_compile') : [...tools];
}

export function paperRoleToolNames(roleId, assignment) {
  const appTools = paperRoleAppToolNames(roleId, assignment);
  return [...PAPER_ROLE_BUILTIN_TOOLS[roleId], ...appTools];
}

/**
 * Evaluate whether `roleId` is allowed to read or write `relPath` inside papers/<paperId>/
 * given the active editable `activeVersion` (e.g. "v1" or "v2").
 */
export function checkPaperFileAccess(roleId, action, relPath, activeVersion, assignment = {}, fileKey = String) {
  if (!isPaperRole(roleId)) return { ok: false, reason: 'unknown role' };
  const isRead = action === 'list' || action === 'read';
  const isWrite = action === 'write' || action === 'patch';
  if (!isRead && !isWrite) return { ok: false, reason: 'invalid action' };

  if (roleId === 'paper-editor') {
    if (isRead) return { ok: true };
    if (['BRIEF.md', 'OUTLINE.md', 'NOTATION.md', 'STYLE_GUIDE.md'].includes(relPath)) return { ok: true };
    return { ok: false, reason: 'Edit only BRIEF.md, OUTLINE.md, NOTATION.md and STYLE_GUIDE.md. Request other changes from the responsible role.' };
  }

  if (roleId === 'paper-writer') {
    if (isRead) return { ok: true };
    if (assignment.assignedFiles?.size && ![...assignment.assignedFiles].some(file => fileKey(file) === fileKey(relPath))) {
      return { ok: false, reason: 'Edit only your assigned files.' };
    }
    if (assignment.parallel && !assignment.assignedFiles?.size
      && !fileKey(relPath).startsWith(fileKey(`versions/${activeVersion}/manuscript/sections/`))) {
      return { ok: false, reason: 'Edit only your assigned sections.' };
    }
    if (relPath === 'NOTATION.md') return { ok: true };
    if (activeVersion && relPath.startsWith(`versions/${activeVersion}/manuscript/`)) {
      if (relPath === `versions/${activeVersion}/manuscript/refs.bib` || /\.bib$/i.test(relPath)) {
        return {
          ok: false,
          reason: 'paper-writer cannot edit refs.bib directly; request bibliography updates via paper-citation (paper_ledger_update)',
        };
      }
      return { ok: true };
    }
    return { ok: false, reason: `paper-writer may only write NOTATION.md or versions/${activeVersion || 'vN'}/manuscript/* (excluding refs.bib)` };
  }

  if (roleId === 'paper-citation') {
    if (isRead) return { ok: true };
    return { ok: false, reason: 'Use paper_ledger_update to change references.' };
  }

  if (isRead && activeVersion && relPath.startsWith(`versions/${activeVersion}/manuscript/`)) return { ok: true };
  if (roleId === 'paper-reader') {
    if (isRead && (relPath === 'STYLE_GUIDE.md' || relPath === assignment.priorDiagnosisPath)) return { ok: true };
    if (action === 'write' && relPath === assignment.diagnosisPath
      && relPath.startsWith(`versions/${activeVersion}/reviews/diagnosis-`) && relPath.endsWith('.json')) return { ok: true };
  }
  return { ok: false, reason: 'Use only the files assigned for this reading.' };
}
