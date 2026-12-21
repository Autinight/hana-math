import path from 'node:path';
import { horizonProject } from './sources.mjs';
import { authorKey, isAuthor } from './actors.mjs';
import { hashRequestPayload, IDEMPOTENCY_KEY_RE } from '../idempotency-store.mjs';
import { readSnapshot, writeSnapshot } from './storage.mjs';

const locks = new Map();
const project = id => typeof id === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(id);
const discovery = id => typeof id === 'string' && /^dr-[a-f0-9]{12}$/.test(id);
const fact = id => typeof id === 'string' && /^[a-f0-9]{16}$/.test(id);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(code) {
  throw Object.assign(new Error(`HORIZONS_${code}`), { code: `HORIZONS_${code}` });
}
function requireInput(ok) { if (!ok) fail('INVALID_INPUT'); }
function authorize(actor, projectId, write = false) {
  requireInput(project(projectId));
  if (isAuthor(actor)) return true;
  if (actor?.role !== 'main' || write || typeof actor.agentId !== 'string' || !actor.agentId.trim()) fail('DENIED');
  if (actor.projectId !== projectId) fail('SOURCE_DENIED');
  return false;
}
async function check(guard) {
  try { if (await guard() !== false) return; }
  catch (error) { if (error?.code?.startsWith('HORIZONS_')) throw error; }
  fail('DENIED');
}

// The index locates original text; it never identifies a decision. A strengthening
// concerns a pair, while the same new Fact can separately be worth recording.
function snapshot(review, projectId, reviewId) {
  if (!discovery(reviewId) || review?.projectId !== projectId || review.reviewId !== reviewId) return null;
  const { decision, createdAt, baseArtifactId, exitedResults, newlyCreatedResults, importedExistingResults,
    strengthenedResults, alternativeMethods } = review;
  if (![exitedResults, newlyCreatedResults, importedExistingResults, strengthenedResults].every(Array.isArray)
    || !object(alternativeMethods)) return null;
  const parts = new Map();
  function add(category, index, identity) {
    const contributionId = `hc-${hashRequestPayload([projectId, reviewId, category, identity])}`;
    if (!parts.has(contributionId)) parts.set(contributionId, { contributionId, category, index, ...identity });
  }
  const imported = new Set(importedExistingResults.map(row => row?.factId));
  for (const category of ['exitedResults', 'newlyCreatedResults', 'importedExistingResults']) {
    for (const [index, row] of review[category].entries()) {
      if (!fact(row?.factId)) return null;
      if (category === 'newlyCreatedResults' && imported.has(row.factId)) continue;
      add(category, index, { factId: row.factId });
    }
  }
  for (const [index, row] of strengthenedResults.entries()) {
    if (!fact(row?.oldFactId) || !fact(row.newFactId)) return null;
    add('strengthenedResults', index, { oldFactId: row.oldFactId, newFactId: row.newFactId });
  }
  // The service emits one method object (even when there is no alternative).
  if (alternativeMethods.hasUnmergedAlternative || alternativeMethods.commentary || alternativeMethods.replacementMap?.length) {
    add('alternativeMethods', 0, {});
  }
  return { projectId, reviewId, decision, createdAt, baseArtifactId, exitedResults, newlyCreatedResults,
    importedExistingResults, strengthenedResults, alternativeMethods, contributions: [...parts.values()], evidence: 'historical_snapshot_only' };
}

function contributions(row, progress, detail = false) {
  if (!progress) return row.contributions;
  return row.contributions.map(part => {
    const receipt = progress.decisions[part.contributionId];
    return { ...part, decision: receipt?.decision ?? 'pending', ...(detail && receipt) };
  });
}

async function load(file) {
  let raw;
  try { raw = await readSnapshot(file); }
  catch (error) {
    if (error.code === 'ENOENT') {
      const state = { projects: {}, receipts: {} };
      return { state, checksum: hashRequestPayload(state) };
    }
    fail('IO');
  }
  try {
    const { schemaVersion, state, checksum } = JSON.parse(raw);
    if (schemaVersion === 1 && object(state.projects) && object(state.receipts)
        && checksum === hashRequestPayload(state)) return { state, checksum };
  } catch { /* Never reset a broken ledger. */ }
  fail('CORRUPT');
}

// Share one writer across service instances, including startup reconciliation.
async function transact(file, guard, apply) {
  const previous = locks.get(file) ?? Promise.resolve();
  const run = previous.then(async () => {
    await check(guard);
    const { state, checksum: before } = await load(file);
    const result = await apply(state);
    const checksum = hashRequestPayload(state);
    if (before === checksum) await check(guard);
    else {
      try {
        await writeSnapshot(file, JSON.stringify({ schemaVersion: 1, state, checksum }), () => check(guard));
      } catch (error) {
        if (error.code?.startsWith('HORIZONS_')) throw error;
        fail('IO');
      }
    }
    return result;
  });
  const tail = run.then(() => {}, () => {});
  locks.set(file, tail);
  try { return await run; }
  finally { if (locks.get(file) === tail) locks.delete(file); }
}

// Keep only the identity, availability and handling receipts, never a cached source body.
function remember(state, projectId, reviewId, row, listed = false) {
  // A failed lookup of a caller-supplied ID alone is not evidence that it exists.
  if (!listed && !row && !state.projects[projectId]?.[reviewId]) return;
  const known = state.projects[projectId] ??= {};
  const entry = known[reviewId] ??= { decisions: {} };
  entry.status = row ? 'readable' : 'needs_review';
  return entry;
}

export function createHorizonReviews({ dataDir, proofRefinement }) {
  requireInput(typeof dataDir === 'string' && path.isAbsolute(dataDir));
  const file = path.join(dataDir, 'horizons', 'reviews.json');

  async function requireProject(projectId) {
    if (!await horizonProject(dataDir, projectId)) fail('SOURCE_DENIED');
  }

  async function get(projectId, reviewId, guard) {
    await check(guard);
    try {
      const { review } = await proofRefinement.getDiscoveryReview({ projectId, reviewId });
      return snapshot(review, projectId, reviewId);
    } catch { return null; }
  }

  async function scan(projectId, guard, state) {
    await check(guard);
    let reviews;
    try { ({ reviews } = await proofRefinement.listDiscoveryReviews({ projectId })); }
    catch { /* Known IDs can still be read directly. */ }
    const unavailable = !Array.isArray(reviews);
    const rows = new Map(), retained = [];
    const known = new Set(Object.keys(state?.projects[projectId] ?? {}));
    for (const review of unavailable ? [] : reviews) {
      if (review?.projectId !== projectId || !discovery(review.reviewId)) continue;
      const row = snapshot(review, projectId, review.reviewId);
      if (row) rows.set(row.reviewId, row);
      else if (state) known.add(review.reviewId);
    }
    // listDiscoveryReviews silently skips unreadable files. Main never uses this ledger.
    for (const reviewId of known) {
      if (rows.has(reviewId)) continue;
      const row = await get(projectId, reviewId, guard);
      if (row) rows.set(reviewId, row);
      else {
        remember(state, projectId, reviewId, null, true);
        retained.push({ projectId, reviewId, status: 'needs_review' });
      }
    }
    if (state) for (const row of rows.values()) remember(state, projectId, row.reviewId, row);
    return { rows: [...rows.values()], retained, unavailable };
  }

  async function reconcile(guard) {
    return transact(file, guard, async state => {
      const summary = { readable: 0, retained: [], unavailableProjectIds: [] };
      for (const projectId of Object.keys(state.projects).filter(project)) {
        if (!await horizonProject(dataDir, projectId)) continue;
        const { rows, retained, unavailable } = await scan(projectId, guard, state);
        summary.readable += rows.length;
        summary.retained.push(...retained);
        if (unavailable) summary.unavailableProjectIds.push(projectId);
      }
      return summary;
    });
  }

  async function list(actor, { projectId, offset = 0, limit = 20 }, guard) {
    const author = authorize(actor, projectId);
    await requireProject(projectId);
    requireInput(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000
      && Number.isSafeInteger(limit) && limit >= 1 && limit <= 100);
    async function page(state) {
      const { rows, retained, unavailable } = await scan(projectId, guard, state);
      if (!state && unavailable) fail('UNAVAILABLE');
      rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const items = rows.slice(offset, offset + limit).map(row => {
        const { reviewId, createdAt, decision, baseArtifactId } = row;
        const parts = contributions(row, state?.projects[projectId][reviewId]);
        return { reviewId, createdAt, decision, baseArtifactId, newCount: parts.filter(p => p.category === 'newlyCreatedResults').length,
          importedCount: parts.filter(p => p.category === 'importedExistingResults').length, contributions: parts };
      });
      return { projectId, items, total: rows.length, evidence: 'readable_snapshots_only', ...(state && { retained, unavailable }) };
    }
    if (author) return transact(file, guard, page);
    const result = await page();
    await check(guard);
    return result;
  }

  async function read(actor, { projectId, reviewId }, guard) {
    const author = authorize(actor, projectId);
    await requireProject(projectId);
    requireInput(discovery(reviewId));
    async function detail(state) {
      const row = await get(projectId, reviewId, guard);
      if (!state) await check(guard);
      else {
        const progress = remember(state, projectId, reviewId, row);
        if (row) row.contributions = contributions(row, progress, true);
      }
      return row;
    }
    const result = author ? await transact(file, guard, detail) : await detail();
    if (!result) fail('UNAVAILABLE');
    return result;
  }

  async function decide(actor, { projectId, reviewId, contributionId, decision, inspirationId, reason, idempotencyKey }, guard) {
    authorize(actor, projectId, true);
    await requireProject(projectId);
    requireInput(discovery(reviewId) && typeof contributionId === 'string' && /^hc-[a-f0-9]{64}$/.test(contributionId));
    requireInput(decision === 'recorded' ? typeof inspirationId === 'string' && /^inspiration-[a-f0-9]{32}$/.test(inspirationId)
      : decision === 'skipped' && inspirationId === undefined);
    requireInput(typeof reason === 'string' && reason.trim() && reason.length <= 2048);
    requireInput(typeof idempotencyKey === 'string' && IDEMPOTENCY_KEY_RE.test(idempotencyKey)
      && !Object.hasOwn(Object.prototype, idempotencyKey));
    const { role, agentId } = actor;
    const key = hashRequestPayload(authorKey(actor, idempotencyKey));
    const request = { projectId, reviewId, contributionId, decision, reason, ...(inspirationId && { inspirationId }) };
    const hash = hashRequestPayload(request);
    const result = await transact(file, guard, async state => {
      const prior = state.receipts[key];
      if (prior && prior !== hash) fail('IDEMPOTENCY_CONFLICT');
      const existing = state.projects[projectId]?.[reviewId]?.decisions[contributionId];
      if (prior) return existing;
      const row = await get(projectId, reviewId, guard);
      const progress = remember(state, projectId, reviewId, row);
      if (!row) return null;
      requireInput(row.contributions.some(part => part.contributionId === contributionId));
      if (existing && (existing.decision !== decision || existing.inspirationId !== inspirationId || existing.reason !== reason)) {
        fail('CONTRIBUTION_CONFLICT');
      }
      state.receipts[key] = hash;
      return progress.decisions[contributionId] ??= { ...request, role, agentId, decidedAt: new Date().toISOString() };
    });
    if (!result) fail('UNAVAILABLE');
    return result;
  }

  return { list, read, decide, reconcile };
}
