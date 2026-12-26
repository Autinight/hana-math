import { createHash } from 'node:crypto';
import { publicArtifact } from './refinement/public-view.mjs';
import { createZipArchive } from './paper-compile-plan.mjs';
import { truncateChars } from './session-naming.mjs';

export const BUNDLE_POINT_IN_TIME_DISCLAIMER =
  'Point-in-time verification snapshot: this standalone bundle reflects verification status at export time and does NOT automatically synchronize future fact revocations from the source Hana Math project.';

const FACT_ID_RE = /^[a-f0-9]{16}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

function check(ok, code, message) {
  if (!ok) throw Object.assign(new Error(message), { code });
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

function buildProofArtifactBundleFiles(artifact) {
  const exportedAt = new Date().toISOString();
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
    fileChecksums[relPath] = { bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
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
    .map(([relPath, data]) => ({ name: `proof-artifact-${artifact.artifactId}/${relPath}`, data }));
}

/** Package a Proof Artifact for the dashboard download without writing to disk. */
export function buildProofArtifactZip(artifact) {
  check(artifact && typeof artifact === 'object' && !Array.isArray(artifact)
    && typeof artifact.artifactId === 'string' && SAFE_SEGMENT_RE.test(artifact.artifactId),
  'PROOF_EXPORT_INVALID_ARTIFACT', 'Valid Proof Artifact object is required');
  const filename = `${artifact.projectId}-${artifact.artifactId}-${artifact.displayVersion || 'v1'}.zip`
    .replace(/[^A-Za-z0-9._-]+/g, '-');
  check(Buffer.byteLength(filename) <= 255, 'PROOF_EXPORT_UNSAFE_PATH', 'Export filename exceeds 255 bytes');
  const files = buildProofArtifactBundleFiles(publicArtifact(artifact));
  return { filename, zipBytes: createZipArchive(files) };
}
