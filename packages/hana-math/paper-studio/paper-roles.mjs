// Canonical registry of the 5 Paper Studio roles and their fixed, zero-branch tool boundaries.
// Single source of truth shared by profile-service, paper-tools, paper-editor-session, and paper-dispatch.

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
  'paper-editor': Object.freeze(['read', 'current_status', 'task']),
  'paper-writer': Object.freeze(['read']),
  'paper-referee': Object.freeze(['read']),
  'paper-citation': Object.freeze(['read', 'web_search', 'web_fetch']),
  'paper-reader': Object.freeze(['read']),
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
    'paper_file',
    'paper_compile',
  ]),
  'paper-referee': Object.freeze([
    'paper_file',
    'paper_review_submit',
  ]),
  'paper-citation': Object.freeze([
    'search_arxiv_theorems',
    'paper_source_graph',
    'paper_source_memory',
    'paper_file',
    'paper_ledger_update',
  ]),
  'paper-reader': Object.freeze([
    'paper_file',
  ]),
});

export const ALL_PAPER_INTERNAL_TOOLS = Object.freeze([
  'paper_source_graph',
  'paper_source_memory',
  'paper_file',
  'paper_dispatch',
  'paper_compile',
  'paper_review_submit',
  'paper_ledger_update',
  'paper_deliver',
]);

export function isPaperRole(roleId) {
  return typeof roleId === 'string' && PAPER_ROLE_IDS.includes(roleId);
}

export function paperRoleAppToolNames(roleId) {
  if (!isPaperRole(roleId)) {
    const err = new Error(`Unknown paper role: ${roleId}`);
    err.code = 'PAPER_ROLE_INVALID';
    throw err;
  }
  return [...PAPER_ROLE_APP_TOOLS[roleId]];
}

export function paperRoleToolNames(roleId) {
  if (!isPaperRole(roleId)) {
    const err = new Error(`Unknown paper role: ${roleId}`);
    err.code = 'PAPER_ROLE_INVALID';
    throw err;
  }
  return [...PAPER_ROLE_BUILTIN_TOOLS[roleId], ...PAPER_ROLE_APP_TOOLS[roleId]];
}

/**
 * Evaluate whether `roleId` is allowed to read or write `relPath` inside papers/<paperId>/
 * given the active editable `activeVersion` (e.g. "v1" or "v2").
 */
export function checkPaperFileAccess(roleId, action, relPath, activeVersion) {
  if (!isPaperRole(roleId)) return { ok: false, reason: 'unknown role' };
  const isRead = action === 'list' || action === 'read';
  const isWrite = action === 'write' || action === 'patch';
  if (!isRead && !isWrite) return { ok: false, reason: 'invalid action' };

  if (roleId === 'paper-editor') {
    if (isRead) return { ok: true };
    // Editor owns workspace planning/control docs (OUTLINE.md, BRIEF.md, NARRATIVE.md, NOTATION.md,
    // STYLE_GUIDE.md, polish-plan.json), never edits manuscript/*.tex or refs.bib directly.
    if (/^versions\/v\d+\/manuscript(?:\/|$)/.test(relPath)) {
      return {
        ok: false,
        reason: 'paper-editor cannot edit versions/vN/manuscript/* directly; dispatch paper-writer for .tex edits or paper-citation (paper_ledger_update) for refs.bib',
      };
    }
    return { ok: true };
  }

  if (roleId === 'paper-writer') {
    if (isRead) return { ok: true };
    if (relPath === 'NOTATION.md') return { ok: true };
    if (activeVersion && relPath.startsWith(`versions/${activeVersion}/manuscript/`)) {
      if (relPath === `versions/${activeVersion}/manuscript/refs.bib` || relPath.endsWith('.bib')) {
        return {
          ok: false,
          reason: 'paper-writer cannot edit refs.bib directly; request bibliography updates via paper-citation (paper_ledger_update)',
        };
      }
      return { ok: true };
    }
    return { ok: false, reason: `paper-writer may only write NOTATION.md or versions/${activeVersion || 'vN'}/manuscript/* (excluding refs.bib)` };
  }

  if (roleId === 'paper-referee') {
    if (!isRead) return { ok: false, reason: 'paper-referee is strictly read-only on paper files; use paper_review_submit' };
    // Blind referee isolation: forbid source-contaminated files (NARRATIVE.md, OUTLINE.md, legacy audit reports)
    if (relPath === 'NARRATIVE.md' || relPath === 'OUTLINE.md' || relPath === 'paper.json') {
      return { ok: false, reason: 'paper-referee cannot read source-derived NARRATIVE.md, OUTLINE.md, or paper.json' };
    }
    if (/^versions\/v\d+\/reviews\/audit-/.test(relPath)) {
      return { ok: false, reason: 'paper-referee cannot read legacy audit reports (blind review isolation)' };
    }
    return { ok: true };
  }

  if (roleId === 'paper-citation') {
    if (isRead) return { ok: true };
    return { ok: false, reason: 'paper-citation cannot write paper files directly; use paper_ledger_update' };
  }

  if (roleId === 'paper-reader') {
    if (isWrite) {
      if (activeVersion && /^versions\/v\d+\/reviews\/diagnosis-[A-Za-z0-9._-]+\.json$/.test(relPath)
        && relPath.startsWith(`versions/${activeVersion}/reviews/`)) {
        return { ok: true };
      }
      return { ok: false, reason: `paper-reader may only write versions/${activeVersion || 'vN'}/reviews/diagnosis-*.json` };
    }
    // Cold reader isolation: may read BRIEF.md, STYLE_GUIDE.md, current version manuscript/*, and prior diagnosis-*.json
    if (relPath === '' || relPath === 'BRIEF.md' || relPath === 'STYLE_GUIDE.md') return { ok: true };
    if (activeVersion && (relPath === `versions/${activeVersion}`
      || relPath === `versions/${activeVersion}/manuscript`
      || relPath.startsWith(`versions/${activeVersion}/manuscript/`)
      || relPath === `versions/${activeVersion}/reviews`
      || /^versions\/v\d+\/reviews\/diagnosis-[A-Za-z0-9._-]+\.json$/.test(relPath))) {
      return { ok: true };
    }
    if (/^versions\/v\d+\/reviews\/diagnosis-[A-Za-z0-9._-]+\.json$/.test(relPath)) return { ok: true };
    return { ok: false, reason: 'paper-reader may only read BRIEF.md, STYLE_GUIDE.md, active manuscript/*, and diagnosis-*.json' };
  }

  return { ok: false, reason: 'denied' };
}
