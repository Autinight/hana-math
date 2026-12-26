// A catalog describes display choices only. The Host still authorizes each selection.
export const DASHBOARD_CATALOG_LIMIT = 32;
export const dashboardProjectId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
const PROJECT_STATES = new Set(['active', 'paused', 'stopped', 'completed', 'blocked', 'idle']);
export const isDashboardProjectState = state => PROJECT_STATES.has(state);
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;

export function parseDashboardCatalog(list) {
  if (!Array.isArray(list) || list.length < 2 || list.length > DASHBOARD_CATALOG_LIMIT) return null;
  const out = [], seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.hasOwn(item, 'error')
      || !dashboardProjectId(item.projectId) || seen.has(item.projectId)) return null;
    if (item.role !== 'parent') return null;
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 96) return null;
    if (!isDashboardProjectState(item.state)) return null;
    if (Object.hasOwn(item, 'subgoalId') && !(typeof item.subgoalId === 'string' && SUBGOAL_ID.test(item.subgoalId))) return null;
    seen.add(item.projectId);
    out.push(Object.freeze({
      projectId: item.projectId, role: item.role, label: item.label, state: item.state,
      ...(Object.hasOwn(item, 'subgoalId') ? { subgoalId: item.subgoalId } : {}),
    }));
  }
  return Object.freeze(out);
}
