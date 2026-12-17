// One record per original Fact or terminal result. Only the scheduler holds
// transient work to send. Loading the records never schedules a replay.
import { createHash } from 'node:crypto';
import { message, line, substitute } from './messages.mjs';
import templates from './messages.generated.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const valid = value => typeof value === 'string' && value.trim() && value.isWellFormed();
const fact = value => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
function check(ok) {
  if (!ok) throw Object.assign(new Error('Project result record is unavailable.'), { code: 'MAIN_RESULT_UNCONFIRMED' });
}
function keyOf(event, stored = false) {
  check(['worker_handoff', 'worker_exited', 'fact_accepted'].includes(event?.kind) && valid(event.runId)
    && !event.refinement && !event.refinementBranchId);
  if (event.kind === 'fact_accepted') {
    check(fact(event.factId));
    return sha(JSON.stringify(['fact', event.runId, event.factId]));
  }
  check(valid(event.romanName) && positive(event.assignmentVersion) && positive(event.capacity)
    && Number.isSafeInteger(event.remaining) && event.remaining >= 0 && event.remaining <= event.capacity);
  if (event.kind === 'worker_handoff') {
    check(['completed', 'blocked', 'needs_split'].includes(event.status)
      && (stored ? /^[a-f0-9]{64}$/.test(event.summaryDigest) : valid(event.summary))
      && Array.isArray(event.factIds) && event.factIds.every(fact) && (event.status !== 'completed' || event.factIds.length));
  } else check(['failed', 'finished'].includes(event.state) && !event.stopRequested);
  return sha(JSON.stringify(['terminal', event.runId]));
}
export function resultBody(event, { fallback = false, historical = false } = {}) {
  keyOf(event);
  if (event.kind === 'fact_accepted') return message('F1', event, fallback || !valid(event.statement) ? 1 : 0);
  const variant = event.kind === 'worker_handoff' ? 0 : 1;
  let template = templates.H1[variant];
  if (!event.subgoalId) template = template.replace('Subgoal {{subgoalId}}\n', '');
  if (historical) template = template.replace('\nAvailable capacity {{remaining}} / {{capacity}}', '');
  if (variant) template = template.replace(' {{confirmedReason}}', '');
  return substitute(template, { ...event, assignmentLabel: 'Assignment ' + event.assignmentVersion,
    terminalState: event.state, factIds: event.factIds?.join(', ') || 'none',
    summary: !fallback ? event.summary : line('partialHandoff', {
      authorizedReadback: line('storedHandoff', { recordLocator: 'math_team_main status' }),
    }) }, 'H1');
}

// The present private root task normally has a small status receipt, so its
// delivery alone cannot replace the text that only becomes final at settlement.
export async function rootDelivery(sdk, source, main) {
  const { taskId, deliveryAttempt, runId } = source;
  if (source.kind === 'fact_accepted' || !valid(taskId) || !valid(deliveryAttempt)) return null;
  const task = await sdk.tasks.get(taskId);
  if (task?.pluginId !== 'hana-math' || task.taskId !== taskId || task.scope !== 'session' || task.delivery !== 'next-step'
    || task.status !== 'completed' || task.parentSessionId !== main.sessionId || task.parentSessionPath !== main.sessionPath
    || task.metadata?.researchRunId !== runId || task.metadata.researchTaskKind !== undefined
    || task.result?.message !== resultBody(source)) return null;
  const d = await sdk.tasks.getDelivery(taskId);
  return d?.state === 'delivered' && d.delivered === true && d.attemptId === deliveryAttempt
    ? { taskId, attemptId: d.attemptId, state: 'delivered' } : null;
}

export function createMainResults({ store, meta, now }) {
  const { projectId, goalId } = meta;
  const base = `research/main-events/${projectId}`;
  const file = id => `${base}/${id}.json`;
  const records = new Map();
  let ready, writes = Promise.resolve();
  function recordValid(r) {
    check(r?.schemaVersion === 1 && r.projectId === projectId && r.goalId === goalId && r.id === keyOf(r.source, true)
      && r.digest === sha(JSON.stringify(r.source)) && Array.isArray(r.attempts)
      && r.attempts.every(a => valid(a.id) && positive(a.generation) && valid(a.sessionId) && valid(a.sessionPath)
        && ['sending', 'accepted', 'delivered', 'rejected', 'unknown'].includes(a.state)));
  }
  async function load() {
    await store.mkdir(base);
    const files = await store.list(base);
    for (const name of files.sort()) {
      if (!name.endsWith('.json')) continue;
      check(/^[a-f0-9]{64}\.json$/.test(name));
      const r = await store.readJson(base + '/' + name);
      recordValid(r);
      check(name === r.id + '.json' && !records.has(r.id));
      // The receipt may have arrived just before a crash. Never guess either
      // delivery or rejection on a new process, and never re-send on load.
      for (const a of r.attempts) if (a.state === 'sending') {
        a.state = 'unknown';
        await store.write(file(r.id), JSON.stringify(r), true);
      }
      records.set(r.id, r);
    }
  }
  function transaction(work) {
    const next = writes.then(async () => { await (ready ??= load()); return work(); });
    writes = next.catch(() => {});
    return next;
  }
  async function put(r) {
    recordValid(r);
    const packet = JSON.stringify(r);
    check(Buffer.byteLength(packet) <= 2 * 1024 * 1024);
    await store.write(file(r.id), packet, true);
    records.set(r.id, r);
  }
  function register(value) {
    const event = structuredClone(value);
    const id = keyOf(event);
    check(!event.projectId || event.projectId === projectId);
    const { statement, summary, ...source } = event;
    if (event.kind === 'worker_handoff') source.summaryDigest = sha(summary);
    // The outgoing text is needed only until this call settles. The durable
    // record keeps the locator and its witness, never a second copy of a proof,
    // statement or handoff.

    return transaction(async () => {
      if (records.has(id)) return null;
      const row = { schemaVersion: 1, projectId, goalId, id, source, createdAt: now(),
        digest: sha(JSON.stringify(source)), attempts: [], processed: null };
      await put(row);
      return { row, event };
    });
  }
  function begin(r, send, body, complete, root) {
    return transaction(async () => {
      check(records.get(r.id) === r && !r.attempts.length && !r.processed);
      const attempt = { id: send.id, generation: send.generation, sessionId: meta.main.sessionId,
        sessionPath: meta.main.sessionPath, at: now(), bodyDigest: sha(body), complete,
        state: root ? 'delivered' : 'sending', ...(root && { root }) };
      await put({ ...r, attempts: [attempt] });
    });
  }
  function finish(r, send, identity) {
    return transaction(async () => {
      const row = records.get(r.id);
      const last = row?.attempts.at(-1);
      check(last && last.id === send.id && last.generation === send.generation
        && last.sessionId === identity.sessionId && last.sessionPath === identity.sessionPath);
      if (!['unknown', 'sending'].includes(last.state)) return;
      await put({ ...row, attempts: [...row.attempts.slice(0, -1),
        { ...last, state: send.state, settledAt: now(), late: send.late, invoked: !!send.invoked }] });
    });
  }
  function completed(completion) {
    return transaction(async () => {
      for (const r of records.values()) {
        if (!r.processed && r.source.kind === 'fact_accepted' && completion.factIds.includes(r.source.factId)) {
          await put({ ...r, processed: { action: 'complete', factId: r.source.factId, at: completion.at } });
        }
      }
    });
  }
  async function outstanding(authorize, full) {
    const entries = await transaction(() => [...records.values()].filter(r => !r.processed)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)));
    const allowed = authorize ? await authorize(projectId, entries) : entries;
    const rows = [];
    for (const r of allowed) {
      const e = r.source, attempt = r.attempts.at(-1);
      const receipt = { delivery: attempt?.state ?? 'pending', complete: attempt?.complete ?? false };
      if (e.kind === 'fact_accepted') { rows.push({ factId: e.factId, ...receipt }); continue; }
      const row = { researcher: e.romanName, version: e.assignmentVersion, ...receipt };
      if (full) {
        if (e.kind === 'worker_exited') row.report = resultBody(e, { historical: true });
        else {
          try {
            const run = await store.readJson(`research/runs/${e.runId}/run.json`);
            check(run.projectId === projectId && run.runId === e.runId && run.workerId === e.workerId
              && run.handoff?.assignmentVersion === e.assignmentVersion && sha(run.handoff.summary) === e.summaryDigest);
            row.report = resultBody({ ...e, summary: run.handoff.summary }, { historical: true });
          } catch { row.unavailable = 'The run ended. Handoff status is unconfirmed.'; }
        }
      }
      rows.push(row);
    }
    return rows;
  }
  return { register, begin, finish, outstanding, completed };
}
