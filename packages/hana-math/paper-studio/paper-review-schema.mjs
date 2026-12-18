// Structured review protocol (AUD-* / REF-*), citation ledger validation,
// manuscript marker/citation scanning, and mechanical READY/DRAFT gate evaluation.

import { citationCommands, isCitationSource, isTexSource, lexCitationTex, maskTexCodeView } from './paper-citation-context.mjs';

export const REVIEW_VERDICTS = Object.freeze(['accept', 'minor-revision', 'major-revision', 'reject']);
export const REVIEW_SEVERITIES = Object.freeze(['must-fix', 'should-fix', 'minor']);
export const REVIEW_CATEGORIES = Object.freeze([
  'math-gap',
  'hypothesis-mismatch',
  'self-containment',
  'notation',
  'structure',
  'clarity',
]);
export const LEDGER_STATUSES = Object.freeze(['verified', 'mismatch', 'unverified', 'hallucinated', 'user_accepted']);
export const CITATION_AGENT_STATUSES = Object.freeze(['verified', 'mismatch', 'unverified', 'hallucinated']);
export const LEDGER_ROLES = Object.freeze(['origin', 'prior_result', 'method', 'dependency']);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

function nonEmptyStr(value, maxLen = 16384) {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0') && value.length <= maxLen;
}

function consistentVerdict(verdict, hasMustFix) {
  return (verdict === 'reject' || verdict === 'major-revision') === hasMustFix;
}

/**
 * Validate a paper_review_submit payload for paper-referee (REF-*).
 * On round >= 2, enforces that every previously open issue from priorOpenIssueIds is accounted for in resolutions.
 */
export function validateReviewSubmission(roleId, payload, { priorOpenIssueIds = [] } = {}) {
  check(roleId === 'paper-referee', 'PAPER_REVIEW_ROLE_FORBIDDEN',
    `Only paper-referee may submit structured reviews (got ${roleId})`);
  check(isPlainObject(payload), 'PAPER_REVIEW_INVALID_INPUT', 'review payload must be an object');

  const idPattern = /^REF-[1-9][0-9]*$/;
  const prefix = 'REF';

  check(Number.isInteger(payload.round) && payload.round >= 1 && payload.round <= 20,
    'PAPER_REVIEW_INVALID_INPUT', 'round must be an integer between 1 and 20');
  check(REVIEW_VERDICTS.includes(payload.verdict), 'PAPER_REVIEW_INVALID_INPUT',
    `verdict must be one of ${REVIEW_VERDICTS.join(', ')}`);
  check(nonEmptyStr(payload.summary, 32768), 'PAPER_REVIEW_INVALID_INPUT', 'summary must be a non-empty string');
  check(Array.isArray(payload.issues) && payload.issues.length <= 200,
    'PAPER_REVIEW_INVALID_INPUT', 'issues must be an array of at most 200 items');

  const seenIds = new Set();
  const normalizedIssues = payload.issues.map((raw, idx) => {
    check(isPlainObject(raw), 'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}] must be an object`);
    check(typeof raw.id === 'string' && idPattern.test(raw.id), 'PAPER_REVIEW_INVALID_INPUT',
      `issues[${idx}].id must match ${prefix}-<number>`);
    check(!seenIds.has(raw.id), 'PAPER_REVIEW_INVALID_INPUT', `duplicate issue id ${raw.id}`);
    seenIds.add(raw.id);

    check(REVIEW_SEVERITIES.includes(raw.severity), 'PAPER_REVIEW_INVALID_INPUT',
      `issues[${idx}].severity must be one of ${REVIEW_SEVERITIES.join(', ')}`);
    check(REVIEW_CATEGORIES.includes(raw.category), 'PAPER_REVIEW_INVALID_INPUT',
      `issues[${idx}].category must be one of ${REVIEW_CATEGORIES.join(', ')}`);
    check(isPlainObject(raw.location), 'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location must be an object`);
    check(nonEmptyStr(raw.location.file, 512), 'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location.file is required`);
    check(nonEmptyStr(raw.location.quote, 4096), 'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location.quote is required`);

    if (raw.location.startLine !== undefined && raw.location.startLine !== null) {
      check(Number.isInteger(raw.location.startLine) && raw.location.startLine >= 1,
        'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location.startLine must be positive integer`);
    }
    if (raw.location.endLine !== undefined && raw.location.endLine !== null) {
      check(Number.isInteger(raw.location.endLine) && raw.location.endLine >= (raw.location.startLine || 1),
        'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location.endLine must be >= startLine`);
    }
    if (raw.location.label !== undefined && raw.location.label !== null) {
      check(typeof raw.location.label === 'string' && raw.location.label.length <= 256,
        'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location.label invalid`);
    }

    // Strict JSON-Schema tool calling may auto-populate optional array fields with [] or null.
    // Reject any actual non-empty source factIds while allowing omitted / null / empty [].
    const rawFactIds = raw.location.factIds;
    const hasFactIds = Array.isArray(rawFactIds)
      ? rawFactIds.some(f => typeof f !== 'string' || f.trim().length > 0)
      : rawFactIds !== undefined && rawFactIds !== null;
    check(!hasFactIds, 'PAPER_REVIEW_INVALID_INPUT',
      'paper-referee issues must not include source factIds (blind review isolation)');

    check(nonEmptyStr(raw.problem, 8192), 'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].problem is required`);
    check(nonEmptyStr(raw.suggestion, 8192), 'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].suggestion is required`);

    return {
      id: raw.id,
      severity: raw.severity,
      category: raw.category,
      location: {
        file: raw.location.file.trim(),
        ...(raw.location.startLine !== undefined && raw.location.startLine !== null ? { startLine: raw.location.startLine } : {}),
        ...(raw.location.endLine !== undefined && raw.location.endLine !== null ? { endLine: raw.location.endLine } : {}),
        ...(typeof raw.location.label === 'string' && raw.location.label.trim() ? { label: raw.location.label.trim() } : {}),
        quote: raw.location.quote.trim(),
      },
      problem: raw.problem.trim(),
      suggestion: raw.suggestion.trim(),
      ...(raw.isSourceGraphGap === true ? { isSourceGraphGap: true } : {}),
    };
  });

  const rawResolutions = (payload.resolutions === undefined || payload.resolutions === null) ? [] : payload.resolutions;
  check(Array.isArray(rawResolutions) && rawResolutions.length <= 200,
    'PAPER_REVIEW_INVALID_INPUT', 'resolutions must be an array');
  const seenRes = new Set();
  const normalizedResolutions = rawResolutions.map((res, idx) => {
    check(isPlainObject(res), 'PAPER_REVIEW_INVALID_INPUT', `resolutions[${idx}] must be an object`);
    check(typeof res.issueId === 'string' && idPattern.test(res.issueId), 'PAPER_REVIEW_INVALID_INPUT',
      `resolutions[${idx}].issueId must match ${prefix}-<number>`);
    check(priorOpenIssueIds.includes(res.issueId), 'PAPER_REVIEW_INVALID_INPUT',
      `No open issue matches ${res.issueId} from a previous round`);
    check(!seenRes.has(res.issueId), 'PAPER_REVIEW_INVALID_INPUT', `duplicate resolution for ${res.issueId}`);
    seenRes.add(res.issueId);
    check(['resolved', 'still-open'].includes(res.status), 'PAPER_REVIEW_INVALID_INPUT',
      `resolutions[${idx}].status must be resolved or still-open`);
    check(nonEmptyStr(res.note, 4096), 'PAPER_REVIEW_INVALID_INPUT', `resolutions[${idx}].note is required`);
    return { issueId: res.issueId, status: res.status, note: res.note.trim() };
  });

  if (payload.round >= 2 && Array.isArray(priorOpenIssueIds) && priorOpenIssueIds.length > 0) {
    const missingRes = priorOpenIssueIds.filter(id => !seenRes.has(id));
    check(missingRes.length === 0, 'PAPER_REVIEW_MISSING_RESOLUTIONS',
      `Round ${payload.round} must resolve every open issue from previous round; missing: ${missingRes.join(', ')}`);
  }

  const hasMustFix = normalizedIssues.some(issue => issue.severity === 'must-fix')
    || normalizedResolutions.some(res => res.status === 'still-open');
  check(consistentVerdict(payload.verdict, hasMustFix), 'PAPER_REVIEW_INVALID_INPUT',
    'Use reject or major-revision exactly when a new or previous must-fix issue remains open.');

  return {
    role: roleId,
    round: payload.round,
    verdict: payload.verdict,
    summary: payload.summary.trim(),
    issues: normalizedIssues,
    resolutions: normalizedResolutions,
  };
}

/** Render a human-readable Markdown review sheet from a validated review record. */
export function renderReviewMarkdown(review) {
  const title = review.role === 'paper-auditor'
    ? `Source-Graph Audit Report — Round ${review.round}`
    : `Blind Referee Report — Round ${review.round}`;
  const mustFix = review.issues.filter(i => i.severity === 'must-fix');
  const shouldFix = review.issues.filter(i => i.severity === 'should-fix');
  const minor = review.issues.filter(i => i.severity === 'minor');

  const lines = [
    `# ${title}`,
    '',
    `- **Role**: \`${review.role}\``,
    `- **Round**: ${review.round}`,
    `- **Verdict**: \`${review.verdict}\``,
    `- **Issues**: ${mustFix.length} must-fix, ${shouldFix.length} should-fix, ${minor.length} minor`,
    ...(review.manuscriptDigest ? [`- **Manuscript Digest**: \`${review.manuscriptDigest.slice(0, 16)}\``] : []),
    '',
    '## Summary',
    '',
    review.summary,
    '',
  ];

  if (review.resolutions?.length) {
    lines.push('## Prior Issue Resolutions', '');
    for (const res of review.resolutions) {
      const badge = res.status === 'resolved' ? '[RESOLVED]' : '[STILL-OPEN]';
      lines.push(`- **${res.issueId}** ${badge}: ${res.note}`);
    }
    lines.push('');
  }

  if (review.issues.length === 0) {
    lines.push('## Issues', '', '_No new issues raised in this round._', '');
  } else {
    lines.push('## Issues', '');
    for (const issue of review.issues) {
      const locParts = [issue.location.file];
      if (issue.location.startLine) {
        locParts.push(issue.location.endLine && issue.location.endLine !== issue.location.startLine
          ? `L${issue.location.startLine}-L${issue.location.endLine}`
          : `L${issue.location.startLine}`);
      }
      if (issue.location.label) locParts.push(`\`${issue.location.label}\``);
      lines.push(`### ${issue.id} — [${issue.severity.toUpperCase()}] (${issue.category})`);
      lines.push(`- **Location**: ${locParts.join(' · ')}`);
      if (Array.isArray(issue.location.factIds) && issue.location.factIds.length) {
        lines.push(`- **Source Facts**: ${issue.location.factIds.map(f => `\`${f}\``).join(', ')}`);
      }
      if (issue.isSourceGraphGap) {
        lines.push('- **Source Graph Gap**: YES (confirmed mathematical gap requiring source project research)');
      }
      lines.push(`- **Quote**: > ${issue.location.quote.replace(/\r?\n/g, ' ')}`);
      lines.push(`- **Problem**: ${issue.problem}`);
      lines.push(`- **Suggestion**: ${issue.suggestion}`);
      lines.push('');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Compute currently open must-fix issue IDs across a chronological sequence of review rounds for one role.
 * Round 1 open issues = all must-fix in round 1.
 * Round K open issues = (still-open from round K-1) U (new must-fix raised in round K).
 */
export function computeOpenMustFixIssues(reviews) {
  const sorted = [...reviews].sort((a, b) => (a.round || 0) - (b.round || 0));
  const openMap = new Map();
  for (const rev of sorted) {
    for (const res of rev.resolutions || []) {
      if (res.status === 'resolved') openMap.delete(res.issueId);
    }
    for (const issue of rev.issues || []) {
      if (issue.severity === 'must-fix') openMap.set(issue.id, issue);
    }
  }
  return [...openMap.values()];
}

// Scan the raw draft, including comments. This is independent of the
// comment-stripped citation lexer and does not prevent compiling a skeleton.
export function draftMarkers(file, text) {
  const markers = [];
  const pattern = /\[GAP(?:\s*\]|\s*:)|\b(?:TODO:|FIXME:|PROOF_TODO\b)/g;
  let line = 1, lineStart = 0;
  const raw = text.replace(/\r\n?/g, '\n');
  for (const m of raw.matchAll(pattern)) {
    for (let i = lineStart; i < m.index; i++) {
      if (raw[i] === '\n') { line++; lineStart = i + 1; }
    }
    const literal = m[0].startsWith('[GAP') ? raw.slice(m.index, m.index + 120).split(/(?<=\])/)[0] : m[0];
    markers.push({ file, line, column: m.index - lineStart + 1, marker: literal });
    if (markers.length === 100) break;
  }
  return markers;
}

const KEY_COMMANDS = new Set(`cite citep citet citealt citealp citeauthor citeyear citeyearpar
  citenum citetitle citedate citeurl citefullauthor nocite bibitem`.split(/\s+/));

/** Literal keys only: no TeX expansion. The source archive ships even uncited .bib/.bbl entries. */
export function scanManuscriptTex(files) {
  const citeKeys = new Set();
  const deliveryKeys = new Set();
  const unresolvedCitations = [];
  const forbiddenMarkers = [];
  const argsRe = /\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}/y;
  const hasBib = files.some(f => /\.bib$/i.test(f.path));

  for (const { path: file, text } of files) {
    const unresolved = (source, index, problem) => {
      // Bound diagnostics in tool responses and review archives even for malformed files.
      if (unresolvedCitations.length >= 20) return;
      const line = source.slice(0, index).split('\n').length;
      unresolvedCitations.push({ file, line, problem });
    };
    if (!isCitationSource(file)) continue;
    if (/\.bib$/i.test(file)) {
      for (const block of parseBibBlocks(text, index => unresolved(text, index, 'Incomplete BibTeX entry'))) {
        if (!block.key || /[\s\\{}#]/.test(block.key)) unresolved(text, block.start, 'Expected a literal BibTeX key');
        else deliveryKeys.add(block.key);
      }
      continue;
    }
    const lines = lexCitationTex(text);
    const code = lines.map(line => line.code).join('\n');
    forbiddenMarkers.push(...draftMarkers(file, text));

    for (const m of code.matchAll(/\\\\|\\(?:input|include)\b\s*(?:\{([^{}]*)\}|([^\s{}]+))?/g)) {
      if (m[0] === '\\\\') continue;
      const target = (m[1] ?? m[2] ?? '').trim().replace(/^\.\//, '');
      if (!target || /[\\#]/.test(target) || (/\.[^/]+$/.test(target) && !isCitationSource(target))) {
        unresolved(code, m.index, 'Check dynamic or unsupported TeX input for citations');
      }
    }
    // Keep a command's location even if its arguments are dynamic or malformed.
    for (const { command, token, index, isCite } of citationCommands(code)) {
      argsRe.lastIndex = index + token.length;
      const args = argsRe.exec(code);
      if (command === 'bibliography') {
        if (!args || /[\\#]/.test(args[1])) unresolved(code, index, 'Check dynamic bibliography source');
        continue;
      }
      if (!args || !KEY_COMMANDS.has(command)) {
        unresolved(code, index, `Check unsupported or incomplete ${token} reference`);
        continue;
      }
      for (const raw of args[1].split(',')) {
        const key = raw.trim();
        if (command === 'nocite' && key === '*') {
          // All distributed databases are already in the union, never the historical ledger.
          if (!hasBib) unresolved(code, index, 'No distributed .bib for \\nocite{*}');
        } else if (!key || /[\s\\#*]/.test(key)) {
          unresolved(code, index, `Expected a literal key in ${token}`);
        } else {
          if (isCite) citeKeys.add(key);
          deliveryKeys.add(key);
        }
      }
    }
    const manualRe = /\\begin\s*\{thebibliography\}\s*(?:\{[^{}]*\})?([\s\S]*?)(?:\\end\s*\{thebibliography\}|$)/g;
    for (const manual of code.matchAll(manualRe)) {
      const body = manual[1].trim();
      if (body && (!/\\bibitem\b/.test(body) || /\\item\b/.test(body))) {
        unresolved(code, manual.index, 'Cannot identify manual bibliography; use literal \\bibitem keys');
      }
    }
    if (/\.bbl$/i.test(file) && code.trim() && !/\\bibitem\b/.test(code) && !manualRe.test(code)) {
      unresolved(code, code.search(/\S/), 'Cannot identify .bbl entries; check the generated bibliography');
    }
  }

  return { citeKeys: [...citeKeys].sort(), deliveryKeys: [...deliveryKeys].sort(), unresolvedCitations, forbiddenMarkers };
}

/** Validate optional in-text citation discrepancy items reported during Stage 4 / Stage 5 citation audit. */
export function validateCitationAuditIssues(rawIssues) {
  if (rawIssues === undefined || rawIssues === null) return [];
  check(Array.isArray(rawIssues) && rawIssues.length <= 200,
    'PAPER_LEDGER_INVALID_INPUT', 'auditIssues must be an array of at most 200 items');
  return rawIssues.map((item, idx) => {
    check(isPlainObject(item), 'PAPER_LEDGER_INVALID_INPUT', `auditIssues[${idx}] must be an object`);
    check(nonEmptyStr(item.key, 128), 'PAPER_LEDGER_INVALID_INPUT', `auditIssues[${idx}].key is required`);
    check(nonEmptyStr(item.problem, 4096), 'PAPER_LEDGER_INVALID_INPUT', `auditIssues[${idx}].problem is required`);
    const severity = item.severity === undefined || item.severity === null ? 'must-fix' : item.severity;
    check(['must-fix', 'minor'].includes(severity), 'PAPER_LEDGER_INVALID_INPUT',
      `auditIssues[${idx}].severity must be must-fix or minor`);
    return {
      key: item.key.trim(),
      severity,
      ...(typeof item.file === 'string' && item.file.trim() ? { file: item.file.trim().slice(0, 512) } : {}),
      ...(typeof item.quote === 'string' && item.quote.trim() ? { quote: item.quote.trim().slice(0, 2048) } : {}),
      problem: item.problem.trim(),
      ...(typeof item.suggestion === 'string' && item.suggestion.trim() ? { suggestion: item.suggestion.trim().slice(0, 4096) } : {}),
    };
  });
}

/** Validate and merge citation ledger updates into REFERENCE_LEDGER.json. */
export function applyLedgerUpdates(currentLedger, updates, {
  roleId = 'paper-citation',
  allowEmpty = false,
  stage = null,
  noExternalRefsNeeded = false,
  existingBibKeys = null,
} = {}) {
  check(roleId === 'paper-citation', 'PAPER_LEDGER_FORBIDDEN',
    'Only paper-citation may update REFERENCE_LEDGER.json');
  const minItems = allowEmpty ? 0 : 1;
  check(Array.isArray(updates) && updates.length >= minItems && updates.length <= 200,
    'PAPER_LEDGER_INVALID_INPUT', `entries must be an array of ${minItems}..200 items`);

  const allowedStatuses = CITATION_AGENT_STATUSES;
  const existing = Array.isArray(currentLedger?.entries) ? currentLedger.entries : [];
  const map = new Map(existing.map(e => [e.key, structuredClone(e)]));
  const now = Date.now();

  for (let i = 0; i < updates.length; i += 1) {
    const item = updates[i];
    check(isPlainObject(item) && nonEmptyStr(item.key, 128), 'PAPER_LEDGER_INVALID_INPUT',
      `entries[${i}].key must be a non-empty string`);
    check(allowedStatuses.includes(item.status), 'PAPER_LEDGER_INVALID_INPUT',
      `entries[${i}].status (${item.status}) not permitted for ${roleId}`);

    const key = item.key.trim();
    if (item.role !== undefined && item.role !== null && item.role !== '') {
      check(typeof item.role === 'string' && LEDGER_ROLES.includes(item.role.trim()),
        'PAPER_LEDGER_INVALID_INPUT',
        `entries[${i}].role must be one of ${LEDGER_ROLES.join(', ')}`);
    }
    if (item.motivation !== undefined && item.motivation !== null) {
      check(typeof item.motivation === 'string' && !item.motivation.includes('\0') && item.motivation.length <= 2000,
        'PAPER_LEDGER_INVALID_INPUT', `entries[${i}].motivation must be a string <= 2000 chars`);
    }
    if (item.verifiedNote !== undefined && item.verifiedNote !== null) {
      check(typeof item.verifiedNote === 'string' && !item.verifiedNote.includes('\0') && item.verifiedNote.length <= 2000,
        'PAPER_LEDGER_INVALID_INPUT', `entries[${i}].verifiedNote must be a string <= 2000 chars`);
    }

    const prev = map.get(key) || {
      key,
      status: 'unverified',
      title: '',
      authors: [],
      year: '',
      venue: '',
      arxiv: '',
      doi: '',
      citedFor: [],
      usedInFacts: [],
      verificationNote: '',
      verifiedAt: null,
    };

    const next = {
      ...prev,
      status: item.status,
      ...(typeof item.role === 'string' && item.role.trim() ? { role: item.role.trim() } : {}),
      ...(typeof item.motivation === 'string' ? { motivation: item.motivation.trim() } : {}),
      ...(typeof item.verifiedNote === 'string' ? { verifiedNote: item.verifiedNote.trim() } : {}),
      ...(typeof item.title === 'string' ? { title: item.title.trim() } : {}),
      ...(Array.isArray(item.authors) ? { authors: item.authors.map(a => String(a).trim()).filter(Boolean) } : {}),
      ...(typeof item.year === 'string' || Number.isSafeInteger(item.year) ? { year: String(item.year).trim() } : {}),
      ...(typeof item.venue === 'string' ? { venue: item.venue.trim() } : {}),
      ...(typeof item.arxiv === 'string' ? { arxiv: item.arxiv.trim() } : {}),
      ...(typeof item.doi === 'string' ? { doi: item.doi.trim() } : {}),
      ...(typeof item.verificationNote === 'string' ? { verificationNote: item.verificationNote.trim() } : {}),
      ...(typeof item.sourceUrl === 'string' ? { sourceUrl: item.sourceUrl.trim() } : {}),
      ...(item.correctedBibtex != null ? { correctedBibtex: normalizeCorrection(item.correctedBibtex) } : {}),
      verifiedBy: roleId,
      verifiedAt: now,
    };
    if (next.correctedBibtex || (next.status === 'verified' && !existingBibKeys?.has(key))) checkedBibEntry(next);
    map.set(key, next);
  }

  const entries = [...map.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const countsByStatus = { verified: 0, mismatch: 0, unverified: 0, hallucinated: 0, user_accepted: 0 };
  for (const e of entries) {
    if (Object.hasOwn(countsByStatus, e.status)) countsByStatus[e.status] += 1;
  }
  const prevPreDraftAt = Number.isSafeInteger(currentLedger?.preDraftCompletedAt) ? currentLedger.preDraftCompletedAt : null;
  const preDraftCompletedAt = stage === 'pre_draft'
    ? now
    : prevPreDraftAt;
  const finalNoExternal = stage === 'pre_draft' && noExternalRefsNeeded === true
    ? true
    : (currentLedger?.noExternalRefsNeeded === true && entries.length === 0 ? true : undefined);
  return {
    ledger: {
      schemaVersion: 1,
      updatedAt: now,
      ...(preDraftCompletedAt ? { preDraftCompletedAt } : {}),
      ...(finalNoExternal ? { noExternalRefsNeeded: true } : {}),
      entries,
    },
    countsByStatus,
  };
}

// BibTeX counts braces even after a backslash. A quote only closes a value at depth zero.
function bibValueEnd(text, start, close) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (!depth && text[i] === close) return i;
    if (text[i] === '{') depth++;
    if (text[i] === '}') {
      if (!depth) return -1;
      depth--;
    }
  }
  return !close && !depth ? text.length : -1;
}

function texBracesBalanced(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      if (i + 1 >= text.length) return false;
      i++;
      continue;
    }
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      if (!depth) return false;
      depth--;
    }
  }
  return depth === 0;
}

function texMathBalanced(text) {
  let mode = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] !== '$') continue;
    if (text[i + 1] === '$') {
      if (mode === 1) return false;
      mode = mode === 2 ? 0 : 2;
      i++;
    } else {
      if (mode === 2) return false;
      mode = mode === 1 ? 0 : 1;
    }
  }
  return mode === 0;
}

function escapeBibValue(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  const balanced = bibValueEnd(text, 0) >= 0 && texBracesBalanced(text);
  const mathBalanced = texMathBalanced(text);
  let mathMode = 0;
  return text.replace(/\\[\s\S]|\\$|\$\$|[{}$%&#_^]/g, token => {
    if (token === '\\') return '\\textbackslash{}';
    if (token === '\\\\') return '\\textbackslash{}\\textbackslash{}';
    if (token.endsWith('{')) return balanced ? token : '\\textbraceleft{}';
    if (token.endsWith('}')) return balanced ? token : '\\textbraceright{}';
    if (token === '$$' || token === '$') {
      if (!mathBalanced) return token === '$$' ? '\\$\\$' : '\\$';
      const kind = token.length;
      mathMode = mathMode === kind ? 0 : kind;
      return token;
    }
    if (token.startsWith('\\')) return token;
    if (mathMode && (token === '_' || token === '^')) return token;
    if (token === '^') return '\\textasciicircum{}';
    return `\\${token}`;
  });
}

function formatBibEntryFromLedger(entry) {
  const key = entry.key.trim();
  const title = escapeBibValue(entry.title);
  if (!title) return null;
  const authors = Array.isArray(entry.authors) && entry.authors.length
    ? entry.authors.map(escapeBibValue).filter(Boolean).join(' and ')
    : '';
  const year = escapeBibValue(entry.year);
  const venue = escapeBibValue(entry.venue);
  const arxiv = escapeBibValue(entry.arxiv).replace(/^arXiv:/i, '');
  const doi = escapeBibValue(entry.doi);
  const entryType = venue ? 'article' : 'misc';
  const fields = [];
  if (authors) fields.push(`  author = {${authors}},`);
  fields.push(`  title = {{${title}}},`);
  if (venue) fields.push(`  journal = {${venue}},`);
  if (year) fields.push(`  year = {${year}},`);
  if (arxiv) {
    fields.push(`  eprint = {${arxiv}},`);
    fields.push('  archivePrefix = {arXiv},');
  }
  if (doi) fields.push(`  doi = {${doi}},`);
  if (!venue && arxiv) fields.push(`  note = {arXiv:${arxiv}},`);
  if (fields.length > 0) {
    fields[fields.length - 1] = fields[fields.length - 1].replace(/,$/, '');
  }
  return `@${entryType}{${key},\n${fields.join('\n')}\n}`;
}

/** Parse top-level BibTeX entry blocks by citation key (preserves comments/header outside entries). */
function parseBibBlocks(text, onIncomplete) {
  const blocks = [];
  const header = /@([A-Za-z][A-Za-z0-9_-]*)\s*([{(])/g;
  let match;
  while ((match = header.exec(text))) {
    const start = match.index;
    const body = header.lastIndex;
    const close = match[2] === '{' ? '}' : ')';
    let depth = 0;
    let quoted = false;
    let end = body;
    for (; end < text.length; end += 1) {
      const ch = text[end];
      if (depth === 0 && !quoted && ch === close) break;
      if (depth === 0 && ch === '"') quoted = !quoted;
      if (ch === '{') depth += 1;
      else if (ch === '}' && depth > 0) depth -= 1;
    }
    if (end === text.length) {
      onIncomplete?.(start);
      break;
    }
    header.lastIndex = end + 1;
    if (/^(comment|string|preamble)$/i.test(match[1])) continue;
    const raw = text.slice(start, end + 1);
    const comma = raw.indexOf(',');
    const key = comma < 0 ? '' : raw.slice(body - start, comma).trim();
    blocks.push({ key, start, body, end: end + 1, raw });
  }
  return blocks;
}

const BIB_KEY = /^[\p{L}\p{N}_.:+/'-]+$/u;

const BIB_COMMANDS = new Set([' ', ...`& # % _ $ { } ' " \` ^ ~ = . , ! : ; - / |
  H c d b k r t u v i j l L o O aa AA ae AE oe OE ss S
  textbraceleft textbraceright textasciitilde textasciicircum textbackslash textendash textemdash
  TeX LaTeX BibTeX em it bf rm sc emph textit textbf textrm textsc textsf texttt url href doi
  mathbb mathcal mathfrak mathrm mathbf mathsf mathit operatorname text frac sqrt
  bar hat tilde overline widehat widetilde sum int lim sup inf pm neq sim equiv cong
  langle rangle left right cdots mapsto Rightarrow in subset subseteq cup cap le ge
  alpha beta gamma delta epsilon varepsilon zeta eta theta iota kappa lambda mu nu xi
  pi rho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma
  Upsilon Phi Psi Omega ell partial nabla infty times cdot dots ldots leq geq to rightarrow`.split(/\s+/)]);

function parseBibFields(fields) {
  const field = /\s*([a-z][\w.:-]*)\s*=\s*([{"]|\d+|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/iy;
  const separator = /\s*(?:,|$)\s*/y;
  const parsed = [];
  let i = 0;
  do {
    field.lastIndex = i;
    const match = field.exec(fields);
    if (!match) return null;
    const name = match[1].toLowerCase();
    i = field.lastIndex;
    let value;
    if (match[2] === '{' || match[2] === '"') {
      const end = bibValueEnd(fields, i, match[2] === '{' ? '}' : '"');
      if (end < 0) return null;
      value = fields.slice(i, end);
      i = end + 1;
    } else {
      value = match[2];
    }
    parsed.push({ name, value });
    separator.lastIndex = i;
    if (!separator.test(fields)) return null;
    i = separator.lastIndex;
  } while (i < fields.length);
  return parsed;
}

function validBibFieldValue(value) {
  let depth = 0, math = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\') {
      if (i + 1 >= value.length) return false;
      const next = value[i + 1];
      if (/[A-Za-z]/.test(next)) {
        let end = i + 2;
        while (end < value.length && /[A-Za-z]/.test(value[end])) end++;
        if (!BIB_COMMANDS.has(value.slice(i + 1, end))) return false;
        i = end - 1;
      } else {
        if (!BIB_COMMANDS.has(next)) return false;
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      if (!depth) return false;
      depth--;
    } else if (ch === '%' || ch === '#' || ch === '&') {
      return false;
    } else if (ch === '$') {
      if (value[i + 1] === '$') {
        if (math === 1) return false;
        math = math === 2 ? 0 : 2;
        i++;
      } else {
        if (math === 2) return false;
        math = math === 1 ? 0 : 1;
      }
    }
  }
  return depth === 0 && math === 0;
}

export function bibEntryKeys(bibText) {
  return new Set(parseBibBlocks(String(bibText ?? '')).map(b => b.key).filter(Boolean));
}

function normalizeCorrection(value) {
  check(value == null || typeof value === 'string', 'PAPER_LEDGER_INVALID_INPUT', 'correctedBibtex must be a string.');
  return value?.trim();
}

function checkedBibEntry(entry, existing) {
  const corrected = normalizeCorrection(entry.correctedBibtex);
  if (existing && !corrected) return null;
  const key = entry.key.trim();
  check(BIB_KEY.test(key), 'PAPER_LEDGER_INVALID_INPUT', 'Use a literal BibTeX citation key.');
  const text = corrected || formatBibEntryFromLedger(entry);
  if (!text) return null;
  const [block] = parseBibBlocks(text);
  const fields = block?.raw === text && block.key === key ? parseBibFields(text.slice(text.indexOf(',') + 1, -1)) : null;
  check(fields, 'PAPER_LEDGER_INVALID_INPUT', 'Supply one complete BibTeX data entry with the same citation key.');
  check(!/@(?:preamble|string)\b|\^\^|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/i.test(text),
    'PAPER_LEDGER_INVALID_INPUT', 'Use bibliographic text without directives or control characters.');
  for (const { value } of fields) {
    check(validBibFieldValue(value), 'PAPER_LEDGER_INVALID_INPUT', 'Unsupported or malformed TeX in bibliography field.');
  }
  return text;
}

export function maskReferenceKeys(text, path) {
  if (/\.bib$/i.test(path)) {
    let masked = '', offset = 0;
    for (const { key, body } of parseBibBlocks(text)) {
      if (!BIB_KEY.test(key)) continue;
      masked += text.slice(offset, body);
      offset = text.indexOf(',', body);
    }
    return masked + text.slice(offset);
  }
  if (!isTexSource(path)) return text;
  const { text: normalized, code } = maskTexCodeView(text);
  let masked = '', offset = 0;
  for (const m of code.matchAll(/\\\\|(\\([a-z]+)\*?(?:\s*\[[^\]]*\])*\s*\{)([^{}]+)\}/g)) {
    const [, start, command, keys] = m;
    if (!start || !KEY_COMMANDS.has(command) || !keys.split(',').every(key => BIB_KEY.test(key.trim()))) continue;
    const keyStart = m.index + start.length;
    masked += normalized.slice(offset, keyStart);
    offset = keyStart + keys.length;
  }
  return masked + normalized.slice(offset);
}

/**
 * Deterministically sync verified/user_accepted ledger entries into refs.bib without clobbering
 * existing manual entries unless an explicit correctedBibtex block is supplied.
 */
export function syncLedgerToRefsBib(existingBibText, ledgerEntries = []) {
  const baseText = typeof existingBibText === 'string' && existingBibText.trim().length > 0
    ? existingBibText
    : '% BibTeX entries maintained with REFERENCE_LEDGER.json\n';
  const blocks = parseBibBlocks(baseText);
  const blockByKey = new Map(blocks.filter(b => b.key).map(b => [b.key, b]));

  const replacements = new Map();
  const additions = [];
  const addedKeys = [];
  const updatedKeys = [];

  for (const entry of Array.isArray(ledgerEntries) ? ledgerEntries : []) {
    if (!entry || typeof entry.key !== 'string' || !entry.key.trim()) continue;
    if (entry.status !== 'verified' && entry.status !== 'user_accepted') continue;
    const key = entry.key.trim();
    const existing = blockByKey.get(key);
    const text = checkedBibEntry(entry, existing);
    if (!text || existing?.raw === text) continue;
    if (existing) {
      replacements.set(key, text);
      updatedKeys.push(key);
    } else {
      additions.push(text);
      addedKeys.push(key);
    }
  }

  let out = baseText;
  if (replacements.size > 0) {
    const ordered = [...blocks].filter(b => replacements.has(b.key)).sort((a, b) => b.start - a.start);
    for (const blk of ordered) {
      out = `${out.slice(0, blk.start)}${replacements.get(blk.key)}${out.slice(blk.end)}`;
    }
  }
  if (additions.length > 0) {
    const trimmed = out.trimEnd();
    out = `${trimmed}\n\n${additions.join('\n\n')}\n`;
  } else if (!out.endsWith('\n')) {
    out = `${out}\n`;
  }

  return {
    bibText: out,
    addedKeys,
    updatedKeys,
    syncedKeys: [...updatedKeys, ...addedKeys],
  };
}

/** Shared by the citation audit and READY; ledger counts and evidence still cover the entire pool. */
export function checkDeliveryCitations(texScan, ledger) {
  const keys = new Set([...(texScan?.citeKeys || []), ...(texScan?.deliveryKeys || [])]);
  const deliveryKeys = [...keys].sort();
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  const active = entries.filter(entry => keys.has(entry.key));
  const listed = new Set(active.map(entry => entry.key));
  const missingFromLedgerKeys = deliveryKeys.filter(key => !listed.has(key));
  const blockers = [];
  const warnings = [];
  const block = message => blockers.push({ gate: 'citation', waivable: false, message });
  for (const { file, line, problem } of texScan?.unresolvedCitations || []) {
    block(`${file}:${line} ${problem}`);
  }
  if (missingFromLedgerKeys.length) block(`Delivery keys missing from REFERENCE_LEDGER.json: ${missingFromLedgerKeys.join(', ')}`);
  for (const [status, message] of [
    ['hallucinated', 'Hallucinated citations detected (cannot be waived)'],
    ['mismatch', 'Mismatched citations remain unresolved'],
    ['unverified', 'Unverified citations in delivery'],
  ]) {
    const problems = active.filter(e => e.status === status).map(e => e.key);
    if (problems.length) block(`${message}: ${problems.join(', ')}`);
  }
  const unknown = active.filter(e => !LEDGER_STATUSES.includes(e.status));
  if (unknown.length) block(`Unknown ledger status: ${unknown.map(e => e.key).join(', ')}`);
  const accepted = active.filter(e => e.status === 'user_accepted');
  if (accepted.length) warnings.push(`Author-accepted offline references: ${accepted.map(e => e.key).join(', ')}`);
  const history = entries.filter(e => !keys.has(e.key) && (e.status === 'hallucinated' || e.status === 'mismatch'));
  if (history.length) warnings.push(`Ledger history outside delivery: ${history.map(e => `${e.key} (${e.status})`).join(', ')}`);
  return { deliveryKeys, missingFromLedgerKeys, blockers, warnings };
}

/**
 * Mechanically evaluate the READY vs DRAFT gate matrix anchored to current manuscriptDigest.
 * Enforces Paper Studio 2.0 gates (5 roles: compile + headline source facts + citation + blind referee),
 * plus diff-driven revisionScope gating on Stage 5 (v2+):
 *   - 'math' (default for v1 & any mathematical/structural revision): requires compile + headline + citation + referee
 *   - 'citation_only' (only citations/bibliography/literature context changed): requires compile + headline + citation
 *   - 'prose_only': may inherit citation evidence only from a matching READY base; no new referee required
 */
export const REVISION_SCOPES = Object.freeze(['math', 'citation_only', 'prose_only']);

export function evaluateReadinessGate({
  manuscriptDigest,
  texDigest = null,
  citationDigest = null,
  bodyDigest = null,
  base = null,
  compileSummary,
  texScan,
  headlineCheck,
  ledger,
  citationReviews = [],
  refereeReviews = [],
  waivedIssues = [],
  confirmMicroEdit = false,
  staleDiffSummary = null,
  pipeline = 'draft',
  revisionScope = 'math',
} = {}) {
  const inheritsReview = pipeline === 'polish' && (
    (revisionScope === 'citation_only' && texDigest && texDigest === base?.texDigest)
    || (revisionScope === 'prose_only' && bodyDigest && bodyDigest === base?.bodyDigest)
  );
  const effectiveScope = inheritsReview ? revisionScope : 'math';
  const blockers = [];
  const warnings = [];
  const waivedMap = new Map();
  for (const w of Array.isArray(waivedIssues) ? waivedIssues : []) {
    if (isPlainObject(w) && typeof w.issueId === 'string' && typeof w.reason === 'string' && w.reason.trim()) {
      waivedMap.set(w.issueId.trim(), w.reason.trim());
    }
  }

  // 1. TeX Compilation (NON-WAIVABLE)
  if (!compileSummary || compileSummary.ok !== true || !(compileSummary.pdfBytes > 0)) {
    blockers.push({ gate: 'compile', waivable: false, message: 'Latest manuscript has no passing TeX compilation / non-empty main.pdf' });
  } else {
    if (compileSummary.manuscriptDigest !== manuscriptDigest) {
      blockers.push({ gate: 'compile', waivable: false, message: 'Latest compilation digest does not match current manuscriptDigest; recompile required' });
    }
    if ((compileSummary.warnings?.undefinedRefs || 0) > 0) {
      blockers.push({ gate: 'compile', waivable: false, message: `Undefined references remain (${compileSummary.warnings.undefinedRefs})` });
    }
    if ((compileSummary.warnings?.undefinedCites || 0) > 0) {
      blockers.push({ gate: 'compile', waivable: false, message: `Undefined citations remain (${compileSummary.warnings.undefinedCites})` });
    }
    if ((compileSummary.warnings?.overfullBoxes || 0) > 0) {
      warnings.push(`TeX overfull hbox warnings: ${compileSummary.warnings.overfullBoxes}`);
    }
  }

  if (texScan?.forbiddenMarkers?.length > 0) {
    blockers.push({
      gate: 'compile',
      waivable: false,
      message: `Unresolved draft markers remain in manuscript (${texScan.forbiddenMarkers.length}): ${texScan.forbiddenMarkers.slice(0, 3).map(m => `${m.file}:${m.line}:${m.column} ${m.marker}`).join('; ')}`,
    });
  }

  // 2. Source Headline Fact Validity (mechanical)
  if (!headlineCheck || headlineCheck.valid !== true) {
    const bad = (headlineCheck?.invalid || []).map(x => x.ref || x.factId).join(', ');
    blockers.push({
      gate: 'source-facts',
      waivable: false,
      message: `Mounted headline facts missing or revoked in source project: ${bad || 'check failed'}`,
    });
  }

  // 3. Delivery citation verification is non-waivable, including prose-only revisions.
  const citations = checkDeliveryCitations(texScan, ledger);
  blockers.push(...citations.blockers);
  warnings.push(...citations.warnings);

  // 3b. Stage 4 / Stage 5 In-Text Citation Fidelity Audit (separate from Stage 0 bibliographic existence)
  let citationAuditStale = false;
  if (texScan?.citeKeys?.length) {
    const audits = (Array.isArray(citationReviews) ? citationReviews : [])
      .filter(r => r && (r.stage === 'audit' || (!r.stage && (r.citationDigest || r.manuscriptDigest || r.verdict))));
    const inheritsBase = effectiveScope === 'prose_only' && base.citationDigest;
    if (!audits.length && !inheritsBase) {
      citationAuditStale = Boolean(base?.citationDigest && base.citationDigest !== citationDigest);
      blockers.push({
        gate: 'citation',
        waivable: false,
        stale: citationAuditStale,
        message: 'No Stage 4 manuscript citation audit recorded (dispatch paper-citation with stage:"audit" to verify every in-text \\cite claim against sources)',
      });
    } else {
      const latestAudit = [...audits]
        .sort((a, b) => (a.round || 0) - (b.round || 0) || (a.updatedAt || 0) - (b.updatedAt || 0))
        .at(-1) ?? base;
      const openAuditMustFix = (Array.isArray(latestAudit.issues) ? latestAudit.issues : [])
        .filter(i => (i?.severity || 'must-fix') === 'must-fix');
      if (latestAudit.verdict === 'issues-found' || openAuditMustFix.length > 0) {
        blockers.push({
          gate: 'citation',
          waivable: false,
          message: `Stage 4 citation audit reported unresolved in-text citation discrepancy (${openAuditMustFix.length || 1} issue(s)); fix prose/citations and re-run paper-citation (stage:"audit")`,
        });
      }
      citationAuditStale = citationDigest
        ? latestAudit.citationDigest !== citationDigest
        : latestAudit.manuscriptDigest !== manuscriptDigest;
      if (citationAuditStale) {
        blockers.push({
          gate: 'citation',
          waivable: false,
          stale: true,
          message: 'Stage 4 citation audit is stale. Dispatch paper-citation (stage:"audit") to check changed claims and affected sources; a full audit is required if no reliable diff is available.',
        });
      }
    }
  }

  const waivedApplied = [];
  let refereeStale = false, microEdit;
  const latest = [...refereeReviews].sort((a, b) => (a.round || 0) - (b.round || 0)).at(-1);
  if (!latest) {
    if (effectiveScope === 'math') {
      blockers.push({ gate: 'referee', waivable: false, message: 'No referee review recorded for this version' });
    } else {
      warnings.push(`The ${effectiveScope} revision retains the frozen base's mathematical review.`);
    }
  } else {
    const open = computeOpenMustFixIssues(refereeReviews);
    if (latest.verdict && !consistentVerdict(latest.verdict, open.length > 0)) {
      blockers.push({ gate: 'referee', waivable: false,
        message: 'The latest referee verdict contradicts the outstanding must-fix issues. Obtain a corrected review.' });
    }
    const issueIds = [];
    for (const { id, problem } of open) {
      if (waivedMap.has(id)) waivedApplied.push({ issueId: id, reason: waivedMap.get(id), problem });
      else issueIds.push(id);
    }
    if (issueIds.length) {
      blockers.push({ gate: 'referee', waivable: true, issueIds,
        message: `Resolve the open must-fix findings ${issueIds.join(', ')}.` });
    }
    if (waivedApplied.length) {
      warnings.push(`Authorized exceptions cover ${waivedApplied.map(w => `${w.issueId} (${w.reason})`).join(', ')}.`);
    }

    refereeStale = (latest.texDigest && texDigest)
      ? latest.texDigest !== texDigest
      : latest.manuscriptDigest !== manuscriptDigest;
    if (refereeStale) {
      const unchanged = bodyDigest && bodyDigest === latest.bodyDigest;
      if (confirmMicroEdit && unchanged) {
        microEdit = { round: latest.round, reviewedTexDigest: latest.texDigest, bodyDigest, summary: staleDiffSummary };
        const prevRef = (latest.texDigest || latest.manuscriptDigest || '').slice(0, 12);
        const currRef = (texDigest || manuscriptDigest || '').slice(0, 12);
        warnings.push(`The micro-edit confirmation covers the change from ${prevRef} to ${currRef}. ${staleDiffSummary || ''}`.trim());
      } else {
        blockers.push({
          gate: 'referee',
          waivable: false,
          stale: true,
          message: unchanged
            ? 'Confirm the editorial changes with confirmMicroEdit or obtain a fresh blind review.'
            : 'The reviewed content changed or cannot be verified. Obtain a fresh blind review.',
        });
      }
    }
  }

  const stamp = blockers.length === 0 ? 'READY' : 'DRAFT';
  return {
    ready: blockers.length === 0,
    stamp,
    revisionScope: effectiveScope,
    manuscriptDigest,
    ...(texDigest ? { texDigest } : {}),
    ...(citationDigest ? { citationDigest } : {}),
    blockers,
    warnings,
    waivedApplied,
    ...(microEdit && { microEdit }),
    stale: { referee: refereeStale, citation: citationAuditStale },
  };
}

/** Render an honest DELIVERY_MANIFEST.md summarizing stamp (READY or DRAFT-vN), gates, warnings, and waivers. */
export function renderDeliveryManifest({
  paperMeta,
  version,
  gate,
  compileSummary,
  archiveInfo,
}) {
  const badge = gate.ready ? `READY (${version})` : `DRAFT-${version}`;
  const lines = [
    `# Delivery Manifest — ${paperMeta.title}`,
    '',
    `- **Paper ID**: \`${paperMeta.paperId}\``,
    `- **Version**: \`${version}\``,
    `- **Release Stamp**: **\`${badge}\`**`,
    `- **Revision scope**: \`${gate.revisionScope}\``,
    `- **Manuscript Digest**: \`${gate.manuscriptDigest}\``,
    `- **Delivered At**: ${new Date().toISOString()}`,
    `- **Sources**: ${paperMeta.sources.map(s => `${s.label} (\`${s.projectId}\`: ${s.headlineFactIds.join(', ')})`).join('; ')}`,
    '',
    '## Delivered Artifacts',
    '',
    `- \`main.pdf\`: ${compileSummary?.pdfPages ?? 0} pages, ${compileSummary?.pdfBytes ?? 0} bytes (sha256: \`${compileSummary?.pdfSha256 || 'n/a'}\`)`,
    `- \`arxiv-source.zip\`: ${archiveInfo?.bytes ?? 0} bytes, ${archiveInfo?.entries?.length ?? 0} files, includes \`.bbl\`: ${archiveInfo?.includesBbl ? 'yes' : 'no'} (sha256: \`${archiveInfo?.sha256 || 'n/a'}\`)`,
    '',
  ];

  if (gate.ready) {
    lines.push('## Gate Status: READY', '', 'All mandatory verification gates passed for the exact delivered manuscript digest.', '');
  } else {
    lines.push('## Gate Status: DRAFT (Unmet Gates)', '', 'This manuscript is delivered as a **DRAFT** and does NOT certify publication readiness. Unmet gates:', '');
    for (const b of gate.blockers) {
      lines.push(`- **[${b.gate}]** ${b.message}`);
    }
    lines.push('');
  }

  if (gate.waivedApplied?.length) {
    lines.push('## Human Overrides (Waived Issues)', '');
    for (const w of gate.waivedApplied) {
      lines.push(`- **${w.issueId}**: ${w.reason}`);
    }
    lines.push('');
  }

  if (gate.warnings?.length) {
    lines.push('## Warnings & Notes', '');
    for (const w of gate.warnings) {
      lines.push(`- ${w}`);
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
