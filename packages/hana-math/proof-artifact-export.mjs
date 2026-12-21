// Standalone physical Proof Artifact bundle exporter (Phase 1C).
// Produces a deterministic, self-contained bundle with:
//   PROBLEM.md, THEOREM.md, PROOF_OVERVIEW.md, MANIFEST.json, GLOSSARY.md,
//   REFERENCES.bib, facts/<factId>.md, graph/dependencies.json, verification/provenance.json
// Includes explicit point-in-time verification snapshot disclaimers in both
// MANIFEST.json and verification/provenance.json, strict path-escape guards,
// pure-JS ZIP packaging, and optional Host sdk.resources.stage delivery.
import { createHash, randomUUID } from 'node:crypto';
import { publicArtifact } from './refinement/public-view.mjs';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createZipArchive } from './paper-compile-plan.mjs';
import { truncateChars } from './session-naming.mjs';

export const BUNDLE_POINT_IN_TIME_DISCLAIMER =
  'Point-in-time verification snapshot: this standalone bundle reflects verification status at export time and does NOT automatically synchronize future fact revocations from the source Hana Math project.';

const FACT_ID_RE = /^[a-f0-9]{16}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function validateExportedAt(value) {
  check(typeof value === 'string' && ISO_TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value)),
    'PROOF_EXPORT_INVALID_CONFIG', 'Valid ISO-8601 exportedAt timestamp is required');
  return value;
}

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sanitizeBibKey(raw, index) {
  const base = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return base ? `ref_${base}_${index + 1}` : `ref_${index + 1}`;
}

function escapeBibValue(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[{}]/g, (m) => (m === '{' ? '(' : ')'))
    .trim();
}

function renderReferencesBib(externalRefs) {
  const refs = Array.isArray(externalRefs) ? externalRefs : [];
  if (refs.length === 0) {
    return '% No external references recorded in this Proof Artifact closure.\n';
  }
  const blocks = [];
  refs.forEach((ref, idx) => {
    if (typeof ref === 'string') {
      const key = sanitizeBibKey(ref, idx);
      blocks.push(`@misc{${key},\n  note = {${escapeBibValue(ref)}}\n}`);
      return;
    }
    if (!ref || typeof ref !== 'object') return;
    const title = ref.title || ref.citation || ref.name || ref.ref || ref.id || `Reference ${idx + 1}`;
    const key = sanitizeBibKey(ref.key || ref.id || ref.arxiv || ref.doi || title, idx);
    const fields = [];
    if (ref.author || ref.authors) {
      const authors = Array.isArray(ref.authors) ? ref.authors.join(' and ') : String(ref.author || ref.authors);
      fields.push(`  author = {${escapeBibValue(authors)}}`);
    }
    fields.push(`  title = {${escapeBibValue(title)}}`);
    if (ref.year) fields.push(`  year = {${escapeBibValue(ref.year)}}`);
    if (ref.journal || ref.venue) fields.push(`  journal = {${escapeBibValue(ref.journal || ref.venue)}}`);
    if (ref.doi) fields.push(`  doi = {${escapeBibValue(ref.doi)}}`);
    if (ref.arxiv || ref.eprint) fields.push(`  eprint = {${escapeBibValue(ref.arxiv || ref.eprint)}}`);
    if (ref.url) fields.push(`  url = {${escapeBibValue(ref.url)}}`);
    if (ref.note || ref.theorem) fields.push(`  note = {${escapeBibValue(ref.note || ref.theorem)}}`);
    blocks.push(`@misc{${key},\n${fields.join(',\n')}\n}`);
  });
  return `${blocks.join('\n\n')}\n`;
}

function renderGlossaryMd(definitions) {
  const defs = definitions && typeof definitions === 'object' ? definitions : {};
  const keys = Object.keys(defs).sort();
  const lines = ['# Mathematical Glossary & Notation', ''];
  if (keys.length === 0) {
    lines.push('_No custom notation or definitions were introduced within this proof closure._', '');
    return `${lines.join('\n')}`;
  }
  for (const sym of keys) {
    lines.push(`- **${sym}**: ${String(defs[sym] ?? '').trim() || '(no description)'}`);
  }
  lines.push('');
  return `${lines.join('\n')}`;
}

function renderFactMd(fact) {
  const preds = Array.isArray(fact.predecessors) ? fact.predecessors : [];
  const refs = Array.isArray(fact.externalRefs) ? fact.externalRefs : [];
  const lines = [
    `# Fact \`${fact.factId}\``,
    '',
    `- **Author**: ${fact.author || 'unknown'}`,
    `- **Depth**: ${Number.isSafeInteger(fact.depth) ? fact.depth : 0}`,
    `- **SHA-256**: \`${fact.sha256 || 'n/a'}\``,
    `- **Predecessors**: ${preds.length ? preds.map((id) => `\`${id}\``).join(', ') : '(none — axiom/leaf)'}`,
    '',
    '## Statement',
    '',
    String(fact.statement || '').trim(),
    '',
    '## Proof',
    '',
    String(fact.proof || '').trim() || '_(proof body not recorded)_',
    '',
  ];
  if (typeof fact.intuition === 'string' && fact.intuition.trim()) {
    lines.push('## Intuition', '', fact.intuition.trim(), '');
  }
  if (refs.length > 0) {
    lines.push('## External References', '');
    for (const ref of refs) {
      lines.push(`- ${typeof ref === 'string' ? ref : JSON.stringify(ref)}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}`;
}

function renderTheoremMd(artifact) {
  const factById = new Map((artifact.facts || []).map((f) => [f.factId, f]));
  const lines = [
    `# ${artifact.title || 'Proof Artifact Result'}`,
    '',
    `- **Artifact ID**: \`${artifact.artifactId}\``,
    `- **Artifact Kind**: \`${artifact.artifactKind}\``,
    `- **Family**: \`${artifact.artifactFamilyId}\` (${artifact.displayVersion})`,
    `- **Content Hash**: \`${artifact.contentHash}\``,
    '',
    '## Target Statement',
    '',
    String(artifact.targetStatement || '').trim(),
    '',
    '## Root Verified Facts',
    '',
  ];
  for (const rid of artifact.rootFactIds || []) {
    const f = factById.get(rid);
    const stmt = f ? String(f.statement || '').trim() : '(see facts/)';
    lines.push(`### \`${rid}\``, '', stmt, '');
  }
  return `${lines.join('\n')}`;
}

function renderProofOverviewMd(artifact, exportedAt) {
  const manifest = artifact.proofManifest || {};
  const validity = artifact.currentValidity || artifact.validationSnapshot || {};
  const lines = [
    `# Proof Overview — ${artifact.title || artifact.artifactId}`,
    '',
    `> **Point-in-Time Snapshot Notice**: ${BUNDLE_POINT_IN_TIME_DISCLAIMER}`,
    '',
    '## Summary Metrics',
    '',
    `- **Source Project**: \`${artifact.projectId}\``,
    `- **Artifact**: \`${artifact.artifactId}\` (\`${artifact.artifactKind}\`, ${artifact.displayVersion})`,
    `- **Closure Facts**: ${manifest.factCount ?? (artifact.facts || []).length}`,
    `- **Dependency Edges**: ${manifest.edgeCount ?? (artifact.edges || []).length}`,
    `- **Max Dependency Depth**: ${manifest.maxDepth ?? 0}`,
    `- **External References**: ${(artifact.externalRefs || []).length}`,
    `- **Exported At**: ${exportedAt}`,
    `- **Status at Export**: \`${validity.status || 'unknown'}\``,
    '',
    '## Statement previews in dependency order',
    '',
  ];
  for (let i = 0; i < (artifact.facts || []).length; i += 1) {
    const f = artifact.facts[i];
    const isRoot = (artifact.rootFactIds || []).includes(f.factId);
    const snippet = truncateChars(f.statement, 140);
    const preds = (f.predecessors || []).length
      ? ` ← [${f.predecessors.join(', ')}]`
      : ' (leaf)';
    lines.push(`${i + 1}. [\`${f.factId}\`](facts/${f.factId}.md)${isRoot ? ' **[ROOT]**' : ''}${preds} — ${snippet}`);
  }
  lines.push('');
  return `${lines.join('\n')}`;
}

function renderProblemMd(artifact) {
  if (typeof artifact.problemText === 'string' && artifact.problemText.trim()) {
    return `${artifact.problemText.trimEnd()}\n`;
  }
  return [
    `# Original Problem Context (${artifact.projectId})`,
    '',
    '_Original `PROBLEM.md` text was not present at extraction time._',
    '',
    '## Target Statement',
    '',
    String(artifact.targetStatement || '').trim(),
    '',
  ].join('\n');
}

function validateRelativeBundlePath(relPath) {
  check(typeof relPath === 'string' && relPath.length > 0 && !relPath.includes('\0')
    && !relPath.includes('\\') && !path.isAbsolute(relPath),
  'PROOF_EXPORT_UNSAFE_PATH', `Invalid bundle path: ${String(relPath)}`);
  const parts = relPath.split('/');
  check(parts.every((p) => p.length > 0 && p !== '.' && p !== '..'),
    'PROOF_EXPORT_UNSAFE_PATH', `Path traversal refused: ${relPath}`);
  return relPath;
}

function requireArtifact(artifact) {
  check(artifact && typeof artifact === 'object' && !Array.isArray(artifact)
    && typeof artifact.artifactId === 'string' && SAFE_SEGMENT_RE.test(artifact.artifactId),
  'PROOF_EXPORT_INVALID_ARTIFACT', 'Valid Proof Artifact object is required');
}

/**
 * Build deterministic in-memory bundle entries `[{ path, data: Buffer }]` for a Proof Artifact.
 * Pure, side-effect free, UTF-8 encoded.
 */
export function buildProofArtifactBundleFiles(rawArtifact, { exportedAt = new Date().toISOString() } = {}) {
  requireArtifact(rawArtifact);
  validateExportedAt(exportedAt);
  const artifact = publicArtifact(rawArtifact);
  const facts = Array.isArray(artifact.facts) ? artifact.facts : [];
  for (const f of facts) {
    check(typeof f?.factId === 'string' && FACT_ID_RE.test(f.factId),
      'PROOF_EXPORT_INVALID_ARTIFACT', `Invalid factId in artifact: ${String(f?.factId)}`);
  }

  const currentValidity = artifact.currentValidity || null;
  const provenance = {
    schemaVersion: 1,
    artifactId: artifact.artifactId,
    artifactFamilyId: artifact.artifactFamilyId,
    projectId: artifact.projectId,
    goalId: artifact.goalId ?? null,
    artifactKind: artifact.artifactKind,
    displayVersion: artifact.displayVersion,
    contentHash: artifact.contentHash,
    exportedAt,
    pointInTimeDisclaimer: BUNDLE_POINT_IN_TIME_DISCLAIMER,
    validationSnapshot: artifact.validationSnapshot || null,
    validityAtExport: currentValidity || {
      status: artifact.validationSnapshot?.status === 'verified' ? 'valid' : 'unknown',
      checkedAt: artifact.validationSnapshot?.checkedAt || exportedAt,
      sourceAvailable: false,
    },
    factDigests: artifact.proofManifest?.factDigests || {},
    proofIds: artifact.proofManifest?.proofIds,
  };

  const graphDependencies = {
    schemaVersion: 1,
    projectId: artifact.projectId,
    artifactId: artifact.artifactId,
    rootFactIds: artifact.rootFactIds || [],
    closureFactIds: artifact.proofManifest?.closureFactIds || facts.map((f) => f.factId),
    maxDepth: artifact.proofManifest?.maxDepth ?? 0,
    nodes: facts.map((f) => ({
      factId: f.factId,
      proofId: f.proofId,
      depth: f.depth ?? 0,
      isRoot: (artifact.rootFactIds || []).includes(f.factId),
      predecessors: f.predecessors || [],
      sha256: f.sha256 || null,
      author: f.author || null,
    })),
    edges: Array.isArray(artifact.edges) ? artifact.edges : [],
  };

  const fileMap = new Map();
  const putText = (relPath, text) => {
    validateRelativeBundlePath(relPath);
    fileMap.set(relPath, Buffer.from(String(text), 'utf8'));
  };

  putText('PROBLEM.md', renderProblemMd(artifact));
  putText('THEOREM.md', renderTheoremMd(artifact));
  putText('PROOF_OVERVIEW.md', renderProofOverviewMd(artifact, exportedAt));
  putText('GLOSSARY.md', renderGlossaryMd(artifact.definitions));
  putText('REFERENCES.bib', renderReferencesBib(artifact.externalRefs));
  putText('graph/dependencies.json', `${JSON.stringify(graphDependencies, null, 2)}\n`);
  putText('verification/provenance.json', `${JSON.stringify(provenance, null, 2)}\n`);
  for (const fact of facts) {
    putText(`facts/${fact.factId}.md`, fact.rawMarkdown ?? renderFactMd(fact));
  }

  const fileChecksums = {};
  for (const [relPath, buf] of [...fileMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    fileChecksums[relPath] = { bytes: buf.length, sha256: sha256Hex(buf) };
  }

  const manifest = {
    schemaVersion: 1,
    bundleFormat: 'hana-math-proof-artifact-v1',
    artifactId: artifact.artifactId,
    artifactFamilyId: artifact.artifactFamilyId,
    projectId: artifact.projectId,
    goalId: artifact.goalId ?? null,
    artifactKind: artifact.artifactKind,
    displayVersion: artifact.displayVersion,
    title: artifact.title || null,
    targetStatement: artifact.targetStatement,
    rootFactIds: artifact.rootFactIds || [],
    closureFactIds: artifact.proofManifest?.closureFactIds || [],
    factCount: facts.length,
    edgeCount: (artifact.edges || []).length,
    maxDepth: artifact.proofManifest?.maxDepth ?? 0,
    contentHash: artifact.contentHash,
    createdAt: artifact.createdAt,
    createdBy: artifact.createdBy,
    exportedAt,
    pointInTimeDisclaimer: BUNDLE_POINT_IN_TIME_DISCLAIMER,
    validationSnapshot: artifact.validationSnapshot || null,
    validityAtExport: provenance.validityAtExport,
    files: fileChecksums,
  };
  putText('MANIFEST.json', `${JSON.stringify(manifest, null, 2)}\n`);

  return [...fileMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([relPath, data]) => ({ path: relPath, data }));
}

/** Package a Proof Artifact into a standalone standard ZIP buffer. */
export function buildProofArtifactZip(artifact, { exportedAt = new Date().toISOString() } = {}) {
  requireArtifact(artifact);
  validateExportedAt(exportedAt);
  const rootPrefix = `proof-artifact-${artifact.artifactId}`;
  validateRelativeBundlePath(rootPrefix);
  const filename = `${artifact.projectId}-${artifact.artifactId}-${artifact.displayVersion || 'v1'}.zip`
    .replace(/[^A-Za-z0-9._-]+/g, '-');
  check(Buffer.byteLength(filename) <= 255, 'PROOF_EXPORT_UNSAFE_PATH', 'Export filename exceeds 255 bytes');
  const files = buildProofArtifactBundleFiles(artifact, { exportedAt });
  const zipEntries = files.map((f) => ({
    name: `${rootPrefix}/${f.path}`,
    data: f.data,
  }));
  const zipBytes = createZipArchive(zipEntries);
  return {
    filename,
    rootPrefix,
    zipBytes,
    sha256: sha256Hex(zipBytes),
    bytes: zipBytes.length,
    fileCount: files.length,
    entries: files.map((f) => f.path),
    exportedAt,
  };
}

async function ensureSafeDir(boundary, dirPath, message = 'Unsafe directory component') {
  const resolvedBoundary = path.resolve(boundary);
  const resolvedTarget = path.resolve(dirPath);
  check(resolvedTarget === resolvedBoundary || resolvedTarget.startsWith(`${resolvedBoundary}${path.sep}`),
    'PROOF_EXPORT_UNSAFE_PATH', 'Export directory escapes authorized root');
  const rootStat = await fs.lstat(resolvedBoundary);
  check(!rootStat.isSymbolicLink() && rootStat.isDirectory(), 'PROOF_EXPORT_UNSAFE_PATH', 'Invalid export root');
  const rel = path.relative(resolvedBoundary, resolvedTarget);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = resolvedBoundary;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_EXPORT_UNSAFE_PATH', message);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      try {
        await fs.mkdir(cur, { mode: 0o700 });
      } catch (mkdirErr) {
        if (mkdirErr?.code !== 'EEXIST') throw mkdirErr;
        const st = await fs.lstat(cur);
        check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_EXPORT_UNSAFE_PATH', message);
      }
    }
  }
  return resolvedTarget;
}

async function precheckExistingDirTree(boundary, targetDir, files) {
  const rootStat = await fs.lstat(boundary);
  check(!rootStat.isSymbolicLink() && rootStat.isDirectory(), 'PROOF_EXPORT_UNSAFE_PATH', 'Invalid export root');
  const rel = path.relative(boundary, targetDir);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = boundary;
  let targetExists = targetDir === boundary;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    try {
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_EXPORT_UNSAFE_PATH', 'Unsafe directory component');
      if (i === parts.length - 1) targetExists = true;
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      throw err;
    }
  }
  if (!targetExists) return false;
  for (const file of files) {
    const dest = path.resolve(targetDir, file.path);
    check(dest.startsWith(`${targetDir}${path.sep}`), 'PROOF_EXPORT_UNSAFE_PATH', 'Bundle file escapes target directory');
    const relFile = path.relative(targetDir, dest).split(path.sep);
    let walk = targetDir;
    for (let i = 0; i < relFile.length - 1; i++) {
      walk = path.join(walk, relFile[i]);
      try {
        const st = await fs.lstat(walk);
        check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_EXPORT_UNSAFE_PATH', 'Unsafe directory component');
      } catch (err) {
        if (err?.code === 'ENOENT') { walk = null; break; }
        throw err;
      }
    }
    if (!walk) continue;
    try {
      const existing = await fs.lstat(dest);
      check(!existing.isSymbolicLink() && existing.isFile(), 'PROOF_EXPORT_UNSAFE_PATH', 'Refusing to overwrite symlink or non-file');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  return true;
}

/** Safely materialize a Proof Artifact bundle directory inside an authorized rootDir (no symlinks / path traversal). */
export async function writeProofArtifactBundleDirectory(artifact, targetDir, rootDir, { exportedAt = new Date().toISOString(), files: prebuiltFiles = null } = {}) {
  validateExportedAt(exportedAt);
  const boundary = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetDir);
  check(resolvedTarget === boundary || resolvedTarget.startsWith(`${boundary}${path.sep}`),
    'PROOF_EXPORT_UNSAFE_PATH', 'Export directory escapes authorized root');
  const files = prebuiltFiles ?? buildProofArtifactBundleFiles(artifact, { exportedAt });

  const targetExists = await precheckExistingDirTree(boundary, resolvedTarget, files);
  const writeFilesInto = async (dir) => {
    for (const file of files) {
      const dest = path.resolve(dir, file.path);
      check(dest.startsWith(`${dir}${path.sep}`), 'PROOF_EXPORT_UNSAFE_PATH', 'Bundle file escapes target directory');
      await ensureSafeDir(dir, path.dirname(dest));
      try {
        const existing = await fs.lstat(dest);
        check(!existing.isSymbolicLink() && existing.isFile(), 'PROOF_EXPORT_UNSAFE_PATH', 'Refusing to overwrite symlink or non-file');
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      const handle = await fs.open(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
      try {
        await handle.writeFile(file.data);
      } finally {
        await handle.close();
      }
    }
  };

  if (!targetExists && resolvedTarget !== boundary) {
    const parentDir = path.dirname(resolvedTarget);
    await ensureSafeDir(boundary, parentDir);
    const stagingDir = `${resolvedTarget}.${randomUUID()}.tmp`;
    await ensureSafeDir(parentDir, stagingDir);
    try {
      await writeFilesInto(stagingDir);
      await fs.rename(stagingDir, resolvedTarget);
    } catch (err) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  } else {
    await ensureSafeDir(boundary, resolvedTarget);
    await writeFilesInto(resolvedTarget);
  }

  return {
    directory: resolvedTarget,
    exportedAt,
    fileCount: files.length,
    entries: files.map((f) => f.path),
  };
}

/**
 * Materialize ZIP under `<dataDir>/proof-artifacts/<projectId>/exports/` and optionally stage via Host `sdk.resources.stage`.
 */
export async function exportAndStageProofArtifact(options = {}) {
  check(options && typeof options === 'object' && !Array.isArray(options),
    'PROOF_EXPORT_INVALID_CONFIG', 'Export options must be an object');
  const {
    artifact,
    dataDir,
    sdk = null,
    stage = false,
    format = 'zip',
    exportedAt = new Date().toISOString(),
  } = options;
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir), 'PROOF_EXPORT_INVALID_CONFIG', 'Absolute dataDir required');
  check(format === 'zip' || format === 'directory', 'PROOF_EXPORT_INVALID_CONFIG', 'Export format must be "zip" or "directory"');
  check(!(format === 'directory' && stage), 'PROOF_EXPORT_INVALID_CONFIG', 'Staging is only supported for zip exports');
  validateExportedAt(exportedAt);
  requireArtifact(artifact);
  check(typeof artifact.projectId === 'string' && SAFE_SEGMENT_RE.test(artifact.projectId),
    'PROOF_EXPORT_INVALID_ARTIFACT', 'Valid artifact projectId is required');
  const rootDir = path.resolve(dataDir);
  const exportsDir = path.join(rootDir, 'proof-artifacts', artifact.projectId, 'exports');

  if (format === 'directory') {
    const dirName = `${artifact.artifactId}-${exportedAt.replace(/[:.]/g, '-')}`;
    validateRelativeBundlePath(dirName);
    check(Buffer.byteLength(dirName) <= 255, 'PROOF_EXPORT_UNSAFE_PATH', 'Export directory name exceeds 255 bytes');
    const targetDir = path.resolve(exportsDir, dirName);
    check(targetDir.startsWith(`${exportsDir}${path.sep}`),
      'PROOF_EXPORT_UNSAFE_PATH', 'Export directory escapes authorized root');
    const files = buildProofArtifactBundleFiles(artifact, { exportedAt });
    await ensureSafeDir(rootDir, exportsDir, 'Unsafe exports directory');
    return writeProofArtifactBundleDirectory(artifact, targetDir, exportsDir, { exportedAt, files });
  }

  const pkg = buildProofArtifactZip(artifact, { exportedAt });
  await ensureSafeDir(rootDir, exportsDir, 'Unsafe exports directory');
  const zipPath = path.join(exportsDir, pkg.filename);
  const checkZipTarget = async () => {
    try {
      const existing = await fs.lstat(zipPath);
      check(!existing.isSymbolicLink() && existing.isFile(), 'PROOF_EXPORT_UNSAFE_PATH', 'Refusing to overwrite symlink or non-file');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  };
  await checkZipTarget();
  const tmpZipPath = `${zipPath}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(tmpZipPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await handle.writeFile(pkg.zipBytes);
    } finally {
      await handle.close();
    }
    await checkZipTarget();
    await fs.rename(tmpZipPath, zipPath);
  } finally {
    await fs.rm(tmpZipPath, { force: true }).catch(() => {});
  }

  let stagedReceipt = null;
  if (stage && typeof sdk?.resources?.stage === 'function') {
    stagedReceipt = await sdk.resources.stage({
      path: zipPath,
      name: pkg.filename,
      mime: 'application/zip',
      deliverAs: 'attachment',
    });
  }

  return {
    format: 'zip',
    zipPath,
    filename: pkg.filename,
    sha256: pkg.sha256,
    bytes: pkg.bytes,
    fileCount: pkg.fileCount,
    entries: pkg.entries,
    exportedAt: pkg.exportedAt,
    ...(stagedReceipt ? { staged: stagedReceipt } : {}),
  };
}
