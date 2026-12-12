// Zero-cost local Subgoal health telemetry for Main Beats and math_assign advisories.
// Pure local filesystem mtime-cached reads + in-memory worker projections; never spawns Python Core.
import fs from 'node:fs';
import path from 'node:path';

const FACT_FILE = /^[a-f0-9]{16}\.md$/;
const MAX_DISPLAYED_ACTIVE = 8;
const MAX_ADVISORY_SUBGOALS = 6;

const fileCache = new Map();
const factsCountCache = new Map();

/** Read shared/subgoals.json with mtime+size cache. Advisory-only: never throws. */
export function readLocalSubgoalsSync(sharedDir) {
  if (typeof sharedDir !== 'string' || !sharedDir) return [];
  const filePath = path.join(sharedDir, 'subgoals.json');
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return [];
    const sig = `${stat.mtimeMs}:${stat.size}`;
    const cached = fileCache.get(filePath);
    if (cached && cached.sig === sig) return cached.subgoals;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const subgoals = Array.isArray(parsed?.subgoals) ? parsed.subgoals : [];
    if (fileCache.size > 128) fileCache.delete(fileCache.keys().next().value);
    fileCache.set(filePath, { sig, subgoals });
    return subgoals;
  } catch {
    fileCache.delete(filePath);
    return [];
  }
}

/** Count active verified fact markdown files in shared/fact_graph/facts with dir-mtime cache. */
export function countLocalVerifiedFactsSync(sharedDir) {
  if (typeof sharedDir !== 'string' || !sharedDir) return 0;
  const factsDir = path.join(sharedDir, 'fact_graph', 'facts');
  try {
    const stat = fs.statSync(factsDir);
    if (!stat.isDirectory()) return 0;
    const sig = `${stat.mtimeMs}:${stat.size}`;
    const cached = factsCountCache.get(factsDir);
    if (cached && cached.sig === sig) return cached.count;
    const names = fs.readdirSync(factsDir);
    let count = 0;
    for (const name of names) {
      if (FACT_FILE.test(name)) count += 1;
    }
    if (factsCountCache.size > 128) factsCountCache.delete(factsCountCache.keys().next().value);
    factsCountCache.set(factsDir, { sig, count });
    return count;
  } catch {
    factsCountCache.delete(factsDir);
    return 0;
  }
}

/**
 * Format a compact 1-2 line Subgoal health summary for Main review beats.
 * Surfaces unlinked verified facts, stale/closed bindings, unbound workers, and
 * zero-solved backlogs so Main evolves the Subgoal DAG proactively.
 */
export function formatSubgoalReviewSummary({ subgoals = [], workers = [], totalVerifiedFacts = 0 } = {}) {
  const list = Array.isArray(subgoals) ? subgoals : [];
  const workerList = Array.isArray(workers) ? workers : [];

  const byId = new Map();
  const active = [];
  let solvedCount = 0;
  let abandonedCount = 0;
  let delegatedCount = 0;
  for (const sg of list) {
    if (!sg || typeof sg.subgoalId !== 'string') continue;
    byId.set(sg.subgoalId, sg);
    if (sg.status === 'active') active.push(sg);
    else if (sg.status === 'solved') solvedCount += 1;
    else if (sg.status === 'abandoned') abandonedCount += 1;
    else if (sg.status === 'delegated') delegatedCount += 1;
  }

  const workersBySubgoal = new Map();
  const unboundWorkers = [];
  const staleBindings = [];
  let workerFactTotal = 0;

  for (const w of workerList) {
    if (!w || typeof w.workerId !== 'string') continue;
    const workerTag = typeof w.label === 'string' && w.label.trim() ? `${w.workerId}(${w.label.trim()})` : w.workerId;
    const sgId = typeof w.subgoalId === 'string' && w.subgoalId ? w.subgoalId : null;
    const fids = Array.isArray(w.verifiedFactIds) ? w.verifiedFactIds : [];
    workerFactTotal += fids.length;
    if (!sgId) {
      if (w.assigned || w.running) unboundWorkers.push(workerTag);
      continue;
    }
    const target = byId.get(sgId);
    if (!target) {
      staleBindings.push(`${workerTag}->missing:${sgId}`);
    } else if (target.status !== 'active') {
      staleBindings.push(`${workerTag}->${target.status}:${sgId}`);
    } else {
      let bucket = workersBySubgoal.get(sgId);
      if (!bucket) { bucket = []; workersBySubgoal.set(sgId, bucket); }
      bucket.push({ workerId: workerTag, verifiedFactIds: fids });
    }
  }

  const effectiveFactCount = Math.max(Number.isInteger(totalVerifiedFacts) ? totalVerifiedFacts : 0, workerFactTotal);

  if (list.length === 0) {
    const extras = unboundWorkers.length ? ` | Unbound: ${unboundWorkers.join(', ')}` : '';
    return `Subgoals: 0 active${extras} — create milestone-sized flat subgoals (1-4 facts each, layered via dependsOnSubgoalIds) and bind workers via math_assign(subgoalId).`;
  }

  const counts = [`${active.length} active`];
  if (solvedCount > 0 || active.length > 0) counts.push(`${solvedCount} solved`);
  if (abandonedCount > 0) counts.push(`${abandonedCount} abandoned`);
  if (delegatedCount > 0) counts.push(`${delegatedCount} delegated`);

  let anyNewFactsOnActive = false;
  let idleActiveCount = 0;
  const activeItems = [];

  for (let i = 0; i < active.length; i += 1) {
    const sg = active[i];
    const bound = workersBySubgoal.get(sg.subgoalId) ?? [];
    const linkedFacts = new Set([
      ...(Array.isArray(sg.dependsOnFactIds) ? sg.dependsOnFactIds : []),
      ...(Array.isArray(sg.solvedFactIds) ? sg.solvedFactIds : []),
    ]);
    const unlinkedFacts = new Set();
    for (const item of bound) {
      for (const fid of item.verifiedFactIds) {
        if (typeof fid === 'string' && !linkedFacts.has(fid)) unlinkedFacts.add(fid);
      }
    }
    if (unlinkedFacts.size > 0) anyNewFactsOnActive = true;
    if (bound.length === 0) idleActiveCount += 1;

    if (i < MAX_DISPLAYED_ACTIVE) {
      const parts = [];
      if (bound.length > 0) parts.push(bound.map(b => b.workerId).join('+'));
      else parts.push('idle');
      if (unlinkedFacts.size > 0) parts.push(`+${unlinkedFacts.size} verified`);
      activeItems.push(`${sg.subgoalId}[${parts.join(', ')}]`);
    }
  }
  if (active.length > MAX_DISPLAYED_ACTIVE) {
    activeItems.push(`+${active.length - MAX_DISPLAYED_ACTIVE} more`);
  }

  const activeClause = active.length > 0
    ? `${active.length} active (${activeItems.join(', ')})`
    : '0 active';
  const summaryParts = [activeClause, ...counts.slice(1)];
  let line = `Subgoals: ${summaryParts.join(', ')}`;
  if (unboundWorkers.length > 0) line += ` | Unbound: ${unboundWorkers.join(', ')}`;
  if (staleBindings.length > 0) line += ` | Stale bindings: ${staleBindings.join(', ')}`;

  const zeroSolvedBacklog = active.length > 0 && solvedCount === 0 && effectiveFactCount >= 3;
  const hasFreeWorker = workerList.some(w => !w.subgoalId || !w.assigned);
  const needsAction = anyNewFactsOnActive
    || zeroSolvedBacklog
    || staleBindings.length > 0
    || unboundWorkers.length > 0
    || (idleActiveCount > 0 && hasFreeWorker);

  if (!needsAction) return `${line}.`;

  return `${line}.\nSubgoal action: solve completed milestones (auto-folds memory), split oversized subgoals into intermediate milestones (keep original as downstream via dependsOnSubgoalIds), wire dependsOnFactIds, or abandon unpromising/superseded routes (reversible via reopen).`;
}

/**
 * Non-blocking advisory returned by math_assign when subgoalId is omitted
 * (never returned when subgoalId is supplied or explicitly set to null).
 */
export function formatAssignSubgoalAdvisory({ activeSubgoalIds = [] } = {}) {
  const ids = Array.isArray(activeSubgoalIds) ? activeSubgoalIds.filter(id => typeof id === 'string' && id) : [];
  if (ids.length === 0) {
    return 'No subgoalId bound; create milestone-sized active subgoals via math_subgoal(create) and pass subgoalId so memories auto-tag and fold on solve.';
  }
  const shown = ids.slice(0, MAX_ADVISORY_SUBGOALS).join(', ');
  const tail = ids.length > MAX_ADVISORY_SUBGOALS ? `, +${ids.length - MAX_ADVISORY_SUBGOALS} more` : '';
  return `No subgoalId bound; active subgoals: ${shown}${tail}. Pass subgoalId when targeting one (or subgoalId:null to explicitly unbind).`;
}
