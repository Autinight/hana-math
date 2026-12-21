// Paper Studio workspace persistence, strict path sandbox, and immutable version snapshots.
// Layout: <dataDir>/papers/<paperId>/{paper.json, BRIEF.md, NARRATIVE.md, OUTLINE.md,
// NOTATION.md, STYLE_GUIDE.md, REFERENCE_LEDGER.json, versions/vN/{status.json, polish-plan.json?,
// manuscript/, reviews/, builds/latest/}}.
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createContextStore, contextId } from '../context-service.mjs';
import { loadPaperMeta, loadPaperProposals } from '../data-compat.mjs';
import { isCitationSource, texContexts } from './paper-citation-context.mjs';
import templates from '../messages.generated.mjs';
import { substitute } from '../messages.mjs';
import { blindVisible } from './paper-messages.mjs';

const [styleGuideText, briefTemplate, outlineText, narrativeTemplate, notationTemplate] = templates.P9;
export const PAPER_ROOT = 'papers';
export const PAPER_ID_RE = /^paper-[a-z0-9][a-z0-9-]{0,57}$/;
export const VERSION_RE = /^v([1-9][0-9]*)$/;
export const OUTLINE_PENDING_MARKER = outlineText.split('\n').at(-1);
const FACT_ID_RE = /^[a-f0-9]{16}$/;
const ARTIFACT_ID_RE = /^pa-[a-f0-9]{12}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export const DEFAULT_STYLE_GUIDE = `${styleGuideText}\n`;
const DEFAULT_REFERENCES = '% Bibliography for this manuscript.\n';
export const DEFAULT_MACROS_TEX = `% Shared macros for the manuscript.
\\newcommand{\\R}{\\mathbb{R}}
\\newcommand{\\N}{\\mathbb{N}}
\\newcommand{\\Z}{\\mathbb{Z}}
\\newcommand{\\C}{\\mathbb{C}}
`;

export function renderNotation(definitions, conflicts) {
  const body = conflicts.length ? notationTemplate : notationTemplate.split('\n\n## Conventions')[0];
  return substitute(body, {
    symbolDefinitionAndSourceRows: definitions.length || conflicts.length
      ? definitions.join('\n') : 'No source definitions were supplied.',
    sectionAndLocalNotation: '',
    competingDefinitionsBySource: conflicts.join('\n'),
  }, 'P9').trimEnd() + '\n';
}

// Dual fail-closed invariant for corrupted { status: 'READY', frozen: false } records:
// - isFrozenVersionStatus (OR) blocks writes/reopening on any frozen or READY version.
// - isReadyBaselineStatus (AND) trusts only genuinely frozen READY versions as polish/review baselines.
export function isFrozenVersionStatus(status) {
  return status?.frozen === true || status?.status === 'READY';
}

export function isReadyBaselineStatus(status) {
  return status?.frozen === true && status?.status === 'READY';
}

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

export function validatePaperId(paperId) {
  check(typeof paperId === 'string' && PAPER_ID_RE.test(paperId), 'PAPER_INVALID_ID',
    'paperId must match /^paper-[a-z0-9][a-z0-9-]{0,57}$/');
  return paperId;
}

export function validateVersion(version) {
  check(typeof version === 'string' && VERSION_RE.test(version), 'PAPER_INVALID_VERSION',
    'version must match v1, v2, ...');
  return version;
}

export function parseVersionNumber(version) {
  const match = VERSION_RE.exec(validateVersion(version));
  return Number(match[1]);
}

export function normalizeRelativePaperPath(relPath, { allowEmpty = false } = {}) {
  check(typeof relPath === 'string' && relPath.length <= 512, 'PAPER_UNSAFE_PATH', 'relative path required');
  if (relPath.length === 0) {
    check(allowEmpty, 'PAPER_UNSAFE_PATH', 'relative path required');
    return '';
  }
  check(!/[\\\x00-\x1f:]/.test(relPath) && !path.isAbsolute(relPath), 'PAPER_UNSAFE_PATH', 'unsafe path characters or absolute path');
  const rawParts = relPath.split('/');
  const parts = [];
  for (const part of rawParts) {
    if (part === '..') throw fail('PAPER_UNSAFE_PATH', 'path traversal refused');
    if (part === '' || part === '.') continue;
    parts.push(part);
  }
  if (parts.length === 0) {
    check(allowEmpty, 'PAPER_UNSAFE_PATH', 'relative file path required');
    return '';
  }
  return parts.join('/');
}

export function normalizeSources(sources) {
  check(Array.isArray(sources) && sources.length > 0 && sources.length <= 16, 'PAPER_INVALID_INPUT',
    'sources must be a non-empty array of at most 16 source entries');
  const seen = new Set();
  return sources.map(src => {
    check(isPlainObject(src), 'PAPER_INVALID_INPUT', 'each source must be an object');
    const projectId = contextId(src.projectId);
    let artifactId = null;
    if (src.artifactId !== undefined && src.artifactId !== null && src.artifactId !== '') {
      check(typeof src.artifactId === 'string' && ARTIFACT_ID_RE.test(src.artifactId),
        'PAPER_INVALID_INPUT', `invalid artifactId: ${String(src.artifactId)}`);
      artifactId = src.artifactId;
    }
    const dedupeKey = artifactId ? `${projectId}:${artifactId}` : projectId;
    check(!seen.has(dedupeKey), 'PAPER_INVALID_INPUT',
      artifactId ? `duplicate pinned source artifact: ${dedupeKey}` : `duplicate source projectId: ${projectId}`);
    seen.add(dedupeKey);

    let artifactContentHash = null;
    if (src.artifactContentHash !== undefined && src.artifactContentHash !== null && src.artifactContentHash !== '') {
      check(typeof src.artifactContentHash === 'string' && SHA256_HEX_RE.test(src.artifactContentHash),
        'PAPER_INVALID_INPUT', 'invalid artifactContentHash');
      artifactContentHash = src.artifactContentHash;
    }
    const artifactFamilyId = typeof src.artifactFamilyId === 'string' && src.artifactFamilyId.trim()
      ? src.artifactFamilyId.trim().slice(0, 64)
      : null;
    const artifactDisplayVersion = typeof src.artifactDisplayVersion === 'string' && src.artifactDisplayVersion.trim()
      ? src.artifactDisplayVersion.trim().slice(0, 32)
      : null;
    const artifactKind = (src.artifactKind === 'goal_proof' || src.artifactKind === 'independent_result')
      ? src.artifactKind
      : null;

    const label = typeof src.label === 'string' && src.label.trim()
      ? src.label.trim().slice(0, 128)
      : (artifactId ? `${projectId}:${artifactId}` : projectId);
    let headlineFactIds = [];
    if (src.headlineFactIds !== undefined && src.headlineFactIds !== null) {
      check(Array.isArray(src.headlineFactIds) && src.headlineFactIds.length <= 64,
        'PAPER_INVALID_INPUT', 'headlineFactIds must be an array of at most 64 fact IDs');
      for (const fid of src.headlineFactIds) {
        check(typeof fid === 'string' && FACT_ID_RE.test(fid), 'PAPER_INVALID_INPUT', `invalid headlineFactId: ${fid}`);
      }
      headlineFactIds = [...new Set(src.headlineFactIds)];
    }
    if (src.proofPins !== undefined) {
      check(!artifactId && isPlainObject(src.proofPins) && headlineFactIds.length > 0
        && headlineFactIds.every(id => Object.hasOwn(src.proofPins, id))
        && Object.entries(src.proofPins).every(([id, pin]) => FACT_ID_RE.test(id) && isPlainObject(pin)
          && typeof pin.sha256 === 'string' && SHA256_HEX_RE.test(pin.sha256)
          && (pin.proofId === undefined || (typeof pin.proofId === 'string' && FACT_ID_RE.test(pin.proofId)))),
      'PAPER_INVALID_INPUT', 'Invalid project proof pins');
    }
    return {
      projectId,
      label,
      headlineFactIds,
      ...(src.proofPins ? { proofPins: src.proofPins } : {}),
      ...(artifactId ? {
        artifactId,
        ...(artifactFamilyId ? { artifactFamilyId } : {}),
        ...(artifactContentHash ? { artifactContentHash } : {}),
        ...(artifactDisplayVersion ? { artifactDisplayVersion } : {}),
        ...(artifactKind ? { artifactKind } : {}),
      } : {}),
    };
  });
}

export function generatePaperId(slug = '') {
  const clean = typeof slug === 'string'
    ? slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
    : '';
  const suffix = randomBytes(4).toString('hex');
  return clean ? `paper-${clean}-${suffix}` : `paper-${suffix}`;
}

export function createPaperStore({ sdk = null, dataDir = sdk?.dataDir, store = null } = {}) {
  check(store || (typeof dataDir === 'string' && path.isAbsolute(dataDir)), 'PAPER_STORE_INVALID_ROOT',
    'dataDir or store is required');
  const ctxStore = store || createContextStore(dataDir);
  const rootDir = dataDir || path.dirname(ctxStore.absolute('papers'));

  const edits = new Map();
  const deliveries = new Set();
  async function edit(pid, action) {
    check(!deliveries.has(pid), 'PAPER_WRITE_BUSY', 'A delivery is in progress. Check the version before editing.');
    edits.set(pid, (edits.get(pid) || 0) + 1);
    try { return await action(); }
    finally {
      const left = edits.get(pid) - 1;
      if (left) edits.set(pid, left);
      else edits.delete(pid);
    }
  }

  async function withDelivery(pid, action) {
    validatePaperId(pid);
    check(!deliveries.has(pid) && !edits.has(pid), 'PAPER_WRITE_BUSY', 'Wait for pending edits or delivery to finish.');
    deliveries.add(pid);
    try { return await action({ createVersion, promoteVersion, makeCurrent, markVersionDraft, writeText }); }
    finally { deliveries.delete(pid); }
  }

  const guarded = fn => (pid, ...args) => edit(pid, () => fn(pid, ...args));

  const paperRel = (paperId, sub = '') => {
    const pid = validatePaperId(paperId);
    if (!sub) return `${PAPER_ROOT}/${pid}`;
    return `${PAPER_ROOT}/${pid}/${normalizeRelativePaperPath(sub)}`;
  };

  function absolutePath(paperId, sub = '') {
    return ctxStore.absolute(paperRel(paperId, sub));
  }

  async function fileKey(paperId) {
    const root = absolutePath(paperId);
    const alias = await fs.stat(path.join(root, 'VERSIONS')).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (alias) {
      const dir = await fs.stat(path.join(root, 'versions'));
      if (dir.dev === alias.dev && dir.ino === alias.ino) {
        return name => name.normalize('NFD').toLowerCase().replace(/[^ı]+/gu, part => part.toUpperCase());
      }
    }
    return process.platform === 'darwin' ? name => name.normalize('NFD') : name => name;
  }

  async function exists(relPath) {
    try {
      await fs.lstat(ctxStore.absolute(relPath));
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  }

  async function readPaperMeta(paperId) {
    const pid = validatePaperId(paperId);
    try {
      const meta = await ctxStore.readJson(paperRel(pid, 'paper.json'));
      return loadPaperMeta(meta, { paperId: pid });
    } catch (error) {
      if (error?.code === 'ENOENT') throw fail('PAPER_NOT_FOUND', `Paper ${pid} not found`);
      throw error;
    }
  }

  async function writePaperMeta(paperId, meta) {
    const pid = validatePaperId(paperId);
    check(isPlainObject(meta) && meta.paperId === pid, 'PAPER_META_INVALID', 'invalid paper metadata');
    const updated = { ...meta, updatedAt: Date.now() };
    await ctxStore.write(paperRel(pid, 'paper.json'), `${JSON.stringify(updated, null, 2)}\n`, true);
    return updated;
  }

  async function readVersionStatus(paperId, version) {
    const pid = validatePaperId(paperId);
    const ver = validateVersion(version);
    try {
      return await ctxStore.readJson(paperRel(pid, `versions/${ver}/status.json`));
    } catch (error) {
      if (error?.code === 'ENOENT') throw fail('PAPER_VERSION_NOT_FOUND', `Version ${ver} not found for ${pid}`);
      throw error;
    }
  }

  async function isVersionFrozen(paperId, version) {
    try {
      const status = await readVersionStatus(paperId, version);
      return isFrozenVersionStatus(status);
    } catch (error) {
      if (error?.code === 'PAPER_VERSION_NOT_FOUND') return false;
      throw error;
    }
  }

  /** Enforce immutable version freeze for any write inside versions/vN/... */
  async function assertWritablePath(paperId, relPath, { readerDiagnosis = false } = {}) {
    const norm = normalizeRelativePaperPath(relPath);
    const match = /^versions\/(v[1-9][0-9]*)\/(.+)$/i.exec(norm);
    if (!match) return norm;
    const ver = match[1].toLowerCase(), inner = match[2];
    const frozen = await isVersionFrozen(paperId, ver);
    if (!frozen) return norm;
    if (readerDiagnosis && /^reviews\/diagnosis-[^/]+\.json$/.test(inner)) return norm;
    throw fail('PAPER_VERSION_FROZEN', `Version ${ver} of ${paperId} is READY/frozen and cannot be modified (${norm})`);
  }

  async function assertEditable(paperId, version) {
    const status = await readVersionStatus(paperId, version);
    check(!isFrozenVersionStatus(status), 'PAPER_VERSION_FROZEN',
      `Version ${version} is frozen and cannot be mutated`);
    return status;
  }

  async function compileVersion(paperId, version, compiler) {
    await assertEditable(paperId, version);
    const { digest } = await computeManuscriptDigest(paperId, version);
    const jobs = await ctxStore.mkdir('research/tex-jobs');
    const buildDir = await fs.mkdtemp(path.join(jobs, 'paper-'));
    try {
      const result = await compiler.compileDirectory({
        manuscriptDir: absolutePath(paperId, `versions/${version}/manuscript`),
        buildDir,
        manuscriptDigest: digest,
      });
      await edit(paperId, async () => {
        await assertEditable(paperId, version);
        check((await computeManuscriptDigest(paperId, version)).digest === digest,
          'PAPER_DIGEST_MISMATCH', 'The manuscript changed during compilation. Recompile this version.');
        const latest = await ctxStore.mkdir(paperRel(paperId, `versions/${version}/builds/latest`));
        const files = await fs.readdir(buildDir);
        for (const name of ['compile.log', 'main.pdf', 'main.bbl', 'summary.json']) {
          if (files.includes(name)) await fs.rename(path.join(buildDir, name), path.join(latest, name));
        }
      });
      return result;
    } finally {
      await fs.rm(buildDir, { recursive: true, force: true });
    }
  }

  /** Create a new Paper Studio workspace with initial top-level docs and v1 scaffold. */
  async function createPaper({
    paperId = null,
    title = 'Untitled Mathematical Paper',
    sources,
    brief = '',
    narrative = '',
    outline = '',
    notation = '',
    styleGuide = DEFAULT_STYLE_GUIDE,
    referenceLedger = null,
    creator = null,
    autoDraft = true,
    closureSize = null,
    idempotencyKey = null,
  } = {}) {
    const normalizedSources = normalizeSources(sources);
    const candidate = paperId ? validatePaperId(paperId) : generatePaperId(title);
    const visibility = { sources: normalizedSources };
    const pid = !paperId && !blindVisible(visibility, `${title}\n${candidate}`) ? generatePaperId() : candidate;
    check(blindVisible(visibility, pid), 'PAPER_INVALID_ID', 'Choose a paperId without private source identifiers.');
    check(!(await exists(paperRel(pid, 'paper.json'))), 'PAPER_ALREADY_EXISTS', `Paper ${pid} already exists`);

    const now = Date.now();
    await ctxStore.mkdir(paperRel(pid));
    await ctxStore.mkdir(paperRel(pid, 'versions'));

    const meta = {
      schemaVersion: 1,
      paperId: pid,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 256) : 'Untitled Mathematical Paper',
      sources: normalizedSources,
      currentVersion: null,
      latestVersion: 'v1',
      versions: ['v1'],
      autoDraft: Boolean(autoDraft),
      archived: false,
      creator: creator ? structuredClone(creator) : null,
      editorSession: null,
      ...(Number.isInteger(closureSize) ? { closureSize } : {}),
      ...(typeof idempotencyKey === 'string' && idempotencyKey ? { idempotencyKey } : {}),
      createdAt: now,
      updatedAt: now,
    };

    await ctxStore.write(paperRel(pid, 'paper.json'), `${JSON.stringify(meta, null, 2)}\n`, true);
    await ensurePaperScaffold(pid, {
      title: meta.title,
      sources: normalizedSources,
      brief,
      narrative,
      outline,
      notation,
      styleGuide,
      referenceLedger,
    });
    return readPaperMeta(pid);
  }

  /**
   * Idempotently ensure all 6 top-level Paper Studio initialization documents and the v1
   * version scaffold exist on disk without overwriting already-present files.
   * Used both during normal createPaper() and during crash-recovery reconciliation (R1).
   */
  async function ensurePaperScaffold(paperId, {
    title = null,
    brief = '',
    narrative = '',
    outline = '',
    notation = '',
    styleGuide = DEFAULT_STYLE_GUIDE,
    referenceLedger = null,
  } = {}) {
    const pid = validatePaperId(paperId);
    const meta = await readPaperMeta(pid);
    const effectiveTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 256) : meta.title;
    const now = Date.now();

    await ctxStore.mkdir(paperRel(pid));
    await ctxStore.mkdir(paperRel(pid, 'versions'));

    // Preserve a supplied brief privately. Blind readers receive only approved fields.
    const briefText = typeof brief === 'string' && brief.trim()
      ? brief
      : substitute(briefTemplate.split('\nIntended audience')[0], {
        title: effectiveTitle, suppliedAttributionOrUnspecified: 'unspecified',
      }, 'P9') + '\n';

    const ledgerObj = isPlainObject(referenceLedger)
      ? referenceLedger
      : { schemaVersion: 1, updatedAt: now, entries: [] };

    const initDocs = [
      ['BRIEF.md', briefText],
      ['NARRATIVE.md', `${(narrative || narrativeTemplate.split('\n\n## ')[0]).trimEnd()}\n`],
      ['OUTLINE.md', `${(outline || outlineText).trimEnd()}\n`],
      ['NOTATION.md', `${(notation || renderNotation([], [])).trimEnd()}\n`],
      ['STYLE_GUIDE.md', `${(styleGuide || DEFAULT_STYLE_GUIDE).trimEnd()}\n`],
      ['REFERENCE_LEDGER.json', `${JSON.stringify(ledgerObj, null, 2)}\n`],
    ];
    for (const [rel, body] of initDocs) {
      if (!(await exists(paperRel(pid, rel)))) {
        await ctxStore.write(paperRel(pid, rel), body, true);
      }
    }

    if (!(await exists(paperRel(pid, 'versions/v1/status.json')))) {
      await createVersion(pid, { version: 'v1', pipeline: 'draft' });
    } else if (!(await isVersionFrozen(pid, 'v1'))) {
      await ctxStore.mkdir(paperRel(pid, 'versions/v1/manuscript/sections'));
      await ctxStore.mkdir(paperRel(pid, 'versions/v1/reviews'));
      await ctxStore.mkdir(paperRel(pid, 'versions/v1/builds/latest'));
      if (!(await exists(paperRel(pid, 'versions/v1/manuscript/macros.tex')))) {
        await ctxStore.write(paperRel(pid, 'versions/v1/manuscript/macros.tex'), DEFAULT_MACROS_TEX, true);
      }
      if (!(await exists(paperRel(pid, 'versions/v1/manuscript/refs.bib')))) {
        await ctxStore.write(paperRel(pid, 'versions/v1/manuscript/refs.bib'), DEFAULT_REFERENCES, true);
      }
    }
    return readPaperMeta(pid);
  }

  /** Create a version directory (v1 for draft, v2+ for polish, optionally cloning manuscript from baseVersion). */
  async function createVersion(paperId, { version = null, pipeline = 'draft', baseVersion = null, polishPlan = null } = {}) {
    const pid = validatePaperId(paperId);
    const meta = await readPaperMeta(pid);
    check(['draft', 'polish'].includes(pipeline), 'PAPER_INVALID_INPUT', 'pipeline must be draft or polish');

    let ver = version;
    if (!ver) {
      const existingNums = (Array.isArray(meta.versions) ? meta.versions : [])
        .map(v => { try { return parseVersionNumber(v); } catch { return 0; } });
      const nextNum = Math.max(0, ...existingNums) + 1;
      ver = `v${nextNum}`;
    } else {
      validateVersion(ver);
    }

    const verBase = `versions/${ver}`;
    check(!(await exists(paperRel(pid, `${verBase}/status.json`))), 'PAPER_VERSION_EXISTS',
      `Version ${ver} already exists for ${pid}`);

    await ctxStore.mkdir(paperRel(pid, `${verBase}/manuscript/sections`));
    await ctxStore.mkdir(paperRel(pid, `${verBase}/reviews`));
    await ctxStore.mkdir(paperRel(pid, `${verBase}/builds/latest`));

    if (baseVersion) {
      const baseVer = validateVersion(baseVersion);
      const baseFiles = await listFiles(pid, `versions/${baseVer}/manuscript`);
      for (const file of baseFiles) {
        const suffix = file.slice(`versions/${baseVer}/manuscript/`.length);
        const content = await readFileRaw(pid, file);
        await writeFileRaw(pid, `${verBase}/manuscript/${suffix}`, content);
      }
    } else {
      await ctxStore.write(paperRel(pid, `${verBase}/manuscript/macros.tex`), DEFAULT_MACROS_TEX, true);
      await ctxStore.write(paperRel(pid, `${verBase}/manuscript/refs.bib`), DEFAULT_REFERENCES, true);
    }

    if (polishPlan !== null) {
      await ctxStore.write(paperRel(pid, `${verBase}/polish-plan.json`), `${JSON.stringify(polishPlan, null, 2)}\n`, true);
    }

    const now = Date.now();
    const digest = await computeManuscriptDigest(pid, ver);
    const status = {
      schemaVersion: 1,
      paperId: pid,
      version: ver,
      pipeline,
      baseVersion: baseVersion || null,
      status: 'IN_PROGRESS',
      frozen: false,
      manuscriptDigest: digest.digest,
      createdAt: now,
      updatedAt: now,
      promotedAt: null,
      waivedIssues: [],
      blockers: [],
      warnings: [],
    };
    await ctxStore.write(paperRel(pid, `${verBase}/status.json`), `${JSON.stringify(status, null, 2)}\n`, true);

    const versions = Array.isArray(meta.versions) ? [...meta.versions] : [];
    if (!versions.includes(ver)) versions.push(ver);
    versions.sort((a, b) => parseVersionNumber(a) - parseVersionNumber(b));
    await writePaperMeta(pid, { ...meta, latestVersion: versions[versions.length - 1], versions });
    return status;
  }

  /** Update a non-frozen version's status.json. */
  async function readPolishPlan(paperId, version) {
    const pid = validatePaperId(paperId);
    const ver = validateVersion(version);
    try {
      const plan = await ctxStore.readJson(paperRel(pid, `versions/${ver}/polish-plan.json`));
      return isPlainObject(plan) ? plan : null;
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async function updateVersionStatus(paperId, version, patch = {}) {
    const pid = validatePaperId(paperId);
    const ver = validateVersion(version);
    const current = await assertEditable(pid, ver);
    const next = {
      ...current,
      ...patch,
      paperId: pid,
      version: ver,
      updatedAt: Date.now(),
    };
    await ctxStore.write(paperRel(pid, `versions/${ver}/status.json`), `${JSON.stringify(next, null, 2)}\n`, true);
    return next;
  }

  function makeCurrent(meta, version, deferReading) {
    return writePaperMeta(meta.paperId, { ...meta, currentVersion: version, pendingReading: deferReading ? version : undefined });
  }

  /** Promote a version to READY, freeze it immutably, and monotonically advance currentVersion. */
  async function promoteVersion(paperId, version, {
    manuscriptDigest = null, warnings = [], waivedIssues = [], deferReading = false,
    revisionScope, microEdit, artifacts,
  } = {}) {
    const pid = validatePaperId(paperId);
    const ver = validateVersion(version);
    const meta = await readPaperMeta(pid);
    const status = await assertEditable(pid, ver);

    if (meta.currentVersion) {
      const curNum = parseVersionNumber(meta.currentVersion);
      const nextNum = parseVersionNumber(ver);
      check(nextNum >= curNum, 'PAPER_VERSION_REGRESSION',
        `Cannot regress currentVersion from ${meta.currentVersion} to ${ver}`);
    }

    const digestInfo = await computeManuscriptDigest(pid, ver);
    const finalDigest = manuscriptDigest || digestInfo.digest;
    check(finalDigest === digestInfo.digest, 'PAPER_DIGEST_MISMATCH',
      'Manuscript changed since verification; re-check before promoting to READY');

    const now = Date.now();
    const promotedStatus = {
      ...status,
      status: 'READY',
      frozen: true,
      manuscriptDigest: finalDigest,
      citationDigest: digestInfo.citationDigest,
      revisionScope,
      microEdit,
      artifacts,
      blockers: [],
      warnings: Array.isArray(warnings) ? [...warnings] : [],
      waivedIssues: Array.isArray(waivedIssues) ? [...waivedIssues] : (status.waivedIssues || []),
      promotedAt: now,
      updatedAt: now,
    };
    await ctxStore.write(paperRel(pid, `versions/${ver}/status.json`), `${JSON.stringify(promotedStatus, null, 2)}\n`, true);
    await makeCurrent(meta, ver, deferReading);
    return promotedStatus;
  }

  /** Mark a version as DRAFT with explicit blockers without touching currentVersion. */
  async function markVersionDraft(paperId, version, { blockers = [], warnings = [], manuscriptDigest = null } = {}) {
    const pid = validatePaperId(paperId);
    const ver = validateVersion(version);
    return updateVersionStatus(pid, ver, {
      status: 'DRAFT',
      frozen: false,
      manuscriptDigest: manuscriptDigest || (await computeManuscriptDigest(pid, ver)).digest,
      blockers: Array.isArray(blockers) ? [...blockers] : [],
      warnings: Array.isArray(warnings) ? [...warnings] : [],
    });
  }

  async function readFileRaw(paperId, relPath) {
    const pid = validatePaperId(paperId);
    const norm = normalizeRelativePaperPath(relPath);
    return ctxStore.read(paperRel(pid, norm));
  }

  async function readText(paperId, relPath) {
    const buf = await readFileRaw(paperId, relPath);
    return buf.toString('utf8');
  }

  async function readJson(paperId, relPath) {
    const pid = validatePaperId(paperId);
    const norm = normalizeRelativePaperPath(relPath);
    return ctxStore.readJson(paperRel(pid, norm));
  }

  async function writeFileRaw(paperId, relPath, content, options = {}) {
    const pid = validatePaperId(paperId);
    const norm = await assertWritablePath(pid, relPath, options);
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    check(buf.length <= MAX_FILE_BYTES, 'PAPER_FILE_TOO_LARGE', `File exceeds ${MAX_FILE_BYTES} bytes`);
    const dir = path.posix.dirname(norm);
    if (dir && dir !== '.') {
      await ctxStore.mkdir(paperRel(pid, dir));
    }
    await ctxStore.write(paperRel(pid, norm), buf, true);
    return { path: norm, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
  }

  async function writeText(paperId, relPath, text, options = {}) {
    check(typeof text === 'string' && !text.includes('\0'), 'PAPER_INVALID_INPUT', 'text must be a valid UTF-8 string without NUL');
    return writeFileRaw(paperId, relPath, Buffer.from(text, 'utf8'), options);
  }

  async function writeJson(paperId, relPath, value, options = {}) {
    return writeText(paperId, relPath, `${JSON.stringify(value, null, 2)}\n`, options);
  }

  /** Apply an exact unique substring replacement to a UTF-8 file inside the paper workspace. */
  async function patchText(paperId, relPath, oldText, newText, options = {}) {
    check(typeof oldText === 'string' && oldText.length > 0, 'PAPER_INVALID_INPUT', 'oldText must be non-empty');
    check(typeof newText === 'string' && !newText.includes('\0'), 'PAPER_INVALID_INPUT', 'newText must be a valid string');
    const norm = await assertWritablePath(paperId, relPath, options);
    const current = await readText(paperId, norm);
    const firstIdx = current.indexOf(oldText);
    check(firstIdx !== -1, 'PAPER_PATCH_NOT_FOUND', `oldText not found in ${norm}`);
    const secondIdx = current.indexOf(oldText, firstIdx + oldText.length);
    check(secondIdx === -1, 'PAPER_PATCH_AMBIGUOUS', `oldText appears multiple times in ${norm}; provide more surrounding context`);
    const next = `${current.slice(0, firstIdx)}${newText}${current.slice(firstIdx + oldText.length)}`;
    return writeText(paperId, norm, next, options);
  }

  /** Recursively list all regular files under a paper workspace (or a subdirectory of it), sorted lexicographically. */
  const ATOMIC_STAGING_TMP_RE = /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

  async function listFiles(paperId, subDir = '') {
    const pid = validatePaperId(paperId);
    const baseRel = subDir ? paperRel(pid, subDir) : paperRel(pid);
    const baseAbs = ctxStore.absolute(baseRel);
    const prefix = subDir ? `${normalizeRelativePaperPath(subDir)}/` : '';
    const out = [];

    async function walk(absDir, relPrefix) {
      let entries;
      try {
        entries = await fs.readdir(absDir, { withFileTypes: true });
      } catch (error) {
        if (error?.code === 'ENOENT') return;
        throw error;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) throw fail('PAPER_SYMLINK_REFUSED', `Symlink refused at ${relPrefix}${entry.name}`);
        if (ATOMIC_STAGING_TMP_RE.test(entry.name)) continue;
        const full = path.join(absDir, entry.name);
        let stat;
        try {
          stat = await fs.lstat(full);
        } catch (error) {
          if (error?.code === 'ENOENT') continue;
          throw error;
        }
        if (stat.isSymbolicLink()) throw fail('PAPER_SYMLINK_REFUSED', `Symlink refused at ${relPrefix}${entry.name}`);
        if (stat.isDirectory()) {
          await walk(full, `${relPrefix}${entry.name}/`);
        } else if (stat.isFile()) {
          out.push(`${relPrefix}${entry.name}`);
        }
      }
    }

    await walk(baseAbs, prefix);
    return out;
  }

  /** Compute deterministic SHA-256 digests over versions/<version>/manuscript/:
   *  - digest: all manuscript files (full release & compilation anchor)
   *  - texDigest: non-.bib files (mathematical source anchor for Blind Referee)
   *  - bodyDigest: non-.bib files with editorial TeX changes normalized, including acknowledgments
   *  - citationDigest: bibliography and ordered TeX context (Stage 4 citation audit anchor)
   */
  async function computeManuscriptDigest(paperId, version, { includeCitationSources = false, includeManuscript = false } = {}) {
    const pid = validatePaperId(paperId);
    const ver = validateVersion(version);
    const dirRel = `versions/${ver}/manuscript`;
    const files = await listFiles(pid, dirRel);
    const hasher = createHash('sha256');
    const texHasher = createHash('sha256');
    const bodyHasher = createHash('sha256').update('hana-math:paper-body:v1\0');
    // v4 binds uncited body paragraphs too. A v3 receipt may have omitted a changed ending.
    const citationHasher = createHash('sha256').update('hana-math:paper-citation:v4\0');
    const citationSources = includeCitationSources ? {} : null;
    const manuscript = includeManuscript ? Object.create(null) : null;
    const manifest = [];
    for (const file of files) {
      const buf = await readFileRaw(pid, file);
      const localPath = file.slice(`${dirRel}/`.length);
      const include = (hash, bytes) => hash.update(localPath).update('\0').update(String(bytes.length)).update('\0').update(bytes).update('\0');
      include(hasher, buf);
      if (manuscript) manuscript[localPath] = buf.toString('utf8');
      const lower = localPath.toLowerCase();
      let context;
      if (isCitationSource(localPath)) {
        if (citationSources) citationSources[localPath] = buf.toString('utf8');
        if (lower.endsWith('.tex')) context = texContexts(localPath, buf.toString('utf8'));
        include(citationHasher, context?.citation ?? buf);
      }
      if (!lower.endsWith('.bib')) {
        include(texHasher, buf);
        include(bodyHasher, context?.body ?? buf);
      }

      manifest.push({
        path: localPath,
        bytes: buf.length,
        sha256: createHash('sha256').update(buf).digest('hex'),
      });
    }
    return {
      version: ver,
      digest: hasher.digest('hex'),
      texDigest: texHasher.digest('hex'),
      bodyDigest: bodyHasher.digest('hex'),
      citationDigest: citationHasher.digest('hex'),
      ...(citationSources ? { citationSources } : {}),
      ...(manuscript ? { manuscript } : {}),
      fileCount: manifest.length,
      files: manifest,
    };
  }

  /** List all papers under <dataDir>/papers/. */
  async function listPapers({ includeArchived = false } = {}) {
    let entries;
    try {
      entries = await fs.readdir(ctxStore.absolute(PAPER_ROOT), { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    const papers = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !PAPER_ID_RE.test(entry.name)) continue;
      try {
        const meta = await readPaperMeta(entry.name);
        if (!includeArchived && meta.archived) continue;
        papers.push(meta);
      } catch {
        // Skip damaged or incomplete directories without crashing listing
      }
    }
    papers.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return papers;
  }

  async function archivePaper(paperId, archived = true) {
    const meta = await readPaperMeta(paperId);
    return writePaperMeta(paperId, { ...meta, archived: Boolean(archived) });
  }

  /** Safe realpath check ensuring a resolved path stays inside paperId directory. */
  async function resolveSafeAbsolute(paperId, relPath) {
    const abs = absolutePath(paperId, relPath);
    const paperRoot = absolutePath(paperId);
    check(abs === paperRoot || abs.startsWith(`${paperRoot}${path.sep}`), 'PAPER_UNSAFE_PATH', 'path outside paper root');
    try {
      const fd = await fs.open(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
      await fd.close();
    } catch (error) {
      if (error?.code === 'ELOOP') throw fail('PAPER_SYMLINK_REFUSED', 'symlink refused');
      if (error?.code !== 'ENOENT' && error?.code !== 'EISDIR') throw error;
    }
    return abs;
  }

  async function readProposals(paperId) {
    const pid = validatePaperId(paperId);
    try {
      const data = await ctxStore.readJson(paperRel(pid, 'REFINEMENT_PROPOSALS.json'));
      return loadPaperProposals(data);
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function saveProposals(paperId, proposals) {
    const pid = validatePaperId(paperId);
    check(Array.isArray(proposals), 'PAPER_INVALID_INPUT', 'proposals must be an array');
    const payload = { schemaVersion: 1, updatedAt: Date.now(), proposals };
    await ctxStore.write(paperRel(pid, 'REFINEMENT_PROPOSALS.json'), `${JSON.stringify(payload, null, 2)}\n`, true);
    return payload;
  }

  async function readRevocationAlerts(paperId) {
    const pid = validatePaperId(paperId);
    try {
      const data = await ctxStore.readJson(paperRel(pid, 'REVOCATION_ALERTS.json'));
      return Array.isArray(data?.alerts) ? data.alerts : [];
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function saveRevocationAlerts(paperId, alerts) {
    const pid = validatePaperId(paperId);
    check(Array.isArray(alerts), 'PAPER_INVALID_INPUT', 'alerts must be an array');
    const payload = { schemaVersion: 1, updatedAt: Date.now(), alerts };
    await ctxStore.write(paperRel(pid, 'REVOCATION_ALERTS.json'), `${JSON.stringify(payload, null, 2)}\n`, true);
    return payload;
  }

  return Object.freeze({
    rootDir,
    absolutePath,
    fileKey,
    resolveSafeAbsolute,
    createPaper,
    ensurePaperScaffold: guarded(ensurePaperScaffold),
    readPaperMeta,
    writePaperMeta,
    listPapers,
    archivePaper,
    createVersion: guarded(createVersion),
    readVersionStatus,
    readPolishPlan,
    updateVersionStatus: guarded(updateVersionStatus),
    promoteVersion: (pid, ...args) => withDelivery(pid, () => promoteVersion(pid, ...args)),
    markVersionDraft: guarded(markVersionDraft),
    edit,
    withDelivery,
    compileVersion,
    assertEditable: guarded(assertEditable),
    isVersionFrozen,
    readFileRaw,
    readText,
    readJson,
    writeFileRaw: guarded(writeFileRaw),
    writeText: guarded(writeText),
    writeJson: guarded(writeJson),
    patchText: guarded(patchText),
    listFiles,
    computeManuscriptDigest,
    readProposals,
    saveProposals,
    readRevocationAlerts,
    saveRevocationAlerts,
  });
}
