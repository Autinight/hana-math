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

function truncateUtf8(text, maxBytes = 300) {
  if (typeof text !== 'string') return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  for (const ch of text) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes - 1) break;
    out += ch;
  }
  return `${out}…`;
}

export function buildDashboardProjectEntry(item, multipleRoots = false) {
  const goalState = item.goalState ?? 'unmanaged';
  const rawLabel = item.title
    ? (multipleRoots ? `${shortProjectTag(item.projectId)} ${item.title}` : item.title)
    : (multipleRoots ? item.projectId : '主项目');
  const state = item.live
    ? 'active'
    : (KNOWN_GOAL_STATES.has(goalState) ? goalState : 'idle');
  return Object.freeze({
    projectId: item.projectId,
    role: 'parent',
    label: truncateUtf8(rawLabel, 64),
    state,
  });
}

export function buildDashboardCatalog(items, primaryRootId, selectedProjectId = null) {
  const all = items instanceof Map ? [...items.values()] : items;
  const byId = items instanceof Map ? items : new Map(all.map(item => [item.projectId, item]));
  const out = [];
  const seen = new Set();
  const pushProject = item => {
    if (!item?.rootEligible || item.hiddenFromPrimary || item.superseded || item.staging) return;
    if (seen.has(item.projectId) || out.length >= DASHBOARD_CATALOG_LIMIT) return;
    seen.add(item.projectId);
    out.push(item);
  };

  // Selection must not reorder the catalog.
  const primary = byId.get(primaryRootId);
  if (primary?.live) pushProject(primary);
  for (const item of rankActiveDashboardItems(all)) pushProject(item);
  for (const item of rankPausedDashboardItems(all)) pushProject(item);
  for (const item of rankIdleForkedDashboardItems(all)) pushProject(item);
  for (const item of rankCompletedDashboardItems(all)) pushProject(item);
  pushProject(primary);
  pushProject(byId.get(selectedProjectId));

  return {
    items: out,
    projectIds: out.map(item => item.projectId),
    rootCount: out.length,
    entries: out.length >= 2 ? Object.freeze(out.map(item => buildDashboardProjectEntry(item, true))) : null,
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
  if (!candidate?.historyEligible || candidate.staging) return false;
  const refs = selectedItem ? [...catalogItems, selectedItem] : catalogItems;
  for (const item of refs) {
    if (!item) continue;
    if (candidate.goalLineageId && item.goalLineageId === candidate.goalLineageId) return true;
    if (item.derivedSourceProjectId === candidate.projectId) return true;
  }
  return false;
}
