import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { horizonProject } from './sources.mjs';
import { createContextStore } from '../context-service.mjs';
import { authorIdentity, authorKey, isOperator } from './actors.mjs';
import { horizonOutcome } from '../tool-metrics.mjs';

const pending = new Map();

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' && value.trim().length > 0;
function failure(code = 'HORIZONS_DIALOGUE_DENIED') {
  return Object.assign(new Error(code), { code });
}
function requireThat(ok, code) { if (!ok) throw failure(code); }
function file(requestId) {
  requireThat(typeof requestId === 'string' && /^hd-[a-f0-9]{64}$/.test(requestId));
  return `horizons/dialogue/${requestId}.json`;
}
function parseRequest(record, requestId) {
  requireThat(record?.requestId === requestId);
  const actor = authorIdentity(record.actor);
  requireThat(record.schemaVersion === 2 && actor);
  return { ...record, actor };
}
function sameAuthor(record, actor) {
  requireThat(isDeepStrictEqual(record.actor, authorIdentity(actor)));
}
function sameMain(record, target) {
  target.assertCurrent();
  requireThat(record.projectId === target.projectId && record.mainSessionId === target.sessionId
    && record.mainAgentId === target.agentId);
}
const unfinished = ['pending', 'running', 'paused', 'blocked', 'recovering'];
const stopped = ['failed', 'canceled', 'aborted'];
function ownTask(task, record, allowed = ['pending', 'running']) {
  requireThat(task?.scope === 'session' && task.delivery === 'next-step' && task.pluginId === 'hana-math'
    && task.metadata?.kind === 'horizons-reply' && task.metadata.requestId === record.requestId && task.metadata.projectId === record.projectId
    && text(task.taskId) && task.taskId === record.taskId && text(task.parentSessionId)
    && task.parentSessionId === record.callerSessionId && text(task.parentSessionPath) && digest(task.parentSessionPath) === record.caller
    && allowed.includes(task.status));
}
async function cancelRequest(sdk, record) {
  const task = await sdk.tasks.get(record.taskId);
  ownTask(task, record, [...unfinished, 'completed', ...stopped]);
  if (!unfinished.includes(task.status)) return task.status;
  const result = await sdk.tasks.cancel(record.taskId, 'Research Horizons request retired.');
  requireThat(result?.taskId === record.taskId && result.status === 'canceled');
  return result.status;
}

// One queue per request for sends, replies, check reconciliation and retirement.
function serialize(sdk, requestId, run) {
  const key = `${sdk.dataDir}/${file(requestId)}`;
  const result = (pending.get(key) ?? Promise.resolve()).then(run);
  const tail = result.then(release, release);
  function release() { if (pending.get(key) === tail) pending.delete(key); }
  pending.set(key, tail);
  return result;
}

// Only after a binding or Main change is durable. A failed cleanup cannot undo it.
export async function retireHorizonTasks(sdk, retired) {
  const store = createContextStore(sdk.dataDir);
  const tasks = await sdk.tasks.list({ scope: 'own' });
  let settled = true;
  for (const task of tasks) {
    if (task?.metadata?.kind !== 'horizons-reply' || !unfinished.includes(task.status)) continue;
    try {
      const { requestId } = task.metadata;
      await serialize(sdk, requestId, async () => {
        const record = parseRequest(await store.readJson(file(requestId)), requestId);
        if (!retired(record)) return;
        ownTask(task, record, unfinished);
        await cancelRequest(sdk, record);
      });
    } catch { settled = false; }
  }
  return settled;
}

export function replyNotice(requestId) {
  return { requestId, status: 'replied', next: 'A reply was recorded. Use math_horizons_contact with action check and the supplied requestId in this session.' };
}

function message({ actor, mode, requestId }, body) {
  const sender = actor.role === 'director' ? 'Director' : 'Operator';
  const instruction = mode === 'discussion' ? 'Discussion: Answer without changing the research plan.'
    : "Instruction: Act within the project's authority and report what you did or could not do.";
  return `${sender} · ${requestId}\n${instruction}\n${body}`;
}

// A followUp receipt proves acceptance only. On an explicit check, only the
// Host-stamped incoming letter (not chat mentioning the ID) proves arrival.
async function received(sdk, record) {
  if (!record.messageDigest || !sdk.sessions.entries) return false;
  try {
    const tree = await sdk.sessions.entries({ sessionId: record.mainSessionId, scope: 'own' });
    return tree.sessionId === record.mainSessionId && tree.entries.some(({ message }) => {
      if (message?.role !== 'user' || message.origin?.kind !== 'agent' || message.origin.agentName !== 'hana-math') return false;
      const content = message.content;
      const body = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' ? content[0].text : content;
      return text(body) && digest(body) === record.messageDigest;
    });
  } catch { return false; } // Absent evidence is not a failed send.
}

// Keep the original acceptance and any saved reply for replay checks, but
// never report an aborted request as an active request or a successful reply.
function requestStatus(record) {
  return record.settlement === 'aborted' && ['accepted', 'unconfirmed', 'replied'].includes(record.status)
    ? 'aborted' : record.status;
}

function requestState(record) {
  const { status, settlement } = record;
  return { status: requestStatus(record),
    acceptance: record.acceptance ?? (status === 'accepted' || status === 'failed' ? status : 'unconfirmed'),
    requestDelivery: record.requestDelivery ?? (status === 'replied' ? 'delivered' : 'unconfirmed'),
    ...(settlement && { settlement }) };
}

// Record transitions, not snapshots: repeated checks and retries must not
// count the same delivered letter or completed task again.
function outcome(record, previous = {}) {
  return {
    ...(record.acceptance !== previous.acceptance && { acceptance: record.acceptance }),
    ...(record.requestDelivery !== previous.requestDelivery && { requestDelivery: record.requestDelivery }),
    ...(requestStatus(record) === 'replied' && previous.status !== 'replied' && { reply: 'replied' }),
    ...(record.settlement !== previous.settlement && { settlement: record.settlement }),
  };
}

export function createHorizonDialogue({ sdk, projects, access }) {
  const store = createContextStore(sdk.dataDir);
  async function load(requestId) {
    try {
      return parseRequest(await store.readJson(file(requestId)), requestId);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  const save = record => store.write(file(record.requestId), JSON.stringify(record), true);

  const locked = (requestId, run) => serialize(sdk, requestId, run);

  async function replyStatus(record) {
    let delivery = 'unconfirmed';
    try {
      const receipt = await sdk.tasks.getDelivery?.(record.taskId);
      if (receipt?.delivered === true) delivery = 'delivered';
      else if (receipt?.state && receipt.state !== 'delivered') delivery = receipt.state;
    } catch { /* Reading a saved reply does not require a live notification. */ }
    return { settlement: record.settlement, delivery };
  }

  async function view(record, guard, previous) {
    const { requestId, projectId, mode, taskId, actor, mainAgentId, mainSessionId } = record;
    const answer = record.status === 'replied' ? { reply: record.reply, ...await replyStatus(record) } : {};
    requireThat(await guard() !== false);
    return { requestId, projectId, mode, ...requestState(record), taskId, [`${actor.role}AgentId`]: actor.agentId, mainAgentId, mainSessionId,
      ...(record.failureStage && { failureStage: record.failureStage }),
      [horizonOutcome]: outcome(record, previous),
      ...(mode === 'instruction' && { execution: 'unconfirmed' }),
      ...(record.cleanupPending && { cleanupPending: true }), ...answer };
  }

  // Host tool contexts may omit sessionId. A reused path is not the original requester.
  async function callerSession(context) {
    const { sessionPath, sessionId } = context;
    const info = await sdk.sessions.get({ scope: 'all', sessionPath });
    const row = info?.session;
    requireThat(info?.ok !== false && !info?.error && row?.path === sessionPath && text(row.sessionId)
      && (sessionId == null || sessionId === row.sessionId) && row.ownerPluginId !== 'hana-math'
      && Object.hasOwn(row, 'ownerPluginId') && (row.lifecycle === undefined || row.lifecycle === 'active'));
    return row.sessionId;
  }

  async function reconcileReply(record, notice) {
    const task = await sdk.tasks.get(record.taskId);
    ownTask(task, record, ['pending', 'running', 'completed', ...stopped]);
    if (task.status === 'completed') requireThat(isDeepStrictEqual(task.result, notice));
    if (!unfinished.includes(task.status)) record.settlement = task.status;
  }

  async function settleFailure(record) {
    try {
      // A create failure can follow Host persistence. Never repeat create or
      // trust an unbound receipt; clean up only one exact owned task.
      if (!record.taskId) {
        const tasks = await sdk.tasks.list({ scope: 'own' });
        const matches = tasks.filter(t => t.metadata?.kind === 'horizons-reply' && t.metadata.requestId === record.requestId);
        if (matches.length === 0) {
          // Confirmed no Host task was created for this request; clear cleanupPending instead of stranding it.
          delete record.cleanupPending;
          delete record.settlement;
          return;
        }
        requireThat(matches.length === 1);
        const [match] = matches;
        ownTask(match, { ...record, taskId: match.taskId }, [...unfinished, ...stopped]);
        record.taskId = match.taskId;
      }
      const task = await sdk.tasks.get(record.taskId);
      ownTask(task, record, [...unfinished, ...stopped]);
      const done = unfinished.includes(task.status)
        ? await sdk.tasks.fail(record.taskId, 'Research Horizons request not sent.') : task;
      requireThat(done?.taskId === record.taskId && stopped.includes(done.status));
      record.settlement = done.status;
      delete record.cleanupPending;
    } catch { record.cleanupPending = true; record.settlement = 'unconfirmed'; }
  }

  async function inspect(record, actor, context, guard, fingerprint) {
    requireThat(record && text(context?.sessionPath) && record.caller === digest(context.sessionPath)
      && record.callerSessionId === await callerSession(context));
    if (isOperator(record.actor) && actor?.role === 'director') {
      actor = await projects.authorizeOperator(context);
    }
    sameAuthor(record, actor);
    const projectLive = await horizonProject(sdk.dataDir, record.projectId);
    if (!projectLive) {
      if (fingerprint) throw failure();
      const previous = { ...record };
      if (record.status === 'retired') return view(record, guard, previous);
      if (record.status === 'replied') {
        if (record.settlement === 'unconfirmed') {
          await reconcileReply(record, replyNotice(record.requestId)).catch(() => {});
          if (record.settlement !== previous.settlement) await save(record);
        }
        return view(record, guard, previous);
      }
      if (record.status === 'failed') {
        if ((record.taskId || record.cleanupPending) && !stopped.includes(record.settlement)) {
          await settleFailure(record);
          await save(record);
        }
        return view(record, guard, previous);
      }
      if (!['accepted', 'unconfirmed'].includes(record.status) || !record.taskId) throw failure();
      record.status = 'retired';
      try { record.settlement = await cancelRequest(sdk, record); await save(record); }
      catch { record.cleanupPending = true; }
      return view(record, guard, previous);
    }
    if (fingerprint) requireThat(record.fingerprint === fingerprint, 'HORIZONS_IDEMPOTENCY_CONFLICT');
    const previous = { ...record };
    if (record.status === 'replied' && record.settlement === 'unconfirmed') {
      await reconcileReply(record, replyNotice(record.requestId)).catch(() => {});
      if (record.settlement !== previous.settlement) await save(record);
    } else if (record.status === 'failed' && (record.taskId || record.cleanupPending) && !stopped.includes(record.settlement)) {
      await settleFailure(record);
      await save(record);
    } else if (['accepted', 'unconfirmed'].includes(record.status) && record.taskId) {
      let current = null;
      try { current = await projects.horizonTarget(record.projectId); }
      catch (err) {
        const terminal = ['PROJECT_NOT_FOUND', 'PROJECT_SUPERSEDED_READONLY', 'SESSION_NOT_FOUND', 'NOT_FOUND'].includes(err?.code)
          || (err?.code === 'SESSION_INFO_INVALID' && err?.sessionInfoReason === 'get.missing');
        if (fingerprint || !terminal) throw err;
        // Project superseded/archived/unavailable: retire the dangling dialogue task cleanly on check.
        record.status = 'retired';
        try { record.settlement = await cancelRequest(sdk, record); await save(record); }
        catch { record.cleanupPending = true; }
      }
      if (current && (current.sessionId !== record.mainSessionId || current.agentId !== record.mainAgentId)) {
        record.status = 'retired';
        try { record.settlement = await cancelRequest(sdk, record); await save(record); }
        catch { record.cleanupPending = true; } // Retry cleanup on the next explicit check.
      } else if (current && !fingerprint) {
        // The Host can stop a session task even while both principals remain current.
        if (!record.settlement) {
          const task = await sdk.tasks.get(record.taskId);
          ownTask(task, record, [...unfinished, ...stopped]);
          if (stopped.includes(task.status)) record.settlement = task.status;
        }
        if (!record.requestDelivery && await received(sdk, record)) record.requestDelivery = 'delivered';
        current.assertCurrent();
        if (record.requestDelivery !== previous.requestDelivery || record.settlement !== previous.settlement) await save(record);
      }
    }
    return view(record, guard, previous);
  }

  async function check(actor, { requestId }, context, guard) {
    return locked(requestId, async () => inspect(await load(requestId), actor, context, guard));
  }

  async function ask(rawActor, input, context, guard) {
    const actor = authorIdentity(rawActor);
    requireThat(actor && text(context?.callToken) && text(context.sessionPath) && text(input.body) && text(input.idempotencyKey)
      && ['discussion', 'instruction'].includes(input.mode) && (isOperator(actor) || typeof access?.withBinding === 'function'));
    const requestId = `hd-${digest(authorKey(actor, input.idempotencyKey))}`;
    return locked(requestId, () => send(requestId, actor, input, context, guard));
  }

  async function send(requestId, actor, { projectId, mode, body }, context, guard) {
    requireThat(await guard() !== false);
    const fingerprint = digest([projectId, mode, body]);
    const existing = await load(requestId);
    if (existing) return { ...await inspect(existing, actor, context, guard, fingerprint), idempotentReplay: true };
    requireThat(typeof sdk.sessions?.send === 'function'
      && ['create', 'get', 'complete', 'fail'].every(key => typeof sdk.tasks?.[key] === 'function'),
      'HORIZONS_UNAVAILABLE');
    const target = await projects.horizonTarget(projectId);
    const record = { schemaVersion: 2, requestId, fingerprint, projectId, mode, actor,
      mainSessionId: target.sessionId, mainAgentId: target.agentId,
      callerSessionId: await callerSession(context), caller: digest(context.sessionPath),
      taskId: null, status: 'unconfirmed' };
    // Reserve before either Host effect. A crash or ambiguous send never authorizes a replay.
    await store.write(file(requestId), JSON.stringify(record));
    let stage = 'authority';
    try {
      requireThat(await guard() !== false);
      sameMain(record, target);
      stage = 'task_create';
      const task = await sdk.tasks.create({ scope: 'session', callToken: context.callToken, delivery: 'next-step',
        label: 'Research Horizons: Main reply', metadata: { kind: 'horizons-reply', requestId, projectId } });
      stage = 'task_binding';
      const bound = { ...record, taskId: task?.taskId };
      ownTask(task, bound);
      Object.assign(record, bound);
      const letter = message(record, body);
      record.messageDigest = digest(letter);
      await save(record);
      stage = 'reply_tools';
      requireThat(await projects.prepareHorizonReply(target), 'HORIZONS_UNAVAILABLE');
      stage = 'task_binding';
      ownTask(await sdk.tasks.get(record.taskId), record);
      stage = 'authority';
      const current = await projects.horizonTarget(projectId);
      requireThat(await guard() !== false);
      sameMain(record, current);
      stage = 'send';
      const sent = await sdk.sessions.send({ sessionId: current.sessionId, deliverAs: 'followUp', text: letter });
      if (sent?.accepted === true && sent.ok !== false && !sent.error && (sent.sessionId == null || sent.sessionId === current.sessionId)
        && (sent.sessionRef == null || sent.sessionRef.sessionId === current.sessionId)) record.status = 'accepted';
      else if (sent?.accepted === false) record.status = 'failed';
    } catch {
      if (stage !== 'send') record.status = 'failed';
    }
    record.acceptance = record.status;
    if (record.status !== 'accepted') record.failureStage = stage;
    if (record.status === 'failed') record.requestDelivery = 'not_sent';
    await save(record);
    if (record.status === 'failed' && (record.taskId || stage === 'task_create' || stage === 'task_binding')) {
      await settleFailure(record);
      await save(record);
    }
    return view(record, guard);
  }

  async function reply(target, { requestId, body }, context) {
    const initial = await load(requestId);
    requireThat(initial && text(body));
    sameMain(initial, target);
    if (isOperator(initial.actor)) return locked(requestId, () => deliver(initial.actor));
    return access.withBinding(initial.actor.revision, (actor, guard) => locked(requestId, () => deliver(actor, guard)));

    async function deliver(author, guard) {
      const record = await load(requestId);
      requireThat(record && record.taskId && ['accepted', 'unconfirmed', 'replied'].includes(record.status));
      sameAuthor(record, author);
      sameMain(record, target);
      async function recheck() {
        sameMain(record, await projects.horizonMain(record.projectId, context));
        if (author.role === 'director') requireThat(await guard() !== false);
        target.assertCurrent();
      }
      // Only a content-free notice may be queued. The original caller rechecks access on retrieval.
      const notice = replyNotice(requestId), previous = { ...record };
      if (record.status === 'replied') {
        requireThat(record.reply === body, 'HORIZONS_IDEMPOTENCY_CONFLICT');
        if (record.settlement === 'unconfirmed') await reconcileReply(record, notice);
      } else {
        const task = await sdk.tasks.get(record.taskId);
        ownTask(task, record, ['pending', 'running', 'aborted']);
        record.requestDelivery = 'delivered';
        if (task.status === 'aborted' || record.settlement === 'aborted') record.settlement = 'aborted';
        else Object.assign(record, { status: 'replied', reply: body, settlement: 'unconfirmed' });
        if (record.settlement !== previous.settlement || record.requestDelivery !== previous.requestDelivery) {
          await store.writeGuarded(file(requestId), JSON.stringify(record), { guard: target.assertCurrent, recheck });
        }
      }
      await recheck();
      if (record.settlement === 'unconfirmed') {
        try {
          const done = await sdk.tasks.complete(record.taskId, notice);
          requireThat(done?.taskId === record.taskId && done.status === 'completed'
            && (done.result === undefined || isDeepStrictEqual(done.result, notice)));
          record.settlement = 'completed';
        } catch {
          // An acknowledgement may be lost after commit. Do not settle a terminal task twice.
          await reconcileReply(record, notice).catch(() => {});
        }
      }
      if (record.status === 'replied' && record.settlement !== 'unconfirmed' && previous.settlement !== record.settlement) await save(record);
      if (requestStatus(record) === 'aborted') {
        return { requestId, ...requestState(record), [horizonOutcome]: outcome(record, previous) };
      }
      return { requestId, status: 'replied', requestDelivery: 'delivered', ...await replyStatus(record),
        ...(previous.status === 'replied' && { idempotentReplay: true }), [horizonOutcome]: outcome(record, previous) };
    }
  }

  async function main(input, context) {
    requireThat(input.action === 'reply', 'HORIZONS_INVALID_INPUT');
    const target = await projects.horizonMain(input.projectId, context);
    try { return await reply(target, input, context); }
    catch (error) {
      if (error.code === 'HORIZONS_IDEMPOTENCY_CONFLICT') throw error;
      throw failure();
    }
  }
  return { main, ask, check };
}
