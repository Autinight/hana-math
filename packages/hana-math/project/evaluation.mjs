import { contextId } from '../context-service.mjs';
import { ghiScoring, objectiveEvent } from '../objective-tools.mjs';
import { normalizeProjectCoreArguments } from '../project-core-access.mjs';
import { readPages } from '../read-pages.mjs';
import { readFastSessionInfo } from '../research-session-info.mjs';
import { check, invocation, text } from './primitives.mjs';

const HISTORY = 'objective_fact_history';
const options = { kind: 'evaluation' };

export function createProjectEvaluations({ sdk, directorAccess, profiles, reports, get, queueCore, readInput }) {
  const sessions = new Map();

  function history(p, args, ctx, authority) {
    return queueCore(p, HISTORY, normalizeProjectCoreArguments(HISTORY, args), ctx, false, authority);
  }

  function evaluator(p, selection, startSeq, endSeq, factIds) {
    const scoring = endSeq - startSeq + 1 === ghiScoring.window ? ghiScoring : null;
    const instructions = scoring?.instructions ?? objectiveEvent('qualitativeEvaluation');
    let sessionId;
    return {
      selection, scoringVersion: scoring?.version ?? null,
      prompt: objectiveEvent('evaluationStart', { startSeq, endSeq, beforeSeq: startSeq - 1, instructions }),
      bind(binding, authority, submit) {
        sessionId = binding.sessionId;
        sessions.set(sessionId, { p, binding, authority, startSeq, endSeq, factIds, submit });
      },
      close() { sessions.delete(sessionId); },
    };
  }

  async function evaluation(args, ctx) {
    return directorAccess.withDirector(ctx, async () => {
      const { projectId, action, startSeq } = args;
      const p = get(contextId(projectId));
      if (action === 'status') return reports.status(p, args, ctx, options);
      const scope = ['math_evaluation', ctx.sessionPath];
      if (action === 'read') return readPages(scope, args, () => reports.result(p, args, ctx, options));
      if (action === 'list') {
        const { latestSeq } = await history(p, { action: 'scope' }, ctx);
        return readPages(scope, args, async () => ({ projectId, latestSeq, reports: await reports.listEvaluations(p, ctx) }));
      }
      const { latestSeq, factIds } = await history(p, { action: 'scope', startSeq,
        ...(args.endSeq !== undefined && { endSeq: args.endSeq }) }, ctx);
      const endSeq = args.endSeq ?? latestSeq;
      check(latestSeq > 0, 'EVALUATION_NO_REGISTRATIONS');
      check(startSeq <= endSeq && endSeq <= latestSeq, 'EVALUATION_RANGE_INVALID');
      const selection = await profiles.getRoleModel('evaluator');
      return reports.start(p, { kind: 'evaluation', projectId, startSeq, endSeq,
        evaluator: evaluator(p, selection, startSeq, endSeq, new Set(factIds)) }, ctx);
    });
  }

  async function invokeEvaluator(name, args, ctx) {
    invocation(ctx);
    const session = await readFastSessionInfo(sdk, { sessionPath: ctx.sessionPath });
    const task = sessions.get(session.sessionId);
    check(task && task.binding.agentId === session.agentId && task.binding.cwd === session.cwd, 'CALLER_UNBOUND');
    const { p, startSeq, endSeq, authority } = task;
    authority.assertActive();
    if (name === 'evaluator_submit') {
      const { ghi = null, baseline, mathematicalGain, rationale, limitations, representativeFactIds = [] } = args;
      for (const field of [baseline, mathematicalGain, rationale, limitations]) text(field);
      check(representativeFactIds.every(id => task.factIds.has(id)), 'EVALUATION_FACT_OUTSIDE_INTERVAL');
      return task.submit({ ghi, baseline, mathematicalGain, representativeFactIds, rationale, limitations });
    }
    if (args.action === 'problem') {
      await authority.guard();
      return readPages([name, session.sessionId], args, async () => {
        const { problem } = await readInput(p);
        check(typeof problem === 'string', 'PROJECT_RECORD_INVALID');
        return { problem, startSeq, endSeq };
      }, authority.assertActive);
    }
    const query = { ...args };
    if (name === 'evaluator_search') query.action = 'search';
    if (query.action === 'fact_get') query.action = 'get';
    if (query.action === 'range') {
      query.startSeq ??= startSeq;
      query.endSeq ??= endSeq;
      check(query.startSeq <= query.endSeq && query.endSeq <= endSeq, 'EVALUATION_RANGE_INVALID');
    }
    query.asOf ??= query.action === 'base' ? 0 : query.endSeq ?? endSeq;
    check(query.asOf <= endSeq, 'EVALUATION_RANGE_INVALID');
    const result = await history(p, query, null, authority);
    authority.assertActive();
    return result;
  }

  return { evaluation, invokeEvaluator };
}
