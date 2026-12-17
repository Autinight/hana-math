// Durable run records are the authority for a terminal report. Point release
// is a separate prerequisite. A recovered run can supply the original content
// without implying that the previous Main read it.
import { POOL_ROOT } from '../private-pool.mjs';
import { factSections } from '../fact-sections.mjs';
import { runSettlementState } from '../worker-stop-reconciliation.mjs';
import { assertNotSuperseded, check } from './primitives.mjs';

const decision = /^d[0-9a-f]{20}$/;
const validTask = id => typeof id === 'string' && /^run-[0-9a-f-]{36}$/.test(id);
const requestDir = pid => `${POOL_ROOT}/requests/${pid}`;

export function createPrivateResults({ sdk, pool, store, research, get, getGoals, live, bounded }) {
  async function terminal(request, { historical = false } = {}) {
    const { projectId, attempt: runId, version, person, result, snapshot, key } = request;
    if (result?.state !== 'settled' || snapshot.kind !== 'goal') return;
    check(decision.test(key) && snapshot.id === key && validTask(runId) && runId === snapshot.attempt &&
      snapshot.projectId === projectId && snapshot.person === person && Number.isSafeInteger(version), 'POOL_LEDGER_INVALID');
    const path = `research/runs/${runId}/run.json`;
    const [run, diagnostic] = await Promise.all([store.readJson(path),
      typeof research.readProjectWorkerDiagnostic === 'function' ? bounded(research.readProjectWorkerDiagnostic(projectId, runId))
        : research.projectWorkerDiagnostic(projectId, runId)]);
    const a = run.privateAssignment, h = run.handoff;
    check(run.projectId === projectId && run.mode === 'project-worker' && run.runId === runId
      && run.workerId === person && a?.person === person && a?.attempt === runId && !run.refinementScope
      && a.id === key && a.membership === snapshot.membership && a.goalId === request.goalId
      && diagnostic?.projectId === projectId && diagnostic.workerId === person && diagnostic.runId === runId
      && runSettlementState(diagnostic) === 'settled' && run.state === diagnostic.state, 'POOL_LEDGER_INVALID');
    if (historical) {
      for (const sub of run.submissions.filter(s => s.state === 'accepted' && run.verifiedFactIds.includes(s.factId))) {
        const factId = sub.factId;
        if (!/^[a-f0-9]{16}$/.test(factId)) continue;
        const base = `context/projects/${projectId}/shared/fact_graph`;
        let statement;
        try {
          const markdown = await store.read(`${base}/facts/${factId}.md`);
          statement = factSections(new TextDecoder('utf-8', { fatal: true }).decode(markdown), factId).statement;
          try { await store.fileIdentity(`${base}/_revoked/${factId}.md`); continue; }
          catch (e) { if (e.code !== 'ENOENT') continue; }
        } catch { /* The original ID is confirmed. No substitute statement. */ }
        getGoals().notifyEvent(projectId, { kind: 'fact_accepted', projectId, runId, factId, statement, historical: true });
      }
    }
    if (!h && (run.stopRequested || !['finished', 'failed'].includes(run.state))) return;
    check(a.version === run.assignmentVersion && (!h || h.assignmentVersion === a.version), 'POOL_ASSIGNMENT_INVALID');
    const event = { projectId, runId, taskId: run.taskId, workerId: person, membership: a.membership,
      romanName: a.romanName, assignmentVersion: a.version, historical,
      capacity: result.capacity, remaining: result.remaining, state: run.state,
      ...(h ? { kind: 'worker_handoff', subgoalId: h.subgoalId, status: h.status, factIds: h.factIds, summary: h.summary }
        : { kind: 'worker_exited' }) };
    getGoals().notifyEvent(projectId, event);
  }
  async function recover(projectId) {
    const base = requestDir(projectId);
    const files = await store.list(base).catch(e => { if (e.code !== 'ENOENT') throw e; return []; });
    const settled = await pool.transaction(async ({ index }) => {
      const pending = [];
      for (const file of files) {
        const key = file.slice(0, -5);
        if (!file.endsWith('.json') || !decision.test(key) || index.reservations[key]) continue;
        const request = await store.readJson(base + '/' + file);
        if (request.op !== 'spawn' || request.result?.state !== 'settled') continue;
        check(request.projectId === projectId && request.key === key, 'POOL_LEDGER_INVALID');
        pending.push(request);
      }
      return pending;
    });
    let missing = 0;
    for (const request of settled) {
      // A missing original cannot attest to a handoff or an exit. Other
      // runs, accounting and authorised reads remain independently usable.
      try { await terminal(request, { historical: true }); } catch { missing++; }
    }
    return missing;
  }
  function authorized(index, projectId, row) {
    const grant = index.grants[projectId];
    return grant?.members.some(m => m.id === row.workerId && m.membership === row.membership
      && index.people[m.id]?.romanName === row.romanName);
  }
  async function checkOutstanding(projectId, rows) {
    return pool.transaction(async ({ index }) => rows.filter(({ source }) =>
      source.kind === 'fact_accepted' || authorized(index, projectId, source)));
  }
  async function verifyRecipient(projectId, recipient, event) {
    const p = get(projectId), main = p.meta.main;
    const checkCurrent = () => {
      live(p); assertNotSuperseded(p);
      check(p.meta.state === 'ready' && p.meta.schemaVersion === 2 && p.meta.main === main
        && main?.privatePool && !p.rebindingMain && main.identityConfirmed === true
        && ['agentId', 'cwd', 'kind', 'sessionId', 'sessionPath'].every(k => main[k] === recipient[k]),
      'MAIN_CONTROL_BINDING_MISMATCH');
    };
    checkCurrent();
    const selected = await sdk.sessions.getToolSelection({ sessionId: main.sessionId });
    const target = main.toolSelection?.resolved;
    check(selected?.sessionId === main.sessionId && selected.effective === 'current' && selected.pendingToolNames === null
      && selected.ok !== false && !selected.error && Array.isArray(selected.toolNames) && Array.isArray(target)
      && target.length > 0 && selected.toolNames.length === target.length && target.every(n => selected.toolNames.includes(n)),
    'MAIN_CONTROL_TOOLS_UNCONFIRMED');
    const valid = await pool.transaction(async ({ index }) => !!index.grants[projectId]
      && (!event || event.kind === 'fact_accepted' || authorized(index, projectId, event)));
    checkCurrent();
    return valid;
  }
  return { terminal, checkOutstanding, verifyRecipient, recover };
}
