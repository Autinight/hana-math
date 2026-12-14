import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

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
  try {
    const st = await fs.lstat(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

async function isRealFile(filePath) {
  try {
    const st = await fs.lstat(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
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

/**
 * Read a project's `fact_graph/seeds.json` if present and valid.
 * Returns `null` when absent; throws nothing on missing file.
 */
export async function readSeedsStore(dataDir, projectId) {
  const seedsPath = path.join(factGraphRoot(dataDir, projectId), 'seeds.json');
  try {
    const st = await fs.lstat(seedsPath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const raw = await fs.readFile(seedsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    return null;
  }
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

async function inspectSourceFactRecursive({
  dataDir,
  sourceProjectId,
  sourceFactId,
  expectedSha256,
  visited,
  depth,
  seedsCache,
  reasonsCache,
}) {
  if (depth > MAX_UPSTREAM_HOPS) {
    return { status: 'source_unavailable', reason: `Upstream provenance chain exceeded max depth (${MAX_UPSTREAM_HOPS})` };
  }
  const visitKey = `${sourceProjectId}:${sourceFactId}`;
  if (visited.has(visitKey)) {
    return { status: 'source_unavailable', reason: `Cyclic upstream seedProvenance detected at ${visitKey}` };
  }
  visited.add(visitKey);

  const fgRoot = factGraphRoot(dataDir, sourceProjectId);
  if (!(await isRealDirectory(fgRoot))) {
    return {
      status: 'source_unavailable',
      sourceProjectId,
      sourceFactId,
      reason: `Source project ${sourceProjectId} fact_graph is unavailable on disk`,
    };
  }
  const factsDir = path.join(fgRoot, 'facts');
  const prunedDir = path.join(fgRoot, '_pruned');
  const revokedDir = path.join(fgRoot, '_revoked');
  const factPath = path.join(factsDir, `${sourceFactId}.md`);
  const prunedPath = path.join(prunedDir, `${sourceFactId}.md`);
  const revokedPath = path.join(revokedDir, `${sourceFactId}.md`);

  const factExists = await isRealFile(factPath);
  const prunedExists = !factExists && await isRealFile(prunedPath);
  const livePath = factExists ? factPath : (prunedExists ? prunedPath : null);
  const revokedExists = await isRealFile(revokedPath);

  if (revokedExists && !livePath) {
    let reasons = reasonsCache.get(sourceProjectId);
    if (!reasons) {
      reasons = await readRevocationReasonsMap(dataDir, sourceProjectId);
      reasonsCache.set(sourceProjectId, reasons);
    }
    return {
      status: 'revoked',
      sourceProjectId,
      sourceFactId,
      reason: reasons[sourceFactId] || `Revoked in upstream source project ${sourceProjectId}`,
    };
  }

  if (!livePath) {
    if (!(await isRealDirectory(factsDir))) {
      return {
        status: 'source_unavailable',
        sourceProjectId,
        sourceFactId,
        reason: `Source project ${sourceProjectId} facts directory is unavailable on disk`,
      };
    }
    return {
      status: 'source_unavailable',
      sourceProjectId,
      sourceFactId,
      reason: `Source fact ${sourceFactId} is missing in upstream project ${sourceProjectId}`,
    };
  }

  if (typeof expectedSha256 === 'string' && SHA256_RE.test(expectedSha256)) {
    try {
      const rawBytes = await fs.readFile(livePath);
      const actualSha = sha256Hex(rawBytes);
      if (actualSha !== expectedSha256) {
        return {
          status: 'tampered',
          sourceProjectId,
          sourceFactId,
          reason: `Source fact ${sourceFactId} digest changed in upstream project ${sourceProjectId}`,
        };
      }
    } catch {
      return {
        status: 'source_unavailable',
        sourceProjectId,
        sourceFactId,
        reason: `Unable to read source fact ${sourceFactId} in upstream project ${sourceProjectId}`,
      };
    }
  }

  let upstreamSeeds = seedsCache.get(sourceProjectId);
  if (upstreamSeeds === undefined) {
    upstreamSeeds = await readSeedsStore(dataDir, sourceProjectId);
    seedsCache.set(sourceProjectId, upstreamSeeds);
  }
  if (upstreamSeeds && upstreamSeeds.version === 2) {
    if (isPlainObject(upstreamSeeds.invalidated) && Object.hasOwn(upstreamSeeds.invalidated, sourceFactId)) {
      const invRec = upstreamSeeds.invalidated[sourceFactId];
      const invReason = isPlainObject(invRec) && typeof invRec.reason === 'string' && invRec.reason.trim()
        ? invRec.reason.trim()
        : `Locally invalidated in upstream project ${sourceProjectId}`;
      return {
        status: 'invalidated',
        sourceProjectId,
        sourceFactId,
        reason: invReason,
      };
    }
    const upstreamSeedEntry = isPlainObject(upstreamSeeds.seeds) ? upstreamSeeds.seeds[sourceFactId] : null;
    const nextProv = isPlainObject(upstreamSeedEntry?.seedProvenance) ? upstreamSeedEntry.seedProvenance : null;
    if (nextProv && typeof nextProv.sourceProjectId === 'string' && typeof nextProv.sourceFactId === 'string') {
      return inspectSourceFactRecursive({
        dataDir,
        sourceProjectId: nextProv.sourceProjectId,
        sourceFactId: nextProv.sourceFactId,
        expectedSha256: nextProv.sourceContentSha256 ?? null,
        visited,
        depth: depth + 1,
        seedsCache,
        reasonsCache,
      });
    }
  }

  return { status: 'valid', sourceProjectId, sourceFactId, reason: null };
}

/**
 * Forward validity check: inspect `seedProvenance` for mounted closure seeds of `projectId`
 * (optionally narrowed to `targetFactIds`) against their upstream source projects' live `fact_graph/`.
 *
 * Read-only and side-effect free: never modifies either the derived project or any upstream source project.
 */
export async function evaluateUpstreamSeedProvenance(dataDir, projectId, targetFactIds = null) {
  const empty = {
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
  if (typeof dataDir !== 'string' || !dataDir || typeof projectId !== 'string' || !projectId) {
    return empty;
  }

  const seedsStore = await readSeedsStore(dataDir, projectId);
  if (!seedsStore || seedsStore.version !== 2 || !isPlainObject(seedsStore.seeds)) {
    return empty;
  }

  const filterSet = Array.isArray(targetFactIds) ? new Set(targetFactIds) : null;
  const seedEntries = Object.entries(seedsStore.seeds)
    .filter(([fid]) => FACT_ID_RE.test(fid) && (!filterSet || filterSet.has(fid)))
    .sort(([a], [b]) => a.localeCompare(b));

  if (seedEntries.length === 0) {
    return empty;
  }

  const result = {
    ...empty,
    checked: true,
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

  const seedsCache = new Map();
  const reasonsCache = new Map();

  for (const [fid, entry] of seedEntries) {
    const prov = isPlainObject(entry?.seedProvenance) ? entry.seedProvenance : null;
    if (!prov || typeof prov.sourceProjectId !== 'string' || !prov.sourceProjectId
      || typeof prov.sourceFactId !== 'string' || !FACT_ID_RE.test(prov.sourceFactId)) {
      continue;
    }
    result.checkedSeedFactIds.push(fid);
    result.provenanceByFactId[fid] = {
      sourceProjectId: prov.sourceProjectId,
      sourceArtifactId: prov.sourceArtifactId ?? null,
      sourceFactId: prov.sourceFactId,
      sourceContentSha256: prov.sourceContentSha256 ?? null,
    };

    const inspected = await inspectSourceFactRecursive({
      dataDir,
      sourceProjectId: prov.sourceProjectId,
      sourceFactId: prov.sourceFactId,
      expectedSha256: prov.sourceContentSha256 ?? null,
      visited: new Set([`${projectId}:${fid}`]),
      depth: 1,
      seedsCache,
      reasonsCache,
    });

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

  const seedsStore = await readSeedsStore(dataDir, projectId);
  const seedIdsAll = new Set(
    seedsStore && isPlainObject(seedsStore.seeds) ? Object.keys(seedsStore.seeds) : [],
  );

  const fgRoot = factGraphRoot(dataDir, projectId);
  const factsDir = path.join(fgRoot, 'facts');
  const revokedDir = path.join(fgRoot, '_revoked');
  const dependents = new Map();

  if (await isRealDirectory(factsDir)) {
    let entries = [];
    try {
      entries = await fs.readdir(factsDir);
    } catch {
      entries = [];
    }
    for (const name of entries) {
      if (!name.endsWith('.md')) continue;
      const fid = name.slice(0, -3);
      if (!FACT_ID_RE.test(fid)) continue;
      if (await isRealFile(path.join(revokedDir, name))) continue;
      const fullPath = path.join(factsDir, name);
      if (!(await isRealFile(fullPath))) continue;
      try {
        const text = await fs.readFile(fullPath, 'utf8');
        const preds = parseFactFrontmatterPredecessors(text);
        for (const pred of preds) {
          let list = dependents.get(pred);
          if (!list) {
            list = [];
            dependents.set(pred, list);
          }
          list.push(fid);
        }
      } catch {
        // Ignore unreadable single file
      }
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

/**
 * Combined local + upstream seed invalidation impact for `projectId`.
 * Used by `verifyCompletion` (completion blocking) and `seedStatus`.
 */
export async function evaluateSeedInvalidationImpact(dataDir, projectId) {
  const seedsStore = await readSeedsStore(dataDir, projectId);
  const localInvalidatedSeedFactIds = seedsStore && seedsStore.version === 2 && isPlainObject(seedsStore.invalidated)
    ? Object.keys(seedsStore.invalidated).filter((fid) => FACT_ID_RE.test(fid)).sort()
    : [];
  const upstream = await evaluateUpstreamSeedProvenance(dataDir, projectId);
  const combinedInvalidSeedSet = new Set([
    ...localInvalidatedSeedFactIds,
    ...upstream.upstreamRevokedFactIds,
    ...upstream.upstreamInvalidatedFactIds,
    ...upstream.upstreamTamperedFactIds,
  ]);
  const combinedInvalidSeedFactIds = [...combinedInvalidSeedSet].sort();
  const downstream = await computeLocalDownstreamAffected(dataDir, projectId, combinedInvalidSeedFactIds);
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
    const fh = await fs.open(alertPath, 'a', 0o600);
    try {
      await fh.writeFile(`${JSON.stringify(alert)}\n`, 'utf8');
      await fh.sync();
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
  if (await isRealFile(factPath)) return 'active';
  if (await isRealFile(revokedPath)) return 'revoked';
  return 'missing';
}

/**
 * Read all downstream seed invalidation review alerts recorded for `sourceProjectId`,
 * enriched with the live `sourceFactStatus` (`'active' | 'revoked' | 'missing' | 'source_unavailable'`).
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
  const raw = await fs.readFile(alertPath, 'utf8');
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
