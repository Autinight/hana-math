// Check terminal receipts independently of capacity. Objective facts and
// reports are delivered by the team, not replayed as individual run events.
import { POOL_ROOT } from '../private-pool.mjs';
import { isPrivateWorkerRun } from '../project-workers.mjs';
import { ensureProjectMainGoalTools, matchesMainToolSelection } from '../project-main-session.mjs';
import { runSettlementState } from '../worker-stop-reconciliation.mjs';
import { assertNotSuperseded, check, failure } from './primitives.mjs';

const validKey = /^d[0-9a-f]{20}$/;
const validTask = id => typeof id === 'string' && /^run-[0-9a-f-]{36}$/.test(id);
const requestDir = pid => `${POOL_ROOT}/requests/${pid}`;

export function assertObjectiveReceipt(request) {
  const { projectId, attempt, version, person, result, snapshot, key } = request;
  check(request.op === 'objective' && snapshot?.kind === 'goal' && snapshot.objectiveId
    && snapshot.objectiveId === request.objectiveId && snapshot.objectiveId === result?.objectiveId
    && validKey.test(key) && snapshot.id === key && validTask(attempt) && attempt === snapshot.attempt && attempt === result.runId
    && snapshot.projectId === projectId && snapshot.person === person && snapshot.membership === request.membership
    && Number.isSafeInteger(version) && version === snapshot.version && request.settledAt
    && ['not-started', 'settled'].includes(result.state), 'POOL_LEDGER_INVALID');
}

export function createPrivateResults({
  sdk, pool, store, readProjectWorkerDiagnostic, get, registerMainEvent, live, bounded, freshProjects, profiles, save,
}) {
  async function terminal(request) {
    assertObjectiveReceipt(request);
    const { projectId, attempt: runId, version, person, result, snapshot, key } = request;
    if (result.state === 'not-started') return;
    const path = `research/runs/${runId}/run.json`;
    const [run, diagnostic] = await Promise.all([
      store.readJson(path),
      bounded(readProjectWorkerDiagnostic(projectId, runId)),
    ]);
    const a = run.privateAssignment;
    check(isPrivateWorkerRun(run) && run.projectId === projectId && run.runId === runId
      && run.workerId === person && !run.refinementScope && a.kind === 'goal'
      && a.id === key && a.membership === snapshot.membership && a.goalId === request.goalId && a.version === version
      && a.objectiveId === snapshot.objectiveId && diagnostic?.projectId === projectId && diagnostic.workerId === person
      && diagnostic.runId === runId && diagnostic.mode === 'project-worker' && runSettlementState(diagnostic) === 'settled'
      && run.state === diagnostic.state && run.state === result.outcome, 'POOL_LEDGER_INVALID');
  }
  function unconfirmed(p, factRun) {
    p.unconfirmedResults = true;
    p.resultFailure = {};
    if (factRun) (p.failedFactRuns ??= new Set()).add(factRun);
  }
  function observe(p, work, factRun, key) {
    const pending = p.settlingResults ??= new Set();
    const keys = key ? (p.settlingKeys ??= new Set()) : null;
    keys?.add(key);
    const job = work.catch(() => unconfirmed(p, factRun)).finally(() => {
      pending.delete(job);
      keys?.delete(key);
    });
    pending.add(job);
    return job;
  }
  async function recover(projectId) {
    const p = get(projectId);
    while (p.settlingResults?.size) await Promise.all(p.settlingResults);
    if (p.unconfirmedResults === false || freshProjects.has(p) && p.unconfirmedResults !== true) return;
    const previousFailure = p.resultFailure;
    const base = requestDir(projectId);
    const reserved = await pool.transaction(({ index }) => new Map(Object.values(index.reservations)
      .filter(lease => lease.projectId === projectId && lease.kind === 'goal').map(lease => [lease.id, lease.attempt])));
    const files = await store.list(base).catch(e => { if (e.code !== 'ENOENT') throw e; return []; });
    let missing = 0;
    for (const file of files) {
      const key = file.slice(0, -5);
      if (!file.endsWith('.json') || !validKey.test(key) || reserved.has(key) || p.settlingKeys?.has(key)) continue;
      try {
        const request = await store.readJson(base + '/' + file);
        if (request.op !== 'objective' || request.result?.state === 'unconfirmed') continue;
        check(request.projectId === projectId && request.key === key, 'POOL_LEDGER_INVALID');
        await terminal(request);
      } catch { missing++; }
    }
    while (p.settlingResults?.size) await Promise.all(p.settlingResults);
    const factStillPending = p.failedFactRuns && [...reserved.values()].some(id => p.failedFactRuns.has(id));
    if (missing) unconfirmed(p);
    else if (p.resultFailure === previousFailure && !factStillPending) {
      delete p.failedFactRuns;
      p.unconfirmedResults = false;
    }
  }
  function projectEvent(projectId, event) {
    return event.projectId === projectId && ['objective_message', 'fact_accepted'].includes(event.kind);
  }
  function checkOutstanding(projectId, rows) {
    return rows.filter(row => projectEvent(projectId, row.source));
  }
  // A Host selection and its guarded project save must be observed together.
  function withRecipientTools(p, run) {
    const work = (p.recipientTools ?? Promise.resolve()).then(run);
    p.recipientTools = work.then(() => {}, () => {});
    return work;
  }
  async function verifyRecipient(projectId, recipient, event, current) {
    const p = get(projectId);
    const checkCurrent = () => {
      const main = p.meta.main;
      live(p); assertNotSuperseded(p);
      check(current() && p.meta.state === 'ready'
        && main?.privatePool && !p.rebindingMain && main.identityConfirmed === true
        && ['agentId', 'cwd', 'kind', 'sessionId', 'sessionPath'].every(k => main[k] === recipient[k]),
      'MAIN_CONTROL_BINDING_MISMATCH');
    };
    await withRecipientTools(p, async () => {
      checkCurrent();
      // A Host reload can reset the tools without replacing the bound Main.
      let tools;
      try {
        const selected = await bounded(sdk.sessions.getToolSelection({ sessionId: recipient.sessionId }));
        checkCurrent();
        if (matchesMainToolSelection(p.meta.main, selected)) return;
        tools = await bounded(ensureProjectMainGoalTools(sdk, { profiles, binding: p.meta.main }, checkCurrent));
      } catch (cause) {
        checkCurrent();
        throw Object.assign(failure('MAIN_CONTROL_TOOLS_UNCONFIRMED'), { cause });
      }
      checkCurrent();
      if (tools.resynced) await save(p, meta => { meta.main.toolSelection = tools.selection; }, checkCurrent, checkCurrent);
    });
    const valid = await pool.transaction(({ index }) => !!index.grants[projectId]
      && (!event || projectEvent(projectId, event)));
    checkCurrent();
    return valid;
  }
  return { checkOutstanding, verifyRecipient, withRecipientTools, recover,
    settle: (p, receipt) => observe(p, terminal(receipt), null, receipt.key),
    fact: (p, event) => observe(p, registerMainEvent(event), event.runId),
  };
}
