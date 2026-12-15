import { truncateUtf8 } from '../subproject-helpers.mjs';
import { shortProjectTag } from '../session-naming.mjs';

export const PAUSED_DASHBOARD_STATES = new Set(['paused', 'stopped', 'blocked']);
export const DASHBOARD_CATALOG_LIMIT = 32;

const KNOWN_GOAL_STATES = new Set(['active', 'paused', 'stopped', 'completed', 'blocked']);

export function isIdleForkedDashboardItem(item) {
  if (!item || item.hiddenFromPrimary) return false;
  if (!item.rootEligible || item.live) return false;
  if (item.goalState && item.goalState !== 'unmanaged') return false;
  return item.isForkedOrNextGen === true;
}

function rankActiveDashboardItems(items) {
  const list = [];
  for (const item of items) {
    if (!item || item.hiddenFromPrimary || !item.rootEligible || !item.live) continue;
    const order = Number.isSafeInteger(item.goalActivationOrder) ? item.goalActivationOrder : 0;
    const at = item.updatedAt ?? item.createdAt ?? 0;
    list.push({ item, order, at });
  }
  list.sort((a, b) => (b.order - a.order) || (b.at - a.at) || a.item.projectId.localeCompare(b.item.projectId));
  return list.map(entry => entry.item);
}

function rankPausedDashboardItems(items) {
  const list = [];
  for (const item of items) {
    if (!item || item.hiddenFromPrimary || !item.rootEligible || item.live) continue;
    if (PAUSED_DASHBOARD_STATES.has(item.goalState)) {
      const at = item.goalUpdatedAt ?? item.updatedAt ?? item.createdAt ?? 0;
      list.push({ item, at });
    }
  }
  list.sort((a, b) => (b.at - a.at) || a.item.projectId.localeCompare(b.item.projectId));
  return list.map(entry => entry.item);
}

function rankIdleForkedDashboardItems(items) {
  const list = [];
  for (const item of items) {
    if (!isIdleForkedDashboardItem(item)) continue;
    const at = item.updatedAt ?? item.createdAt ?? 0;
    list.push({ item, at });
  }
  list.sort((a, b) => (b.at - a.at) || a.item.projectId.localeCompare(b.item.projectId));
  return list.map(entry => entry.item);
}

function rankCompletedDashboardItems(items) {
  const list = [];
  for (const item of items) {
    if (!item || item.hiddenFromPrimary || !item.rootEligible) continue;
    if (item.goalState === 'completed') {
      const at = item.goalCompletedAt ?? item.updatedAt ?? item.createdAt ?? 0;
      list.push({ item, at });
    }
  }
  list.sort((a, b) => (b.at - a.at) || a.item.projectId.localeCompare(b.item.projectId));
  return list.map(entry => entry.item);
}

export function buildDashboardFamily(items, baseProjectId) {
  if (!baseProjectId) return [];
  const byId = items instanceof Map ? items : new Map(items.map(item => [item.projectId, item]));
  const all = items instanceof Map ? [...items.values()] : items;
  const base = byId.get(baseProjectId);
  if (!base) return [];
  const root = base.isSubproject ? (byId.get(base.parentProjectId) || base) : base;
  if (!root.rootEligible) return [];
  const children = all
    .filter(c => c.parentProjectId === root.projectId && c.childEligible)
    .sort((a, b) => ((a.subprojectCreatedAt ?? 0) - (b.subprojectCreatedAt ?? 0))
      || a.projectId.localeCompare(b.projectId));
  return [root, ...children];
}

export function buildDashboardProjectEntry(item, multipleRoots = false) {
  const sub = item.isSubproject === true;
  const goalState = item.goalState ?? 'unmanaged';
  const rawLabel = sub
    ? (item.subgoalTitle || item.parentSubgoalId || item.projectId)
    : (item.title
      ? (multipleRoots ? `${shortProjectTag(item.projectId)} ${item.title}` : item.title)
      : (multipleRoots ? item.projectId : '主项目'));
  const state = item.live
    ? 'active'
    : (KNOWN_GOAL_STATES.has(goalState) ? goalState : 'idle');
  return Object.freeze({
    projectId: item.projectId,
    role: sub ? 'subproject' : 'parent',
    label: truncateUtf8(rawLabel, 64),
    state,
    ...(sub && item.parentSubgoalId ? { subgoalId: item.parentSubgoalId } : {}),
  });
}

export function buildDashboardCatalog(items, primaryRootId, selectedProjectId = null) {
  const all = items instanceof Map ? [...items.values()] : items;
  const byId = items instanceof Map ? items : new Map(all.map(item => [item.projectId, item]));
  const out = [];
  const seen = new Set();
  const pushProject = item => {
    if (!item || seen.has(item.projectId) || out.length >= DASHBOARD_CATALOG_LIMIT) return;
    if (!item.isSubproject && (item.superseded || item.staging)) return;
    seen.add(item.projectId);
    out.push(item);
  };
  const pushFamily = rootId => {
    for (const member of buildDashboardFamily(byId, rootId)) pushProject(member);
  };

  let selRootId = null;
  if (selectedProjectId) {
    const sel = byId.get(selectedProjectId);
    if (sel && !sel.superseded && !sel.staging && sel.rootEligible) {
      selRootId = sel.isSubproject ? sel.parentProjectId : sel.projectId;
    }
  }
  const pushRootInPlace = item => {
    if (!item) return;
    if (item.projectId === primaryRootId || item.projectId === selRootId) pushFamily(item.projectId);
    else pushProject(item);
  };

  // Canonical order independent of active selection:
  // 1) Active roots  2) Paused / stopped / blocked roots  3) Idle forked / next-gen roots  4) Completed roots.
  const primaryRoot = primaryRootId ? byId.get(primaryRootId) : null;
  if (primaryRoot && !primaryRoot.hiddenFromPrimary && primaryRoot.rootEligible && primaryRoot.live) {
    pushRootInPlace(primaryRoot);
  }
  for (const activeRoot of rankActiveDashboardItems(all)) pushRootInPlace(activeRoot);
  for (const pausedRoot of rankPausedDashboardItems(all)) pushRootInPlace(pausedRoot);
  for (const idleForked of rankIdleForkedDashboardItems(all)) pushRootInPlace(idleForked);
  for (const completed of rankCompletedDashboardItems(all)) pushRootInPlace(completed);
  if (primaryRootId && !seen.has(primaryRootId)) pushFamily(primaryRootId);
  if (selRootId && !seen.has(selRootId)) pushFamily(selRootId);

  const rootCount = out.filter(item => !item.isSubproject).length;
  const entries = out.length >= 2
    ? Object.freeze(out.map(item => buildDashboardProjectEntry(item, rootCount > 1)))
    : null;
  return {
    items: out,
    projectIds: out.map(item => item.projectId),
    rootCount,
    entries,
  };
}

export function selectDefaultFallbackRootId(items, savedFollowProjectId = null) {
  const all = items instanceof Map ? [...items.values()] : items;
  const fallbackRoots = [
    ...rankPausedDashboardItems(all),
    ...rankIdleForkedDashboardItems(all),
    ...rankCompletedDashboardItems(all),
  ];
  if (savedFollowProjectId) {
    const preferred = fallbackRoots.find(item => item.projectId === savedFollowProjectId);
    if (preferred) return preferred.projectId;
  }
  return fallbackRoots[0]?.projectId ?? null;
}

export function selectDefaultSelectRootId(items) {
  const all = items instanceof Map ? [...items.values()] : items;
  return rankPausedDashboardItems(all)[0]?.projectId
    ?? rankIdleForkedDashboardItems(all)[0]?.projectId
    ?? rankCompletedDashboardItems(all)[0]?.projectId
    ?? null;
}

export function isHistoricalOrDerivedCandidateViewable(candidate, catalogItems, selectedItem = null) {
  if (!candidate || candidate.staging || candidate.isSubproject) return false;
  if (!candidate.historyEligible) return false;
  const refs = selectedItem ? [...catalogItems, selectedItem] : catalogItems;
  for (const item of refs) {
    if (!item || item.isSubproject) continue;
    if (candidate.goalLineageId && item.goalLineageId === candidate.goalLineageId) return true;
    if (item.derivedSourceProjectId === candidate.projectId) return true;
  }
  return false;
}
