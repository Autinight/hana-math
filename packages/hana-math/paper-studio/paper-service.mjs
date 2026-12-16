// Paper Studio core service: orchestrates external math_paper actions
// (create / polish / list / status / deliver / archive), dual publishing pipelines
// (Pipeline A Drafting -> v1 READY, Pipeline B Polishing -> v2+ READY),
// single-action READY/DRAFT delivery, and Phase 1 [GAP] circuit-breaker recovery.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createProjectReadQuery } from './project-read-query.mjs';
import { createPaperStore, validatePaperId, validateVersion } from './paper-store.mjs';
import { createPaperSourceReader } from './paper-source-reader.mjs';
import {
  createPaperBindings,
  createPaperToolHandlers,
  registerPaperStudioTools,
  loadVersionReviews,
  loadVersionDiagnoses,
  classifyVersionDiagnoses,
  readDeliveryCitations,
} from './paper-tools.mjs';
import {
  REVISION_SCOPES,
  computeOpenMustFixIssues,
  evaluateReadinessGate,
  renderDeliveryManifest,
} from './paper-review-schema.mjs';
import { createPaperEditorSession, sendToPaperEditor, ensurePaperRoleFullToolMode } from './paper-editor-session.mjs';
import { createPaperDispatch, computeVersionManuscriptDiff } from './paper-dispatch.mjs';
import { PAPER_ROLE_IDS } from './paper-roles.mjs';
import {
  createRefinementProposalRecord,
  validateProposalId,
} from './refinement-proposals.mjs';
import { createIdempotencyStore, hashRequestPayload, normalizeIdempotencyKey } from '../idempotency-store.mjs';
import { queryListItems } from '../id-resolver.mjs';
import { callerLabel } from '../operator-identity.mjs';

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

function buildDraftKickoffPrompt({ meta, skeleton }) {
  const lines = [
    `# Paper Studio 2.0 — V1 Drafting Kickoff (Stage 0 -> Stage 4)`,
    '',
    `You have been assigned to draft **${meta.title}** (\`${meta.paperId}\`, version \`v1\`).`,
    '',
    '## Mounted Source Summary',
    `- Sources: ${meta.sources.map(s => `${s.label} (\`${s.projectId}\`, headlines: ${s.headlineFactIds.join(', ')})`).join('; ')}`,
    `- Total closure facts: ${skeleton.totalFacts}${skeleton.requiresExplicitPivotSelection ? ' (>= 10: you MUST pass explicit pivot `factIds` when dispatching `paper-writer`)' : ''}`,
    '',
    '## Seeded Workspace Files (already created)',
    '- `BRIEF.md`, `NARRATIVE.md`, `NOTATION.md`, `STYLE_GUIDE.md`, `REFERENCE_LEDGER.json`, `versions/v1/manuscript/{macros.tex,refs.bib}`',
    '',
    '## Execute Stage 0 -> Stage 4 End-to-End',
    '- **Note on `paper_dispatch` (CRITICAL)**: Dispatches run asynchronously in the background and return immediately with `runId` and Host `taskId`(s). Completion results are delivered automatically on the next turn—simply end your turn to receive them. **NEVER pass terminal parameters like `match` to the native `task` tool, and do NOT poll `task(wait)` in a loop.** Use `paper_dispatch({ action: "status" | "result", runId })` if you need to check progress on demand.',
    '- **Role Write Boundaries**: You own planning/control docs (`OUTLINE.md`, `BRIEF.md`, `NOTATION.md`, `STYLE_GUIDE.md`); NEVER edit `versions/vN/manuscript/*.tex` or `refs.bib` directly (dispatch `paper-writer` for `.tex` edits and `paper-citation` via `paper_ledger_update` for bibliography/ledger updates).',
    '- **Stage 0 (Directed Setup & Literature Pooling — REQUIRED BEFORE STAGE 1)**: Inspect `NARRATIVE.md`, `NOTATION.md`, `BRIEF.md`, `STYLE_GUIDE.md`, `paper_source_graph({ action: "skeleton" })`, and query `paper_source_memory` on demand (and read-only `search_arxiv_theorems` for classical statements/notation). First write the logical proof order and directed search list into `OUTLINE.md`. Then dispatch `paper-citation` (`stage: "pre_draft"`) to verify literature via Matlas + web and populate `REFERENCE_LEDGER.json` (with `role`, `motivation`, `verifiedNote`) and `refs.bib`. Wait for Stage 0 `paper-citation` to finish BEFORE dispatching `paper-writer` (enforced mechanically).',
    '- **Stage 1 (Statements-Only Skeleton)**: Dispatch `paper-writer` to write the 2–4 page statements-only skeleton in place in `versions/v1/manuscript/sections/*.tex` (definitions, exact `Theorem`/`Proposition`/`Lemma`/`Corollary` statements, 1–2 sentence transitions, `% PROOF_TODO` placeholders, NO `\\begin{proof}` yet) plus the two-tier `NOTATION.md`, and verify `paper_compile`. Then run two checks in parallel: (a) your own source check (headline targets not weakened, no `[GAP]`); (b) `paper-reader` cold read (`mode: "skeleton-check"`, writes `versions/v1/reviews/diagnosis-skeleton-v1.json`) for skimmability, notation load, and separation of conceptual spine vs calculations. Halt on confirmed `[GAP]`; allow at most 1 skeleton revision round (via `paper-writer`), then lock interfaces.',
    '- **Stage 2 (Fill Body Proofs)**: Dispatch `paper-writer` to replace `% PROOF_TODO` in place with complete `\\begin{proof}` blocks and compile cleanly (dispatch strongly coupled main-spine sections sequentially by dependency; decoupled appendices/branches may run in parallel). Coordinate any writer-reported `SKELETON_ADJUSTMENT` cleanly.',
    '- **Stage 3 (Post-Body Overview)**: Only after Sections 2–N compile cleanly and labels stabilize, dispatch a single `paper-writer` to write `sections/introduction.tex`, the `Abstract` in `main.tex`, and substantive `Remark`s (skip filler Conclusions) using the finalized body + motivated `REFERENCE_LEDGER.json`, then compile the full manuscript with 0 errors and 0 undefined refs/cites.',
    '- **Stage 4 (Final Gate + Delivery + Non-Blocking Reader Checkup)**:',
    '  1. Dispatch `paper-referee` (blind mathematical review — sole mathematical arbiter) and `paper-citation` (`stage: "audit"`, `round: 1`, which verifies every in-text `\\cite` claim and records `citation-round-1.json`) in parallel, and perform your 2-item source check (headline theorems not weakened; source numerical/polynomial coefficients not miscopied). Fix concrete `must-fix` issues via `paper-writer` (`.tex`) and/or `paper-citation` (`refs.bib` / ledger), then re-verify incrementally by changed scope (max 2 rounds). Pure `refs.bib` edits never invalidate a passing Blind Referee; if only non-mathematical citation/background wording changed after Referee `accept` (and fresh `paper_compile` + `paper-citation` `stage: "audit"` passed), call `paper_deliver({ confirmMicroEdit: true, staleDiffSummary: "..." })` instead of rerunning Referee.',
    '  2. Call `paper_deliver` to freeze `v1 READY` (or `DRAFT-v1` on hard blocker/budget cap) and deliver `main.pdf` + `arxiv-source.zip` + `DELIVERY_MANIFEST.md`.',
    '  3. Immediately after `v1 READY` is stamped (non-blocking), dispatch `paper-reader` once (`mode: "delivery-checkup"`) to write `versions/v1/reviews/diagnosis-delivery-v1.json` (preserving `diagnosis-skeleton-v1.json`, reporting concrete dissatisfaction items + `untouchedSections`). Present the delivered `v1 READY` artifacts together with the Reader dissatisfaction list so the user can decide whether to launch a guided `v2`.',
    '',
    '**Hard Circuit Breakers (pause & deliver DRAFT-v1 only for these)**:',
    '- Confirmed mathematical `[GAP]` that cannot be closed from the source project — never fabricate proofs; report clearly so the user can close the gap in the source project and resume here.',
    '- Unresolved `must-fix` remaining after exhausting the 2-round budget.',
  ];
  return lines.join('\n');
}

function buildPolishKickoffPrompt({ meta, baseVersion, newVersion, theme, revisionScope, instructions, priorDiagnosisFile }) {
  const lines = [
    `# Paper Studio 2.0 — Stage 5 Guided Revision (${baseVersion} -> ${newVersion})`,
    '',
    `You are revising **${meta.title}** (\`${meta.paperId}\`) under user guidance.`,
    `- **Frozen Baseline (\`currentVersion\`)**: \`${baseVersion}\` (immutable READY snapshot — never damaged even if \`${newVersion}\` ends as DRAFT)`,
    `- **Active Target Version**: \`${newVersion}\` (cloned from \`${baseVersion}/manuscript/\`)`,
    `- **Theme**: \`${theme}\``,
    `- **Initial Revision Scope**: \`${revisionScope || 'math'}\` (planned scope only; inspect \`baseVersionDiff\` against \`${baseVersion}\` before delivery and set \`revisionScope\` honestly at \`paper_deliver\` — omitting it defaults to \`math\`)`,
    ...(priorDiagnosisFile ? [`- **Prior Reader Checkup**: \`${priorDiagnosisFile}\` (consult if user referenced Reader items)`] : []),
    ...(instructions ? [`- **User Guidance**: ${instructions}`] : []),
    '',
    '## Execute Stage 5 End-to-End',
    '1. Select the lightest sufficient edit path based on the user guidance:',
    '   - If new references are requested, dispatch `paper-citation` (`stage: "revision"`) first to verify via Matlas/web and update `REFERENCE_LEDGER.json` + `refs.bib`.',
    '   - For targeted edits or single-section rewrites, issue a precise edit brief to `paper-writer` (`patch` for localized fixes, full-file `write` for rewrites) and run `paper_compile`.',
    '   - For major structural refactoring or incorporating newly proved source-project theorems, re-run Stage 1 (update statements-only skeleton) -> Stage 2 (fill proofs) -> Stage 3 (sync Introduction/Abstract/Remarks) on the affected sections.',
    '2. **Diff-Driven Re-Verification Gate** (max 1 repair round):',
    '   - `prose_only`: recompile and verify semantics. If citation context changed, dispatch `paper-citation` (`stage: "audit"`) to check the affected claims.',
    '   - `citation_only` (citations/bibliography/literature context only): `paper_compile` + `paper-citation` audit.',
    '   - `math` (any formula, statement, lemma factoring, or proof edit): `paper_compile` + `paper-referee` blind review + your 2-item source check (headlines not weakened & source coefficients not miscopied) (+ `paper-citation` if citations changed).',
    `3. Call \`paper_deliver({ version: "${newVersion}", revisionScope })\` to promote \`currentVersion = ${newVersion}\` if gates pass (otherwise preserve \`DRAFT-${newVersion}\` while \`currentVersion\` stays safely at \`${baseVersion}\`).`,
    `4. Immediately after \`${newVersion} READY\` is stamped (non-blocking), dispatch \`paper-reader\` (\`mode: "post-revision-checkup"\`) to write \`versions/${newVersion}/reviews/diagnosis-revision-${newVersion}.json\` confirming resolved/remaining items and present the result to the user.`,
  ];
  return lines.join('\n');
}

export function createPaperService(sdk, {
  profiles = null,
  sessions = null,
  createCore = null,
  readCore = null,
  texCompiler = null,
  literature = null,
  readQuery = null,
  paperStore = null,
  sourceReader = null,
  proofArtifacts = null,
  proofRefinement = null,
  startRefinementFromProposal = null,
  createEditorSession = createPaperEditorSession,
  sendEditorMessage = sendToPaperEditor,
  resolveRoleSelection = null,
  dispatchTimeoutMs,
} = {}) {
  const store = paperStore || createPaperStore({ sdk });
  const idempotency = createIdempotencyStore({ dataDir: store.rootDir });
  const query = readQuery || createProjectReadQuery({ sdk, createCore, readCore });
  const reader = sourceReader || createPaperSourceReader({ readQuery: query, proofArtifacts });

  // Persist-backed lookup so home paper-editor sessions remain authorized across App restarts
  // (enables Phase 1 conversational recovery after fixing a source [GAP]!).
  async function lookupEditorSession(sessionPath) {
    const papers = await store.listPapers({ includeArchived: true });
    for (const meta of papers) {
      if (meta?.editorSession?.sessionPath === sessionPath) {
        return {
          paperId: meta.paperId,
          roleId: 'paper-editor',
          sessionId: meta.editorSession.sessionId,
          sessionPath: meta.editorSession.sessionPath,
          activeVersion: meta.latestVersion || meta.currentVersion || 'v1',
          pipeline: 'draft',
        };
      }
    }
    return null;
  }

  const bindings = createPaperBindings({ lookupEditorSession });
  const proposalLocks = new Map();

  async function withPaperProposalLock(paperId, fn) {
    const prev = proposalLocks.get(paperId) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    const chained = prev.catch(() => {}).then(() => next);
    proposalLocks.set(paperId, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (proposalLocks.get(paperId) === chained) proposalLocks.delete(paperId);
    }
  }

  const dispatchService = sessions
    ? createPaperDispatch({
      sdk,
      sessions,
      profiles,
      paperStore: store,
      bindings,
      resolveRoleSelection,
      getClosureSize: async paperId => {
        const meta = await store.readPaperMeta(paperId);
        return Number.isSafeInteger(meta.closureSize) ? meta.closureSize : 0;
      },
      ...(dispatchTimeoutMs ? { timeoutMs: dispatchTimeoutMs } : {}),
    })
    : null;

  /** Stage a file via Host sdk.resources.stage when available (best-effort receipt). */
  async function stageOptionalAttachment(filePath, name, mime) {
    if (typeof sdk?.resources?.stage !== 'function') return null;
    try {
      const receipt = await sdk.resources.stage({ path: filePath, name, mime, deliverAs: 'attachment' });
      const res = receipt?.resource;
      if (res && res.kind === 'session-file' && typeof res.fileId === 'string') {
        return { name, fileId: res.fileId, sessionId: res.sessionId ?? null, mime };
      }
      return null;
    } catch {
      return null;
    }
  }

  /** Single-action delivery shared by math_paper(deliver) and internal paper_deliver. */
  async function deliver({
    paperId,
    version = null,
    waiveIssues = [],
    confirmMicroEdit = false,
    staleDiffSummary = null,
    revisionScope = undefined,
  } = {}) {
    const pid = validatePaperId(paperId);
    const meta = await store.readPaperMeta(pid);
    const ver = version ? validateVersion(version) : (meta.currentVersion || meta.latestVersion || 'v1');
    const versionStatus = await store.readVersionStatus(pid, ver);

    const buildDir = store.absolutePath(pid, `versions/${ver}/builds/latest`);
    const manuscriptDir = store.absolutePath(pid, `versions/${ver}/manuscript`);
    const pdfPath = path.join(buildDir, 'main.pdf');

    let pdfStat = null;
    try { pdfStat = await fs.stat(pdfPath); } catch { pdfStat = null; }
    check(pdfStat && pdfStat.isFile() && pdfStat.size > 0, 'PAPER_DELIVER_NO_PDF',
      `Version ${ver} has no compiled non-empty main.pdf; run paper_compile first`);

    const digestInfo = await store.computeManuscriptDigest(pid, ver);
    const { texScan, compileSummary, bblBytes } = await readDeliveryCitations(store, pid, ver, digestInfo);
    const headlineCheck = await reader.verifyHeadlineFacts(meta.sources);
    const ledger = await store.readJson(pid, 'REFERENCE_LEDGER.json').catch(() => ({ schemaVersion: 1, entries: [] }));
    const citationReviews = await loadVersionReviews(store, pid, ver, 'citation');
    const refereeReviews = await loadVersionReviews(store, pid, ver, 'referee');
    const diagnoses = await loadVersionDiagnoses(store, pid, ver);
    const { latestDelivery, latestAny } = classifyVersionDiagnoses(diagnoses);
    const effectiveRevisionScope = REVISION_SCOPES.includes(revisionScope)
      ? revisionScope
      : 'math';
    const baseVersionDiff = versionStatus?.baseVersion
      ? await computeVersionManuscriptDiff(store, pid, versionStatus.baseVersion, ver).catch(() => null)
      : null;

    const base = effectiveRevisionScope === 'prose_only' && versionStatus.baseVersion && !citationReviews.length
      ? await store.readVersionStatus(pid, versionStatus.baseVersion) : null;
    const gate = evaluateReadinessGate({
      baseCitationDigest: base?.frozen && base.status === 'READY' ? base.citationDigest : null,
      manuscriptDigest: digestInfo.digest,
      texDigest: digestInfo.texDigest,
      citationDigest: digestInfo.citationDigest,
      compileSummary,
      texScan,
      headlineCheck,
      ledger,
      citationReviews,
      refereeReviews,
      waivedIssues: waiveIssues,
      confirmMicroEdit,
      staleDiffSummary,
      pipeline: versionStatus?.pipeline || 'draft',
      revisionScope: effectiveRevisionScope,
    });

    if (gate.ready) {
      if (!versionStatus.frozen && versionStatus.status !== 'READY') {
        await store.promoteVersion(pid, ver, {
          manuscriptDigest: digestInfo.digest,
          warnings: gate.warnings,
          waivedIssues: gate.waivedApplied,
        });
      }
    } else if (!versionStatus.frozen && versionStatus.status !== 'READY') {
      await store.markVersionDraft(pid, ver, {
        blockers: gate.blockers,
        warnings: gate.warnings,
        manuscriptDigest: digestInfo.digest,
      });
    }

    const zipPath = path.join(buildDir, 'arxiv-source.zip');
    check(texCompiler && typeof texCompiler.packageArxivSource === 'function',
      'PAPER_DELIVER_COMPILER_REQUIRED', 'TeX compiler service is required to package arxiv-source.zip');
    const archiveInfo = await texCompiler.packageArxivSource({
      manuscriptDir,
      bblBytes,
      outputZipPath: zipPath,
    });

    const manifestText = renderDeliveryManifest({
      paperMeta: meta,
      version: ver,
      gate,
      compileSummary,
      archiveInfo,
    });
    const manifestPath = path.join(buildDir, 'DELIVERY_MANIFEST.md');
    await fs.writeFile(manifestPath, manifestText, 'utf8');

    const stamp = gate.ready ? 'READY' : `DRAFT-${ver}`;
    const staged = [];
    for (const item of [
      { filePath: pdfPath, name: `${pid}-${ver}-${stamp}.pdf`, mime: 'application/pdf' },
      { filePath: zipPath, name: `${pid}-${ver}-arxiv-source.zip`, mime: 'application/zip' },
      { filePath: manifestPath, name: `DELIVERY_MANIFEST-${ver}.md`, mime: 'text/markdown' },
    ]) {
      const receipt = await stageOptionalAttachment(item.filePath, item.name, item.mime);
      if (receipt) staged.push(receipt);
    }

    const refreshedMeta = await store.readPaperMeta(pid);
    const latestDiagnosis = latestDelivery || latestAny;
    const expectedCheckupMode = (versionStatus?.pipeline || 'draft') === 'polish' ? 'post-revision-checkup' : 'delivery-checkup';
    const expectedCheckupFile = (versionStatus?.pipeline || 'draft') === 'polish'
      ? `versions/${ver}/reviews/diagnosis-revision-${ver}.json`
      : `versions/${ver}/reviews/diagnosis-delivery-${ver}.json`;
    return {
      ok: true,
      paperId: pid,
      version: ver,
      stamp,
      ready: gate.ready,
      revisionScope: gate.revisionScope,
      currentVersion: refreshedMeta.currentVersion,
      manuscriptDigest: digestInfo.digest,
      ...(baseVersionDiff ? { baseVersionDiff } : {}),
      blockers: gate.blockers,
      warnings: gate.warnings,
      waivedApplied: gate.waivedApplied,
      readerDiagnosis: latestDiagnosis ? {
        file: latestDiagnosis.file,
        mode: latestDiagnosis.data?.mode ?? null,
        summary: latestDiagnosis.data?.summary ?? null,
        issueCount: Array.isArray(latestDiagnosis.data?.issues) ? latestDiagnosis.data.issues.length : 0,
      } : null,
      ...(gate.ready && !latestDelivery ? {
        nextHint: `Version ${ver} is now READY and frozen. Dispatch paper-reader once (mode:"${expectedCheckupMode}", non-blocking) to leave a cold-read dissatisfaction list in ${expectedCheckupFile} so the user can decide whether to launch a guided revision.`,
      } : {}),
      artifacts: {
        pdfPath,
        pdfBytes: pdfStat.size,
        pdfPages: compileSummary?.pdfPages ?? 0,
        zipPath,
        zipBytes: archiveInfo.bytes,
        zipEntries: archiveInfo.entries,
        includesBbl: archiveInfo.includesBbl,
        manifestPath,
        staged,
      },
    };
  }

  /** Pipeline A: create paper workspace, auto-seed from sources, spawn home paper-editor, kick off V1 drafting. */
  async function create(args = {}, ctx = null) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'create arguments must be an object');

    // Preflight paper-editor role and full tool mode BEFORE writing workspace files to disk,
    // preventing orphaned workspaces when role configuration is missing or blocked.
    const wantsEditor = typeof createEditorSession === 'function' && Boolean(profiles || resolveRoleSelection);
    let editorSelection = null;
    if (wantsEditor) {
      if (typeof resolveRoleSelection === 'function') {
        editorSelection = await resolveRoleSelection('paper-editor');
      } else if (profiles && typeof profiles.getRoleModel === 'function') {
        editorSelection = await profiles.getRoleModel('paper-editor');
      }
      if (profiles && editorSelection?.agentId) {
        await ensurePaperRoleFullToolMode(profiles, 'paper-editor', editorSelection.agentId);
      }
    }

    const idempotencyKey = normalizeIdempotencyKey(args.idempotencyKey);
    return idempotency.execute({
      scope: 'paper:create',
      key: idempotencyKey,
      payload: {
        sources: args.sources,
        title: typeof args.title === 'string' ? args.title.trim() : null,
        brief: typeof args.brief === 'string' ? args.brief : '',
        paperId: args.paperId || null,
        autoDraft: args.autoDraft !== false,
      },
      reconcile: async () => {
        const papers = await store.listPapers({ includeArchived: true });
        let existing = papers.find((m) => m.idempotencyKey === idempotencyKey);
        if (!existing) return null;

        // R1: Full crash-recovery completion! If SIGKILL happened right after paper.json write
        // (before the 6 initialization docs, v1 scaffold, or Editor session + kickoff finished),
        // complete EVERY missing piece deterministically using the caller's original args (brief, autoDraft)
        // before settling the idempotency record to completed. Any I/O error aborts without duplicating.
        const requiredDocs = [
          'BRIEF.md',
          'NARRATIVE.md',
          'OUTLINE.md',
          'NOTATION.md',
          'STYLE_GUIDE.md',
          'REFERENCE_LEDGER.json',
          'versions/v1/status.json',
        ];
        const existingFiles = new Set(await store.listFiles(existing.paperId));
        const missingScaffold = requiredDocs.some((rel) => !existingFiles.has(rel));
        const needsEditor = wantsEditor && !existing.editorSession;

        let init = null;
        if (missingScaffold || needsEditor) {
          init = await reader.initializeFromSources(args.sources);
        }
        if (missingScaffold) {
          existing = await store.ensurePaperScaffold(existing.paperId, {
            title: existing.title,
            sources: existing.sources,
            brief: typeof args.brief === 'string' ? args.brief : '',
            narrative: init.narrative,
            notation: init.notation,
            referenceLedger: init.referenceLedger,
          });
          if (!Number.isInteger(existing.closureSize)) {
            existing = await store.writePaperMeta(existing.paperId, {
              ...existing,
              closureSize: init.closure.totalFacts,
            });
          }
        }

        const autoDraft = args.autoDraft !== false;
        const needsKickoff = wantsEditor && autoDraft && typeof sendEditorMessage === 'function' && existing.kickoffSent !== true;
        let editorSession = existing.editorSession || null;
        if (needsEditor) {
          editorSession = await createEditorSession(sdk, {
            profiles,
            paperId: existing.paperId,
            title: existing.title,
            cwd: store.absolutePath(existing.paperId),
            selection: editorSelection,
            sourceProjectId: existing.sources?.[0]?.projectId ?? null,
          });
          existing = await store.writePaperMeta(existing.paperId, {
            ...existing,
            editorSession,
          });
        }
        if (editorSession) {
          bindings.register({
            sessionPath: editorSession.sessionPath,
            sessionId: editorSession.sessionId,
            paperId: existing.paperId,
            roleId: 'paper-editor',
            activeVersion: existing.latestVersion || 'v1',
            pipeline: 'draft',
          });
          if (needsKickoff) {
            if (!init) init = await reader.initializeFromSources(args.sources);
            const kickoff = buildDraftKickoffPrompt({ meta: existing, skeleton: init.skeleton });
            await sendEditorMessage(sdk, editorSession, kickoff);
            existing = await store.writePaperMeta(existing.paperId, {
              ...existing,
              kickoffSent: true,
            });
          }
        }

        return {
          ok: true,
          paperId: existing.paperId,
          title: existing.title,
          sources: existing.sources,
          closureSize: existing.closureSize ?? init?.closure?.totalFacts ?? 0,
          ...(init ? {
            requiresExplicitPivotSelection: init.skeleton.requiresExplicitPivotSelection,
            seededLedgerEntries: init.referenceLedger.entries.length,
          } : {}),
          currentVersion: existing.currentVersion ?? null,
          latestVersion: existing.latestVersion || 'v1',
          autoDraft: existing.autoDraft !== false,
          editorSession: editorSession
            ? { sessionId: editorSession.sessionId, sessionPath: editorSession.sessionPath, title: editorSession.title, namespace: editorSession.namespace, visibility: editorSession.visibility }
            : null,
        };
      },
      run: async () => {
        const init = await reader.initializeFromSources(args.sources);

        const defaultTitle = init.sources.length === 1
          ? `Manuscript from ${init.sources[0].label}`
          : `Unified Study: ${init.sources.map(s => s.label).join(' & ')}`;
        const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : defaultTitle;
        const autoDraft = args.autoDraft !== false;

        // Write idempotencyKey & closureSize atomically inside the VERY FIRST paper.json write
        // so there is zero crash window between workspace creation and idempotencyKey persistence!
        const updatedMeta = await store.createPaper({
          paperId: args.paperId || null,
          title,
          sources: init.sources,
          brief: typeof args.brief === 'string' ? args.brief : '',
          narrative: init.narrative,
          notation: init.notation,
          referenceLedger: init.referenceLedger,
          autoDraft,
          closureSize: init.closure.totalFacts,
          idempotencyKey: idempotencyKey || null,
          creator: ctx?.sessionPath ? { label: await callerLabel(sdk, ctx) } : null,
        });

        let editorSession = null;
        if (wantsEditor) {
          editorSession = await createEditorSession(sdk, {
            profiles,
            paperId: updatedMeta.paperId,
            title: updatedMeta.title,
            cwd: store.absolutePath(updatedMeta.paperId),
            selection: editorSelection,
            sourceProjectId: updatedMeta.sources?.[0]?.projectId ?? null,
          });
          await store.writePaperMeta(updatedMeta.paperId, {
            ...updatedMeta,
            editorSession,
          });
          bindings.register({
            sessionPath: editorSession.sessionPath,
            sessionId: editorSession.sessionId,
            paperId: updatedMeta.paperId,
            roleId: 'paper-editor',
            activeVersion: 'v1',
            pipeline: 'draft',
          });
          if (autoDraft && typeof sendEditorMessage === 'function') {
            const kickoff = buildDraftKickoffPrompt({ meta: updatedMeta, skeleton: init.skeleton });
            await sendEditorMessage(sdk, editorSession, kickoff);
            await store.writePaperMeta(updatedMeta.paperId, {
              ...updatedMeta,
              editorSession,
              kickoffSent: true,
            });
          }
        }

        return {
          ok: true,
          paperId: updatedMeta.paperId,
          title: updatedMeta.title,
          sources: updatedMeta.sources,
          closureSize: init.closure.totalFacts,
          requiresExplicitPivotSelection: init.skeleton.requiresExplicitPivotSelection,
          seededLedgerEntries: init.referenceLedger.entries.length,
          currentVersion: null,
          latestVersion: 'v1',
          autoDraft,
          editorSession: editorSession
            ? { sessionId: editorSession.sessionId, sessionPath: editorSession.sessionPath, title: editorSession.title, namespace: editorSession.namespace, visibility: editorSession.visibility }
            : null,
        };
      },
    });
  }

  /** Resume an existing workspace: attach a missing paper-editor session (e.g. after setup failure) or nudge an existing one. */
  async function resume(args = {}) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'resume arguments must be an object');
    const pid = validatePaperId(args.paperId);
    const meta = await store.readPaperMeta(pid);
    const activeVersion = meta.latestVersion || meta.currentVersion || 'v1';
    const activeStatus = await store.readVersionStatus(pid, activeVersion).catch(() => null);
    const activePipeline = activeStatus?.pipeline === 'polish' ? 'polish' : 'draft';
    const instructions = typeof args.instructions === 'string' ? args.instructions.trim() : '';

    if (!meta.editorSession?.sessionId || !meta.editorSession?.sessionPath) {
      check(typeof createEditorSession === 'function' && Boolean(profiles || resolveRoleSelection),
        'PAPER_EDITOR_UNAVAILABLE', 'Paper editor session creator is unavailable');
      const editorSelection = typeof resolveRoleSelection === 'function'
        ? await resolveRoleSelection('paper-editor')
        : await profiles.getRoleModel('paper-editor');
      if (profiles && editorSelection?.agentId) {
        await ensurePaperRoleFullToolMode(profiles, 'paper-editor', editorSelection.agentId);
      }
      const editorSession = await createEditorSession(sdk, {
        profiles,
        paperId: pid,
        title: meta.title,
        cwd: store.absolutePath(pid),
        selection: editorSelection,
        sourceProjectId: meta.sources?.[0]?.projectId ?? null,
      });
      const savedMeta = await store.writePaperMeta(pid, {
        ...meta,
        editorSession,
      });
      bindings.register({
        sessionPath: editorSession.sessionPath,
        sessionId: editorSession.sessionId,
        paperId: pid,
        roleId: 'paper-editor',
        activeVersion,
        pipeline: activePipeline,
      });
      if (args.autoDraft !== false && typeof sendEditorMessage === 'function') {
        const totalFacts = Number.isSafeInteger(savedMeta.closureSize) ? savedMeta.closureSize : 0;
        const baseKickoff = buildDraftKickoffPrompt({
          meta: savedMeta,
          skeleton: { totalFacts, requiresExplicitPivotSelection: totalFacts >= 10 },
        });
        const prompt = instructions
          ? `${baseKickoff}\n\n## Additional User Instructions\n${instructions}`
          : baseKickoff;
        await sendEditorMessage(sdk, editorSession, prompt);
      }
      return {
        ok: true,
        paperId: pid,
        resumed: 'editor-created',
        version: activeVersion,
        editorSession: {
          sessionId: editorSession.sessionId,
          sessionPath: editorSession.sessionPath,
          title: editorSession.title,
          namespace: editorSession.namespace,
          visibility: editorSession.visibility,
        },
      };
    }

    bindings.register({
      sessionPath: meta.editorSession.sessionPath,
      sessionId: meta.editorSession.sessionId,
      paperId: pid,
      roleId: 'paper-editor',
      activeVersion,
      pipeline: activePipeline,
    });
    if (typeof sendEditorMessage === 'function') {
      const msg = instructions
        || `Please resume working on **${meta.title}** (\`${pid}\`, version \`${activeVersion}\`). Inspect current workspace state via \`paper_file(list)\` and continue from where the pipeline left off until \`paper_deliver\` completes.`;
      await sendEditorMessage(sdk, meta.editorSession, msg);
    }
    return {
      ok: true,
      paperId: pid,
      resumed: 'message-sent',
      version: activeVersion,
      editorSession: {
        sessionId: meta.editorSession.sessionId,
        sessionPath: meta.editorSession.sessionPath,
        title: meta.editorSession.title ?? null,
      },
    };
  }

  /** Pipeline B: fork frozen currentVersion (READY) into next version vN and trigger polishing workflow. */
  async function polish(args = {}) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'polish arguments must be an object');
    const pid = validatePaperId(args.paperId);
    const meta = await store.readPaperMeta(pid);
    check(typeof meta.currentVersion === 'string' && meta.currentVersion, 'PAPER_POLISH_REQUIRES_READY',
      `Paper ${pid} has no READY currentVersion yet; complete V1 drafting before polishing`);

    const baseVersion = meta.currentVersion;
    const baseStatus = await store.readVersionStatus(pid, baseVersion);
    check(baseStatus.status === 'READY' && baseStatus.frozen === true, 'PAPER_POLISH_REQUIRES_READY',
      `Base version ${baseVersion} must be READY and frozen`);

    const theme = ['structure', 'prose', 'custom'].includes(args.theme) ? args.theme : 'structure';
    const revisionScope = REVISION_SCOPES.includes(args.revisionScope)
      ? args.revisionScope
      : (theme === 'prose' ? 'prose_only' : 'math');
    const instructions = typeof args.instructions === 'string' ? args.instructions.trim() : '';
    const baseDiagnoses = await loadVersionDiagnoses(store, pid, baseVersion);
    const { latestDelivery: baseDeliveryDiag, latestAny: baseAnyDiag } = classifyVersionDiagnoses(baseDiagnoses);
    const priorDiagnosisFile = (baseDeliveryDiag || baseAnyDiag)?.file ?? null;

    const polishPlan = {
      schemaVersion: 2,
      theme,
      revisionScope,
      baseVersion,
      priorDiagnosisFile,
      instructions,
      createdAt: Date.now(),
      goals: [],
    };
    const nextStatus = await store.createVersion(pid, {
      pipeline: 'polish',
      baseVersion,
      polishPlan,
    });
    const newVersion = nextStatus.version;

    if (meta.editorSession?.sessionPath) {
      bindings.updateVersion(meta.editorSession.sessionPath, newVersion, 'polish');
      if (typeof sendEditorMessage === 'function') {
        const msg = buildPolishKickoffPrompt({
          meta,
          baseVersion,
          newVersion,
          theme,
          revisionScope,
          instructions,
          priorDiagnosisFile,
        });
        await sendEditorMessage(sdk, meta.editorSession, msg);
      }
    }

    return {
      ok: true,
      paperId: pid,
      pipeline: 'polish',
      theme,
      revisionScope,
      baseVersion,
      priorDiagnosisFile,
      version: newVersion,
      currentVersion: meta.currentVersion,
      editorSession: meta.editorSession
        ? { sessionId: meta.editorSession.sessionId, sessionPath: meta.editorSession.sessionPath }
        : null,
    };
  }

  async function list(args = {}) {
    const papers = await store.listPapers({ includeArchived: Boolean(args?.includeArchived) });
    const items = await Promise.all(papers.map(async meta => {
      const latestVer = meta.latestVersion || 'v1';
      const latestStatus = await store.readVersionStatus(meta.paperId, latestVer).catch(() => null);
      const compile = await store.readJson(meta.paperId, `versions/${latestVer}/builds/latest/summary.json`).catch(() => null);
      return {
        paperId: meta.paperId,
        title: meta.title,
        sources: meta.sources,
        currentVersion: meta.currentVersion,
        latestVersion: latestVer,
        versions: meta.versions,
        archived: Boolean(meta.archived),
        latestStatus: latestStatus?.status || 'UNKNOWN',
        pdfPages: compile?.pdfPages ?? null,
        compileOk: compile?.ok ?? null,
        editorSessionId: meta.editorSession?.sessionId ?? null,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      };
    }));
    const page = queryListItems(items, {
      query: args?.query ?? null,
      fields: args?.fields ?? null,
      limit: args?.limit ?? null,
      cursor: args?.cursor ?? null,
      scope: JSON.stringify(['papers:list', Boolean(args?.includeArchived)]),
    });
    return {
      ok: true,
      count: page.count,
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      papers: page.items,
    };
  }

  async function status(args = {}) {
    const pid = validatePaperId(args?.paperId);
    const meta = await store.readPaperMeta(pid);
    const versionSummaries = [];
    for (const ver of meta.versions || []) {
      const st = await store.readVersionStatus(pid, ver).catch(() => null);
      const polishPlan = await store.readPolishPlan(pid, ver).catch(() => null);
      const compile = await store.readJson(pid, `versions/${ver}/builds/latest/summary.json`).catch(() => null);
      const auditReviews = await loadVersionReviews(store, pid, ver, 'audit');
      const citationReviews = await loadVersionReviews(store, pid, ver, 'citation');
      const refereeReviews = await loadVersionReviews(store, pid, ver, 'referee');
      const diagnoses = await loadVersionDiagnoses(store, pid, ver);
      const { latestSkeleton, latestDelivery, latestAny } = classifyVersionDiagnoses(diagnoses);
      const latestDiagnosis = latestDelivery || latestAny;
      const latestCitationAudit = citationReviews.at(-1) || null;
      const sections = (await store.listFiles(pid, `versions/${ver}/manuscript/sections`))
        .map(f => f.slice(`versions/${ver}/manuscript/sections/`.length));
      versionSummaries.push({
        version: ver,
        pipeline: st?.pipeline || 'draft',
        status: st?.status || 'UNKNOWN',
        frozen: Boolean(st?.frozen),
        baseVersion: st?.baseVersion ?? null,
        revisionScope: polishPlan?.revisionScope ?? st?.polishPlan?.revisionScope ?? null,
        sections,
        compile: compile ? {
          ok: compile.ok,
          pdfPages: compile.pdfPages,
          errorCount: compile.errors?.length ?? 0,
          warnings: compile.warnings,
          manuscriptDigest: compile.manuscriptDigest,
        } : null,
        citationAudit: {
          rounds: citationReviews.length,
          latestVerdict: latestCitationAudit?.verdict ?? null,
          openMustFixCount: latestCitationAudit?.openMustFixCount ?? 0,
        },
        referee: {
          rounds: refereeReviews.length,
          openMustFixCount: computeOpenMustFixIssues(refereeReviews).length,
          latestVerdict: refereeReviews.at(-1)?.verdict ?? null,
        },
        reader: {
          count: diagnoses.length,
          files: diagnoses.map(d => d.file),
          latestFile: latestDiagnosis?.file ?? null,
          issueCount: Array.isArray(latestDiagnosis?.data?.issues) ? latestDiagnosis.data.issues.length : 0,
          summary: typeof latestDiagnosis?.data?.summary === 'string' ? latestDiagnosis.data.summary : null,
          skeletonCheck: latestSkeleton ? {
            file: latestSkeleton.file,
            issueCount: Array.isArray(latestSkeleton.data?.issues) ? latestSkeleton.data.issues.length : 0,
            summary: typeof latestSkeleton.data?.summary === 'string' ? latestSkeleton.data.summary : null,
          } : null,
          deliveryCheckup: latestDelivery ? {
            file: latestDelivery.file,
            issueCount: Array.isArray(latestDelivery.data?.issues) ? latestDelivery.data.issues.length : 0,
            summary: typeof latestDelivery.data?.summary === 'string' ? latestDelivery.data.summary : null,
          } : null,
        },
        ...(auditReviews.length > 0 ? {
          legacyAuditor: {
            rounds: auditReviews.length,
            openMustFixCount: computeOpenMustFixIssues(auditReviews).length,
            latestVerdict: auditReviews.at(-1)?.verdict ?? null,
          },
        } : {}),
      });
    }

    const ledger = await store.readJson(pid, 'REFERENCE_LEDGER.json').catch(() => ({ entries: [] }));
    const ledgerCounts = { verified: 0, mismatch: 0, unverified: 0, hallucinated: 0, user_accepted: 0 };
    for (const e of ledger.entries || []) {
      if (Object.hasOwn(ledgerCounts, e.status)) ledgerCounts[e.status] += 1;
    }

    const [artifactBindings, refinementProposals, revocationAlerts] = await Promise.all([
      typeof reader.inspectPinnedArtifactUpdates === 'function'
        ? reader.inspectPinnedArtifactUpdates(meta.sources).catch(() => [])
        : Promise.resolve([]),
      typeof store.readProposals === 'function'
        ? store.readProposals(pid).catch(() => [])
        : Promise.resolve([]),
      typeof store.readRevocationAlerts === 'function'
        ? store.readRevocationAlerts(pid).catch(() => [])
        : Promise.resolve([]),
    ]);

    return {
      ok: true,
      paperId: meta.paperId,
      title: meta.title,
      sources: meta.sources,
      closureSize: meta.closureSize ?? null,
      currentVersion: meta.currentVersion,
      latestVersion: meta.latestVersion,
      archived: Boolean(meta.archived),
      editorSession: meta.editorSession
        ? { sessionId: meta.editorSession.sessionId, sessionPath: meta.editorSession.sessionPath, title: meta.editorSession.title }
        : null,
      citationLedger: { total: (ledger.entries || []).length, countsByStatus: ledgerCounts },
      artifactBindings,
      refinementProposals,
      revocationAlerts,
      versions: versionSummaries,
    };
  }

  async function archive(args = {}) {
    const pid = validatePaperId(args?.paperId);
    const archived = args?.archived !== false;
    const updated = await store.archivePaper(pid, archived);
    return { ok: true, paperId: updated.paperId, archived: updated.archived };
  }

  async function listSources(args = {}) {
    check(typeof query.listProjects === 'function', 'PAPER_QUERY_UNAVAILABLE', 'Source project listing is unavailable');
    const res = await query.listProjects({ includeSubprojects: Boolean(args?.includeSubprojects) });
    return { ok: true, ...res };
  }

  async function inspectSource(args = {}) {
    check(isPlainObject(args) && typeof args.projectId === 'string' && args.projectId.trim(),
      'PAPER_INVALID_INPUT', 'projectId is required for inspect_source');
    check(typeof query.inspectProject === 'function', 'PAPER_QUERY_UNAVAILABLE', 'Source project inspection is unavailable');
    const res = await query.inspectProject({ projectId: args.projectId.trim() });
    return { ok: true, ...res };
  }

  async function roleStatus() {
    const roles = await Promise.all(PAPER_ROLE_IDS.map(async role => {
      try {
        let sel = null;
        if (typeof resolveRoleSelection === 'function') {
          sel = await resolveRoleSelection(role);
        } else if (profiles && typeof profiles.getRoleModel === 'function') {
          sel = await profiles.getRoleModel(role);
        } else {
          return { role, configured: false, model: null, errorCode: 'PROFILES_UNAVAILABLE' };
        }
        const model = sel?.model && typeof sel.model.provider === 'string' && typeof sel.model.id === 'string'
          ? { provider: sel.model.provider, id: sel.model.id }
          : null;
        let toolCallMode = null;
        if (profiles && typeof profiles.getRoleToolStatus === 'function' && model && sel?.agentId) {
          try {
            const st = await profiles.getRoleToolStatus(role);
            if (typeof st?.resolvedMode === 'string') toolCallMode = st.resolvedMode;
          } catch {
            // Optional diagnostic
          }
        }
        return {
          role,
          configured: Boolean(model && sel?.agentId),
          model,
          ...(toolCallMode ? { toolCallMode } : {}),
          ...(typeof sel?.thinkingLevel === 'string' && sel.thinkingLevel ? { thinkingLevel: sel.thinkingLevel } : {}),
        };
      } catch (err) {
        return {
          role,
          configured: false,
          model: null,
          errorCode: typeof err?.code === 'string' ? err.code : 'ROLE_NOT_CONFIGURED',
        };
      }
    }));
    const missingRoles = roles.filter(r => !r.configured).map(r => r.role);
    return {
      ok: true,
      ready: missingRoles.length === 0,
      missingRoles,
      roles,
    };
  }

  async function handlesSession(ctx) {
    if (!isPlainObject(ctx) || typeof ctx.sessionPath !== 'string' || !ctx.sessionPath) return false;
    try {
      await bindings.resolve(ctx);
      return true;
    } catch {
      return false;
    }
  }

  async function handlesLiteratureSession(ctx) {
    if (!isPlainObject(ctx) || typeof ctx.sessionPath !== 'string' || !ctx.sessionPath) return false;
    try {
      const binding = await bindings.resolve(ctx);
      return binding.roleId === 'paper-citation' || binding.roleId === 'paper-editor';
    } catch {
      return false;
    }
  }

  async function searchArxivTheorems(args, ctx) {
    await bindings.authorize('search_arxiv_theorems', ctx);
    check(literature && typeof literature.search === 'function', 'PAPER_LITERATURE_UNAVAILABLE',
      'Matlas literature service is not configured for Paper Studio');
    check(isPlainObject(args) && typeof args.query === 'string' && args.query.trim().length > 0
      && !args.query.includes('\0') && Buffer.byteLength(args.query) <= 16384,
    'PAPER_INVALID_INPUT', 'search_arxiv_theorems requires a non-empty query string (<=16384 bytes)');
    const numResults = args.num_results === undefined || args.num_results === null ? 10 : args.num_results;
    check(Number.isInteger(numResults) && numResults >= 1 && numResults <= 100,
      'PAPER_INVALID_INPUT', 'num_results must be an integer between 1 and 100');
    return literature.search(args.query, numResults);
  }

  /** Phase 4B: Editor creates a structured Refinement Proposal (never auto-launches refinement). */
  async function proposeRefinement(paperId, rawProposal = {}, { activeVersion = null, createdBy = 'paper-editor' } = {}) {
    const pid = validatePaperId(paperId);
    const idempotencyKey = normalizeIdempotencyKey(rawProposal?.idempotencyKey);
    return idempotency.execute({
      scope: `paper:propose:${pid}`,
      key: idempotencyKey,
      payload: {
        paperId: pid,
        sourceProjectId: rawProposal?.sourceProjectId ?? null,
        sourceArtifactId: rawProposal?.sourceArtifactId ?? null,
        changeCategory: rawProposal?.changeCategory ?? 'substantive_math',
        targetFactIds: rawProposal?.targetFactIds ?? [],
        motivation: rawProposal?.motivation ?? '',
        candidateArgument: rawProposal?.candidateArgument ?? '',
        affectedSections: rawProposal?.affectedSections ?? [],
        suggestedScope: rawProposal?.suggestedScope ?? null,
      },
      reconcile: async () => {
        const existing = await store.readProposals(pid);
        const found = existing.find((p) => p.idempotencyKey === idempotencyKey);
        return found ? { ok: true, proposal: found } : null;
      },
      run: async () => withPaperProposalLock(pid, async () => {
        const meta = await store.readPaperMeta(pid);
        const proposal = createRefinementProposalRecord(rawProposal, {
          paperMeta: meta,
          activeVersion: activeVersion || meta.latestVersion || meta.currentVersion || 'v1',
          createdBy,
        });
        const record = idempotencyKey ? { ...proposal, idempotencyKey } : proposal;
        const existing = await store.readProposals(pid);
        existing.push(record);
        await store.saveProposals(pid, existing);
        return { ok: true, proposal: record };
      }),
    });
  }

  /** Phase 4B: List Refinement Proposals for one paper or across all papers. */
  async function listProposals(args = {}) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'list_proposals arguments must be an object');
    if (args.includeArchived !== undefined && args.includeArchived !== null) {
      check(typeof args.includeArchived === 'boolean', 'PAPER_INVALID_INPUT', 'includeArchived must be a boolean');
    }
    if (args.paperId !== undefined && args.paperId !== null) {
      const pid = validatePaperId(args.paperId);
      await store.readPaperMeta(pid);
      const proposals = await store.readProposals(pid);
      const page = queryListItems(proposals, {
        query: args.query ?? null,
        fields: args.fields ?? null,
        limit: args.limit ?? null,
        cursor: args.cursor ?? null,
        scope: JSON.stringify(['papers:proposals', `paper:${pid}`]),
      });
      return {
        ok: true,
        paperId: pid,
        count: page.count,
        total: page.total,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        proposals: page.items,
      };
    }
    const papers = await store.listPapers({ includeArchived: Boolean(args.includeArchived) });
    const all = [];
    for (const meta of papers) {
      const listForPaper = await store.readProposals(meta.paperId);
      all.push(...listForPaper);
    }
    all.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const page = queryListItems(all, {
      query: args.query ?? null,
      fields: args.fields ?? null,
      limit: args.limit ?? null,
      cursor: args.cursor ?? null,
      scope: JSON.stringify(['papers:proposals', 'global', Boolean(args.includeArchived)]),
    });
    return {
      ok: true,
      count: page.count,
      total: page.total,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      proposals: page.items,
    };
  }

  /**
   * Phase 4B: User authorizes a pending Editor Refinement Proposal, spawning a formal
   * Proof Refinement Branch & Task on the source project without altering the paper.
   * Serialize the decision and persist its checkpoints before proceeding to the next side effect.
   */
  async function authorizeProposal(args = {}, ctx) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'authorize_proposal arguments must be an object');
    const pid = validatePaperId(args.paperId);
    const proposalId = validateProposalId(args.proposalId);
    if (args.baseArtifactId !== undefined && args.baseArtifactId !== null) {
      check(typeof args.baseArtifactId === 'string' && /^pa-[a-f0-9]{12}$/.test(args.baseArtifactId.trim()),
        'PAPER_INVALID_INPUT', 'baseArtifactId must be a valid artifact ID matching /^pa-[a-f0-9]{12}$/');
    }
    if (args.branchName !== undefined && args.branchName !== null) {
      check(typeof args.branchName === 'string' && !args.branchName.includes('\0') && args.branchName.trim().length > 0 && args.branchName.trim().length <= 160,
        'PAPER_INVALID_INPUT', 'branchName must be a non-empty string (<= 160 chars)');
    }
    check((typeof startRefinementFromProposal === 'function')
      || (proofRefinement && typeof proofRefinement.createBranch === 'function' && typeof proofRefinement.createTask === 'function'),
      'PAPER_REFINEMENT_UNAVAILABLE', 'ProofRefinementService is not attached to PaperService');

    return withPaperProposalLock(pid, async () => {
      await store.readPaperMeta(pid);
      const proposals = await store.readProposals(pid);
      const idx = proposals.findIndex((p) => p.proposalId === proposalId);
      check(idx >= 0, 'PAPER_PROPOSAL_NOT_FOUND', `Refinement proposal ${proposalId} not found in ${pid}`);
      const proposal = proposals[idx];
      const operationId = `paper:${pid}:${proposalId}`;
      const projectId = proposal.sourceProjectId;
      const withRefiner = typeof startRefinementFromProposal === 'function';
      const previous = proposal.refinementLink;
      const resuming = proposal.status === 'authorized' && previous?.operationId === operationId
        && previous.projectId === projectId && previous.withRefiner === withRefiner
        && (['creating_branch', 'branch_created'].includes(previous.launchStatus)
          || (withRefiner && ['task_created', 'session_bound', 'kickoff_unconfirmed'].includes(previous.launchStatus)));
      check(resuming || (proposal.status === 'pending_authorization' && !previous), 'PAPER_PROPOSAL_NOT_PENDING',
        `Proposal ${proposalId} is already "${proposal.status}" and cannot be authorized again`);
      check(args.authorized === true || (resuming && args.authorized == null), 'PAPER_PROPOSAL_AUTHORIZATION_REQUIRED',
        'Starting a source-project Refinement Task requires a decision by the user or Director (authorized: true)');
      if (resuming) {
        check(previous.authorizedBy && previous.authorizedAt && previous.baseArtifactId && previous.branchName
          && (!args.baseArtifactId || args.baseArtifactId.trim() === previous.baseArtifactId)
          && (!args.branchName || args.branchName.trim() === previous.branchName),
        'IDEMPOTENCY_KEY_CONFLICT', 'An authorized proposal cannot change its baseline or branch name');
        check(previous.launchStatus !== 'kickoff_unconfirmed', 'REFINEMENT_KICKOFF_UNCONFIRMED',
          `Task ${previous.taskId} is already authorized. Check the bound Refiner session; kickoff was not confirmed and will not be resent.`);
      }

      // Do not follow a changed canonical pointer on retry.
      let baseArtifactId = previous?.baseArtifactId || args.baseArtifactId?.trim() || proposal.sourceArtifactId;
      if (!baseArtifactId && proofArtifacts && typeof proofArtifacts.list === 'function') {
        const listed = await proofArtifacts.list({ projectId: proposal.sourceProjectId, refreshValidity: true });
        baseArtifactId = listed.canonicalArtifactId
          || (listed.artifacts || []).find((a) => a.currentValidity?.status === 'valid')?.artifactId
          || null;
      }
      check(baseArtifactId, 'PAPER_PROPOSAL_BASE_ARTIFACT_REQUIRED',
        `No valid baseArtifactId available on ${proposal.sourceProjectId}; extract a Proof Artifact first or pass baseArtifactId explicitly`);

      const branchName = previous?.branchName || args.branchName?.trim()
        || `Paper ${pid} (${proposal.sourcePaperVersion}): ${proposal.proposalId}`;
      const scope = proposal.suggestedScope || {};
      const taskObjective = `${scope.objective || proposal.motivation}\n\n[From Paper Proposal ${proposal.proposalId} (${pid} ${proposal.sourcePaperVersion})]\nCandidate argument: ${proposal.candidateArgument}`.slice(0, 4096);
      const taskScope = {
        targetFactIds: scope.targetFactIds || proposal.targetFactIds,
        forbidFactIds: scope.forbidFactIds || [],
        preserveFactIds: scope.preserveFactIds || [],
        preferredMethods: scope.preferredMethods || [],
        excludedMethods: scope.excludedMethods || [],
      };
      const authorizedBy = previous?.authorizedBy || await callerLabel(sdk, ctx);
      const taskType = scope.taskType || 'replace';
      const requestDigest = hashRequestPayload({
        operationId, projectId, baseArtifactId, branchName, withRefiner, authorizedBy,
        taskType, taskScope, taskObjective, candidateArgument: proposal.candidateArgument,
      });
      check(!resuming || previous.requestDigest === requestDigest, 'IDEMPOTENCY_KEY_CONFLICT',
        'The proposal changed after authorization');
      let link = previous || {
        operationId, projectId, baseArtifactId, branchName, withRefiner, requestDigest,
        authorizedBy, authorizedAt: new Date().toISOString(),
      };
      async function checkpoint(launchStatus, fields = {}) {
        link = { ...link, ...fields, launchStatus };
        proposals[idx] = { ...proposal, status: 'authorized', refinementLink: link, updatedAt: new Date().toISOString() };
        await store.saveProposals(pid, proposals);
      }

      async function ensureTask(service) {
        const initialTask = {
          projectId, type: taskType, objective: taskObjective, scope: taskScope,
          createdBy: authorizedBy, idempotencyKey: `${operationId}:task`,
        };
        if (!link.branchId) {
          const { branch } = await service.createBranch({
            projectId, baseArtifactId, name: branchName, objective: withRefiner ? taskObjective : proposal.motivation,
            createdBy: authorizedBy, idempotencyKey: `${operationId}:branch`,
          }, { initialTask, beforeCreate: () => checkpoint('creating_branch') });
          await checkpoint('branch_created', { branchId: branch.branchId });
        }
        const { branchId } = link;
        const { branch } = await service.getBranch({ projectId, branchId });
        check(branch.createdBy === authorizedBy && branch.baseArtifactId === baseArtifactId
          && branch.idempotencyKey === `${operationId}:branch`, 'IDEMPOTENCY_KEY_CONFLICT', 'Proposal branch changed');
        if (!link.taskId) {
          const { task } = await service.createTask({ ...initialTask, branchId });
          await checkpoint('task_created', { taskId: task.taskId });
        }
        const { task } = await service.getTask({ projectId, taskId: link.taskId });
        check(task.createdBy === authorizedBy && task.branchId === branchId && task.idempotencyKey === initialTask.idempotencyKey
          && (!link.refinerSessionId || (branch.leadSession?.sessionId === link.refinerSessionId
            && branch.leadSession.sessionPath === link.refinerSessionPath)),
        'IDEMPOTENCY_KEY_CONFLICT', 'The saved refinement does not match the authorization');
        return { branch, task };
      }

      const result = withRefiner ? await startRefinementFromProposal({
        operationId, projectId, baseArtifactId, branchName, objective: taskObjective,
        taskType, constraints: taskScope, workerTask: proposal.candidateArgument, createdBy: authorizedBy, ensureTask, checkpoint,
      }) : await ensureTask(proofRefinement);
      const { branch, task, refinerSessionId, refinerSessionPath, refinerTitle } = result;
      if (withRefiner) {
        check(result.status === 'started' && link.launchStatus === 'session_bound'
          && refinerSessionId && refinerSessionId === link.refinerSessionId && refinerSessionPath === link.refinerSessionPath,
        'REFINEMENT_KICKOFF_UNCONFIRMED', 'The Refiner launch did not return a matching kickoff receipt.');
        await checkpoint('started');
      }
      return {
        ok: true, paperId: pid, proposal: proposals[idx], branch, task,
        ...(refinerSessionId ? { refinerSessionId, refinerSessionPath, refinerTitle } : {}),
      };
    });
  }

  /** Phase 4B: Reject an Editor Refinement Proposal without touching the source project. */
  async function rejectProposal(args = {}, ctx) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'reject_proposal arguments must be an object');
    const pid = validatePaperId(args.paperId);
    const proposalId = validateProposalId(args.proposalId);
    if (args.reason !== undefined && args.reason !== null) {
      check(typeof args.reason === 'string' && !args.reason.includes('\0') && Buffer.byteLength(args.reason, 'utf8') <= 2048,
        'PAPER_INVALID_INPUT', 'reason must be a string (<= 2048 bytes)');
    }
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 2048) : '';
    return withPaperProposalLock(pid, async () => {
      await store.readPaperMeta(pid);
      const proposals = await store.readProposals(pid);
      const idx = proposals.findIndex((p) => p.proposalId === proposalId);
      check(idx >= 0, 'PAPER_PROPOSAL_NOT_FOUND', `Refinement proposal ${proposalId} not found in ${pid}`);
      const proposal = proposals[idx];
      check(proposal.status === 'pending_authorization', 'PAPER_PROPOSAL_NOT_PENDING',
        `Proposal ${proposalId} is already "${proposal.status}"`);

      const now = new Date().toISOString();
      const updated = {
        ...proposal,
        status: 'rejected',
        rejectedBy: await callerLabel(sdk, ctx),
        rejectionReason: reason || 'Rejected',
        updatedAt: now,
      };
      proposals[idx] = updated;
      await store.saveProposals(pid, proposals);
      return { ok: true, paperId: pid, proposal: updated };
    });
  }

  /**
   * Phase 4C: Cross-version revocation broadcast into Paper Studio.
   * Scans all papers bound to `projectId` (both pinned Proof Artifact papers and legacy project papers),
   * records non-destructive revocation alerts in REVOCATION_ALERTS.json (never modifying frozen vN snapshots),
   * and returns the exact list of affected papers.
   */
  async function scanRevocationImpact({ projectId, revokedFactIds = [], reason = '' } = {}) {
    const revSet = new Set(Array.isArray(revokedFactIds) ? revokedFactIds : []);
    if (!projectId || revSet.size === 0) {
      return { projectId: projectId || null, affectedPapers: [] };
    }
    const papers = await store.listPapers({ includeArchived: true });
    const affectedPapers = [];
    const now = new Date().toISOString();

    for (const meta of papers) {
      const matchingSources = (meta.sources || []).filter((s) => s.projectId === projectId);
      if (matchingSources.length === 0) continue;

      const hitArtifacts = [];
      const hitHeadlines = [];
      for (const src of matchingSources) {
        if (src.artifactId && proofArtifacts && typeof proofArtifacts.get === 'function') {
          try {
            const { artifact } = await proofArtifacts.get({
              projectId,
              artifactId: src.artifactId,
              refreshValidity: true,
            });
            const closureHit = (artifact.proofManifest?.closureFactIds || []).filter((fid) => revSet.has(fid));
            const liveRevoked = artifact.currentValidity?.revokedFactIds || [];
            const affectedIds = [...new Set([...closureHit, ...liveRevoked])];
            if (artifact.currentValidity?.status === 'invalid' || affectedIds.length > 0) {
              hitArtifacts.push({
                artifactId: src.artifactId,
                artifactDisplayVersion: src.artifactDisplayVersion || artifact.displayVersion,
                artifactContentHash: src.artifactContentHash || artifact.contentHash,
                revokedFactIds: affectedIds,
                currentValidity: artifact.currentValidity,
              });
            }
          } catch {
            hitArtifacts.push({
              artifactId: src.artifactId,
              revokedFactIds: [...revSet],
              currentValidity: { status: 'invalid', reason: 'Pinned artifact check failed after revocation' },
            });
          }
        } else {
          for (const fid of src.headlineFactIds || []) {
            if (revSet.has(fid)) hitHeadlines.push(fid);
          }
        }
      }

      if (hitArtifacts.length > 0 || hitHeadlines.length > 0) {
        const alert = {
          alertId: `rev-alert-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
          projectId,
          revokedFactIds: [...revSet],
          reason: typeof reason === 'string' ? reason.slice(0, 1024) : '',
          affectedArtifacts: hitArtifacts,
          affectedHeadlineFactIds: hitHeadlines,
          recordedAt: now,
          historicalVersionsPreserved: true,
        };
        const existingAlerts = await store.readRevocationAlerts(meta.paperId);
        existingAlerts.push(alert);
        await store.saveRevocationAlerts(meta.paperId, existingAlerts);
        affectedPapers.push({
          paperId: meta.paperId,
          title: meta.title,
          currentVersion: meta.currentVersion,
          latestVersion: meta.latestVersion,
          affectedArtifacts: hitArtifacts,
          affectedHeadlineFactIds: hitHeadlines,
          alertId: alert.alertId,
        });
      }
    }

    return { projectId, affectedPapers };
  }

  async function invoke(args, ctx) {
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_INVALID_INPUT', 'action is required');
    if (args.action === 'list_sources') return listSources(args);
    if (args.action === 'inspect_source') return inspectSource(args);
    if (args.action === 'role_status') return roleStatus();
    if (args.action === 'create') return create(args, ctx);
    if (args.action === 'resume') return resume(args);
    if (args.action === 'polish') return polish(args, ctx);
    if (args.action === 'list') return list(args);
    if (args.action === 'status') return status(args);
    if (args.action === 'deliver') return deliver(args);
    if (args.action === 'archive') return archive(args);
    if (args.action === 'list_proposals') return listProposals(args);
    if (args.action === 'authorize_proposal') return authorizeProposal(args, ctx);
    if (args.action === 'reject_proposal') return rejectProposal(args, ctx);
    throw fail('PAPER_INVALID_INPUT', `Unsupported math_paper action: ${args.action}`);
  }

  const toolHandlers = createPaperToolHandlers({
    paperStore: store,
    readQuery: query,
    sourceReader: reader,
    texCompiler,
    bindings,
    onDispatch: dispatchService ? (binding, args, ctx) => dispatchService.dispatch(binding, args, ctx) : null,
    onDeliver: opts => deliver(opts),
    onProposeRefinement: (binding, args) => proposeRefinement(binding.paperId, args, {
      activeVersion: binding.activeVersion,
      createdBy: binding.roleId || 'paper-editor',
    }),
    onListProposals: (binding) => listProposals({ paperId: binding.paperId }),
  });

  async function dispose() {
    await Promise.allSettled([
      dispatchService?.dispose?.(),
      query?.dispose?.(),
    ]);
  }

  return Object.freeze({
    store,
    getStore: () => store,
    readQuery: query,
    sourceReader: reader,
    bindings,
    dispatch: dispatchService,
    toolHandlers,
    listSources,
    inspectSource,
    roleStatus,
    handlesSession,
    handlesLiteratureSession,
    searchArxivTheorems,
    create,
    resume,
    polish,
    list,
    status,
    deliver,
    archive,
    proposeRefinement,
    listProposals,
    authorizeProposal,
    rejectProposal,
    scanRevocationImpact,
    invoke,
    registerTools: targetSdk => registerPaperStudioTools(targetSdk || sdk, {
      handlers: toolHandlers,
      paperService: { invoke },
    }),
    dispose,
  });
}
