// Managed Paper Studio subagent dispatcher built on research-sessions.mjs.
// Enforces locked per-role tool sets, pivot factIds guard (closure >= 10),
// multi-section parallel dispatch, cold-start review contracts with Round 2+
// open issues + Author Response + unified diff, and round budget limits.
import { randomUUID } from 'node:crypto';
import { hashRequestPayload } from '../idempotency-store.mjs';
import {
  PAPER_DISPATCH_ROLE_MAP,
  checkPaperFileAccess,
  paperRoleToolNames,
} from './paper-roles.mjs';
import { isFrozenVersionStatus, isReadyBaselineStatus, normalizeRelativePaperPath, OUTLINE_PENDING_MARKER, parseVersionNumber, validateVersion } from './paper-store.mjs';
import { line } from '../messages.mjs';
import {
  assertBlindText, assignmentPrompt, blindVisible, checkupMode, citationPrompt, diagnosisPath,
  publicBrief, readerPrompt, refereePrompt, revisionPrompt, writerPrompt,
} from './paper-messages.mjs';
import {
  REVISION_SCOPES,
  computeOpenMustFixIssues,
  draftMarkers,
} from './paper-review-schema.mjs';
import { isTexSource } from './paper-citation-context.mjs';
import { matchingSourceFacts } from './paper-source-reader.mjs';
import { loadVersionReviews } from './paper-tools.mjs';
import { ensurePaperRoleFullToolMode } from './paper-editor-session.mjs';
import { formatPaperSubagentTitle } from '../session-naming.mjs';

export const DRAFT_REVIEW_ROUND_LIMITS = Object.freeze({
  citation: 2,
  referee: 2,
});

export const POLISH_REVIEW_ROUND_LIMITS = Object.freeze({
  citation: 2,
  referee: 2,
});

const DEFAULT_SUBAGENT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_PARALLEL_ITEMS = 8;

const isReview = spec => spec?.role === 'referee' || (spec?.role === 'citation' && spec.stage === 'audit');
const nextRound = reviews => (reviews.at(-1)?.round || 0) + 1;

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(code, message, extra = {}) {
  const err = new Error(message || code);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function check(ok, code, message, extra) {
  if (!ok) throw fail(code, message, extra);
}

/**
 * Compute a compact, deterministic line-level unified diff between two { [relPath]: text } maps.
 * Uses Myers-free LCS/context hunking bounded cleanly for prompt injection.
 */
function diffDetails(beforeFiles = {}, afterFiles = {}, { maxChars = 48 * 1024 } = {}) {
  const before = isPlainObject(beforeFiles) ? beforeFiles : {};
  const after = isPlainObject(afterFiles) ? afterFiles : {};
  const allPaths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const hunks = [], changedFiles = [];

  for (const filePath of allPaths) {
    const oldText = typeof before[filePath] === 'string' ? before[filePath] : '';
    const newText = typeof after[filePath] === 'string' ? after[filePath] : '';
    if (oldText === newText && Object.hasOwn(before, filePath) === Object.hasOwn(after, filePath)) continue;
    changedFiles.push(filePath);

    const a = oldText ? oldText.split(/\r?\n/) : [];
    const b = newText ? newText.split(/\r?\n/) : [];

    // Find common prefix and suffix to keep diff tight and deterministic
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < (a.length - prefix) && suffix < (b.length - prefix)
      && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
      suffix += 1;
    }

    const aChanged = a.slice(prefix, a.length - suffix);
    const bChanged = b.slice(prefix, b.length - suffix);
    const ctxStart = Math.max(0, prefix - 2);
    const ctxPre = a.slice(ctxStart, prefix);
    const ctxPost = a.slice(a.length - suffix, Math.min(a.length, a.length - suffix + 2));

    const lines = [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -${ctxStart + 1},${ctxPre.length + aChanged.length + ctxPost.length} +${ctxStart + 1},${ctxPre.length + bChanged.length + ctxPost.length} @@`,
      ...ctxPre.map(l => ` ${l}`),
      ...aChanged.map(l => `-${l}`),
      ...bChanged.map(l => `+${l}`),
      ...ctxPost.map(l => ` ${l}`),
    ];
    hunks.push(lines.join('\n'));
  }

  const joined = hunks.join('\n\n');
  const complete = joined.length <= maxChars;
  const diff = complete ? joined || '(no textual diff in manuscript/)'
    : `${joined.slice(0, maxChars)}\n... [diff truncated at ${maxChars} chars]`;
  return { diff, complete, changedFiles };
}

export function computeUnifiedDiff(beforeFiles, afterFiles, options = {}) {
  const { diff, complete, changedFiles } = diffDetails(beforeFiles, afterFiles, options);
  return options.requireComplete && (!changedFiles.length || !complete) ? null : diff;
}

export function computeVersionManuscriptDiff(base, current) {
  return { baseVersion: base.version, version: current.version, ...diffDetails(base.manuscript, current.manuscript) };
}

export async function draftSetup(store, paperId) {
  const [outline, ledger] = await Promise.all([
    store.readText(paperId, 'OUTLINE.md'),
    store.readJson(paperId, 'REFERENCE_LEDGER.json'),
  ]);
  return {
    outline: !outline.includes(OUTLINE_PENDING_MARKER) && Boolean(outline.replace(/^#\s.*$/m, '').trim()),
    citation: Number.isSafeInteger(ledger.preDraftCompletedAt) && ledger.preDraftCompletedAt > 0,
  };
}

export async function readingDiagnosis(store, paperId, status, mode = checkupMode(status)) {
  const { version } = status;
  const file = diagnosisPath(version, mode);
  const data = await store.readJson(paperId, file).catch(() => null);
  return data?.mode === mode && (!data.version || data.version === version)
    && typeof data.summary === 'string' && data.summary.trim() && Array.isArray(data.issues)
    ? { file, data } : null;
}

export async function priorDiagnosis(store, paperId, baseVersion) {
  if (!baseVersion) return null;
  const base = await store.readVersionStatus(paperId, baseVersion).catch(() => null);
  return isReadyBaselineStatus(base) ? readingDiagnosis(store, paperId, base) : null;
}

export function reviewLimits(pipeline) {
  return pipeline === 'polish' ? POLISH_REVIEW_ROUND_LIMITS : DRAFT_REVIEW_ROUND_LIMITS;
}

function writerScope(version, files, parallel, fileKey) {
  const dir = `versions/${version}/manuscript/`;
  const assignedFiles = new Set((files || []).map(raw => {
    const file = normalizeRelativePaperPath(raw.trim());
    if (file === 'NOTATION.md' || file.startsWith(dir)) return file;
    check(!file.startsWith('versions/'), 'PAPER_DISPATCH_INVALID_INPUT', 'Select files in the working version.');
    return dir + file.replace(/^manuscript\//, '');
  }));
  for (const file of assignedFiles) {
    const access = checkPaperFileAccess('paper-writer', 'write', file, version);
    check(access.ok, 'PAPER_DISPATCH_INVALID_INPUT', access.reason);
  }
  return { activeVersion: version, assignedFiles, parallel, fileKey };
}

function checkWriters(first, second) {
  const [specific, other] = first.assignedFiles.size ? [first, second] : [second, first];
  const overlap = specific.assignedFiles.size
    ? [...specific.assignedFiles].some(file =>
      checkPaperFileAccess('paper-writer', 'write', file, other.activeVersion, other, other.fileKey).ok)
    : first.activeVersion === second.activeVersion || (!first.parallel && !second.parallel);
  check(!overlap, 'PAPER_DISPATCH_FILE_CONFLICT',
    'Assign disjoint files to concurrent writers. An unrestricted writer needs exclusive access.');
}

function writingTask(spec, pipeline, files, started) {
  // T41 reserves stage for Citation. Prefer the Editor's concrete assignment
  // and the actual files, with a local change as the default on revisions.
  if (/skeleton|statements?[- ]only|骨架/i.test(spec.task)) return 'paperSkeleton';
  if (/fill (?:in )?.*proof|replace .*placeholder|PROOF_TODO|补.*证明/i.test(spec.task)) return 'paperProofs';
  if (/overview|introduction.*abstract|abstract.*introduction|总览/i.test(spec.task)
    || files.some(path => path.endsWith('/sections/introduction.tex'))) return 'paperOverview';
  if (pipeline === 'polish' || /fix|repair|revise|patch|修|改/i.test(spec.task)) return 'paperRevision';
  if (!started) return 'paperSkeleton';
  return /\bproofs?\b|证明/i.test(spec.task) ? 'paperProofs' : 'paperRevision';
}

export function withPaperVersion(store, paperId, requested, run) {
  return store.withDelivery(paperId, async writes => {
    const meta = await store.readPaperMeta(paperId);
    const { currentVersion, latestVersion } = meta;
    const candidate = requested ? validateVersion(requested) : latestVersion || currentVersion || 'v1';
    const selected = await store.readVersionStatus(paperId, candidate);
    const interrupted = isReadyBaselineStatus(selected) && latestVersion === candidate
      && (!currentVersion || parseVersionNumber(currentVersion) < parseVersionNumber(candidate));
    const ver = requested || interrupted ? candidate : currentVersion || candidate;
    const status = ver === candidate ? selected : await store.readVersionStatus(paperId, ver);
    return run({ meta, ver, status, interrupted, latest: candidate === latestVersion ? selected : null }, writes);
  });
}

export function openRevision(store, { paperId }, args, prepareDelivery) {
  return withPaperVersion(store, paperId, null, async (target, writes) => {
    if (target.interrupted) {
      const recovery = await prepareDelivery?.(target, writes);
      check(recovery?.promoted, 'PAPER_POLISH_REQUIRES_READY',
        `Recheck the frozen delivery for ${target.ver} before opening a revision.`);
      target.meta = await store.readPaperMeta(paperId);
    }
    return revisionPlan(store, target, args, writes);
  });
}

async function isExhaustedDraft(store, paperId, status) {
  if (!status || !['DRAFT', 'IN_PROGRESS'].includes(status.status) || isFrozenVersionStatus(status)) return false;
  const limits = reviewLimits(status.pipeline || 'draft');
  const [refReviews, citReviews] = await Promise.all([
    loadVersionReviews(store, paperId, status.version, 'referee').catch(() => []),
    loadVersionReviews(store, paperId, status.version, 'citation').catch(() => []),
  ]);
  if (status.status === 'DRAFT') {
    return refReviews.length >= limits.referee || citReviews.length >= limits.citation;
  }
  const refExhausted = refReviews.length >= limits.referee
    && (computeOpenMustFixIssues(refReviews).length > 0
      || ['major-revision', 'reject'].includes(refReviews.at(-1)?.verdict));
  const latestCit = citReviews.at(-1);
  const citExhausted = citReviews.length >= limits.citation
    && (latestCit?.verdict === 'issues-found'
      || (Array.isArray(latestCit?.issues) && latestCit.issues.some(i => (i?.severity || 'must-fix') === 'must-fix')));
  return refExhausted || citExhausted;
}

async function revisionPlan(store, { meta, status: base, latest }, args, writes) {
  const { paperId, currentVersion, latestVersion } = meta;
  let baseVersion = currentVersion;
  let baseStatus = base;
  const latestExhausted = await isExhaustedDraft(store, paperId, latest);
  // Reopen an already-open polish version cleanly unless it has itself exhausted its review budget.
  if (latest && !isFrozenVersionStatus(latest) && latest.pipeline === 'polish' && latest.baseVersion && !latestExhausted) {
    const matchesReadyBase = baseVersion && latestVersion !== baseVersion
      && isReadyBaselineStatus(baseStatus) && latest.baseVersion === baseVersion;
    let matchesExhaustedDraft = false;
    if (!matchesReadyBase && (!baseVersion || parseVersionNumber(latest.baseVersion) >= parseVersionNumber(baseVersion))) {
      const priorBase = await store.readVersionStatus(paperId, latest.baseVersion).catch(() => null);
      matchesExhaustedDraft = await isExhaustedDraft(store, paperId, priorBase);
    }
    if (matchesReadyBase || matchesExhaustedDraft) {
      const plan = await store.readPolishPlan(paperId, latestVersion);
      check(plan, 'PAPER_META_INVALID', `Cannot reopen ${latestVersion} without its saved revision plan.`);
      return { meta, version: latestVersion, alreadyOpen: true, plan };
    }
  }
  // Break Round-2 review budget deadlock: if the latest DRAFT/polish version exhausted its
  // review budget (cannot be promoted to READY and cannot run another review round),
  // allow opening a fresh polish/revision version from that version.
  if (latestExhausted && (!(baseVersion && isReadyBaselineStatus(baseStatus)) || latest.pipeline === 'polish')) {
    baseVersion = latest.version;
    baseStatus = latest;
  }
  const exhaustedDraft = latestExhausted && baseVersion === latest?.version;
  check(baseVersion && (isReadyBaselineStatus(baseStatus) || exhaustedDraft), 'PAPER_POLISH_REQUIRES_READY',
    'A guided revision needs a current frozen READY version.');
  const theme = ['structure', 'prose', 'custom'].includes(args.theme) ? args.theme : 'structure';
  const plan = {
    schemaVersion: 2,
    theme, baseVersion,
    revisionScope: REVISION_SCOPES.includes(args.revisionScope)
      ? args.revisionScope : theme === 'prose' ? 'prose_only' : 'math',
    instructions: args.instructions || '',
    priorDiagnosisFile: (await readingDiagnosis(store, paperId, baseStatus))?.file ?? null,
    createdAt: Date.now(),
    goals: [],
  };
  const { version } = await writes.createVersion(paperId, { pipeline: 'polish', baseVersion, polishPlan: plan });
  return { meta, version, alreadyOpen: false, plan };
}

/**
 * Create the managed Paper Studio subagent dispatcher.
 *
 * Options:
 * - sessions: createResearchSessions(sdk) instance (or test double with start(input) -> { done, stop, snapshot })
 * - profiles: profileService(sdk) instance (resolves saved role model & thinkingLevel)
 * - paperStore: createPaperStore instance
 * - bindings: createPaperBindings instance
 * - resolveRoleSelection: optional async (roleId) => { agentId, model, thinkingLevel? } override
 * - sourceReader: resolve pivots across mounted projects and pinned proofs.
 * - timeoutMs: per-subagent timeout (default 10m)
 */
export function createPaperDispatch({
  sdk = null,
  sessions,
  profiles = null,
  paperStore,
  bindings,
  resolveRoleSelection = null,
  sourceReader = null,
  prepareDelivery = null,
  timeoutMs = DEFAULT_SUBAGENT_TIMEOUT_MS,
} = {}) {
  check(sessions && typeof sessions.start === 'function', 'PAPER_DISPATCH_INVALID_CONFIG', 'sessions service required');
  check(paperStore && bindings, 'PAPER_DISPATCH_INVALID_CONFIG', 'paperStore and bindings required');

  const activeRuns = new Map();
  const startingReviews = new Set();
  const runRecords = new Map();
  const MAX_RUN_HISTORY = 200;

  function rememberRun(record) {
    runRecords.set(record.runId, record);
    while (runRecords.size > MAX_RUN_HISTORY) {
      let oldestKey = null;
      for (const [k, rec] of runRecords) {
        if (rec.state !== 'running') { oldestKey = k; break; }
      }
      if (!oldestKey) break;
      runRecords.delete(oldestKey);
    }
  }

  async function resolveSelection(roleId, toolNames) {
    if (typeof resolveRoleSelection === 'function') {
      const sel = await resolveRoleSelection(roleId);
      if (profiles && sel?.agentId) {
        await ensurePaperRoleFullToolMode(profiles, roleId, sel.agentId, toolNames);
      }
      return sel;
    }
    check(profiles && typeof profiles.getRoleModel === 'function', 'PAPER_ROLE_NOT_CONFIGURED',
      `Role ${roleId} cannot be resolved without profile service`);
    const info = await profiles.getRoleModel(roleId);
    await ensurePaperRoleFullToolMode(profiles, roleId, info.agentId, toolNames);
    await profiles.syncRolePrompts?.({ roles: [roleId] }).catch(() => null);
    let thinkingLevel = typeof info.thinkingLevel === 'string' && info.thinkingLevel ? info.thinkingLevel : undefined;
    if (!thinkingLevel) {
      try {
        if (typeof profiles.get === 'function') {
          const snap = await profiles.get('role', roleId);
          if (typeof snap?.thinkingLevel === 'string' && snap.thinkingLevel) thinkingLevel = snap.thinkingLevel;
        }
      } catch {
        // Optional thinkingLevel read
      }
    }
    return {
      agentId: info.agentId,
      model: info.model,
      ...(thinkingLevel ? { thinkingLevel } : {}),
    };
  }

  async function citationRecheck(paperId, version, status, prior, current) {
    let before, digest;
    if (prior) {
      if (prior.verdict !== 'pass' || !prior.snapshotHash) return null;
      before = await paperStore.readJson(paperId, `versions/${version}/reviews/snapshot-citation.json`).catch(() => null);
      if (!before || hashRequestPayload(before) !== prior.snapshotHash) return null;
      digest = prior.citationDigest;
    } else if (status.baseVersion) {
      const base = await paperStore.readVersionStatus(paperId, status.baseVersion);
      if (!isReadyBaselineStatus(base) || !base.citationDigest) return null;
      const source = await paperStore.computeManuscriptDigest(paperId, base.version, { includeCitationSources: true });
      if (source.citationDigest !== base.citationDigest) return null;
      before = source.citationSources;
      digest = base.citationDigest;
    } else return null;

    if (digest === current.citationDigest) return null;
    const diff = computeUnifiedDiff(before, current.citationSources, { requireComplete: true });
    const baseline = prior ? `${version}, round ${prior.round}` : status.baseVersion;
    return diff && { baseline, completeDiff: diff };
  }

  function outstanding(paperId, version) {
    return [...activeRuns.values()].map(run => run.record)
      .filter(r => r.paperId === paperId && r.version === version);
  }

  async function pivots(sources, ids) {
    if (!ids?.length) return [];
    const { nodes } = await sourceReader.computeClosure(sources);
    const selected = new Set();
    for (const id of new Set(ids)) {
      const matches = matchingSourceFacts(nodes, id);
      check(matches.length, 'PAPER_DISPATCH_PIVOT_FACTS_REQUIRED', 'Select pivotal Facts from the mounted sources.');
      for (const node of matches) selected.add(node);
    }
    return sources.map(source => ({
      source,
      factIds: [...selected].filter(n => n.projectId === source.projectId && n.artifactId === source.artifactId)
        .map(n => n.ref),
    })).filter(row => row.factIds.length);
  }

  async function blindAssignment(meta, status, spec, round, prior) {
    const { paperId } = meta;
    const { version, baseVersion } = status;
    const [snapshot, originalBrief] = await Promise.all([
      paperStore.computeManuscriptDigest(paperId, version, { includeManuscript: true }),
      paperStore.readText(paperId, 'BRIEF.md').catch(() => ''),
    ]);
    for (const [path, text] of Object.entries(snapshot.manuscript)) assertBlindText(meta, text, path);
    const brief = publicBrief(meta, originalBrief, spec.role);
    if (spec.role === 'reader') {
      const mode = spec.mode || (isFrozenVersionStatus(status) ? checkupMode(status) : 'skeleton-check');
      const [style, previous] = await Promise.all([
        paperStore.readText(paperId, 'STYLE_GUIDE.md'),
        mode === 'post-revision-checkup' ? priorDiagnosis(paperStore, paperId, baseVersion) : null,
      ]);
      assertBlindText(meta, style);
      const priorDiagnosisPath = previous && blindVisible(meta, JSON.stringify(previous.data)) ? previous.file : null;
      const body = readerPrompt({ version, mode, brief, baseVersion, priorDiagnosisPath });
      return { body, mode, diagnosisPath: diagnosisPath(version, mode), priorDiagnosisPath };
    }

    const [build, previous] = await Promise.all([
      paperStore.readJson(paperId, `versions/${version}/builds/latest/summary.json`).catch(() => null),
      round > 1 ? paperStore.readJson(paperId,
        `versions/${version}/reviews/snapshot-referee-round-${round - 1}.json`).catch(() => null) : null,
    ]);
    const diagnostics = build?.manuscriptDigest === snapshot.digest ? JSON.stringify({
      ok: build.ok === true, pages: Number.isInteger(build.pdfPages) ? build.pdfPages : undefined,
      undefinedRefs: build.warnings?.undefinedRefs, undefinedCites: build.warnings?.undefinedCites,
      overfullBoxes: build.warnings?.overfullBoxes, errors: build.errors?.length,
    }) : null;
    let comparison = null;
    if (previous?.runId && previous.runId === prior.at(-1)?.runId
      && isPlainObject(previous.files) && Object.values(previous.files).every(text => typeof text === 'string')) {
      for (const [path, text] of Object.entries(previous.files)) assertBlindText(meta, text, path);
      comparison = diffDetails(previous.files, snapshot.manuscript);
    }
    const blindParts = [brief, diagnostics, spec.authorResponse];
    if (round > 1) {
      for (const review of prior) {
        for (const issue of review.issues || []) blindParts.push(issue.id);
      }
      for (const issue of computeOpenMustFixIssues(prior)) {
        const { quote, ...location } = issue.location;
        assertBlindText(meta, quote, location.file);
        blindParts.push(JSON.stringify({ id: issue.id, category: issue.category, location, problem: issue.problem, suggestion: issue.suggestion }));
      }
    }
    return {
      body: refereePrompt({ version, round, brief, diagnostics, prior, authorResponse: spec.authorResponse, comparison }),
      blindParts,
      reviewDigest: snapshot.texDigest,
      manuscript: snapshot.manuscript,
    };
  }

  async function prepare(meta, status, spec, writer) {
    const { paperId } = meta;
    const { version, pipeline } = status;
    const { task, role, section } = spec;
    const stage = role === 'citation' ? spec.stage : null;
    check(role !== 'citation' || ['audit', 'pre_draft', 'revision'].includes(stage),
      'PAPER_DISPATCH_INVALID_INPUT', 'Select the citation stage for this assignment.');
    const reviewing = isReview(spec);
    const editsVersion = reviewing || role === 'writer' || stage === 'pre_draft';
    if (editsVersion) {
      check(!isFrozenVersionStatus(status), 'PAPER_VERSION_FROZEN',
        `Cannot dispatch ${role} onto frozen READY version ${version}`);
    }
    check(reviewing || spec.round == null, 'PAPER_DISPATCH_INVALID_INPUT', 'Only a review or a citation audit takes a round.');
    const prior = reviewing ? await loadVersionReviews(paperStore, paperId, version, role) : [];
    const round = reviewing ? nextRound(prior) : null;
    if (reviewing) {
      const limit = reviewLimits(pipeline)[role];
      check(round <= limit && (spec.round == null || spec.round <= limit), 'PAPER_REVIEW_BUDGET_EXHAUSTED',
        `The review limit for ${role} on ${version} has been reached.`, { role, version, limit });
      check(spec.round == null || spec.round === round, 'PAPER_DISPATCH_INVALID_INPUT',
        `Use round ${round} of the ${role} review for ${version}.`);
    }

    let assignment;
    if (role === 'writer') {
      if (pipeline === 'draft') {
        const ready = await draftSetup(paperStore, paperId);
        check(ready.outline, 'PAPER_STAGE0_OUTLINE_REQUIRED', 'Write a substantive outline before assigning a writer.');
        check(ready.citation, 'PAPER_STAGE0_CITATION_REQUIRED', 'Obtain a pre-draft citation record before assigning a writer.');
        check(!(meta.closureSize >= 10) || spec.factIds?.length, 'PAPER_DISPATCH_PIVOT_FACTS_REQUIRED',
          'Select the pivotal Facts for this writing assignment.', { totalFacts: meta.closureSize });
      }
      const { parallel, assignedFiles } = writer;
      const files = [...assignedFiles];
      const started = parallel || pipeline === 'polish' || (await paperStore.listFiles(paperId, `versions/${version}/manuscript`))
        .includes(`versions/${version}/manuscript/main.tex`);
      const assignmentType = parallel && pipeline === 'draft' ? 'paperProofs' : writingTask(spec, pipeline, files, started);
      const body = writerPrompt({ version, section, files, assignment: assignmentType, parallel });
      assignment = { body, assignedFiles, parallel };
    } else if (role === 'citation') {
      let current, recheck;
      if (stage === 'audit') {
        current = await paperStore.computeManuscriptDigest(paperId, version, { includeCitationSources: true });
        // Missing baseline evidence calls for a full audit of the current text.
        recheck = await citationRecheck(paperId, version, status, prior.at(-1), current).catch(() => null);
      }
      assignment = { body: citationPrompt(stage, round, recheck), recheckDigest: current?.citationDigest };
    } else {
      assignment = await blindAssignment(meta, status, spec, round, prior);
    }

    const selected = role === 'writer' || role === 'citation' ? await pivots(meta.sources, spec.factIds) : [];
    const prompt = assignmentPrompt({ meta, version, pipeline, task, shortRole: role, pivots: selected, body: assignment.body, blindParts: assignment.blindParts });
    return { ...assignment, prompt, stage, round, prior, editsVersion };
  }

  // The binding owns the receipt. Older files at the same path and the
  // subagent's final prose cannot confirm this run's review or diagnosis.
  async function delivery(record, assignment, receipt, status, outcome) {
    const { paperId, version, shortRole, stage, round, mode } = record;
    const missing = recordType => line('paperMissing', { role: shortRole, recordType, version });
    if (shortRole === 'reader') {
      const diagnosis = receipt.files.has(assignment.diagnosisPath)
        && await readingDiagnosis(paperStore, paperId, status, mode);
      return { finalText: diagnosis ? line('paperReaderReturn', {
        version, diagnosisPath: diagnosis.file, summary: diagnosis.data.summary,
      }) : missing('reading diagnosis') };
    }
    if (shortRole === 'referee') {
      const review = receipt.review;
      if (!review) return { finalText: missing('blind review') };
      // Preserve the reviewed bytes, including when a later edit preceded the return.
      await paperStore.writeJson(paperId, `versions/${version}/reviews/snapshot-referee-round-${round}.json`,
        { runId: record.runId, files: assignment.manuscript }).catch(() => {});
      const open = computeOpenMustFixIssues([...assignment.prior, review]).map(i => i.id);
      const gaps = review.issues.filter(i => i.isSourceGraphGap).map(i => i.id);
      const text = line('paperRefereeReturn', { version, round, verdict: review.verdict, issueIdsOrNone: open.join(', ') || 'none' });
      return {
        reviewSummary: {
          round, verdict: review.verdict, openMustFixCount: open.length, openMustFixIds: open,
          sourceGraphGapDetected: gaps.length > 0, sourceGraphGapIds: gaps,
        },
        finalText: gaps.length ? text + '\n' + line('paperSuspectGap', { issueIds: gaps.join(', ') }) : text,
      };
    }

    const { baseVersion } = status;
    const baseVersionDiff = baseVersion
      ? await Promise.all([baseVersion, version].map(v => paperStore.computeManuscriptDigest(paperId, v, { includeManuscript: true })))
        .then(([base, current]) => computeVersionManuscriptDiff(base, current))
        .catch(() => ({ version, baseVersion, complete: false })) : null;
    const result = baseVersionDiff ? { baseVersionDiff } : {};
    const text = [];
    if (shortRole === 'citation') {
      const ledger = receipt.ledger;
      if (stage === 'audit') {
        const audit = ledger?.audit;
        result.citationAuditSummary = audit ? {
          recorded: true, round, verdict: audit.verdict, openMustFixCount: audit.openMustFixCount,
          citedKeyCount: audit.citedKeys.length,
        } : { recorded: false, round };
        text.push(audit ? line('paperAuditReturn', {
          version, round, auditVerdict: audit.verdict,
          findings: [...audit.issues.map(i => i.problem), ...audit.citationBlockers.map(b => b.message)].join(', ')
            || (audit.verdict === 'issues-found' ? audit.summary : 'none'),
        }) : missing('citation audit'));
      } else {
        text.push(ledger?.stage === stage ? line('paperEntriesReturn', {
          version, stage, countsByStatus: JSON.stringify(ledger.countsByStatus),
        }) : missing('ledger update'));
      }
    } else {
      const files = [...receipt.files];
      let buildState = 'pending combined build';
      if (!assignment.parallel) {
        const build = await paperStore.readJson(paperId, `versions/${version}/builds/latest/summary.json`).catch(() => null);
        const current = build && await paperStore.computeManuscriptDigest(paperId, version);
        buildState = build && build.manuscriptDigest === current.digest ? (build.ok ? 'passed' : 'failed') : 'unconfirmed';
      }
      text.push(line('paperWriterReturn', {
        version, files: files.join(', ') || 'none recorded', buildState, writerReport: outcome.finalText || '',
      }).trimEnd());
      for (const file of files.filter(isTexSource)) {
        const current = await paperStore.readText(paperId, file);
        for (const marker of draftMarkers(file, current)) text.push(line('paperMarker', marker));
      }
    }
    if (baseVersionDiff && !baseVersionDiff.complete) text.push(line('paperDiffIncomplete', { baseVersion }));
    return { ...result, finalText: text.join('\n') };
  }

  /** Bind the assignment, then deliver only evidence from this run. */
  async function dispatchOne(editorBinding, spec, ctx = null, { asyncMode = false, writer = null } = {}) {
    check(isPlainObject(spec) && typeof spec.role === 'string' && Object.hasOwn(PAPER_DISPATCH_ROLE_MAP, spec.role),
      'PAPER_DISPATCH_INVALID_ROLE', `Unknown dispatch role: ${spec?.role}`);
    check(typeof spec.task === 'string' && spec.task.trim().length > 0,
      'PAPER_DISPATCH_INVALID_INPUT', 'task must be a non-empty string');

    const shortRole = spec.role;
    const roleId = PAPER_DISPATCH_ROLE_MAP[shortRole];
    const paperId = editorBinding.paperId;
    const meta = await paperStore.readPaperMeta(paperId);
    const version = spec.version || editorBinding.activeVersion || meta.latestVersion || 'v1';
    const versionStatus = await paperStore.readVersionStatus(paperId, version);
    const pipeline = versionStatus.pipeline || 'draft';

    if (shortRole === 'writer' && !writer) writer = writerScope(version, spec.files, false, await paperStore.fileKey(paperId));
    const assignment = await prepare(meta, versionStatus, spec, writer);
    const { prompt, stage: citationStage, round: effectiveRound, mode } = assignment;
    const toolNames = paperRoleToolNames(roleId, assignment);
    const selection = await resolveSelection(roleId, toolNames);
    const receipt = { files: new Set() };
    const pending = outstanding(paperId, version).filter(r => r.shortRole === shortRole);
    if (effectiveRound) {
      const key = [paperId, version, shortRole, effectiveRound].join('/');
      check(!startingReviews.has(key) && !pending.some(r => r.round === effectiveRound),
        'PAPER_DISPATCH_INVALID_INPUT', 'This review round is already in progress.');
      startingReviews.add(key);
      try {
        const prior = await loadVersionReviews(paperStore, paperId, version, shortRole);
        check(nextRound(prior) === effectiveRound,
          'PAPER_DISPATCH_INVALID_INPUT', 'This review round was already submitted.');
        await paperStore.assertEditable(paperId, version);
      } finally {
        startingReviews.delete(key);
      }
    } else if (assignment.editsVersion) {
      await paperStore.assertEditable(paperId, version);
    }
    if (writer) {
      for (const active of activeRuns.values()) {
        if (active.record.paperId === paperId && active.writer) checkWriters(writer, active.writer);
      }
    }
    if (mode) check(!pending.some(r => r.mode === mode),
      'PAPER_DISPATCH_INVALID_INPUT', 'This reading is already in progress.');
    const runId = `prun-${randomUUID().slice(0, 12)}`;
    const cwd = paperStore.absolutePath(paperId);
    const kind = `math-paper:${paperId}:${roleId}:${runId}`;
    let boundSessionPath = null;

    const sessionTitle = formatPaperSubagentTitle({
      shortRole,
      roleId,
      paperId,
      section: shortRole === 'writer' ? spec.section : null,
      round: effectiveRound,
      sourceProjectId: ['reader', 'referee'].includes(shortRole) ? null : meta.sources[0].projectId,
    });
    const handle = sessions.start({
      role: roleId,
      selection,
      cwd,
      kind,
      ...(sessionTitle ? { title: sessionTitle } : {}),
      toolNames,
      prompt,
      deadlineAt: Date.now() + timeoutMs,
      onBound: async bound => {
        boundSessionPath = bound.sessionPath;
        bindings.register({
          sessionPath: bound.sessionPath,
          sessionId: bound.sessionId,
          paperId,
          roleId,
          activeVersion: version,
          runId,
          round: effectiveRound,
          pipeline,
          recheckDigest: assignment.recheckDigest,
          reviewDigest: assignment.reviewDigest,
          stage: citationStage,
          mode,
          diagnosisPath: assignment.diagnosisPath,
          priorDiagnosisPath: assignment.priorDiagnosisPath,
          assignedFiles: assignment.assignedFiles,
          parallel: assignment.parallel,
          receipt,
        });
        return { ok: true };
      },
    });

    const run = {
      runId, role: roleId, shortRole, version,
      ...(citationStage ? { stage: citationStage } : {}),
      ...(mode ? { mode } : {}),
      ...(shortRole === 'writer' && spec.section ? { section: spec.section } : {}),
      ...(effectiveRound ? { round: effectiveRound } : {}),
    };
    const record = {
      ...run, paperId, state: 'running', startedAt: Date.now(),
      endedAt: null, result: null, stopRequested: false,
    };
    rememberRun(record);

    // Reserve the run before awaiting task registration. A refused session
    // start leaves no Host task waiting for a result.
    const registration = (async () => {
      if (!asyncMode || !sdk?.tasks?.create || !ctx?.callToken) return;
      const label = [`Paper ${shortRole}`, run.section, run.round && `R${run.round}`].filter(Boolean).join(' · ');
      try {
        const task = await sdk.tasks.create({
          scope: 'session', callToken: ctx.callToken, label, delivery: 'next-step',
          metadata: { paperId, roleId, ...run },
        });
        if (task?.taskId) record.taskId = task.taskId;
      } catch {
        // The Editor can still retrieve the result using the run ID.
      }
    })();

    const finalizePromise = (async () => {
      let outcome;
      try {
        const returned = await handle.done;
        const state = returned?.state || 'unknown';
        outcome = state === 'completed'
          ? { ok: true, state, ...await delivery(record, assignment, receipt, versionStatus, returned) }
          : { ok: false, state, error: returned?.error || 'PAPER_DISPATCH_FAILED' };
      } catch (error) {
        outcome = { ok: false, state: 'failed', error: error.code || 'PAPER_DISPATCH_FAILED' };
      } finally {
        if (boundSessionPath) bindings.unregister(boundSessionPath);
      }
      await registration;
      const { taskId } = record;
      const result = { ...run, ...(taskId ? { taskId } : {}), ...outcome };
      if (record.state !== 'stopped') {
        record.state = outcome.state;
        record.endedAt = Date.now();
      }
      record.result = result;
      activeRuns.delete(runId);
      if (taskId && !record.stopRequested && !record.taskSettled) {
        record.taskSettled = true;
        if (result.ok) await sdk.tasks.complete?.(taskId, result).catch(() => {});
        else await sdk.tasks.fail?.(taskId, result.error).catch(() => {});
      }
      return result;
    })();

    activeRuns.set(runId, { handle, record, writer, promise: finalizePromise });
    if (!asyncMode) return finalizePromise;
    await registration;
    return {
      ok: true, async: true, status: 'running', ...run,
      ...(record.taskId ? { taskId: record.taskId } : {}),
    };
  }

  function formatRunSummary(rec) {
    return {
      runId: rec.runId,
      ...(rec.taskId ? { taskId: rec.taskId } : {}),
      role: rec.role,
      shortRole: rec.shortRole,
      version: rec.version,
      ...(rec.section ? { section: rec.section } : {}),
      ...(rec.round ? { round: rec.round } : {}),
      status: rec.state,
      startedAt: rec.startedAt,
      endedAt: rec.endedAt,
      elapsedMs: (rec.endedAt ?? Date.now()) - rec.startedAt,
      ...(rec.result?.reviewSummary ? { reviewSummary: rec.result.reviewSummary } : {}),
      ...(rec.mode ? { mode: rec.mode } : {}),
      ...(rec.stage ? { stage: rec.stage } : {}),
    };
  }

  function requirePaperRun(paperId, runId) {
    check(typeof runId === 'string' && runId.trim().length > 0, 'PAPER_DISPATCH_INVALID_INPUT', 'runId is required');
    const rec = runRecords.get(runId.trim());
    check(rec && rec.paperId === paperId, 'PAPER_DISPATCH_RUN_NOT_FOUND', `No dispatch run ${runId} found for this paper`);
    return rec;
  }

  /** Dispatch one subagent or a parallel batch (items[]), or inspect/retrieve/stop background runs. */
  async function dispatch(editorBinding, args, ctx = null) {
    check(isPlainObject(args), 'PAPER_DISPATCH_INVALID_INPUT', 'dispatch arguments must be an object');
    const action = typeof args.action === 'string' ? args.action : 'dispatch';

    if (action === 'status') {
      if (args.runId) {
        const rec = requirePaperRun(editorBinding.paperId, args.runId);
        return { ok: true, ...formatRunSummary(rec) };
      }
      const runs = [...runRecords.values()]
        .filter(r => r.paperId === editorBinding.paperId)
        .map(formatRunSummary);
      return {
        ok: true,
        paperId: editorBinding.paperId,
        activeCount: runs.filter(r => r.status === 'running').length,
        runs,
      };
    }

    if (action === 'result') {
      const rec = requirePaperRun(editorBinding.paperId, args.runId);
      if (rec.state === 'running' || !rec.result) {
        return { ok: true, ...formatRunSummary(rec) };
      }
      return { ...rec.result, status: rec.state };
    }

    if (action === 'stop') {
      const rec = requirePaperRun(editorBinding.paperId, args.runId);
      const entry = activeRuns.get(rec.runId);
      const prevStop = rec.stopRequested;
      rec.stopRequested = true;
      if (entry?.handle?.stop) {
        try {
          await Promise.resolve(entry.handle.stop());
        } catch (stopErr) {
          rec.stopRequested = prevStop;
          if (rec.taskId && !rec.stopRequested && rec.result && !rec.taskSettled) {
            rec.taskSettled = true;
            if (rec.result.ok) await sdk.tasks.complete?.(rec.taskId, rec.result).catch(() => {});
            else await sdk.tasks.fail?.(rec.taskId, rec.result.error).catch(() => {});
          }
          throw stopErr;
        }
      }
      if (rec.taskId && !rec.taskSettled && typeof sdk?.tasks?.cancel === 'function') {
        rec.taskSettled = true;
        await sdk.tasks.cancel(rec.taskId, 'Stopped by paper_dispatch').catch(() => {});
      }
      if (rec.state === 'running') {
        rec.state = 'stopped';
        rec.endedAt ??= Date.now();
      }
      activeRuns.delete(rec.runId);
      return { ok: true, runId: rec.runId, ...(rec.taskId ? { taskId: rec.taskId } : {}), status: 'stopped' };
    }

    if (action === 'start_polish') {
      const pid = editorBinding.paperId;
      const { meta, version, plan, alreadyOpen } = await openRevision(paperStore, editorBinding, args, prepareDelivery);
      bindings.updateVersion(editorBinding.sessionPath, version, 'polish');
      return {
        ok: true, paperId: pid, version, alreadyOpen, pipeline: 'polish',
        theme: plan.theme, revisionScope: plan.revisionScope, baseVersion: plan.baseVersion,
        currentVersion: meta.currentVersion, manuscriptDir: `versions/${version}/manuscript`,
        ...(!alreadyOpen ? { instructions: revisionPrompt(meta, version, plan) } : {}),
      };
    }

    check(action === 'dispatch', 'PAPER_DISPATCH_INVALID_INPUT', `Unsupported paper_dispatch action: ${action}`);
    const asyncMode = args.async === true || (args.async !== false && typeof sdk?.tasks?.create === 'function');

    if (Array.isArray(args.items) && args.items.length > 0) {
      check(args.items.length <= MAX_PARALLEL_ITEMS, 'PAPER_DISPATCH_INVALID_INPUT',
        `At most ${MAX_PARALLEL_ITEMS} parallel dispatches per call`);
      const version = args.version || editorBinding.activeVersion
        || (await paperStore.readPaperMeta(editorBinding.paperId)).latestVersion || 'v1';
      const parallelWriters = args.items.filter(item => item?.role === 'writer').length > 1;
      const fileKey = parallelWriters ? await paperStore.fileKey(editorBinding.paperId) : null;
      const owners = [];
      const reviews = new Set();
      const settled = await Promise.allSettled(args.items.map(async item => {
        if (isReview(item)) {
          check(!reviews.has(item.role), 'PAPER_DISPATCH_INVALID_INPUT', 'Assign each review role once per batch.');
          reviews.add(item.role);
        }
        let writer;
        if (parallelWriters && item?.role === 'writer') {
          writer = writerScope(version, item.files, true, fileKey);
          for (const owner of owners) checkWriters(writer, owner);
          owners.push(writer);
        }
        return dispatchOne(editorBinding, { ...item, version }, ctx, { asyncMode, writer });
      }));
      const results = settled.map((res, idx) => (res.status === 'fulfilled'
        ? res.value
        : {
          ok: false,
          role: PAPER_DISPATCH_ROLE_MAP[args.items[idx]?.role] || args.items[idx]?.role,
          error: { code: res.reason?.code || 'PAPER_DISPATCH_FAILED', message: res.reason?.message || 'dispatch failed' },
        }));
      if (asyncMode) {
        const taskIds = results.map(r => r.taskId).filter(Boolean);
        return {
          ok: results.every(r => r.ok),
          async: true,
          status: results.some(r => r.status === 'running') ? 'running' : 'failed',
          parallel: true,
          parallelGroup: args.parallelGroup || null,
          taskIds,
          runs: results,
          results,
        };
      }
      return {
        ok: results.every(r => r.ok),
        parallel: true,
        parallelGroup: args.parallelGroup || null,
        results,
      };
    }
    return dispatchOne(editorBinding, args, ctx, { asyncMode });
  }

  async function dispose() {
    const entries = [...activeRuns.values()];
    activeRuns.clear();
    await Promise.allSettled(entries.map(async entry => {
      entry.record.stopRequested = true;
      await Promise.resolve(entry.handle?.stop?.()).catch(() => {});
      if (entry.record.taskId && typeof sdk?.tasks?.cancel === 'function') {
        await sdk.tasks.cancel(entry.record.taskId, 'Paper Studio service disposed').catch(() => {});
      }
    }));
  }

  return Object.freeze({ dispatch, dispatchOne, outstanding, dispose });
}
