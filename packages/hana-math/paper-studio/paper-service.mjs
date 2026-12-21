// Paper Studio core service: orchestrates external math_paper actions
// (create / polish / list / status / deliver / archive), dual publishing pipelines
// (Pipeline A Drafting -> v1 READY, Pipeline B Polishing -> v2+ READY),
// and shared delivery checks for Editor and external requests.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createProjectReadQuery } from './project-read-query.mjs';
import { createPaperStore, isFrozenVersionStatus, isReadyBaselineStatus, validatePaperId } from './paper-store.mjs';
import { createPaperSourceReader } from './paper-source-reader.mjs';
import {
  createPaperBindings,
  createPaperToolHandlers,
  registerPaperStudioTools,
  loadVersionReviews,
  loadVersionDiagnoses,
  classifyVersionDiagnoses,
  readDeliveryCitations,
  readManuscriptTexFiles,
} from './paper-tools.mjs';
import {
  computeOpenMustFixIssues,
  evaluateReadinessGate,
  renderDeliveryManifest,
} from './paper-review-schema.mjs';
import { createPaperEditorSession, sendToPaperEditor, ensurePaperRoleFullToolMode } from './paper-editor-session.mjs';
import {
  createPaperDispatch, computeVersionManuscriptDiff, draftSetup, openRevision, priorDiagnosis, readingDiagnosis, reviewLimits,
  withPaperVersion,
} from './paper-dispatch.mjs';
import { checkupMode, draftPrompt, frozenPrompt, resumePrompt, revisionPrompt } from './paper-messages.mjs';
import { line } from '../messages.mjs';
import { PAPER_ROLE_IDS } from './paper-roles.mjs';
import {
  createRefinementProposalRecord,
  validateProposalId,
} from './refinement-proposals.mjs';
import { createIdempotencyStore, hashRequestPayload, normalizeIdempotencyKey } from '../idempotency-store.mjs';
import { queryListItems } from '../id-resolver.mjs';
import { callerLabel } from '../operator-identity.mjs';
import { publicArtifact, publicProofResult, withoutRefinerSession } from '../refinement/public-view.mjs';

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

function publicProposal(proposal) {
  return proposal.refinementLink
    ? { ...proposal, refinementLink: withoutRefinerSession(proposal.refinementLink) }
    : proposal;
}

async function artifactEvidence(file) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ELOOP') return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size) return null;
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return { bytes: stat.size, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

async function checkFrozenArtifacts(status, digest, pdf, zipPath, manifestPath) {
  const evidence = status.artifacts;
  const [zip, manifest] = await Promise.all([artifactEvidence(zipPath), artifactEvidence(manifestPath)]);
  if (!evidence) {
    // Pre-upgrade frozen READY version without saved artifact digests: verify manuscript digest + file presence instead of permanently blocking.
    const issues = [];
    if (status.manuscriptDigest !== digest) issues.push({ gate: 'artifacts', waivable: false, message: 'Frozen manuscript differs from recorded digest.' });
    if (!pdf?.sha256) issues.push({ gate: 'artifacts', waivable: false, message: 'Frozen main.pdf is missing.' });
    if (!zip?.sha256) issues.push({ gate: 'artifacts', waivable: false, message: 'Frozen arxiv-source.zip is missing.' });
    if (!manifest?.sha256) issues.push({ gate: 'artifacts', waivable: false, message: 'Frozen DELIVERY_MANIFEST.md is missing.' });
    return issues;
  }
  return [
    ['manuscript', status.manuscriptDigest, digest],
    ['main.pdf', evidence.pdf?.sha256, pdf?.sha256],
    ['arxiv-source.zip', evidence.zip?.sha256, zip?.sha256],
    ['DELIVERY_MANIFEST.md', evidence.manifest?.sha256, manifest?.sha256],
  ].filter(([, saved, actual]) => !actual || actual !== saved).map(([file]) => ({
    gate: 'artifacts', waivable: false, message: `Frozen ${file} is missing or differs from the delivered version.`,
  }));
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
  canMountSource = null,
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
      sourceReader: reader,
      prepareDelivery,
      ...(dispatchTimeoutMs ? { timeoutMs: dispatchTimeoutMs } : {}),
    })
    : null;

  const outstanding = (paperId, version) => dispatchService?.outstanding(paperId, version) ?? [];

  async function draftStage(paperId, status) {
    const setup = await draftSetup(store, paperId);
    if (!setup.outline || !setup.citation) return 0;
    const files = await readManuscriptTexFiles(store, paperId, status.version);
    if (!files.some(file => file.path === 'main.tex') || !files.some(file => file.path.startsWith('sections/'))) return 1;
    if (files.some(file => /%\s*PROOF_TODO\b/.test(file.text))) {
      return await readingDiagnosis(store, paperId, status, 'skeleton-check') ? 2 : 1;
    }
    return files.some(file => file.path === 'sections/introduction.tex') ? 4 : 3;
  }

  async function handoff(meta, status, instructions) {
    const { paperId } = meta;
    const { pipeline, version, baseVersion } = status;
    const limits = reviewLimits(pipeline);
    const [mounts, plan, previous, records] = await Promise.all([
      reader.verifyHeadlineFacts(meta.sources),
      baseVersion ? store.readPolishPlan(paperId, version) : null,
      priorDiagnosis(store, paperId, baseVersion),
      Promise.all(Object.keys(limits).map(role => loadVersionReviews(store, paperId, version, role))),
    ]);
    const pending = outstanding(paperId, version);
    const remainingRounds = Object.entries(limits).map(([role, limit], index) => {
      const assigned = pending.filter(r => r.shortRole === role).map(r => r.round || 0);
      const used = Math.max(records[index].at(-1)?.round || 0, ...assigned);
      return `${role} ${Math.max(0, limit - used)}`;
    }).join(', ');
    const reviewing = records.some(rows => rows.length) || pending.some(r => r.round);
    const stage = baseVersion ? (reviewing ? 'revision checks' : 'guided revision')
      : reviewing ? 4 : await draftStage(paperId, status);
    return resumePrompt({
      meta, status, instructions, mounts, remainingRounds, stage,
      plan: plan && { ...plan, priorDiagnosisFile: previous?.file },
      outstanding: pending.map(run =>
        [run.runId, run.shortRole, run.section, run.mode, run.stage, run.round].filter(Boolean).join(' · ')),
    });
  }

  function checkupRequest(paperId, status, diagnosis) {
    const { version } = status;
    const mode = checkupMode(status);
    return diagnosis || outstanding(paperId, version).some(run => run.mode === mode)
      ? null : line('paperCheckup', { version, checkupMode: mode });
  }

  async function clearPendingReading(paperId, version) {
    const meta = await store.readPaperMeta(paperId);
    if (meta.pendingReading === version) {
      delete meta.pendingReading;
      await store.writePaperMeta(paperId, meta);
    }
  }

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
  async function deliver(args, fromEditor = false) {
    const result = await withPaperVersion(store, args?.paperId, args?.version,
      (target, writes) => prepareDelivery(target, writes, args, fromEditor));
    const { nextHint, mode, ...decision } = result;
    if (!decision.artifacts) return decision;

    const { paperId: pid, version: ver, stamp, artifacts } = decision;
    for (const item of [
      { filePath: artifacts.pdfPath, name: `${pid}-${ver}-${stamp}.pdf`, mime: 'application/pdf' },
      { filePath: artifacts.zipPath, name: `${pid}-${ver}-arxiv-source.zip`, mime: 'application/zip' },
      { filePath: artifacts.manifestPath, name: `DELIVERY_MANIFEST-${ver}.md`, mime: 'text/markdown' },
    ]) {
      const receipt = await stageOptionalAttachment(item.filePath, item.name, item.mime);
      if (receipt) artifacts.staged.push(receipt);
    }

    const refreshedMeta = await store.readPaperMeta(pid);
    if (!fromEditor && nextHint && typeof sendEditorMessage === 'function') {
      const trusted = bindings.snapshot().find(b => b.roleId === 'paper-editor' && b.paperId === pid
        && b.activeVersion === ver && b.sessionId === refreshedMeta.editorSession?.sessionId);
      if (trusted) {
        const sent = await sendEditorMessage(sdk, refreshedMeta.editorSession, nextHint).catch(() => null);
        if (sent?.accepted) await clearPendingReading(pid, ver);
      }
    }
    return {
      ...decision,
      currentVersion: refreshedMeta.currentVersion,
      ...(fromEditor && nextHint ? { nextHint, checkupMode: mode } : {}),
    };
  }

  async function prepareDelivery({ meta, ver, status, interrupted }, writes, args = {}, fromEditor = false) {
    const pid = meta.paperId;
    const frozen = isFrozenVersionStatus(status);
    const readyBaseline = isReadyBaselineStatus(status);
    const build = `versions/${ver}/builds/latest`;
    const pdfPath = store.absolutePath(pid, `${build}/main.pdf`);
    const zipPath = store.absolutePath(pid, `${build}/arxiv-source.zip`);
    const manifestPath = store.absolutePath(pid, `${build}/DELIVERY_MANIFEST.md`);
    const pdf = await artifactEvidence(pdfPath);
    check(frozen || pdf, 'PAPER_DELIVER_NO_PDF',
      `Version ${ver} has no compiled non-empty main.pdf; run paper_compile first`);

    const [digestInfo, original] = await Promise.all([
      store.computeManuscriptDigest(pid, ver, status.baseVersion ? { includeManuscript: true } : { includeCitationSources: true }),
      status.baseVersion ? store.computeManuscriptDigest(pid, status.baseVersion, { includeManuscript: true }).catch(() => null) : null,
    ]);
    const { texScan, compileSummary, bblBytes } = await readDeliveryCitations(store, pid, ver, digestInfo);
    const baseVersionDiff = original ? computeVersionManuscriptDiff(original, digestInfo)
      : status.baseVersion ? { baseVersion: status.baseVersion, version: ver, complete: false } : null;
    const [headlineCheck, ledger, citationReviews, refereeReviews, latestDiagnosis, base] = await Promise.all([
      reader.verifyHeadlineFacts(meta.sources),
      store.readJson(pid, 'REFERENCE_LEDGER.json'),
      texScan.citeKeys.length ? loadVersionReviews(store, pid, ver, 'citation') : [],
      loadVersionReviews(store, pid, ver, 'referee'),
      readingDiagnosis(store, pid, status),
      original ? store.readVersionStatus(pid, status.baseVersion).catch(() => null) : null,
    ]);
    const review = refereeReviews.at(-1);
    const microEdit = status.microEdit;
    const gate = evaluateReadinessGate({
      base: isReadyBaselineStatus(base) && base.manuscriptDigest === original.digest
        ? { bodyDigest: original.bodyDigest, texDigest: original.texDigest, citationDigest: base.citationDigest } : null,
      bodyDigest: digestInfo.bodyDigest,
      manuscriptDigest: digestInfo.digest,
      texDigest: digestInfo.texDigest,
      citationDigest: digestInfo.citationDigest,
      compileSummary,
      texScan,
      headlineCheck,
      ledger,
      citationReviews,
      refereeReviews,
      waivedIssues: frozen ? status.waivedIssues : args.waiveIssues,
      confirmMicroEdit: frozen
        ? microEdit && microEdit.round === review?.round && microEdit.reviewedTexDigest === review?.texDigest
          && microEdit.bodyDigest === digestInfo.bodyDigest
        : args.confirmMicroEdit,
      staleDiffSummary: frozen ? microEdit?.summary : args.staleDiffSummary,
      pipeline: status.pipeline,
      revisionScope: frozen ? status.revisionScope : args.revisionScope,
    });

    const blockers = frozen
      ? [
        ...gate.blockers,
        ...(!readyBaseline ? [{
          gate: 'status',
          message: `Version ${ver} has inconsistent freeze metadata (status=${String(status?.status)}, frozen=${String(status?.frozen)}).`,
        }] : []),
        ...await checkFrozenArtifacts(status, digestInfo.digest, pdf, zipPath, manifestPath),
      ]
      : gate.blockers;
    const promoted = !blockers.length && (!frozen || interrupted);
    const decision = {
      ok: true, paperId: pid, version: ver, stamp: readyBaseline || promoted ? 'READY' : `DRAFT-${ver}`,
      ready: !blockers.length, promoted, frozen: frozen || promoted,
      revisionScope: gate.revisionScope,
      currentVersion: promoted ? ver : meta.currentVersion,
      manuscriptDigest: digestInfo.digest,
      ...(baseVersionDiff ? { baseVersionDiff } : {}),
      blockers,
      warnings: gate.warnings,
      waivedApplied: gate.waivedApplied,
      readerDiagnosis: latestDiagnosis ? {
        file: latestDiagnosis.file, mode: latestDiagnosis.data.mode,
        summary: latestDiagnosis.data.summary, issueCount: latestDiagnosis.data.issues.length,
      } : null,
    };

    const nextHint = promoted && checkupRequest(pid, status, latestDiagnosis);
    const deferReading = !fromEditor && Boolean(nextHint);
    if (frozen && !decision.ready) return decision;
    if (interrupted) await writes.makeCurrent(meta, ver, deferReading);
    let evidence = status.artifacts;
    if (!frozen) {
      if (promoted) {
        check(pdf.bytes === compileSummary.pdfBytes && (!compileSummary.pdfSha256 || pdf.sha256 === compileSummary.pdfSha256),
          'PAPER_DIGEST_MISMATCH', 'The PDF differs from the compiled output. Recompile before delivery.');
      }
      check(typeof texCompiler?.packageArxivSource === 'function',
        'PAPER_DELIVER_COMPILER_REQUIRED', 'TeX compiler service is required to package arxiv-source.zip');
      const outputZipPath = `${zipPath}.${randomUUID()}.tmp`;
      try {
        const archiveInfo = await texCompiler.packageArxivSource({
          manuscriptDir: store.absolutePath(pid, `versions/${ver}/manuscript`), bblBytes, outputZipPath,
        });
        const zip = await artifactEvidence(outputZipPath);
        check(zip && zip.bytes === archiveInfo.bytes && (!archiveInfo.sha256 || archiveInfo.sha256 === zip.sha256),
          'PAPER_DELIVER_FAILED', 'The source package is missing or does not match the generated archive.');
        await fs.rename(outputZipPath, zipPath);
        const text = renderDeliveryManifest({
          paperMeta: meta, version: ver, gate, compileSummary: { ...compileSummary, pdfSha256: pdf.sha256 },
          archiveInfo: { ...archiveInfo, sha256: zip.sha256 },
        });
        const manifest = await writes.writeText(pid, `${build}/DELIVERY_MANIFEST.md`, text);
        evidence = { pdf, zip, manifest, zipEntries: archiveInfo.entries, includesBbl: archiveInfo.includesBbl };
      } finally {
        await fs.rm(outputZipPath, { force: true });
      }
      if (promoted) {
        await writes.promoteVersion(pid, ver, {
          manuscriptDigest: digestInfo.digest,
          warnings: gate.warnings,
          waivedIssues: gate.waivedApplied,
          revisionScope: gate.revisionScope,
          microEdit: gate.microEdit,
          artifacts: evidence,
          deferReading,
        });
      } else {
        await writes.markVersionDraft(pid, ver, {
          blockers: gate.blockers,
          warnings: gate.warnings,
          manuscriptDigest: digestInfo.digest,
        });
      }
    }

    return {
      ...decision, nextHint, mode: checkupMode(status),
      artifacts: {
        pdfPath, pdfBytes: evidence.pdf.bytes, pdfPages: compileSummary?.pdfPages ?? 0,
        zipPath, zipBytes: evidence.zip.bytes, zipEntries: evidence.zipEntries, includesBbl: evidence.includesBbl,
        manifestPath, staged: [],
      },
    };
  }

  // The live project registry governs new mounts, not reads of a saved manuscript.
  function checkSource(projectId) {
    check(!canMountSource || canMountSource(projectId), 'PAPER_QUERY_PROJECT_FORBIDDEN', 'Source project is unavailable');
  }

  async function create(args = {}, ctx = null) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'create arguments must be an object');
    if (Array.isArray(args.sources)) for (const src of args.sources) {
      check(src?.proofPins === undefined, 'PAPER_INVALID_INPUT', 'Project proof pins are determined at creation');
      checkSource(src?.projectId);
    }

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
          init = await reader.initializeFromSources(existing.sources);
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
            if (!init) init = await reader.initializeFromSources(existing.sources);
            const kickoff = draftPrompt(existing, init.skeleton.totalFacts);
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
            const kickoff = draftPrompt(updatedMeta, init.skeleton.totalFacts);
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
    const activeStatus = await store.readVersionStatus(pid, activeVersion);
    const activePipeline = activeStatus?.pipeline === 'polish' ? 'polish' : 'draft';
    const instructions = typeof args.instructions === 'string' ? args.instructions : '';
    let editorSession = meta.editorSession;
    const attaching = !editorSession?.sessionId || !editorSession?.sessionPath;
    if (attaching) {
      check(typeof createEditorSession === 'function' && Boolean(profiles || resolveRoleSelection),
        'PAPER_EDITOR_UNAVAILABLE', 'Paper editor session creator is unavailable');
      const selection = typeof resolveRoleSelection === 'function'
        ? await resolveRoleSelection('paper-editor') : await profiles.getRoleModel('paper-editor');
      if (profiles && selection?.agentId) await ensurePaperRoleFullToolMode(profiles, 'paper-editor', selection.agentId);
      editorSession = await createEditorSession(sdk, {
        profiles, paperId: pid, title: meta.title, cwd: store.absolutePath(pid),
        selection, sourceProjectId: meta.sources?.[0]?.projectId,
      });
      await store.writePaperMeta(pid, { ...meta, editorSession });
    }
    bindings.register({
      sessionPath: editorSession.sessionPath, sessionId: editorSession.sessionId,
      paperId: pid, roleId: 'paper-editor', activeVersion, pipeline: activePipeline,
    });
    if ((!attaching || args.autoDraft !== false) && typeof sendEditorMessage === 'function') {
      let text;
      if (isFrozenVersionStatus(activeStatus)) {
        const pending = meta.pendingReading === activeVersion
          && checkupRequest(pid, activeStatus, await readingDiagnosis(store, pid, activeStatus));
        text = frozenPrompt(activeVersion, pending, instructions);
      } else if (attaching) {
        text = await handoff(meta, activeStatus, instructions);
      } else {
        text = instructions || `Resume ${meta.title} · ${pid} · ${activeVersion} · ${activePipeline}.`;
      }
      await sendEditorMessage(sdk, editorSession, text);
      if (meta.pendingReading === activeVersion) await clearPendingReading(pid, activeVersion);
    }
    return {
      ok: true, paperId: pid, version: activeVersion,
      resumed: attaching ? 'editor-created' : 'message-sent',
      editorSession: {
        sessionId: editorSession.sessionId, sessionPath: editorSession.sessionPath, title: editorSession.title,
        namespace: editorSession.namespace, visibility: editorSession.visibility,
      },
    };
  }

  async function polish(args = {}) {
    check(isPlainObject(args), 'PAPER_INVALID_INPUT', 'polish arguments must be an object');
    const paperId = validatePaperId(args.paperId);
    const { meta, version, plan, alreadyOpen } = await openRevision(store, { paperId }, args, prepareDelivery);
    const { editorSession } = meta;
    if (editorSession?.sessionPath) {
      bindings.updateVersion(editorSession.sessionPath, version, 'polish');
      if (typeof sendEditorMessage === 'function') {
        const text = alreadyOpen ? `Resume ${meta.title} · ${paperId} · ${version} · polish.`
          : revisionPrompt(meta, version, plan);
        await sendEditorMessage(sdk, editorSession, text);
      }
    }
    return {
      ok: true, paperId, pipeline: 'polish', version, alreadyOpen,
      theme: plan.theme, revisionScope: plan.revisionScope, baseVersion: plan.baseVersion,
      priorDiagnosisFile: plan.priorDiagnosisFile, currentVersion: meta.currentVersion,
      editorSession: editorSession ? { sessionId: editorSession.sessionId, sessionPath: editorSession.sessionPath } : null,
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
      const frozen = isFrozenVersionStatus(st);
      versionSummaries.push({
        version: ver,
        pipeline: st?.pipeline || 'draft',
        status: st?.status || 'UNKNOWN',
        frozen,
        baseVersion: st?.baseVersion ?? null,
        revisionScope: frozen ? st.revisionScope ?? null : polishPlan?.revisionScope ?? st?.polishPlan?.revisionScope ?? null,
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
      artifactBindings: artifactBindings.map(publicArtifact),
      refinementProposals: refinementProposals.map(publicProposal),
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

  async function listSources() {
    check(typeof query.listProjects === 'function', 'PAPER_QUERY_UNAVAILABLE', 'Source project listing is unavailable');
    const res = await query.listProjects({ canMountSource });
    return { ok: true, ...res };
  }

  async function inspectSource(args = {}) {
    check(isPlainObject(args) && typeof args.projectId === 'string' && args.projectId.trim(),
      'PAPER_INVALID_INPUT', 'projectId is required for inspect_source');
    check(typeof query.inspectProject === 'function', 'PAPER_QUERY_UNAVAILABLE', 'Source project inspection is unavailable');
    const projectId = args.projectId.trim();
    checkSource(projectId);
    const res = await query.inspectProject({ projectId });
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
    const result = await idempotency.execute({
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
    return { ...result, proposal: publicProposal(result.proposal) };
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
      const page = queryListItems(proposals.map(publicProposal), {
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
      all.push(...listForPaper.map(publicProposal));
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
      const taskObjective = scope.objective || proposal.motivation;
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
          let created;
          try {
            created = await service.createBranch({
              projectId, baseArtifactId, name: branchName, objective: withRefiner ? taskObjective : proposal.motivation,
              createdBy: authorizedBy, idempotencyKey: `${operationId}:branch`,
            }, { initialTask, beforeCreate: () => checkpoint('creating_branch') });
          } catch (err) {
            // If createBranch rejected cleanly before creating any branch on disk, revert a fresh
            // proposal back to pending_authorization so the user isn't permanently stranded.
            if (!previous && !link.branchId && ['REFINEMENT_PROJECT_GOAL_ACTIVE', 'REFINEMENT_BASELINE_INVALID',
              'REFINEMENT_FROZEN_ORIGINAL_ERROR', 'PROJECT_SUPERSEDED_READONLY', 'REFINER_MODEL_REQUIRED'].includes(err?.code)) {
              proposals[idx] = { ...proposal, status: 'pending_authorization', updatedAt: new Date().toISOString() };
              delete proposals[idx].refinementLink;
              await store.saveProposals(pid, proposals).catch(() => {});
            }
            throw err;
          }
          await checkpoint('branch_created', { branchId: created.branch.branchId });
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
      return publicProofResult({
        ok: true, paperId: pid, proposal: publicProposal(proposals[idx]), branch, task,
        ...(refinerSessionId ? { refinerTitle } : {}),
      });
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
      return { ok: true, paperId: pid, proposal: publicProposal(updated) };
    });
  }

  /**
   * Phase 4C: Cross-version revocation broadcast into Paper Studio.
   * Scans all papers bound to `projectId` (both pinned Proof Artifact papers and legacy project papers),
   * records non-destructive revocation alerts in REVOCATION_ALERTS.json (never modifying frozen vN snapshots),
   * and returns the exact list of affected papers.
   */
  async function scanRevocationImpact({ projectId, revokedFactIds = [], invalidProofs = [], reason = '' } = {}) {
    const revSet = new Set(Array.isArray(revokedFactIds) ? revokedFactIds : []);
    if (!projectId || !revSet.size && !invalidProofs.length) {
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
      const hitProofs = {};
      const hitDependencies = [];
      for (const src of matchingSources) {
        if (src.artifactId && proofArtifacts && typeof proofArtifacts.get === 'function') {
          try {
            const { artifact } = await proofArtifacts.get({
              projectId,
              artifactId: src.artifactId,
              refreshValidity: true,
            });
            const closureHit = (artifact.proofManifest?.closureFactIds || []).filter((fid) => revSet.has(fid));
            const pins = invalidProofs.filter(({ factId, proofId }) => artifact.proofManifest?.proofIds?.[factId] === proofId);
            if (pins.length || closureHit.length) {
              hitArtifacts.push({
                artifactId: src.artifactId,
                artifactDisplayVersion: src.artifactDisplayVersion || artifact.displayVersion,
                artifactContentHash: src.artifactContentHash || artifact.contentHash,
                revokedFactIds: closureHit,
                ...(pins.length && { revokedProofs: Object.fromEntries(pins.map(ref => [ref.factId, ref.proofId])) }),
                currentValidity: artifact.currentValidity,
              });
            }
          } catch (err) {
            hitArtifacts.push({
              artifactId: src.artifactId,
              checkError: err?.code || 'ARTIFACT_CHECK_FAILED',
              currentValidity: { status: 'unknown', reason: 'Pinned artifact check failed after revocation' },
            });
          }
        } else {
          for (const fid of src.headlineFactIds || []) {
            if (revSet.has(fid)) hitHeadlines.push(fid);
          }
          if (src.proofPins) {
            for (const { factId, proofId } of invalidProofs) {
              if (src.proofPins[factId]?.proofId === proofId) hitProofs[factId] = proofId;
            }
            for (const fid of revSet) if (src.proofPins[fid] && !hitHeadlines.includes(fid)) hitDependencies.push(fid);
          }
        }
      }

      if (hitArtifacts.length || hitHeadlines.length || hitDependencies.length || Object.keys(hitProofs).length) {
        const impact = {
          affectedArtifacts: hitArtifacts,
          affectedHeadlineFactIds: hitHeadlines,
          ...(hitDependencies.length && { affectedDependencyFactIds: hitDependencies }),
          ...(Object.keys(hitProofs).length && { revokedProofs: hitProofs }),
        };
        const alert = {
          alertId: `rev-alert-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
          projectId,
          revokedFactIds: [...revSet],
          reason: typeof reason === 'string' ? reason.slice(0, 1024) : '',
          ...impact,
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
          ...impact,
          alertId: alert.alertId,
        });
      }
    }

    return { projectId, affectedPapers };
  }

  async function invoke(args, ctx) {
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_INVALID_INPUT', 'action is required');
    if (args.action === 'list_sources') return listSources();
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
    onDeliver: opts => deliver(opts, true),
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
