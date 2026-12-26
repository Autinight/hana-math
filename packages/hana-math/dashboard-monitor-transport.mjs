import { randomUUID } from 'node:crypto';
import { validTerminalEnd, validSnapshotName } from './terminal-dashboard-read.mjs';
import { types } from 'node:util';
import { createDashboardRequest, dashboardSelection } from './dashboard-request.mjs';
import { projectCoreManagedIpcRefusal } from './project-core-access.mjs';
import { livePaths } from './ui/dashboard/live-protocol.mjs';

const routes = new Map(livePaths.map(path => [dashboardSelection(path), path]));
const FACT_ID = /^[0-9a-f]{16}$/;
function selectionPath(selection) {
  const fixed = routes.get(selection);
  if (fixed) return fixed;
  if (selection && typeof selection === 'object' && !Array.isArray(selection)
    && Reflect.ownKeys(selection).length === 2 && selection.view === 'fact'
    && typeof selection.factId === 'string' && FACT_ID.test(selection.factId)) {
    return `/api/fact/${selection.factId}`;
  }
  return null;
}
const unavailable = Object.freeze({ state: 'unavailable' });
// Backend identity only; a copied JSON body or an error.code is not a receipt.
export const workspaceProjectBusy = Object.freeze({ state: 'unavailable', reason: 'project_busy' });
const ipcCapacity = new Map([
  ['directory-limit', 'directories'], ['byte-limit', 'bytes'], ['entry-limit', 'entries'],
].map(([reason, resource]) => [reason, Object.freeze({ state: 'unavailable', reason: 'ipc_capacity', resource })]));
const ipcCapacityPackets = new Set(ipcCapacity.values());
export const workspaceIpcCapacityRefusal = error => ipcCapacity.get(projectCoreManagedIpcRefusal(error));
export const isWorkspaceIpcCapacity = value => ipcCapacityPackets.has(value);
const idle = Object.freeze({ state: 'idle' });
const refused = () => Object.assign(new Error('Workspace monitor unavailable'), { code: 'WORKSPACE_MONITOR_UNAVAILABLE' });
const opaque = value => value !== null && typeof value === 'object' && !types.isPromise(value);
function synchronous(value) {
  if (!types.isPromise(value)) return value;
  Promise.prototype.then.call(value, undefined, () => {});
  throw refused();
}
function check(condition) { if (!condition) throw refused(); }

// Internal only; use one instance per trusted delivery channel. The App
// supplies an already-granted, project-bound reader; selection is never a grant. lookupReader must return the same grant object
// until revoked, and must not reissue an old object on regrant. No SDK caller
// context or public route is accepted or constructed here.
export function createWorkspaceDashboard({ workspaceMonitor, lookupReader } = {}) {
  let scope;
  function observe(guard) {
    const clear = state => { scope = undefined; return state; };
    try {
      check(typeof guard === 'function' && synchronous(guard()) === true && typeof lookupReader === 'function');
      const ticket = workspaceMonitor.current();
      if (ticket.status !== 'selected') return clear(ticket.status === 'idle' ? idle : unavailable);
      const selected = workspaceMonitor.read(ticket.selection, ticket.generation, guard);
      const snapshot = selected?.lifecycle === 'snapshot';
      check(selected?.status === 'ok' && (snapshot ? validTerminalEnd(selected.endedAt) : selected.lifecycle === 'active')
        && typeof selected.projectId === 'string');
      const grant = synchronous(lookupReader(selected.projectId));
      check(opaque(grant) && grant.projectId === selected.projectId);
      const reader = snapshot ? grant.readSnapshot : grant.read;
      check(typeof reader === 'function');
      const latest = workspaceMonitor.current();
      check(synchronous(guard()) === true && latest.status === 'selected'
        && latest.selection === ticket.selection && latest.generation === ticket.generation);
      const projectName = snapshot && validSnapshotName(selected.projectName) ? selected.projectName : undefined;
      if (scope?.ticket !== ticket || scope.grant !== grant || scope.reader !== reader || scope.summary.state !== selected.lifecycle
        || (snapshot && (scope.summary.endedAt !== selected.endedAt || scope.summary.projectName !== projectName))) {
        scope = { ticket, grant, reader, summary: Object.freeze({ state: selected.lifecycle, projectId: selected.projectId, generation: randomUUID(),
          ...(snapshot && { endedAt: selected.endedAt }), ...(projectName && { projectName }) }) };
      }
      return scope.summary;
    } catch { return clear(unavailable); }
  }
  async function read(selection, generation, guard) {
    // Accept canonical livePaths selections or a validated immutable fact lookup.
    const path = selectionPath(selection);
    if (!path) return unavailable;
    const current = observe(guard), selected = scope;
    if (!selected || generation !== current.generation) return unavailable;
    const recheck = () => {
      check(observe(guard) === current && scope === selected);
      return true;
    };
    try {
      // createDashboardRequest supplies the closed Danus selection and passes
      // this guard into the creator reader's own FIFO, launch and delivery gates.
      const reader = selected.reader;
      const packet = await createDashboardRequest(current.state === 'snapshot'
        ? (view, guard) => reader(view, guard, current.endedAt) : reader)(path, recheck);
      recheck();
      const data = await packet.json();
      recheck();
      return data;
    } catch (error) {
      const conflict = error === workspaceProjectBusy ? error : workspaceIpcCapacityRefusal(error);
      if (conflict && observe(guard) === current && scope === selected) return conflict;
      const errCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
      if (errCode !== 'WORKSPACE_MONITOR_UNAVAILABLE' && errCode !== 'PROJECT_DASHBOARD_VIEW_DENIED') {
        console.warn(`[hana-math:dashboard] read unavailable (${path}): ${errCode}`);
      }
      return unavailable;
    }
  }
  return Object.freeze({ current: observe, read });
}
