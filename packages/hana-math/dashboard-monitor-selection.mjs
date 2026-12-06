import { validSnapshotName } from './terminal-dashboard-read.mjs';
// Internal lifecycle evidence only. No I/O, creator context, or content capability.
const unknown = Object.freeze({ lifecycle: 'unknown' });
const idle = Object.freeze({ lifecycle: 'idle' });
const unavailable = Object.freeze({ status: 'unavailable' });
const inactive = Object.freeze({ status: 'idle' });
const rank = value => Number.isSafeInteger(value?.order) && value.order > 0 ? value.order : null;
const active = (source, activation) => ({ lifecycle: 'active', source, activation: rank(activation) === null ? null : { order: activation.order } });

const time = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
export const validMonitorTerminal = value => rank(value) !== null && time(value.startedAt)
  && time(value.endedAt) && value.endedAt >= value.startedAt;
const identifier = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

export function observeProjectLifecycle({ reliable, goal, workers }) {
  if (reliable !== true) return unknown;
  const workerList = Array.isArray(workers) ? workers : [];
  const running = workerList.filter(w => w?.state === 'active');
  // An active Goal or any actively running Worker is live research; do not hide it
  // merely because a sibling worker is starting, unloaded, or paused.
  if (goal?.state === 'active') return active('goal', goal.activation);
  if (running.length) {
    const orders = running.map(w => rank(w.activation)).filter(order => order !== null);
    return active('legacy-worker', orders.length ? { order: Math.max(...orders) } : null);
  }
  if (goal?.state === 'paused' || goal?.state === 'completed') return { lifecycle: goal.state };
  if (goal?.state === 'stopped') return idle;
  if (goal !== null) return unknown;
  if (!Array.isArray(workers) || workers.some(w => !['active', 'idle'].includes(w?.state))) return unknown;
  return idle;
}

// Snapshot eligibility is an additional observation, never an upgrade to the
// legacy monitor's active-only contract. On a Goal project only Goal completion
// can qualify, even when one of its workers has independently finished.
const GOAL_SNAPSHOT_STATES = new Set(['completed', 'stopped', 'paused']);
export function observeProjectSnapshot(goal, workers) {
  if (goal?.snapshotUnconfirmed === true || workers.some(w => !['active', 'idle'].includes(w.state) || w.snapshotUnconfirmed === true)) return unknown;
  if (workers.some(w => w.state === 'active')) return unknown;
  const candidates = GOAL_SNAPSHOT_STATES.has(goal?.state) ? [goal.terminal].filter(x => x !== undefined)
    : goal === null ? workers.filter(w => w.terminal !== undefined).map(w => w.terminal) : [];
  let terminal;
  for (const evidence of candidates) {
    if (!validMonitorTerminal(evidence)) return unknown;
    if (!terminal || evidence.endedAt > terminal.endedAt) terminal = evidence;
  }
  return terminal ? { lifecycle: 'snapshot', source: goal ? 'goal' : 'legacy-worker',
    activation: { order: terminal.order }, endedAt: terminal.endedAt } : idle;
}

export function createWorkspaceDashboardSelection(observe, activationEpoch, lookupGrant) {
  return createSelection(() => {
    const rows = observe(), eligible = [];
    for (const row of rows) {
      const grant = row.project && lookupGrant(row.project);
      if (grant && typeof grant === 'object' && grant.projectId === row.projectId) eligible.push({ ...row, grant });
    }
    // Active authorized research always takes precedence and is never poisoned by
    // unrelated idle, damaged, or unknown projects.
    const activeEligible = eligible.filter(row => row.lifecycle === 'active');
    if (activeEligible.length) return activeEligible;
    const snapshots = eligible.filter(row => row.snapshot?.lifecycle === 'snapshot')
      .map(row => ({ ...row, ...row.snapshot }));
    if (snapshots.length) return snapshots;
    if (rows.some(row => row.lifecycle === 'unknown' || row.lifecycle === 'active'
      || row.snapshot?.lifecycle === 'unknown' || row.snapshot?.lifecycle === 'snapshot')) return [unknown];
    return eligible;
  }, activationEpoch, true);
}

export function createWorkspaceMonitorSelection(observe, activationEpoch) {
  return createSelection(observe, activationEpoch, false);
}

function createSelection(observe, activationEpoch, allowSnapshots) {
  let issued;
  function refresh() {
    function withoutTicket(result) { issued = undefined; return result; }
    let winner, epoch;
    try {
      epoch = activationEpoch();
      if (!Number.isSafeInteger(epoch) || epoch < 0) return withoutTicket(unavailable);
      const candidates = [], snapshots = [];
      let sawUnknown = false;
      for (const row of observe()) {
        if (row.lifecycle === 'active') candidates.push(row);
        else if (allowSnapshots && row.lifecycle === 'snapshot') snapshots.push(row);
        else if (!['idle', 'paused', 'completed'].includes(row.lifecycle)) sawUnknown = true;
      }
      if (!candidates.length) {
        if (!snapshots.length) return withoutTicket(sawUnknown ? unavailable : inactive);
        const orders = new Set(), ids = new Set();
        for (const row of snapshots) {
          const order = rank(row.activation);
          if (!identifier(row.projectId) || !['goal', 'legacy-worker'].includes(row.source) || !time(row.endedAt)
            || order === null || order > epoch || orders.has(order) || ids.has(row.projectId)) continue;
          orders.add(order); ids.add(row.projectId);
          if (!winner || row.endedAt > winner.endedAt || (row.endedAt === winner.endedAt && order > rank(winner.activation))) winner = row;
        }
        if (!winner || !winner.grant) return withoutTicket(sawUnknown ? unavailable : inactive);
      } else if (candidates.length === 1) {
        winner = candidates[0];
        if (rank(winner.activation) !== null && rank(winner.activation) > epoch) return withoutTicket(unavailable);
      } else {
        const orders = new Set();
        for (const row of candidates) {
          const order = rank(row.activation);
          if (order === null || order > epoch || orders.has(order)) continue;
          orders.add(order);
          if (!winner || order > rank(winner.activation)) winner = row;
        }
        winner ??= candidates[0];
      }
      if (rank(winner.activation) !== null && rank(winner.activation) > epoch) return withoutTicket(unavailable);
    } catch { return withoutTicket(unavailable); }
    const { project, projectId, source, lifecycle, grant } = winner, order = rank(winner.activation);
    const endedAt = lifecycle === 'snapshot' ? winner.endedAt : undefined;
    const projectName = lifecycle === 'snapshot' && validSnapshotName(winner.projectName) ? winner.projectName : projectId;
    if (!issued || issued.project !== project || issued.projectId !== projectId || issued.source !== source
      || issued.lifecycle !== lifecycle || issued.endedAt !== endedAt || issued.projectName !== projectName || issued.grant !== grant
      || issued.order !== order || issued.epoch !== epoch) {
      issued = { project, projectId, source, lifecycle, endedAt, projectName, grant, order, epoch, ticket: Object.freeze({
        status: 'selected', selection: Object.freeze({}), generation: Symbol('workspace-monitor-generation'),
      }) };
    }
    return issued;
  }
  function current() { const result = refresh(); return result.ticket ?? result; }
  function read(selection, generation, guard) {
    const selected = refresh();
    if (!selected.ticket || selected.ticket.selection !== selection || selected.ticket.generation !== generation || typeof guard !== 'function') return unavailable;
    try {
      const allowed = guard();
      if (allowed !== true) {
        // No asynchronous guard can authorize this read; absorb its eventual rejection.
        if (allowed instanceof Promise) void allowed.catch(() => {});
        return unavailable;
      }
    } catch { return unavailable; }
    if (refresh() !== selected) return unavailable;
    if (selected.lifecycle === 'snapshot') return { status: 'ok', lifecycle: 'snapshot', projectId: selected.projectId,
      endedAt: selected.endedAt, projectName: selected.projectName };
    return { status: 'ok', projectId: selected.projectId, lifecycle: 'active', source: selected.source };
  }
  return Object.freeze({ current, read });
}
