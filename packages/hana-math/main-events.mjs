// Persist the original event before waking Main. A read or a scheduled review
// never resubmits the event or changes its delivery receipt.
import { createHash } from 'node:crypto';

const sha = text => createHash('sha256').update(text).digest('hex');
const objectiveKey = eventId => sha(JSON.stringify(['objective_message', eventId]));
const valid = value => typeof value === 'string' && value.trim() && value.isWellFormed();
const fact = value => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
function check(ok) {
  if (!ok) throw Object.assign(new Error('Project result record is unavailable.'), { code: 'MAIN_RESULT_UNCONFIRMED' });
}
function keyOf(event) {
  check(valid(event?.projectId) && !event.refinement && !event.refinementBranchId);
  if (event.kind === 'objective_message') {
    check(valid(event.eventId) && valid(event.text) && (event.objectiveId == null || valid(event.objectiveId))
      && (event.runId == null || valid(event.runId)));
    return objectiveKey(event.eventId);
  }
  check(event.kind === 'fact_accepted' && valid(event.runId) && fact(event.factId));
  return sha(JSON.stringify(['fact', event.runId, event.factId]));
}

export function createMainResults({ store, meta, now }) {
  const { projectId, goalId } = meta;
  const base = `research/main-events/${projectId}`;
  const file = id => `${base}/${id}.json`;
  const records = new Map();
  let ready, writes = Promise.resolve();
  function recordValid(r) {
    check(r?.schemaVersion === 1 && r.projectId === projectId && r.goalId === goalId && r.id === keyOf(r.source)
      && r.source.projectId === projectId
      && r.digest === sha(JSON.stringify(r.source)) && Array.isArray(r.attempts)
      && r.attempts.every(a => valid(a.id) && positive(a.generation) && valid(a.sessionId) && valid(a.sessionPath)
        && ['sending', 'accepted', 'rejected', 'unknown'].includes(a.state)));
  }
  async function load() {
    records.clear();
    await store.mkdir(base);
    for (const name of await store.list(base)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      try {
        const row = await store.readJson(base + '/' + name);
        recordValid(row);
        check(id === row.id);
        for (const a of row.attempts) if (a.state === 'sending') a.state = 'unknown';
        records.set(id, row);
      } catch {
        records.set(id, null);
      }
    }
  }
  function transaction(work) {
    const next = writes.then(async () => {
      await (ready ??= load().catch(error => { ready = null; throw error; }));
      return work();
    });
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
    check(event.projectId === projectId);
    const { kind, eventId, runId, objectiveId, text } = event;
    const source = kind === 'objective_message'
      ? { kind, projectId, eventId, ...(runId && { runId }), ...(objectiveId && { objectiveId }), text }
      : { kind, projectId, runId, factId: event.factId };

    return transaction(async () => {
      if (records.has(id)) {
        if (kind === 'objective_message' && records.get(id)?.digest !== sha(JSON.stringify(source))) return false;
        return null;
      }
      const row = { schemaVersion: 1, projectId, goalId, id, source, createdAt: now(),
        digest: sha(JSON.stringify(source)), attempts: [] };
      await put(row);
      return { row, event };
    });
  }
  function begin(r, send, body, complete) {
    return transaction(async () => {
      check(records.get(r.id) === r && !r.attempts.length);
      const attempt = { id: send.id, generation: send.generation, sessionId: meta.main.sessionId,
        sessionPath: meta.main.sessionPath, at: now(), bodyDigest: sha(body), complete,
        state: 'sending' };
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
  async function outstanding(authorize) {
    const recordsAtRead = await transaction(() => [...records.values()]);
    const used = new Set(meta.state === 'completed' ? meta.completion?.factIds : []);
    const entries = recordsAtRead.filter(r => r && !(r.source.kind === 'fact_accepted' && used.has(r.source.factId)))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const allowed = authorize ? await authorize(projectId, entries) : entries;
    const rows = [];
    if (recordsAtRead.includes(null)) rows.push({
      unavailable: 'Some work remains unconfirmed. Check the outstanding runs before assigning more.',
    });
    for (const r of allowed) {
      const e = r.source, attempt = r.attempts.at(-1);
      const receipt = { delivery: attempt?.state ?? 'pending', complete: attempt?.complete ?? false };
      if (e.kind === 'objective_message') {
        const { kind, eventId, objectiveId, text } = e;
        rows.push({ kind, eventId, ...(objectiveId && { objectiveId }), text, ...receipt });
        continue;
      }
      rows.push({ factId: e.factId, ...receipt });
    }
    return rows;
  }
  return { register, begin, finish, outstanding };
}
