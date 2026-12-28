import { randomUUID } from 'node:crypto';
import { createMainResults } from './main-events.mjs';
import { line } from './messages.mjs';
import { objectiveEvent } from './objective-tools.mjs';
import { strategyText, restoredContext } from './project/roster.mjs';
import { SESSION_PROMPT_BYTES } from './verification-report.mjs';

const fits = text => Buffer.byteLength(text) <= SESSION_PROMPT_BYTES;
const join = (...parts) => parts.filter(Boolean).join('\n\n');
const due = m => m.due.control || m.due.audit;
const reviewPoints = m => ({ control: m.due.control?.at ?? null, audit: m.due.audit?.at ?? null });
const TRANSIENT_DELIVERY_ERRORS = new Set([
  'MAIN_CONTROL_TOOLS_UNCONFIRMED', 'MAIN_CONTROL_TIMEOUT', 'AUTHORITY_TIMEOUT', 'RPC_TIMEOUT', 'APP_HOST_ERROR', 'BUS_REQUEST_ABORTED',
]);

const assignedGroups = researchers => Map.groupBy(researchers.filter(r => r.objectiveId), r => r.objectiveId);
const names = members => members.map(r => r.romanName).join(', ');
const occupied = members => members.reduce((sum, r) => sum + r.reserved, 0);

function overview({ researchers, remaining, capacity }) {
  if (!researchers) return 'Team overview unavailable. Check team.status.';
  const lines = ['Team overview'];
  for (const [id, members] of assignedGroups(researchers)) {
    const groups = Map.groupBy(members, r => r.status);
    const states = Array.from(groups, ([status, group]) => {
      const label = status === 'started' ? 'Researching' : status === 'accepted' ? 'Starting' : status[0].toUpperCase() + status.slice(1);
      return `${label}: ${names(group)}`;
    });
    lines.push(`${id} · ${states.join(' · ')}`);
  }
  const waiting = researchers.filter(r => r.status === 'standby');
  lines.push(`Standby: ${waiting.length} · Capacity occupied: ${occupied(waiting)}`, `Available capacity: ${remaining} / ${capacity}`);
  return lines.join('\n');
}

export function createMainDelivery({ sdk, store, now, active, save, bounded, track, block, check,
  checkBinding, verifyRecipient, collectDue, arm, currentMode, recoveryReadiness,
  workerStopSettled, onStartupKickoffAccepted, refreshDashboardTerminal, checkOutstanding, teamStatus }) {
  function results(p) {
    return p.results ??= createMainResults({ meta: p.meta, store, now });
  }
  function outstanding(p) {
    return results(p).outstanding(checkOutstanding);
  }
  function wanted(p) {
    return active(p) && !p.setupPending && (p.startupPrefix || due(p.meta) || p.wake || p.checkIdle || p.pendingEvents.length > 0);
  }
  // A continuation's own agent_end is not a new idle period.
  function researchChanged(p, activeObjectiveId) {
    if (activeObjectiveId) {
      p.standbyNotified?.delete(activeObjectiveId);
      p.idleKey = null;
      return;
    }
    if (!teamStatus) return;
    p.checkIdle = true;
    kick(p);
  }
  async function reviewFor(projectId, points) {
    let teamOverview = '';
    if (teamStatus) {
      try { teamOverview = overview(await bounded(teamStatus(projectId))); }
      catch { teamOverview = 'Team overview unavailable. Check team.status.'; }
    }
    return objectiveEvent(points.audit != null ? 'strategicReview' : 'researchReview', { teamOverview });
  }
  function announceStandby(p, researchers) {
    const announced = p.standbyNotified ??= new Set();
    let queued = false;
    for (const [objectiveId, group] of assignedGroups(researchers)) {
      // Answering mail delays the first notice but does not begin another standby interval.
      if (announced.has(objectiveId) || !group.every(r => r.status === 'standby' && !r.inFlight)) continue;
      const text = objectiveEvent('objectiveStandby', { objectiveId, title: group[0].assignment,
        members: names(group), occupied: occupied(group) });
      notify(p, { kind: 'objective_message', projectId: p.meta.projectId, objectiveId, eventId: randomUUID(), text });
      announced.add(objectiveId);
      queued = true;
    }
    return queued;
  }
  async function idleKey(p, announce = false) {
    const generation = p.meta.generation;
    let team;
    try { team = await bounded(teamStatus(p.meta.projectId)); }
    catch { return null; }
    const { capacity, remaining, researchers, inFlight } = team;
    if (!active(p, generation)) return null;
    if (announce && researchers && announceStandby(p, researchers)) return null;
    if (!researchers || inFlight) {
      p.idleKey = null;
      return null;
    }
    const key = JSON.stringify([capacity, remaining, researchers.map(r => [r.romanName, r.status, r.objectiveId, r.version])]);
    return key !== p.idleKey && !p.mainBusy && !p.pendingEvents.length ? key : null;
  }
  async function stillIdle(p, main, key) {
    let context;
    try { context = await bounded(sdk.sessions.context({ sessionId: main.sessionId })); }
    catch { return false; }
    return context?.sessionId === main.sessionId && context.isStreaming === false && context.isCompacting === false
      && !context.pendingMessageCount && key === await idleKey(p);
  }
  function notify(p, event, { confirmRegistration = false, confirm } = {}) {
    const { generation } = p.meta;
    const send = event.kind !== 'fact_accepted' && !event.historical && active(p, generation);
    const add = results(p).register(event);
    track(p, add.then(input => {
      if (input && send && active(p, generation)) {
        p.pendingEvents.push({ ...input, generation, confirm });
        if (teamStatus) p.checkIdle = true;
        kick(p);
      }
    }).catch(e => { if (active(p, generation)) return block(p, e); }));
    return confirmRegistration ? add.then(input => input !== false) : true;
  }
  function signal(p, change) {
    if (!active(p)) return false;
    p.pendingEvents.push({ change, generation: p.meta.generation });
    kick(p);
    return true;
  }
  async function confirm(p, identity, input, current) {
    if (!current()) return false;
    await bounded(checkBinding(p));
    if (verifyRecipient && !await bounded(verifyRecipient(p.meta.projectId, identity, input?.row?.source, current))) {
      check(input || !current(), 'MAIN_CONTROL_BINDING_MISMATCH');
      return false;
    }
    if (input?.confirm && !await bounded(input.confirm())) return false;
    return current();
  }
  async function sendToMain(main, text) {
    const receipt = await sdk.sessions.send({ sessionId: main.sessionId, deliverAs: 'steer', text });
    const correct = receipt?.sessionPath === main.sessionPath && (!receipt.sessionId || receipt.sessionId === main.sessionId) &&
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
    // One receipt covers one notification. A concurrent deadline remains due
    // until its own review is sent, and never settles an event from history.
    const { wake, startupPrefix } = p;
    const input = !wake && !startupPrefix ? p.pendingEvents[0] : null;
    if (input && input.generation !== generation) { p.pendingEvents.shift(); return; }
    const row = input?.row;
    const review = !wake && !startupPrefix && !input && due(m);
    let idle;
    if (!wake && !startupPrefix && !input && !review) {
      p.checkIdle = false;
      idle = await idleKey(p, true);
      if (!idle) return;
    }
    // Recorded events remain readable in team.status. A failed delivery must
    // not leave an old report ahead of the next one.
    if (row) p.pendingEvents.shift();
    const confirmed = await confirm(p, main, input, current);
    if (!current()) return;
    if (input && !row) p.pendingEvents.shift();
    if (!confirmed) return;
    const { projectId } = m;
    const points = review ? reviewPoints(m) : { control: null, audit: null };
    const sending = { id: 'send-' + randomUUID(), generation, state: 'pending', invoked: false,
      at: now(), settledAt: null, late: false, points, kind: input || idle ? 'event' : 'review' };
    const complete = !row || fits(input.event.text);
    const body = complete ? input?.event?.text : 'Outstanding events: team.status';
    if (row) await results(p).begin(row, sending, body, complete);
    const previous = m.send;
    const finish = async state => {
      // Once Goal has moved to a replacement Main, a late receipt from the retired Main
      // must never overwrite the new Main's send/lateDelivery fields or race its saves.
      if (m.main.sessionId !== main.sessionId) return;
      if (row && state === 'unknown' && m.send === sending) m.send = previous;
      sending.state = state;
      sending.acceptance = state;
      sending.settledAt = now();
      sending.late = !current();
      if (sending.late) m.lateDelivery = { id: sending.id, generation, state, at: sending.settledAt };
      if (row) await results(p).finish(row, sending, main);
      if (!sending.late && sending.invoked) {
        // A beat is an attempted notification, not a debt for Main. Never
        // consume a newer deadline that arrived while the receipt was pending.
        for (const k of ['control', 'audit']) {
          if (m.due[k]?.generation === generation && m.due[k].at === sending.points[k]) m.due[k] = null;
        }
        if (state === 'accepted' && sending.points.audit != null) m.lastAuditAt = sending.points.audit;
      }
      if (!sending.late && state === 'accepted') {
        if (idle) p.idleKey = idle;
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
      // A delayed Host receipt can settle after the bounded send job has ended.
      if (sending.late) refreshDashboardTerminal(projectId);
    };
    if (!current()) { if (row) await finish('rejected'); return; }
    m.send = sending;
    await save(p);
    let raw;
    try {
      if (!await confirm(p, main, input, current) || !current()) return;
      if (idle && !await stillIdle(p, main, idle)) {
        if (!current()) return;
        m.send = previous;
        return save(p);
      }
      const reviewText = review && await reviewFor(projectId, points);
      if (!current()) return;
      const modeChange = input?.change === 'changedMode';
      const opening = startupPrefix || (wake && join(strategyText(currentMode(projectId)), restoredContext()));
      const text = join(wake && wake !== 'handedOver' && line(wake), opening,
        modeChange && line('changedMode'), modeChange && strategyText(currentMode(projectId)),
        body, reviewText, idle && objectiveEvent('mainContinue'));
      check(text && fits(text), 'MAIN_CONTROL_MESSAGE_TOO_LARGE');
      sending.invoked = true;
      raw = sendToMain(main, text).catch(() => 'unknown');
    } catch (error) {
      if (!sending.invoked && current() && TRANSIENT_DELIVERY_ERRORS.has(error?.code)) {
        if (input && !row) p.pendingEvents.unshift(input);
        if (idle) p.checkIdle = true;
      }
      throw error;
    } finally {
      if (m.main.sessionId === main.sessionId && m.send === sending && !sending.invoked) {
        sending.notSent = true;
        await finish('rejected');
      }
    }
    let receipt;
    try {
      try { receipt = await bounded(raw); }
      catch (error) {
        // A late receipt updates the original event. Never send it again.
        const unknownDone = bounded(finish('unknown'));
        track(p, unknownDone.catch(() => {}).then(() => raw.then(finish)).catch(err => { if (current()) return block(p, err); }));
        await unknownDone;
        if (wake || startupPrefix) throw error;
        return;
      }
      await bounded(finish(receipt));
      if (m.main.sessionId === main.sessionId && (wake || p.startupPrefix) && !sending.late) check(sending.state === 'accepted',
        sending.state === 'rejected' ? 'MAIN_CONTROL_SEND_REJECTED' : 'MAIN_CONTROL_SEND_UNKNOWN');
    } catch (error) {
      if (sending.invoked && error && typeof error === 'object') {
        try { error.afterSendInvoked = true; } catch { /* immutable */ }
      }
      throw error;
    }
  }
  function kick(p) {
    if (p.sendJob || !wanted(p)) return;
    const { generation } = p.meta;
    const first = p.pendingEvents[0], last = p.pendingEvents.at(-1), beat = due(p.meta);
    let waitForWake = false;
    const job = Promise.resolve().then(() => submit(p, generation)).catch(error => {
      if (!active(p, generation)) return;
      if (!error?.afterSendInvoked && TRANSIENT_DELIVERY_ERRORS.has(error?.code)) {
        waitForWake = true;
        return;
      }
      return block(p, error);
    });
    p.sendJob = track(p, job);
    p.sendJobSessionId = p.meta.main?.sessionId ?? null;
    job.finally(() => {
      if (p.sendJob === job) { p.sendJob = null; p.sendJobSessionId = null; }
      refreshDashboardTerminal(p.meta.projectId);
      // Continue with the next queued event or a wake that arrived during preflight.
      if (waitForWake) {
        const more = p.pendingEvents.length && (p.pendingEvents[0] !== first || p.pendingEvents.at(-1) !== last);
        if (!more && due(p.meta) === beat) return;
      }
      if (active(p, generation)) kick(p);
    }).catch(() => {});
  }
  return { notify, signal, kick, outstanding, researchChanged };
}
