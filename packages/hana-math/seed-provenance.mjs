import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertProofPin, selectedProofId } from './proof-artifact-pins.mjs';
import { ContextError, createContextStore, contextId } from './context-service.mjs';
import { normalizeProjectLineage } from './data-compat.mjs';

const PROJECT_ID_RE = /^project-[a-z0-9][a-z0-9-]{0,59}$/;
const ARTIFACT_ID_RE = /^pa-[a-z0-9][a-z0-9-]{0,63}$/;
const FACT_ID_RE = /^[0-9a-f]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const PRED_LINE_RE = /^predecessors:\s*\[(.*)\]\s*$/;
const MAX_UPSTREAM_HOPS = 16;
const ALERT_FILENAME = 'seed-review-alerts.jsonl';

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function factGraphRoot(dataDir, projectId) {
  return path.join(dataDir, 'context', 'projects', projectId, 'shared', 'fact_graph');
}

function projectResearchDir(dataDir, projectId) {
  return path.join(dataDir, 'research', 'projects', projectId);
}

async function isRealDirectory(dirPath) {
  return (await optionalFile(() => fs.lstat(dirPath)))?.isDirectory() === true;
}

async function isRealFile(filePath) {
  const stat = await optionalFile(() => fs.lstat(filePath));
  if (stat && !stat.isFile()) throw new ContextError('INVALID_FILE', 'Expected a regular file');
  return Boolean(stat);
}

/**
 * Parse `predecessors: [...]` from a fact markdown file's YAML frontmatter.
 * Mirrors `engine/src/hana_math_engine/core/factgraph.py:parse_frontmatter`.
 */
export function parseFactFrontmatterPredecessors(markdownText) {
  const preds = [];
  const lines = String(markdownText || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (i > 0 && trimmed === '---') break;
    const match = PRED_LINE_RE.exec(trimmed);
    if (match) {
      for (const item of match[1].split(',')) {
        const clean = item.trim();
        if (FACT_ID_RE.test(clean)) preds.push(clean);
      }
      break;
    }
  }
  return preds;
}

async function readRevocationReasonsMap(dataDir, projectId) {
  const logPath = path.join(factGraphRoot(dataDir, projectId), 'revocation_log.jsonl');
  const reasons = {};
  try {
    if (!(await isRealFile(logPath))) return reasons;
    const raw = await fs.readFile(logPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed);
        if (isPlainObject(entry) && typeof entry.fact_id === 'string' && FACT_ID_RE.test(entry.fact_id)) {
          if (typeof entry.reason === 'string' && entry.reason.trim()) {
            reasons[entry.fact_id] = entry.reason.trim();
          }
        }
      } catch {
        // Skip malformed historical line without failing validity check
      }
    }
  } catch {
    // Missing or unreadable revocation_log is non-fatal
  }
  return reasons;
}

// Only ENOENT means absent. Refused paths, corrupt records and I/O errors cannot establish validity.
async function optionalFile(read) {
  try { return await read(); }
  catch (err) {
    if (err?.code === 'ENOENT') return undefined;
    throw err;
  }
}

function requireEvidence(ok) {
  if (!ok) throw new Error('Seed provenance unavailable');
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function validateSeedStore(store, meta, projectId) {
  const lineage = meta === undefined ? null : normalizeProjectLineage(meta, { projectId });
  requireEvidence(lineage?.lifecycle !== 'staging');
  const derived = lineage?.derivedFrom;
  const expectsClosure = derived || lineage?.workspaceGeneration > 1;
  const childSeeds = meta?.subprojectMeta?.seedFactIds;
  if (lineage?.projectKind === 'subproject' || childSeeds !== undefined) {
    requireEvidence(Array.isArray(childSeeds) && childSeeds.every(id => matches(id, FACT_ID_RE)));
    requireEvidence(store?.version === 1 || (store === undefined && childSeeds.length === 0));
  }
  if (store === undefined) {
    requireEvidence(!expectsClosure);
    return;
  }
  requireEvidence(isPlainObject(store) && isPlainObject(store.seeds));
  const ids = Object.keys(store.seeds);
  requireEvidence(ids.every(id => FACT_ID_RE.test(id)));
  if (store.version === 1) {
    // Child seeds are flattened and carry no V2 provenance. Keep their IDs
    // so a targeted check cannot mistake a mounted Fact for a local one.
    requireEvidence(!expectsClosure && (store.parentProjectId === null || matches(store.parentProjectId, PROJECT_ID_RE))
      && (!meta?.parentProjectId || store.parentProjectId === meta.parentProjectId)
      && (!childSeeds || childSeeds.every(id => Object.hasOwn(store.seeds, id))));
    return;
  }
  const { source, rootFactIds, invalidated } = store;
  requireEvidence(store.version === 2 && store.mode === 'closure_dag' && isPlainObject(source)
    && typeof store.mountedAt === 'string' && store.mountedAt.length > 0 && ids.length <= 512
    && matches(source.sourceProjectId, PROJECT_ID_RE) && matches(source.sourceArtifactId, ARTIFACT_ID_RE)
    && matches(source.sourceContentHash, SHA256_RE) && isPlainObject(invalidated)
    && Object.keys(invalidated).every(id => Object.hasOwn(store.seeds, id))
    && Array.isArray(rootFactIds) && rootFactIds.length > 0 && rootFactIds.length <= 64
    && new Set(rootFactIds).size === rootFactIds.length
    && rootFactIds.every(id => matches(id, FACT_ID_RE) && Object.hasOwn(store.seeds, id)));
  if (derived) {
    requireEvidence(derived.sourceProjectId === source.sourceProjectId
      && derived.sourceArtifactId === source.sourceArtifactId && derived.sourceContentHash === source.sourceContentHash);
  }
  for (const [id, entry] of Object.entries(store.seeds)) {
    const prov = entry?.seedProvenance;
    requireEvidence(entry?.factId === id && entry.origin === 'seeded' && entry.readonly === true
      && typeof entry.sourceAuthor === 'string' && entry.sourceAuthor.length > 0 && typeof entry.statementPreview === 'string'
      && matches(entry.mountedSha256, SHA256_RE) && Array.isArray(entry.predecessors)
      && entry.predecessors.every(pred => matches(pred, FACT_ID_RE) && Object.hasOwn(store.seeds, pred))
      && isPlainObject(prov) && Object.keys(prov).length === 4 && prov.sourceProjectId === source.sourceProjectId
      && prov.sourceArtifactId === source.sourceArtifactId && prov.sourceFactId === id
      && matches(prov.sourceContentSha256, SHA256_RE));
  }
}

async function readSeedProject(files, id, strict) {
  if (!matches(id, PROJECT_ID_RE)) {
    requireEvidence(!strict);
    contextId(id);
  }
  const root = `context/projects/${id}/shared/fact_graph`;
  const meta = strict ? await files.readJson(`research/projects/${id}/project.json`) : undefined;
  const store = await optionalFile(() => files.readJson(`${root}/seeds.json`));
  validateSeedStore(store, meta, id);
  return { root, store };
}

function provenanceReader(dataDir, strict) {
  const files = createContextStore(dataDir);
  const cache = new Map();
  async function project(id) {
    if (!cache.has(id)) cache.set(id, await readSeedProject(files, id, strict));
    return cache.get(id);
  }

  async function inspect(projectId, fid) {
    const visited = new Set();
    let expected = null;
    for (let depth = 0; depth <= MAX_UPSTREAM_HOPS; depth += 1) {
      requireEvidence(!visited.has(projectId));
      visited.add(projectId);
      const source = await project(projectId);
      const { root, store } = source;
      const mounted = store?.seeds[fid];
      if (store && Object.hasOwn(store.seeds, fid)) {
        requireEvidence(store.version === 2);
        // Non-strict callers report local invalidation separately from upstream availability.
        if ((strict || depth > 0) && Object.hasOwn(store.invalidated, fid)) {
          const reason = store.invalidated[fid]?.reason;
          return { status: 'invalidated', reason: !strict && typeof reason === 'string' && reason.trim() || 'Seed invalidated' };
        }
      }
      if (await optionalFile(() => files.fileIdentity(`${root}/_revoked/${fid}.md`))) {
        if (strict) return { status: 'revoked', reason: 'Source fact revoked' };
        source.reasons ??= await readRevocationReasonsMap(dataDir, projectId);
        return { status: 'revoked', reason: source.reasons[fid] || `Revoked in upstream source project ${projectId}` };
      }
      const fact = await optionalFile(() => files.readWitness(`${root}/facts/${fid}.md`))
        ?? await optionalFile(() => files.readWitness(`${root}/_pruned/${fid}.md`));
      if (!fact && await optionalFile(() => files.fileIdentity(`${root}/_unproved/${fid}.md`))) {
        return { status: 'invalidated', reason: 'Source fact lost its proof' };
      }
      requireEvidence(fact);
      // Legacy mounts can be reserialized. Validate each mount independently of its source hash.
      if (mounted && sha256Hex(fact.bytes) !== mounted.mountedSha256) {
        return { status: 'tampered', reason: 'Mounted fact digest changed' };
      }
      const markdown = fact.bytes.toString('utf8');
      const proofId = mounted ? selectedProofId(markdown) : null;
      if (expected || proofId) {
        await assertProofPin(files, projectId, fid, fact.bytes, {
          ...(expected ?? { proofId, sha256: mounted.mountedSha256 }),
          historical: true, revokedCode: 'SOURCE_PROOF_REVOKED',
        });
      }
      if (!mounted) {
        // A missing seed record must not turn a foreign Fact into a local leaf.
        const owner = /^---\r?\nfact_id: [0-9a-f]{16}\r?\nproblem_id: ([^\r\n]+)/.exec(markdown);
        requireEvidence(!owner || owner[1] === projectId);
        return { status: 'valid' };
      }
      const prov = mounted.seedProvenance;
      projectId = prov.sourceProjectId;
      expected = { proofId, sha256: prov.sourceContentSha256 };
    }
    throw new Error('Upstream provenance depth exceeded');
  }
  return { project, inspect };
}

/**
 * Forward validity check: inspect `seedProvenance` for mounted closure seeds of `projectId`
 * (optionally narrowed to `targetFactIds`) against their upstream source projects' live `fact_graph/`.
 *
 * With requireProvenance, follow and verify every mounted source in the chain.
 * Otherwise retain legacy best-effort behavior. Never modify either project.
 */
export async function evaluateUpstreamSeedProvenance(dataDir, projectId, targetFactIds = null, policy = null) {
  const strict = policy?.requireProvenance === true;
  return evaluateSources(provenanceReader(dataDir, strict), projectId, targetFactIds, strict);
}

async function evaluateSources(reader, projectId, targetFactIds, strict) {
  const result = {
    checked: false,
    status: 'valid',
    sourceAvailable: true,
    checkedSeedFactIds: [],
    upstreamRevokedFactIds: [],
    upstreamRevocationReasons: {},
    upstreamInvalidatedFactIds: [],
    upstreamInvalidationReasons: {},
    upstreamTamperedFactIds: [],
    upstreamTamperedReasons: {},
    upstreamUnavailableFactIds: [],
    upstreamUnavailableReasons: {},
    provenanceByFactId: {},
  };
  const filterSet = Array.isArray(targetFactIds) ? new Set(targetFactIds) : null;
  let seedsStore;
  try {
    requireEvidence(targetFactIds === null || (filterSet && [...filterSet].every(id => matches(id, FACT_ID_RE))));
    seedsStore = (await reader.project(projectId)).store;
    if (!seedsStore || (!strict && seedsStore.version === 1)) return result;
  } catch {
    result.checked = true;
    result.status = 'source_unavailable';
    result.sourceAvailable = false;
    for (const id of filterSet ?? []) {
      if (!matches(id, FACT_ID_RE)) continue;
      result.upstreamUnavailableFactIds.push(id);
      result.upstreamUnavailableReasons[id] = 'Seed provenance unavailable';
    }
    return result;
  }

  const seedEntries = Object.entries(seedsStore.seeds)
    .filter(([fid]) => FACT_ID_RE.test(fid) && (!filterSet || filterSet.has(fid)))
    .sort(([a], [b]) => a.localeCompare(b));

  if (seedEntries.length === 0) return result;
  result.checked = true;

  for (const [fid, entry] of seedEntries) {
    let inspected;
    try { inspected = await reader.inspect(projectId, fid); }
    catch (error) {
      if (error.code === 'PROOF_FACT_TAMPERED') inspected = { status: 'tampered', reason: 'Source fact digest changed' };
      else if (error.code === 'SOURCE_PROOF_REVOKED') inspected = { status: 'invalidated', reason: 'Mounted proof revoked' };
      else inspected = { status: 'source_unavailable', reason: 'Seed provenance unavailable' };
    }
    result.checkedSeedFactIds.push(fid);
    if (!strict || inspected.status === 'valid') result.provenanceByFactId[fid] = entry.seedProvenance;

    if (inspected.status === 'revoked') {
      result.upstreamRevokedFactIds.push(fid);
      result.upstreamRevocationReasons[fid] = inspected.reason;
    } else if (inspected.status === 'invalidated') {
      result.upstreamInvalidatedFactIds.push(fid);
      result.upstreamInvalidationReasons[fid] = inspected.reason;
    } else if (inspected.status === 'tampered') {
      result.upstreamTamperedFactIds.push(fid);
      result.upstreamTamperedReasons[fid] = inspected.reason;
    } else if (inspected.status === 'source_unavailable') {
      result.upstreamUnavailableFactIds.push(fid);
      result.upstreamUnavailableReasons[fid] = inspected.reason;
    }
  }

  result.sourceAvailable = result.upstreamUnavailableFactIds.length === 0;

  if (result.upstreamRevokedFactIds.length > 0
    || result.upstreamInvalidatedFactIds.length > 0
    || result.upstreamTamperedFactIds.length > 0) {
    result.status = 'invalid';
  } else if (result.upstreamUnavailableFactIds.length > 0) {
    result.status = 'source_unavailable';
  } else {
    result.status = 'valid';
  }

  return result;
}

/**
 * Compute transitive downstream facts in `projectId`'s live `fact_graph/facts/` starting from `startFactIds`.
 * Mirrors Python Core `_compute_downstream_affected`.
 */
export async function computeLocalDownstreamAffected(dataDir, projectId, startFactIds) {
  const { store } = await readSeedProject(createContextStore(dataDir), projectId, false);
  return downstreamAffected(dataDir, projectId, startFactIds, store);
}

async function downstreamAffected(dataDir, projectId, startFactIds, seedsStore) {
  const starts = new Set(
    (Array.isArray(startFactIds) ? startFactIds : []).filter((id) => typeof id === 'string' && FACT_ID_RE.test(id)),
  );
  if (starts.size === 0) {
    return {
      affectedSeedFactIds: [],
      affectedLocalFactIds: [],
      affectedFactIds: [],
    };
  }

  const seedIdsAll = new Set(Object.keys(seedsStore?.seeds ?? {}));
  const files = createContextStore(dataDir);
  const root = `context/projects/${projectId}/shared/fact_graph`;
  const dependents = new Map();
  const entries = await optionalFile(() => files.list(`${root}/facts`));
  for (const name of entries ?? []) {
    if (!name.endsWith('.md')) continue;
    const fid = name.slice(0, -3);
    if (!FACT_ID_RE.test(fid)) continue;
    if (await optionalFile(() => files.fileIdentity(`${root}/_revoked/${name}`))) continue;
    const text = await files.read(`${root}/facts/${name}`);
    for (const pred of parseFactFrontmatterPredecessors(text)) {
      if (!dependents.has(pred)) dependents.set(pred, []);
      dependents.get(pred).push(fid);
    }
  }

  const visited = new Set(starts);
  const stack = [...starts];
  while (stack.length > 0) {
    const cur = stack.pop();
    const nextList = dependents.get(cur);
    if (!nextList) continue;
    for (const nxt of nextList) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        stack.push(nxt);
      }
    }
  }

  const affectedSeedFactIds = [];
  const affectedLocalFactIds = [];
  for (const fid of visited) {
    if (starts.has(fid)) continue;
    if (seedIdsAll.has(fid)) affectedSeedFactIds.push(fid);
    else affectedLocalFactIds.push(fid);
  }
  affectedSeedFactIds.sort();
  affectedLocalFactIds.sort();

  return {
    affectedSeedFactIds,
    affectedLocalFactIds,
    affectedFactIds: [...visited].sort(),
  };
}

// Reuse the same mounted records for local invalidation, upstream checks and the downstream walk.
export async function evaluateSeedSources(dataDir, projectId, targetFactIds = null) {
  const reader = provenanceReader(dataDir, false);
  const { store } = await reader.project(projectId);
  const localInvalidatedSeedFactIds = store?.version === 2 ? Object.keys(store.invalidated).sort() : [];
  const upstream = await evaluateSources(reader, projectId, targetFactIds, false);
  return { store, localInvalidatedSeedFactIds, upstream };
}

export async function evaluateSeedInvalidationImpact(dataDir, projectId) {
  const { store, localInvalidatedSeedFactIds, upstream } = await evaluateSeedSources(dataDir, projectId);
  const combinedInvalidSeedSet = new Set([
    ...localInvalidatedSeedFactIds,
    ...upstream.upstreamRevokedFactIds,
    ...upstream.upstreamInvalidatedFactIds,
    ...upstream.upstreamTamperedFactIds,
  ]);
  const combinedInvalidSeedFactIds = [...combinedInvalidSeedSet].sort();
  const downstream = await downstreamAffected(dataDir, projectId, combinedInvalidSeedFactIds, store);
  return {
    localInvalidatedSeedFactIds,
    upstream,
    combinedInvalidSeedFactIds,
    affectedSeedFactIds: downstream.affectedSeedFactIds,
    affectedLocalFactIds: downstream.affectedLocalFactIds,
    affectedFactIds: downstream.affectedFactIds,
  };
}

const alertWriteLocks = new Map();
function withAlertWriteLock(sourceProjectId, fn) {
  const prev = alertWriteLocks.get(sourceProjectId) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.then(() => {}, () => {});
  alertWriteLocks.set(sourceProjectId, tail);
  tail.finally(() => {
    if (alertWriteLocks.get(sourceProjectId) === tail) alertWriteLocks.delete(sourceProjectId);
  });
  return run;
}

/**
 * Append a read-only downstream seed invalidation review alert to `research/projects/<sourceProjectId>/seed-review-alerts.jsonl`.
 *
 * CRITICAL INVARIANT (Phase 3B): NEVER writes to or mutates `context/projects/<sourceProjectId>/shared/fact_graph/`.
 */
export async function appendSeedReviewAlert(dataDir, sourceProjectId, payload) {
  if (typeof dataDir !== 'string' || !dataDir || typeof sourceProjectId !== 'string' || !sourceProjectId) {
    return { delivered: false, reason: 'INVALID_SOURCE_PROJECT' };
  }
  const srcDir = projectResearchDir(dataDir, sourceProjectId);
  if (!(await isRealDirectory(srcDir))) {
    return { delivered: false, sourceProjectId, reason: 'SOURCE_PROJECT_NOT_FOUND' };
  }

  const alert = {
    schemaVersion: 1,
    alertId: `sra-${randomBytes(6).toString('hex')}`,
    kind: 'downstream_seed_invalidated',
    createdAt: new Date().toISOString(),
    sourceProjectId,
    sourceArtifactId: payload?.sourceArtifactId ?? null,
    sourceFactId: payload?.sourceFactId ?? null,
    sourceContentSha256: payload?.sourceContentSha256 ?? null,
    reporterProjectId: payload?.reporterProjectId ?? null,
    reporterProjectTitle: payload?.reporterProjectTitle ?? null,
    reporterActor: payload?.reporterActor ?? null,
    reason: typeof payload?.reason === 'string' ? payload.reason : '',
    evidenceSummary: typeof payload?.evidenceSummary === 'string' && payload.evidenceSummary ? payload.evidenceSummary : null,
    reporterAffectedSeedFactIds: Array.isArray(payload?.reporterAffectedSeedFactIds) ? [...payload.reporterAffectedSeedFactIds] : [],
    reporterAffectedLocalFactIds: Array.isArray(payload?.reporterAffectedLocalFactIds) ? [...payload.reporterAffectedLocalFactIds] : [],
  };

  const alertPath = path.join(srcDir, ALERT_FILENAME);
  return withAlertWriteLock(sourceProjectId, async () => {
    try {
      const st = await fs.lstat(alertPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { delivered: false, sourceProjectId, reason: 'ALERT_PATH_UNSAFE' };
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const { O_WRONLY, O_CREAT, O_APPEND, O_NOFOLLOW } = fs.constants;
    const fh = await fs.open(alertPath, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600);
    try {
      await fh.writeFile(`${JSON.stringify(alert)}\n`, 'utf8');
      if (!process.permission) await fh.sync();
    } finally {
      await fh.close();
    }
    return { delivered: true, alert };
  });
}

async function resolveLiveSourceFactStatus(dataDir, sourceProjectId, sourceFactId) {
  if (typeof sourceFactId !== 'string' || !FACT_ID_RE.test(sourceFactId)) return 'unknown';
  const fgRoot = factGraphRoot(dataDir, sourceProjectId);
  if (!(await isRealDirectory(fgRoot))) return 'source_unavailable';
  const factPath = path.join(fgRoot, 'facts', `${sourceFactId}.md`);
  const revokedPath = path.join(fgRoot, '_revoked', `${sourceFactId}.md`);
  const prunedPath = path.join(fgRoot, '_pruned', `${sourceFactId}.md`);
  if (await isRealFile(revokedPath)) return 'revoked';
  if (await isRealFile(factPath)) return 'active';
  if (await isRealFile(prunedPath)) return 'pruned';
  return 'missing';
}

/**
 * Read all downstream seed invalidation review alerts recorded for `sourceProjectId`,
 * enriched with the live `sourceFactStatus`. Revocation takes precedence over active and pruned copies.
 * Purely read-only.
 */
export async function readSeedReviewAlerts(dataDir, sourceProjectId) {
  if (typeof dataDir !== 'string' || !dataDir || typeof sourceProjectId !== 'string' || !sourceProjectId) {
    return { projectId: sourceProjectId || null, count: 0, pendingCount: 0, alerts: [] };
  }
  const alertPath = path.join(projectResearchDir(dataDir, sourceProjectId), ALERT_FILENAME);
  if (!(await isRealFile(alertPath))) {
    return { projectId: sourceProjectId, count: 0, pendingCount: 0, alerts: [] };
  }
  const raw = await fs.readFile(alertPath, { encoding: 'utf8', flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
  const parsedAlerts = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (isPlainObject(entry) && typeof entry.alertId === 'string') {
        parsedAlerts.push(entry);
      }
    } catch {
      // Skip malformed line without hiding valid alerts
    }
  }

  if (!parsedAlerts.length && raw.trim()) throw new ContextError('INVALID_FILE', 'No readable seed review alerts');

  const statusCache = new Map();
  const enriched = [];
  let pendingCount = 0;
  for (const item of parsedAlerts) {
    const fid = item.sourceFactId;
    let liveStatus = statusCache.get(fid);
    if (!liveStatus) {
      liveStatus = await resolveLiveSourceFactStatus(dataDir, sourceProjectId, fid);
      statusCache.set(fid, liveStatus);
    }
    const reviewStatus = liveStatus === 'revoked' ? 'resolved_revoked' : 'pending_review';
    if (reviewStatus === 'pending_review') pendingCount += 1;
    enriched.push({
      ...item,
      sourceFactStatus: liveStatus,
      reviewStatus,
    });
  }

  return {
    projectId: sourceProjectId,
    count: enriched.length,
    pendingCount,
    alerts: enriched,
  };
}
