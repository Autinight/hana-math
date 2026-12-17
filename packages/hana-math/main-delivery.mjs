// Private projects have no self-continuation. Inputs serialize only the call
// to sessions.send. A model turn or acknowledgement never owns the send slot.
import { randomUUID } from 'node:crypto';
import { createMainResults, resultBody, rootDelivery } from './main-events.mjs';
import { line } from './messages.mjs';
import { reviewText } from './project/roster.mjs';
import { SESSION_PROMPT_BYTES } from './verification-report.mjs';

const fits = text => Buffer.byteLength(text) <= SESSION_PROMPT_BYTES;
const join = (...parts) => parts.filter(Boolean).join('\n\n');
const due = m => Object.entries(m.due).some(([kind, point]) => point && !point.notified
  && !(m.send?.invoked && m.send.generation === point.generation && m.send.points[kind] === point.at));
const reviewPoints = m => ({ control: m.due.control?.at ?? null, audit: m.due.audit?.at ?? null });

export function reviewFor(meta, mode, combined, points = reviewPoints(meta)) {
  return reviewText(meta.projectId, mode, { generation: meta.generation, goalId: meta.goalId,
    controlAt: points.control, auditAt: points.audit }, { combined });
}

export function createMainDelivery({ sdk, store, now, active, save, bounded, track, block, check,
  checkBinding, verifyRecipient, collectDue, arm, budgetExhausted, currentMode, recoveryReadiness,
  workerStopSettled, onStartupKickoffAccepted, refreshDashboardTerminal, checkOutstanding }) {
  function results(p) {
    return p.results ??= createMainResults({ meta: p.meta, store, now });
  }
  function outstanding(p, full = true) {
    return results(p).outstanding(checkOutstanding, full);
  }
  async function reviewHistory(p) {
    const list = await outstanding(p, false);
    if (!list.length) return '';
    const locators = list.map(r => r.unavailable ?? r.factId ?? `${r.researcher} · Assignment ${r.version}`);
    const text = line('unprocessed') + '\n' + locators.join('\n');
    return Buffer.byteLength(text) <= SESSION_PROMPT_BYTES / 4 ? text
      : line('unprocessed') + '\nmath_team_main status';
  }

  function wanted(p) {
    return active(p) && !p.setupPending && (due(p.meta) || p.wake || p.pendingEvents.length > 0 && !budgetExhausted(p));
  }
  function notify(p, event) {
    if (event.refinement || event.refinementBranchId) return false;
    const { generation } = p.meta;
    const send = !event.historical && active(p, generation);
    const add = results(p).register(event);
    track(p, add.then(input => {
      if (input && send && active(p, generation) && !budgetExhausted(p)) {
        p.pendingEvents.push({ ...input, generation });
        kick(p);
      }
    }).catch(e => { if (active(p, generation)) return block(p, e); }));
    return true;
  }
  function signal(p, change) {
    if (!active(p) || budgetExhausted(p)) return false;
    p.pendingEvents.push({ change, generation: p.meta.generation });
    kick(p);
    return true;
  }
  async function confirm(p, identity, input, generation) {
    if (!active(p, generation) || p.meta.main !== identity) return false;
    await bounded(checkBinding(p));
    if (verifyRecipient && !await bounded(verifyRecipient(p.meta.projectId, identity, input?.row?.source))) {
      check(input || !active(p, generation), 'MAIN_CONTROL_BINDING_MISMATCH');
      return false;
    }
    if (input?.change?.confirm && !await bounded(input.change.confirm())) return false;
    return active(p, generation) && p.meta.main === identity;
  }
  async function sendToMain(main, text) {
    const receipt = await sdk.sessions.send({ sessionId: main.sessionId, text });
    const correct = receipt?.sessionPath === main.sessionPath && receipt.sessionId === main.sessionId &&
      (!receipt.sessionRef || receipt.sessionRef.sessionId === main.sessionId && receipt.sessionRef.sessionPath === main.sessionPath);
    return correct && receipt.accepted === true && receipt.ok !== false && !receipt.error ? 'accepted'
      : correct && receipt.accepted === false ? 'rejected' : 'unknown';
  }

  async function submit(p, generation) {
    const m = p.meta, main = m.main;
    const current = () => active(p, generation) && m.main === main;
    if (!wanted(p) || !current()) return;
    if (p.restartGuard === generation) {
      const readiness = await bounded(recoveryReadiness({ projectId: m.projectId, main: { ...main } }));
      check(readiness?.ready === true, 'MAIN_CONTROL_RECOVERY_NOT_READY');
      check(workerStopSettled(p), 'MAIN_CONTROL_WORKER_STOP_UNCONFIRMED');
      if (!current()) return;
      p.restartGuard = null;
    }
    if (collectDue(p)) { await save(p); await arm(p); }
    if (!wanted(p) || !current()) return;
    // Review obligations do not consume the ordinary event budget. Separately
    // due inputs only share a message when both can actually be delivered.
    const input = !budgetExhausted(p) && !p.wake && !p.startupPrefix ? p.pendingEvents.shift() : null;
    if (input && input.generation !== generation) return;
    const row = input?.row;
    if (!await confirm(p, main, input, generation)) return;
    const root = row && await bounded(rootDelivery(sdk, input.event, main)).catch(() => null);
    const wake = p.wake;
    const needed = () => input || wake || p.startupPrefix || due(m);
    const history = !input && (wake || due(m)) ? await reviewHistory(p) : '';
    if (!current() || !needed()) return;
    const { projectId } = m;
    const sending = { id: 'send-' + randomUUID(), generation, state: 'pending', invoked: false,
      at: now(), settledAt: null, late: false, points: reviewPoints(m), kind: input ? 'event' : 'review' };
    let body = row ? resultBody(input.event) : '';
    let complete = row?.source.kind !== 'fact_accepted' || !!input.event.statement;
    if (row && !fits(body)) {
      body = resultBody(input.event, { fallback: true });
      complete = false;
    }
    if (row) await results(p).begin(row, sending, body, complete, root);
    if (root) return;
    const finish = async state => {
      sending.state = state;
      sending.acceptance = state;
      sending.settledAt = now();
      sending.late = !current();
      if (sending.late) m.lateDelivery = { id: sending.id, generation, state, at: sending.settledAt };
      if (row) await results(p).finish(row, sending, main);
      if (!sending.late && state === 'accepted') {
        for (const k of ['control', 'audit']) if (m.due[k]?.generation === generation && m.due[k].at === sending.points[k]) m.due[k].notified = true;
        p.recoveryReview = false;
        if (wake === p.wake) p.wake = null;
        if (p.startupPrefix) {
          p.startupPrefix = null;
          await onStartupKickoffAccepted?.(projectId);
        }
      }
      p.dashboardSendCommit = sending;
      try { await save(p); }
      finally { if (p.dashboardSendCommit === sending) p.dashboardSendCommit = null; }
    };
    if (!current()) { if (row) await finish('rejected'); return; }
    if (input && m.continuationBudget?.limit > 0) m.continuationBudget.reserved++;
    const previous = m.send;
    m.send = sending;
    await save(p);
    let raw;
    try {
      if (!await confirm(p, main, input, generation) || !current()) return;
      if (!needed()) {
        m.send = previous;
        return save(p);
      }
      const points = reviewPoints(m);
      sending.points = points;
      const modeChange = input?.change === 'changedMode';
      const context = p.startupPrefix || wake || modeChange || points.control != null || points.audit != null
        ? reviewFor(m, currentMode(projectId), !!p.startupPrefix, points) : '';
      let text = join(p.startupPrefix, wake && line(wake), modeChange && line('changedMode'),
        input?.change?.text, context, history, body);
      if (row && !fits(text)) {
        text = body;
        sending.points = { control: null, audit: null };
      }
      check(text && fits(text), 'MAIN_CONTROL_MESSAGE_TOO_LARGE');
      sending.invoked = true;
      raw = track(p, sendToMain(main, text).then(finish, () => finish('unknown')));
    } finally {
      if (m.send === sending && !sending.invoked) {
        sending.notSent = true;
        await finish('rejected');
      }
    }
    try { await bounded(raw); }
    catch (error) {
      if (sending.state === 'pending') await finish('unknown');
      throw error;
    }
    if ((wake || p.startupPrefix) && !sending.late) check(sending.state === 'accepted',
      sending.state === 'rejected' ? 'MAIN_CONTROL_SEND_REJECTED' : 'MAIN_CONTROL_SEND_UNKNOWN');
  }
  function kick(p) {
    if (p.sendJob || !wanted(p)) return;
    const { generation } = p.meta;
    const job = Promise.resolve().then(() => submit(p, generation))
      .catch(error => { if (active(p, generation)) return block(p, error); });
    p.sendJob = track(p, job);
    job.finally(() => {
      if (p.sendJob === job) p.sendJob = null;
      refreshDashboardTerminal(p.meta.projectId);
      if (wanted(p)) kick(p);
    }).catch(() => {});
  }
  return { notify, signal, kick, outstanding };
}
