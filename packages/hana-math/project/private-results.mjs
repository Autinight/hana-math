// Durable run records are the authority for a terminal report. Point release
// is a separate prerequisite. A recovered run can supply the original content
// without implying that the previous Main read it.
import { POOL_ROOT } from '../private-pool.mjs';
import { isPrivateWorkerRun } from '../project-workers.mjs';
import { factSections } from '../fact-sections.mjs';
import { runSettlementState } from '../worker-stop-reconciliation.mjs';
import { assertNotSuperseded, check } from './primitives.mjs';

const decision = /^d[0-9a-f]{20}$/;
const validTask = id => typeof id === 'string' && /^run-[0-9a-f-]{36}$/.test(id);
const requestDir = pid => `${POOL_ROOT}/requests/${pid}`;

export function createPrivateResults({ sdk, pool, store, research, get, getGoals, live, bounded, freshProjects }) {
  async function register(projectId, event) {
    check(await getGoals().notifyEvent(projectId, event, { confirmRegistration: true }), 'MAIN_RESULT_UNCONFIRMED');
  }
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
    check(isPrivateWorkerRun(run) && run.projectId === projectId && run.runId === runId
      && run.workerId === person && !run.refinementScope
      && a.id === key && a.membership === snapshot.membership && a.goalId === request.goalId && a.version === version
      && diagnostic?.projectId === projectId && diagnostic.workerId === person && diagnostic.runId === runId
      && runSettlementState(diagnostic) === 'settled' && run.state === diagnostic.state, 'POOL_LEDGER_INVALID');
    const accepted = run.submissions.filter(s => s.state === 'accepted' && run.verifiedFactIds.includes(s.factId));
    for (const { factId } of accepted) {
      if (!/^[a-f0-9]{16}$/.test(factId)) continue;
      const base = `context/projects/${projectId}/shared/fact_graph`;
      let statement;
      try {
        const markdown = await store.read(`${base}/facts/${factId}.md`);
        statement = factSections(new TextDecoder('utf-8', { fatal: true }).decode(markdown), factId).statement;
        try { await store.fileIdentity(`${base}/_revoked/${factId}.md`); continue; }
        catch (e) { if (e.code !== 'ENOENT') continue; }
      } catch { /* The original ID is confirmed. No substitute statement. */ }
      await register(projectId, { kind: 'fact_accepted', projectId, runId, factId, statement, historical });
    }
    if (!h && (run.stopRequested || run.state === 'stopped'
      || accepted.some(s => s.assignmentVersion === version))) return;
    check(!h || h.assignmentVersion === a.version, 'POOL_ASSIGNMENT_INVALID');
    const event = { projectId, runId, taskId: run.taskId, workerId: person, membership: a.membership,
      romanName: a.romanName, assignmentVersion: a.version, historical,
      capacity: result.capacity, remaining: result.remaining, state: run.state,
      ...(h ? { kind: 'worker_handoff', subgoalId: h.subgoalId, status: h.status, factIds: h.factIds, summary: h.summary }
        : { kind: 'worker_exited' }) };
    await register(projectId, event);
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
      if (!file.endsWith('.json') || !decision.test(key) || reserved.has(key) || p.settlingKeys?.has(key)) continue;
      try {
        const request = await store.readJson(base + '/' + file);
        if (request.op !== 'spawn' || request.result?.state !== 'settled') continue;
        check(request.projectId === projectId && request.key === key, 'POOL_LEDGER_INVALID');
        await terminal(request, { historical: true });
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
  function currentName(index, projectId, { workerId, membership }) {
    const members = index.grants[projectId]?.members;
    if (members?.some(m => m.id === workerId && m.membership === membership)) return index.people[workerId].romanName;
  }
  function checkOutstanding(projectId, rows) {
    return pool.transaction(({ index }) => rows.flatMap(row => {
      const { source } = row;
      if (source.kind === 'fact_accepted') return row;
      const romanName = currentName(index, projectId, source);
      if (!romanName) return [];
      return romanName === source.romanName ? row : { ...row, source: { ...source, romanName } };
    }));
  }
  async function verifyRecipient(projectId, recipient, event) {
    const p = get(projectId);
    const checkCurrent = () => {
      const main = p.meta.main;
      live(p); assertNotSuperseded(p);
      check(p.meta.state === 'ready' && p.meta.schemaVersion === 2
        && main?.privatePool && !p.rebindingMain && main.identityConfirmed === true
        && ['agentId', 'cwd', 'kind', 'sessionId', 'sessionPath'].every(k => main[k] === recipient[k]),
      'MAIN_CONTROL_BINDING_MISMATCH');
    };
    checkCurrent();
    const selected = await sdk.sessions.getToolSelection({ sessionId: recipient.sessionId });
    checkCurrent();
    const target = p.meta.main.toolSelection?.resolved;
    check(selected?.sessionId === recipient.sessionId && selected.effective === 'current' && selected.pendingToolNames === null
      && selected.ok !== false && !selected.error && Array.isArray(selected.toolNames) && Array.isArray(target)
      && target.length > 0 && selected.toolNames.length === target.length && target.every(n => selected.toolNames.includes(n)),
    'MAIN_CONTROL_TOOLS_UNCONFIRMED');
    const valid = await pool.transaction(({ index }) => !!index.grants[projectId]
      && (!event || event.kind === 'fact_accepted' || currentName(index, projectId, event) === event.romanName));
    checkCurrent();
    return valid;
  }
  return { checkOutstanding, verifyRecipient, recover,
    settle: (p, receipt) => observe(p, terminal(receipt), null, receipt.key),
    fact: (p, event) => observe(p, register(event.projectId, event), event.runId),
  };
}
