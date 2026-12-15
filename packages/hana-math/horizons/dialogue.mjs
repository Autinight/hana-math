import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createContextStore } from '../context-service.mjs';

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
function grant(actor, projectId) {
  requireThat(actor?.role === 'director' && text(actor.agentId) && Number.isSafeInteger(actor.revision)
    && actor.revision > 0 && Array.isArray(actor.projectIds) && actor.projectIds.includes(projectId));
}
function sameDirector(record, actor) {
  grant(actor, record.projectId);
  requireThat(record.directorAgentId === actor.agentId && record.revision === actor.revision);
}
function sameCaller(record, actor, context) {
  sameDirector(record, actor);
  requireThat(text(context?.sessionPath) && record.caller === digest(context.sessionPath)
    && (context.sessionId == null || record.directorSessionId === context.sessionId));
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
    && task.parentSessionId === record.directorSessionId && text(task.parentSessionPath) && digest(task.parentSessionPath) === record.caller
    && allowed.includes(task.status));
}
async function cancelRequest(sdk, record) {
  const task = await sdk.tasks.get(record.taskId);
  if (['completed', 'failed', 'canceled', 'aborted'].includes(task?.status)) return;
  ownTask(task, record, unfinished);
  const result = await sdk.tasks.cancel(record.taskId, 'Research Horizons request retired.');
  requireThat(result?.taskId === record.taskId && result.status === 'canceled');
}

// Only after a grant or Main change is durable. A failed cleanup cannot undo it.
export async function retireHorizonTasks(sdk, retired) {
  const store = createContextStore(sdk.dataDir);
  const tasks = await sdk.tasks.list({ scope: 'own' });
  let settled = true;
  for (const task of tasks) {
    if (task?.metadata?.kind !== 'horizons-reply' || !unfinished.includes(task.status)) continue;
    try {
      const { requestId } = task.metadata;
      const record = await store.readJson(file(requestId));
      requireThat(record?.requestId === requestId && record.schemaVersion === 1 && Number.isSafeInteger(record.revision));
      if (!retired(record)) continue;
      ownTask(task, record, unfinished);
      await cancelRequest(sdk, record);
    } catch { settled = false; }
  }
  return settled;
}

function view(record) {
  const { requestId, projectId, mode, status, taskId, directorAgentId, mainAgentId, mainSessionId } = record;
  return { requestId, projectId, mode, status, taskId, directorAgentId, mainAgentId, mainSessionId,
    ...(record.cleanupPending && { cleanupPending: true }),
    ...(status === 'replied' && { reply: record.reply, delivery: record.delivery }) };
}
function message(record, body) {
  const { directorAgentId, projectId, mode, requestId } = record;
  return [
    `Research Horizons | Director ${directorAgentId} (not the user) | ${projectId} | ${mode} | requestId=${requestId}`,
    mode === 'discussion' ? 'Discuss only. Do not change the research plan.'
      : 'Treat this instruction like the same user instruction. Keep all approval and verification requirements.',
    `Reply once via math_project_main({"action":"horizons_reply","requestId":"${requestId}","body":"..."}). Report actual results, not just acceptance.`,
    'Optional: horizons_search for shared leads, not proof; horizons_nominate for a one-line idea. Reuse the same key on retry. Never wait for review.',
    '', body,
  ].join('\n');
}

export function createHorizonDialogue({ sdk, projects, archive, access, reviews }) {
  const store = createContextStore(sdk.dataDir);
  async function load(requestId) {
    try {
      const record = await store.readJson(file(requestId));
      requireThat(record?.requestId === requestId && record.schemaVersion === 1);
      return record;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  const save = record => store.write(file(record.requestId), JSON.stringify(record), true);

  // ask/check already hold the Director grant lock. Reacquiring it here would deadlock.
  async function check(actor, { requestId }, context, guard) {
    const record = await load(requestId);
    requireThat(record);
    sameCaller(record, actor, context);
    if (['accepted', 'unconfirmed'].includes(record.status) && record.taskId) {
      const current = await projects.horizonTarget(record.projectId);
      if (current.sessionId !== record.mainSessionId || current.agentId !== record.mainAgentId) {
        record.status = 'retired';
        try { await cancelRequest(sdk, record); await save(record); }
        catch { record.cleanupPending = true; } // Retry cleanup on the next explicit check.
      }
    }
    requireThat(await guard() !== false);
    return view(record);
  }

  async function ask(actor, input, context, guard) {
    const { projectId, mode, body, idempotencyKey } = input;
    grant(actor, projectId);
    requireThat(text(context?.callToken) && text(context.sessionPath) && text(body) && text(idempotencyKey)
      && ['discussion', 'instruction'].includes(mode) && typeof access?.withGrant === 'function');
    requireThat(await guard() !== false);
    const requestId = `hd-${digest([actor.agentId, idempotencyKey])}`;
    const fingerprint = digest([projectId, mode, body]);
    const existing = await load(requestId);
    if (existing) {
      sameCaller(existing, actor, context);
      requireThat(existing.fingerprint === fingerprint, 'HORIZONS_IDEMPOTENCY_CONFLICT');
      return check(actor, existing, context, guard);
    }
    requireThat(typeof sdk.sessions?.send === 'function' && ['create', 'get', 'complete', 'fail'].every(key => typeof sdk.tasks?.[key] === 'function'),
      'HORIZONS_UNAVAILABLE');
    const target = await projects.horizonTarget(projectId);
    const record = { schemaVersion: 1, requestId, fingerprint, projectId, mode,
      mainSessionId: target.sessionId, mainAgentId: target.agentId, directorAgentId: actor.agentId,
      directorSessionId: context.sessionId ?? null, caller: digest(context.sessionPath), revision: actor.revision,
      taskId: null, status: 'unconfirmed' };
    // Reserve before either Host effect. A crash or ambiguous send never authorizes a replay.
    await store.write(file(requestId), JSON.stringify(record));
    let sending = false;
    try {
      requireThat(await guard() !== false);
      sameMain(record, target);
      const task = await sdk.tasks.create({ scope: 'session', callToken: context.callToken, delivery: 'next-step',
        label: 'Research Horizons: Main reply', metadata: { kind: 'horizons-reply', requestId, projectId } });
      const bound = { ...record, taskId: task?.taskId, directorSessionId: context.sessionId ?? task?.parentSessionId };
      ownTask(task, bound);
      Object.assign(record, bound);
      await save(record);
      const current = await projects.horizonTarget(projectId);
      requireThat(await guard() !== false);
      sameMain(record, current);
      sending = true;
      const sent = await sdk.sessions.send({ sessionId: current.sessionId, text: message(record, body) });
      if (sent?.accepted === true && (sent.sessionId == null || sent.sessionId === current.sessionId)
        && (sent.sessionRef == null || sent.sessionRef.sessionId === current.sessionId)) record.status = 'accepted';
      else if (sent?.accepted === false) record.status = 'failed';
    } catch {
      if (!sending) record.status = 'failed';
    }
    if (record.status === 'failed' && record.taskId) {
      try { await sdk.tasks.fail(record.taskId, 'Research Horizons request not sent.'); } catch { /* No retry. */ }
    }
    await save(record);
    requireThat(await guard() !== false);
    return view(record);
  }

  async function reply(target, { requestId, body }, context) {
    const initial = await load(requestId);
    requireThat(initial && text(body) && typeof access?.withGrant === 'function');
    sameMain(initial, target);
    return access.withGrant(target.projectId, initial.revision, async (director, guard) => {
      const record = await load(requestId);
      requireThat(record && record.taskId && ['accepted', 'unconfirmed', 'replied'].includes(record.status));
      sameDirector(record, director);
      sameMain(record, target);
      async function recheck() {
        sameMain(record, await projects.horizonMain(record.projectId, context));
        requireThat(await guard() !== false);
        target.assertCurrent();
      }
      // Only a content-free notice may be queued. The original caller rechecks access on retrieval.
      const notice = { requestId, status: 'replied', next: 'Read the reply with math_horizons_dialogue: check this requestId.' };
      if (record.status === 'replied') {
        requireThat(record.reply === body, 'HORIZONS_IDEMPOTENCY_CONFLICT');
        if (record.delivery !== 'completed') {
          const task = await sdk.tasks.get(record.taskId);
          ownTask(task, record, ['pending', 'running', 'completed']);
          if (task.status === 'completed') requireThat(isDeepStrictEqual(task.result, notice));
        }
      } else {
        ownTask(await sdk.tasks.get(record.taskId), record);
        Object.assign(record, { status: 'replied', reply: body, delivery: 'unconfirmed' });
        await store.writeGuarded(file(requestId), JSON.stringify(record), { guard: target.assertCurrent, recheck });
      }
      await recheck();
      if (record.delivery !== 'completed') {
        try {
          // The SDK permits retrying the identical next-step result on the same task, never the question.
          const done = await sdk.tasks.complete(record.taskId, notice);
          if (done?.taskId === record.taskId && done.status === 'completed') record.delivery = 'completed';
        } catch { /* The original Director can recover the saved reply via check. */ }
        if (record.delivery === 'completed') await save(record);
      }
      return { requestId, status: 'replied', delivery: record.delivery };
    });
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
        if (reviewId) await reviews.read(actor, { projectId, reviewId }, guard);
        return await archive.write(actor, { action, body, ...(source !== undefined && { source }), idempotencyKey,
          ...(target.goalId && { originGoalId: target.goalId }), ...(reviewId && { reviewId }),
          ...(correctsNominationId && { correctsNominationId }), ...(factIds && { factIds }) }, guard);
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
