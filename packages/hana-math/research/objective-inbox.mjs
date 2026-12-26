import { randomUUID } from 'node:crypto';
import { ACTIVE, check, pathOf } from './primitives.mjs';
import { SESSION_PROMPT_BYTES } from '../verification-report.mjs';

import { objectiveEvent } from '../objective-tools.mjs';

const standby = objectiveEvent('wake');
const continuation = objectiveEvent('continue');
const open = r => ACTIVE.has(r.meta.state) && !r.meta.finalizing && !r.meta.stopRequested && !r.controller.signal.aborted;

// Only the controlled session's consumer opens turns. A producer addresses the
// original run, never a researcher name that could now belong to another job.
export function createObjectiveInbox({ runs, store, persist }) {
  async function deliver(projectId, runId, text, { roster = false } = {}) {
    const r = runs.get(runId);
    if (r?.meta.projectId !== projectId || !r.meta.privateAssignment?.objectiveId || !open(r)) return false;
    check(typeof text === 'string' && text.trim() && Buffer.byteLength(`${standby}\n\n${text}`) <= SESSION_PROMPT_BYTES,
      'WORKER_MESSAGE_INVALID');
    // A joining Worker will read its current team when opening. An earlier
    // roster snapshot would be stale and could trigger an extra standby turn.
    if (roster && !r.meta.replacesRunId && !r.meta.sessions.length && r.meta.phase !== 'working') return true;
    const id = randomUUID();
    // Keep concurrent roster and guidance writes in arrival order, including
    // the file write before each durable inbox append.
    const queued = (r.inboxWrite ?? Promise.resolve()).then(async () => {
      if (!open(r)) return false;
      await store.write(pathOf(r, `inbox/${id}.txt`), text);
      if (!open(r)) return false;
      await persist(r, { commit: meta => meta.inbox.push(id) });
      r.wakeDelay?.();
      return open(r);
    });
    r.inboxWrite = queued.catch(() => {});
    return queued;
  }
  async function wait(r) {
    const { meta, controller: { signal } } = r;
    if (open(r) && meta.standbyReason && !meta.inbox.length) {
      await new Promise(resolve => {
        function wake() {
          signal.removeEventListener('abort', wake);
          delete r.wakeDelay;
          resolve();
        }
        r.wakeDelay = wake;
        signal.addEventListener('abort', wake, { once: true });
      });
    }
  }
  async function next(r, opening, queued) {
    const { meta } = r;
    if (!opening) await wait(r);
    if (!open(r)) return null;
    let text = [opening, meta.standbyReason && standby].filter(Boolean).join('\n\n');
    let count = 0;
    for (const id of queued ?? meta.inbox) {
      const body = (await store.read(pathOf(r, `inbox/${id}.txt`))).toString('utf8');
      const combined = text ? `${text}\n\n${body}` : body;
      if (Buffer.byteLength(combined) > SESSION_PROMPT_BYTES) break;
      text = combined;
      count++;
    }
    if (!open(r)) return null;
    return reserve(r, text || continuation, count, opening);
  }
  // One consumer owns the send intent. A lost receipt leaves the exact input
  // available for reconciliation; only confirmed sends consume queued messages.
  async function reserve(r, text, count, feedback) {
    check(!r.meta.sendingInput, 'WORKER_DELIVERY_UNCONFIRMED');
    if (!count && !feedback) return { text };
    await persist(r, { commit: m => { m.sendingInput = { count, ...(feedback && { feedback }) }; } });
    const finish = consumed => persist(r, { commit: m => {
      m.inbox.splice(0, consumed);
      delete m.sendingInput;
    } });
    return { text, accepted: () => finish(count), cancel: () => finish(0) };
  }
  return { deliver, next, wait, feedback: (r, text) => reserve(r, text, 0, text) };
}
