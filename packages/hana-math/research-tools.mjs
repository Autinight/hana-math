import { objectiveTools, objectiveInput, objectiveOperation, objectiveScope } from './objective-tools.mjs';
import { researchOperations } from './research-bindings.mjs';
import { teamInput } from './team-tools.mjs';
import { line } from './messages.mjs';
import { readActionPages, readPages } from './read-pages.mjs';
import { retireDeliveredRead } from './runtime/settled-read-delivery.mjs';
import { MODEL_TOOL_TEXT_BYTES } from './fact-page.mjs';
import { normalizeToolInput } from './tool-normalizer.mjs';
import { REFINER_READ_TOOLS } from './refiner-session.mjs';
import { validateAgainstRawSchema } from './action-registry.mjs';
import { plain, check, safeCode, fid, pageOptions, failed, FID, recordInputHint } from './research/tool-values.mjs';
import { libraryTool, refinementTools, researchDeclarations } from './research/tool-declarations.mjs';
import { invocation, validate } from './research/tool-input.mjs';
import {
  reportReadReply,
  factResult,
  refinementReceipt,
  serviceResult,
  dispatchFailures,
  reply,
  toolError,
  errorReply,
} from './research/tool-replies.mjs';
import { createToolDelivery } from './research/tool-delivery.mjs';

export { RESEARCH_ACTION_REGISTRIES } from './research/tool-declarations.mjs';

/** Register only: the parent owns service creation, grants, registry and lifetime. */
export async function registerMathResearch(sdk, researchService, projects, { papers } = {}) {
  check(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection'].every((name) => typeof researchService?.[name] === 'function'), 'RESEARCH_SERVICE_REQUIRED');
  check(projects === undefined || ['create', 'list', 'status', 'stop', 'result', 'invoke', 'handles', 'goal'].every((name) => typeof projects?.[name] === 'function'), 'PROJECT_SERVICE_REQUIRED');
  const { exportFact, exportDashboardSnapshot, exportGraph, clear } = createToolDelivery(
    sdk.dataDir, input => sdk.resources.stage(input),
  );
  const registrations = [];
  let disposed = false;

  async function execute(original, raw, schema, privateTool) {
    const scoped = Object.hasOwn(researchOperations, original);
    const name = scoped ? researchOperations[original] : original;
    let validatedAction = null;
    let safeValidatedArgs = null;
    try {
      check(!disposed, 'RESEARCH_TOOLS_DISPOSED');
      const { input: rawInput, context } = invocation(raw);
      const boundRun = researchService.handlesSession?.(context.sessionPath);
      if (Object.hasOwn(objectiveTools, name)) {
        let args;
        try {
          args = objectiveInput(name, rawInput);
          if (name === 'fact_get') fid(args.factId, 'factId must be a 16-character lowercase hex ID.');
        } catch (error) {
          recordInputHint(error);
          if (name === 'fact_submit') {
            // A failed diagnostic write cannot change which parameter the caller must fix.
            try { await researchService.recordSubmissionInputRejection(context, safeCode(error)); } catch {}
          }
          throw error;
        }
        validatedAction = args.action;
        safeValidatedArgs = args;
        const role = objectiveScope(name);
        let result;
        if (name === 'math_evaluation') {
          result = await projects.evaluation(args, context);
        } else if (role === 'evaluator') {
          result = await projects.invokeEvaluator(name, args, context);
        } else if (boundRun || !projects || ['worker', 'leader', 'verifier'].includes(role)) {
          result = await researchService.invoke(name, args, context);
        } else {
          const refiner = role === 'refiner' || (REFINER_READ_TOOLS.includes(name) && await projects.handlesRefiner(context));
          check(typeof refiner === 'boolean', 'REFINER_ROUTE_INVALID');
          result = refiner ? await projects.invokeRefiner(name, args, context)
            : await projects.invokeObjective(objectiveOperation(name), args, context);
        }
        const value = serviceResult(result);
        const invalidAcceptance = name === 'fact_submit' && value.accepted === true
          && (value.pending === true || typeof value.fact_id !== 'string' || !FID.test(value.fact_id));
        return reply(value, invalidAcceptance || (name === 'fact_submit' && failed(value)));
      }
      const normalized = normalizeToolInput(Object.hasOwn(refinementTools, name) ? 'math_proof_refinement' : original, rawInput, { properties: schema.properties });
      let input = privateTool ? teamInput(normalized, schema) : normalized;
      function failedReceipt(value, code, fields = {}) {
        const classified = toolError({ code, ...fields }, original, input.action, input);
        return reply({ ...value, error: { ...(plain(value.error) && value.error), ...classified, ...fields } }, true);
      }
      if (privateTool) {
        if (name === 'math_researcher') {
          const { action, ...args } = input;
          validatedAction = action;
          if (action === 'create') check(args.model, 'INVALID_MODEL');
          const result = await projects.researcher(action, args, context);
          const receipt = { create: 'researcherCreated', update: 'researcherUpdated', retire: 'researcherRetired' }[action];
          return reply(receipt ? { ...result, message: line(receipt, result) } : result);
        }
        if (name === 'math_staffing') {
          const { action, ...args } = input;
          check(typeof projects.staffing === 'function', 'POOL_ACCESS_DENIED');
          if (action === 'read') {
            return reply(await readActionPages([name, context.sessionPath], input, ({ action, ...query }) =>
              projects.staffing(action, query, context)));
          }
          check(!Object.hasOwn(args, 'cursor'));
          const result = await projects.staffing(action, args, context);
          if (Buffer.byteLength(JSON.stringify(result)) <= MODEL_TOOL_TEXT_BYTES) return reply(result);
          const { researchers, ...receipt } = result;
          return reply({ ...receipt, complete: false, nextRead: { action: 'read', projectId: args.projectId } });
        }
      }
      if (typeof input.action === 'string') validatedAction = input.action;
      if (name === 'math_library') {
        const args = libraryTool.validateAndStrip(input, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT', checkActionRequired: true });
        const result = args.action === 'update' ? await projects.library(args, context)
          : await readActionPages([name, context.sessionPath], args, query => projects.library(query, context));
        return reply(serviceResult(result));
      }
      if (scoped) input = validateAgainstRawSchema(input, schema, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      validate(name, input, projects !== undefined);
      safeValidatedArgs = input;
      let value, deliverySource;
      const indexRequest = name === 'search_arxiv_theorems' ? { ...input, num_results: input.num_results ?? 10 } : null;
      if (indexRequest) delete input.cursor;
      const deliveryLive = () => !disposed;
      if (name === 'math_research') {
        const { action, ...args } = input;
        if (action === 'run') value = await researchService.run(args, context);
        else if (action === 'status') value = await researchService.status(args.runId, context);
        else if (action === 'stop') value = await researchService.stop(args.runId, context);
        else if (action === 'setup_status') value = await researchService.setupStatus(args.runId, context);
        else if (action === 'set_tool_mode') value = await researchService.setToolMode(args.runId, args.role, args.toolMode, context);
        else {
          value = await researchService.result(args.runId, args.factId, context, pageOptions(args));
        }
      } else if (name === 'math_goal') {
        const { action, ...args } = input;
        value = await projects.goal(action, args, context);
      } else if (scoped) {
        value = await researchService.invoke(original, input, context);
      } else if (Object.hasOwn(refinementTools, name)) {
        check(typeof projects.refinement === 'function', 'PROJECT_REFINEMENT_UNAVAILABLE');
        const spec = refinementTools[name].actionSpecs[input.action];
        value = spec.sideEffects
          ? await projects.refinement(input, context, name)
          : await readActionPages([name, context.sessionPath], input, (request, page) =>
            projects.refinement(request, context, name, page));
        if (Object.hasOwn(dispatchFailures, value.state)) return failedReceipt(value, value.code ?? dispatchFailures[value.state]);
        if (spec.sideEffects && !failed(value)) value = refinementReceipt(input, value);
      } else if (name === 'math_project') {
        const { action, ...args } = input;
        if (action === 'create') value = await projects.create(args, context);
        else if (action === 'resume_setup') { check(typeof projects.resumeSetup === 'function', 'PROJECT_RESUME_SETUP_UNAVAILABLE'); value = await projects.resumeSetup(args, context); }
        else if (action === 'operator_read') value = await projects.operatorRead(context);
        else if (action === 'operator_save') value = await projects.operatorSave(args, context);
        else if (['list', 'status', 'doctor'].includes(action)) {
          value = await readActionPages([original, context.sessionPath], input, ({ action, ...options }) => {
            if (action === 'status') return projects.status(options.projectId, context);
            if (action === 'list') return Object.keys(options).length ? projects.list(context, options) : projects.list(context);
            check(typeof projects.doctor === 'function', 'PROJECT_DOCTOR_UNAVAILABLE');
            return projects.doctor(options, context);
          });
          check(!disposed, 'RESEARCH_TOOLS_DISPOSED');
        }
        else if (action === 'ipc_usage') { check(typeof projects.ipcUsage === 'function', 'PROJECT_IPC_USAGE_UNAVAILABLE'); value = await projects.ipcUsage(args, context); }
        else if (action === 'set_research_mode') { check(typeof projects.setResearchMode === 'function', 'PROJECT_SET_RESEARCH_MODE_UNAVAILABLE'); value = await projects.setResearchMode(args, context); }
        else if (action === 'attach_reference') { check(typeof projects.attachReference === 'function', 'PROJECT_REFERENCE_UNAVAILABLE'); value = await projects.attachReference(args, context); }
        else if (action === 'detach_reference') { check(typeof projects.detachReference === 'function', 'PROJECT_REFERENCE_UNAVAILABLE'); value = await projects.detachReference(args, context); }
        else if (action === 'stop') value = await projects.stop(args, context);
        else if (action === 'recheck') { check(typeof projects.recheck === 'function', 'PROJECT_RECHECK_UNAVAILABLE'); value = await projects.recheck(args, context); }
        else if (action === 'reconcile_runs') { check(typeof projects.reconcileRuns === 'function', 'PROJECT_RECONCILE_UNAVAILABLE'); value = await projects.reconcileRuns(args, context); }
        else if (action === 'graph') {
          check(typeof projects.graph === 'function', 'PROJECT_GRAPH_UNAVAILABLE');
          const snapshot = await projects.graph(args, context);
          return reply(await exportGraph(snapshot, context));
        } else if (action === 'dashboard_snapshot') {
          check(typeof projects.dashboardSnapshot === 'function', 'PROJECT_DASHBOARD_SNAPSHOT_UNAVAILABLE');
          deliverySource = await projects.dashboardSnapshot(args, context);
          value = await exportDashboardSnapshot(deliverySource);
        } else if (action === 'dashboard_overview') {
          check(typeof projects.dashboardOverview === 'function', 'PROJECT_DASHBOARD_OVERVIEW_UNAVAILABLE');
          value = deliverySource = await projects.dashboardOverview(args, context);
        } else if (action === 'dashboard_follow') {
          check(typeof projects.dashboardFollow === 'function', 'PROJECT_DASHBOARD_FOLLOW_UNAVAILABLE');
          value = await projects.dashboardFollow({ projectId: args.projectId }, context);
        } else if (action === 'dashboard_unfollow') {
          check(typeof projects.dashboardUnfollow === 'function', 'PROJECT_DASHBOARD_UNFOLLOW_UNAVAILABLE');
          value = await projects.dashboardUnfollow({ projectId: args.projectId }, context);
        } else if (action === 'verification_reads') {
          check(typeof projects.verificationReads === 'function', 'PROJECT_READ_AUDIT_UNAVAILABLE');
          value = await projects.verificationReads(args, context);
        } else if (action === 'finalize') {
          check(typeof projects.finalize === 'function', 'PROJECT_FINALIZE_UNAVAILABLE');
          value = await projects.finalize(args, context);
        } else if (action === 'summary') {
          check(typeof projects.summary === 'function', 'PROJECT_SUMMARY_UNAVAILABLE');
          value = await projects.summary(args, context);
        } else if (action === 'summary_status') value = await projects.summaryStatus(args, context);
        else if (action === 'summary_result') value = await projects.summaryResult(args, context);
        else if (action === 'summary_stop') value = await projects.summaryStop(args, context);
        else value = await projects.result(args, context);
      } else {
        // Routing does not grant authority. Unknown routes and denials must not fall through.
        const paperSession = name === 'search_arxiv_theorems' && papers && typeof papers.handlesSession === 'function'
          ? await papers.handlesSession(context) : false;
        check(typeof paperSession === 'boolean', 'PAPER_ROUTE_INVALID');
        if (paperSession) {
          check(typeof papers.searchArxivTheorems === 'function', 'PAPER_LITERATURE_UNAVAILABLE');
          value = await papers.searchArxivTheorems(input, context);
        } else {
          const refinerSession = !boundRun && projects && typeof projects.handlesRefiner === 'function'
            ? await projects.handlesRefiner(context) : false;
          check(typeof refinerSession === 'boolean', 'REFINER_ROUTE_INVALID');
          if (refinerSession) {
            check(REFINER_READ_TOOLS.includes(name) && typeof projects.invokeRefiner === 'function', 'REFINER_TOOL_DENIED');
            value = await projects.invokeRefiner(name, input, context);
          } else {
            const main = indexRequest && projects && !boundRun ? await projects.handles(context) : false;
            check(typeof main === 'boolean', 'PROJECT_ROUTE_INVALID');
            value = main ? await projects.invoke(name, input, context) : await researchService.invoke(name, input, context);
          }
        }
      }
      value = serviceResult(value);
      // A failed historical run or explicit stop acknowledgement is still a successful query/control reply, not an RPC failure.
      if (['math_research', 'math_project', 'math_goal'].includes(name) && ['status', 'stop'].includes(input.action)
        || name === 'math_project' && ['doctor', 'recheck', 'reconcile_runs'].includes(input.action)) return reply(value);
      if (name === 'math_research' && input.action === 'set_tool_mode' && value.saved === false)
        return failedReceipt(value, value.error?.code ?? 'SAVE_NOT_CONFIRMED');
      if (name === 'math_project') {
        const reportRead = reportReadReply(input, value);
        if (reportRead) return reportRead;
      }
      if (failed(value)) return reply(value, true);
      if (indexRequest) value = await readPages([name, context.sessionPath], indexRequest, () => value);
      if (['math_research', 'math_project'].includes(name) && input.action === 'result') {
        const projectScoped = name === 'math_project';
        factResult(value, input, projectScoped);
        if (input.factId) {
          const delivery = await exportFact(value, context, projectScoped);
          if (delivery.error) return failedReceipt({
            ...(!projectScoped && { runId: value.runId }), projectId: value.projectId, fact_id: value.fact.fact_id,
            predecessors: value.fact.predecessors, delivery: 'failed', factUnchanged: true,
          }, 'FACT_EXPORT_FAILED', delivery.error);
          const fact = { ...value.fact };
          if (Buffer.byteLength(fact.markdown) > 16384) delete fact.markdown;
          return reply({ ...value, fact, fact_id: fact.fact_id, predecessors: fact.predecessors, ...delivery, fullTextInFile: true });
        }
      }
      const response = reply(value);
      if (indexRequest) check(Buffer.byteLength(response.content[0].text) <= MODEL_TOOL_TEXT_BYTES, 'READ_ENVELOPE_LIMIT');
      if (name === 'math_project' && ['dashboard_snapshot', 'dashboard_overview'].includes(input.action))
        await retireDeliveredRead(deliverySource, context, input.action, value, deliveryLive);
      return response;
    } catch (cause) {
      return errorReply(cause, name, original, validatedAction, safeValidatedArgs);
    }
  }
  async function dispose() {
    if (disposed) return; disposed = true; clear();
    const results = await Promise.allSettled(registrations.map((registration) => Promise.resolve().then(registration)));
    const rejected = results.find((result) => result.status === 'rejected'); if (rejected) throw rejected.reason;
  }
  try {
    for (const { declaration, schema, team } of researchDeclarations(Boolean(projects))) {
      const { name } = declaration;
      const registration = await sdk.tools.register({
        ...declaration,
        execute: args => execute(name, args, schema, team),
      });
      check(typeof registration === 'function', 'TOOL_REGISTRATION_INVALID');
      registrations.push(registration);
    }
  } catch (cause) { try { await dispose(); } catch {} throw cause; }
  return { registrations, dispose };
}
