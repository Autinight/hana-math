import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { contextId } from '../context-service.mjs';
import {
  resolveCoversOriginalGoal,
  loadProofArtifact,
  loadProofArtifactIndex,
} from '../data-compat.mjs';
import { PROOF_ARTIFACT_SCHEMA_VERSION, ARTIFACT_ID_RE, isPlainObject, fail, check, sha256Hex } from './records.mjs';

const MAX_ARTIFACT_FILE_BYTES = 16 * 1024 * 1024;

async function ensureSafeDir(dirPath, rootDir) {
  const boundary = path.resolve(rootDir);
  const resolved = path.resolve(dirPath);
  check(resolved === boundary || resolved.startsWith(`${boundary}${path.sep}`),
    'PROOF_ARTIFACT_UNSAFE_PATH', 'Path escapes data root');
  const rootStat = await fs.lstat(boundary);
  check(!rootStat.isSymbolicLink() && rootStat.isDirectory(),
    'PROOF_ARTIFACT_UNSAFE_PATH', 'Data root is invalid');
  const rel = path.relative(boundary, resolved);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cur = boundary;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Unsafe directory component');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      try { await fs.mkdir(cur, { mode: 0o700 }); } catch (mkErr) { if (mkErr?.code !== 'EEXIST') throw mkErr; }
      const st = await fs.lstat(cur);
      check(!st.isSymbolicLink() && st.isDirectory(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Unsafe directory component');
    }
  }
  return resolved;
}

async function atomicWriteJson(filePath, rootDir, payload) {
  const target = path.resolve(filePath);
  const dir = path.dirname(target);
  await ensureSafeDir(dir, rootDir);
  const bytes = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  check(bytes.length <= MAX_ARTIFACT_FILE_BYTES, 'PROOF_ARTIFACT_TOO_LARGE', 'Artifact JSON exceeds 16 MiB limit');
  try {
    const existing = await fs.lstat(target);
    check(!existing.isSymbolicLink() && existing.isFile(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Target is not a regular file');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const tmp = `${target}.${randomUUID()}.tmp`;
  const handle = await fs.open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

async function safeReadJson(filePath, rootDir) {
  const target = path.resolve(filePath);
  const boundary = path.resolve(rootDir);
  check(target.startsWith(`${boundary}${path.sep}`), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Path escapes data root');
  // Verify no symlinks along path inside rootDir
  const parts = path.relative(boundary, target).split(path.sep).filter(Boolean);
  let cur = boundary;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = await fs.lstat(cur);
    check(!st.isSymbolicLink(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Symlink refused');
    if (i < parts.length - 1) check(st.isDirectory(), 'PROOF_ARTIFACT_UNSAFE_PATH', 'Non-directory parent');
  }
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    check(st.isFile() && st.size <= MAX_ARTIFACT_FILE_BYTES, 'PROOF_ARTIFACT_INVALID_RECORD', 'Invalid artifact file');
    const raw = await handle.readFile();
    return JSON.parse(raw.toString('utf8'));
  } finally {
    await handle.close();
  }
}

function makeEmptyIndex(projectId) {
  return {
    schemaVersion: PROOF_ARTIFACT_SCHEMA_VERSION,
    projectId,
    canonicalArtifactId: null,
    families: {},
    artifacts: {},
    history: [],
    updatedAt: null,
  };
}

function summarizeArtifact(artifact) {
  const coversOriginalGoal = resolveCoversOriginalGoal(artifact);
  return {
    artifactId: artifact.artifactId,
    artifactFamilyId: artifact.artifactFamilyId,
    projectId: artifact.projectId,
    goalId: artifact.goalId ?? null,
    artifactKind: artifact.artifactKind,
    coversOriginalGoal,
    displayVersion: artifact.displayVersion,
    title: artifact.title ?? null,
    description: artifact.description ?? null,
    targetStatement: artifact.targetStatement,
    parentArtifactIds: Array.isArray(artifact.parentArtifactIds) ? [...artifact.parentArtifactIds] : [],
    rootFactIds: [...artifact.rootFactIds],
    closureFactIds: [...artifact.proofManifest.closureFactIds],
    factCount: artifact.proofManifest.factCount,
    edgeCount: artifact.proofManifest.edgeCount,
    maxDepth: artifact.proofManifest.maxDepth,
    externalRefCount: Array.isArray(artifact.externalRefs) ? artifact.externalRefs.length : 0,
    contentHash: artifact.contentHash,
    // Keep the mathematical contentHash protocol unchanged. Bind the exact versioned
    // record (including attribution and raw Markdown) separately at the commit point.
    ...(artifact.proofManifest.proofIds ? { recordHash: sha256Hex(JSON.stringify(artifact)) } : {}),
    validationSnapshot: structuredClone(artifact.validationSnapshot),
    ...(isPlainObject(artifact.refinementMetadata?.decisionIdentity)
      ? { refinementDecisionIdentity: structuredClone(artifact.refinementMetadata.decisionIdentity) }
      : {}),
    createdAt: artifact.createdAt,
    createdBy: artifact.createdBy,
  };
}

export function createProofStore({
  rootDir, assertOpen,
}) {
  const projectLocks = new Map();

  function withProjectLock(projectId, fn) {
    const prev = projectLocks.get(projectId) || Promise.resolve();
    const run = prev.then(fn);
    const tail = run.then(() => {}, () => {});
    projectLocks.set(projectId, tail);
    tail.finally(() => {
      if (projectLocks.get(projectId) === tail) projectLocks.delete(projectId);
    });
    return run;
  }

  function projectDir(projectId) {
    return path.join(rootDir, 'proof-artifacts', projectId);
  }

  function indexPath(projectId) {
    return path.join(projectDir(projectId), 'index.json');
  }

  function artifactPath(projectId, artifactId) {
    return path.join(projectDir(projectId), 'artifacts', `${artifactId}.json`);
  }

  async function readIndex(projectId) {
    try {
      const idx = await safeReadJson(indexPath(projectId), rootDir);
      return loadProofArtifactIndex(idx, { projectId });
    } catch (err) {
      if (err?.code === 'ENOENT') return makeEmptyIndex(projectId);
      throw err;
    }
  }

  async function saveIndex(projectId, idx) {
    idx.updatedAt = new Date().toISOString();
    await atomicWriteJson(indexPath(projectId), rootDir, idx);
  }

  async function readArtifactRecord(projectId, artifactId, summary = null) {
    check(typeof artifactId === 'string' && ARTIFACT_ID_RE.test(artifactId),
      'PROOF_ARTIFACT_INVALID_INPUT', 'Invalid artifactId');
    try {
      const committed = summary ?? (await readIndex(projectId)).artifacts[artifactId];
      check(committed, 'PROOF_ARTIFACT_NOT_FOUND', `Artifact ${artifactId} not found`);
      const rec = await safeReadJson(artifactPath(projectId, artifactId), rootDir);
      if (rec?.proofManifest?.proofIds || committed.recordHash) {
        check(committed?.recordHash === sha256Hex(JSON.stringify(rec)) && committed.contentHash === rec.contentHash,
          'PROOF_ARTIFACT_INTEGRITY', 'Pinned proof artifact differs from its committed record');
      }
      return loadProofArtifact(rec, { projectId, artifactId });
    } catch (err) {
      if (err?.code === 'ENOENT') throw fail('PROOF_ARTIFACT_NOT_FOUND', `Proof artifact ${artifactId} not found`);
      throw err;
    }
  }

  // Only a committed index publishes a record. Extraction and restore advance the same pointers.
  function select(idx, family, artifactId, canonical, at) {
    family.currentArtifactId = artifactId;
    family.updatedAt = at;
    if (canonical) idx.canonicalArtifactId = artifactId;
  }

  async function publish(idx, artifact, { setCanonical, preserveFamilyCurrent, guard }) {
    const { projectId, artifactId, artifactFamilyId, artifactKind, displayVersion, createdBy, createdAt } = artifact;
    idx.artifacts[artifactId] = summarizeArtifact(artifact);
    const family = idx.families[artifactFamilyId] ??= {
      artifactFamilyId, artifactKind, title: artifact.title, targetStatement: artifact.targetStatement,
      currentArtifactId: null, artifactIds: [], createdAt,
    };
    family.artifactIds.push(artifactId);
    family.updatedAt = createdAt;
    if (setCanonical || (!preserveFamilyCurrent && artifactKind === 'independent_result')) {
      select(idx, family, artifactId, setCanonical, createdAt);
    }
    idx.history.push({
      event: preserveFamilyCurrent ? 'save_alternative' : (setCanonical ? 'extract_and_promote_canonical' : 'extract'),
      artifactId, artifactFamilyId, artifactKind, displayVersion, actor: createdBy, at: createdAt,
    });
    const artFile = artifactPath(projectId, artifactId);
    guard?.();
    await atomicWriteJson(artFile, rootDir, artifact);
    try {
      guard?.();
      await saveIndex(projectId, idx);
    } catch (error) {
      await fs.unlink(artFile).catch(() => {});
      throw error;
    }
  }

  async function restorePointers(idx, record, actor, canonical) {
    const { projectId, artifactId, artifactKind, artifactFamilyId, coversOriginalGoal } = record;
    const family = idx.families[artifactFamilyId];
    check(family, 'PROOF_ARTIFACT_FAMILY_NOT_FOUND', `Family ${artifactFamilyId} missing in index`);
    const previousCanonicalId = idx.canonicalArtifactId;
    const previousFamilyCurrentId = family.currentArtifactId ?? null;
    const at = new Date().toISOString();
    select(idx, family, artifactId, canonical, at);
    idx.history.push({
      event: canonical ? 'restore_canonical' : 'restore_family',
      artifactId, artifactFamilyId, artifactKind, coversOriginalGoal,
      previousArtifactId: canonical ? previousCanonicalId : previousFamilyCurrentId, actor, at,
    });
    await saveIndex(projectId, idx);
    return {
      restoredArtifactId: artifactId, artifactKind, coversOriginalGoal, artifactFamilyId,
      target: canonical ? 'canonical' : 'family',
      previousCanonicalId, canonicalArtifactId: idx.canonicalArtifactId,
      previousFamilyCurrentId, familyCurrentArtifactId: family.currentArtifactId,
    };
  }

  async function diagnose({ projectId: rawProjectId } = {}) {
    assertOpen();
    const projectId = contextId(rawProjectId);
    const idx = await readIndex(projectId);
    const indexedIds = new Set(Object.keys(idx.artifacts));
    const artifactsDir = path.join(projectDir(projectId), 'artifacts');
    const diskArtifactIds = [];
    const staleTempFiles = [];
    try {
      const entries = await fs.readdir(artifactsDir);
      for (const name of entries.sort()) {
        if (name.endsWith('.tmp')) {
          staleTempFiles.push(name);
          continue;
        }
        if (name.endsWith('.json')) {
          const id = name.slice(0, -5);
          if (ARTIFACT_ID_RE.test(id)) diskArtifactIds.push(id);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const diskSet = new Set(diskArtifactIds);
    const orphanedArtifactIds = diskArtifactIds.filter((id) => !indexedIds.has(id));
    const missingDiskArtifactIds = [...indexedIds].filter((id) => !diskSet.has(id));
    const canonicalMissing = Boolean(idx.canonicalArtifactId && (!indexedIds.has(idx.canonicalArtifactId) || !diskSet.has(idx.canonicalArtifactId)));
    return {
      projectId,
      indexedCount: indexedIds.size,
      diskRecordCount: diskArtifactIds.length,
      orphanedArtifactIds,
      missingDiskArtifactIds,
      staleTempFiles,
      canonicalArtifactId: idx.canonicalArtifactId,
      canonicalConsistent: !canonicalMissing,
      healthy: orphanedArtifactIds.length === 0 && missingDiskArtifactIds.length === 0 && staleTempFiles.length === 0 && !canonicalMissing,
    };
  }
  return { withProjectLock, readIndex, readArtifactRecord, publish, restorePointers, diagnose };
}
