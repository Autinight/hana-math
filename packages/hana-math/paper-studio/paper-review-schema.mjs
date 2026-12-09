// Structured review protocol (AUD-* / REF-*), citation ledger validation,
// manuscript marker/citation scanning, and mechanical READY/DRAFT gate evaluation.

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

/**
 * Validate a paper_review_submit payload for paper-auditor (AUD-*) or paper-referee (REF-*).
 * On round >= 2, enforces that every previously open issue from priorOpenIssueIds is accounted for in resolutions.
 */
export function validateReviewSubmission(roleId, payload, { priorOpenIssueIds = [] } = {}) {
  check(roleId === 'paper-auditor' || roleId === 'paper-referee', 'PAPER_REVIEW_ROLE_FORBIDDEN',
    `Only paper-auditor and paper-referee may submit structured reviews (got ${roleId})`);
  check(isPlainObject(payload), 'PAPER_REVIEW_INVALID_INPUT', 'review payload must be an object');

  const isAuditor = roleId === 'paper-auditor';
  const idPattern = isAuditor ? /^AUD-[1-9][0-9]*$/ : /^REF-[1-9][0-9]*$/;
  const prefix = isAuditor ? 'AUD' : 'REF';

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

    let factIds;
    if (isAuditor) {
      if (raw.location.factIds !== undefined && raw.location.factIds !== null) {
        check(Array.isArray(raw.location.factIds) && raw.location.factIds.length <= 32
          && raw.location.factIds.every(f => typeof f === 'string' && f.trim().length > 0),
          'PAPER_REVIEW_INVALID_INPUT', `issues[${idx}].location.factIds must be non-empty string array`);
        factIds = [...new Set(raw.location.factIds.map(f => f.trim()))];
      } else {
        factIds = [];
      }
    } else {
      // Strict JSON-Schema tool calling may auto-populate optional array fields with [] or null.
      // Reject any actual non-empty source factIds while allowing omitted / null / empty [].
      const rawFactIds = raw.location.factIds;
      const hasFactIds = Array.isArray(rawFactIds)
        ? rawFactIds.some(f => typeof f !== 'string' || f.trim().length > 0)
        : rawFactIds !== undefined && rawFactIds !== null;
      check(!hasFactIds, 'PAPER_REVIEW_INVALID_INPUT',
        'paper-referee issues must not include source factIds (blind review isolation)');
    }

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
        ...(isAuditor ? { factIds } : {}),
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

/** Scan all .tex files in a manuscript for \cite{...} keys and forbidden draft markers ([GAP:, TODO:, FIXME:). */
export function scanManuscriptTex(texFiles) {
  const citeKeys = new Set();
  const forbiddenMarkers = [];
  const markerRe = /(\[GAP:[^\]]*\]|\bTODO:|\bFIXME:)/g;
  const citeRe = /\\cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]+)\}/g;

  for (const { path: filePath, text } of texFiles) {
    if (!filePath.endsWith('.tex')) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      // Strip LaTeX line comments (unescaped %)
      const codeOnly = line.replace(/(^|[^\\])%.*$/, '$1');
      for (const m of codeOnly.matchAll(citeRe)) {
        for (const rawKey of m[1].split(',')) {
          const key = rawKey.trim();
          if (key) citeKeys.add(key);
        }
      }
      for (const m of codeOnly.matchAll(markerRe)) {
        forbiddenMarkers.push({ file: filePath, line: i + 1, marker: m[1].slice(0, 120) });
      }
    }
  }

  return {
    citeKeys: [...citeKeys].sort(),
    forbiddenMarkers,
  };
}

/** Validate and merge citation ledger updates into REFERENCE_LEDGER.json. */
export function applyLedgerUpdates(currentLedger, updates, { roleId = 'paper-citation' } = {}) {
  check(roleId === 'paper-citation' || roleId === 'paper-editor', 'PAPER_LEDGER_FORBIDDEN',
    'Only paper-citation or paper-editor may update REFERENCE_LEDGER.json');
  check(Array.isArray(updates) && updates.length > 0 && updates.length <= 200,
    'PAPER_LEDGER_INVALID_INPUT', 'entries must be a non-empty array of at most 200 items');

  const allowedStatuses = roleId === 'paper-editor' ? LEDGER_STATUSES : CITATION_AGENT_STATUSES;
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
      ...(typeof item.title === 'string' ? { title: item.title.trim() } : {}),
      ...(Array.isArray(item.authors) ? { authors: item.authors.map(a => String(a).trim()).filter(Boolean) } : {}),
      ...(typeof item.year === 'string' || Number.isSafeInteger(item.year) ? { year: String(item.year).trim() } : {}),
      ...(typeof item.venue === 'string' ? { venue: item.venue.trim() } : {}),
      ...(typeof item.arxiv === 'string' ? { arxiv: item.arxiv.trim() } : {}),
      ...(typeof item.doi === 'string' ? { doi: item.doi.trim() } : {}),
      ...(typeof item.verificationNote === 'string' ? { verificationNote: item.verificationNote.trim() } : {}),
      ...(typeof item.sourceUrl === 'string' ? { sourceUrl: item.sourceUrl.trim() } : {}),
      ...(typeof item.correctedBibtex === 'string' ? { correctedBibtex: item.correctedBibtex.trim() } : {}),
      verifiedBy: roleId,
      verifiedAt: now,
    };
    map.set(key, next);
  }

  const entries = [...map.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const countsByStatus = { verified: 0, mismatch: 0, unverified: 0, hallucinated: 0, user_accepted: 0 };
  for (const e of entries) {
    if (Object.hasOwn(countsByStatus, e.status)) countsByStatus[e.status] += 1;
  }
  return {
    ledger: { schemaVersion: 1, updatedAt: now, entries },
    countsByStatus,
  };
}

/**
 * Mechanically evaluate the READY vs DRAFT gate matrix anchored to current manuscriptDigest.
 * Enforces §7.1 hard gates + §7.2 human override (waived) and micro-edit stale confirmation.
 */
export function evaluateReadinessGate({
  manuscriptDigest,
  compileSummary,
  texScan,
  headlineCheck,
  ledger,
  auditReviews = [],
  refereeReviews = [],
  waivedIssues = [],
  confirmMicroEdit = false,
  staleDiffSummary = null,
} = {}) {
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
      message: `Unresolved draft markers remain in manuscript (${texScan.forbiddenMarkers.length}): ${texScan.forbiddenMarkers.slice(0, 3).map(m => `${m.file}:${m.line} ${m.marker}`).join('; ')}`,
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

  // 3. Citation Verification (hallucinated is NON-WAIVABLE)
  const ledgerEntries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  const ledgerByKey = new Map(ledgerEntries.map(e => [e.key, e]));
  const citedKeys = Array.isArray(texScan?.citeKeys) ? texScan.citeKeys : [];
  const missingInLedger = citedKeys.filter(k => !ledgerByKey.has(k));
  const hallucinated = ledgerEntries.filter(e => e.status === 'hallucinated');
  const mismatched = ledgerEntries.filter(e => e.status === 'mismatch');
  const unverifiedCited = citedKeys.filter(k => ledgerByKey.get(k)?.status === 'unverified');
  const userAccepted = ledgerEntries.filter(e => e.status === 'user_accepted');

  if (hallucinated.length > 0) {
    blockers.push({
      gate: 'citation',
      waivable: false,
      message: `Hallucinated citations detected (cannot be waived): ${hallucinated.map(e => e.key).join(', ')}`,
    });
  }
  if (missingInLedger.length > 0) {
    blockers.push({
      gate: 'citation',
      waivable: false,
      message: `Cited keys missing from REFERENCE_LEDGER.json: ${missingInLedger.join(', ')}`,
    });
  }
  if (mismatched.length > 0) {
    blockers.push({
      gate: 'citation',
      waivable: false,
      message: `Mismatched citations remain unresolved: ${mismatched.map(e => e.key).join(', ')}`,
    });
  }
  if (unverifiedCited.length > 0) {
    blockers.push({
      gate: 'citation',
      waivable: false,
      message: `Unverified citations used in manuscript: ${unverifiedCited.join(', ')} (verify online or mark user_accepted for print-only monographs)`,
    });
  }
  if (userAccepted.length > 0) {
    warnings.push(`Author-accepted offline references: ${userAccepted.map(e => e.key).join(', ')}`);
  }

  // 4 & 5. Auditor and Referee reviews (waivable per-issue via human override; micro-edit stale confirmation allowed)
  const checkRoleGate = (gateName, reviews) => {
    if (!reviews.length) {
      blockers.push({ gate: gateName, waivable: false, message: `No ${gateName} review recorded for this version` });
      return { stale: false, openMustFix: [], waivedApplied: [] };
    }
    const latest = [...reviews].sort((a, b) => (a.round || 0) - (b.round || 0)).at(-1);
    const stale = latest.manuscriptDigest !== manuscriptDigest;
    const openAll = computeOpenMustFixIssues(reviews);
    const openMustFix = [];
    const waivedApplied = [];
    for (const issue of openAll) {
      if (waivedMap.has(issue.id)) {
        waivedApplied.push({ issueId: issue.id, reason: waivedMap.get(issue.id), problem: issue.problem });
      } else {
        openMustFix.push(issue);
      }
    }
    if (openMustFix.length > 0) {
      blockers.push({
        gate: gateName,
        waivable: true,
        issueIds: openMustFix.map(i => i.id),
        message: `${gateName} has ${openMustFix.length} open must-fix issue(s): ${openMustFix.map(i => i.id).join(', ')}`,
      });
    }
    if (stale) {
      if (confirmMicroEdit) {
        warnings.push(`${gateName} review is stale (digest ${latest.manuscriptDigest?.slice(0, 12)} vs ${manuscriptDigest?.slice(0, 12)}), accepted by user micro-edit confirmation${staleDiffSummary ? `: ${staleDiffSummary}` : ''}`);
      } else {
        blockers.push({
          gate: gateName,
          waivable: false,
          stale: true,
          message: `${gateName} review is stale relative to current manuscriptDigest (re-review or confirm micro-edit)`,
        });
      }
    }
    if (waivedApplied.length > 0) {
      warnings.push(`${gateName} human override waived: ${waivedApplied.map(w => `${w.issueId} (${w.reason})`).join('; ')}`);
    }
    return { stale, openMustFix, waivedApplied };
  };

  const auditGate = checkRoleGate('auditor', auditReviews);
  const refereeGate = checkRoleGate('referee', refereeReviews);

  const stamp = blockers.length === 0 ? 'READY' : 'DRAFT';
  return {
    ready: blockers.length === 0,
    stamp,
    manuscriptDigest,
    blockers,
    warnings,
    waivedApplied: [...auditGate.waivedApplied, ...refereeGate.waivedApplied],
    stale: { auditor: auditGate.stale, referee: refereeGate.stale },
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
