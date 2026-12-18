import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { substitute } from '../messages.mjs';
import templates from '../messages.generated.mjs';
import { createContextStore } from '../context-service.mjs';
import { authorIdentity, authorKey, isOperator } from './actors.mjs';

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
  if (record.schemaVersion === 1) {
    const { directorAgentId, directorSessionId, revision, ...rest } = record;
    record = { ...rest, schemaVersion: 2, callerSessionId: directorSessionId,
      actor: { role: 'director', agentId: directorAgentId, revision } };
  }
  const actor = authorIdentity(record.actor);
  requireThat(record.schemaVersion === 2 && actor);
  const { delivery, ...request } = record;
  if (delivery !== undefined) request.settlement = delivery;
  return { ...request, actor };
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
function ownTask(task, record, allowed = ['pending', 'running']) {
  requireThat(task?.scope === 'session' && task.delivery === 'next-step' && task.pluginId === 'hana-math'
    && task.metadata?.requestId === record.requestId && task.metadata.projectId === record.projectId
    && text(task.taskId) && task.taskId === record.taskId && text(task.parentSessionId)
    && task.parentSessionId === record.callerSessionId && text(task.parentSessionPath) && digest(task.parentSessionPath) === record.caller
    && allowed.includes(task.status));
}
async function cancelRequest(sdk, record) {
  const task = await sdk.tasks.get(record.taskId);
  if (['completed', 'failed', 'canceled', 'aborted'].includes(task?.status)) return;
  ownTask(task, record, unfinished);
  const result = await sdk.tasks.cancel(record.taskId, 'Research Horizons request retired.');
  requireThat(result?.taskId === record.taskId && result.status === 'canceled');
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
      const record = parseRequest(await store.readJson(file(requestId)), requestId);
      if (!retired(record)) continue;
      ownTask(task, record, unfinished);
      await cancelRequest(sdk, record);
    } catch { settled = false; }
  }
  return settled;
}

export function replyNotice(requestId) {
  return { requestId, status: 'replied', next: 'A reply was recorded. Use math_horizons_dialogue with action check and the supplied requestId in this session.' };
}

function message({ actor, mode, requestId }, body, target) {
  const senderRole = actor.role === 'director' ? 'Director' : 'Operator';
  const modeLine = mode === 'discussion' ? 'Discuss the question without changing the research plan.'
    : 'Apply this research instruction within the project’s existing authority. Report what you could carry out and any obstacle.';
  const [template] = templates.D1;
  const text = target.privatePool ? template : template.replace('math_team_main', 'math_project_main');
  return substitute(text, { senderRole, mode, requestId, modeLine, body }, 'D1');
}

export function createHorizonDialogue({ sdk, projects, archive, access, reviews }) {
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

  // Operator requests have no binding lock. Serialize retries and replies only for this request.
  async function locked(requestId, run) {
    const key = `${sdk.dataDir}/${file(requestId)}`;
    const result = (pending.get(key) ?? Promise.resolve()).then(run);
    const tail = result.then(release, release);
    function release() { if (pending.get(key) === tail) pending.delete(key); }
    pending.set(key, tail);
    return result;
  }

  async function replyStatus(record) {
    let delivery = 'unconfirmed';
    try {
      const receipt = await sdk.tasks.getDelivery?.(record.taskId);
      if (receipt?.delivered === true) delivery = 'delivered';
      else if (receipt?.state && receipt.state !== 'delivered') delivery = receipt.state;
    } catch { /* Reading a saved reply does not require a live notification. */ }
    return { settlement: record.settlement, delivery };
  }

  async function view(record, guard) {
    const { requestId, projectId, mode, status, taskId, actor, mainAgentId, mainSessionId } = record;
    const answer = status === 'replied' ? { reply: record.reply, ...await replyStatus(record) } : {};
    requireThat(await guard() !== false);
    return { requestId, projectId, mode, status, taskId, [`${actor.role}AgentId`]: actor.agentId, mainAgentId, mainSessionId,
      ...(mode === 'instruction' && { execution: 'unconfirmed' }),
      ...(record.cleanupPending && { cleanupPending: true }), ...answer };
  }

  async function inspect(record, actor, context, guard, fingerprint) {
    requireThat(record && text(context?.sessionPath) && record.caller === digest(context.sessionPath)
      && (context.sessionId == null || record.callerSessionId === context.sessionId));
    if (isOperator(record.actor) && actor?.role === 'director') {
      actor = await projects.authorizeOperator(context);
    }
    sameAuthor(record, actor);
    if (fingerprint) requireThat(record.fingerprint === fingerprint, 'HORIZONS_IDEMPOTENCY_CONFLICT');
    if (['accepted', 'unconfirmed'].includes(record.status) && record.taskId) {
      const current = await projects.horizonTarget(record.projectId);
      if (current.sessionId !== record.mainSessionId || current.agentId !== record.mainAgentId) {
        record.status = 'retired';
        try { await cancelRequest(sdk, record); await save(record); }
        catch { record.cleanupPending = true; } // Retry cleanup on the next explicit check.
      }
    }
    return view(record, guard);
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
    if (existing) return inspect(existing, actor, context, guard, fingerprint);
    requireThat(typeof sdk.sessions?.send === 'function' && ['create', 'get', 'complete', 'fail'].every(key => typeof sdk.tasks?.[key] === 'function'),
      'HORIZONS_UNAVAILABLE');
    const target = await projects.horizonTarget(projectId);
    const record = { schemaVersion: 2, requestId, fingerprint, projectId, mode, actor,
      mainSessionId: target.sessionId, mainAgentId: target.agentId,
      callerSessionId: context.sessionId ?? null, caller: digest(context.sessionPath),
      taskId: null, status: 'unconfirmed' };
    // Reserve before either Host effect. A crash or ambiguous send never authorizes a replay.
    await store.write(file(requestId), JSON.stringify(record));
    let sending = false;
    try {
      requireThat(await guard() !== false);
      sameMain(record, target);
      const task = await sdk.tasks.create({ scope: 'session', callToken: context.callToken, delivery: 'next-step',
        label: 'Research Horizons: Main reply', metadata: { kind: 'horizons-reply', requestId, projectId } });
      const bound = { ...record, taskId: task?.taskId, callerSessionId: context.sessionId ?? task?.parentSessionId };
      ownTask(task, bound);
      Object.assign(record, bound);
      await save(record);
      const current = await projects.horizonTarget(projectId);
      requireThat(await guard() !== false);
      sameMain(record, current);
      sending = true;
      const sent = await sdk.sessions.send({ sessionId: current.sessionId, text: message(record, body, current) });
      if (sent?.accepted === true && sent.ok !== false && !sent.error && (sent.sessionId == null || sent.sessionId === current.sessionId)
        && (sent.sessionRef == null || sent.sessionRef.sessionId === current.sessionId)) record.status = 'accepted';
      else if (sent?.accepted === false) record.status = 'failed';
    } catch {
      if (!sending) record.status = 'failed';
    }
    if (record.status === 'failed' && record.taskId) {
      const receipt = await sdk.tasks.fail(record.taskId, 'Research Horizons request not sent.').catch(() => null);
      if (receipt?.taskId !== record.taskId || receipt.status !== 'failed') record.cleanupPending = true;
    }
    await save(record);
    return view(record, guard);
  }

  async function reply(target, { requestId, body }, context) {
    const initial = await load(requestId);
    requireThat(initial && text(body));
    sameMain(initial, target);
    if (isOperator(initial.actor)) return locked(requestId, () => deliver(initial.actor));
    return access.withBinding(initial.actor.revision, deliver);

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
      const notice = replyNotice(requestId);
      if (record.status === 'replied') {
        requireThat(record.reply === body, 'HORIZONS_IDEMPOTENCY_CONFLICT');
        if (record.settlement !== 'completed') {
          const task = await sdk.tasks.get(record.taskId);
          ownTask(task, record, ['pending', 'running', 'completed']);
          if (task.status === 'completed') requireThat(isDeepStrictEqual(task.result, notice));
        }
      } else {
        ownTask(await sdk.tasks.get(record.taskId), record);
        Object.assign(record, { status: 'replied', reply: body, settlement: 'unconfirmed' });
        await store.writeGuarded(file(requestId), JSON.stringify(record), { guard: target.assertCurrent, recheck });
      }
      await recheck();
      if (record.settlement !== 'completed') {
        try {
          // The SDK permits retrying the identical next-step result on the same task, never the question.
          const done = await sdk.tasks.complete(record.taskId, notice);
          if (done?.taskId === record.taskId && done.status === 'completed') record.settlement = 'completed';
        } catch { /* The original caller can recover the saved reply via check. */ }
        if (record.settlement === 'completed') await save(record);
      }
      return { requestId, status: 'replied', ...await replyStatus(record) };
    }
  }

  async function main(input, context) {
    const target = await projects.horizonMain(input.projectId, context);
    const { projectId, agentId } = target;
    const actor = { role: 'main', agentId, projectId };
    const { action, query, kind, body, source, idempotencyKey } = input;
    if (action === 'search') {
      requireThat(text(query), 'HORIZONS_INVALID_INPUT');
      const result = await archive.read(actor, { action, query, ...(kind !== undefined && { kind }), limit: 10 });
      target.assertCurrent();
      return result;
    }
    const guard = async () => {
      await projects.horizonMain(projectId, context);
      target.assertCurrent();
    };
    const { reviewId, correctsNominationId, factIds } = input;
    if (action === 'reviews') {
      const result = reviewId ? await reviews.read(actor, { projectId, reviewId }, guard)
        : await reviews.list(actor, { projectId, limit: input.limit, offset: input.offset }, guard);
      await guard();
      return result;
    }
    if (action === 'nominate') {
      try {
        const verifySource = reviewId ? () => reviews.read(actor, { projectId, reviewId }, guard) : undefined;
        return await archive.write(actor, { action, body, ...(source !== undefined && { source }), idempotencyKey,
          ...(target.goalId && { originGoalId: target.goalId }), ...(reviewId && { reviewId }),
          ...(correctsNominationId && { correctsNominationId }), ...(factIds && { factIds }) }, guard, verifySource);
      } catch (error) {
        if (error.code === 'HORIZONS_IDEMPOTENCY_CONFLICT') throw error;
        throw failure('HORIZONS_NOMINATION_UNCONFIRMED');
      }
    }
    requireThat(action === 'reply', 'HORIZONS_INVALID_INPUT');
    try { return await reply(target, input, context); }
    catch (error) {
      if (error.code === 'HORIZONS_IDEMPOTENCY_CONFLICT') throw error;
      throw failure();
    }
  }
  return { main, ask, check };
}
