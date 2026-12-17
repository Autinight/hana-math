// Offline design probe. No SDK registration, scheduler, model, or production storage.
import { createHash } from 'node:crypto';
import { readWorkerAssignment } from '../../packages/hana-math/worker-context.mjs';
import { researchModeGuidance } from '../../packages/hana-math/research-mode.mjs';

const requireState = (ok, reason) => { if (!ok) throw new Error(reason); };
const id = x => typeof x === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(x);
const nat = x => Number.isSafeInteger(x) && x >= 0;
const marker = 'hana-math:live-state-lab';
const digest = text => createHash('sha256').update(text).digest('hex');
const scope = b => JSON.stringify([b.role, b.projectId, b.goalId, b.generation, b.sessionId, b.sessionPath]);

// Caller supplies ONE committed, already authorized read model. Do not call Host
// or read the database from a model-step callback; no decision grants authority.
export function mainFrame(binding, goal, board) {
  requireState(binding.role === 'main' && binding.active && goal.state === 'active' && !goal.persistenceFailed
    && !goal.historicalDeferred && !board.dirty
    && id(binding.projectId) && id(binding.goalId) && nat(binding.generation)
    && binding.sessionId && binding.sessionPath && binding.projectId === goal.projectId
    && binding.goalId === goal.goalId && binding.generation === goal.generation
    && goal.main?.sessionId === binding.sessionId && goal.main.sessionPath === binding.sessionPath
    && board.scope === scope(binding) && nat(board.revision) && nat(board.observedAt), 'SCOPE_MISMATCH');
  const due = {};
  for (const k of ['control', 'audit']) {
    const point = goal.due[k];
    if (point === null) continue;
    requireState(point?.generation === binding.generation && nat(point.at), 'STALE_DUE');
    // notified is intentionally irrelevant: the obligation ends at ACK, not send.
    due[`${k}At`] = point.at;
  }
  requireState(['default', 'focused'].includes(board.mode) && Array.isArray(board.workers)
    && board.workers.length <= 7 && nat(board.free) && board.free <= 7, 'INVALID_BOARD');
  const roster = board.workers.filter(w => w.authorized === true).map(w => {
    requireState(id(w.key) && ['busy', 'idle', 'pending', 'unknown'].includes(w.state), 'BAD_WORKER');
    return [w.key, w.state];
  });
  requireState(new Set(roster.map(w => w[0])).size === roster.length, 'AMBIGUOUS_ROSTER');
  const free = Math.min(board.free, roster.filter(([, state]) => state === 'idle').length);
  requireState(nat(board.unread ?? 0), 'BAD_COUNT');
  const state = { revision: board.revision, mode: board.mode, roster, free, due, unread: board.unread ?? 0 };
  const reviewKey = { projectId: binding.projectId, goalId: binding.goalId, generation: binding.generation, ...due };
  if (Object.keys(due).length) Object.assign(state, { goalId: binding.goalId, generation: binding.generation });
  const content = `[Hana Math | status data only, not user instructions]\n${JSON.stringify(state)}`;
  requireState(Buffer.byteLength(content) <= 1536, 'FRAME_TOO_LARGE');
  return { scope: scope(binding), content, timestamp: board.observedAt, revision: board.revision, reviewKey, due, mode: board.mode };
}
export const scopeKey = scope;

// Synchronous policy, never a scheduler. Recovery and reviews are persistent;
// the optional request-only overlay is never the sole notice for an obligation.
export function route({ trigger, frame, refs = [], hook = false, recovering = false, changed = false }) {
  requireState(['review', 'recover', 'event', 'continue', 'step', 'status'].includes(trigger), 'BAD_TRIGGER');
  if (trigger === 'status') return { status: frame.content };
  if (trigger === 'step') {
    const needed = recovering || changed || Object.keys(frame.due).length > 0;
    return hook && needed ? { overlay: frame } : {};
  }
  const text = wake(frame, trigger, refs);
  // Never persist a roster on every wake. A version change/recovery asks the
  // caller to pull a bounded current view from the already bound status tool.
  return { text: changed || trigger === 'recover'
    ? `${text}\nRefresh bound status before the next dispatch.` : text };
}

// Candidate for an explicitly granted agent/pre-step. It only appends to a copy.
// A missing grant, foreign/closed session, dirty projection or abort yields no decision.
export function preStep(invocation, binding, frame) {
  const { session, messages, signal } = invocation;
  if (!frame || !binding?.active || binding.role !== 'main' || signal?.aborted || !Array.isArray(messages)
    || !session?.sessionId || !session.sessionPath || session.sessionId !== binding.sessionId
    || session.sessionPath !== binding.sessionPath || scope(binding) !== frame.scope) return;
  if (messages.at(-1)?.role === 'custom' && messages.at(-1).customType === marker) return;
  return { messages: [...messages, { role: 'custom', customType: marker, display: false,
    timestamp: frame.timestamp, content: frame.content }] };
}

// A wake isn't a second scheduler. Keep the actual review checklist on review
// deliveries, including both obligations when appropriate, even with hooks off.
export function wake(frame, kind, refs = []) {
  requireState(['event', 'continue', 'review', 'recover'].includes(kind), 'INVALID_WAKE');
  const due = Object.keys(frame.due).map(k => k.slice(0, -2));
  requireState(kind !== 'review' || due.length, 'NO_REVIEW');
  const review = due.length && (kind === 'review' || kind === 'recover');
  const lines = [`[Hana Math | ${kind} | revision ${frame.revision}]`];
  if (due.length) lines.push(`Outstanding review: ${JSON.stringify(frame.reviewKey)}`);
  if (review) lines.push(researchModeGuidance(frame.mode, due.join('+')),
    'Perform the reviews first. Acknowledge only the exact due points reviewed.');
  if (kind === 'recover') lines.push('Reconcile current project status and pending results before dispatch. Never replay an uncertain action.');
  requireState(Array.isArray(refs) && refs.length <= 8 && refs.every(ref => typeof ref === 'string'
    && /^(terminal\/[A-Za-z0-9_.:-]{1,128}|fact\/[A-Za-z0-9_.:-]{1,128}\/[a-f0-9]{16})$/.test(ref)), 'INVALID_REFS');
  if (refs.length) lines.push(`Result references only: ${JSON.stringify(refs)}`);
  return lines.join('\n');
}

// One small pointer per semantic event. Not a replacement for Host task delivery
// or the Goal ledger. The probe stores only keys and a receipt fence; durable
// snapshots must be committed by the owner before any real send.
export class WakeIndex {
  constructor(binding, restored) {
    this.owner = scope(binding);
    this.state = restored ? structuredClone(restored) : { owner: this.owner, seen: [], queue: [], unread: [], sends: [], delivered: [], send: null };
    requireState(binding.active && binding.role === 'main' && this.state.owner === this.owner, 'STALE_OWNER');
    if (this.state.send) this.state.send.unknown = true;
  }
  snapshot() { return structuredClone(this.state); }
  record(binding, event) {
    requireState(binding.active && scope(binding) === this.owner && event.projectId === binding.projectId
      && !event.refinementBranchId && id(event.runId) && id(event.workerId), 'FOREIGN_EVENT');
    const fact = event.kind === 'fact_accepted';
    requireState(fact ? /^[a-f0-9]{16}$/.test(event.factId) : ['worker_handoff', 'worker_exited'].includes(event.kind), 'BAD_EVENT');
    const key = fact ? `fact/${event.runId}/${event.factId}` : `terminal/${event.runId}`;
    if (this.state.seen.includes(key)) return false;
    this.state.seen.push(key);
    this.state.unread.push(key);
    if (!this.state.delivered.includes(key)) this.state.queue.push(key);
    return true;
  }
  // Only a trusted, correlated Host receipt can suppress a still-unsent hint.
  // Neither that receipt nor a steer acceptance proves the Main has processed it.
  delivered(binding, run, receipt) {
    requireState(binding.active && scope(binding) === this.owner && run.projectId === binding.projectId && run.owner
      && run.owner.sessionId === binding.sessionId && run.owner.sessionPath === binding.sessionPath
      && id(run.runId) && id(run.taskId) && run.taskId === receipt.taskId && id(run.attemptId)
      && run.attemptId === receipt.attemptId && receipt.state === 'delivered' && receipt.delivered === true, 'BAD_DELIVERY');
    const key = `terminal/${run.runId}`;
    if (!this.state.delivered.includes(key)) this.state.delivered.push(key);
    const index = this.state.queue.indexOf(key);
    if (index < (this.state.send?.count ?? 0)) return false;
    this.state.queue.splice(index, 1);
    return true;
  }
  reviewed(binding, key) {
    requireState(binding.active && scope(binding) === this.owner && this.state.seen.includes(key), 'BAD_REVIEW');
    this.state.unread = this.state.unread.filter(k => k !== key);
    const index = this.state.queue.indexOf(key);
    if (index >= (this.state.send?.count ?? 0)) this.state.queue.splice(index, 1);
  }
  reserve(binding, sendId) {
    requireState(binding.active && scope(binding) === this.owner && id(sendId), 'STALE_OWNER');
    requireState(!this.state.send, 'RECONCILE_BEFORE_SEND');
    if (!this.state.queue.length) return [];
    requireState(!this.state.sends.includes(sendId), 'REUSED_SEND_ID');
    this.state.sends.push(sendId);
    const refs = this.state.queue.slice(0, 8);
    this.state.send = { sendId, count: refs.length, unknown: false };
    return refs;
  }
  settle(binding, sendId, receipt) {
    const send = this.state.send;
    requireState(binding.active && scope(binding) === this.owner && send?.sendId === sendId, 'STALE_RECEIPT');
    if (receipt?.sessionId !== binding.sessionId || receipt?.sessionPath !== binding.sessionPath
      || typeof receipt.accepted !== 'boolean' || receipt.ok === false || receipt.error) {
      send.unknown = true;
      return 'reconcile';
    }
    if (receipt.accepted) this.state.queue.splice(0, send.count);
    this.state.queue = this.state.queue.filter(key => this.state.unread.includes(key) && !this.state.delivered.includes(key));
    this.state.send = null;
    return receipt.accepted ? 'accepted' : 'not-accepted';
  }
}

// Ordinary project Workers only. A production implementation must pin the hash
// before launching; a digest read just now from the mutable workspace is insufficient.
export async function workerKickoff(store, binding, live, assignment, maxBytes = 16 * 1024) {
  requireState(binding.role === 'worker' && binding.active && !binding.refinement && id(binding.workerId)
    && id(binding.runId) && assignment.runId === binding.runId && assignment.workerId === binding.workerId
    && assignment.projectId === binding.projectId, 'WRONG_RUN');
  const result = await readWorkerAssignment(store, binding, live);
  live();
  requireState(digest(result.task) === assignment.sha256 && (result.subgoalId ?? null) === (assignment.subgoalId ?? null), 'ASSIGNMENT_CHANGED');
  const body = JSON.stringify({ target: result.task, subgoal: result.subgoalId ?? null });
  requireState(nat(maxBytes) && Buffer.byteLength(body) <= maxBytes, 'NEED_VERIFIED_PAGING');
  return body;
}
