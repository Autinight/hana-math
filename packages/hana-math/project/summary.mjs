import { contextId } from '../context-service.mjs';
import { DEFAULT_LANGUAGE, LANGUAGE } from '../human-summary.mjs';
import { createProjectReportService } from '../project-report-service.mjs';
import { createProjectEvaluations } from './evaluation.mjs';
import { BASE, failure, check, fields, factPageChanged } from './primitives.mjs';

export async function createProjectSummary({
  reportResult, requireSnapshot, get, sdk, store, summaryWriter, snapshot, teamStatus, freshProjects,
  authorize, projects, live, location, track, profiles, directorAccess, queueCore,
}) {
  async function withReportPublication(projectId, authority, publish) {
    for (let attempt = 0; ; attempt++) {
      let currentSnapshot;
      try { currentSnapshot = await gatherSummaryFacts(projectId, authority); }
      catch (error) { if (error.code === 'PROJECT_SUMMARY_GRAPH_CHANGED' && attempt === 0) continue; throw error; }
      authority.assertActive();
      return publish(currentSnapshot);
    }
  }
  async function gatherSummaryFacts(projectId, authority) {
    const rows = [], facts = []; let options = {}, asOf = null;
    try {
      for (;;) {
        const page = await reportResult(projectId, options, authority);
        asOf ??= page.page.asOf;
        check(page.page.asOf === asOf, 'PROJECT_SUMMARY_GRAPH_CHANGED');
        rows.push(...page.facts);
        if (!page.page.hasMore) break;
        options = { cursor: page.page.nextCursor };
      }
      for (const factId of [...new Set(rows.map(row => row.fact_id))].sort()) {
        const { fact } = await reportResult(projectId, { factId }, authority);
        facts.push({ fact_id: fact.fact_id, predecessors: [...fact.predecessors], markdown: fact.markdown });
      }
      await requireSnapshot(projectId, authority, asOf);
    } catch (error) { if (factPageChanged(error)) throw failure('PROJECT_SUMMARY_GRAPH_CHANGED'); throw error; }
    return { facts, asOf };
  }
  async function summary(args, ctx) {
    fields(args, ['projectId', 'language'], ['projectId']);
    const projectId = contextId(args.projectId), language = Object.hasOwn(args, 'language') ? args.language : DEFAULT_LANGUAGE;
    check(typeof language === 'string' && LANGUAGE.test(language), 'PROJECT_INVALID_INPUT');
    const p = get(projectId);
    return reports.start(p, { projectId, language }, ctx);
  }

  const report = method => (args, ctx) => {
    fields(args, ['projectId', 'reportId'], ['projectId', 'reportId']);
    return method(get(contextId(args.projectId)), args, ctx, { kind: 'summary' });
  };

  const readInput = p => store.readJson(location(p, 'input.json'));
  const reports = await createProjectReportService({ sdk, store, summaryWriter,
    objectiveSnapshot: async pid => {
      const p = get(pid);
      const collaboration = await snapshot(pid);
      const { researchers } = await teamStatus(p);
      return { ...collaboration, researchers: researchers ?? [] };
    },
    isFreshProject: p => freshProjects.has(p),
    authorizeCreator: async (p, ctx) => { check(await authorize(p, ctx) === 'creator', 'PROJECT_SUMMARY_DENIED'); },
    projects: () => projects.values(), getProject: get, assertLive: live, gatherFacts: gatherSummaryFacts, withReportPublication,
    readInput, track, projectLocation: p => `${BASE}/${p.meta.projectId}` });
  return {
    ...createProjectEvaluations({ sdk, directorAccess, profiles, reports, get, queueCore, readInput }),
    summary, summaryStatus: report(reports.status), summaryResult: report(reports.result),
    summaryStop: report(reports.stop), dispose: reports.dispose,
    dashboardShutdownIdle: reports.dashboardShutdownIdle,
  };
}
