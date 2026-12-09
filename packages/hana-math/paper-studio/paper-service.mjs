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
  readManuscriptTexFiles,
} from './paper-tools.mjs';
import {
  computeOpenMustFixIssues,
  scanManuscriptTex,
  evaluateReadinessGate,
  renderDeliveryManifest,
} from './paper-review-schema.mjs';
import { createPaperEditorSession, sendToPaperEditor, ensurePaperRoleFullToolMode } from './paper-editor-session.mjs';
import { createPaperDispatch } from './paper-dispatch.mjs';
import { PAPER_ROLE_IDS } from './paper-roles.mjs';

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
    `# Pipeline A — Autonomous V1 Drafting Kickoff`,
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
    '## Execute Pipeline A End-to-End (Zero Interruption Until v1 READY or Hard Blocker)',
    '- **Note on `paper_dispatch`**: Dispatches run asynchronously in the background and return immediately with `runId` and Host `taskId`(s). Wait for dispatched tasks using the native `task` tool (or read completed output via `paper_dispatch({ action: "status" | "result", runId })`) instead of re-dispatching duplicates.',
    '1. Read `NARRATIVE.md`, `NOTATION.md`, `BRIEF.md`, `STYLE_GUIDE.md`, and `paper_source_graph({ action: "skeleton" })`. Reconcile any notation collisions in `NOTATION.md` and `versions/v1/manuscript/macros.tex`.',
    '2. Write `OUTLINE.md` mapping each section to curated pivot `factIds`.',
    '3. Dispatch `paper-writer` via `paper_dispatch` (parallel across independent sections where appropriate) to write `main.tex` + `sections/*.tex` + `refs.bib`. Compile full manuscript via `paper_compile` until `ok: true` with 0 errors and 0 undefined refs.',
    '4. Dispatch `paper-auditor` and `paper-citation` in parallel (max 2 rounds). Fix all `must-fix` audit issues and citation mismatches/hallucinations via targeted `paper-writer` patches and recompile.',
    '5. Dispatch `paper-referee` for blind standalone review (max 2 rounds; Round 2 automatically receives open issues, your Author Response, and unified diff). Fix all mathematical `must-fix` issues and recompile.',
    '6. Call `paper_deliver` to stamp `READY` (or `DRAFT-v1` if hitting a hard blocker or round budget) and deliver `main.pdf` + `arxiv-source.zip` + `DELIVERY_MANIFEST.md`.',
    '',
    '**Hard Circuit Breakers (pause & deliver DRAFT-v1 only for these)**:',
    '- Confirmed source Fact Graph mathematical `[GAP]` (`isSourceGraphGap: true` or unbridgeable writer `[GAP:]`) — never fabricate proofs; report clearly so the user can close the gap in the source project and resume here.',
    '- Unresolved `must-fix` remaining after exhausting the 2-round budget.',
  ];
  return lines.join('\n');
}

function buildPolishKickoffPrompt({ meta, baseVersion, newVersion, theme, instructions }) {
  const lines = [
    `# Pipeline B — Polishing Kickoff (${baseVersion} -> ${newVersion})`,
    '',
    `You are polishing **${meta.title}** (\`${meta.paperId}\`).`,
    `- **Frozen Baseline (\`currentVersion\`)**: \`${baseVersion}\` (immutable READY snapshot — never damaged even if \`${newVersion}\` ends as DRAFT)`,
    `- **Active Target Version**: \`${newVersion}\` (cloned from \`${baseVersion}/manuscript/\`)`,
    `- **Polish Theme**: \`${theme}\``,
    ...(instructions ? [`- **User Instructions**: ${instructions}`] : []),
    '',
    '## Execute Pipeline B End-to-End',
    `1. Dispatch \`paper-reader\` (cold reader, zero source access) to diagnose \`versions/${newVersion}/manuscript/\` and write \`versions/${newVersion}/reviews/diagnosis-${baseVersion}.json\`.`,
    `2. Synthesize \`versions/${newVersion}/polish-plan.json\` combining user instructions, cold-reader diagnosis, and any prior \`should-fix\`/\`minor\` referee notes. You are free to reorganize proofs, merge fragmented micro-lemmas, add proof roadmaps, and rewrite the Introduction.`,
    `3. Dispatch \`paper-writer\` to refactor/polish \`versions/${newVersion}/manuscript/\` and compile cleanly via \`paper_compile\`.`,
    `4. Gate \`${newVersion}\` by dispatching \`paper-referee\` (cold-start blind review — core mathematical gate, must-fix=0) and \`paper-auditor\` (lightweight headline-theorem fidelity check only) in parallel. Allow at most 1 repair round.`,
    `5. Dispatch \`paper-reader\` to re-read \`${newVersion}\` and confirm readability improvement against the initial diagnosis.`,
    `6. Call \`paper_deliver({ version: "${newVersion}" })\` to promote \`currentVersion = ${newVersion}\` if all gates pass (or preserve \`DRAFT-${newVersion}\` with \`currentVersion\` safely staying at \`${baseVersion}\`).`,
  ];
  return lines.join('\n');
}

export function createPaperService(sdk, {
  profiles = null,
  sessions = null,
  createCore = null,
  readCore = null,
  texCompiler = null,
  readQuery = null,
  paperStore = null,
  sourceReader = null,
  createEditorSession = createPaperEditorSession,
  sendEditorMessage = sendToPaperEditor,
  resolveRoleSelection = null,
  dispatchTimeoutMs,
} = {}) {
  const store = paperStore || createPaperStore({ sdk });
  const query = readQuery || createProjectReadQuery({ sdk, createCore, readCore });
  const reader = sourceReader || createPaperSourceReader({ readQuery: query });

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
  } = {}) {
    const pid = validatePaperId(paperId);
    const meta = await store.readPaperMeta(pid);
    const ver = version ? validateVersion(version) : (meta.currentVersion || meta.latestVersion || 'v1');
    const versionStatus = await store.readVersionStatus(pid, ver);

    const buildDir = store.absolutePath(pid, `versions/${ver}/builds/latest`);
    const manuscriptDir = store.absolutePath(pid, `versions/${ver}/manuscript`);
    const pdfPath = path.join(buildDir, 'main.pdf');
    const bblPath = path.join(buildDir, 'main.bbl');

    const compileSummary = await store.readJson(pid, `versions/${ver}/builds/latest/summary.json`).catch(() => null);
    let pdfStat = null;
    try { pdfStat = await fs.stat(pdfPath); } catch { pdfStat = null; }
    check(pdfStat && pdfStat.isFile() && pdfStat.size > 0, 'PAPER_DELIVER_NO_PDF',
      `Version ${ver} has no compiled non-empty main.pdf; run paper_compile first`);

    const digestInfo = await store.computeManuscriptDigest(pid, ver);
    const texFiles = await readManuscriptTexFiles(store, pid, ver);
    const texScan = scanManuscriptTex(texFiles);
    const headlineCheck = await reader.verifyHeadlineFacts(meta.sources);
    const ledger = await store.readJson(pid, 'REFERENCE_LEDGER.json').catch(() => ({ schemaVersion: 1, entries: [] }));
    const auditReviews = await loadVersionReviews(store, pid, ver, 'audit');
    const refereeReviews = await loadVersionReviews(store, pid, ver, 'referee');

    const gate = evaluateReadinessGate({
      manuscriptDigest: digestInfo.digest,
      compileSummary,
      texScan,
      headlineCheck,
      ledger,
      auditReviews,
      refereeReviews,
      waivedIssues: waiveIssues,
      confirmMicroEdit,
      staleDiffSummary,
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
      bblPath,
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
    return {
      ok: true,
      paperId: pid,
      version: ver,
      stamp,
      ready: gate.ready,
      currentVersion: refreshedMeta.currentVersion,
      manuscriptDigest: digestInfo.digest,
      blockers: gate.blockers,
      warnings: gate.warnings,
      waivedApplied: gate.waivedApplied,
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

    const init = await reader.initializeFromSources(args.sources);

    const defaultTitle = init.sources.length === 1
      ? `Manuscript from ${init.sources[0].label}`
      : `Unified Study: ${init.sources.map(s => s.label).join(' & ')}`;
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : defaultTitle;
    const autoDraft = args.autoDraft !== false;

    const meta = await store.createPaper({
      paperId: args.paperId || null,
      title,
      sources: init.sources,
      brief: typeof args.brief === 'string' ? args.brief : '',
      narrative: init.narrative,
      notation: init.notation,
      referenceLedger: init.referenceLedger,
      autoDraft,
      creator: ctx?.sessionPath ? { sessionPath: ctx.sessionPath } : null,
    });

    const updatedMeta = await store.writePaperMeta(meta.paperId, {
      ...meta,
      closureSize: init.closure.totalFacts,
    });

    let editorSession = null;
    if (wantsEditor) {
      editorSession = await createEditorSession(sdk, {
        profiles,
        paperId: updatedMeta.paperId,
        title: updatedMeta.title,
        cwd: store.absolutePath(updatedMeta.paperId),
        selection: editorSelection,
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
  }

  /** Resume an existing workspace: attach a missing paper-editor session (e.g. after setup failure) or nudge an existing one. */
  async function resume(args = {}) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'resume arguments must be an object');
    const pid = validatePaperId(args.paperId);
    const meta = await store.readPaperMeta(pid);
    const activeVersion = meta.latestVersion || meta.currentVersion || 'v1';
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
        pipeline: 'draft',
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
      pipeline: 'draft',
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
    const instructions = typeof args.instructions === 'string' ? args.instructions.trim() : '';

    const polishPlan = {
      schemaVersion: 1,
      theme,
      baseVersion,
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
      bindings.updateVersion(meta.editorSession.sessionPath, newVersion);
      if (typeof sendEditorMessage === 'function') {
        const msg = buildPolishKickoffPrompt({ meta, baseVersion, newVersion, theme, instructions });
        await sendEditorMessage(sdk, meta.editorSession, msg);
      }
    }

    return {
      ok: true,
      paperId: pid,
      pipeline: 'polish',
      theme,
      baseVersion,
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
    return { ok: true, count: items.length, papers: items };
  }

  async function status(args = {}) {
    const pid = validatePaperId(args?.paperId);
    const meta = await store.readPaperMeta(pid);
    const versionSummaries = [];
    for (const ver of meta.versions || []) {
      const st = await store.readVersionStatus(pid, ver).catch(() => null);
      const compile = await store.readJson(pid, `versions/${ver}/builds/latest/summary.json`).catch(() => null);
      const auditReviews = await loadVersionReviews(store, pid, ver, 'audit');
      const refereeReviews = await loadVersionReviews(store, pid, ver, 'referee');
      const sections = (await store.listFiles(pid, `versions/${ver}/manuscript/sections`))
        .map(f => f.slice(`versions/${ver}/manuscript/sections/`.length));
      versionSummaries.push({
        version: ver,
        pipeline: st?.pipeline || 'draft',
        status: st?.status || 'UNKNOWN',
        frozen: Boolean(st?.frozen),
        baseVersion: st?.baseVersion ?? null,
        sections,
        compile: compile ? {
          ok: compile.ok,
          pdfPages: compile.pdfPages,
          errorCount: compile.errors?.length ?? 0,
          warnings: compile.warnings,
          manuscriptDigest: compile.manuscriptDigest,
        } : null,
        auditor: {
          rounds: auditReviews.length,
          openMustFixCount: computeOpenMustFixIssues(auditReviews).length,
          latestVerdict: auditReviews.at(-1)?.verdict ?? null,
        },
        referee: {
          rounds: refereeReviews.length,
          openMustFixCount: computeOpenMustFixIssues(refereeReviews).length,
          latestVerdict: refereeReviews.at(-1)?.verdict ?? null,
        },
      });
    }

    const ledger = await store.readJson(pid, 'REFERENCE_LEDGER.json').catch(() => ({ entries: [] }));
    const ledgerCounts = { verified: 0, mismatch: 0, unverified: 0, hallucinated: 0, user_accepted: 0 };
    for (const e of ledger.entries || []) {
      if (Object.hasOwn(ledgerCounts, e.status)) ledgerCounts[e.status] += 1;
    }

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
    create,
    resume,
    polish,
    list,
    status,
    deliver,
    archive,
    invoke,
    registerTools: targetSdk => registerPaperStudioTools(targetSdk || sdk, {
      handlers: toolHandlers,
      paperService: { invoke },
    }),
    dispose,
  });
}
