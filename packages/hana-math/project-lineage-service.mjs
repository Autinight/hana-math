// Single-file authoritative project lineage commit point & crash reconciliation (Phase 2A).
//
// Invariants:
// - `research/lineages/<goalLineageId>.json` (temp file + atomic rename, fsync outside Node's permission model)
//   is the Single Source of Truth for which workspaceGeneration is active within a goalLineageId.
// - At EVERY instant—including across mid-flight SIGKILL crashes before/after commit or between
//   materializing new/old project.json files—at most ONE generation is active per goalLineageId.
// - Staging projects are never active until committed by the single atomic lineage rename.
// - Concurrent succession/rollback operations on the same goalLineageId are serialized and
//   conflict-checked (stale previousProjectId -> PROJECT_LINEAGE_CONFLICT).
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';

const PROJECT_ID_RE = /^project-[a-z0-9][a-z0-9-]{0,59}$/;
const LINEAGE_ID_RE = /^(?:lin|project)-[a-z0-9][a-z0-9-]{0,63}$/;
const ARTIFACT_ID_RE = /^pa-[a-z0-9][a-z0-9-]{0,63}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const VALID_GEN_STATUSES = new Set(['active', 'superseded', 'rolled_back']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

async function atomicWriteJsonDurable(filePath, obj) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  const payload = `${JSON.stringify(obj, null, 2)}\n`;
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(payload, 'utf8');
      if (!process.permission) await handle.sync();
    } finally { await handle.close(); }
    await fs.rename(tmp, filePath);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
  if (process.permission) return;
  // Best-effort parent directory fsync for rename durability on POSIX filesystems.
  let dirHandle = null;
  try {
    dirHandle = await fs.open(dir, 'r');
    await dirHandle.sync();
  } catch {
    // Ignore on filesystems that do not support directory fsync.
  } finally {
    if (dirHandle) await dirHandle.close();
  }
}

export function validateLineageRecord(raw, expectedLineageId = null) {
  check(isPlainObject(raw), 'LINEAGE_RECORD_INVALID', 'Lineage record must be a plain object');
  check(raw.schemaVersion === 1, 'LINEAGE_RECORD_INVALID', `Unsupported lineage schemaVersion: ${String(raw.schemaVersion)}`);
  check(typeof raw.goalLineageId === 'string' && LINEAGE_ID_RE.test(raw.goalLineageId),
    'LINEAGE_RECORD_INVALID', 'Invalid goalLineageId');
  if (expectedLineageId !== null) {
    check(raw.goalLineageId === expectedLineageId, 'LINEAGE_RECORD_INVALID', 'goalLineageId mismatch');
  }
  check(typeof raw.activeProjectId === 'string' && PROJECT_ID_RE.test(raw.activeProjectId),
    'LINEAGE_RECORD_INVALID', 'Invalid activeProjectId');
  check(typeof raw.activeWorkspaceGeneration === 'number' && Number.isSafeInteger(raw.activeWorkspaceGeneration)
    && raw.activeWorkspaceGeneration >= 1,
  'LINEAGE_RECORD_INVALID', 'Invalid activeWorkspaceGeneration');
  check(Array.isArray(raw.generations) && raw.generations.length >= 1,
    'LINEAGE_RECORD_INVALID', 'Lineage generations must be a non-empty array');

  const seenProjectIds = new Set();
  const seenGens = new Set();
  let activeCount = 0;
  let activeEntry = null;
  const generations = [];
  for (const g of raw.generations) {
    check(isPlainObject(g), 'LINEAGE_RECORD_INVALID', 'Corrupt generation entry');
    check(typeof g.projectId === 'string' && PROJECT_ID_RE.test(g.projectId),
      'LINEAGE_RECORD_INVALID', 'Invalid generation projectId');
    check(!seenProjectIds.has(g.projectId), 'LINEAGE_RECORD_INVALID', `Duplicate projectId in lineage: ${g.projectId}`);
    seenProjectIds.add(g.projectId);
    check(typeof g.workspaceGeneration === 'number' && Number.isSafeInteger(g.workspaceGeneration) && g.workspaceGeneration >= 1,
      'LINEAGE_RECORD_INVALID', 'Invalid generation workspaceGeneration');
    check(!seenGens.has(g.workspaceGeneration), 'LINEAGE_RECORD_INVALID',
      `Duplicate workspaceGeneration in lineage: ${g.workspaceGeneration}`);
    seenGens.add(g.workspaceGeneration);
    check(typeof g.status === 'string' && VALID_GEN_STATUSES.has(g.status),
      'LINEAGE_RECORD_INVALID', `Invalid generation status: ${String(g.status)}`);
    if (g.supersedesProjectId !== null && g.supersedesProjectId !== undefined) {
      check(typeof g.supersedesProjectId === 'string' && PROJECT_ID_RE.test(g.supersedesProjectId)
        && g.supersedesProjectId !== g.projectId, 'LINEAGE_RECORD_INVALID', 'Invalid generation supersedesProjectId');
    }
    if (g.supersededByProjectId !== null && g.supersededByProjectId !== undefined) {
      check(typeof g.supersededByProjectId === 'string' && PROJECT_ID_RE.test(g.supersededByProjectId)
        && g.supersededByProjectId !== g.projectId, 'LINEAGE_RECORD_INVALID', 'Invalid generation supersededByProjectId');
    }
    if (g.status === 'active') {
      activeCount += 1;
      activeEntry = g;
      check(g.supersededByProjectId === null || g.supersededByProjectId === undefined,
        'LINEAGE_RECORD_INVALID', 'Active generation cannot have supersededByProjectId');
    }
    if (g.status === 'superseded') {
      check(typeof g.supersededByProjectId === 'string' && PROJECT_ID_RE.test(g.supersededByProjectId),
        'LINEAGE_RECORD_INVALID', 'Superseded generation must have supersededByProjectId');
    }
    generations.push(structuredClone(g));
  }
  check(activeCount === 1 && activeEntry && activeEntry.projectId === raw.activeProjectId
    && activeEntry.workspaceGeneration === raw.activeWorkspaceGeneration,
  'LINEAGE_RECORD_INVALID', 'Lineage must have exactly one active generation matching activeProjectId');

  const rawStaging = raw.staging === undefined ? [] : raw.staging;
  check(Array.isArray(rawStaging), 'LINEAGE_RECORD_INVALID', 'Lineage staging must be an array');
  const staging = [];
  const seenStaging = new Set();
  for (const s of rawStaging) {
    check(isPlainObject(s) && typeof s.projectId === 'string' && PROJECT_ID_RE.test(s.projectId),
      'LINEAGE_RECORD_INVALID', 'Corrupt staging entry');
    check(s.projectId !== raw.activeProjectId && !seenStaging.has(s.projectId),
      'LINEAGE_RECORD_INVALID', 'Invalid staging projectId');
    seenStaging.add(s.projectId);
    staging.push(structuredClone(s));
  }

  return {
    schemaVersion: 1,
    goalLineageId: raw.goalLineageId,
    activeProjectId: raw.activeProjectId,
    activeWorkspaceGeneration: raw.activeWorkspaceGeneration,
    generations,
    staging,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
  };
}

export function createProjectLineageService({ dataDir } = {}) {
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir),
    'LINEAGE_INVALID_CONFIG', 'Absolute dataDir is required for ProjectLineageService');
  const lineagesDir = path.join(dataDir, 'research', 'lineages');
  const locks = new Map();

  function withLineageLock(goalLineageId, fn) {
    const prev = locks.get(goalLineageId) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    locks.set(goalLineageId, tail);
    tail.finally(() => {
      if (locks.get(goalLineageId) === tail) locks.delete(goalLineageId);
    });
    return run;
  }

  function filePathFor(goalLineageId) {
    check(typeof goalLineageId === 'string' && LINEAGE_ID_RE.test(goalLineageId),
      'LINEAGE_INVALID_ID', 'Invalid goalLineageId');
    return path.join(lineagesDir, `${goalLineageId}.json`);
  }

  async function read(goalLineageId) {
    const fp = filePathFor(goalLineageId);
    let raw;
    try {
      raw = await fs.readFile(fp, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw fail('LINEAGE_RECORD_INVALID', `Corrupt JSON in lineage ${goalLineageId}`);
    }
    return validateLineageRecord(parsed, goalLineageId);
  }

  async function listAll() {
    let entries;
    try {
      entries = await fs.readdir(lineagesDir);
    } catch (err) {
      if (err?.code === 'ENOENT') return [];
      throw err;
    }
    const out = [];
    for (const name of entries.sort()) {
      if (!name.endsWith('.json') || name.endsWith('.tmp') || name.startsWith('.')) continue;
      const goalLineageId = name.slice(0, -'.json'.length);
      if (!LINEAGE_ID_RE.test(goalLineageId)) continue;
      const rec = await read(goalLineageId);
      if (rec) out.push(rec);
    }
    return out;
  }

  async function writeRecord(record) {
    const validated = validateLineageRecord(record, record.goalLineageId);
    await atomicWriteJsonDurable(filePathFor(validated.goalLineageId), validated);
    return validated;
  }

  function computeNextGeneration(record, fallbackCurrentGen) {
    if (!record || !Array.isArray(record.generations) || record.generations.length === 0) {
      return fallbackCurrentGen + 1;
    }
    const maxGen = record.generations.reduce((m, g) => Math.max(m, g.workspaceGeneration), fallbackCurrentGen);
    return maxGen + 1;
  }

  /**
   * Register an uncommitted staging generation WITHOUT changing activeProjectId.
   * Ensures the lineage file exists (bootstrapping Gen 1 from the current active project if needed).
   */
  async function beginStaging({
    goalLineageId,
    currentActiveProjectId,
    currentWorkspaceGeneration,
    stagedProjectId,
    nextWorkspaceGeneration = null,
    sourceArtifactId,
    sourceContentHash,
  }) {
    check(typeof currentActiveProjectId === 'string' && PROJECT_ID_RE.test(currentActiveProjectId),
      'LINEAGE_INVALID_INPUT', 'Invalid currentActiveProjectId');
    check(typeof stagedProjectId === 'string' && PROJECT_ID_RE.test(stagedProjectId)
      && stagedProjectId !== currentActiveProjectId, 'LINEAGE_INVALID_INPUT', 'Invalid stagedProjectId');
    check(Number.isSafeInteger(currentWorkspaceGeneration) && currentWorkspaceGeneration >= 1,
      'LINEAGE_INVALID_INPUT', 'Invalid currentWorkspaceGeneration');
    check(typeof sourceArtifactId === 'string' && ARTIFACT_ID_RE.test(sourceArtifactId),
      'LINEAGE_INVALID_INPUT', 'Invalid sourceArtifactId');
    check(typeof sourceContentHash === 'string' && SHA256_RE.test(sourceContentHash),
      'LINEAGE_INVALID_INPUT', 'Invalid sourceContentHash');

    return withLineageLock(goalLineageId, async () => {
      const now = new Date().toISOString();
      let record = await read(goalLineageId);
      if (record) {
        check(record.activeProjectId === currentActiveProjectId
          && record.activeWorkspaceGeneration === currentWorkspaceGeneration,
        'PROJECT_LINEAGE_CONFLICT',
        `Lineage ${goalLineageId} active generation is ${record.activeProjectId} (Gen ${record.activeWorkspaceGeneration}), not ${currentActiveProjectId}`);
        check(!record.generations.some((g) => g.projectId === stagedProjectId),
          'PROJECT_LINEAGE_CONFLICT', `Project ${stagedProjectId} already exists in lineage ${goalLineageId}`);
      } else {
        record = {
          schemaVersion: 1,
          goalLineageId,
          activeProjectId: currentActiveProjectId,
          activeWorkspaceGeneration: currentWorkspaceGeneration,
          generations: [
            {
              projectId: currentActiveProjectId,
              workspaceGeneration: currentWorkspaceGeneration,
              status: 'active',
              supersedesProjectId: null,
              supersededByProjectId: null,
              sourceArtifactId: null,
              sourceContentHash: null,
              committedAt: now,
            },
          ],
          staging: [],
          updatedAt: now,
        };
      }

      const expectedNextGen = computeNextGeneration(record, currentWorkspaceGeneration);
      const resolvedNextGen = nextWorkspaceGeneration === null ? expectedNextGen : nextWorkspaceGeneration;
      check(Number.isSafeInteger(resolvedNextGen) && resolvedNextGen === expectedNextGen,
        'PROJECT_LINEAGE_CONFLICT',
        `Expected next workspaceGeneration ${expectedNextGen}, got ${String(resolvedNextGen)}`);

      const filteredStaging = record.staging.filter((s) => s.projectId !== stagedProjectId);
      filteredStaging.push({
        projectId: stagedProjectId,
        workspaceGeneration: resolvedNextGen,
        supersedesProjectId: currentActiveProjectId,
        sourceArtifactId,
        sourceContentHash,
        startedAt: now,
      });

      const saved = await writeRecord({
        ...record,
        staging: filteredStaging,
        updatedAt: now,
      });
      return { ...saved, allocatedWorkspaceGeneration: resolvedNextGen };
    });
  }

  /**
   * SINGLE ATOMIC COMMIT POINT for same-Goal succession.
   * Transitions activeProjectId from previousProjectId -> newProjectId in one atomic rename.
   */
  async function commitSuccession({
    goalLineageId,
    previousProjectId,
    newProjectId,
    newWorkspaceGeneration,
    sourceArtifactId,
    sourceContentHash,
  }) {
    check(typeof previousProjectId === 'string' && PROJECT_ID_RE.test(previousProjectId),
      'LINEAGE_INVALID_INPUT', 'Invalid previousProjectId');
    check(typeof newProjectId === 'string' && PROJECT_ID_RE.test(newProjectId) && newProjectId !== previousProjectId,
      'LINEAGE_INVALID_INPUT', 'Invalid newProjectId');
    check(typeof sourceArtifactId === 'string' && ARTIFACT_ID_RE.test(sourceArtifactId),
      'LINEAGE_INVALID_INPUT', 'Invalid sourceArtifactId');
    check(typeof sourceContentHash === 'string' && SHA256_RE.test(sourceContentHash),
      'LINEAGE_INVALID_INPUT', 'Invalid sourceContentHash');

    return withLineageLock(goalLineageId, async () => {
      const record = await read(goalLineageId);
      check(record !== null, 'PROJECT_LINEAGE_CONFLICT', `Lineage ${goalLineageId} has no staged record`);
      check(record.activeProjectId === previousProjectId,
        'PROJECT_LINEAGE_CONFLICT',
        `Lineage ${goalLineageId} activeProjectId moved to ${record.activeProjectId}; cannot supersede ${previousProjectId}`);
      const expectedNextGen = computeNextGeneration(record, record.activeWorkspaceGeneration);
      check(newWorkspaceGeneration === expectedNextGen,
        'PROJECT_LINEAGE_CONFLICT',
        `Expected next workspaceGeneration ${expectedNextGen}, got ${String(newWorkspaceGeneration)}`);
      check(!record.generations.some((g) => g.projectId === newProjectId),
        'PROJECT_LINEAGE_CONFLICT', `Project ${newProjectId} already committed in lineage ${goalLineageId}`);

      const now = new Date().toISOString();
      const nextGenerations = record.generations.map((g) => {
        if (g.projectId === previousProjectId) {
          return {
            ...g,
            status: 'superseded',
            supersededByProjectId: newProjectId,
            supersededAt: now,
          };
        }
        return g;
      });
      nextGenerations.push({
        projectId: newProjectId,
        workspaceGeneration: newWorkspaceGeneration,
        status: 'active',
        supersedesProjectId: previousProjectId,
        supersededByProjectId: null,
        sourceArtifactId,
        sourceContentHash,
        committedAt: now,
      });

      return writeRecord({
        schemaVersion: 1,
        goalLineageId,
        activeProjectId: newProjectId,
        activeWorkspaceGeneration: newWorkspaceGeneration,
        generations: nextGenerations,
        staging: record.staging.filter((s) => s.projectId !== newProjectId),
        updatedAt: now,
      });
    });
  }

  async function abortStaging({ goalLineageId, stagedProjectId }) {
    return withLineageLock(goalLineageId, async () => {
      const record = await read(goalLineageId);
      if (!record) return null;
      const nextStaging = record.staging.filter((s) => s.projectId !== stagedProjectId);
      if (nextStaging.length === record.staging.length) return record;
      // If this lineage file was only bootstrapped for an aborted first succession (single Gen 1, no history),
      // remove it cleanly so failed staging leaves zero lineage residue on disk.
      const isBootstrapOnly = nextStaging.length === 0
        && record.generations.length === 1
        && record.generations[0].workspaceGeneration === 1
        && record.generations[0].status === 'active'
        && (record.generations[0].supersedesProjectId ?? null) === null
        && (record.generations[0].supersededByProjectId ?? null) === null
        && (record.generations[0].sourceArtifactId ?? null) === null;
      if (isBootstrapOnly) {
        await fs.unlink(filePathFor(goalLineageId)).catch((err) => {
          if (err?.code !== 'ENOENT') throw err;
        });
        return null;
      }
      return writeRecord({
        ...record,
        staging: nextStaging,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  /**
   * SINGLE ATOMIC COMMIT POINT for rolling back an empty newly-succeeded generation
   * back to its immediately superseded predecessor (preserving single-active invariant).
   */
  async function commitRollback({ goalLineageId, activeProjectId, restoreProjectId, reason = null }) {
    check(typeof activeProjectId === 'string' && PROJECT_ID_RE.test(activeProjectId),
      'LINEAGE_INVALID_INPUT', 'Invalid activeProjectId');
    check(typeof restoreProjectId === 'string' && PROJECT_ID_RE.test(restoreProjectId)
      && restoreProjectId !== activeProjectId, 'LINEAGE_INVALID_INPUT', 'Invalid restoreProjectId');

    return withLineageLock(goalLineageId, async () => {
      const record = await read(goalLineageId);
      check(record !== null, 'PROJECT_LINEAGE_NOT_FOUND', `Lineage ${goalLineageId} not found`);
      check(record.activeProjectId === activeProjectId,
        'PROJECT_LINEAGE_CONFLICT',
        `Lineage ${goalLineageId} activeProjectId is ${record.activeProjectId}, not ${activeProjectId}`);

      const activeGen = record.generations.find((g) => g.projectId === activeProjectId);
      const restoreGen = record.generations.find((g) => g.projectId === restoreProjectId);
      check(activeGen && activeGen.status === 'active' && activeGen.supersedesProjectId === restoreProjectId,
        'PROJECT_ROLLBACK_INVALID', `${activeProjectId} does not directly supersede ${restoreProjectId}`);
      check(restoreGen && restoreGen.status === 'superseded' && restoreGen.supersededByProjectId === activeProjectId,
        'PROJECT_ROLLBACK_INVALID', `${restoreProjectId} is not currently superseded by ${activeProjectId}`);

      const now = new Date().toISOString();
      const nextGenerations = record.generations.map((g) => {
        if (g.projectId === activeProjectId) {
          return {
            ...g,
            status: 'rolled_back',
            rolledBackAt: now,
            ...(typeof reason === 'string' && reason.trim() ? { rollbackReason: reason.trim() } : {}),
          };
        }
        if (g.projectId === restoreProjectId) {
          const restored = {
            ...g,
            status: 'active',
            supersededByProjectId: null,
            restoredAt: now,
          };
          delete restored.supersededAt;
          return restored;
        }
        return g;
      });

      return writeRecord({
        schemaVersion: 1,
        goalLineageId,
        activeProjectId: restoreProjectId,
        activeWorkspaceGeneration: restoreGen.workspaceGeneration,
        generations: nextGenerations,
        staging: record.staging.filter((s) => s.projectId !== activeProjectId && s.projectId !== restoreProjectId),
        updatedAt: now,
      });
    });
  }

  /**
   * Startup / post-crash reconciliation against all authoritative lineage files.
   * Ensures every lineage has strictly 1 active generation materialized on disk,
   * superseded generations are converged to lifecycle='superseded', and uncommitted
   * staging projects are cleaned/archived so dual-active states can NEVER occur.
   */
  async function reconcile({
    listLoadedProjects,
    materializeProject,
    cleanupStagingProject,
  }) {
    const records = await listAll();
    const reconciledProjects = [];
    const cleanedStagingProjects = [];
    const committedByProjectId = new Map();

    for (const record of records) {
      const goalLineageId = record.goalLineageId;
      await withLineageLock(goalLineageId, async () => {
        const current = await read(goalLineageId);
        if (!current) return;

        for (const gen of current.generations) {
          committedByProjectId.set(gen.projectId, { goalLineageId, gen });
          let targetLifecycle;
          let targetSupersededBy = null;
          if (gen.status === 'active') {
            targetLifecycle = 'active';
            targetSupersededBy = null;
          } else if (gen.status === 'superseded') {
            targetLifecycle = 'superseded';
            targetSupersededBy = gen.supersededByProjectId;
          } else {
            targetLifecycle = 'archived';
            targetSupersededBy = null;
          }
          const changed = await materializeProject({
            projectId: gen.projectId,
            goalLineageId,
            workspaceGeneration: gen.workspaceGeneration,
            supersedesProjectId: gen.supersedesProjectId ?? null,
            supersededByProjectId: targetSupersededBy,
            lifecycle: targetLifecycle,
            lineageStatus: gen.status,
          });
          if (changed) reconciledProjects.push(gen.projectId);
        }

        if (current.staging.length > 0) {
          for (const staged of current.staging) {
            await cleanupStagingProject({ projectId: staged.projectId, goalLineageId });
            cleanedStagingProjects.push(staged.projectId);
          }
          await writeRecord({
            ...current,
            staging: [],
            updatedAt: new Date().toISOString(),
          });
        }
      });
    }

    // Also catch any orphan staging project whose process died before beginStaging persisted.
    const loaded = typeof listLoadedProjects === 'function' ? await listLoadedProjects() : [];
    for (const item of loaded) {
      if (item?.lifecycle === 'staging' && !committedByProjectId.has(item.projectId)) {
        await cleanupStagingProject({ projectId: item.projectId, goalLineageId: item.goalLineageId ?? null });
        cleanedStagingProjects.push(item.projectId);
      }
    }

    return {
      lineagesChecked: records.length,
      reconciledProjects,
      cleanedStagingProjects,
    };
  }

  return {
    read,
    listAll,
    beginStaging,
    commitSuccession,
    abortStaging,
    commitRollback,
    reconcile,
  };
}
