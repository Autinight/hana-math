// Managed Paper Studio subagent dispatcher built on research-sessions.mjs.
// Enforces locked per-role tool sets, pivot factIds guard (closure >= 10),
// multi-section parallel dispatch, cold-start review contracts with Round 2+
// open issues + Author Response + unified diff, and round budget limits.
import { randomUUID } from 'node:crypto';
import { hashRequestPayload } from '../idempotency-store.mjs';
import {
  PAPER_DISPATCH_ROLE_MAP,
  paperRoleToolNames,
} from './paper-roles.mjs';
import { OUTLINE_PENDING_MARKER } from './paper-store.mjs';
import {
  REVISION_SCOPES,
  computeOpenMustFixIssues,
} from './paper-review-schema.mjs';
import {
  loadVersionReviews,
  readManuscriptTexFiles,
} from './paper-tools.mjs';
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
export function computeUnifiedDiff(beforeFiles = {}, afterFiles = {}, { maxChars = 48 * 1024, requireComplete = false } = {}) {
  const allPaths = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])].sort();
  const hunks = [];

  for (const filePath of allPaths) {
    const oldText = beforeFiles[filePath] ?? '';
    const newText = afterFiles[filePath] ?? '';
    if (oldText === newText) continue;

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
  if (requireComplete && (!joined || joined.length > maxChars)) return null;
  if (!joined) return '(no textual diff in manuscript/)';
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars)}\n... [diff truncated at ${maxChars} chars]`;
}

/** Snapshot all manuscript text files into a plain { [relPath]: text } object. */
async function snapshotManuscriptMap(paperStore, paperId, version) {
  const dir = `versions/${version}/manuscript`;
  const files = await paperStore.listFiles(paperId, dir);
  const map = {};
  for (const file of files) {
    try {
      map[file.slice(`${dir}/`.length)] = await paperStore.readText(paperId, file);
    } catch {
      // Skip binary files if any
    }
  }
  return map;
}

/** Compute file-level unified diff between baseVersion and targetVersion manuscripts. */
export async function computeVersionManuscriptDiff(paperStore, paperId, baseVersion, targetVersion, options = {}) {
  const [baseMap, targetMap] = await Promise.all([
    snapshotManuscriptMap(paperStore, paperId, baseVersion),
    snapshotManuscriptMap(paperStore, paperId, targetVersion),
  ]);
  const allPaths = [...new Set([...Object.keys(baseMap), ...Object.keys(targetMap)])].sort();
  const changedFiles = allPaths.filter(filePath => (baseMap[filePath] ?? '') !== (targetMap[filePath] ?? ''));
  const diff = computeUnifiedDiff(baseMap, targetMap, options);
  return {
    baseVersion,
    version: targetVersion,
    changedFiles,
    diff,
  };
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
 * - getClosureSize: optional async (paperId) => number override (defaults to reading paper meta / skeleton)
 * - timeoutMs: per-subagent timeout (default 10m)
 */
export function createPaperDispatch({
  sdk = null,
  sessions,
  profiles = null,
  paperStore,
  bindings,
  resolveRoleSelection = null,
  getClosureSize = null,
  timeoutMs = DEFAULT_SUBAGENT_TIMEOUT_MS,
} = {}) {
  check(sessions && typeof sessions.start === 'function', 'PAPER_DISPATCH_INVALID_CONFIG', 'sessions service required');
  check(paperStore && bindings, 'PAPER_DISPATCH_INVALID_CONFIG', 'paperStore and bindings required');

  const activeRuns = new Map();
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

  async function resolveSelection(roleId) {
    if (typeof resolveRoleSelection === 'function') {
      const sel = await resolveRoleSelection(roleId);
      if (profiles && sel?.agentId) {
        await ensurePaperRoleFullToolMode(profiles, roleId, sel.agentId);
      }
      return sel;
    }
    check(profiles && typeof profiles.getRoleModel === 'function', 'PAPER_ROLE_NOT_CONFIGURED',
      `Role ${roleId} cannot be resolved without profile service`);
    const info = await profiles.getRoleModel(roleId);
    await ensurePaperRoleFullToolMode(profiles, roleId, info.agentId);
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

  /** Build cold-start role prompt strictly enforcing blind isolation & Round 2+ diff contracts. */
  async function buildSubagentPrompt({
    paperId,
    meta,
    version,
    versionStatus,
    shortRole,
    roleId,
    task,
    stage,
    mode,
    section,
    factIds,
    files,
    round,
    authorResponse,
    recheck,
  }) {
    const pipeline = versionStatus?.pipeline || 'draft';
    const blocks = [
      `# Paper Studio Assignment`,
      `- Paper ID: ${paperId}`,
      `- Title: ${meta.title}`,
      `- Active Version: ${version} (pipeline: ${pipeline})`,
      `- Role: ${roleId}`,
      ...(stage ? [`- Stage: ${stage}`] : []),
      ...(mode ? [`- Mode: ${mode}`] : []),
      ...(section ? [`- Target Section: ${section}`] : []),
      ...(round ? [`- Review Round: ${round}`] : []),
      '',
      '## Task Instructions',
      task.trim(),
    ];

    if (shortRole === 'writer') {
      if (Array.isArray(factIds) && factIds.length > 0) {
        blocks.push('', '## Selected Pivot Fact IDs (Fetch via paper_source_graph)', factIds.map(id => `- ${id}`).join('\n'));
      }
      if (Array.isArray(files) && files.length > 0) {
        blocks.push('', '## Focus Files', files.map(f => `- ${f}`).join('\n'));
      }
      blocks.push(
        '',
        '## Writer Protocol (Paper Studio 2.0)',
        `- Write/patch ONLY inside \`versions/${version}/manuscript/\` (excluding \`refs.bib\`) or \`NOTATION.md\`. NEVER edit \`refs.bib\` directly—report needed bibliography changes to \`paper-editor\` / \`paper-citation\`.`,
        '- Use `paper_file(patch)` for localized single-point fixes; use `paper_file(write)` freely for full-file skeletons, section refactorings, lemma factoring, or Introduction rewrites.',
        '- Use `paper_source_graph` as your trusted library of verified theorems/constructions/calculations; never promote `paper_source_memory` (`non-canonical-memory`) findings as proved steps.',
        '- Never fabricate citations (rely on `REFERENCE_LEDGER.json` `verifiedNote` & `motivation`) or proof bridges; mark genuine missing steps with `[GAP: ...]`.',
        '- Report `SKELETON_ADJUSTMENT: ...` in your summary if filling a proof reveals a cleaner upstream statement or appendix split.',
        '- Run `paper_compile` after editing and fix compilation errors before finishing.',
      );
      return blocks.join('\n');
    }

    if (shortRole === 'citation') {
      const effectiveStage = ['pre_draft', 'audit', 'revision'].includes(stage)
        ? stage
        : (round ? 'audit' : 'pre_draft');
      blocks.push(
        '',
        '## Literature & Citation Protocol (Paper Studio 2.0)',
        `- Consult \`REFERENCE_LEDGER.json\`, source \`external_refs\`, and \`versions/${version}/manuscript/\` including \`refs.bib\`.`,
        '- Verify sources with `search_arxiv_theorems` (Matlas) first, then `web_search` / `web_fetch`.',
        effectiveStage === 'pre_draft'
          ? '- **Stage 0 Pre-Draft Pooling**: Record verified references via `paper_ledger_update({ stage: "pre_draft", entries: [...] })` with `role` (`origin`|`prior_result`|`method`|`dependency`), `motivation`, and `verifiedNote` (prefix with `abstract-only:` if only the abstract was read; never guess theorem numbers). If the paper genuinely needs zero external references, call `paper_ledger_update({ stage: "pre_draft", noExternalRefsNeeded: true, entries: [] })`. Verified entries sync automatically to active `refs.bib`.'
          : `- **Stage 4 / Stage 5 Manuscript Citation Audit**: You MUST call \`paper_ledger_update({ stage: "audit"${round ? `, round: ${round}` : ''}, auditVerdict: "pass" | "issues-found", auditSummary: "...", auditIssues: [...], entries: [...] })\` before finishing so \`versions/${version}/reviews/citation-round-${round || 'N'}.json\` is recorded for the READY gate. Use \`entries: []\` if metadata needs no change.`,
      );
      if (recheck) {
        blocks.push('', '## Local citation recheck',
          'Compare the changes below with the last passing audit. Read surrounding text and follow affected uses across files. Check additions, deletions, assumptions and attributions even without a repeated cite.',
          'Verify affected claims against sources; reuse unaffected findings. Expand to a full audit if the impact is unclear. Report the scope and sources checked in auditSummary.',
          '```diff', recheck.diff, '```');
      } else if (effectiveStage !== 'pre_draft') {
        blocks.push('Check EVERY in-text `\\cite{...}` claim against its source, including qualifications and follow-up claims without a repeated cite.');
      }
      return blocks.join('\n');
    }

    if (shortRole === 'reader') {
      const brief = await paperStore.readText(paperId, 'BRIEF.md').catch(() => '');
      const inferredMode = ['skeleton-check', 'delivery-checkup', 'post-revision-checkup'].includes(mode)
        ? mode
        : (versionStatus?.frozen
          ? (pipeline === 'polish' ? 'post-revision-checkup' : 'delivery-checkup')
          : (/skeleton|骨架/i.test(task) ? 'skeleton-check' : 'delivery-checkup'));
      const defaultDiagFile = inferredMode === 'skeleton-check'
        ? `versions/${version}/reviews/diagnosis-skeleton-${version}.json`
        : inferredMode === 'post-revision-checkup'
          ? `versions/${version}/reviews/diagnosis-revision-${version}.json`
          : `versions/${version}/reviews/diagnosis-delivery-${version}.json`;
      blocks.push(
        '',
        '## Cold Reader Protocol (Paper Studio 2.0)',
        `- Operating mode: \`${inferredMode}\`.`,
        '- You have ZERO source project access, NO hard-rejection power, and ZERO rewrite quota.',
        `- Read \`BRIEF.md\`, \`STYLE_GUIDE.md\`, and the LaTeX files in \`versions/${version}/manuscript/\` using \`paper_file\` (you evaluate the LaTeX source directly; PDF inspection is not required).`,
        `- Write your concrete, location-backed diagnosis JSON (including \`mode: "${inferredMode}"\`, \`summary\`, \`issues[]\`, and \`untouchedSections[]\`) to \`${defaultDiagFile}\` (do NOT overwrite a skeleton-check report with a delivery-checkup report).`,
      );
      if (brief) blocks.push('', '## BRIEF.md', brief.trim());
      return blocks.join('\n');
    }

    // Blind Referee: strictly cold-start review contract (sole mathematical gate)
    const prefix = 'referee';
    const effectiveRound = round || 1;
    const brief = await paperStore.readText(paperId, 'BRIEF.md').catch(() => '');
    const compileSummary = await paperStore.readJson(paperId, `versions/${version}/builds/latest/summary.json`).catch(() => null);

    if (brief) blocks.push('', '## BRIEF.md (External Positioning Only)', brief.trim());
    if (compileSummary) {
      blocks.push('', '## Latest Compilation Summary', '```json', JSON.stringify({
        ok: compileSummary.ok,
        pdfPages: compileSummary.pdfPages,
        warnings: compileSummary.warnings,
        errors: compileSummary.errors,
        manuscriptDigest: compileSummary.manuscriptDigest,
      }, null, 2), '```');
    }

    // Blind Referee: NEVER inject NARRATIVE.md, OUTLINE.md, source facts, or legacy auditor reports!
    blocks.push(
      '',
      '## Blind Referee Isolation Notice',
      `- Read ONLY \`versions/${version}/manuscript/\` via \`paper_file(read, lineNumbers:true)\`.`,
      '- Evaluate the manuscript strictly as a standalone top-journal submission (Annals / JAMS / Inventiones / Acta).',
      '- You are the sole independent mathematical arbiter: verify every theorem, proposition, lemma, and proof step line-by-line for logical soundness, hidden assumptions, sign/constant errors, and self-containment.',
      '- In your summary, explicitly record section-by-section / major-result verification outcomes; never rubber-stamp with a blank summary.',
      pipeline === 'draft'
        ? '- Reserve `must-fix` for genuine mathematical gaps, hypothesis/conclusion mismatches, self-containment gaps, or broken notation. Record non-blocking exposition suggestions as `should-fix` or `minor`.'
        : '- Verify the revised manuscript independently for full standalone mathematical rigor (`must-fix = 0` is the core release gate whenever math/structure changed).',
    );

    if (effectiveRound >= 2) {
      const priorReviews = (await loadVersionReviews(paperStore, paperId, version, prefix))
        .filter(r => r.round < effectiveRound);
      const openIssues = computeOpenMustFixIssues(priorReviews);
      const prevSnap = await paperStore.readJson(
        paperId,
        `versions/${version}/reviews/snapshot-${prefix}-round-${effectiveRound - 1}.json`,
      ).catch(() => null);
      const currentMap = await snapshotManuscriptMap(paperStore, paperId, version);
      const diffText = prevSnap ? computeUnifiedDiff(prevSnap, currentMap) : '(previous round snapshot unavailable)';

      blocks.push(
        '',
        `## Round ${effectiveRound} Revision Context (Cold-Start Contract)`,
        '### Open Issues From Previous Round (Must Resolve Every ID in `resolutions`)',
        '```json',
        JSON.stringify(openIssues, null, 2),
        '```',
        '### Editor Author Response',
        (typeof authorResponse === 'string' && authorResponse.trim()) ? authorResponse.trim() : '(No explicit Author Response supplied.)',
        `### Exact Unified Diff Since Round ${effectiveRound - 1}`,
        '```diff',
        diffText,
        '```',
        '### Round 2+ Etiquette',
        '- Account for EVERY open issue ID above in `resolutions` (`resolved` or `still-open`).',
        '- Focus on whether the diff resolves prior issues without introducing new errors; do not reopen unrelated style changes in untouched regions unless a genuine `math-gap` was previously missed.',
      );
    }

    blocks.push(
      '',
      `Submit your structured report via \`paper_review_submit\` with \`round: ${effectiveRound}\` and \`REF-*\` issue IDs.`,
    );
    return blocks.join('\n');
  }

  async function citationRecheck(paperId, version, status, prior) {
    let before, digest;
    if (prior) {
      if (prior.verdict !== 'pass' || !prior.snapshotHash) return null;
      before = await paperStore.readJson(paperId, `versions/${version}/reviews/snapshot-citation.json`).catch(() => null);
      if (!before || hashRequestPayload(before) !== prior.snapshotHash) return null;
      digest = prior.citationDigest;
    } else if (status.baseVersion) {
      const base = await paperStore.readVersionStatus(paperId, status.baseVersion);
      if (!base.frozen || base.status !== 'READY' || !base.citationDigest) return null;
      const source = await paperStore.computeManuscriptDigest(paperId, base.version, { includeCitationSources: true });
      if (source.citationDigest !== base.citationDigest) return null;
      before = source.citationSources;
      digest = base.citationDigest;
    } else return null;

    const current = await paperStore.computeManuscriptDigest(paperId, version, { includeCitationSources: true });
    if (digest === current.citationDigest) return null;
    const diff = computeUnifiedDiff(before, current.citationSources, { requireComplete: true });
    return diff ? { diff, digest: current.citationDigest } : null;
  }

  /** Dispatch one subagent with full guardrails and lifecycle cleanup. */
  async function dispatchOne(editorBinding, spec, ctx = null, { asyncMode = false } = {}) {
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

    // Guard 1: Immutable READY version cannot receive writes
    if (shortRole === 'writer' && (versionStatus.frozen || versionStatus.status === 'READY')) {
      throw fail('PAPER_VERSION_FROZEN', `Cannot dispatch writer onto frozen READY version ${version}`);
    }

    // Guard 1b: Stage 0 Pre-Draft Gate before dispatching writer on v1 draft
    if (shortRole === 'writer' && pipeline === 'draft') {
      const outlineText = await paperStore.readText(paperId, 'OUTLINE.md').catch(() => '');
      const outlineTrimmed = outlineText.trim();
      const outlineReady = outlineTrimmed.length > 0 && !outlineTrimmed.includes(OUTLINE_PENDING_MARKER);
      check(outlineReady, 'PAPER_STAGE0_OUTLINE_REQUIRED',
        'Stage 0 prerequisite unmet: write the logical outline into OUTLINE.md via paper_file before dispatching paper-writer.');

      const ledger = await paperStore.readJson(paperId, 'REFERENCE_LEDGER.json').catch(() => ({ entries: [] }));
      const hasPreDraftRecord = Number.isSafeInteger(ledger?.preDraftCompletedAt) && ledger.preDraftCompletedAt > 0;
      const hasVerifiedEntries = Array.isArray(ledger?.entries)
        && ledger.entries.some(e => e && (e.status === 'verified' || e.status === 'user_accepted'));
      check(hasPreDraftRecord || hasVerifiedEntries, 'PAPER_STAGE0_CITATION_REQUIRED',
        'Stage 0 prerequisite unmet: complete paper-citation (stage:"pre_draft") so REFERENCE_LEDGER.json is populated before dispatching paper-writer.');
    }

    // Guard 2: Pivot factIds guard when closure >= 10 on writer drafting
    if (shortRole === 'writer' && pipeline === 'draft') {
      const closureSize = typeof getClosureSize === 'function'
        ? await getClosureSize(paperId)
        : (Number.isSafeInteger(meta.closureSize) ? meta.closureSize : 0);
      if (closureSize >= 10) {
        const hasPivots = Array.isArray(spec.factIds) && spec.factIds.length > 0;
        check(hasPivots, 'PAPER_DISPATCH_PIVOT_FACTS_REQUIRED',
          `Source closure has ${closureSize} facts (>= 10); Editor must explicitly supply pivot factIds when dispatching paper-writer`);
      }
    }

    // Guard 3: Review round budget cap (Stage 0 citation pre_draft does NOT consume Stage 4 audit rounds)
    let effectiveRound = spec.round || null;
    let recheck = null;
    const isCitationPreDraft = shortRole === 'citation' && (
      spec.stage === 'pre_draft'
      || (!spec.stage && !spec.round && /pre[_ -]?draft|stage\s*0|写前|建池|摸底/i.test(spec.task))
    );
    const citationStage = shortRole === 'citation'
      ? (isCitationPreDraft ? 'pre_draft' : (spec.stage || 'audit'))
      : null;

    if (shortRole === 'referee' || (shortRole === 'citation' && !isCitationPreDraft)) {
      const limits = pipeline === 'polish' ? POLISH_REVIEW_ROUND_LIMITS : DRAFT_REVIEW_ROUND_LIMITS;
      const prefix = shortRole === 'referee' ? 'referee' : 'citation';
      const existing = await loadVersionReviews(paperStore, paperId, version, prefix);
      const nextRound = effectiveRound || (existing.length + 1);
      check(nextRound <= limits[shortRole], 'PAPER_REVIEW_BUDGET_EXHAUSTED',
        `${roleId} round ${nextRound} exceeds ${pipeline} budget limit (${limits[shortRole]}). Deliver DRAFT-${version} with remaining blockers or seek user guidance.`,
        { role: roleId, round: nextRound, limit: limits[shortRole], version });
      effectiveRound = nextRound;
      if (citationStage === 'audit') recheck = await citationRecheck(paperId, version, versionStatus, existing.at(-1));
    }

    const selection = await resolveSelection(roleId);
    const toolNames = paperRoleToolNames(roleId);
    const prompt = await buildSubagentPrompt({
      paperId,
      meta,
      version,
      versionStatus,
      shortRole,
      roleId,
      task: spec.task,
      stage: citationStage || spec.stage || null,
      mode: spec.mode || null,
      section: spec.section,
      factIds: spec.factIds,
      files: spec.files,
      round: effectiveRound,
      authorResponse: spec.authorResponse,
      recheck,
    });

    const runId = `prun-${randomUUID().slice(0, 12)}`;
    const cwd = paperStore.absolutePath(paperId);
    const kind = `math-paper:${paperId}:${roleId}:${runId}`;
    let boundSessionPath = null;
    let taskId = null;

    if (asyncMode && typeof sdk?.tasks?.create === 'function' && typeof ctx?.callToken === 'string' && ctx.callToken) {
      const labelParts = [`Paper ${shortRole}`];
      if (spec.section) labelParts.push(spec.section);
      if (effectiveRound) labelParts.push(`R${effectiveRound}`);
      try {
        const createdTask = await sdk.tasks.create({
          scope: 'session',
          callToken: ctx.callToken,
          label: labelParts.join(' · '),
          delivery: 'next-step',
          metadata: {
            paperId,
            runId,
            roleId,
            shortRole,
            version,
            ...(spec.section ? { section: spec.section } : {}),
            ...(effectiveRound ? { round: effectiveRound } : {}),
          },
        });
        if (typeof createdTask?.taskId === 'string' && createdTask.taskId) {
          taskId = createdTask.taskId;
        }
      } catch {
        // Fall back to runId-tracked async mode even if Host task registration is unavailable
      }
    }

    const sessionTitle = formatPaperSubagentTitle({
      shortRole,
      roleId,
      paperId,
      section: spec.section,
      round: effectiveRound,
      sourceProjectId: meta.sources?.[0]?.projectId ?? null,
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
          recheckDigest: recheck?.digest,
        });
        return { ok: true };
      },
    });

    const record = {
      paperId,
      runId,
      taskId,
      role: roleId,
      shortRole,
      version,
      ...(spec.section ? { section: spec.section } : {}),
      ...(effectiveRound ? { round: effectiveRound } : {}),
      state: 'running',
      startedAt: Date.now(),
      endedAt: null,
      result: null,
      stopRequested: false,
    };
    rememberRun(record);

    const finalizePromise = (async () => {
      try {
        const outcome = await handle.done;

        // Post-run hooks for referee: archive manuscript snapshot for Round N+1 diff & check source [GAP]
        let reviewSummary = null;
        let sourceGraphGapDetected = false;
        if (shortRole === 'referee') {
          const prefix = 'referee';
          const snapMap = await snapshotManuscriptMap(paperStore, paperId, version);
          await paperStore.writeJson(
            paperId,
            `versions/${version}/reviews/snapshot-${prefix}-round-${effectiveRound}.json`,
            snapMap,
            { allowReviewArchive: true },
          ).catch(() => {});

          const submitted = await paperStore.readJson(
            paperId,
            `versions/${version}/reviews/${prefix}-round-${effectiveRound}.json`,
          ).catch(() => null);
          if (submitted) {
            const allReviews = await loadVersionReviews(paperStore, paperId, version, prefix);
            const openMustFix = computeOpenMustFixIssues(allReviews);
            const gaps = (submitted.issues || []).filter(i => i.isSourceGraphGap === true);
            sourceGraphGapDetected = gaps.length > 0;
            reviewSummary = {
              round: submitted.round,
              verdict: submitted.verdict,
              openMustFixCount: openMustFix.length,
              openMustFixIds: openMustFix.map(i => i.id),
              sourceGraphGapDetected,
              sourceGraphGapIds: gaps.map(g => g.id),
            };
          }
        }

        // Post-run hook for citation audit: report whether citation-round-N.json was recorded
        let citationAuditSummary = null;
        if (shortRole === 'citation' && !isCitationPreDraft && effectiveRound) {
          const auditRecord = await paperStore.readJson(
            paperId,
            `versions/${version}/reviews/citation-round-${effectiveRound}.json`,
          ).catch(() => null);
          citationAuditSummary = auditRecord
            ? {
              recorded: true,
              round: auditRecord.round,
              verdict: auditRecord.verdict || 'pass',
              openMustFixCount: auditRecord.openMustFixCount ?? 0,
              citedKeyCount: Array.isArray(auditRecord.citedKeys) ? auditRecord.citedKeys.length : 0,
            }
            : {
              recorded: false,
              round: effectiveRound,
              warning: `paper-citation finished without writing versions/${version}/reviews/citation-round-${effectiveRound}.json via paper_ledger_update(stage:"audit").`,
            };
        }

        // Check for [GAP:] markers left by writer
        let writerGapMarkers = [];
        if (shortRole === 'writer') {
          const texFiles = await readManuscriptTexFiles(paperStore, paperId, version);
          for (const f of texFiles) {
            const matches = [...f.text.matchAll(/\[GAP:[^\]]*\]/g)];
            for (const m of matches) writerGapMarkers.push({ file: f.path, marker: m[0] });
          }
        }

        // Compute diff relative to baseVersion on polish branches after writer or citation finishes
        let baseVersionDiff = null;
        if ((shortRole === 'writer' || shortRole === 'citation') && versionStatus?.baseVersion) {
          baseVersionDiff = await computeVersionManuscriptDiff(
            paperStore,
            paperId,
            versionStatus.baseVersion,
            version,
          ).catch(() => null);
        }

        const result = {
          ok: outcome?.state === 'completed',
          runId,
          ...(taskId ? { taskId } : {}),
          role: roleId,
          shortRole,
          version,
          ...(citationStage ? { stage: citationStage } : {}),
          ...(spec.section ? { section: spec.section } : {}),
          ...(effectiveRound ? { round: effectiveRound } : {}),
          state: outcome?.state || 'unknown',
          ...(outcome?.error ? { error: outcome.error } : {}),
          finalText: typeof outcome?.finalText === 'string' ? outcome.finalText.slice(0, 16384) : '',
          ...(reviewSummary ? { reviewSummary } : {}),
          ...(citationAuditSummary ? { citationAuditSummary } : {}),
          ...(baseVersionDiff ? { baseVersionDiff } : {}),
          ...(sourceGraphGapDetected ? {
            circuitBreaker: {
              triggered: true,
              reason: 'CONFIRMED_SOURCE_GRAPH_GAP',
              action: `Halt pipeline immediately, deliver DRAFT-${version} with review report, and ask user to close the gap in the source research project.`,
            },
          } : {}),
          ...(writerGapMarkers.length ? { writerGapMarkers } : {}),
        };
        record.state = result.state;
        record.endedAt = Date.now();
        record.result = result;

        if (taskId) {
          if (record.stopRequested && typeof sdk?.tasks?.cancel === 'function') {
            await sdk.tasks.cancel(taskId, 'Stopped by paper_dispatch').catch(() => {});
          } else if (result.ok && typeof sdk?.tasks?.complete === 'function') {
            await sdk.tasks.complete(taskId, result).catch(() => {});
          } else if (typeof sdk?.tasks?.fail === 'function') {
            await sdk.tasks.fail(taskId, result.error || `Subagent ${roleId} ended with state ${result.state}`).catch(() => {});
          }
        }
        return result;
      } catch (err) {
        const failedResult = {
          ok: false,
          runId,
          ...(taskId ? { taskId } : {}),
          role: roleId,
          shortRole,
          version,
          ...(spec.section ? { section: spec.section } : {}),
          ...(effectiveRound ? { round: effectiveRound } : {}),
          state: 'failed',
          error: typeof err?.code === 'string' ? err.code : 'PAPER_DISPATCH_FAILED',
          finalText: '',
        };
        record.state = 'failed';
        record.endedAt = Date.now();
        record.result = failedResult;
        if (taskId && typeof sdk?.tasks?.fail === 'function') {
          await sdk.tasks.fail(taskId, err?.message || failedResult.error).catch(() => {});
        }
        return failedResult;
      } finally {
        activeRuns.delete(runId);
        if (boundSessionPath) bindings.unregister(boundSessionPath);
      }
    })();

    activeRuns.set(runId, { handle, record, promise: finalizePromise });

    if (asyncMode) {
      finalizePromise.catch(() => {});
      return {
        ok: true,
        async: true,
        status: 'running',
        runId,
        ...(taskId ? { taskId } : {}),
        role: roleId,
        shortRole,
        version,
        ...(spec.section ? { section: spec.section } : {}),
        ...(effectiveRound ? { round: effectiveRound } : {}),
        hint: taskId
          ? `Subagent started in background (runId: ${runId}, taskId: ${taskId}). Results arrive automatically on the next turn—simply end your turn to wait. Do NOT poll task(wait) in a loop and NEVER pass terminal parameters like "match" to task(wait). Check status on demand via paper_dispatch({action:"status"|"result", runId:"${runId}"}).`
          : `Subagent started in background (runId: ${runId}). Check progress via paper_dispatch({action:"status"|"result", runId:"${runId}"}).`,
      };
    }

    return await finalizePromise;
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
      ...(rec.result?.circuitBreaker ? { circuitBreaker: rec.result.circuitBreaker } : {}),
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
      rec.stopRequested = true;
      if (entry?.handle?.stop) {
        await Promise.resolve(entry.handle.stop()).catch(() => {});
      }
      if (rec.taskId && typeof sdk?.tasks?.cancel === 'function') {
        await sdk.tasks.cancel(rec.taskId, 'Stopped by paper_dispatch').catch(() => {});
      }
      return { ok: true, runId: rec.runId, ...(rec.taskId ? { taskId: rec.taskId } : {}), status: 'stopped' };
    }

    if (action === 'start_polish') {
      const pid = editorBinding.paperId;
      const meta = await paperStore.readPaperMeta(pid);
      check(typeof meta.currentVersion === 'string' && meta.currentVersion, 'PAPER_POLISH_REQUIRES_READY',
        `Paper ${pid} has no READY currentVersion yet; deliver a READY version before starting polish`);
      const baseVersion = meta.currentVersion;
      const baseStatus = await paperStore.readVersionStatus(pid, baseVersion);
      check(baseStatus.status === 'READY' && baseStatus.frozen === true, 'PAPER_POLISH_REQUIRES_READY',
        `Base version ${baseVersion} must be READY and frozen`);

      const theme = ['structure', 'prose', 'custom'].includes(args.theme) ? args.theme : 'structure';
      const revisionScope = REVISION_SCOPES.includes(args.revisionScope)
        ? args.revisionScope
        : (theme === 'prose' ? 'prose_only' : 'math');
      const instructions = typeof args.instructions === 'string' ? args.instructions.trim() : '';

      // Avoid duplicating an already-open IN_PROGRESS polish branch for the same frozen baseline.
      if (meta.latestVersion && meta.latestVersion !== baseVersion) {
        const latestStatus = await paperStore.readVersionStatus(pid, meta.latestVersion).catch(() => null);
        if (latestStatus && latestStatus.pipeline === 'polish' && latestStatus.baseVersion === baseVersion
          && latestStatus.status === 'IN_PROGRESS' && !latestStatus.frozen) {
          const savedPlan = await paperStore.readPolishPlan(pid, meta.latestVersion).catch(() => null);
          bindings.updateVersion(editorBinding.sessionPath, meta.latestVersion, 'polish');
          return {
            ok: true,
            alreadyOpen: true,
            paperId: pid,
            pipeline: 'polish',
            theme: savedPlan?.theme || latestStatus.polishPlan?.theme || theme,
            revisionScope: savedPlan?.revisionScope || latestStatus.polishPlan?.revisionScope || revisionScope,
            baseVersion,
            version: meta.latestVersion,
            currentVersion: baseVersion,
            manuscriptDir: `versions/${meta.latestVersion}/manuscript`,
            hint: `Polish branch ${meta.latestVersion} (cloned from frozen ${baseVersion}) is already open and active. Continue editing ${meta.latestVersion} without touching ${baseVersion}.`,
          };
        }
      }

      const polishPlan = {
        schemaVersion: 2,
        theme,
        revisionScope,
        baseVersion,
        instructions,
        createdAt: Date.now(),
        goals: [],
      };
      const nextStatus = await paperStore.createVersion(pid, {
        pipeline: 'polish',
        baseVersion,
        polishPlan,
      });
      const newVersion = nextStatus.version;
      bindings.updateVersion(editorBinding.sessionPath, newVersion, 'polish');
      return {
        ok: true,
        alreadyOpen: false,
        paperId: pid,
        pipeline: 'polish',
        theme,
        revisionScope,
        baseVersion,
        version: newVersion,
        currentVersion: baseVersion,
        manuscriptDir: `versions/${newVersion}/manuscript`,
        hint: `Created editable revision branch ${newVersion} cloned from frozen ${baseVersion} (revisionScope: ${revisionScope}). All paper_file, paper_compile, paper_dispatch, and paper_deliver calls now target ${newVersion}; ${baseVersion} remains frozen.`,
      };
    }

    check(action === 'dispatch', 'PAPER_DISPATCH_INVALID_INPUT', `Unsupported paper_dispatch action: ${action}`);
    const asyncMode = args.async === true || (args.async !== false && typeof sdk?.tasks?.create === 'function');

    if (Array.isArray(args.items) && args.items.length > 0) {
      check(args.items.length <= MAX_PARALLEL_ITEMS, 'PAPER_DISPATCH_INVALID_INPUT',
        `At most ${MAX_PARALLEL_ITEMS} parallel dispatches per call`);
      const settled = await Promise.allSettled(
        args.items.map(item => dispatchOne(editorBinding, { ...item, version: args.version || item.version }, ctx, { asyncMode })),
      );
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
          hint: taskIds.length
            ? `Started ${taskIds.length} parallel background subagents (${JSON.stringify(taskIds)}). Results arrive automatically as each completes—simply end your turn to wait. Do NOT poll task(wait) in a loop and NEVER pass terminal parameters like "match" to task(wait). Inspect progress on demand via paper_dispatch({action:"status"}).`
            : 'Parallel subagents started in background. Inspect progress via paper_dispatch({action:"status"|"result"}).',
        };
      }
      return {
        ok: results.every(r => r.ok),
        parallel: true,
        parallelGroup: args.parallelGroup || null,
        results,
        circuitBreakerTriggered: results.some(r => r.circuitBreaker?.triggered),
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

  return Object.freeze({ dispatch, dispatchOne, buildSubagentPrompt, dispose });
}
