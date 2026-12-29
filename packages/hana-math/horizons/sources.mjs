import { factSections } from '../fact-sections.mjs';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { loadProofArtifactIndex, loadRefinementIndex, isObjectiveProject, normalizeProjectLineage } from '../data-compat.mjs';
import { validateLineageRecord } from '../project-lineage-service.mjs';
import { liveChannels } from '../ui/dashboard/live-protocol.mjs';
import { isAuthor } from './actors.mjs';

const MAX_FACTS = 128, MAX_REVIEWS = 32;
const MiB = 1024 * 1024;
const evidence = 'lead_only_not_proof';
const project = id => typeof id === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(id);
const fact = id => typeof id === 'string' && /^[a-f0-9]{16}$/.test(id);
function fail(code) { throw Object.assign(new Error(`HORIZONS_${code}`), { code: `HORIZONS_${code}` }); }
function requireInput(ok) { if (!ok) fail('INVALID_INPUT'); }
async function check(guard) {
  try { if (await guard() !== false) return; } catch { /* Never forward a Host error. */ }
  fail('ACCESS_DENIED');
}

// Only constants and validated IDs reach these paths. Pin regular files and bound
// both the individual read and the entire request, even for a growing JSONL file.
function reader(root) {
  let remaining = 16 * MiB;
  async function directory(parts) {
    let dir = root;
    for (const part of ['', ...parts]) {
      dir = path.join(dir, part);
      if (!(await fs.lstat(dir)).isDirectory()) fail('UNAVAILABLE');
    }
    return dir;
  }
  async function read(parts, optional = false, retryReplacement = true) {
    let file, before;
    try {
      file = path.join(await directory(parts.slice(0, -1)), parts.at(-1));
      before = await fs.lstat(file, { bigint: true });
    } catch (error) {
      if (optional && error.code === 'ENOENT') return null;
      throw error;
    }
    // An atomic project save can unlink the old inode during lstat itself or
    // between lstat and open. Revalidate the replacement from its ancestors once.
    function replaced() {
      if (retryReplacement) return read(parts, optional, false);
      fail('UNAVAILABLE');
    }
    if (before.nlink === 0n) return replaced();
    if (!before.isFile() || before.nlink !== 1n || before.size > Math.min(2 * MiB, remaining)) fail('UNAVAILABLE');
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = await handle.stat({ bigint: true });
      if (before.dev !== current.dev || before.ino !== current.ino || current.nlink === 0n) return replaced();
      if (before.size !== current.size || current.nlink !== 1n) fail('UNAVAILABLE');
      // Recheck ancestors after opening: O_NOFOLLOW only protects the final component.
      await directory(parts.slice(0, -1));
      const size = Number(current.size), buffer = Buffer.alloc(size + 1);
      remaining -= size;
      let pos = 0;
      while (pos < buffer.length) {
        const { bytesRead } = await handle.read(buffer, pos, buffer.length - pos, pos);
        if (!bytesRead) break;
        pos += bytesRead;
      }
      if (pos !== size || (await handle.stat({ bigint: true })).mtimeNs !== current.mtimeNs) fail('UNAVAILABLE');
      return buffer.toString('utf8', 0, size);
    } finally { await handle.close(); }
  }
  async function json(parts, optional) {
    const raw = await read(parts, optional);
    if (raw === null) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail('UNAVAILABLE');
    return obj;
  }
  return { directory, read, json };
}

async function discover(store, scan, guard) {
  await check(guard);
  const ids = [];
  try {
    const dir = await fs.opendir(await store.directory(['research', 'projects']));
    for await (const entry of dir) {
      if (!project(entry.name)) continue;
      if (entry.isDirectory()) ids.push(entry.name);
      else scan.unreadable = true;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') scan.unreadable = true;
  }
  return ids.sort();
}

async function objective(store, projectId) {
  if (!project(projectId)) return null;
  const raw = await store.json(['research', 'projects', projectId, 'project.json'], true);
  return raw?.projectId === projectId && isObjectiveProject(raw) && raw.lifecycle !== 'staging' ? raw : null;
}

export async function horizonProject(dataDir, projectId) {
  return !!await objective(reader(dataDir), projectId);
}

async function location(store, projectId) {
  const raw = await objective(store, projectId);
  if (!raw) return null;
  const meta = normalizeProjectLineage(raw, { projectId });
  const result = { projectId, workspaceGeneration: meta.workspaceGeneration, lifecycle: meta.lifecycle };
  // Same record validation as ProjectLineageService.read, without following links,
  // reconciling metadata or treating the current pointer as the source identity.
  const pointer = await store.json(['research', 'lineages', `${meta.goalLineageId}.json`], true);
  if (!pointer) {
    if (meta.workspaceGeneration === 1 && meta.lifecycle !== 'superseded') result.activeProjectId = projectId;
    return result;
  }
  const record = validateLineageRecord(pointer, meta.goalLineageId);
  const generation = record.generations.find(row => row.projectId === projectId);
  if (!generation || record.staging.some(row => row.projectId === projectId)) return null;
  result.workspaceGeneration = generation.workspaceGeneration;
  if (generation.status === 'rolled_back') result.lifecycle = 'archived';
  else if (generation.status === 'superseded') result.lifecycle = 'superseded';
  else if (meta.lifecycle === 'superseded') result.lifecycle = 'active';
  if (record.activeProjectId === projectId || await objective(store, record.activeProjectId)) {
    result.activeProjectId = record.activeProjectId;
  }
  return result;
}

function statement(markdown, factId) {
  try { return factSections(markdown, factId).statement; }
  catch { fail('UNAVAILABLE'); }
}

async function isRevoked(store, shared, factId) {
  try {
    const dir = await store.directory([...shared, 'fact_graph', '_revoked']);
    const st = await fs.lstat(path.join(dir, `${factId}.md`));
    return st.isFile();
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function facts(store, shared, folder, scan) {
  const base = [...shared, 'fact_graph', folder];
  const ids = [];
  try {
    const dir = await fs.opendir(await store.directory(base));
    let seen = 0;
    for await (const entry of dir) {
      if (++seen > MAX_FACTS) { scan.partial = true; break; }
      if (/^[a-f0-9]{16}\.md$/.test(entry.name)) ids.push(entry.name.slice(0, -3));
      else if (entry.name.endsWith('.md')) scan.unreadable = true;
    }
  } catch (error) {
    if (folder === '_pruned' && error.code === 'ENOENT') return;
    throw error;
  }
  // A full ID remains reachable even when its directory exceeds the scan budget.
  const probe = fact(scan.query) && !ids.includes(scan.query);
  if (probe) ids.push(scan.query);
  for (const factId of ids.sort()) {
    try {
      if (await isRevoked(store, shared, factId)) continue;
      const text = await store.read([...base, `${factId}.md`], probe && factId === scan.query);
      if (text !== null) scan.add({ kind: folder === 'facts' ? 'fact' : 'pruned_fact', factId }, statement(text, factId));
    } catch { scan.unreadable = true; }
  }
}

// ProofArtifacts.list also resolves Goal state and private Main fallbacks;
// listDiscoveryReviews opens every snapshot and silently skips failures. Read
// their committed indexes instead, using the services' compatibility loaders.
async function artifacts(store, projectId, scan, isArchived) {
  const raw = await store.json(['proof-artifacts', projectId, 'index.json'], true);
  if (!raw) return;
  const index = loadProofArtifactIndex(raw, { projectId });
  for (const { artifactId, artifactFamilyId, contentHash, title, targetStatement } of Object.values(index.artifacts)) {
    if (isArchived(projectId, artifactFamilyId)) continue;
    if (!/^pa-[a-f0-9]{12}$/.test(artifactId) || typeof contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(contentHash)
        || typeof targetStatement !== 'string') { scan.unreadable = true; continue; }
    scan.add({ kind: 'artifact', artifactId, contentHash }, typeof title === 'string' ? `${title} ${targetStatement}` : targetStatement);
  }
}

async function reviews(store, projectId, scan) {
  const base = ['proof-refinement', projectId];
  const raw = await store.json([...base, 'index.json'], true);
  if (!raw) return;
  const { discoveryReviews } = loadRefinementIndex(raw, { projectId });
  const ids = Object.keys(discoveryReviews).reverse();
  if (ids.length > MAX_REVIEWS) scan.partial = true;
  for (const reviewId of ids.slice(0, MAX_REVIEWS)) {
    try {
      const entry = discoveryReviews[reviewId];
      if (!/^dr-[a-f0-9]{12}$/.test(reviewId) || entry?.reviewId !== reviewId || entry.projectId !== projectId) fail('UNAVAILABLE');
      const row = await store.json([...base, 'discovery-reviews', `${reviewId}.json`]);
      if (row.reviewId !== reviewId || row.projectId !== projectId) fail('UNAVAILABLE');
      const parts = [];
      for (const key of ['newlyCreatedResults', 'importedExistingResults', 'exitedResults', 'strengthenedResults']) {
        for (const item of row[key] ?? []) {
          const text = key === 'strengthenedResults' ? item.newStatement : item.statement;
          if (typeof text === 'string') parts.push(text);
        }
      }
      const method = row.alternativeMethods;
      for (const text of [method?.branchObjective, method?.taskObjective, method?.commentary, row.decision]) {
        if (typeof text === 'string') parts.push(text);
      }
      scan.add({ kind: 'review', reviewId }, parts.join(' '));
    } catch { scan.unreadable = true; }
  }
}

async function memory(store, projectId, channel, scan) {
  const raw = await store.read(['context', 'projects', projectId, 'shared', 'global_memory', `${channel}.jsonl`], true);
  if (!raw) return;
  const lines = raw.trimEnd().split('\n');
  if (lines.length > 256) scan.partial = true;
  for (const line of lines.slice(-256).reverse()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.private || row.shared === false || (row.visibility && row.visibility !== 'shared')) continue;
      if (row.kind !== channel || !fact(row.id) || typeof row.claim !== 'string'
          || (row.projectId !== undefined && row.projectId !== projectId)) fail('UNAVAILABLE');
      scan.add({ kind: 'global_memory', channel, memoryId: row.id }, row.claim);
    } catch { scan.unreadable = true; }
  }
}

/** Accept the shared { dataDir, proofRefinement, proofArtifacts } bundle; live services stay cold. */
export function createHorizonSources({ dataDir, isArchived = () => false }) {
  requireInput(typeof dataDir === 'string' && path.isAbsolute(dataDir));
  async function locate(actor, projectId) {
    requireInput(project(projectId));
    if (actor?.role !== 'user' && !isAuthor(actor)) fail('DENIED');
    try { return await location(reader(dataDir), projectId); }
    catch { return null; }
  }

  async function search(actor, input, guard) {
    if (!isAuthor(actor)) fail('DENIED');
    const { query, projectIds, offset = 0, limit = 20 } = input ?? {};
    requireInput(typeof query === 'string' && query.trim() && query.length <= 256
      && Number.isSafeInteger(limit) && limit >= 1 && limit <= 100
      && Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000
      && (projectIds === undefined || (Array.isArray(projectIds) && Array.from(projectIds).every(project))));
    const store = reader(dataDir), items = [];
    const scan = { query: query.trim().replace(/\s+/g, ' ').toLowerCase(), partial: false, unreadable: false };
    const ids = projectIds === undefined ? await discover(store, scan, guard) : new Set(projectIds);
    let matched = 0;
    for (const projectId of ids) {
      await check(guard);
      const source = await location(store, projectId).catch(() => null);
      if (!source) { scan.unreadable = true; continue; }
      scan.add = (ref, text) => {
        const body = text.trim().replace(/\s+/g, ' ');
        if (!body) { scan.unreadable = true; return; }
        const match = body.toLowerCase().indexOf(scan.query);
        if (match < 0 && ![ref.factId, ref.reviewId, ref.artifactId, ref.contentHash, ref.memoryId].includes(scan.query)) return;
        if (matched++ < offset || items.length >= limit) return;
        const start = Math.max(0, match - 64);
        const summary = body.slice(start, start + 240).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
        items.push({ projectId, ...ref, summary, evidence });
      };
      const shared = ['context', 'projects', projectId, 'shared'];
      const proofs = () => artifacts(store, projectId, scan, isArchived);
      const readers = isArchived(projectId) ? [proofs] : [
        () => facts(store, shared, 'facts', scan), () => facts(store, shared, '_pruned', scan),
        proofs, () => reviews(store, projectId, scan),
        ...liveChannels.map(channel => () => memory(store, projectId, channel, scan)),
      ];
      for (const read of readers) {
        try { await read(); } catch { scan.unreadable = true; }
      }
    }
    await check(guard);
    const partial = scan.partial || scan.unreadable;
    const hasMore = matched > offset + items.length;
    return { items, evidence, offset, limit, hasMore, nextOffset: hasMore ? offset + items.length : null,
      partial, unreadable: scan.unreadable, ...(!partial && { total: matched }) };
  }
  return { locate, search };
}
